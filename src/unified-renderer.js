const { unified } = require('unified');
const remarkParse = require('remark-parse').default || require('remark-parse');
const remarkGfm = require('remark-gfm').default || require('remark-gfm');
const remarkRehype = require('remark-rehype').default || require('remark-rehype');
const rehypeRaw = require('rehype-raw').default || require('rehype-raw');
// rehype-sanitize 是声明依赖，但某些安装环境下可能未实际装入 node_modules。
// 缺失时降级为仅使用字符串级 sanitizeHTML（不删 width/src），保证渲染不崩且尺寸属性保留。
let rehypeSanitize = null;
try {
  rehypeSanitize = require('rehype-sanitize').default || require('rehype-sanitize');
} catch (_) {
  rehypeSanitize = null;
}
const rehypeStringify = require('rehype-stringify').default || require('rehype-stringify');
const { visit } = require('unist-util-visit');
const { convertMd2Tables } = require('./md2/scan.js');
const { renderTable: renderMd2Table } = require('./md2/html.js');

// ---- md2 表格支持 ----
// 单元格内容重入守卫：md2 禁止表格嵌套（§1.4），因此单元格内容渲染期间
// 不再执行 md2 表格转换。这同时杜绝无限递归——嵌套深度恒为 1，
// 无需设计规格中的「深度上限」。
// ⚠️ 前提：本守卫依赖 renderMarkdown 是**同步**的。若日后改为 async，
// 该模块级标志会在 await 期间被并发渲染串扰，守卫不再可靠。
let _renderingMd2Cell = false;

/**
 * md2 单元格内容渲染器：把单元格内的 Markdown 回灌同一条 unified 管线，
 * 从而获得完整 CommonMark（含行内标记、列表、代码块等）。
 * 产物作为原始 HTML 拼进表格标记，随后由 rehype-raw 重新解析并 sanitize。
 */
function renderMd2CellContent(text) {
  const src = String(text == null ? '' : text);
  if (src.trim() === '') return '';
  if (_renderingMd2Cell) return escapeHTML(src); // 防御：结构上不可达
  _renderingMd2Cell = true;
  try {
    // 剥掉片段相对行号：remarkSourceLine 注入的 data-source-line 是**相对单元格**
    // 的行号，而 preview-sync 会拿它跳转源码位置——留着会跳到错误行。
    // 剥掉后行为统一为「不跳」，优于「跳错」。（表格外层的原始 HTML 本就没有该属性。）
    return renderMarkdown(src, { softBreaks: false }).replace(/\sdata-source-line="[^"]*"/g, '');
  } catch (err) {
    // 管线内异常已被 renderMarkdown 自己兜底；能走到这里说明是管线外前置步骤抛错，
    // 静默吞掉会让这类问题无从诊断。
    console.error('[md2] 单元格内容渲染失败，回退为转义文本:', err);
    return escapeHTML(src);
  } finally {
    _renderingMd2Cell = false;
  }
}

// ---- remark plugin: add data-source-line from AST position ----
function remarkSourceLine() {
  return (tree) => {
    visit(tree, (node) => {
      if (node.position && node.position.start && node.data === undefined) {
        node.data = {};
      }
      if (node.position && node.position.start) {
        node.data.hProperties = node.data.hProperties || {};
        node.data.hProperties['data-source-line'] = String(node.position.start.line);
      }
    });
  };
}

// ---- rehype plugin: assign stable slug ids to headings (for in-doc anchor links) ----
// 本次 renderMarkdown 调用的 math 占位符表（guardMathBlocks 产物，含原始公式文本）。
// processor 是复用单例，rehypeHeadingIds 无法按次传参，由 renderMarkdown 在
// processSync 前后设置/恢复（保存旧值防嵌套渲染重入互相覆盖）。
// 标题内的行内公式在管线中是 <!--MATHBLOCK_N--> 占位注释，slug 计算必须还原其原文，
// 否则预览侧 heading id 缺失公式文本（如 `## 标题 $E=mc^2$ 尾` 产出 id="标题-尾"），
// 与大纲侧（原始 markdown 提取，id="标题-emc2-尾"）对不上 → 点击大纲跳转失败。
let _currentMathPlaceholders = null;

function getTextContent(node, placeholders) {
  if (node.type === 'text') return node.value;
  // math 占位注释 → 用占位符保存的原始数学文本（含 $ 定界符）参与 slug；
  // 定界符本身非字母数字，slugify 时与大纲侧一样被剥掉，两侧结果一致。
  if (node.type === 'comment' && placeholders) {
    const m = /^MATHBLOCK_(\d+)$/.exec(node.value || '');
    const ph = m ? placeholders[Number(m[1])] : null;
    if (ph) return ph.text || '';
  }
  if (node.children) return node.children.map((child) => getTextContent(child, placeholders)).join('');
  return '';
}

// 必须与 app.js 的 headingToId() 保持完全一致：同一套 slug 规则，
// 否则渲染出的 heading id 与大纲/锚点点击定位用的 id 对不上（已有测试守卫）。
// 规则：字母/数字保留并转小写；空格/_/- 统一转连字符；其余字符（标点、中文标点等）跳过；
// 最后合并连续连字符、去掉首尾连字符。
function slugifyHeading(text) {
  let id = '';
  for (const ch of text) {
    if (/[\p{L}\p{N}]/u.test(ch)) {
      id += ch.toLowerCase();
    } else if (ch === ' ' || ch === '-' || ch === '_') {
      id += '-';
    }
  }
  return id.replace(/-+/g, '-').replace(/^-|-$/g, '');
}

function rehypeHeadingIds() {
  return (tree) => {
    const placeholders = _currentMathPlaceholders;
    const used = new Map();
    visit(tree, 'element', (node) => {
      if (!/^h[1-6]$/.test(node.tagName)) return;
      const text = getTextContent(node, placeholders);
      if (!text) return;
      let slug = slugifyHeading(text) || 'section';
      if (used.has(slug)) {
        const n = used.get(slug) + 1;
        used.set(slug, n);
        slug = slug + '-' + n;
      } else {
        used.set(slug, 1);
      }
      node.properties = node.properties || {};
      node.properties.id = slug;
    });
  };
}

// ---- rehype plugin: GitHub 兼容的行内反引号数学 `` `$...$` `` ----
// GitHub 允许用反引号包裹 `$...$`（或 `$$...$$`）写行内数学，用于表达式含与 Markdown
// 冲突的字符（如 `_` `*`）。unified 会把 `` `$...$` `` 解析成 <code>$...$</code>，
// 而 KaTeX（processMath）默认跳过 <code>，于是显示成代码而非公式。
// 此处把「行内 code（父非 pre）且内容恰好是 $...$ / $$...$$」的元素解包为纯文本 $...$，
// 交给现有 KaTeX 管线渲染，与 GitHub 行为一致。
// 排除项：块级代码（pre > code，如 ``` 围栏）即使内容是 $...$ 也保持为代码（GitHub 同理）。
function rehypeInlineBacktickMath() {
  return (tree) => {
    visit(tree, 'element', (node, _index, parent) => {
      if (node.tagName !== 'code') return;
      if (parent && parent.tagName === 'pre') return; // 块级代码保留
      if (!node.children || node.children.length !== 1 || node.children[0].type !== 'text') return;
      const text = node.children[0].value;
      // 单行、以 $ 开头且以 $ 结尾（至少一个 $）；避免误伤普通代码（如 `$ npm install $`）
      if (!/^\$+[^\n]+\$+$/.test(text)) return;
      // 反引号包裹的数学语义上是"行内"，但 $$...$$ 会被 KaTeX 视为 display math（导致换行）。
      // 因此把反引号内的 $$...$$ 归一化为 $...$，保持行内渲染；GitHub 官方写法 $`...`$ 同理。
      const normalized = text.replace(/^\$\$(.*?)\$\$$/, (_, inner) => `$${inner}$`);
      node.type = 'text';
      node.value = normalized;
      delete node.tagName;
      delete node.children;
      delete node.properties;
    });
  };
}

// GitHub 官方行内反引号数学：`$`...`$`（美元在外、反引号在内）。
// Markdown 解析为 text("$") + code(...) + text("$")，需把三者合并为 $...$ 文本交给 KaTeX。
function rehypeInlineDollarBacktickMath() {
  // GitHub 官方行内反引号数学：$`...`$ （美元在外、反引号在内）。
  // Markdown 解析为 text("$") + code(...) + text("$")，需把三者合并为 $...$ 文本交给 KaTeX。
  // 前导 $ 有两种形态：① 文本以 $ 结尾（如 "uses $`x`$" → 文本 "uses $"）；
  //                     ② `` `$` `` 代码跨度（如 "a `$`x`$ b" → code "$"）。
  const transform = (nodes) => {
    const out = [];
    let i = 0;
    while (i < nodes.length) {
      const n = nodes[i];
      if (n.type === 'element' && n.tagName !== 'code') {
        n.children = transform(n.children || []);
      }
      const prev = out.length ? out[out.length - 1] : null;
      const next = nodes[i + 1];
      if (
        n.type === 'element' && n.tagName === 'code' &&
        n.children && n.children.length === 1 && n.children[0].type === 'text' &&
        next && next.type === 'text' && next.value.startsWith('$')
      ) {
        const codeText = n.children[0].value;
        // 代码内容不得含换行；`\$`（转义）允许，KaTeX 按字面量渲染
        if (!/[\n\r]/.test(codeText)) {
          let removedOpener = false;
          if (prev && prev.type === 'text' && prev.value.endsWith('$')) {
            prev.value = prev.value.slice(0, -1);
            removedOpener = true;
          } else if (
            prev && prev.type === 'element' && prev.tagName === 'code' &&
            prev.children && prev.children.length === 1 && prev.children[0].type === 'text' &&
            prev.children[0].value === '$'
          ) {
            out.pop();
            removedOpener = true;
          }
          if (removedOpener) {
            out.push({ type: 'text', value: '$' + codeText + '$' });
            const rest = next.value.slice(1);
            if (rest.length) out.push({ type: 'text', value: rest });
            i += 2;
            continue;
          }
        }
      }
      out.push(n);
      i++;
    }
    return out;
  };
  return (tree) => { transform(tree.children); };
}


// ---- pre-processing ----

function countBacktickPrefix(s) {
  let count = 0;
  for (const c of s) {
    if (c === '`') count++;
    else break;
  }
  return count;
}

// 判断 content[i] 是否位于「块级起点」：行首，或 markdown 引用前缀（> / > > ...）之后。
// 用于块级 $$...$$ 触发判定——引用块内的 $$ 前是 "> "，字符流上非行首，但语义上是块级起点。
function isAtBlockStart(content, i) {
  if (i === 0) return true;
  if (content[i - 1] === '\n' || content[i - 1] === '\r') return true;
  const lineStart = content.lastIndexOf('\n', i - 1) + 1;
  let j = lineStart;
  while (j < i) {
    if (content[j] === ' ' || content[j] === '\t') { j++; continue; }
    if (content[j] === '>') {
      j++;
      if (j < i && (content[j] === ' ' || content[j] === '\t')) j++;
      continue;
    }
    return false; // 行首到 i 之间出现其他字符（如文字、列表标记），不算块级起点
  }
  return true;
}

// 表格行判定：行首（跳过缩进与 > 引用前缀）是 | 才算表格行。
// 行内公式里的「 | 」只有落在表格行上才可能是列分隔符；段落里的 p(x | z)
// 是合法条件概率写法，不能因为 inner 出现「 | 」就整体拒绝。
function isTableRowLine(content, i) {
  const lineStart = content.lastIndexOf('\n', i - 1) + 1;
  let j = lineStart;
  while (j < i) {
    if (content[j] === ' ' || content[j] === '\t') { j++; continue; }
    if (content[j] === '>') {
      j++;
      if (j < i && (content[j] === ' ' || content[j] === '\t')) j++;
      continue;
    }
    return content[j] === '|';
  }
  return false; // 公式就在行首，前面没有 | 前缀，不可能是表格行
}

// Guard math blocks: $$...$$ → <!--MATHBLOCK_N--> and $...$ → <!--MATHBLOCK_N-->

// 行内公式占位符必须包 <span>：裸 <!--MATHBLOCK_N--> 若落在「块内容开头」（段落行首、
// 列表项标记后、引用前缀后），CommonMark 会把行首 HTML 注释解析为 HTML 块（type 2），
// 该行整行进入原始 HTML —— 后续的 **加粗**/斜体/链接全部不再解析（用户 MOT 笔记实测：
// 行首 $4.5/8.33=0.54$ 后的粗体失效）。<span> 开标签后同行还有占位符内容，不满足
// type-7「标签独占一行」条件，行落到段落上下文，内联解析正常进行；行中场景 span 为
// 中性内联元素，零副作用。restoreMathBlocks 按标记字符串替换，占位符本体不变。
function inlineMathPlaceholder(idx) {
  return '<span><!--MATHBLOCK_' + idx + '--></span>';
}

