
// 共享常量、基础类型与平台桥接：见 src/modules/constants.js（modules 中最先加载）
const {
  MAX_PREVIEW_LINES,
  MAX_PREVIEW_CHARS,
  HEAD_RENDER_CHAR_CAP,
  PREVIEW_WINDOW_LINES,
  PREVIEW_WINDOW_LEAD,
  SLASH_FONT_ACTIONS,
  SLASH_FRONT_ACTIONS,
  DEFAULT_SLASH_HIDDEN,
  SYSTEM_FONT_WHITELIST,
  SYSTEM_FONT_WHITELIST_SET,
  FONT_NAME_LOCALE,
  EXPORT_CJK_FONT_TAIL,
  EXPORT_FALLBACK_SANS,
  FONT_LOCALE_REV,
  DOC_REQUIRED_BUTTON_IDS,
  DOC_FREE_MENU_ACTIONS,
  Tab,
  dialogOpen,
  dialogSave,
} = TMConst;
// 文案字典已随 i18n 域拆到 modules/i18n-data.js，i18n.js 仍重导出 I18N，启动引导的 tInit 直接查表
const { I18N } = TMI18n;

class MarkdownEditor {
  constructor() {
    this.untitledCounter = 1;
    this.tabs = [];
    this.activeTabIndex = 0;
    // 外部变更队列：在此先初始化为 []，作为异步 initFileWatcher 之前的兜底，
    // 避免初始化未完成时调用 enqueueExternalChange 触发 _externalQueue.includes 崩溃。
    this._externalQueue = [];
    this._missingQueue = [];
    this._externalBannerVisible = false;
    this.cm = null;
    this.workspaceFolder = null;
    this.expandedFolders = new Set();
    // 按文件夹保存的标签会话：key 用 _pathKey(folderPath)，value = {tabs, activeFilePath, emptyTabs, expandedFolders}
    this.folderSessions = {};
    // 文件树右键菜单状态（合并自 PR #36）：_fileTreeCtx 为当前右键/点击目标 {path, isDir, nodeEl}；
    // _fileClipboard 为剪切/复制状态 {op:'cut'|'copy', path, isDir}，粘贴时据此调用 move/copy
    this._fileTreeCtx = null;
    this._fileClipboard = null;
    this.debounceTimer = null;
    this._imageURLCache = new Map(); // dataUri → Blob URL（LRU，上限 _imageURLCacheMax，超限 revoke）
    this._imageURLCacheMax = 64;
    this._imageBase64Cache = new Map(); // key: 绝对路径 → value: base64 data URI，省去每次打字跨 IPC 读磁盘
    this._hljsCache = new Map();
    this._mermaidCache = new Map(); // key: themeKey+'::'+code → 渲染后的 SVG innerHTML，避免打字时全量重渲染 mermaid
    this._renderGeneration = 0;
    this._mermaidGeneration = 0;
    this.previewWindow = null;       // 大文档窗口模式：{start, end}（0-based 源码行），普通文档为 null
    this.previewController = new PreviewController(this); // P2-1 Strangler facade（ADR-3）
    this._previewVirtual = false;    // 纯预览模式 + 大文档：虚拟滚动（spacer 撑高，可拖到任意位置）
    this._avgLineHeight = null;      // 虚拟滚动平均行高（首次渲染后校准一次，之后恒定）
    this._virtualRenderTimer = null; // 虚拟滚动重渲染 debounce 计时器
    this._previewScrollDriven = false; // 虚拟滚动：滚动驱动的重渲染保留 scrollTop（不回弹贴顶）
    this._previewSliceOffset = 0;    // 窗口切片起点（0-based），用于把 data-source-line 还原为绝对行号
    this._previewFocusLine = 0;      // 窗口焦点（0-based 源码行），决定窗口中心
    this._windowLineTops = null;     // 窗口模式下 [data-source-line] 元素相对预览内容顶部的像素偏移，用于定位
    this._linePositions = [{ line: 0, fraction: 0 }];
    this._blocks = [];
    this._previewChildrenCount = 0;
    this._editorPercent = null;
    this.isDark = false;
    this.viewMode = 'preview';
    this._sessionMdViewMode = null;  // 会话级 md 展示模式记忆：仅内存，不落盘；null=未记录（用 settings.defaultView）
    // 会话级「不再提醒」标志：仅本次应用运行期间有效，关闭应用后新会话自然复位为 false。
    // 注意：不在 switchTab / openFile 等处重置，否则会丢失用户在本次会话内的选择。
    this._largeFileNoticeSessionSuppressed = false;

    this.settings = this.loadSettings();
    // 记住上次关闭软件时的视图（viewModeLast，仅 md 手动切换落盘）：
    // 白名单校验后初始化 viewMode 与会话级 md 记忆——启动首屏即上次视图，
    // 恢复会话的 md 标签经 syncViewModeToTab 也用同一记忆；无存档回退 defaultView。
    {
      const VIEW_MODES = ['preview', 'edit', 'wysiwyg'];
      const last = VIEW_MODES.includes(this.settings.viewModeLast)
        ? this.settings.viewModeLast
        : (this.settings.defaultView || 'preview');
      this.viewMode = last;
      this._sessionMdViewMode = last;
    }
    this.shortcuts = this.loadShortcuts();
    this.shortcutScheme = this.loadShortcutScheme();
    this._recentFiles = [];
    this._recentSubmenuVisible = false;
    this.loadRecentFiles();
    this._recentWorkspaces = [];
    this.loadRecentWorkspaces();
    this.recordingAction = null;
    this.tabs.push(new Tab(this.t('untitled') + this.untitledCounter++));

    this.preview = document.getElementById('preview');
    if (this.preview) this.preview.style.scrollBehavior = 'auto';
    this.statusText = document.getElementById('status-text');
    this.cursorPosition = document.getElementById('cursor-position');
    this.wordCountEl = document.getElementById('word-count');
    this.selectionCountEl = document.getElementById('selection-count'); // issue #119 选中字数
    this.previewWordCountEl = document.getElementById('preview-word-count');
    this.lineCountEl = document.getElementById('line-count');

    this.initEditor();
    this.initImeAnchor();   // issue #113：窗口移动/缩放后 WebView2 IME 重锚护栏（仅 Windows）
    this.applyShortcuts();
    this.initEventListeners();
    this.initResizer();
    this.initFindReplace();
    this.applyPreviewPaneWidth();
    this.initFileSearchModule();
    this.initScrollTopBtn();
    this.initExternalLinks();
    this.initDragDrop();
    this.initSettings();
    this.applyWindowBehavior();
    this.initShortcutsDialog();
    this.bindCollapseToggle();
    this.initDialogsDragResize();
    this.initCrossSearch();
    this.initOutline();
    this.initOutlineResizer();
    this.initSplitter();
    this.initPanelHeaders();
    this.initBreadcrumb();
    this.updateOutlineCheck();
    this.initContextMenu();
    this.initFormatToolbar();
    this.applySidebarState();
    this.initInsertDialogs();
    this.initImagePaste();
    this.initTabScroll();
    this.loadTheme();
    this.applySplitterRatio();
    this.updatePreview();
    this.applyViewMode();
    this.updateMaximizeIcon();
    this.updateWordCount();
    this._initSelectionCountListener(); // issue #119：预览区选中字数（编辑器路径走 cursorActivity）
    // 多窗口：分离窗口不自动检查更新（反目标：每个分离窗口 5s 后各弹一份更新框）；
    // 菜单手动「检查更新」保留（installUpdate 已拒分离窗口执行）。
    if (!(window.__tizumarkBoot && window.__tizumarkBoot.detached)) {
      setTimeout(() => this.checkUpdate(false), 5000);
    }
    this.updateSideButtons();
    this.initBackendHealth();
    this.applyLanguage();
  }
  showLoading() {
    this._loadingStart = Date.now();
    const overlay = document.getElementById('loading-overlay');
    overlay.classList.remove('hidden');
    overlay.offsetHeight;
  }
  async hideLoading() {
    const elapsed = Date.now() - (this._loadingStart || 0);
    const minDuration = 200;
    if (elapsed < minDuration) {
      await new Promise(r => setTimeout(r, minDuration - elapsed));
    }
    document.getElementById('loading-overlay').classList.add('hidden');
  }
  showPaneLoading() {
    const el = document.getElementById('pane-loading');
    if (el && el.classList.contains('hidden')) {
      this._paneLoadingStart = Date.now();
      el.classList.remove('hidden');
    }
  }
  async hidePaneLoading() {
    const el = document.getElementById('pane-loading');
    if (!el) return;
    const elapsed = Date.now() - (this._paneLoadingStart || 0);
    const minDuration = 180;
    if (elapsed < minDuration) {
      await new Promise(r => setTimeout(r, minDuration - elapsed));
    }
    el.classList.add('hidden');
  }
  // 引用计数的加载层控制：多次嵌套的「开始/结束」只在实际最外层结束（count 归零）时才隐藏，
  // 从而让大文件重渲染（可能跨多次 updatePreview 调用）期间 loading 持续可见
  _beginPaneLoad() {
    this._paneLoadingCount = (this._paneLoadingCount || 0) + 1;
    this.showPaneLoading();
  }
  _endPaneLoad() {
    this._paneLoadingCount = Math.max(0, (this._paneLoadingCount || 0) - 1);
    if (this._paneLoadingCount === 0) this.hidePaneLoading();
  }
  showLargeFileNotice(key, totalLines, totalChars) {
    // 会话级「不再提醒」：本次应用运行期间一旦点过，整轮生命周期内都不再弹（不含跨会话）。
    if (this._largeFileNoticeSessionSuppressed) return;
    // 纯预览模式使用虚拟滚动，可拖到任意位置查看全文，无需提示横幅
    if (this.viewMode === 'preview') { this.hideLargeFileNotice(); return; }
    if (this._largeFileNoticeDismissed && this._largeFileNoticeKey === key) return;
    const banner = document.getElementById('large-file-banner');
    const textEl = document.getElementById('large-file-banner-text');
    if (!banner || !textEl) return;
    const sizeMB = (totalChars / 1048576).toFixed(1);
    textEl.textContent = this.t('largeFileNotice', { lines: totalLines, size: sizeMB });
    banner.classList.remove('hidden');
    this._largeFileNoticeKey = key;
  }
  hideLargeFileNotice() {
    const banner = document.getElementById('large-file-banner');
    if (banner) banner.classList.add('hidden');
    this._largeFileNoticeKey = null;
  }
  get activeTab() {
    return this.tabs[this.activeTabIndex];
  }
  // 允许 0 标签：无文档时 activeTab 为 undefined，所有「必须有当前文档」的动作
  // 在 3 个集中派发点（_bindMenuAction / executeMenuAction / 快捷键注册）统一短路。
  hasDoc() {
    return this.tabs.length > 0 && !!this.activeTab;
  }
  // 事件绑定只做「DOM 事件 → 功能方法」的路由，具体交互实现分散在 modules/ 各功能模块。
  // 新增事件请就近放进对应模块，不要往这里堆。
  initEventListeners() {
    this.initToolbarMenus();        // misc-ui
    this.initTabDragEvents();       // tabs
    this.initMenuButtons();         // 本文件：菜单按钮路由表
    this.initOutlineFilter();       // layout
    this.initRecentMenus();         // tabs
    this.initFolderSortControls();  // files
    this.initFileTreeDragEvents();  // files：文件树拖放移动（指针事件，规避 Tauri 原生 DnD 接管）
    this.initViewControls();        // layout
    this.initDialogDismiss();       // misc-ui
    this.initWindowControls();      // updater
    this.initAppLifecycleEvents();  // 本文件
    // 全局键盘在捕获阶段统一派发，内部按优先级短路（见 _handleGlobalKeydown）
    document.addEventListener('keydown', (e) => this._handleGlobalKeydown(e), true);
  }

