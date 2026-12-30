// 源码模式手动折叠（source-fold.js）：
//   - jsdom 无布局、CM markText collapsed 行为失真（项目铁律），这里只测：
//     ① 记忆纯函数（setFolds/getFolds/clearFor 的路径归一与快照隔离）
//     ② 静态接线（菜单项 / app.js 分发 case / tabs.js 保存恢复清除 / context-menu 动动态钩子）
//   - 真实折叠行为由 test/browser/source-fold.test.cjs 覆盖。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { buildEnv, cleanup, delay } = require('./helpers/app-env.cjs');

async function makeEnv() {
  const { w } = await buildEnv({ captureInitErr: true });
  await delay(200);
  return { w, SF: w.TMSourceFold };
}

test('fold: setFolds/getFolds 按路径记忆，快照是副本', async () => {
  const { w, SF } = await makeEnv();
  try {
    SF.setFolds('C:/ws/a.md', [{ from: 2, to: 5 }]);
    const got = SF.getFolds('C:/ws/a.md');
    // 跨 realm（jsdom）对象不能 deepStrictEqual 直接比，逐字段断言
    assert.strictEqual(got.length, 1);
    assert.strictEqual(got[0].from, 2);
    assert.strictEqual(got[0].to, 5);
    // 改快照不影响记忆
    got[0].from = 99;
    assert.strictEqual(SF.getFolds('C:/ws/a.md')[0].from, 2);
    // 路径归一：反斜杠/大小写同一份记忆
    assert.strictEqual(SF.getFolds('c:/WS/A.md').length, 1);
    void w;
  } finally { cleanup(w); }
});

test('fold: setFolds 空数组/空路径清除记忆', async () => {
  const { w, SF } = await makeEnv();
  try {
    SF.setFolds('C:/ws/a.md', [{ from: 1, to: 2 }]);
    SF.setFolds('C:/ws/a.md', []);
    assert.strictEqual(SF.getFolds('C:/ws/a.md').length, 0, '空数组应清除');
    SF.setFolds('C:/ws/a.md', [{ from: 1, to: 2 }]);
    SF.setFolds('', [{ from: 1, to: 2 }]);
    SF.clearFor('C:/ws/a.md');
    assert.strictEqual(SF.getFolds('C:/ws/a.md').length, 0, 'clearFor 应清除');
    SF.clearFor(''); // 不应抛错
    void w;
  } finally { cleanup(w); }
});

test('fold: foldSelection 缺 cm / 空选区返回 null（防御口径）', async () => {
  const { w, SF } = await makeEnv();
  try {
    assert.strictEqual(SF.foldSelection(null), null);
    const fakeCm = { getSelection: () => '', markText: () => { throw new Error('should not reach'); } };
    assert.strictEqual(SF.foldSelection(fakeCm), null, '空选区不进入 markText');
    void w;
  } finally { cleanup(w); }
});

test('fold: 静态接线（菜单项/分发/tabs 钩子/动态禁用）', async () => {
  const { w } = await makeEnv();
  try {
    // ① 编辑器右键菜单有折叠条目
    const item = w.document.getElementById('ctx-fold-selected');
    assert.ok(item, 'index.html 应有 #ctx-fold-selected 菜单项');
    assert.strictEqual(item.dataset.action, 'fold-selected-lines');
    // ② app.js 分发 case 存在（静态断言源码）
    const appSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
    assert.ok(appSrc.includes("case 'fold-selected-lines'"), 'executeMenuAction 应有 fold-selected-lines case');
    assert.ok(appSrc.includes('TMSourceFold.foldSelection'), 'case 应调用 TMSourceFold.foldSelection');
    assert.ok(appSrc.includes('updateEditorMenuState'), 'app.js 应定义 updateEditorMenuState');
    assert.ok(appSrc.includes("'btn-share'"), 'app.js 应绑定 btn-share');
    assert.ok(appSrc.includes('shareAsZip'), 'app.js 应有 shareAsZip 方法');
    // ③ context-menu.js 打开编辑器菜单时调用动态态钩子
    const cmSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'modules', 'context-menu.js'), 'utf8');
    assert.ok(
      cmSrc.includes("menuId === 'context-menu-editor'") && cmSrc.includes('updateEditorMenuState'),
      'showContextMenu 应对编辑器菜单调用 updateEditorMenuState');
    // ④ tabs.js 三处钩子：切走保存 / 切回恢复 / 关闭清除
    const tabsSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'modules', 'tabs.js'), 'utf8');
    assert.ok(tabsSrc.includes('TMSourceFold.setFolds'), 'switchTab 应保存折叠');
    assert.ok(tabsSrc.includes('TMSourceFold.restoreFor'), 'switchTab 应恢复折叠');
    assert.ok(tabsSrc.includes('TMSourceFold.clearFor'), '关闭标签应清除折叠记忆');
    // ⑤ 分享对话框骨架存在
    assert.ok(w.document.getElementById('share-dialog'), 'index.html 应有 #share-dialog');
    assert.ok(w.document.getElementById('btn-share'), 'index.html 应有 #btn-share');
    void w;
  } finally { cleanup(w); }
});

test('fold: restoreFor 越界段丢弃、合法段走 markText（最小 cm 桩）', async () => {
  const { w, SF } = await makeEnv();
  try {
    SF.setFolds('C:/ws/ok.md', [{ from: 0, to: 1 }, { from: 10, to: 20 }]);
    const calls = [];
    const fakeMark = { on: () => {}, clear: () => {} };
    const fakeCm = {
      lineCount: () => 3,
      getLine: () => 'x',
      markText: (from, to, opts) => { calls.push([from.line, to.line, opts.replacedWith]); return fakeMark; },
    };
    const n = SF.restoreFor(fakeCm, 'C:/ws/ok.md');
    assert.strictEqual(n, 1, '越界段丢弃，只恢复合法段');
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0][0], 0);
    assert.strictEqual(calls[0][1], 1);
    assert.ok(calls[0][2], 'replacedWith widget 应传入');
    void w;
  } finally { cleanup(w); }
});
