// lang-picker.js —— issue#140 代码块语言徽章交互：下拉选语法 + 写回源码围栏。
//
// 职责与设计约束（见各函数注释）：
//   1. 点击 .lang-badge 弹出 body 级浮层（常用语言清单 ~30 种 + 「纯文本」固定项，
//      参考有道云笔记；生僻 alias 不在清单时自动补进面板首位）。
//      浮层挂 document.body——WYSIWYG 写回触发防抖遮罩重建、预览整树替换，
//      浮层若挂在 pre 里会被连根拔掉（打开状态瞬间蒸发）。
//   2. 点击事件走 document 级事件委托（init 挂一次）：元素级 addEventListener 会被
//      WYSIWYG 最终缓存重挂（innerHTML 解析）蒸发，委托天生免疫。
//   3. 选中语言 → 三重锚校验写回源码围栏（行号 → info token → 块首行代码文本），
//      只替换 info string 第一个 token：```cpp hl_lines="3" 的元参数不能被冲掉，
//      ```` 反引号长度不能变（源码是用户资产）。
//   4. 校验失败 → 立即同步重渲染刷新 data-source-line + toast 提示，不静默吞掉。
//   5. 「自动检测」不做固定项：写回裸围栏后标签按规范显示「纯文本」，两个选项落点
//      相同，是死状态（issue#140 方案审查第 4 号实点）。
//
// 行号口径（三重口径，方案审查第 2 号实点）：
//   - 阅读模式：data-source-line 为绝对行号（base=0）；大文档虚拟窗口为切片相对行号
//     （base = _previewSliceOffset，注入时盖章在 pre[data-base-line]）。
//   - WYSIWYG 遮罩：data-source-line 为块切片内 1-based，且遮罩块随上方编辑整体位移
//     ——base 必须点击时经 _wysiwygMarks.get(idx).find() 实时解析（mark 由 CM 跟随文本
//     移动永不过期，与勾选框回写/列表精确落行同一机制），盖章值不可用。
//
// 纯文本 tab（无源码）／无 window.editor：徽章可见但点击弹 toast 提示，不弹面板。

