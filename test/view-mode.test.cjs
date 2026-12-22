// 视图模式测试：初始值 / toggleViewMode 循环 / applyViewMode / toggleCollapse 折叠
// 与 app-core 的 setViewMode 互补，避免重复。
const test = require('node:test');
const assert = require('node:assert');
const { buildEnv, cleanup, delay, waitForEditor } = require('./helpers/app-env.cjs');

async function makeEditor() {
  const { w } = await buildEnv({ captureInitErr: true });
  await delay(300);
  const ed = w.editor;
  // 隔离异步 DOM 副作用，聚焦视图模式状态切换
  ed.updateSideButtons = () => {};
  ed.setStatus = () => {};
  ed._resumeScroll = () => {};
  ed.cm.refresh = () => {};
  return { w, ed };
}

test('viewmode: 初始化 viewMode 继承 settings.defaultView', async () => {
  const { w, ed } = await makeEditor();
  try {
    assert.strictEqual(ed.viewMode, ed.settings.defaultView, 'viewMode 应等于默认视图设置');
  } finally { cleanup(w); }
});

test('viewmode: toggleViewMode 在 阅读/源码/实时预览 三模式间循环', async () => {
  const { w, ed } = await makeEditor();
  try {
    const container = w.document.querySelector('.editor-container');
    // 从源码起步：阅读 → 源码 → 实时预览 → 阅读
    if (ed.viewMode === 'preview') ed.setViewMode('edit');
    assert.strictEqual(ed.viewMode, 'edit');
    assert.ok(!container.classList.contains('preview-mode'));
    // 给一点内容，确保走到全量预渲染路径（空文档 lineCount=1 也走，但内容可覆盖块挂遮罩）
    ed.cm.setValue('# 标题\n\n正文行。\n');

    // 实时预览走后台全量预渲染（2026-10-09 设计）：toggleViewMode 返回时
    // 预渲染在飞（视图仍停留在源码、按钮显示「渲染中」），完成回调后才真正切模式
    ed.toggleViewMode();
    assert.strictEqual(ed._wysiwygPreRendering, true, '进入实时预览应走后台预渲染（不再同步切换）');
    assert.strictEqual(ed.viewMode, 'edit', '预渲染在飞时视图应停留在源码');
    await delay(1500); // 等预渲染 50ms 计时器 + applyViewMode 的 50ms 遮罩计时器落地
    assert.strictEqual(ed._wysiwygPreRendering, false, '预渲染完成后状态应复位');
    assert.strictEqual(ed.viewMode, 'wysiwyg', '预渲染完成后应切到实时预览');
    assert.ok(container.classList.contains('wysiwyg-mode'), '切到 wysiwyg 应有 wysiwyg-mode 类');

    ed.toggleViewMode();
    assert.strictEqual(ed.viewMode, 'preview', '实时预览之后应循环回阅读');
    assert.ok(container.classList.contains('preview-mode'), '切到 preview 应有 preview-mode 类');

    ed.toggleViewMode();
    assert.strictEqual(ed.viewMode, 'edit', '阅读之后应循环到源码');
    assert.ok(!container.classList.contains('preview-mode'));
    assert.ok(!container.classList.contains('wysiwyg-mode'), '离开实时预览应清掉 wysiwyg-mode');
  } finally { cleanup(w); }
});

