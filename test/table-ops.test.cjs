'use strict';
// 回归测试：表格行列增删（纯函数 + 源码命令 + 菜单入口 + 快捷键 + WYSIWYG 手柄）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { buildEnv, cleanup, delay } = require('./helpers/app-env.cjs');

const ops = require('../src/modules/table-ops.js');
const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'src', 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'src', 'styles.css'), 'utf8');
const shortcutsSrc = fs.readFileSync(path.join(ROOT, 'src', 'modules', 'shortcuts.js'), 'utf8');
const wysiwygSrc = fs.readFileSync(path.join(ROOT, 'src', 'modules', 'wysiwyg.js'), 'utf8');
const appSrc = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
const formatSrc = fs.readFileSync(path.join(ROOT, 'src', 'modules', 'format.js'), 'utf8');

const TABLE = [
  '| 列1 | 列2 | 列3 |',
  '| --- | :---: | ---: |',
  '| a1 | a2 | a3 |',
  '| b1 | b2 | b3 |',
].join('\n');

async function withEditor(fn, text = TABLE) {
  const { w } = await buildEnv({ captureInitErr: true });
  await delay(300);
  const ed = w.editor;
  ed.viewMode = 'edit';
  ed.cm.setValue(text);
  ed.hasDoc = () => true;
  try { await fn({ w, ed }); } finally { cleanup(w); }
}

function lines(ed) { return ed.cm.getValue().split('\n'); }

// ---------- 1. 纯函数 ----------
test('table-ops: 插入行（上方/下方）保持分隔行、对齐标记与列数', () => {
  const above = ops.insertRow(TABLE, 1, 'above');
  assert.strictEqual(above.split('\n').length, 5);
  assert.strictEqual(above.split('\n')[1], TABLE.split('\n')[1], '分隔行仍在表头之后');
  assert.strictEqual(above.split('\n')[2], '|  |  |  |', '新行插在分隔行之后（首数据行上方）');
  assert.strictEqual(above.split('\n')[3], '| a1 | a2 | a3 |');
  assert.ok(above.includes('| --- | :---: | ---: |'), '对齐标记保留');

  const below = ops.insertRow(TABLE, 1, 'below');
  assert.strictEqual(below.split('\n')[3], '|  |  |  |', '新行插在首数据行下方');
  assert.strictEqual(below.split('\n')[4], '| b1 | b2 | b3 |');

  assert.strictEqual(ops.insertRow(TABLE, 0, 'above'), TABLE, '表头上方不允许插行');
  assert.strictEqual(ops.insertRow('not a table', 1, 'below'), 'not a table');
});

test('table-ops: 删除行（禁止删表头、越界原样返回）', () => {
  const del = ops.deleteRow(TABLE, 1);
  assert.strictEqual(del, ['| 列1 | 列2 | 列3 |', '| --- | :---: | ---: |', '| b1 | b2 | b3 |'].join('\n'));
  assert.strictEqual(ops.deleteRow(TABLE, 0), TABLE, '表头不可删');
  assert.strictEqual(ops.deleteRow(TABLE, 9), TABLE, '越界不改动');
  assert.strictEqual(ops.deleteRow(TABLE, 2), ['| 列1 | 列2 | 列3 |', '| --- | :---: | ---: |', '| a1 | a2 | a3 |'].join('\n'));
});

test('table-ops: 插入列（左侧/右侧）同步分隔行与所有数据行', () => {
  const right = ops.insertColumn(TABLE, 1, 'right');
  assert.deepStrictEqual(right.split('\n'), [
    '| 列1 | 列2 |  | 列3 |',
    '| --- | :---: | --- | ---: |',
    '| a1 | a2 |  | a3 |',
    '| b1 | b2 |  | b3 |',
  ]);
  const left = ops.insertColumn(TABLE, 0, 'left');
  assert.deepStrictEqual(left.split('\n'), [
    '|  | 列1 | 列2 | 列3 |',
    '| --- | --- | :---: | ---: |',
    '|  | a1 | a2 | a3 |',
    '|  | b1 | b2 | b3 |',
  ]);
});

