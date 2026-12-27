// 标签页拖拽排序 —— 回归测试（2026-12-17 Chrome 统一模型）
// 模型：拖拽激活即 position:fixed 浮动（原槽位 FLIP 闭合），落点档位全程几何计算
// （_tabInsertPos：剩余标签布局中心 vs 指针 x，6px 迟滞防抖），空位预览挤开/合拢；
// border 指示条已退役（改布局宽度引发抖动）。撕离 = 离栏 24px 松手开新窗。
const fs = require('fs');
const path = require('path');
const { test } = require('node:test');
const assert = require('node:assert');
const { JSDOM } = require('jsdom');

// 拆分后业务代码分布在 src/modules/，静态断言需覆盖全部源码（按 index.html 顺序拼接）
const appjs = require('./helpers/app-bundle.cjs').readBundle();
// P1-5：app.js 运行时依赖 window.TauriApi，须先注入 tauri-api.js（同生产 index.html 顺序）。
const tauriApiSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'modules', 'tauri-api.js'), 'utf8');
// 本次重构后 app.js（initEventListeners 内）依赖 window.Select，须先于 app.js 注入（同生产 index.html 顺序）
const selectSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'modules', 'select.js'), 'utf8');
// P2-1：app.js 构造期 new PreviewController(this) 需要本 facade 先注入（同生产 index.html 顺序）。
const previewControllerSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'controllers', 'preview-controller.js'), 'utf8');

const HTML = `<!DOCTYPE html><html><body></body></html>`;
const dom = new JSDOM(HTML, { runScripts: 'dangerously', pretendToBeVisual: true, url: 'http://localhost/' });

// 注入 Tauri 桩（app.js 顶部 const { invoke } = window.__TAURI__.core 需要；event.listen 让走 Tauri 分支，不挂 app 级文件拖放）
dom.window.__TAURI__ = {
  core: { invoke: () => Promise.resolve(null) },
  path: {}, app: {}, event: { listen: () => Promise.resolve({ unlisten() {} }) }, shell: {},
};
dom.window.__APPJS_SOURCE = appjs;