  // 点击后先收起所属下拉菜单，再执行动作（原来这段「加 hidden」的样板重复了 8 次）
  _bindMenuAction(id, fn, closeMenu = null) {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('click', () => {
      if (closeMenu) {
        const m = document.getElementById(closeMenu);
        if (m) m.classList.add('hidden');
      }
      // 无文档时静默拦掉必须依赖当前文档的按钮（置灰由 _applyEmptyState 负责）
      if (DOC_REQUIRED_BUTTON_IDS.includes(id) && !this.hasDoc()) return;
      fn();
    });
  }

  // 菜单 / 工具栏按钮 → 功能方法的路由表
  initMenuButtons() {
    const F = 'file-menu';
    const H = 'help-menu';
    this._bindMenuAction('btn-new', () => this.newFile(), F);
    this._bindMenuAction('btn-add-tab', () => this.newFile());
    this._bindMenuAction('btn-open', () => this.openFile(), F);
    this._bindMenuAction('btn-open-folder', () => this.openFolder(), F);
    this._bindMenuAction('btn-save', () => this.saveFile(), F);
    this._bindMenuAction('btn-save-as', () => this.saveAsFile(), F);
    this._bindMenuAction('btn-reload', () => this.reloadFile());
    // 分享为 ZIP：树形复选工作区文档 → 生成含引用资源的分享包（share-zip.js）
    this._bindMenuAction('btn-share', () => this.shareAsZip());
    // 侧边栏吸附把手（贴分隔线/左缘）：一键开关侧边栏（原「视图 → 侧边栏」菜单已移除）
    this._bindMenuAction('sidebar-float-btn', () => this.toggleSidebar());
    this._bindMenuAction('btn-reload-menu', () => this.reloadFile(), F);
    this._bindMenuAction('btn-export-html', () => this.exportHTML(), F);
    this._bindMenuAction('btn-export-img', () => this.exportImage(), F);
    this._bindMenuAction('btn-export-pdf', () => this.exportPDF(), F);
    this._bindMenuAction('btn-export-word', () => this.exportWord(), F);
    this._bindMenuAction('btn-settings', () => this.showSettings(), F);
    this._bindMenuAction('btn-theme', () => this.toggleTheme());
    this._bindMenuAction('btn-user-guide', () => this.openUserGuide(), H);
    this._bindMenuAction('btn-about', () => this.showAbout(), H);
    this._bindMenuAction('btn-check-update', () => this.checkUpdate(true), H);
    this._bindMenuAction('btn-devtools', () => {
      try {
        TauriApi.toggleDevtools();
      } catch (e) {
        this.reportError('devtools');
      }
    }, H);
    const tabBar = document.querySelector('.tab-bar-wrapper');
    if (tabBar) {
      tabBar.addEventListener('dblclick', (e) => {
        if (!e.target.closest('.tab') && !e.target.closest('.tab-add')) this.newFile();
      });
    }
  }