test('table-ops: 删除列（至少保留 1 列、越界原样返回）', () => {
  const del = ops.deleteColumn(TABLE, 1);
  assert.deepStrictEqual(del.split('\n'), [
    '| 列1 | 列3 |',
    '| --- | ---: |',
    '| a1 | a3 |',
    '| b1 | b3 |',
  ]);
  const oneCol = '| 列1 |\n| --- |\n| a1 |';
  assert.strictEqual(ops.deleteColumn(oneCol, 0), oneCol, '仅 1 列时不可删');
  assert.strictEqual(ops.deleteColumn(TABLE, 9), TABLE);
});

test('table-ops: 转义的 \\| 不被误当作单元格分隔符', () => {
  const t = '| a\\|b | c |\n| --- | --- |\n| 1 | 2 |';
  assert.strictEqual(ops.parseTable(t).colCount, 2);
  assert.deepStrictEqual(ops.splitCells('| a\\|b | c |'), ['a\\|b', 'c']);
});

// ---------- 2. 源码模式命令 ----------
test('table-op: 6 个命令在光标所在表格上生效，光标不越界', async () => {
  await withEditor(async ({ ed }) => {
    const cm = ed.cm;
    const cases = [
      { fn: () => ed._insertTableRowAbove(cm), expectLen: 5, row: 2, check: '|  |  |  |' },
      { fn: () => ed._addTableRow(cm), expectLen: 5, row: 3, check: '|  |  |  |' },
      { fn: () => ed._deleteTableRow(cm), expectLen: 3, row: 2, check: '| b1 | b2 | b3 |' },
      { fn: () => ed._insertTableColumnLeft(cm), expectLen: 4, row: 2, check: '|  | a1 | a2 | a3 |' },
      { fn: () => ed._addTableColumn(cm), ch: 14, expectLen: 4, row: 2, check: '| a1 | a2 | a3 |  |' },
      { fn: () => ed._deleteTableColumn(cm), ch: 8, expectLen: 4, row: 2, check: '| a1 | a3 |' },
    ];
    for (const c of cases) {
      cm.setValue(TABLE);
      cm.setCursor({ line: 2, ch: c.ch != null ? c.ch : 4 }); // 首数据行
      assert.notStrictEqual(c.fn(), false, '操作未被守卫拒绝');
      const ls = lines(ed);
      assert.strictEqual(ls.length, c.expectLen);
      assert.strictEqual(ls[c.row], c.check);
      const pos = cm.getCursor();
      assert.ok(pos.line >= 0 && pos.line < ls.length, '光标行在文档范围内');
      assert.ok(pos.ch >= 0 && pos.ch <= ls[pos.line].length, '光标列在行范围内');
    }
  });
});

test('table-op: 非表格行不响应，删表头/唯一列有保护', async () => {
  await withEditor(async ({ ed }) => {
    const cm = ed.cm;
    cm.setValue('普通文本\n| 列1 |\n| --- |\n| a1 |');
    cm.setCursor({ line: 0, ch: 2 });
    assert.strictEqual(ed._deleteTableRow(cm), false);
    assert.strictEqual(ed._deleteTableColumn(cm), false);
    assert.strictEqual(cm.getValue(), '普通文本\n| 列1 |\n| --- |\n| a1 |');

    cm.setCursor({ line: 1, ch: 2 }); // 表头行
    assert.strictEqual(ed._deleteTableRow(cm), false, '表头不可删');
    assert.strictEqual(ed._deleteTableColumn(cm), false, '仅 1 列不可删');
  });
});

