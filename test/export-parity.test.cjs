// 导出与阅读模式一致性（2026-10-25 用户反馈的回归守卫）
//
// 用户当轮反馈的现象分三类，根因都在「导出帧拿到的样式/内容与阅读模式不是同一份」：
//   ① 导出 PDF / HTML 里公式出现第二份纯文本（a²+b²=c² 后面跟 a2 + b2 = c2）
//      → KaTeX 的 .katex-mathml 副本平时靠 CSS clip-path 隐藏，导出帧一旦缺样式就裸露；
//   ② 导出后代码高亮全丢
//      → hljs 主题 CSS 走裸 fetch，失败即静默为空；
//   ③ 导出 HTML / 长图与阅读模式差异大
//      → HTML 用另写的 _documentExportCSS（与 styles.css 两套平行实现），长图用 html2canvas
//        自带绘制器（不支持 MathML/clip-path/color-mix）。
//
// 本文件守住四条口径：MathML 必摘、样式必从 CSSOM 直读、HTML 必带 .preview-content 根、
// PDF 必走 PrintToPdf 且打印态必须干净。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { withEditor } = require('./helpers/app-env.cjs');

const ROOT = path.resolve(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'src', 'modules', 'export.js'), 'utf8');

const sliceFn = (startMarker, endMarker) => {
  const a = SRC.indexOf(startMarker);
  const b = endMarker ? SRC.indexOf(endMarker) : SRC.length;
  assert.ok(a > 0 && b > a, `无法定位方法体：${startMarker} … ${endMarker}`);
  return SRC.slice(a, b);
};

// ---------------------------------------------------------------- MathML 副本