  initAppLifecycleEvents() {
    // 合盖睡眠唤醒后的状态复位（详见 modules/lifecycle.js 的 initWakeRecovery）
    this.initWakeRecovery();

    // 唤醒 / 外接屏重连时 WebView2 会连发 resize；这里原来是每事件同步跑布局逻辑，
    // 与 CM5 自身的 resize→setSize() 清缓存全量重测叠加会形成布局抖动。防抖合并成一次。
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      if (resizeTimer != null) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        resizeTimer = null;
        this.updateMaximizeIcon();
        this.updateSideButtons();
        // 仅纵向分屏需要重算（像素高度依赖窗口高度）；横向用 flex 比例自动跟随窗口缩放，
        // 重算反而会在窗口变小时把预览固定成大 px 宽、编辑器(basis 0)挤成 0 宽 → 分栏消失
        if (this.settings.splitOrientation === 'vertical') this.applyPreviewPaneWidth();
      }, 80);
    });

    // 应用退出时全量 revoke Blob URL，避免 WebView 存活期内泄漏（LRU 兜底外的一刀切）
    window.addEventListener('beforeunload', (e) => {
      if (this._imageURLCache && typeof URL !== 'undefined' && URL.revokeObjectURL) {
        for (const url of this._imageURLCache.values()) URL.revokeObjectURL(url);
        this._imageURLCache.clear();
      }
      // 未保存拦截：正常关闭走 handleAppClose 的保存对话框（托盘/标题栏 X），
      // 但 WebView 崩溃/任务管理器强杀/窗口被销毁等路径不经过它，
      // 会在此处静默丢掉未落盘内容。补一道浏览器级提示兜底。
      // 注意：所见即所得模式下编辑最终仍落到 activeTab.content，
      // 故 isModified 判定对三种模式一致有效。
      try {
        const modified = (this.tabs || []).filter(t => t.isModified);
        if (modified.length > 0) {
          e.preventDefault();
          // 兼容旧内核：部分实现只认 returnValue
          e.returnValue = '';
          return '';
        }
      } catch (_) { /* 退出期任何异常都不应阻断关闭 */ }
    });
  }

  // 全局键盘派发：按优先级短路，子处理器返回 true 表示已消费事件。
  // 顺序与原单一 handler 内的 if/return 链完全一致，不可调换。
  _handleGlobalKeydown(e) {
    if (this.handleShortcutRecording(e)) return;
    if (this._handleSlashKeydown(e)) return;
    if (this._handleFileTreeKeydown(e)) return;
    if (this._handleKeydownBlocklist(e)) return;
    this._dispatchGlobalShortcut(e);
  }
  // 分享为 ZIP（share-zip.js）：工具栏「分享」→ 树形复选对话框 → dialogSave → Rust 打包。
  // 不依赖当前文档（无文档也可分享工作区），依赖 workspaceFolder。
  async shareAsZip() {
    if (!this.workspaceFolder) {
      this.showToast(this.t('shareNoWorkspace'));
      return;
    }
    const dlg = new window.ShareZip.ShareDialog({
      // Rust list_dir 返回 DirListing { entries, truncated }；老 mock 可能是裸数组，两种口径都吃
      listDir: async (dir) => {
        const listing = await TauriApi.listDir({ path: dir });
        return Array.isArray(listing) ? listing : (listing && listing.entries) || [];
      },
      readTextFile: (p) => TauriApi.readFile({ path: p }),
      dialogSave: (opts) => TauriApi.dialogSave(opts),
      exportShareZip: ({ items, outPath }) => TauriApi.exportShareZip({ items, outPath }),
      t: (k, vars) => this.t(k, vars),
      showToast: (m) => this.showToast(m),
      showExportResult: null, // 结果反馈走 app.showExportResultDialog（见 confirm 内接线）
    });
    // ShareDialog.confirm 内部优先调用 deps.showResult；这里挂 app 的结果弹框
    dlg.deps.showResult = async (out, skippedCount) => {
      await this.showExportResultDialog(true, out,
        skippedCount > 0 ? this.t('shareSkippedInfo', { n: skippedCount }) : undefined);
    };
    await dlg.open(this.workspaceFolder);
  }

  // 编辑器右键菜单动态态：折叠条目仅「源码模式 + 非空选区」可用（showContextMenu 钩子）
  updateEditorMenuState() {
    const item = document.getElementById('ctx-fold-selected');
    if (!item) return;
    const ok = this.viewMode === 'edit' && this.cm && !!this.cm.getSelection() && this.cm.getSelection().length > 0;
    item.classList.toggle('disabled', !ok);
  }

  executeMenuAction(action) {
    // 无文档时只放行文件树 / 文件夹类右键动作（它们不依赖 activeTab，且是空态恢复入口）
    if (!this.hasDoc() && !DOC_FREE_MENU_ACTIONS.includes(action)) return;
    switch (action) {
      case 'cut': { const s = this.cm.getSelection(); if (s) { navigator.clipboard.writeText(s); this.cm.replaceSelection(''); } this.cm.focus(); break; }
      case 'copy': { const s = this.cm.getSelection(); if (s) navigator.clipboard.writeText(s); this.cm.focus(); break; }
      case 'paste': { navigator.clipboard.readText().then(t => { if (t) this.cm.replaceSelection(t); }).catch(() => {}); this.cm.focus(); break; }
      // 源码模式手动折叠：选区扩整行 → collapsed textmark + 摘要 widget（source-fold.js）
      case 'fold-selected-lines': {
        if (this.viewMode !== 'edit' || !window.TMSourceFold) break;
        window.TMSourceFold.foldSelection(this.cm);
        break;
      }
      case 'find-replace': this.toggleFindPanel(true); break;
      case 'select-all': this.cm.execCommand('selectAll'); break;

      case 'insert-bold': this.wrapSelection('**', '**'); break;
      case 'insert-italic': this.wrapSelection('*', '*'); break;
      case 'insert-strikethrough': this.wrapSelection('~~', '~~'); break;
      case 'insert-inline-code': this.wrapSelection('`', '`'); break;
      case 'insert-highlight': this.wrapSelection('==', '=='); break;
      case 'insert-superscript': this.wrapSelection('<sup>', '</sup>'); break;
      case 'insert-subscript': this.wrapSelection('<sub>', '</sub>'); break;
      // 内容类型补齐（2026-10-22 全量比对新增，面板默认不启用）：光标偏移=插入文本内
      // 待填位置（insertBlock 口径），wrapSelection 空选区时插入空壳、光标落壳内。
      case 'insert-dl': this.insertBlock('术语\n: 释义', 2); break;
      case 'insert-details': this.insertBlock('<details>\n<summary>点击展开</summary>\n\n内容\n\n</details>', 35); break;
      case 'insert-footnote': this.insertBlock('[^1]: 脚注内容', 6); break;
      case 'insert-progress': this.insertBlock('<progress value="70" max="100"></progress>', 17); break;
      case 'insert-center': this.insertBlock('<center>\n居中显示的文本\n</center>', 9); break;
      case 'insert-u': this.wrapSelection('<u>', '</u>'); break;
      case 'insert-ins': this.wrapSelection('<ins>', '</ins>'); break;
      case 'insert-del': this.wrapSelection('<del>', '</del>'); break;
      case 'insert-figure': this.insertBlock('<figure>\n  <img src="图片地址" alt="图片描述">\n  <figcaption>图注文字</figcaption>\n</figure>', 21); break;
      case 'insert-kbd': this.wrapSelection('<kbd>', '</kbd>'); break;
      case 'insert-abbreviation': this.wrapSelection('<abbr title="完整词">', '</abbr>'); break;
      case 'insert-ruby': this.insertBlock('<ruby>文字<rt>拼音</rt></ruby>', 6); break;

      case 'insert-h1': this.applyHeadingLevel(1); break;
      case 'insert-h2': this.applyHeadingLevel(2); break;
      case 'insert-h3': this.applyHeadingLevel(3); break;
      case 'insert-h4': this.applyHeadingLevel(4); break;
      case 'insert-h5': this.applyHeadingLevel(5); break;
      case 'insert-h6': this.applyHeadingLevel(6); break;

      case 'insert-code-block': this.insertBlock('```javascript\n// code here\n```', 14); break;
      case 'insert-table': this.insertBlock('| 列1 | 列2 | 列3 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |', 2); break;
      // 表格行列增删（源码 / 实时预览通用：WYSIWYG 格编辑中先提交再改源码块）
      case 'table-insert-row-above':
      case 'table-insert-row-below':
      case 'table-delete-row':
      case 'table-insert-col-left':
      case 'table-insert-col-right':
      case 'table-delete-col': {
        // 实时预览（WYSIWYG）：表格是遮罩渲染态，源码光标不在表内——按右键/悬停时
        // 记录的 _wysiwygCtxTable 目标块走 WYSIWYG 分支（纯函数重建整块回写）。
        if (this.viewMode === 'wysiwyg') {
          const ctx = this._wysiwygCtxTable;
          const maskOk = ctx && ctx.maskNode && ctx.maskNode.isConnected &&
            document.body.contains(ctx.maskNode);
          if (!maskOk) break;
          const opMap = {
            'table-insert-row-above': 'insertRowAbove',
            'table-insert-row-below': 'insertRowBelow',
            'table-delete-row': 'deleteRow',
            'table-insert-col-left': 'insertColLeft',
            'table-insert-col-right': 'insertColRight',
            'table-delete-col': 'deleteCol',
          };
          this._wysiwygTableOp(opMap[action], ctx);
          this._wysiwygCtxTable = null;
          break;
        }
        if (this._wysiwygCellEditing) this._wysiwygEndCellEdit(true, false);
        const tableOps = {
          'table-insert-row-above': () => this._insertTableRowAbove(this.cm),
          'table-insert-row-below': () => this._addTableRow(this.cm),
          'table-delete-row': () => this._deleteTableRow(this.cm),
          'table-insert-col-left': () => this._insertTableColumnLeft(this.cm),
          'table-insert-col-right': () => this._addTableColumn(this.cm),
          'table-delete-col': () => this._deleteTableColumn(this.cm),
        };
        if (tableOps[action]) tableOps[action]();
        break;
      }
      case 'insert-quote': this.insertLinePrefix('> '); break;
      case 'insert-math-block': this.insertBlock('$$\nE = mc^2\n$$', 3); break;
      case 'insert-mermaid': this.insertBlock('```mermaid\ngraph TD\n    A[开始] --> B[结束]\n```', 11); break;
      case 'insert-flowchart': {
        const raw = this.activeTab && this.activeTab.kind === 'mermaid';
        const graph = 'flowchart LR\n    A[开始] --> B[结束]';
        const template = raw
          ? (this.cm.getValue().trim() ? '    A[开始] --> B[结束]' : graph)
          : '```flowchart\n' + graph + '\n```';
        this.insertBlock(template, template.indexOf('A[开始]'));
        break;
      }
      case 'insert-hr': this.insertBlock('---'); break;
      case 'insert-toc': this.insertBlock('[TOC]'); break;

      case 'insert-callout-note': this.insertBlock('> [!NOTE]\n> 提示内容', 12); break;
      case 'insert-callout-tip': this.insertBlock('> [!TIP]\n> 建议内容', 11); break;
      case 'insert-callout-warning': this.insertBlock('> [!WARNING]\n> 警告内容', 15); break;
      case 'insert-callout-caution': this.insertBlock('> [!CAUTION]\n> 注意内容', 15); break;
      case 'insert-callout-important': this.insertBlock('> [!IMPORTANT]\n> 重要内容', 17); break;

      case 'insert-ul': this.insertLinePrefix('- '); break;
      case 'insert-ol': this.insertLinePrefix('1. ', true); break;
      case 'insert-task': this.insertLinePrefix('- [ ] '); break;

      case 'insert-link': this.showInsertLinkDialog(); break;
      case 'insert-image': this.showInsertImageDialog(); break;

      case 'preview-copy': { const s = window.getSelection(); if (s && s.toString()) navigator.clipboard.writeText(s.toString()).catch(() => {}); break; }
      case 'preview-select-all': { const range = document.createRange(); range.selectNodeContents(this.preview); const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range); break; }
      case 'preview-copy-html': { const sel = window.getSelection(); if (sel.rangeCount > 0) { const range = sel.getRangeAt(0); const frag = range.cloneContents(); const div = document.createElement('div'); div.appendChild(frag); navigator.clipboard.writeText(div.innerHTML); } break; }
      case 'preview-find': this.toggleFindPanel(); break;

      case 'tab-open-in-window': this.copyTabToWindow(this._contextTabIndex); break;
      case 'tab-move-to-window': this.detachTabToWindow(this._contextTabIndex); break;
      case 'tab-close': this.closeTab(this._contextTabIndex); break;
      case 'tab-close-others': this.closeOtherTabs(this._contextTabIndex); break;
      case 'tab-close-all': this.closeAllTabs(); break;
      case 'tab-copy-path': this.copyTabPath(this._contextTabIndex); break;
      case 'tab-open-containing': this.openTabContainingFolder(this._contextTabIndex); break;
      case 'tab-rename': this.renameTabByIndex(this._contextTabIndex); break;

      case 'folder-open-containing': this.openContainingFolder(this._folderCtxPath, this._folderCtxIsDir); break;
      case 'folder-copy-path': this.copyPath(this._folderCtxPath); break;

      // 文件树右键菜单动作（合并自 PR #36）
      case 'file-new-file': this.fileTreeNewFile(); break;
      case 'file-new-folder': this.fileTreeNewFolder(); break;
      case 'file-cut': this.fileTreeCut(); break;
      case 'file-copy': this.fileTreeCopy(); break;
      case 'file-paste': this.fileTreePaste(); break;
      case 'file-rename': this.fileTreeRename(); break;
      case 'file-copy-path': this.fileTreeCopyPath(); break;
      case 'file-delete': this.fileTreeDelete(); break;
    }
  }
}