// 行内 $...$ 允许前后带空格，但前后都带空格时容易误把 "$ 100 $" "$ or $" 这类货币/短词当成数学。
// 用简单启发式判断 inner 是否像数学：含反斜杠、下标/上标、花括号、运算符/关系符等。
function looksLikeMath(inner) {
  const t = inner.trim();
  if (!t) return false;
  // 包含明显数学标记：反斜杠、下标/上标、花括号、对齐符、
  // 常用数学运算符/关系符（> < = + - * / |）以及 ° ± × ÷ ≤ ≥ ≠ ≈ ∞ 等符号；
  // ASCII 单引号 ' 视为求导/素数标记（如 R'、f'）。
  if (/[\\{}_^&#@=+\-*/|<>°±×÷≤≥≠≈∞∈∪∩⊂⊃∑∏∫√′″']/.test(t)) return true;
  // 单字母变量（含希腊字母 Unicode 范围）也视为数学符号；
  // 仅放行单字符，避免 "$ 100 $" "$ or $" 等货币/短词被误判。
  if (/^[A-Za-z\u0370-\u03FF\u1F00-\u1FFF]$/.test(t)) return true;
  return false;
}

// LaTeX 定界符判定。行内与块级刻意采用**不同**策略，因为两者的冲突面不同：
//
//  - 块级 \[...\]：保守。只认「反斜杠命令（\frac/\alpha/\pi...）」与上标（^）。
//    旧版无条件拦截曾把文献引用 \[J/OL\]、\[1\] 误判为块级公式（v1.2.2 因此收紧）；
//    下划线/方括号都不能作特征——文件名 my_paper_v2 之类会误判。
//  - 行内 \(...\)：宽松。\(...\) 是 KaTeX 生态的标准行内定界符，作者写出即显式声明为公式。
//    漏判代价（公式退化成字面括号，如 (S_{k,t} = 1.0)）远高于误判，且实测真实文档中
//    30% 的行内公式因「无命令无上标」被漏判。故默认按公式处理，只在两种明确不是数学时
//    回退：inner 含中文（夹注，如 \(见附录\)）、含连续英文单词（散文，如 \(hello world\)）。
function looksLikeLatexMath(inner) {
  return /\\[a-zA-Z]+|\^/.test(inner);
}

// 行内 \(...\) 专用判定：默认是公式，仅排除「明显不是数学」的情形。
// 判定顺序有意如此——先认反斜杠命令：\text{max value}、\mathrm{drift} 这类命令里的
// 自然语言是公式内容的一部分，不能被后面的散文规则误杀。
// 注意不要复用块级的 looksLikeLatexMath——那会让 (k)、(T_S)、(F=5) 这类合法公式退化。
function looksLikeInlineLatexMath(inner) {
  const t = inner.trim();
  if (!t) return false;                                                   // \(\)
  if (/\\[a-zA-Z]+/.test(t)) return true;                                 // 显式 LaTeX 命令 → 公式
  if (/[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/.test(t)) return false;  // 中文/全角标点 → 夹注
  if (/[A-Za-z]{2,}[ \t]+[A-Za-z]{2,}/.test(t)) return false;             // 连续英文单词 → 散文
  return true;
}

function guardMathBlocks(content) {
  const placeholders = [];
  let result = '';
  let i = 0;
  const len = content.length;
  let inBacktick = false;
  let inDoubleBacktick = false;
  let inCodeBlock = false;
  let codeFenceCount = 0;
  let fenceChar = ''; // 开栏字符：'`' 或 '~'（同字符才能关栏，同 extractFootnotes 口径）
  let inCodeTag = false;

  while (i < len) {
    // 行内代码跨度不能跨行（CommonMark：backtick string 不能包含行结束符）：反引号状态
    // 必须是行局部的。全篇累积曾在某行游离的奇数反引号处翻转 inBacktick，使其后整篇
    // 「反引号内的 $...$」全部被误判为数学（2026-07-13 demo.md 审计：L963 转义表格的
    // \`` 未正确处理 → L1034 反引号内 $...$ 变 MATHBLOCK 占位 → remark 渲染成转义
    // <code> 后 restore 匹配不到 → 阅读模式残留 <!--MATHBLOCK_N--> 字面垃圾文本）。
    if (content[i] === '\n' || content[i] === '\r') {
      inBacktick = false;
      inDoubleBacktick = false;
      result += content[i];
      i++;
      continue;
    }

    // Track fenced code blocks (3+ backticks)
    if (content[i] === '`') {
      let btCount = 1;
      while (i + btCount < len && content[i + btCount] === '`') btCount++;
      if (btCount >= 3) {
        if (!inCodeBlock) {
          inCodeBlock = true;
          codeFenceCount = btCount;
          fenceChar = '`';
          result += content.substring(i, i + btCount);
          i += btCount;
          continue;
        } else if (fenceChar === '`' && btCount >= codeFenceCount) {
          inCodeBlock = false;
          fenceChar = '';
          result += content.substring(i, i + btCount);
          i += btCount;
          continue;
        }
      }
    }

    // Track tilde fences (~~~，行首判定)：原实现只认反引号围栏，~~~ 代码块内的
    // $$...$$ 会被误判成数学块占位、代码内容被毁（2026-11-15 代码块保真审计）。
    // 行首 = 全部前导字符是空格的行头；同字符同长度口径关栏，``` 块内的 ~~~ 字面量不翻转。
    if (content[i] === '~' && (i === 0 || (() => {
      let j = i - 1;
      while (j >= 0 && content[j] === ' ') j--;
      return j < 0 || content[j] === '\n' || content[j] === '\r';
    })())) {
      let tdCount = 1;
      while (i + tdCount < len && content[i + tdCount] === '~') tdCount++;
      if (tdCount >= 3) {
        if (!inCodeBlock) {
          inCodeBlock = true;
          codeFenceCount = tdCount;
          fenceChar = '~';
          result += content.substring(i, i + tdCount);
          i += tdCount;
          continue;
        } else if (fenceChar === '~' && tdCount >= codeFenceCount) {
          inCodeBlock = false;
          fenceChar = '';
          result += content.substring(i, i + tdCount);
          i += tdCount;
          continue;
        }
      }
    }

    // Inside fenced code block: skip all processing (including double-backtick)
    if (inCodeBlock) {
      result += content[i];
      i++;
      continue;
    }

    // Double backtick code span: ``...`` — toggle as a unit, not per-backtick
    if (content[i] === '`' && content[i + 1] === '`' && (i + 2 >= len || content[i + 2] !== '`')) {
      inDoubleBacktick = !inDoubleBacktick;
      result += '``';
      i += 2;
      continue;
    }

    // Track <code> and </code> tags
    const inAnyCode = inBacktick || inDoubleBacktick;
    if (!inAnyCode) {
      if (content.substring(i, i + 6) === '<code>') {
        inCodeTag = true;
        result += '<code>';
        i += 6;
        continue;
      }
      if (content.substring(i, i + 7) === '</code>') {
        inCodeTag = false;
        result += '</code>';
        i += 7;
        continue;
      }
    }

        // code 标签内的 <center> 等内容是 Markdown 行内代码，必须转义为文本，不能再次作为 HTML 标签。
        if (inCodeTag) {
          result += escapeHTML(content[i]);
          i++;
          continue;
        }

    // Inside double-backtick span: single backticks are content, not toggles
    if (inDoubleBacktick) {
      result += content[i];
      i++;
      continue;
    }

    // 反斜杠转义：`\` + ASCII 标点 = 字面字符（CommonMark）。只接管两个有状态机语义的
    // 定界符：`\`` 是字面反引号、不是代码定界符（绝不能翻转 inBacktick——demo.md L963
    // 转义表格的 \`` 曾在此翻转状态，污染其后整篇）；`\$` 是字面美元、不是数学开始。
    // 其余反斜杠（含 \( \[ 的 LaTeX 定界符、\\ 自身）仍走后续原有分支。
    if (content[i] === '\\' && i + 1 < len && (content[i + 1] === '`' || content[i + 1] === '$')) {
      result += content[i] + content[i + 1];
      i += 2;
      continue;
    }

    // Track inline backticks (single `)
    if (content[i] === '`') {
      inBacktick = !inBacktick;
      result += content[i];
      i++;
      continue;
    }

    // LaTeX 定界符 \(...\) / \[...\]：行内宽松、块级保守（判定差异见 looksLikeInlineLatexMath
    // 上方注释）。块级 v1.2.0 曾无条件支持，v1.2.2 因与 CommonMark 转义冲突——文献引用
    // \[J/OL\] 被误判为公式——而收紧。数学也可直接用 $ / $$（GitHub 同款语义）。
    else if (!inBacktick && content[i] === '\\' && content[i + 1] === '(') {
      // 行内 LaTeX：\( ... \) — 仅限单行，遇换行未闭合即回退字面量（与行内 $...$ 一致）。
      const start = i;
      let j = i + 2;
      let inner = null;
      while (j < len) {
        if (content[j] === '\n' || content[j] === '\r') break;
        if (content[j] === '\\' && content[j + 1] === ')') {
          inner = content.substring(start + 2, j);
          j += 2;
          break;
        }
        j++;
      }
      if (inner !== null && looksLikeInlineLatexMath(inner)) {
        const idx = placeholders.length;
        placeholders.push({ text: '$' + inner + '$', display: false });
        result += inlineMathPlaceholder(idx);
        i = j;
      } else {
        result += '\\(';
        i = start + 2;
      }
    } else if (!inBacktick && content[i] === '\\' && content[i + 1] === '[') {
      // 块级 LaTeX：\[ ... \] — LaTeX 中始终为 display math，可跨行（空行即断，避免吞后续段落）。
      const start = i;
      const lineNum = content.substring(0, start).split('\n').length;
      let j = i + 2;
      let inner = null;
      while (j + 1 < len) {
        if (content[j] === '\n' && (content[j + 1] === '\n' || content[j + 1] === '\r')) break;
        if (content[j] === '\\' && content[j + 1] === ']') {
          inner = content.substring(start + 2, j);
          j += 2;
          break;
        }
        j++;
      }
      if (inner !== null && looksLikeLatexMath(inner)) {
        const idx = placeholders.length;
        placeholders.push({ text: '$$' + inner + '$$', display: true, line: lineNum });
        const newlineCount = (inner.match(/\n/g) || []).length;
        result += '<div class="math-placeholder" data-math-idx="' + idx + '" data-source-line="' + lineNum + '"></div>';
        for (let n = 0; n < newlineCount; n++) { result += '\n'; }
        i = j;
      } else {
        result += '\\[';
        i = start + 2;
      }
    } else if (content[i] === '$' && i + 1 < len && content[i + 1] === '$') {
      // Display math: $$...$$ — 仅在块级起点（行首或引用前缀后）触发；行内 $$ 一律当字面量，避免跨段配对
      const atBlockStart = isAtBlockStart(content, i);
      if (!atBlockStart) {
        result += '$$';
        i += 2;
        continue;
      }
      const start = i;
      const lineNum = content.substring(0, start).split('\n').length;
      i += 2;
      let foundEnd = false;
      while (i + 1 < len) {
        // 跨空行（\n\n）即停止配对并回退为字面量，避免块级 $$ 吞掉后续段落/列表/引用内容
        if (content[i] === '\n' && (content[i + 1] === '\n' || content[i + 1] === '\r')) {
          break;
        }
        if (content[i] === '$' && content[i + 1] === '$') {
          i += 2;
          const mathBlock = content.substring(start, i);
          const idx = placeholders.length;
          placeholders.push({ text: mathBlock, line: lineNum, display: true });
          const mathContent = content.substring(start, i);
          const newlineCount = (mathContent.match(/\n/g) || []).length;
          result += '<div class="math-placeholder" data-math-idx="' + idx + '" data-source-line="' + lineNum + '"></div>';
          for (let n = 0; n < newlineCount; n++) { result += '\n'; }
          foundEnd = true;
          break;
        }
        i++;
      }
      if (!foundEnd) {
        result += '$$';
        i = start + 2;
      }
    } else if (!inBacktick && content[i] === '$' && i + 1 < len && content[i + 1] !== '\n' && content[i + 1] !== '\r' && content[i + 1] !== '$' && content[i + 1] !== '`' && content[i + 1] !== '<') {
      // Inline math: $...$ — 允许前后带空格，但前后都带空格且内容不像数学时保守拒绝，
      // 避免把 "$ 100 $" 这类货币文本当成公式。
      const start = i;
      i += 1;
      let foundEnd = false;
      while (i < len) {
        // 遇到「真正的 HTML 标签」时立即中断：避免 $...$ 跨 <td></td> 等原始 HTML 标签配对，
        // 把 table 单元格之间的 $ 破坏成字面量（KaTeX 在 DOM 阶段仍会分别渲染单元格内公式）。
        // 不能只判断 `<` + 字母/斜杠：数学比较 `k<j`、`a<b` 会被误判为标签开头而提前 break，
        // 导致 $ 不配对、下标被 Markdown 解析成强调（2026-11-19 用户复现 \sum_{k<j} 公式失效）。
        // 标签名含 `:`（Office 命名空间 <o:p>/<w:t>、<svg:path>）；漏掉会让公式吞标签、
        // 转义成可见字面量。前瞻窗口限定 512 字符：`[^>]*` 在无 `>` 时会扫到文末并回溯，
        // 未闭合 `$` + 大量 `a<b` 时退化为 O(n²)（160KB 实测 7s）。真实标签很少超此长度。
        if (content[i] === '<') {
          const tagEnd = Math.min(len, i + 512);
          if (/^<\/?[A-Za-z][A-Za-z0-9:-]*(?:\s[^>]*)?\/?>/.test(content.slice(i, tagEnd))) {
            break;
          }
        }
        if (content[i] === '$') {
          const inner = content.substring(start + 1, i);
          const prev = content[i - 1];
          const closePrevIsSpace = prev === ' ' || prev === '\n' || prev === '\r' || prev === '\t';
          // 闭合 $ 前是空白且 inner 不像数学：认为这是文本边界，当前开 $ 不成对。
          if (closePrevIsSpace && !looksLikeMath(inner)) {
            break;
          }
          // 不成对/跨行一律不当公式。
          // | 两侧紧邻空白（" | "）只在表格行上才视为列分隔符，保守拒绝（否则占位符
          // 会吃掉分隔符、把表格结构打散）；段落里的 p(x | z) 属合法条件概率，放行。
          // 紧邻非空白（如 P(A|B)、k|z）无论在哪都是合法数学符号。
          let reject = /[\n\r]/.test(inner);
          if (!reject && inner.includes('|') && /(?:^|\s)\|(?:\s|$)/.test(inner) && isTableRowLine(content, start)) {
            reject = true;
          }
          if (!reject) {
            i += 1;
            const mathBlock = content.substring(start, i);
            const idx = placeholders.length;
            placeholders.push({ text: mathBlock, display: false });
            result += inlineMathPlaceholder(idx);
            foundEnd = true;
            break;
          }
        }
        i++;
      }
      if (!foundEnd) {
        result += '$';
        i = start + 1;
      }
    } else {
      result += content[i];
      i++;
    }
  }
  return { content: result, placeholders };
}

// Obsidian 风格图片嵌入：![[图片路径]] 以及 ![[图片路径|600]]（等比例宽度）、
// ![[图片路径|600x400]]（宽×高）。仅当路径以图片扩展名结尾时识别为图片；
// 非图片的 ![[note.md]]（笔记嵌入）、无 ! 的 [[link]] 一律原样保留（最小可用范围：只显示图片）。
// 路径按笔记目录相对解析（与 ![](路径) 完全一致），真图显示交由 image-processor 的 processImages。
// 与 math/alert 同构：预处理替换为占位注释，后处理还原为 <img>；源码中的 ![[ ]] 原样不动（不影响保存）。
const WIKILINK_IMAGE_EXT_RE = /\.(png|jpe?g|gif|bmp|svg|webp|avif|ico)$/i;

function guardWikilinkImages(content) {
  const embeds = [];
  let result = '';
  let i = 0;
  const len = content.length;
  let inBacktick = false;
  let inDoubleBacktick = false;
  let inCodeBlock = false;
  let codeFenceCount = 0;
  let inCodeTag = false;

  while (i < len) {
    // 围栏代码块（3+ 反引号）
    if (content[i] === '`') {
      let btCount = 1;
      while (i + btCount < len && content[i + btCount] === '`') btCount++;
      if (btCount >= 3) {
        if (!inCodeBlock) {
          inCodeBlock = true;
          codeFenceCount = btCount;
          result += content.substring(i, i + btCount);
          i += btCount;
          continue;
        } else if (btCount >= codeFenceCount) {
          inCodeBlock = false;
          result += content.substring(i, i + btCount);
          i += btCount;
          continue;
        }
      }
    }

    // 围栏代码块内：原样跳过（含双反引号），不处理 wikilink 图片
    if (inCodeBlock) {
      result += content[i];
      i++;
      continue;
    }

    // 双反引号行内代码 ``...``
    if (content[i] === '`' && content[i + 1] === '`' && (i + 2 >= len || content[i + 2] !== '`')) {
      inDoubleBacktick = !inDoubleBacktick;
      result += '``';
      i += 2;
      continue;
    }

    // 追踪 <code> / </code>
    const inAnyCode = inBacktick || inDoubleBacktick;
    if (!inAnyCode) {
      if (content.substring(i, i + 6) === '<code>') {
        inCodeTag = true;
        result += '<code>';
        i += 6;
        continue;
      }
      if (content.substring(i, i + 7) === '</code>') {
        inCodeTag = false;
        result += '</code>';
        i += 7;
        continue;
      }
    }

    // <code> 标签内：当文本原样跳过
    if (inCodeTag) {
      result += content[i];
      i++;
      continue;
    }

    // 双反引号内：单反引号是内容，不切换状态
    if (inDoubleBacktick) {
      result += content[i];
      i++;
      continue;
    }

    // 行内单反引号
    if (content[i] === '`') {
      inBacktick = !inBacktick;
      result += content[i];
      i++;
      continue;
    }

    // 任意行内代码区内：原样输出（上方分支已覆盖，这里兜底）
    if (inBacktick) {
      result += content[i];
      i++;
      continue;
    }

    // 检测 ![[ 图片嵌入
    if (content[i] === '!' && content[i + 1] === '[' && content[i + 2] === '[') {
      let j = i + 3;
      let found = -1;
      while (j + 1 < len) {
        if (content[j] === ']' && content[j + 1] === ']') { found = j; break; }
        if (content[j] === '\n') break; // 跨段即放弃，避免吞掉后续内容
        j++;
      }
      if (found !== -1) {
        const inner = content.substring(i + 3, found);
        const bar = inner.lastIndexOf('|');
        let path = inner, spec = '';
        if (bar !== -1) { path = inner.substring(0, bar); spec = inner.substring(bar + 1); }
        path = path.trim();
        if (WIKILINK_IMAGE_EXT_RE.test(path)) {
          const lineNum = content.substring(0, i).split('\n').length;
          let width = null, height = null, alt = null;
          if (spec) {
            const sizeM = spec.trim().match(/^(\d+)(?:x(\d+))?$/i);
            if (sizeM) { width = sizeM[1]; height = sizeM[2] || null; }
            else { alt = spec.trim(); } // 非数字后缀 → 作为 alt 文本（Obsidian 行为）
          }
          if (!alt) {
            const base = path.split(/[/\\]/).pop();
            alt = base ? base.replace(/\.[^.]+$/, '') : '';
          }
          const idx = embeds.length;
          embeds.push({ path, width, height, alt, line: lineNum });
          result += '<!--WIKIIMG_' + idx + '-->';
          i = found + 2;
          continue;
        }
      }
    }

    result += content[i];
    i++;
  }
  return { content: result, embeds };
}

// 把 ![[图片]] 占位注释还原为 <img>。属性值经 escapeHTML 编码（含 " 与 &），
// 由下游 sanitizeHTML 保留 width/height/src，processImages 负责按笔记目录读盘显示。
function restoreWikilinkImages(html, embeds) {
  if (!embeds || embeds.length === 0) return html;
  let result = html;
  for (let idx = embeds.length - 1; idx >= 0; idx--) {
    const e = embeds[idx];
    const marker = '<!--WIKIIMG_' + idx + '-->';
    if (result.indexOf(marker) === -1) continue;
    let attrs = 'src="' + escapeHTML(e.path) + '" alt="' + escapeHTML(e.alt || '') + '"';
    if (e.width) attrs += ' width="' + e.width + '"';
    if (e.height) attrs += ' height="' + e.height + '"';
    result = result.split(marker).join('<img ' + attrs + '>');
  }
  return result;
}

// Convert GitHub-style math fences (```math / ```latex / ```tex) into $$...$$ blocks
// so they flow through the existing KaTeX (processMath) pipeline. This keeps TizuMark
// behavior aligned with GitHub/Gitee: the fence body is rendered as block math without
// requiring $$ delimiters inside (matches GitHub's ```math documentation).
function convertMathFences(content) {
  const lines = content.split('\n');
  const out = [];
  let i = 0;
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  const body = [];
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!inFence) {
      const open = trimmed.match(/^(`{3,}|~{3,})\s*(math|latex|tex)\s*$/i);
      if (open) {
        inFence = true;
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        body.length = 0;
        i++;
        continue;
      }
      out.push(line);
      i++;
      continue;
    }
    const close = trimmed.match(/^(`{3,}|~{3,})\s*$/);
    if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) {
      out.push('$$');
      for (const b of body) out.push(b);
      out.push('$$');
      inFence = false;
      i++;
      continue;
    }
    body.push(line);
    i++;
  }
  // Unterminated fence: emit as $$ block anyway so it still renders (not raw code)
  if (inFence) {
    out.push('$$');
    for (const b of body) out.push(b);
    out.push('$$');
  }
  return out.join('\n');
}

// Convert > [!TYPE] alerts to placeholders, let unified handle markdown inside
function getAlertType(line) {
  const lower = line.toLowerCase();
  if (lower.startsWith('> [!info]') || lower.startsWith('> [!note]')) return 'note';
  if (lower.startsWith('> [!tip]')) return 'tip';
  if (lower.startsWith('> [!important]')) return 'important';
  if (lower.startsWith('> [!warning]')) return 'warning';
  if (lower.startsWith('> [!caution]')) return 'caution';
  return null;
}

function getAlertTitleHTML(type, customTitle) {
  // callout 图标统一使用 Lucide（内联 SVG，currentColor 继承各类型主题色）。
  // note→sticky-note / tip→lightbulb / important→info / warning→triangle-alert / caution→octagon-alert
  //（Lucide 规范名：triangle-alert / octagon-alert，旧名 alert-triangle / alert-octagon 为 alias）
  const icons = {
    note: '<svg class="alert-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 9a2.4 2.4 0 0 0-.706-1.706l-3.588-3.588A2.4 2.4 0 0 0 15 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2z"/><path d="M15 3v5a1 1 0 0 0 1 1h5"/></svg>',
    tip: '<svg class="alert-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/></svg>',
    important: '<svg class="alert-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>',
    warning: '<svg class="alert-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
    caution: '<svg class="alert-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 16h.01"/><path d="M12 8v4"/><path d="M15.312 2a2 2 0 0 1 1.414.586l4.688 4.688A2 2 0 0 1 22 8.688v6.624a2 2 0 0 1-.586 1.414l-4.688 4.688a2 2 0 0 1-1.414.586H8.688a2 2 0 0 1-1.414-.586l-4.688-4.688A2 2 0 0 1 2 15.312V8.688a2 2 0 0 1 .586-1.414l4.688-4.688A2 2 0 0 1 8.688 2z"/></svg>'
  };
  const titles = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' };
  // customTitle 为用户在 > [!TYPE] 后写的自定义标题；标题按纯文本渲染，需转义防 XSS
  let label = titles[type] || type;
  if (customTitle) {
    label = customTitle.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  return '<div class="alert-title">' + (icons[type] || '') + label + '</div>';
}

function convertAlerts(content) {
  const lines = content.split('\n');
  const result = [];
  const alertBlocks = [];
  let i = 0;
  let inCodeBlock = false;
  let fenceCh = '';
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      // 围栏字符感知（同 extractFootnotes）：``` 块只能被 ``` 关、~~~ 块只能被 ~~~ 关，
      // 否则代码块内容里的另一种围栏字面量会把状态翻转错（如 markdown 示例代码块）。
      // 同时支持 ~~~ 波浪线围栏：原先只认 ```，~~~ 代码块内的 > [!NOTE] 字面量会被误转成提示块。
      if (!inCodeBlock) {
        inCodeBlock = true;
        fenceCh = trimmed[0];
      } else if (trimmed.startsWith(fenceCh)) {
        inCodeBlock = false;
        fenceCh = '';
      }
      result.push(line);
      i++;
      continue;
    }
    if (inCodeBlock) {
      result.push(line);
      i++;
      continue;
    }
    const alertType = getAlertType(line);
    if (alertType) {
      // 解析自定义标题：> [!TYPE] 标题文本（[!TYPE] 之后到行尾的内容，去前导空白即标题）
      let customTitle = null;
      const titleMatch = line.match(/^\s*>\s*\[!\w+\]\s*(.*)$/i);
      if (titleMatch && titleMatch[1].trim()) {
        customTitle = titleMatch[1].trim();
      }
      const contentLines = [];
      i++;
      while (i < lines.length && lines[i].startsWith('>')) {
        let stripped = lines[i];
        if (stripped.startsWith('> ')) stripped = stripped.substring(2);
        else if (stripped.startsWith('>')) stripped = stripped.substring(1);
        contentLines.push(stripped);
        i++;
      }
      const idx = alertBlocks.length;
      alertBlocks.push({ type: alertType, title: customTitle, content: contentLines.join('\n') });
      // 将 END 标记附着到最后一行内容末尾，避免增加额外行
      if (contentLines.length > 0) {
        contentLines[contentLines.length - 1] += '<!--ALERTBLOCK_' + idx + '_END-->';
        result.push('<!--ALERTBLOCK_' + idx + '-->');
        result.push(contentLines.join('\n'));
      } else {
        // 空提示块（`> [!TYPE]` 后面没有内容行）：两端标记必须**成对**输出。
        // restoreAlerts 要求 startPos/endPos 同时命中，缺 END 会把整块丢弃 —— 预览里只写
        // 一行的 `> [!NOTE]` 会凭空消失；WYSIWYG 编辑态「上段只有标记行」（光标停在紧跟
        // 标记行的第一行正文上）同样因此渲染不出标题行（用户 2026-10-25 截图：编辑态
        // 提示块没有「Note」标题、与渲染态结构不一致）。
        result.push('<!--ALERTBLOCK_' + idx + '-->');
        result.push('<!--ALERTBLOCK_' + idx + '_END-->');
      }
    } else {
      result.push(line);
      i++;
    }
  }
  return { content: result.join('\n'), alertBlocks };
}

