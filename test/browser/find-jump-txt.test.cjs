/**
 * 无头浏览器回归：从 md 预览态跨文件搜索跳到 .txt 不应白屏。
 *
 * 成因：jumpToMatch 在 openFilePath 后无条件把 viewMode 还原成跳转前的值。
 * openFilePath 对 text 强制 edit（挂 text-only），还原成 preview 会同时挂
 * preview-mode + text-only —— styles.css 的两条 display:none 各隐藏一个面板，
 * 编辑区与预览区同时归零，用户看到整片空白。
 *
 * 用真实 Chrome（而非 jsdom）：需要真实 getComputedStyle / getBoundingClientRect
 * 才能判定两个面板是否真的都不可见。
 *
 * 运行：node scripts/run-tests.cjs find-jump-txt
 *   （runner 自动拉起 dev-server(1420) + NODE_PATH；手工跑需先起 dev-server）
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
  window.__TAURI__ = {
    core: {
      invoke: async function (cmd, args) {
        args = args || {};
        if (cmd === 'read_bundled_file') return { content: '# demo\\n\\n占位正文' };
        if (cmd === 'read_file') {
          if (args.path && String(args.path).endsWith('.txt')) return 'TXT LINE 1\\ntarget match here\\nTXT LINE 3';
          return '# MD\\n\\nhello';
        }
        if (cmd === 'file_meta') return { size: 10, isDir: false, modified: 1, mtime: 1 };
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
    await new Promise(r => setTimeout(r, 500));

    // 构造「md 预览态」作为跳转前的视图模式
    await page.evaluate(async () => {
      const ed = window.editor;
      if (!ed.activeTab || !ed.activeTab.filePath) {
        await ed.addTab('note.md', '# MD\n\nhello', 'C:/fake/note.md', 'markdown');
      }
      ed.viewMode = 'preview';
      ed.applyViewMode();
    });
    await new Promise(r => setTimeout(r, 300));

    console.log('\n[测试] md 预览态 → 跨文件搜索跳 txt');
    await page.evaluate(async () => {
      await window.editor.jumpToMatch('C:/fake/note.txt', 2, 5, 6);
    });
    await new Promise(r => setTimeout(r, 400));

    const snap = await page.evaluate(() => {
      const ed = window.editor;
      const c = document.querySelector('.editor-container');
      const ep = document.getElementById('editor-pane');
      const pp = document.getElementById('preview-pane');
      const rect = (x) => ({ w: Math.round(x.getBoundingClientRect().width), h: Math.round(x.getBoundingClientRect().height) });
      return {
        viewMode: ed.viewMode,
        activePath: ed.activeTab && ed.activeTab.filePath,
        classes: c ? c.className : '',
        editorDisplay: ep ? getComputedStyle(ep).display : 'missing',
        previewDisplay: pp ? getComputedStyle(pp).display : 'missing',
        editorRect: ep ? rect(ep) : null,
        previewRect: pp ? rect(pp) : null,
      };
    });

    bump(assert('跳转到 txt 后视图模式保持 edit（不被还原成 preview）', snap.viewMode === 'edit', `viewMode=${snap.viewMode}`));
    bump(assert('容器不再同时挂 preview-mode 与 text-only',
      !(snap.classes.includes('preview-mode') && snap.classes.includes('text-only')), snap.classes));
    bump(assert('编辑面板可见（display 非 none 且有尺寸）',
      snap.editorDisplay !== 'none' && snap.editorRect && snap.editorRect.w > 50 && snap.editorRect.h > 50,
      `${snap.editorDisplay} ${JSON.stringify(snap.editorRect)}`));
    const anyVisible = (snap.editorDisplay !== 'none' && snap.editorRect && snap.editorRect.w > 0)
      || (snap.previewDisplay !== 'none' && snap.previewRect && snap.previewRect.w > 0);
    bump(assert('不再白屏（至少一个面板可见）', anyVisible,
      `editor=${snap.editorDisplay}/${JSON.stringify(snap.editorRect)} preview=${snap.previewDisplay}/${JSON.stringify(snap.previewRect)}`));

    // 反向守护：跳回 md 后应保持「跳转前的视图模式」（此时是 edit，因为上一步落在 txt 的 edit 态）。
    // 这验证修复没有把「避免每次跳转改变用户视图」整条丢掉——只针对 text 例外，md 仍走原还原逻辑。
    await page.evaluate(async () => {
      await window.editor.jumpToMatch('C:/fake/note.md', 1, 2, 3);
    });
    await new Promise(r => setTimeout(r, 300));
    const mdSnap = await page.evaluate(() => ({
      viewMode: window.editor.viewMode,
      classes: document.querySelector('.editor-container').className,
    }));
    bump(assert('跳回 md 保持跳转前的 edit（修复不破坏原行为）', mdSnap.viewMode === 'edit',
      `viewMode=${mdSnap.viewMode}, classes=${mdSnap.classes}`));
  } finally {
    await browser.close();
  }
  console.log(`\n========== 结果：✅ ${pass} 通过 / ❌ ${fail} 失败 ==========`);
  process.exit(fail === 0 ? 0 : 1);
})().catch(e => { console.error('PROBE ERROR', e); process.exit(1); });
