/**
 * 真实 Chrome 回归：KaTeX 补全在源码模式触发、候选插入展开 snippet、Tab 跳占位符。
 * jsdom 无布局，show-hint 的 Widget 定位拿不到 offsetParent，必须用真实浏览器验证。
 * 运行：node scripts/run-tests.cjs katex-hint-browser
 */
'use strict';
const fs = require('fs');
const CHROME_PATH = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL = 'http://localhost:1420/';
try { require('puppeteer-core'); }
catch (_) { console.log('SKIP: puppeteer-core 不可用。'); process.exit(0); }
if (!fs.existsSync(CHROME_PATH)) {
  console.log('SKIP: 未找到系统 Chrome：' + CHROME_PATH);
  process.exit(0);
}
const puppeteer = require('puppeteer-core');

const TauriMock = `
(function(){
  try { localStorage.setItem('tizumark-eula-accepted', 'true'); } catch (e) {}
  window.__TAURI__ = {
    core: {
      invoke: async function (cmd, args) {
        args = args || {};
        if (cmd === 'read_bundled_file') return { content: '' };
        if (cmd === 'read_file') return '';
        if (cmd === 'file_meta') return { size: 0, isDir: false, modified: 1, mtime: 1 };
        if (cmd === 'get_version') return '0.0.0-test';
        if (cmd === 'list_dir') return [];
        if (cmd === 'updater|check') return null;
        return null;
      },
      Channel: class { constructor() {} }
    },
    event: { listen: function () { return Promise.resolve(function () {}); } },
    window: { getCurrentWindow: function () { return { unminimize(){}, show(){}, setFocus(){}, close(){} }; } },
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
  let pass = 0, fail = 0;
  const bump = (ok) => { ok ? pass++ : fail++; };
  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: true,
    protocolTimeout: 120000,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--window-size=1400,900'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    await page.evaluateOnNewDocument(TauriMock);
    await page.goto(URL, { waitUntil: 'networkidle2', timeout: 30000 });
    await page.waitForFunction('window.editor && window.editor.cm && window.editor.preview', { timeout: 20000 });
    await new Promise(r => setTimeout(r, 400));

    // 源码模式 + md 文档
    await page.evaluate(async () => {
      const ed = window.editor;
      await ed.addTab('note.md', '', 'C:/fake/note.md', 'markdown');
      ed.viewMode = 'edit';
      ed.applyViewMode();
      ed.cm.setValue('');
      ed.cm.setCursor({ line: 0, ch: 0 });
      ed.cm.focus();
    });
    await new Promise(r => setTimeout(r, 200));

    await page.keyboard.type(String.fromCharCode(92)); // 输入 \
    await new Promise(r => setTimeout(r, 500));
    const popup = await page.evaluate(() => {
      const el = document.querySelector('.CodeMirror-hints');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { text: el.textContent, w: r.width, h: r.height, z: getComputedStyle(el).zIndex };
    });
    bump(assert('源码模式输入 \\ 弹出候选', !!popup && popup.h > 0,
      popup ? `候选数≈${(popup.text.match(/\\/g) || []).length}, z=${popup.z}` : '无弹层'));
    const firstHint = await page.evaluate(() => {
      const el = document.querySelector('.CodeMirror-hints .CodeMirror-hint');
      return el ? el.textContent : '';
    });
    bump(assert('首项是高频命令 \\frac', firstHint.trim() === '\\frac', firstHint));

    await page.keyboard.type('frac');
    await new Promise(r => setTimeout(r, 400));
    const filtered = await page.evaluate(() => {
      const el = document.querySelector('.CodeMirror-hints');
      return el ? el.textContent : '';
    });
    bump(assert('继续输入按前缀过滤出 \\frac', filtered.includes('\\frac'), filtered.slice(0, 80)));

    await page.keyboard.press('Enter');
    await new Promise(r => setTimeout(r, 250));
    const after = await page.evaluate(() => ({
      value: window.editor.cm.getValue(),
      cursor: window.editor.cm.getCursor(),
    }));
    bump(assert('选中候选插入 snippet', after.value === '\\frac{}{}', JSON.stringify(after)));
    bump(assert('光标落在第一个占位符', after.cursor.ch === 6, JSON.stringify(after.cursor)));

    await page.keyboard.press('Tab');
    await new Promise(r => setTimeout(r, 200));
    const tabCursor = await page.evaluate(() => window.editor.cm.getCursor());
    bump(assert('Tab 跳到第二个占位符', tabCursor.ch === 8, JSON.stringify(tabCursor)));

    // 无占位符的简单命令（\alpha）：回车选中后菜单必须消失。
    // 曾因插入后光标仍停在合法命令前缀上，被 cursorActivity 立刻重弹，表现为「回车关不掉菜单」。
    await page.evaluate(() => {
      const cm = window.editor.cm;
      cm.setValue(''); cm.setCursor({ line: 0, ch: 0 }); cm.focus();
    });
    await new Promise(r => setTimeout(r, 200));
    await page.keyboard.type(String.fromCharCode(92) + 'alpha');
    await new Promise(r => setTimeout(r, 500));
    const simpleBefore = await page.evaluate(() => !!document.querySelector('.CodeMirror-hints'));
    await page.keyboard.press('Enter');
    await new Promise(r => setTimeout(r, 400));
    const simpleAfter = await page.evaluate(() => ({
      popup: !!document.querySelector('.CodeMirror-hints'),
      value: window.editor.cm.getValue(),
    }));
    bump(assert('无占位符命令回车选中后菜单消失',
      simpleBefore && !simpleAfter.popup && simpleAfter.value === '\\alpha',
      `弹层前=${simpleBefore}, ${JSON.stringify(simpleAfter)}`));

    // 抑制标记不能卡死：重新输入 \ 仍应弹补全
    await page.evaluate(() => {
      const cm = window.editor.cm;
      cm.setValue(''); cm.setCursor({ line: 0, ch: 0 }); cm.focus();
    });
    await new Promise(r => setTimeout(r, 200));
    await page.keyboard.type(String.fromCharCode(92));
    await new Promise(r => setTimeout(r, 500));
    const resumed = await page.evaluate(() => !!document.querySelector('.CodeMirror-hints'));
    bump(assert('补全后重新输入仍可弹补全', resumed, `popup=${resumed}`));

    // WYSIWYG：活动块（裸源码区）里也应能触发；遮罩块内不触发由 jsdom 用例覆盖
    await page.evaluate(async () => {
      const ed = window.editor;
      ed.cm.setValue('paragraph');
      await ed.setViewMode('wysiwyg');
      ed.cm.setCursor({ line: 0, ch: 9 });
      ed.cm.focus();
    });
    await new Promise(r => setTimeout(r, 800));
    await page.keyboard.type(String.fromCharCode(92));
    await new Promise(r => setTimeout(r, 500));
    const wPopup = await page.evaluate(() => {
      const el = document.querySelector('.CodeMirror-hints');
      return el ? el.getBoundingClientRect().height : 0;
    });
    bump(assert('WYSIWYG 活动裸源码区可触发补全', wPopup > 0, `popup height=${wPopup}`));

    console.log(`\n浏览器用例汇总：${pass} PASS / ${fail} FAIL`);
    if (fail > 0) process.exitCode = 1;
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exit(1); });
