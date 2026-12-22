// 拖树文件到编辑器插入链接/图片（2026-12-22 用户需求）：源码/实时预览模式下，
// 从左侧文件目录拖 图片/md 文件 到编辑器 → 落点插入 ![alt](相对路径) / [文件名](相对路径)。
// 目录落点仍走原移动语义（file-tree-dnd.test.cjs 覆盖），互不干扰。
// 约束：Tauri 原生 IDropTarget 拒绝页面内部 HTML5 DnD → 必须走指针事件管线（见 files.js 注释）。
const test = require('node:test');
const assert = require('node:assert');
const { buildEnv, cleanup, delay } = require('./helpers/app-env.cjs');

async function makeEditor() {
  const { w } = await buildEnv({ captureInitErr: true });
  await delay(300);
  return { w, ed: w.editor };
}
function stubUi(ed) {
  ed.showPromptDialog = async () => null;
  ed.showConfirmDialog = async () => false;
  ed.showToast = () => {};
  ed.setStatus = () => {};
  ed.updateTabBar = () => {};
  ed.saveSession = () => {};
}

// ── _relPathBetween 纯函数 ──
test('treedrop: _relPathBetween 同目录/子目录/上级/跨目录/大小写不敏感/自身', async () => {
  const { w, ed } = await makeEditor();
  try {
    stubUi(ed);
    assert.strictEqual(ed._relPathBetween('/root/notes/a.md', '/root/notes/b.md'), 'b.md', '同目录');
    assert.strictEqual(ed._relPathBetween('/root/notes/a.md', '/root/notes/img/x.png'), 'img/x.png', '子目录');
    assert.strictEqual(ed._relPathBetween('/root/notes/sub/a.md', '/root/notes/b.md'), '../b.md', '上一级');
    assert.strictEqual(ed._relPathBetween('/root/notes/sub/deep/a.md', '/root/notes/b.md'), '../../b.md', '上两级');
    assert.strictEqual(ed._relPathBetween('C:/Docs/a.md', 'c:/docs/img/p.png'), 'img/p.png', '大小写不敏感命中公共前缀');
    assert.strictEqual(ed._relPathBetween('D:/other/a.md', 'C:/docs/b.md'), 'C:/docs/b.md', '无公共前缀回退绝对路径');
    assert.strictEqual(ed._relPathBetween('/root/a.md', '/root/a.md'), '.', '自身 → .（调用方视为无效）');
    assert.strictEqual(ed._relPathBetween('C://docs//a.md', 'C:/docs/b.md'), 'b.md', '反斜杠归一');
  } finally { cleanup(w); }
});

// ── _treeDropSnippet 纯函数 ──
test('treedrop: snippet 图片引用语法/md 跳转链接/其他类型与目录为 null/特殊字符编码', async () => {
  const { w, ed } = await makeEditor();
  try {
    stubUi(ed);
    ed.activeTab.filePath = '/root/notes/a.md';
    assert.strictEqual(
      ed._treeDropSnippet({ path: '/root/notes/shot.png', is_dir: false }),
      '![shot](shot.png)', '图片 → 引用语法（不复制，引用原位置）');
    assert.strictEqual(
      ed._treeDropSnippet({ path: '/root/notes/guide.md', is_dir: false }),
      '[guide.md](guide.md)', 'md → 跳转链接');
    assert.strictEqual(
      ed._treeDropSnippet({ path: '/root/img/pic 1 (2).png', is_dir: false }),
      '![pic 1 (2)](../img/pic%201%20%282%29.png)', '空格/括号百分号编码');
    assert.strictEqual(ed._treeDropSnippet({ path: '/root/notes/t.txt', is_dir: false }), null, '明文不支持插入');
    assert.strictEqual(ed._treeDropSnippet({ path: '/root/notes/sub', is_dir: true }), null, '目录不插入（走移动）');
    assert.strictEqual(ed._treeDropSnippet({ path: '/root/notes/a.md', is_dir: false }), null, '拖自身（基准=目标）无效');
  } finally { cleanup(w); }
});

test('treedrop: snippet 未命名文档回退相对工作区根', async () => {
  const { w, ed } = await makeEditor();
  try {
    stubUi(ed);
    ed.activeTab.filePath = null;
    ed.workspaceFolder = '/root';
    assert.strictEqual(
      ed._treeDropSnippet({ path: '/root/img/x.png', is_dir: false }),
      '![x](img/x.png)', '无文档路径 → 相对工作区根');
  } finally { cleanup(w); }
});

