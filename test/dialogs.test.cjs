// 通用对话框单元测试：锁定 showSaveDialog / showConfirmDialog 行为。
// 这两个函数是纯 DOM + 回调，可在 jsdom 下构造对应元素后点击验证。
const test = require('node:test');
const assert = require('node:assert');
const { JSDOM } = require('jsdom');
const { showSaveDialog, showConfirmDialog, showExportResultDialog } = require('../src/modules/dialogs.js');

function buildDom() {
  const dom = new JSDOM('<!DOCTYPE html><body></body>');
  const d = dom.window.document;
  function mk(id, tag) {
    const el = d.createElement(tag || 'div');
    el.id = id;
    d.body.appendChild(el);
    return el;
  }
  const sd = mk('save-dialog'); sd.classList.add('hidden');
  mk('save-dialog-title', 'span'); mk('save-dialog-message', 'span');
  mk('save-dialog-save', 'button'); mk('save-dialog-discard', 'button'); mk('save-dialog-cancel', 'button');
  const cd = mk('confirm-dialog'); cd.classList.add('hidden');
  mk('confirm-dialog-title', 'span').textContent = '确认'; mk('confirm-dialog-message', 'span');
  mk('confirm-dialog-confirm', 'button').textContent = '确认';
  mk('confirm-dialog-cancel', 'button').textContent = '取消';
  // 标题栏 × 关闭按钮（与 DOCX 弹框一致）
  mk('confirm-dialog-close', 'button');
  // 警示块：默认 hidden；传 warning 时移除 hidden。
  const warn = mk('confirm-dialog-warning'); warn.classList.add('hidden');
  mk('confirm-dialog-warning-text', 'span');
  return { dom, d };
}

const t = (k) => k; // 测试用占位 i18n

test('showSaveDialog 点击保存返回 save 并恢复文案', async () => {
  const { d } = buildDom();
  const p = showSaveDialog({ doc: d, t });
  d.getElementById('save-dialog-save').click();
  const r = await p;
  assert.strictEqual(r, 'save');
  assert.ok(d.getElementById('save-dialog').classList.contains('hidden'), '关闭后应隐藏');
});

test('showSaveDialog 三种按钮分别返回', async () => {
  const { d } = buildDom();
  const r1 = await (() => { const p = showSaveDialog({ doc: d, t }); d.getElementById('save-dialog-discard').click(); return p; })();
  assert.strictEqual(r1, 'discard');
  const r2 = await (() => { const p = showSaveDialog({ doc: d, t }); d.getElementById('save-dialog-cancel').click(); return p; })();
  assert.strictEqual(r2, 'cancel');
});

test('showSaveDialog 设置文案后 cleanup 还原原始文案', async () => {
  const { d } = buildDom();
  const titleEl = d.getElementById('save-dialog-title');
  const orig = titleEl.textContent;
  const p = showSaveDialog({ title: '自定义标题', doc: d, t });
  assert.strictEqual(titleEl.textContent, '自定义标题');
  d.getElementById('save-dialog-save').click();
  await p;
  assert.strictEqual(titleEl.textContent, orig, '应还原原始文案');
});

test('showConfirmDialog 取消返回 false', async () => {
  const { d } = buildDom();
  const p = showConfirmDialog({ title: '确认?', message: '<b>内容</b>', doc: d, t });
  assert.strictEqual(d.getElementById('confirm-dialog-message').textContent, '<b>内容</b>',
    'message 按纯文本渲染');
  assert.strictEqual(d.getElementById('confirm-dialog-message').innerHTML, '&lt;b&gt;内容&lt;/b&gt;',
    '不得把 message 当 HTML 解析');
  d.getElementById('confirm-dialog-cancel').click();
  const r = await p;
  assert.strictEqual(r, false);
  assert.ok(d.getElementById('confirm-dialog').classList.contains('hidden'));
});

test('showConfirmDialog message 含恶意 HTML 不执行（XSS）', async () => {
  const { d } = buildDom();
  const events = [];
  const win = d.defaultView;
  const p = showConfirmDialog({
    title: '切换?',
    message: '路径 <img src=x onerror="window.__xss=1"> 内容',
    doc: d, t,
  });
  const msgEl = d.getElementById('confirm-dialog-message');
  assert.strictEqual(msgEl.children.length, 0, '不得产生子元素');
  assert.ok(msgEl.textContent.includes('<img src=x onerror="window.__xss=1">'),
    '恶意文本按字面量显示');
  assert.strictEqual(win.__xss, undefined, 'onerror 不得执行');
  d.getElementById('confirm-dialog-cancel').click();
  await p;
});

test('showConfirmDialog 确认无 action 返回 true', async () => {
  const { d } = buildDom();
  const p = showConfirmDialog({ title: '确认?', doc: d, t });
  d.getElementById('confirm-dialog-confirm').click();
  const r = await p;
  assert.strictEqual(r, true);
});

