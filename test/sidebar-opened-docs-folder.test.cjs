// 回归：侧栏文件面板文件夹图标在「文件 / 已打开文档」两个层级下的语义分流
// - 「文件」tab：选择/切换工作区文件夹（openFolder）
// - 「已打开文档」tab：打开当前文档所在目录（openTabContainingFolder），不跳 tab、不弹工作区选择器
// - tooltip / aria-label 随 tab 与语言切换
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildEnv, cleanup, delay } = require('./helpers/app-env.cjs');

async function makeEditor() {
  const { w, getInitErr } = await buildEnv({ captureInitErr: true });
  await delay(300);
  return { w, ed: w.editor, getInitErr };
}

test('sidebar folder button: 文件 tab 仍选择工作区文件夹，已打开文档 tab 打开当前文档所在目录且不跳 tab', async () => {
  const { w, ed, getInitErr } = await makeEditor();
  try {
    assert.strictEqual(getInitErr(), null);
    const d = w.document;
    const btn = d.getElementById('btn-sidebar-open-folder');
    const panel = d.getElementById('folder-content');
    const openedTab = d.getElementById('opened-documents-tab');
    const filesTab = d.getElementById('files-tab');

    // 两个 tab 文字包在 .sidebar-tab-label 中（极窄侧栏 ellipsis 所需），i18n 直写仍生效
    assert.strictEqual(openedTab.querySelector('.sidebar-tab-label').textContent, '已打开');
    assert.strictEqual(filesTab.querySelector('.sidebar-tab-label').textContent, '文件');

    const origOpenFolder = ed.openFolder;
    const origOpenContaining = ed.openContainingFolder;
    let openedFolders = 0;
    let revealed = null;
    ed.openFolder = async () => { openedFolders++; };
    ed.openContainingFolder = async (p, isDir) => { revealed = { p, isDir }; };

    await ed.addTab('notes.md', 'notes', 'C:/workspace/notes.md');
    assert.strictEqual(ed.activeTab.filePath, 'C:/workspace/notes.md');

    // 1) 默认「文件」tab：弹工作区文件夹选择器
    assert.strictEqual(btn.title, '点击选择/切换工作区文件夹');
    btn.click();
    await delay(20);
    assert.strictEqual(openedFolders, 1, '文件 tab 点击应调用 openFolder()');
    assert.strictEqual(revealed, null);
    assert.ok(!panel.classList.contains('show-opened-documents'));

    // 2) 切到「已打开文档」tab：tooltip 同步，点击打开当前文档所在目录，且保持 tab 不变
    openedTab.click();
    assert.ok(panel.classList.contains('show-opened-documents'));
    assert.strictEqual(btn.title, '打开所在目录');
    assert.strictEqual(btn.getAttribute('aria-label'), '打开所在目录');
    btn.click();
    await delay(20);
    assert.strictEqual(openedFolders, 1, '已打开文档 tab 不应调用 openFolder()');
    assert.deepStrictEqual(revealed, { p: 'C:/workspace/notes.md', isDir: false },
      '应打开并选中当前活动文档（isDir=false）');
    assert.ok(panel.classList.contains('show-opened-documents'), '不应跳回「文件」tab');

    // 3) 活动文档未保存：不触发系统文件管理器，给状态提示
    revealed = null;
    await ed.addTab('untitled.md', 'untitled', null);
    btn.click();
    await delay(20);
    assert.strictEqual(revealed, null, '未保存文档无可打开目录');
    assert.match(d.getElementById('status-text').textContent, /未保存/);

    // 4) 切回「文件」tab：tooltip 恢复
    filesTab.click();
    assert.strictEqual(btn.title, '点击选择/切换工作区文件夹');

    // 5) 切换语言后 tooltip 与 tab 文案同步刷新
    ed.settings.language = 'en';
    ed.applyLanguage();
    assert.strictEqual(openedTab.querySelector('.sidebar-tab-label').textContent, 'Open');
    assert.strictEqual(btn.title, 'Click to open or switch workspace folder');
    openedTab.click();
    assert.strictEqual(btn.title, 'Open Containing Folder');

    ed.openFolder = origOpenFolder;
    ed.openContainingFolder = origOpenContaining;
  } finally { cleanup(w); }
});
