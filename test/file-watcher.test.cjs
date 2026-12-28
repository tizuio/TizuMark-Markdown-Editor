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
    // 本用例按「编辑器可见」口径断言：清掉默认视图可能带来的隐藏类
    const container = w.document.querySelector('.editor-container');
    container.classList.remove('preview-mode', 'editor-collapsed');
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
    const NEW = Array.from({ length: 50 }, (_, i) => 'NEW-' + i).join('\n');
    ed.tabs = [tab];
    ed.activeTabIndex = 0;
    ed.activeTab = tab;
    ed.readFileNormalized = async () => NEW;
    ed.refreshFileMeta = async () => {};
    ed.updatePreview = async () => {};
    ed.updateOutline = () => {};
    ed.updateWordCount = () => {};
    ed.updateTabDisplay = () => {};

    const anchor = { line: 7, offset: 0, text: 'NEW-7', previewLine: 7, previewOffset: -10, cursor: { line: 7, ch: 2, text: 'NEW-7' } };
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

    assert.deepStrictEqual(setValues, [NEW], '应写入磁盘新内容');
    assert.strictEqual(captured, 1, '重载前应捕获一次阅读位置');
    assert.strictEqual(applied, anchor, '重渲染后应还原同一锚点');
    assert.ok(cursorSet, '应还原光标');
    assert.strictEqual(cursorSet.line, 7, '光标行应还原');
    assert.strictEqual(cursorSet.ch, 2, '光标列应还原');
    assert.strictEqual(tab.content, NEW);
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

// 外部在文首插入行后，「第 15 行」已不是原来那段内容：必须按行文本把锚点重定位，
// 否则行号原地不动 = 读者看到的段落被顶走（2026-12-03 用户实测：阅读/源码模式重载后位置不对）。
test('filewatcher: 上方插入行后锚点按行文本重定位（行号 + 预览行 + 光标）', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    const oldLines = Array.from({ length: 100 }, (_, i) => '旧第 ' + i + ' 行');
    oldLines[15] = '锚点目标行';
    const added = Array.from({ length: 20 }, (_, i) => '新增第 ' + i + ' 行');
    const newContent = added.concat(oldLines).join('\n');

    const anchor = {
      line: 15, offset: 10, text: '锚点目标行',
      previewLine: 16, previewOffset: -8, previewTop: 310,
      cursor: { line: 15, ch: 2, text: '锚点目标行' },
    };
    const shift = ed._resolveAnchorShift(anchor, newContent);

    assert.strictEqual(shift, 20, '应按文本匹配算出 +20 行位移');
    assert.strictEqual(anchor.line, 35, '编辑器锚点行应跟随位移');
    assert.strictEqual(anchor.previewLine, 36, '预览块首行应跟随同一位移');
    assert.strictEqual(anchor.cursor.line, 35, '光标行应跟随位移');
    assert.strictEqual(newContent.split('\n')[anchor.line], '锚点目标行', '重定位后仍指向同一段内容');
  }
));

test('filewatcher: 锚点行内容被改写时保留原行号（不误跳到别处重复文本）', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    const lines = Array.from({ length: 50 }, (_, i) => '第 ' + i + ' 行');
    const anchor = { line: 10, text: '已被删除的行', previewLine: 11, cursor: { line: 10, ch: 0, text: '已被删除的行' } };
    const shift = ed._resolveAnchorShift(anchor, lines.join('\n'));
    assert.strictEqual(shift, 0, '找不到同一段文本时不应乱位移');
    assert.strictEqual(anchor.line, 10);
    assert.strictEqual(anchor.previewLine, 11);
    assert.strictEqual(anchor.cursor.line, 10);
  }
));

// 纯阅读模式编辑器被 display:none，getScrollInfo/heightAtLine 全为 0：
// 行锚点必须取自预览首个可见块的首行，否则重载后行号恒为 0（回文首）。
test('filewatcher: 纯阅读模式锚点取预览块首行（编辑器隐藏时行号不为 0）', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    const container = w.document.querySelector('.editor-container');
    container.classList.add('preview-mode');
    try {
      ed.cm.getScrollInfo = () => ({ top: 0, left: 0, height: 0, clientHeight: 0 });
      ed.cm.lineAtHeight = () => 0;
      ed.cm.heightAtLine = () => 0;
      ed.cm.lineCount = () => 100;
      ed.cm.getLine = (l) => (l === 20 ? '第 21 行的正文' : '');
      ed.cm.getCursor = () => ({ line: 0, ch: 0 });
      ed.preview.getBoundingClientRect = () => ({ top: 0 });
      ed.preview.querySelectorAll = () => [{
        getBoundingClientRect: () => ({ top: -20, bottom: 40 }),
        getAttribute: () => '21',
      }];
      ed.preview.scrollTop = 900;

      const anchor = ed._captureReadingAnchor();
      assert.strictEqual(anchor.previewLine, 21, '预览锚点应为首个可见块的首行');
      assert.strictEqual(anchor.line, 20, '行锚点应取该块首行（1-based → 0-based）');
      assert.strictEqual(anchor.text, '第 21 行的正文', '应记录该行文本用于重定位');
    } finally {
      container.classList.remove('preview-mode');
    }
  }
));

