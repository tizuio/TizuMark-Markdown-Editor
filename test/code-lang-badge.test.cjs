// issue#140 语言徽章回归：标签注入、缓存键、写回三重校验、复制隔离。
// 锁定方案审查 13 个实点中可在 jsdom 复现的核心行为，防回退。

const test = require('node:test');
const assert = require('node:assert');
const { createPreviewDom, loadHljs, installGlobals, B } = require('./helpers/dom.js');
const { renderMarkdown } = require('../src/unified-renderer.js');
const CodeBlock = require('../src/modules/code-block.js');
const LangPicker = require('../src/modules/lang-picker.js');

function renderInto(preview, md) {
  preview.innerHTML = renderMarkdown(md, { softBreaks: false });
}

function fence(lang) { return B + B + B + (lang || '') + '\n'; }

function badgeOf(preview, nth = 0) {
  const badges = preview.querySelectorAll('pre .lang-badge');
  return badges[nth] || null;
}

// 构造 window.editor 桩：CM 行数组 + replaceRange 记录
function makeEditorStub(lines) {
  const calls = [];
  return {
    lines,
    calls,
    cm: {
      getLine: (i) => lines[i] == null ? '' : lines[i],
      lineCount: () => lines.length,
      replaceRange: (text, from, to) => calls.push({ text, from, to }),
    },
    t: (k) => ({ codeLangPlain: '纯文本', codeLangTitle: '代码语言', codeLangNoSource: '无源码', codeLangWriteFailed: '写回失败' }[k] || ''),
    showToast() { },
    updatePreview() { },
  };
}

test('四语言徽章显示名：cpp→C++、yaml→YAML、json→JSON、无语言→纯文本', () => {
  const { preview } = createPreviewDom();
  const hljs = loadHljs(preview.ownerDocument.defaultView);
  const md = fence('cpp') + 'int a;\n' + B + B + B + '\n'
    + fence('yaml') + 'name: x\n' + B + B + B + '\n'
    + fence('json') + '{"a":1}\n' + B + B + B + '\n'
    + fence('') + 'plain text\n' + B + B + B;
  renderInto(preview, md);
  CodeBlock.processCodeBlocks(preview, { hljs, cache: new Map(), lineNumbers: false, t: (k) => k === 'codeLangPlain' ? '纯文本' : '' });
  const badges = Array.from(preview.querySelectorAll('pre .lang-badge'));
  assert.strictEqual(badges.length, 4, '四个代码块都应有徽章');
  assert.deepStrictEqual(badges.map(b => b.textContent), ['C++', 'YAML', 'JSON', '纯文本']);
});

test('显式纯文本别名和空围栏使用同一条翻译，优先于高亮库的英文名', () => {
  const hljs = { getLanguage: () => ({ name: 'Plain text' }) };
  for (const alias of ['', 'text', 'plain', 'plaintext', 'txt', 'TEXT']) {
    const t = key => key === 'codeLangPlain' ? 'Texto plano' : '';
    assert.strictEqual(CodeBlock.langDisplayName(hljs, alias, t), 'Texto plano', alias);
    assert.strictEqual(CodeBlock.langDisplayName({}, alias), 'Text', alias);
  }
  assert.strictEqual(CodeBlock.langDisplayName({}, 'my-text'), 'my-text');
});

test('徽章挂 pre 直下、code 外——复制文本（.code-line-text）不含徽章文字', () => {
  const { preview } = createPreviewDom();
  const hljs = loadHljs(preview.ownerDocument.defaultView);
  renderInto(preview, fence('yaml') + 'name: x\n' + B + B + B);
  CodeBlock.processCodeBlocks(preview, { hljs, cache: new Map(), lineNumbers: false, t: () => '' });
  const pre = preview.querySelector('pre');
  const badge = pre.querySelector('.lang-badge');
  const code = pre.querySelector('code');
  assert.ok(badge && code && !code.contains(badge), '徽章必须在 code 之外');
  const codeText = Array.from(code.querySelectorAll('.code-line-text')).map(s => s.textContent).join('\n');
  assert.ok(!codeText.includes('YAML') && !codeText.includes('lang'), '复制文本不得带入徽章文字');
});

test('缓存命中路径徽章不丢、缓存键含语言——同文本不同语言不命中旧缓存', () => {
  const { preview } = createPreviewDom();
  const hljs = loadHljs(preview.ownerDocument.defaultView);
  const cache = new Map();
  const MD = fence('cpp') + 'int a;\n' + B + B + B;
  renderInto(preview, MD);
  CodeBlock.processCodeBlocks(preview, { hljs, cache, lineNumbers: false, t: () => '' });
  assert.ok(badgeOf(preview), '首次渲染有徽章');
  // 模拟写回改语言：整树重渲染（新 DOM）+ 同一缓存 Map
  renderInto(preview, fence('yaml') + 'int a;\n' + B + B + B);
  CodeBlock.processCodeBlocks(preview, { hljs, cache, lineNumbers: false, t: () => '' });
  const code = preview.querySelector('pre code');
  assert.strictEqual(badgeOf(preview).textContent, 'YAML', '标签更新为 YAML');
  assert.ok(!code.querySelector('.hljs-keyword'), '不得命中 cpp 的旧缓存（否则无 yaml token 高亮）');
});