const harnessFn = function () {
  const results = [];
  if (typeof MarkdownEditor !== 'function') { results.push(['加载', false]); return results; }

  const ed = Object.create(MarkdownEditor.prototype);
  ed.cm = { getScrollInfo: () => ({ top: 0, height: 100 }), scrollTo() {}, refresh() {} };
  ed.t = (k) => k;
  ed.saveSession = () => {};
  ed.updateTabScrollArrows = () => {};
  ed.switchTab = () => {};
  ed.closeTab = () => {};
  ed.clearPreviewHighlight = () => {};
  ed.hideAllContextMenus = () => {};
  ed.refreshRecentFiles = () => {};
  ed.tabs = [
    { name: 'A.md', isModified: false },
    { name: 'B.md', isModified: false },
    { name: 'C.md', isModified: false },
  ];
  ed.activeTabIndex = 1; // B 激活
  ed.settings = { language: 'zh' };

  // 动态创建 app.js 里所有 getElementById 用到的 id（空元素），避免 initEventListeners 因缺元素抛错
  const src = window.__APPJS_SOURCE;
  const ids = [...new Set([...src.matchAll(/getElementById\('([^']+)'\)/g)].map(m => m[1]))];
  // 另有两个工具栏按钮来自 toolbarDropdowns 数组变量（非 getElementById 字面量），需显式补齐
  // （视图模式 2026-12-26 已从下拉改为常驻三 tab，不再走 toolbarDropdowns 通道）
  const extraIds = ['btn-file', 'btn-help', 'btn-add-tab'];
  [...ids, ...extraIds].forEach(id => {
    if (document.getElementById(id)) return;
    const el = document.createElement('div');
    el.id = id;
    document.body.appendChild(el);
  });
  // initEventListeners 里另有用 querySelector 取的容器元素，按需补建
  ['tab-bar-wrapper', 'editor-container', 'editor-pane', 'preview-pane'].forEach(cls => {
    if (document.querySelector('.' + cls)) return;
    const el = document.createElement('div');
    el.className = cls;
    document.body.appendChild(el);
  });
  // 两个工具栏按钮需包在 .dropdown 内（initEventListeners 用 closest('.dropdown')）
  ['btn-file', 'btn-help'].forEach(bid => {
    const btn = document.getElementById(bid);
    if (btn && !btn.closest('.dropdown')) {
      const dd = document.createElement('div');
      dd.className = 'dropdown';
      btn.parentNode.insertBefore(dd, btn);
      dd.appendChild(btn);
    }
  });
  // + 按钮已固定在滚动区外（2026-12-28 方案 A）：DOM 结构上直挂 .tab-bar-wrapper
  const addBtnEl = document.getElementById('btn-add-tab');
  const addWrapEl = document.querySelector('.tab-bar-wrapper');
  if (addBtnEl && addWrapEl && addBtnEl.parentElement !== addWrapEl) addWrapEl.appendChild(addBtnEl);

  let initOk = true;
  try { ed.initEventListeners(); } catch (e) { initOk = false; }
  results.push(['initEventListeners 成功挂载（含 document 级鼠标监听）', initOk]);

  // ---- 核心逻辑：reorderTab 直接测（activeTabIndex 跟踪）----
  const t0 = ed.tabs.map(t => t.name);
  ed.reorderTab(0, 2); // [A,B,C] -> [B,C,A]；active 原=1(B)，from0<active1<=to2 → active--
  results.push(['reorderTab(0,2) 顺序正确 [B,C,A]', JSON.stringify(ed.tabs.map(t => t.name)) === JSON.stringify(['B.md', 'C.md', 'A.md'])]);
  results.push(['reorderTab(0,2) active 跟随到 0(B)', ed.activeTabIndex === 0]);

  const t1 = ed.tabs.map(t => t.name);
  ed.reorderTab(2, 0); // [B,C,A] -> [A,B,C]；active 原=0(B)，from2>active0>=to0 → active++
  results.push(['reorderTab(2,0) 顺序正确 [A,B,C]', JSON.stringify(ed.tabs.map(t => t.name)) === JSON.stringify(['A.md', 'B.md', 'C.md'])]);
  results.push(['reorderTab(2,0) active 跟随到 1(B)', ed.activeTabIndex === 1]);

  // 边界：from===to / 越界 不应改动
  const before = JSON.stringify(ed.tabs.map(t => t.name));
  ed.reorderTab(1, 1);
  ed.reorderTab(0, 99);
  ed.reorderTab(-1, 1);
  results.push(['reorderTab 边界(from===to/越界) 不改顺序', JSON.stringify(ed.tabs.map(t => t.name)) === before]);

  // ---- 指针事件接线：真实 mousedown/mousemove/mouseup + transform 感知 rect 桩 ----
  ed.activeTabIndex = 0; // 重置
  ed.updateTabBar(); // 渲染 .tab[data-index]，并挂上真实 per-tab mousedown/click 监听
  const tabEls = [...document.querySelectorAll('.tab')];
  results.push(['updateTabBar 渲染 3 个 .tab', tabEls.length === 3]);

  // rect 桩：每个 tab 固定宽 200、按 index 排布（left = i*200）；读取时叠加当前
  // inline translateX——模拟浏览器「getBoundingClientRect 含 transform」的真实行为，
  // 这是 _tabLayoutRect 扣位移口径能正确工作的前提。
  const stubTabRects = () => {
    [...document.querySelectorAll('.tab')].forEach((t, i) => {
      const base = i * 200;
      t.getBoundingClientRect = () => {
        const m = /translateX\((-?[\d.]+)px\)/.exec(t.style.transform || '');
        const dx = m ? parseFloat(m[1]) : 0;
        return { left: base + dx, right: base + dx + 200, width: 200, top: 0, bottom: 40, height: 40, x: base + dx, y: 0 };
      };
    });
  };
  const stubWrapper = () => {
    const w = document.querySelector('.tab-bar-wrapper');
    w.getBoundingClientRect = () => ({ left: 0, right: 800, top: 0, bottom: 40, width: 800, height: 40, x: 0, y: 0 });
  };
  stubTabRects();
  stubWrapper();
  const gapW = 200; // dragRect.width = 标签宽

  // 1) mousedown（左键）在 tab0 中心(100,20) 上 → 记录 _dragState，未激活
  tabEls[0].dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 20, bubbles: true }));
  results.push(['mousedown 左键记录 _dragState.from=0', !!ed._dragState && ed._dragState.from === 0]);
  results.push(['mousedown 后未激活（active=false）', ed._dragState && ed._dragState.active === false]);

  // 2) mousemove 超阈值(10px) → 激活拖拽：fixed 浮动 + 原槽位闭合后空位预览（P=0）
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: 110, clientY: 20, bubbles: true }));
  const ds0 = ed._dragState;
  results.push(['mousemove 超阈值激活拖拽', ds0 && ds0.active === true]);
  results.push(['源 tab 加 .dragging', tabEls[0].classList.contains('dragging')]);
  results.push(['激活即浮动（position:fixed，无裁剪跟随）', ds0 && ds0.el && ds0.el.style.position === 'fixed']);
  results.push(['抓取偏移正确（left = clientX - grabDX = 10）', ds0 && ds0.el && ds0.el.style.left === '10px']);
  results.push(['被拖标签命中穿透（pointer-events:none）', ds0 && ds0.el && ds0.el.style.pointerEvents === 'none']);
  // 指针 110 在栏带内、剩余中心 [300,500] 都在其右 → P=0 → B/C 全部挤开 gapW
  const b0 = document.querySelector('.tab[data-index="1"]');
  const c0 = document.querySelector('.tab[data-index="2"]');
  results.push(['激活后空位预览：B/C 挤开 gapW（P=0）',
    b0 && b0.style.transform === 'translateX(200px)' && c0 && c0.style.transform === 'translateX(200px)',
    'B=' + (b0 && b0.style.transform) + ' C=' + (c0 && c0.style.transform)]);
  results.push(['+ 按钮固定在滚动区外（DOM 直挂 wrapper，不随标签滚动）',
    document.getElementById('btn-add-tab').parentElement.classList.contains('tab-bar-wrapper')]);
  results.push(['空位预览：+ 按钮固定不参与位移（transform 保持空）',
    document.getElementById('btn-add-tab').style.transform === '']);
  results.push(['drag-active 过渡作用域已挂', document.getElementById('tab-bar').classList.contains('drag-active')]);
  // 落点虚线框占位（2026-12-17 用户要求）：P=0 时挂在第一个剩余槽位左缘
  // （jsdom stub 闭槽基准：index1 槽位 left=200），宽 = gapW，不参与布局
  const ph0 = document.getElementById('tab-drop-placeholder');
  results.push(['虚线框占位出现且激活（P=0）', !!ph0 && ph0.classList.contains('active')]);
  results.push(['虚线框占位宽 = gapW（200px）', !!ph0 && ph0.style.width === '200px']);
  results.push(['虚线框占位左缘 = 第一个剩余槽位左缘（200px）', !!ph0 && ph0.style.left === '200px',
    'left=' + (ph0 && ph0.style.left)]);
  results.push(['虚线框占位不挡命中（pointer-events:none）', !!ph0 && ph0.style.pointerEvents === 'none']);

  // 3) 档位判定：移到 450（过 B 中心 300、未过 C 中心 500）→ P=1 → C 让位、B 归位
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: 450, clientY: 20, bubbles: true }));
  results.push(['档位 P=1：C 挤开 gapW、B 位移清零',
    c0.style.transform === 'translateX(200px)' && b0.style.transform === '',
    'B=' + b0.style.transform + ' C=' + c0.style.transform]);
  results.push(['虚线框占位随档位移动（P=1 → 左缘 = 首槽右缘 400px）',
    ph0.style.left === '400px' && ph0.classList.contains('active'), 'left=' + ph0.style.left]);

  // 4) 6px 迟滞：297 距 B 中心 300 仅 3px → 保持 P=1 不翻转（抖动死区）
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: 297, clientY: 20, bubbles: true }));
  results.push(['迟滞死区：距边界中心 3px 不换挡（P 保持 1）', c0.style.transform === 'translateX(200px)']);
  // 跨过死区（280 距中心 20px）→ P=0 → B/C 全挤开
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: 280, clientY: 20, bubbles: true }));
  results.push(['跨过死区后换挡（P=0，B/C 全挤开）',
    b0.style.transform === 'translateX(200px)' && c0.style.transform === 'translateX(200px)']);

  // 5) 移出栏带（y=60 > bottom 40，但在 24px 缓冲区内）→ P=null 空位合拢、不判撕离
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: 450, clientY: 60, bubbles: true }));
  results.push(['缓冲区（离栏 15px < 24px）：空位合拢（位移清零）',
    b0.style.transform === '' && c0.style.transform === '' &&
    document.getElementById('btn-add-tab').style.transform === '']);
  results.push(['缓冲区：不判撕离（无 drag-detach）', !document.querySelector('.tab.drag-detach')]);
  results.push(['缓冲区：虚线框占位隐藏（P=null）', ph0 && !ph0.classList.contains('active')]);

  // 6) 离栏 >24px → 撕离候选视觉（drag-detach），仍 fixed 浮动
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: 450, clientY: 100, bubbles: true }));
  results.push(['离栏 >24px：挂 drag-detach 撕离候选视觉', !!document.querySelector('.tab.drag-detach')]);
  results.push(['撕离候选：仍 fixed 浮动跟随', ds0.el.style.position === 'fixed']);

  // 7) 回栏 → 摘撕离视觉、空位重开（P=1）
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: 450, clientY: 20, bubbles: true }));
  results.push(['回栏：drag-detach 摘除', !document.querySelector('.tab.drag-detach')]);
  results.push(['回栏：空位重开（C 挤开 gapW，P=1）', c0.style.transform === 'translateX(200px)']);
  results.push(['回栏：虚线框占位重新激活', ph0.classList.contains('active')]);

  // 8) mouseup（450,20）→ P=1 ≠ from=0 → reorderTab(0,1) → [B,A,C]，状态清干净
  document.dispatchEvent(new MouseEvent('mouseup', { clientX: 450, clientY: 20, bubbles: true }));
  results.push(['mouseup 触发 reorder(0,1) 顺序变 [B,A,C]', JSON.stringify(ed.tabs.map(t => t.name)) === JSON.stringify(['B.md', 'A.md', 'C.md'])]);
  results.push(['mouseup 后 _dragState 清空', ed._dragState === null]);
  results.push(['拖拽后 _suppressClick=true（抑制误切换）', ed._suppressClick === true]);
  results.push(['拖拽态类清理干净', !document.querySelector('.tab.dragging, .tab.drag-detach')]);
  results.push(['松手后虚线框占位隐藏', ph0 && !ph0.classList.contains('active')]);

  // 9) 头部区：拖 C（index 2）到 x=50（第一个剩余中心 100 之左）→ P=0 → [C,B,A]
  stubTabRects(); // 重排后 replaceChildren，节点全是新的，重新 stub
  const fresh1 = [...document.querySelectorAll('.tab')];
  fresh1[2].dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 500, clientY: 20, bubbles: true }));
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: 50, clientY: 20, bubbles: true }));
  document.dispatchEvent(new MouseEvent('mouseup', { clientX: 50, clientY: 20, bubbles: true }));
  results.push(['头部区松手 = 移到最前 [C,B,A]', JSON.stringify(ed.tabs.map(t => t.name)) === JSON.stringify(['C.md', 'B.md', 'A.md'])]);

  // 10) 尾部区：拖 C（此时 index 0）到 x=550（过最后剩余中心 500）→ P=2=末尾 → [B,A,C]
  stubTabRects();
  const fresh2 = [...document.querySelectorAll('.tab')];
  fresh2[0].dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 20, bubbles: true }));
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: 550, clientY: 20, bubbles: true }));
  document.dispatchEvent(new MouseEvent('mouseup', { clientX: 550, clientY: 20, bubbles: true }));
  results.push(['尾部区松手 = 追加到末尾 [B,A,C]', JSON.stringify(ed.tabs.map(t => t.name)) === JSON.stringify(['B.md', 'A.md', 'C.md'])]);

  // 11) 原位放回：拖 A（index 1，中心 300）移到 450（P=1=from）松手 → 不重排
  stubTabRects();
  const orderPre = JSON.stringify(ed.tabs.map(t => t.name));
  const fresh3 = [...document.querySelectorAll('.tab')];
  fresh3[1].dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 300, clientY: 20, bubbles: true }));
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: 450, clientY: 20, bubbles: true }));
  document.dispatchEvent(new MouseEvent('mouseup', { clientX: 450, clientY: 20, bubbles: true }));
  results.push(['拖到自身档位松手不重排（仍 [B,A,C]）', JSON.stringify(ed.tabs.map(t => t.name)) === orderPre]);
  results.push(['放回后 transform 清理干净',
    ![...document.querySelectorAll('.tab')].some(t => t.style.transform) &&
    document.getElementById('btn-add-tab').style.transform === '']);

  // 11b) 原点吸附：startX 恰在闭槽边界中心上（300），拖出 10px 又拖回起点 →
  //      迟滞死区会卡在已翻转的 P=1 上，吸附强制回 from=0 → 松手不重排
  stubTabRects();
  const orderPre1b = JSON.stringify(ed.tabs.map(t => t.name));
  const fresh3b = [...document.querySelectorAll('.tab')];
  fresh3b[0].dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 300, clientY: 20, bubbles: true }));
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: 310, clientY: 20, bubbles: true }));
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: 300, clientY: 20, bubbles: true }));
  document.dispatchEvent(new MouseEvent('mouseup', { clientX: 300, clientY: 20, bubbles: true }));
  results.push(['原点吸附：拖出又拖回起点松手不重排（迟滞不卡档）',
    JSON.stringify(ed.tabs.map(t => t.name)) === orderPre1b,
    JSON.stringify(ed.tabs.map(t => t.name))]);

  // 12) 缓冲区松手弹回：拖 index0 到栏带下方 15px → P=null → 不重排、不出窗
  stubTabRects();
  const orderPre2 = JSON.stringify(ed.tabs.map(t => t.name));
  window.__tearSpy = { called: false };
  const origOpen = ed._openTabInWindow.bind(ed);
  ed._openTabInWindow = async (...a) => { window.__tearSpy.called = true; return origOpen(...a); };
  const fresh4 = [...document.querySelectorAll('.tab')];
  fresh4[0].dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 20, bubbles: true }));
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 55, bubbles: true }));
  document.dispatchEvent(new MouseEvent('mouseup', { clientX: 100, clientY: 55, bubbles: true }));
  results.push(['缓冲区松手：弹回原位不重排', JSON.stringify(ed.tabs.map(t => t.name)) === orderPre2]);
  results.push(['缓冲区松手：不触发撕离出窗', window.__tearSpy.called === false]);

  // 13) 撕离松手：拖 index0 到栏下方 100px（>24）→ mouseup 出窗，落点即松手点
  stubTabRects();
  const fresh5 = [...document.querySelectorAll('.tab')];
  fresh5[0].dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 20, bubbles: true }));
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: 100, clientY: 100, bubbles: true }));
  results.push(['撕离移动中：drag-detach + fixed', !!document.querySelector('.tab.drag-detach')]);
  document.dispatchEvent(new MouseEvent('mouseup', { clientX: 100, clientY: 100, bubbles: true }));
  results.push(['撕离松手：触发 _openTabInWindow', window.__tearSpy.called === true]);
  results.push(['撕离后状态清理干净', ed._dragState === null && !document.querySelector('.tab.drag-detach')]);

  // 14) 纯点击（mousedown+mouseup 不移动）不应触发拖拽/重排
  stubTabRects();
  const orderPre3 = JSON.stringify(ed.tabs.map(t => t.name));
  const fresh6 = [...document.querySelectorAll('.tab')];
  fresh6[1].dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 300, clientY: 20, bubbles: true }));
  document.dispatchEvent(new MouseEvent('mouseup', { clientX: 300, clientY: 20, bubbles: true }));
  results.push(['无移动点击不触发重排', JSON.stringify(ed.tabs.map(t => t.name)) === orderPre3]);
  results.push(['无移动点击不置 _dragState', ed._dragState === null]);

  // 15) 中键 mousedown 不应启动拖拽（应走关闭逻辑，此处 closeTab 已 stub）
  const fresh7 = [...document.querySelectorAll('.tab')];
  fresh7[0].dispatchEvent(new MouseEvent('mousedown', { button: 1, clientX: 100, clientY: 20, bubbles: true }));
  results.push(['中键 mousedown 不启动拖拽', ed._dragState === null]);

  // 16) × 关闭按钮排除（审查修复回归）：从 × 上按下不创建拖拽态
  const closeBtn = fresh7[0].querySelector('.tab-close');
  results.push(['× 按钮存在', !!closeBtn]);
  if (closeBtn) {
    closeBtn.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 180, clientY: 20, bubbles: true }));
    results.push(['从 × 按下不创建拖拽态（click 不被捕获劫持的前提）', ed._dragState === null]);
  }

  return results;
};