// WYSIWYG setValue（整篇替换）会销毁所有行 widget：旧 marks 只剩死节点，
// 增量重键会把这些死标记复用到新块上 → marks 有 N 项但 DOM 无遮罩（整篇停在源码态）。
test('filewatcher: 所见即所得 setValue 重载触发整篇遮罩重建', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    const prevMode = ed.viewMode;
    let rebuilt = 0;
    const prevRender = ed.renderWysiwygMasks;
    ed.renderWysiwygMasks = () => { rebuilt++; };
    ed.viewMode = 'wysiwyg';
    try {
      ed.refreshWysiwygBlocks({ origin: 'setValue', from: { line: 0, ch: 0 }, to: { line: 5, ch: 0 }, text: ['x'], removed: ['y'] });
      await delay(400);
      assert.strictEqual(rebuilt, 1, 'setValue 应触发 renderWysiwygMasks 全量重建');
    } finally {
      ed.viewMode = prevMode;
      ed.renderWysiwygMasks = prevRender;
      if (ed._wysiwygMaskTimer) { clearTimeout(ed._wysiwygMaskTimer); ed._wysiwygMaskTimer = null; }
    }
  }
));

// 回归 #135 交互优化：文件被移动/删除（fileMeta=null）与「外部修改」分为两套状态。
// 缺失时走保留/关闭按钮，不再误报「文件已在外部被修改」或让「重新加载」变成空操作。
test('filewatcher: #135 文件缺失走独立横幅与红色标签，不复用外部修改队列', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    const banner = createBanner(w);
    const tab = { name: 'a.md', filePath: 'C:/moved/a.md', fileMeta: { mtime: 1, size: 10 }, pendingExternalChange: false };
    ed.tabs = [tab];
    ed.activeTabIndex = 0;
    ed._externalQueue = [];
    ed._missingQueue = [];
    let errReported = 0;
    ed.reportError = () => { errReported++; };
    w.TauriApi.fileMeta = async () => null; // 文件已被移走
    w.TauriApi.readFile = async () => { throw new Error('E_NOT_FOUND'); };

    ed.initFileWatcher();
    // 触发一次轮询（guardedPass 已被 setInterval 挂载，这里直接调用暴露的 pass 不可行 →
    // 通过 focus 事件触发 guardedPass，再等微任务完成）
    w.dispatchEvent(new w.Event('focus'));
    await new Promise(r => setTimeout(r, 60));

    assert.strictEqual(tab.fileMissing, true, '文件缺失应标 fileMissing');
    assert.strictEqual(ed._missingQueue.includes(tab), true, '应进入 _missingQueue');
    assert.strictEqual(ed._externalQueue.includes(tab), false, '不进入外部修改队列');
    assert.strictEqual(banner.classList.contains('visible'), true, '应显示缺失横幅');
    assert.strictEqual(banner.dataset.mode, 'missing', '横幅模式应为 missing');
    assert.match(banner.querySelector('.ecb-msg').textContent, /已被移动或删除|moved or deleted/, '文案应明确文件被移动或删除');
    assert.strictEqual(banner.querySelector('.ecb-keep').classList.contains('hidden'), false, '应显示「保留在标签栏」');
    assert.strictEqual(banner.querySelector('.ecb-close').classList.contains('hidden'), false, '应显示「关闭标签页」');
    assert.strictEqual(banner.querySelector('.ecb-reload').classList.contains('hidden'), true, '缺失态不应显示「重新加载」');
    assert.strictEqual(banner.querySelector('.ecb-auto').classList.contains('hidden'), true, '缺失态不应显示「始终自动重载」');
    assert.strictEqual(errReported, 0, '文件缺失属预期场景，不应弹 IO 错误框');
    assert.match(document.querySelector('.tab').className, /file-missing/, '标签应带红色 file-missing 标识');
  }
));