// ====== 功能模块组装（Strangler：方法体已搬到 modules，此处只做挂载）======
Object.assign(MarkdownEditor.prototype, TMI18n.mixin);
Object.assign(MarkdownEditor.prototype, TMSettings.mixin);
Object.assign(MarkdownEditor.prototype, TMLayout.mixin);
Object.assign(MarkdownEditor.prototype, TMTheme.mixin);
Object.assign(MarkdownEditor.prototype, TMFont.mixin);
Object.assign(MarkdownEditor.prototype, TMShortcuts.mixin);
Object.assign(MarkdownEditor.prototype, TMEditorCore.mixin);
Object.assign(MarkdownEditor.prototype, TMTabs.mixin);
Object.assign(MarkdownEditor.prototype, TMFind.mixin);
Object.assign(MarkdownEditor.prototype, TMMiscUI.mixin);
Object.assign(MarkdownEditor.prototype, TMFiles.mixin);
Object.assign(MarkdownEditor.prototype, TMExport.mixin);
Object.assign(MarkdownEditor.prototype, TMPreviewSync.mixin);
Object.assign(MarkdownEditor.prototype, TMNotify.mixin);
Object.assign(MarkdownEditor.prototype, TMUpdater.mixin);
Object.assign(MarkdownEditor.prototype, TMFormat.mixin);
Object.assign(MarkdownEditor.prototype, TMCtxMenu.mixin);
Object.assign(MarkdownEditor.prototype, TMSlash.mixin);
Object.assign(MarkdownEditor.prototype, TMEmptyHint.mixin);
Object.assign(MarkdownEditor.prototype, TMWysiwyg.mixin);
Object.assign(MarkdownEditor.prototype, TMLifecycle.mixin);
Object.assign(MarkdownEditor.prototype, TMImeAnchor.mixin);
Object.assign(MarkdownEditor.prototype, TMToolbar.mixin);
Object.assign(MarkdownEditor, TMExport.statics);