function restoreAlerts(html, alertBlocks) {
  if (alertBlocks.length === 0) return html;
  let result = html;
  for (let idx = alertBlocks.length - 1; idx >= 0; idx--) {
    const block = alertBlocks[idx];
    const startMarker = '<!--ALERTBLOCK_' + idx + '-->';
    const endMarker = '<!--ALERTBLOCK_' + idx + '_END-->';
    const startPos = result.indexOf(startMarker);
    const endPos = result.indexOf(endMarker);
    if (startPos !== -1 && endPos !== -1) {
      const before = result.substring(0, startPos);
      const inner = result.substring(startPos + startMarker.length, endPos);
      const after = result.substring(endPos + endMarker.length);
      const titleHTML = getAlertTitleHTML(block.type, block.title);
      result = before + '<div class="alert alert-' + block.type + '">' + titleHTML + '<div class="alert-content">' + inner + '</div></div>' + after;
    }
  }
  return result;
}

// Convert definition lists
// 为 <dl>/<dt>/<dd> 添加 data-source-line，确保滚动同步能映射到这些元素
// 注意：本函数在 remark 解析【之前】对源文本做行级改写，必须有围栏状态跟踪——
// 否则代码块内以 ": " 开头的行（bash 的 : "${VAR:?msg}" 参数展开等）会被误改写成
// <dl> 字面文本，顶格合法围栏的内容被毁（代码块里出现转义的 <dl><dt> 标记），
// 围栏行写歪（行首 >3 空格/不可见空白）时更会把内容炸成真正的定义列表结构。
// 围栏判定按 trim：行首缩进超过 3 空格（CommonMark 中已是缩进代码块）或夹带
// 不间断空格时围栏本会失效，这里仍视其为围栏边界，宁可漏改写也不误改写。
function convertDefLists(content) {
  const lines = content.split('\n');
  const result = [];
  let i = 0;
  let inCodeBlock = false;
  let fenceCh = '';
  while (i < lines.length) {
    const line = lines[i];
    const t = line.trim();
    if (t.startsWith('```') || t.startsWith('~~~')) {
      // 围栏字符感知（同 extractFootnotes）：``` 块只能被 ``` 关、~~~ 只能被 ~~~ 关，
      // 防止代码块内的另一种围栏字面量把状态翻转错。
      if (!inCodeBlock) {
        inCodeBlock = true;
        fenceCh = t[0];
      } else if (t.startsWith(fenceCh)) {
        inCodeBlock = false;
        fenceCh = '';
      }
      result.push(line);
      i++;
      continue;
    }
    if (inCodeBlock) {
      result.push(line);
      i++;
      continue;
    }
    const trimmed = line.trim();
    // Check if next line starts with ": " (definition)
    if (i + 1 < lines.length) {
      const next = lines[i + 1];
      if ((next.startsWith(': ') || next === ':') &&
          trimmed !== '' &&
          !trimmed.startsWith('#') &&
          !trimmed.startsWith('-') &&
          !trimmed.startsWith('*') &&
          !trimmed.startsWith('>') &&
          !trimmed.startsWith('|') &&
          !trimmed.startsWith('`') &&
          !trimmed.startsWith('[') &&
          !trimmed.startsWith('<') &&
          !trimmed.startsWith('!')) {
        const dlLine = i + 1;
        const firstIdx = result.length; // 第一个 dt/dd 在 result 中的索引
        while (i < lines.length && !lines[i].trim().startsWith('#') && !lines[i].trim().startsWith('>') &&
               lines[i].trim() !== '' && !lines[i].trim().startsWith('|') &&
               !lines[i].trim().startsWith('`')) {
          const termLine = i + 1;
          const term = lines[i];
          result.push('<dt data-source-line="' + termLine + '">' + term + '</dt>');
          i++;
          while (i < lines.length && (lines[i].startsWith(': ') || lines[i] === ':')) {
            const defLine = i + 1;
            let def = lines[i];
            if (def.startsWith(': ')) def = def.substring(2);
            else if (def === ':') def = '';
            result.push('<dd data-source-line="' + defLine + '">' + def + '</dd>');
            i++;
          }
        }
        // 将 <dl> 前置到第一个 dt/dd，将 </dl> 后置到最后一行，避免增加额外行
        if (result.length > firstIdx) {
          result[firstIdx] = '<dl data-source-line="' + dlLine + '">' + result[firstIdx];
          result[result.length - 1] += '</dl>';
        }
        continue;
      }
    }
    result.push(line);
    i++;
  }
  return result.join('\n');
}

