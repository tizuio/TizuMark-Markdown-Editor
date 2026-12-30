/**
 * 无头浏览器回归测试：侧边栏收起后真实宽度必须为 0（issue #139 / #134）。
 *
 * 为什么必须真实浏览器：jsdom 无布局（offsetWidth/getBoundingClientRect 恒 0），
 * 「hidden 类挂上了但 inline min-width 压着、侧栏仍占 230px」这类 bug 在 jsdom 里
 * 不可见。真实浏览器下断言 getBoundingClientRect().width === 0 才算闭环。
 *
 * 运行：scripts/run-tests.cjs sidebar-collapse-width-browser（自动拉起 dev-server 1420）。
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

// 与 source-fold.test.cjs 同口径的 TauriMock
const TauriMock = `
(function(){
  try { localStorage.setItem('tizumark-eula-accepted','true'); } catch(e){}
  window.__TAURI__ = {
    core: {
      invoke: async function(cmd, args){
        args = args || {};
        switch(cmd){
          case 'read_bundled_file': return { content: '' };
          case 'read_file': return (window.__READ_FILES__ && window.__READ_FILES__[args && args.path]) || '';
          case 'app_data_dir': return 'C:\\\\fake\\\\appdata';
          case 'resource_dir': return 'C:\\\\fake\\\\resource';
          case 'list_dir': return [];
          case 'is_directory': return false;
          case 'file_meta': return { size:0, isDir:false, modified:0 };
          case 'write_file': case 'write_binary_file': case 'ensure_dir':
          case 'save_image_to_assets': case 'watch_folder': case 'stop_watch':
          case 'set_window_behavior': case 'generate_toc': case 'get_cli_args':
          case 'quit_app': case 'open_devtools': return null;
          case 'search_in_files': return [];
          case 'get_version': return '0.0.0-test';
          case 'plugin:dialog|open': case 'plugin:dialog|save':
          case 'plugin:webview|internal_toggle_devtools': return null;
          default: return null;
        }
      },
      Channel: class { constructor(){} }
    },
    event: { listen: function(){ return Promise.resolve(function(){}); } },
    window: { getCurrentWindow: function(){ return { unminimize(){}, show(){}, setFocus(){}, close(){} }; } },
    app: { getVersion: function(){ return Promise.resolve('0.0.0-test'); } },
    path: { resourceDir: function(){ return Promise.resolve('C:\\\\fake\\\\resource'); } },
    shell: { open: function(){ return Promise.resolve(); } },
    webview: {}
  };
})();
`;

function assert(name, cond, detail) {
  if (cond) {
    console.log(`  ✅ PASS  ${name}` + (detail ? `  (${detail})` : ''));
    return true;
  }
  console.log(`  ❌ FAIL  ${name}` + (detail ? `  (${detail})` : ''));
  return false;
}

(async () => {
  let pass = 0, fail = 0;
  const bump = (ok) => { ok ? pass++ : fail++; };

  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
           '--disable-gpu', '--window-size=1400,900'],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    await page.evaluateOnNewDocument(TauriMock);
    await page.goto(URL, { waitUntil: 'networkidle2', timeout: 30000 });
    await page.waitForFunction("window.editor && window.editor.preview", { timeout: 20000 });
    await new Promise(r => setTimeout(r, 400));

    const sample = () => page.evaluate(() => {
      const sidebar = document.getElementById('outline-sidebar');
      const floatBtn = document.getElementById('sidebar-float-btn');
      return {
        hidden: sidebar.classList.contains('hidden'),
        rectW: Math.round(sidebar.getBoundingClientRect().width),
        inlineWidth: sidebar.style.width,
        inlineMinWidth: sidebar.style.minWidth,
        savedWidth: window.editor.settings.outlineWidth,
        sidebarHidden: window.editor.settings.sidebarHidden,
        floatVisible: floatBtn && floatBtn.getClientRects().length > 0,
      };
    });

    // 1. 初始展开：真实宽度 > 0
    const init = await sample();
    bump(assert('初始侧栏真实展开（宽度 > 0）', !init.hidden && init.rectW > 100, JSON.stringify(init)));

    // 2. 收起：hidden 类 + inline min-width 全清 + 真实宽度 = 0（#134 像素级闭环）
    await page.evaluate(() => window.editor.toggleSidebar());
    await new Promise(r => setTimeout(r, 120));
    const collapsed = await sample();
    bump(assert('收起后 hidden 类挂上', collapsed.hidden && collapsed.sidebarHidden === true, JSON.stringify(collapsed)));
    bump(assert('收起后 inline min-width/width 全清', collapsed.inlineMinWidth === '' && collapsed.inlineWidth === ''));
    bump(assert('收起后真实宽度 = 0（getBoundingClientRect）', collapsed.rectW === 0, 'width=' + collapsed.rectW));
    bump(assert('收起后偏好宽度未被 0 宽洗掉', collapsed.savedWidth >= 230, 'saved=' + collapsed.savedWidth));
    bump(assert('收起后吸附把手可见', !!collapsed.floatVisible));

    // 3. 再展开：真实宽度恢复到记忆值
    await page.evaluate(() => window.editor.toggleSidebar());
    await new Promise(r => setTimeout(r, 120));
    const expanded = await sample();
    bump(assert('再展开后真实宽度恢复 ≥ 230', !expanded.hidden && expanded.rectW >= 230
      && expanded.inlineMinWidth === '230px', JSON.stringify(expanded)));

    // 4. applySidebarState 收起路径（恢复会话场景）同样真实宽度 = 0
    await page.evaluate(() => { window.editor.settings.sidebarHidden = true; window.editor.applySidebarState(); });
    await new Promise(r => setTimeout(r, 120));
    const applyHidden = await sample();
    bump(assert('applySidebarState 收起后真实宽度 = 0（与 toggle 口径一致）',
      applyHidden.hidden && applyHidden.rectW === 0 && applyHidden.inlineMinWidth === '', JSON.stringify(applyHidden)));

    console.log(`\n[sidebar-collapse-width-browser] ${pass} 通过 / ${fail} 失败`);
    process.exit(fail ? 1 : 0);
  } catch (e) {
    console.error('[sidebar-collapse-width-browser] 运行失败：', e && e.message);
    process.exit(1);
  } finally {
    await browser.close().catch(() => {});
  }
})();