// ── 落点分流接线 ──
test('treedrop: 编辑器落点插入且不触发移动管线；非法类型维持取消', async () => {
  const { w, ed } = await makeEditor();
  try {
    stubUi(ed);
    const container = w.document.querySelector('.editor-container');
    assert.ok(container, '编辑容器应存在');
    w.document.elementFromPoint = () => container;
    let pasteCalled = 0;
    ed.fileTreePaste = async () => { pasteCalled++; };
    ed.activeTab.filePath = '/root/notes/a.md';
    ed.setViewMode('edit');
    ed.cm.setValue('hello\n');

    // 图片 → 落点插入，不走移动，_treeDragDropDone 不置位（_treeDragEnd 恢复剪贴板快照）
    ed._treeDragState = { entry: { path: '/root/notes/shot.png', is_dir: false }, active: true };
    await ed._treeDragDrop(300, 200);
    assert.ok(ed.cm.getValue().includes('![shot](shot.png)'), '应插入图片引用语法');
    assert.strictEqual(pasteCalled, 0, '编辑器落点不得触发移动管线');
    assert.notStrictEqual(ed._treeDragDropDone, true, '插入不消费剪切剪贴板，应保留取消恢复路径');

    // 明文拖到编辑器：_treeDropTargetEditor 判 null → 落到目录解析（elementFromPoint 命中编辑容器
    // 不在树内）→ info=null 非法 → 不插入不移动
    ed.cm.setValue('hello\n');
    ed._treeDragState = { entry: { path: '/root/notes/t.txt', is_dir: false }, active: true };
    await ed._treeDragDrop(300, 200);
    assert.strictEqual(ed.cm.getValue(), 'hello\n', '明文不应插入');
    assert.strictEqual(pasteCalled, 0, '非法落点不应触发移动');

    // md → 插入跳转链接
    ed._treeDragState = { entry: { path: '/root/notes/guide.md', is_dir: false }, active: true };
    await ed._treeDragDrop(300, 200);
    assert.ok(ed.cm.getValue().includes('[guide.md](guide.md)'), '应插入 md 跳转链接');
  } finally { cleanup(w); }
});

test('treedrop: 实时预览模式用当前光标插入（遮罩坐标不可靠，同既有口径）', async () => {
  const { w, ed } = await makeEditor();
  try {
    stubUi(ed);
    ed.activeTab.filePath = '/root/a.md';
    ed.viewMode = 'wysiwyg'; // 直接置态（不走预渲染管线），仅验证插入分支
    w.document.elementFromPoint = () => w.document.querySelector('.editor-container');
    ed.cm.setValue('# 标题\n');
    ed.cm.setCursor({ line: 1, ch: 0 });
    ed._treeDragState = { entry: { path: '/root/img/p.png', is_dir: false }, active: true };
    await ed._treeDragDrop(999, 999); // 坐标不参与，落当前光标
    assert.ok(ed.cm.getValue().includes('![p](img/p.png)'), '应插到当前光标处');
  } finally { cleanup(w); }
});

// ── 拖拽反馈（光标 copy / 编辑器高亮 / ghost 插入变体 / 收尾清理）──
test('treedrop: 拖拽悬停编辑器 copy 光标+高亮，mouseup 插入并清理高亮', async () => {
  const { w, ed } = await makeEditor();
  try {
    stubUi(ed);
    const d = w.document;
    // 真实树：需要一行可 mousedown 的节点
    w.TauriApi.listDir = async () => [{ name: 'shot.png', path: '/root/shot.png', is_dir: false }];
    ed.expandedFolders = ed.expandedFolders || new Set();
    ed.workspaceFolder = '/root';
    await ed.renderFolderTree();
    const row = d.querySelector('#folder-tree .tree-node[data-path="/root/shot.png"] > .tree-row');
    assert.ok(row, '树节点行应渲染');
    const container = d.querySelector('.editor-container');
    d.elementFromPoint = () => container;
    ed.activeTab.filePath = '/root/a.md';
    ed.setViewMode('edit');

    const mouse = (type, el, x, y) => el.dispatchEvent(new w.MouseEvent(type, {
      button: 0, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    mouse('mousedown', row, 10, 10);
    mouse('mousemove', d, 400, 200);
    assert.strictEqual(d.body.style.cursor, 'copy', '悬停编辑器应为 copy 光标');
    assert.ok(container.classList.contains('tree-drop-insert'), '编辑器应有插入高亮');
    assert.ok(d.querySelector('.tree-drag-ghost.tree-drag-ghost--insert'), '影子应为插入态变体');
    mouse('mouseup', d, 400, 200);
    await delay(50);
    assert.ok(ed.cm.getValue().includes('![shot](shot.png)'), 'mouseup 应插入');
    assert.ok(!container.classList.contains('tree-drop-insert'), '收尾应清理编辑器高亮');
    assert.notStrictEqual(d.body.style.cursor, 'copy', '收尾应还原光标');
  } finally { cleanup(w); }
});
