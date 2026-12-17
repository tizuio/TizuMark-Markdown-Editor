// 选中字数统计（issue #119）—— 回归测试
// 功能：编辑器选中文本（含多选）→ 状态栏显示「选中字数: N」；预览区选中文本 → 同一 span 显示；
//      无选中隐藏；切 tab 显式清零；三语言文案。口径 = 原始字符数（与「原始字数」一致）。
const fs = require('fs');
const path = require('path');
const { test } = require('node:test');
const assert = require('node:assert');
const { JSDOM } = require('jsdom');
const { countSelectionStats } = require('../src/modules/word-count.js');

// ---- 纯函数：countSelectionStats ----

test('纯函数：空/无字符串段 → count 0', () => {
  assert.deepStrictEqual(countSelectionStats([]), { count: 0, ranges: 0 });
  assert.deepStrictEqual(countSelectionStats(null), { count: 0, ranges: 0 });
  assert.deepStrictEqual(countSelectionStats([undefined, null, '']), { count: 0, ranges: 0 });
});

test('纯函数：单段字符数（含换行/markdown 标记，与原始字数同口径）', () => {
  const r = countSelectionStats(['# 标题\n\n正文']);
  assert.strictEqual(r.count, '# 标题\n\n正文'.length);
  assert.strictEqual(r.ranges, 1);
});

test('纯函数：多选各段求和、ranges = 非空段数（空段过滤）', () => {
  const r = countSelectionStats(['abc', '', '中文']);
  assert.strictEqual(r.count, 5);
  assert.strictEqual(r.ranges, 2);
});

test('纯函数：非字符串段被过滤', () => {
  assert.deepStrictEqual(countSelectionStats(['ok', 42, {}]), { count: 2, ranges: 1 });
});

// ---- 静态接线断言 ----

test('接线：editor-core cursorActivity 挂编辑器选中统计', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'modules', 'editor-core.js'), 'utf8');
  assert.ok(src.includes('updateSelectionCount(WordCount.countSelectionStats(this.cm.getSelections()))'),
    'cursorActivity 内须刷新编辑器选中统计');
});

test('接线：switchTab 切标签显式清零', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'modules', 'tabs.js'), 'utf8');
  assert.ok(src.includes('this.resetSelectionCount()'), 'switchTab 须 resetSelectionCount');
});

test('接线：app.js 启动挂预览 selectionchange 监听', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  assert.ok(src.includes('this._initSelectionCountListener()'), '启动须挂监听');
});

test('接线：状态栏 HTML 有 #selection-count 且默认 hidden', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.html'), 'utf8');
  assert.ok(/<span id="selection-count" hidden>/.test(html), 'index.html 须含默认 hidden 的 span');
});

test('接线：i18n 三语言都有 selectedChars / selectedCharsMulti', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'modules', 'i18n-data.js'), 'utf8');
  for (const key of ['selectedChars', 'selectedCharsMulti']) {
    const n = src.split(key + ':').length - 1;
    assert.ok(n >= 3, key + ' 须在 zh/en/es 至少各出现一次，实际 ' + n);
  }
});

// ---- jsdom 集成：mixin 方法 + selectionchange 监听 ----
// 模式同 tab-drag.test.cjs：整包源码以 <script> 注入 jsdom 页内执行，harness 在页内返回结果数组。

const appjs = require('./helpers/app-bundle.cjs').readBundle();
const tauriApiSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'modules', 'tauri-api.js'), 'utf8');
// app.js 运行时/顶层依赖（同生产 index.html 顺序，同 tab-drag.test.cjs 口径）
const selectSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'modules', 'select.js'), 'utf8');
const previewControllerSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'controllers', 'preview-controller.js'), 'utf8');

const HTML = '<!DOCTYPE html><html><body></body></html>';
const dom = new JSDOM(HTML, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'http://localhost/' });
const { window } = dom;
window.__TAURI__ = {
  core: { invoke: () => Promise.resolve(null) },
  event: { listen: () => Promise.resolve({ unlisten() {} }) }, shell: {}, path: {}, app: {},
};

