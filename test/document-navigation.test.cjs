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

test('mode controls are in footer; lightbox controls are outside the zoom stage and close the viewer', async () => {
  await withEditor({}, async (w, ed) => {
    const d = w.document;
    assert.ok(d.querySelector('footer #view-mode-tabs'));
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
