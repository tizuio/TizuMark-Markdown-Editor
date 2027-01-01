// 代码块后处理：语法高亮（highlight.js）+ 行号包裹 + 缓存 + 语言标识徽章。
// 从 app.js 的 renderPreview 中抽取，独立后可单独测试、降低改动爆炸半径。
//
// 设计：纯函数式，依赖通过参数注入，不隐式读取全局 this。
//   - preview: 预览容器元素（含 <pre><code> 结构）
//   - opts.hljs: highlight.js 实例（浏览器传 window.hljs，测试传加载的实例）
//   - opts.cache: 缓存 Map（对应原 app.js 的 this._hljsCache）
//   - opts.lineNumbers: 是否开启行号（对应原 preview.classList.contains('code-line-numbers')）
//   - opts.t: i18n 函数（可选，缺省回退英文）；「未指定语言」徽章文案用
//   - opts.sourceLineBase: 阅读模式的源码行基址（大文档虚拟窗口为切片偏移，普通为 0），
//     写到 pre[data-base-line] 供写回定位。⚠️ WYSIWYG 遮罩必须传 stampBase:false——
//     遮罩块会随上方编辑整体位移，盖章值会过期，必须点击时经 _wysiwygMarks 实时解析。
//   - opts.stampBase: 是否盖 base 行号章（默认 true；WYSIWYG 传 false，见上）
//
// 关键修复（避免预览代码块出现多余 [] / 结构破损）：
//   1. 已包裹 .code-scroll 的块直接跳过，避免对已包装内容重复切分/高亮；
//   2. 高亮前清除 hljs 的 dataset.highlighted，消除 "previously highlighted" 警告与错误处理；
//   3. 缓存键纳入行号状态与语言别名：开/关行号不共用不匹配 display 规则的缓存；
//      语言别名纳入后，同一文本不同语言（或改语言写回后重渲染）不再命中旧高亮缓存
//      （issue#140：未纳入时改 ```cpp → ```yaml 会命中 cpp 的旧缓存，标签变了高亮不变）；
//   4. 行号包裹在语法高亮之前完成：按原始文本行拆分并包装，再对每行单独高亮。
//      这避免 highlight.js 的跨行 <span>（如 gherkin 对 |...| 的字符串包裹）被 block.innerHTML.split('\n')
//      在标签中间切断，导致预览代码块 HTML 结构破碎、换行错乱。
//
// 语言徽章（issue#140）：
//   - 真实 <button class="lang-badge"> 挂在 pre 直下（code 之外）——getRawCodeText / DOCX
//     导出都只取 code 内文本，复制/导出永不带入徽章文字；user-select:none 不挡划选。
//   - 原始别名 rawLang 必须在「自动检测补 language-<auto> 类」之前捕获并存 dataset——
//     否则未标注语言的块二次处理时会被自动检测结果污染（标签显示错误语言）。
//   - 徽章每次处理都幂等重设（文本/属性），pre 在缓存命中路径下会存活，不能「有就不动」。
//   - 点击事件走 document 级事件委托（LangPicker），不用 addEventListener——
//     WYSIWYG 最终缓存重挂（innerHTML 解析）会蒸发所有元素级监听。
//   - math/mermaid/flowchart/mmd/katex 块维持排除，无徽章无写回。

function escapeHTML(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
}

// 原始围栏别名：优先 dataset 持久化（防自动检测补类后的二次处理污染），否则从类名取。
// 类名正则只认 [a-zA-Z0-9_-]，无注入面；dataset 属性写入自动转义。
function getRawAlias(block) {
  if (block.dataset && typeof block.dataset.rawLang === 'string') return block.dataset.rawLang;
  const m = (block.className || '').match(/language-([a-zA-Z0-9_-]+)/);
  return m ? m[1] : '';
}

// 显示名三级回退：hljs 标准名（getLanguage 别名注册表含 sh/yml 等散别名）→
// 小型补丁表（text/plain 等非 hljs 语言的展示名）→ 原样 alias。
function langDisplayName(hljs, alias, t) {
  if (!alias) return (typeof t === 'function' && t('codeLangPlain')) || 'Text';
  try {
    const L = hljs.getLanguage(alias);
    if (L && L.name) return L.name;
  } catch (_) { /* hljs 异常走补丁表 */ }
  const PATCH = {
    text: 'Text', plain: 'Text', plaintext: 'Text', txt: 'Text',
  };
  return PATCH[alias.toLowerCase()] || alias;
}

