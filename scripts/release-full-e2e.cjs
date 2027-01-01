// 发版前全量真实测试（前后端一体，完全模拟用户真实使用）。
//
// 与日常 A 方案的本质区别：
//   · 日常 test/browser/playwright-e2e.test.cjs = 真浏览器 + dev-server(1420) + TauriMock IPC；
//   · 本脚本 = 真 `npm run dev`（Rust 后端 + WebView2 + dev-server）+ Playwright 通过
//     WebView2 CDP 端口附着到【真实 Tauri 窗口】，所有 read_file / write_file / list_dir /
//     search_in_files / print_to_pdf 等全部走真实 Rust 与真实磁盘。
//
// 唯一桩点：原生文件保存对话框 plugin:dialog|save（无法无人值守点击），注入 initScript
// 仅拦截这一个 IPC 命令并返回本次用例的临时输出路径，其余 IPC 原样透传 Rust。
// 原生对话框本身由发版人工抽检确认。
//
// 前置条件：
//   1. 关闭正在运行的 TizuMark 实例（单实例锁 + CDP 端口冲突）；
//   2. 已安装 playwright-core 与系统 WebView2 / Edge；
//   3. 由用户授权触发（脚本会真实启动 npm run dev，可能触发增量编译）。
//
// 用法：npm run test:release-full
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CDP_PORT = Number(process.env.TIZUMARK_CDP_PORT || 9222);
const CDP_URL = `http://127.0.0.1:${CDP_PORT}`;
const APP_URL = 'http://localhost:1420/';
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'tizumark-release-e2e-'));
const WS_DIR = path.join(TMP_ROOT, 'workspace');
const EXPORT_DIR = path.join(TMP_ROOT, 'exports');
fs.mkdirSync(WS_DIR, { recursive: true });
fs.mkdirSync(EXPORT_DIR, { recursive: true });

let devChild = null;
let browser = null;
let page = null;
let failed = 0;
let passed = 0;

function httpGetJson(url, timeoutMs = 1200) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => { req.destroy(new Error('timeout')); });
  });
}

async function waitForCdp(timeoutMs = 180000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const info = await httpGetJson(`${CDP_URL}/json/version`);
      if (info && info.Browser) return info;
    } catch (e) { lastErr = e; }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`WebView2 CDP(${CDP_URL}) 未就绪：${lastErr && lastErr.message}`);
}

function isAppRunning() {
  if (process.platform !== 'win32') return false;
  const r = spawnSync('tasklist', ['/FI', 'IMAGENAME eq tizumark.exe', '/NH'], { encoding: 'utf8' });
  return /tizumark\.exe/i.test(r.stdout || '');
}

function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' });
  } else {
    try { process.kill(pid, 'SIGKILL'); } catch (_) {}
  }
}

function cleanup() {
  if (browser) { try { browser.close(); } catch (_) {} browser = null; }
  if (devChild) { killTree(devChild.pid); devChild = null; }
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch (_) {}
}
process.on('exit', cleanup);