function updateLoadingProgress(percent, text) {
  // 进度条元素只存在于启动 loading 界面；进入编辑器后（或测试 harness 未渲染 loading 屏时）
  // 可能查不到。加空值守卫，避免异步进度回调抛 TypeError 中断启动流程。
  const fill = document.getElementById('loading-progress-fill');
  if (fill) fill.style.width = Math.min(100, Math.max(0, percent)) + '%';
  const textEl = document.getElementById('loading-text');
  if (textEl && text) textEl.textContent = text;
}

// 初始化阶段（window.editor 未创建）读取当前语言：settings 尚未加载，直接从持久化读
function tInit(key) {
  let lang = 'zh';
  try {
    const saved = JSON.parse(localStorage.getItem('tizumark-settings') || '{}');
    if (saved && saved.language && I18N[saved.language]) lang = saved.language;
  } catch (_) {}
  return (I18N[lang] && I18N[lang][key] !== undefined) ? I18N[lang][key] : (I18N.zh && I18N.zh[key]) || key;
}

function initEula() {
  const eulaAccepted = localStorage.getItem('tizumark-eula-accepted');
  if (eulaAccepted === 'true') {
    document.getElementById('eula-dialog').classList.add('hidden');
    return Promise.resolve(false);
  }

  return new Promise((resolve) => {
    const overlay = document.getElementById('eula-dialog');
    const acceptBtn = document.getElementById('eula-accept');

    overlay.classList.remove('hidden');

    const autoAccept = () => {
      localStorage.setItem('tizumark-eula-accepted', 'true');
      overlay.classList.add('hidden');
      console.warn('EULA auto-accepted after timeout');
      resolve(true);
    };

    const autoTimer = setTimeout(autoAccept, 20000);

    const gplLink = overlay.querySelector('.gpl-link');
    if (gplLink) {
      gplLink.addEventListener('click', (e) => {
        e.preventDefault();
        // 2026-11-28：一律系统浏览器（window.open 在 Tauri 下会开应用内 WebView 窗口）
        this.openExternal('https://www.gnu.org/licenses/gpl-3.0.html');
      });
    }

    acceptBtn.addEventListener('click', () => {
      clearTimeout(autoTimer);
      localStorage.setItem('tizumark-eula-accepted', 'true');
      overlay.classList.add('hidden');
      resolve(true);
    });
  });
}

