// Mermaid 大文件不被切分回归：PR #123 新增 isMermaidFile 分支，纯 Mermaid 文档
// 即使超过 5000 行/4MB 也不应走「Markdown 滑动窗口」切片——图表文本不可分。
// 此前 preview-post.test.cjs 未构造超大 mermaid 文件，该分支无测试覆盖。
const test = require('node:test');
const assert = require('node:assert/strict');
const { withEditor } = require('./helpers/app-env.cjs');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const BIG = Array.from({ length: 6000 }, (_, i) => `graph TD; A${i}-->B${i};`).join('\n');

async function openMermaidTab(ed, content) {
  await ed.addTab('huge.mmd', content, 'C:/huge.mmd');
  assert.equal(ed.activeTab.kind, 'mermaid', '新增的 .mmd 应归类为 mermaid');
}

test('超大 Mermaid 文档不触发滑动窗口切片', async () => {
  await withEditor({}, async (w, ed) => {
    await openMermaidTab(ed, BIG);
    ed.setViewMode('preview');

    await ed.updatePreview();
    await delay(50);

    assert.equal(ed._previewTruncated, false, 'mermaid 大文件不应标记 _previewTruncated');
    assert.equal(ed.previewWindow, null, 'mermaid 大文件不应建立 previewWindow 切片');
    assert.equal(ed._previewSliceOffset, 0, 'mermaid 大文件切片偏移应为 0');
    assert.equal(ed._previewVirtual, false, 'mermaid 大文件不应进入虚拟滚动');
  });
});

test('超大 Mermaid 文档整段进入预览 HTML，含首尾节点', async () => {
  await withEditor({}, async (w, ed) => {
    await openMermaidTab(ed, BIG);
    ed.setViewMode('preview');
    await ed.updatePreview();
    await delay(50);

    const html = ed.preview.innerHTML;
    assert.match(html, /language-mermaid/, '应渲染为 mermaid 代码块');
    assert.match(html, /A0--&gt;B0/, '应保留首行节点（未从中间切片）');
    assert.match(html, /A5999--&gt;B5999/, '应保留末行节点（整段进入预览）');
  });
});

test('普通 Markdown 大文件仍走切片（确保 mermaid 分支不是误关全体切片）', async () => {
  await withEditor({}, async (w, ed) => {
    // 6000 行普通 markdown，超过 MAX_PREVIEW_LINES=5000，应切片
    const md = Array.from({ length: 6000 }, (_, i) => `line ${i} text`).join('\n');
    await ed.addTab('huge.md', md, 'C:/huge.md');
    assert.equal(ed.activeTab.kind, 'markdown');
    ed.setViewMode('preview');

    await ed.updatePreview();
    await delay(50);

    assert.equal(ed._previewTruncated, true, '普通 markdown 大文件仍应切片');
    assert.ok(ed.previewWindow, '普通 markdown 大文件应有 previewWindow');
  });
});
