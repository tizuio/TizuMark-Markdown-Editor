// 外部文件变更检测测试：file_meta 刷新 / 队列 / 横幅 / 重载 / 忽略
// 使用 withEditor 串行化，避免 node:test 并发子测试互相踩踏共享的 global.window/document。
const test = require('node:test');
const assert = require('node:assert');
const { withEditor, delay } = require('./helpers/app-env.cjs');

function createBanner(w) {
  // index.html 已内置 #external-change-banner，必须复用（自建元素不会被 getElementById 返回）
  const existing = w.document.getElementById('external-change-banner');
  if (existing) return existing;
  const b = w.document.createElement('div');
  b.id = 'external-change-banner';
  for (const c of ['ecb-name', 'ecb-msg', 'ecb-reload', 'ecb-ignore', 'ecb-reload-all', 'ecb-ignore-all']) {
    const e = w.document.createElement('span');
    e.className = c;
    b.appendChild(e);
  }
  w.document.body.appendChild(b);
  return b;
}

test('filewatcher: refreshFileMeta 更新 tab.fileMeta', async () => withEditor(
  { captureInitErr: true, invokeImpl: async (cmd) => (cmd === 'file_meta' ? { mtime: 123, size: 456 } : undefined) },
  async (w, ed) => {
    const tab = { filePath: 'C:/a.md' };
    await ed.refreshFileMeta(tab);
    assert.deepStrictEqual(tab.fileMeta, { mtime: 123, size: 456 });
    const tab2 = {};
    await ed.refreshFileMeta(tab2);
    assert.strictEqual(tab2.fileMeta, null, '无 filePath 应为 null');
  }
));

test('filewatcher: enqueueExternalChange 入队并显示变更横幅', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    ed.updateTabDisplay = () => {};
    const banner = createBanner(w);
    const tab = { filePath: 'C:/a.md', name: 'a.md' };
    ed.tabs = [tab]; ed.activeTabIndex = 0;
    ed.enqueueExternalChange(tab);
    assert.ok(tab.pendingExternalChange, '应标记待处理变更');
    assert.ok(ed._externalQueue.includes(tab), '应入队');
    assert.ok(banner.classList.contains('visible'), '横幅应显示');
    assert.strictEqual(banner.querySelector('.ecb-name').textContent, 'a.md');
  }
));

test('filewatcher: dismissExternalChange(false) 出队并清除标记', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    ed.updateTabDisplay = () => {};
    ed.updateExternalChangeBanner = () => {};
    const tab = { filePath: 'C:/a.md' };
    ed.enqueueExternalChange(tab);
    await ed.dismissExternalChange(tab, false);
    assert.ok(!ed._externalQueue.includes(tab));
    assert.strictEqual(tab.pendingExternalChange, false);
  }
));

test('filewatcher: reloadAllExternalChanges 重载并清空队列', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    ed.updateTabDisplay = () => {};
    ed.updateExternalChangeBanner = () => {};
    ed.reloadTabFromDisk = async () => {};
    const t1 = { filePath: 'C:/a.md' };
    const t2 = { filePath: 'C:/b.md' };
    ed.enqueueExternalChange(t1); ed.enqueueExternalChange(t2);
    await ed.reloadAllExternalChanges();
    assert.strictEqual(ed._externalQueue.length, 0, '队列应清空');
  }
));

test('filewatcher: ignoreAllExternalChanges 忽略全部并清空队列', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    ed.updateTabDisplay = () => {};
    ed.updateExternalChangeBanner = () => {};
    ed.refreshFileMeta = async () => {};
    const t1 = { filePath: 'C:/a.md' };
    const t2 = { filePath: 'C:/b.md' };
    ed.enqueueExternalChange(t1); ed.enqueueExternalChange(t2);
    ed.ignoreAllExternalChanges();
    assert.strictEqual(ed._externalQueue.length, 0);
    assert.strictEqual(t1.pendingExternalChange, false);
    assert.strictEqual(t2.pendingExternalChange, false);
  }
));

