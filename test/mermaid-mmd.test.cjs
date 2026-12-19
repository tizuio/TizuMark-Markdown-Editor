const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyFile } = require('../src/modules/file-types.js');
const { loadUnifiedRenderer } = require('./helpers/load-bundle.cjs');
const { withEditor } = require('./helpers/app-env.cjs');
const { isMarkdownLink } = require('../src/lib/md-links.js');
const source = '---\nconfig:\n  layout: elk\n---\nflowchart LR\n A@{ shape: rect, label: "250 µs" } --> B["完成 & 检查"]\n';
test('Mermaid suffixes (including uppercase Windows paths)', () => {
  assert.equal(classifyFile('C:\\data\\timing.MMD'), 'mermaid');
  assert.equal(classifyFile('a.mermaid'), 'mermaid');
  assert.equal(classifyFile('a.md'), 'markdown');
  assert.ok(isMarkdownLink('./timing.mmd'));
});
test('open raw mmd, preserve exact source and allow diagram modes', async () => {
  let saved;
  await withEditor({ invokeImpl: async (cmd, args) => {
    if (cmd === 'write_file') { saved = args; return; }
    if (cmd === 'read_file') return source;
    if (cmd === 'file_meta') return { size: source.length, mtime: 0 };
  } }, async (w, ed) => {
    loadUnifiedRenderer(w);
    w.mermaid = { initialize() {}, async run({nodes}) {
      for (const node of nodes) node.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg"><text>test</text></svg>';
    }};
    ed._sessionMdViewMode = 'wysiwyg';
    await ed.openFilePath('C:/work/timing.mmd');
    assert.equal(ed.activeTab.kind, 'mermaid');
    assert.equal(ed.cm.getValue(), source);
    assert.equal(ed.activeTab.content, source);
    assert.equal(ed.viewMode, 'edit');
    const container = ed.preview.querySelector('.mermaid-container');
    assert.ok(container, ed.preview.innerHTML);
    assert.equal(container.getAttribute('data-code'), source);
    assert.ok(container.querySelector('svg'));
    ed.setViewMode('preview');
    assert.equal(ed.viewMode, 'preview');
    ed.setViewMode('wysiwyg');
    assert.equal(ed.viewMode, 'preview');
    ed.toggleViewMode();
    assert.equal(ed.viewMode, 'edit');
    assert.equal(ed._sessionMdViewMode, 'wysiwyg');
    await ed.saveFile();
    assert.equal(saved.content, source);
  });
});
test('Markdown flowchart and mmd fence aliases use same renderer', async () => {
  await withEditor({}, async (w, ed) => {
    loadUnifiedRenderer(w);
    w.mermaid = { initialize() {}, async run({nodes}) {
      for (const node of nodes) node.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    }};
    const md = ['```flowchart','flowchart LR','A --> B','```','','```mmd','flowchart TD','X --> Y','```','','```flowchart','LR','I --> J','```','','```flowchart','K --> L','```'].join('\n');
    await ed.addTab('alias.md', md, 'C:/work/alias.md');
    assert.equal(ed.preview.querySelectorAll('.mermaid-container svg').length, 4, ed.preview.innerHTML);
    const diagrams = [...ed.preview.querySelectorAll('.mermaid-container')];
    assert.ok(diagrams[2].dataset.code.startsWith('flowchart LR\n'));
    assert.ok(diagrams[3].dataset.code.startsWith('flowchart TD\n'));
    assert.equal(ed.cm.getValue(), md);
  });
});
test('Flowchart structural menu and slash insert template; .mmd inserts without fences', async () => {
  await withEditor({}, async (w, ed) => {
    loadUnifiedRenderer(w);
    assert.ok(w.document.querySelector('.dropdown-item[data-action="insert-flowchart"]'));
    assert.ok(w.document.querySelector('.context-menu-item[data-action="insert-flowchart"]'));
    assert.ok(ed._buildSlashCommands().some(x => x.action === 'insert-flowchart'));
    await ed.addTab('menu.md', '', 'C:/work/menu.md');
    ed.cm.setCursor(0, 0);
    ed.executeMenuAction('insert-flowchart');
    assert.equal(ed.cm.getValue(), '```flowchart\nflowchart LR\n    A[开始] --> B[结束]\n```');
    await ed.addTab('menu.mmd', '', 'C:/work/menu.mmd');
    ed.cm.setCursor(0, 0);
    ed.executeMenuAction('insert-flowchart');
    assert.equal(ed.cm.getValue(), 'flowchart LR\n    A[开始] --> B[结束]');
  });
});