test('二次渲染防污染：未指定语言的块不被自动检测结果改写标签', () => {
  const { preview } = createPreviewDom();
  const hljs = loadHljs(preview.ownerDocument.defaultView);
  const cache = new Map();
  const MD = fence('') + 'function foo() {}\n' + B + B + B;
  renderInto(preview, MD);
  CodeBlock.processCodeBlocks(preview, { hljs, cache, lineNumbers: false, t: (k) => k === 'codeLangPlain' ? '纯文本' : '' });
  assert.strictEqual(badgeOf(preview).textContent, '纯文本');
  // 同一缓存 + 重渲染：dataset.rawLang 持久化 + 类名可能已被自动检测补类
  renderInto(preview, MD);
  CodeBlock.processCodeBlocks(preview, { hljs, cache, lineNumbers: false, t: (k) => k === 'codeLangPlain' ? '纯文本' : '' });
  assert.strictEqual(badgeOf(preview).textContent, '纯文本', '自动检测不得污染标签');
});

test('validateFence 三重锚：非围栏 / info 不匹配 / 块首行代码不匹配', () => {
  assert.strictEqual(LangPicker.validateFence('int a;', 'x', 'cpp', 'x').reason, 'not-fence');
  assert.strictEqual(LangPicker.validateFence('```python', 'int a;', 'cpp', 'int a;').reason, 'info-mismatch');
  assert.strictEqual(LangPicker.validateFence('```cpp', 'int b;', 'cpp', 'int a;').reason, 'code-mismatch');
  assert.strictEqual(LangPicker.validateFence('```cpp', 'int a;', 'cpp', 'int a;').ok, true);
  // 重复语言块 + 相同 info：第三重锚（块首行代码）拦住误写
  assert.strictEqual(LangPicker.validateFence('```cpp', 'int b;', 'cpp', 'int a;').ok, false);
});

test('buildNewFenceLine 只替换第一个 token，保留缩进/围栏标记/元参数/反引号长度', () => {
  assert.strictEqual(LangPicker.buildNewFenceLine('```cpp hl_lines="3"', 'yaml'), '```yaml hl_lines="3"');
  assert.strictEqual(LangPicker.buildNewFenceLine('````cpp', 'yaml'), '````yaml');
  assert.strictEqual(LangPicker.buildNewFenceLine('~~~cpp', ''), '~~~');
  assert.strictEqual(LangPicker.buildNewFenceLine('```cpp', ''), '```');
  assert.strictEqual(LangPicker.buildNewFenceLine('  ```cpp x=1', 'text'), '  ```text x=1');
  assert.strictEqual(LangPicker.buildNewFenceLine('not a fence', 'yaml'), null);
});

test('applyLanguage：阅读模式三重校验通过写回围栏行；校验失败触发重渲染+提示不写回', () => {
  const { preview, window: win } = createPreviewDom();
  const savedWindow = global.window;
  const savedDocument = global.document;
  global.window = win;
  global.document = win.document;
  try {
    // ---- 用例 A：三重校验通过 → replaceRange 精确替换 ----
    const lines = ['```cpp', 'int a;', '```'];
    const app = makeEditorStub(lines);
    win.editor = app;
    preview.innerHTML = '<pre data-base-line="0"><code class="language-cpp" data-source-line="1"><div class="code-scroll"><span class="code-line"><span class="code-line-num">1</span><span class="code-line-text">int a;</span></span></div></code><button type="button" class="lang-badge" data-raw-lang="cpp">C++</button></pre>';
    const badge = preview.querySelector('.lang-badge');
    LangPicker.applyLanguage(badge, 'yaml');
    assert.strictEqual(app.calls.length, 1, '应发生一次 replaceRange');
    assert.deepStrictEqual(app.calls[0], { text: '```yaml', from: { line: 0, ch: 0 }, to: { line: 0, ch: 6 } });

    // ---- 用例 B：info 过期（源码已改成 python）→ 不写回 + updatePreview + toast ----
    const app2 = makeEditorStub(['```python', 'int a;', '```']);
    let notified = 0, rerendered = 0;
    app2.showToast = () => { notified++; };
    app2.updatePreview = () => { rerendered++; };
    win.editor = app2;
    LangPicker.applyLanguage(badge, 'yaml');
    assert.strictEqual(app2.calls.length, 0, '校验失败不得写回');
    assert.strictEqual(rerendered, 1, '应触发同步重渲染刷新行号');
    assert.strictEqual(notified, 1, '应提示用户重试');

    // ---- 用例 C：块首行代码不匹配（重复语言块竞态）→ 拦截 ----
    const app3 = makeEditorStub(['```cpp', 'int b;', '```']);
    app3.showToast = () => { notified++; };
    app3.updatePreview = () => { rerendered++; };
    win.editor = app3;
    LangPicker.applyLanguage(badge, 'yaml');
    assert.strictEqual(app3.calls.length, 0, '第三重锚必须拦住重复语言块误写');

    // ---- 用例 D：选中当前语言 → no-op ----
    const app4 = makeEditorStub(['```cpp', 'int a;', '```']);
    win.editor = app4;
    LangPicker.applyLanguage(badge, 'cpp');
    assert.strictEqual(app4.calls.length, 0, '同语言选择应 no-op');
  } finally {
    if (savedWindow === undefined) delete global.window; else global.window = savedWindow;
    if (savedDocument === undefined) delete global.document; else global.document = savedDocument;
  }
});