test('viewmode: 全量增量刷新——同一源文本的重复块被删时 srcQueue 取空降级不崩', async () => {
  const { w, ed } = await makeEditor();
  try {
    // 两个完全相同的段落 = 同一源文本键的多个块：删掉其中一个后，
    // 增量刷新的 srcQueue 会提前取空——必须降级为撤遮罩，不能拿
    // undefined 当新索引崩掉（2026-10-09 真机：重复行文档编辑即崩）。
    // jsdom 环境无 UnifiedRenderer（挂不了真遮罩），直接构造块表 + 假标记
    // 验证匹配循环逻辑本身。
    ed.setViewMode('edit');
    ed.cm.setValue('# 标题\n\n重复行段落。\n\n重复行段落。\n\n另一段落。\n');
    ed.viewMode = 'wysiwyg';
    const mkBlock = (start, end) => {
      const b = { start, end, html: '<p>x</p>' };
      b.src = ed._wysiwygBlockSource(b);
      return b;
    };
    ed._wysiwygBlocks = [mkBlock(0, 1), mkBlock(2, 3), mkBlock(4, 5), mkBlock(6, 7)];
    ed._wysiwygActiveIdx = 0;
    const cleared = [];
    const fakeMark = (id) => ({ id, clear() { cleared.push(id); }, replacedWith: null });
    ed._wysiwygMarks = new Map([[1, fakeMark('m1')], [2, fakeMark('m2')], [3, fakeMark('m3')]]);

    // 删掉第二个重复段落（行 4）→ 直接调增量刷新（不等 250ms 防抖）
    ed.cm.replaceRange('', { line: 4, ch: 0 }, { line: 4, ch: Infinity });
    ed._refreshWysiwygFullIncremental(); // 修复前这里抛 TypeError: Cannot set properties of undefined

    assert.strictEqual((ed._wysiwygBlocks || []).length, 3, '删除后应重切为 3 块');
    // 取空的那个旧标记（m2，第二个重复段落）必须被撤掉
    assert.deepStrictEqual(cleared, ['m2'], '同一源文本队列取空时该旧遮罩应被撤除，实际: ' + JSON.stringify(cleared));
    // 遮罩索引必须全部落在新块表内（无悬挂引用）
    for (const idx of ed._wysiwygMarks.keys()) {
      assert.ok(idx >= 0 && idx < 3, '遮罩块索引越界（悬挂引用）: ' + idx);
    }
    // 源未变的两个块（第一个重复段落 + 另一段落）复用旧标记
    assert.strictEqual(ed._wysiwygMarks.size, 2, '源未变块应复用旧标记');
  } finally { cleanup(w); }
});

test('viewmode: applyViewMode(preview) 加 preview-mode 类并同步折叠钮状态', async () => {
  const { w, ed } = await makeEditor();
  try {
    ed.setViewMode('edit');
    ed.viewMode = 'preview';
    ed.applyViewMode();
    const container = w.document.querySelector('.editor-container');
    assert.ok(container.classList.contains('preview-mode'));
    const foldEditor = w.document.getElementById('btn-fold-editor');
    const foldPreview = w.document.getElementById('btn-fold-preview');
    assert.ok(foldEditor && foldPreview, '应存在分屏折叠钮（拖拽条内）');
    // 旧 side-btn 的 side-hidden 显隐已改由 CSS 状态类接管；jsdom 无布局，
    // 这里断言 JS 侧状态机：无折叠态时 side-active 不应残留
    assert.ok(!foldEditor.classList.contains('side-active'), 'preview 模式下编辑折叠钮不应保持激活态');
    assert.ok(!foldPreview.classList.contains('side-active'), 'preview 模式下预览折叠钮不应保持激活态');
  } finally { cleanup(w); }
});

test('viewmode: toggleCollapse 折叠/展开编辑器与预览（edit 模式）', async () => {
  const { w, ed } = await makeEditor();
  try {
    ed.setViewMode('edit');
    const container = w.document.querySelector('.editor-container');
    ed.toggleCollapse('editor');
    assert.ok(container.classList.contains('editor-collapsed'), '应折叠编辑器');
    ed.toggleCollapse('editor');
    assert.ok(!container.classList.contains('editor-collapsed'), '再次切换应展开编辑器');
    ed.toggleCollapse('preview');
    assert.ok(container.classList.contains('preview-collapsed'), '应折叠预览');
  } finally { cleanup(w); }
});

test('viewmode: 纯预览模式下 toggleCollapse 不生效', async () => {
  const { w, ed } = await makeEditor();
  try {
    ed.setViewMode('preview');
    const container = w.document.querySelector('.editor-container');
    ed.toggleCollapse('editor');
    assert.ok(!container.classList.contains('editor-collapsed'), 'preview 模式下折叠编辑器应无效');
  } finally { cleanup(w); }
});