test('MathML 副本：导出前一律从 clone 摘掉，不依赖 CSS clip-path 隐藏', () => {
  const calls = SRC.match(/this\._stripKatexMathml\(/g) || [];
  // exportImage / exportHTML / _preparePdfClone（PDF 主路径与回退共用）
  assert.ok(calls.length >= 3,
    `_stripKatexMathml 应至少被长图、HTML、PDF 三处调用，实得 ${calls.length} 处`);
  for (const fn of ['async exportImage()', 'async exportHTML()', 'async _preparePdfClone()']) {
    const body = sliceFn(fn, fn === 'async _preparePdfClone()' ? 'getCachedImageURL(dataUri)' : undefined);
    assert.ok(body.includes('this._stripKatexMathml('), `${fn} 未摘除 .katex-mathml 副本`);
  }
});

test('MathML 副本：只动导出副本，live preview 必须原样保留（DOCX 靠它取 OMML 源）', async () => {
  await withEditor({}, async (w, ed) => {
    ed.preview.innerHTML = '<p>前</p><span class="katex"><span class="katex-mathml"><math><mi>a</mi></math></span>'
      + '<span class="katex-html">a</span></span><p>后</p>';
    const clone = ed.preview.cloneNode(true);
    ed._stripKatexMathml(clone);
    assert.strictEqual(clone.querySelectorAll('.katex-mathml').length, 0, '副本里 MathML 未被移除');
    assert.strictEqual(clone.querySelectorAll('.katex-html').length, 1, '副本里可视化层被误删');
    assert.strictEqual(ed.preview.querySelectorAll('.katex-mathml').length, 1,
      'live preview 被改动 —— export-docx.js 正是从 .katex-mathml 取 <math> 转 OMML 的，会直接毁掉 DOCX 公式');
  });
});

// ---------------------------------------------------------------- 样式采集

test('样式采集：CSSOM 直读优先于 fetch（fetch 失败会静默变空串，是高亮/MathML 事故源头）', () => {
  const fnBody = sliceFn('_exportStyleFromLink(matchFn) {', '_absolutizeCssUrls');
  assert.ok(fnBody.includes('link.sheet'), '样式采集未经 <link>.sheet 读 CSSOM');
  assert.ok(fnBody.includes('cssRules'), '样式采集未读 cssRules');
  assert.ok(!/fetch\(/.test(fnBody), '样式采集仍依赖 fetch（失败即静默为空）');

  // exportHTML / exportImage 的 katex / hljs 一律走采集器，不得再裸 fetch
  for (const fn of ['async exportHTML()', 'async exportImage()']) {
    const body = sliceFn(fn, fn === 'async exportHTML()' ? 'async exportWord' : 'async exportPDF()');
    assert.ok(body.includes('this._exportStyleFromLink('), `${fn} 未使用样式采集器`);
    assert.ok(!/fetch\('lib\/katex/.test(body), `${fn} 仍在裸 fetch katex.min.css`);
  }
});

test('样式采集：KaTeX 字体 url 绝对化 / 内联（否则导出帧字体 404，公式字形退化）', () => {
  const absBody = sliceFn('_absolutizeCssUrls(css, baseHref) {', '导出帧不需要 KaTeX');
  assert.ok(absBody.includes('new URL(u, baseHref)'), '未按样式表位置解析相对 url');
  assert.match(absBody, /data:\|blob:\|https\?:\|file:/, '未跳过已是绝对的 url（会重复改写）');

  const inlineBody = sliceFn('async _inlineCssFonts(css, baseHref) {', '_waitImagesReady');
  assert.ok(inlineBody.includes('readAsDataURL'), '字体未内联为 data URI（SVG-as-image 不能加载外部资源）');
  assert.match(inlineBody, /woff2/, '未限定字体格式（会把整个字体目录塞进导出物）');
});

// ---------------------------------------------------------------- 导出 HTML

test('导出 HTML：复用阅读模式样式（不再用平行维护的 _documentExportCSS）+ 保留作用域根', () => {
  const body = sliceFn('async exportHTML() {', 'async exportWord');
  assert.ok(!body.includes('_documentExportCSS()'),
    'exportHTML 仍用 _documentExportCSS —— 与 styles.css 是两套平行实现，必然与阅读模式漂移');
  assert.ok(body.includes('this._inlineCssFonts('), '导出 HTML 未内联 KaTeX 字体（换机器打开公式字形退化）');
  assert.match(body, /<div class="\$\{containerClass\}">/,
    '导出 HTML 丢了 .preview-content 作用域根 —— styles.css 的阅读样式几乎全是它的后代选择器');
  assert.match(body, /data-theme="\$\{theme\}"/, '导出 HTML 未带 data-theme（主题变量取不到）');
  assert.ok(body.includes("this.t('exportingHTML')"), '导出 HTML 没有 loading 文案');
  assert.ok(/finally \{[\s\S]{0,160}?this\._hideExportOverlay\(\)/.test(body),
    '导出 HTML 的遮罩未在 finally 收尾（失败/取消会留全屏遮罩）');
});

// ---------------------------------------------------------------- 导出 PDF

test('导出 PDF：主路径走 PrintToPdf，系统打印仅作老运行时的能力回退（按 UA 能力分流）', () => {
  const body = sliceFn('async exportPDF() {', 'async _preparePdfClone');
  assert.ok(body.includes('TauriApi.printToPdf('), 'exportPDF 未走 WebView2 PrintToPdf');
  assert.ok(body.includes('await dialogSave('), 'exportPDF 未先让用户选保存路径（PrintToPdf 直接落盘）');
  // 2026-10-26 三轮（用户要求）：按能力分流——检测运行时是否支持 PrintToPdf（UA Chrome
  // 主版本 >= 101）；支持时失败（如 PDF 被占用）必须报错、绝不弹系统打印（割裂体验）；
  // 不支持的极旧运行时才回退系统打印，功能不丢。
  assert.ok(body.includes('this._supportsPrintToPdf()'), 'exportPDF 未做 PrintToPdf 能力检测');
  // 2026-10-26 四轮：确认框必须在能力检测**之后**弹，且按结果选样式——支持走主路径
  // 弹 DOCX 同风格柔和琥珀（soft），不支持（将走系统打印回退）才弹红色警示块（danger）。
  const dialogPos = body.indexOf('this.showConfirmDialog(');
  const probePos = body.indexOf('this._supportsPrintToPdf()');
  assert.ok(probePos > -1 && dialogPos > probePos, '必须先完成 WebView2 能力检测再弹确认框');
  assert.ok(/'soft'\s*:\s*'danger'/.test(body), '确认框警示色调必须按能力分流（capable→soft / 回退→danger）');
  assert.ok(body.includes('pdfPrintFallbackWarn'), '系统打印回退场景缺红色警示文案（pdfPrintFallbackWarn）');
  // 2026-10-26 五轮（样式与 DOCX 弹框完全一致）：说明合并为一段 + 确认键「导出」
  assert.ok(body.includes("this.t('pdfTip1') + ' ' + this.t('pdfTip2')"),
    '说明文字应合并为一段（DOCX 同款），不得双换行分段');
  assert.ok(body.includes("this.t('exportBtn')"), '确认键文案应与 DOCX 弹框一致（exportBtn=导出）');
  const catchStart = body.indexOf('} catch (e) {');
  const elseStart = body.indexOf('} else {', catchStart);
  const finStart = body.indexOf('} finally {', catchStart);
  assert.ok(catchStart > 0 && elseStart > catchStart && finStart > elseStart, 'catch/else/finally 结构缺失');
  const capableBranch = body.slice(catchStart, elseStart);
  const fallbackBranch = body.slice(elseStart, finStart);
  assert.ok(capableBranch.includes('setStatus'), 'capable 分支失败必须 setStatus 报错');
  assert.ok(!/_exportViaSystemPrint|_buildPdfPrintFrameHtml/.test(capableBranch),
    'capable 分支不得回退系统打印（PDF 被占用等失败只准报错）');
  assert.match(fallbackBranch, /_exportViaSystemPrint\(/, '不 capable 分支缺系统打印回退');
  // 支持检测本身：UA Chrome >= 101 判支持、解析不到默认支持（宁可报错不冒进回退）
  const probe = sliceFn('_supportsPrintToPdf() {', 'async exportPDF() {');
  assert.ok(probe.includes('Chrome'), '能力检测未解析 UA 的 Chrome 主版本');
  assert.ok(probe.includes('101'), '能力检测未按 PrintToPdf 的发布版本（运行时 101.x）判界');
  assert.ok(probe.includes('return true;'), 'UA 解析失败必须默认「支持」（不冒进回退）');
});
test('导出 PDF：打印态规则必须覆盖 styles.css 自带的 @media print（否则 UI 与遮罩被印进 PDF）', () => {
  const body = sliceFn('async exportPDF() {', 'async _preparePdfClone');
  // styles.css:8121 起的老 @media print 会用 #app{display:block!important} 把应用重新显示出来
  assert.match(body, /@media print \{[\s\S]{0,400}?html\.pdf-printing #app \{ display: none !important; \}/,
    '打印媒体里没有强制隐藏 #app —— PDF 第一页会印出标签栏和整块预览（实测过）');
  // 遮罩：屏幕规则与打印规则必须同一选择器，否则特异性低的那条压不住
  assert.match(body, /html\.pdf-printing #tm-export-overlay \{ display: flex !important; \}/,
    '屏幕态未保留遮罩');
  assert.match(body, /@media print \{[\s\S]{0,500}?html\.pdf-printing #tm-export-overlay \{ display: none !important; \}/,
    '打印态遮罩未用同一选择器隐藏（只写 #id 特异性不足，遮罩会被印进 PDF）');
  assert.ok(body.includes("document.body.classList.add('pdf-printing')"), '未进入打印态');
  assert.ok(body.includes("document.body.classList.remove('pdf-printing')"), '导出后未退出打印态');
});

test('导出 PDF 行为：PrintToPdf 成功后打印态 DOM 全部清理', async () => {
  await withEditor({ invokeImpl: (cmd) => {
    if (cmd === 'plugin:dialog|save') return '/tmp/out.pdf';
    return null;
  } }, async (w, ed) => {
    let printed = null;
    ed.showConfirmDialog = async () => true;
    w.TauriApi.printToPdf = async (args) => { printed = args; };
    ed.activeTab.filePath = '/docs/note.md';
    ed.preview.innerHTML = '<p>段落</p>';

    await ed.exportPDF();

    assert.ok(printed, 'PrintToPdf 未被调用');
    assert.ok(printed.options && printed.options.path === '/tmp/out.pdf', '保存路径未透传给 PrintToPdf');
    assert.strictEqual(printed.options.pageWidth, 8.27, 'A4 页面宽度（英寸）不对');
    assert.strictEqual(printed.options.marginTop, 0.59, '页边距（1.5cm ≈ 0.59in）不对');

    assert.strictEqual(w.document.getElementById('pdf-print-root'), null, '打印态副本未移除');
    assert.strictEqual(w.document.getElementById('tm-pdf-print-style'), null, '打印态样式未移除');
    assert.strictEqual(w.document.getElementById('tm-export-expand-style'), null, '展开样式未移除');
    assert.strictEqual(w.document.getElementById('tm-export-overlay'), null, '遮罩未移除');
    assert.strictEqual(w.document.body.classList.contains('pdf-printing'), false, 'body 仍带 pdf-printing');
    assert.strictEqual(w.document.documentElement.classList.contains('pdf-printing'), false,
      'html 仍带 pdf-printing（会导致整页 UI 持续隐藏）');
  });
});

test('导出 PDF 行为：PrintToPdf 失败（如 PDF 被占用）→ 不弹系统打印、报错收尾、打印态清理', async () => {
  await withEditor({ invokeImpl: (cmd) => {
    if (cmd === 'plugin:dialog|save') return '/tmp/out.pdf';
    return null;
  } }, async (w, ed) => {
    ed.showConfirmDialog = async () => true;
    w.TauriApi.printToPdf = async () => { throw new Error('文件被占用'); };
    ed.activeTab.filePath = '/docs/note.md';
    ed.preview.innerHTML = '<p>段落</p>';
    const iframes = [];
    const origCreate = w.document.createElement.bind(w.document);
    w.document.createElement = function (tag) {
      const el = origCreate(tag);
      if (String(tag).toLowerCase() === 'iframe') iframes.push(el);
      return el;
    };
    const toasts = [];
    const origToast = ed.showToast.bind(ed);
    ed.showToast = (msg, type) => toasts.push({ msg, type });
    try {
      await ed.exportPDF();
      assert.strictEqual(iframes.length, 0, '失败时不得创建打印 iframe（系统打印回退已按用户要求移除）');
      assert.ok(!toasts.some((t) => t.type === 'success'), '失败时不得弹成功 toast');
      assert.match(String(ed.statusText && ed.statusText.textContent || ''), /失败|failed/i, '失败后状态栏应提示导出失败');
      assert.strictEqual(w.document.getElementById('pdf-print-root'), null, '失败后打印态副本未移除');
      assert.strictEqual(w.document.getElementById('tm-export-overlay'), null, '失败后遮罩未移除');
      assert.strictEqual(w.document.body.classList.contains('pdf-printing'), false, '失败后 body 仍带 pdf-printing');
    } finally {
      w.document.createElement = origCreate;
      ed.showToast = origToast;
    }
  });
});

// ---------------------------------------------------------------- 长图

test('长图：改由浏览器自己渲染（SVG foreignObject），不再用 html2canvas 的自带绘制器', () => {
  const body = sliceFn('async exportImage() {', 'async exportPDF');
  assert.ok(body.includes('XMLSerializer'), '长图未走 XMLSerializer（HTML 序列化不是 well-formed XML，SVG 会解析失败）');
  assert.ok(body.includes('foreignObject'), '长图未走 foreignObject');
  assert.ok(!body.includes('html2canvas('), '长图仍在调用 html2canvas（不支持 MathML/clip-path/color-mix，与阅读模式必然不一致）');
  assert.ok(body.includes('this._inlineCssFonts('), '长图未内联 KaTeX 字体（SVG-as-image 不能加载外部资源）');
});

test('长图：导出必须带 loading 遮罩并在 finally 收尾', () => {
  const body = sliceFn('async exportImage() {', 'async exportPDF');
  assert.ok(body.includes("this.t('generatingImg')"), '长图导出没有 loading 文案');
  assert.ok(/finally \{[\s\S]{0,240}?this\._hideExportOverlay\(\)/.test(body),
    '长图遮罩未在 finally 收尾');
});

// ---------------------------------------------------------------- 2026-10-26 三条反馈回归

test('长图：展开规则必须随 styleEl 进 SVG（SVG-as-image 是独立渲染环境，head 里的 expandStyle 序列化后不存在）', () => {
  const body = sliceFn('async exportImage() {', 'async exportPDF');
  // styleEl.textContent 组装点必须拼上 _exportExpandRules：appCSS 是完整 styles.css，
  // 自带 .code-scroll{max-height:300px;overflow-y} / pre 滚动裁切——不拼等于「度量时展开、
  // 成图时缩回」，长图里代码块重新只剩 300px + 滚动条（用户截图复现）。
  assert.match(body,
    /styleEl\.textContent = customFontCSS \+ appCSS \+ hljsCSS \+ katexCSS \+ expandCSSForSvg/,
    '长图 styleEl 未拼展开规则（成图时代码块会重新折叠 + 滚动条）');
  assert.match(body, /this\._exportExpandRules\(''\)/, '长图未生成 SVG 内展开 CSS');
});

test('导出 HTML：写盘成功后遮罩收尾弹结果弹框（成功路径+打开按钮；失败弹原因）', () => {
  // exportHTML 与 exportWord 之间夹着 docx 页面尺寸/回退等方法（各有自己的 finally），
  // 不能 lastIndexOf 整个切片——以 exportHTML 自己的 setStatus(exportedHTML) 为锚、
  // 取其后第一段 finally。
  const body = sliceFn('async exportHTML() {', 'async _fallbackWordHtmlExport');
  assert.ok(body.includes('htmlExported = true'), 'HTML 写盘成功未置成功标记');
  const anchor = body.indexOf("this.t('exportedHTML')");
  assert.ok(anchor > 0, 'HTML 导出成功态缺失');
  const fin = body.slice(anchor).match(/} finally \{[\s\S]*?\n        \}/);
  assert.ok(fin, 'exportHTML finally 块定位失败');
  const finTxt = fin[0];
  assert.match(finTxt, /this\._hideExportOverlay\(\)/, 'HTML 遮罩未在 finally 收尾');
  // issue #128：成功 toast → 结果弹框（成功显示路径 + 打开所在文件夹；失败显示原因）
  assert.match(finTxt, /if \(htmlExported\) await this\.showExportResultDialog\(true, htmlPath\)/,
    'HTML 导出成功未弹结果弹框');
  assert.match(finTxt, /else if \(htmlPath && htmlExportErr\) await this\.showExportResultDialog\(false, htmlPath, htmlExportErr\)/,
    'HTML 导出失败未弹失败原因弹框');
  // 顺序铁律：先关遮罩再弹弹框，否则弹框被遮罩盖住
  assert.ok(finTxt.indexOf('this._hideExportOverlay()') < finTxt.indexOf('showExportResultDialog'),
    '结果弹框必须在遮罩关闭之后弹（否则被盖住）');
});

test('导出 PDF：白纸语义——打印态强制亮色外观 + 字面量 #fff 底色（修「页面背景是灰的」二轮反馈）', () => {
  const body = sliceFn('async exportPDF() {', '// PDF 用的 clone 准备');
  // 打印态强制 data-theme=light：暗色主题的浅色文字印在白纸上不可读
  assert.match(body, /rootEl\.setAttribute\('data-theme', 'light'\)/, '打印态未强制亮色主题');
  assert.match(body, /rootEl\.setAttribute\('data-theme', savedTheme\)/, 'finally 未恢复原主题');
  // hljs：暗色高亮主题须换成亮色 github（浅色 token 印白纸才可见）
  assert.match(body, /github\.min\.css/, '暗色 hljs 主题未在打印态换成亮色 github');
  // 底色一律字面量 #fff：不依赖 CSS 变量解析，nord 等方案的灰紫 --preview-bg 不得再漏进来
  assert.match(body,
    /html\.pdf-printing, html\.pdf-printing body \{ background: #fff !important; \}/,
    '打印态 html/body 底色未钉死纯白（应用灰底会被 PrintToPdf 印进页面画布）');
  assert.match(body,
    /#pdf-print-root \{ background: #fff !important; \}/,
    '#pdf-print-root 未钉死纯白（内容列外区域会露应用底色）');
  assert.ok(!/var\(--preview-bg/.test(body), '打印态底色仍依赖 --preview-bg 变量（主题漂移风险）');
  // body 自带 transition: background-color .3s ease——白底规则生效后颜色是渐变过渡，
  // PrintToPdf 在类翻转后约 100ms 快照会把过渡中的灰色印进 PDF（真机 timeline 实测）。
  // 打印态必须全局禁用 transition。
  assert.match(body,
    /html\.pdf-printing, html\.pdf-printing body, html\.pdf-printing \* \{ transition: none !important; \}/,
    '打印态未禁用 transition（PrintToPdf 会快照到渐变中的灰色页面底色）');
  // 结果弹框（issue #128）：导出完成后先关遮罩再弹（与 HTML/DOCX 同口径）；
  // 主路径失败（capable 分支）记录 pdfExportErr，finally 统一弹失败原因
  assert.match(body, /if \(pdfExported\) await this\.showExportResultDialog\(true, targetPath\)/,
    'PDF 导出成功未弹结果弹框');
  assert.match(body, /else if \(pdfExportErr\) await this\.showExportResultDialog\(false, targetPath, pdfExportErr\)/,
    'PDF 主路径失败未弹失败原因弹框');
  assert.match(body, /pdfExportErr = e;/, 'PDF 主路径失败未记录失败原因');
  assert.ok(!/showToast\(msg, 'danger'\)/.test(body),
    'PDF 失败不得再走 danger toast（issue #128 改弹框）');
});

test('长图：写盘成功后遮罩收尾弹结果弹框（成功路径+打开按钮；失败弹原因）', () => {
  const body = sliceFn('async exportImage() {', 'async exportPDF');
  assert.ok(body.includes('imgExported = true'), '长图写盘成功未置成功标记');
  const fin = body.slice(body.lastIndexOf('} finally {'));
  assert.match(fin, /this\._hideExportOverlay\(\)/, '长图遮罩未在 finally 收尾');
  // issue #128：成功 toast → 结果弹框（成功显示路径 + 打开所在文件夹；失败显示原因）
  assert.match(fin, /if \(imgExported\) await this\.showExportResultDialog\(true, result\)/,
    '长图导出成功未弹结果弹框');
  assert.match(fin, /else if \(imgExportErr\) await this\.showExportResultDialog\(false, result, imgExportErr\)/,
    '长图导出失败未弹失败原因弹框');
  assert.ok(fin.indexOf('this._hideExportOverlay()') < fin.indexOf('showExportResultDialog'),
    '结果弹框必须在遮罩关闭之后弹（否则被盖住）');
});

test('导出结果弹框接线（issue #128）：DOCX/另存为出口 + 打开回调 + 三语键 + DOM 结构', () => {
  const fs = require('fs');
  const path = require('path');
  const ROOT = require('./helpers/app-env.cjs').ROOT;
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

  const exportJs = read('src/modules/export.js');
  // DOCX 出口：成功弹框 + 失败原因弹框（用户在保存框取消 → exportPath 为空 → 不弹）
  const word = exportJs.slice(exportJs.indexOf('async exportWord() {'), exportJs.indexOf('async exportImage() {'));
  assert.match(word, /if \(exported\) \{\s*await this\.showExportResultDialog\(true, exportPath\);/,
    'DOCX 导出成功未弹结果弹框');
  assert.match(word, /else if \(exportPath && exportErr\) \{\s*await this\.showExportResultDialog\(false, exportPath, exportErr\);/,
    'DOCX 导出失败未弹失败原因弹框（保存框取消不弹）');
  assert.match(word, /exportErr = error;/, 'DOCX 外层 catch 未记录失败原因');
  assert.match(word, /exportErr = docxErr;/, 'DOCX 主路径失败未记录原因（回退再失败时弹框要有原因）');

  // 另存为出口（files.js）：成功/失败均弹框
  const filesJs = read('src/modules/files.js');
  assert.match(filesJs, /await this\.showExportResultDialog\(true, path\);/,
    '另存为成功未弹结果弹框');
  assert.match(filesJs, /if \(path \|\| picked\) await this\.showExportResultDialog\(false, path, error\);/,
    '另存为失败未弹失败原因弹框（取消保存框不弹）');
  // 打开回调：存在性检查 + openContainingFolder
  assert.match(filesJs, /async _revealExportedFile\(path\) \{[\s\S]*?TauriApi\.fileMeta[\s\S]*?exportFileMoved[\s\S]*?openContainingFolder\(path, false\)/,
    '_revealExportedFile 必须先查存在性再 openContainingFolder');

  // misc-ui 包装：仅桌面端注入 onOpenFolder（浏览器调试隐藏打开按钮）
  const miscUi = read('src/modules/misc-ui.js');
  assert.match(miscUi, /canReveal \? \(p\) => this\._revealExportedFile\(p\) : null/,
    '包装层必须按 Tauri 可用性分流 onOpenFolder');

  // dialogs：弹框函数注册进 Dialogs 导出
  const dialogsJs = read('src/modules/dialogs.js');
  assert.match(dialogsJs, /\{ showSaveDialog, showConfirmDialog, showCloseDialog, showExportResultDialog \}/,
    'showExportResultDialog 必须注册进 Dialogs 导出');

  // DOM 结构：成功路径节点 + 失败原因节点 + 三按钮 + resize handle（拖缩放自动接入）
  // 注意 DOM 顺序：footer 里 cancel 在 open 之前（与 confirm-dialog 同排布）
  const html = read('src/index.html');
  assert.match(html, /id="export-result-dialog"[\s\S]*?id="export-result-title"[\s\S]*?id="export-result-path"[\s\S]*?id="export-result-reason"[\s\S]*?id="export-result-cancel"[\s\S]*?id="export-result-open"[\s\S]*?dialog-resize-handle/,
    'index.html 缺导出结果弹框结构');

  // i18n 三语：新增键齐全（openContainingFolder/cancel 复用现有键）
  const i18n = read('src/modules/i18n-data.js');
  for (const key of ['exportFileMoved', 'exportFailedNoReason']) {
    const n = i18n.split(key + ':').length - 1;
    assert.ok(n >= 3, `i18n 键 ${key} 应三语齐全（当前 ${n} 处）`);
  }
});