// Convert container-embedded GFM tables (lazy continuation)
// e.g., > text\n| a | b |\n| - | - |\n| 1 | 2 |
// Converts to HTML <table> before unified pipeline so remark doesn't miss them
function convertContainerTables(content) {
  const lines = content.split('\n');
  const result = [];
  let i = 0;
  let inCodeBlock = false;
  // 容器上下文（块引用 / 列表）懒续状态：遇到显式带前缀的行进入，空行退出
  let inContainer = false;
  let curContainerPrefix = '';

  while (i < lines.length) {
    const line = lines[i];

    if (/^ {0,3}(```|~~~)/.test(line)) {
      inCodeBlock = !inCodeBlock;
      inContainer = false;
      curContainerPrefix = '';
      result.push(line);
      i++;
      continue;
    }
    if (inCodeBlock) {
      result.push(line);
      i++;
      continue;
    }

    const sp = stripContainerPrefix(line);
    // 更新容器状态：空行打破懒续；显式带容器前缀的行刷新前缀并进入容器；
    // 其余情况（非空、无容器前缀 → 懒续）保持容器状态不变
    if (line.trim() === '') {
      inContainer = false;
      curContainerPrefix = '';
    } else if (sp.prefix.trim() !== '') {
      inContainer = true;
      curContainerPrefix = sp.prefix;
    }

    if (i + 1 < lines.length) {
      const spNext = stripContainerPrefix(lines[i + 1]);
      if (isTableRow(sp.body) && isTableSep(spNext.body)) {
        const prevIdx = prevNonBlankLine(lines, i - 1);
        // 触发条件（任一满足即转换）：
        //  1) 当前处于容器上下文（块引用/列表懒续，或本行本身带容器前缀）→ 表格在容器内
        //  2) 紧邻上一行非空（无空行分隔）→ 修复"文字段 + 表格紧挨"不渲染表格。
        //  说明：GFM 表格需与上文用空行分隔，remark-gfm 对"无空行紧接的表格"不会识别，
        //  此处统一转为 HTML；有空行分隔的表格由 remark-gfm 正常处理，不重复转换。
        const inContainerCtx = inContainer || sp.prefix.trim() !== '';
        const adjacentNoBlank = prevIdx !== -1 && prevIdx === i - 1;
        if (inContainerCtx || adjacentNoBlank) {
          const tableLines = [sp.body, spNext.body];
          let j = i + 2;
          while (j < lines.length) {
            const s = stripContainerPrefix(lines[j]);
            if (isTableRow(s.body)) {
              tableLines.push(s.body);
              j++;
            } else {
              break;
            }
          }
          const tableHtml = gfmTableToHtml(tableLines);
          // 容器内表格加回前缀（> / 列表符），确保 <table> 仍位于容器内；
          // 顶层段落紧随的表格则不加前缀，直接作为顶层表格渲染。
          const prefix = sp.prefix.trim() !== '' ? sp.prefix : (inContainer ? curContainerPrefix : '');
          const prefixedHtml = prefix
            ? tableHtml.split('\n').map(l => l === '' ? l : prefix + l).join('\n')
            : tableHtml;
          result.push(prefixedHtml);
          i = j;
          continue;
        }
      }
    }

    result.push(line);
    i++;
  }

  return result.join('\n');
}

function isContainerLine(line) {
  const t = line.trimStart();
  return /^>/.test(t) || /^[-*+]\s/.test(t) || /^\d+[.)]\s/.test(t);
}

function isTableRow(line) {
  return /^\|.+\|$/.test(line.trim());
}

function isTableSep(line) {
  const t = line.trim();
  return /^\|[-:| ]+\|$/.test(t) && /---/.test(t);
}
function stripContainerPrefix(line) {
  const m = line.match(/^(\s*(?:>\s*)*)([\s\S]*)$/);
  return { prefix: m[1], body: m[2] };
}

function prevNonBlankLine(lines, startIdx) {
  for (let i = startIdx; i >= 0; i--) {
    if (lines[i].trim() !== '') return i;
  }
  return -1;
}

function gfmTableToHtml(tableLines) {
  const allLines = tableLines.map(l => l.trim());
  const headerLine = allLines[0];
  const sepLine = allLines[1];
  const dataLines = allLines.slice(2).filter(l => l !== '');

  const headerCells = headerLine.split('|').filter((c, i, a) => i > 0 && i < a.length - 1);
  const colCount = headerCells.length;

  const sepCells = sepLine.split('|').filter((c, i, a) => i > 0 && i < a.length - 1);
  const aligns = sepCells.map(cell => {
    const t = cell.trim();
    if (t.startsWith(':') && t.endsWith(':')) return 'center';
    if (t.endsWith(':')) return 'right';
    if (t.startsWith(':')) return 'left';
    return null;
  });

  let html = '<table>\n<thead>\n<tr>\n';
  for (let ci = 0; ci < colCount; ci++) {
    const align = aligns[ci] || null;
    html += '<th' + (align ? ' style="text-align:' + align + '"' : '') + '>' + renderCellContent(headerCells[ci].trim()) + '</th>\n';
  }
  html += '</tr>\n</thead>\n';

  if (dataLines.length > 0) {
    html += '<tbody>\n';
    for (const row of dataLines) {
      const cells = row.split('|').filter((c, i, a) => i > 0 && i < a.length - 1);
      html += '<tr>\n';
      for (let ci = 0; ci < colCount; ci++) {
        const cell = ci < cells.length ? cells[ci].trim() : '';
        html += '<td>' + renderCellContent(cell) + '</td>\n';
      }
      html += '</tr>\n';
    }
    html += '</tbody>\n';
  }

  html += '</table>';
  return html;
}

function renderCellContent(text) {
  // guardMathBlocks 的数学占位符是受控内联 HTML，不是用户文本：行内 $...$ 发射
  // <span><!--MATHBLOCK_N--></span>；div 形态 <div class="math-placeholder" ...></div>
  // 今日也会出现在单行单元格——$$ 分支有 isAtBlockStart 校验，但 \[...\] 分支无块级
  // 起点校验、行中即发射（评审实证），故 div 摘取是活代码而非防御分支。
  // escapeHTML 会把占位符整体转义成 &lt;span&gt;&lt;!--MATHBLOCK_N--&gt;...，
  // restoreMathBlocks 按原始标记匹配不到 → 容器内表格（本函数为 HTML 直转路径，单元格
  // 不走 remark 行内解析）的公式位置残留占位符字面文本（用户 MOT 笔记实测：引用块内
  // 表格 $...$ 不渲染）。
  // 处理：先摘出占位符换成 NUL 哨兵（escapeHTML 与粗体/斜体/链接/行内代码改写都不碰
  // \x00），所有改写完成后**最后**放回原始形态——这是排序的实际不变量：即使哨兵被卷进
  // 行内代码捕获（转义反引号场景），末趟替换也能找回。restore 阶段统一还原，下游
  // KaTeX 与段落路径同口径。
  // 已知口径（与段落路径一致）：用户键入的标记串（如字面 <span><!--MATHBLOCK_0--></span>）
  // 会被当作受控占位符放行不转义——惰性 HTML，无新增注入面。
  const mathTokens = [];
  const work = text.replace(
    /<span><!--MATHBLOCK_\d+--><\/span>|<div class="math-placeholder" data-math-idx="\d+" data-source-line="\d+"><\/div>/g,
    (m) => {
      mathTokens.push(m);
      return '\x00MATH' + (mathTokens.length - 1) + '\x00';
    }
  );

  let result = escapeHTML(work);

  const codeSpans = [];
  result = result.replace(/`(.+?)`/g, (m, code) => {
    const idx = codeSpans.length;
    codeSpans.push(code);
    return '%%CODE' + idx + '%%';
  });

  // 还原换行标签（escapeHTML 后为 &lt;br&gt;），覆盖 <br>/<BR>/<br/>/<br /> 变体；
  // 放在行内代码占位之后，保证行内代码里的 <br> 保持字面显示。
  result = result.replace(/&lt;(br\s*\/?)&gt;/gi, '<$1>');

  result = result
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/~~(.+?)~~/g, '<del>$1</del>')
    .replace(/\[(.+?)\]\((.+?)\)/g, '<a href="$2">$1</a>');

  result = result.replace(/%%CODE(\d+)%%/g, (m, idx) => {
    const code = codeSpans[parseInt(idx)];
    // 哨兵形状的用户文本（无对应真实代码跨度）原样放行，不产出 undefined
    return code === undefined ? m : '<code>' + code + '</code>';
  });

  // 放回数学占位符原始形态（最后执行，见函数头注释的不变量说明）。
  // 索引越界的哨兵形状用户文本原样放行，不产出 undefined；索引恰好命中真实占位符的
  // 错位替换属哨兵方案固有碰撞（同 %%CODE 类），触发需用户文本含字面 NUL 字节，概率趋零。
  result = result.replace(/\x00MATH(\d+)\x00/g, (m, i) => mathTokens[parseInt(i)] ?? m);

  return result;
}

// ============================================================
// 宽松删除线预处理（2026-11-17 用户确认「预览放宽」方案）
//
// GitHub GFM 对删除线闭合 ~~ 有 flanking 要求：闭合侧左侧是空白，或左侧是标点
// 且右侧不是空白/标点时，remark-gfm 拒绝配对、原样显示 ~~（如「~~测试，~~你好」
// 「~~测试 ~~你好」「测试~~，~~你好」）。用户要求应用内预览放宽：恰好 2 波浪
// 左右配对成功、内容非空即改写成 <del> 原生 HTML，预览/导出统一渲染。
//
// 口径：
// - 围栏跟踪（trim 判定 + 字符感知，同 convertDefLists）：代码块内一字不动。
// - 行内代码 span（反引号 run 配对）内的波浪不动。
// - 配对 = 同一行内两个「恰好 2 个波浪」的 run（run 是连续波浪的极大匹配；
//   3+ 波浪是围栏语义/字面量绝不参与，与 remark-gfm singleTilde:false 口径一致）。
// - 两侧 flanking 全部通过（remark 本来就会渲染）→ 不动，保持 remark 原生路径。
// - 任一侧 flanking 失败 → 整对改写为 <del>内容</del>（行内 HTML 原样放行，
//   内容仍走 remark 行内解析，粗体/链接等照常生效）。
// - 单行处理：跨行配对不受影响，仍按 GitHub 行为。
// ============================================================
function _strikeIsWS(ch) { return ch === undefined || /\s/.test(ch); }
function _strikeIsPunct(ch) {
  // CommonMark 口径：Unicode P（标点）+ S（符号）类都算「标点」，覆盖全角标点
  return ch !== undefined && /[\p{P}\p{S}]/u.test(ch);
}
function relaxStrikeLine(line) {
  // 先定位行内代码 span（反引号 run 等长配对），span 内的波浪不参与
  const codeSpans = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === '`') {
      let n = 0;
      while (i + n < line.length && line[i + n] === '`') n++;
      let j = i + n, close = -1;
      while (j < line.length) {
        if (line[j] === '`') {
          let m = 0;
          while (j + m < line.length && line[j + m] === '`') m++;
          if (m === n) { close = j; j += m; break; }
          j += m;
        } else j++;
      }
      codeSpans.push([i, close === -1 ? line.length : close + n]);
      i = close === -1 ? line.length : close + n;
    } else i++;
  }
  const inCode = (pos) => {
    for (const [s, e] of codeSpans) if (pos >= s && pos < e) return true;
    return false;
  };

  // 收集所有「恰好 2 波浪」run 的起点（极大匹配，行内代码内跳过）
  const runs = [];
  i = 0;
  while (i < line.length) {
    if (line[i] === '~' && !inCode(i)) {
      let n = 0;
      while (i + n < line.length && line[i + n] === '~') n++;
      if (n === 2) runs.push(i);
      i += n;
    } else i++;
  }
  if (runs.length < 2) return line;

  // 左到右配对，flanking 失败的对改写成 <del>
  let result = '';
  let copied = 0;
  let k = 0;
  while (k + 1 < runs.length) {
    const openS = runs[k];
    const closeS = runs[k + 1];
    const inner = line.slice(openS + 2, closeS);
    if (inner.length > 0) {
      const beforeOpen = openS > 0 ? line[openS - 1] : undefined;
      const afterOpen = line[openS + 2];
      const beforeClose = inner[inner.length - 1];
      const afterClose = closeS + 2 < line.length ? line[closeS + 2] : undefined;
      // opener left-flanking：后非空白，且（后非标点 或 前是空白/标点/行首）
      const openLF = !_strikeIsWS(afterOpen) &&
        (!_strikeIsPunct(afterOpen) || _strikeIsWS(beforeOpen) || _strikeIsPunct(beforeOpen));
      // closer right-flanking：前非空白，且（前非标点 或 后是空白/标点/行尾）
      const closeRF = !_strikeIsWS(beforeClose) &&
        (!_strikeIsPunct(beforeClose) || _strikeIsWS(afterClose) || _strikeIsPunct(afterClose));
      if (!openLF || !closeRF) {
        result += line.slice(copied, openS) + '<del>' + inner + '</del>';
        copied = closeS + 2;
        k += 2;
        continue;
      }
    }
    k += 1; // 这一对留给 remark 原生处理（或无法配对），继续尝试后续对
  }
  if (copied === 0) return line;
  result += line.slice(copied);
  return result;
}
function relaxStrikethrough(content) {
  if (!content || content.indexOf('~~') === -1) return content;
  const lines = content.split('\n');
  let inCodeBlock = false;
  let fenceCh = '';
  const out = lines.map((line) => {
    const t = line.trim();
    if (t.startsWith('```') || t.startsWith('~~~')) {
      // 围栏字符感知（同 convertDefLists）：``` 只能被 ``` 关、~~~ 只能被 ~~~ 关
      if (!inCodeBlock) {
        inCodeBlock = true;
        fenceCh = t[0];
      } else if (t.startsWith(fenceCh)) {
        inCodeBlock = false;
        fenceCh = '';
      }
      return line;
    }
    if (inCodeBlock) return line;
    return relaxStrikeLine(line);
  });
  return out.join('\n');
}

// Extract abbreviations and hide from output
function extractAbbreviations(content) {
  const abbrs = [];
  const lines = content.split('\n');
  const result = [];
  // 围栏状态跟踪：缩写定义行（*[ABBR]: def）只在围栏外提取。
  // 无跟踪时代码块内的字面量会被偷走（行清空 + 注入 abbr-data），代码内容被毁。
  // 围栏判定按 trim（同 convertDefLists）：歪围栏（行首 >3 空格/不可见空白）也视为边界。
  let inCodeBlock = false;
  let abbrFenceCh = '';
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith('```') || t.startsWith('~~~')) {
      // 围栏字符感知（同 convertDefLists）：``` 只能被 ``` 关、~~~ 只能被 ~~~ 关
      if (!inCodeBlock) {
        inCodeBlock = true;
        abbrFenceCh = t[0];
      } else if (t.startsWith(abbrFenceCh)) {
        inCodeBlock = false;
        abbrFenceCh = '';
      }
      result.push(line);
      continue;
    }
    if (!inCodeBlock && line.startsWith('*[')) {
      const bracketEnd = line.indexOf(']: ');
      if (bracketEnd !== -1) {
        const term = line.substring(2, bracketEnd);
        const def = line.substring(bracketEnd + 3);
        if (term.trim() !== '') {
          abbrs.push([term, def]);
        }
        result.push(''); // hide abbreviation definition
        continue;
      }
    }
    result.push(line);
  }
  return { content: result.join('\n'), abbreviations: abbrs };
}

