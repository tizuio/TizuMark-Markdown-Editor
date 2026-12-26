const test = require('node:test');
const assert = require('node:assert/strict');
const { withEditor } = require('./helpers/app-env.cjs');
const delay = ms => new Promise(r => setTimeout(r,ms));

test('opened document panel stays synchronized and search handles duplicate names and paths', async () => {
  await withEditor({}, async (w, ed) => {
    const d = w.document;
    ed.refreshFileMeta = () => {};
    ed.addRecentFile = () => {};
    ed.saveSession = () => {};
    await ed.addTab('README.md', 'one', 'C:/one/README.md');
    await ed.addTab('README.md', 'two', 'C:/two/README.md');
    await ed.addTab('other.md', 'three', null);
    d.getElementById('opened-documents-tab').click();
    const list = d.getElementById('opened-documents-list');
    const search = d.getElementById('opened-documents-search');
    assert.equal(list.querySelectorAll('.opened-document-row').length, ed.tabs.length);
    search.value = 'README';
    search.dispatchEvent(new w.Event('input'));
    assert.equal(list.querySelectorAll('.opened-document-row').length, 2);
    assert.equal(list.querySelectorAll('.opened-document-row')[1].title, 'C:/two/README.md');
    search.value = 'C:/one/';
    search.dispatchEvent(new w.Event('input'));
    assert.equal(list.querySelectorAll('.opened-document-row').length, 1);
    search.dispatchEvent(new w.KeyboardEvent('keydown', {key:'Enter', bubbles:true}));
    await delay(100);
    assert.equal(ed.activeTab.filePath, 'C:/one/README.md');
    assert.equal(list.querySelector('.active').title, 'C:/one/README.md');
    ed.showOpenedDocuments(false);
    assert.ok(d.getElementById('opened-documents-panel').classList.contains('hidden'));
  });
});

test('title bar shows file name and full path below the view-mode tabs', async () => {
  await withEditor({}, async (w, ed) => {
    const d = w.document;
    await ed.addTab('README.md', 'readme', 'C:/project/docs/README.md');
    ed.refreshDocumentTitle();
    const title = d.getElementById('active-document-title');
    assert.equal(title.title, 'C:/project/docs/README.md', '完整路径应保留在 title 供悬停查看');
    assert.equal(title.querySelector('.doc-name').textContent, 'README.md', '文件名应单独成段');
    assert.equal(title.querySelector('.doc-path').textContent, 'C:/project/docs/README.md', '全路径应单独成段');
    // 无路径的文档只渲染文件名，不产生空的路径段
    await ed.addTab('untitled.md', 'untitled', null);
    ed.refreshDocumentTitle();
    assert.equal(title.querySelector('.doc-name').textContent, 'untitled.md');
    assert.equal(title.querySelector('.doc-path'), null, '无路径时不应渲染路径段');
  });
});

test('path overflow hides the path segment, full path stays on hover title', async () => {
  await withEditor({}, async (w, ed) => {
    const d = w.document;
    await ed.addTab('README.md', 'readme', 'C:/project/docs/README.md');
    ed.refreshDocumentTitle();
    const title = d.getElementById('active-document-title');
    const pathEl = title.querySelector('.doc-path');
    assert.ok(pathEl && !title.classList.contains('path-overflow'),
      'jsdom 无布局（scrollWidth=0）不应误判截断，路径应默认显示');
    assert.equal(title.title, 'C:/project/docs/README.md', '悬停 title 保留完整路径');

    // 模拟宽度不够：路径段被截断（scrollWidth > clientWidth）→ 整段隐藏只留文件名
    Object.defineProperty(pathEl, 'scrollWidth', { configurable: true, value: 500 });
    Object.defineProperty(pathEl, 'clientWidth', { configurable: true, value: 100 });
    ed._syncDocPathOverflow();
    assert.ok(title.classList.contains('path-overflow'), '截断时应挂 path-overflow 类隐藏路径段');
    assert.ok(title.querySelector('.doc-name'), '文件名仍应保留');
    assert.equal(title.title, 'C:/project/docs/README.md', '隐藏路径后悬停仍能看到全路径');

    // 窗口变宽：空间够 → 路径恢复显示（先复位再测量，不受 display:none 0 尺寸误判）
    Object.defineProperty(pathEl, 'clientWidth', { configurable: true, value: 500 });
    ed._syncDocPathOverflow();
    assert.ok(!title.classList.contains('path-overflow'), '宽度足够时应移除 path-overflow，恢复全路径显示');
  });
});

test('history and neighboring tab controls operate on the active document only', async () => {
  await withEditor({}, async (w, ed) => {
    const d = w.document;
    await ed.addTab('one.md', 'one');
    ed.setViewMode('edit');
    ed.cm.replaceRange(' changed', {line:0,ch:3});
    assert.equal(ed.cm.getValue(), 'one changed');
    assert.equal(d.getElementById('btn-document-undo').disabled, false);
    d.getElementById('btn-document-undo').click();
    assert.equal(ed.cm.getValue(), 'one');
    d.getElementById('btn-document-redo').click();
    assert.equal(ed.cm.getValue(), 'one changed');
    await ed.addTab('two.md', 'two');
    assert.equal(d.getElementById('btn-document-next').disabled,true);
    d.getElementById('btn-document-prev').click();
    await delay(100);
    assert.equal(ed.activeTab.name,'one.md');
    d.getElementById('btn-document-undo').click();
    assert.equal(ed.cm.getValue(),'one');
    d.getElementById('btn-document-next').click();
    await delay(100);
    assert.equal(ed.activeTab.name,'two.md');
    assert.equal(ed.cm.getValue(),'two');
    ed.setViewMode('preview');
    assert.equal(d.getElementById('btn-document-undo').disabled,true);
  });
});

