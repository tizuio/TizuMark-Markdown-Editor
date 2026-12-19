// 标签页管理与最近文件/工作区
// 从 src/app.js 拆分而来：方法体原样搬运，经 mixin 挂到 MarkdownEditor.prototype，
// 因此方法内的 this 仍指向编辑器实例，模块之间可继续用 this.xxx() 互调。
(function () {
  'use strict';
  const { Tab, dialogSave, DOC_REQUIRED_BUTTON_IDS } = TMConst;

  const mixin = {
      // 零标签状态的唯一刷新入口：由 updateTabBar() 调用，而 addTab / closeTab /
      // closeAllTabs / closeOtherTabs / reorderTab 全都经过它，不会漏状态。
      _applyEmptyState() {
        const empty = this.tabs.length === 0;
        const welcome = document.getElementById('empty-welcome');
        if (welcome) {
          welcome.classList.toggle('hidden', !empty);
          welcome.setAttribute('aria-hidden', empty ? 'false' : 'true');
          if (empty) this._renderEmptyWelcome();
        }
        if (this.cm) {
          const ro = this.cm.getOption && this.cm.getOption('readOnly');
          if (empty) {
            if (ro !== 'nocursor') {
              this.cm.setValue('');
              this.cm.setOption('readOnly', 'nocursor');
            }
          } else if (ro) {
            this.cm.setOption('readOnly', false);
          }
        }
        if (empty && this.preview) this.preview.innerHTML = '';
        if (empty && this.cm && this.cm.clearHistory) this.cm.clearHistory();
        for (const id of DOC_REQUIRED_BUTTON_IDS) {
          const el = document.getElementById(id);
          if (!el) continue;
          el.classList.toggle('no-doc-disabled', empty);
          if (empty) el.setAttribute('aria-disabled', 'true');
          else el.removeAttribute('aria-disabled');
        }
      },
      // 空态欢迎页（方案 B）：大图标 + 新建/打开 + 最近文件 + 拖放与快捷键提示。
      // 文案用 t() 动态取，切语言时 applyLanguage() 会再调一次 _applyEmptyState() 刷新。
      // 图标串定义在方法体内（部分测试会单独 eval 方法体，模块顶层常量不在其作用域）。
      _renderEmptyWelcome() {
        const setText = (id, key) => {
          const el = document.getElementById(id);
          if (el) el.textContent = this.t(key);
        };
        const FILE_ICON = '<span class="ew-recent-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h5"/></svg></span>';
        setText('empty-welcome-title', 'emptyWelcomeTitle');
        setText('empty-welcome-hint', 'emptyWelcomeHint');
        // 只写 label span，避免 textContent 覆盖掉按钮里的 SVG 图标
        setText('btn-empty-new-label', 'emptyWelcomeNew');
        setText('btn-empty-open-label', 'emptyWelcomeOpen');
        setText('empty-welcome-drop-label', 'emptyWelcomeDrop');
        // 键位（Ctrl+N / Ctrl+O 等）包成 <kbd>，其余字符原样保留，textContent 与译文逐字一致
        const shortcutEl = document.getElementById('empty-welcome-shortcuts');
        if (shortcutEl) {
          const text = this.t('emptyWelcomeShortcuts');
          const keyRe = /([A-Za-z]+(?:\+[A-Za-z0-9]+)+)/g;
          shortcutEl.replaceChildren();
          let last = 0;
          let m;
          while ((m = keyRe.exec(text)) !== null) {
            if (m.index > last) shortcutEl.appendChild(document.createTextNode(text.slice(last, m.index)));
            const kbd = document.createElement('kbd');
            kbd.className = 'ew-kbd';
            kbd.textContent = m[0];
            shortcutEl.appendChild(kbd);
            last = m.index + m[0].length;
          }
          if (last < text.length) shortcutEl.appendChild(document.createTextNode(text.slice(last)));
        }
        const newBtn = document.getElementById('btn-empty-new');
        if (newBtn) newBtn.onclick = () => this.newFile();
        const openBtn = document.getElementById('btn-empty-open');
        if (openBtn) openBtn.onclick = () => this.openFile();

        const wrap = document.getElementById('empty-welcome-recent');
        const listEl = document.getElementById('empty-welcome-recent-list');
        if (!wrap || !listEl) return;
        const recent = (this._recentFiles || []).slice(0, 5);
        listEl.replaceChildren();
        if (recent.length === 0) {
          wrap.classList.add('hidden');
          return;
        }
        wrap.classList.remove('hidden');
        setText('empty-welcome-recent-title', 'emptyWelcomeRecent');
        for (const p of recent) {
          const item = document.createElement('button');
          item.type = 'button';
          item.className = 'empty-welcome-recent-item';
          item.innerHTML = FILE_ICON; // 静态常量，不含文件名/路径
          const name = p.split(/[/\\]/).pop() || p;
          const nameEl = document.createElement('span');
          nameEl.className = 'empty-welcome-recent-name';
          nameEl.textContent = name;
          const dirEl = document.createElement('span');
          dirEl.className = 'empty-welcome-recent-dir';
          dirEl.textContent = p.slice(0, Math.max(0, p.length - name.length)).replace(/[/\\]$/, '');
          item.append(nameEl, dirEl);
          item.title = p;
          item.onclick = () => this.openFilePath(p);
          listEl.appendChild(item);
        }
      },

      async ensureTabLoaded(tab) {
        if (!tab) return;
        if (tab._loaded || !tab.filePath) { tab._loaded = true; return; }
        // 图片不读文本：内容由预览面板经 fetchImageAsBase64 从路径渲染，按文本读会污染 tab.content（乱码）
          if (tab.kind === 'image') { tab.content = ''; tab._loaded = true; return; }
        try {
          const content = await this.readFileNormalized(tab.filePath);
          tab.content = content;
          tab.savedContent = content;
          await this.refreshFileMeta(tab);
        } catch (e) {
          // 懒加载失败（文件被删/锁定/无权限）：标记错误并提示，但不能把 savedContent 置空——
          // 否则用户后续按 Ctrl+S 会用空内容覆盖磁盘上的原文件
          tab._loadError = true;
          this.reportError(e.code || 'E_IO', { context: { path: tab.filePath }, error: e, params: e.params, detail: e.detail });
        }
        tab._loaded = true;
      },
      // 切换/打开/重载文档后，恢复该 tab 记忆的滚动位置（编辑器 + 预览）。
      // 统一临时关闭滚动同步，避免恢复过程中的程序化滚动事件互相重定位，导致
      // 「切换标签页后预览/页面跳到别处」。下一帧再恢复滚动同步，交还给用户。
      _restoreSwitchScroll(restoreScroll, restorePreviewTop) {
        this._canScroll.editor = false;
        this._canScroll.preview = false;
        this.cm.scrollTo(restoreScroll.left || 0, restoreScroll.top || 0);
        const maxScroll = Math.max(this.preview.scrollHeight - this.preview.clientHeight, 0);
        this.preview.scrollTop = Math.min(restorePreviewTop || 0, maxScroll);
        setTimeout(() => this._resumeScroll(), 0);
      },
      async switchTab(index) {
        if (index < 0 || index >= this.tabs.length) return;
        if (index === this.activeTabIndex) { this.revealActiveTab?.(); return; }
  
        this._largeFileNoticeDismissed = false;
        clearTimeout(this._viewModeRestoreTimer);
        this._pendingSwitchAnchorLine = null;
        // 空态（tabs=[] / activeTabIndex=-1）下 CM 被置为只读；建立第一个标签时先解除，
        // 否则 setValue 虽能写入，用户随后却无法编辑。
        if (this.cm && this.cm.getOption && this.cm.getOption('readOnly')) {
          this.cm.setOption('readOnly', false);
        }
        // loading 层按需挂（issue #74）：仅目标 tab 尚未加载（会话恢复态，切过去要读盘）时
        // 才显示——已加载 tab 内容就在内存里，整个切换几十 ms，无条件挂 loading 叠加
        // hidePaneLoading 的 180ms 最短显示，等于每次切 tab 必闪「加载中」。
        // 大文档重渲染的 loading 由 render() 内部 needLoad 自管（preview-controller），不依赖这层。
        const targetTab = this.tabs[index];
        const needsPaneLoad = !targetTab._loaded && !!targetTab.filePath;
        if (needsPaneLoad) this._beginPaneLoad();
        try {
          const oldTab = this.activeTab;
          if (oldTab) {
            if (this._wysiwygCellEditing && this._wysiwygEndCellEdit) this._wysiwygEndCellEdit(true);
            oldTab.content = this.cm.getValue();
            if (oldTab.kind !== 'image' && this.cm.getHistory) {
              oldTab._editHistory = { content: oldTab.content, history: this.cm.getHistory() };
            }
            oldTab.cursorPos = this.cm.getCursor();
            oldTab.scrollPos = { top: this.cm.getScrollInfo().top, left: this.cm.getScrollInfo().left };
            oldTab.previewScrollTop = this.preview.scrollTop;
            const anchor = this._captureReadingAnchor?.();
            oldTab._previewFocusLine = anchor && anchor.previewLine != null
              ? Math.max(0, anchor.previewLine - 1) : (this._previewFocusLine || 0);
          }
          this.previewWindow = null;
          this.activeTabIndex = index;
          this._previewFocusLine = this.activeTab._previewFocusLine || 0;
          const newTab = this.activeTab;
          // 编辑器字号为全局（editorZoom），切 tab 不改变字号
          this.hideZoomHint();
  
          if (!newTab._loaded && newTab.filePath) {
            await this.ensureTabLoaded(newTab);
          }
  
          // 关键：先把恢复值读到局部变量。setValue 会同步触发 scroll / cursorActivity 事件，
          // 此刻 this.activeTab 已是 newTab，事件处理器会把 newTab.scrollPos / cursorPos 覆盖为 0，
          // 所以恢复必须用这里的快照副本，不能再回头读 newTab.*（否则会读到被污染的 0 → 回到顶部）。
          const restoreCursor = newTab.cursorPos || { line: 0, ch: 0 };
          const restoreScroll = newTab.scrollPos || { top: 0, left: 0 };
          const restorePreviewTop = newTab.previewScrollTop || 0;
  
          if (newTab.kind === 'image') {
            this.cm.setValue('');
          } else {
            this.cm.setValue(newTab.content || '');
            const newExt = (newTab.filePath && window.FileTypes && window.FileTypes.extOf)
              ? window.FileTypes.extOf(newTab.filePath)
              : (newTab.kind === 'markdown' ? 'md' : '');
            this._applyCodeMode(newExt);
          }
          clearTimeout(this.debounceTimer);
          this.cm.setCursor(restoreCursor);
          this.restoreDocumentHistory(newTab);

          this.updateTabDisplay();
          this.revealActiveTab?.();
          await this.updatePreview();
          // 统一恢复该 tab 记忆的编辑器/预览滚动位置。临时关闭滚动同步，避免恢复过程中
          // 程序化滚动事件互相重定位（分屏 + 滚动同步开启时预览会被编辑器同步覆盖，
          // 表现为「切换后预览/页面跳到别处」）。
          this._restoreSwitchScroll(restoreScroll, restorePreviewTop);
          // setValue / cursor and preview events can overwrite the stored snapshot.
          // Keep the saved position available for the deferred view-mode layout pass.
          newTab.cursorPos = { ...restoreCursor };
          newTab.scrollPos = { ...restoreScroll };
          newTab.previewScrollTop = restorePreviewTop;
          this.updateWordCount();
          this.updateOutline();
          this.updateExternalChangeBanner();
          this.highlightTreeActiveFile();
          this.syncViewModeToTab();
        } finally {
          if (needsPaneLoad) this._endPaneLoad();
        }
      },
      // History belongs to a single document. Never undo into the previous tab's source.
      restoreDocumentHistory(tab) {
        this.cm.clearHistory?.();
        if (tab && tab._editHistory && this.cm.getValue &&
            tab._editHistory.content === this.cm.getValue() && this.cm.setHistory) {
          this.cm.setHistory(tab._editHistory.history);
        }
        this.refreshDocumentActions?.();
      },
      async addTab(name = '', content = '', filePath = null, kind = 'markdown') {
        const defaultName = this.t('untitled');
        if (!name || name === defaultName) {
          name = `${defaultName}${this.untitledCounter++}`;
        }
        content = content.replace(/\r\n/g, '\n');
        if (filePath && window.FileTypes) kind = window.FileTypes.classifyFile(filePath);
        const tab = new Tab(name, content, filePath, kind);
        this.tabs.push(tab);
        this.refreshFileMeta(tab);
        await this.switchTab(this.tabs.length - 1);
        this.updateTabBar();
        try {
          if (filePath) this.addRecentFile(filePath);
        } catch (e) {
          console.error('[TizuMark] addRecentFile failed:', e);
        }
        this.saveSession();
      },
      async closeTab(index) {
        if (index < 0 || index >= this.tabs.length) return;
  
        const tab = this.tabs[index];
        if (tab.isModified) {
          const result = await this.showSaveDialog(this.t('saveChanges'), `${tab.name} ${this.t('fileModified')}`);
          if (result === 'cancel') return;
          if (result === 'save') {
            const savedIndex = this.tabs.indexOf(tab);
            if (savedIndex === -1) return;
            try {
              if (!tab.filePath) {
                const picked = await dialogSave({
                  filters: [
                    { name: 'Markdown', extensions: ['md'] },
                  { name: 'Mermaid', extensions: ['mmd', 'mermaid'] },
                    { name: this.t('allFiles'), extensions: ['*'] }
                  ]
                });
                if (!picked) return;
                // 关闭时首次保存同样按新建语义防覆盖（与 Ctrl+S / 另存为口径一致）
                tab.filePath = await this.writeNewFileSafe(picked, tab.content);
                tab.name = this.baseName(tab.filePath);
              } else {
                await TauriApi.writeFile({ path: tab.filePath, content: tab.content });
              }
              tab.savedContent = tab.content;
              await this.refreshFileMeta(tab);
              this.setStatus(`${this.t('saved')}: ${tab.filePath}`);
            } catch (error) {
              this.setStatus(`${this.t('saveFailed')}: ${error}`);
              return;
            }
          }
        }
  
        const removeIndex = this.tabs.indexOf(tab);
        if (removeIndex === -1) return;

        await this._removeTabNoPrompt(tab, removeIndex);
      },
      // 移除 tab 的统一尾部（closeTab 保存询问后与 detachTabToWindow 撕离成功后共用）：
      // 外部队列剔除 / 索引调整 / 空态哨兵 / 重建活动 tab / 落会话。
      // 空态口径不变：允许 0 标签，-1 是「无活动文档」哨兵，清空交给 updateTabBar() 末尾
      // 的 _applyEmptyState()，避免重复 setValue 触发 CM 事件。
      async _removeTabNoPrompt(tab, removeIndex) {
        const previousActive = this.activeTab;
        if (this._externalQueue) this._externalQueue = this._externalQueue.filter(t => t !== tab);
        this.tabs.splice(removeIndex, 1);
        if (this.tabs.length === 0) {
          this.activeTabIndex = -1;
        } else {
          if (removeIndex < this.activeTabIndex) {
            this.activeTabIndex--;
          } else if (this.activeTabIndex >= this.tabs.length) {
            this.activeTabIndex = this.tabs.length - 1;
          }
        }
        this.updateTabBar();
        if (this.tabs.length > 0 && previousActive !== this.activeTab) {
          await this.ensureTabLoaded(this.activeTab);
          this.cm.setValue(this.activeTab.content || '');
          this.cm.setCursor(this.activeTab.cursorPos || { line: 0, ch: 0 });
          this.restoreDocumentHistory(this.activeTab);
          this.updatePreview();
          this.syncViewModeToTab?.();
        }
        this.saveSession();
      },
      // 复制到新窗口（浏览器语义「在新窗口打开」）：原窗口保留 tab，新窗口开独立副本。
      // 有 filePath 的副本互改依赖现有外部变更横幅提示（设计定案 13）；未保存未命名副本
      // 各自独立、无冲突检测——属已知限制，用户自行取舍保存顺序。
      async copyTabToWindow(index) {
        return await this._openTabInWindow(index, false);
      },
      // 移动到新窗口（撕离，Excel/Word 拖拽语义 / #70）：原窗口移除该 tab，状态全部随迁。
      async detachTabToWindow(index) {
        return await this._openTabInWindow(index, true);
      },
      // 跨窗口 label 分配互斥：WebView2/Chromium 提供 Web Locks，
      // 把「取 label → 写交接键 → 建窗」串行化，避免两个窗口从同一陈旧快照选到同一
      // label、交接键互相覆盖后被失败方 clearHandoff 删掉唯一副本。无 Web Locks 时降级。
      async _withEditorLabelLock(fn) {
        const locks = typeof navigator !== 'undefined' ? navigator.locks : null;
        if (!locks || typeof locks.request !== 'function') return await fn();
        return await locks.request('tizumark-editor-window-create', fn);
      },
      // 共享核心：写交接键 → 建窗 →（仅 move）移除源 tab。设计：
      // docs/superpowers/specs/2026-11-18-tab-tearoff-window-design.md。
      // dropPt（可选，拖拽撕离专用）：{ dropClientX, dropClientY } 窗口内落点，
      // 新窗左上角 = 窗口原点 + 落点（tearOffGeometry），替代固定级联位。
      // 状态随迁走 localStorage 交接键（未保存修改与未命名 tab 均可迁——savedContent 一并写入，
      // isModified 语义在新窗口原样成立）。
      // 失败口径：建窗失败 → 保留 tab、清交接键、E_WINDOW 报错——任何路径不静默丢内容。
      async _openTabInWindow(index, move, dropPt) {
        // 在途防重入：并发第二次会从同一陈旧 listEditorWindows 快照取到同一 label，
        // writeHandoff 覆盖第一份交接键、create 失败后 clearHandoff 把第一份唯一副本删掉
        // → 未保存内容不可恢复。守卫期间重复触发（双击/按住快捷键）直接拒绝。
        if (this._detaching) return false;
        if (index < 0 || index >= this.tabs.length) return false;
        const tab = this.tabs[index];
        if (!tab) return false;
        if (!tab._loaded && tab.filePath) await this.ensureTabLoaded(tab);
        this._detaching = true;
        try {
          return await this._withEditorLabelLock(async () => {
            const labels = await Promise.resolve(
              typeof TauriApi.listEditorWindows === 'function' ? TauriApi.listEditorWindows() : []
            ).catch(() => []);
            const label = TMMultiWindow.nextEditorLabel(labels);
            // 级联槽位 = 既有 editor 窗口数 + 1：首个撕离窗即得 28px 偏移，不与主窗口完全重叠
            const slot = labels.filter(l => TMMultiWindow.isDetachedLabel(l)).length + 1;
            // 主窗口几何（物理像素）÷ scaleFactor 换算逻辑像素——WebviewWindow 建窗选项是逻辑像素，
            // 混用会在缩放屏（125%/150%）上错位；浏览器环境/取失败回退默认基几何。
            let base = { x: 100, y: 100, width: 1200, height: 800 };
            let monitorBounds = null;
            try {
              const win = TauriApi.currentWindow();
              if (win && typeof win.innerPosition === 'function') {
                const pos = await win.innerPosition();
                const size = await win.outerSize();
                const scale = (typeof win.scaleFactor === 'function') ? await win.scaleFactor() : 1;
                base = {
                  x: pos.x / scale, y: pos.y / scale,
                  width: size.width / scale, height: size.height / scale,
                };
                // 虚拟桌面物理并集 ÷ 源窗口 scale = 统一逻辑坐标；用并集而非“当前显示器”，
                // 既允许拖到副屏，又能阻止新窗落到桌面之外。
                let monBounds = null;
                if (typeof TauriApi.availableMonitors === 'function') {
                  const union = TMMultiWindow.monitorUnionBounds(await TauriApi.availableMonitors());
                  if (union) {
                    monBounds = {
                      x: union.x / scale, y: union.y / scale,
                      width: union.width / scale, height: union.height / scale,
                    };
                  }
                }
                if (!monBounds && typeof win.currentMonitor === 'function') {
                  const mon = await win.currentMonitor();
                  if (mon && mon.position && mon.size) {
                    monBounds = {
                      x: mon.position.x / scale, y: mon.position.y / scale,
                      width: mon.size.width / scale, height: mon.size.height / scale,
                    };
                  }
                }
                monitorBounds = monBounds;
              }
            } catch (_) { /* 降级默认几何 */ }
            let geometry = TMMultiWindow.cascadeGeometry(base, slot);
            if (dropPt) {
              // 拖拽撕离：新窗落在松手位置，不走固定级联位
              geometry = TMMultiWindow.tearOffGeometry(base, dropPt, geometry.width, geometry.height);
            }
            geometry = TMMultiWindow.clampGeometry(geometry, monitorBounds);

            // 先写交接键再建窗：新窗口 boot 可能先于 createEditorWindow 返回。
            // 写入失败（如超大内容触顶 localStorage 配额）与建窗失败同口径：保 tab、报错、不静默。
            try {
              TMMultiWindow.writeHandoff(label, tab, localStorage);
            } catch (e) {
              this.reportError('E_WINDOW', { error: e });
              return false;
            }
            const created = await TauriApi.createEditorWindow(label, geometry);
            if (!created) {
              TMMultiWindow.clearHandoff(label, localStorage);
              this.reportError('E_WINDOW', { error: new Error('createEditorWindow failed') });
              return false;
            }
            if (move) {
              const removeIndex = this.tabs.indexOf(tab);
              if (removeIndex !== -1) await this._removeTabNoPrompt(tab, removeIndex);
            }
            return true;
          });
        } finally {
          this._detaching = false;
        }
      },
      // ---- 标签页拖拽排序 ----
      reorderTab(from, to) {
        if (from === to || from < 0 || from >= this.tabs.length || to < 0 || to >= this.tabs.length) return;
        const [moved] = this.tabs.splice(from, 1);
        this.tabs.splice(to, 0, moved);
        // 跟踪 activeTab 跟随移动
        if (this.activeTabIndex === from) {
          this.activeTabIndex = to;
        } else if (from < this.activeTabIndex && to >= this.activeTabIndex) {
          this.activeTabIndex--;
        } else if (from > this.activeTabIndex && to <= this.activeTabIndex) {
          this.activeTabIndex++;
        }
        this.updateTabBar();
        this.saveSession();
      },
      // 拖拽排序辅助（基于指针事件，不依赖原生 HTML5 DnD）
      _tabElAt(index) {
        return document.querySelector(`.tab[data-index="${index}"]`);
      },
      _tabIndexAtPoint(x, y) {
        const el = document.elementFromPoint(x, y);
        if (!el) return null;
        const tab = el.closest('.tab');
        if (!tab || tab.dataset.index == null) return null;
        return parseInt(tab.dataset.index, 10);
      },
      _startTabDrag(from) {
        const tab = this._tabElAt(from);
        if (tab) tab.classList.add('dragging');
        document.body.style.userSelect = 'none';
      },
      _updateTabDragTarget(x, y) {
        document.querySelectorAll('.tab').forEach(t => t.classList.remove('drag-over'));
        const idx = this._tabIndexAtPoint(x, y);
        if (idx != null) {
          const t = this._tabElAt(idx);
          if (t) t.classList.add('drag-over');
        }
      },
      _endTabDrag() {
        document.querySelectorAll('.tab').forEach(t => t.classList.remove('drag-over', 'dragging'));
        document.body.style.userSelect = '';
      },
      // ---- 最近文件 ----
      loadRecentFiles() {
        try {
          const raw = localStorage.getItem('tizumark-recent-files');
          const arr = raw ? JSON.parse(raw) : [];
          this._recentFiles = Array.isArray(arr) ? arr.filter(p => typeof p === 'string') : [];
        } catch {
          this._recentFiles = [];
        }
      },
      saveRecentFiles() {
        try {
          localStorage.setItem('tizumark-recent-files', JSON.stringify(this._recentFiles || []));
        } catch {}
      },
      addRecentFile(filePath) {
        if (!filePath) return;
        const list = this._recentFiles || (this._recentFiles = []);
        const idx = list.indexOf(filePath);
        if (idx !== -1) list.splice(idx, 1);
        list.unshift(filePath);
        if (list.length > 10) list.length = 10;
        this.saveRecentFiles();
        if (this._recentSubmenuVisible) this.renderRecentFilesSubmenu();
      },
      clearRecentFiles() {
        this._recentFiles = [];
        this.saveRecentFiles();
        if (this._recentSubmenuVisible) this.renderRecentFilesSubmenu();
      },
      loadRecentWorkspaces() {
        try {
          const raw = localStorage.getItem('tizumark-recent-workspaces');
          const arr = raw ? JSON.parse(raw) : [];
          this._recentWorkspaces = Array.isArray(arr) ? arr.filter(p => typeof p === 'string') : [];
        } catch {
          this._recentWorkspaces = [];
        }
      },
      saveRecentWorkspaces() {
        try {
          localStorage.setItem('tizumark-recent-workspaces', JSON.stringify(this._recentWorkspaces || []));
        } catch {}
      },
      addRecentWorkspace(folderPath) {
        if (!folderPath) return;
        const list = this._recentWorkspaces || (this._recentWorkspaces = []);
        const idx = list.indexOf(folderPath);
        if (idx !== -1) list.splice(idx, 1);
        list.unshift(folderPath);
        if (list.length > 10) list.length = 10;
        this.saveRecentWorkspaces();
        if (this._recentWorkspacesSubmenuVisible) this.renderRecentWorkspacesSubmenu();
      },
      clearRecentWorkspaces() {
        this._recentWorkspaces = [];
        this.saveRecentWorkspaces();
        if (this._recentWorkspacesSubmenuVisible) this.renderRecentWorkspacesSubmenu();
      },
      async refreshRecentFiles() {
        if (!this._recentFiles || this._recentFiles.length === 0) return;
        const fileMenu = document.getElementById('file-menu');
        if (!fileMenu || fileMenu.classList.contains('hidden')) return;
        let changed = false;
        const survivors = [];
        for (const p of this._recentFiles) {
          let exists = true;
          try {
            const meta = await TauriApi.fileMeta({ path: p });
            exists = meta !== null && meta !== undefined;
          } catch {
            exists = true; // 查询失败保守保留，避免误删
          }
          if (exists) survivors.push(p); else changed = true;
        }
        if (changed) {
          this._recentFiles = survivors;
          this.saveRecentFiles();
          this.renderRecentFilesSubmenu();
        }
      },
      hideRecentSubmenu() {
        const sm = document.getElementById('recent-files-submenu');
        if (sm) sm.classList.add('hidden');
        this._recentSubmenuVisible = false;
      },
      showRecentSubmenu() {
        const trigger = document.getElementById('btn-recent');
        const submenu = document.getElementById('recent-files-submenu');
        if (!trigger || !submenu) return;
        this.hideRecentWorkspacesSubmenu(); // 与最近工作区子菜单互斥，避免重叠遮盖
        this.renderRecentFilesSubmenu();
        submenu.classList.remove('hidden');
        this._recentSubmenuVisible = true;
        this.positionSubmenu(trigger, submenu);
      },
      positionSubmenu(trigger, submenu) {
        if (!trigger || !submenu) return;
        const rect = trigger.getBoundingClientRect();
        submenu.style.left = (rect.right - 1) + 'px';
        submenu.style.top = rect.top + 'px';
        requestAnimationFrame(() => {
          const sr = submenu.getBoundingClientRect();
          if (sr.right > window.innerWidth) submenu.style.left = (rect.left - sr.width + 1) + 'px';
          if (sr.bottom > window.innerHeight) submenu.style.top = (window.innerHeight - sr.height - 4) + 'px';
        });
      },
      renderRecentWorkspacesSubmenu() {
        const submenu = document.getElementById('recent-workspaces-submenu');
        if (!submenu) return;
        const list = this._recentWorkspaces || [];
        submenu.innerHTML = '';
        if (list.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'dropdown-item disabled';
          empty.textContent = this.t('noRecentWorkspaces');
          submenu.appendChild(empty);
          return;
        }
        list.forEach(p => {
          const item = document.createElement('div');
          item.className = 'dropdown-item recent-file-item recent-workspace-item';
          item.dataset.path = p;
          const name = p.split(/[/\\]/).pop() || p;
          const dir = p.slice(0, Math.max(0, p.length - name.length)).replace(/[/\\]$/, '');
          const nameEl = document.createElement('span');
          nameEl.className = 'recent-file-name recent-workspace-name';
          nameEl.textContent = name;
          const dirEl = document.createElement('span');
          dirEl.className = 'recent-file-dir recent-workspace-dir';
          dirEl.textContent = dir;
          item.appendChild(nameEl);
          item.appendChild(dirEl);
          item.title = p;
          submenu.appendChild(item);
        });
        const sep = document.createElement('div');
        sep.className = 'dropdown-separator';
        submenu.appendChild(sep);
        const clear = document.createElement('div');
        clear.className = 'dropdown-item recent-clear recent-workspace-clear';
        clear.dataset.action = 'clear';
        clear.textContent = this.t('clearRecentWorkspaces');
        submenu.appendChild(clear);
      },
      showRecentWorkspacesSubmenu() {
        const trigger = document.getElementById('btn-recent-workspaces');
        const submenu = document.getElementById('recent-workspaces-submenu');
        if (!trigger || !submenu) return;
        this.hideRecentSubmenu(); // 与最近文件子菜单互斥，避免重叠遮盖
        this.renderRecentWorkspacesSubmenu();
        submenu.classList.remove('hidden');
        this._recentWorkspacesSubmenuVisible = true;
        this.positionSubmenu(trigger, submenu);
      },
      hideRecentWorkspacesSubmenu() {
        const sm = document.getElementById('recent-workspaces-submenu');
        if (sm) sm.classList.add('hidden');
        this._recentWorkspacesSubmenuVisible = false;
      },
      renderRecentFilesSubmenu() {
        const submenu = document.getElementById('recent-files-submenu');
        if (!submenu) return;
        const list = this._recentFiles || [];
        submenu.innerHTML = '';
        if (list.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'dropdown-item disabled';
          empty.textContent = this.t('noRecentFiles');
          submenu.appendChild(empty);
          return;
        }
        list.forEach(p => {
          const item = document.createElement('div');
          item.className = 'dropdown-item recent-file-item';
          item.dataset.path = p;
          const name = p.split(/[/\\]/).pop() || p;
          const dir = p.slice(0, Math.max(0, p.length - name.length)).replace(/[/\\]$/, '');
          const nameEl = document.createElement('span');
          nameEl.className = 'recent-file-name';
          nameEl.textContent = name;
          const dirEl = document.createElement('span');
          dirEl.className = 'recent-file-dir';
          dirEl.textContent = dir;
          item.appendChild(nameEl);
          item.appendChild(dirEl);
          item.title = p;
          submenu.appendChild(item);
        });
        const sep = document.createElement('div');
        sep.className = 'dropdown-separator';
        submenu.appendChild(sep);
        const clear = document.createElement('div');
        clear.className = 'dropdown-item recent-clear';
        clear.dataset.action = 'clear';
        clear.textContent = this.t('clearRecentFiles');
        submenu.appendChild(clear);
      },
      updateTabBar() {
        const tabBar = document.getElementById('tab-bar');
        const addBtn = document.getElementById('btn-add-tab');
  
        const fragment = document.createDocumentFragment();
  
        this.tabs.forEach((tab, i) => {
          const tabEl = document.createElement('div');
          tabEl.className = `tab${i === this.activeTabIndex ? ' active' : ''}${tab.isModified ? ' modified' : ''}`;
          tabEl.dataset.index = i;
          tabEl.setAttribute('role', 'tab');
          tabEl.setAttribute('aria-selected', i === this.activeTabIndex ? 'true' : 'false');
  
          const nameSpan = document.createElement('span');
          nameSpan.className = 'tab-name';
          nameSpan.textContent = tab.name;
          tabEl.appendChild(nameSpan);
  
          // 允许关闭所有标签页：单标签也要显示 ×（原来只在 tabs.length > 1 时渲染）。
          const closeBtn = document.createElement('span');
          closeBtn.className = 'tab-close';
          closeBtn.textContent = '\u00d7';
          closeBtn.setAttribute('role', 'button');
          closeBtn.setAttribute('aria-label', this.t('closeAria'));
          closeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.closeTab(i);
          });
          tabEl.appendChild(closeBtn);
  
          tabEl.addEventListener('click', () => {
            if (this._suppressClick) { this._suppressClick = false; return; }
            this.switchTab(i);
          });
          // 中键点击关闭标签页；左键按下准备拖拽排序（用指针事件实现，绕过 Tauri 默认 dragDropEnabled 接管原生 DnD 导致拖不动的问题）
          tabEl.addEventListener('mousedown', (e) => {
            this._suppressClick = false;
            if (e.button === 1) { e.preventDefault(); this.closeTab(i); return; }
            if (e.button === 0) {
              this._dragState = { from: i, startX: e.clientX, startY: e.clientY, active: false };
              // 拖出窗口边界后 mousemove/mouseup 仍持续送达（拖拽撕离依赖越界坐标）：
              // WebView2 在按住按钮期间由 Chromium 隐式捕获指针，无需显式 setPointerCapture
              // （mousedown 是 MouseEvent，没有 pointerId）。
            }
          });
          // 鼠标悬停显示完整路径（含文件名）；未保存标签无 filePath 时回退文件名
          tabEl.title = tab.filePath || tab.name;
          fragment.appendChild(tabEl);
        });
  
        tabBar.replaceChildren(fragment);
        if (addBtn) tabBar.appendChild(addBtn);
        // Refresh scroll arrows after tabs change
        if (this.updateTabScrollArrows) this.updateTabScrollArrows();
        this.refreshDocumentChrome?.(true);
        // 空态显隐、CM 只读、按钮置灰统一在此收敛
        this._applyEmptyState();
      },
      updateTabDisplay() {
        const tabs = document.querySelectorAll('.tab');
        tabs.forEach((tab, i) => {
          if (i >= this.tabs.length) return;
          tab.className = `tab${i === this.activeTabIndex ? ' active' : ''}${this.tabs[i].isModified ? ' modified' : ''}${this.tabs[i].pendingExternalChange ? ' external-change' : ''}`;
          const name = tab.querySelector('.tab-name');
          if (name.textContent !== this.tabs[i].name) name.textContent = this.tabs[i].name;
          tab.title = this.tabs[i].filePath || this.tabs[i].name;
          tab.setAttribute('aria-selected', String(i === this.activeTabIndex));
        });
        this.refreshDocumentChrome?.();
      },
      async closeOtherTabs(keepIndex) {
        if (keepIndex < 0 || keepIndex >= this.tabs.length) return;
        const otherModified = this.tabs.filter((t, i) => i !== keepIndex && t.isModified);
        if (otherModified.length > 0) {
          const result = await this.showSaveDialog(
            this.t('saveChanges'),
            this.t('filesModifiedConfirm', { n: otherModified.length }),
            this.t('saveAll'), this.t('discardAll'), this.t('cancel')
          );
          if (result === 'cancel') return;
          if (result === 'save') {
            const ok = await this.batchSaveTabs(otherModified);
            if (!ok) return;
          } else {
            for (const tab of otherModified) {
              tab.content = tab.savedContent;
            }
            if (this.activeTab !== this.tabs[keepIndex]) {
              this.cm.setValue(this.activeTab.content);
              this.cm.clearHistory?.();
            }
            this.updateTabDisplay();
            this.updatePreview();
          }
        }
        const tab = this.tabs[keepIndex];
        const previousActive = this.activeTab;
        this.tabs = [tab];
        this.activeTabIndex = 0;
        await this.ensureTabLoaded(tab);
        if (previousActive !== tab) {
          this.cm.setValue(tab.content || '');
          this.cm.setCursor(tab.cursorPos || { line: 0, ch: 0 });
          this.restoreDocumentHistory(tab);
          this.syncViewModeToTab?.();
        }
        this.updateTabBar();
        this.updatePreview();
        this.saveSession();
      },
      async closeAllTabs() {
        const modified = this.tabs.filter(t => t.isModified);
        if (modified.length > 0) {
          const result = await this.showSaveDialog(
            this.t('saveChanges'),
            this.t('filesModifiedConfirm', { n: modified.length }),
            this.t('saveAll'), this.t('discardAll'), this.t('cancel')
          );
          if (result === 'cancel') return;
          if (result === 'save') {
            const ok = await this.batchSaveTabs(modified);
            if (!ok) return;
          }
        }
        this.tabs = [];
        this.activeTabIndex = -1;
        this.updateTabBar();
        this.saveSession();
      },
    // 标签页拖拽排序（指针事件，规避 Tauri 原生 DnD 接管）
    initTabDragEvents() {
      // 标签页拖拽排序：用指针事件实现，避免 Tauri 默认开启 dragDropEnabled 接管原生 DnD 导致拖不动
      document.addEventListener('mousemove', (e) => {
        const ds = this._dragState;
        if (!ds) return;
        if (!ds.active) {
          const dx = e.clientX - ds.startX;
          const dy = e.clientY - ds.startY;
          if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
          ds.active = true;
          this._startTabDrag(ds.from);
        }
        this._updateTabDragTarget(e.clientX, e.clientY);
      });
      document.addEventListener('mouseup', (e) => {
        const ds = this._dragState;
        if (!ds) return;
        if (ds.active) {
          // 拖出窗口边界松手 = 新窗打开该文档，落点即新窗左上角；窗口内松手走既有重排。
          // 默认【复制】语义（原窗口保留；与菜单「在新窗口打开」同口径），
          // Ctrl/Cmd+拖拽 = 移动（与菜单「移动到新窗口」同口径）。撕离异步自跑，不阻塞事件收尾。
          if (window.TMMultiWindow && TMMultiWindow.tearOffPoint(
                e.clientX, e.clientY, window.innerWidth, window.innerHeight)) {
            const from = ds.from;
            const drop = { dropClientX: e.clientX, dropClientY: e.clientY };
            const move = !!(e.ctrlKey || e.metaKey);
            this._endTabDrag();
            this._suppressClick = true;
            this._dragState = null;
            this._openTabInWindow(from, move, drop).catch(() => {});
            return;
          }
          const to = this._tabIndexAtPoint(e.clientX, e.clientY);
          if (to != null && to !== ds.from) this.reorderTab(ds.from, to);
          this._endTabDrag();
          this._suppressClick = true;
        }
        this._dragState = null;
      });
    },
    // 最近文件 / 最近工作区子菜单交互
    initRecentMenus() {
      // 最近文件子菜单交互
      document.getElementById('btn-recent').addEventListener('mouseenter', () => {
        this.showRecentSubmenu();
      });
      document.getElementById('btn-recent').addEventListener('click', (e) => {
        e.stopPropagation();
        this.showRecentSubmenu();
      });
      document.getElementById('file-menu').addEventListener('mouseover', (e) => {
        if (e.target.closest('#recent-files-submenu')) return;
        if (e.target.closest('#btn-recent')) return;
        if (e.target.closest('#recent-workspaces-submenu')) return;
        if (e.target.closest('#btn-recent-workspaces')) return;
        this.hideRecentSubmenu();
        this.hideRecentWorkspacesSubmenu();
      });
      const recentSubmenu = document.getElementById('recent-files-submenu');
      recentSubmenu.addEventListener('click', (e) => {
        e.stopPropagation();
        const clearItem = e.target.closest('[data-action="clear"]');
        if (clearItem) {
          this.clearRecentFiles();
          this.hideRecentSubmenu();
          return;
        }
        const item = e.target.closest('.recent-file-item');
        if (item && item.dataset.path) {
          const path = item.dataset.path;
          document.getElementById('file-menu').classList.add('hidden');
          this.hideRecentSubmenu();
          this.openFilePath(path);
        }
      });
      // 最近工作区子菜单交互
      const wsTrigger = document.getElementById('btn-recent-workspaces');
      if (wsTrigger) {
        wsTrigger.addEventListener('mouseenter', () => this.showRecentWorkspacesSubmenu());
        wsTrigger.addEventListener('click', (e) => {
          e.stopPropagation();
          this.showRecentWorkspacesSubmenu();
        });
      }
      const wsSubmenu = document.getElementById('recent-workspaces-submenu');
      if (wsSubmenu) {
        wsSubmenu.addEventListener('click', (e) => {
          e.stopPropagation();
          const clearItem = e.target.closest('[data-action="clear"]');
          if (clearItem) {
            this.clearRecentWorkspaces();
            this.hideRecentWorkspacesSubmenu();
            return;
          }
          const item = e.target.closest('.recent-workspace-item');
          if (item && item.dataset.path) {
            const path = item.dataset.path;
            document.getElementById('file-menu').classList.add('hidden');
            this.hideRecentWorkspacesSubmenu();
            this.maybeOpenFolderPath(path, { confirm: true });
          }
        });
      }
    },
  };

  const api = { mixin };
  window.TMTabs = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