const harnessFn = async function () {
  const results = [];
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));

  const makeEditor = () => {
    const ed = Object.create(MarkdownEditor.prototype);
    ed.settings = { language: 'zh' };
    ed.t = (k, p) => {
      const M = {
        selectedChars: '选中字数: {chars}',
        selectedCharsMulti: '选中字数 {ranges} 处 / {chars} 字',
      };
      return M[k] ? M[k].replace(/\{(\w+)\}/g, (_, n) => p[n]) : k;
    };
    // CM 桩：getSelections 可控；wrapper 元素用于「编辑器内选中」排除判定
    const wrapper = document.createElement('div');
    wrapper.className = 'CodeMirror';
    document.body.appendChild(wrapper);
    let sels = [];
    ed.cm = { getWrapperElement: () => wrapper, getSelections: () => sels, getValue: () => '' };
    ed.setSels = (arr) => { sels = arr; };
    const el = document.createElement('span');
    el.id = 'selection-count';
    el.hidden = true;
    document.body.appendChild(el);
    ed.selectionCountEl = el;
    ed.preview = document.createElement('div');
    ed.preview.id = 'preview';
    document.body.appendChild(ed.preview);
    return ed;
  };

  // 1) updateSelectionCount：显示/多选/隐藏/幂等
  const ed1 = makeEditor();
  ed1.updateSelectionCount(window.WordCount.countSelectionStats(['abc']));
  results.push(['有选中 → 显示且文案正确', ed1.selectionCountEl.hidden === false
    && ed1.selectionCountEl.textContent === '选中字数: 3']);
  ed1.updateSelectionCount(window.WordCount.countSelectionStats(['ab', '', '中文']));
  results.push(['多选 → 处数 + 合计文案', ed1.selectionCountEl.hidden === false
    && ed1.selectionCountEl.textContent === '选中字数 2 处 / 4 字']);
  ed1.resetSelectionCount();
  ed1.resetSelectionCount();
  results.push(['清零后隐藏（幂等）', ed1.selectionCountEl.hidden === true]);

  // 2) selectionchange：预览区选中 → 显示
  const ed2 = makeEditor();
  ed2._initSelectionCountListener();
  results.push(['监听只挂一次', ed2._selCountListenerOn === true]);
  ed2._initSelectionCountListener();
  const textNode = document.createTextNode('预览选中的文字');
  ed2.preview.appendChild(textNode);
  window.getSelection = () => ({
    rangeCount: 1, isCollapsed: false, anchorNode: textNode, toString: () => '预览选中的文字',
  });
  document.dispatchEvent(new window.Event('selectionchange'));
  await delay(90);
  results.push(['预览区选中 → 显示统计（50ms 节流后）', ed2.selectionCountEl.hidden === false
    && ed2.selectionCountEl.textContent === '选中字数: 7']);

  // 3) selectionchange：编辑器内 DOM 选中被排除（不双计，且不改现状）
  const ed3 = makeEditor();
  ed3._initSelectionCountListener();
  ed3.updateSelectionCount(window.WordCount.countSelectionStats(['编辑器口径']));
  const before = ed3.selectionCountEl.textContent;
  const cmNode = document.createTextNode('cm text');
  ed3.cm.getWrapperElement().appendChild(cmNode);
  window.getSelection = () => ({
    rangeCount: 1, isCollapsed: false, anchorNode: cmNode, toString: () => 'cm text',
  });
  document.dispatchEvent(new window.Event('selectionchange'));
  await delay(90);
  results.push(['CM 内选中被 selectionchange 排除（保持 cursorActivity 口径）',
    ed3.selectionCountEl.hidden === false && ed3.selectionCountEl.textContent === before]);

  // 4) selectionchange：预览区外选中 → 隐藏；折叠 → 隐藏
  const ed4 = makeEditor();
  ed4._initSelectionCountListener();
  ed4.updateSelectionCount(window.WordCount.countSelectionStats(['keep']));
  const outside = document.createElement('div');
  document.body.appendChild(outside);
  window.getSelection = () => ({
    rangeCount: 1, isCollapsed: false, anchorNode: outside, toString: () => 'side',
  });
  document.dispatchEvent(new window.Event('selectionchange'));
  await delay(90);
  results.push(['预览区外选中 → 隐藏', ed4.selectionCountEl.hidden === true]);
  ed4.updateSelectionCount(window.WordCount.countSelectionStats(['keep']));
  window.getSelection = () => ({ rangeCount: 1, isCollapsed: true, anchorNode: null, toString: () => '' });
  document.dispatchEvent(new window.Event('selectionchange'));
  await delay(90);
  results.push(['折叠（点击光标）→ 隐藏', ed4.selectionCountEl.hidden === true]);

  // 5) cursorActivity 口径：cm.getSelections 喂给 updateSelectionCount
  const ed5 = makeEditor();
  ed5.setSels(['选中内容']);
  ed5.updateSelectionCount(window.WordCount.countSelectionStats(ed5.cm.getSelections()));
  results.push(['编辑器选中 → 显示统计', ed5.selectionCountEl.hidden === false
    && ed5.selectionCountEl.textContent === '选中字数: 4']);
  ed5.setSels([]);
  ed5.updateSelectionCount(window.WordCount.countSelectionStats(ed5.cm.getSelections()));
  results.push(['编辑器取消选中 → 隐藏', ed5.selectionCountEl.hidden === true]);

  return results;
};

const combined = selectSrc + '\n;\n' + tauriApiSrc + '\n;\n' + previewControllerSrc + '\n;\n' + appjs + '\n;window.__harnessPromise = (' + harnessFn.toString() + ')();';
const s = window.document.createElement('script');
s.textContent = combined;
window.document.body.appendChild(s);

const NAMES = [
  '有选中 → 显示且文案正确',
  '多选 → 处数 + 合计文案',
  '清零后隐藏（幂等）',
  '监听只挂一次',
  '预览区选中 → 显示统计（50ms 节流后）',
  'CM 内选中被 selectionchange 排除（保持 cursorActivity 口径）',
  '预览区外选中 → 隐藏',
  '折叠（点击光标）→ 隐藏',
  '编辑器选中 → 显示统计',
  '编辑器取消选中 → 隐藏',
];

for (const name of NAMES) {
  test(name, async () => {
    const results = await window.__harnessPromise;
    const item = results.find((r) => r[0] === name);
    assert.ok(item && item[1] === true, name + (item ? '' : ' (结果缺失)'));
  });
}
