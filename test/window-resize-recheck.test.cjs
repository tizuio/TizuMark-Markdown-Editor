// 窗口尺寸「停稳体检」回归测试（issue #139 最大化白屏主修）。
//
// 覆盖 layout.js 新增的 initWindowResizeRecheck / scheduleStableRecheck /
// _runStableRecheck / _doStableRecheck：
//   A. resize 事件连发 → 事件静默后才跑一次体检（合并风暴）；纵向分屏才重算宽度
//   B. 分栏拖拽中（body.is-resizing）只标记不动手，结束后补跑
//   C. 组字中让位，组字结束后补做
//   D. 同一尺寸的重复体检不重复做重活（只更新图标/把手）
//
// 说明：jsdom 无真实布局（innerWidth 固定 1024×768、offsetWidth 恒 0），本文件断言
// 「触发链路与闸门」逻辑；真实像素级断言（CM 渲染行覆盖视口）由 release-full-e2e
// 用例 15 覆盖，侧栏收起真实宽度 = 0 由 test/browser/sidebar-collapse-width.test.cjs 覆盖。
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { withEditor, delay } = require('./helpers/app-env.cjs');

const layoutSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'modules', 'layout.js'), 'utf8');
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');

// ---------- 静态接线断言 ----------

test('static: 停稳体检接线完整（app.js 调用 initWindowResizeRecheck，旧 80ms 防抖已移除）', () => {
  assert.ok(/initWindowResizeRecheck\(\)/.test(layoutSrc), 'layout.js 应定义 initWindowResizeRecheck');
  assert.ok(/this\.initWindowResizeRecheck\(\)/.test(appSrc), 'app.js initAppLifecycleEvents 应调用 initWindowResizeRecheck');
  // 旧的 80ms resize 防抖必须移除，否则双入口叠加（事件风暴 + 双重重排）
  assert.ok(!/resizeTimer = setTimeout/.test(appSrc), 'app.js 不应残留旧 resizeTimer 防抖块');
  assert.ok(/onResized/.test(layoutSrc) && /addEventListener\('resize'/.test(layoutSrc),
    '触发源应同时覆盖 Tauri 原生 onResized 与 DOM resize');
  assert.ok(/is-resizing/.test(layoutSrc) && /_recheckPending/.test(layoutSrc),
    '拖拽中应标记待体检而非动手');
  assert.ok(/try \{[\s\S]*prevCanScroll[\s\S]*\} finally \{/.test(layoutSrc),
    '滚动同步抑制必须放在 try/finally（无残留路径）');
});

// ---------- 行为测试 ----------

const SPEED = { _recheckStableMs: 30, _recheckHardCapMs: 180 };

// jsdom 初始是纯预览模式（preview-mode）；_doStableRecheck 对单栏态跳过宽度重算。
// 这里直接改容器类进「双栏态」——只读 classList，不触发真实布局，属测试桩口径。
function enterDualPane(w) {
  const c = w.document.querySelector('.editor-container');
  c.classList.remove('preview-mode', 'wysiwyg-mode', 'text-only', 'editor-collapsed', 'preview-collapsed');
  return c;
}

test('recheck: resize 连发合并成一次体检；纵向分屏重算宽度、横向不重算', async () => {
  await withEditor(async () => {}, async (w, ed) => {
    Object.assign(ed, SPEED);
    enterDualPane(w);
    let applyCount = 0;
    const origApply = ed.applyPreviewPaneWidth.bind(ed);
    ed.applyPreviewPaneWidth = () => { applyCount++; origApply(); };

    // 横向分屏：只重测编辑器，不重算宽度（flex 比例自动跟随）
    ed.settings.splitOrientation = 'horizontal';
    ed._recheckLastWin = null;
    w.dispatchEvent(new w.Event('resize'));
    w.dispatchEvent(new w.Event('resize'));
    w.dispatchEvent(new w.Event('resize'));
    await delay(60);
    assert.strictEqual(applyCount, 0, '横向分屏不应重算预览宽度');

    // 纵向分屏：像素高度依赖窗口高度，需要重算；连发合并为一次
    ed.settings.splitOrientation = 'vertical';
    ed._recheckLastWin = null;
    for (let i = 0; i < 5; i++) w.dispatchEvent(new w.Event('resize'));
    await delay(60);
    assert.strictEqual(applyCount, 1, `纵向分屏连发 5 次 resize 应只重算 1 次（实际 ${applyCount}）`);
  });
});

test('recheck: 拖拽分栏中不动手，拖拽结束补跑', async () => {
  await withEditor(async () => {}, async (w, ed) => {
    Object.assign(ed, SPEED);
    enterDualPane(w);
    let applyCount = 0;
    const origApply = ed.applyPreviewPaneWidth.bind(ed);
    ed.applyPreviewPaneWidth = () => { applyCount++; origApply(); };
    ed.settings.splitOrientation = 'vertical';
    ed._recheckLastWin = null;

    w.document.body.classList.add('is-resizing');
    w.dispatchEvent(new w.Event('resize'));
    await delay(260); // 越过稳定计时 + 硬兜底
    assert.strictEqual(applyCount, 0, '拖拽中体检必须完全不动手');
    assert.strictEqual(ed._recheckPending, true, '拖拽中应标记待体检');

    w.document.body.classList.remove('is-resizing');
    ed.scheduleStableRecheck();
    await delay(120);
    assert.strictEqual(applyCount, 1, '拖拽结束后应补跑体检');
    assert.strictEqual(ed._recheckPending, false, '补跑后待体检标记应清掉');
  });
});

test('recheck: 组字中让位，组字结束后补做', async () => {
  await withEditor(async () => {}, async (w, ed) => {
    Object.assign(ed, SPEED);
    enterDualPane(w);
    let applyCount = 0;
    const origApply = ed.applyPreviewPaneWidth.bind(ed);
    ed.applyPreviewPaneWidth = () => { applyCount++; origApply(); };
    ed.settings.splitOrientation = 'vertical';
    ed._recheckLastWin = null;

    ed._wysiwygComposing = true;
    w.dispatchEvent(new w.Event('resize'));
    await delay(120); // 越过稳定计时 + 硬兜底
    assert.strictEqual(applyCount, 0, '组字中不得重建遮罩/重排（防吞字）');

    ed._wysiwygComposing = false;
    await delay(400); // 静默 300ms 重试链
    assert.strictEqual(applyCount, 1, '组字结束后应补做体检');
  });
});

test('recheck: 同一尺寸重复体检只更新图标/把手，不重复重排', async () => {
  await withEditor(async () => {}, async (w, ed) => {
    Object.assign(ed, SPEED);
    enterDualPane(w);
    let applyCount = 0;
    const origApply = ed.applyPreviewPaneWidth.bind(ed);
    ed.applyPreviewPaneWidth = () => { applyCount++; origApply(); };
    ed.settings.splitOrientation = 'vertical';

    // 首次：尺寸从未记录 → 走重活
    w.dispatchEvent(new w.Event('resize'));
    await delay(60);
    const first = applyCount;
    assert.ok(first >= 1, '首次体检应执行重排');

    // 同一尺寸再来两轮（硬兜底触发第二轮 + 手动第三轮）→ 不再重算
    await delay(200);
    ed.scheduleStableRecheck();
    await delay(260);
    assert.strictEqual(applyCount, first, '同一尺寸的后续体检不应重复重算宽度');
  });
});