// ---------- 3. 菜单入口与状态 ----------
test('table-op: 工具栏与右键菜单均有 6 项入口，菜单点击执行对应操作', async () => {
  const actions = [
    'table-insert-row-above', 'table-insert-row-below', 'table-delete-row',
    'table-insert-col-left', 'table-insert-col-right', 'table-delete-col',
  ];
  for (const a of actions) {
    assert.ok(html.includes(`data-action="${a}"`), `工具栏与右键菜单应含 ${a}`);
    assert.ok((html.match(new RegExp(`data-action="${a}"`, 'g')) || []).length >= 2, `${a} 应在两处菜单出现`);
  }
  assert.ok(html.includes('id="fmt-table-dropdown"') && html.includes('id="ctx-table"'), '应有独立表格下拉与右键子菜单');

  await withEditor(async ({ ed }) => {
    ed.cm.setCursor({ line: 2, ch: 8 });
    ed.executeMenuAction('table-delete-col');
    assert.strictEqual(lines(ed)[2], '| a1 | a3 |', '菜单点击应执行删列');
    ed.cm.setCursor({ line: 2, ch: 2 });
    ed.executeMenuAction('table-insert-row-above');
    assert.strictEqual(lines(ed)[2], '|  |  |', '菜单点击应执行上方插行（沿用删列后的 2 列）');
  });
});

test('table-op: 菜单可用态随光标是否在表格内及行列数变化', async () => {
  await withEditor(async ({ w, ed }) => {
    const disabled = (a) => w.document.querySelector(`#fmt-table-dropdown [data-action="${a}"]`).classList.contains('disabled');
    ed.cm.setValue('普通文本\n\n' + TABLE);
    ed.cm.setCursor({ line: 0, ch: 0 });
    ed.updateTableOpMenuState();
    assert.ok(disabled('table-delete-row') && disabled('table-insert-col-right'), '表格外全部禁用');
    assert.ok(w.document.getElementById('ctx-table-trigger').classList.contains('disabled'));

    ed.cm.setCursor({ line: 4, ch: 4 });
    ed.updateTableOpMenuState();
    assert.ok(!disabled('table-delete-row') && !disabled('table-insert-row-above') && !disabled('table-delete-col'), '表格数据行内启用');

    ed.cm.setCursor({ line: 2, ch: 2 });
    ed.updateTableOpMenuState();
    assert.ok(disabled('table-insert-row-above') && disabled('table-delete-row'), '表头行禁用上方插行/删行');

    ed.cm.setValue('| 列1 |\n| --- |\n| a1 |');
    ed.cm.setCursor({ line: 2, ch: 2 });
    ed.updateTableOpMenuState();
    assert.ok(disabled('table-delete-col'), '仅 1 列时禁用删列');
  });
});

// ---------- 4. 快捷键默认配置 ----------
test('table-op: 表格操作默认不设键位（系统热键冲突）、预设方案不带键、旧默认值有迁移', () => {
  const ids = ['addTableRow', 'addTableColumn', 'insertTableRowAbove', 'deleteTableRow', 'insertTableColumnLeft', 'deleteTableColumn'];
  // 2026-12-25 用户反馈：Ctrl+Alt+方向键撞 Intel 核显屏幕旋转热键、Ctrl+Alt 同 AltGr，
  // 6 个表格操作默认键全部留空，由用户自设；菜单提示 key 为空自动不显示。
  for (const id of ids) {
    const m = shortcutsSrc.match(new RegExp(`\\b${id}:\\s*\\{\\s*key:\\s*''`));
    assert.ok(m, `${id} 默认键位应为空串（不预设，避免系统热键冲突）`);
  }
  // 预设方案（vscode/typora/sublime）不得再展开 tableKeys
  assert.ok(!/\.\.\.tableKeys/.test(shortcutsSrc), '预设方案不应再预置表格键位');
  // 旧默认值迁移：曾存过旧默认键的 localStorage 数据按「未自定义」清空，另录键位保留
  for (const k of ['Ctrl+Alt+R', 'Ctrl+Alt+C', 'Ctrl+Alt+Up', 'Ctrl+Alt+Shift+R', 'Ctrl+Alt+Left', 'Ctrl+Alt+Shift+C']) {
    assert.ok(shortcutsSrc.includes(`'${k}'`), `旧默认值 ${k} 应出现在迁移表中`);
  }
  // 提示映射保留：6 个 data-action 仍映射到实际键位（为空时提示自动隐藏）
  for (const a of ['table-insert-row-above', 'table-insert-row-below', 'table-delete-row', 'table-insert-col-left', 'table-insert-col-right', 'table-delete-col']) {
    assert.ok(shortcutsSrc.includes(`'${a}':`), `快捷键提示应含 ${a}`);
  }
});

