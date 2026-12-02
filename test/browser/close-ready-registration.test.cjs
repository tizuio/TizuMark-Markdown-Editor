/**
 * 真浏览器回归：前端成功注册 close-requested 后必须向 Rust 登记本窗口 label。
 *
 * 成因：Rust CloseRequested 原先一律 prevent_close + emit 给前端；页面加载失败
 * （dev-server 断连的错误页）时前端 JS 不存在，emit 无人接收，窗口永久关不掉。
 * 修复后 Rust 只对已登记 label 拦截，未登记直接放行原生关闭。
 *
 * 运行：node scripts/run-tests.cjs close-ready-registration
 */
'use strict';
const fs = require('fs');

const CHROME_PATH = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL = 'http://localhost:1420/';

try { require('puppeteer-core'); }
catch (_) { console.log('SKIP: puppeteer-core 不可用（浏览器回归测试需系统 Chrome + puppeteer-core，属本地范式）。'); process.exit(0); }
if (!fs.existsSync(CHROME_PATH)) {
  console.log('SKIP: 未找到系统 Chrome：' + CHROME_PATH);
  process.exit(0);
}
const puppeteer = require('puppeteer-core');

const TauriMock = `
(function(){
  try { localStorage.setItem('tizumark-eula-accepted', 'true'); } catch (e) {}
  window.__closeReadyCalls = [];
  window.__listenCalls = [];
  window.__TAURI__ = {
    core: {
      invoke: async function (cmd, args) {
        args = args || {};
        if (cmd === 'mark_close_ready') window.__closeReadyCalls.push(args);
        if (cmd === 'read_bundled_file') return { content: '# demo\\n\\n占位正文' };
        if (cmd === 'read_file') return '# MD\\n\\nhello';
        if (cmd === 'file_meta') return { size: 10, isDir: false, modified: 1, mtime: 1 };
        if (cmd === 'get_version') return '0.0.0-test';
        if (cmd === 'list_dir') return [];
        if (cmd === 'updater|check') return null;
        return null;
      },
      Channel: class { constructor() {} }
    },
    event: {
      listen: function (ev, cb) {
        window.__listenCalls.push(ev);
        return Promise.resolve(function () {});
      },
      emitTo: function () { return Promise.resolve(true); }
    },
    window: {
      getCurrentWindow: function () {
        return {
          label: 'main',
          unminimize(){}, show(){}, setFocus(){}, close(){}, hide(){}, destroy(){}
        };
      }
    },
    app: { getVersion: function () { return Promise.resolve('0.0.0-test'); } },
    path: { resourceDir: function () { return Promise.resolve('C:\\\\fake\\\\resource'); } },
    shell: { open: function () { return Promise.resolve(); } },
    webview: {}
  };
})();
`;

function assert(name, cond, detail) {
  if (cond) { console.log(`  ✅ PASS  ${name}` + (detail ? `  (${detail})` : '')); return true; }
  console.log(`  ❌ FAIL  ${name}` + (detail ? `  (${detail})` : ''));
  return false;
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  let ok = 0, fail = 0;
  const check = (name, cond, detail) => { if (assert(name, cond, detail)) ok++; else fail++; };
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    await page.evaluateOnNewDocument(TauriMock);
    await page.goto(URL, { waitUntil: 'networkidle2', timeout: 30000 });
    await page.waitForFunction('window.editor && window.editor.cm && window.editor.preview', { timeout: 20000 });
    await new Promise((r) => setTimeout(r, 400));

    const out = await page.evaluate(() => ({
      calls: window.__closeReadyCalls || [],
      listens: window.__listenCalls || [],
    }));

    check('close-requested 监听已注册', out.listens.includes('close-requested'),
      'listens=' + JSON.stringify(out.listens));
    check('mark_close_ready 已调用', out.calls.length >= 1,
      'calls=' + JSON.stringify(out.calls));
    check('登记参数 label=main', out.calls.length >= 1 && out.calls[0].label === 'main',
      'first=' + JSON.stringify(out.calls[0]));
    check('登记只调用一次（幂等无重复）', out.calls.length === 1,
      'count=' + out.calls.length);
  } catch (e) {
    fail++;
    console.log('  ❌ FAIL  测试执行异常: ' + (e && e.stack || e));
  } finally {
    await browser.close();
  }
  console.log(`\nclose-ready-registration: ${ok}/${ok + fail} passed`);
  if (fail > 0) process.exit(1);
})();
