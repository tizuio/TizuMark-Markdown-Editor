// exportPDF 字体链回归测试
//
// 背景：打印帧只取 preview 的 innerHTML，容器上的行内 font-family 不会带过去，
// 打印 CSS 里若不显式指定字体，中文会由系统回退到 Noto Sans SC 等 CFF 轮廓字体，
// Skia 转 PDF 时退化成 Type3（位图化）字体 —— 体积暴涨且文字不可选中/搜索。
//
// 约定（本测试守护的行为）：
//   1. 打印帧 .preview-content 的字体链 = 用户预览字体 + TrueType 中文字体尾链 + sans-serif；
//   2. 用户设置/自定义字体必须排在链首，不能被硬编码整链顶掉；
//   3. 尾链只含 TrueType 中文字体，禁止 Noto / Source Han / PingFang SC；
//   4. 正文字体不得污染代码字体（pre/code 仍走 --font-code-preview）；
//   5. 代码块字体必须显式重注入两条打印路径（2026-12-15）：打印态只搬 innerHTML，
//      预览容器行内 --font-code-preview 丢失 → 代码块回退 --font-mono 默认链，
//      用户设置的代码字体在 PDF 里失效（主路径 printStyle + 回退帧 printCSS）。

const { withEditor } = require('./helpers/app-env.cjs');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// 捕获 exportPDF 创建的打印 iframe（打印 HTML 通过 srcdoc 承载）
function capturePdfIframe(w) {
  const captured = [];
  const origCreateElement = w.document.createElement.bind(w.document);
  w.document.createElement = function (tag) {
    const el = origCreateElement(tag);
    if (String(tag).toLowerCase() === 'iframe') captured.push(el);
    return el;
  };
  return {
    captured,
    restore() { w.document.createElement = origCreateElement; },
  };
}

// 取出打印 HTML 中命中某选择器的所有规则体（同名规则可能有多条，appCSS 与 printCSS 各一条）
function ruleBodies(doc, selectorRe) {
  const bodies = [];
  const re = new RegExp(selectorRe.source + '\\s*\\{([^}]*)\\}', 'g');
  let m;
  while ((m = re.exec(doc)) !== null) bodies.push(m[1]);
  return bodies;
}

// 取规则体里 font-family 的声明值（去掉 !important）
function fontFamilyValue(body) {
  const m = /font-family:\s*([^;]+?)\s*!important/.exec(body) || /font-family:\s*([^;]+)/.exec(body);
  return m ? m[1].trim() : '';
}

// 2026-10-25：exportPDF 主路径改为 WebView2 PrintToPdf（直接落盘）。字体链是本文件守护的
// **回退打印帧**（`_buildPdfPrintFrameHtml`）契约，故把导出逼上回退：printToPdf 抛错。
function forceFallbackPath(w, ed) {
  ed.showConfirmDialog = async () => true;
  w.TauriApi.printToPdf = async () => { throw new Error('模拟旧版 WebView2：无 ICoreWebView2_7::PrintToPdf'); };
}

async function runExportPdf(w, ed) {
  forceFallbackPath(w, ed);
  ed.activeTab.name = 'NOTE.md';
  await ed.exportPDF().catch(() => {});
}

test('exportPDF: 未设置预览字体时字体链钉 TrueType 中文尾链（无 Noto/SourceHan/PingFang）', async () => {
  await withEditor({}, async (w, ed) => {
    const stack = ed._exportPdfFontStack();
    const yaheiIdx = stack.indexOf('"Microsoft YaHei"');
    const sansIdx = stack.indexOf('sans-serif');
    assert.ok(yaheiIdx !== -1, '字体链应含 "Microsoft YaHei"');
    assert.ok(sansIdx !== -1 && yaheiIdx < sansIdx, '"Microsoft YaHei" 必须排在 sans-serif 之前');
    assert.ok(!/Noto|Source Han|PingFang SC/.test(stack), '字体链不应含 Noto / Source Han / PingFang SC');
  });
});

