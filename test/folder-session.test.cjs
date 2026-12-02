// 批次 B 回归：按文件夹保存/恢复标签会话 + 取消切换无副作用 + 侧边栏状态不被强制改写
const test = require('node:test');
const assert = require('node:assert');
const { buildEnv, cleanup, delay } = require('./helpers/app-env.cjs');

async function makeEditor() {
  const { w } = await buildEnv({ captureInitErr: true });
  await delay(300);
  const ed = w.editor;
  ed.renderFolderTree = async () => {};
  ed.startFolderWatch = async () => {};
  ed.saveSession = () => {};
  ed.addRecentWorkspace = () => {};
  ed.showSaveDialog = async () => 'discard';
  w.TauriApi.readFile = async () => 'B content';
  return { w, ed };
}

test('folder-session: 切走保存旧目录快照，切回恢复目标目录标签', async () => {
  const { w, ed } = await makeEditor();
  try {
    const a = new w.TMConst.Tab('a.md', 'A content', '/a/a.md');
    ed.tabs = [a];
    ed.activeTabIndex = 0;
    ed.workspaceFolder = '/a';
    ed.folderSessions = {
      '/b': {
        tabs: [{ name: 'b.md', filePath: '/b/b.md', cursorPos: { line: 0, ch: 0 }, scrollPos: { top: 0, left: 0 } }],
        activeFilePath: '/b/b.md',
        emptyTabs: false,
        expandedFolders: ['/b/docs'],
      },
    };
    await ed.switchWorkspace('/b', { confirm: false });
    assert.strictEqual(ed.workspaceFolder, '/b');
    assert.strictEqual(ed.tabs.length, 1);
    assert.strictEqual(ed.tabs[0].filePath, '/b/b.md');
    assert.strictEqual(ed.cm.getValue(), 'B content');
    assert.deepStrictEqual(Array.from(ed.expandedFolders), ['/b/docs']);
    const snapA = ed.folderSessions['/a'];
    assert.ok(snapA, '旧目录应留下快照');
    assert.strictEqual(snapA.tabs[0].filePath, '/a/a.md');
  } finally { cleanup(w); }
});

test('folder-session: 脏标签选取消时切换中止且无副作用', async () => {
  const { w, ed } = await makeEditor();
  try {
    const tab = new w.TMConst.Tab('a.md', 'dirty', '/a/a.md');
    tab.savedContent = 'clean';
    ed.tabs = [tab];
    ed.activeTabIndex = 0;
    ed.workspaceFolder = '/a';
    ed.showSaveDialog = async () => 'cancel';
    let rendered = 0;
    ed.renderFolderTree = async () => { rendered++; };
    const ok = await ed.switchWorkspace('/b', { confirm: false });
    assert.strictEqual(ok, false);
    assert.strictEqual(ed.workspaceFolder, '/a', '取消后工作区不应变化');
    assert.strictEqual(ed.tabs.length, 1, '取消后标签不应被关闭');
    assert.strictEqual(rendered, 0, '取消后不应刷新文件树');
  } finally { cleanup(w); }
});

test('folder-session: 放弃只回退内容不删除标签', async () => {
  const { w, ed } = await makeEditor();
  try {
    const tab = new w.TMConst.Tab('a.md', 'dirty', '/a/a.md');
    tab.savedContent = 'clean';
    ed.tabs = [tab];
    ed.activeTabIndex = 0;
    ed.workspaceFolder = '/a';
    ed.showSaveDialog = async () => 'discard';
    await ed.switchWorkspace('/b', { confirm: false });
    assert.strictEqual(ed.folderSessions['/a'].tabs[0].filePath, '/a/a.md');
    assert.strictEqual(tab.content, 'clean', '放弃应回退到 savedContent');
    assert.strictEqual(ed.tabs.includes(tab), false, '切走后视图上关闭旧标签');
  } finally { cleanup(w); }
});

test('folder-session: v2 会话仍可读取并补空 folderSessions', async () => {
  const { w, ed } = await makeEditor();
  try {
    w.localStorage.setItem(ed.sessionKey(), JSON.stringify({
      version: 2, tabs: [{ name: 'old.md', filePath: '/old/old.md' }],
      emptyTabs: false, activeFilePath: '/old/old.md', workspaceFolder: '/old',
    }));
    const loaded = ed.loadSession();
    assert.strictEqual(loaded.version, 2);
    assert.strictEqual(Object.keys(loaded.folderSessions).length, 0, 'v2 应补空 folderSessions');
    assert.strictEqual(loaded.tabs[0].filePath, '/old/old.md');
  } finally { cleanup(w); }
});

test('folder-session: 无工作区时顶层 emptyTabs 仍保留空态', async () => {
  const { w, ed } = await makeEditor();
  try {
    ed.workspaceFolder = null;
    ed.tabs = [];
    ed.activeTabIndex = -1;
    // 这里用真实 saveSession（makeEditor 里 stub 掉了）
    const realSave = Object.getPrototypeOf(ed).saveSession;
    realSave.call(ed);
    const data = JSON.parse(w.localStorage.getItem(ed.sessionKey()));
    assert.strictEqual(data.version, 3);
    assert.strictEqual(data.emptyTabs, true);
    assert.deepStrictEqual(data.folderSessions, {});
  } finally { cleanup(w); }
});

test('folder-session: 切换文件夹尊重 sidebarHidden 与面板折叠偏好', async () => {
  const { w, ed } = await makeEditor();
  try {
    ed.settings.sidebarHidden = true;
    ed.settings.filesCollapsed = true;
    ed.settings.outlineCollapsed = false;
    ed.workspaceFolder = '/a';
    await ed.switchWorkspace('/b', { confirm: false });
    const sidebar = w.document.getElementById('outline-sidebar');
    assert.ok(sidebar.classList.contains('hidden'), '用户隐藏侧边栏的偏好不应被切换文件夹覆盖');
    assert.strictEqual(ed.settings.sidebarHidden, true);
    assert.strictEqual(ed.settings.filesCollapsed, true);
    assert.strictEqual(ed.settings.outlineCollapsed, false);
  } finally { cleanup(w); }
});
