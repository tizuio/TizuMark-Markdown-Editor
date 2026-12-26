/**
 * 真实 Chrome 回归：WYSIWYG 实时预览下表格行/列增删改走右键菜单
 * （2026-12-26 用户要求：悬停 × 删除按钮已移除）。
 *
 * 为什么必须用浏览器：jsdom 无布局引擎与真实右键/菜单交互，测不出
 * 「右键落点 → contextmenu 记录目标行/列 → 菜单项点击 → 整块回写」这条链路。
 *
 * 覆盖：
 *  ① 右键单元格 → _wysiwygCtxTable 记录目标行/列 + 编辑器右键菜单弹出、表格操作可用
 *  ② 菜单点「删除当前行」→ 回写源码删掉本行
 *  ③ 菜单点「删除当前列」→ 回写源码删掉整列
 *  ④ 右键表头行 → 「在上方插入行/删除当前行」禁用、「在下方插入行」可用
 *  ⑤ 菜单点「在下方插入行」→ 新空行回写（A 方案：6 项全可用）
 *  ⑥ 右键表格外 → 「表格操作」入口整体禁用
 *
 * 运行：scripts/run-tests.cjs 的 browser/ 分支自动拉起 dev-server(1420) + NODE_PATH。
 * 缺 Chrome / puppeteer-core 时按本地范式优雅 SKIP。
 */
'use strict';
const fs = require('fs');

const CHROME_PATH = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL = 'http://localhost:1420/';

try {
  require('puppeteer-core');
} catch (_) {
  console.log('SKIP: puppeteer-core 不可用（浏览器回归测试需系统 Chrome + puppeteer-core，属本地范式）。');
  process.exit(0);
}
if (!fs.existsSync(CHROME_PATH)) {
  console.log('SKIP: 未找到系统 Chrome：' + CHROME_PATH);
  process.exit(0);
}
const puppeteer = require('puppeteer-core');

const TABLE = '| 列1 | 列2 | 列3 |\n| --- | --- | --- |\n| a1 | a2 | a3 |\n| b1 | b2 | b3 |\n| c1 | c2 | c3 |';

const TauriMock = `
(function(){
  try { localStorage.setItem('tizumark-eula-accepted','true'); } catch(e){}
  window.__TAURI__ = {
    core: {
      invoke: async function(cmd, args){
        args = args || {};
        if (cmd === 'read_bundled_file') return { content: args.filename === 'demo.md' ? '# demo\\n' : '' };
        if (cmd === 'read_file') return '# demo\\n';
        if (cmd === 'get_version') return '0.0.0-test';
        if (String(cmd).includes('updater')) return null;
        return null;
      }, Channel: class {}
    },
    event: { listen: function(){ return Promise.resolve(function(){}); } },
    window: { getCurrentWindow: function(){ return { unminimize(){}, show(){}, setFocus(){}, close(){} }; } },
    app: { getVersion: function(){ return Promise.resolve('0.0.0-test'); } },
    path: { resourceDir: function(){ return Promise.resolve('C:\\\\fake'); } },
    shell: { open: function(){ return Promise.resolve(); } }, webview: {}
  };
})();
`;