const combined = selectSrc + '\n;\n' + tauriApiSrc + '\n;\n' + previewControllerSrc + '\n;\n' + appjs + '\n;window.__harnessPromise = (' + harnessFn.toString() + ')();';
const s = dom.window.document.createElement('script');
s.textContent = combined;
dom.window.document.body.appendChild(s);

const NAMES = [
  'initEventListeners 成功挂载（含 document 级鼠标监听）',
  'reorderTab(0,2) 顺序正确 [B,C,A]',
  'reorderTab(0,2) active 跟随到 0(B)',
  'reorderTab(2,0) 顺序正确 [A,B,C]',
  'reorderTab(2,0) active 跟随到 1(B)',
  'reorderTab 边界(from===to/越界) 不改顺序',
  'updateTabBar 渲染 3 个 .tab',
  'mousedown 左键记录 _dragState.from=0',
  'mousedown 后未激活（active=false）',
  'mousemove 超阈值激活拖拽',
  '源 tab 加 .dragging',
  '激活即浮动（position:fixed，无裁剪跟随）',
  '抓取偏移正确（left = clientX - grabDX = 10）',
  '被拖标签命中穿透（pointer-events:none）',
  '激活后空位预览：B/C 挤开 gapW（P=0）',
  '+ 按钮固定在滚动区外（DOM 直挂 wrapper，不随标签滚动）',
  '空位预览：+ 按钮固定不参与位移（transform 保持空）',
  'drag-active 过渡作用域已挂',
  '虚线框占位出现且激活（P=0）',
  '虚线框占位宽 = gapW（200px）',
  '虚线框占位左缘 = 第一个剩余槽位左缘（200px）',
  '虚线框占位不挡命中（pointer-events:none）',
  '档位 P=1：C 挤开 gapW、B 位移清零',
  '虚线框占位随档位移动（P=1 → 左缘 = 首槽右缘 400px）',
  '迟滞死区：距边界中心 3px 不换挡（P 保持 1）',
  '跨过死区后换挡（P=0，B/C 全挤开）',
  '缓冲区（离栏 15px < 24px）：空位合拢（位移清零）',
  '缓冲区：不判撕离（无 drag-detach）',
  '缓冲区：虚线框占位隐藏（P=null）',
  '离栏 >24px：挂 drag-detach 撕离候选视觉',
  '撕离候选：仍 fixed 浮动跟随',
  '回栏：drag-detach 摘除',
  '回栏：空位重开（C 挤开 gapW，P=1）',
  '回栏：虚线框占位重新激活',
  'mouseup 触发 reorder(0,1) 顺序变 [B,A,C]',
  'mouseup 后 _dragState 清空',
  '拖拽后 _suppressClick=true（抑制误切换）',
  '拖拽态类清理干净',
  '松手后虚线框占位隐藏',
  '头部区松手 = 移到最前 [C,B,A]',
  '尾部区松手 = 追加到末尾 [B,A,C]',
  '拖到自身档位松手不重排（仍 [B,A,C]）',
  '放回后 transform 清理干净',
  '原点吸附：拖出又拖回起点松手不重排（迟滞不卡档）',
  '缓冲区松手：弹回原位不重排',
  '缓冲区松手：不触发撕离出窗',
  '撕离移动中：drag-detach + fixed',
  '撕离松手：触发 _openTabInWindow',
  '撕离后状态清理干净',
  '无移动点击不触发重排',
  '无移动点击不置 _dragState',
  '中键 mousedown 不启动拖拽',
  '× 按钮存在',
  '从 × 按下不创建拖拽态（click 不被捕获劫持的前提）',
];

for (const name of NAMES) {
  test(name, async () => {
    const results = await dom.window.__harnessPromise;
    const item = results.find(r => r[0] === name);
    assert.ok(item && item[1] === true, name + (item ? '' : ' (结果缺失)'));
  });
}
