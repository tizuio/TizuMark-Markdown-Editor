const test = require('node:test');
const assert = require('node:assert/strict');
const { buildEnv, cleanup, delay, waitForEditor } = require('./helpers/app-env.cjs');

test('Explorer: queued requests activate the rightmost new tab and restore existing tabs without re-reading', async () => {
  const pending = [], reads = [];
  const body = Array.from({length: 150}, (_, i) => 'Line ' + i).join('\n');
  const {w, tauriListeners} = await buildEnv({captureInitErr:true, invokeImpl: async (cmd,args) => {
    if (cmd === 'get_cli_args') return [];
    if (cmd === 'take_pending_file_opens') return pending.splice(0);
    if (cmd === 'is_directory') return false;
    if (cmd === 'read_file') { reads.push(args.path); await delay(25); return body; }
  }});
  try {
    const ed = await waitForEditor(w);
    const fire = () => Promise.all(tauriListeners['file-open'].map(cb => cb({payload:null})));
    ed.settings.scrollSync = false;
    Object.defineProperty(ed.preview, 'scrollHeight', {configurable:true, value:3000});
    Object.defineProperty(ed.preview, 'clientHeight', {configurable:true, value:500});
    let revealCount = 0;
    const reveal = ed.revealActiveTab.bind(ed);
    ed.revealActiveTab = (...a) => { revealCount++; return reveal(...a); };
    const a = 'C:/Docs/first.md', b = 'C:/Docs/second.md', c = 'C:/Docs/third.md';
    pending.push(a); await fire();
    await delay(100);
    const ix = ed.activeTabIndex;
    assert.equal(ed.activeTab.filePath, a);
    ed.cm.setCursor({line:45,ch:2});
    ed.preview.scrollTop = 480;
    ed._previewFocusLine = 45;
    pending.push(b); await fire();
    assert.equal(ed.tabs[ix].cursorPos.line, 45);
    assert.equal(ed.tabs[ix].previewScrollTop, 480);
    assert.equal(ed.activeTab.filePath, b);
    pending.push(c); await fire();
    assert.equal(ed.tabs.at(-1).filePath, c);
    assert.equal(ed.activeTabIndex, ed.tabs.length - 1);
    const count = ed.tabs.length;
    pending.push('c:\\DOCS\\FIRST.MD'); await fire();
    assert.equal(ed.tabs.length, count);
    assert.equal(ed.activeTabIndex, ix);
    assert.equal(ed.cm.getCursor().line, 45);
    assert.equal(ed.preview.scrollTop, 480);
    assert.equal(reads.filter(p => p.toLowerCase().includes('first.md')).length, 1);
    ed._previewFocusLine = 54;
    pending.push(a); await fire();
    assert.equal(ed._previewFocusLine, 54);
    assert.ok(revealCount > 0);
    const d = 'C:/Docs/第四份 文件.md', e = 'C:/Docs/fifth.md';
    pending.push(d); const first = fire();
    await delay(5);
    pending.push(e); const second = fire();
    await Promise.all([first, second]);
    assert.equal(ed.tabs.at(-2).filePath, d);
    assert.equal(ed.tabs.at(-1).filePath, e);
    assert.equal(ed.activeTab.filePath, e);
    // No event is emitted this time: periodic recovery must drain the native queue.
    pending.push(a);
    const until = Date.now() + 4000;
    while (ed.activeTab.filePath !== a && Date.now() < until) await delay(50);
    assert.equal(ed.activeTab.filePath, a);
    assert.equal(ed.tabs.length, count + 2);
  } finally { cleanup(w); }
});
