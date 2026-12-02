/**
 * 无头浏览器回归：非 Markdown 明文（text-only）必须占满分屏区，右侧不留空白。
 *
 * 成因：applyViewMode 原先在 applyPreviewPaneWidth 之后才挂 text-only，
 * 守卫放行并写入内联 flex:0.65 0 0px；内联样式压过 CSS 的 flex:1，
 * 预览栏隐藏后右侧 35% 无人占据，表现为「代码只占半屏、右边大片空白」。
 *
 * 运行：node scripts/run-tests.cjs text-only-fill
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
          if (args.path && String(args.path).endsWith('.txt')) return 'TXT LINE 1\\ntarget\\nTXT LINE 3';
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

const snapshot = () => {
  const c = document.querySelector('.editor-container');
  const row = document.querySelector('.editor-row');
  const ep = document.getElementById('editor-pane');
  const pp = document.getElementById('preview-pane');
  const rz = document.getElementById('resizer');
  const rect = (x) => {
    if (!x) return null;
    const r = x.getBoundingClientRect();
    return { x: Math.round(r.x), right: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height) };
  };
  return {
    classes: c ? c.className : '',
    inlineFlex: ep ? ep.style.flex : 'missing',
    inlineWidth: ep ? ep.style.width : 'missing',
    computedFlex: ep ? getComputedStyle(ep).flex : 'missing',
    editorDisplay: ep ? getComputedStyle(ep).display : 'missing',
    previewDisplay: pp ? getComputedStyle(pp).display : 'missing',
    resizerDisplay: rz ? getComputedStyle(rz).display : 'missing',
    rowRect: rect(row),
    editorRect: rect(ep),
    previewRect: rect(pp),
  };
};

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

    console.log('\n[测试1] 直接打开非 md 文件（.json）：编辑区占满，无内联分屏比例');
    await page.evaluate(async () => {
      const ed = window.editor;
      ed.viewMode = 'edit';
      ed.settings.previewCollapsedByDefault = false;
      await ed.addTab('data.json', '{\\n  "a": 1\\n}', 'C:/fake/data.json', 'text');
      ed.applyViewMode();
    });
    await new Promise(r => setTimeout(r, 300));
    const s1 = await page.evaluate(snapshot);
    bump(assert('容器挂 text-only', s1.classes.includes('text-only'), s1.classes));
    bump(assert('编辑面板无残留内联 flex/width', s1.inlineFlex === '' && s1.inlineWidth === '',
      `flex="${s1.inlineFlex}" width="${s1.inlineWidth}"`));
    bump(assert('编辑面板宽度等于分屏区宽度（右侧不留空白）',
      s1.editorRect && s1.rowRect && s1.rowRect.w - s1.editorRect.w <= 2 && s1.rowRect.right - s1.editorRect.right <= 2,
      `row=${JSON.stringify(s1.rowRect)} editor=${JSON.stringify(s1.editorRect)}`));
    bump(assert('预览栏与拖拽条均隐藏',
      s1.previewDisplay === 'none' && s1.resizerDisplay === 'none',
      `preview=${s1.previewDisplay} resizer=${s1.resizerDisplay}`));

    console.log('\n[测试2] 反向守护：md 文件仍是双栏分屏');
    await page.evaluate(async () => {
      const ed = window.editor;
      ed.settings.previewCollapsedByDefault = false;
      await ed.addTab('note.md', '# MD\\n\\nhello', 'C:/fake/note.md', 'markdown');
      // addTab 会按会话记忆把 md 恢复成 preview，必须在 addTab 之后再设 edit
      ed.viewMode = 'edit';
      ed.applyViewMode();
    });
    await new Promise(r => setTimeout(r, 300));
    const s2 = await page.evaluate(snapshot);
    bump(assert('md 不留 text-only', !s2.classes.includes('text-only'), s2.classes));
    bump(assert('md 恢复内联分屏比例', /^\d/.test(s2.inlineFlex), `flex="${s2.inlineFlex}"`));
    bump(assert('md 编辑面板不占满（预览栏有空间）',
      s2.editorRect && s2.rowRect && s2.rowRect.w - s2.editorRect.w > 50,
      `row=${JSON.stringify(s2.rowRect)} editor=${JSON.stringify(s2.editorRect)}`));
    bump(assert('md 预览栏可见', s2.previewDisplay !== 'none', `display=${s2.previewDisplay}`));

    console.log('\n[测试3] 跨文件搜索从 md 跳到 txt：仍然占满');
    await page.evaluate(async () => {
      await window.editor.jumpToMatch('C:/fake/note.txt', 2, 3, 4);
    });
    await new Promise(r => setTimeout(r, 350));
    const s3 = await page.evaluate(snapshot);
    bump(assert('跳转后容器挂 text-only', s3.classes.includes('text-only'), s3.classes));
    bump(assert('跳转后无内联分屏比例', s3.inlineFlex === '' && s3.inlineWidth === '',
      `flex="${s3.inlineFlex}" width="${s3.inlineWidth}"`));
    bump(assert('跳转后编辑区占满分屏区',
      s3.editorRect && s3.rowRect && s3.rowRect.w - s3.editorRect.w <= 2 && s3.rowRect.right - s3.editorRect.right <= 2,
      `row=${JSON.stringify(s3.rowRect)} editor=${JSON.stringify(s3.editorRect)}`));
  } finally {
    await browser.close();
  }
  console.log(`\n========== 结果：✅ ${pass} 通过 / ❌ ${fail} 失败 ==========`);
  process.exit(fail === 0 ? 0 : 1);
})().catch(e => { console.error('PROBE ERROR', e); process.exit(1); });