test('showConfirmDialog 带 action 时调用并在完成后 resolve', async () => {
  const { d } = buildDom();
  let called = false;
  const p = showConfirmDialog({
    title: '删除?', doc: d, t,
    action: async () => { called = true; },
  });
  d.getElementById('confirm-dialog-confirm').click();
  const r = await p;
  assert.strictEqual(called, true);
  assert.strictEqual(r, true);
});

test('showConfirmDialog action 抛错时调用 showToast 且不崩溃', async () => {
  const { d } = buildDom();
  const toasts = [];
  const p = showConfirmDialog({
    title: '删除?', doc: d, t,
    action: async () => { throw new Error('boom'); },
    showToast: (msg, type) => toasts.push({ msg, type }),
  });
  d.getElementById('confirm-dialog-confirm').click();
  const r = await p;
  assert.strictEqual(r, true, '异常仍应 resolve true');
  assert.strictEqual(toasts.length, 1, '应调用 showToast');
  assert.ok(toasts[0].msg.includes('boom'));
});

test('showConfirmDialog 传 warning 时打开警示块并按 textContent 渲染', async () => {
  const { d } = buildDom();
  const p = showConfirmDialog({
    title: '导出 PDF', message: '…', warning: '文件较大时请耐心等待', doc: d, t,
  });
  const warn = d.getElementById('confirm-dialog-warning');
  const warnText = d.getElementById('confirm-dialog-warning-text');
  assert.ok(warn, '应存在警示块');
  assert.ok(!warn.classList.contains('hidden'), '传 warning 时警示块必须打开');
  assert.strictEqual(warnText.textContent, '文件较大时请耐心等待', 'warning 必须按 textContent 渲染');
  d.getElementById('confirm-dialog-confirm').click();
  await p;
});

test('showConfirmDialog 不传 warning 时警示块保持 hidden', async () => {
  const { d } = buildDom();
  const warn = d.getElementById('confirm-dialog-warning');
  assert.ok(warn.classList.contains('hidden'), '初始应 hidden');
  const p = showConfirmDialog({ title: '删除?', doc: d, t });
  assert.ok(warn.classList.contains('hidden'), '不传 warning 时必须保持 hidden');
  d.getElementById('confirm-dialog-cancel').click();
  await p;
});

test('showConfirmDialog 关闭后复位警示块（避免单例残留）', async () => {
  const { d } = buildDom();
  const warn = d.getElementById('confirm-dialog-warning');
  const warnText = d.getElementById('confirm-dialog-warning-text');
  // 第一次：打开时传 warning
  const p1 = showConfirmDialog({ title: '导出 PDF', warning: 'PDF 警示', doc: d, t });
  assert.ok(!warn.classList.contains('hidden'));
  d.getElementById('confirm-dialog-cancel').click();
  await p1;
  // cleanup 后警示块必须复位
  assert.ok(warn.classList.contains('hidden'), '关闭后警示块应重新 hidden');
  assert.strictEqual(warnText.textContent, '', '关闭后警示文本应清空，避免下次给"删除字体/重置设置"用时残留 PDF 警示');
  // 第二次：不传 warning（模拟删除字体等其他确认）
  const p2 = showConfirmDialog({ title: '删除?', doc: d, t });
  assert.ok(warn.classList.contains('hidden'), '第二次打开时警示块不应残留为打开');
  d.getElementById('confirm-dialog-cancel').click();
  await p2;
});

test('showConfirmDialog warning 含恶意 HTML 不执行（XSS）', async () => {
  const { d } = buildDom();
  const win = d.defaultView;
  const p = showConfirmDialog({
    title: '导出 PDF',
    warning: '警示 <img src=x onerror="window.__xss=1"> 内容',
    doc: d, t,
  });
  const warnText = d.getElementById('confirm-dialog-warning-text');
  assert.strictEqual(warnText.children.length, 0, 'warning 不得产生子元素');
  assert.ok(warnText.textContent.includes('<img src=x onerror="window.__xss=1">'),
    '恶意文本按字面量显示');
  assert.strictEqual(win.__xss, undefined, 'onerror 不得执行');
  d.getElementById('confirm-dialog-cancel').click();
  await p;
});

test('showConfirmDialog warningTone soft 挂柔和类、默认 danger 不挂', async () => {
  const { d } = buildDom();
  const warn = d.getElementById('confirm-dialog-warning');
  // soft：琥珀柔和变体（导出 PDF 能力检测通过时用）
  const p1 = showConfirmDialog({ title: '导出 PDF', warning: '大文件警示', warningTone: 'soft', doc: d, t });
  assert.ok(warn.classList.contains('dialog-warning-soft'), 'soft 应挂 dialog-warning-soft 类');
  d.getElementById('confirm-dialog-cancel').click();
  await p1;
  // 默认 danger：不挂 soft 类
  const p2 = showConfirmDialog({ title: '导出 PDF', warning: '红色警示', doc: d, t });
  assert.ok(!warn.classList.contains('dialog-warning-soft'), '默认 danger 不得挂 soft 类');
  d.getElementById('confirm-dialog-cancel').click();
  await p2;
});