window.addEventListener('DOMContentLoaded', async () => {
  // 防重入：DOMContentLoaded 只允许初始化一次（jsdom 测试环境会自然触发 + 手动派发各一次，
  // 双重初始化会重复注册 file-open/drag-drop 等监听，导致确认框弹两次等问题）
  if (window.__tizumarkInited) return;
  window.__tizumarkInited = true;
  // 安全兜底：20 秒后强制隐藏加载遮罩，防止任何异常导致卡死
  const loadingSafetyTimer = setTimeout(() => {
    const overlay = document.getElementById('loading-overlay');
    if (overlay && !overlay.classList.contains('hidden')) {
      overlay.classList.add('hidden');
      console.warn('Loading overlay force-hidden by safety timeout (20s)');
    }
  }, 20000);

  try {
    // 窗口身份（多窗口撕离，tab-tearoff-window）：?label=editor-<n> 的窗口为分离编辑器，
    // boot 走 detached 分支（消费交接态，不做会话/CLI/版本恢复）。尽早解析，
    // 后续事件注册的门（file-open 仅主窗口）与会话键（sessionKey）都以它为准。
    const boot = TMMultiWindow.parseBootParams(window.location.search);
    window.__tizumarkBoot = boot;

    updateLoadingProgress(5, tInit('progressCheckingEula'));
    const isFirstLaunch = await initEula();

    updateLoadingProgress(15, tInit('progressInitEditor'));
    window.editor = new MarkdownEditor();
    window.editor._loadingStart = Date.now();
    if (boot.detached) window.editor._detachedLabel = boot.label;

    updateLoadingProgress(60, tInit('progressRegisterEvents'));
    // 代码块按需滚动：preview 出现/替换 .code-scroll 时自动跑后处理（rAF 去抖）。
    // LiveReload 推新 JS 后已渲染的代码块不会重新触发 render，单靠 render 末尾调用
    // 会漏掉；MutationObserver 兜底所有时机（含初次加载、async 替换、LiveReload 后）。
    // 自愈兜底（issue #89）：一次性测量可能撞上非渲染时机（display:none/未入文档 →
    // scrollHeight/clientHeight 均为 0），把长代码块写成粘滞 inline hidden——
    // MutationObserver 只看 DOM 变更，布局恢复后无人纠正 → 阅读模式长块永久无滚动条。
    // 双保险（两者互补，缺一不可）：
    // ① ResizeObserver——初始回调与尺寸变化（含 0→真实高度）时重测，覆盖「隐藏态跨帧
    //    后再显示」（0×0 → 实际尺寸必派发）；
    // ② rAF 延迟重测——「隐藏→测量→恢复」发生在同一帧时，恢复后尺寸与 RO 上次派发值
    //    相同，RO 不派发（真机探针实锤的盲区）；rAF 回调时布局已稳定，补测封死。
    // 写 style 不改盒子尺寸、不算 childList mutation，无循环风险。
    const roTargets = new Set();
    let pendingScrollRecheck = false;
    const codeScrollRO = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver((entries) => {
          for (const entry of entries) {
            const el = entry.target;
            // 已断连的 target 不会再有尺寸变化回调，此处是唯一能感知的时机；
            // prune 侧 sweep 兜底（正常路径元素替换时走这里卸载）
            if (!el.isConnected) { codeScrollRO.unobserve(el); roTargets.delete(el); continue; }
            // 2026-11-28 实时预览报错修复：RO 回调里同步写被观察元素自身的 overflowY 会
            // 改变 content-box 宽度（滚动条出现/消失）→ 同帧二次投递 → 浏览器报
            // `ResizeObserver loop completed with undelivered notifications`。
            // ① 幂等：值未变则不排 rAF，避免无谓写入；② 样式写入移出 RO 回调到 rAF，
            // 跨过本帧投递窗口。原谓词原文串保留（test/code-block-scroll.test.cjs 静态断言锚点）。
            const nextOverflow = el.scrollHeight > el.clientHeight + 1 ? 'auto' : 'hidden';
            if (el.style.overflowY === nextOverflow) continue;
            requestAnimationFrame(() => {
              if (!el.isConnected) return;
              el.style.overflowY = el.scrollHeight > el.clientHeight + 1 ? 'auto' : 'hidden';
            });
          }
        })
      : null;
    const measureCodeScrolls = () => {
      window.editor.preview.querySelectorAll('.code-scroll').forEach((el) => {
        // 必须显式 'auto'：CSS 默认是 hidden（防 Windows always-show 滚动条轨道），
        // 清空 inline 会让 CSS 接管 → 仍 hidden → 永远没滚动条
        el.style.overflowY = el.scrollHeight > el.clientHeight + 1 ? 'auto' : 'hidden';
        // observe 幂等（规范：target 已在观察列表则直接返回），重复调用无副作用
        if (codeScrollRO) { codeScrollRO.observe(el); roTargets.add(el); }
      });
    };
    const pruneCodeScrolls = () => {
      if (!window.editor || !window.editor.preview) return;
      // 清扫已被替换/移除的观察目标，防 observer 长期持有脱离 DOM 的元素
      for (const el of roTargets) {
        if (!el.isConnected) { codeScrollRO.unobserve(el); roTargets.delete(el); }
      }
      measureCodeScrolls();
      // 同帧隐藏→恢复场景：此刻布局未必反映最终可见态，rAF 后强制布局再补测一次
      if (codeScrollRO && !pendingScrollRecheck) {
        pendingScrollRecheck = true;
        requestAnimationFrame(() => {
          pendingScrollRecheck = false;
          if (window.editor && window.editor.preview) measureCodeScrolls();
        });
      }
    };
    new MutationObserver(() => requestAnimationFrame(pruneCodeScrolls))
      .observe(window.editor.preview, { childList: true, subtree: true });
    await TauriApi.onEvent('close-requested', async () => {
      await window.editor.handleAppClose();
    });
    // 登记本窗口已接管关闭：Rust 仅对已登记窗口 prevent_close 并等前端保存询问。
    // 页面加载失败（dev-server 断连等）时这段 JS 根本不执行 → 未登记 → Rust 放行原生
    // 关闭，避免错误页窗口永久关不掉。失败不阻塞启动（浏览器降级环境无 Tauri 运行时）。
    try {
      const own = TauriApi.currentWindow();
      if (own && own.label) {
        Promise.resolve(TauriApi.markCloseReady({ label: own.label })).catch(() => {});
      }
    } catch (_) { /* 非 Tauri 环境：无 CloseRequested 流程，无需登记 */ }

    // 托盘菜单「退出」：Rust 定向发 app-quit-requested 给主窗口，强制走退出路径的协调
    // （close-requested 会尊重 closeAction 设置——可能=最小化，与「退出」语义矛盾）。
    // 分离窗口不监听：退出请求只发给主窗口，由 coordinateQuit 反向逐窗收口（Task 8）。
    if (!boot.detached) {
      await TauriApi.onEvent('app-quit-requested', async () => {
        await window.editor.handleAppClose({ forceQuit: true });
      });
    } else {
      // 分离窗口：主窗口 coordinateQuit 逐窗请求收口 → 跑自身保存询问后 ready/aborted 上报
      // （lifecycle.js handleAppClose 分离分支）；普通关 X 走 close-requested,不经此路径。
      await TauriApi.onEvent('app-quit-request', async () => {
        window.editor._quitRequested = true;
        await window.editor.handleAppClose();
      });
    }

    // 工作区目录树随外部文件增删自动刷新（由 Rust watch_folder 广播 folder-changed 事件）
    await TauriApi.onEvent('folder-changed', () => {
      if (window.editor) window.editor._scheduleTreeRefresh();
    });

    // 文件夹监听异常（Rust watch_folder 回调 panic，已由 catch_unwind 兜住监听不中断）：
    // 弹窗提示用户手动「重新监听 / 继续使用」——不做自动重挂，避免失败风暴
    await TauriApi.onEvent('folder-watch-error', (event) => {
      if (window.editor) window.editor._handleFolderWatchError(event);
    });

    // Explorer/single-instance requests: a native FIFO queue is authoritative;
    // the event is a wakeup, and a periodic drain recovers missed notifications.
    // Do not dispatch until the initial workspace/session has been restored.
    let externalOpenReady = false;
    let externalOpenRunning = null;
    const legacyOpenQueue = [];
    const drainExternalFileOpens = () => {
      if (!externalOpenReady || boot.detached) return Promise.resolve();
      if (externalOpenRunning) return externalOpenRunning;
      externalOpenRunning = Promise.resolve().then(async () => {
        for (;;) {
          const paths = legacyOpenQueue.splice(0);
          try {
            const pending = await TauriApi.takePendingFileOpens();
            if (Array.isArray(pending)) paths.push(...pending);
          } catch (err) {
            // An old backend or browser-only preview may not expose this command.
            // Existing payload-based events can still be processed.
          }
          if (!paths.length) break;
          try {
            const w = TauriApi.currentWindow();
            await w.unminimize();
            await w.show();
            await w.setFocus();
          } catch (_) {}
          await window.editor.openPathsSmart(paths);
          window.editor.revealActiveTab?.();
        }
      }).catch(err => console.error('[TizuMark] External file open failed', err))
        .finally(() => { externalOpenRunning = null; });
      return externalOpenRunning;
    };
    if (!boot.detached) {
      await TauriApi.onEvent('file-open', (event) => {
        // Legacy payload support; the new backend sends null and queues the paths.
        if (Array.isArray(event.payload)) legacyOpenQueue.push(...event.payload);
        return drainExternalFileOpens();
      });
    }

    updateLoadingProgress(85, tInit('progressLoadingFile'));
    if (boot.detached) {
      // ---------- 分离窗口 boot：消费交接态 ----------
      // 未保存修改与未命名 tab 都随迁在交接键里；缺键（源窗口崩溃/重复消费）则报错自关，
      // 不留一个空编辑器窗口。消费完清键，防下次 boot 误读。
      try {
        const payload = TMMultiWindow.readHandoff(boot.label, localStorage);
        if (!payload || !payload.tab) {
          // 交接缺失/损坏必须让用户看见：toast 而非静默状态栏，
          // 并留 5s 阅读时间再自关，避免窗口一闪而过掩盖内容丢失。
          window.editor.reportError('E_HANDOFF_MISSING');
          setTimeout(() => { try { TauriApi.currentWindow().destroy(); } catch (_) {} }, 5000);
        } else {
          const tab = window.editor.restoreDetachedTab(payload.tab);
          // 清掉构造器默认单 tab（主窗口由 restoreSession 覆盖，分离分支改为交接态重建），
          // 否则每个分离窗口都带一个幽灵「未命名0」空 tab
          window.editor.tabs = [];
          window.editor.activeTabIndex = -1;
          // 与 addTab 同尾口径：入栈 → 元数据 → switchTab（恢复光标/滚动/预览） → 最近文件 → 会话
          window.editor.tabs.push(tab);
          window.editor.refreshFileMeta(tab);
          await window.editor.switchTab(window.editor.tabs.length - 1);
          window.editor.updateTabBar();
          try {
            if (tab.filePath) window.editor.addRecentFile(tab.filePath);
          } catch (e) { console.error('[TizuMark] addRecentFile failed:', e); }
          window.editor.saveSession();
          TMMultiWindow.clearHandoff(boot.label, localStorage);
        }
      } catch (e) {
        console.warn('detached boot handoff failed:', e);
        try { window.editor.reportError('E_HANDOFF_MISSING'); } catch (_) {}
        setTimeout(() => { try { TauriApi.currentWindow().destroy(); } catch (_) {} }, 5000);
      }
    } else {
      try {
        // 主窗口 boot：清扫过期交接键（建窗后源窗口崩溃/分离窗口 boot 失败的残留）
        TMMultiWindow.sweepStaleHandoffs(localStorage);
        const args = await TauriApi.getCliArgs();
        const hadSession = await window.editor.restoreSession();
        let currentVersion = '';
        if (args && args.length > 0) {
          // 启动 CLI 参数：命令行显式指定目录，直接作为工作区打开（不弹确认）
          await window.editor.openPathsSmart(args, { confirmWorkspaceSwitch: false });
        } else {
          // 首次安装 / 升级后首次打开：自动展示使用说明和 demo.md
          const lastVersion = localStorage.getItem('tizumark-app-version');
          try {
            currentVersion = await TauriApi.getVersion();
          } catch (_) { /* fallback 到静默跳过 */ }
          if (isFirstLaunch || (currentVersion && lastVersion !== currentVersion)) {
            await window.editor.openUserGuide();
            // 同步打开 demo.md（使用说明内嵌的 demo.md 链接已可手动点开，
            // 此处自动打开省去用户多一步点击）
            try {
              const result = await TauriApi.readBundledFile({ filename: 'demo.md' });
              const demoContent = result && typeof result === 'object' ? result.content : result;
              const demoPath = result && typeof result === 'object' ? result.path : 'demo.md';
              if (demoContent && !demoContent.trim().startsWith('<!DOCTYPE') && !demoContent.trim().startsWith('<html')) {
                await window.editor._openBundledFile('demo.md', demoContent, demoPath);
              }
            } catch (_) {
              // demo.md 读取失败不影响主功能
            }
          }
        }
        // 持久化当前应用版本，供下次启动比对
        if (currentVersion) {
          localStorage.setItem('tizumark-app-version', currentVersion);
        }
      } catch (e) {
        console.warn('Failed to load session / cli args:', e);
      }
    } // if (boot.detached) 主/分离窗口恢复分支闭合

    if (!boot.detached) {
      externalOpenReady = true;
      await drainExternalFileOpens();
      // Also expose a wakeup for the main window's return to the foreground.
      window.addEventListener('focus', () => { void drainExternalFileOpens(); });
      if (TauriApi.isAvailable()) window.setInterval(() => { void drainExternalFileOpens(); }, 1500);
    }
    updateLoadingProgress(100, tInit('progressReady'));
    await window.editor.initFileWatcher();
    await new Promise(r => setTimeout(r, 300));
  } catch (e) {
    console.error('Initialization error:', e);
    // 初始化异常对用户可见（否则整页空白无提示）；toast:false 避免依赖尚未就绪的 UI，改用页面顶部错误条
    try {
      if (window.editor && window.editor.reportError) {
        window.editor.reportError('E_INIT', { error: e, toast: false });
      }
      const bar = document.createElement('div');
      bar.className = 'fatal-error-bar';
      bar.textContent = '编辑器初始化失败，请重启应用。如反复出现，请将此界面截图反馈给开发者。';
      // 固定底部条，不遮挡 Tauri 标题栏/窗口控制按钮/工具栏菜单
      bar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:100000;' +
        'background:#b00020;color:#fff;font:12px/1.5 system-ui,-apple-system,sans-serif;' +
        'padding:8px 14px;box-shadow:0 -2px 6px rgba(0,0,0,.25);';
      document.body.appendChild(bar);
    } catch (_) {}
  } finally {
    clearTimeout(loadingSafetyTimer);
    window.editor?.hideLoading();
  }
});