test('filewatcher: 缺失横幅「保留在标签栏」撤提醒但保留红标，且轮询不复现', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    const banner = createBanner(w);
    const tab = { name: 'a.md', filePath: 'C:/moved/a.md', fileMeta: { mtime: 1, size: 10 }, content: 'x', savedContent: 'x' };
    ed.tabs = [tab];
    ed.activeTabIndex = 0;
    ed._externalQueue = [];
    ed._missingQueue = [tab];
    tab.fileMissing = true;
    ed.renderExternalChangeBanner(tab);

    ed.keepMissingTab(tab);

    assert.strictEqual(banner.classList.contains('visible'), false, '横幅应消失');
    assert.strictEqual(tab.fileMissing, true, '保留后仍应标 fileMissing（红标 + 保存须另存为）');
    assert.strictEqual(tab.fileMissingDismissed, true, '应记 dismissed 防轮询重复弹横幅');
    assert.strictEqual(ed._missingQueue.includes(tab), false, '应从待提示队列出队');
    assert.match(document.querySelector('.tab').className, /file-missing/, '标签红标应保留');
    ed.updateExternalChangeBanner();
    assert.strictEqual(banner.classList.contains('visible'), false, '横幅刷新后不应复现');
  }
));

test('filewatcher: 缺失横幅「关闭标签页」经二次确认后真实移除标签并清理队列', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    const banner = createBanner(w);
    const tab = { name: 'a.md', filePath: 'C:/moved/a.md', fileMeta: null, fileMissing: true, content: 'x', savedContent: 'x' };
    ed.tabs = [tab];
    ed.activeTabIndex = 0;
    ed._externalQueue = [];
    ed._missingQueue = [tab];
    ed.renderExternalChangeBanner(tab);

    // 二次确认：先取消 → 标签必须保留且仍在缺失队列
    let confirmArgs = null;
    ed.showConfirmDialog = async (title, message) => { confirmArgs = { title, message }; return false; };
    await ed.closeMissingTab(tab);
    assert.strictEqual(ed.tabs.length, 1, '确认框取消后标签应保留');
    assert.strictEqual(ed._missingQueue.includes(tab), true, '取消后不应从缺失队列出队');
    assert.ok(/已被移动或删除|moved or deleted/.test(confirmArgs.message), '确认文案应说明文件已被移动或删除');
    assert.ok(confirmArgs.message.includes('a.md'), '确认文案应带上文件名');

    // 再确认 → 标签真实移除
    ed.showConfirmDialog = async () => true;
    await ed.closeMissingTab(tab);
    assert.strictEqual(ed.tabs.length, 0, '确认后标签应真实移除');
    assert.strictEqual(ed._missingQueue.includes(tab), false, '应从缺失队列移除');
    assert.strictEqual(banner.classList.contains('visible'), false, '横幅应消失');
  }
));

test('filewatcher: 缺失标签点标签栏 X 关闭同样走二次确认（closeTab 直调）', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    createBanner(w);
    const tab = { name: 'x.md', filePath: 'C:/moved/x.md', fileMeta: null, fileMissing: true, content: 'keep', savedContent: 'keep' };
    ed.tabs = [tab];
    ed.activeTabIndex = 0;
    ed._externalQueue = [];
    ed._missingQueue = [tab];

    // 未修改的缺失标签点 X（closeTab(0)）必须弹确认，取消则不关
    let asked = 0;
    ed.showConfirmDialog = async () => { asked++; return false; };
    await ed.closeTab(0);
    assert.strictEqual(asked, 1, '缺失标签关闭前应弹二次确认');
    assert.strictEqual(ed.tabs.length, 1, '取消后标签应保留');

    ed.showConfirmDialog = async () => true;
    await ed.closeTab(0);
    assert.strictEqual(ed.tabs.length, 0, '确认后标签应移除');
    assert.strictEqual(ed._missingQueue.length, 0, '队列应清理');
  }
));

