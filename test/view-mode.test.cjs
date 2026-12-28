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

// 2026-12-26 方案 C：模式切换从下拉菜单改回常驻三 tab（用户反馈下拉切换不便）。
// 旧下拉几何断言随之退役，改为锁 tab 组的关键几何：圆角容器描边、
// tab 内边距口径、窄窗(≤920px)降级为纯图标。
test('viewmode: 三模式 tab 容器几何与窄窗图标降级断点', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.join(require('./helpers/app-env.cjs').ROOT, 'src', 'styles.css'), 'utf8');
  const pick = (re, label) => {
    const m = re.exec(css);
    assert.ok(m, '未找到 ' + label + ' 的样式块');
    return m[0];
  };
  // 容器：圆角描边淡底，与工具栏其他控件同族
  const wrap = pick(/\.view-mode-tabs\s*\{[^}]*\}/, '.view-mode-tabs');
  assert.match(wrap, /display:\s*flex/, 'tab 组应为横向 flex 排布');
  assert.match(wrap, /border:\s*1px solid var\(--border-color\)/, 'tab 组应有描边锁定边界（胶囊带外框）');
  assert.match(wrap, /border-radius:\s*999px/, '外框也应为胶囊形状，与内部 tab 圆角贴合');

  // tab 内边距口径：2px 10px（2026-12-27 用户要求胶囊收窄），并预占 1px 透明描边——
  // 选中态描边出现时尺寸不跳变
  const tabBase = pick(/\.view-mode-tab\s*\{[^}]*\}/, '.view-mode-tab');
  assert.match(tabBase, /padding:\s*2px 10px/, 'tab 内边距应为收窄后的胶囊口径 2px 10px');
  assert.match(tabBase, /border:\s*1px solid transparent/, '非选中 tab 应预占透明描边（选中态出现描边时无布局跳动）');
  assert.match(tabBase, /border-radius:\s*999px/, 'tab 应为胶囊圆角');

  // 图标-文字像素级对齐（2026-12-27 用户截图反馈）：行盒高度锁成与图标一致
  const iconBlock = pick(/\.view-mode-tab \.icon\s*\{[^}]*\}/, '.view-mode-tab .icon');
  assert.match(iconBlock, /display:\s*block/, 'tab 图标应为 block（消除 inline 基线怪癖）');
  const nameLh = /(\.view-mode-tab \.mode-name)\s*\{[^}]*line-height:\s*14px/.exec(css);
  assert.ok(nameLh, 'mode-name 行盒应锁 14px（与 14px 图标同高，居中取整一致）');

  // 窄窗降级：≤920px 隐藏文字标签只留图标（方案 C 的两档 CSS）
  const mq = pick(/@media \(max-width:\s*920px\)\s*\{[\s\S]*?\n\}/, '≤920px 降级媒体查询');
  assert.match(mq, /\.view-mode-tabs \.mode-name\s*\{\s*display:\s*none;?\s*\}/,
    '窄窗必须隐藏 .mode-name 文字标签');
  assert.match(mq, /\.view-mode-tab\s*\{[^}]*padding:\s*3px 7px/,
    '窄窗下 tab 应收窄内边距');

  // 顶栏高度：2026-12-27 用户两轮收窄 38 → 34 → 32px（三处联动 + 窗口控制按钮同步）
  const toolbar = pick(/\.toolbar\s*\{[^}]*\}/, '.toolbar');
  for (const h of ['height', 'min-height', 'max-height']) {
    assert.match(toolbar, new RegExp(h + ':\\s*32px'), '.toolbar 的 ' + h + ' 应为 32px');
  }
  const winBtn = pick(/\.window-btn\s*\{[^}]*\}/, '.window-btn');
  assert.match(winBtn, /height:\s*32px/, '窗口控制按钮高度应随顶栏同步为 32px');
});

