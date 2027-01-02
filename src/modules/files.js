// 文件/文件夹读写、会话与文件树操作
// 从 src/app.js 拆分而来：方法体原样搬运，经 mixin 挂到 MarkdownEditor.prototype，
// 因此方法内的 this 仍指向编辑器实例，模块之间可继续用 this.xxx() 互调。
(function () {
  'use strict';
  const { Tab, dialogOpen, dialogSave } = TMConst;

  const mixin = {
      newFile() {
        this.addTab(this.t('untitled'), '', null);
        this.setViewMode('edit');
        this.setStatus(this.t('newFileCreated'));
      },
      async reloadFile() {
        const tab = this.activeTab;
        if (!tab || !tab.filePath) {
          this.setStatus(this.t('noFileToReload') || '当前文件无关联路径，无法重新加载');
          return;
        }
        this.showLoading();
        try {
          // 阅读位置按「行 + 行内偏移」记录，不按像素：外部改动常让上方内容变长/变短，
          // 像素还原会把视口落到别的段落（甚至文首）。
          const anchor = this._captureReadingAnchor();
          const content = await TauriApi.readFile({ path: tab.filePath });
          tab.content = content;
          tab.savedContent = content;
          // 重新加载：markdown 和图片都可能在外部被改动，清图片 base64 缓存强制重读
          this._imageBase64Cache.clear();
          // 上方增删行会让行号整体漂移：先按行文本把锚点重定位到新文档
          this._resolveAnchorShift(anchor, content);
          this.cm.setValue(content);
          // 取消 change 事件调度的 debounced 预览更新，后续显式调用 updatePreview 替代
          clearTimeout(this.debounceTimer);
          if (anchor.cursor) {
            const line = Math.min(anchor.cursor.line, Math.max(this.cm.lineCount() - 1, 0));
            this.cm.setCursor({ line, ch: anchor.cursor.ch });
          }
          this.cm.clearHistory();
          // 所见即所得：setValue 销毁了全部行 widget，旧遮罩表全是死节点，
          // 增量刷新只会复用死标记 → 必须整篇重建（光标已就位，活动块按新光标判定）
          if (this.viewMode === 'wysiwyg' && typeof this.renderWysiwygMasks === 'function') {
            this.renderWysiwygMasks();
          }
          await this.updatePreview();
          // 统一恢复阅读位置（编辑器按源码行、预览按 data-source-line 锚定）
          this._applyReadingAnchor(anchor);
          // 重载成功后编辑器已与磁盘一致：清掉「外部已修改」标记与提示条，
          // 否则从工具栏/菜单重载后横幅仍停在原处（横幅入口由 dismissExternalChange 负责出队）
          tab.pendingExternalChange = false;
          tab.externalRecovered = false;
          tab.fileMissing = false;
          tab.fileMissingDismissed = false;
          if (Array.isArray(this._externalQueue)) {
            const qi = this._externalQueue.indexOf(tab);
            if (qi !== -1) this._externalQueue.splice(qi, 1);
          }
          if (Array.isArray(this._missingQueue)) {
            const mi = this._missingQueue.indexOf(tab);
            if (mi !== -1) this._missingQueue.splice(mi, 1);
          }
          await this.refreshFileMeta(tab);
          this.updateExternalChangeBanner();
          this.updateWordCount();
          this.updateOutline();
          this.updateTabDisplay();
          this.setStatus(`${this.t('reloaded') || '已重新加载'}: ${tab.name}`);
        } catch (err) {
          this.reportError('E_IO', { context: { path: tab.filePath }, error: err, params: { name: tab.name } });
        } finally {
          this.hideLoading();
        }
      },
      // 记录当前阅读位置：编辑器取「视口顶所在行 + 该行已经滚过的像素」，
      // 预览取「视口内第一个可见 data-source-line 元素 + 它相对视口顶的偏移」。
      // 同时记下行文本：外部改动常让上方增删行，行号会整体漂移，只靠行号还原会把
      // 读者丢到别的段落（纯阅读模式编辑器隐藏时行号更是恒为 0）。
      _captureReadingAnchor() {
        const anchor = { line: 0, left: 0, offset: 0, text: '', previewLine: null, previewOffset: 0, previewTop: 0, cursor: null };
        const cm = this.cm;
        const container = document.querySelector('.editor-container');
        const editorHidden = !!(container && (container.classList.contains('preview-mode') || container.classList.contains('editor-collapsed')));
        if (cm && !editorHidden) {
          try {
            const info = cm.getScrollInfo();
            const top = Math.max(0, (info && info.top) || 0);
            const line = typeof cm.lineAtHeight === 'function' ? cm.lineAtHeight(top, 'local') : 0;
            const lineTop = typeof cm.heightAtLine === 'function' ? cm.heightAtLine(line, 'local') : 0;
            anchor.line = Math.max(0, line | 0);
            anchor.left = (info && info.left) || 0;
            anchor.offset = Math.max(0, top - (lineTop || 0));
            anchor.text = (cm.getLine(anchor.line) || '').trim();
          } catch (_) { /* 量不到就退回文首 */ }
        }
        if (cm) {
          try {
            const cur = cm.getCursor();
            anchor.cursor = { line: cur.line, ch: cur.ch, text: (cm.getLine(cur.line) || '').trim() };
          } catch (_) { /* 无光标 */ }
        }
        try {
          const pv = this.preview;
          if (pv) {
            anchor.previewTop = pv.scrollTop || 0;
            const pvTop = pv.getBoundingClientRect().top;
            for (const el of pv.querySelectorAll('[data-source-line]')) {
              const r = el.getBoundingClientRect();
              if (r.bottom - pvTop <= 0) continue; // 完全滚出视口上方
              const ln = parseInt(el.getAttribute('data-source-line'), 10);
              if (!isFinite(ln)) continue;
              anchor.previewLine = ln;
              anchor.previewOffset = r.top - pvTop; // 通常 ≤ 0（元素顶已滚过视口顶）
              break;
            }
            // 纯阅读/编辑器折叠：编辑器量不到位置，改用预览首个可见块的首行做行锚点
            if (editorHidden && anchor.previewLine != null && cm) {
              anchor.line = Math.max(0, anchor.previewLine - 1);
              anchor.text = (cm.getLine(anchor.line) || '').trim();
            }
          }
        } catch (_) { /* 预览无可锚元素 */ }
        return anchor;
      },
      // 外部改动后把锚点行号从旧文档重定位到新文档：先看同一行号文本是否一致，
      // 不一致就以视口顶行文本向上下两侧找最近的一行，按位移同步 line / previewLine / 光标行。
      // 找不到（该行本身被改写）时保留原行号（与旧行为一致）。
      _resolveAnchorShift(anchor, content) {
        if (!anchor) return 0;
        const lines = String(content == null ? '' : content).split('\n');
        const lastLine = Math.max(lines.length - 1, 0);
        const norm = (i) => String(lines[i] || '').trim();
        const findLine = (line, text) => {
          const start = Math.min(Math.max(line || 0, 0), lastLine);
          const want = String(text || '').trim();
          if (!want) return start;
          if (norm(start) === want) return start;
          const limit = Math.max(lines.length, 400);
          for (let d = 1; d <= limit; d++) {
            const up = start - d;
            const down = start + d;
            if (up >= 0 && norm(up) === want) return up;
            if (down <= lastLine && norm(down) === want) return down;
          }
          return start;
        };
        const oldLine = Math.max(0, anchor.line || 0);
        const newLine = findLine(oldLine, anchor.text);
        const shift = newLine - oldLine;
        anchor.line = newLine;
        if (anchor.previewLine != null) {
          // 预览块首行按同一位移跟随（块首行文本不一定等于视口顶行文本）
          anchor.previewLine = Math.min(Math.max(1, anchor.previewLine + shift), lastLine + 1);
        }
        if (anchor.cursor) {
          anchor.cursor.line = findLine(Math.max(0, anchor.cursor.line || 0), anchor.cursor.text);
        }
        return shift;
      },
      // 按 _captureReadingAnchor 的锚点还原。与 _restoreSwitchScroll 同口径：
      // 先关滚动同步双锁，落定后下一 tick 交还给用户滚动。
      // ⚠️ 必须先落一次、再在约 1.5s 内做有限次收敛：WYSIWYG 在 setValue 后会重建遮罩，
      // 且全量模式是「视口先挂 + 其余分批补挂」——上方块陆续补挂会持续压缩文档高度，
      // 单次还原必然被这些重排击穿，表现为「重载后回到文首/停在别处」。
      // 每轮都按当前高度重新计算目标，连续两轮都贴住目标（≤24px）才停。
      _applyReadingAnchor(anchor, attempt) {
        const cm = this.cm;
        if (!anchor || !cm) return;
        attempt = attempt || 0;
        if (attempt === 0) this._readingAnchorDrift = null;
        let target = 0;
        try {
          const lastLine = Math.max(cm.lineCount() - 1, 0);
          const line = Math.min(Math.max(anchor.line || 0, 0), lastLine);
          const lineTop = typeof cm.heightAtLine === 'function' ? cm.heightAtLine(line, 'local') : 0;
          target = Math.max(0, (lineTop || 0) + (anchor.offset || 0));
          this._canScroll.editor = false;
          this._canScroll.preview = false;
          cm.scrollTo(anchor.left || 0, target);
          this._restorePreviewAnchor(anchor);
          setTimeout(() => this._resumeScroll(), 0);
        } catch (_) { /* 还原失败按默认位置 */ return; }
        if (attempt >= 12) return;
        setTimeout(() => {
          try {
            const now = this.cm.getScrollInfo().top;
            const drift = Math.abs(now - target);
            const prevDrift = this._readingAnchorDrift;
            this._readingAnchorDrift = drift;
            // 本轮没贴住、或上一轮没贴住（高度仍在变化）→ 继续收敛
            if (drift > 24 || (prevDrift != null && prevDrift > 24)) this._applyReadingAnchor(anchor, attempt + 1);
          } catch (_) { /* 忽略 */ }
        }, 120);
      },
      // 预览侧还原：以 data-source-line 元素为锚做位移补偿；无锚点时退回像素位置。
      _restorePreviewAnchor(anchor) {
        const pv = this.preview;
        if (!pv) return;
        const el = anchor.previewLine != null ? pv.querySelector(`[data-source-line="${anchor.previewLine}"]`) : null;
        if (el) {
          const pvTop = pv.getBoundingClientRect().top;
          const delta = (el.getBoundingClientRect().top - pvTop) - anchor.previewOffset;
          pv.scrollTop = Math.max(0, pv.scrollTop + delta);
        } else {
          const maxScroll = Math.max(pv.scrollHeight - pv.clientHeight, 0);
          pv.scrollTop = Math.min(anchor.previewTop || 0, maxScroll);
        }
      },
      async openFile() {
        try {
          const selected = await dialogOpen({
            multiple: true,
            filters: [
              { name: 'Markdown', extensions: ['md', 'markdown', 'txt'] },
              { name: 'Mermaid', extensions: ['mmd', 'mermaid'] },
              { name: this.t('allFiles'), extensions: ['*'] }
            ]
          });
  
          if (!selected) return;
          this.showLoading();
          const files = Array.isArray(selected) ? selected : [selected];
          let openedCount = 0;
  
          for (const filePath of files) {
            const existingIndex = this.tabs.findIndex(t => t.filePath && this._pathKey(t.filePath) === this._pathKey(filePath));
            if (existingIndex !== -1) {
              await this.switchTab(existingIndex);
              continue;
            }
            try {
              const kind = window.FileTypes.classifyFile(filePath);
              if (kind === 'unsupported') { this.showToast(this.t('formatUnsupported'), 'warning'); continue; }
              const content = kind === 'image' ? '' : await this.readFileNormalized(filePath);
              const name = filePath.split(/[/\\]/).pop();
              await this.addTab(name, content, filePath, kind);
              openedCount++;
            } catch (e) {
              console.error('Failed to open file:', filePath, e);
            }
          }
          this.syncViewModeToTab();
          this.applyViewMode();
          this.updateWordCount();
          this.setStatus(openedCount > 0 ? this.t('openedFiles', { n: openedCount }) : this.t('alreadyOpen'));
        } catch (error) {
          // 多选打开时单个文件失败：弹 toast 而非仅 console，避免用户无感
          this.reportError(error.code || 'E_IO', { context: { path: error.path }, error, params: error.params, detail: error.detail });
        } finally {
          this.hideLoading();
        }
      },
      // 会话键：主窗口固定键；分离编辑器窗口按 label 拆键（同源 localStorage 全窗口共享，
      // 不拆则多窗口 saveSession 互相覆盖）。_detachedLabel 由 app.js boot 分离分支设置；
      // 测试可直接注入。boot 参数与键口径见 multi-window.js / 设计文档定案 4。
      sessionKey() {
        // 单一来源：优先用 boot 注入的 _detachedLabel；缺失时解析一次 URL 并回填，
        // 之后不再重复解析（避免两套来源长期并存漂移）。
        if (!this._detachedLabel) {
          const boot = (window.TMMultiWindow && window.TMMultiWindow.parseBootParams)
            ? window.TMMultiWindow.parseBootParams(window.location.search)
            : null;
          if (boot && boot.detached) this._detachedLabel = boot.label;
        }
        return this._detachedLabel ? 'tizumark-session-' + this._detachedLabel : 'tizumark-session';
      },
      loadSession() {
        try {
          const raw = localStorage.getItem(this.sessionKey());
          if (!raw) return null;
          const data = JSON.parse(raw);
          // v3 兼容读 v2：v2 没有 folderSessions，补空对象即可（顶层 tabs 仍是当前文件夹）
          if (!data || (data.version !== 2 && data.version !== 3)) return null;
          if (!data.folderSessions || typeof data.folderSessions !== 'object') data.folderSessions = {};
          return data;
        } catch (e) {
          return null;
        }
      },
      _serializeTabs() {
        return this.tabs
          .filter(t => t.filePath)
          .map(t => ({
            name: t.name,
            filePath: t.filePath,
            cursorPos: t.cursorPos || { line: 0, ch: 0 },
            scrollPos: t.scrollPos || { top: 0, left: 0 },
            previewScrollTop: t.previewScrollTop || 0,
            fileMeta: t.fileMeta || null,
          }));
      },
      // 当前文件夹的标签快照。切换文件夹前调用；切走时 tab 被关闭，切回靠它恢复。
      _snapshotCurrentFolder() {
        if (!this.workspaceFolder) return;
        if (!this.folderSessions || typeof this.folderSessions !== 'object') this.folderSessions = {};
        this.folderSessions[this._pathKey(this.workspaceFolder)] = {
          tabs: this._serializeTabs(),
          activeFilePath: (this.activeTab && this.activeTab.filePath) ? this.activeTab.filePath : null,
          emptyTabs: this.tabs.length === 0,
          expandedFolders: this.expandedFolders ? Array.from(this.expandedFolders) : [],
        };
      },
      saveSession() {
        try {
          // 兜底：若调用点在切换流程之外直接落盘，也把当前文件夹快照带上。
          this._snapshotCurrentFolder();
          const data = {
            version: 3,
            // 顶层 emptyTabs 必须保留：无 workspaceFolder（只开单文件或首次启动）时
            // 没有 folderSessions key 可挂，关光标签重启仍要靠它维持空态。
            emptyTabs: this.tabs.length === 0,
            activeFilePath: (this.activeTab && this.activeTab.filePath) ? this.activeTab.filePath : null,
            tabs: this._serializeTabs(),
            workspaceFolder: this.workspaceFolder || null,
            expandedFolders: this.expandedFolders ? Array.from(this.expandedFolders) : [],
            folderSessions: this.folderSessions || {},
          };
          localStorage.setItem(this.sessionKey(), JSON.stringify(data));
        } catch (e) { /* ignore */ }
      },
      // 分离窗口 boot：从交接负载重建 Tab（内容/未保存态已随迁，不读盘）。
      // 口径对齐 restoreSession：kind 经 classifyFile 归一（防图片被当文本读）、
      // 源窗口的加载失败态（_loadError）在此可见化；光标/滚动/预览滚动原样带回。
      restoreDetachedTab(st) {
        st = st || {};
        const fallbackName = st.filePath ? st.filePath.split(/[/\\]/).pop() : `${this.t('untitled')}0`;
        const tab = new Tab(st.name || fallbackName, st.content || '', st.filePath, st.kind || 'markdown');
        if (tab.filePath && window.FileTypes && window.FileTypes.classifyFile) {
          tab.kind = window.FileTypes.classifyFile(tab.filePath);
        }
        tab.savedContent = st.savedContent != null ? st.savedContent : (st.content || '');
        tab.cursorPos = st.cursorPos || { line: 0, ch: 0 };
        tab.scrollPos = st.scrollPos || { top: 0, left: 0 };
        tab.previewScrollTop = st.previewScrollTop || 0;
        tab.fileMeta = st.fileMeta || null;
        tab.pendingExternalChange = !!st.pendingExternalChange;
        tab._loaded = true; // 内容已随迁，不再读盘
        tab._loadError = !!st._loadError;
        if (tab._loadError && tab.filePath) {
          this.reportError('E_NOT_FOUND', { context: { path: tab.filePath }, params: { name: tab.name }, error: new Error('handoff carried _loadError') });
        }
        return tab;
      },
      async restoreSession() {
        const session = this.loadSession();
        if (!session) return false;
        this.folderSessions = session.folderSessions || {};
        const tabs = session.tabs || [];
        const workspaceFolder = session.workspaceFolder || null;
        // 允许 0 标签：命中 emptyTabs 时直接覆盖构造器默认单标签并进入空态，
        // 不再走下面两处 return false / 补空白 Tab 分支。
        if (session.emptyTabs && tabs.length === 0) {
          this.tabs = [];
          this.activeTabIndex = -1;
          this.updateTabBar();
          if (workspaceFolder) {
            this.workspaceFolder = workspaceFolder;
            this.expandedFolders = new Set(session.expandedFolders || []);
            await this.renderFolderTree();
            this.applySidebarState();
            this.updateOutline();
            this.startFolderWatch();
          }
          return true;
        }
        if (tabs.length === 0 && !workspaceFolder) return false;
  
        const restored = [];
        for (const st of tabs) {
          if (!st.filePath) continue;
          const tab = new Tab(st.name || st.filePath.split(/[/\\]/).pop(), '', st.filePath);
          // 恢复时必须按后缀正确分类 kind：否则图片会被当成 markdown，
          // 后续 ensureTabLoaded 仍按文本读取二进制 → 显示成代码
          if (window.FileTypes && window.FileTypes.classifyFile) {
            tab.kind = window.FileTypes.classifyFile(st.filePath);
          }
          tab.cursorPos = st.cursorPos || { line: 0, ch: 0 };
          tab.scrollPos = st.scrollPos || { top: 0, left: 0 };
          tab.previewScrollTop = st.previewScrollTop || 0;
          tab.fileMeta = st.fileMeta || null;
          tab._loaded = false;
          restored.push(tab);
        }
        if (restored.length === 0 && !workspaceFolder) return false;
        if (restored.length === 0) {
          restored.push(new Tab(`${this.t('untitled')}${this.untitledCounter++}`));
        }
  
        this.tabs = restored;
        this.activeTabIndex = 0;
        if (session.activeFilePath) {
          const idx = this.tabs.findIndex(t => t.filePath === session.activeFilePath);
          if (idx !== -1) this.activeTabIndex = idx;
        }
  
        const active = this.activeTab;
        if (active && active.filePath) {
          // 图片不按文本读取（否则二进制被当代码显示），与 ensureTabLoaded / switchTab 保持一致
          let _activeKind = active.kind;
          if (active.filePath && window.FileTypes && window.FileTypes.classifyFile) {
            _activeKind = window.FileTypes.classifyFile(active.filePath);
          }
          if (_activeKind === 'image') {
            active.content = '';
            active.savedContent = '';
            active._loaded = true;
          } else {
            try {
              const content = await this.readFileNormalized(active.filePath);
              active.content = content;
              active.savedContent = content;
            } catch (e) {
              // 读盘失败（文件被删除/移动/无权限）：保留标签页但标记为加载失败，
              // 不改 content/savedContent（避免后续保存用空内容覆盖原文件）
              active._loadError = true;
              this.reportError('E_NOT_FOUND', { context: { path: active.filePath }, params: { name: active.name }, error: e });
            }
            active._loaded = true;
          }
        } else if (active) {
          active._loaded = true;
        }
  
        await Promise.all(this.tabs.map(t => this.refreshFileMeta(t)));
        // 会话恢复时若原路径已不存在（被移动/删除），统一进「文件缺失」态而非静默载入缓存
        if (!Array.isArray(this._missingQueue)) this._missingQueue = [];
        for (const t of this.tabs) {
          if (t.filePath && t.fileMeta === null) {
            t.fileMissing = true;
            t.fileMissingDismissed = false;
            t.pendingExternalChange = false;
            if (!this._missingQueue.includes(t)) this._missingQueue.push(t);
          }
        }
  
        // 同 switchTab：setValue 会同步触发 scroll / cursorActivity 事件，污染 activeTab.scrollPos / cursorPos，先取快照
        const restoreCursor = (active && active.cursorPos) || { line: 0, ch: 0 };
        const restoreScroll = (active && active.scrollPos) || { top: 0, left: 0 };
        const restorePreviewTop = (active && active.previewScrollTop) || 0;
  
        this.cm.setValue((this.activeTab && this.activeTab.content) || '');
        this.cm.setCursor(restoreCursor);
        this.cm.clearHistory();
        this.updateTabBar();
        this.updateTabDisplay();
        this.updateExternalChangeBanner();
        this.syncViewModeToTab();
        // 会话恢复也要按后缀重算高亮：否则重启后 txt 仍带 gfm 高亮
        this._applyCodeMode(active && active.filePath && window.FileTypes && window.FileTypes.extOf
          ? window.FileTypes.extOf(active.filePath) : '');
        await this.updatePreview();
        // 统一恢复该 tab 记忆的编辑器/预览滚动位置（临时关闭滚动同步避免互相重定位）
        this._restoreSwitchScroll(restoreScroll, restorePreviewTop);
        this.updateOutline();
        this.updateWordCount();
        this.highlightTreeActiveFile();
  
        if (workspaceFolder) {
          this.workspaceFolder = workspaceFolder;
          this.expandedFolders = new Set(session.expandedFolders || []);
          await this.renderFolderTree();
          this.applySidebarState();
          this.updateOutline();
          this.saveSession();
          this.startFolderWatch();
        }
        return true;
      },
      async openFilePath(filePath) {
        // 类型判断：unsupported 直接提示，不打开
        const kind = (window.FileTypes && window.FileTypes.classifyFile)
          ? window.FileTypes.classifyFile(filePath)
          : 'markdown';
        if (kind === 'unsupported') {
          this.showToast(this.t('formatUnsupported'), 'warning');
          this.setStatus(this.t('formatUnsupported'));
          return;
        }
        // loading 层按需挂（issue #74）：仅新开文件时显示，覆盖下方 readFileNormalized
        // 的磁盘读取阶段；已存在的 tab 走 switchTab（其内部按需挂——已加载 tab 不闪，
        // 无条件挂叠加 hidePaneLoading 的 180ms 最短显示 = 从文件树点开已打开文件必闪）
        const existingIndex = this.tabs.findIndex(t => t.filePath && this._pathKey(t.filePath) === this._pathKey(filePath));
        const needsPaneLoad = existingIndex === -1;
        if (needsPaneLoad) this._beginPaneLoad();
        try {
          if (existingIndex !== -1) {
            await this.switchTab(existingIndex);
            this.revealActiveTab?.();
            this.saveSession();
            return;
          }
          // 图片：不读文本内容，预览面板内显示图片
          if (kind === 'image') {
            const name = filePath.split(/[/\\]/).pop();
            await this.addTab(name, '', filePath, 'image');
            this.viewMode = 'preview';
            this.applyViewMode();
            this.updateWordCount();
            this.setStatus(this.t('fileOpened', { name }));
            this.saveSession();
            return;
          }
          const content = await this.readFileNormalized(filePath);
          const openedWhileReading = this.tabs.findIndex(t => t.filePath && this._pathKey(t.filePath) === this._pathKey(filePath));
          if (openedWhileReading !== -1) {
            await this.switchTab(openedWhileReading);
            this.revealActiveTab?.();
            this.saveSession();
            return;
          }
          const name = filePath.split(/[/\\]/).pop();
          // text：按原始文本显示（不按 Markdown 渲染）；markdown：现有渲染管线
          await this.addTab(name, content, filePath, kind);
          // 按扩展名设置编辑器语法高亮（image 不进入编辑器）
          if (kind === 'text' || kind === 'mermaid') {
            const ext = (window.FileTypes && window.FileTypes.extOf) ? window.FileTypes.extOf(filePath) : '';
            this._applyCodeMode(ext);
          } else {
            this._applyCodeMode('md');
          }
          // 视图模式：text 强制编辑；markdown 优先会话记忆（_sessionMdViewMode），其次设置默认视图
          this.viewMode = (kind === 'text' || kind === 'mermaid') ? 'edit' : (this._sessionMdViewMode || this.settings.defaultView || 'preview');
          this.applyViewMode();
          this.updateWordCount();
          this.setStatus(this.t('fileOpened', { name }));
          this.saveSession();
        } catch (e) {
          // 打开失败：结构化错误码（E_NOT_FOUND/E_PERMISSION/...）或兜底 E_IO，用户可见 toast + 开发可见 console
          this.reportError(e.code || 'E_IO', { context: { path: filePath }, error: e, params: e.params, detail: e.detail });
        } finally {
          if (needsPaneLoad) this._endPaneLoad();
        }
      },
      // 非 Markdown 明文文件：按扩展名选择 CodeMirror 语法高亮模式（仅高亮，不改变编辑行为）
      _applyCodeMode(ext) {
        if (!this.cm || typeof this.cm.setOption !== 'function') return;
        // .txt 是纯文本：显式关掉所有语法高亮（不能提前 return，否则会继承上一个标签的 mode）。
        const _ext = (ext || '').toLowerCase();
        const _isTxt = ['txt', 'mmd', 'mermaid'].includes(_ext) || (!ext && this.activeTab && this.activeTab.filePath
          && /\.txt$/i.test(this.activeTab.filePath));
        if (_isTxt) {
          try { this.cm.setOption('mode', null); } catch (e) { /* CM5 支持 null，兜底忽略 */ }
          return;
        }
        // md/markdown 与未知扩展名兜底必须复用 editor-core 的基础配置（TMConst.MD_MODE_CFG，
        // 含行内格式 token 中和 tokenTypeOverrides）——裸 'gfm' 字符串会把该配置整体覆盖丢失，
        // **粗体** 等重新出现格式化外观（2026-11-15 真机实锤：打开 demo.md 后 token 回退）。
        const MD_MODE_CFG = window.TMConst && window.TMConst.MD_MODE_CFG;
        const mdMode = (MD_MODE_CFG && typeof MD_MODE_CFG === 'object') ? MD_MODE_CFG : 'gfm';
        const map = {
          js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
          ts: 'javascript', tsx: 'javascript',
          py: 'python', pyw: 'python',
          rs: 'rust',
          html: 'htmlmixed', htm: 'htmlmixed',
          xml: 'xml', svg: 'xml',
          css: 'css',
          json: 'javascript',
          yml: 'yaml', yaml: 'yaml',
          sh: 'shell', bash: 'shell', zsh: 'shell',
          md: mdMode, markdown: mdMode,
        };
        const mode = map[(ext || '').toLowerCase()] || mdMode;
        try { this.cm.setOption('mode', mode); } catch (e) { try { this.cm.setOption('mode', mdMode); } catch (_) {} }
      },
      async openFolder() {
        try {
          const selected = await dialogOpen({ directory: true });
          if (!selected) return;
          const folderPath = Array.isArray(selected) ? selected[0] : selected;
          if (!folderPath) return;
          await this.openFolderPath(folderPath);
        } catch (e) {
          this.setStatus(this.t('openFailed') + ': ' + e);
        }
      },
      // 切换文件夹前处理所有脏标签：保存 / 放弃（回退内容但保留 tab）/ 取消（中止切换）。
      // 必须在任何 workspaceFolder / DOM / watcher 副作用之前执行，取消后才能保持原状。
      async _promptAllDirtyTabs() {
        for (const tab of this.tabs) {
          if (!tab.isModified) continue;
          const result = await this.showSaveDialog(this.t('saveChanges'), `${tab.name} ${this.t('fileModified')}`);
          if (result === 'cancel') return false;
          if (result === 'discard') {
            tab.content = tab.savedContent;
            continue;
          }
          try {
            if (tab.filePath) {
              await TauriApi.writeFile({ path: tab.filePath, content: tab.content });
            } else {
              const picked = await dialogSave({
                filters: [
                  { name: 'Markdown', extensions: ['md'] },
                  { name: 'Mermaid', extensions: ['mmd', 'mermaid'] },
                  { name: this.t('allFiles'), extensions: ['*'] }
                ]
              });
              if (!picked) return false;
              tab.filePath = await this.writeNewFileSafe(picked, tab.content);
              tab.name = this.baseName(tab.filePath);
            }
            tab.savedContent = tab.content;
            await this.refreshFileMeta(tab);
          } catch (e) {
            this.setStatus(`${this.t('saveFailed')}: ${e}`);
            return false;
          }
        }
        return true;
      },
      // 从文件夹快照恢复标签（视图上恢复，不复用 restoreSession——后者会覆盖全局 workspaceFolder）。
      async _restoreFolderSnapshot(snap) {
        snap = snap || {};
        const states = Array.isArray(snap.tabs) ? snap.tabs : [];
        const restored = [];
        for (const st of states) {
          if (!st.filePath) continue;
          const tab = new Tab(st.name || this.baseName(st.filePath), '', st.filePath, 'markdown');
          if (window.FileTypes && window.FileTypes.classifyFile) tab.kind = window.FileTypes.classifyFile(st.filePath);
          tab.cursorPos = st.cursorPos || { line: 0, ch: 0 };
          tab.scrollPos = st.scrollPos || { top: 0, left: 0 };
          tab.previewScrollTop = st.previewScrollTop || 0;
          tab.fileMeta = st.fileMeta || null;
          tab._loaded = false;
          restored.push(tab);
        }
        this.tabs = restored;
        this.activeTabIndex = 0;
        if (snap.activeFilePath) {
          const idx = this.tabs.findIndex(t => this._pathKey(t.filePath) === this._pathKey(snap.activeFilePath));
          if (idx !== -1) this.activeTabIndex = idx;
        }
        if (this.tabs.length === 0) {
          this.activeTabIndex = -1;
          if (this.cm) this.cm.setValue('');
          this.updateTabBar();
          return;
        }
        if (this.cm && this.cm.getOption && this.cm.getOption('readOnly')) this.cm.setOption('readOnly', false);
        const active = this.activeTab;
        await this.ensureTabLoaded(active);
        const cursor = active.cursorPos || { line: 0, ch: 0 };
        const scroll = active.scrollPos || { top: 0, left: 0 };
        const previewTop = active.previewScrollTop || 0;
        this.cm.setValue(active.content || '');
        this.cm.setCursor(cursor);
        this.cm.clearHistory();
        this.updateTabBar();
        this.updateTabDisplay();
        this.updateExternalChangeBanner();
        this.syncViewModeToTab();
        this._applyCodeMode(active.filePath && window.FileTypes && window.FileTypes.extOf
          ? window.FileTypes.extOf(active.filePath) : '');
        await this.updatePreview();
        this._restoreSwitchScroll(scroll, previewTop);
        this.updateOutline();
        this.updateWordCount();
        this.highlightTreeActiveFile();
      },
      // 切换工作区的唯一入口：openFolderPath / closeFolder / goToParentWorkspace 都走这里。
      // 切走时「关闭」旧文件夹的 tab 只是视图上移除，快照留在 folderSessions；切回自动恢复。
      async switchWorkspace(folderPath, { confirm = true } = {}) {
        if (!folderPath) return false;
        const oldFolder = this.workspaceFolder || null;
        if (oldFolder && this._pathKey(oldFolder) === this._pathKey(folderPath)) return false;
        if (confirm && oldFolder) {
          const ok = await this.showConfirmDialog(
            this.t('switchWorkspaceTitle'), this.t('switchWorkspaceMsg', { path: folderPath })
          );
          if (!ok) return false;
        }
        // 保存提示必须在任何副作用之前；用户取消时 UI 与数据保持原状
        if (!(await this._promptAllDirtyTabs())) return false;
        this._snapshotCurrentFolder();
        this.tabs = [];
        this.activeTabIndex = -1;
        if (this.cm) { this.cm.setValue(''); this.cm.clearHistory(); }
        this.updateTabBar();

        this.workspaceFolder = folderPath;
        const snap = (this.folderSessions || {})[this._pathKey(folderPath)];
        this.expandedFolders = new Set(snap && Array.isArray(snap.expandedFolders) ? snap.expandedFolders : []);
        await this._restoreFolderSnapshot(snap);
        await this.renderFolderTree();
        this.applySidebarState();
        this.updateOutline();
        await this.startFolderWatch();
        this.addRecentWorkspace(folderPath);
        this.saveSession();
        this.setStatus(this.t('folderOpened', { path: folderPath }));
        return true;
      },
      // 直接按给定路径加载为工作区目录（不走 dialog）。
      // CLI 参数 / file-open 事件 / drag-drop 都复用此入口。
      async openFolderPath(folderPath) {
        if (!folderPath) return;
        this.showLoading();
        try {
          await this.switchWorkspace(folderPath, { confirm: false });
        } catch (e) {
          this.setStatus(this.t('openFailed') + ': ' + e);
        } finally {
          this.hideLoading();
        }
      },
      // 运行中收到目录（拖放 / 二次实例 file-open）时的工作区切换入口：
      // 已有不同工作区则弹确认框，取消则忽略该目录；启动 CLI 场景传 confirm=false 直接打开。
      async maybeOpenFolderPath(folderPath, { confirm = true } = {}) {
        if (!folderPath) return false;
        if (confirm && this.workspaceFolder && this.workspaceFolder !== folderPath) {
          const ok = await this.showConfirmDialog(
            this.t('switchWorkspaceTitle'),
            this.t('switchWorkspaceMsg', { path: folderPath })
          );
          if (!ok) return false;
        }
        await this.openFolderPath(folderPath);
        return true;
      },
      // 统一「一批路径按目录/文件分发」：目录加载为工作区（仅第一个，多余目录提示忽略），
      // 文件走 openFilePath。drag-drop / file-open 事件 / 启动 CLI 参数三处入口共用。
      async openPathsSmart(paths, { confirmWorkspaceSwitch = true } = {}) {
        let dirOpened = false;
        const ignoredDirs = [];
        for (const p of paths || []) {
          if (!p || p.startsWith('-')) continue;
          try {
            let isDir = false;
            try { isDir = await TauriApi.isDirectory({ path: p }); }
            catch (_) { /* 非 Tauri 环境或路径不可访问，按文件处理 */ }
            if (isDir) {
              if (dirOpened) {
                ignoredDirs.push(p);
                continue;
              }
              const opened = await this.maybeOpenFolderPath(p, { confirm: confirmWorkspaceSwitch });
              if (opened) dirOpened = true;
            } else {
              await this.openFilePath(p);
            }
          } catch (err) {
            this.setStatus(`${this.t('openFailed')}: ${err}`);
          }
        }
        // 多余目录合并成一条 toast，避免一次拖十几个文件夹时刷屏
        if (ignoredDirs.length > 0) {
          this.showToast(this.t('extraDirsIgnoredBatch', { n: ignoredDirs.length }), 'warning');
        }
      },
      async closeFolder() {
        if (!(await this._promptAllDirtyTabs())) return;
        this._snapshotCurrentFolder();
        this.workspaceFolder = null;
        this.expandedFolders = new Set();
        this.tabs = [];
        this.activeTabIndex = -1;
        if (this.cm) this.cm.setValue('');
        this.updateTabBar();
        await this.renderFolderTree();
        this.saveSession();
        try { await TauriApi.stopWatch(); } catch (e) { /* ignore */ }
      },
      // 开始监听工作区目录树变化（先停掉旧的，避免重复监听）。外部增删目录/文件时会收到 folder-changed 事件
      async startFolderWatch() {
        if (!this.workspaceFolder) return;
        try { await TauriApi.stopWatch(); } catch (e) { /* ignore */ }
        try { await TauriApi.watchFolder({ path: this.workspaceFolder }); }
        catch (e) {
          console.warn('[folder-watch] failed:', e);
          this.showToast(this.t('folderWatchFailed'), 'warning');
        }
      },
      // 文件夹监听异常处理：弹确认框提供「重新监听（确认）/ 继续使用（取消）」。
      // 手动触发所以无自动重挂的风暴风险；_folderWatchDialogOpen 防重入（panic 反复时
      // 避免弹窗互相覆盖、监听叠加）
      async _handleFolderWatchError(event) {
        if (this._folderWatchDialogOpen) return;
        this._folderWatchDialogOpen = true;
        try {
          const detail = event && event.payload && event.payload.message
            ? '：' + event.payload.message
            : '';
          const ok = await this.showConfirmDialog(
            this.t('folderWatchErrorTitle'),
            this.t('folderWatchErrorMessage') + detail,
            async () => { await this.startFolderWatch(); },
          );
          if (ok) this.showToast(this.t('folderWatchRecovered'), 'success');
        } finally {
          this._folderWatchDialogOpen = false;
        }
      },
      // 收到 folder-changed 后防抖重建文件树（保留已展开目录），避免单次操作触发多次重渲染
      _scheduleTreeRefresh() {
        if (this._treeRefreshTimer) clearTimeout(this._treeRefreshTimer);
        this._treeRefreshTimer = setTimeout(() => {
          this._treeRefreshTimer = null;
          if (this.workspaceFolder) this.renderFolderTree();
        }, 400);
      },
      sortFolderEntries(entries, key, order, dirFirst = true) {
        const arr = entries.slice();
        const sign = order === 'desc' ? -1 : 1;
        arr.sort((a, b) => {
          if (dirFirst && a.is_dir !== b.is_dir) {
            return a.is_dir ? -1 : 1;
          }
          let cmp;
          if (key === 'time') {
            cmp = (a.mtime || 0) - (b.mtime || 0);
          } else if (key === 'created') {
            cmp = (a.created || a.mtime || 0) - (b.created || b.mtime || 0);
          } else {
            cmp = String(a.name).toLowerCase().localeCompare(String(b.name).toLowerCase());
          }
          return cmp * sign;
        });
        return arr;
      },
      // 文件大小自适应格式化：B / KB / MB / GB（保留 1 位小数，>=1000 才进级）
      formatFileSize(bytes) {
        const b = Number(bytes) || 0;
        if (b < 1024) return b + ' B';
        const units = ['KB', 'MB', 'GB', 'TB'];
        let val = b / 1024;
        let i = 0;
        // 按显示精度判断进位，避免 1023.9 KB 显示成 "1024 KB"
        const shown = (v) => (v >= 100 ? Math.round(v) : Math.round(v * 10) / 10);
        while (shown(val) >= 1024 && i < units.length - 1) {
          val /= 1024;
          i += 1;
        }
        return val.toFixed(val >= 100 ? 0 : 1) + ' ' + units[i];
      },
      // 修改时间友好格式化：今天显示 HH:mm，今年显示 MM-DD HH:mm，跨年显示 YYYY-MM-DD
      formatFileTime(mtime) {
        const ms = Number(mtime) || 0;
        if (!ms) return '';
        const d = new Date(ms);
        const now = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
        if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
          return hm;
        }
        const md = pad(d.getMonth() + 1) + '-' + pad(d.getDate());
        if (d.getFullYear() === now.getFullYear()) {
          return md + ' ' + hm;
        }
        return d.getFullYear() + '-' + md;
      },
      updateFolderSortOrderButton() {
        const el = document.getElementById('folder-sort-order');
        if (!el) return;
        const asc = (this.settings.fileSortOrder || 'asc') !== 'desc';
        // 排序字形：清晰的上下双箭头（升序=上箭头实色+下箭头淡显；降序反之），与面板 chevron 明显区分
        // 升序/降序：使用 Lucide arrow-up-narrow-wide / arrow-down-wide-narrow（条形由窄到宽表征顺序方向）
        const SORT_ASC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 8 4-4 4 4"/><path d="M7 4v16"/><path d="M11 12h4"/><path d="M11 16h7"/><path d="M11 20h10"/></svg>';
        const SORT_DESC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 16 4 4 4-4"/><path d="M7 20V4"/><path d="M11 4h10"/><path d="M11 8h7"/><path d="M11 12h4"/></svg>';
        el.innerHTML = asc ? SORT_ASC : SORT_DESC;
        el.classList.toggle('desc', !asc);
        el.title = this.t(asc ? 'sortAsc' : 'sortDesc');
        el.setAttribute('aria-pressed', String(asc));
      },
      // 文件树右键菜单首项文案：文件夹→「打开文件夹」，文件→「打开所在目录」（动态切换，i18n 键均有）
      updateFolderMenuLabel() {
        const span = document.getElementById('folder-open-label');
        if (!span) return;
        span.textContent = this.t(this._folderCtxIsDir ? 'openFolder' : 'openContainingFolder');
      },
      // 文件树右键的「目标目录」：
      //   - 文件夹 → 该文件夹本身
      //   - 文件   → 文件所在目录（即与它同级，这是右键文件时期望的行为）
      //   - 空白处 → 工作区根目录
      // 之前只有文件夹右键能新建，文件上和空白处的「新建文件/文件夹」是禁用的，用起来别扭。
      _fileTreeTargetDir() {
        const ctx = this._fileTreeCtx;
        if (!ctx || ctx.isBlank) return this.workspaceFolder || '';
        if (ctx.isDir) return ctx.path;
        return this.parentPath(ctx.path);
      },
      // 根据当前右键目标和剪贴板状态更新菜单项禁用状态
      updateFileTreeMenuState() {
        const menu = document.getElementById('context-menu-file-tree');
        if (!menu) return;
        const ctx = this._fileTreeCtx;
        const isBlank = !ctx || !!ctx.isBlank; // 空白处右键：没有具体节点
        const targetDir = this._fileTreeTargetDir();
        const setDisabled = (action, disabled) => {
          const item = menu.querySelector(`[data-action="${action}"]`);
          if (item) item.classList.toggle('disabled', disabled);
        };
        // 新建 / 粘贴只需要「目标目录」：文件夹→自身，文件→同级目录，空白→根目录。
        setDisabled('file-new-file', !targetDir);
        setDisabled('file-new-folder', !targetDir);
        setDisabled('file-paste', !targetDir || !this._fileClipboard);
        // 需要具体节点的操作：空白处一律禁用（没有选中项可操作）。
        // 注意：复制路径(file-copy-path)/打开文件夹(folder-open-containing) 不在此列——
        // 空白处右键上下文 path 已被设为工作区根目录，二者本就可操作，禁用只是视觉误导。
        const nodeActions = ['file-cut', 'file-copy', 'file-rename', 'file-delete'];
        nodeActions.forEach(a => setDisabled(a, isBlank));
      },
      // 通用输入对话框：返回用户输入的字符串（trim），取消返回 null
      showPromptDialog({ title, message = '', value = '', placeholder = '', selectBase = false }) {
        return new Promise((resolve) => {
          const dialog = document.getElementById('prompt-dialog');
          const titleEl = document.getElementById('prompt-dialog-title');
          const msgEl = document.getElementById('prompt-dialog-message');
          const input = document.getElementById('prompt-dialog-input');
          const confirmBtn = document.getElementById('prompt-dialog-confirm');
          const cancelBtn = document.getElementById('prompt-dialog-cancel');
          if (!dialog || !input) { resolve(null); return; }
          titleEl.textContent = title || '';
          msgEl.textContent = message;
          msgEl.style.display = message ? '' : 'none';
          input.value = value;
          input.placeholder = placeholder;
          dialog.classList.remove('hidden');
          input.focus();
          if (selectBase && value) {
            const dot = value.lastIndexOf('.');
            if (dot > 0) input.setSelectionRange(0, dot);
            else input.select();
          } else {
            input.select();
          }
          const cleanup = () => {
            dialog.classList.add('hidden');
            input.removeEventListener('keydown', onKey);
            confirmBtn.removeEventListener('click', onConfirm);
            cancelBtn.removeEventListener('click', onCancel);
            dialog.removeEventListener('click', onOverlay);
          };
          const onConfirm = () => { const v = input.value.trim(); cleanup(); resolve(v || null); };
          const onCancel = () => { cleanup(); resolve(null); };
          const onKey = (e) => {
            if (e.key === 'Enter') { e.preventDefault(); onConfirm(); }
            else if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
          };
          const onOverlay = (e) => { if (e.target === dialog) onCancel(); };
          input.addEventListener('keydown', onKey);
          confirmBtn.addEventListener('click', onConfirm);
          cancelBtn.addEventListener('click', onCancel);
          dialog.addEventListener('click', onOverlay);
        });
      },
      validateFileName(name) {
        if (!name || !name.trim()) return this.t('nameEmpty');
        if (/[\/\\:*?"<>|]/.test(name)) return this.t('nameInvalid');
        return null;
      },
      joinPath(parent, name) {
        if (!parent) return name;
        return parent.replace(/[\/\\]+$/, '') + '/' + name;
      },
      parentPath(path) {
        const idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
        return idx > 0 ? path.substring(0, idx) : '';
      },
      baseName(path) {
        const idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
        return idx >= 0 ? path.substring(idx + 1) : path;
      },
      // 当前工作区的上级目录；已到最上级（盘符根 / 文件系统根）返回 ''。
      // 注意 parentPath 会把 'C:\\' 也算成 'C:'，故需先判根，再对盘符补回分隔符成 'C:\\'。
      workspaceParentPath() {
        const ws = this.workspaceFolder;
        if (!ws) return '';
        if (/^[A-Za-z]:[\\/]?$/.test(ws) || ws === '/') return '';
        let parent = this.parentPath(ws);
        if (/^[A-Za-z]:$/.test(parent)) parent += '\\';
        // POSIX 一级目录（如 /home）的上级是根 '/'
        if (!parent && ws.startsWith('/')) parent = '/';
        return parent;
      },
      // 「上一级」按钮：把工作区切换到上级目录（显式操作，直接切换不再二次确认）。
      // 只刷新文件工作区本身，不复用 openFolderPath——后者会弹全屏 loading 遮罩
      // 并重建大纲/侧边栏，观感上像「刷新整个页面」。
      async goToParentWorkspace() {
        const parent = this.workspaceParentPath();
        if (!parent) {
          this.setStatus(this.t('atRootFolder'));
          return;
        }
        try {
          await this.switchWorkspace(parent, { confirm: false });
        } catch (e) {
          this.setStatus(this.t('openFailed') + ': ' + e);
        }
      },
      async pathExists(path) {
        try {
          const parent = this.parentPath(path);
          const name = this.baseName(path);
          if (!parent) return false;
          const listing = await TauriApi.listDir({ path: parent });
          // Rust list_dir 返回 DirListing { entries, truncated }（非裸数组）；
          // 老测试 mock / 降级路径仍可能返回裸数组，两种口径都要吃。
          const entries = Array.isArray(listing)
            ? listing
            : (listing && Array.isArray(listing.entries) ? listing.entries : []);
          // Windows 文件系统大小写不敏感，_pathKey 是项目统一的路径比较口径
          const key = this._pathKey(name);
          return entries.some(e => this._pathKey(e.name) === key);
        } catch { return false; }
      },
      // 新建/另存用的唯一路径：a.md → a (1).md；输入已带 (n) 时从 n+1 续，
      // 避免 a (1).md 已存在时生成 a (1) (1).md。只处理「目标已存在」，
      // 正常保存已有文件不经过这里（否则每次 Ctrl+S 都会改名）。
      async uniqueFilePath(path, { max = 100 } = {}) {
        if (!path || !(await this.pathExists(path))) return path;
        const name = this.baseName(path);
        const parent = this.parentPath(path);
        const dot = name.lastIndexOf('.');
        const base = dot > 0 ? name.slice(0, dot) : name;
        const ext = dot > 0 ? name.slice(dot) : '';
        const numbered = base.match(/ \((\d+)\)$/);
        const stem = numbered ? base.slice(0, -numbered[0].length) : base;
        const from = numbered ? Number(numbered[1]) + 1 : 1;
        for (let i = from; i < from + max; i++) {
          const candidate = this.joinPath(parent, `${stem} (${i})${ext}`);
          if (!(await this.pathExists(candidate))) return candidate;
        }
        return path;
      },
      // 新建语义的写盘：前端先算唯一路径，后端再用 create_new 原子防覆盖。
      // 仅对 ALREADY_EXISTS 重试（多窗口并发时另一窗口抢先创建），次数有上限。
      async writeNewFileSafe(path, content) {
        if (!path) return path;
        let target = await this.uniqueFilePath(path);
        for (let attempt = 0; attempt < 5; attempt++) {
          try {
            await TauriApi.writeFile({ path: target, content, createNew: true });
            return target;
          } catch (e) {
            const msg = String((e && e.message) || e || '');
            if (!/ALREADY_EXISTS/i.test(msg)) throw e;
            // 后端报已存在但本地目录列表可能是旧的：强制在现有序号上 +1，
            // 避免反复用同一个已被占用的路径重试。
            const name = this.baseName(target);
            const dot = name.lastIndexOf('.');
            const base = dot > 0 ? name.slice(0, dot) : name;
            const ext = dot > 0 ? name.slice(dot) : '';
            const numbered = base.match(/ \((\d+)\)$/);
            const stem = numbered ? base.slice(0, -numbered[0].length) : base;
            const next = numbered ? Number(numbered[1]) + 1 : 1;
            target = await this.uniqueFilePath(this.joinPath(this.parentPath(target), `${stem} (${next})${ext}`));
          }
        }
        throw new Error('ALREADY_EXISTS_RETRY_LIMIT');
      },
      // 新建落盘后的统一打开动作：先等文件树重建完再高亮，避免高亮被 renderFolderTree 清空。
      // 强制 edit 但不把这次切换写进 md 视图记忆（记忆只应由用户主动切换产生）。
      async finishNewFileOpen() {
        if (this.workspaceFolder) await this.renderFolderTree();
        const remembered = this._sessionMdViewMode;
        this.setViewMode('edit');
        this._sessionMdViewMode = remembered;
        this.highlightTreeActiveFile();
        this.updateTabBar();
        this.saveSession();
        if (this.cm && typeof this.cm.focus === 'function') this.cm.focus();
      },
      async fileTreeNewFile() {
        const dir = this._fileTreeTargetDir();
        if (!dir) return;
        let name = await this.showPromptDialog({
          title: this.t('fileNewFile'),
          message: this.t('newFileNamePrompt'),
          placeholder: 'note.md'
        });
        if (name === null) return;
        if (!name.includes('.')) name += '.md';
        const err = this.validateFileName(name);
        if (err) { this.showToast(err, 'danger'); return; }
        const requestedPath = this.joinPath(dir, name);
        try {
          const finalPath = await this.writeNewFileSafe(requestedPath, '');
          const finalName = this.baseName(finalPath);
          this.expandedFolders.add(dir);
          const kind = (window.FileTypes && window.FileTypes.classifyFile)
            ? window.FileTypes.classifyFile(finalPath) : 'markdown';
          await this.addTab(finalName, '', finalPath, kind);
          await this.finishNewFileOpen();
          if (finalPath !== requestedPath) {
            this.showToast(this.t('nameAutoRenamed', { name: finalName }), 'info');
          }
          this.setStatus(this.t('fileNewFile') + ': ' + finalName);
        } catch (e) {
          this.showToast(this.t('fileCreateFailed') + ': ' + e, 'danger');
        }
      },
      async fileTreeNewFolder() {
        const dir = this._fileTreeTargetDir();
        if (!dir) return;
        const name = await this.showPromptDialog({
          title: this.t('fileNewFolder'),
          message: this.t('newFolderNamePrompt'),
          placeholder: 'new-folder'
        });
        if (name === null) return;
        const err = this.validateFileName(name);
        if (err) { this.showToast(err, 'danger'); return; }
        const newPath = this.joinPath(dir, name);
        if (await this.pathExists(newPath)) { this.showToast(this.t('nameExists'), 'danger'); return; }
        try {
          await TauriApi.ensureDir({ path: newPath });
          this.expandedFolders.add(dir);
          this.renderFolderTree();
          this.setStatus(this.t('fileNewFolder') + ': ' + name);
        } catch (e) {
          this.showToast(this.t('fileCreateFailed') + ': ' + e, 'danger');
        }
      },
      async fileTreeRename() {
        const ctx = this._fileTreeCtx;
        if (!ctx) return;
        const oldName = this.baseName(ctx.path);
        let newName = await this.showPromptDialog({
          title: this.t('fileRename'),
          message: this.t('renamePrompt'),
          value: oldName,
          selectBase: true
        });
        if (newName === null) return;
        // 仅对文件做 .md 补全（原 .md/无扩展名文件重命名缺扩展名时补 .md）；
        // 文件夹一律按输入原样命名，不追加 .md。
        if (!ctx.isDir) {
          const oldExt = oldName.includes('.') ? oldName.slice(oldName.lastIndexOf('.')) : '';
          if (!newName.includes('.') && (oldExt === '' || oldExt === '.md')) newName += '.md';
        }
        const err = this.validateFileName(newName);
        if (err) { this.showToast(err, 'danger'); return; }
        if (newName === oldName) return;
        const parent = this.parentPath(ctx.path);
        const newPath = this.joinPath(parent, newName);
        if (await this.pathExists(newPath)) { this.showToast(this.t('nameExists'), 'danger'); return; }
        try {
          await TauriApi.renamePath({ from: ctx.path, to: newPath });
          // 标签路径可能带 \ 或大小写不同（经 OS 入口打开的 tab），统一走 _pathKey 比较；
          // 漏匹配会让标签停在旧路径 → 轮询误报「文件已被移动或删除」
          const tab = this.tabs.find(t => t.filePath && this._pathKey(t.filePath) === this._pathKey(ctx.path));
          if (tab) {
            tab.filePath = newPath;
            tab.name = newName;
            this.updateTabBar();
            this.saveSession();
          }
          this.renderFolderTree();
          this.setStatus(this.t('fileRename') + ': ' + oldName + ' → ' + newName);
        } catch (e) {
          this.showToast(this.t('fileRenameFailed') + ': ' + e, 'danger');
        }
      },
      // 标签页右键「重命名」：已保存文件则重命名磁盘 + 同步 tab；未保存标签仅改显示名。
      // 与 fileTreeRename 共享 showPromptDialog / validateFileName / baseName / parentPath /
      // joinPath / pathExists / TauriApi.renamePath，不重复造轮子（2026-10-31 新增）。
      async renameTabByIndex(index) {
        if (typeof index !== 'number' || index < 0 || index >= this.tabs.length) return;
        const tab = this.tabs[index];
        if (!tab) return;
        const oldName = tab.filePath ? this.baseName(tab.filePath) : tab.name;
        let newName = await this.showPromptDialog({
          title: this.t('fileRename'),
          message: this.t('renamePrompt'),
          value: oldName,
          selectBase: true
        });
        if (newName === null) return;
        if (!tab.filePath) {
          // 未保存（新建）标签：仅改显示名，不动磁盘
          newName = newName.trim();
          if (!newName) return;
          tab.name = newName;
          this.updateTabBar();
          return;
        }
        // 已保存文件：用户漏输扩展名且原名有扩展名（非隐藏文件，点号在 >0 位置）时自动补回
        if (!newName.includes('.') && oldName.includes('.') && oldName.lastIndexOf('.') > 0) {
          newName += oldName.slice(oldName.lastIndexOf('.'));
        }
        const err = this.validateFileName(newName);
        if (err) { this.showToast(err, 'danger'); return; }
        if (newName === oldName) return;
        const parent = this.parentPath(tab.filePath);
        const newPath = this.joinPath(parent, newName);
        if (await this.pathExists(newPath)) { this.showToast(this.t('nameExists'), 'danger'); return; }
        try {
          await TauriApi.renamePath({ from: tab.filePath, to: newPath });
          tab.filePath = newPath;
          tab.name = newName;
          this.updateTabBar();
          this.saveSession();
          this.renderFolderTree();
          await this.refreshFileMeta(tab);
          this.setStatus(this.t('fileRename') + ': ' + oldName + ' → ' + newName);
        } catch (e) {
          this.showToast(this.t('fileRenameFailed') + ': ' + e, 'danger');
        }
      },
      async fileTreeDelete() {
        const ctx = this._fileTreeCtx;
        if (!ctx) return;
        const name = this.baseName(ctx.path);
        const msg = ctx.isDir
          ? this.t('confirmDeleteFolder', { name })
          : this.t('confirmDeleteFile', { name });
        const ok = await this.showConfirmDialog(this.t('fileDelete'), msg);
        if (!ok) return;
        try {
          await TauriApi.removePath({ path: ctx.path });
          // 标签路径可能带 \ 或大小写不同（经 OS 入口打开的 tab），统一走 _pathKey 比较
          const tabIdx = this.tabs.findIndex(t => t.filePath && this._pathKey(t.filePath) === this._pathKey(ctx.path));
          if (tabIdx >= 0) await this.closeTab(tabIdx);
          this.renderFolderTree();
          this.setStatus(this.t('fileDelete') + ': ' + name);
        } catch (e) {
          this.showToast(this.t('fileDeleteFailed') + ': ' + e, 'danger');
        }
      },
      // 剪切态视觉标记（Windows 资源管理器同款）：被剪切的节点整行半透明。
      // 剪贴板状态是唯一事实源——挂/清类只在这里做，树的任何重建路径
      // （renderFolderLevel 建节点时）按剪贴板重新挂，刷新/展开都不会丢标记。
      _applyTreeCutMark() {
        const treeEl = document.getElementById('folder-tree');
        if (!treeEl) return;
        treeEl.querySelectorAll('.tree-node.tree-cut').forEach((n) => n.classList.remove('tree-cut'));
        const clip = this._fileClipboard;
        if (!clip || clip.op !== 'cut') return;
        const key = this._pathKey(clip.path);
        treeEl.querySelectorAll('.tree-node').forEach((n) => {
          if (n.dataset && n.dataset.path && this._pathKey(n.dataset.path) === key) {
            n.classList.add('tree-cut');
          }
        });
      },
      fileTreeCut() {
        const ctx = this._fileTreeCtx;
        if (!ctx) return;
        this._fileClipboard = { op: 'cut', path: ctx.path, isDir: ctx.isDir };
        this.setStatus(this.t('fileCutDone') + ': ' + this.baseName(ctx.path));
        this._applyTreeCutMark();
        // 操作完成后清除文件树上下文，避免残留的 _fileTreeCtx 继续劫持编辑器/预览区的
        // Ctrl+C/V（见 fileTreeCopyPath 的同类处理）：用户复制/剪切文件后回到正文 Ctrl+V
        // 不应被 fileTreePaste 当成文件粘贴。
        this._fileTreeCtx = null;
      },
      fileTreeCopy() {
        const ctx = this._fileTreeCtx;
        if (!ctx) return;
        this._fileClipboard = { op: 'copy', path: ctx.path, isDir: ctx.isDir };
        this.setStatus(this.t('fileCopyDone') + ': ' + this.baseName(ctx.path));
        this._applyTreeCutMark(); // 复制会顶掉之前的剪切：同步清掉半透明标记
        // 同上：复制完成后清除上下文，避免残留劫持编辑器/预览区的 Ctrl+C/V。
        this._fileTreeCtx = null;
      },
      // opts.source = 'drag' 时（拖放移动入口）成功/失败文案用「移动」口径；
      // 默认（Ctrl+V 粘贴入口）保持「粘贴」口径。拖放与粘贴共用同一套
      // 目标解析 / 自身子目录守卫 / 同名 (n) 后缀 / movePath / tab 同步逻辑，避免两套口径漂移。
      async fileTreePaste(opts = {}) {
        const ctx = this._fileTreeCtx;
        if (!ctx || !this._fileClipboard) {
          this.showToast(this.t('clipboardEmpty'), 'danger');
          return;
        }
        // 目标目录：选中目录时为目标本身；选中文件时取其所在目录（粘贴到同级）。
        const targetDir = ctx.isDir ? ctx.path : this.parentPath(ctx.path);
        if (!targetDir) {
          this.showToast(this.t('clipboardEmpty'), 'danger');
          return;
        }
        const clip = this._fileClipboard;
        // 安全检查：禁止把目录复制/移动到自身或自身子目录内，否则递归复制直到路径超长
        const normClip = clip.path.replace(/[\/\\]+$/, '');
        const normTarget = targetDir.replace(/[\/\\]+$/, '');
        if (normClip === normTarget
            || normTarget.startsWith(normClip + '/')
            || normTarget.startsWith(normClip + '\\')) {
          this.showToast(this.t('pasteIntoSelf'), 'danger');
          return;
        }
        // 剪切后粘回自身父目录=无意义移动：原文件还在原名位置，同名 (n) 后缀逻辑
        // 会把它「重命名」成 name (1).ext（拖放入口 _treeDropIsInvalid 早已同口径拦截，
        // Ctrl+V 入口此前缺失，两入口口径漂移，2026-10-17 QA 审查补齐）。
        // 复制场景不拦：粘回原目录产生 name (1) 副本是资源管理器标准行为。
        if (clip.op === 'cut') {
          const srcParent = this.parentPath(clip.path).replace(/[\/\\]+$/, '');
          if (normTarget === srcParent) {
            this.showToast(this.t('pasteIntoSelf'), 'danger');
            return;
          }
        }
        const srcName = this.baseName(clip.path);
        let dstPath = this.joinPath(targetDir, srcName);
        // 同名冲突时加 (n) 后缀
        if (await this.pathExists(dstPath)) {
          const dot = srcName.lastIndexOf('.');
          const base = dot > 0 ? srcName.substring(0, dot) : srcName;
          const ext = dot > 0 ? srcName.substring(dot) : '';
          let i = 1;
          while (await this.pathExists(this.joinPath(targetDir, `${base} (${i})${ext}`))) i++;
          dstPath = this.joinPath(targetDir, `${base} (${i})${ext}`);
        }
        try {
          if (clip.op === 'cut') {
            await TauriApi.movePath({ from: clip.path, to: dstPath });
            // 标签路径可能带 \ 或大小写不同（经 OS 入口打开的 tab，如 README.md 那种
            // 反斜杠写法），统一走 _pathKey 比较；漏匹配会让标签停在旧路径 → 轮询
            // 对旧位置报「文件已被移动或删除」（2026-12-28 真机 screenshot→根目录必现）
            const tab = this.tabs.find(t => t.filePath && this._pathKey(t.filePath) === this._pathKey(clip.path));
            if (tab) {
              tab.filePath = dstPath;
              this.updateTabBar();
              this.saveSession();
            }
            this._fileClipboard = null;
          } else {
            await TauriApi.copyPath({ from: clip.path, to: dstPath });
          }
          this.expandedFolders.add(targetDir);
          this._applyTreeCutMark(); // 剪切粘贴成功后剪贴板已清空：立即撤掉半透明标记（重建渲染会兜底）
          this.renderFolderTree();
          this.setStatus(
            (opts.source === 'drag' ? this.t('fileMoveDone') : this.t('filePasteDone'))
            + ': ' + this.baseName(dstPath)
          );
          // 粘贴完成后清除文件树上下文，避免残留劫持编辑器/预览区的 Ctrl+C/V（与 copy/cut 一致）。
          this._fileTreeCtx = null;
        } catch (e) {
          this.showToast(
            (opts.source === 'drag' ? this.t('fileMoveFailed') : this.t('filePasteDone'))
            + ': ' + e, 'danger'
          );
        }
      },
      // ---------- 文件树拖放移动（把文件/文件夹拖到目录上完成移动，2026-10-21；指针事件重构 2026-10-22）----------
      // 改用指针事件的原因（放弃原生 HTML5 DnD）：Tauri v2 默认 dragDropEnabled=true，wry 经
      // EnumChildWindows 在 WebView2 子窗口上注册原生 IDropTarget（wry webview2/drag_drop.rs），
      // 该 IDropTarget 只认 CF_HDROP（OS 文件拖放），对页面内部 HTML5 拖拽携带的数据对象一律
      // 回 DROPEFFECT_NONE，在 OS 层拒绝 drop → 页面 drop 事件永远不触发、光标自 dragstart 起
      // 一直是红色禁止。标签页拖拽排序已因同一根因改用指针事件（tabs.js initTabDragEvents），
      // 文件树同口径：mousedown 记起点 → mousemove 超阈值激活 → elementFromPoint 解析落点 → mouseup 执行。
      // 复用剪切/粘贴管线：激活时写入「剪切」剪贴板（并快照拖拽前的剪贴板/上下文），
      // mouseup 调 fileTreePaste({source:'drag'}) 走与 Ctrl+V 完全一致的逻辑——
      // 目标目录解析（目录=本身 / 文件=父目录）、自身/子目录守卫、同名 (n) 后缀、
      // movePath、打开中 tab 同步、展开目标目录、刷新文件树。
      // 拖拽取消（ESC/右键/放到无效处/窗口失焦）时恢复快照。
      // 落点解析：节点行 → 落点目录（文件夹=本身 / 文件=其父目录，与 fileTreePaste 的
      // targetDir 口径一致）；树空白区 → 工作区根目录；树外 → null（非法）。返回的 path 始终是目标目录。
      _treeDropInfoFromEl(el) {
        if (el && el.closest) {
          const node = el.closest('.tree-node');
          if (node && node.dataset && node.dataset.path) {
            const isDir = node.classList.contains('tree-folder');
            const targetDir = isDir ? node.dataset.path : this.parentPath(node.dataset.path);
            return { path: targetDir, isDir: true, nodeEl: node };
          }
          const treeEl = document.getElementById('folder-tree');
          if (treeEl && treeEl.contains(el) && this.workspaceFolder) {
            // 树空白区（节点之外的区域）= 工作区根目录
            return { path: this.workspaceFolder, isDir: true, nodeEl: null };
          }
        }
        return null;
      },
      _treeDropInfoFromPoint(x, y) {
        const el = document.elementFromPoint ? document.elementFromPoint(x, y) : null;
        return this._treeDropInfoFromEl(el);
      },
      // 判断把 src 放进 targetDir 是否非法：
      // ① 目录拖到自身/其子目录（递归移动，Rust 后端 move_path 亦有同口径纵深防御）；
      // ② 文件/目录拖回自身父目录（无意义移动，且会触发同名后缀误产生「name (1)」副本——
      //    如根目录文件夹拖到树空白区=根目录本身，不做拦截就会被改名）。
      _treeDropIsInvalid(srcPath, srcIsDir, targetDir) {
        if (!srcPath || !targetDir) return true;
        const normSrc = srcPath.replace(/[\/\\]+$/, '');
        const normT = targetDir.replace(/[\/\\]+$/, '');
        if (normT === normSrc) return true;
        if (normT.startsWith(normSrc + '/') || normT.startsWith(normSrc + '\\')) return true;
        if (normT === this.parentPath(srcPath).replace(/[\/\\]+$/, '')) return true;
        return false;
      },
      _treeClearDropHighlight() {
        if (this._treeDropEl && this._treeDropEl.classList) {
          this._treeDropEl.classList.remove('drop-target', 'drop-invalid');
        }
        const treeEl = document.getElementById('folder-tree');
        if (treeEl) treeEl.classList.remove('tree-drop-root');
        // 编辑器插入高亮一并清理（_treeDragEnd 取消路径也走这里）
        document.querySelectorAll('.editor-pane.tree-drop-insert').forEach((c) => {
          c.classList.remove('tree-drop-insert');
        });
        this._treeDropEl = null;
        this._treeDropRoot = false;
      },
      // ---------- 拖树文件到编辑器插入链接/图片（2026-12-22 用户需求）----------
      // 复用指针事件管线（Tauri 原生 IDropTarget 拒绝页面内部 HTML5 DnD，见上方文件树拖放注释）。
      // 编辑器落点 = 插入语义（图片引用语法 / md 跳转链接），目录落点 = 原有移动语义，互不干扰。
      // 仅图片与 markdown 文件参与插入；目录/明文/其他类型拖到编辑器维持红色禁止（取消）。
      _treeDropTargetEditor(x, y) {
        if (this.viewMode !== 'edit' && this.viewMode !== 'wysiwyg') return null;
        const st = this._treeDragState;
        const entry = st && st.entry;
        if (!entry || entry.is_dir || !entry.path) return null;
        const name = this.baseName(entry.path);
        const dot = name.lastIndexOf('.');
        const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
        const ft = window.FileTypes;
        if (!ft || !(ft.IMAGE_EXT.has(ext) || ft.MARKDOWN_EXT.has(ext))) return null;
        const tab = this.activeTab;
        if (!tab) return null;
        const kind = (tab.filePath && window.FileTypes && window.FileTypes.classifyFile)
          ? window.FileTypes.classifyFile(tab.filePath)
          : (tab.kind || 'markdown');
        if (kind !== 'markdown') return null;
        const el = document.elementFromPoint ? document.elementFromPoint(x, y) : null;
        return (el && el.closest && el.closest('.editor-pane')) ? { type: 'editor' } : null;
      },
      // 纯函数：目标路径相对基准文档路径（基准是文件，取其所在目录）。大小写不敏感
      // （_pathKey），显示段保留原样大小写；无公共前缀（跨盘/盘外）回退目标绝对路径。
      // 基准与目标相同 → '.'（调用方视为无效）。
      _relPathBetween(fromPath, targetPath) {
        const fromKey = this._pathKey(fromPath);
        const targetKey = this._pathKey(targetPath);
        if (!fromKey || !targetKey) return '';
        const fromSegs = fromKey.split('/').filter(Boolean);
        const targetSegs = targetKey.split('/').filter(Boolean);
        let i = 0;
        while (i < fromSegs.length && i < targetSegs.length && fromSegs[i] === targetSegs[i]) i++;
        if (i === 0) return String(targetPath).replace(/\\/g, '/');
        const dispTarget = String(targetPath).replace(/\\/g, '/');
        const down = dispTarget.split('/').filter(Boolean).slice(i).join('/');
        if (!down) return '.';
        const ups = Math.max(0, fromSegs.length - 1 - i);
        return '../'.repeat(ups) + down;
      },
      // 纯函数：按拖入文件类型生成插入片段（不落 DOM，便于单测）。
      // 图片→![stem](相对路径)、markdown→[文件名](相对路径)、其他/目录→null。
      // 空格/括号/方括号做百分号编码（markdown 链接目的地的非法裸字符；
      // 打开侧 theme.js 对 href 有 decodeURIComponent 解码，往返无损）。
      _treeDropSnippet(entry) {
        if (!entry || !entry.path || entry.is_dir) return null;
        const name = this.baseName(entry.path);
        const dot = name.lastIndexOf('.');
        const stem = dot > 0 ? name.slice(0, dot) : name;
        const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
        const ft = window.FileTypes;
        const isImage = !!(ft && ft.IMAGE_EXT && ft.IMAGE_EXT.has(ext));
        const isMd = !!(ft && ft.MARKDOWN_EXT && ft.MARKDOWN_EXT.has(ext));
        if (!isImage && !isMd) return null;
        const base = (this.activeTab && this.activeTab.filePath) ? this.activeTab.filePath : this.workspaceFolder;
        const rel = this._relPathBetween(base, entry.path);
        if (!rel || rel === '.') return null;
        const safe = rel.replace(/%/g, '%25').replace(/ /g, '%20')
          .replace(/\(/g, '%28').replace(/\)/g, '%29')
          .replace(/\[/g, '%5B').replace(/\]/g, '%5D');
        const esc = (s) => (this.escapeMdText ? this.escapeMdText(s) : s);
        return isImage ? `![${esc(stem)}](${safe})` : `[${esc(name)}](${safe})`;
      },
      // 编辑器落点插入：源码模式按指针坐标精确落点（coordsChar 'window' 口径）；
      // 实时预览用当前光标（块级遮罩 replacedWith 原子结构，指针坐标不可靠，
      // 与既有程序化插入同口径，遮罩管线自动重渲染）。返回是否已插入。
      _insertTreeFileAtEditor(entry, x, y) {
        const text = this._treeDropSnippet(entry);
        if (!text || !this.cm) return false;
        let pos = null;
        if (this.viewMode === 'edit') {
          try {
            pos = this.cm.coordsChar({ left: x, top: y }, 'window');
            if (!pos || pos.line < 0 || pos.line >= this.cm.lineCount()) pos = null;
          } catch (_) { pos = null; }
        }
        this.cm.replaceRange(text, pos || this.cm.getCursor(), null, '+treeDropInsert');
        this.cm.focus();
        this.setStatus(this.t('treeDropInserted', { name: this.baseName(entry.path) }));
        return true;
      },
      // ---------- OS 资源管理器拖入编辑器插入（2027-01-01 用户需求）----------
      // 资源管理器拖 md/图片进软件：编辑器落点 = 插入引用（与树拖入同一条
      // _treeDropSnippet 管线，路径口径一致：工作区内相对、无公共前缀回退绝对）；
      // 其余位置维持「打开文件」语义（misc-ui.js initDragDrop 的 drag-drop 分发）。
      // 与树拖入的差异：来源是 OS 原生拖放（Tauri drag-over/drop 带 position），
      // 文件不在树内、无移动语义——目录/明文等不适用类型逐个过滤，全不适用则
      // 整体回落打开语义。
      _osDragEditorInsert(paths, x, y) {
        if (!Array.isArray(paths) || paths.length === 0) return null;
        if (this.viewMode !== 'edit' && this.viewMode !== 'wysiwyg') return null;
        const tab = this.activeTab;
        if (!tab) return null;
        const kind = (tab.filePath && window.FileTypes && window.FileTypes.classifyFile)
          ? window.FileTypes.classifyFile(tab.filePath)
          : (tab.kind || 'markdown');
        if (kind !== 'markdown') return null;
        const snippets = [];
        for (const p of paths) {
          const s = this._treeDropSnippet({ path: String(p), is_dir: false });
          if (s) snippets.push(s);
        }
        if (snippets.length === 0) return null;
        const el = document.elementFromPoint ? document.elementFromPoint(x, y) : null;
        if (!(el && el.closest && el.closest('.editor-pane'))) return null;
        return { snippets };
      },
      // 落点插入（多文件按顺序合并为一段；源码模式按指针坐标精确落点，
      // 实时预览用当前光标——与 _insertTreeFileAtEditor 同口径）。返回是否已插入。
      _insertOsDragAtEditor(paths, x, y) {
        const target = this._osDragEditorInsert(paths, x, y);
        if (!target || !this.cm) return false;
        const text = target.snippets.join(' ');
        let pos = null;
        if (this.viewMode === 'edit') {
          try {
            pos = this.cm.coordsChar({ left: x, top: y }, 'window');
            if (!pos || pos.line < 0 || pos.line >= this.cm.lineCount()) pos = null;
          } catch (_) { pos = null; }
        }
        this.cm.replaceRange(text, pos || this.cm.getCursor(), null, '+treeDropInsert');
        this.cm.focus();
        this.setStatus(this.t('treeDropInserted', { name: this.baseName(paths[0]) }));
        return true;
      },
      // 行 mousedown（仅左键）：记录起点与来源，等 mousemove 越过 5px 阈值才激活——
      // 未越阈视为普通点击（打开文件/展开折叠目录），不干扰 click 处理器。
      _treeDragDown(e, entry, node, row) {
        if (e.button !== 0) return;
        this._treeDragSuppressClick = false; // 新的按下脱离「抑制误点击」窗口
        if (this._treeDragState) {
          if (this._treeDragState.active) return; // 拖拽进行中：忽略重复 mousedown
          // 残留的「等待激活」会话（按下后未 mouseup 即离开等）：尚未产生任何副作用，直接丢弃
          this._treeDragState = null;
        }
        this._treeDragState = { entry, node, row, startX: e.clientX, startY: e.clientY, active: false };
      },
      _treeDragActivate() {
        const st = this._treeDragState;
        if (!st || st.active) return;
        const entry = st.entry;
        st.active = true;
        this._treeDragActive = true;
        this._treeDragDropDone = false;
        this._treeDragSourceRow = st.row || null;
        this._treeDragPrevClipboard = this._fileClipboard;
        this._treeDragPrevCtx = this._fileTreeCtx;
        // 写「剪切」剪贴板（与 fileTreeCut 同构），mouseup 时由 fileTreePaste 完成移动。
        this._fileClipboard = { op: 'cut', path: entry.path, isDir: entry.is_dir };
        this._fileTreeCtx = { path: entry.path, isDir: entry.is_dir, nodeEl: st.node };
        if (st.row && st.row.classList) st.row.classList.add('dragging');
        // 拖拽影子：克隆行跟随鼠标；pointer-events:none（styles.css .tree-drag-ghost）
        // 保证不遮挡 elementFromPoint 的落点解析。
        if (st.row) {
          const ghost = st.row.cloneNode(true);
          ghost.classList.add('tree-drag-ghost');
          ghost.style.width = (st.row.offsetWidth || 0) + 'px';
          document.body.appendChild(ghost);
          st.ghost = ghost;
        }
        document.body.classList.add('tree-dragging');
      },
      // 拖拽中 mousemove：影子跟随、光标表态（move/not-allowed）、目标行高亮（空白区=整块树区域）
      _treeMouseDragUpdate(e) {
        const st = this._treeDragState;
        if (!st || !st.active) return;
        // 编辑器落点（插入语义）优先判定；null 时回落目录解析（移动语义）
        const edTarget = this._treeDropTargetEditor(e.clientX, e.clientY);
        // 影子跟随 + 插入态变体（ghost 加描边，提示「插入」而非「移动」）
        if (st.ghost) {
          st.ghost.style.transform = 'translate(' + (e.clientX + 4) + 'px,' + (e.clientY + 4) + 'px)';
          st.ghost.classList.toggle('tree-drag-ghost--insert', !!edTarget);
        }
        const el = document.elementFromPoint ? document.elementFromPoint(e.clientX, e.clientY) : null;
        const src = this._fileClipboard;
        const info = edTarget ? null : this._treeDropInfoFromEl(el);
        const valid = edTarget ? true : !!(src && info) && !this._treeDropIsInvalid(src.path, src.isDir, info.path);
        // Tauri 环境原生 DnD 光标被接管，须自驱：move=移动合法落点、copy=编辑器插入落点、not-allowed=非法
        document.body.style.cursor = valid ? (edTarget ? 'copy' : 'move') : 'not-allowed';
        // 编辑器插入高亮与树内落点高亮互斥
        const edEl = edTarget ? document.querySelector('.editor-pane') : null;
        document.querySelectorAll('.editor-pane.tree-drop-insert').forEach((c) => {
          if (c !== edEl) c.classList.remove('tree-drop-insert');
        });
        if (edEl) {
          this._treeClearDropHighlight();
          edEl.classList.add('tree-drop-insert');
          return;
        }
        // elementFromPoint 可能命中子 span，closest 到 .tree-row；树空白区命中时高亮整块树区域。
        // 空白区落点仅在「命中树内且解析为根目录」时描边（info.nodeEl===null 即空白区分支）；
        // 悬停在树外（编辑器/预览区）时不描边，避免误导「放到根目录」。
        const rowEl = (el && el.closest) ? el.closest('.tree-row') : null;
        const wantRoot = !rowEl && !!(info && !info.nodeEl);
        const treeEl = document.getElementById('folder-tree');
        const prev = this._treeDropEl;
        if (prev !== rowEl || this._treeDropRoot !== wantRoot) {
          this._treeClearDropHighlight();
          this._treeDropEl = rowEl;
          this._treeDropRoot = wantRoot;
          if (rowEl) rowEl.classList.add(valid ? 'drop-target' : 'drop-invalid');
          else if (wantRoot && treeEl) treeEl.classList.add('tree-drop-root');
        } else if (rowEl) {
          // 同一行内：仅切换合法/非法态（拖文件夹时悬停进入其子目录边界）
          rowEl.classList.toggle('drop-invalid', !valid);
          rowEl.classList.toggle('drop-target', valid);
        }
      },
      async _treeDragDrop(x, y) {
        // 编辑器落点：插入链接/图片（2026-12-22），不走移动管线。
        // 不置 _treeDragDropDone——插入不消费剪切剪贴板，_treeDragEnd 需恢复拖拽前快照。
        if (this._treeDropTargetEditor(x, y)) {
          const entry = this._treeDragState && this._treeDragState.entry;
          this._insertTreeFileAtEditor(entry, x, y);
          return;
        }
        const src = this._fileClipboard;
        const info = this._treeDropInfoFromPoint(x, y);
        this._treeClearDropHighlight();
        if (!src || !info || this._treeDropIsInvalid(src.path, src.isDir, info.path)) {
          // 非法目标（自身/子目录/无意义移动/树外）：不执行移动，_treeDragEnd 恢复拖拽前剪贴板
          return;
        }
        this._treeDragDropDone = true;
        this._fileTreeCtx = { path: info.path, isDir: info.isDir, nodeEl: info.nodeEl };
        await this.fileTreePaste({ source: 'drag' });
      },
      // 结束当前拖拽会话（有效 drop / 取消 / 拖拽中重渲染）。drop 完成态只清状态
      // （剪贴板已由 fileTreePaste 清空）；取消态恢复拖拽前的剪贴板与上下文，
      // 用户拖拽前做的剪切/复制不会被一次未完成的拖拽吃掉。
      _treeDragEnd() {
        const wasActive = this._treeDragActive;
        const dropDone = this._treeDragDropDone;
        const st = this._treeDragState;
        if (st && st.ghost && st.ghost.parentNode) st.ghost.remove();
        if (this._treeDragSourceRow && this._treeDragSourceRow.classList) {
          this._treeDragSourceRow.classList.remove('dragging');
        }
        this._treeClearDropHighlight();
        this._treeDragActive = false;
        this._treeDragSourceRow = null;
        this._treeDragDropDone = false;
        this._treeDragState = null;
        if (wasActive && !dropDone) {
          this._fileClipboard = this._treeDragPrevClipboard;
          this._fileTreeCtx = this._treeDragPrevCtx;
        }
        this._treeDragPrevClipboard = null;
        this._treeDragPrevCtx = null;
        this._applyTreeCutMark(); // 按恢复后（或清空后）的剪贴板同步半透明标记
        if (wasActive) {
          // 拖拽结束（无论成败）后紧随的 click 落在源行会误开文件/误切目录 → 抑制一次
          this._treeDragSuppressClick = true;
          document.body.classList.remove('tree-dragging');
          document.body.style.cursor = '';
        }
      },
      // document 级鼠标监听（与标签页拖拽 initTabDragEvents 同构；行级 mousedown 在 renderFolderLevel 逐行绑定）
      initFileTreeDragEvents() {
        document.addEventListener('mousemove', (e) => {
          const st = this._treeDragState;
          if (!st) return;
          if (!st.active) {
            const dx = e.clientX - st.startX;
            const dy = e.clientY - st.startY;
            if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return; // 未越阈=普通点击，不是拖拽
            this._treeDragActivate();
          }
          this._treeMouseDragUpdate(e);
        });
        document.addEventListener('mouseup', (e) => {
          const st = this._treeDragState;
          if (!st) return;
          if (st.active) {
            this._treeDragDrop(e.clientX, e.clientY); // async：movePath + 重渲染文件树
            this._treeDragEnd();
          } else {
            this._treeDragState = null; // 纯点击：会话未激活，只清待激活状态
          }
        });
        // 取消路径：ESC / 右键 / 窗口失焦（鼠标在窗口外释放）。
        // capture 阶段注册且先于 app.js 的全局键盘捕获监听，不 stopPropagation——
        // ESC 同时取消拖拽、同时让各面板的既有 ESC 处理照常执行。
        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape' && this._treeDragState && this._treeDragState.active) this._treeDragEnd();
        }, true);
        document.addEventListener('contextmenu', (e) => {
          const st = this._treeDragState;
          if (st && st.active) {
            e.preventDefault();
            this._treeDragEnd();
          }
        }, true);
        window.addEventListener('blur', () => {
          if (this._treeDragState && this._treeDragState.active) this._treeDragEnd();
        });
      },
      fileTreeCopyPath() {
        const ctx = this._fileTreeCtx;
        if (!ctx) return;
        // 「复制路径」为瞬时动作，不进入「复制文件待粘贴」状态；执行后清除文件树上下文，
        // 否则 _fileTreeCtx 持续存在会让后续编辑器内 Ctrl+C 被 fileTreeCopy 劫持、一直复制该路径。
        this._fileTreeCtx = null;
        navigator.clipboard.writeText(ctx.path).then(() => {
          this.setStatus(this.t('fileCopyPath') + ': ' + ctx.path);
        }).catch(() => {
          this.showToast(this.t('fileCopyPath') + ' ' + this.t('failed'), 'danger');
        });
      },
      _filterTreeEntries(entries, showAll) {
        if (showAll) return entries;
        // 文件夹始终保留：保证树可继续下钻；空文件夹也会显示（避免「目录消失」错觉）
        if (!window.FileTypes || !window.FileTypes.classifyFile) return entries;
        return entries.filter((e) => e && e.is_dir ? true : window.FileTypes.classifyFile(e.name) !== 'unsupported');
      },
      async renderFolderTree() {
        const treeEl = document.getElementById('folder-tree');
        if (!treeEl) return;
        // 重建代次：打开文件夹 / 打开文件 / folder-changed / 文件操作 / 设置变更都会触发本方法，
        // 先清空 treeEl 再 await listDir 时，多个并发重建会各自把一整份结果 append 到同一容器
        // → 目录重复出现。seq 让被新一轮取代的旧渲染在 await 之后直接作废。
        this._treeRenderSeq = (this._treeRenderSeq || 0) + 1;
        const seq = this._treeRenderSeq;
        // 拖拽进行中重渲染（folder-changed 防抖、关闭工作区等）：源行即将被移除，
        // 浏览器对已移除节点不可靠派发收尾事件 → 在这里主动走 _treeDragEnd 收尾
        // （取消态会恢复拖拽前的剪贴板/上下文；drop 完成态则只清状态）。
        // 否则 _treeDragActive 卡死为 true，之后每次 _treeDragDown 忽略新会话，
        // 拖放功能到重启前全部失效（2026-10-17 QA 审查 P1）。
        if (this._treeDragActive) this._treeDragEnd();
        // 空白处右键：新建到工作区根目录。树节点自己的 contextmenu 会 stopPropagation，
        // 这里的兜底判断防止事件从非节点区域冒泡上来时误判。
        if (!treeEl.dataset.blankMenuBound) {
          treeEl.dataset.blankMenuBound = '1';
          treeEl.addEventListener('contextmenu', (e) => {
            if (e.target && e.target.closest && e.target.closest('.tree-node')) return;
            if (!this.workspaceFolder) return; // 未打开工作区时无根目录可建
            e.preventDefault();
            // 必须 stopPropagation：document 上还有一个冒泡阶段的 contextmenu 监听
            // 会调用 hideAllContextMenus()，不拦住的话刚显示的文件菜单会被它立刻隐藏（表现为"没反应"）。
            // 文件节点的 handler 同样是靠 stopPropagation 拦住它的。
            e.stopPropagation();
            this._fileTreeCtx = { path: this.workspaceFolder, isDir: true, isBlank: true, nodeEl: null };
            this._folderCtxPath = this.workspaceFolder;
            this._folderCtxIsDir = true;
            this.updateFolderMenuLabel();
            this.hideAllContextMenus();
            this.updateFileTreeMenuState();
            this.showContextMenu('context-menu-file-tree', e.clientX, e.clientY);
          });
          // 拖放落点解析统一走 elementFromPoint（见 _treeDropInfoFromEl）：
          // 树空白区（节点之外的区域）自然解析为工作区根目录，无需树级事件兜底。
        }
        const headerEl = document.getElementById('folder-header');
        const pathEl = document.getElementById('folder-path');
        const upBtn = document.getElementById('folder-up');
        treeEl.innerHTML = '';
        if (pathEl) pathEl.textContent = this.workspaceFolder || '';
        if (headerEl) headerEl.classList.toggle('hidden', !this.workspaceFolder);
        // 「上一级」按钮：无工作区或已到最上级时禁用
        if (upBtn) upBtn.disabled = !this.workspaceParentPath();
        if (!this.workspaceFolder) {
          const empty = document.createElement('button');
          empty.className = 'folder-empty';
          empty.textContent = this.t('openFolder');
          empty.addEventListener('click', () => this.openFolder());
          treeEl.appendChild(empty);
          return;
        }
        await this.renderFolderLevel(this.workspaceFolder, treeEl, 0, seq);
      },
      // seq 为 renderFolderTree 的重建代次；点击展开子目录时不传（该容器是新建的、无需代次校验）。
      async renderFolderLevel(dirPath, containerEl, depth, seq) {
        if (depth > 20) return; // 防御：限制目录递归深度，避免深层嵌套/符号链接环导致浏览器卡死
        const CHEVRON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6" /></svg>';
        const FOLDER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" /></svg>';
        const FOLDER_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" /></svg>';
        const FILE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" /><path d="M14 2v5a1 1 0 0 0 1 1h5" /></svg>';
        const IMAGE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>';
  
        let listing;
        try {
          listing = await TauriApi.listDir({ path: dirPath });
        } catch (e) {
          return;
        }
        // 旧代次在 await 期间已被新一轮重建取代：直接丢弃，绝不能清容器或再 append
        // （否则会抹掉新结果 / 叠出第二份目录）。
        if (seq != null && seq !== this._treeRenderSeq) return;
        // 本层填充幂等：即便两个调用共用同一容器，也只保留最后一次的结果
        containerEl.replaceChildren();
        const rawEntries = Array.isArray(listing)
          ? listing
          : (listing && Array.isArray(listing.entries) ? listing.entries : []);
        const sorted = this.sortFolderEntries(rawEntries, this.settings.fileSortKey, this.settings.fileSortOrder);
        // 默认按「受支持格式」过滤文件（Markdown 7 / 图片 20 / 明文代码 145），
        // 设置里开启「显示所有文件」时退回原始列表。文件夹始终保留，保证可继续下钻。
        const entries = this._filterTreeEntries(sorted, this.settings.showAllFiles);
        const truncated = !!(listing && listing.truncated);
        for (const entry of entries) {
          // 目录展开时会再 await 递归渲染，期间可能又起了新一轮重建；每轮 append 前都校验代次
          if (seq != null && seq !== this._treeRenderSeq) return;
          const node = document.createElement('div');
          node.className = 'tree-node ' + (entry.is_dir ? 'tree-folder' : 'tree-file');
          node.dataset.path = entry.path;
          // 树重建（刷新/展开/粘贴/删除后）时按剪贴板恢复剪切态半透明标记
          const cutClip = this._fileClipboard;
          if (cutClip && cutClip.op === 'cut' && cutClip.path
              && this._pathKey(cutClip.path) === this._pathKey(entry.path)) {
            node.classList.add('tree-cut');
          }
          node.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            // 文件树右键目标上下文（合并自 PR #36）：驱动 file-* 菜单 + F2/Delete/Ctrl+X/C/V 快捷键
            this._fileTreeCtx = { path: entry.path, isDir: entry.is_dir, nodeEl: node };
            // 同时设置「打开所在目录」所需状态
            this._folderCtxPath = entry.path;
            this._folderCtxIsDir = entry.is_dir;
            this.updateFolderMenuLabel();
            this.hideAllContextMenus();
            this.updateFileTreeMenuState();
            this.showContextMenu('context-menu-file-tree', e.clientX, e.clientY);
          });
  
          const row = document.createElement('div');
          row.className = 'tree-row';
          row.style.paddingLeft = (8 + depth * 14) + 'px';
          // 拖放移动：整行可拖（文件/文件夹均可），指针事件实现（mousedown 记起点，
          // document 级 mousemove/mouseup 驱动，见 initFileTreeDragEvents）；
          // 目标解析与移动逻辑见 _treeDrag* 方法。
          row.addEventListener('mousedown', (e) => this._treeDragDown(e, entry, node, row));
  
          const arrow = document.createElement('span');
          arrow.className = 'tree-arrow';
          arrow.innerHTML = CHEVRON;
          const icon = document.createElement('span');
          const label = document.createElement('span');
          label.className = 'tree-label';
          label.textContent = entry.name;
          // 名称过长会被 CSS 截断（text-overflow: ellipsis），悬停用原生 title 展示全称
          label.title = entry.name;
  
          if (entry.is_dir) {
            const expanded = this.expandedFolders.has(entry.path);
            icon.className = 'tree-icon folder';
            icon.innerHTML = expanded ? FOLDER_OPEN : FOLDER;
            node.classList.toggle('expanded', expanded);
            const childContainer = document.createElement('div');
            childContainer.className = 'tree-children' + (expanded ? '' : ' hidden');
            node.appendChild(row);
            node.appendChild(childContainer);
            if (expanded) {
              await this.renderFolderLevel(entry.path, childContainer, depth + 1, seq);
            }
            row.addEventListener('click', async () => {
              if (this._treeDragSuppressClick) { this._treeDragSuppressClick = false; return; } // 拖拽结束后的 click 是拖拽尾巴，不是点击
              // 左键点击也更新文件树选中目标，让 F2/Delete/Ctrl+C 等快捷键作用于当前点击项
              this._fileTreeCtx = { path: entry.path, isDir: true, nodeEl: node };
              const isOpen = !childContainer.classList.contains('hidden');
              if (isOpen) {
                childContainer.classList.add('hidden');
                node.classList.remove('expanded');
                icon.innerHTML = FOLDER;
                this.expandedFolders.delete(entry.path);
              } else {
                childContainer.classList.remove('hidden');
                node.classList.add('expanded');
                icon.innerHTML = FOLDER_OPEN;
                this.expandedFolders.add(entry.path);
                if (childContainer.childElementCount === 0) {
                  await this.renderFolderLevel(entry.path, childContainer, depth + 1);
                }
              }
              this.saveSession();
            });
          } else {
            arrow.innerHTML = '';
            const cat = (window.FileTypes && window.FileTypes.classifyFile)
              ? window.FileTypes.classifyFile(entry.name)
              : 'markdown';
            icon.className = 'tree-icon file';
            icon.innerHTML = cat === 'image' ? IMAGE_ICON : FILE;
            node.appendChild(row);
            row.addEventListener('click', () => {
              if (this._treeDragSuppressClick) { this._treeDragSuppressClick = false; return; } // 拖拽结束后的 click 是拖拽尾巴，不是点击
              // 左键点击也更新文件树选中目标，让 F2/Delete/Ctrl+C 等快捷键作用于当前点击项
              this._fileTreeCtx = { path: entry.path, isDir: false, nodeEl: node };
              this.openFilePath(entry.path);
            });
          }
          row.appendChild(arrow);
          row.appendChild(icon);
          row.appendChild(label);
  
          const meta = document.createElement('span');
          meta.className = 'tree-meta';
          if (!entry.is_dir && entry.size != null) {
            const sizeEl = document.createElement('span');
            sizeEl.className = 'tree-size';
            sizeEl.textContent = this.formatFileSize(entry.size);
            meta.appendChild(sizeEl);
          }
          const mtime = Number(entry.mtime) || 0;
          const created = Number(entry.created) || 0;
          // 上下文时间戳：显示当前排序依据的那种时间（按创建时间排序→创建，否则→修改）；
          // 另一时间 + 大小收进 hover tooltip，避免每行常驻两串时间导致拥挤。
          const byCreated = this.settings.fileSortKey === 'created';
          let primaryVal = 0, primaryLabelKey = 'modifiedLabel';
          if (byCreated && created) { primaryVal = created; primaryLabelKey = 'createdLabel'; }
          else if (!byCreated && mtime) { primaryVal = mtime; primaryLabelKey = 'modifiedLabel'; }
          else { primaryVal = byCreated ? mtime : created; primaryLabelKey = byCreated ? 'modifiedLabel' : 'createdLabel'; }
          const timeLine = document.createElement('span');
          timeLine.className = 'tree-time-line';
          const lab = document.createElement('span');
          lab.className = 'tree-meta-label';
          lab.textContent = this.t(primaryLabelKey);
          timeLine.appendChild(lab);
          timeLine.appendChild(document.createTextNode(' ' + this.formatFileTime(primaryVal)));
          const titleParts = [];
          if (mtime) titleParts.push(this.t('modifiedFullTitle') + new Date(mtime).toLocaleString());
          if (created) titleParts.push(this.t('createdFullTitle') + new Date(created).toLocaleString());
          if (!entry.is_dir && entry.size != null) titleParts.push(this.t('sizeFullTitle') + this.formatFileSize(entry.size));
          if (titleParts.length) timeLine.title = titleParts.join('\n');
          meta.appendChild(timeLine);
          row.appendChild(meta);
  
          containerEl.appendChild(node);
        }
        if (seq != null && seq !== this._treeRenderSeq) return;
        if (truncated) {
          const ph = document.createElement('div');
          ph.className = 'tree-node tree-file tree-truncated';
          const phRow = document.createElement('div');
          phRow.className = 'tree-row';
          const phLabel = document.createElement('span');
          phLabel.className = 'tree-label tree-label--muted';
          phLabel.textContent = this.t('moreFilesHidden');
          phRow.appendChild(phLabel);
          ph.appendChild(phRow);
          containerEl.appendChild(ph);
        }
        this.highlightTreeActiveFile();
      },
      // 路径比较统一口径：Windows 下大小写不敏感且 \ 与 / 都可作为分隔符，
      // 直接用字符串相等判断会漏高亮（同一文件经不同入口打开时写法可能不同）。
      _pathKey(p) {
        return String(p == null ? '' : p)
          .replace(/\\/g, '/')
          .replace(/^\/\/\?\/UNC\//i, '//')
          .replace(/^\/\/\?\//, '')
          .replace(/\/{2,}/g, '/')
          .replace(/\/+$/, '')
          .toLowerCase();
      },
      highlightTreeActiveFile() {
        const treeEl = document.getElementById('folder-tree');
        if (!treeEl) return;
        const activePath = (this.activeTab && this.activeTab.filePath) ? this.activeTab.filePath : null;
        treeEl.querySelectorAll('.tree-row.active').forEach(el => el.classList.remove('active'));
        if (!activePath) return;
        const activeKey = this._pathKey(activePath);
        treeEl.querySelectorAll('.tree-node.tree-file').forEach(node => {
          if (this._pathKey(node.dataset.path) === activeKey) {
            const row = node.querySelector('.tree-row');
            if (row) row.classList.add('active');
          }
        });
      },
      // 「定位当前文档」：展开文件所在的各级目录（懒加载层级按需渲染），高亮并滚动到可视区。
      // 高亮只作用于已渲染的节点，目录折叠/面板收起时看不到，所以需要用户主动定位时补齐。
      async locateActiveFile() {
        const filePath = (this.activeTab && this.activeTab.filePath) ? this.activeTab.filePath : null;
        if (!filePath) {
          this.showToast(this.t('locateNoActiveFile'));
          return;
        }
        if (this.activeTab && this.activeTab.fileMissing) {
          this.showToast(this.t('locateFileMissing'));
          return;
        }
        if (!this.workspaceFolder || !this._relativeTreeSegments(filePath, this.workspaceFolder)) {
          this.showToast(this.t('locateNotInWorkspace'));
          return;
        }
        // 面板/侧边栏收起时先恢复，保证定位结果可见
        if (this.settings.sidebarHidden) this.showSidebar();
        if (this.settings.filesCollapsed) {
          this.settings.filesCollapsed = false;
          this.saveSettings();
          this.applyPanelCollapse();
        }
        let row = await this._walkToTreeFile(filePath);
        if (!row) {
          // 树可能因外部新建/删除而过期：重建一次再尝试
          await this.renderFolderTree();
          row = await this._walkToTreeFile(filePath);
        }
        if (!row) {
          this.showToast(this.t('locateNotFound'));
          return;
        }
        // 先清掉可能残留的旧高亮，再标记目标行
        this.highlightTreeActiveFile();
        row.classList.add('active');
        if (typeof row.scrollIntoView === 'function') {
          row.scrollIntoView({ block: 'center' });
        }
      },
      // filePath 相对 workspaceFolder 的路径分段；不在工作区内返回 null
      _relativeTreeSegments(filePath, rootPath) {
        const rootKey = this._pathKey(rootPath);
        const fileKey = this._pathKey(filePath);
        if (!rootKey || !fileKey || fileKey === rootKey) return null;
        if (fileKey.indexOf(rootKey + '/') !== 0) return null;
        return fileKey.slice(rootKey.length + 1).split('/').filter(Boolean);
      },
      // 沿目录层级逐级展开（必要时渲染懒加载子级），返回目标文件所在行；任一环节失败返回 null
      async _walkToTreeFile(filePath) {
        const treeEl = document.getElementById('folder-tree');
        if (!treeEl) return null;
        const segs = this._relativeTreeSegments(filePath, this.workspaceFolder);
        if (!segs) return null;
        let container = treeEl;
        let currentPath = this.workspaceFolder;
        for (let i = 0; i < segs.length; i++) {
          const isLast = i === segs.length - 1;
          const targetKey = this._pathKey(currentPath) + '/' + segs[i];
          let node = null;
          for (const child of container.querySelectorAll(':scope > .tree-node')) {
            if (this._pathKey(child.dataset.path) === targetKey) { node = child; break; }
          }
          if (!node) return null;
          if (isLast) {
            return node.classList.contains('tree-file') ? node.querySelector(':scope > .tree-row') : null;
          }
          if (!node.classList.contains('tree-folder')) return null;
          if (!node.classList.contains('expanded')) await this._expandTreeFolder(node);
          const children = node.querySelector(':scope > .tree-children');
          if (!children) return null;
          children.classList.remove('hidden');
          if (children.childElementCount === 0) {
            try {
              await this.renderFolderLevel(node.dataset.path, children, this._treeDepthOf(node) + 1);
            } catch (_) { return null; }
          }
          container = children;
          currentPath = node.dataset.path;
        }
        return null;
      },
      // 展开单个目录节点（与点击展开保持同样的 expanded 类/图标/会话记忆）
      async _expandTreeFolder(node) {
        const FOLDER_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" /></svg>';
        node.classList.add('expanded');
        const childContainer = node.querySelector(':scope > .tree-children');
        if (childContainer) childContainer.classList.remove('hidden');
        const icon = node.querySelector(':scope > .tree-row .tree-icon.folder');
        if (icon) icon.innerHTML = FOLDER_OPEN;
        if (node.dataset.path) this.expandedFolders.add(node.dataset.path);
        this.saveSession();
      },
      // 节点深度（根级为 0），用于 renderFolderLevel 的递归深度参数
      _treeDepthOf(node) {
        let depth = 0;
        let p = node.parentElement;
        while (p && p.id !== 'folder-tree') {
          if (p.classList.contains('tree-children')) depth++;
          p = p.parentElement;
        }
        return depth;
      },
      async saveFile() {
        if (!this.activeTab) return;
        try {
          const tab = this.activeTab;
          const wasUntitled = !tab.filePath;
          const isMissing = !!tab.fileMissing;
          let path = tab.filePath;
          let renamed = false;
          if (!path || isMissing) {
            const picked = await dialogSave({
              filters: [
                { name: 'Markdown', extensions: ['md'] },
                  { name: 'Mermaid', extensions: ['mmd', 'mermaid'] },
                { name: this.t('allFiles'), extensions: ['*'] }
              ]
            });
            if (!picked) return;
            // 未命名标签首次保存 / 已丢失标签另存为 = 新建语义：遇同名自动追加序号 + 后端原子防覆盖
            path = await this.writeNewFileSafe(picked, tab.content);
            renamed = path !== picked;
          } else {
            // 已有路径的正常保存绝不改名，否则每次 Ctrl+S 都会产生 xxx (1).md
            await TauriApi.writeFile({ path, content: tab.content });
          }
          tab.filePath = path;
          tab.name = this.baseName(path);
          tab.savedContent = tab.content;
          if (isMissing) {
            tab.fileMissing = false;
            tab.fileMissingDismissed = false;
            if (Array.isArray(this._missingQueue)) {
              const mi = this._missingQueue.indexOf(tab);
              if (mi !== -1) this._missingQueue.splice(mi, 1);
            }
            this.updateExternalChangeBanner();
          }
          if (window.FileTypes && window.FileTypes.classifyFile) tab.kind = window.FileTypes.classifyFile(path);
          if (renamed) {
            this.updateTabBar();
            this.syncViewModeToTab();
            this._applyCodeMode((window.FileTypes && window.FileTypes.extOf) ? window.FileTypes.extOf(path) : '');
            this.showToast(this.t('nameAutoRenamed', { name: tab.name }), 'info');
          } else {
            this.updateTabDisplay();
          }
          await this.refreshFileMeta(tab);
          // Ctrl+N 的未命名标签拿到路径后自动打开到编辑区并聚焦
          if (wasUntitled) {
            this._applyCodeMode(window.FileTypes.extOf(path));
            if (tab.kind === 'mermaid') { this.syncViewModeToTab(); await this.updatePreview(); }
            await this.finishNewFileOpen();
          }
          else this.setStatus(`${this.t('saved')}: ${path}`);
          this.saveSession();
        } catch (error) {
          this.setStatus(`${this.t('saveFailed')}: ${error}`);
        }
      },
      async saveAsFile() {
        if (!this.activeTab) return;
        // 提到 try 外：catch 的失败原因弹框需要引用实际写入路径（issue #128）
        let picked = null;
        let path = null;
        try {
          const tab = this.activeTab;
          picked = await dialogSave({
            defaultPath: tab.filePath || `${tab.name}`,
            filters: [
              ...(tab.kind === 'mermaid'
                ? [{ name: 'Mermaid', extensions: ['mmd', 'mermaid'] }, { name: 'Markdown', extensions: ['md'] }]
                : [{ name: 'Markdown', extensions: ['md'] }, { name: 'Mermaid', extensions: ['mmd', 'mermaid'] }]),
              { name: this.t('allFiles'), extensions: ['*'] }
            ]
          });
          if (!picked) return;
          path = await this.writeNewFileSafe(picked, tab.content);

          tab.filePath = path;
          tab.name = this.baseName(path);
          tab.savedContent = tab.content;
          if (window.FileTypes && window.FileTypes.classifyFile) tab.kind = window.FileTypes.classifyFile(path);
          this.updateTabBar();
          this.syncViewModeToTab();
          this._applyCodeMode((window.FileTypes && window.FileTypes.extOf) ? window.FileTypes.extOf(path) : '');
          await this.refreshFileMeta(tab);
          await this.updatePreview();
          if (path !== picked) this.showToast(this.t('nameAutoRenamed', { name: tab.name }), 'info');
          this.setStatus(`${this.t('savedAs')}: ${path}`);
          // 另存为成功 → 导出结果弹框（路径 + 打开所在文件夹；issue #128 同口径）
          await this.showExportResultDialog(true, path);
          this.saveSession();
        } catch (error) {
          this.setStatus(`${this.t('saveFailed')}: ${error}`);
          // 另存为失败 → 失败原因弹框（与导出失败同口径；取消保存框不弹）
          if (path || picked) await this.showExportResultDialog(false, path, error);
        }
      },
      async copyPath(path) {
        if (!path) {
          this.setStatus(this.t('notSaved'));
          return;
        }
        try {
          await navigator.clipboard.writeText(path);
          this.setStatus(this.t('pathCopied'));
        } catch {
          this.setStatus(this.t('copyFailed'));
        }
      },
      async copyTabPath(index) {
        if (index < 0 || index >= this.tabs.length) return;
        const tab = this.tabs[index];
        if (!tab.filePath) {
          this.setStatus(this.t('notSaved'));
          return;
        }
        await this.copyPath(tab.filePath);
      },
      // 标签页右键「打开所在目录」：tab 均为文件（markdown），isDir=false，
      // 调用通用 openContainingFolder 打开父目录并选中该文件。
      async openTabContainingFolder(index) {
        if (index < 0 || index >= this.tabs.length) return;
        const tab = this.tabs[index];
        if (!tab.filePath) { this.setStatus(this.t('notSaved')); return; }
        await this.openContainingFolder(tab.filePath, false);
      },
      // 打开「导出产物」所在文件夹（issue #128，导出结果弹框的打开按钮回调）：
      // 先查文件是否仍在原位（被移动/删除 → 明确提示，避免 explorer /select 静默失败），
      // 再走 openContainingFolder（Rust reveal_in_folder 主路径 + shell.open 兜底）。
      async _revealExportedFile(path) {
        try {
          if (TauriApi.isAvailable() && TauriApi.fileMeta) {
            const meta = await TauriApi.fileMeta({ path });
            if (!meta) this.showToast(this.t('exportFileMoved'), 'warning');
          }
        } catch (_e) { /* 存在性检查失败不阻塞打开目录 */ }
        await this.openContainingFolder(path, false);
      },
      // 在系统文件管理器中「打开所在目录」：文件→打开父目录并选中文件，目录→打开并选中自身。
      // 主路径 = Rust reveal_in_folder 命令（直接 spawn 系统文件管理器，不受 shell 插件 scope 限制，最可靠，
      //   且能「选中」目标文件）；兜底 = shell.open(dir)（需 capability 放行本地路径，链接同理走此通道）。
      // 注意：shell.open 对文件夹默认被 scope 拒绝，必须由 capability 显式允许本地路径，否则静默失败。
      async openContainingFolder(path, isDir) {
        if (!path) { console.error('[openFolder] path 为空'); this.setStatus(this.t('openFolderFailed')); return; }
        // 去掉 Windows 长路径前缀 \\?\（explorer / shell 都不认，会导致静默失败）。
        const stripLong = (p) => (p && p.startsWith('\\\\?\\')) ? p.slice(4) : p;
        const normPath = stripLong(path);
        // 目录本身，或文件取其父目录
        const dir = stripLong(isDir ? path : path.replace(/[/\\][^/\\]*$/, ''));
        if (!dir) { console.error('[openFolder] dir 为空, path=', path); this.setStatus(this.t('openFolderFailed')); return; }

        // 1) 主路径：Rust 命令直接 spawn 文件管理器（能选中目标文件，最可靠）。
        if (TauriApi.isAvailable()) {
          try {
            // 注意：Tauri v2 invoke 参数名 JS 侧必须 camelCase（Rust 侧 is_dir ↔ JS 侧 isDir）
            await TauriApi.revealInFolder({ path: normPath, isDir: !!isDir });
            return;
          } catch (e) {
            console.error('[openFolder] reveal_in_folder 失败:', e && e.message ? e.message : String(e));
          }
        } else {
          console.error('[openFolder] TauriApi.isAvailable()=false，跳过 reveal_in_folder');
        }
  
        // 2) 兜底：shell.open 打开所在目录（capability 已放行本地路径）。
        let dirOpened = false;
        if (TauriApi.shellOpen) {
          try { dirOpened = await TauriApi.shellOpen(dir); } catch (e) { console.error('[openFolder] shell.open 异常:', e); dirOpened = false; }
        } else {
          console.error('[openFolder] shellOpen 不可用');
        }
        if (dirOpened) return;
  
        this.setStatus(this.t('openFolderFailed'));
      },
      async batchSaveTabs(tabs) {
        for (const tab of tabs) {
          if (!tab.isModified) continue;
          try {
            if (!tab.filePath) {
              const path = await dialogSave({
                filters: [
                  { name: 'Markdown', extensions: ['md'] },
                  { name: 'Mermaid', extensions: ['mmd', 'mermaid'] },
                  { name: this.t('allFiles'), extensions: ['*'] }
                ]
              });
              if (!path) return false;
              tab.filePath = path;
              tab.name = path.split(/[/\\]/).pop();
            }
            await TauriApi.writeFile({ path: tab.filePath, content: tab.content });
            tab.savedContent = tab.content;
            await this.refreshFileMeta(tab);
          } catch (error) {
            this.setStatus(`${this.t('saveFailed')}: ${error}`);
            return false;
          }
        }
        return true;
      },
    // 文件树排序键与升降序控件
    initFolderSortControls() {
      document.getElementById('folder-close').addEventListener('click', () => {
        this.closeFolder();
      });
      // 文件目录排序控件：自绘 Select 组件（替代原生 select，展开面板可主题化 + 完整 ARIA）
      const sortKeyHost = document.getElementById('folder-sort-key');
      if (sortKeyHost) {
        this._folderSortSelect = new Select(sortKeyHost, {
          value: this.settings.fileSortKey || 'name',
          t: this.t.bind(this),
          ariaLabelKey: 'fileSort',
          optionsProvider: (t) => ([
            { value: 'name', label: t('sortByName') },
            { value: 'time', label: t('sortByTime') },
            { value: 'created', label: t('sortByCreated') },
          ]),
          onChange: (v) => {
            this.settings.fileSortKey = v;
            this.saveSettings();
            this.renderFolderTree();
          },
        });
      }
      const sortOrderEl = document.getElementById('folder-sort-order');
      if (sortOrderEl) {
        sortOrderEl.addEventListener('click', () => {
          this.settings.fileSortOrder = this.settings.fileSortOrder === 'desc' ? 'asc' : 'desc';
          this.saveSettings();
          this.updateFolderSortOrderButton();
          this.renderFolderTree();
        });
      }
      this.updateFolderSortOrderButton();
    },
    // 文件树右键菜单快捷键（合并自 PR #36）：_fileTreeCtx 存在时，F2/Delete/Ctrl+X/C/V 对其生效。
    // 关键修复：点击文件打开后焦点落在编辑器（.CodeMirror），旧逻辑用「!inEditor」拦截导致
    // Ctrl+C/V 被 CodeMirror 吞掉、文件复制/粘贴「不起作用」。现改为：Ctrl+C/X/V 以文件树操作为先，
    // 仅当编辑器或预览区存在文本选区时才让位给文本复制/剪切/粘贴。
    // 用户真正点进编辑器编辑时（editorWrapper mousedown）会清掉 _fileTreeCtx，恢复纯文本操作。
    _handleFileTreeKeydown(e) {
      if (!this._fileTreeCtx) return false;
      const inInput = e.target.closest('input, textarea, select');
      if (inInput) return false;
      const ctrl = e.ctrlKey || e.metaKey;
      // 字母键按物理键位 e.code 归一化，俄语等非拉丁键盘布局下 Ctrl+C/X/V/N 仍生效。
      const physicalKey = (e.code && /^Key[A-Z]$/.test(e.code))
        ? e.code.slice(3).toLowerCase()
        : e.key.toLowerCase();
      if (e.key === 'F2') { e.preventDefault(); this.fileTreeRename(); return true; }
      if (e.key === 'Delete') { e.preventDefault(); this.fileTreeDelete(); return true; }
      if (ctrl && !e.shiftKey && !e.altKey) {
        const k = physicalKey;
        // 检查编辑器或预览区是否有文本选区——有选区时交给浏览器原生 copy/cut，
        // 不走文件树操作。预览区是 HTML 内容，window.getSelection() 检测其选区。
        const hasTextSelection = (this.cm && this.cm.somethingSelected())
          || (window.getSelection && window.getSelection().toString().length > 0);
        // 复制 / 剪切：有文本选区时交给编辑器/浏览器；否则按文件树复制/剪切
        if (k === 'x' || k === 'c') {
          if (hasTextSelection) return true;
          e.preventDefault();
          if (k === 'c') this.fileTreeCopy(); else this.fileTreeCut();
          return true;
        }
        // 粘贴：文件树选中节点（目录或文件）且无文本选区时，粘贴文件。
        // 选中目录→粘贴进该目录；选中文件→粘贴进其所在目录（同级）。有文本选区时交给文本粘贴。
        if (k === 'v') {
          if (!hasTextSelection) {
            e.preventDefault();
            this.fileTreePaste();
          }
          return true;
        }
      }
      if (ctrl && e.altKey && !e.shiftKey && physicalKey === 'n') {
        e.preventDefault();
        if (this._fileTreeTargetDir()) this.fileTreeNewFile();
        return true;
      }
      if (ctrl && e.shiftKey && !e.altKey && physicalKey === 'n') {
        e.preventDefault();
        if (this._fileTreeTargetDir()) this.fileTreeNewFolder();
        return true;
      }
      return false;
    },

  };

  const api = { mixin };
  window.TMFiles = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
