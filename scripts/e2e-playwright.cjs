// Playwright 真实浏览器端到端驱动（发版门禁）。
//
// 与 jsdom 单元测试的本质区别：
//   · 真实 Chromium/Edge 引擎 + 真实 styles.css 布局 + 真实 CodeMirror 5 + 真实渲染管线；
//   · 断言必须取 getBoundingClientRect / getComputedStyle / 真实点击与键盘，
//     禁止只断言 classList 或源码字符串充当「功能可用」证据（#134 漏测教训）。
//
// 浏览器优先级：系统 Edge（与 Tauri WebView2 同引擎）→ 系统 Chrome → Playwright 自带 Chromium。
// 页面来源：scripts/dev-server.mjs（1420，真实 src/index.html + 全部脚本/样式），
// 注入与 test/browser/* 同口径的 TauriMock 以在无 Rust 后端环境下驱动真实前端。
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const URL = 'http://localhost:1420/';
const DEFAULT_CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const TAURI_MOCK = `
(function(){
  try { localStorage.setItem('tizumark-eula-accepted','true'); } catch(e){}
  window.__TAURI__ = {
    core: { invoke: async function(cmd){
        if (cmd === 'read_bundled_file') return { content: '# demo\\n' };
        if (cmd === 'get_version') return '0.0.0-test';
        if (cmd === 'plugin:dialog|save') return '/tmp/e2e-export.html';
        if (String(cmd).includes('updater')) return null;
        return null; }, Channel: class {} },
    event: { listen: function(){ return Promise.resolve(function(){}); } },
    window: { getCurrentWindow: function(){ return { unminimize(){}, show(){}, setFocus(){}, close(){} }; } },
    app: { getVersion: function(){ return Promise.resolve('0.0.0-test'); } },
    path: { resourceDir: function(){ return Promise.resolve('C:\\\\fake'); } },
    shell: { open: function(){ return Promise.resolve(); } }, webview: {}
  };
})();
`;

function loadPlaywright() {
  for (const candidate of [process.env.PLAYWRIGHT_MODULE, 'playwright-core', 'playwright']) {
    if (!candidate) continue;
    try { return require(candidate); } catch (_) { /* 试下一个 */ }
  }
  throw new Error('未找到 playwright-core：请先 npm install（本机走 npmmirror 镜像）');
}

function isServerUp() {
  return new Promise((resolve) => {
    const req = http.get(URL, (res) => { res.resume(); resolve(true); });
    req.on('error', () => resolve(false));
    req.setTimeout(800, () => { req.destroy(); resolve(false); });
  });
}

let _server = null;
async function ensureDevServer() {
  if (await isServerUp()) return null; // 复用外部已启动的 dev-server，不代为结束
  const child = spawn(process.execPath, ['scripts/dev-server.mjs'], {
    cwd: ROOT, stdio: ['ignore', 'ignore', 'ignore'],
  });
  _server = child;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await isServerUp()) return child;
    await new Promise(r => setTimeout(r, 300));
  }
  throw new Error('dev-server(1420) 未就绪');
}

function killOwnServer() {
  if (_server) { try { _server.kill('SIGKILL'); } catch (_) {} _server = null; }
}
process.on('exit', killOwnServer);

async function launchBrowser(pw) {
  const linuxSandbox = process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage'] : [];
  const candidates = [
    { label: '显式 CHROME_PATH', opts: { headless: true, executablePath: process.env.CHROME_PATH, args: linuxSandbox }, onlyIf: !!process.env.CHROME_PATH },
    { label: '显式 PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH', opts: { headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, args: linuxSandbox }, onlyIf: !!process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH },
    { label: '系统 Edge（与 WebView2 同引擎）', opts: { headless: true, channel: 'msedge', args: linuxSandbox }, onlyIf: process.platform === 'win32' },
    { label: '系统 Chrome', opts: { headless: true, executablePath: DEFAULT_CHROME, args: linuxSandbox }, onlyIf: process.platform === 'win32' },
    { label: 'Linux Chrome/Chromium', opts: { headless: true, executablePath: '/usr/bin/google-chrome', args: linuxSandbox }, onlyIf: process.platform === 'linux' },
    { label: 'Linux Chromium', opts: { headless: true, executablePath: '/usr/bin/chromium', args: linuxSandbox }, onlyIf: process.platform === 'linux' },
    { label: 'macOS Chrome', opts: { headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: linuxSandbox }, onlyIf: process.platform === 'darwin' },
    { label: 'Playwright 自带 Chromium', opts: { headless: true, args: linuxSandbox } },
  ];
  for (const c of candidates) {
    if (c.onlyIf === false) continue;
    try {
      const b = await pw.chromium.launch(c.opts);
      console.log('[E2E driver] ' + c.label);
      return b;
    } catch (_) { /* 回退下一个 */ }
  }
  throw new Error('未找到可用真实浏览器（Edge / Chrome / Chromium）：请安装 Chrome，或设置 CHROME_PATH，或执行 npx playwright install chromium');
}

let browserPromise = null;
async function getBrowser() {
  if (!browserPromise) browserPromise = launchBrowser(loadPlaywright());
  return browserPromise;
}

async function newPage() {
  await ensureDevServer();
  const browser = await getBrowser();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.addInitScript(TAURI_MOCK);
  // Playwright 无 networkidle2（长连接会令 networkidle 永久等待），用 domcontentloaded + 就绪信号
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => window.editor && window.editor.preview, { timeout: 30000 });
  return page;
}

let failed = 0;
async function runE2E(name, fn) {
  let page;
  try {
    page = await newPage();
    await fn(page);
    console.log('  ✅ PASS  ' + name);
  } catch (err) {
    failed++;
    console.log('  ❌ FAIL  ' + name + '  ' + (err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : err));
  } finally {
    if (page) await page.close().catch(() => {});
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || '断言失败');
}

async function finish() {
  if (browserPromise) await (await browserPromise).close().catch(() => {});
  browserPromise = null;
  killOwnServer();
  console.log(`\n[E2E] ${failed === 0 ? '全部通过' : failed + ' 项失败'}`);
  process.exit(failed ? 1 : 0);
}

module.exports = { runE2E, assert, newPage, finish, getBrowser, ensureDevServer, loadPlaywright };