// 顶栏标题可 hover（完整路径原生提示）：2026-12-27 用户反馈 title 悬停无提示，
// 根因是 #active-document-title 挂了 data-tauri-drag-region——拖拽区元素收不到
// 鼠标事件。两层守卫：HTML 属性移除 + CSS no-drag。
test('viewmode: 标题元素可 hover（不得挂拖拽热区），完整路径 tooltip 保留', () => {
  const fs = require('fs');
  const path = require('path');
  const ROOT = require('./helpers/app-env.cjs').ROOT;
  const html = fs.readFileSync(path.join(ROOT, 'src', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles.css'), 'utf8');
  const titleTag = /<span id="active-document-title"[^>]*>/.exec(html);
  assert.ok(titleTag, '应有 #active-document-title 元素');
  assert.doesNotMatch(titleTag[0], /data-tauri-drag-region/,
    'title 元素不得挂 data-tauri-drag-region（拖拽区收不到鼠标事件，tooltip 不弹）');
  const titleBlock = /#active-document-title\s*\{[^}]*\}/.exec(css);
  assert.ok(titleBlock, '应有 #active-document-title 样式块');
  assert.match(titleBlock[0], /-webkit-app-region:\s*no-drag/, 'CSS 层应为 no-drag（可接收鼠标事件）');
  // toolbar-center 仍是拖拽热区（title 限宽后两侧留白承担窗口拖拽）
  assert.match(html, /<div class="toolbar-center" data-tauri-drag-region>/, 'toolbar-center 应保留拖拽热区');
});

// 2026-12-20 起沿用的高亮语言：当前模式「主题色淡底 + 主题色文字」。
// tab 常驻可见后无需对勾锁定语义——对勾已随下拉退役，不得残留。
test('viewmode: tab 当前模式高亮（淡底 / 主题色文字 / 过渡时长，无对勾残留）', () => {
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

  // 2026-12-28 用户选定方案 A：15% 淡强调底 + 实线强调色描边 + 强调色文字，移除 beta 角标
  const tabBaseStyle = pick(/\.view-mode-tab\s*\{[^}]*\}/, '.view-mode-tab');
  assert.doesNotMatch(tabBaseStyle, /font-weight:/, '模式按钮文字不应单独加粗，与其他按钮保持一致');
  const activeBlock = pick(/\.view-mode-tab\.active\s*\{[^}]*\}/, '.view-mode-tab.active');
  assert.match(activeBlock, /background-color:\s*var\(--accent-muted\)/, '当前模式胶囊应铺 15% 淡强调底（避免大片实心蓝）');
  assert.match(activeBlock, /border-color:\s*var\(--accent-color\)/, '预占描边应翻转为实线 accent-color（一眼锁定当前项）');
  assert.match(activeBlock, /color:\s*var\(--accent-pressed\)/, '淡底上文字应为深强调色');
  const darkActive = pick(/\[data-theme="dark"\] \.view-mode-tab\.active\s*\{[^}]*\}/, 'dark 下的 active');
  assert.match(darkActive, /color:\s*var\(--accent-hover\)/, '暗色 accent-pressed 偏暗，应改亮色 accent-hover 保对比度');
  assert.doesNotMatch(css, /\.beta-badge/, 'beta 角标已移除，不应残留对应样式');

  const hoverBlock = pick(/\.view-mode-tab:hover\s*\{[^}]*\}/, '.view-mode-tab:hover');
  assert.match(hoverBlock, /background-color:\s*var\(--bg-hover\)/, 'tab 悬停应为中性底（bg-hover），不得与选中胶囊的 accent-subtle 撞色');

  // transition 每一项都必须带时长：`transition: a, b, c 0.2s` 里只有 c 拿到 0.2s
  const tabBase = pick(/\.view-mode-tab\s*\{[^}]*\}/, '.view-mode-tab');
  const tr = /transition:\s*([^;]+);/.exec(tabBase);
  assert.ok(tr, 'tab 应有 transition');
  const items = tr[1].split(',').map((s) => s.trim()).filter(Boolean);
  assert.ok(items.length >= 2, 'transition 应至少覆盖 background-color 与 color');
  items.forEach((it) => {
    assert.match(it, /\d+m?s/, 'transition 每项都要自带时长，否则该项是 0s 瞬变：' + it);
  });

  // 下拉时代的选中对勾已随下拉退役：样式与 DOM 都不得残留
  assert.doesNotMatch(css, /\.mode-check/, '下拉退役后 .mode-check 样式不得残留');
  const html = fs.readFileSync(path.join(require('./helpers/app-env.cjs').ROOT, 'src', 'index.html'), 'utf8');
  assert.doesNotMatch(html, /mode-check/, '下拉退役后 mode-check 元素不得残留');
});

