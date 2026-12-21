// 大文档滑动窗口下，[TOC] / 文内 #锚点 / 跨文档 .md#锚点 跳转回归测试（issue #124）：
// 目标标题尚未挂载到预览 DOM 时，不能静默 return；应像侧栏大纲一样把 _previewFocusLine
// 设到目标标题所在源码行并重渲染预览窗口，重渲染后再闪显目标标题。
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildEnv, cleanup, delay, waitForEditor } = require('./helpers/app-env.cjs');
const { loadUnifiedRenderer } = require('./helpers/load-bundle.cjs');

const TARGET_LINE = 5050;
const TARGET_ID = 'target-section';
const TOC_HTML = `<div class="toc"><ul class="toc-list"><li><a href="#${TARGET_ID}">Target Section</a></li></ul></div>`;

function largeDoc({ withToc = false, inlineLink = false } = {}) {
  const lines = [];
  if (withToc) lines.push('[TOC]', '');
  if (inlineLink) lines.push(`[Go to target](#${TARGET_ID})`, '');
  while (lines.length < TARGET_LINE) lines.push(`plain line ${lines.length}`);
  lines.push('# Target Section', 'target body');
  return lines.join('\n');
}

function setupScrollStubs(w, ed) {
  w.Element.prototype.scrollIntoView = () => {};
  ed.preview.scrollTo = (opts) => {
    if (opts && typeof opts.top === 'number') ed.preview.scrollTop = opts.top;
  };
}

function makeInvoke(extra) {
  return (cmd, args) => {
    if (cmd === 'get_cli_args') return [];
    if (cmd === 'generate_toc') return TOC_HTML;
    if (extra) return extra(cmd, args);
    return undefined;
  };
}

async function waitUntil(fn, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return;
    await delay(20);
  }
}

test('大文档：[TOC] 指向未挂载标题时重渲染窗口并定位闪显', async () => {
  const { w } = await buildEnv({ invokeImpl: makeInvoke() });
  const ed = await waitForEditor(w);
  loadUnifiedRenderer(w);
  setupScrollStubs(w, ed);
  try {
    ed.viewMode = 'preview';
    ed.cm.setValue(largeDoc({ withToc: true }));
    await ed.updatePreview();
    const link = ed.preview.querySelector('.toc a[href="#target-section"]');
    assert.ok(link, '[TOC] 链接应已渲染');
    assert.equal(ed.preview.querySelector('#target-section'), null, '初始窗口不应包含远端标题');

    await ed.handlePreviewLinkClick(link);

    assert.equal(ed._previewFocusLine, TARGET_LINE, '预览焦点行应设为目标标题所在源码行');
    assert.ok(ed.previewWindow && ed.previewWindow.start <= TARGET_LINE && ed.previewWindow.end > TARGET_LINE,
      '重渲染窗口应覆盖目标标题行');
    const target = ed.preview.querySelector('#target-section');
    assert.ok(target, '重渲染后目标标题应挂载到预览 DOM');
    assert.ok(target.classList.contains('footnote-flash'), '目标标题应闪显');
    await delay(250);
    assert.ok(ed.previewWindow && ed.previewWindow.start <= TARGET_LINE && ed.previewWindow.end > TARGET_LINE,
      '等待异步滚动同步稳定后窗口仍应覆盖目标标题');
    assert.equal(ed._previewFocusLine, TARGET_LINE, '等待稳定后焦点行不应被拉回旧位置');
    assert.ok(ed.preview.querySelector('#target-section'), '等待稳定后目标标题仍应挂载');
  } finally {
    cleanup(w);
  }
});

test('大文档：文内 #锚点指向未挂载标题时重渲染窗口并定位闪显', async () => {
  const { w } = await buildEnv({ invokeImpl: makeInvoke() });
  const ed = await waitForEditor(w);
  loadUnifiedRenderer(w);
  setupScrollStubs(w, ed);
  try {
    ed.viewMode = 'preview';
    ed.cm.setValue(largeDoc({ inlineLink: true }));
    await ed.updatePreview();
    const link = ed.preview.querySelector('a[href="#target-section"]');
    assert.ok(link, '文内 #锚点链接应已渲染');
    assert.equal(ed.preview.querySelector('#target-section'), null, '初始窗口不应包含远端标题');

    await ed.handlePreviewLinkClick(link);

    assert.equal(ed._previewFocusLine, TARGET_LINE, '预览焦点行应设为目标标题所在源码行');
    const target = ed.preview.querySelector('#target-section');
    assert.ok(target, '重渲染后目标标题应挂载到预览 DOM');
    assert.ok(target.classList.contains('footnote-flash'), '目标标题应闪显');
  } finally {
    cleanup(w);
  }
});

test('大文档：跨文档 xxx.md#锚点定位到未挂载标题', async () => {
  const targetDoc = largeDoc();
  const { w } = await buildEnv({
    invokeImpl: makeInvoke((cmd, args) => {
      if (cmd === 'read_bundled_file') throw new Error('not bundled');
      if (cmd === 'read_file' && args && String(args.path).endsWith('other.md')) return targetDoc;
      return undefined;
    }),
  });
  const ed = await waitForEditor(w);
  loadUnifiedRenderer(w);
  setupScrollStubs(w, ed);
  try {
    ed.viewMode = 'preview';
    ed.activeTab.filePath = 'D:/docs/a.md';
    ed.cm.setValue('[Other](other.md#target-section)');
    await ed.updatePreview();
    const link = ed.preview.querySelector('a[href="other.md#target-section"]');
    assert.ok(link, '跨文档链接应已渲染');

    await ed.handlePreviewLinkClick(link);
    await waitUntil(() => ed.activeTab && String(ed.activeTab.filePath).endsWith('other.md'));
    assert.ok(String(ed.activeTab.filePath).endsWith('other.md'), '应打开目标文档');
    assert.equal(ed.cm.getCursor().line, TARGET_LINE, '编辑区光标应定位到目标标题行');

    await waitUntil(() => ed.preview.querySelector('#target-section'));
    assert.equal(ed._previewFocusLine, TARGET_LINE, '预览焦点行应设为目标标题所在源码行');
    const target = ed.preview.querySelector('#target-section');
    assert.ok(target, '重渲染后目标标题应挂载到预览 DOM');
    assert.ok(target.classList.contains('footnote-flash'), '目标标题应闪显');
  } finally {
    cleanup(w);
  }
});

test('小文档：文内 #锚点保持原有跳转并闪显，不触发窗口重渲染', async () => {
  const { w } = await buildEnv({ invokeImpl: makeInvoke() });
  const ed = await waitForEditor(w);
  loadUnifiedRenderer(w);
  setupScrollStubs(w, ed);
  try {
    ed.viewMode = 'preview';
    ed.cm.setValue('# Start\n\n[Go](#target-section)\n\n# Target Section\n\nbody');
    await ed.updatePreview();
    assert.equal(ed.previewWindow, null, '小文档不应启用预览窗口');
    let renders = 0;
    const origUpdatePreview = ed.updatePreview.bind(ed);
    ed.updatePreview = async (...args) => { renders++; return origUpdatePreview(...args); };
    const link = ed.preview.querySelector('a[href="#target-section"]');
    assert.ok(link, '小文档链接应已渲染');

    await ed.handlePreviewLinkClick(link);

    assert.equal(renders, 0, '已挂载目标不应触发重渲染');
    const target = ed.preview.querySelector('#target-section');
    assert.ok(target.classList.contains('footnote-flash'), '现有小文档跳转应保持闪显');
  } finally {
    cleanup(w);
  }
});