// 外部改动常导致上方内容变长/变短：重载后必须按「行锚点」而不是像素还原阅读位置，
// 否则视口会被甩到别的段落（旧实现 reloadTabFromDisk 完全不做还原，直接回文首）。
test('filewatcher: 阅读位置按行锚点捕获与还原（编辑器 + 预览）', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    const cm = ed.cm;
    cm.getScrollInfo = () => ({ top: 310, left: 0, height: 5000, clientHeight: 500 });
    cm.lineAtHeight = () => 15;
    cm.heightAtLine = (l) => l * 20;
    cm.lineCount = () => 100;
    cm.getCursor = () => ({ line: 15, ch: 3 });
    const scrollTo = [];
    cm.scrollTo = (l, t) => scrollTo.push({ l, t });

    let anchorTop = -40;
    const anchorEl = {
      // 高度 60、顶部 -40：元素与视口顶重叠（底部在视口内），才是「首个可见元素」
      getBoundingClientRect: () => ({ top: anchorTop, bottom: anchorTop + 60 }),
      getAttribute: () => '15',
    };
    ed.preview.getBoundingClientRect = () => ({ top: 0 });
    ed.preview.querySelectorAll = () => [anchorEl];
    ed.preview.querySelector = () => anchorEl;
    ed.preview.scrollTop = 400;

    const anchor = ed._captureReadingAnchor();
    assert.strictEqual(anchor.line, 15, '应记录视口顶所在源码行');
    assert.strictEqual(anchor.offset, 10, '应记录该行已经滚过的像素（310 - 15*20）');
    assert.strictEqual(anchor.cursor.line, 15, '应记录光标行');
    assert.strictEqual(anchor.cursor.ch, 3, '应记录光标列');
    assert.strictEqual(anchor.previewLine, 15, '应以视口内首个 data-source-line 元素为预览锚点');
    assert.strictEqual(anchor.previewOffset, -40);

    anchorTop = -60; // 重载后上方内容变长，同一元素上移 20px
    ed._applyReadingAnchor(anchor);
    assert.strictEqual(scrollTo[scrollTo.length - 1].t, 310, '编辑器应按「行高 + 行内偏移」还原');
    assert.strictEqual(ed.preview.scrollTop, 380, '预览应按锚点元素位移补偿（400 + (-60 - -40)）');
  }
));

test('filewatcher: reloadTabFromDisk 重载后还原阅读位置与光标', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    const tab = { name: 'a.md', filePath: 'C:/a.md', content: 'OLD', savedContent: 'OLD', pendingExternalChange: true };
    ed.tabs = [tab];
    ed.activeTabIndex = 0;
    ed.activeTab = tab;
    ed.readFileNormalized = async () => 'NEW';
    ed.refreshFileMeta = async () => {};
    ed.updatePreview = async () => {};
    ed.updateOutline = () => {};
    ed.updateWordCount = () => {};
    ed.updateTabDisplay = () => {};

    const anchor = { line: 7, offset: 0, previewLine: 7, previewOffset: -10, cursor: { line: 7, ch: 2 } };
    let captured = 0;
    let applied = null;
    ed._captureReadingAnchor = () => { captured++; return anchor; };
    ed._applyReadingAnchor = (a) => { applied = a; };

    const setValues = [];
    let cursorSet = null;
    ed.cm.setValue = (v) => setValues.push(v);
    ed.cm.setCursor = (p) => { cursorSet = p; };
    ed.cm.lineCount = () => 50;

    await ed.reloadTabFromDisk(tab);

    assert.deepStrictEqual(setValues, ['NEW'], '应写入磁盘新内容');
    assert.strictEqual(captured, 1, '重载前应捕获一次阅读位置');
    assert.strictEqual(applied, anchor, '重渲染后应还原同一锚点');
    assert.ok(cursorSet, '应还原光标');
    assert.strictEqual(cursorSet.line, 7, '光标行应还原');
    assert.strictEqual(cursorSet.ch, 2, '光标列应还原');
    assert.strictEqual(tab.content, 'NEW');
    assert.strictEqual(tab.pendingExternalChange, false);
  }
));

// WYSIWYG 重载时序回归：setValue 撤销遮罩 → 文档变矮 → 浏览器把 scrollTop 夹到 0，
// 单次还原必然被击穿（真实表现为「重载后回到文首」）。此处模拟前两轮被夹回 0，
// 断言还原会收敛重试并最终落到目标行。
test('filewatcher: 还原被遮罩重建夹回 0 后会收敛重试到目标位置', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    const cm = ed.cm;
    let scrollTopNow = 400;
    cm.getScrollInfo = () => ({ top: scrollTopNow, left: 0, height: 5000, clientHeight: 500 });
    cm.lineAtHeight = () => 15;
    cm.heightAtLine = (l) => l * 20;
    cm.lineCount = () => 100;
    cm.getCursor = () => ({ line: 15, ch: 0 });
    ed.preview.getBoundingClientRect = () => ({ top: 0 });
    ed.preview.querySelectorAll = () => [];
    ed.preview.querySelector = () => null;
    ed.preview.scrollTop = 0;

    const calls = [];
    cm.scrollTo = (l, t) => {
      calls.push(t);
      // 前两轮模拟「遮罩缺位 → 可滚动高度不足 → 夹回文首」
      scrollTopNow = calls.length <= 2 ? 0 : t;
    };

    ed._applyReadingAnchor({ line: 15, offset: 10, previewLine: null, previewOffset: 0, previewTop: 0, cursor: { line: 15, ch: 0 } });
    assert.strictEqual(calls.length, 1, '应立刻尝试还原一次');

    await delay(700);
    assert.ok(calls.length >= 3, '被夹回后应收敛重试而非停在文首');
    assert.strictEqual(scrollTopNow, 310, '最终应落到「行高 15*20 + 行内偏移 10」');
  }
));
