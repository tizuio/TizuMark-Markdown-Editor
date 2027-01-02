// 回归：俄语等非拉丁键盘布局下，快捷键应按物理键位 e.code 识别，
// 不能因 e.key 是西里尔字母而拦截 Ctrl+C/V/X/A/Z/Y、漏派发 Ctrl+Shift+` 或录错键位。
const test = require('node:test');
const assert = require('node:assert');

const APP = require('./helpers/app-bundle.cjs').readBundle();

function extractMethod(needle) {
  const sigIdx = APP.indexOf(needle);
  assert.ok(sigIdx !== -1, '应在源码中找到: ' + needle);
  let i = APP.indexOf('{', sigIdx), depth = 0;
  for (; i < APP.length; i++) {
    const c = APP[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) break; }
  }
  const name = needle.split('(')[0].trim();
  return eval('(' + APP.slice(sigIdx, i + 1).replace(new RegExp('^\\s*' + name), 'function ' + name) + ')');
}

const _dispatchGlobalShortcut = extractMethod('_dispatchGlobalShortcut(e) {');
const handleShortcutRecording = extractMethod('handleShortcutRecording(e) {');

function mkEvent(over = {}) {
  return Object.assign({
    ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
    key: '', code: '', _pd: false, _sp: false,
    preventDefault() { this._pd = true; },
    stopPropagation() { this._sp = true; },
  }, over);
}

function mkCtx(lookup = {}) {
  return { globalShortcutLookup: lookup };
}

test('俄语布局 Ctrl+C/V/X/A/Z/Y 放行原生编辑快捷键（不 preventDefault）', () => {
  const cases = [
    ['KeyC', 'с'], ['KeyV', 'м'], ['KeyX', 'ч'],
    ['KeyA', 'ф'], ['KeyZ', 'я'], ['KeyY', 'н'],
  ];
  for (const [code, key] of cases) {
    const e = mkEvent({ ctrlKey: true, key, code });
    _dispatchGlobalShortcut.call(mkCtx({}), e);
    assert.strictEqual(e._pd, false, `Ctrl+${code} 俄语布局应放行原生编辑，不得 preventDefault`);
    assert.strictEqual(e._sp, false, `Ctrl+${code} 俄语布局不应 stopPropagation`);
  }
});

test('俄语布局 Ctrl+Shift+Z 放行重做（不 preventDefault）', () => {
  const e = mkEvent({ ctrlKey: true, shiftKey: true, key: 'Я', code: 'KeyZ' });
  _dispatchGlobalShortcut.call(mkCtx({}), e);
  assert.strictEqual(e._pd, false, 'Ctrl+Shift+Z 应放行原生重做');
  assert.strictEqual(e._sp, false);
});

test('俄语布局 Ctrl+H / Ctrl+S / Ctrl+F 仍正常派发已注册全局快捷键', () => {
  const cases = [['Ctrl+H', 'р', 'KeyH'], ['Ctrl+S', 'ы', 'KeyS'], ['Ctrl+F', 'а', 'KeyF']];
  for (const [combo, key, code] of cases) {
    let n = 0;
    const ctx = mkCtx({ [combo]: () => n++ });
    const e = mkEvent({ ctrlKey: true, key, code });
    _dispatchGlobalShortcut.call(ctx, e);
    assert.strictEqual(n, 1, `${combo} 应派发一次`);
    assert.strictEqual(e._pd, true);
    assert.strictEqual(e._sp, true);
  }
});

test('反引号快捷键按物理键位匹配：俄语 Ё 与 Shift 后 ~ 都能触发 Ctrl+Shift+`', () => {
  for (const [key, note] of [['Ё', '俄语布局'], ['~', 'Shift 后符号']]) {
    let n = 0;
    const ctx = mkCtx({ 'Ctrl+Shift+`': () => n++ });
    const e = mkEvent({ ctrlKey: true, shiftKey: true, key, code: 'Backquote' });
    _dispatchGlobalShortcut.call(ctx, e);
    assert.strictEqual(n, 1, `${note}（key=${key}, code=Backquote）应命中 Ctrl+Shift+\``);
    assert.strictEqual(e._pd, true);
    assert.strictEqual(e._sp, true);
  }
});

test('录制快捷键按物理键位记录：俄语 Ctrl+S 录制为 Ctrl+S 而非 Ctrl+Ы', () => {
  const ctx = {
    recordingAction: 'saveFile',
    shortcuts: { saveFile: { key: '', label: '保存' } },
    shortcutScheme: 'default',
    findDuplicateShortcut() { return null; },
    findBuiltinShortcut() { return null; },
    showToast() {},
    renderShortcutsList() {},
  };
  const e = mkEvent({ ctrlKey: true, key: 'ы', code: 'KeyS' });
  const handled = handleShortcutRecording.call(ctx, e);
  assert.strictEqual(handled, true);
  assert.strictEqual(ctx.shortcuts.saveFile.key, 'Ctrl+S', '俄语布局录制的 Ctrl+S 应存为物理键位 Ctrl+S');
});

test('录制快捷键按物理键位记录：Ctrl+Shift+5 不因 Shift 记成 Ctrl+Shift+%', () => {
  const ctx = {
    recordingAction: 'strikethrough',
    shortcuts: { strikethrough: { key: '', label: '删除线' } },
    shortcutScheme: 'default',
    findDuplicateShortcut() { return null; },
    findBuiltinShortcut() { return null; },
    showToast() {},
    renderShortcutsList() {},
  };
  const e = mkEvent({ ctrlKey: true, shiftKey: true, key: '%', code: 'Digit5' });
  const handled = handleShortcutRecording.call(ctx, e);
  assert.strictEqual(handled, true);
  assert.strictEqual(ctx.shortcuts.strikethrough.key, 'Ctrl+Shift+5');
});

const { buildEnv, cleanup, waitForEditor } = require('./helpers/app-env.cjs');

test('端到端：俄语布局 Ctrl+C 在编辑器内不被全局拦截，原生复制可用', async () => {
  const { w } = await buildEnv({ captureInitErr: true });
  await waitForEditor(w);
  try {
    const ed = w.editor;
    const inner = ed.cm.getWrapperElement().querySelector('.CodeMirror-code') || ed.cm.getWrapperElement();
    const ev = new w.KeyboardEvent('keydown', {
      key: 'с', code: 'KeyC', ctrlKey: true, bubbles: true, cancelable: true,
    });
    inner.dispatchEvent(ev);
    assert.strictEqual(ev.defaultPrevented, false, '俄语布局 Ctrl+C 不应被全局捕获处理器 preventDefault');
  } finally { cleanup(w); }
});

test('端到端：俄语布局文件树焦点下 Ctrl+C 仍复制文件树节点', async () => {
  const { w } = await buildEnv({ captureInitErr: true });
  await waitForEditor(w);
  try {
    const ed = w.editor;
    ed._fileTreeCtx = { path: '/root/a.md', isDir: false, nodeEl: null };
    let copied = 0;
    ed.fileTreeCopy = () => { copied++; };
    const ev = new w.KeyboardEvent('keydown', {
      key: 'с', code: 'KeyC', ctrlKey: true, bubbles: true, cancelable: true,
    });
    w.document.body.dispatchEvent(ev);
    assert.strictEqual(copied, 1, '俄语布局 Ctrl+C 应触发 fileTreeCopy');
    assert.strictEqual(ev.defaultPrevented, true);
  } finally { cleanup(w); }
});
