// 格式工具栏测试：通过真实 executeMenuAction 分发，覆盖行内格式 / 标题 / 块插入 / 列表 / 链接图片对话框
const test = require('node:test');
const assert = require('node:assert');
const { buildEnv, cleanup, delay } = require('./helpers/app-env.cjs');

async function makeEditor() {
  const { w } = await buildEnv({ captureInitErr: true });
  await delay(300);
  return { w, ed: w.editor };
}

function setContent(ed, text) {
  ed.cm.setValue(text);
}

test('format: 行内格式 wrapSelection（粗/斜/删除线/行内代码/高亮/上下标）', async () => {
  const { w, ed } = await makeEditor();
  try {
    const cases = [
      ['insert-bold', '**', '**'],
      ['insert-italic', '*', '*'],
      ['insert-strikethrough', '~~', '~~'],
      ['insert-inline-code', '`', '`'],
      ['insert-highlight', '==', '=='],
      ['insert-superscript', '<sup>', '</sup>'],
      ['insert-subscript', '<sub>', '</sub>'],
    ];
    for (const [action, before, after] of cases) {
      setContent(ed, 'Hello');
      ed.cm.setSelection({ line: 0, ch: 0 }, { line: 0, ch: 5 });
      ed.executeMenuAction(action);
      assert.strictEqual(ed.cm.getValue(), before + 'Hello' + after, `${action} 应包裹选中文本`);
    }
  } finally { cleanup(w); }
});

test('format: 无选中 bold 插入占位并定位光标到中间', async () => {
  const { w, ed } = await makeEditor();
  try {
    setContent(ed, '');
    ed.cm.setCursor({ line: 0, ch: 0 });
    ed.executeMenuAction('insert-bold');
    assert.strictEqual(ed.cm.getValue(), '****', '无选中应插入 **** 占位');
    const cur = ed.cm.getCursor();
    assert.strictEqual(cur.ch, 2, '光标应定位到 ** 之间');
  } finally { cleanup(w); }
});

test('format: 标题 H1-H6 在行首加 # 前缀', async () => {
  const { w, ed } = await makeEditor();
  try {
    const map = [['insert-h1', '# '], ['insert-h2', '## '], ['insert-h3', '### '], ['insert-h4', '#### '], ['insert-h5', '##### '], ['insert-h6', '###### ']];
    for (const [action, prefix] of map) {
      setContent(ed, '标题');
      ed.cm.setCursor({ line: 0, ch: 0 });
      ed.executeMenuAction(action);
      assert.strictEqual(ed.cm.getValue(), prefix + '标题', `${action} 应生成「${prefix}标题」`);
    }
  } finally { cleanup(w); }
});

test('format: 标题层级切换原位替换（## 标题 + H3 → ### 标题，不叠加 #）', async () => {
  const { w, ed } = await makeEditor();
  try {
    setContent(ed, '## 标题');
    ed.cm.setCursor({ line: 0, ch: 6 }); // 行尾
    ed.executeMenuAction('insert-h3');
    assert.strictEqual(ed.cm.getValue(), '### 标题', 'H2 应按 H3 原位替换，而不是「### ## 标题」');
    assert.strictEqual(ed.cm.getCursor().ch, 6, '光标应保持在行尾');
  } finally { cleanup(w); }
});

test('format: 同级标题再按一次取消标题（### 标题 + H3 → 标题）', async () => {
  const { w, ed } = await makeEditor();
  try {
    setContent(ed, '### 标题');
    ed.cm.setCursor({ line: 0, ch: 6 });
    ed.executeMenuAction('insert-h3');
    assert.strictEqual(ed.cm.getValue(), '标题', '同级按 H3 应移除标题标记回到正文');
    assert.strictEqual(ed.cm.getCursor().ch, 2, '光标应随前缀移除左移');
  } finally { cleanup(w); }
});

test('format: 无空格标题标记同样被替换（##标题 + H3 → ### 标题）', async () => {
  const { w, ed } = await makeEditor();
  try {
    setContent(ed, '##标题');
    ed.cm.setCursor({ line: 0, ch: 4 });
    ed.executeMenuAction('insert-h3');
    assert.strictEqual(ed.cm.getValue(), '### 标题', '无空格 # 前缀应被规范替换');
  } finally { cleanup(w); }
});

test('format: 多行选区统一标题层级（# A / B / ## C + H3 → 全 ###）', async () => {
  const { w, ed } = await makeEditor();
  try {
    setContent(ed, '# A\nB\n## C');
    ed.cm.setSelection({ line: 0, ch: 0 }, { line: 2, ch: 4 });
    ed.executeMenuAction('insert-h3');
    assert.strictEqual(ed.cm.getValue(), '### A\n### B\n### C', '选区每行应统一为 H3（已有标题替换、普通行追加）');
  } finally { cleanup(w); }
});