test('exportPDF: 用户设置的预览字体排在字体链首位（不被硬编码整链顶掉）', async () => {
  await withEditor({}, async (w, ed) => {
    ed.settings.previewFont = 'IBM Plex Serif';
    const stack = ed._exportPdfFontStack();
    assert.ok(
      stack.startsWith('"IBM Plex Serif", '),
      `字体链应以用户预览字体开头，实际：${stack}`,
    );
    assert.ok(/"Microsoft YaHei"/.test(stack), '用户字体之后仍应保留中文尾链兜底');
  });
});

test('exportPDF: 自定义字体链首生效且 printRoot 内联样式不引入 font-family（防污染代码字体）', async () => {
  await withEditor({ invokeImpl: (cmd) => (cmd === 'plugin:dialog|save' ? '/tmp/out.pdf' : null) }, async (w, ed) => {
    ed.settings.customFonts = [{ id: 'abc', name: 'MyFont', fileName: 'my.ttf', hash: 'h' }];
    ed.settings.previewFont = 'abc';
    // 复用已存在的 #custom-fonts-style（registerCustomFonts 初始化时可能已建同 id 元素，
    // getElementById 只返回第一个，新建的会被"遮挡"导致读到空内容）
    let style = w.document.getElementById('custom-fonts-style');
    if (!style) {
      style = w.document.createElement('style');
      style.id = 'custom-fonts-style';
      w.document.head.appendChild(style);
    }
    style.textContent = "@font-face{font-family:'tizumark-custom-abc';src:url(data:font/ttf;base64,AAA) format('truetype');font-display:swap;}";
    assert.ok(style.textContent.length > 0, '@font-face 样式应写入 #custom-fonts-style');
    ed.activeTab.name = 'NOTE.md';
    assert.ok(
      ed._exportPdfFontStack().startsWith("'tizumark-custom-abc'"),
      '自定义字体应作为链首',
    );
    // 主路径在同一文档打印（#custom-fonts-style 天然生效），但打印容器不得带内联
    // font-family——否则用户正文字体会盖过 pre/code 的 --font-code-preview。
    let printed = false, rootCssText = null;
    w.TauriApi.printToPdf = async () => {
      printed = true;
      const root = w.document.getElementById('pdf-print-root');
      rootCssText = root ? root.style.cssText : null;
    };
    ed.showConfirmDialog = async () => true;
    ed.activeTab.filePath = '/docs/note.md';
    ed.preview.innerHTML = '<p>正文</p>';
    try {
      await ed.exportPDF();
      assert.ok(printed, 'PrintToPdf 未被调用');
      assert.ok(rootCssText !== null, '打印态容器缺失');
      assert.ok(!/font-family/i.test(rootCssText || ''), '打印容器内联样式不得含 font-family（会污染代码字体）');
    } finally {
      style.remove();
    }
  });
});

test('exportPDF: mermaid 重渲染字体链 = 用户字体 + 中文尾链', async () => {
  await withEditor({ invokeImpl: (cmd) => (cmd === 'plugin:dialog|save' ? '/tmp/out.pdf' : null) }, async (w, ed) => {
    ed.settings.previewFont = 'IBM Plex Serif';
    let capturedFontFamily = null;
    // 取第一次 initialize（导出路径的重绘初始化）：导出结束 finally 会把 mermaid 预览
    // 配置还原一次（strict/预览字体），若取最后一次会被还原调用覆盖、断言失真。
    w.mermaid = {
      initialize: (opts) => { capturedFontFamily = capturedFontFamily || opts.fontFamily; },
      render: async () => ({ svg: '<svg viewBox="0 0 10 10"></svg>' }),
    };
    try {
      w.editor.preview.innerHTML = '<div class="mermaid-container" data-code="graph TD; A-->B"></div>';
      ed.activeTab.name = 'NOTE.md';
      await runExportPdf(w, ed);
      assert.ok(capturedFontFamily, 'exportPDF 重渲染 mermaid 时应调用 mermaid.initialize');
      assert.ok(capturedFontFamily.startsWith('"IBM Plex Serif"'), 'mermaid 字体链应以用户预览字体开头');
      assert.ok(capturedFontFamily.includes('"Microsoft YaHei"'), 'mermaid 字体链应含中文尾链');
      assert.ok(!/Noto|Source Han/.test(capturedFontFamily), 'mermaid 字体链不应含 Noto / Source Han');
    } finally {
      delete w.mermaid;
    }
  });
});

