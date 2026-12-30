// 源码模式「选中多行 → 右键 → 折叠所选行」。
//
// 行为定案（2026-12-30 用户确认）：
//  · 选区扩到整行边界后折叠为摘要 widget（▸ 首行摘要…(N 行)），点击 widget 展开；
//  · 同一会话内切换文档（tab）记住折叠行段（内存 Map<filePath, 行段[]>），切回自动恢复；
//  · 关闭标签重新打开 / 重启应用：不保留（内存态，无持久化）；
//  · 与 foldGutter 缩进折叠并存互不干扰；新折叠与已有折叠重叠时自动展开旧折叠。
//
// 技术口径：CodeMirror 5 markText({ collapsed: true, replacedWith: widget,
// clearWhenEmpty: false })。setValue 会清掉全部 textmark——所以 tab 恢复必须在
// switchTab 的 setValue 之后（见 tabs.js 接线点）。
// jsdom 无布局、markText collapsed 行为失真——本模块行为只在真实浏览器验证
// （test/browser/source-fold.test.cjs），jsdom 只能测纯函数。
(function () {
  'use strict';

  // 内存折叠记忆：filePath（normPath 小写）→ [{from, to} 行号（0 基，含头含尾）]
  const memory = new Map();

  function normKey(p) {
    return String(p || '').replace(/\\/g, '/').toLowerCase();
  }

  // ---------- 记忆（tab 切换接线用） ----------

  /** 取某文档当前已注册的折叠行段快照（读取不改状态）。 */
  function getFolds(filePath) {
    const arr = memory.get(normKey(filePath));
    return arr ? arr.map((f) => ({ from: f.from, to: f.to })) : [];
  }

  /** 覆盖写入某文档的折叠记忆（tab 切走时保存当前 CM 的注册折叠）。 */
  function setFolds(filePath, folds) {
    const key = normKey(filePath);
    if (!key) return;
    if (!folds || !folds.length) memory.delete(key);
    else memory.set(key, folds.map((f) => ({ from: f.from, to: f.to })));
  }

  /** 关闭标签 / 文档关闭时清除记忆（重新打开不保留）。 */
  function clearFor(filePath) {
    memory.delete(normKey(filePath));
  }

  // ---------- 折叠本体 ----------

  // cm 侧的注册表挂在 cm._tizuSourceFolds = [{from, to, mark, widget}]
  function registry(cm) {
    if (!cm._tizuSourceFolds) cm._tizuSourceFolds = [];
    return cm._tizuSourceFolds;
  }

  function makeWidget(cm, fromLine, toLine) {
    // 视觉与 foldGutter 折叠占位（editor-core foldOptions.widget）完全同一套：
    // 主题色胶囊 .CodeMirror-foldmarker + chevron + 「已折叠 N 行」，两种折叠入口样式统一。
    //（2026-12-30 用户反馈「折叠所选行为什么与之前的折叠样式不一样，统一改成跟之前一样的」）
    const count = toLine - fromLine + 1;
    const el = document.createElement('span');
    el.className = 'CodeMirror-foldmarker';
    const chevron = document.createElement('i');
    chevron.className = 'tm-fold-chevron';
    const label = document.createElement('span');
    label.textContent = (typeof window !== 'undefined' && window.TMI18n && typeof window.TMI18n.t === 'function')
      ? window.TMI18n.t('foldedLines', { n: count })
      : '已折叠 ' + count + ' 行';
    el.appendChild(chevron);
    el.appendChild(label);
    el.title = '点击展开被折叠的 ' + count + ' 行';
    return el;
  }

  /** 与 [a,b] 有重叠的已注册折叠索引列表。 */
  function overlapping(cm, a, b) {
    return registry(cm)
      .map((f, i) => ({ f, i }))
      .filter(({ f }) => f.from <= b && f.to >= a);
  }

  function unfoldAt(cm, index) {
    const reg = registry(cm);
    const f = reg[index];
    if (!f) return;
    try { f.mark.clear(); } catch (_e) { /* mark 已随文档变化失效 */ }
    if (f.widget && f.widget.parentNode) f.widget.parentNode.removeChild(f.widget);
    reg.splice(index, 1);
  }

  // 清除死条目：setValue/大段删除清掉 textmark 时 CM5 不总是触发 'clear' 事件，
  // 注册表会残留 mark 已失效的条目（foldCount 虚高、恢复重复）。mark.find() 为
  // undefined 即已从文档移除。
  function purgeDead(cm) {
    const reg = registry(cm);
    for (let i = reg.length - 1; i >= 0; i--) {
      let alive = false;
      try { alive = !!(reg[i].mark.find && reg[i].mark.find()); } catch (_) { alive = false; }
      if (!alive) {
        if (reg[i].widget && reg[i].widget.parentNode) {
          reg[i].widget.parentNode.removeChild(reg[i].widget);
        }
        reg.splice(i, 1);
      }
    }
  }

  /**
   * 折叠当前选区（扩到整行）。要求调用方保证：源码模式、选区非空。
   * @returns {{from:number,to:number}|null} 折叠的行段（0 基含头含尾）；无法折叠返回 null
   */
  function foldSelection(cm) {
    if (!cm || !cm.markText) return null;
    const sel = cm.getSelection();
    if (!sel || !sel.length) return null;
    let from = cm.getCursor('from').line;
    let to = cm.getCursor('to').line;
    if (from > to) { const t = from; from = to; to = t; }
    // 与已有折叠重叠 → 先展开旧的（避免嵌套 mark 状态混乱）
    for (const { i } of overlapping(cm, from, to).reverse()) unfoldAt(cm, i);
    const widget = makeWidget(cm, from, to);
    const end = { line: to, ch: (cm.getLine(to) || '').length };
    const mark = cm.markText(
      { line: from, ch: 0 }, end,
      { collapsed: true, replacedWith: widget, clearWhenEmpty: false, handleMouseEvents: true }
    );
    // 点击 widget 展开（handleMouseEvents:true 让事件落在 widget 上）
    widget.addEventListener('click', () => {
      const reg = registry(cm);
      const idx = reg.findIndex((f) => f.mark === mark);
      if (idx !== -1) unfoldAt(cm, idx);
      cm.focus();
    });
    // mark 被 CM 自动清除（用户在折叠区内输入，clearWhenEmpty 语义）时同步注册表
    mark.on('clear', () => {
      const reg = registry(cm);
      const idx = reg.findIndex((f) => f.mark === mark);
      if (idx !== -1) {
        const f = reg[idx];
        if (f.widget && f.widget.parentNode) f.widget.parentNode.removeChild(f.widget);
        reg.splice(idx, 1);
      }
    });
    registry(cm).push({ from, to, mark, widget });
    // 选区收拢：光标移出折叠区间（落在折叠段起点，widget 前），避免悬在 collapsed 内
    cm.setCursor({ line: from, ch: 0 });
    cm.focus();
    return { from, to };
  }

  /** 展开全部手动折叠（本模块注册的）。 */
  function unfoldAll(cm) {
    if (!cm) return;
    while (registry(cm).length) unfoldAt(cm, registry(cm).length - 1);
  }

  /**
   * 按记忆恢复折叠（switchTab setValue 之后调用）。
   * 行号超界（文档行数变少）的段丢弃。
   * @returns {number} 成功恢复的段数
   */
  function restoreFor(cm, filePath) {
    if (!cm || !filePath) return 0;
    purgeDead(cm); // 先清 setValue 残留的死条目，避免恢复后注册表重复
    let restored = 0;
    for (const seg of getFolds(filePath)) {
      if (seg.from < 0 || seg.to >= cm.lineCount() || seg.from > seg.to) continue;
      // 恢复走 foldSelection 同款管线但不依赖当前选区：直接构造
      const widget = makeWidget(cm, seg.from, seg.to);
      const end = { line: seg.to, ch: (cm.getLine(seg.to) || '').length };
      const mark = cm.markText(
        { line: seg.from, ch: 0 }, end,
        { collapsed: true, replacedWith: widget, clearWhenEmpty: false, handleMouseEvents: true }
      );
      widget.addEventListener('click', () => {
        const reg = registry(cm);
        const idx = reg.findIndex((f) => f.mark === mark);
        if (idx !== -1) unfoldAt(cm, idx);
        cm.focus();
      });
      mark.on('clear', () => {
        const reg = registry(cm);
        const idx = reg.findIndex((f) => f.mark === mark);
        if (idx !== -1) {
          const f = reg[idx];
          if (f.widget && f.widget.parentNode) f.widget.parentNode.removeChild(f.widget);
          reg.splice(idx, 1);
        }
      });
      registry(cm).push({ from: seg.from, to: seg.to, mark, widget });
      restored++;
    }
    return restored;
  }

  /** 当前 CM 上注册的折叠行段快照（switchTab 保存用）。死条目不进记忆。 */
  function snapshot(cm) {
    if (!cm) return [];
    purgeDead(cm);
    return registry(cm).map((f) => ({ from: f.from, to: f.to }));
  }

  // 与 foldGutter（缩进折叠）并存：互不感知；setValue 清空 textmark 时注册表
  // 通过 mark.on('clear') 自动清空，不需要 CM 'change' 监听兜底。

  window.TMSourceFold = {
    foldSelection,
    unfoldAll,
    restoreFor,
    snapshot,
    getFolds,
    setFolds,
    clearFor,
  };
})();
