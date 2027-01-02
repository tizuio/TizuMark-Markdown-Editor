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
    const container = w.document.querySelector('.editor-pane');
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
    w.document.elementFromPoint = () => w.document.querySelector('.editor-pane');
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
    const container = d.querySelector('.editor-pane');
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

// ── OS 资源管理器拖入编辑器插入（2027-01-01）──
// Tauri 原生拖放（drag-over/drop 带 position 物理像素）→ 逻辑坐标 → 编辑器落点
// 插入引用，与树拖入同一条 _treeDropSnippet 管线；其余位置维持打开语义。
test('osdrop: _osDragEditorInsert 盘内相对/盘外绝对/多文件合并/不适用类型过滤', async () => {
  const { w, ed } = await makeEditor();
  try {
    stubUi(ed);
    const d = w.document;
    d.elementFromPoint = () => d.querySelector('.editor-pane');
    ed.activeTab.filePath = '/root/notes/a.md';
    ed.setViewMode('edit');

    // 工作区内 → 相对路径（与树拖入口径一致）
    let t = ed._osDragEditorInsert(['/root/img/p.png'], 300, 200);
    assert.ok(t && t.snippets[0] === '![p](../img/p.png)', '盘内图片 → 相对路径引用');
    // 无公共前缀（跨盘/盘外）→ 绝对路径回退（_relPathBetween 既有口径）
    t = ed._osDragEditorInsert(['D:/media/shot 1.png'], 300, 200);
    assert.ok(t && t.snippets[0] === '![shot 1](D:/media/shot%201.png)', '盘外图片 → 绝对路径引用');
    // 盘外 md → 绝对路径链接
    t = ed._osDragEditorInsert(['D:/docs/guide.md'], 300, 200);
    assert.ok(t && t.snippets[0] === '[guide.md](D:/docs/guide.md)', '盘外 md → 绝对路径链接');
    // 多文件（图片+md 混合）逐个生成、按顺序合并
    t = ed._osDragEditorInsert(['/root/img/p.png', '/root/notes/g.md'], 300, 200);
    assert.ok(t && t.snippets.length === 2 && t.snippets[1] === '[g.md](g.md)', '多文件按顺序生成片段');
    // 明文/目录被过滤；全不适用 → null（调用方回落打开语义）
    assert.strictEqual(ed._osDragEditorInsert(['D:/x/t.txt'], 300, 200), null, '明文不支持插入');
    assert.strictEqual(ed._osDragEditorInsert(['/root/sub'], 300, 200), null, '目录不支持插入');
    assert.strictEqual(ed._osDragEditorInsert([], 300, 200), null, '空列表 → null');
    // 混合：可插入项保留、明文过滤
    t = ed._osDragEditorInsert(['/root/img/p.png', 'D:/x/t.txt'], 300, 200);
    assert.ok(t && t.snippets.length === 1, '混合拖入只取可插入项');
  } finally { cleanup(w); }
});

test('osdrop: 非编辑器位置/非 markdown tab/预览模式 → null（维持打开语义）', async () => {
  const { w, ed } = await makeEditor();
  try {
    stubUi(ed);
    const d = w.document;
    const container = d.querySelector('.editor-pane');
    ed.activeTab.filePath = '/root/notes/a.md';
    ed.setViewMode('edit');
    // 落点不在编辑器容器内（stub 到树节点区域）→ null
    d.elementFromPoint = () => d.querySelector('#folder-tree') || d.body;
    assert.strictEqual(ed._osDragEditorInsert(['/root/img/p.png'], 10, 10), null, '编辑器外落点 → null');
    // 图片 tab：非 markdown 文档不插入
    d.elementFromPoint = () => container;
    ed.activeTab.filePath = '/root/img/p.png'; // 图片 tab
    assert.strictEqual(ed._osDragEditorInsert(['/root/img/q.png'], 300, 200), null, '图片 tab 不插入');
    // 纯预览模式不插入
    ed.activeTab.filePath = '/root/notes/a.md';
    ed.viewMode = 'preview';
    assert.strictEqual(ed._osDragEditorInsert(['/root/img/p.png'], 300, 200), null, '纯预览模式不插入');
  } finally { cleanup(w); }
});

