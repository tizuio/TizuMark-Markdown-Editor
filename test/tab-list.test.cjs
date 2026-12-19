// 标签页列表面板（Chrome 搜索标签页同款）—— 回归测试
// 功能：标签栏 ▾ 按钮打开浮层，列出所有已打开标签（文件名 + 相对目录 + 未保存标记 +
//      激活高亮 + 悬停全路径 title），按文件名/目录模糊过滤，↑↓/Enter 键盘导航，
//      行点击切换标签，行内 × 关闭，点外部/ESC 关闭。Ctrl+Shift+B 快捷键。
const fs = require('fs');
const path = require('path');
const { test } = require('node:test');
const assert = require('node:assert');
const { JSDOM } = require('jsdom');

// ---- 静态接线断言 ----

test('接线：index.html 有按钮/面板/输入/列表四元素 + tab-list.js 脚本', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.html'), 'utf8');
  for (const id of ['btn-tab-list', 'tab-list-panel', 'tab-list-input', 'tab-list-list']) {
    assert.ok(html.includes('id="' + id + '"'), id + ' 须存在于 index.html');
  }
  assert.ok(html.includes('modules/tab-list.js'), '须引入 tab-list.js');
});

test('接线：app.js 挂 mixin 并初始化', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  assert.ok(src.includes('TMTabList.mixin'), 'prototype 须挂 TMTabList.mixin');
  assert.ok(src.includes('this.initTabList()'), '构造期须调 initTabList');
});

test('接线：shortcuts.js 键位/预设/分组/派发', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'modules', 'shortcuts.js'), 'utf8');
  assert.ok(src.includes("tabList: { key: 'Ctrl+Shift+B', label: '标签页列表' }"), '默认键位');
  assert.strictEqual((src.match(/tabList:'Ctrl\+Shift\+B'/g) || []).length, 3, '三方案预设');
  assert.ok(src.includes("'prevTab', 'tabList'"), 'tabView 分组须含 tabList');
  assert.ok(src.includes('tabList: () => this.toggleTabListPanel()'), '全局派发');
});

test('接线：i18n 三语言面板文案', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'modules', 'i18n-data.js'), 'utf8');
  for (const key of ['tabListSearch', 'tabListEmpty', 'tabListNoTabs']) {
    const n = src.split(key + ':').length - 1;
    assert.ok(n >= 3, key + ' 须 zh/en/es 各一次，实际 ' + n);
  }
});

// ---- jsdom 集成 ----

