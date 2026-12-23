/**
 * 无头浏览器回归：UI 重叠修复中的几何与可点击性（真实 Chrome）
 *   ① 格式工具栏常驻显示（无折叠按钮），大文件提示条排在其下方且按钮可命中；
 *   ② 侧栏最小宽度钳制到 230px，可完整显示「文件 / 已打开」与右侧 4 个操作图标，不再溢出重叠。
 *
 * 运行：由 scripts/run-tests.cjs 的 browser/ 分支拉起 dev-server(1420) + NODE_PATH 后执行。
 */
'use strict';
const fs = require('fs');

const CHROME_PATH = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL = 'http://localhost:1420/';

try {
  require('puppeteer-core');
} catch (_) {
  console.log('SKIP: puppeteer-core 不可用（浏览器回归测试需系统 Chrome + puppeteer-core，属本地范式）。');
  process.exit(0);
}
if (!fs.existsSync(CHROME_PATH)) {
  console.log('SKIP: 未找到系统 Chrome：' + CHROME_PATH);
  process.exit(0);
}

const puppeteer = require('puppeteer-core');
const TauriMock = `
(function(){
  try { localStorage.setItem('tizumark-eula-accepted','true'); } catch(e){}
  window.__TAURI__ = { core: { invoke: async function(cmd){
      if (cmd === 'read_bundled_file') return { content: '# demo\\n' };
      if (cmd === 'get_version') return '0.0.0-test';
      if (String(cmd).includes('updater')) return null;
      return null; }, Channel: class {} },
    event: { listen: function(){ return Promise.resolve(function(){}); } },
    window: { getCurrentWindow: function(){ return { unminimize(){}, show(){}, setFocus(){}, close(){} }; } },
    app: { getVersion: function(){ return Promise.resolve('0.0.0-test'); } },
    path: { resourceDir: function(){ return Promise.resolve('C:\\\\fake'); } },
    shell: { open: function(){ return Promise.resolve(); } }, webview: {} };
})();
`;

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH, headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  const page = await browser.newPage();
  let failed = 0;
  const assert = (name, cond, detail) => {
    if (cond) { console.log('  ✅ PASS  ' + name); }
    else { console.log('  ❌ FAIL  ' + name + (detail ? '  ' + detail : '')); failed++; }
  };

  try {
    await page.setViewport({ width: 594, height: 320 });
    await page.evaluateOnNewDocument(TauriMock);
    await page.goto(URL, { waitUntil: 'networkidle2', timeout: 30000 });
    await page.waitForFunction('window.editor && window.editor.preview', { timeout: 30000 });

    // ① 常驻格式工具栏 + 大文件提示条
    await page.evaluate(() => {
      const ed = window.editor;
      ed.viewMode = 'edit';
      ed._largeFileNoticeSessionSuppressed = false;
      ed._largeFileNoticeDismissed = false;
      ed._largeFileNoticeKey = null;
      document.getElementById('outline-sidebar').style.display = 'none';
      ed.showLargeFileNotice('ui-overlap-probe', 50000, 8);
    });
    await new Promise(r => setTimeout(r, 300));

    const bannerState = await page.evaluate(() => {
      const box = id => {
        const b = document.getElementById(id).getBoundingClientRect();
        return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height };
      };
      const pick = id => {
        const b = box(id);
        const hit = document.elementFromPoint(b.l + b.w / 2, b.t + b.h / 2);
        return { box: b, hitId: hit ? hit.id : '' };
      };
      const tb = document.getElementById('format-toolbar').getBoundingClientRect();
      return {
        toolbar: { t: tb.top, b: tb.bottom, h: tb.height },
        hasCollapseBtn: !!document.getElementById('fmt-collapse'),
        isCollapsed: document.getElementById('format-toolbar').classList.contains('collapsed'),
        banner: box('large-file-banner'),
        dontRemind: pick('large-file-banner-dont-remind'),
        close: pick('large-file-banner-close'),
      };
    });
    assert('格式工具栏常驻显示（无折叠按钮、无 collapsed 态、保持 28px 高）',
      !bannerState.hasCollapseBtn && !bannerState.isCollapsed &&
      bannerState.toolbar.h >= 27 && bannerState.toolbar.h <= 30,
      JSON.stringify(bannerState));
    assert('大文件提示条排在常驻工具栏下方、不重叠',
      bannerState.toolbar.b <= bannerState.banner.t + 1,
      JSON.stringify({ toolbarBottom: bannerState.toolbar.b, bannerTop: bannerState.banner.t }));
    assert('「不再提醒」按钮中心可命中自身',
      bannerState.dontRemind.hitId === 'large-file-banner-dont-remind',
      'hit=' + bannerState.dontRemind.hitId);
    assert('「关闭」按钮中心可命中自身',
      bannerState.close.hitId === 'large-file-banner-close',
      'hit=' + bannerState.close.hitId);

    const clickable = await page.evaluate(() => {
      document.getElementById('large-file-banner-dont-remind').click();
      return document.getElementById('large-file-banner').classList.contains('hidden');
    });
    assert('点击「不再提醒」正常隐藏提示条', clickable);

    // ② 侧栏最小宽度钳制 + tab / 操作图标不重叠
    await page.evaluate(() => {
      document.getElementById('outline-sidebar').style.display = '';
    });
    const minWidth = await page.evaluate(() => window.TMConst.SIDEBAR_MIN_WIDTH);
    assert('侧栏最小宽度常量为 230px（可完整显示「文件 / 已打开」+ 全部图标）', minWidth === 230);
    assert('「已打开文档」tab 文案已改为「已打开」',
      await page.evaluate(() => document.getElementById('opened-documents-tab').textContent.trim() === '已打开'));

    for (const width of [240, 230, 160, 100]) {
      const s = await page.evaluate((w) => {
        const sidebar = document.getElementById('outline-sidebar');
        sidebar.style.width = w + 'px';
        const tabs = document.querySelector('.sidebar-tabs');
        const actions = document.querySelector('.files-panel-header .header-actions');
        const tb = tabs.getBoundingClientRect(), ab = actions.getBoundingClientRect();
        const actionBtns = Array.from(actions.querySelectorAll('button')).map(btn => {
          const r = btn.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return { id: btn.id, visible: r.width > 0 && r.height > 0 && getComputedStyle(btn).display !== 'none',
            hit: !!(hit && (hit === btn || btn.contains(hit))) };
        });
        const labels = Array.from(document.querySelectorAll('.sidebar-tab')).map(tab => {
          const lbl = tab.querySelector('.sidebar-tab-label');
          return { text: lbl.textContent, clipped: lbl.scrollWidth > lbl.clientWidth + 1 };
        });
        return {
          sidebarWidth: Math.round(sidebar.getBoundingClientRect().width),
          tabsRight: tb.right, actionsLeft: ab.left, actionBtns, labels,
          overflowX: getComputedStyle(tabs).overflowX,
        };
      }, width);
      assert(`侧栏设定 ${width}px：实际宽度被钳到 ≥${minWidth}px`,
        s.sidebarWidth >= minWidth, JSON.stringify(s));
      assert(`侧栏设定 ${width}px：tab 区不溢出压住右侧操作图标`,
        s.tabsRight <= s.actionsLeft + 1, JSON.stringify(s));
      assert(`侧栏设定 ${width}px：「文件/已打开」与后面 4 个图标全部完整可见可点`,
        s.actionBtns.length === 4 && s.actionBtns.every(b => b.visible && b.hit) &&
        s.labels.length === 2 && s.labels.every(l => !l.clipped) && s.overflowX === 'auto',
        JSON.stringify(s));
    }

    // 拖拽到最左，验证 settings.outlineWidth 也被钳到下限
    const drag = await page.evaluate(() => {
      const ed = window.editor;
      ed.settings.outlineWidth = 240;
      ed.applySidebarState();
      const r = document.getElementById('outline-resizer').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + 20 };
    });
    await page.mouse.move(drag.x, drag.y);
    await page.mouse.down();
    await page.mouse.move(10, drag.y, { steps: 6 });
    await page.mouse.up();
    const afterDrag = await page.evaluate(() => ({
      saved: window.editor.settings.outlineWidth,
      actual: document.getElementById('outline-sidebar').offsetWidth,
    }));
    assert('真实拖拽到最左：保存宽度与实际宽度均不小于下限',
      afterDrag.saved >= minWidth && afterDrag.actual >= minWidth, JSON.stringify(afterDrag));
  } catch (e) {
    console.error('测试执行异常：', e);
    failed++;
  } finally {
    await browser.close();
  }
  console.log(failed === 0 ? '\nui-overlap-fixes 浏览器测试全部通过 ✓' : `\nui-overlap-fixes 浏览器测试失败 ${failed} 项`);
  process.exit(failed === 0 ? 0 : 1);
})();