// issue #105（2026-12-14）：折叠预览栏后正文跳到固定错位——旧代码回写原始
// scrollTop 像素，宽度变化重排后映射不到同一行。改为按阅读锚点还原。
test('viewmode: toggleCollapse 折叠按行锚点还原（issue #105）', async () => {
  const { w, ed } = await makeEditor();
  try {
    ed.setViewMode('edit');
    const container = w.document.querySelector('.editor-container');
    const fakeAnchor = { line: 42, text: '锚点行', previewLine: 43, previewOffset: -10, previewTop: 500, left: 0, offset: 5 };
    let captured = 0, applied = 0, pixelFallback = 0;
    ed._captureReadingAnchor = () => { captured++; return fakeAnchor; };
    ed._applyReadingAnchor = (a) => { applied++; assert.strictEqual(a, fakeAnchor, '应按采集到的锚点还原'); };
    ed._restorePreviewAnchor = () => {};
    const previewPane = w.document.getElementById('preview-pane');
    const origSet = Object.getOwnPropertyDescriptor(w.HTMLElement.prototype, 'scrollTop') || {};
    // 兜底像素回写路径不应被走到（否则说明锚点分支没生效）
    try {
      Object.defineProperty(previewPane, 'scrollTop', {
        configurable: true,
        get: () => 0,
        set: () => { pixelFallback++; },
      });
    } catch (_) { /* jsdom 不允许则跳过像素断言 */ }

    ed.toggleCollapse('preview');
    assert.ok(container.classList.contains('preview-collapsed'), '应折叠预览');
    assert.strictEqual(captured, 1, '折叠前应采集一次阅读锚点');
    // 280ms 兜底 doRefresh 触发还原
    await delay(360);
    assert.strictEqual(applied, 1, '终态应按锚点还原一次');
    assert.strictEqual(pixelFallback, 0, '有锚点时不应走像素回写兜底');

    // 快速连点：新轮 seq 作废旧轮（旧轮兜底定时器被 clearTimeout），
    // 只有最终一轮的 doRefresh 落地——避免旧锚点恢复把新布局位置抢回去。
    const before = applied;
    ed.toggleCollapse('preview'); // 展开
    ed.toggleCollapse('preview'); // 再折叠
    await delay(360);
    assert.strictEqual(applied, before + 1, '快速连点只有最终一轮还原，陈旧轮次被 seq 作废');
    if (origSet.configurable) {
      try { Object.defineProperty(previewPane, 'scrollTop', origSet); } catch (_) {}
    }
  } finally { cleanup(w); }
});

// 2026-12-20 重构：模式切换从标题栏正中的胶囊改为右侧单按钮 + 下拉菜单
// （有道云笔记式，用户选定）。旧胶囊几何断言随之退役，改为锁下拉菜单的关键几何：
// 右对齐弹出（按钮贴窗口右缘）、菜单项与 dropdown-item 同内边距口径、
// 行高不再锁 1（菜单项是普通流式行）。
test('viewmode: 模式下拉右对齐弹出且菜单项与 dropdown-item 同口径', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.join(require('./helpers/app-env.cjs').ROOT, 'src', 'styles.css'), 'utf8');
  const pick = (re, label) => {
    const m = re.exec(css);
    assert.ok(m, '未找到 ' + label + ' 的样式块');
    return m[0];
  };
  // 右对齐弹出：按钮在标题栏最右，左对齐会把菜单弹到窗口外
  const menuBlock = pick(/\.mode-dropdown \.dropdown-menu\s*\{[^}]*\}/, '.mode-dropdown .dropdown-menu');
  assert.match(menuBlock, /right:\s*0/, '模式下拉菜单必须右对齐（right:0），左对齐会溢出窗口');
  assert.match(menuBlock, /min-width:\s*180px/, '菜单应有最小宽度，避免三项挤成一坨');

  // 菜单项几何与 .dropdown-item 标准口径一致（8px 16px），观感与其他菜单统一
  const tabBase = pick(/\.view-mode-tab\s*\{[^}]*\}/, '.view-mode-tab');
  assert.match(tabBase, /padding:\s*8px 16px/, '菜单项内边距应与 dropdown-item 同为 8px 16px');
});