test('filewatcher: 软件内移动的过期轮询结果不得误报「文件已被移动或删除」', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    const banner = createBanner(w);
    const tab = {
      name: 'a.md', filePath: 'C:/ws/testdemo.md',
      fileMeta: { mtime: 1, size: 10 }, fileMissing: false,
      content: 'x', savedContent: 'x',
    };
    ed.tabs = [tab];
    ed.activeTabIndex = 0;
    ed._externalQueue = [];
    ed._missingQueue = [];
    ed.updateTabDisplay = () => {};
    // 复现竞态：fileMeta 按旧路径发出，await 期间软件内移动把 tab.filePath 换到新路径，
    // 旧路径此刻返回 null（旧位置已没有文件）。过期结果必须作废，否则软件内移动
    // 会误弹「文件已被移动或删除」横幅（真机：screenshot → 根目录方向必现）。
    w.TauriApi.fileMeta = async ({ path }) => {
      if (path === tab.filePath) { tab.filePath = 'C:/ws/screenshots/testdemo.md'; return null; }
      return { mtime: 1, size: 10 };
    };

    ed.initFileWatcher();
    w.dispatchEvent(new w.Event('focus'));
    await new Promise(r => setTimeout(r, 60));
    await new Promise(r => setTimeout(r, 60));

    assert.strictEqual(tab.fileMissing, false, '过期结果不得把软件内移动误判为缺失');
    assert.strictEqual(ed._missingQueue.includes(tab), false, '不得进入缺失队列');
    assert.strictEqual(banner.classList.contains('visible'), false, '不应弹缺失横幅');
    assert.strictEqual(tab.fileMeta && tab.fileMeta.mtime, 1, '过期结果不得污染 fileMeta');
  }
));

test('filewatcher: 文件移回原路径后弹「已恢复」横幅，点重新加载更新内容', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    const banner = createBanner(w);
    const tab = {
      name: 'a.md', filePath: 'C:/moved/a.md', fileMeta: null,
      fileMissing: true, content: 'old', savedContent: 'old',
    };
    ed.tabs = [tab];
    ed.activeTabIndex = 0;
    ed._externalQueue = [];
    ed._missingQueue = [tab];
    ed.updateTabDisplay = () => {};
    w.TauriApi.fileMeta = async () => ({ mtime: 2, size: 3 });
    w.TauriApi.readFile = async () => 'new';

    ed.initFileWatcher();
    w.dispatchEvent(new w.Event('focus'));
    await new Promise(r => setTimeout(r, 60));

    assert.strictEqual(tab.fileMissing, false, '文件回来后应清 fileMissing');
    assert.strictEqual(tab.externalRecovered, true, '应标 externalRecovered');
    assert.strictEqual(banner.dataset.mode, 'recovered', '横幅模式应为 recovered');
    assert.match(banner.querySelector('.ecb-msg').textContent, /已恢复|back at its original path/, '文案应提示文件已恢复');
    await ed.dismissExternalChange(tab, true);
    assert.strictEqual(tab.content, 'new', '点重新加载后内容应更新');
    assert.strictEqual(tab.externalRecovered, false, '重载后清恢复标记');
  }
));

test('filewatcher: 批量「全部保留 / 全部关闭」处理缺失标签', async () => withEditor(
  { captureInitErr: true },
  async (w, ed) => {
    const banner = createBanner(w);
    const a = { name: 'a.md', filePath: 'C:/a.md', fileMeta: null, fileMissing: true, content: 'a', savedContent: 'a' };
    const b = { name: 'b.md', filePath: 'C:/b.md', fileMeta: null, fileMissing: true, content: 'b', savedContent: 'b' };
    ed.tabs = [a, b];
    ed.activeTabIndex = 0;
    ed._externalQueue = [];
    ed._missingQueue = [a, b];
    ed.renderExternalChangeBanner(a);

    ed.keepAllMissingTabs();
    assert.strictEqual(a.fileMissingDismissed, true, 'a 应标记已处理');
    assert.strictEqual(b.fileMissingDismissed, true, 'b 应标记已处理');
    assert.strictEqual(ed._missingQueue.length, 0, '全部保留后队列清空');
    assert.strictEqual(banner.classList.contains('visible'), false, '横幅消失');

    const c = { name: 'c.md', filePath: 'C:/c.md', fileMeta: null, fileMissing: true, content: 'c', savedContent: 'c' };
    const d = { name: 'd.md', filePath: 'C:/d.md', fileMeta: null, fileMissing: true, content: 'd', savedContent: 'd' };
    ed.tabs = [c, d];
    ed.activeTabIndex = 0;
    ed._missingQueue = [c, d];
    // 全部关闭：确认框取消 → 一个都不关
    ed.showConfirmDialog = async () => false;
    await ed.closeAllMissingTabs();
    assert.strictEqual(ed.tabs.length, 2, '批量取消后标签应全部保留');
    // 确认 → 一次确认、全部移除（不逐个弹框）
    let asks = 0;
    ed.showConfirmDialog = async (title, message) => { asks++; assert.ok(message.includes('2'), '批量确认文案应含数量'); return true; };
    await ed.closeAllMissingTabs();
    assert.strictEqual(asks, 1, '全部关闭应只弹一次批量确认');
    assert.strictEqual(ed.tabs.length, 0, '全部关闭后标签清空');
    assert.strictEqual(ed._missingQueue.length, 0, '全部关闭后缺失队列清空');
  }
));
