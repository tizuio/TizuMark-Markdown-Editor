// 表格行列增删纯函数（源码模式 + WYSIWYG 共用，不依赖 DOM）
// 输入/输出均为整段 Markdown 表格文本；非法操作原样返回，保证不破坏表格结构。
(function () {
  'use strict';

  const ROW_RE = /^\|.*\|\s*$/;
  const SEP_RE = /^\|\s*[-:][-:\s]*\|/;

  function splitCells(line) {
    let t = String(line == null ? '' : line).trim();
    if (t.startsWith('|')) t = t.slice(1);
    if (t.endsWith('|')) t = t.slice(0, -1);
    // 尊重 \| 转义：先按未转义的 | 切分，再还原转义
    const out = [];
    let cur = '';
    for (let i = 0; i < t.length; i++) {
      if (t[i] === '\\' && t[i + 1] === '|') { cur += '\\|'; i++; continue; }
      if (t[i] === '|') { out.push(cur.trim()); cur = ''; continue; }
      cur += t[i];
    }
    out.push(cur.trim());
    return out;
  }

  function buildLine(cells, style) {
    const lead = style && style.hasLeading ? '| ' : '';
    const tail = style && style.hasTrailing ? ' |' : '';
    return lead + cells.join(' | ') + tail;
  }

  // 解析整段表格：拆成表头 / 分隔行 / 数据行，统一列数口径。
  // 返回 { lines, header, sep, sepIdx, dataRows, colCount, style }；非表格返回 null。
  function parseTable(text) {
    if (typeof text !== 'string' || !text.trim()) return null;
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    if (!lines.length || !lines.every((l) => ROW_RE.test(l))) return null;
    let sepIdx = -1;
    for (let i = 0; i < lines.length; i++) {
      if (SEP_RE.test(lines[i])) { sepIdx = i; break; }
    }
    // 分隔行必须在表头之后；落在第 0 行视作无分隔行
    if (sepIdx === 0) sepIdx = -1;
    const header = lines[0];
    const sep = sepIdx >= 0 ? lines[sepIdx] : null;
    const dataRows = lines.filter((_, i) => i !== 0 && i !== sepIdx);
    const style = {
      hasLeading: header.trim().startsWith('|'),
      hasTrailing: header.trim().endsWith('|'),
    };
    let colCount = splitCells(header).length;
    for (const l of lines) colCount = Math.max(colCount, splitCells(l).length);
    return { lines, header, sep, sepIdx, dataRows, colCount, style };
  }

  function assemble(t) {
    return [t.header].concat(t.sep != null ? [t.sep] : [], t.dataRows).join('\n');
  }

  function padRow(cells, colCount, isSep) {
    const out = cells.slice(0, colCount);
    while (out.length < colCount) out.push(isSep ? '---' : '');
    return out;
  }

  // 行序列下标：0 = 表头，1..dataRows.length = 数据行（不含分隔行）。
  // position = 'above' | 'below'；表头之上不允许插入。
  function insertRow(tableText, rowIdx, position) {
    const t = parseTable(tableText);
    if (!t) return tableText;
    const rows = [t.header].concat(t.dataRows);
    if (!isFinite(rowIdx) || rowIdx < 0 || rowIdx >= rows.length) return tableText;
    const at = position === 'above' ? rowIdx : rowIdx + 1;
    if (at < 1) return tableText; // 不允许在表头上方插行
    const blank = buildLine(Array(t.colCount).fill(''), t.style);
    rows.splice(at, 0, blank);
    t.header = rows[0];
    t.dataRows = rows.slice(1);
    return assemble(t);
  }

  // 删除行序列下标的某一行（0 = 表头，禁止删表头；至少保留分隔行结构）。
  function deleteRow(tableText, rowIdx) {
    const t = parseTable(tableText);
    if (!t) return tableText;
    if (!isFinite(rowIdx) || rowIdx < 1 || rowIdx > t.dataRows.length) return tableText;
    t.dataRows.splice(rowIdx - 1, 1);
    return assemble(t);
  }

  // colIdx 为 0 起列下标；position = 'left' | 'right'。
  function insertColumn(tableText, colIdx, position) {
    const t = parseTable(tableText);
    if (!t) return tableText;
    if (!isFinite(colIdx) || colIdx < 0 || colIdx >= t.colCount) return tableText;
    const at = position === 'left' ? colIdx : colIdx + 1;
    const mapLine = (line) => {
      const cells = padRow(splitCells(line), t.colCount, SEP_RE.test(line));
      cells.splice(at, 0, SEP_RE.test(line) ? '---' : '');
      return buildLine(cells, t.style);
    };
    t.header = mapLine(t.header);
    if (t.sep != null) t.sep = mapLine(t.sep);
    t.dataRows = t.dataRows.map(mapLine);
    t.colCount += 1;
    return assemble(t);
  }

  // 删除 0 起列下标的某一列；至少保留 1 列。
  function deleteColumn(tableText, colIdx) {
    const t = parseTable(tableText);
    if (!t) return tableText;
    if (t.colCount <= 1 || !isFinite(colIdx) || colIdx < 0 || colIdx >= t.colCount) return tableText;
    const mapLine = (line) => {
      const cells = padRow(splitCells(line), t.colCount, SEP_RE.test(line));
      cells.splice(colIdx, 1);
      return buildLine(cells, t.style);
    };
    t.header = mapLine(t.header);
    if (t.sep != null) t.sep = mapLine(t.sep);
    t.dataRows = t.dataRows.map(mapLine);
    t.colCount -= 1;
    return assemble(t);
  }

  const api = {
    ROW_RE, SEP_RE, splitCells, buildLine, parseTable,
    insertRow, deleteRow, insertColumn, deleteColumn,
  };
  if (typeof window !== 'undefined') window.TMTableOps = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
