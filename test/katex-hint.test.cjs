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

test('katex-hint: 静态接线（index.html 脚本顺序 + CSS）', async () => {
  const fs = require('fs');
  const html = fs.readFileSync('src/index.html', 'utf8');
  const css = fs.readFileSync('src/styles.css', 'utf8');
  assert.ok(html.indexOf('lib/codemirror/addon/hint/show-hint.js') < html.indexOf('modules/katex-hint.js'));
  assert.ok(html.indexOf('modules/katex-hint.js') < html.indexOf('src="app.js"'));
  assert.match(css, /\.CodeMirror-hints\s*\{[^}]*z-index:\s*1201/);
});