function detectLanguage(hljs, block) {
  const cls = block.className || '';
  const m = cls.match(/language-([a-zA-Z0-9_-]+)/);
  if (m) return m[1];
  try {
    const auto = hljs.highlightAuto(block.textContent);
    return auto.language || null;
  } catch (_) {
    return null;
  }
}

function highlightLine(hljs, lang, line) {
  if (!lang || !hljs.getLanguage(lang)) return escapeHTML(line);
  try {
    return hljs.highlight(line, { language: lang, ignoreIllegals: true }).value;
  } catch (_) {
    return escapeHTML(line);
  }
}

// 语言徽章：挂在 pre 直下（code 之外），幂等更新。无元素级监听（见文件头说明）。
function attachLangBadge(block, alias, t, opts) {
  const pre = block.parentElement;
  if (!pre || pre.tagName !== 'PRE') return;
  let badge = pre.querySelector('.lang-badge');
  if (!badge) {
    badge = pre.ownerDocument.createElement('button');
    badge.type = 'button';
    badge.className = 'lang-badge';
    pre.appendChild(badge);
  }
  // 每次处理都重设：写回改语言后重渲染，pre 可能存活（缓存命中/局部更新路径）
  badge.textContent = langDisplayName(hljs, alias, t);
  badge.title = (typeof t === 'function' && t('codeLangTitle')) || 'Code language';
  badge.dataset.rawLang = alias || '';
  if (opts && opts.stampBase !== false) {
    pre.dataset.baseLine = String((opts && opts.sourceLineBase) || 0);
  }
}

function buildCodeScroll(lines, hljs, lang) {
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  if (lines.length <= 1) {
    return `<div class="code-scroll">${highlightLine(hljs, lang, lines[0] || '')}</div>`;
  }
  return `<div class="code-scroll">${
    lines.map((line, i) =>
      `<span class="code-line"><span class="code-line-num">${i + 1}</span><span class="code-line-text">${highlightLine(hljs, lang, line) || '&nbsp;'}</span></span>`
    ).join('')
  }</div>`;
}

function buildCodeScrollNoHljs(lines) {
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  if (lines.length <= 1) {
    return `<div class="code-scroll">${escapeHTML(lines[0] || '')}</div>`;
  }
  return `<div class="code-scroll">${
    lines.map((line, i) =>
      `<span class="code-line"><span class="code-line-num">${i + 1}</span><span class="code-line-text">${escapeHTML(line) || '&nbsp;'}</span></span>`
    ).join('')
  }</div>`;
}

