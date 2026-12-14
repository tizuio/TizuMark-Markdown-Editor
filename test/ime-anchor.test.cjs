/**
 * issue #113 回归：窗口移动/缩放后 WebView2 IME 候选框失锚护栏
 *
 * 根因：窗口几何变化后 Chromium 侧缓存的 caret 矩形过期，输入法拿不到有效锚点 →
 *       候选框回落到屏幕左上角；ALT+TAB（真实焦点转移）后恢复。
 * 修法：窗口稳住后 blur → 60ms → focus + 还原选区/滚动，逼渲染进程重发 TextInputState。
 *
 * 无效手段（同栈实测，本测试逐条设防）：只 focus、同步 blur+focus、setTimeout(0)、
 *   仅移动 DOM 选区。必须「先 blur + 跨帧间隔 + 再 focus」。
 *
 * 独立 jsdom harness：直接 w.eval 模块源码，用最小 cm/Tauri stub，避免污染 app-env 共享环境。
 */
const test = require('node:test');
const assert = require('node:assert');
const { JSDOM } = require('jsdom');
const fs = require('fs');
const path = require('path');

const MODULE_SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'modules', 'ime-anchor.js'), 'utf8');
const WIN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36';
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeHarness(opts = {}) {
  const ua = opts.userAgent || WIN_UA;
  const dom = new JSDOM('<!doctype html><html><body><input id="field"></body></html>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const w = dom.window;
  Object.defineProperty(w.navigator, 'userAgent', { value: ua, configurable: true });

  const field = w.document.getElementById('field');
  const calls = { blur: 0, focus: 0, setCursor: [], scrollTo: [], compositionEndListeners: 0 };
  const origBlur = field.blur.bind(field);
  field.blur = () => { calls.blur++; origBlur(); };
  // compositionend 用原生 addEventListener；统计 listener 数（包装一层计数）
  const origAdd = field.addEventListener.bind(field);
  field.addEventListener = (type, fn, ...rest) => {
    if (type === 'compositionend') calls.compositionEndListeners++;
    return origAdd(type, fn, ...rest);
  };

  const cm = {
    getInputField: () => field,
    getCursor: () => ({ line: 3, ch: 5 }),
    getScrollInfo: () => ({ left: 7, top: 100 }),
    setCursor: (c) => calls.setCursor.push(c),
    scrollTo: (l, t) => calls.scrollTo.push([l, t]),
    focus: () => { calls.focus++; },
  };

  let movedCb = null;
  let resizedCb = null;
  w.TauriApi = {
    currentWindow: () => ({
      onMoved: (cb) => { movedCb = cb; return Promise.resolve(() => {}); },
      onResized: (cb) => { resizedCb = cb; return Promise.resolve(() => {}); },
    }),
  };

  w.eval(MODULE_SRC);
  const ed = { cm, _wysiwygComposing: false };
  if (opts.focused !== false) field.focus();
  w.TMImeAnchor.mixin.initImeAnchor.call(ed);

  return {
    w, ed, field, calls,
    fireMoved: () => { if (movedCb) movedCb(); },
    fireResized: () => { if (resizedCb) resizedCb(); },
    fireDomResize: () => w.dispatchEvent(new w.Event('resize')),
    fireCompositionEnd: () => field.dispatchEvent(new w.Event('compositionend')),
    setComposing: (v) => { ed._wysiwygComposing = v; },
    dispose: () => { if (ed._imeAnchorDispose) ed._imeAnchorDispose(); },
    hasTauriSub: () => !!(movedCb && resizedCb),
    close: () => dom.window.close(),
  };
}

test('ime-anchor: 仅 Windows 生效，非 Windows 不订阅任何事件', async () => {
  const h = makeHarness({ userAgent: MAC_UA });
  try {
    assert.strictEqual(h.hasTauriSub(), false, '非 Windows 不应订阅 Tauri onMoved/onResized');
    h.fireMoved();
    h.fireDomResize();
    await sleep(200);
    assert.strictEqual(h.calls.blur, 0, '非 Windows 不应触发 blur');
    assert.strictEqual(h.calls.focus, 0, '非 Windows 不应触发 focus');
    assert.strictEqual(h.ed._imeAnchorDispose, undefined, '非 Windows 不应挂 dispose');
  } finally { h.close(); }
});

test('ime-anchor: 窗口移动 → blur → 60ms → focus + 还原选区/滚动', async () => {
  const h = makeHarness();
  try {
    assert.strictEqual(h.hasTauriSub(), true, 'Windows 应订阅 onMoved + onResized');
    h.fireMoved();
    // 120ms 防抖内不应动作
    await sleep(50);
    assert.strictEqual(h.calls.blur, 0, '防抖窗口内不应 blur');
    // 防抖到点：blur 发生，focus 还没到（60ms 间隔未到）
    await sleep(100); // 累计 150ms
    assert.strictEqual(h.calls.blur, 1, '防抖后应 blur 一次');
    assert.strictEqual(h.calls.focus, 0, 'blur 后 60ms 内不应 focus（跨帧间隔是有效性的关键）');
    // 再等到 focus
    await sleep(90); // 累计 240ms
    assert.strictEqual(h.calls.focus, 1, 'blur 后 60ms 应 focus 一次');
    assert.deepStrictEqual(h.calls.setCursor[0], { line: 3, ch: 5 }, '应还原光标选区');
    assert.deepStrictEqual(h.calls.scrollTo[0], [7, 100], '应还原滚动位置');
  } finally { h.close(); }
});

test('ime-anchor: 防抖——连续多次移动只重锚一次', async () => {
  const h = makeHarness();
  try {
    h.fireMoved();
    await sleep(40);
    h.fireMoved();
    await sleep(40);
    h.fireResized();
    await sleep(40);
    h.fireDomResize();
    await sleep(220);
    assert.strictEqual(h.calls.blur, 1, '120ms 内的多次几何变化应合并成一次重锚');
    assert.strictEqual(h.calls.focus, 1, '应只 focus 一次');
  } finally { h.close(); }
});

test('ime-anchor: 组字中不打断，pending 到 compositionend 补做', async () => {
  const h = makeHarness();
  try {
    h.setComposing(true);
    h.fireMoved();
    await sleep(200);
    assert.strictEqual(h.calls.blur, 0, '组字中不应 blur（否则吞掉半截拼音）');
    // compositionend 到来 —— 编辑器已在原生监听器里把 _wysiwygComposing 置 false
    h.setComposing(false);
    h.fireCompositionEnd();
    await sleep(240);
    assert.strictEqual(h.calls.blur, 1, 'compositionend 后应补做一次 blur');
    assert.strictEqual(h.calls.focus, 1, '补做应包含 focus');
  } finally { h.close(); }
});

test('ime-anchor: 焦点不在编辑器时安全空操作', async () => {
  const h = makeHarness({ focused: false });
  try {
    h.fireMoved();
    await sleep(240);
    assert.strictEqual(h.calls.blur, 0, '焦点不在编辑器不应 blur（不抢别的控件焦点）');
    assert.strictEqual(h.calls.focus, 0, '焦点不在编辑器不应 focus');
  } finally { h.close(); }
});

test('ime-anchor: dispose 后退订，不再响应几何变化', async () => {
  const h = makeHarness();
  try {
    h.dispose();
    assert.strictEqual(h.ed._imeAnchorDispose, null, 'dispose 应清空自身引用');
    h.fireMoved();
    h.fireDomResize();
    await sleep(240);
    assert.strictEqual(h.calls.blur, 0, 'dispose 后不应再重锚');
    assert.strictEqual(h.calls.focus, 0, 'dispose 后不应再 focus');
  } finally { h.close(); }
});