test('refreshCodeBlock：单块重建高亮/徽章/缓存，替换 language 类不串味', () => {
  const { preview } = createPreviewDom();
  const hljs = loadHljs(preview.ownerDocument.defaultView);
  const cache = new Map();
  renderInto(preview, fence('cpp') + 'int a;\nint b;\n' + B + B + B);
  CodeBlock.processCodeBlocks(preview, { hljs, cache, lineNumbers: false, t: () => '' });
  const code = preview.querySelector('pre code');
  assert.ok(code.querySelector('.hljs-type'), 'cpp 首渲染应有类型 token（int→hljs-type）');
  // 模拟写回改语言后的单块刷新（不经整篇重渲染）
  const cache2 = new Map();
  CodeBlock.refreshCodeBlock(code, {
    alias: 'yaml', lines: ['name: x', 'port: 1'], hljs, cache: cache2, lineNumbers: false,
    t: (k) => (k === 'codeLangPlain' ? '纯文本' : ''),
  });
  assert.strictEqual(code.dataset.rawLang, 'yaml', 'rawLang 更新');
  assert.ok(code.classList.contains('language-yaml'), '新 language 类');
  assert.ok(!code.classList.contains('language-cpp'), '旧 language 类清除');
  assert.ok(!code.querySelector('.hljs-type'), '不得残留 cpp 的类型 token');
  const lineText = code.querySelector('.code-line-text');
  assert.strictEqual(lineText ? lineText.textContent : '', 'name: x', '行文本重建为 yaml 块内容');
  const badge = preview.querySelector('pre .lang-badge');
  assert.strictEqual(badge.textContent, 'YAML', '徽章文本更新');
  assert.strictEqual(badge.dataset.rawLang, 'yaml', '徽章 rawLang 更新');
  assert.ok(cache2.has('yaml|name: x\nport: 1|0'), '缓存键与全量路径同构（alias|text|lineNum）');
  const pre = code.parentElement;
  assert.ok(pre.dataset.baseLine === '0', '单块刷新不得洗掉 base 行号章（stampBase:false）');
});

test('applyLanguage 阅读模式单块刷新：设抑制标记、不整篇重渲染、DOM 就地更新', () => {
  const { preview, window: win } = createPreviewDom();
  const savedWindow = global.window;
  const savedDocument = global.document;
  const savedCodeBlock = global.CodeBlock;
  global.window = win;
  global.document = win.document;
  global.CodeBlock = CodeBlock; // Node 模块对象：canPatchInPlace 经它判定可用
  try {
    const lines = ['```cpp', 'int a;', '```'];
    const app = makeEditorStub(lines);
    app._hljsCache = new Map();
    app.preview = preview;
    let rerendered = 0;
    app.updatePreview = () => { rerendered++; };
    win.editor = app;
    preview.innerHTML = '<pre data-base-line="0"><code class="language-cpp hljs" data-source-line="1"><div class="code-scroll"><span class="code-line"><span class="code-line-num">1</span><span class="code-line-text">int a;</span></span></div></code><button type="button" class="lang-badge" data-raw-lang="cpp">C++</button></pre>';
    const badge = preview.querySelector('.lang-badge');
    LangPicker.applyLanguage(badge, 'yaml');
    assert.strictEqual(app.calls.length, 1, '写回仍发生一次 replaceRange');
    assert.strictEqual(app._suppressNextPreviewRerender, true, '必须设全量渲染抑制标记（勾选框同款）');
    assert.strictEqual(rerendered, 0, '不得整篇重渲染');
    const code = preview.querySelector('pre code');
    assert.strictEqual(code.dataset.rawLang, 'yaml', '单块 DOM 已就地刷新');
    assert.strictEqual(badge.textContent, 'YAML', '徽章就地更新');
    assert.ok(app._hljsCache.has('yaml|int a;|0'), '刷新结果写入共享高亮缓存');
  } finally {
    if (savedCodeBlock === undefined) delete global.CodeBlock; else global.CodeBlock = savedCodeBlock;
    if (savedWindow === undefined) delete global.window; else global.window = savedWindow;
    if (savedDocument === undefined) delete global.document; else global.document = savedDocument;
  }
});
