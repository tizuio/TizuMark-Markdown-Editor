// 批次 A 回归：同名自动改名 + 原子新建 + txt 零高亮 + 新建后自动打开
const test = require('node:test');
const assert = require('node:assert');
const { buildEnv, cleanup, delay } = require('./helpers/app-env.cjs');

async function makeEditor() {
  const { w } = await buildEnv({ captureInitErr: true });
  await delay(300);
  return { w, ed: w.editor };
}

function stubUi(ed, opts = {}) {
  ed.showPromptDialog = opts.prompt || (async () => null);
  ed.showToast = () => {};
  ed.setStatus = () => {};
  ed.renderFolderTree = async () => {};
  ed.updateTabBar = () => {};
  ed.saveSession = () => {};
  ed.highlightTreeActiveFile = () => {};
}

test('new-file-safety: uniqueFilePath 追加序号，已带序号时递增而不累积', async () => {
  const { w, ed } = await makeEditor();
  try {
    const existing = ['a.md', 'a (1).md', 'README'];
    w.TauriApi.listDir = async ({ path }) => existing
      .filter(n => path === '/docs')
      .map(n => ({ name: n, path: '/docs/' + n, is_dir: false }));
    assert.strictEqual(await ed.uniqueFilePath('/docs/free.md'), '/docs/free.md');
    assert.strictEqual(await ed.uniqueFilePath('/docs/a.md'), '/docs/a (2).md');
    assert.strictEqual(await ed.uniqueFilePath('/docs/README'), '/docs/README (1)');
  } finally { cleanup(w); }
});

test('new-file-safety: pathExists 大小写不敏感（与 _pathKey 一致）', async () => {
  const { w, ed } = await makeEditor();
  try {
    w.TauriApi.listDir = async () => [{ name: 'Note.md', path: '/docs/Note.md', is_dir: false }];
    assert.strictEqual(await ed.pathExists('/docs/note.md'), true);
  } finally { cleanup(w); }
});

test('new-file-safety: 兼容 Rust DirListing 对象返回（真机 list_dir 非裸数组）', async () => {
  const { w, ed } = await makeEditor();
  try {
    // 真机 Rust list_dir 返回 { entries, truncated }，旧 mock 用裸数组掩盖了这一差异
    w.TauriApi.listDir = async ({ path }) => path === '/docs'
      ? { entries: [{ name: 'a.md', path: '/docs/a.md', is_dir: false, size: 1, mtime: 1, created: 1 }], truncated: false }
      : { entries: [], truncated: false };
    assert.strictEqual(await ed.pathExists('/docs/a.md'), true, 'DirListing 结构应识别已存在文件');
    assert.strictEqual(await ed.uniqueFilePath('/docs/a.md'), '/docs/a (1).md', '唯一路径应基于真实返回结构改名');
  } finally { cleanup(w); }
});

test('new-file-safety: 文件树新建走 create_new，自动改名后打开并聚焦', async () => {
  const { w, ed } = await makeEditor();
  try {
    const writes = [], opened = [];
    stubUi(ed, { prompt: async () => 'note.md' });
    w.TauriApi.writeFile = async (args) => { writes.push(args); };
    // note.md 已存在 → 自动改名 note (1).md
    w.TauriApi.listDir = async ({ path }) => path === '/docs'
      ? [{ name: 'note.md', path: '/docs/note.md', is_dir: false }] : [];
    ed.addTab = async (...args) => { opened.push(args); ed.activeTabIndex = ed.tabs.length; };
    ed.setViewMode = (mode) => { ed.viewMode = mode; };
    let focused = false;
    ed.cm.focus = () => { focused = true; };
    ed._fileTreeCtx = { path: '/docs', isDir: true };
    await ed.fileTreeNewFile();
    assert.strictEqual(writes.length, 1);
    assert.strictEqual(writes[0].path, '/docs/note (1).md');
    assert.strictEqual(writes[0].createNew, true, '新建必须走后端原子防覆盖');
    assert.deepStrictEqual(opened[0], ['note (1).md', '', '/docs/note (1).md', 'markdown']);
    assert.strictEqual(ed.viewMode, 'edit');
    assert.strictEqual(focused, true, '新建后应聚焦编辑器');
  } finally { cleanup(w); }
});

