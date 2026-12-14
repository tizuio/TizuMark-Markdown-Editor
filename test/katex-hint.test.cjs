// 批次 C 回归：KaTeX 命令补全（词表 / 上下文守卫 / snippet Tab 占位）
const test = require('node:test');
const assert = require('node:assert');
const { buildEnv, cleanup, delay } = require('./helpers/app-env.cjs');

async function makeEditor() {
  const { w } = await buildEnv({ captureInitErr: true });
  await delay(300);
  return { w, ed: w.editor };
}

test('katex-hint: vendor show-hint 已加载，模块全局导出可用', async () => {
  const { w, ed } = await makeEditor();
  try {
    assert.ok(w.CodeMirror && typeof w.CodeMirror.showHint === 'function', 'show-hint addon 应已加载');
    assert.ok(w.TMKatexHint, 'TMKatexHint 应导出');
    assert.ok(w.TMKatexHint.NAMES.length > 500, '词表应尽量全量');
    assert.strictEqual(ed._tmKatexHintInstalled, true, '编辑器初始化时应安装补全');
  } finally { cleanup(w); }
});

test('katex-hint: slashAt 只在单个反斜杠后触发', async () => {
  const { w } = await makeEditor();
  try {
    const cm = w.CodeMirror(document.createElement('div'), { value: '\\frac' });
    cm.setCursor({ line: 0, ch: 1 });
    const s = w.TMKatexHint.slashAt(cm);
    assert.ok(s);
    assert.strictEqual(s.prefix, '\\');
    cm.setCursor({ line: 0, ch: 5 });
    assert.strictEqual(w.TMKatexHint.slashAt(cm).prefix, '\\frac');
    const cm2 = w.CodeMirror(document.createElement('div'), { value: '\\\\frac' });
    cm2.setCursor({ line: 0, ch: 2 });
    assert.strictEqual(w.TMKatexHint.slashAt(cm2), null, '转义反斜杠不触发');
  } finally { cleanup(w); }
});

test('katex-hint: hint 按前缀过滤，刚敲反斜杠时限制候选数量', async () => {
  const { w } = await makeEditor();
  try {
    const cm = w.CodeMirror(document.createElement('div'), { value: '\\frac' });
    cm.setCursor({ line: 0, ch: 5 });
    const data = w.TMKatexHint.hint(cm);
    assert.ok(data && data.list.length > 0);
    assert.ok(data.list.length <= 120, '候选必须限量，避免近千个 <li>');
    assert.ok(data.list.some(x => x.text === '\\frac'));
    assert.ok(data.list.every(x => typeof x.hint === 'function'), '候选应带 snippet 回调');
    cm.setValue('\\');
    cm.setCursor({ line: 0, ch: 1 });
    assert.ok(w.TMKatexHint.hint(cm).list.length <= 120);
  } finally { cleanup(w); }
});

test('katex-hint: 菜单按高频+分类排序，不再按字母序', async () => {
  const { w } = await makeEditor();
  try {
    const api = w.TMKatexHint;
    const B = String.fromCharCode(92);
    assert.ok(api.POPULAR_NAMES.length > 60, '高频表应有足够覆盖');
    assert.ok(api.POPULAR_NAMES.every(n => api.NAMES.includes(n)), '高频表不得有词表外的拼写错误');

    const cm = w.CodeMirror(document.createElement('div'), { value: '\\' });
    cm.setCursor({ line: 0, ch: 1 });
    const bare = api.hint(cm).list.map(x => x.text);
    assert.strictEqual(bare[0], B + 'frac', '首项必须是分式');
    for (const cmd of ['sqrt', 'sum', 'alpha', 'beta', 'leq', 'rightarrow', 'infty']) {
      assert.ok(bare.includes(B + cmd), '首屏应含高频命令 \\' + cmd);
    }
    assert.ok(bare.indexOf(B + 'alpha') >= 0 && bare.indexOf(B + 'alpha') < 20,
      '\\alpha 应出现在首屏前 20 项');
    assert.ok(!bare.slice(0, 20).includes(B + 'AA'),
      '\\AA 这类字母序靠前的稀有命令不应霸占首屏');
    assert.ok(bare.length <= 120, '候选仍需限量');

    // 前缀过滤时高频命令优先
    for (const [prefix, first] of [['f', 'frac'], ['a', 'alpha'], ['s', 'sqrt']]) {
      cm.setValue('\\' + prefix);
      cm.setCursor({ line: 0, ch: 1 + prefix.length });
      const list = api.hint(cm).list.map(x => x.text);
      assert.strictEqual(list[0], B + first, '\\' + prefix + ' 首项应为 \\' + first);
    }
  } finally { cleanup(w); }
});

