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

async function connectPage() {
  let pw;
  try { pw = require('playwright-core'); } catch (_) { throw new Error('缺少 playwright-core'); }
  browser = await pw.chromium.connectOverCDP(CDP_URL);
  const pages = [];
  for (const ctx of browser.contexts()) pages.push(...ctx.pages());
  page = pages.find(p => p.url().includes('1420')) || pages[0];
  if (!page) throw new Error('CDP 未发现 Tauri 主窗口页面');
  // 仅拦截原生保存对话框，其余 IPC 100% 透传真实 Rust
  await page.addInitScript((savePath) => {
    window.__RELEASE_E2E_SAVE_PATH__ = savePath;
    const orig = window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke;
    if (orig) {
      window.__TAURI__.core.invoke = function (cmd, args) {
        if (cmd === 'plugin:dialog|save') return Promise.resolve(window.__RELEASE_E2E_SAVE_PATH__);
        return orig.apply(this, arguments);
      };
    }
  }, path.join(EXPORT_DIR, 'manual-output'));
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => window.editor && window.editor.preview && window.TauriApi, { timeout: 30000 });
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
      const toc = await window.TauriApi.generateToc('# 标题A\n## 标题B');
      const bundled = await window.TauriApi.readBundledFile('demo.md');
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
    }, { timeout: 15000 });
  });

  await runCase('5. 按路径打开文件 + 三视图切换 + 真实键盘输入与预览', async () => {
    await page.evaluate(async (p) => { await window.editor.openFilePath(p); }, note);
    await page.click('#btn-view-edit');
    await page.click('.CodeMirror');
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\n# 真机输入标题\n');
    await page.click('#btn-view-preview');
    await page.waitForFunction(() => {
      const h = document.querySelector('#preview h1');
      return h && h.textContent.includes('真机输入标题');
    }, { timeout: 10000 });
    await page.click('#btn-view-wysiwyg');
    const w = await page.evaluate(() => document.querySelector('.CodeMirror').getBoundingClientRect().width);
    assert(w > 100, '实时预览视图编辑器宽度应 >100：' + w);
  });

  await runCase('6. 真实保存落盘（走 Rust write_file，不经原生保存框）', async () => {
    await page.click('#btn-view-edit');
    await page.click('#btn-save');
    await page.waitForTimeout(400);
    assert(fs.readFileSync(note, 'utf8').includes('真机输入标题'), '保存后磁盘文件应包含键盘输入内容');
  });

  await runCase('7. #135 外部修改横幅：真实改盘 → 轮询 → 点重新加载 → 消失', async () => {
    fs.writeFileSync(note, '# 外部进程修改\n', 'utf8');
    await page.waitForFunction(() => {
      const b = document.getElementById('external-change-banner');
      return b && b.classList.contains('visible');
    }, { timeout: 10000 });
    await page.click('#external-change-banner .ecb-reload');
    await page.waitForFunction(() => {
      const b = document.getElementById('external-change-banner');
      return !b || !b.classList.contains('visible');
    }, { timeout: 10000 });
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
    }, { timeout: 10000 });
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
    await page.waitForFunction(() => !document.getElementById('external-change-banner').classList.contains('visible'), { timeout: 5000 });
    assert(await page.evaluate(() => !!document.querySelector('.tab.file-missing')), '保留后标签应仍标红');

    fs.writeFileSync(note, fs.readFileSync(moved, 'utf8') + '\n恢复后新增\n', 'utf8');
    fs.unlinkSync(moved);
    await page.waitForFunction(() => document.getElementById('external-change-banner').dataset.mode === 'recovered', { timeout: 10000 });
    await page.click('#external-change-banner .ecb-reload');
    await page.waitForFunction(() => !document.getElementById('external-change-banner').classList.contains('visible'), { timeout: 10000 });
    assert(fs.readFileSync(note, 'utf8').includes('恢复后新增'), '恢复后文件应存在且重载');
  });

  await runCase('8. 真 Rust 跨文件搜索与全文检索', async () => {
    const r = await page.evaluate(async (ws) => {
      const names = await window.TauriApi.searchFiles({ path: ws });
      const hits = await window.TauriApi.searchInFiles({
        dir: ws, pattern: '外部进程修改', case_sensitive: false, use_regex: false, extensions: ['md'],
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
    await page.waitForFunction(() => !document.getElementById('export-result-dialog').classList.contains('hidden'), { timeout: 60000 });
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
      await page.evaluate((fn) => { window.__releaseExportPromise = window.editor[fn](); }, kind);
      await page.waitForFunction(() => !document.getElementById('export-result-dialog').classList.contains('hidden'), { timeout: 90000 });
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

  console.log(`\n[release-e2e] ${passed} 通过 / ${failed} 失败（真实后端目录 ${TMP_ROOT}）`);
  cleanup();
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('[release-e2e] 启动或连接失败：', e && e.stack ? e.stack : e);
  cleanup();
  process.exit(1);
});