// 2026-12-26 下拉退役守卫：触发按钮/菜单/动态文字标签全部清干净，
// i18n 两个只为其服务的键一并删除，不留死代码。
test('viewmode: 下拉壳退役——btn-view-mode/mode-label/view-mode-menu 不残留，i18n 死键删除', () => {
  const fs = require('fs');
  const path = require('path');
  const ROOT = require('./helpers/app-env.cjs').ROOT;
  const html = fs.readFileSync(path.join(ROOT, 'src', 'index.html'), 'utf8');
  const js = ['misc-ui.js', 'theme.js', 'layout.js'].map((f) =>
    fs.readFileSync(path.join(ROOT, 'src', 'modules', f), 'utf8')).join('\n');
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles.css'), 'utf8');

  assert.doesNotMatch(html, /id="btn-view-mode"|view-mode-menu|mode-dropdown|lbl mode-label/,
    'HTML 不得残留下拉壳元素（set-image-*-mode-label 与格式栏 dropdown-arrow 是其他控件的合法类名，与此无关）');
  assert.ok(html.includes('id="view-mode-tabs"'), '应有常驻三 tab 容器 view-mode-tabs');
  assert.doesNotMatch(js, /btn-view-mode|view-mode-menu|mode-label|viewModeCurrentTip/,
    'JS 不得残留下拉接线/动态文字写入');
  assert.doesNotMatch(css, /#btn-view-mode|\.mode-dropdown|\.mode-check/,
    'CSS 不得残留下拉样式');
  // toolbarDropdowns 通道只剩文件/帮助两个菜单
  assert.doesNotMatch(js, /menu:\s*'view-mode-menu'/, 'misc-ui 下拉通道不应再含视图模式');
  const i18n = fs.readFileSync(path.join(ROOT, 'src', 'modules', 'i18n-data.js'), 'utf8');
  for (const dead of ['viewModeSwitch:', 'viewModeCurrentTip:']) {
    assert.ok(!i18n.includes(dead), 'i18n 死键应删除: ' + dead);
  }
});

// ── 当前模式高亮跟随（2026-12-26 tab 化后 applyViewMode 的 .active 同步）─────
test('viewmode: tab active 类跟随当前模式，宽窗文字标签不被 JS 改写', async () => {
  const { w, ed } = await makeEditor();
  try {
    const d = w.document;
    const tabRead = d.getElementById('btn-view-preview');
    const tabEdit = d.getElementById('btn-view-edit');
    const tabWys = d.getElementById('btn-view-wysiwyg');
    assert.ok(tabRead && tabEdit && tabWys, '三 tab 应齐全');
    assert.ok(tabRead.classList.contains('active'), '启动（阅读模式）阅读 tab 应高亮');
    assert.ok(!tabEdit.classList.contains('active') && !tabWys.classList.contains('active'),
      '其余 tab 不应高亮');
    await ed.addTab('doc.md', '# hello', 'C:/docs/doc.md');
    ed.setViewMode('edit');
    assert.ok(tabEdit.classList.contains('active'), '切源码后源码 tab 应高亮');
    assert.ok(!tabRead.classList.contains('active'), '阅读 tab 应让出高亮');
    // 文字标签是静态 DOM 文案（i18n 经 data-i18n 管辖），JS 不再动态写入模式名
    assert.equal(tabEdit.querySelector('.mode-name').textContent, '源码', 'tab 文字标签应保持静态');
    ed.setViewMode('preview');
    assert.ok(tabRead.classList.contains('active'), '切回阅读应恢复高亮');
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
