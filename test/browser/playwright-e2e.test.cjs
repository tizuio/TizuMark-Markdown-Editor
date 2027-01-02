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
    // body 有 background-color .3s 过渡：等 Web Animations 真正结束再取深色基准，
    // 不能只判 bg !== white（过渡首帧的灰白也会被误当成深色）
    await page.evaluate(() => Promise.all(document.body.getAnimations().map(a => a.finished.catch(() => {}))));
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

  // 3. #135 交互优化：文件移动/删除走独立缺失横幅（保留/关闭），与「外部修改」分开
  await runE2E('#135 文件缺失走保留/关闭横幅，关闭移除标签、保留标红且可恢复', async (page) => {
    await page.evaluate(() => {
      const ed = window.editor;
      const tab = { name: 'moved.md', filePath: 'C:/e2e/moved.md', fileMeta: { mtime: 1, size: 10 }, pendingExternalChange: false, content: 'a', savedContent: 'a' };
      ed.tabs = [tab]; ed.activeTabIndex = 0;
      ed._externalQueue = []; ed._missingQueue = [];
      ed.updateTabBar();
      window.__e2eFileExists = false;
      window.TauriApi.fileMeta = async () => window.__e2eFileExists ? { mtime: 2, size: 11 } : null;
      window.TauriApi.readFile = async () => 'new content';
      ed.initFileWatcher();
    });
    await page.waitForFunction(() => {
      const b = document.getElementById('external-change-banner');
      return b.classList.contains('visible') && b.dataset.mode === 'missing';
    }, { timeout: 5000 });
    const ui = await page.evaluate(() => {
      const b = document.getElementById('external-change-banner');
      return {
        msg: b.querySelector('.ecb-msg').textContent,
        keepShown: !b.querySelector('.ecb-keep').classList.contains('hidden'),
        closeShown: !b.querySelector('.ecb-close').classList.contains('hidden'),
        reloadHidden: b.querySelector('.ecb-reload').classList.contains('hidden'),
        autoHidden: b.querySelector('.ecb-auto').classList.contains('hidden'),
        tabRed: document.querySelector('.tab').classList.contains('file-missing'),
      };
    });
    assert(/已被移动或删除/.test(ui.msg), `缺失横幅文案应明确移动/删除，实际 ${ui.msg}`);
    assert(ui.keepShown && ui.closeShown && ui.reloadHidden && ui.autoHidden && ui.tabRed,
      '缺失态应仅显示保留/关闭按钮，标签带红色 file-missing 标识：' + JSON.stringify(ui));

    // 点「关闭标签页」→ 先弹二次确认（文件已丢失，关了找不回）：
    // 取消 → 标签保留；再点关闭并确认 → 标签真实消失、横幅消失
    await page.click('#external-change-banner .ecb-close');
    await page.waitForFunction(() => !document.getElementById('confirm-dialog').classList.contains('hidden'), { timeout: 5000 });
    const dlg = await page.evaluate(() => ({
      title: document.getElementById('confirm-dialog-title').textContent,
      msg: document.getElementById('confirm-dialog-message').textContent,
      warning: document.getElementById('confirm-dialog-warning-text')?.textContent || '',
    }));
    assert(/已被移动或删除|moved or deleted/.test(dlg.msg) && dlg.msg.includes('moved.md'),
      '确认框应说明文件已被移动或删除并带文件名：' + JSON.stringify(dlg));
    await page.click('#confirm-dialog-cancel');
    await page.waitForFunction(() => document.getElementById('confirm-dialog').classList.contains('hidden'), { timeout: 5000 });
    assert(await page.evaluate(() => window.editor.tabs.length === 1), '取消确认后标签应保留');

    await page.click('#external-change-banner .ecb-close');
    await page.waitForFunction(() => !document.getElementById('confirm-dialog').classList.contains('hidden'), { timeout: 5000 });
    await page.click('#confirm-dialog-confirm');
    await page.waitForFunction(() => window.editor.tabs.length === 0, { timeout: 5000 });
    assert(await page.locator('#external-change-banner').evaluate(el => !el.classList.contains('visible')),
      '关闭标签后横幅应消失');

    // 再开一个缺失标签 → 点「保留在标签栏」→ 标签仍在标红，跨轮询不复现
    await page.evaluate(() => {
      const ed = window.editor;
      const tab = { name: 'kept.md', filePath: 'C:/e2e/kept.md', fileMeta: null, fileMissing: true, content: 'old', savedContent: 'old' };
      ed.tabs = [tab]; ed.activeTabIndex = 0;
      ed._externalQueue = []; ed._missingQueue = [tab];
      ed.updateTabBar();
      ed.renderExternalChangeBanner(tab);
    });
    await page.click('#external-change-banner .ecb-keep');
    await page.waitForTimeout(1800); // 跨过一轮 1.5s 轮询
    const kept = await page.evaluate(() => ({
      count: window.editor.tabs.length,
      red: document.querySelector('.tab')?.classList.contains('file-missing'),
      bannerVisible: document.getElementById('external-change-banner').classList.contains('visible'),
    }));
    assert(kept.count === 1 && kept.red && !kept.bannerVisible,
      '保留后标签应在且标红、横幅不复现：' + JSON.stringify(kept));
    await page.click('#btn-locate-file');
    await page.waitForFunction(() => {
      const el = document.querySelector('#toast-container .toast');
      return el && /无法定位/.test(el.textContent);
    }, { timeout: 3000 });
    assert(!(await page.evaluate(() => /未在文件树中找到当前文件/.test(document.querySelector('#toast-container')?.textContent || ''))),
      '文件已丢失时点定位应提示「无法定位」，而非笼统的「未在文件树中找到当前文件」');

    // 文件移回原路径且内容变化 → 弹「文件已恢复」横幅，点重新加载更新内容
    await page.evaluate(() => { window.__e2eFileExists = true; });
    await page.waitForFunction(() => document.getElementById('external-change-banner').dataset.mode === 'recovered', { timeout: 5000 });
    await page.click('#external-change-banner .ecb-reload');
    await page.waitForFunction(() => !document.getElementById('external-change-banner').classList.contains('visible'), { timeout: 5000 });
    assert(await page.evaluate(() => window.editor.activeTab.content === 'new content'),
      '恢复后点重新加载应更新标签内容');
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
    await page.evaluate(() => Promise.all(document.body.getAnimations().map(a => a.finished.catch(() => {}))));
    const light = await page.evaluate(() => ({ theme: document.documentElement.getAttribute('data-theme'), bg: getComputedStyle(document.body).backgroundColor }));
    await page.evaluate(async () => {
      const ed = window.editor;
      ed.settings.themeMode = 'dark';
      await ed.applyThemeMode();
    });
    await page.evaluate(() => Promise.all(document.body.getAnimations().map(a => a.finished.catch(() => {}))));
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

  // 8. 拖动侧边栏宽度时收缩按钮必须实时贴合边框（body.is-resizing 漏禁 .sidebar-float-btn 的 left 过渡会滞后 250ms）
  await runE2E('拖动侧边栏宽度：收缩按钮实时跟随边框，无 0.25s 过渡滞后', async (page) => {
    await page.waitForFunction(() => document.getElementById('loading-overlay').classList.contains('hidden'), { timeout: 10000 });
    await page.evaluate(() => {
      const ed = window.editor;
      ed.settings.sidebarHidden = false;
      ed.applySidebarState();
    });
    const resizer = await page.locator('#outline-resizer').boundingBox();
    assert(resizer && resizer.width > 0, '侧边栏拖动条应可见');
    const x = resizer.x + resizer.width / 2;
    const y = resizer.y + resizer.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 80, y, { steps: 1 });
    // 立即采样：拖动中按钮应已经贴合新的侧边栏右缘（不允许 0.25s 缓动滞后）
    const immediate = await page.evaluate(() => ({
      sidebarWidth: document.getElementById('outline-sidebar').getBoundingClientRect().width,
      sidebarRight: document.getElementById('outline-sidebar').getBoundingClientRect().right,
      btnLeft: document.getElementById('sidebar-float-btn').getBoundingClientRect().left,
    }));
    await page.mouse.up();
    assert(immediate.sidebarWidth > 300, '拖动应真实改变侧边栏宽度，实际 ' + immediate.sidebarWidth);
    assert(Math.abs(immediate.btnLeft - immediate.sidebarRight) <= 1,
      `拖动中按钮应即时贴合边框，实际边框 right=${immediate.sidebarRight}、按钮 left=${immediate.btnLeft}（滞后 ${Math.abs(immediate.btnLeft - immediate.sidebarRight).toFixed(1)}px）`);
  });

  // 9. 点击按钮收缩/展开侧边栏时，按钮必须即时贴合边框（.sidebar-float-btn 的 left 0.25s 过渡会滞后）
  await runE2E('点击收缩/展开按钮：收缩钮即时贴合侧边栏边框，无 0.25s 过渡滞后', async (page) => {
    await page.waitForFunction(() => document.getElementById('loading-overlay').classList.contains('hidden'), { timeout: 10000 });
    await page.evaluate(() => {
      const ed = window.editor;
      ed.settings.sidebarHidden = false;
      ed.applySidebarState();
    });
    // 同步点击 + 同帧采样：侧边栏宽度瞬时变化，按钮 left 不得走缓动
    const collapsed = await page.evaluate(() => {
      document.getElementById('sidebar-float-btn').click();
      const sb = document.getElementById('outline-sidebar').getBoundingClientRect();
      const btn = document.getElementById('sidebar-float-btn').getBoundingClientRect();
      return { sidebarRight: sb.right, btnLeft: btn.left, hidden: document.getElementById('outline-sidebar').classList.contains('hidden') };
    });
    assert(collapsed.hidden && collapsed.sidebarRight <= 1, '点击后侧边栏应即时收起');
    assert(Math.abs(collapsed.btnLeft - collapsed.sidebarRight) <= 1,
      `点击收缩时按钮应即时贴合边框，实际边框 right=${collapsed.sidebarRight}、按钮 left=${collapsed.btnLeft}（滞后 ${Math.abs(collapsed.btnLeft - collapsed.sidebarRight).toFixed(1)}px）`);

    const expanded = await page.evaluate(() => {
      document.getElementById('sidebar-float-btn').click();
      const sb = document.getElementById('outline-sidebar').getBoundingClientRect();
      const btn = document.getElementById('sidebar-float-btn').getBoundingClientRect();
      return { sidebarRight: sb.right, btnLeft: btn.left, hidden: document.getElementById('outline-sidebar').classList.contains('hidden') };
    });
    assert(!expanded.hidden && expanded.sidebarRight >= 230, '再次点击后侧边栏应即时展开');
    assert(Math.abs(expanded.btnLeft - expanded.sidebarRight) <= 1,
      `点击展开时按钮应即时贴合边框，实际边框 right=${expanded.sidebarRight}、按钮 left=${expanded.btnLeft}（滞后 ${Math.abs(expanded.btnLeft - expanded.sidebarRight).toFixed(1)}px）`);
  });

  // 10. 实时预览激活态：淡强调底不铺满实心蓝、无 beta 角标、文字高对比（明暗主题）
  await runE2E('实时预览激活态：淡强调底且无 beta 角标、文字高对比', async (page) => {
    const probe = () => page.evaluate(() => {
      const parse = (s) => {
        const n = (s.match(/[\d.]+/g) || []).map(Number);
        return { r: n[0] || 0, g: n[1] || 0, b: n[2] || 0, a: n.length > 3 ? n[3] : 1 };
      };
      const over = (fg, bg) => ({
        r: fg.r * fg.a + bg.r * (1 - fg.a),
        g: fg.g * fg.a + bg.g * (1 - fg.a),
        b: fg.b * fg.a + bg.b * (1 - fg.a),
        a: 1,
      });
      const lum = (c) => {
        const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
        return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
      };
      const contrast = (a, b) => {
        const l1 = lum(a), l2 = lum(b);
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };
      const tab = document.getElementById('btn-view-wysiwyg');
      const parentBg = parse(getComputedStyle(tab.parentElement).backgroundColor);
      const tabStyle = getComputedStyle(tab);
      const tabBg = parse(tabStyle.backgroundColor);
      const bgComposite = over(tabBg, parentBg);
      const fgComposite = over(parse(tabStyle.color), bgComposite);
      return {
        active: tab.classList.contains('active'),
        hasBeta: !!tab.querySelector('.beta-badge') || /beta/i.test(tab.textContent),
        label: tab.textContent.trim(),
        tabAlpha: tabBg.a,
        borderAlpha: parse(tabStyle.borderTopColor).a,
        borderWidth: parseFloat(tabStyle.borderTopWidth),
        fontWeight: tabStyle.fontWeight,
        otherFontWeight: getComputedStyle(document.getElementById('btn-view-edit')).fontWeight,
        textContrast: contrast(bgComposite, fgComposite),
      };
    });
    await page.waitForFunction(() => document.getElementById('loading-overlay').classList.contains('hidden'), { timeout: 10000 });
    const check = async (theme) => {
      await page.evaluate(async (t) => {
        const ed = window.editor;
        ed.settings.themeMode = t;
        await ed.applyThemeMode();
      }, theme);
      await page.click('#btn-view-wysiwyg');
      await page.waitForFunction(() => document.getElementById('btn-view-wysiwyg').classList.contains('active'), { timeout: 8000 });
      await page.evaluate(() => Promise.all(document.getElementById('btn-view-wysiwyg').getAnimations().map(a => a.finished.catch(() => {}))));
      const s = await probe();
      assert(s.active, `${theme} 下实时预览 tab 应处于激活态`);
      assert(s.label === '实时预览' && !s.hasBeta, `${theme} 下不应出现 beta 角标，实际文案 ${JSON.stringify(s.label)}`);
      assert(s.tabAlpha >= 0.1 && s.tabAlpha <= 0.3,
        `${theme} 下激活态应为中等淡强调底（非空、非实心蓝块），实际 alpha=${s.tabAlpha}`);
      assert(s.borderAlpha >= 0.95 && s.borderWidth >= 1,
        `${theme} 下激活态应有实线强调色描边，实际 alpha=${s.borderAlpha} width=${s.borderWidth}`);
      assert(s.fontWeight === s.otherFontWeight,
        `${theme} 下激活态文字字重应与其他按钮一致，实际 ${s.fontWeight} vs ${s.otherFontWeight}`);
      assert(s.textContrast >= 3.5,
        `${theme} 下激活态文字与底色对比度不足，实际 ${s.textContrast.toFixed(2)}:1`);
    };
    await check('light');
    await check('dark');
  });

  // 11. #137 回归（导出进行中）：深色模式导出遮罩期间顶部标题栏/工具栏不得变白
  await runE2E('#137 深色模式导出进行中顶栏保持深色', async (page) => {
    await page.evaluate(async () => {
      const ed = window.editor;
      ed.settings.themeMode = 'dark';
      await ed.applyThemeMode();
    });
    await page.evaluate(() => Promise.all(document.querySelector('header.header').getAnimations().map(a => a.finished.catch(() => {}))));
    const base = await page.evaluate(() => ({
      headerBg: getComputedStyle(document.querySelector('header.header')).backgroundColor,
      theme: document.documentElement.getAttribute('data-theme'),
    }));
    assert(base.theme === 'dark', `前置条件：应为深色主题，实际 ${base.theme}`);
    await page.evaluate(() => {
      const ed = window.editor;
      ed.preview.innerHTML = '<p>导出内容</p>';
      window.TauriApi.writeFile = async () => {};
      ed.showExportResultDialog = async () => 'cancel';
      const orig = ed._enterLightExport.bind(ed);
      ed._enterLightExport = async () => {
        await orig();
        const header = document.querySelector('header.header');
        const overlay = document.getElementById('tm-export-overlay');
        window.__exportMid = {
          headerBg: getComputedStyle(header).backgroundColor,
          overlayBg: overlay && getComputedStyle(overlay).backgroundColor,
          headerTheme: header.getAttribute('data-theme'),
          overlayTheme: overlay && overlay.getAttribute('data-theme'),
          rootTheme: document.documentElement.getAttribute('data-theme'),
        };
      };
      return ed.exportHTML();
    });
    const mid = await page.evaluate(() => window.__exportMid);
    assert(mid && mid.rootTheme === 'light', '导出进行中 html 应为亮色导出上下文');
    assert(mid.overlayTheme === 'dark', `遮罩应固化深色主题，实际 ${mid.overlayTheme}`);
    assert(mid.headerBg === base.headerBg,
      `导出进行中顶栏背景应保持深色 ${base.headerBg}，实际 ${mid.headerBg}（未固化主题会跟随 html 变白）`);
    const isDarkRgb = (s) => {
      const n = (s || '').match(/\d+/g);
      return n && n.length >= 3 && (+n[0] + +n[1] + +n[2]) < 300;
    };
    assert(isDarkRgb(mid.overlayBg), `导出进行中遮罩应保持深色，实际 ${mid.overlayBg}`);
    assert(isDarkRgb(mid.headerBg), `导出进行中顶栏应保持深色，实际 ${mid.headerBg}`);
  });

  // 12. 软件内移动（截图→根目录方向，真机必现误报）：打开的 tab 用 \ 反斜杠路径写法时
  // 也要跟随新路径，轮询不得对旧路径误弹「文件已被移动或删除」横幅
  await runE2E('软件内移动后反斜杠路径 tab 跟随新路径，轮询不误报缺失', async (page) => {
    await page.evaluate(() => {
      const ed = window.editor;
      const tab = {
        name: 'README.md',
        // 经 OS 入口打开的 tab 路径是反斜杠写法，与文件树的正斜杠 clip.path 不同形——
        // 精确匹配曾失败导致标签不跟随 → 轮询对旧位置误报缺失（2026-12-28 真机 bug）
        filePath: 'E:\\ws\\screenshots\\README.md',
        fileMeta: { mtime: 1, size: 100 },
        pendingExternalChange: false, content: '# t', savedContent: '# t',
      };
      ed.tabs = [tab]; ed.activeTabIndex = 0;
      ed._externalQueue = []; ed._missingQueue = [];
      ed.updateTabBar();
      // 内存 FS：只 screenshots/README.md 存在，movePath 把存在性搬到新路径
      window.__e2eFs = { live: 'E:/ws/screenshots/README.md' };
      const norm = (p) => String(p).replace(/\\/g, '/').toLowerCase();
      window.TauriApi.fileMeta = async ({ path }) =>
        norm(path) === norm(window.__e2eFs.live) ? { mtime: 1, size: 100 } : null;
      window.TauriApi.movePath = async ({ from, to }) => {
        if (norm(from) !== norm(window.__e2eFs.live)) throw new Error('source gone');
        window.__e2eFs.live = to;
      };
      window.TauriApi.listDir = async () => []; // pathExists：目标目录无同名
      // 软件内剪切 → 粘贴到根目录：树路径为正斜杠
      ed._fileClipboard = { op: 'cut', path: 'E:/ws/screenshots/README.md', isDir: false };
      ed._fileTreeCtx = { path: 'E:/ws', isDir: true };
      ed.initFileWatcher();
    });
    await page.evaluate(() => window.editor.fileTreePaste());
    await page.waitForFunction(() => window.editor.tabs[0].filePath === 'E:/ws/README.md', { timeout: 5000 });
    await page.waitForTimeout(1800); // 跨过一轮 1.5s 轮询
    const st = await page.evaluate(() => ({
      missing: window.editor.tabs[0].fileMissing,
      banner: document.getElementById('external-change-banner').classList.contains('visible'),
      meta: window.editor.tabs[0].fileMeta,
    }));
    assert(!st.missing, '软件内移动后标签不得被误标为文件缺失');
    assert(!st.banner, '软件内移动后不得弹「文件已被移动或删除」横幅');
    assert(st.meta && st.meta.mtime === 1, '新路径的 fileMeta 应正常生效');
  });

  await runE2E('#140 语言徽章和选择器使用同一译名，不遮挡首行或混入复制结果', async (page) => {
    await page.locator('#loading-overlay').waitFor({ state: 'hidden', timeout: 10000 });
    const source = 'const x = 1;\n  console.log(x);';
    await page.evaluate(async code => {
      const ed = window.editor;
      ed.setViewMode('edit');
      ed.settings.language = 'zh';
      ed.cm.setValue(['cpp', 'yaml', 'json', 'text', ''].map(lang =>
        '```' + lang + '\n' + (lang ? code : 'single line') + '\n```').join('\n\n'));
      await ed.updatePreview();
      document.documentElement.style.setProperty('--ui-font-size', '18px');
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true, value: { writeText: async text => { window.__copied = text; } },
      });
    }, source);
    const badges = page.locator('#preview pre > .lang-badge');
    await badges.nth(4).waitFor({ state: 'visible' });
    const labels = await badges.evaluateAll(nodes => nodes.map(badge => {
      const code = badge.parentElement.querySelector('.code-scroll');
      return { text: badge.textContent, clear: badge.getBoundingClientRect().bottom <= code.getBoundingClientRect().top };
    }));
    ['C++', 'YAML', 'JSON', '纯文本', '纯文本'].forEach((label, i) => {
      assert(labels[i].text === label && labels[i].clear, '语言徽章或首行间距错误：' + label);
    });
    await badges.nth(3).click();
    const panel = page.locator('.lang-picker-panel');
    assert(await panel.getAttribute('aria-label') === '纯文本', '选择器应沿用徽章的译名');
    assert(await panel.locator('.current .lang-picker-item-name').textContent() === '纯文本', '当前项译名不一致');
    await page.keyboard.press('Escape');
    await page.locator('#preview .copy-btn').nth(3).click();
    assert(await page.evaluate(() => window.__copied) === source, '复制结果应只包含原代码');
  });

  await finish();
})();