test('new-file-safety: 正常保存已有文件不改名、不传 createNew', async () => {
  const { w, ed } = await makeEditor();
  try {
    const writes = [];
    stubUi(ed);
    w.TauriApi.writeFile = async (args) => { writes.push(args); };
    const tab = new w.TMConst.Tab('a.md', 'hello', '/docs/a.md');
    tab.savedContent = 'x';
    ed.tabs = [tab];
    ed.activeTabIndex = 0;
    await ed.saveFile();
    assert.strictEqual(writes.length, 1);
    assert.strictEqual(writes[0].path, '/docs/a.md');
    assert.strictEqual(writes[0].createNew, undefined);
    assert.strictEqual(tab.filePath, '/docs/a.md');
  } finally { cleanup(w); }
});

test('new-file-safety: Ctrl+N 未命名标签首次保存后自动打开并聚焦', async () => {
  const { w } = await buildEnv({ invokeImpl: (cmd) => (cmd === 'plugin:dialog|save' ? '/docs/new.md' : null) });
  await delay(300);
  const ed = w.editor;
  try {
    const writes = [], finished = [];
    stubUi(ed);
    w.TauriApi.writeFile = async (args) => { writes.push(args); };
    w.TauriApi.listDir = async () => [];
    const tab = new w.TMConst.Tab('未命名', 'draft', null);
    ed.tabs = [tab];
    ed.activeTabIndex = 0;
    ed.finishNewFileOpen = async () => { finished.push(1); };
    await ed.saveFile();
    assert.strictEqual(writes[0].path, '/docs/new.md');
    assert.strictEqual(writes[0].createNew, true);
    assert.strictEqual(tab.filePath, '/docs/new.md');
    assert.strictEqual(finished.length, 1, '首次保存后应走新建打开流程');
  } finally { cleanup(w); }
});

test('new-file-safety: txt 显式设为 null mode（不被 || 兜底成 gfm）', async () => {
  const { w, ed } = await makeEditor();
  try {
    const modes = [];
    ed.cm.setOption = (key, value) => { modes.push([key, value]); };
    ed.tabs = [new w.TMConst.Tab('a.txt', '', '/docs/a.txt', 'text')];
    ed.activeTabIndex = 0;
    ed._applyCodeMode('txt');
    assert.strictEqual(modes.length, 1);
    assert.strictEqual(modes[0][0], 'mode');
    assert.strictEqual(modes[0][1], null);
    // 其他扩展名仍走映射，不受影响
    modes.length = 0;
    ed._applyCodeMode('md');
    assert.notStrictEqual(modes[0][1], null);
  } finally { cleanup(w); }
});

test('new-file-safety: ALREADY_EXISTS 才重试，其他错误原样抛出', async () => {
  const { w, ed } = await makeEditor();
  try {
    let n = 0;
    w.TauriApi.listDir = async ({ path }) => path === '/docs'
      ? [{ name: 'a.md' }, { name: 'a (1).md' }] : [];
    w.TauriApi.writeFile = async (args) => {
      n++;
      if (n === 1) throw new Error('ALREADY_EXISTS: /docs/a (2).md');
      assert.strictEqual(args.path, '/docs/a (3).md');
    };
    const finalPath = await ed.writeNewFileSafe('/docs/a.md', '');
    assert.strictEqual(finalPath, '/docs/a (3).md');
    assert.strictEqual(n, 2);

    w.TauriApi.writeFile = async () => { throw new Error('PERMISSION denied'); };
    await assert.rejects(() => ed.writeNewFileSafe('/docs/free.md', ''), /PERMISSION/);
  } finally { cleanup(w); }
});