// ---------- 5. WYSIWYG 右键菜单接线 ----------
test('table-op: WYSIWYG 行列增删改走右键菜单（× 按钮已移除、contextmenu 记录目标）', () => {
  // × 按钮整体移除（源码 + CSS），删除/插入改走右键菜单
  assert.ok(!/wysiwyg-table-del-row/.test(wysiwygSrc) && !/wysiwyg-table-del-col/.test(wysiwygSrc),
    '行/列 × 删除按钮应已从 wysiwyg.js 移除');
  assert.ok(!/wysiwyg-table-del-row/.test(css) && !/wysiwyg-table-del-col/.test(css),
    '行/列 × 删除按钮样式应已从 styles.css 移除');
  // contextmenu 记录右键目标行/列（渲染表不含分隔行 tr → trIdx 直接 = 行号）
  assert.ok(/wrap\.addEventListener\('contextmenu'[\s\S]{0,900}_wysiwygCtxTable/.test(wysiwygSrc),
    '表 wrap 应监听 contextmenu 记录 _wysiwygCtxTable（行/列号 + 遮罩节点）');
  // 统一回写方法：6 种操作全走 TMTableOps 纯函数 + 整块 commit
  assert.ok(/_wysiwygTableOp\(op, ctx\)/.test(wysiwygSrc), '应有 WYSIWYG 表格操作回写方法 _wysiwygTableOp');
  for (const frag of ['insertRow(src, rowIdx, \'above\')', 'insertRow(src, rowIdx, \'below\')',
    'deleteRow(src, rowIdx)', 'insertColumn(src, colIdx, \'left\')',
    'insertColumn(src, colIdx, \'right\')', 'deleteColumn(src, colIdx)']) {
    assert.ok(wysiwygSrc.includes(frag), `_wysiwygTableOp 应覆盖 ${frag}`);
  }
  // 表头行保护与单列保护在 WYSIWYG 分支同样成立
  assert.ok(/case 'deleteRow':\s+if \(rowIdx >= 1\)/.test(wysiwygSrc), 'WYSIWYG deleteRow 须禁止删表头');
  assert.ok(/case 'insertRowAbove':\s+if \(rowIdx >= 1\)/.test(wysiwygSrc), 'WYSIWYG insertRowAbove 须禁止表头上方插行');
  assert.ok(/case 'deleteCol':\s+if \(colIdx >= 0\)/.test(wysiwygSrc), 'WYSIWYG deleteCol 须有列号守卫（单列禁用由菜单态负责）');
  // 执行分发与菜单可用态的 WYSIWYG 分支
  assert.ok(/viewMode === 'wysiwyg'[\s\S]{0,800}_wysiwygTableOp/.test(appSrc), 'executeMenuAction 表格 case 应有 WYSIWYG 分支');
  assert.ok(/viewMode === 'wysiwyg'[\s\S]{0,800}_wysiwygCtxTable/.test(formatSrc), 'updateTableOpMenuState 应有 WYSIWYG 分支');
  // 握点 hover 中性 chip 保留（× 红色 chip 随按钮一并移除）
  assert.ok(/\.wysiwyg-table-row-grip:hover,[\s\S]{0,120}\.wysiwyg-table-col-grip:hover \{[\s\S]{0,80}background: var\(--bg-hover\)/.test(css),
    '握点 hover 应显中性底色 chip');
});