test('format: 文件树复制/剪切后清除 _fileTreeCtx，避免劫持编辑器/预览区 Ctrl+C/V', async () => {
  const { w, ed } = await makeEditor();
  try {
    const fakeNode = w.document.createElement('div');
    ed._fileTreeCtx = { path: '/tmp/a.md', isDir: false, nodeEl: fakeNode };
    ed.fileTreeCopy();
    assert.strictEqual(ed._fileTreeCtx, null, 'fileTreeCopy 后应清除 _fileTreeCtx');

    ed._fileTreeCtx = { path: '/tmp/b.md', isDir: false, nodeEl: fakeNode };
    ed.fileTreeCut();
    assert.strictEqual(ed._fileTreeCtx, null, 'fileTreeCut 后应清除 _fileTreeCtx');
  } finally { cleanup(w); }
});

test('format: 块插入 代码块/表格/引用/数学/Mermaid/分隔线/TOC/callout', async () => {
  const { w, ed } = await makeEditor();
  try {
    // 代码块
    setContent(ed, '');
    ed.executeMenuAction('insert-code-block');
    assert.ok(ed.cm.getValue().includes('```javascript'), '应插入 javascript 代码块');

    // 表格
    setContent(ed, '');
    ed.executeMenuAction('insert-table');
    assert.ok(ed.cm.getValue().includes('| 列1 | 列2 | 列3 |'), '应插入三列表格');

    // 引用
    setContent(ed, '');
    ed.executeMenuAction('insert-quote');
    assert.ok(ed.cm.getValue().includes('> '), '应插入引用前缀');

    // 数学块
    setContent(ed, '');
    ed.executeMenuAction('insert-math-block');
    assert.ok(ed.cm.getValue().includes('$$'), '应插入 $$ 数学块');

    // Mermaid
    setContent(ed, '');
    ed.executeMenuAction('insert-mermaid');
    assert.ok(ed.cm.getValue().includes('```mermaid'), '应插入 mermaid 代码块');

    // 分隔线
    setContent(ed, '');
    ed.executeMenuAction('insert-hr');
    assert.ok(ed.cm.getValue().includes('---'), '应插入分隔线');

    // TOC
    setContent(ed, '');
    ed.executeMenuAction('insert-toc');
    assert.ok(ed.cm.getValue().includes('[TOC]'), '应插入 [TOC]');

    // callout
    setContent(ed, '');
    ed.executeMenuAction('insert-callout-note');
    assert.ok(ed.cm.getValue().includes('> [!NOTE]'), '应插入 NOTE callout');
  } finally { cleanup(w); }
});

test('format: 列表 无序/有序/任务', async () => {
  const { w, ed } = await makeEditor();
  try {
    setContent(ed, '项目');
    ed.cm.setCursor({ line: 0, ch: 0 });
    ed.executeMenuAction('insert-ul');
    assert.strictEqual(ed.cm.getValue(), '- 项目', '无序列表应加 - 前缀');

    setContent(ed, '项目');
    ed.cm.setCursor({ line: 0, ch: 0 });
    ed.executeMenuAction('insert-ol');
    assert.strictEqual(ed.cm.getValue(), '1. 项目', '有序列表应加 1. 前缀');

    setContent(ed, '项目');
    ed.cm.setCursor({ line: 0, ch: 0 });
    ed.executeMenuAction('insert-task');
    assert.strictEqual(ed.cm.getValue(), '- [ ] 项目', '任务列表应加 - [ ] 前缀');
  } finally { cleanup(w); }
});

test('format: 链接对话框显示并填入当前选区', async () => {
  const { w, ed } = await makeEditor();
  try {
    for (const id of ['insert-link-text', 'insert-link-url', 'insert-link-dialog']) {
      if (!w.document.getElementById(id)) {
        const el = w.document.createElement('input'); el.id = id; w.document.body.appendChild(el);
      }
    }
    setContent(ed, '示例文字');
    ed.cm.setSelection({ line: 0, ch: 0 }, { line: 0, ch: 4 });
    ed.executeMenuAction('insert-link');
    const dialog = w.document.getElementById('insert-link-dialog');
    assert.ok(!dialog.classList.contains('hidden'), '链接对话框应显示');
    assert.strictEqual(w.document.getElementById('insert-link-text').value, '示例文字', '选区应填入链接文本');
  } finally { cleanup(w); }
});

test('format: 图片 web 路径 OK 插入 ![alt](url)', async () => {
  const { w, ed } = await makeEditor();
  try {
    for (const id of ['insert-image-alt', 'insert-image-url', 'insert-image-local-field', 'insert-image-dialog']) {
      if (!w.document.getElementById(id)) {
        const el = w.document.createElement('input'); el.id = id; w.document.body.appendChild(el);
      }
    }
    w.document.getElementById('insert-image-local-field').classList.add('hidden'); // 模拟 web 来源
    w.document.getElementById('insert-image-alt').value = 'pic';
    w.document.getElementById('insert-image-url').value = 'https://x.com/a.png';
    ed.settings.imageInsertMode = 'url'; // web 分支不检查 filePath
    await ed.handleInsertImageOk();
    assert.ok(ed.cm.getValue().includes('![pic](https://x.com/a.png)'), 'web 图片应插入 markdown 图片语法');
    assert.ok(w.document.getElementById('insert-image-dialog').classList.contains('hidden'), '确认后对话框应关闭');
  } finally { cleanup(w); }
});