test('katex-hint: txt / 图片 / 围栏代码 / 行内代码上下文不触发', async () => {
  const { w, ed } = await makeEditor();
  try {
    const cm = ed.cm;
    // 本用例只验上下文守卫，不渲染弹层（jsdom 无布局，show-hint 定位会失败）
    const origShowHint = w.CodeMirror.showHint;
    w.CodeMirror.showHint = () => {};
    ed.viewMode = 'edit'; // app.js 默认 preview，编辑态才有补全
    ed.tabs = [new w.TMConst.Tab('a.txt', '\\', '/docs/a.txt', 'text')];
    ed.activeTabIndex = 0;
    assert.strictEqual(w.TMKatexHint.contextOK(cm, ed), false, 'txt 纯文本必须排除');

    ed.tabs = [new w.TMConst.Tab('a.md', '\\', '/docs/a.md', 'markdown')];
    ed.activeTabIndex = 0;
    cm.setValue('```js\n\\\n```');
    cm.setCursor({ line: 1, ch: 1 });
    assert.strictEqual(w.TMKatexHint.contextOK(cm, ed), false, '围栏代码内不触发');

    cm.setValue('`\\`');
    cm.setCursor({ line: 0, ch: 2 });
    assert.strictEqual(w.TMKatexHint.contextOK(cm, ed), false, '行内代码内不触发');

    cm.setValue('\\');
    cm.setCursor({ line: 0, ch: 1 });
    assert.strictEqual(w.TMKatexHint.contextOK(cm, ed), true);
  } finally { cleanup(w); }
});

test('katex-hint: snippet 展开带 #1/#2 占位且 Tab 顺序跳转', async () => {
  const { w } = await makeEditor();
  try {
    const cm = w.CodeMirror(document.createElement('div'), { value: '\\' });
    cm.setCursor({ line: 0, ch: 1 });
    const api = w.TMKatexHint;
    api.applyCompletion(cm, { from: { line: 0, ch: 0 }, to: { line: 0, ch: 1 } }, { text: '\\frac' });
    assert.strictEqual(cm.getValue(), '\\frac{}{}');
    const st = cm._tmKatexSnippet;
    assert.strictEqual(st.stops.length, 2);
    assert.deepStrictEqual(cm.getCursor(), st.stops[0]);
    // 插入后光标已在 #1，idx=1 表示下一次 Tab 去 #2
    assert.strictEqual(st.stops[0].ch, 6);
    assert.strictEqual(st.stops[1].ch, 8);
    assert.strictEqual(st.idx, 1);
    cm.setCursor(st.stops[st.idx++]);
    assert.deepStrictEqual(cm.getCursor(), st.stops[1]);
  } finally { cleanup(w); }
});

test('katex-hint: 无待跳占位时 Tab/Esc 必须放行（否则 Tab 被吞掉）', async () => {
  const { w, ed } = await makeEditor();
  try {
    const cm = ed.cm;
    let tabHandler = null;
    let escHandler = null;
    for (const map of cm.state.keyMaps) {
      if (map && typeof map.Tab === 'function' && !tabHandler) tabHandler = map.Tab;
      if (map && typeof map.Esc === 'function' && !escHandler) escHandler = map.Esc;
    }
    assert.ok(tabHandler, '应安装 KaTeX 顶层 Tab keymap');
    assert.ok(escHandler, '应安装 KaTeX 顶层 Esc keymap');
    cm._tmKatexSnippet = null;
    // CM5 doHandleBinding 以 `bound(cm) != Pass` 判定已处理：返回 false 会吞掉按键
    assert.strictEqual(tabHandler(cm), w.CodeMirror.Pass, '无 snippet 时 Tab 应返回 CodeMirror.Pass（放行给缩进）');
    assert.strictEqual(escHandler(cm), w.CodeMirror.Pass, 'Esc 同样应放行');
    // 有待跳占位时仍须自己消费
    cm.setValue('abcdef');
    cm._tmKatexSnippet = { stops: [{ line: 0, ch: 1 }, { line: 0, ch: 3 }], idx: 1 };
    assert.strictEqual(tabHandler(cm), true, '有占位时 Tab 应消费并跳到下一个占位');
    assert.strictEqual(cm.getCursor().ch, 3, '光标应落到第二个占位');
    assert.strictEqual(cm.getCursor().line, 0);
  } finally { cleanup(w); }
});