// ---- post-processing ----

function escapeHTML(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
}

function decodeHtmlEntities(s) {
  // 把数学块里用户写的 HTML 实体（&lt; &gt; &amp; 等）先还原成真实字符，
  // 再经 escapeHTML 重新编码为合法 HTML，避免 &lt; 被二次转义成 &amp;lt;。
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, '\u00A0');
}

function restoreMathBlocks(html, placeholders) {
  // 单趟正则替换：旧实现逐占位符 split/join 全文扫描 O(n·m)——
  // 公式密集文档（63KB/4000 行内公式）仅 restore 差值 ≈1s，万级公式 2.4s+，且渲染在
  // 击键路径同步执行。改单趟 O(n)：一次 replace 同时处理三种标记形态。
  // 形态与发射点逐字节耦合（改一处须同步）：div 形态 = guardMathBlocks div 分支
  // （:478/:509），span/裸形态 = inlineMathPlaceholder（:249）。renderCellContent 的
  // 摘取正则（renderMarkdown 内 md2 单元格路径）认领同两形态，放回原始串后回到本函数。
  // 行为与旧实现逐字节等价的安全网：test/unified-renderer.test.cjs「restoreMathBlocks 直测」组。
  // 与旧实现的等价性论证：
  //  1. 旧实现按「由占位符重建的标记串」精确匹配（split/join 字面量）——div 形态有两个
  //     独立变量（idx、line），正则天然放宽，故 replacer 内对 div 重建标记串比对，
  //     不一致放行（与「标记串对不上 → 不替换」同口径）；span/裸形态仅 idx 一个变量，
  //     正则形状即完备。
  //  2. 越界 idx（标记串数量超过占位符数组，如用户键入字面标记）放行——cache 越界
  //     取值为 undefined → 原样返回，与旧循环以 length 为界永不触达同口径（eb21434）。
  //  3. display 占位符的 span/裸标记、行内占位符的 div 标记 → cache 未定义 → 放行，
  //     与旧实现「只构建本分支标记串」同口径。
  //  4. 替换输出经 escapeHTML，不可能再产生任何标记形态（直测组有专例），故单趟一次
  //     替换与旧实现「div 全换完 → span → 裸标记」的多趟顺序语义等价。两个反例角落
  //     由发射不变量排除：
  //     a) 替换串恒非空——空替换会使相邻原始片段融合成新完整标记，旧多趟重扫会再次
  //        替换而单趟不会；display 恒含 $$ 定界、行内空内容被 guard 拒绝，故不可达。
  //     b) lineNum 恒为数字（guardMathBlocks :462/:476/:494/:506）——display 包装
  //        内嵌的 ph.line 未转义，非数字 line 时旧按重建字面串仍可匹配替换，新正则
  //        (\d+) 直接不命中而放行，且单趟不重扫与旧多趟重扫亦不等价。
  //  5. String.replace 的函数替换为字面量插入（无 $ 模式展开），与 split/join 字面量
  //     拼接同口径。
  //  6. null/undefined placeholders 防御性放行（旧实现会抛 TypeError）；调用契约恒传
  //     guardMathBlocks 数组（renderMarkdown 步骤 7），判空属防御非语义。
  if (!placeholders || placeholders.length === 0) return html;
  const dispCache = new Array(placeholders.length);
  const inlineCache = new Array(placeholders.length);
  for (let idx = 0; idx < placeholders.length; idx++) {
    const ph = placeholders[idx];
    const text = typeof ph === 'string' ? ph : ph.text;
    const escaped = escapeHTML(decodeHtmlEntities(text));
    if (typeof ph === 'string' || !ph.display) {
      // 行内：连 span 壳剥掉（guardMathBlocks 发射时包 <span> 服务于 remark 解析阶段，
      // 防行首注释被解析为 HTML 块吞掉整行内联语法），最终输出与历史版本逐字节一致。
      inlineCache[idx] = escaped;
    } else {
      dispCache[idx] = '<span class="math-display" data-source-line="' + ph.line + '">' + escaped + '</span>';
    }
  }
  return html.replace(
    /<div class="math-placeholder" data-math-idx="(\d+)" data-source-line="(\d+)"><\/div>|<span><!--MATHBLOCK_(\d+)--><\/span>|<!--MATHBLOCK_(\d+)-->/g,
    (m, divIdx, divLine, spanIdx, bareIdx) => {
      if (divIdx !== undefined) {
        const idx = Number(divIdx);
        const ph = placeholders[idx];
        if (!ph || typeof ph !== 'object' || !ph.display) return m;
        // 精确匹配契约：div 标记的 data-source-line 必须与占位符记录一致
        //（旧实现按重建标记串精确匹配，line 不符 = 对不上 = 原样保留）
        if (m !== '<div class="math-placeholder" data-math-idx="' + idx + '" data-source-line="' + ph.line + '"></div>') return m;
        return dispCache[idx];
      }
      const idxStr = spanIdx !== undefined ? spanIdx : bareIdx;
      const idx = Number(idxStr);
      // 非规范数字串（前导零等）放行：(\d+) 能命中 '007'，但 Number 归一后 ≠ 原串，
      // 旧实现按重建标记串（idx 十进制拼接）字面匹配永不命中——必须同口径；
      // 超大数同理（String(Number(…)) ≠ 原串）。
      if (String(idx) !== idxStr) return m;
      const rep = inlineCache[idx];
      return rep !== undefined ? rep : m;
    }
  );
}

function sanitizeHTML(html) {
  const dangerousTags = ['script', 'style', 'iframe', 'object', 'embed', 'form', 'textarea', 'select', 'button', 'link', 'meta', 'base'];
  let result = '';
  let i = 0;
  const len = html.length;

  while (i < len) {
    if (html[i] === '<' && i + 1 < len) {
      if (html[i + 1] === '/') {
        // Closing tag
        let end = html.indexOf('>', i);
        if (end === -1) { result += html[i]; i++; continue; }
        let inner = html.substring(i + 2, end);
        let tagName = inner.split(/\s/)[0].toLowerCase();
        if (dangerousTags.includes(tagName)) {
          i = end + 1;
          continue;
        }
        result += html.substring(i, end + 1);
        i = end + 1;
      } else if (html[i + 1] === '!') {
        // Comment or DOCTYPE
        if (html.substring(i, i + 4) === '<!--' && html.indexOf('-->', i) !== -1) {
          let end = html.indexOf('-->', i) + 3;
          result += html.substring(i, end);
          i = end;
        } else {
          let end = html.indexOf('>', i);
          if (end === -1) { result += html[i]; i++; continue; }
          result += html.substring(i, end + 1);
          i = end + 1;
        }
      } else {
        // Opening or self-closing tag
        let end = html.indexOf('>', i);
        if (end === -1) { result += html[i]; i++; continue; }
        let inner = html.substring(i + 1, end);
        let tagName = inner.split(/\s/)[0].toLowerCase();
        if (dangerousTags.includes(tagName)) {
          i = end + 1;
          continue;
        }
        // Sanitize attributes
        let sanitizedTag = sanitizeTagAttributes(tagName, inner);
        result += '<' + sanitizedTag + '>';
        i = end + 1;
      }
    } else {
      result += html[i];
      i++;
    }
  }
  return result;
}