test('exportPDF: 正文字体不污染代码字体（pre/code 仍走 --font-code-preview）', async () => {
  // 代码字体护栏：直接对 styles.css 源文件断言这两条规则仍在（主路径正文渲染在当前
  // 文档里，styles.css 就是唯一真源）
  const css = fs.readFileSync(path.join(__dirname, '../src/styles.css'), 'utf8');
  assert.ok(
    /\.preview-content code\s*\{[^}]*var\(--font-code-preview\)/.test(css),
    'styles.css 应仍含 .preview-content code { ... var(--font-code-preview) ... }',
  );
  assert.ok(
    /\.preview-content pre code[\s\S]*?var\(--font-code-preview\)[^;]*!important/.test(css),
    'styles.css 应仍含 .preview-content pre code { ... var(--font-code-preview) ... !important ... }',
  );
});

test('exportPDF: 代码字体链口径与预览一致（未设置→var(--font-mono)；系统字体/自定义字体链首）', async () => {
  await withEditor({}, async (w, ed) => {
    // 未设置：回退 var(--font-mono)（与 applyCustomFonts 的预览注入口径一致）
    ed.settings.codeFont = '';
    assert.strictEqual(
      ed._exportPdfCodeFontStack(), 'var(--font-mono)',
      '未设置代码字体时应回退 var(--font-mono)',
    );
    // 系统字体：加引号链首
    ed.settings.codeFont = 'Consolas';
    assert.strictEqual(
      ed._exportPdfCodeFontStack(), '"Consolas"',
      '系统代码字体应加引号输出',
    );
    // 自定义字体：tizumark-custom-{id} 链首
    ed.settings.customFonts = [{ id: 'code1', name: 'MyCode', fileName: 'c.ttf', hash: 'h' }];
    ed.settings.codeFont = 'code1';
    assert.strictEqual(
      ed._exportPdfCodeFontStack(), "'tizumark-custom-code1'",
      '自定义代码字体应输出 tizumark-custom-{id}',
    );
  });
});

test('exportPDF: 主路径 printStyle 重注入 --font-code-preview（用户代码字体不被默认链顶掉）', async () => {
  await withEditor({ invokeImpl: (cmd) => (cmd === 'plugin:dialog|save' ? '/tmp/out.pdf' : null) }, async (w, ed) => {
    ed.settings.codeFont = 'Consolas';
    let printed = false, printStyleText = null;
    w.TauriApi.printToPdf = async () => {
      printed = true;
      const style = w.document.getElementById('tm-pdf-print-style');
      printStyleText = style ? style.textContent : null;
    };
    ed.showConfirmDialog = async () => true;
    ed.activeTab.name = 'NOTE.md';
    ed.activeTab.filePath = '/docs/note.md';
    ed.preview.innerHTML = '<pre><code>const a = 1;</code></pre>';
    await ed.exportPDF();
    assert.ok(printed, 'PrintToPdf 未被调用');
    assert.ok(printStyleText !== null, '打印样式缺失');
    assert.ok(
      /#pdf-print-root\s*\{[^}]*--font-code-preview:\s*"Consolas";?[^}]*\}/.test(printStyleText),
      `printStyle 应含 #pdf-print-root { --font-code-preview: "Consolas" }，实际：${printStyleText}`,
    );
  });
});