test('osdrop: _insertOsDragAtEditor 落点写入编辑器并返回 true；_osDragLogicalPos 物理坐标换算', async () => {
  const { w, ed } = await makeEditor();
  try {
    stubUi(ed);
    const d = w.document;
    d.elementFromPoint = () => d.querySelector('.editor-pane');
    ed.activeTab.filePath = '/root/notes/a.md';
    ed.setViewMode('edit');
    ed.cm.setValue('hello\n');
    const ok = ed._insertOsDragAtEditor(['/root/img/p.png', '/root/notes/g.md'], 300, 100);
    assert.strictEqual(ok, true, '编辑器落点应插入成功');
    assert.ok(ed.cm.getValue().includes('![p](../img/p.png)'), '图片引用已写入');
    assert.ok(ed.cm.getValue().includes('[g.md](g.md)'), 'md 链接已写入（同一次插入合并）');
    // 物理坐标 → 逻辑坐标（jsdom dpr=1 → 原样）；缺失 position → null
    // （跨 realm 对象不能 deepStrictEqual：app 内对象原型来自 jsdom window）
    const lp = ed._osDragLogicalPos({ x: 200, y: 100 });
    assert.strictEqual(lp && lp.x, 200, 'x 原样（dpr=1）');
    assert.strictEqual(lp && lp.y, 100, 'y 原样（dpr=1）');
    assert.strictEqual(ed._osDragLogicalPos(null), null);
    assert.strictEqual(ed._osDragLogicalPos({ x: 1 }), null);
  } finally { cleanup(w); }
});

test('osdrop: 悬停 UI 分流——编辑器落点隐藏打开遮罩+插入高亮，编辑器外维持打开遮罩', async () => {
  const { w, ed } = await makeEditor();
  try {
    stubUi(ed);
    const d = w.document;
    const container = d.querySelector('.editor-pane');
    const appEl = d.getElementById('app');
    const overlay = d.getElementById('drag-overlay');
    ed.activeTab.filePath = '/root/notes/a.md';
    ed.setViewMode('edit');
    d.elementFromPoint = () => container;

    // 编辑器落点：隐藏遮罩、编辑器高亮、copy 光标
    ed._osDragUpdateUi({ paths: ['/root/img/p.png'], position: { x: 600, y: 400 } }, appEl, overlay);
    assert.ok(!appEl.classList.contains('drag-over'), '编辑器落点不应有全局 drag-over 态');
    assert.ok(overlay.classList.contains('hidden'), '编辑器落点应隐藏打开遮罩');
    assert.ok(container.classList.contains('tree-drop-insert'), '编辑器应有插入高亮');
    assert.strictEqual(d.body.style.cursor, 'copy', 'copy 光标表态');

    // 编辑器外（明文文件）：还原遮罩与打开语义，清理插入高亮
    ed._osDragUpdateUi({ paths: ['D:/x/t.txt'], position: { x: 600, y: 400 } }, appEl, overlay);
    assert.ok(appEl.classList.contains('drag-over'), '打开落点应有全局 drag-over 态');
    assert.ok(!overlay.classList.contains('hidden'), '打开落点应显示遮罩');
    assert.ok(!container.classList.contains('tree-drop-insert'), '应清理插入高亮');
    assert.notStrictEqual(d.body.style.cursor, 'copy', '应还原光标');

    // drag-leave / drop 后 UI 复位（_osDragResetUi）
    ed._osDragUpdateUi({ paths: ['/root/img/p.png'], position: { x: 600, y: 400 } }, appEl, overlay);
    ed._osDragResetUi(appEl, overlay);
    assert.ok(!container.classList.contains('tree-drop-insert'), '复位后清理高亮');
    assert.notStrictEqual(d.body.style.cursor, 'copy', '复位后还原光标');
  } finally { cleanup(w); }
});