function assert(name, cond, detail) {
  if (cond) {
    console.log(`  ✅ PASS  ${name}` + (detail ? `  (${detail})` : ''));
    return true;
  }
  console.log(`  ❌ FAIL  ${name}` + (detail ? `  (${detail})` : ''));
  return false;
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  let pass = 0, fail = 0;
  const bump = (ok) => { ok ? pass++ : fail++; };

  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH, headless: true, protocolTimeout: 300000,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--window-size=1400,900'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 900 });
  await page.evaluateOnNewDocument(TauriMock);
  await page.goto(URL, { waitUntil: 'networkidle2', timeout: 30000 });
  await page.waitForFunction('window.editor && window.editor.cm && window.editor.preview', { timeout: 20000 });

  // 真实 UI 切到实时预览（WYSIWYG）——2026-12-26 tab 化后三 tab 常驻可见，直接点目标 tab
  await page.click('#btn-view-wysiwyg');
  await page.waitForFunction("window.editor.viewMode === 'wysiwyg'", { timeout: 15000 });

  // 注入表格，光标落在表格外 → 表格块出渲染态遮罩
  await page.evaluate((text) => {
    const e = window.editor;
    e.cm.setValue(text + '\n\n正文段落');
    e.cm.setCursor({ line: 7, ch: 0 });
    if (e.setWysiwygActiveBlock) e.setWysiwygActiveBlock(-1);
    if (e.refreshWysiwygBlocks) e.refreshWysiwygBlocks();
    if (e.renderWysiwygMasks) e.renderWysiwygMasks();
  }, TABLE);
  await page.waitForFunction("document.querySelector('.wysiwyg-table-wrap')", { timeout: 8000 });
  await sleep(200);

  await page.evaluate(() => {
    window.__OP_CALLS__ = [];
    const e = window.editor;
    const orig = e._wysiwygTableOp;
    e._wysiwygTableOp = function(op, ctx) {
      window.__OP_CALLS__.push([op, ctx ? { rowIdx: ctx.rowIdx, colIdx: ctx.colIdx } : null]);
      return orig.apply(this, arguments.length === 2 ? [op, ctx] : arguments);
    };
  });

  // 取某格中心坐标（渲染表不含分隔行 tr：tr[0]=表头、tr[1]=a1 行；children[i] 为第 i 列）
  const cellCenter = (trIdx, colIdx) => page.evaluate(({ trIdx, colIdx }) => {
    const tr = document.querySelectorAll('.wysiwyg-table-wrap table tr')[trIdx];
    const r = tr.children[colIdx].getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, { trIdx, colIdx });

  // 右键某格 → 打开菜单 → 悬停「表格操作」→ 返回子菜单里目标项的状态（不点击）
  const openTableSubmenu = async (trIdx, colIdx) => {
    const c = await cellCenter(trIdx, colIdx);
    await page.mouse.click(c.x, c.y, { button: 'right' });
    await sleep(150);
    await page.waitForFunction("!document.getElementById('context-menu-editor').classList.contains('hidden')", { timeout: 5000 });
    const trig = await page.evaluate(() => {
      const t = document.getElementById('ctx-table-trigger');
      const r = t.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: t.classList.contains('disabled') };
    });
    await page.mouse.move(trig.x, trig.y);
    await sleep(200);
    return page.evaluate((action) => {
      const menu = document.getElementById('ctx-table');
      const item = menu.querySelector(`.context-menu-item[data-action="${action}"]`);
      const r = item.getBoundingClientRect();
      return {
        visible: !menu.classList.contains('hidden'),
        itemDisabled: item.classList.contains('disabled'),
        item: { x: r.left + r.width / 2, y: r.top + r.height / 2 },
        ctx: window.editor._wysiwygCtxTable
          ? { rowIdx: window.editor._wysiwygCtxTable.rowIdx, colIdx: window.editor._wysiwygCtxTable.colIdx }
          : null,
        triggerDisabled: document.getElementById('ctx-table-trigger').classList.contains('disabled'),
      };
    }, 'table-delete-row');
  };

  const clickMenuItem = async (item) => {
    await page.mouse.click(item.x, item.y);
    await sleep(300);
  };

  // ① 右键 a2（tr1/col1）：目标记录 + 菜单弹出 + 子菜单可用
  let st = await openTableSubmenu(1, 1);
  bump(assert('右键单元格：_wysiwygCtxTable 记录本行本列（trIdx 即行号）',
    st.ctx && st.ctx.rowIdx === 1 && st.ctx.colIdx === 1, JSON.stringify(st.ctx)));
  bump(assert('右键单元格：编辑器右键菜单弹出且表格操作入口可用',
    st.visible && !st.triggerDisabled, `triggerDisabled=${st.triggerDisabled}`));
  bump(assert('右键数据行：「删除当前行」可用', st.visible && !st.itemDisabled, `disabled=${st.itemDisabled}`));

  // ② 点「删除当前行」→ 回写源码删掉 a1 行
  await clickMenuItem(st.item);
  const afterRow = await page.evaluate(() => ({ calls: window.__OP_CALLS__, value: window.editor.cm.getValue() }));
  bump(assert('菜单删除行：调用 deleteRow(rowIdx=1) 且源码删掉 a1 行保留 b1/c1',
    JSON.stringify(afterRow.calls) === JSON.stringify([['deleteRow', { rowIdx: 1, colIdx: 1 }]]) &&
    !afterRow.value.includes('| a1 |') && afterRow.value.includes('| b1 |') && afterRow.value.includes('| c1 |'),
    JSON.stringify(afterRow.calls)));

  // ③ 右键 b2（现 tr1/col1）→「删除当前列」→ 删掉第 2 列
  st = await openTableSubmenu(1, 1);
  const delCol = await page.evaluate(() => {
    const it = document.querySelector('#ctx-table .context-menu-item[data-action="table-delete-col"]');
    const r = it.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: it.classList.contains('disabled') };
  });
  bump(assert('右键数据行：「删除当前列」可用（3 列表格）', st.visible && !delCol.disabled, `disabled=${delCol.disabled}`));
  await clickMenuItem(delCol);
  const afterCol = await page.evaluate(() => ({ calls: window.__OP_CALLS__, value: window.editor.cm.getValue() }));
  bump(assert('菜单删除列：调用 deleteCol(colIdx=1) 且源码删掉第 2 列',
    afterCol.calls[1] && afterCol.calls[1][0] === 'deleteCol' && afterCol.calls[1][1].colIdx === 1 &&
    !afterCol.value.includes('列2') && !afterCol.value.includes('b2') && !afterCol.value.includes('c2') &&
    afterCol.value.includes('列3') && afterCol.value.includes('b3') && afterCol.value.includes('c3'),
    JSON.stringify(afterCol.calls[1]) + '\n源码: ' + afterCol.value.trim()));

  // ④ 右键表头行（tr0/col0）：删行/上方插行禁用、下方插行可用
  st = await openTableSubmenu(0, 0);
  const hdrState = await page.evaluate(() => {
    const q = (a) => document.querySelector(`#ctx-table .context-menu-item[data-action="${a}"]`);
    return {
      delRow: q('table-delete-row').classList.contains('disabled'),
      insAbove: q('table-insert-row-above').classList.contains('disabled'),
      insBelow: q('table-insert-row-below').classList.contains('disabled'),
    };
  });
  bump(assert('右键表头行：删除行/上方插行禁用、下方插行可用',
    st.visible && hdrState.delRow && hdrState.insAbove && !hdrState.insBelow, JSON.stringify(hdrState)));

  // ⑤ 表头行点「在下方插入行」→ 新空行回写（表头与分隔行之间）
  const insBelow = await page.evaluate(() => {
    const it = document.querySelector('#ctx-table .context-menu-item[data-action="table-insert-row-below"]');
    const r = it.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await clickMenuItem(insBelow);
  const afterIns = await page.evaluate(() => ({ calls: window.__OP_CALLS__, value: window.editor.cm.getValue() }));
  bump(assert('菜单下方插行：调用 insertRowBelow(rowIdx=0) 且源码新增空行',
    afterIns.calls[2] && afterIns.calls[2][0] === 'insertRowBelow' && afterIns.calls[2][1].rowIdx === 0 &&
    /\n\|\s*\|\s*\|\n/.test(afterIns.value),
    JSON.stringify(afterIns.calls[2]) + '\n源码: ' + afterIns.value.trim()));

  // ⑥ 右键表格外（正文段落）→「表格操作」入口禁用
  const para = await page.evaluate(() => {
    const lines = document.querySelectorAll('.CodeMirror-lines .CodeMirror-line');
    const el = lines[lines.length - 1];
    const r = el.getBoundingClientRect();
    return { x: r.left + 60, y: r.top + r.height / 2 };
  });
  await page.mouse.click(para.x, para.y, { button: 'right' });
  await sleep(150);
  const outState = await page.evaluate(() => ({
    menuOpen: !document.getElementById('context-menu-editor').classList.contains('hidden'),
    triggerDisabled: document.getElementById('ctx-table-trigger').classList.contains('disabled'),
  }));
  bump(assert('右键表格外：菜单弹出且「表格操作」入口禁用',
    outState.menuOpen && outState.triggerDisabled, JSON.stringify(outState)));

  await browser.close();
  console.log(`\n========== 结果：✅ ${pass} 通过 / ❌ ${fail} 失败 ==========`);
  process.exit(fail === 0 ? 0 : 1);
})().catch((e) => {
  console.error('浏览器回归异常：', e);
  process.exit(1);
});
