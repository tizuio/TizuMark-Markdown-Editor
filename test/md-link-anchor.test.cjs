// 跨文档链接带 #锚点：文件名含中文时，渲染结果是百分号编码 + 字面 #。
// 解码后若把 #锚点 留在路径里，会去读「中文.md#模块」从而打不开。
// 运行：node --test test/md-link-anchor.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildEnv, cleanup, delay, waitForEditor } = require('./helpers/app-env.cjs');

const DOC = '# 开头\n\n段落\n\n# 模块\n\n目标正文\n';

function clickLink(w, ed, href) {
  const a = w.document.createElement('a');
  a.setAttribute('href', href);
  a.textContent = href;
  ed.preview.appendChild(a);
  a.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
}

async function waitUntil(fn, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return;
    await delay(20);
  }
}

test('中文文件名 + #锚点：打开的是文件本身，并定位到对应标题', async () => {
  const reads = [];
  const { w } = await buildEnv({
    invokeImpl(cmd, args) {
      if (cmd === 'get_cli_args') return [];
      if (cmd === 'read_bundled_file') throw new Error('not bundled');
      if (cmd === 'read_file') {
        reads.push(args && args.path);
        return DOC;
      }
      return undefined;
    },
  });
  const ed = await waitForEditor(w);
  try {
    ed.activeTab.filePath = 'D:/docs/a.md';
    reads.length = 0;
    // rehype 对非 ASCII 做百分号编码，# 保持字面量
    clickLink(w, ed, '%E4%B8%AD%E6%96%87.md#%E6%A8%A1%E5%9D%97');
    await waitUntil(() => ed.activeTab && ed.activeTab.filePath && ed.activeTab.filePath.includes('中文'));
    assert.equal(ed.activeTab.filePath, 'D:/docs/中文.md', '路径不能包含 #锚点');
    assert.ok(reads.some(p => p === 'D:/docs/中文.md'), 'read_file 应读中文.md，实际：' + JSON.stringify(reads));
    assert.ok(!reads.some(p => p && p.includes('#')), 'read_file 路径不能含 #，实际：' + JSON.stringify(reads));
    await waitUntil(() => ed.cm && ed.cm.getCursor && ed.cm.getCursor().line === 4);
    assert.equal(ed.cm.getCursor().line, 4, '应定位到「# 模块」所在行');
  } finally {
    cleanup(w);
  }
});