// 安全过滤内联 style 值：保留合法声明，剥离可执行 / 可隐藏正文的危险 CSS。
// 目的：在放开内联样式（让 <div style="display:flex"> 这类卡片能正常渲染）的同时，
// 仍挡住 CSS 注入 —— expression()、url(javascript:)、@import、-moz-binding:、behavior:，
// 以及 display:none / visibility:hidden 把正文藏掉等。
function sanitizeStyleValue(css) {
  if (!css || typeof css !== 'string') return '';
  // 先去掉 /* ... */ 注释，避免借注释走私危险内容（如 ex/* */pression(...)）
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  for (const decl of cleaned.split(';')) {
    const colon = decl.indexOf(':');
    if (colon === -1) continue; // 不完整声明直接丢弃
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (!prop || !val) continue;
    const valLower = val.toLowerCase();
    // 脚本协议 / 表达式 / 导入
    if (/javascript:/i.test(valLower)) continue;
    if (/vbscript:/i.test(valLower)) continue;
    if (/expression\s*\(/i.test(valLower)) continue;
    if (/@import/i.test(valLower)) continue;
    // 绑定行为（仅老 IE / 火狐，但保留防御）
    if (/^(behavior|-moz-binding)$/.test(prop)) continue;
    // url() 内嵌危险协议
    if (/url\s*\(\s*['"]?\s*(javascript|vbscript|data:text\/html)/i.test(valLower)) continue;
    // 隐藏正文：display:none / visibility:hidden
    if (prop === 'display' && /^\s*none\s*$/i.test(val)) continue;
    if (prop === 'visibility' && /^\s*hidden\s*$/i.test(val)) continue;
    out.push(prop + ': ' + val);
  }
  return out.join('; ');
}

function sanitizeTagAttributes(tagName, inner) {
  // Remove dangerous event handlers and javascript: URLs
  let attrs = inner.substring(tagName.length);
  let cleaned = '';
  let j = 0;
  while (j < attrs.length) {
    // Skip whitespace
    while (j < attrs.length && /\s/.test(attrs[j])) { cleaned += attrs[j]; j++; }
    if (j >= attrs.length) break;

    // Read attribute name
    let nameStart = j;
    while (j < attrs.length && attrs[j] !== '=' && !/\s/.test(attrs[j])) j++;
    let attrName = attrs.substring(nameStart, j).toLowerCase();

    if (j < attrs.length && attrs[j] === '=') {
      j++; // skip =
      let quote = '';
      if (j < attrs.length && (attrs[j] === '"' || attrs[j] === "'")) {
        quote = attrs[j]; j++;
        while (j < attrs.length && attrs[j] !== quote) j++;
        j++; // skip closing quote
      } else {
        while (j < attrs.length && !/\s/.test(attrs[j])) j++;
      }
      let raw = attrs.substring(nameStart, j);
      // 危险事件处理器 / javascript: URL：直接丢弃
      if (attrName.startsWith('on') || /javascript:/i.test(raw)) {
        continue;
      }
      // 内联样式：保留但做安全过滤（剥离 expression()/url(javascript:)/display:none 等）
      if (attrName === 'style') {
        const val = quote
          ? raw.slice(attrName.length + 2, raw.length - 1)   // 含引号：style="..."
          : raw.slice(attrName.length + 1);                  // 不含引号：style=...
        const safe = sanitizeStyleValue(val);
        if (safe) cleaned += ' style="' + safe + '"';
        continue;
      }
      cleaned += raw;
    } else {
      let raw = attrs.substring(nameStart, j);
      if (attrName.startsWith('on') || /javascript:/i.test(raw) || attrName === 'style') {
        continue;
      }
      cleaned += raw;
    }
  }
  return tagName + cleaned;
}

function embedAbbrData(html, abbreviations) {
  if (abbreviations.length === 0) return html;
  const json = JSON.stringify(abbreviations).replace(/'/g, '&#x27;');
  return html + '<div id="abbr-data" style="display:none" data-abbrs=\'' + json + '\'></div>';
}

function convertHighlights(html) {
  let result = '';
  let i = 0;
  const len = html.length;
  const skipTags = ['code', 'pre', 'katex', 'mermaid', 'script', 'style', 'textarea'];
  const skipStack = [];

  while (i < len) {
    if (html[i] === '<') {
      const end = html.indexOf('>', i);
      if (end === -1) { result += html[i]; i++; continue; }
      const inner = html.substring(i + 1, end);
      const tagName = inner.split(/\s/)[0].toLowerCase();

      if (tagName[0] === '/') {
        const closingTag = tagName.substring(1);
        if (skipStack[skipStack.length - 1] === closingTag) skipStack.pop();
      } else if (skipTags.includes(tagName)) {
        skipStack.push(tagName);
      }

      result += html.substring(i, end + 1);
      i = end + 1;
    } else if (skipStack.length === 0 && html[i] === '=' && html[i + 1] === '=' && (i === 0 || html[i - 1] !== '=')) {
      const end = html.indexOf('==', i + 2);
      if (end !== -1 && html[end + 2] !== '=') {
        const text = html.substring(i + 2, end);
        if (text.length > 0 && !/[\n\r]/.test(text)) {
          result += '<mark>' + text + '</mark>';
          i = end + 2;
          continue;
        }
      }
            result += '==';
            i += 2;
          } else {
            result += html[i];
            i++;
          }
        }
        return result;
      }

// ---- remark plugin: convert soft breaks & hard breaks to <br> ----
// When softBreaks is enabled, both single newlines (softbreak) and
// "two spaces + newline" (break) render as <br>, matching the user's
// writing habit (回车即换行).
// Note: remark keeps single newlines INSIDE text nodes rather than as
// separate softbreak nodes, so we split text nodes on "\n" and insert
// <br> between the fragments. Inline code / fenced code are untouched
// because their content lives in `.value`, not in `.children`.
// remarkBreaks: convert \n inside paragraphs/headings to <br>
// Always active — handles single-line breaks within block-level text.
function remarkBreaks() {
  return (tree) => {
    visit(tree, 'text', (node, index, parent) => {
      if (parent && (parent.type === 'paragraph' || parent.type === 'heading')) {
        const parts = node.value.split('\n');
        if (parts.length > 1) {
          const children = [];
          for (let i = 0; i < parts.length; i++) {
            if (i > 0) children.push({ type: 'break' });
            if (parts[i] !== '') children.push({ type: 'text', value: parts[i] });
          }
          parent.children.splice(index, 1, ...children);
          return index + children.length;
        }
      }
    });
  };
}

function remarkSoftBreaks() {
  return (tree) => {
    const toBr = () => ({ type: 'html', value: '<br>' });

    const walk = (node) => {
      if (!node.children) return;
      const out = [];
      for (const child of node.children) {
        if (child.type === 'break' || child.type === 'softbreak') {
          out.push(toBr());
          continue;
        }
        if (child.type === 'text' && child.value.indexOf('\n') !== -1) {
          const parts = child.value.split('\n');
          for (let i = 0; i < parts.length; i++) {
            if (parts[i] !== '') out.push({ type: 'text', value: parts[i] });
            if (i < parts.length - 1) out.push(toBr());
          }
          continue;
        }
        walk(child);
        out.push(child);
      }
      node.children = out;
    };

    walk(tree);
  };
}

// 软换行关闭时：仅硬换行（两空格 / 反斜杠）转为 <br>，
// 单换行（softbreak）保持默认（标准 markdown 行为：不生成 <br>）。
function remarkHardBreaksOnly() {
  return (tree) => {
    const toBr = () => ({ type: 'html', value: '<br>' });
    const walk = (node) => {
      if (!node.children) return;
      const out = [];
      for (const child of node.children) {
        if (child.type === 'break') {
          out.push(toBr());
          continue;
        }
        // softbreak（单换行）原样保留，由默认处理器渲染（非 <br>）
        walk(child);
        out.push(child);
      }
      node.children = out;
    };
    walk(tree);
  };
}

// ---- main pipeline ----

// --- Footnote extraction (pre-processing) ---
// Extracts [^id]: definition lines, supports multi-paragraph definitions
// (continuation lines indented by at least 2 spaces or a tab).
function extractFootnotes(content) {
  const lines = content.split('\n');
  const cleaned = [];
  const definitions = [];
  let inCodeBlock = false;
  let codeFence = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // Track fenced code blocks
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeFence = trimmed.substring(0, 3);
      } else if (trimmed.startsWith(codeFence)) {
        inCodeBlock = false;
      }
      cleaned.push(line);
      continue;
    }

    if (inCodeBlock) {
      cleaned.push(line);
      continue;
    }

    // Check for footnote definition: [^id]: text
    const defMatch = line.match(/^\[\^([^\]]+)\]\s*:\s*(.*)/);
    if (defMatch) {
      const id = defMatch[1];
      let defBody = defMatch[2];

      // Collect continuation lines (indented by 2+ spaces or tab)
      let j = i + 1;
      while (j < lines.length) {
        const next = lines[j];
        if (next === '' || next.startsWith('  ') || next.startsWith('\t')) {
          if (next === '') {
            defBody += '\n';
          } else {
            defBody += '\n' + next.replace(/^\s{2}|\t/, '');
          }
          j++;
        } else {
          break;
        }
      }

      definitions.push({ id, definition: defBody.trim(), line: i + 1 });
      // Replace definition lines with empty lines to preserve line numbering
      for (let k = i; k < j; k++) cleaned.push('');
      i = j - 1;
      continue;
    }

    cleaned.push(line);
  }

  return { content: cleaned.join('\n'), definitions };
}

// --- Footnote rendering (post-processing) ---
// Replaces [^id] references with superscript links and appends footnote section.
function renderFootnotes(html, definitions) {
  if (definitions.length === 0) return html;

  // Build ID map with collision avoidance
  const usedIds = new Map(); // id → count
  const fnIds = []; // [{ id, elementId }]

  for (const def of definitions) {
    let baseId = def.id.toLowerCase().replace(/[\s"'<>&#]/g, '-').replace(/--+/g, '-').replace(/^-|-$/g, '');
    if (!baseId) baseId = 'fn';
    const count = usedIds.get(baseId) || 0;
    const elementId = count === 0 ? baseId : baseId + '-' + count;
    usedIds.set(baseId, count + 1);
    fnIds.push({ id: def.id, displayId: def.id, elementId, definition: def.definition });
  }

  // Replace [^id] references with linked superscripts
  // Guard: skip inside <code>, <pre>, <a>, <katex> tags
  let result = '';
  let i = 0;
  const skipTags = ['code', 'pre', 'a', 'katex'];
  const skipStack = [];

  while (i < html.length) {
    if (html[i] === '<') {
      const end = html.indexOf('>', i);
      if (end === -1) { result += html[i]; i++; continue; }
      const inner = html.substring(i + 1, end);
      const tagName = inner.split(/\s/)[0].toLowerCase();

      if (tagName.startsWith('/')) {
        const closing = tagName.substring(1);
        const idx = skipStack.lastIndexOf(closing);
        if (idx !== -1) skipStack.splice(idx, 1);
      } else if (skipTags.includes(tagName)) {
        skipStack.push(tagName);
      }

      result += html.substring(i, end + 1);
      i = end + 1;
    } else if (skipStack.length === 0) {
      // Look for [^id]
      const refMatch = html.substring(i).match(/\[\^([^\]]+)\]/);
      if (refMatch && refMatch.index === 0) {
        const refId = refMatch[1];
        const fn = fnIds.find(f => f.id === refId);
        if (fn) {
          result += '<sup class="footnote-ref" id="fnref-' + fn.elementId + '">';
          result += '<a href="#fn-' + fn.elementId + '">[' + fn.displayId + ']</a>';
          result += '</sup>';
        } else {
          // Undefined reference: keep as plain text
          result += '[^' + refId + ']';
        }
        i += refMatch[0].length;
      } else {
        result += html[i];
        i++;
      }
    } else {
      result += html[i];
      i++;
    }
  }

  // Build footnote section
  let section = '\n<hr class="footnotes-sep">\n<section class="footnotes">\n<ol>\n';
  for (const fn of fnIds) {
    // 定义走最小管线渲染 + sanitize（修复：原实现把 raw 源文本直接拼入 <p>，
    // `[^1]: <img onerror=...>` 可注入未净化 HTML 造成 XSS；顺带让定义内的
    // **bold** / [链接](url) 等 markdown 语法正常渲染而非显示为字面量）。
    let defHtml = unifiedToHtml(fn.definition);
    const backref = ' <a href="#fnref-' + fn.elementId + '" class="footnote-backref" title="返回文中">↩</a>';
    if (defHtml.startsWith('<p') && defHtml.endsWith('</p>')) {
      // 段落级输出：backref 挂在段落末尾内，保持与旧结构一致
      defHtml = defHtml.slice(0, -4) + backref + '</p>';
    } else {
      defHtml += backref;
    }
    section += '<li id="fn-' + fn.elementId + '" class="footnote-definition">\n' + defHtml + '\n</li>\n';
  }
  section += '</ol>\n</section>';

  return result + section;
}

// 统一的 rehype-sanitize 扩展 schema：放开常用原生 HTML 标签与内联 style
//（危险 CSS 由下游 sanitizeHTML -> sanitizeStyleValue 兜底过滤）、img 尺寸、
// file: scheme（demo.md 声明支持 file:// 写法）。主管线片段渲染共用。
function buildSanitizeSchema() {
  const base = rehypeSanitize.defaultSchema;
  return {
    ...base,
    // 放开常用原生 HTML 标签：demo.md 与用户文档里会用到的 <u>/<center>/<progress>/
    // <mark>/<figure>/<figcaption> 等。注意 <mark> 也由 convertHighlights（==高亮==）
    // 在净化之后生成，这里放开原始 <mark> 不影响那条路径。
    tagNames: [...(base.tagNames || []), 'u', 'center', 'progress', 'mark', 'figure', 'figcaption'],
    attributes: {
      ...base.attributes,
      // 放开内联 style：具体危险 CSS 由下游 sanitizeHTML -> sanitizeStyleValue 兜底过滤
      '*': [...(base.attributes['*'] || []), 'style', 'class'],
      img: [...(base.attributes.img || ['src', 'alt', 'title']), 'width', 'height', 'srcset', 'loading'],
      progress: ['value', 'max'],
    },
    allowedSchemes: [...(base.allowedSchemes || ['http', 'https', 'mailto', 'tel']), 'file'],
  };
}

// ============================================================
// 清洗 Word / Excel 导出的 HTML 命名空间标签与 mso-* 内联样式
// ------------------------------------------------------------
// 用户常把 Word / Excel 导出的表格直接粘进编辑器，这类 HTML 带有大量
// Office 专属标签（<o:p>、<w:tbl>、<v:rect> 等，标签名含冒号）与 mso-* 样式
// （mso-padding / mso-element / mso-spacerun …）。它们既不是标准 HTML，也
// 不被预览 CSS 识别，只会残留成「垃圾标签」。
// 此 rehype 插件在 rehypeRaw 解析出真实 HTML 树之后运行：
//   - 含冒号的命名空间元素（<o:p> <w:*> <v:*> …）直接展开为子节点（保留内部文本/结构）；
//   - 其余元素 style 里的 mso-* / epub-* 等 Office 声明被剥离，合法声明（text-align
//     等）交给下游 sanitizeStyleValue 兜底过滤。
// math 占位符是注释节点，不会被触碰；实体解码在 restoreMathBlocks 阶段完成。
// ============================================================
function stripOfficeStyle(css) {
  if (!css || typeof css !== 'string') return '';
  const out = [];
  for (const decl of css.split(';')) {
    const colon = decl.indexOf(':');
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    if (!prop) continue;
    // 剥离 Office 专属声明（mso-* / epub-*），其余保留由下游 sanitizeStyleValue 处理
    if (/^(mso-|epub-)/.test(prop)) continue;
    out.push(decl.trim());
  }
  return out.join('; ');
}

function rehypeCleanOfficeNamespaces() {
  return (tree) => {
    visit(tree, 'element', (node, index, parent) => {
      const tag = node.tagName || '';
      // 命名空间标签（标签名含冒号）：<o:p> / <w:tbl> / <v:rect> / <wx:*> 等
      if (tag.includes(':')) {
        if (parent && typeof index === 'number') {
          parent.children.splice(index, 1, ...(node.children || []));
          return index; // 重新访问被提升的子节点
        }
        return;
      }
      if (node.properties && node.properties.style) {
        const raw = Array.isArray(node.properties.style)
          ? node.properties.style.join(' ')
          : node.properties.style;
        const cleaned = stripOfficeStyle(raw);
        if (cleaned) node.properties.style = cleaned;
        else delete node.properties.style;
      }
    });
  };
}

// 最小安全渲染管线：把脚注定义等片段渲染为 HTML 并完成 sanitize。
// 与 renderMarkdown 主管线区分：不做 extractFootnotes/convertAlerts 等预处理
// （防嵌套递归），不注入 data-source-line，按默认软换行规则渲染。
function unifiedToHtml(md) {
  let html;
  try {
    const processor = unified()
      .use(remarkParse)
      .use(remarkGfm, { singleTilde: false })
      .use(remarkRehype, { allowDangerousHtml: true })
      .use(rehypeRaw);
    if (rehypeSanitize && rehypeSanitize.defaultSchema) {
      processor.use(rehypeSanitize, buildSanitizeSchema());
    }
    processor.use(rehypeStringify, { allowDangerousHtml: true });
    html = processor.processSync(md).toString();
  } catch (e) {
    console.error('Unified fragment rendering error:', e);
    return '<pre>' + escapeHTML(md) + '</pre>';
  }
  return sanitizeHTML(html);
}

// ============================================================
// 列表缩进归一化（让「每 tabSize 空格 / 1 个 Tab = 缩进一级」的直观模型成立）
// ------------------------------------------------------------
// CommonMark 的有序列表缩进是「按 marker 宽度对齐的列」模型，而不是「固定步长」模型：
//   - 无序列表 marker 占 2 列（- / * / + 后跟空格），子列表 marker 落在第 2 列即可，
//     所以「每 4 空格升一级」天然成立；
//   - 有序列表 marker 占 3 列（如 "1. "），子列表 marker 需落在父项文本起始列（第 3 列），
//     因此第二级是 3 空格、第三级是 6 空格……与「4 空格升一级」错位，
//     且缩进过头（≥ 父项文本列 + 4）会被 CommonMark 当成代码块。
// 本项目 Tab 默认 4 空格，用户一直按「4 空格升一级」书写，于是有序列表深层嵌套会乱套、
// 并无故变成代码块。
//
// 此函数把源码的视觉缩进（按 tabSize 折算成「层级」）rewrite 成 CommonMark 要求的精确列，
// 使有序列表也能像无序列表一样按固定步长缩进，并消除过缩进导致的代码块。
// 处理时跳过围栏代码块（``` / ~~~）内部，避免改动其中内容。
// 对已是 CommonMark 合规缩进的文档结果幂等。
// ============================================================
function normalizeListIndentation(content, tabSize) {
  const ts = tabSize && tabSize > 0 ? tabSize : 4;
  const lines = content.split('\n');
  const out = [];
  // lineMap[i] = 规范后第 i+1 行对应的「原始源码行号（1-based）」。
  // 渲染后所有 data-source-line 都基于此映射还原，使点击勾选框能正确回写源码——
  // 即便嵌套有序非 1 项前插入了空行使行数变化，行号也不会整体偏移。
  const lineMap = [];
  const emit = (text, origLine) => { out.push(text); lineMap.push(origLine); };
  // 栈：每个打开的列表项 { indent: 视觉缩进（空格数）, contentColumn: 文本起始列, delta }
  const stack = [];
  // 匹配列表项起始：前导空白 + 无序(-*+/+) 或 有序(\d+[.)]) + 分隔空白
  const itemRe = /^(\s*)(?:([-*+])|(\d+[.)]))(\s+)/;
  let inFence = false;
  let fenceMarker = '';
  let prevEmittedDepth = 0; // 上一个已输出列表项的嵌套深度（0 = 无）
  let prevQuoteLvl = 0;    // 上一个已输出引用行的层级（> 计数；非引用行重置 0）

  const expand = (s) => s.replace(/\t/g, ' '.repeat(ts));

  let origLine = 1; // 当前输入行对应的原始行号（1-based）
  for (const line of lines) {
    // —— 围栏代码块：进入/离开均跳过归一化 ——
    const fenceMatch = line.match(/^(\s*)(`{3,}|~{3,})/);
    if (fenceMatch) {
      prevQuoteLvl = 0; // 围栏行结束引用上下文
      const marker = fenceMatch[2][0];
      const len = fenceMatch[2].length;
      if (!inFence) {
        inFence = true;
        fenceMarker = marker + len;
      } else if (marker === fenceMarker[0] && len >= fenceMarker[1]) {
        inFence = false;
        fenceMarker = '';
      }
      emit(line, origLine++);
      continue;
    }
    if (inFence) {
      prevQuoteLvl = 0;
      emit(line, origLine++);
      continue;
    }

    // —— 引用层级回退（2026-10-28 S91 用户②）：某引用行层级比上一引用行浅（如
    // `> > > c` 后 `> d`）时，CommonMark「惰性延续」会把 d 并进最内层打开的段落
    // （实测：d 渲染在嵌套盒 P 内、而非用户输入的位置 = 用户反馈「输入内容之后
    // 渲染态展示不出来」）。在其前插一行目标层级的空引用行（'>' × L）：强制更深层
    // 盒闭合——该空行不产生任何节点、也不产生空 <p>（3→1 / 3→2 / 2→1→2 全实测），
    // 渲染即与编辑态的层级感知分块（wysiwyg 块表/分段口径、S83「编辑态=渲染态」）
    // 一致。插入行映射到下一行同一原始行号（与上方有序嵌套空行前插同口径）。
    const qm = line.match(/^\s{0,3}(?:>[ \t]?)+/);
    if (qm) {
      const qLvl = (qm[0].match(/>/g) || []).length;
      if (qLvl < prevQuoteLvl) emit('>'.repeat(qLvl), origLine);
      prevQuoteLvl = qLvl;
    } else {
      prevQuoteLvl = 0;
    }

    const m = line.match(itemRe);
    if (!m) {
      // 非列表行：按当前最深层列表项的 delta 平移前导空白（保持与 marker 的相对位置），
      // 以兼容多行列表项 / 代码块等延续行；无列表上下文则原样保留。
      if (stack.length) {
        const delta = stack[stack.length - 1].delta;
        if (delta !== 0) {
          const lead = line.match(/^ */)[0];
          const rest = line.slice(lead.length);
          if (lead === expand(lead)) {
            emit(' '.repeat(Math.max(0, lead.length + delta)) + rest, origLine++);
            continue;
          }
        }
      }
      emit(line, origLine++);
      continue;
    }

    // —— 列表项行 ——
    const leading = m[1];
    const indent = expand(leading).length;
    const isOrdered = m[3] !== undefined;
    const markerText = isOrdered ? m[3] : m[2];
    const startNum = isOrdered ? parseInt(markerText, 10) : 1;
    const markerWidth = markerText.length + 1; // +1 = 分隔空格
    // 弹出同级或更浅的项
    while (stack.length && indent <= stack[stack.length - 1].indent) stack.pop();
    const contentColumn = stack.length ? stack[stack.length - 1].contentColumn : 0;
    const myDepth = stack.length + 1;
    // CommonMark：有序列表项若起始数字 ≠ 1，且紧跟在父项内容之后（无空行），
    // 会被当成父项段落的“惰性延续”而非嵌套列表。此处对其前插空行，使其被正确识别为
    // 嵌套列表（保留原起始数字，如 4/5/6 不会被重排成 1）。仅在「刚进入更深一层」时插入，
    // 避免兄弟项之间重复空行。插入的空行不改变 lineMap 的正确性（映射到当前项原行）。
    if (isOrdered && startNum !== 1 && myDepth > prevEmittedDepth && out.length && out[out.length - 1].trim() !== '') {
      emit('', origLine); // 空行映射到当前项原行（空行本身不产生带位置的节点）
    }
    const delta = contentColumn - indent;
    emit(' '.repeat(contentColumn) + line.slice(leading.length), origLine++);
    stack.push({ indent, contentColumn: contentColumn + markerWidth, delta });
    prevEmittedDepth = myDepth;
  }
  return { text: out.join('\n'), lineMap };
}

// unified processor 实例复用（2026-11-01 性能）：renderMarkdown 被 renderMarkdownBlocks
// 逐块调用（N 块 = N 次），旧实现每次重建整条 remark→rehype→sanitize 管线（N 次插件注册）。
// processor 无跨调用状态（processSync 幂等），按 softBreaks 键复用单例即可。
let _unifiedProcCache = null;
let _unifiedProcKey = '';
function getUnifiedProcessor(softBreaks) {
  const key = softBreaks ? 'soft' : 'hard';
  if (_unifiedProcCache && _unifiedProcKey === key) return _unifiedProcCache;
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm, { singleTilde: false })
    .use(remarkSourceLine);
  if (softBreaks) {
    // 软换行开启：所有换行（单 \n 与硬换行）统一渲染为 <br>
    processor.use(remarkBreaks);
    processor.use(remarkSoftBreaks);
  } else {
    // 软换行关闭：仅硬换行（两空格 / 反斜杠）渲染为 <br>，单 \n 保持默认软换行（不生成 br）
    processor.use(remarkHardBreaksOnly);
  }
  processor
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRaw)
    .use(rehypeCleanOfficeNamespaces);
  // 若 rehype-sanitize 可用，用扩展 schema：保留 img 的 width/height/srcset（让「指定显示尺寸」生效），
  // 并允许 file: scheme（demo.md 声明支持 file:// 写法）。缺失时跳过，由下方 sanitizeHTML 兜底净化。
  if (rehypeSanitize && rehypeSanitize.defaultSchema) {
    processor.use(rehypeSanitize, buildSanitizeSchema());
  }
  processor.use(rehypeHeadingIds);
  processor.use(rehypeInlineBacktickMath);
  processor.use(rehypeInlineDollarBacktickMath);
  processor.use(rehypeStringify, { allowDangerousHtml: true });
  _unifiedProcCache = processor;
  _unifiedProcKey = key;
  return processor;
}

function renderMarkdown(content, options) {
  const opts = options || {};
  const softBreaks = opts.softBreaks === true;
  const extendedSyntax = opts.extendedSyntax !== false;
  // 0. 统一换行符为 LF，避免 CRLF 的 \r 污染后续行数统计
  content = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // 0. Convert GitHub-style math fences (```math/```latex/```tex) → $$...$$ blocks
  content = convertMathFences(content);

  // 0.5 列表缩进归一化：把「每 tabSize 空格升一级」模型转换为 CommonMark 列对齐模型，
  // 让有序列表深层嵌套按用户预期工作，并消除过缩进产生的代码块。
  // 同时返回 lineMap（规范后行 → 原始源码行），用于下方还原 data-source-line。
  const norm = normalizeListIndentation(content, opts.tabSize);
  content = norm.text;
  const listLineMap = norm.lineMap;

  // 1. Extract abbreviations
  const abbrResult = extractAbbreviations(content);
  const abbreviations = abbrResult.abbreviations;

  // 2. Guard math blocks
  const mathResult = guardMathBlocks(abbrResult.content);
  const placeholders = mathResult.placeholders;

  // 3. Convert alerts to placeholders
  const alertResult = convertAlerts(mathResult.content);
  const alertBlocks = alertResult.alertBlocks;

  // 4. Convert definition lists
  let processed = convertDefLists(alertResult.content);

  // md2 表格（网格语法 + 带 >> / ^^ 标记的管道表）：仅顶层、且不在单元格重入时执行。
  // 必须在 convertContainerTables 之前——两者职责分离：本步只认领 md2 语法，
  // 容器内的普通 GFM 表格仍由下一步处理。
  if (!_renderingMd2Cell) {
    processed = convertMd2Tables(processed, {
      renderTable: renderMd2Table,
      renderCellContent: renderMd2CellContent,
    });
  }

  // 4.5. Convert container-embedded tables (lazy continuation)
  processed = convertContainerTables(processed);

  // 4.6. Extract footnotes (before unified pipeline to avoid parsing issues)
  const footnoteResult = extractFootnotes(processed);
  processed = footnoteResult.content;
  const footnoteDefs = footnoteResult.definitions;

  // 4.7 守卫 Obsidian 图片嵌入 ![[图片路径]]（仅图片扩展名），转为占位注释
  const wikiImgResult = guardWikilinkImages(processed);
  processed = wikiImgResult.content;

  // 4.8 宽松删除线：把 remark-gfm flanking 规则拒绝的合法 2 波浪配对改写成 <del>
  //（详见 relaxStrikethrough 注释；代码块/行内代码不动，跨行配对仍按 GitHub 行为）
  processed = relaxStrikethrough(processed);

  // 5. Unified pipeline（processor 复用单例，见 getUnifiedProcessor 注释）
  let html;
  try {
    // rehypeHeadingIds 的 slug 计算需要本次调用的 math 占位符原文（标题含行内公式时
    // 占位注释的文本必须参与 slug，与大纲侧 id 对齐）。经模块级变量按次注入，
    // 保存/恢复防嵌套渲染（如 md2 单元格重入 renderMarkdown）互相覆盖。
    const prevMathPlaceholders = _currentMathPlaceholders;
    _currentMathPlaceholders = placeholders;
    try {
      html = getUnifiedProcessor(softBreaks).processSync(processed).toString();
    } finally {
      _currentMathPlaceholders = prevMathPlaceholders;
    }
  } catch (e) {
    // Fallback: return raw content wrapped in <pre>
    console.error('Unified rendering error:', e);
    return '<pre>' + escapeHTML(content) + '</pre>';
  }

  // 7. Restore math blocks
  html = restoreMathBlocks(html, placeholders);

  // 8. Restore alert blocks
  html = restoreAlerts(html, alertBlocks);

  // 8.5 还原 Obsidian 图片嵌入占位注释为 <img>
  html = restoreWikilinkImages(html, wikiImgResult.embeds);

  // 9. Sanitize
  html = sanitizeHTML(html);

  // 9b. 预览图片以 no-referrer 加载：webview 加载 <img> 会携带应用自身源
  //（localhost / asset.localhost）作为 Referer，微信等按 Referer 放/拦的 CDN 会据此
  // 返回占位图/403（Obsidian/Typora 不发 Referer 故正常显示）。注入 referrerpolicy
  // 使图片请求不带 Referer，微信即返回真图。在 sanitizeHTML 之后注入，字符串级净化
  // 保留未知属性，故不会被剥除；rehype-sanitize 已在管线内早于此处执行，不再二次净化。
  html = html.replace(/<img([^>]*)>/g, '<img$1 referrerpolicy="no-referrer">');

  // 10. Convert ==highlight== to <mark>（可由 extendedSyntax 关闭）
  if (extendedSyntax) {
    html = convertHighlights(html);
  }

  // 11. Render footnotes (references + definition section)
  html = renderFootnotes(html, footnoteDefs);

  // 12. Embed abbreviation data
  html = embedAbbrData(html, abbreviations);

  // 12.5 还原 data-source-line：把「规范后行号」映射回原始源码行号（1-based），
  // 确保点击预览中任务列表勾选框时，回写的是正确源码行。否则嵌套有序非 1 项前插入的
  // 空行会让行号整体偏移，导致勾选框修改了错误的 `- [ ]` 行（任务列表勾选不同步的根因）。
  if (listLineMap && listLineMap.length) {
    html = html.replace(/data-source-line="(\d+)"/g, (m, n) => {
      const orig = listLineMap[parseInt(n, 10) - 1];
      return orig ? `data-source-line="${orig}"` : m;
    });
  }

  return html;
}

// 按顶层块切分并逐块渲染（所见即所得遮罩专用，见 src/modules/wysiwyg.js）。
//
// ⚠️ 块边界必须来自 remark 解析器本身（与阅读模式同一套解析），
// 不允许再用手写行级切块器：它与 CommonMark 的边界存在系统性偏差——
// 实测 `1.` 单独成行 + 缩进内容会被拆成两块，渲染出「空列表项（只剩序号）+ 独立段落」，
// 与阅读模式完全对不上（2026-10-07 真机反馈「带有序号的空行」）。
// 用解析器的 node.position 切源码，再对每块走完整 renderMarkdown 管线，
// 保证逐块渲染结果与阅读模式对同一区域的渲染一致。
// 已知局限：链接引用定义 / 脚注定义跨块引用时，单块渲染拿不到别块的定义（整篇渲染才有）。
//
// options.maxBlocks：块数超过该值时跳过逐块渲染（html 置空 + skipped 标记），
// 供调用方（wysiwyg 大文档模式）按视口按需渲染——18k 行文档每次停顿都全量渲染会卡。
// options.skipHtml：只切块边界不渲染 html（同样置 skipped 标记）——wysiwyg 全量模式
// 输入后的增量刷新只需新块边界（既有遮罩按 marker.find() 自动跟随文本，仅重挂变化块）。
// options.maxBlocks: Infinity：一块不跳（全量预渲染，wysiwyg ≤10000 行进入时的后台步骤）。
// 链接引用定义行：`[label]: 目标 "可选标题"`（CommonMark；行首缩进 ≤3 空格）。
// 整篇渲染时定义被引用链接消费、不进正文；逐块渲染时定义单独成块、remark 输出为空——
// 若按空 html 处理，遮罩会被跳过、定义行以源码裸露（真机「所见即所得里 [ref-example]: URL
// 出现、阅读模式没有」，2026-10-11 用户反馈）。故整块都是定义行的块改输出零高度占位，
// 让遮罩把该行盖掉（与阅读模式可见性一致，同缩写定义单独成块的处理思路）。
const REF_DEF_LINE = /^\s{0,3}\[[^\[\]]+\]:\s*\S+(\s+("[^"]*"|'[^']*'|\([^)]*\)))?\s*$/;
function isOnlyLinkRefDefs(slice) {
  const ls = String(slice || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  let has = false;
  for (const ln of ls) {
    if (!ln.trim()) continue;
    if (!REF_DEF_LINE.test(ln)) return false;
    has = true;
  }
  return has;
}

// 裸闭合标签行（如孤立的 `</p>` / `</details>`）：remark 把这类行切成 type-7 HTML 块，
// 渲染为空（阅读模式不可见）；逐块渲染同样为空——若按空 html 处理，遮罩被跳过、
// 该行以源码裸露在 WYSIWYG 里（阅读模式没有 → 不一致，demo.md 尾部 `</p>` 行实测）。
// 与链接引用定义同法：整块都是孤闭合标签行 → 输出零高度占位，让遮罩把行盖掉。
const STRAY_CLOSE_TAG_LINE = /^\s{0,3}<\s*\/[a-zA-Z][a-zA-Z0-9]*\s*>\s*$/;
function isOnlyStrayClosingTags(slice) {
  const ls = String(slice || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  let has = false;
  for (const ln of ls) {
    if (!ln.trim()) continue;
    if (!STRAY_CLOSE_TAG_LINE.test(ln)) return false;
    has = true;
  }
  return has;
}

// 未闭合裸 HTML 容器标签合并白名单——按真实管线（rehype-sanitize + parse5 全串重解析）
// 逐标签实测（2026-07-13，_work/audit-4）：这些标签的「开标签行 + 空行 + 后续内容 +
// 闭标签行」在**阅读模式**会被 parse5 并进同一个元素（如 demo.md 的 <details> 折叠块：
// 阅读是一个含列表的完整折叠框）。而 remark 按 CommonMark 遇空行即断 HTML 块，WYSIWYG
// 逐块遮罩各自渲染 → 显示「空壳容器 + 独立内容 + 裸露闭标签源码行」，与阅读不一致。
// 故块表里把这类节点向后并到闭标签行，让块切片与阅读看到同一完整元素。
// 不在名单（实测不合并）：p（浏览器遇下一个块级开标签即隐式闭合）、table/tr/th/td/
// tbody/thead/tfoot（parse5 表格解析特殊，片段化输出）、form/html（rehype-sanitize 剥除
// 开标签）——这些阅读与逐块同样片段化，天然一致，无需合并。pre/script/style/textarea
// 是 type-4 块（remark 本就连闭标签一起成块），也不涉及。
const OPEN_CONTAINER_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'center', 'dd', 'details', 'dialog',
  'dir', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'li', 'main', 'menu', 'nav',
  'noframes', 'ol', 'section', 'summary', 'ul',
]);

function renderMarkdownBlocks(content, options) {
  const mdRaw = String(content == null ? '' : content);
  if (!mdRaw.trim()) return [];
  // 与 renderMarkdown 主流程一致：先统一换行，避免 \r 污染行首判定与行数
  const md = mdRaw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = md.split('\n');
  // ⚠️ 必须先经 guardMathBlocks 保护公式区再做 remark 解析切块（与 renderMarkdown 主流程同一保护）：
  // 展示公式内部可以含「长得像 CommonMark 语法」的行——如矩阵乘法里的 `=` 行，remark 会把它当
  // setext 标题下划线，把公式劈成两半，前半渲染成一个装着公式源码的巨型 h1（真机 demo.md
  // 实测，2026-10-08 用户截图反馈）；`---` 变 hr、`# x` 变标题同理。受保护内容里公式被替换为
  // 占位 div（行数由补行保持），remark 不再误解析公式内部语法；占位 div 只占第一行（HTML 块
  // 遇空行即断），故下面再按占位符的 line/text 把展示公式的完整行段并回一个整块。
  const mathResult = guardMathBlocks(md);
  let tree;
  try {
    tree = unified()
      .use(remarkParse)
      .use(remarkGfm, { singleTilde: false })
      .parse(mathResult.content);
  } catch (e) {
    console.error('renderMarkdownBlocks: 解析失败，交由调用方回退:', e);
    return null;
  }
  const children = (tree && tree.children) || [];
  // skipped 判定：调用方显式 skipHtml（wysiwyg 增量刷新只切边界，2026-11-01 修复——
  // 旧实现只看 maxBlocks，options.skipHtml 从未被消费，parseOnly 路径实际每次全量渲染）
  // 或块数超 maxBlocks（大文档虚拟模式）。
  const skipHtml = !!(options && (options.skipHtml ||
    (options.maxBlocks && children.length > options.maxBlocks)));
  // 先只收块范围（不渲染 html）：公式行段合并之后 slice 才最终确定
  const blocks = [];
  for (const node of children) {
    if (!node || !node.position) continue;
    const start = node.position.start.line - 1; // 0-based
    const end = node.position.end.line;         // 开区间
    if (end <= start || start < 0 || end > lines.length) continue;
    // 紧凑列表按项切块（2026-10-21 用户反馈「光标在列表某项，兄弟项也显示源码」——
    // 应只显示光标所在列表项的源码，兄弟项保持渲染态）：块内**无空行**（紧凑列表）且
    // 项数 > 1 时拆成逐项块，每个顶层项一个块（含其嵌套子项行段）。松散列表（项间空行）
    // 不拆：空行是真实源行，拆项会把空行裸露成可见行、渲染间距改变，保持整块（= 用户
    // 口径「所在块显示源码」）。逐项块的片段高度（li + 项间距 4px，末项 +14px 列表底距，
    // 见 styles.css wysiwyg-mask-li-mid 规则与 S43 等高口径）与整列表遮罩对应区段逐像素
    // 一致 → 渲染态外观与整块时完全相同，仅「点哪项哪项变源码」的粒度变细。
    if (node.type === 'list') {
      const items = (node.children || []).filter((c) => c && c.position);
      const noBlank = !lines.slice(start, end).some((l) => (l || '').trim() === '');
      if (noBlank && items.length > 1) {
        items.forEach((li, k) => {
          blocks.push({
            start: li.position.start.line - 1,
            end: li.position.end.line,
            html: '',
            skipped: skipHtml,
            listItem: true,
            listItemPos: (k === 0 ? 'first' : k === items.length - 1 ? 'last' : 'middle'),
          });
        });
        continue;
      }
    }
    blocks.push({ start, end, html: '', skipped: skipHtml });
  }
  // 展示公式行段并回：占位 div 的 line 是 1-based 起始行，text 是含定界符的公式全文，
  // 行数 = text 换行数 + 1（与 guardMathBlocks 补的行数一致），整段必须作为一个块，
  // 逐块渲染（renderMarkdown(slice)）才会走到同一套公式守卫，输出与阅读模式一致。
  for (const ph of (mathResult.placeholders || [])) {
    if (!ph || ph.display !== true || !ph.line) continue;
    const s = ph.line - 1;
    const e = Math.min(lines.length, s + String(ph.text || '').split('\n').length);
    if (e <= s) continue;
    let target = null;
    for (const b of blocks) {
      if (b.start <= s && s < b.end) { target = b; break; }
    }
    if (target) {
      target.start = Math.min(target.start, s);
      target.end = Math.max(target.end, e);
    } else {
      blocks.push({ start: s, end: e, html: '', skipped: skipHtml });
    }
  }
  // 未闭合裸 HTML 容器合并（与上面公式区合并同位、同模式）：节点行段只到空行（CommonMark），
  // 阅读模式 parse5 却把内容并进容器元素直到 </T>（见 OPEN_CONTAINER_TAGS 注释的实测）。
  // 扫描闭标签行时跳过围栏代码块内部，避免代码里的 `</div>` 文本提前截断。
  for (const node of children) {
    if (!node || node.type !== 'html' || typeof node.value !== 'string' || !node.position) continue;
    const val = node.value;
    const first = val.split('\n').find((l) => l.trim());
    const om = first && first.match(/^\s{0,3}<([a-zA-Z][a-zA-Z0-9]*)\b([^>]*?)>/);
    if (!om) continue;
    const tag = om[1].toLowerCase();
    if (!OPEN_CONTAINER_TAGS.has(tag)) continue;
    if (om[2].trim().endsWith('/')) continue; // 自闭合
    if (new RegExp('</' + tag + '[\\s>/]', 'i').test(val)) continue; // 块内已闭合
    const start0 = node.position.start.line - 1;
    const b = blocks.find((x) => x.start <= start0 && start0 < x.end);
    if (!b) continue;
    let fence = null;
    let found = -1;
    const cap = Math.min(lines.length, b.end + 600); // 上限防病态文档
    for (let li = b.end; li < cap; li++) {
      const ln = lines[li] || '';
      const fm = ln.match(/^\s{0,3}(`{3,}|~{3,})/);
      if (fm) {
        if (!fence) fence = fm[1][0];
        else if (fm[1][0] === fence) fence = null;
        continue;
      }
      if (fence) continue;
      if (new RegExp('^\\s{0,3}</' + tag + '\\b', 'i').test(ln)) { found = li + 1; break; }
    }
    if (found > b.end) b.end = found; // 后续重叠块由下面的相邻/重叠合并吃掉
  }
  blocks.sort((a, b) => a.start - b.start);
  // 相邻/重叠段合并（两个公式区与同一块相交、或紧挨的两个区被同一节点覆盖时兜底）
  for (let k = 1; k < blocks.length; k++) {
    if (blocks[k].start < blocks[k - 1].end) {
      blocks[k - 1].end = Math.max(blocks[k - 1].end, blocks[k].end);
      blocks.splice(k, 1);
      k--;
    }
  }
  // 范围稳定后统一渲染（跳过空块）。htmlCache（2026-11-01 性能）：块最终 HTML 缓存
  //（wysiwyg 侧跨进入复用，键 = 块源文本 slice），命中跳过整条 renderMarkdown 管线
  // 并给块打 finalHtml 标记（调用方据此跳过同步后处理）。
  const htmlCache = (options && options.htmlCache instanceof Map) ? options.htmlCache : null;
  const out = [];
  for (const b of blocks) {
    const slice = lines.slice(b.start, b.end).join('\n');
    if (!slice.trim()) continue;
    let html = '';
    let renderFailed = false;
    let fromCache = false;
    if (!b.skipped) {
      const cached = htmlCache ? htmlCache.get(slice) : undefined;
      if (typeof cached === 'string' && cached) {
        html = cached;
        fromCache = true;
      } else {
        try {
          html = renderMarkdown(slice, options) || '';
        } catch (e) {
          console.error('renderMarkdownBlocks: 块渲染失败，该块保持源码态:', e);
          html = '';
          renderFailed = true;
        }
        // 渲染为空的「按设计不可见」块：链接引用定义 / 孤闭合标签行 → 输出零高度占位
        // （遮罩盖行，与阅读模式可见性一致）。只在源文判定为纯此类行时替换，
        // 渲染失败（同样为空）仍保持源码态可见。
        if (html === '' && slice.trim() && !renderFailed &&
            (isOnlyLinkRefDefs(slice) || isOnlyStrayClosingTags(slice))) {
          html = '<div class="wysiwyg-block-hidden"></div>';
        }
      }
    }
    // listItem/listItemPos 是逐项列表块的标签（遮罩片段底距 / 活动块 edge-bottom 判定用），
    // 必须随块传出——此处重建对象时漏掉会让下游拿到 undefined（2026-10-21 单测实测）。
    // finalHtml：html 来自最终缓存（同步后处理已含），调用方挂遮罩时据此跳过后处理。
    out.push(b.listItem
      ? { start: b.start, end: b.end, html, skipped: b.skipped, listItem: true, listItemPos: b.listItemPos, finalHtml: fromCache }
      : { start: b.start, end: b.end, html, skipped: b.skipped, finalHtml: fromCache });
  }
  return out;
}

// Export for Node.js bundling; also expose as global for browser
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { renderMarkdown, renderMarkdownBlocks, restoreMathBlocks };
}
return { renderMarkdown, renderMarkdownBlocks, restoreMathBlocks };