test('exportPDF: 回退打印帧 printCSS 重注入 --font-code-preview', async () => {
  await withEditor({ invokeImpl: (cmd) => (cmd === 'plugin:dialog|save' ? '/tmp/out.pdf' : null) }, async (w, ed) => {
    ed.settings.codeFont = 'Consolas';
    // jsdom 的 UA 走「按支持处理」分支，须显式打掉能力检测才能进系统打印回退
    ed._supportsPrintToPdf = () => false;
    const { captured, restore } = capturePdfIframe(w);
    try {
      await runExportPdf(w, ed);
      assert.ok(captured.length > 0, '回退路径未创建打印 iframe');
      const doc = captured[0].srcdoc || '';
      assert.ok(doc.length > 0, '打印帧 srcdoc 为空');
      assert.ok(
        /\.preview-content\s*\{[^}]*--font-code-preview:\s*"Consolas";?[^}]*\}/.test(doc),
        '回退帧 printCSS 应含 .preview-content { --font-code-preview: "Consolas" }',
      );
    } finally {
      restore();
    }
  });
});

// 回归 #136：PDF/PNG 等导出容器必须把用户字体栈下发到 --font-preview（CSS 变量），
// 而不是给容器挂 inline font-family（后者会盖过 pre/code 的 --font-code-preview，
// 见 export-pdf-font.test.cjs:122 的护栏）。styles.css 中正文规则普遍引用 var(--font-preview)，
// 旧实现导出容器丢失该变量 → 自定义字体回退到默认系统栈。
test('export #136: 用户字体经 --font-preview 贯通预览与 PDF/PNG/HTML 导出容器', async () => {
  const exportJs = fs.readFileSync(path.join(__dirname, '../src/modules/export.js'), 'utf8');
  const fontJs = fs.readFileSync(path.join(__dirname, '../src/modules/font.js'), 'utf8');
  const enter = (marker, end) => {
    const a = exportJs.indexOf(marker);
    const b = end ? exportJs.indexOf(end, a) : exportJs.length;
    assert.ok(a > 0 && b > a, `定位失败：${marker}`);
    return exportJs.slice(a, b);
  };
  const html = enter('async exportHTML() {', 'async exportWord');
  const png = enter('async exportImage() {', 'async exportPDF()');
  const pdf = enter('async exportPDF() {', 'async _preparePdfClone');
  const pdfFrame = enter('async _buildPdfPrintFrameHtml', 'async _exportViaSystemPrint');
  const stack = '${this._exportPdfFontStack()}';
  for (const [name, body] of [['HTML', html], ['PNG', png], ['PDF 主路径', pdf], ['PDF 回退帧', pdfFrame]]) {
    assert.ok(body.includes(`--font-preview: ${stack}`), `${name} 导出未注入 --font-preview 用户字体栈`);
  }
  assert.ok(/applyCustomFonts\(\)[\s\S]{0,400}--font-preview/.test(fontJs),
    'applyCustomFonts 应同步 --font-preview，保证预览与导出字体口径一致');
  assert.ok(png.includes('document.fonts.ready'), 'PNG 序列化前应等待自定义字体加载完成');
});

test('export #136: applyCustomFonts 同步 --font-preview 到根变量', async () => {
  const { withEditor } = require('./helpers/app-env.cjs');
  await withEditor({}, (w, ed) => {
    ed.settings.customFonts = [{ id: 'abc', name: 'MyFont', fileName: 'my.ttf', hash: 'h' }];
    ed.settings.previewFont = 'abc';
    ed.applyCustomFonts();
    assert.strictEqual(w.document.documentElement.style.getPropertyValue('--font-preview'), "'tizumark-custom-abc'");
    ed.settings.previewFont = '';
    ed.applyCustomFonts();
    assert.strictEqual(w.document.documentElement.style.getPropertyValue('--font-preview'), '', '未设置预览字体应恢复 CSS 默认栈');
  });
});