// 2026-12-20 重构后：下拉菜单项的当前模式高亮沿用「主题色淡底 + 主题色文字」语言
// （有道云「分屏编辑」同款），另加右侧对勾锁定「当前项」语义。
test('viewmode: 下拉当前模式高亮（淡底 / 主题色文字 / 对勾 / 过渡时长）', () => {
  const fs = require('fs');
  const path = require('path');
  const raw = fs.readFileSync(path.join(require('./helpers/app-env.cjs').ROOT, 'src', 'styles.css'), 'utf8');
  // 先剥注释：规则上方的说明文字里含 `transition: a, b, ... 0.2s` 这样的反例写法，
  // 不剥会被下面的正则先匹到（断言过假的坑）。
  const css = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  const pick = (re, label) => {
    const m = re.exec(css);
    assert.ok(m, '未找到 ' + label + ' 的样式块');
    return m[0];
  };

  const activeBlock = pick(/\.view-mode-tab\.active\s*\{[^}]*\}/, '.view-mode-tab.active');
  assert.match(activeBlock, /background-color:\s*var\(--accent-muted\)/, '当前模式应为主题色淡底（实心填充在深色主题下会抢正文视觉重心）');
  assert.match(activeBlock, /color:\s*var\(--accent-pressed\)/, '当前模式文字应为主题色系（accent-pressed）');
  const darkActive = pick(/\[data-theme="dark"\] \.view-mode-tab\.active\s*\{[^}]*\}/, 'dark 下的 active');
  assert.match(darkActive, /var\(--accent-hover\)/, '暗色下文字需提亮到 accent-hover 才过对比度线');

  const hoverBlock = pick(/\.view-mode-tab:hover\s*\{[^}]*\}/, '.view-mode-tab:hover');
  assert.match(hoverBlock, /background-color:\s*var\(--accent-subtle\)/, '菜单项悬停应为主题色更淡底（与面包屑 hover 同口径）');

  // 对勾只在选中态显示：默认 opacity 0 占位（文字不跳），选中态 opacity 1
  const checkBase = pick(/\.view-mode-tab \.mode-check\s*\{[^}]*\}/, '.mode-check 基础块');
  assert.match(checkBase, /opacity:\s*0/, '对勾默认隐藏（占位保持布局稳定）');
  const checkActive = pick(/\.view-mode-tab\.active \.mode-check\s*\{[^}]*\}/, '.mode-check 选中块');
  assert.match(checkActive, /opacity:\s*1/, '选中项应显示对勾');

  // transition 每一项都必须带时长：`transition: a, b, c 0.2s` 里只有 c 拿到 0.2s
  const tabBase = pick(/\.view-mode-tab\s*\{[^}]*\}/, '.view-mode-tab');
  const tr = /transition:\s*([^;]+);/.exec(tabBase);
  assert.ok(tr, '菜单项应有 transition');
  const items = tr[1].split(',').map((s) => s.trim()).filter(Boolean);
  assert.ok(items.length >= 2, 'transition 应至少覆盖 background-color 与 color');
  items.forEach((it) => {
    assert.match(it, /\d+m?s/, 'transition 每项都要自带时长，否则该项是 0s 瞬变：' + it);
  });
});

// 2026-12-20 主入口强调（用户选定 B+D 组合）：模式切换按钮淡底 + 主题色描边 +
// 「切换视图」文字标签——与右侧普通工具钮拉开层次，常亮显眼。
test('viewmode: 主入口按钮 B+D 强调（淡底描边 + 切换视图标签 + 三语文案）', () => {
  const fs = require('fs');
  const path = require('path');
  const ROOT = require('./helpers/app-env.cjs').ROOT;
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const html = fs.readFileSync(path.join(ROOT, 'src', 'index.html'), 'utf8');

  const block = /#btn-view-mode\s*\{[^}]*\}/.exec(css);
  assert.ok(block, '应有 #btn-view-mode 基础强调样式块');
  assert.match(block[0], /background-color:\s*var\(--accent-subtle\)/, '应为主题色淡底（常亮但不压标题栏）');
  assert.match(block[0], /border:\s*1px solid var\(--accent-muted\)/, '应有主题色描边锁定边界感');
  const hover = /#btn-view-mode:hover\s*\{[^}]*\}/.exec(css);
  assert.ok(hover, '应有 hover 加深样式块');
  assert.match(hover[0], /var\(--accent-muted\)/, 'hover 应加深为 accent-muted 淡底');

  // 2026-12-22：按钮文字改为跟随当前模式（applyViewMode 动态写入）——
  // label 不再挂 data-i18n（applyLanguage 的 [data-i18n] 循环在 applyViewMode 之后
  // 执行，挂了会把动态模式名覆盖回静态「切换视图」）；HTML 初始文案仅兜底
  assert.doesNotMatch(html, /class="lbl mode-label" data-i18n="viewModeSwitch"/,
    'mode-label 不应挂 data-i18n（会覆盖动态模式名）');
  assert.match(html, /class="lbl mode-label">切换视图</, 'HTML 初始文案仍应保留作 JS 未就绪兜底');
  const i18n = fs.readFileSync(path.join(ROOT, 'src', 'modules', 'i18n-data.js'), 'utf8');
  for (const text of ["viewModeSwitch: '切换视图'", "viewModeSwitch: 'Switch View'", "viewModeSwitch: 'Cambiar vista'",
    "viewModeCurrentTip: '当前：{mode}，点击切换'", "viewModeCurrentTip: 'Current: {mode}, click to switch'",
    "viewModeCurrentTip: 'Actual: {mode}, haga clic para cambiar'"]) {
    assert.ok(i18n.includes(text), 'i18n 应含文案: ' + text);
  }
});

