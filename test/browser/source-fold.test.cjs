/**
 * 无头浏览器回归测试：源码模式「选中多行 → 右键 → 折叠所选行」（source-fold.js）。
 *
 * 为什么必须真实浏览器：CM5 markText({collapsed:true, replacedWith}) 的折叠渲染、
 * widget 点击展开、setValue 后重挂——jsdom 全部失真（项目铁律：遮罩/collapsed 类
 * 交互一律真浏览器验证）。本测试覆盖：
 *   1. 折叠：选区 3 行 → widget 渲染、折叠注册、菜单动作链路（executeMenuAction case）
 *   2. 点击 widget 展开：注册表清空、内容恢复
 *   3. 切 tab 记忆：折叠 → 切走 → 切回自动恢复
 *   4. 关闭标签丢弃：重新打开同一文档不恢复
 *
 * 运行：scripts/run-tests.cjs source-fold-browser（自动拉起 dev-server 1420）。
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

const DOC_A = [
  '# 文档 A',
  '',
  '第一段正文，将被折叠。',
  '第二段正文，也被折叠。',
  '第三段正文，同样折叠。',
  '',
  '- 列表项',
  '- 列表项',
].join('\n');

const DOC_B = '# 文档 B\n\n这是文档 B 的内容，足够短。';

// 与 outline-jump.test.cjs 同口径的 TauriMock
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

    // 准备两个文档 tab，切源码模式。要点：
    //  · switchTab 是 async 且内部 setValue 覆盖 CM，必须 await；
    //  · CM change → tab.content 是防抖同步，直接手写 tab.content 才能保证切回时内容在；
    //  · 应用启动可能已恢复 1 个 tab，用动态索引定位我们建的 tab。
    const baseIdx = await page.evaluate(async (a, b) => {
      const ed = window.editor;
      // switchTab 对未加载 tab 会走 read_file 真读盘（mock）：预置路径→内容映射
      window.__READ_FILES__ = { 'C:/fake/a.md': a, 'C:/fake/b.md': b };
      const i0 = ed.tabs.length;
      ed.newFile(); // addTab 激活新 tab 且已是源码模式
      ed.tabs[i0].content = a;
      ed.tabs[i0].filePath = 'C:/fake/a.md';
      ed.newFile();
      ed.tabs[i0 + 1].content = b;
      ed.tabs[i0 + 1].filePath = 'C:/fake/b.md';
      // switchTab 同 index 直接 return；新 tab 内容不在 CM（手写 content 未走 setValue）
      await ed.switchTab(i0);
      if (ed.cm.getValue() !== a) ed.cm.setValue(a);
      // 必须走 setViewMode（真实布局切换）；直接赋值 viewMode 属性面板宽度塌 0，charCoords 全挤在一起
      await ed.setViewMode('edit');
      return i0;
    }, DOC_A, DOC_B);
    await new Promise(r => setTimeout(r, 300));
    await new Promise(r => setTimeout(r, 300));

    // 1. 选中第 2~4 行（0 基：1..3）→ 右键动作折叠
    await page.evaluate(() => {
      const ed = window.editor;
      ed.cm.setSelection({ line: 1, ch: 0 }, { line: 3, ch: 10 });
      ed.executeMenuAction('fold-selected-lines');
    });
    await new Promise(r => setTimeout(r, 150));
    const folded = await page.evaluate(() => {
      const ed = window.editor;
      const widget = document.querySelector('.CodeMirror-foldmarker');
      const folds = ed.cm._tizuSourceFolds || [];
      // 折叠区中间行的真实像素位置：collapsed 后被压缩到与 widget 同一 y（CM5 对
      // replacedWith collapsed mark 的中间行不做 lineInfo.hidden 标记，视觉压缩才是真相）
      const yOf = (line, ch) => ed.cm.charCoords({ line, ch }).top;
      return {
        widgetText: widget ? widget.textContent : null,
        foldCount: folds.length,
        seg: folds[0] ? [folds[0].from, folds[0].to] : null,
        yLine1: yOf(1, 0),   // 折叠起点（widget 处）
        yLine2: yOf(2, 0),   // 折叠中间行
        yLine4: yOf(4, 0),   // 折叠段之后一行
        lineCount: ed.cm.lineCount(),
      };
    });
    bump(assert('折叠后 widget 渲染摘要（与 foldGutter 占位同款胶囊）', !!folded.widgetText && folded.widgetText.includes('已折叠 3 行'), JSON.stringify(folded.widgetText)));
    bump(assert('折叠注册表 1 条，行段 [1,3]', folded.foldCount === 1 && folded.seg[0] === 1 && folded.seg[1] === 3, JSON.stringify(folded.seg)));
    bump(assert('折叠区中间行真实压缩（y 与折叠起点重合）',
      Math.abs(folded.yLine2 - folded.yLine1) < 2 && folded.yLine4 - folded.yLine1 > 20,
      `y1=${folded.yLine1} y2=${folded.yLine2} y4=${folded.yLine4}`));

    // 2. 点击 widget 展开
    await page.click('.CodeMirror-foldmarker');
    await new Promise(r => setTimeout(r, 150));
    const unfolded = await page.evaluate(() => {
      const ed = window.editor;
      const yOf = (line, ch) => ed.cm.charCoords({ line, ch }).top;
      return {
        foldCount: (ed.cm._tizuSourceFolds || []).length,
        widgetGone: !document.querySelector('.CodeMirror-foldmarker'),
        yLine1: yOf(1, 0),
        yLine2: yOf(2, 0),
      };
    });
    bump(assert('点击 widget 后注册清空', unfolded.foldCount === 0 && unfolded.widgetGone, JSON.stringify(unfolded)));
    bump(assert('展开后折叠区行恢复独立位置（y 分离）', unfolded.yLine2 - unfolded.yLine1 > 10,
      `y1=${unfolded.yLine1} y2=${unfolded.yLine2}`));

    // 3. 切 tab 记忆：折叠 → 切到 B → 切回 A 自动恢复
    await page.evaluate(() => {
      const ed = window.editor;
      ed.cm.setSelection({ line: 1, ch: 0 }, { line: 3, ch: 10 });
      ed.executeMenuAction('fold-selected-lines');
    });
    await new Promise(r => setTimeout(r, 100));
    await page.evaluate(async (i) => window.editor.switchTab(i + 1), baseIdx);
    await new Promise(r => setTimeout(r, 400));
    await page.evaluate(async (i) => {
      const ed = window.editor;
      await ed.switchTab(i);
      // syncViewModeToTab 会把视图切回该 tab 记忆的模式；恢复断言需要源码模式真实布局
      if (ed.viewMode !== 'edit') await ed.setViewMode('edit');
    }, baseIdx);
    await new Promise(r => setTimeout(r, 400));
    const restored = await page.evaluate(() => {
      const ed = window.editor;
      const widget = document.querySelector('.CodeMirror-foldmarker');
      const folds = ed.cm._tizuSourceFolds || [];
      const yOf = (line, ch) => ed.cm.charCoords({ line, ch }).top;
      return {
        foldCount: folds.length,
        seg: folds[0] ? [folds[0].from, folds[0].to] : null,
        widgetText: widget ? widget.textContent : null,
        yLine1: yOf(1, 0), yLine2: yOf(2, 0),
      };
    });
    bump(assert('切回文档后折叠自动恢复（行段/压缩一致）',
      restored.foldCount === 1 && restored.seg[0] === 1 && restored.seg[1] === 3
        && Math.abs(restored.yLine2 - restored.yLine1) < 2,
      JSON.stringify(restored)));

    // 4. 关闭标签丢弃：关闭 A → 记忆清空 → 重开不恢复
    await page.evaluate(async () => {
      const ed = window.editor;
      const tab = ed.activeTab;
      await ed._removeTabNoPrompt(tab, ed.activeTabIndex);
    });
    await new Promise(r => setTimeout(r, 300));
    const afterClose = await page.evaluate(() => window.TMSourceFold.getFolds('C:/fake/a.md').length);
    bump(assert('关闭标签后折叠记忆清空', afterClose === 0, String(afterClose)));

    console.log(`\n[source-fold-browser] ${pass} 通过 / ${fail} 失败`);
    process.exit(fail ? 1 : 0);
  } catch (e) {
    console.error('[source-fold-browser] 运行失败：', e && e.message);
    process.exit(1);
  } finally {
    await browser.close().catch(() => {});
  }
})();