test('format: 点击格式工具栏下拉项后菜单强制隐藏，鼠标移出后恢复', async () => {
  const { w, ed } = await makeEditor();
  try {
    const item = w.document.querySelector('#format-toolbar .fmt-dropdown .dropdown-item[data-action="insert-table"]');
    assert.ok(item, '应存在 结构插入→表格 菜单项');
    const menu = item.closest('.dropdown-menu');
    const dd = item.closest('.fmt-dropdown');

    // 点击前不应有 force-hide
    assert.ok(!menu.classList.contains('force-hide'), '点击前菜单不应处于 force-hide');

    // 真实派发 click，触发 initFormatToolbar 的点击委托
    item.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
    assert.ok(menu.classList.contains('force-hide'), '点击菜单项后菜单应被强制隐藏（force-hide）');

    // 鼠标移出下拉区应清除 force-hide，恢复 hover 展开能力
    dd.dispatchEvent(new w.MouseEvent('mouseleave', { bubbles: true }));
    assert.ok(!menu.classList.contains('force-hide'), '鼠标移出后 force-hide 应被清除');
  } finally { cleanup(w); }
});

test('format: 链接对话框协议下拉——默认 https，输入裸域名自动拼前缀', async () => {
  const { w, ed } = await makeEditor();
  try {
    assert.ok(ed._linkSchemeSelect, '链接协议下拉应已初始化');
    assert.strictEqual(ed._linkSchemeSelect.getValue(), 'https://', '默认协议应为 https://');
    setContent(ed, '');
    ed.cm.setCursor({ line: 0, ch: 0 });
    w.document.getElementById('insert-link-text').value = '百度';
    w.document.getElementById('insert-link-url').value = 'www.baidu.com';
    w.document.getElementById('insert-link-ok').click();
    assert.strictEqual(ed.cm.getValue(), '[百度](https://www.baidu.com)', '裸域名应拼上所选协议前缀');
    assert.ok(w.document.getElementById('insert-link-dialog').classList.contains('hidden'), '确认后对话框应关闭');
  } finally { cleanup(w); }
});

test('format: 链接对话框协议切换 http + 完整 URL 原样（防双前缀）', async () => {
  const { w, ed } = await makeEditor();
  try {
    // 切到 http:// 再插入
    setContent(ed, '');
    ed.cm.setCursor({ line: 0, ch: 0 });
    ed._linkSchemeSelect.setValue('http://');
    w.document.getElementById('insert-link-text').value = '';
    w.document.getElementById('insert-link-url').value = '192.168.1.10:8080/app';
    w.document.getElementById('insert-link-ok').click();
    assert.ok(ed.cm.getValue().includes('[192.168.1.10:8080/app](http://192.168.1.10:8080/app)'),
      '无文本时显示文本取输入值，URL 应带 http 前缀');

    // 用户已带协议的完整 URL：原样使用不双拼
    setContent(ed, '');
    ed.cm.setCursor({ line: 0, ch: 0 });
    w.document.getElementById('insert-link-text').value = 'Mail';
    w.document.getElementById('insert-link-url').value = 'mailto:a@b.com';
    w.document.getElementById('insert-link-ok').click();
    assert.ok(ed.cm.getValue().includes('[Mail](mailto:a@b.com)'), '自带协议的 URL 应原样插入');
  } finally { cleanup(w); }
});

test('format: 格式工具栏常驻（无折叠按钮，旧设置 toolbarCollapsed 不再生效）', async () => {
  const { w, ed } = await makeEditor();
  try {
    const toolbar = w.document.getElementById('format-toolbar');
    assert.ok(toolbar, '应存在格式工具栏');
    assert.strictEqual(w.document.getElementById('fmt-collapse'), null, '不应再有折叠/展开按钮');
    assert.ok(!toolbar.classList.contains('collapsed'), '工具栏不应带 collapsed 类');
    assert.ok(!('toolbarCollapsed' in ed.settings), '不应再有 toolbarCollapsed 设置项');

    // 兼容旧会话残留的 toolbarCollapsed: true —— 重新初始化也应保持常驻
    ed.settings.toolbarCollapsed = true;
    ed.initFormatToolbar();
    assert.ok(!toolbar.classList.contains('collapsed'), '旧 toolbarCollapsed=true 不应再折叠工具栏');
  } finally { cleanup(w); }
});

test('format: 剪贴板完整 URL 拆协议进下拉，输入框只留域名/路径', async () => {
  const { w, ed } = await makeEditor();
  try {
    // mock 剪贴板：jsdom 无 clipboard API
    Object.defineProperty(w.navigator, 'clipboard', {
      configurable: true,
      value: { readText: async () => 'http://example.com/docs/page' },
    });
    ed.showInsertLinkDialog();
    await delay(50);
    assert.strictEqual(ed._linkSchemeSelect.getValue(), 'http://', '协议下拉应取剪贴板 URL 的前缀');
    assert.strictEqual(w.document.getElementById('insert-link-url').value, 'example.com/docs/page',
      '输入框应只含去掉协议后的部分');
    delete w.navigator.clipboard;
  } finally { cleanup(w); }
});
