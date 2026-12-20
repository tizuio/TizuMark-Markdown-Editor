// PR #123 合并前修复的回归测试：
// - 侧边栏文件面板改为「文件 / 已打开文档」双 tab，状态互斥
// - 旧「标签页列表」浮层（按钮/面板/脚本/快捷键）彻底移除
// - 自动更新守卫移除、打包格式恢复多格式、构建脚本语法修正
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { buildEnv, cleanup, delay } = require('./helpers/app-env.cjs');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

async function makeEditor() {
  const { w, getInitErr } = await buildEnv({ captureInitErr: true });
  await delay(300);
  return { w, ed: w.editor, getInitErr };
}

test('sidebar-tabs: 文件面板是「文件 / 已打开文档」双 tab，旧标签页列表已移除', async () => {
  const { w, getInitErr } = await makeEditor();
  try {
    assert.strictEqual(getInitErr(), null, '初始化不应报错');
    const d = w.document;
    const filesTab = d.getElementById('files-tab');
    const openedTab = d.getElementById('opened-documents-tab');
    assert.ok(filesTab && openedTab, '两个 tab 均应存在');
    assert.strictEqual(filesTab.getAttribute('role'), 'tab');
    assert.strictEqual(openedTab.getAttribute('role'), 'tab');
    assert.strictEqual(filesTab.textContent.trim(), '文件');
    assert.strictEqual(openedTab.textContent.trim(), '已打开文档');
    assert.strictEqual(filesTab.getAttribute('aria-selected'), 'true', '默认选中文件 tab');
    assert.strictEqual(openedTab.getAttribute('aria-selected'), 'false');
    assert.ok(filesTab.classList.contains('active'), '文件 tab 应有 active 态');

    // 旧的标签页列表浮层彻底移除
    assert.strictEqual(d.getElementById('btn-tab-list'), null, '#btn-tab-list 应已移除');
    assert.strictEqual(d.getElementById('tab-list-panel'), null, '#tab-list-panel 应已移除');
    assert.ok(!read('src/index.html').includes('modules/tab-list.js'), 'index.html 不应再引入 tab-list.js');
    assert.ok(!fs.existsSync(path.join(root, 'src/modules/tab-list.js')), 'tab-list.js 应已删除');
    assert.ok(!read('src/modules/shortcuts.js').includes('tabList'), '快捷键不应再注册 tabList');
    assert.ok(!read('src/styles.css').includes('.tab-list-panel'), '旧浮层样式应已移除');
    assert.ok(d.getElementById('btn-sidebar-open-folder'), '选择工作区文件夹的入口应保留');
  } finally { cleanup(w); }
});

test('sidebar-tabs: 点击 tab 在文件树与已打开文档之间切换', async () => {
  const { w, ed } = await makeEditor();
  try {
    const d = w.document;
    const filesTab = d.getElementById('files-tab');
    const openedTab = d.getElementById('opened-documents-tab');
    const panel = d.getElementById('folder-content');
    const list = d.getElementById('opened-documents-panel');

    openedTab.click();
    assert.ok(panel.classList.contains('show-opened-documents'), '切到已打开文档');
    assert.ok(!list.classList.contains('hidden'), '已打开文档面板应显示');
    assert.strictEqual(openedTab.getAttribute('aria-selected'), 'true');
    assert.strictEqual(filesTab.getAttribute('aria-selected'), 'false');
    assert.ok(openedTab.classList.contains('active') && !filesTab.classList.contains('active'));

    filesTab.click();
    assert.ok(!panel.classList.contains('show-opened-documents'), '切回文件树');
    assert.ok(list.classList.contains('hidden'), '已打开文档面板应隐藏');
    assert.strictEqual(filesTab.getAttribute('aria-selected'), 'true');
    assert.strictEqual(openedTab.getAttribute('aria-selected'), 'false');
    assert.ok(filesTab.classList.contains('active') && !openedTab.classList.contains('active'));
  } finally { cleanup(w); }
});

test('PR123 修复: 正式版自动更新与多格式打包保持可用', () => {
  assert.ok(!read('src/modules/updater.js').includes('TIZUMARK_LOCAL_MERMAID_BUILD'), '不应有关闭更新的本地开关');
  assert.match(read('src/app.js'), /setTimeout\(\(\) => this\.checkUpdate\(false\), 5000\)/, '启动更新检查应恢复');
  const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.strictEqual(conf.bundle.targets, 'all', '打包格式应保留全部目标');
  assert.match(read('build_windows.bat'), /if \/i not "%MODE%"=="full"/, 'bat 的 if /i not 顺序应正确');
  const installerTest = read('test/installer.test.cjs');
  assert.ok(installerTest.includes("'all'"), '安装测试断言应与配置一致');
});