function processCodeBlocks(preview, opts) {
  const { hljs, cache, lineNumbers, t } = opts;
  const lineNumOn = !!lineNumbers;

  if (typeof hljs !== 'undefined' && hljs) {
    try {
      preview.querySelectorAll('pre code').forEach((block) => {
        const cls = block.className || '';
        if (/language-(math|mermaid|flowchart|mmd|katex)/.test(cls)) return;
        // 已包裹过（上一次渲染的结果）直接跳过，避免对已包 code-line 的内容重复切分/高亮
        if (block.querySelector('.code-scroll')) return;
        // 原始别名必须在缓存读取之前取：缓存键含语言（见文件头 #3），
        // 且改语言写回后重渲染，同文本不同语言不得命中旧缓存。
        const rawAlias = getRawAlias(block);
        block.dataset.rawLang = rawAlias;
        // 缓存键纳入行号状态 + 语言别名：开/关行号、改语言都不共用可能不匹配的缓存
        const key = rawAlias + '|' + block.textContent + '|' + (lineNumOn ? 1 : 0);
        const cached = cache.get(key);
        if (cached !== undefined) {
          block.innerHTML = cached;
          // 关键修复：bundle 输出的 <code> 没有 hljs class（bundle 不调 hljs），
          // 而 hljs github.min.css / styles.css 的 pre code.hljs { display:block } 依赖此 class。
          // 缓存命中路径只设 innerHTML 不调 hljs.highlightElement，导致重渲染后 <code> 缺 hljs class
          // → 默认 display:inline → 内嵌 <div class="code-scroll"> 不合法 → 浏览器把 inline <code>
          // 打断成两段，预览出现两个浅色矩形装饰。
          if (!block.classList.contains('hljs')) block.classList.add('hljs');
          // 缓存的是 code 内 innerHTML；徽章在 pre 上，命中路径同样要补（幂等）
          attachLangBadge(block, rawAlias, t, opts);
          return;
        }
        // 清除 hljs 上次高亮标记，避免 "previously highlighted" 警告与错误处理（行号数字被错误叠入文本）
        if (block.dataset.highlighted) {
          delete block.dataset.highlighted;
          block.className = (block.className || '').replace(/\bhljs\b/g, '').trim();
        }
        // 先按原始文本拆分行并包裹行号，再对每行单独高亮，避免跨行 span 被切断。
        const lang = rawAlias || detectLanguage(hljs, block);
        const lines = block.textContent.split('\n');
        const finalHtml = buildCodeScroll(lines, hljs, lang);
        block.innerHTML = finalHtml;
        block.classList.add('hljs');
        if (lang && !block.classList.contains(`language-${lang}`)) {
          block.classList.add(`language-${lang}`);
        }
        block.dataset.highlighted = 'yes';
        cache.set(key, finalHtml);
        attachLangBadge(block, rawAlias, t, opts);
      });
    } catch (e) {
      if (typeof console !== 'undefined') console.warn('[preview] HLJS error:', e);
    }
  } else {
    // 代码块行号（拆分代码行，CSS 控制行号显隐和换行）。
    // 无 hljs 时不识别语言，徽章不注入（避免永远显示错误的「纯文本」）。
    try {
      preview.querySelectorAll('pre code').forEach((block) => {
        if (block.querySelector('.code-scroll')) return;
        const lines = block.textContent.split('\n');
        block.innerHTML = buildCodeScrollNoHljs(lines);
      });
    } catch (e) {
      if (typeof console !== 'undefined') console.warn('[preview] Code line error:', e);
    }
  }
}

// 块级刷新（issue#140 用户反馈）：切换语言后只重建这一个代码块，不做整篇重渲染。
// 与全量 processCodeBlocks 同构：同一 buildCodeScroll 产物、同一缓存键格式（写入共享
// _hljsCache），下一次整篇渲染仍能命中缓存。行文本由调用方从 CodeMirror 源码行取——
// 已包裹的 code 其 textContent 不保留换行，无法从 DOM 反推。
// alias 为空（纯文本）时不高亮：用户显式选择纯文本，与自动检测语义不同，这是正确行为。
// options: { alias, lines, hljs, cache, lineNumbers, t }
function refreshCodeBlock(code, o) {
  if (!code || code.tagName !== 'CODE') return false;
  const alias = (o && o.alias) || '';
  const lines = (o && o.lines) || [];
  const hljs = o && o.hljs;
  const lineNumOn = !!(o && o.lineNumbers);
  const t = o && o.t;
  // 先更新别名存储（dataset 优先于类名），再清旧 language-* 类防串味
  code.dataset.rawLang = alias;
  String(code.className || '').split(/\s+/).forEach((c) => {
    if (/^language-/.test(c)) code.classList.remove(c);
  });
  if (alias) code.classList.add('language-' + alias);
  const finalHtml = (typeof hljs !== 'undefined' && hljs)
    ? buildCodeScroll(lines.slice(), hljs, alias)
    : buildCodeScrollNoHljs(lines.slice());
  code.innerHTML = finalHtml;
  if (!code.classList.contains('hljs')) code.classList.add('hljs');
  code.dataset.highlighted = 'yes';
  const cache = o && o.cache;
  if (cache && typeof cache.set === 'function') {
    cache.set(alias + '|' + lines.join('\n') + '|' + (lineNumOn ? 1 : 0), finalHtml);
  }
  attachLangBadge(code, alias, t, { stampBase: false });
  return true;
}

// 浏览器：作为独立 <script> 加载，挂到全局 CodeBlock（与 unified-renderer.js 的 UnifiedRenderer 一致）
if (typeof window !== 'undefined' && typeof module === 'undefined') {
  window.CodeBlock = { processCodeBlocks, refreshCodeBlock, langDisplayName, getRawAlias };
}
// Node（测试 / 构建）：CommonJS 导出
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { processCodeBlocks, refreshCodeBlock, langDisplayName, getRawAlias };
}