test('katex-hint: 静态接线（index.html 脚本顺序 + CSS）', async () => {
  const fs = require('fs');
  const html = fs.readFileSync('src/index.html', 'utf8');
  const css = fs.readFileSync('src/styles.css', 'utf8');
  assert.ok(html.indexOf('lib/codemirror/addon/hint/show-hint.js') < html.indexOf('modules/katex-hint.js'));
  assert.ok(html.indexOf('modules/katex-hint.js') < html.indexOf('src="app.js"'));
  assert.match(css, /\.CodeMirror-hints\s*\{[^}]*z-index:\s*1201/);
});

test('katex-hint: 必带参数命令预置 snippet，展开后 KaTeX 可渲染（不标红）', async () => {
  const { w } = await makeEditor();
  try {
    const S = w.TMKatexHint.SNIPPETS;
    const B = String.fromCharCode(92);
    // 截图里报错的两个命令必须有带参数形态
    assert.strictEqual(S[B + 'Bbb'], B + 'mathbb{#1}', '\\Bbb 应展开为 \\mathbb{#1}');
    assert.strictEqual(S[B + 'Biggl'], B + 'Biggl({#1}' + B + 'Biggr)', '\\Biggl 应配对展开');

    // 抽查各族代表：字体/重音/双参数/定界符/箭头
    for (const cmd of ['mathfrak', 'acute', 'overbrace', 'overset', 'bigl', 'xrightarrow']) {
      assert.ok(S[B + cmd] && /#1/.test(S[B + cmd]), '\\' + cmd + ' 应有带占位 snippet');
    }
    // 全表 snippet 数应显著覆盖必带参数命令（不含原有 20 余条）
    assert.ok(Object.keys(S).length > 100, 'snippet 表应覆盖必带参数命令全集');

    // 本次新增的必带参数命令（不含原有的 \left/\right 等需手动配对的项）
    const ADDED = ['Bbb', 'mathfrak', 'mathscr', 'mathsf', 'mathtt', 'mathit', 'mathnormal',
      'mathsfit', 'bm', 'pmb', 'bold', 'textnormal', 'textrm', 'textbf', 'textit', 'textsf',
      'texttt', 'textmd', 'textup', 'acute', 'breve', 'check', 'ddot', 'dddot', 'ddddot',
      'grave', 'mathring', 'underbar', 'widecheck', 'utilde', 'c', 'H', 'r', 'u', 'v',
      'overbrace', 'underbrace', 'overleftarrow', 'overrightarrow', 'overleftrightarrow',
      'underleftarrow', 'underrightarrow', 'underleftrightarrow', 'overlinesegment',
      'underlinesegment', 'overbracket', 'underbracket', 'overgroup', 'undergroup',
      'widehat', 'widetilde', 'boxed', 'fbox', 'bcancel', 'xcancel', 'cancel', 'sout',
      'overparen', 'underparen', 'overset', 'underset', 'stackrel', 'big', 'Big', 'bigg',
      'Bigg', 'bigl', 'Bigl', 'bigm', 'Bigm', 'biggl', 'Biggl', 'biggm', 'Biggm',
      'xrightarrow', 'xleftarrow', 'xLeftarrow', 'xLeftrightarrow', 'xRightarrow',
      'xhookleftarrow', 'xhookrightarrow', 'xmapsto', 'xlongequal', 'xtofrom',
      'xleftrightarrow', 'xrightleftharpoons', 'xleftrightharpoons', 'xrightleftarrows',
      'xleftequilibrium', 'xrightequilibrium', 'xtwoheadleftarrow', 'xtwoheadrightarrow',
      'xrightharpoondown', 'xrightharpoonup', 'xleftharpoondown', 'xleftharpoonup',
      'operatornamewithlimits', 'substack', 'color'];

    // 把每个新增 snippet 的占位替换为 x，交给真实 KaTeX 渲染，不得出现 katex-error
    const katex = require('../node_modules/katex');
    let checked = 0;
    for (const cmd of ADDED) {
      const tpl = S[B + cmd];
      assert.ok(tpl && /#1/.test(tpl), '\\' + cmd + ' 应有带占位 snippet');
      const tex = tpl.replace(/#1/g, 'x').replace(/#2/g, 'y');
      const html = katex.renderToString('a ' + tex, { throwOnError: false });
      assert.ok(!/katex-error/.test(html), cmd + ' 展开后应可渲染: ' + tex);
      checked++;
    }
    assert.strictEqual(checked, ADDED.length, '应验证所有新增 snippet');
  } finally { cleanup(w); }
});