test('showConfirmDialog 关闭后复位 warningTone（防单例串色）', async () => {
  const { d } = buildDom();
  const warn = d.getElementById('confirm-dialog-warning');
  const p1 = showConfirmDialog({ title: '导出 PDF', warning: '大文件警示', warningTone: 'soft', doc: d, t });
  assert.ok(warn.classList.contains('dialog-warning-soft'));
  d.getElementById('confirm-dialog-cancel').click();
  await p1;
  assert.ok(!warn.classList.contains('dialog-warning-soft'),
    'cleanup 必须撤掉 soft 类，防止琥珀样式残留到下次红色警示场景');
  // 再次打开（不传 tone）应回到默认红色样式
  const p2 = showConfirmDialog({ title: '删除?', warning: '不可恢复', doc: d, t });
  assert.ok(!warn.classList.contains('dialog-warning-soft'));
  d.getElementById('confirm-dialog-cancel').click();
  await p2;
});

test('showConfirmDialog soft 弹框挂 confirm-dialog-docx 类、关闭后复位', async () => {
  const { d } = buildDom();
  const dlg = d.getElementById('confirm-dialog');
  const p1 = showConfirmDialog({ title: '导出 PDF', warning: '警示', warningTone: 'soft', doc: d, t });
  assert.ok(dlg.classList.contains('confirm-dialog-docx'),
    'soft 弹框必须挂 confirm-dialog-docx 类（DOCX 同款排版：说明置灰/警示在下）');
  d.getElementById('confirm-dialog-cancel').click();
  await p1;
  assert.ok(!dlg.classList.contains('confirm-dialog-docx'), '关闭后必须撤掉 docx 排版类');
  // danger 弹框不挂
  const p2 = showConfirmDialog({ title: '删除?', warning: '警示', doc: d, t });
  assert.ok(!dlg.classList.contains('confirm-dialog-docx'));
  d.getElementById('confirm-dialog-cancel').click();
  await p2;
});

test('showConfirmDialog confirmLabel 自定义确认键文案并在关闭后还原', async () => {
  const { d } = buildDom();
  const btn = d.getElementById('confirm-dialog-confirm');
  const p1 = showConfirmDialog({ title: '导出 PDF', confirmLabel: '导出', doc: d, t });
  assert.strictEqual(btn.textContent, '导出', '确认键应显示自定义文案');
  d.getElementById('confirm-dialog-cancel').click();
  await p1;
  assert.strictEqual(btn.textContent, '确认', '关闭后必须还原默认文案，防串到其他确认框');
  // 不传 confirmLabel 时保持默认
  const p2 = showConfirmDialog({ title: '删除?', doc: d, t });
  assert.strictEqual(btn.textContent, '确认');
  d.getElementById('confirm-dialog-cancel').click();
  await p2;
});

test('showConfirmDialog 标题栏 × 关闭 = 取消（返回 false 且复位）', async () => {
  const { d } = buildDom();
  const p = showConfirmDialog({ title: '导出 PDF', message: '内容', warning: '警示', doc: d, t });
  d.getElementById('confirm-dialog-close').click();
  const r = await p;
  assert.strictEqual(r, false, '× 关闭应等同取消');
  assert.ok(d.getElementById('confirm-dialog').classList.contains('hidden'), '× 关闭后弹框隐藏');
  assert.strictEqual(d.getElementById('confirm-dialog-warning-text').textContent, '',
    '× 关闭后警示文本应复位');
});

// ── 导出结果弹框（issue #128，2026-12-27）：成功→路径+打开所在文件夹；失败→原因 ──

function buildExportDom(d) {
  const dlg = d.createElement('div');
  dlg.id = 'export-result-dialog';
  dlg.className = 'dialog-overlay hidden';
  d.body.appendChild(dlg);
  const inner = d.createElement('div');
  inner.innerHTML =
    '<h2 id="export-result-title"></h2>' +
    '<button class="dialog-close" id="export-result-close"></button>' +
    '<p id="export-result-path" class="export-result-path" title=""></p>' +
    '<p id="export-result-reason" class="hidden"></p>' +
    '<button id="export-result-cancel" class="dialog-btn"></button>' +
    '<button id="export-result-open" class="dialog-btn dialog-btn-primary hidden"></button>';
  dlg.appendChild(inner);
}