(function () {
  'use strict';

  let panel = null;
  let panelBadge = null; // 当前面板对应的徽章
  let initialized = false;
  let escListener = null;
  let outsideListener = null;
  let followListener = null;

  function t(k) {
    try {
      const app = window.editor;
      if (app && typeof app.t === 'function') { const v = app.t(k); if (v) return v; }
    } catch (_) { /* 无 editor 环境走缺省文案 */ }
    return '';
  }

  function closePanel() {
    if (!panel) return;
    if (panel.parentNode) panel.parentNode.removeChild(panel);
    panel = null;
    panelBadge = null;
    if (escListener) { document.removeEventListener('keydown', escListener); escListener = null; }
    if (outsideListener) { document.removeEventListener('mousedown', outsideListener); outsideListener = null; }
    if (followListener) {
      window.removeEventListener('scroll', followListener, true);
      window.removeEventListener('resize', followListener);
      followListener = null;
    }
  }

  function toast(text) {
    try {
      const app = window.editor;
      if (app && typeof app.showToast === 'function') { app.showToast(text, 'info'); return; }
    } catch (_) { /* 兜底走 alert-free 静默 */ }
    if (typeof console !== 'undefined') console.warn('[lang-picker]', text);
  }

  // ---------- 纯函数（测试入口） ----------

  // 三重锚校验：目标行是围栏 + info 第一个 token 与当前徽章 rawLang 一致 +
  // 围栏下一行（块首行代码）与渲染 DOM 的首行代码文本一致。
  // 重复语言块在防抖竞态窗口内可能命中另一块的 info（校验前两项可过），
  // 块首行代码文本在重复块之间几乎必不相同，作第三重锚（方案审查第 6 轮实点）。
  function validateFence(fenceLine, nextLine, rawLang, firstLine) {
    const m = String(fenceLine || '').match(/^(\s{0,3})(`{3,}|~{3,})([^\n]*)$/);
    if (!m) return { ok: false, reason: 'not-fence' };
    const info = m[3] || '';
    const cur = info.trim() ? info.trim().split(/\s+/)[0] : '';
    if ((cur || '') !== (rawLang || '')) return { ok: false, reason: 'info-mismatch', info, m };
    if (typeof firstLine === 'string' &&
        (nextLine || '').replace(/\r$/, '') !== firstLine) {
      return { ok: false, reason: 'code-mismatch', info, m };
    }
    return { ok: true, indent: m[1], marker: m[2], info };
  }

  // 只替换 info string 第一个 token，缩进/围栏标记/其余参数原样保留。
  // 空别名（纯文本）= 移除语言 token、其余参数保留（渲染器把首个 meta 当语言的
  // 歧义是既有口径，与裸围栏一致）。
  function buildNewFenceLine(fenceLine, newAlias) {
    const m = String(fenceLine || '').match(/^(\s{0,3})(`{3,}|~{3,})([^\n]*)$/);
    if (!m) return null;
    const info = m[3] || '';
    const rest = info.replace(/^\s+/, '').replace(/^\S+\s*/, '');
    const newInfo = newAlias ? (newAlias + (rest ? ' ' + rest : '')) : rest;
    return m[1] + m[2] + newInfo;
  }

  // ---------- 写回定位 ----------

  // 返回 { cm, lineIdx } 或 null。lineIdx 为 0-based 绝对行号。
  function resolveTarget(badge) {
    const pre = badge.closest && badge.closest('pre');
    if (!pre) return null;
    const code = pre.querySelector('code');
    if (!code) return null;
    const lineStr = code.getAttribute('data-source-line') || '';
    const lineInSlice = parseInt(lineStr, 10);
    if (!isFinite(lineInSlice) || lineInSlice < 1) return null;
    const app = window.editor;
    const mask = badge.closest && badge.closest('.wysiwyg-block-mask');
    if (mask) {
      const idx = parseInt(mask.getAttribute('data-block-index'), 10);
      const mark = app && app._wysiwygMarks && app._wysiwygMarks.get(idx);
      const r = mark && mark.find ? mark.find() : null;
      if (!r) return null;
      return { cm: app.cm, lineIdx: r.from.line + (lineInSlice - 1) };
    }
    const base = parseInt(pre.dataset.baseLine || '0', 10) || 0;
    if (!app || !app.cm) return null;
    return { cm: app.cm, lineIdx: base + (lineInSlice - 1) };
  }

  function firstCodeLineOf(pre) {
    const first = pre.querySelector('.code-line-text');
    if (first) return first.textContent || '';
    const scroll = pre.querySelector('.code-scroll');
    if (scroll) return (scroll.textContent || '').split('\n')[0];
    const code = pre.querySelector('code');
    return code ? (code.textContent || '').split('\n')[0] : '';
  }

  // 从 CM 源码收集围栏内的代码行（不含围栏行本身）。
  // 收尾围栏：同字符、长度 ≥ 开栏、无 info string（CommonMark）。找不到（未闭合）返回 null，
  // 调用方退回整篇重渲染路径。替换语言不改行数，行文本取自写回后的源码。
  function collectCodeLines(cm, fenceIdx) {
    const openLine = cm.getLine(fenceIdx) || '';
    const om = openLine.match(/^(\s{0,3})(`{3,}|~{3,})/);
    if (!om) return null;
    const ch = om[2][0];
    const len = om[2].length;
    const lines = [];
    for (let i = fenceIdx + 1; i < cm.lineCount(); i++) {
      const l = cm.getLine(i) || '';
      const cm2 = l.match(new RegExp('^\\s{0,3}(' + (ch === '`' ? '`' : '~') + '{3,})\\s*$'));
      if (cm2 && cm2[1][0] === ch && cm2[1].length >= len) return lines;
      lines.push(l);
    }
    return null; // 未闭合
  }

  // 阅读模式单块刷新是否可用：CodeBlock.refreshCodeBlock 在场 + code 元素在 + 围栏闭合。
  // math/mermaid 等特殊块整篇渲染走图表管线，不适用高亮刷新，交给全量路径。
  const EXCLUDED_LANGS = /^(math|mermaid|flowchart|mmd|katex)$/;

  function canPatchInPlace(badge, cm, target, newAlias) {
    if (typeof CodeBlock === 'undefined' || !CodeBlock || typeof CodeBlock.refreshCodeBlock !== 'function') return false;
    if (newAlias && EXCLUDED_LANGS.test(newAlias)) return false;
    const pre = badge.closest && badge.closest('pre');
    if (!pre || !pre.querySelector('code')) return false;
    if (!collectCodeLines(cm, target.lineIdx)) return false;
    return true;
  }

  // 应用选择：校验 → 写回（一次 replaceRange，单撤销步）→ 关面板。
  // 走 CM change → 既有防抖重渲染/遮罩重建，标签与新高亮自动刷新；Ctrl+Z 可撤。
  // 校验失败：立即同步重渲染刷新 data-source-line + toast（不静默）。
  function applyLanguage(badge, newAlias) {
    closePanel();
    const pre = badge.closest && badge.closest('pre');
    const app = window.editor;
    if (!pre || !app || !app.cm) { toast(t('codeLangNoSource')); return; }
    const rawLang = (badge.dataset.rawLang || '').trim();
    if (newAlias === rawLang) return; // 选中当前语言：no-op
    const target = resolveTarget(badge);
    if (!target || !target.cm) { toast(t('codeLangNoSource')); return; }
    const cm = target.cm;
    const fenceLine = cm.getLine(target.lineIdx) || '';
    const v = validateFence(fenceLine, cm.getLine(target.lineIdx + 1), rawLang, firstCodeLineOf(pre));
    if (!v.ok) {
      // data-source-line 可能过期（渲染与点击之间源码已变）：立即重渲染刷新，再提示重试
      try { if (typeof app.updatePreview === 'function') app.updatePreview(); } catch (_) { }
      toast(t('codeLangWriteFailed'));
      return;
    }
    const newLine = buildNewFenceLine(fenceLine, newAlias || '');
    if (newLine == null || newLine === fenceLine) return;

    // 阅读模式：单块就地刷新（不做整篇重渲染，issue#140 用户反馈）。
    // 勾选框同款抑制先例：先设 _suppressNextPreviewRerender 再 replaceRange——
    // change 链里的 debounceUpdatePreview 会同步消费该标记（只轻刷字数/大纲），
    // 不排 300ms 全量渲染定时器。WYSIWYG 遮罩路径不适用：遮罩管线本身按块
    // 缓存渲染（缓存键含围栏 info string），写回后重建只重算这一块。
    const isMask = !!(badge.closest && badge.closest('.wysiwyg-block-mask'));
    const patchable = !isMask && canPatchInPlace(badge, cm, target, newAlias);
    if (patchable) {
      app._suppressNextPreviewRerender = true;
      if (app.debounceTimer != null) { clearTimeout(app.debounceTimer); app.debounceTimer = null; }
    }
    cm.replaceRange(newLine, { line: target.lineIdx, ch: 0 }, { line: target.lineIdx, ch: fenceLine.length });
    if (patchable) {
      try {
        const lines = collectCodeLines(cm, target.lineIdx); // 写回后再取：行号以最终源码为准
        const previewEl = app.preview;
        CodeBlock.refreshCodeBlock(pre.querySelector('code'), {
          alias: newAlias || '',
          lines: lines || [],
          hljs: (typeof window !== 'undefined' ? window.hljs : undefined),
          cache: app._hljsCache,
          lineNumbers: !!(previewEl && previewEl.classList && previewEl.classList.contains('code-line-numbers')),
          t: t,
        });
      } catch (e) {
        // 单块刷新失败必须恢复全量渲染兜底：清抑制标记并补一次调度
        app._suppressNextPreviewRerender = false;
        if (typeof app.debounceUpdatePreview === 'function') app.debounceUpdatePreview();
        else if (typeof app.updatePreview === 'function') { try { app.updatePreview(); } catch (_) { } }
      }
    }
  }

  // ---------- 面板 ----------

  // 常用语言清单（参考有道云笔记： curated ~30 种按常用度排序，不做全量 192）。
  // 全部为 hljs bundle 内置 alias，显示名经 hljs.getLanguage(alias).name 取标准名。
  const COMMON_LANGS = [
    'cpp', 'c', 'csharp', 'java', 'python', 'javascript', 'typescript',
    'go', 'rust', 'php', 'ruby', 'swift', 'kotlin', 'objectivec', 'dart',
    'scala', 'groovy', 'bash', 'powershell', 'sql', 'json', 'yaml', 'xml',
    'css', 'scss', 'markdown', 'dockerfile', 'makefile', 'lua', 'perl',
  ];

  function langList() {
    const hljs = window.hljs;
    const out = [];
    COMMON_LANGS.forEach((a) => {
      let name = a;
      try { const L = hljs && hljs.getLanguage(a); if (L && L.name) name = L.name; } catch (_) { }
      out.push({ alias: a, name });
    });
    return out;
  }

  function displayName(hljs, alias) {
    if (!alias) return t('codeLangPlain') || 'Text';
    try { const L = hljs.getLanguage(alias); if (L && L.name) return L.name; } catch (_) { }
    return alias;
  }

  function buildPanel(badge) {
    const doc = document;
    const hljs = window.hljs || {};
    const current = (badge.dataset.rawLang || '').trim();
    const pre = badge.closest('pre');
    const rawLang = current;
    const curDisp = displayName(hljs, current);

    panel = doc.createElement('div');
    panel.className = 'lang-picker-panel';
    panel.setAttribute('role', 'listbox');
    panel.setAttribute('aria-label', curDisp);

    const list = doc.createElement('div');
    list.className = 'lang-picker-list';

    function addItem(alias, name) {
      const item = doc.createElement('button');
      item.type = 'button';
      item.className = 'lang-picker-item' + (alias === rawLang ? ' current' : '');
      item.setAttribute('data-alias', alias);
      item.setAttribute('role', 'option');
      const n = doc.createElement('span');
      n.className = 'lang-picker-item-name';
      n.textContent = name || alias || t('codeLangPlain') || 'Text';
      item.appendChild(n);
      if (alias && name && name.toLowerCase() !== alias.toLowerCase()) {
        const a = doc.createElement('span');
        a.className = 'lang-picker-item-alias';
        a.textContent = alias;
        item.appendChild(a);
      }
      item.addEventListener('click', (ev) => {
        ev.stopPropagation();
        applyLanguage(panelBadge, item.getAttribute('data-alias'));
      });
      list.appendChild(item);
    }

    addItem('', t('codeLangPlain') || 'Text');
    // 当前语言不在常用清单里（生僻 alias）：插到清单首位，保证面板里能看到/选中当前项
    if (rawLang && !COMMON_LANGS.includes(rawLang)) addItem(rawLang, displayName(hljs, rawLang));
    langList().forEach((l) => addItem(l.alias, l.name));

    panel.appendChild(list);
    doc.body.appendChild(panel);

    panelBadge = badge;
    positionPanel();

    // 外部点击 / Esc 关闭；滚动/缩放不关闭——面板跟随徽章重新定位（issue#140
    // 用户反馈：滚轮一滚面板就消失不可接受）。
    outsideListener = (ev) => {
      if (!panel) return;
      if (panel.contains(ev.target) || ev.target === badge || (badge.contains && badge.contains(ev.target))) return;
      closePanel();
    };
    document.addEventListener('mousedown', outsideListener, true);
    escListener = (ev) => { if (ev.key === 'Escape') closePanel(); };
    document.addEventListener('keydown', escListener);
    followListener = () => positionPanel();
    window.addEventListener('scroll', followListener, true);
    window.addEventListener('resize', followListener);

    return panel;
  }

  // 面板定位：徽章正下方；越界翻转到徽章上方/收进窗口边界。
  // 徽章不可见（预览整树替换、遮罩重建把它连根拔掉）时关闭面板。
  function positionPanel() {
    if (!panel || !panelBadge) return;
    const rect = panelBadge.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) { closePanel(); return; }
    panel.style.left = rect.left + 'px';
    panel.style.top = (rect.bottom + 4) + 'px';
    const r = panel.getBoundingClientRect();
    if (r.right > window.innerWidth - 8) {
      panel.style.left = Math.max(8, window.innerWidth - r.width - 8) + 'px';
    }
    if (r.bottom > window.innerHeight - 8) {
      panel.style.top = Math.max(8, rect.top - r.height - 4) + 'px';
    }
  }

  function toggleFor(badge) {
    if (panel && panelBadge === badge) { closePanel(); return; }
    closePanel();
    buildPanel(badge);
  }

  // 文档级事件委托：徽章点击 → 开/关面板；其余点击走 outsideListener。
  function init() {
    if (initialized) return;
    initialized = true;
    document.addEventListener('click', (ev) => {
      const badge = ev.target && ev.target.closest ? ev.target.closest('.lang-badge') : null;
      if (!badge) return;
      ev.preventDefault();
      ev.stopPropagation();
      toggleFor(badge);
    });
  }

  // 浏览器：独立 <script> 挂全局（与 CodeBlock 等一致）
  if (typeof window !== 'undefined' && typeof module === 'undefined') {
    window.LangPicker = { init, closePanel, applyLanguage, validateFence, buildNewFenceLine, resolveTarget };
  }
  // Node（测试）：纯函数导出
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { validateFence, buildNewFenceLine, applyLanguage, resolveTarget };
  }
})();
