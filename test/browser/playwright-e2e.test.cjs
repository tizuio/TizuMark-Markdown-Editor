/**
 * Playwright 真实浏览器端到端冒烟（发版门禁，2026-12-28 #134 漏测复盘后新增）。
 *
 * 运行：node scripts/run-tests.cjs playwright-e2e  或  npm run test:e2e
 * 驱动：scripts/e2e-playwright.cjs（playwright-core + 系统 Edge/Chrome，真实页面/样式/CM5）。
 *
 * 断言准则：一律用真实 getBoundingClientRect / getComputedStyle / 真实点击与键盘，
 * 不再以 classList 或源码字符串冒充「功能可用」（#134 的根因就是只断言 hidden 类）。
 * 每条用例对应一个发版必测项或一条线上回归，新增 UI 行为必须在此登记。
 */
'use strict';
const { runE2E, assert, finish } = require('../../scripts/e2e-playwright.cjs');

(async () => {
  // 1. #134 回归：侧边栏收缩必须是真实像素归零（覆盖 applySidebarState 写 inline min-width 的场景）
  await runE2E('#134 侧边栏收缩：真实布局宽度归零并可一键重开', async (page) => {
    await page.evaluate(() => {
      const ed = window.editor;
      ed.settings.sidebarHidden = false;
      ed.applySidebarState(); // 展开态写入 inline min-width:230px，正是 #134 的触发条件
    });
    const width = () => page.locator('#outline-sidebar').evaluate(el => el.getBoundingClientRect().width);
    const before = await width();
    assert(before >= 230, `初始侧边栏真实宽度应 ≥230px，实际 ${before}`);
    await page.click('#sidebar-float-btn');
    const after = await width();
    assert(after <= 1, `收起后侧边栏真实宽度应 ≤1px，实际 ${after}（inline min-width 未清会仍是 230px）`);
    await page.click('#sidebar-float-btn');
    const reopened = await width();
    assert(reopened >= 230, `重开后侧边栏真实宽度应 ≥230px，实际 ${reopened}`);
  });

  // 2. #137 回归：深色模式下非 PDF 导出结果弹框不得把整窗切回浅色
  await runE2E('#137 深色模式导出结果弹框保持深色主题', async (page) => {
    await page.evaluate(async () => {
      const ed = window.editor;
      ed.settings.themeMode = 'dark';
      await ed.applyThemeMode();
    });
    // body 有 background-color .3s 过渡，等过渡结束再取真实深色基准
    await page.waitForTimeout(400);
    const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert(darkBg !== 'rgb(255, 255, 255)', `前置条件：深色主题背景应为深色，实际 ${darkBg}`);
    await page.evaluate(() => {
      const ed = window.editor;
      ed.preview.innerHTML = '<p>导出内容</p>';
      window.TauriApi.writeFile = async () => {};
      window.__dialogTheme = null;
      window.__dialogBg = null;
      ed.showExportResultDialog = async () => {
        window.__dialogTheme = document.documentElement.getAttribute('data-theme');
        window.__dialogBg = getComputedStyle(document.body).backgroundColor;
        return 'cancel';
      };
      return ed.exportHTML();
    });
    const state = await page.evaluate(() => ({ theme: window.__dialogTheme, bg: window.__dialogBg }));
    assert(state.theme === 'dark', `弹框出现时 data-theme 应为 dark，实际 ${state.theme}`);
    assert(state.bg === darkBg, `弹框出现时 body 背景色应保持深色 ${darkBg}，实际 ${state.bg}`);
  });

  // 3. #135 回归：文件被移走后外部修改横幅点「重新加载」能消失，且 1.5s 轮询不再复现
  await runE2E('#135 文件移走后外部修改横幅可关闭且不被轮询复现', async (page) => {
    await page.evaluate(() => {
      const ed = window.editor;
      const tab = { name: 'moved.md', filePath: 'C:/e2e/moved.md', fileMeta: { mtime: 1, size: 10 }, pendingExternalChange: false, content: 'a', savedContent: 'a' };
      ed.tabs = [tab]; ed.activeTabIndex = 0; ed.activeTab = tab;
      window.TauriApi.fileMeta = async () => null;
      window.TauriApi.readFile = async () => { throw new Error('E_NOT_FOUND'); };
      ed.enqueueExternalChange(tab);
    });
    const visible = () => page.locator('#external-change-banner').evaluate(el => el.classList.contains('visible'));
    assert(await visible(), '文件移走后应弹出外部修改横幅');
    await page.click('#external-change-banner .ecb-reload');
    await page.waitForFunction(() => !document.getElementById('external-change-banner').classList.contains('visible'), { timeout: 3000 });
    await page.waitForTimeout(1800); // 跨过一轮 1.5s 轮询
    assert(!(await visible()), '轮询后横幅不应复现（#135 回归）');
  });

  // 4. #136 回归：自定义字体贯通预览与导出字体栈
  await runE2E('#136 自定义字体应用至预览与导出字体栈', async (page) => {
    const state = await page.evaluate(() => {
      const ed = window.editor;
      ed.settings.customFonts = [{ id: 'e2e', name: 'E2E Font', fileName: 'e2e.ttf', hash: 'h' }];
      ed.settings.previewFont = 'e2e';
      ed.applyCustomFonts();
      return {
        rootVar: document.documentElement.style.getPropertyValue('--font-preview'),
        previewFont: getComputedStyle(ed.preview).fontFamily,
        exportStack: ed._exportPdfFontStack(),
      };
    });
    assert(state.rootVar.includes('tizumark-custom-e2e'), `--font-preview 应含自定义字体，实际 ${state.rootVar}`);
    assert(state.previewFont.includes('tizumark-custom-e2e'), `预览计算字体应含自定义字体，实际 ${state.previewFont}`);
    assert(state.exportStack.startsWith("'tizumark-custom-e2e'"), `导出字体栈应以自定义字体开头，实际 ${state.exportStack}`);
  });

  // 5. 发版冒烟：真实键盘输入 → 预览实时渲染
  await runE2E('冒烟：真实键盘输入 Markdown 并渲染预览', async (page) => {
    await page.evaluate(() => {
      const ed = window.editor;
      ed.setViewMode('edit');
      ed.cm.setValue('');
    });
    await page.click('.CodeMirror');
    await page.keyboard.type('# 冒烟标题');
    await page.waitForFunction(() => {
      const h = document.querySelector('#preview h1');
      return h && h.textContent.includes('冒烟标题');
    }, { timeout: 8000 });
    const text = await page.locator('#preview h1').first().textContent();
    assert(text.includes('冒烟标题'), `预览应渲染标题，实际 ${text}`);
  });

  // 6. 发版冒烟：深浅主题切换改变真实计算样式
  await runE2E('冒烟：主题切换改变真实计算背景色', async (page) => {
    await page.evaluate(async () => {
      const ed = window.editor;
      ed.settings.themeMode = 'light';
      await ed.applyThemeMode();
    });
    await page.waitForTimeout(400); // body 有 .3s 背景过渡
    const light = await page.evaluate(() => ({ theme: document.documentElement.getAttribute('data-theme'), bg: getComputedStyle(document.body).backgroundColor }));
    await page.evaluate(async () => {
      const ed = window.editor;
      ed.settings.themeMode = 'dark';
      await ed.applyThemeMode();
    });
    await page.waitForTimeout(400);
    const dark = await page.evaluate(() => ({ theme: document.documentElement.getAttribute('data-theme'), bg: getComputedStyle(document.body).backgroundColor }));
    assert(light.theme === 'light' && dark.theme === 'dark', '主题切换应更新 data-theme');
    assert(light.bg !== dark.bg, `body 计算背景色应随主题变化，实际 light=${light.bg} dark=${dark.bg}`);
  });

  // 7. 发版冒烟：核心面板真实布局可见 + 导出结果弹框可真实点击关闭
  await runE2E('冒烟：核心面板真实宽度可见且导出结果弹框可点击关闭', async (page) => {
    const boxes = await page.evaluate(() => {
      const ids = ['#outline-sidebar', '#folder-tree', '#outline-content', '#preview'];
      return Object.fromEntries(ids.map(id => [id, document.querySelector(id)?.getBoundingClientRect().width || 0]));
    });
    for (const [id, w] of Object.entries(boxes)) {
      assert(w > 0, `核心面板 ${id} 真实宽度应 >0，实际 ${w}`);
    }
    await page.evaluate(() => {
      window.editor.showExportResultDialog({ ok: true, path: '/tmp/smoke.html', onOpenFolder: () => {} });
    });
    await page.waitForFunction(() => !document.getElementById('export-result-dialog').classList.contains('hidden'), { timeout: 3000 });
    await page.click('#export-result-cancel');
    await page.waitForFunction(() => document.getElementById('export-result-dialog').classList.contains('hidden'), { timeout: 3000 });
  });

  await finish();
})();