test('showExportResultDialog 成功态：路径纯文本渲染 + title 全路径 + 打开按钮可见', async () => {
  const { d } = buildDom();
  buildExportDom(d);
  const opened = [];
  const p = showExportResultDialog({
    ok: true, path: 'C://out//doc.html',
    onOpenFolder: (path) => opened.push(path),
    doc: d, t,
  });
  const dlg = d.getElementById('export-result-dialog');
  assert.ok(!dlg.classList.contains('hidden'), '弹框应显示');
  assert.strictEqual(d.getElementById('export-result-title').textContent, 'exportSuccess');
  const pathEl = d.getElementById('export-result-path');
  assert.strictEqual(pathEl.textContent, 'C://out//doc.html', '路径应按纯文本显示');
  assert.strictEqual(pathEl.title, 'C://out//doc.html', '悬停 title 应保留完整路径');
  assert.strictEqual(pathEl.innerHTML, 'C://out//doc.html', '路径不得按 HTML 解析（XSS 口径与确认框一致）');
  assert.ok(!d.getElementById('export-result-open').classList.contains('hidden'),
    '成功态 + 有回调 → 打开按钮应可见');
  assert.ok(d.getElementById('export-result-reason').classList.contains('hidden'),
    '成功态不显示原因区');

  d.getElementById('export-result-open').click();
  const r = await p;
  assert.strictEqual(r, 'open', '点击打开应 resolve open');
  assert.deepStrictEqual(opened, ['C://out//doc.html'], '应把完整路径传给打开回调');
  assert.ok(dlg.classList.contains('hidden'), '打开后弹框应关闭');
});

test('showExportResultDialog 成功态点取消返回 cancel，不触发打开回调', async () => {
  const { d } = buildDom();
  buildExportDom(d);
  let opened = 0;
  const p = showExportResultDialog({ ok: true, path: 'a.md', onOpenFolder: () => opened++, doc: d, t });
  d.getElementById('export-result-cancel').click();
  const r = await p;
  assert.strictEqual(r, 'cancel');
  assert.strictEqual(opened, 0, '取消不得触发打开回调');
  assert.ok(d.getElementById('export-result-dialog').classList.contains('hidden'));
});

test('showExportResultDialog 失败态：显示原因 + 打开按钮隐藏；× 关闭 = cancel', async () => {
  const { d } = buildDom();
  buildExportDom(d);
  const p = showExportResultDialog({
    ok: false, path: 'C://x//a.pdf', reason: 'EPERM: 文件被占用',
    onOpenFolder: () => {}, doc: d, t,
  });
  const dlg = d.getElementById('export-result-dialog');
  assert.strictEqual(d.getElementById('export-result-title').textContent, 'exportError');
  assert.ok(d.getElementById('export-result-path').classList.contains('hidden'),
    '失败态隐藏路径区');
  assert.strictEqual(d.getElementById('export-result-reason').textContent, 'EPERM: 文件被占用',
    '失败态显示失败原因');
  assert.ok(d.getElementById('export-result-open').classList.contains('hidden'),
    '失败态不得显示「打开所在文件夹」');
  d.getElementById('export-result-close').click();
  assert.strictEqual(await p, 'cancel', '× 关闭应返回 cancel');
  assert.ok(dlg.classList.contains('hidden'));
});

test('showExportResultDialog 失败态无原因时回退兜底文案；成功无回调/无路径时隐藏打开按钮', async () => {
  const { d } = buildDom();
  buildExportDom(d);
  const p1 = showExportResultDialog({ ok: false, doc: d, t });
  assert.strictEqual(d.getElementById('export-result-reason').textContent, 'exportFailedNoReason',
    '无 reason 时应显示兜底文案键');
  d.getElementById('export-result-cancel').click();
  await p1;

  const p2 = showExportResultDialog({ ok: true, path: 'a.md', doc: d, t }); // 无 onOpenFolder
  assert.ok(d.getElementById('export-result-open').classList.contains('hidden'),
    '未注入打开回调（浏览器调试）→ 打开按钮应隐藏');
  d.getElementById('export-result-cancel').click();
  await p2;
});

test('showExportResultDialog DOM 缺失时立即 resolve cancel（不阻塞导出流程）', async () => {
  const { d } = buildDom(); // buildDom 未造 export-result 节点
  const r = await showExportResultDialog({ ok: true, path: 'a.md', doc: d, t });
  assert.strictEqual(r, 'cancel');
});

test('showExportResultDialog path 含恶意 HTML 不执行（XSS，与确认框同口径）', async () => {
  const { d } = buildDom();
  buildExportDom(d);
  const win = d.defaultView;
  let fired = false;
  const p = showExportResultDialog({
    ok: true, path: '<img src=x onerror="window.__xss=true">',
    onOpenFolder: () => {}, doc: d, t,
  });
  d.getElementById('export-result-cancel').click();
  await p;
  assert.ok(!win.__xss, 'path 中的 onerror 不得执行');
});