const appjs = require('./helpers/app-bundle.cjs').readBundle();
const tauriApiSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'modules', 'tauri-api.js'), 'utf8');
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
    ed.t = (k) => {
      const M = { tabListSearch: '搜索已打开的标签页…', tabListEmpty: '没有匹配的标签页', tabListNoTabs: '没有已打开的标签页', close: '关闭' };
      return M[k] || k;
    };
    ed.tabs = [
      { name: 'A.md', filePath: 'D:/notes/A.md', isModified: false, kind: 'markdown' },
      { name: 'B笔记.md', filePath: 'D:/notes/sub/B笔记.md', isModified: true, kind: 'markdown' },
      { name: 'C.md', filePath: 'E:/other/C.md', isModified: false, kind: 'markdown' },
    ];
    ed.activeTabIndex = 0;
    ed.workspaceFolder = 'D:/notes';
    let switched = -1;
    const closed = [];
    ed.switchTab = (i) => { switched = i; ed.activeTabIndex = i; };
    ed.closeTab = async (i) => { closed.push(i); ed.tabs.splice(i, 1); if (ed.activeTabIndex >= ed.tabs.length) ed.activeTabIndex = ed.tabs.length - 1; };
    ed.switchedTo = () => switched;
    ed.closedAt = () => closed.slice();
    ed.cm = { focus() {} };
    // 四元素（真实 DOM 由 index.html 提供，测试里手工建）
    const mk = (tag, id, cls, parent) => {
      const el = document.createElement(tag);
      if (id) el.id = id;
      if (cls) el.className = cls;
      (parent || document.body).appendChild(el);
      return el;
    };
    const btnEl = mk('button', 'btn-tab-list', 'tab-list-btn');
    const panel = mk('div', 'tab-list-panel', 'tab-list-panel hidden');
    const input = mk('input', 'tab-list-input');
    input.type = 'text';
    mk('div', 'tab-list-list', 'tab-list-list', panel); // 与生产结构一致：input/list 嵌在 panel 内
    return ed;
  };

  // 1) initTabList 接线 + 按钮开合
  const ed = makeEditor();
  ed.initTabList();
  const btn = document.getElementById('btn-tab-list');
  const panel = document.getElementById('tab-list-panel');
  btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  results.push(['按钮点击 → 面板打开', !panel.classList.contains('hidden')]);
  results.push(['打开时输入框聚焦', document.getElementById('tab-list-input') === document.activeElement]);

  // 2) 全量渲染 + 激活高亮 + 未保存标记 + 悬停 title
  const items0 = [...panel.querySelectorAll('.tab-list-item')];
  results.push(['列出全部 3 个标签', items0.length === 3]);
  results.push(['激活标签行有 active 类', items0[0] && items0[0].classList.contains('active')]);
  results.push(['未保存标签有 • 标记', !!(items0[1] && items0[1].querySelector('.tab-list-modified'))]);
  results.push(['悬停 title = 完整绝对路径', items0[0] && items0[0].getAttribute('title') === 'D:/notes/A.md']);

  // 3) 相对路径：工作区内 → 相对；工作区外 → 绝对目录
  const dirs = items0.map(el => el.querySelector('.tab-list-dir').textContent);
  results.push(['工作区内目录显示相对路径', dirs[0] === '' || dirs[0] === '.' , dirs[0]]);
  results.push(['子目录相对路径', dirs[1] === 'sub', dirs[1]]);
  results.push(['工作区外目录显示绝对路径', dirs[2] === 'E:/other', dirs[2]]);

  // 4) 模糊过滤：输入 b → 仅 B笔记.md（名称含 b）；输入 other → 目录匹配 C.md
  const input = document.getElementById('tab-list-input');
  input.value = 'b笔记';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  let items = [...panel.querySelectorAll('.tab-list-item')];
  results.push(['按文件名模糊过滤', items.length === 1 && items[0].querySelector('.tab-list-name').textContent.includes('B笔记')]);
  input.value = 'other';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  items = [...panel.querySelectorAll('.tab-list-item')];
  results.push(['按目录模糊过滤', items.length === 1 && items[0].querySelector('.tab-list-name').textContent.includes('C.md')]);
  input.value = 'zzz不存在';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  results.push(['无匹配显示空态文案', panel.querySelector('.tab-list-empty') !== null
    && panel.querySelector('.tab-list-empty').textContent === '没有匹配的标签页']);
  input.value = '';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));

  // 5) 键盘导航：↓ ↓ Enter → 切到第 2 行（index 1）并关面板
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  const selIdx = [...panel.querySelectorAll('.tab-list-item')].findIndex(el => el.classList.contains('selected'));
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await delay(10);
  results.push(['键盘 ↑↓ 选中第 2 行', selIdx === 1]);
  results.push(['Enter 切换到该标签并关闭面板', ed.switchedTo() === 1 && panel.classList.contains('hidden')]);

  // 6) 行点击切换；× 关闭且面板保持打开、列表重渲染
  btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const items1 = [...panel.querySelectorAll('.tab-list-item')];
  items1[2].dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  results.push(['行点击切换标签', ed.switchedTo() === 2]);
  btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const items2 = [...panel.querySelectorAll('.tab-list-item')];
  const closeBtn = items2[0].querySelector('.tab-list-close');
  closeBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await delay(10);
  const items3 = [...panel.querySelectorAll('.tab-list-item')];
  results.push(['× 关闭标签且面板保持打开', ed.closedAt().includes(0) && !panel.classList.contains('hidden')]);
  results.push(['关闭后列表重渲染（索引对齐）', items3.length === ed.tabs.length]);
  results.push(['× 点击不触发行切换', ed.switchedTo() === 2]);

  // 7) ESC 关闭
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  results.push(['ESC 关闭面板', panel.classList.contains('hidden')]);

  // 8) 点外部关闭
  btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  document.body.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true }));
  results.push(['点击面板外部关闭', panel.classList.contains('hidden')]);

  // 9) 按钮自身点击在面板开着时不误关（stopPropagation + btn.contains 判定）
  btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); // open
  btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); // toggle → close
  results.push(['按钮再次点击 → toggle 关闭', panel.classList.contains('hidden')]);

  // 10) 全部关完 → 面板收起
  btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  while (ed.tabs.length) {
    const x = panel.querySelector('.tab-list-close');
    x.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await delay(5);
  }
  results.push(['关闭全部标签 → 面板自动收起', panel.classList.contains('hidden')]);

  // 11) 空态：无 tabs 时打开显示「没有已打开的标签页」
  btn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  results.push(['空态文案', panel.querySelector('.tab-list-empty') !== null
    && panel.querySelector('.tab-list-empty').textContent === '没有已打开的标签页']);

  return results;
};

const combined = selectSrc + '\n;\n' + tauriApiSrc + '\n;\n' + previewControllerSrc + '\n;\n' + appjs
  + '\n;window.__harnessPromise = (' + harnessFn.toString() + ')()'
  + '.catch(e => { window.__harnessError = e.message + " @ " + (e.stack || "").split("\\n").slice(0, 6).join(" | "); return []; });';

test('harness 无未捕获异常', async () => {
  await window.__harnessPromise;
  assert.ok(!window.__harnessError, 'harness 异常: ' + (window.__harnessError || ''));
});
const s = window.document.createElement('script');
s.textContent = combined;
window.document.body.appendChild(s);

const NAMES = [
  '按钮点击 → 面板打开',
  '打开时输入框聚焦',
  '列出全部 3 个标签',
  '激活标签行有 active 类',
  '未保存标签有 • 标记',
  '悬停 title = 完整绝对路径',
  '工作区内目录显示相对路径',
  '子目录相对路径',
  '工作区外目录显示绝对路径',
  '按文件名模糊过滤',
  '按目录模糊过滤',
  '无匹配显示空态文案',
  '键盘 ↑↓ 选中第 2 行',
  'Enter 切换到该标签并关闭面板',
  '行点击切换标签',
  '× 关闭标签且面板保持打开',
  '关闭后列表重渲染（索引对齐）',
  '× 点击不触发行切换',
  'ESC 关闭面板',
  '点击面板外部关闭',
  '按钮再次点击 → toggle 关闭',
  '关闭全部标签 → 面板自动收起',
  '空态文案',
];

for (const name of NAMES) {
  test(name, async () => {
    const results = await window.__harnessPromise;
    const item = results.find((r) => r[0] === name);
    assert.ok(item && item[1] === true, name + (item ? ' | ' + (item[2] || '') : ' (结果缺失)'));
  });
}
