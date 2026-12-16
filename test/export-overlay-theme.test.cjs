// 导出 loading 遮罩：按软件当前明暗主题显示「不透明」的对应底色。
//
// 背景：原实现两套遮罩都写死 background:rgba(0,0,0,0.3x)（半透明黑）+ 白色文字/转圈，
// 亮色主题下是一层突兀的黑纱，暗色主题下也不是主题色。
// 难点：_enterLightExport() 会把 html 的 data-theme 临时切到 light（导出物一律亮色），
// 遮罩若只继承 html 变量，暗色主题导出时会中途闪成亮色、退出时再闪回去。
// 解法是把「软件当前主题」固化到遮罩自身的 data-theme / data-color-scheme 上。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { withEditor } = require('./helpers/app-env.cjs');

const ROOT = path.join(__dirname, '..');
const EXPORT_SRC = fs.readFileSync(path.join(ROOT, 'src', 'modules', 'export.js'), 'utf8');

const sliceFn = (startMarker, endMarker) => {
  const a = EXPORT_SRC.indexOf(startMarker);
  const b = EXPORT_SRC.indexOf(endMarker, a + 1);
  assert.ok(a > 0 && b > a, `无法定位方法体：${startMarker} … ${endMarker}`);
  return EXPORT_SRC.slice(a, b);
};

const opts = () => ({ invokeImpl: () => null });
const styleAttr = (ov) => ov.getAttribute('style') || '';

// ---------------------------------------------------------------- 行为：长图 / HTML / PDF 共用遮罩