test('title bar shows unsaved badge while modified and clears it after save/tab switch', async () => {
  await withEditor({}, async (w, ed) => {
    const d = w.document;
    await ed.addTab('a.md', 'a-content', 'C:/a.md');
    ed.refreshDocumentTitle();
    const title = d.getElementById('active-document-title');
    assert.equal(title.querySelector('.doc-unsaved'), null, '已保存状态不应有未保存徽章');
    // 打字路径：cm change → updateTabDisplay → refreshDocumentChrome → 徽章出现
    ed.setViewMode('edit');
    ed.cm.replaceRange('x', { line: 0, ch: 0 });
    let badge = title.querySelector('.doc-unsaved');
    assert.ok(badge, '修改后顶栏应出现未保存徽章');
    assert.equal(badge.textContent, ed.t('docUnsaved'), '徽章文案走 i18n');
    assert.equal(badge.nextSibling, title.querySelector('.doc-path'), '徽章应在文件名后、路径前');
    // 保存后徽章消失（saveFile → updateTabDisplay 同路径）
    ed.activeTab.savedContent = ed.activeTab.content;
    ed.updateTabDisplay();
    assert.equal(title.querySelector('.doc-unsaved'), null, '保存后徽章应消失');
    // 徽章跟随活动标签：b.md 修改态 → 徽章出现；切回已保存的 a.md → 徽章消失
    await ed.addTab('b.md', 'b-content', 'C:/b.md');
    ed.activeTab.savedContent = '';
    ed.updateTabDisplay();
    assert.ok(title.querySelector('.doc-unsaved'), '切到未保存标签应显示徽章');
    await ed.switchTab(ed.tabs.findIndex((t) => t.name === 'a.md'));
    await delay(50);
    assert.equal(ed.activeTab.name, 'a.md');
    assert.equal(d.getElementById('active-document-title').querySelector('.doc-unsaved'), null,
      '切回已保存标签徽章应消失');
  });
});

test('mode switch is a right-side tab group; lightbox controls are outside the zoom stage and close the viewer', async () => {
  await withEditor({}, async (w, ed) => {
    const d = w.document;
    // 2026-12-26 方案 C：模式切换改为顶栏右侧常驻三 tab（一键直达，宽窗带文字/窄窗纯图标）
    const tabs = d.getElementById('view-mode-tabs');
    assert.ok(tabs && tabs.closest('.toolbar-right'), '三模式 tab 组应在顶栏右侧 .toolbar-right 内');
    for (const id of ['btn-view-preview', 'btn-view-edit', 'btn-view-wysiwyg']) {
      const el = d.getElementById(id);
      assert.ok(el && el.closest('.view-mode-tabs'), '三 tab 应都在 view-mode-tabs 内: ' + id);
    }
    assert.ok(!d.getElementById('btn-view-mode'), '下拉触发按钮应已退役');
    assert.ok(!d.querySelector('.toolbar-center #view-mode-tabs'), '正中不应再保留胶囊容器');
    assert.ok(!d.querySelector('#format-toolbar #view-mode-tabs'), '模式切换不应留在格式工具栏');
    assert.ok(!d.querySelector('footer #view-mode-tabs'), '模式切换不应留在底部状态栏');
    const title = d.getElementById('active-document-title');
    assert.ok(title && title.closest('.toolbar-center'), '文档标题应回到标题栏正中区域');
    const svg = d.createElementNS('http://www.w3.org/2000/svg','svg');
    ed.showLightbox(svg,'svg');
    assert.ok(d.querySelector('.image-lightbox .lightbox-stage svg'));
    assert.ok(d.querySelector('.lightbox-window > .lightbox-hint'));
    assert.equal(d.querySelector('.lightbox-stage .lightbox-hint'),null);
    const max = d.querySelector('.lightbox-maximize');
    assert.ok(d.querySelector('.lightbox-window > .lightbox-window-controls'));
    assert.equal(d.querySelector('.lightbox-stage .lightbox-window-controls'), null);
    max.click();
    assert.ok(d.querySelector('.lightbox-window.restored'));
    assert.ok(d.querySelector('.image-lightbox.is-restored'));
    assert.equal(d.querySelector('.lightbox-window').getAttribute('aria-modal'),'false');
    max.click();
    assert.equal(d.querySelector('.lightbox-window.restored'), null);
    d.querySelector('.lightbox-window-close').click();
    assert.equal(d.querySelector('.image-lightbox'),null);
  });
});

test('closing the active document cannot undo its source into another tab', async () => {
  await withEditor({}, async (w, ed) => {
    await ed.addTab('kept.md', 'kept');
    ed.setViewMode('edit');
    ed.cm.replaceRange(' edit',{line:0,ch:4});
    await ed.addTab('closed.md', 'closed');
    await ed.closeTab(ed.activeTabIndex);
    assert.equal(ed.activeTab.name,'kept.md');
    assert.equal(ed.cm.getValue(),'kept edit');
    ed.runDocumentHistory('undo');
    assert.equal(ed.cm.getValue(),'kept');
  });
});