// ── 按钮文字跟随当前模式（2026-12-22 用户反馈：看不出当前在哪个模式）─────────
test('viewmode: 主按钮文字跟随当前模式，title/aria 提示当前模式', async () => {
  const { w, ed } = await makeEditor();
  try {
    const d = w.document;
    const btn = d.getElementById('btn-view-mode');
    const label = btn.querySelector('.mode-label');
    assert.equal(label.textContent, ed.t('viewModeRead'), '启动（阅读模式）按钮应显示「阅读」');
    assert.ok(btn.title.includes(ed.t('viewModeRead')), 'title 应提示当前模式');
    await ed.addTab('doc.md', '# hello', 'C:/docs/doc.md');
    ed.setViewMode('edit');
    assert.equal(label.textContent, ed.t('viewModeSource'), '切源码后按钮应显示「源码」');
    assert.ok(btn.title.includes(ed.t('viewModeSource')), 'title 应随切换更新');
    assert.equal(btn.getAttribute('aria-label'), btn.title, 'aria-label 应与 title 同步');
    ed.setViewMode('preview');
    assert.equal(label.textContent, ed.t('viewModeRead'), '切回阅读应恢复「阅读」');
    // 语言切换后 applyLanguage 会跑 [data-i18n] 循环 + applyViewMode：
    // 模式名应以目标语言重写、不被静态键覆盖
    ed.settings.language = 'en';
    ed.applyLanguage();
    assert.equal(label.textContent, ed.t('viewModeRead'), '切英文后按钮应显示 Read（不被 data-i18n 覆盖）');
  } finally { cleanup(w); }
});

// ── 记住上次视图（viewModeLast，2026-12-21 用户需求）────────────────────────
test('viewmode: 上次视图 viewModeLast 落盘——md 手动切换持久化，强制切换不污染', async () => {
  const { w, ed } = await makeEditor();
  try {
    // 未命名（无 filePath）切换不落盘：守卫条件与 _sessionMdViewMode 一致
    ed.setViewMode('edit');
    assert.equal(ed.settings.viewModeLast, 'preview', '未命名标签切换不应写入记忆');
    // md 且有 filePath 的手动切换 → 持久化
    await ed.addTab('doc.md', '# hello', 'C:/docs/doc.md');
    ed.setViewMode('edit');
    assert.equal(ed.settings.viewModeLast, 'edit', 'md 手动切换应写入 viewModeLast');
    assert.equal(JSON.parse(w.localStorage.getItem('tizumark-settings')).viewModeLast, 'edit',
      'viewModeLast 应落盘 localStorage');
    ed.setViewMode('preview');
    assert.equal(JSON.parse(w.localStorage.getItem('tizumark-settings')).viewModeLast, 'preview',
      '再次切换应更新落盘值');
  } finally { cleanup(w); }
});

test('viewmode: 重启还原——启动用 viewModeLast 初始化 viewMode 与会话记忆', async () => {
  const { w } = await buildEnv({
    captureInitErr: true,
    seedStorage: (ls) => ls.setItem('tizumark-settings', JSON.stringify({ viewModeLast: 'edit' })),
  });
  try {
    const ed = await waitForEditor(w);
    assert.equal(ed.viewMode, 'edit', '上次关闭时是源码模式，重启应直接进源码模式');
    assert.equal(ed._sessionMdViewMode, 'edit', '会话级 md 记忆应同步初始化（恢复的 md 标签沿用）');
    // 非法存档值回退 defaultView（类型校验 + 白名单双保险）
  } finally { cleanup(w); }
});

test('viewmode: 重启还原——存档 viewModeLast 非法值回退 defaultView', async () => {
  const { w } = await buildEnv({
    captureInitErr: true,
    seedStorage: (ls) => ls.setItem('tizumark-settings', JSON.stringify({ viewModeLast: 'hacked' })),
  });
  try {
    const ed = await waitForEditor(w);
    assert.equal(ed.viewMode, ed.settings.defaultView, '非法 viewModeLast 应回退默认视图');
  } finally { cleanup(w); }
});