test('亮色主题：遮罩为不透明主题底色，文字/转圈改用主题变量', async () => {
  await withEditor(opts(), async (w, ed) => {
    const root = w.document.documentElement;
    root.setAttribute('data-theme', 'light');
    root.setAttribute('data-color-scheme', 'forest');

    const ov = ed._showExportOverlay('导出中');

    assert.strictEqual(ov.getAttribute('data-theme'), 'light', '亮色主题应固化 light');
    assert.strictEqual(ov.getAttribute('data-color-scheme'), 'forest', '配色方案应一并固化');
    assert.match(styleAttr(ov), /background:\s*var\(--bg-primary\)/, '底色应取主题变量（实色）');
    assert.ok(!/rgba\(0,\s*0,\s*0/.test(styleAttr(ov)), '不得再残留半透明黑底');

    const css = w.document.getElementById('tm-export-overlay-style').textContent;
    assert.match(css, /\.tm-export-text\{color:var\(--text-primary\)/, '文字应取主题前景色');
    assert.match(css, /border-top-color:var\(--accent-color\)/, '转圈高亮应取主题强调色');
    assert.match(css, /border:3px solid var\(--border-color\)/, '转圈轨道应取主题边框色');
    assert.ok(!css.includes('#fff'), '前景不得写死白色，否则亮色底上看不见');

    ed._hideExportOverlay();
  });
});

test('暗色主题：遮罩固化 dark，导出上下文把 html 切亮后不跟着变', async () => {
  await withEditor(opts(), async (w, ed) => {
    const root = w.document.documentElement;
    root.setAttribute('data-theme', 'dark');
    root.setAttribute('data-color-scheme', 'nord');
    root.style.colorScheme = 'dark';

    const ov = ed._showExportOverlay('导出中');
    assert.strictEqual(ov.getAttribute('data-theme'), 'dark');
    assert.strictEqual(ov.getAttribute('data-color-scheme'), 'nord');
    assert.match(styleAttr(ov), /background:\s*var\(--bg-primary\)/);

    // 模拟 _enterLightExport()：导出物要亮色，html 被临时切成 light。
    // 遮罩属于 UI，必须保持用户当前的暗色，不能中途闪白。
    root.setAttribute('data-theme', 'light');
    assert.strictEqual(root.getAttribute('data-theme'), 'light', 'html 应已被切亮');
    assert.strictEqual(ov.getAttribute('data-theme'), 'dark', '遮罩主题必须固化，不随 html 漂移');

    ed._hideExportOverlay();
  });
});

test('并发导出：已有亮色上下文快照时，新遮罩仍按用户真实主题着色', async () => {
  await withEditor(opts(), async (w, ed) => {
    // A 导出已把 html 切亮并留下快照；B 此刻才建遮罩，不能读 html 的 light。
    w.document.documentElement.setAttribute('data-theme', 'light');
    ed._lightExportSnapshot = { theme: 'dark', colorScheme: 'dark', hljsHref: null };

    const ov = ed._showExportOverlay('导出中');
    assert.strictEqual(ov.getAttribute('data-theme'), 'dark', '应优先取快照里的真实主题');

    ed._hideExportOverlay();
    ed._lightExportSnapshot = null;
  });
});

test('未写 data-theme 时按 isDark 兜底，配色方案缺省 default', async () => {
  await withEditor(opts(), async (w, ed) => {
    const root = w.document.documentElement;
    root.removeAttribute('data-theme');
    root.removeAttribute('data-color-scheme');
    ed.isDark = true;

    const ov = ed._showExportOverlay('导出中');
    assert.strictEqual(ov.getAttribute('data-theme'), 'dark');
    assert.strictEqual(ov.getAttribute('data-color-scheme'), 'default');

    ed._hideExportOverlay();
  });
});

// ---------------------------------------------------------------- DOCX 遮罩（静态接线）

test('DOCX 遮罩同口径：走共用 _showExportOverlay/_hideExportOverlay（手写第二套已删，2026-12-16）', () => {
  const word = sliceFn('async exportWord() {', 'async _fallbackWordHtmlExport');
  assert.ok(word.includes("this._showExportOverlay(this.t('preparingWordExport'))"),
    'DOCX 应调用共用遮罩 _showExportOverlay');
  assert.ok(word.includes('this._hideExportOverlay()'), 'DOCX 收尾应走共用 _hideExportOverlay');
  assert.ok(!word.includes('pdf-loading-style'), 'DOCX 不得再新建手写遮罩样式 #pdf-loading-style');
  assert.ok(!word.includes('z-index:9999'), 'DOCX 不得残留手写遮罩的旧 z-index');
});

// ---------------------------------------------------------------- 顶栏保留（2026-12-16 用户反馈）

test('导出遮罩挂/摘 body.tm-export-active，顶栏 z-index 抬升规则随共用样式注入', async () => {
  await withEditor(opts(), async (w, ed) => {
    assert.ok(!w.document.body.classList.contains('tm-export-active'), '初始无挂类');
    ed._showExportOverlay('导出中');
    assert.ok(w.document.body.classList.contains('tm-export-active'), 'show 应挂 tm-export-active');
    const css = w.document.getElementById('tm-export-overlay-style').textContent;
    assert.match(css, /body\.tm-export-active header\.header\{position:relative;z-index:10002;\}/,
      '共用样式应含顶栏抬升规则（10002 > 遮罩 10001）');

    ed._hideExportOverlay();
    assert.ok(!w.document.body.classList.contains('tm-export-active'), 'hide 应摘 tm-export-active');
  });
});

test('PDF 打印态：屏幕规则保留 header，@media print 仍整体隐藏（顶栏不进 PDF）', () => {
  // 屏幕态：#app 只藏 header 以外的部分 —— 最小化/最大化/关闭在导出 loading 期间可用
  const screenShow = EXPORT_SRC.indexOf('html.pdf-printing #app { display: block !important; }');
  const screenHideBody = EXPORT_SRC.indexOf('html.pdf-printing #app > *:not(header) { display: none !important; }');
  assert.ok(screenShow > -1, 'PDF 打印态屏幕规则应保留 #app（否则 header 一起没了）');
  assert.ok(screenHideBody > screenShow, '#app 子元素隐藏规则应跟在 #app 显示规则之后');
  // 打印态：同选择器后声明压过屏幕规则，#app 整体隐藏 → header 不印进 PDF
  const printHide = EXPORT_SRC.indexOf('html.pdf-printing #app { display: none !important; }');
  assert.ok(printHide > screenShow, '@media print 的 #app{display:none} 必须后声明压过屏幕规则');
});

test('exportWord 行为：导出中走共用遮罩（tm-export-active 挂上、无 pdf-loading-style），结束摘净', async () => {
  await withEditor({ invokeImpl: (cmd, args) => {
    if (cmd === 'plugin:dialog|save') return '/tmp/out.docx';
    if (cmd === 'write_binary_file') return undefined;
    return null;
  } }, async (w, ed) => {
    w.htmlDocx = {
      asBlob: () => ({ arrayBuffer: async () => new w.Uint8Array([0x50, 0x4b, 0x03, 0x04]).buffer }),
    };
    ed._confirmDocxExport = async () => true;
    let mid = null;
    ed._buildDocxBuffer = async () => {
      // 导出进行中采样：共用遮罩在、body 类挂上、旧手写样式不存在
      mid = {
        overlay: !!w.document.getElementById('tm-export-overlay'),
        active: w.document.body.classList.contains('tm-export-active'),
        legacyStyle: !!w.document.getElementById('pdf-loading-style'),
      };
      throw new Error('force fallback to html-docx');
    };
    ed.activeTab.filePath = '/docs/note.md';
    ed.activeTab.name = 'NOTE.md';
    w.editor.preview.innerHTML = '<p>正文</p>';

    await ed.exportWord();

    assert.ok(mid, 'exportWord 未到达构建阶段');
    assert.ok(mid.overlay, '导出中共用遮罩应在场');
    assert.ok(mid.active, '导出中 body 应挂 tm-export-active');
    assert.ok(!mid.legacyStyle, '导出中不得出现旧手写遮罩样式 #pdf-loading-style');
    assert.strictEqual(w.document.getElementById('tm-export-overlay'), null, '结束后共用遮罩应移除');
    assert.ok(!w.document.body.classList.contains('tm-export-active'), '结束后 body 类应摘净');
    delete w.htmlDocx;
  });
});

// ---------------------------------------------------------------- 静态防回退

test('静态契约：两套遮罩都不得回退到半透明黑底或写死白色前景', () => {
  assert.ok(!/background:rgba\(0,0,0,0\.3\d\)/.test(EXPORT_SRC), '不得再有半透明黑底');
  assert.ok(!EXPORT_SRC.includes('border-top-color:#fff'), '转圈不得写死白色');
  assert.ok(!EXPORT_SRC.includes('pdf-loading-style'), '手写 DOCX 遮罩（pdf-loading-style）已并入共用实现，不得复活');
  assert.ok(!EXPORT_SRC.includes('.tm-export-text{color:#fff'), '共用遮罩文字不得写死白色');
  assert.ok(EXPORT_SRC.includes('_applyExportOverlayTheme(overlay)'), '主题固化入口必须存在');
  const helper = sliceFn('_applyExportOverlayTheme(overlay) {', '_showExportOverlay(text) {');
  assert.ok(helper.includes('_lightExportSnapshot') && helper.includes('data-color-scheme'),
    '主题固化必须覆盖并发快照与配色方案');
});