async function startApp() {
  let cdp;
  try { cdp = await httpGetJson(`${CDP_URL}/json/version`, 800); } catch (_) {}
  if (cdp) {
    console.log(`[release-e2e] 复用已开启 CDP 的真实应用：${cdp.Browser}`);
    return;
  }
  if (isAppRunning()) {
    throw new Error('检测到 tizumark.exe 正在运行但未开启 CDP 端口。请先关闭 TizuMark（单实例锁会阻止新实例启动），再重跑本脚本。');
  }
  const env = {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT} --remote-allow-origins=*`,
  };
  console.log('[release-e2e] 启动 npm run dev（真 Rust 后端 + WebView2 + dev-server）...');
  devChild = process.platform === 'win32'
    ? spawn('npm.cmd', ['run', 'dev'], { cwd: ROOT, env, shell: true, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn('npm', ['run', 'dev'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  devChild.stdout.on('data', (d) => process.stdout.write('[dev] ' + d));
  devChild.stderr.on('data', (d) => process.stderr.write('[dev] ' + d));
  cdp = await waitForCdp();
  console.log(`[release-e2e] WebView2 CDP 已就绪：${cdp.Browser}`);
}

// 注入「仅拦截原生另存为对话框」的桩。要点（2026-12-29 第三版，实测定稿）：
//   · Tauri v2 把 __TAURI_INTERNALS__.invoke / __TAURI__.core.invoke 定义为
//     **不可写且不可配置**的值属性（configurable:false），Object.defineProperty 直接
//     "Cannot redefine property: invoke"——补 Tauri 全局这条路已死（实测）。
//   · 改补**应用自己的 IPC 边界**：window.TauriApi.dialogSave（普通 JS 赋值，属性可配置）。
//     全部保存对话框调用点（export.js×4 / files.js×4 / tabs.js×2）都经 constants.js 的
//     dialogSave 包装在调用时动态读 TauriApi.dialogSave → 补这一个口子 = 拦住 100% 原生另存为。
//   · 其余 IPC 100% 透传真实 Rust，不动。
//   · 幂等：TauriApi.__e2eSaveStubbed 已存在说明装过，只更新 SAVE_PATH。
async function installSaveDialogStub(page, savePath) {
  await page.evaluate((sp) => {
    window.__RELEASE_E2E_SAVE_PATH__ = sp;
    window.__RELEASE_E2E_STUB_OK__ = false;
    const api = window.TauriApi;
    if (!api || typeof api.dialogSave !== 'function') return;
    if (api.__e2eSaveStubbed) { window.__RELEASE_E2E_STUB_OK__ = true; return; }
    const real = api.dialogSave;
    const stub = function (options) {
      return Promise.resolve(window.__RELEASE_E2E_SAVE_PATH__);
    };
    let ok = false;
    try {
      Object.defineProperty(api, 'dialogSave', { value: stub, configurable: true, writable: true });
      ok = api.dialogSave === stub;
    } catch (_) { ok = false; }
    if (ok) {
      try { api.__e2eRealDialogSave = real; api.__e2eSaveStubbed = true; } catch (_) {}
    }
    window.__RELEASE_E2E_STUB_OK__ = ok;
  }, savePath);
}

// 收尾必须卸载保存对话框桩：否则残留桩会让用户之后点「分享/导出」时
// 不弹原生另存为而直接写到本次用例的临时路径（2026-12-30 实踩「点分享直接生成压缩包」）
async function uninstallSaveDialogStub(page) {
  try {
    await page.evaluate(() => {
      const api = window.TauriApi;
      if (!api || !api.__e2eSaveStubbed) return;
      if (typeof api.__e2eRealDialogSave === 'function') {
        Object.defineProperty(api, 'dialogSave', {
          value: api.__e2eRealDialogSave, configurable: true, writable: true,
        });
      }
      delete api.__e2eRealDialogSave;
      delete api.__e2eSaveStubbed;
      delete window.__RELEASE_E2E_SAVE_PATH__;
      delete window.__RELEASE_E2E_STUB_OK__;
    });
  } catch (_) { /* 页面可能已关闭，忽略 */ }
}

async function connectPage() {
  let pw;
  try { pw = require('playwright-core'); } catch (_) { throw new Error('缺少 playwright-core'); }
  browser = await pw.chromium.connectOverCDP(CDP_URL);
  const pages = [];
  for (const ctx of browser.contexts()) pages.push(...ctx.pages());
  page = pages.find(p => p.url().includes('1420')) || pages[0];
  if (!page) throw new Error('CDP 未发现 Tauri 主窗口页面');
  // 仅拦截原生保存对话框，其余 IPC 100% 透传真实 Rust。
  // 注意：addInitScript 对 CDP 附着的既有页面不生效，reload 后仍需 installSaveDialogStub 兜底；
  // Tauri v2 的 __TAURI_INTERNALS__/__TAURI__.core invoke 均为不可配置值属性（无法补丁），
  // 故补应用边界 window.TauriApi.dialogSave（可配置），详见 installSaveDialogStub 注释。
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => window.editor && window.editor.preview && window.TauriApi, null, { timeout: 30000 });
  await installSaveDialogStub(page, path.join(EXPORT_DIR, 'manual-output'));
  const stubOk = await page.evaluate(() => window.__RELEASE_E2E_STUB_OK__);
  if (!stubOk) throw new Error('保存对话框桩注入失败（__RELEASE_E2E_STUB_OK__ 为 false），导出用例将卡死在原生对话框');
  const realIpc = await page.evaluate(async () => {
    const dir = await window.TauriApi.appDataDir();
    return { dir, hasInternals: !!window.__TAURI_INTERNALS__ };
  });
  if (!realIpc.dir || realIpc.dir.includes('fake')) {
    throw new Error('未连上真实 Rust 后端（appDataDir 返回桩值）');
  }
  console.log(`[release-e2e] 真实后端数据目录：${realIpc.dir}`);
}

async function runCase(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ✅ PASS  ' + name);
  } catch (err) {
    failed++;
    console.log('  ❌ FAIL  ' + name + '  ' + (err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : err));
  }
}

function assert(cond, msg) { if (!cond) throw new Error(msg || '断言失败'); }
const q = (s) => JSON.stringify(String(s));

async function main() {
  await startApp();
  await connectPage();
  console.log('\n===== 发版前全量真实测试（真前端 + 真 Rust 后端 + 真磁盘）=====\n');

  const note = path.join(WS_DIR, 'release-e2e.md');
  const sub = path.join(WS_DIR, 'sub');
  fs.mkdirSync(sub, { recursive: true });

  await runCase('1. 真 Rust IPC：app_data_dir / list_system_fonts / generate_toc / read_bundled_file', async () => {
    const r = await page.evaluate(async () => {
      const dir = await window.TauriApi.appDataDir();
      const fonts = await window.TauriApi.listSystemFonts();
      const toc = await window.TauriApi.generateToc({ content: '# 标题A\n## 标题B' });
      const bundled = await window.TauriApi.readBundledFile({ filename: 'demo.md' });
      return { dir, fontsLen: fonts.length, toc, bundledLen: (bundled && bundled.content || '').length };
    });
    assert(r.dir.includes('com.tizu.markdown'), 'app_data_dir 应为真实应用目录：' + r.dir);
    assert(r.fontsLen > 0, 'list_system_fonts 应返回真实系统字体');
    assert(r.toc.includes('标题A') && r.toc.includes('标题B'), 'generate_toc 应生成目录');
    assert(r.bundledLen > 100, 'read_bundled_file(demo.md) 应返回真实内置文件');
  });

  await runCase('2. 真磁盘读写：write_file / read_file / file_meta / ensure_dir / list_dir', async () => {
    const r = await page.evaluate(async ({ note, sub }) => {
      await window.TauriApi.ensureDir({ path: sub });
      await window.TauriApi.writeFile({ path: note, content: '# 真机初始内容\n' });
      const content = await window.TauriApi.readFile({ path: note });
      const meta = await window.TauriApi.fileMeta({ path: note });
      const listing = await window.TauriApi.listDir({ path: sub });
      return { content, meta, listing };
    }, { note, sub });
    assert(r.content.includes('真机初始内容'), 'read_file 应返回刚写入内容');
    assert(r.meta && r.meta.size > 0, 'file_meta 应返回真实文件大小');
    assert(fs.readFileSync(note, 'utf8').includes('真机初始内容'), 'Node 侧应读到同一磁盘文件');
    assert(r.listing && r.listing.entries, 'list_dir 应返回目录项');
  });

  await runCase('3. 真文件树操作：rename_path / copy_path / move_path / remove_path', async () => {
    const a = path.join(sub, 'a.md'), b = path.join(sub, 'b.md'), c = path.join(sub, 'c.md');
    fs.writeFileSync(a, '# A\n');
    await page.evaluate(async ({ a, b, c }) => {
      await window.TauriApi.renamePath({ from: a, to: b });
      await window.TauriApi.copyPath({ from: b, to: c });
      await window.TauriApi.removePath({ path: c });
    }, { a, b, c });
    assert(!fs.existsSync(a) && fs.existsSync(b), 'rename_path 应真实改名');
    assert(!fs.existsSync(c), 'copy_path + remove_path 应真实复制并删除');
  });

  await runCase('4. 工作区打开与文件树真实渲染', async () => {
    await page.evaluate(async (ws) => { await window.editor.openFolderPath(ws); }, WS_DIR);
    await page.waitForFunction(() => {
      const t = document.getElementById('folder-tree');
      return t && t.textContent.includes('release-e2e.md');
    }, null, { timeout: 15000 });
  });

  await runCase('5. 按路径打开文件 + 三视图切换 + 真实键盘输入与预览', async () => {
    await page.evaluate(async (p) => { await window.editor.openFilePath(p); }, note);
    await page.click('#btn-view-edit');
    await page.click('.CodeMirror');
    await page.keyboard.press('Control+End');
    // 注意：WebView2 下 Playwright 合成键盘输入对 CJK 字符必丢字（type/insertText 均实测无效，
    // 产品的真实 IME 输入不受影响）——用例改用 ASCII 文本保持「真实键盘输入」语义
    await page.keyboard.press('Enter');
    await page.keyboard.type('# ReleaseE2E Title');
    await page.keyboard.press('Enter');
    await page.click('#btn-view-preview');
    // 预览更新是 300ms 防抖 + 异步渲染；历史上出现过偶发 >10s 延迟（连跑两次 E2E 都超时，
    // 单独探针无法复现）——失败时先转储现场再重试一次，把真凶留进错误信息
    const dump5 = () => page.evaluate(() => ({
      viewMode: window.editor.viewMode,
      activeTabPath: window.editor.activeTab && window.editor.activeTab.filePath,
      cmTail: document.querySelector('.CodeMirror') ? document.querySelector('.CodeMirror').CodeMirror.getValue().slice(-60) : 'no-cm',
      pvHasMarker: document.getElementById('preview') ? document.getElementById('preview').innerHTML.includes('ReleaseE2E Title') : null,
      pvLen: document.getElementById('preview') ? document.getElementById('preview').innerHTML.length : null,
      focus: (document.activeElement && (document.activeElement.className || document.activeElement.tagName)) || 'none',
      saveDlgOpen: document.getElementById('save-dialog') && !document.getElementById('save-dialog').classList.contains('hidden'),
      docxDlgOpen: document.getElementById('docx-page-dialog') && !document.getElementById('docx-page-dialog').classList.contains('hidden'),
    }));
    let ok5 = false;
    try {
      await page.waitForFunction(() => {
        // 注意：标题行之前还有文件初始内容，新增 h1 不一定是第一个——必须遍历全部 h1
        const hs = document.querySelectorAll('#preview h1');
        return [...hs].some(h => h.textContent.includes('ReleaseE2E Title'));
      }, null, { timeout: 10000 });
      ok5 = true;
    } catch (e) {
      console.log('       [诊断] 用例5 首次等待超时，现场：' + JSON.stringify(await dump5()));
      await page.waitForFunction(() => {
        const hs = document.querySelectorAll('#preview h1');
        return [...hs].some(h => h.textContent.includes('ReleaseE2E Title'));
      }, null, { timeout: 15000 });
      console.log('       [诊断] 重试后预览出现（首等 10s 内未渲染，属延迟非缺失）');
    }
    if (!ok5) throw new Error('预览 h1 未出现');
    await page.click('#btn-view-wysiwyg');
    // 切视图后面板布局/CodeMirror refresh 需要一两帧，轮询等待宽度就绪而不是瞬时读
    try {
      await page.waitForFunction(() => {
        const cm = document.querySelector('.CodeMirror');
        return cm && cm.getBoundingClientRect().width > 100;
      }, null, { timeout: 5000 });
    } catch (e) {
      const diag = await page.evaluate(() => ({
        viewMode: window.editor.viewMode,
        cmWidth: document.querySelector('.CodeMirror') ? document.querySelector('.CodeMirror').getBoundingClientRect().width : null,
        editorPanelHidden: document.getElementById('editor-panel')?.classList.contains('hidden'),
        editorPanelWidth: document.getElementById('editor-panel') ? document.getElementById('editor-panel').getBoundingClientRect().width : null,
      }));
      throw new Error('实时预览视图编辑器宽度未就绪，现场：' + JSON.stringify(diag));
    }
  });

  await runCase('6. 真实保存落盘（走 Rust write_file，不经原生保存框）', async () => {
    await page.click('#btn-view-edit');
    await page.click('#btn-file'); // #btn-save 在「文件」下拉菜单内，须先展开
    await page.click('#btn-save');
    await page.waitForTimeout(400);
    assert(fs.readFileSync(note, 'utf8').includes('ReleaseE2E Title'), '保存后磁盘文件应包含键盘输入内容');
  });

  await runCase('7. #135 外部修改横幅：真实改盘 → 轮询 → 点重新加载 → 消失', async () => {
    fs.writeFileSync(note, '# 外部进程修改\n', 'utf8');
    await page.waitForFunction(() => {
      const b = document.getElementById('external-change-banner');
      return b && b.classList.contains('visible');
    }, null, { timeout: 10000 });
    await page.click('#external-change-banner .ecb-reload');
    await page.waitForFunction(() => {
      const b = document.getElementById('external-change-banner');
      return !b || !b.classList.contains('visible');
    }, null, { timeout: 10000 });
    await page.waitForTimeout(1800); // 跨过 1.5s 轮询，确认不复现
    const hidden = await page.evaluate(() => {
      const b = document.getElementById('external-change-banner');
      return !b || !b.classList.contains('visible');
    });
    assert(hidden, '重新加载后跨过轮询不应再次弹横幅');
  });

  await runCase('7b. #135 文件缺失：真实移走 → 保留/标红 → 移回后提示恢复并重载', async () => {
    const moved = path.join(EXPORT_DIR, 'moved-release-e2e.md');
    fs.renameSync(note, moved);
    await page.waitForFunction(() => {
      const b = document.getElementById('external-change-banner');
      return b && b.classList.contains('visible') && b.dataset.mode === 'missing';
    }, null, { timeout: 10000 });
    const ui = await page.evaluate(() => ({
      msg: document.querySelector('#external-change-banner .ecb-msg').textContent,
      red: !!document.querySelector('.tab.file-missing'),
      keep: !document.querySelector('#external-change-banner .ecb-keep').classList.contains('hidden'),
      close: !document.querySelector('#external-change-banner .ecb-close').classList.contains('hidden'),
      reloadHidden: document.querySelector('#external-change-banner .ecb-reload').classList.contains('hidden'),
    }));
    assert(/已被移动或删除/.test(ui.msg) && ui.red && ui.keep && ui.close && ui.reloadHidden,
      '文件移走后应显示缺失横幅与红色标签：' + JSON.stringify(ui));
    await page.click('#external-change-banner .ecb-keep');
    await page.waitForFunction(() => !document.getElementById('external-change-banner').classList.contains('visible'), null, { timeout: 5000 });
    assert(await page.evaluate(() => !!document.querySelector('.tab.file-missing')), '保留后标签应仍标红');

    fs.writeFileSync(note, fs.readFileSync(moved, 'utf8') + '\n恢复后新增\n', 'utf8');
    fs.unlinkSync(moved);
    await page.waitForFunction(() => document.getElementById('external-change-banner').dataset.mode === 'recovered', null, { timeout: 10000 });
    await page.click('#external-change-banner .ecb-reload');
    await page.waitForFunction(() => !document.getElementById('external-change-banner').classList.contains('visible'), null, { timeout: 10000 });
    assert(fs.readFileSync(note, 'utf8').includes('恢复后新增'), '恢复后文件应存在且重载');
  });

  await runCase('8. 真 Rust 跨文件搜索与全文检索', async () => {
    const r = await page.evaluate(async (ws) => {
      const names = await window.TauriApi.searchFiles({ path: ws });
      const hits = await window.TauriApi.searchInFiles({
        dir: ws, pattern: '外部进程修改', caseSensitive: false, useRegex: false, extensions: ['md'],
      });
      return { names: names.length, hits: hits.length };
    }, WS_DIR);
    assert(r.names > 0, 'search_files 应返回真实文件列表');
    assert(r.hits > 0, 'search_in_files 应命中刚写入的磁盘内容');
  });

  await runCase('9. #134 侧边栏真实收缩/展开（像素宽度）', async () => {
    await page.click('#sidebar-float-btn');
    await page.waitForTimeout(200);
    const hiddenW = await page.evaluate(() => document.getElementById('outline-sidebar').getBoundingClientRect().width);
    assert(hiddenW <= 1, '收起后真实宽度应 ≤1px，实际 ' + hiddenW);
    await page.click('#sidebar-float-btn');
    await page.waitForTimeout(200);
    const shownW = await page.evaluate(() => document.getElementById('outline-sidebar').getBoundingClientRect().width);
    assert(shownW >= 230, '重开后真实宽度应 ≥230px，实际 ' + shownW);
  });

  await runCase('10. #137 深色模式导出进行中顶栏与结果弹框均无白闪', async () => {
    const origTheme = await page.evaluate(() => window.editor.settings.themeMode);
    try {
    await page.evaluate(async () => {
      window.editor.settings.themeMode = 'dark';
      await window.editor.applyThemeMode();
    });
    await page.waitForTimeout(400);
    await page.evaluate((p) => {
      window.__RELEASE_E2E_SAVE_PATH__ = p;
      const ed = window.editor;
      const orig = ed._enterLightExport.bind(ed);
      ed._enterLightExport = async () => {
        await orig();
        window.__releaseExportMid = {
          headerBg: getComputedStyle(document.querySelector('header.header')).backgroundColor,
          overlayBg: getComputedStyle(document.getElementById('tm-export-overlay')).backgroundColor,
        };
      };
    }, path.join(EXPORT_DIR, 'dark-theme.html'));
    await page.evaluate(() => { window.__releaseExportPromise = window.editor.exportHTML(); });
    await page.waitForFunction(() => !document.getElementById('export-result-dialog').classList.contains('hidden'), null, { timeout: 60000 });
    const state = await page.evaluate(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      bg: getComputedStyle(document.body).backgroundColor,
      mid: window.__releaseExportMid,
    }));
    await page.click('#export-result-cancel');
    await page.evaluate(async () => { await window.__releaseExportPromise; });
    assert(state.theme === 'dark', '弹框期间 data-theme 应为 dark，实际 ' + state.theme);
    const rgb = (state.bg.match(/\d+/g) || []).map(Number);
    assert(rgb.length >= 3 && (rgb[0] + rgb[1] + rgb[2]) < 300, '弹框期间 body 应为深色，实际 ' + state.bg);
    const isDark = (s) => {
      const n = (s || '').match(/\d+/g);
      return n && n.length >= 3 && (+n[0] + +n[1] + +n[2]) < 300;
    };
    assert(state.mid && isDark(state.mid.headerBg) && isDark(state.mid.overlayBg),
      '导出进行中顶栏与遮罩应保持深色（顶栏需固化当前主题）：' + JSON.stringify(state.mid));
    } finally {
      // 用例在用户真实应用上运行：恢复原主题，不留深色态
      await page.evaluate(async (t) => {
        window.editor.settings.themeMode = t;
        await window.editor.applyThemeMode();
      }, origTheme);
    }
  });

  await runCase('11. #136 自定义字体同步到预览 CSS 变量与计算字体', async () => {
    const r = await page.evaluate(async () => {
      const ed = window.editor;
      const old = ed.settings.previewFont;
      ed.settings.previewFont = 'Microsoft YaHei';
      ed.applyCustomFonts();
      const cssVar = getComputedStyle(document.documentElement).getPropertyValue('--font-preview');
      const previewFont = getComputedStyle(document.getElementById('preview')).fontFamily;
      ed.settings.previewFont = old;
      ed.applyCustomFonts();
      return { cssVar, previewFont };
    });
    assert(r.cssVar.includes('Microsoft YaHei'), '--font-preview 应同步自定义字体：' + r.cssVar);
    assert(r.previewFont.includes('Microsoft YaHei'), '预览计算字体应含自定义字体：' + r.previewFont);
  });

  await runCase('12. 四种导出真实落盘（HTML / DOCX / PNG / PDF 走真 Rust print_to_pdf）', async () => {
    const results = {};
    for (const [kind, ext] of [['exportHTML', 'html'], ['exportWord', 'docx'], ['exportImage', 'png'], ['exportPDF', 'pdf']]) {
      const out = path.join(EXPORT_DIR, `real-${ext}.${ext}`);
      await page.evaluate((p) => { window.__RELEASE_E2E_SAVE_PATH__ = p; }, out);
      await page.evaluate((fn) => {
        // 插桩：记录 dialogSave 的入参/返回与 exportHTML Promise 终态，用于超时诊断
        window.__exp12 = { log: [], resolved: false, rejected: false };
        const api = window.TauriApi;
        if (!api.__exp12Patched) {
          api.__exp12Patched = true;
          const od = api.dialogSave;
          api.dialogSave = function (options) {
            window.__exp12.log.push('dialogSave:enter');
            const r = od.call(this, options);
            return Promise.resolve(r).then(v => { window.__exp12.log.push('dialogSave:ret=' + JSON.stringify(v)); return v; });
          };
        }
        window.__exp12.log.push('call:' + fn);
        window.__releaseExportErr = null;
        window.__releaseExportPromise = window.editor[fn]()
          .then(v => { window.__exp12.resolved = true; return v; })
          .catch((e) => { window.__exp12.rejected = true; window.__releaseExportErr = (e && e.message) || String(e); throw e; });
      }, kind);
      // exportWord 先弹「导出 DOCX」确认框（_confirmDocxExport），必须点「导出」才会继续
      if (kind === 'exportWord') {
        await page.waitForFunction(() => !document.getElementById('docx-page-dialog').classList.contains('hidden'), null, { timeout: 10000 });
        await page.click('.docx-page-ok');
      }
      // exportPDF 先弹通用确认框（showConfirmDialog → #confirm-dialog），同样须点「导出」
      if (kind === 'exportPDF') {
        await page.waitForFunction(() => !document.getElementById('confirm-dialog').classList.contains('hidden'), null, { timeout: 10000 });
        await page.click('#confirm-dialog-confirm');
      }
      try {
        await page.waitForFunction(() => !document.getElementById('export-result-dialog').classList.contains('hidden'), null, { timeout: 90000 });
      } catch (e) {
        // 超时：先抓导出 Promise 的报错与弹框现场，帮助定位是流程卡住还是异常
        const diag = await page.evaluate(() => ({
          err: window.__releaseExportErr,
          resultHidden: document.getElementById('export-result-dialog')?.classList.contains('hidden'),
          saveDlgOpen: document.getElementById('save-dialog') && !document.getElementById('save-dialog').classList.contains('hidden'),
          docxDlgOpen: document.getElementById('docx-page-dialog') && !document.getElementById('docx-page-dialog').classList.contains('hidden'),
          overlay: !!document.getElementById('tm-export-overlay'),
          hasActiveTab: !!window.editor.activeTab,
          activeTabPath: window.editor.activeTab && window.editor.activeTab.filePath,
          exp12: window.__exp12,
        }));
        throw new Error('export-result-dialog 90s 未出现，现场：' + JSON.stringify(diag));
      }
      await page.click('#export-result-cancel');
      await page.evaluate(async () => { await window.__releaseExportPromise; });
      assert(fs.existsSync(out) && fs.statSync(out).size > 0, `${kind} 应真实生成文件：${out}`);
      if (ext === 'pdf') {
        assert(fs.readFileSync(out).slice(0, 4).toString() === '%PDF', 'PDF 应为有效 %PDF 文件');
      }
      results[ext] = fs.statSync(out).size;
    }
    console.log('       导出文件大小：' + JSON.stringify(results));
  });

  await runCase('13. 拖动侧边栏宽度时收缩按钮实时贴合边框', async () => {
    await page.evaluate(() => {
      window.editor.settings.sidebarHidden = false;
      window.editor.applySidebarState();
    });
    const r = await page.locator('#outline-resizer').boundingBox();
    assert(r && r.width > 0, '侧边栏拖动条应可见');
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 80, y, { steps: 1 });
    const s = await page.evaluate(() => ({
      w: document.getElementById('outline-sidebar').getBoundingClientRect().width,
      right: document.getElementById('outline-sidebar').getBoundingClientRect().right,
      btnLeft: document.getElementById('sidebar-float-btn').getBoundingClientRect().left,
    }));
    await page.mouse.up();
    assert(s.w > 300, '拖动应真实改变侧边栏宽度，实际 ' + s.w);
    assert(Math.abs(s.btnLeft - s.right) <= 1, `拖动中按钮应即时贴合边框（滞后 ${Math.abs(s.btnLeft - s.right).toFixed(1)}px）`);
    // 点击收缩/展开同样必须同帧贴合（按钮 left 不得有缓动）
    const c = await page.evaluate(() => {
      document.getElementById('sidebar-float-btn').click();
      const sb = document.getElementById('outline-sidebar').getBoundingClientRect();
      const btn = document.getElementById('sidebar-float-btn').getBoundingClientRect();
      return { right: sb.right, btnLeft: btn.left };
    });
    assert(Math.abs(c.btnLeft - c.right) <= 1, `点击收缩时按钮应即时贴合边框（滞后 ${Math.abs(c.btnLeft - c.right).toFixed(1)}px）`);
    const e = await page.evaluate(() => {
      document.getElementById('sidebar-float-btn').click();
      const sb = document.getElementById('outline-sidebar').getBoundingClientRect();
      const btn = document.getElementById('sidebar-float-btn').getBoundingClientRect();
      return { right: sb.right, btnLeft: btn.left };
    });
    assert(Math.abs(e.btnLeft - e.right) <= 1, `点击展开时按钮应即时贴合边框（滞后 ${Math.abs(e.btnLeft - e.right).toFixed(1)}px）`);
  });

  // 14. 分享为 ZIP：对话框树形复选（真实工作区遍历）→ 真后端 export_share_zip 打包落盘 → 解压校验
  await runCase('14. 分享为 ZIP（树形复选 + 真 Rust 打包 + 解压校验结构）', async () => {
    const fs = require('fs');
    const path = require('path');
    const shareWs = path.join(TMP_ROOT, 'share-ws');
    const docsDir = path.join(shareWs, 'docs');
    const imgDir = docsDir; // 图片放 docs 下，作为相对引用资源
    fs.mkdirSync(imgDir, { recursive: true });
    const subDir = path.join(docsDir, 'sub');
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(path.join(shareWs, 'readme.md'), '# 索引\n[进入 A](docs/a.md)\n');
    fs.writeFileSync(path.join(docsDir, 'a.md'), '# A\n\n![图](./img-a.png)\n');
    fs.writeFileSync(path.join(docsDir, 'b.md'), '# B\n[互链](a.md)\n[跳到子文档](sub/c.md)\n[回到索引](../readme.md)\n');
    fs.writeFileSync(path.join(imgDir, 'img-a.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    // 二级/三级引用链（带环）：b.md → sub/c.md → sub/c.png；b.md → ../readme.md → docs/a.md
    fs.writeFileSync(path.join(subDir, 'c.md'), '# C\n![子图](./c.png)\n');
    fs.writeFileSync(path.join(subDir, 'c.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d]));
    const outZip = path.join(TMP_ROOT, 'exports', 'share-e2e.zip');
    fs.mkdirSync(path.dirname(outZip), { recursive: true });
    // dialogSave 桩返回固定输出路径（保存对话框另拦 plugin:dialog|save）
    await page.evaluate((p) => { window.__RELEASE_E2E_SAVE_PATH__ = p; }, outZip);
    // 打开分享对话框：真实遍历工作区
    await page.evaluate(async (ws) => {
      const ed = window.editor;
      ed.workspaceFolder = ws;
      if (!window.__shareDlg) {
        window.__shareDlg = new window.ShareZip.ShareDialog({
          listDir: async (dir) => {
            const listing = await window.TauriApi.listDir({ path: dir });
            return Array.isArray(listing) ? listing : (listing && listing.entries) || [];
          },
          readTextFile: (p2) => window.TauriApi.readFile({ path: p2 }),
          dialogSave: () => Promise.resolve(window.__RELEASE_E2E_SAVE_PATH__),
          exportShareZip: ({ items, outPath }) => window.TauriApi.exportShareZip({ items, outPath }),
          t: (k) => k,
          showToast: () => {},
        });
      }
      await window.__shareDlg.open(ws);
    }, shareWs);
    await page.waitForFunction(() => {
      const dlg = document.getElementById('share-dialog');
      return dlg && !dlg.classList.contains('hidden')
        && document.querySelectorAll('#share-tree input.share-check').length >= 1;
    }, null, { timeout: 15000 });
    // 懒加载文件树：顶层只有 docs 目录，需先点箭头展开才能看到其下 md/子目录
    await page.evaluate(() => {
      const cb = [...document.querySelectorAll('#share-tree input.share-check')]
        .find(x => x.dataset.path.endsWith('/docs') || x.dataset.path === 'docs');
      cb.closest('.tree-row').querySelector('.tree-arrow').click();
    });
    await page.waitForFunction(
      () => document.querySelectorAll('#share-tree input.share-check').length >= 4,
      null, { timeout: 15000 });
    // 勾选 docs 文件夹（递归收录 a.md/b.md + 引用资源）
    await page.evaluate(() => {
      const boxes = [...document.querySelectorAll('#share-tree input.share-check')];
      const target = boxes.find((cb) => cb.dataset.path.endsWith('/docs') || cb.dataset.path === 'docs');
      target.checked = true;
      target.dispatchEvent(new Event('change'));
    });
    // 点分享（真实链路：collectDocs → 引用提取 → dialogSave 桩 → exportShareZip 真 Rust 打包）
    await page.evaluate(() => window.__shareDlg.confirm());
    // 等文件落盘（Node 侧轮询）
    let zipSize = 0;
    for (let i = 0; i < 60; i++) {
      try { zipSize = fs.statSync(outZip).size; if (zipSize > 0) break; } catch (_e) { /* 未落盘 */ }
      await new Promise((r) => setTimeout(r, 500));
    }
    assert(zipSize > 0, 'zip 应真实落盘（' + outZip + '）');
    // 解压校验（用 Rust 产物直接检查：zip 头 + 无毒简校验条目名——Node 无 zip 依赖，
    // 用 PowerShell Expand-Archive 太重；这里校验 zip 本地文件头中的条目名串）
    const bytes = fs.readFileSync(outZip);
    const names = bytes.toString('latin1');
    assert(names.includes('docs/a.md'), 'zip 应含 docs/a.md 条目');
    assert(names.includes('docs/b.md'), 'zip 应含 docs/b.md 条目');
    assert(names.includes('docs/img-a.png'), 'md 引用的图片资源应入包');
    assert(names.includes('docs/sub/c.md'), '被引用 md 再引用的二级 md 应递归入包');
    assert(names.includes('docs/sub/c.png'), '二级 md 引用的图片资源也应递归入包');
    assert(names.includes('readme.md'), '目录外三级引用应入包且公共祖先自动扩大');
    assert(names.includes('PK'), '应为合法 zip 文件头');
    await page.evaluate(() => { const d = document.getElementById('share-dialog'); if (d) d.classList.add('hidden'); });
  });

  // 15. issue#139 最大化/还原回归：停稳体检（layout.js initWindowResizeRecheck）后
  //     CM 渲染行必须覆盖视口末行（排版空窗收敛判定）；同时记录最大化瞬间的合成帧
  //     字节量做「WebView2 合成空帧」诊断（DOM 完整但画面白 → 合成层问题，只诊断不断言，
  //     排版问题由上面的渲染覆盖断言闭环）。
  await runCase('15. issue#139 最大化/还原 20 次：停稳体检后 CM 渲染覆盖视口末行', async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    // 前置：确保编辑器持有 markdown tab（用例 5 已开过；兜底新建），并从非最大化开始
    await page.evaluate(() => {
      const ed = window.editor;
      if (!ed.activeTab || (ed.activeTab._kind || 'markdown') !== 'markdown') ed.newFile();
    });
    await page.evaluate(async () => { await window.__TAURI__.window.getCurrentWindow().unmaximize(); });
    await sleep(400);
    const probe = () => page.evaluate(() => {
      const cm = window.editor.cm;
      const si = cm.getScrollInfo();
      const bottomLine = Math.min(cm.lineCount() - 1, cm.lineAtHeight(si.top + si.clientHeight - 2, 'local'));
      return {
        rendered: bottomLine >= cm.display.viewFrom && bottomLine <= cm.display.viewTo,
        bottomLine, viewFrom: cm.display.viewFrom, viewTo: cm.display.viewTo,
        domOk: !!document.querySelector('.CodeMirror-code') && document.body.getClientRects().length > 0,
      };
    });
    let compositeFrames = [];
    for (let i = 0; i < 20; i++) {
      const maximized = await page.evaluate(async () => {
        await window.__TAURI__.window.getCurrentWindow().maximize();
        return true;
      });
      assert(maximized, `第 ${i + 1} 轮 maximize 调用失败`);
      // 合成帧诊断：仅前 3 轮，在停稳体检动手前（~60ms）抓一帧
      if (i < 3) {
        try {
          const shot = await page.screenshot({ type: 'jpeg', quality: 15 });
          compositeFrames.push({ round: i + 1, bytes: shot.length });
        } catch (_) { compositeFrames.push({ round: i + 1, bytes: -1 }); }
      }
      await sleep(450); // > 稳定静默 160ms + 硬兜底 600ms 内的体检必然已执行
      const st = await probe();
      assert(st.rendered && st.domOk,
        `第 ${i + 1} 轮最大化停稳后 CM 未渲染视口末行：${JSON.stringify(st)}`);
      await page.evaluate(async () => { await window.__TAURI__.window.getCurrentWindow().unmaximize(); });
      await sleep(450);
      const st2 = await probe();
      assert(st2.rendered && st2.domOk,
        `第 ${i + 1} 轮还原后 CM 未渲染视口末行：${JSON.stringify(st2)}`);
    }
    console.log(`       [诊断] 最大化瞬间合成帧字节量（排版体检前）：${JSON.stringify(compositeFrames)}`);
    // 终态：CM 视口行数应随窗口变大而增长（停稳体检确实在终态重测，而非停留在旧尺寸）
    const growth = await page.evaluate(async () => {
      await window.__TAURI__.window.getCurrentWindow().maximize();
      await new Promise((r) => setTimeout(r, 700));
      const cm = window.editor.cm;
      return { viewH: cm.display.wrapper.clientHeight, lines: cm.display.viewTo - cm.display.viewFrom };
    });
    assert(growth.viewH > 500, `最大化后编辑器视口高度应显著增长：${JSON.stringify(growth)}`);
    await page.evaluate(async () => { await window.__TAURI__.window.getCurrentWindow().unmaximize(); });
    await sleep(400);
  });

  await runCase('16. issue#140 语言徽章：渲染/写回源码/委托面板/WYSIWYG 遮罩实时定位', async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    // 前置：markdown tab + 已知源码（cpp / yaml / 无语言三块）
    await page.evaluate(() => {
      const ed = window.editor;
      if (!ed.activeTab || (ed.activeTab._kind || 'markdown') !== 'markdown') ed.newFile();
      ed.cm.setValue('```cpp\nint a;\n```\n\n```yaml\nname: x\n```\n\n```\nplain text\n```\n');
      ed.cm.setCursor({ line: 0, ch: 0 });
      if (typeof ed.setViewMode === 'function') ed.setViewMode('preview');
      ed.updatePreview();
    });
    await sleep(1200);
    // 阅读模式：三块徽章 + 显示名 + base 盖章
    const reading = await page.evaluate(() => {
      const badges = Array.from(document.querySelectorAll('#preview pre .lang-badge'));
      return {
        count: badges.length,
        texts: badges.map((b) => b.textContent),
        bases: badges.map((b) => b.closest('pre').dataset.baseLine || null),
        rawLangs: badges.map((b) => b.dataset.rawLang || ''),
      };
    });
    assert(reading.count === 3, '阅读模式应有 3 个徽章：' + JSON.stringify(reading));
    assert(JSON.stringify(reading.texts) === JSON.stringify(['C++', 'YAML', '纯文本']), '显示名映射：' + JSON.stringify(reading.texts));
    assert(JSON.stringify(reading.rawLangs) === JSON.stringify(['cpp', 'yaml', '']), 'rawLang 捕获：' + JSON.stringify(reading.rawLangs));
    assert(reading.bases.every((b) => b != null), 'base 应盖章（含 0）');
    // 委托面板：真实 click 徽章 → body 级面板出现 → 点 yaml 项 → 写回源码
    const panelOpened = await page.evaluate(() => {
      const badge = document.querySelector('#preview pre .lang-badge');
      badge.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
      const panel = document.querySelector('body > .lang-picker-panel');
      return panel ? { items: panel.querySelectorAll('.lang-picker-item').length, hasSearch: !!panel.querySelector('.lang-picker-search') } : null;
    });
    assert(panelOpened, '点击徽章应弹出 body 级面板');
    assert(panelOpened.items > 20 && panelOpened.items < 40, '面板应只列常用语言（~30+纯文本）：' + panelOpened.items);
    assert(!panelOpened.hasSearch, '面板应为纯列表（无搜索框，参考有道云笔记）');
    await page.evaluate(() => {
      const item = document.querySelector('.lang-picker-panel .lang-picker-item[data-alias="yaml"]');
      item.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    await sleep(1000); // 防抖重渲染
    const afterWrite = await page.evaluate(() => ({
      fence: window.editor.cm.getLine(0),
      badgeText: (document.querySelector('#preview pre .lang-badge') || {}).textContent || '',
      codeClass: (document.querySelector('#preview pre code') || {}).className || '',
    }));
    assert(afterWrite.fence === '```yaml', '写回应把源码围栏改为 yaml：' + JSON.stringify(afterWrite));
    assert(afterWrite.badgeText === 'YAML', '重渲染后徽章应显示 YAML');
    assert(afterWrite.codeClass.includes('language-yaml'), '新高亮语言类应生效');
    // 复制隔离：code 内文本不含徽章文字
    const copyText = await page.evaluate(() => {
      const code = document.querySelector('#preview pre code');
      const texts = Array.from(code.querySelectorAll('.code-line-text')).map((s) => s.textContent);
      return texts.length ? texts.join('\n') : (code.textContent || '');
    });
    assert(copyText === 'int a;', '复制文本必须纯净（不含徽章/行号）：' + JSON.stringify(copyText));
    // WYSIWYG：遮罩内徽章存在 + 写回经 _wysiwygMarks 实时定位
    await page.evaluate(() => { window.editor.setViewMode('wysiwyg'); });
    await sleep(1500);
    const wysiwyg = await page.evaluate(() => {
      const badge = document.querySelector('.wysiwyg-block-mask pre .lang-badge');
      if (!badge) return null;
      badge.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
      const panel = document.querySelector('body > .lang-picker-panel');
      if (!panel) return { badge: true, panel: false };
      const item = panel.querySelector('.lang-picker-item[data-alias="cpp"]');
      item.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
      return { badge: true, panel: true };
    });
    assert(wysiwyg && wysiwyg.badge, 'WYSIWYG 遮罩内应有徽章');
    assert(wysiwyg.panel, '遮罩内点击应弹面板');
    await sleep(1200);
    const wysiwygWrite = await page.evaluate(() => ({ fence: window.editor.cm.getLine(4), fence0: window.editor.cm.getLine(0) }));
    assert(wysiwygWrite.fence === '```cpp' && wysiwygWrite.fence0 === '```yaml', '遮罩写回应经 mark 实时定位改块1围栏、不影响块0：' + JSON.stringify(wysiwygWrite));
    // 收尾：还原视图与文档状态
    await page.evaluate(() => {
      window.editor.cm.setValue('# 真机初始内容\n');
      window.editor.cm.setCursor({ line: 0, ch: 0 });
      if (typeof window.editor.setViewMode === 'function') window.editor.setViewMode('edit');
    });
    await sleep(400);
  });

  // 收尾恢复界面状态与原生保存对话框：
  //  · 侧边栏收起等 UI 状态会被持久化（tizumark-settings），不恢复的话用户重启会看到「侧边栏消失」；
  //  · 保存对话框桩必须卸载，否则用户之后点分享/导出不会弹原生另存为（2026-12-30 实踩）。
  try {
    await uninstallSaveDialogStub(page);
    await page.evaluate(() => {
      if (window.editor && window.editor.settings && window.editor.settings.sidebarHidden) {
        window.editor.showSidebar();
      }
    });
  } catch (_) { /* 页面可能已关闭，忽略 */ }

  console.log(`\n[release-e2e] ${passed} 通过 / ${failed} 失败（真实后端目录 ${TMP_ROOT}）`);
  cleanup();
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('[release-e2e] 启动或连接失败：', e && e.stack ? e.stack : e);
  cleanup();
  process.exit(1);
});
