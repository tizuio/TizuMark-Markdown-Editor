// 格式化工具栏与标签栏滚动
// 从 src/app.js 拆分而来：方法体原样搬运，经 mixin 挂到 MarkdownEditor.prototype，
// 因此方法内的 this 仍指向编辑器实例，模块之间可继续用 this.xxx() 互调。
(function () {
  'use strict';

  const mixin = {
      initFormatToolbar() {
        // 格式工具栏：直接按钮 + 复合下拉（悬停展开），工具栏常驻显示
        const fmtToolbar = document.getElementById('format-toolbar');
        if (fmtToolbar) {
          fmtToolbar.querySelectorAll('[data-action]').forEach(item => {
            item.addEventListener('click', (e) => {
              e.stopPropagation();
              if (item.classList.contains('disabled')) return;
              this.executeMenuAction(item.dataset.action);
              // 点击菜单项后关闭弹出菜单：强制隐藏，直到鼠标移出下拉区再恢复 hover 展开
              const menu = item.closest('.dropdown-menu');
              if (menu) menu.classList.add('force-hide');
            });
          });
          const tblDropdown = document.getElementById('fmt-table-dropdown');
          if (tblDropdown && this.updateTableOpMenuState) {
            tblDropdown.addEventListener('mouseenter', () => this.updateTableOpMenuState());
          }
          // 鼠标移出下拉区后清除强制隐藏，恢复 hover 展开能力
          fmtToolbar.querySelectorAll('.fmt-dropdown').forEach(dd => {
            dd.addEventListener('mouseleave', () => {
              const m = dd.querySelector('.dropdown-menu');
              if (m) m.classList.remove('force-hide');
            });
          });
        }
      },
      // Keep all document navigation controls backed by the same tabs array.
      initDocumentChrome() {
        const $ = id => document.getElementById(id);
        const panelTab = $('opened-documents-tab');
        const search = $('opened-documents-search');
        if (panelTab) panelTab.addEventListener('click', () => this.showOpenedDocuments(true));
        const filesTab = $('files-tab');
        if (filesTab) filesTab.addEventListener('click', () => this.showOpenedDocuments(false));
        if (search) {
          search.addEventListener('input', () => this.renderOpenedDocuments(true));
          search.addEventListener('keydown', e => {
            const rows = Array.from($('opened-documents-list').querySelectorAll('.opened-document-row'));
            if (e.key === 'Enter' && rows.length) {
              e.preventDefault(); rows[0].click();
            } else if (e.key === 'ArrowDown' && rows.length) {
              e.preventDefault(); rows[0].focus();
            } else if (e.key === 'Escape' && search.value) {
              e.preventDefault(); search.value = ''; this.renderOpenedDocuments(true);
            }
          });
        }
        const bind = (id, action) => {
          const button = $(id);
          if (!button) return;
          // Preserve editor focus/selection (including inline table editing).
          button.addEventListener('mousedown', e => e.preventDefault());
          button.addEventListener('click', action);
        };
        bind('btn-document-undo', () => this.runDocumentHistory('undo'));
        bind('btn-document-redo', () => this.runDocumentHistory('redo'));
        bind('btn-document-prev', () => this.switchTab(this.activeTabIndex - 1));
        bind('btn-document-next', () => this.switchTab(this.activeTabIndex + 1));
        if (this.cm && this.cm.on) {
          this.cm.on('changes', () => this.refreshDocumentActions());
        }
        const title = $('active-document-title');
        if (title && typeof ResizeObserver !== 'undefined') {
          const observer = new ResizeObserver(() => this.refreshDocumentTitle());
          observer.observe(title.parentElement);
        }
        this.refreshDocumentChrome(true);
      },
      runDocumentHistory(action) {
        if (!this.activeTab || this.activeTab.kind === 'image' || this.viewMode === 'preview' || !this.cm) return;
        if (this.cm.getOption && this.cm.getOption('readOnly')) return;
        // Commit any inline WYSIWYG table cell before undoing source changes.
        if (this.viewMode === 'wysiwyg' && this._wysiwygEndCellEdit) this._wysiwygEndCellEdit(true);
        this.cm.execCommand(action);
        this.cm.focus();
        this.refreshDocumentActions();
      },
      refreshDocumentActions() {
        const set = (id, disabled) => {
          const el = document.getElementById(id);
          if (el) el.disabled = !!disabled;
        };
        const idx = this.activeTabIndex;
        const editable = !!this.activeTab && this.activeTab.kind !== 'image' &&
          this.viewMode !== 'preview' && this.cm && !(this.cm.getOption && this.cm.getOption('readOnly'));
        const hist = editable && this.cm.historySize ? this.cm.historySize() : {undo:0, redo:0};
        set('btn-document-undo', !hist.undo);
        set('btn-document-redo', !hist.redo);
        set('btn-document-prev', idx <= 0);
        set('btn-document-next', idx < 0 || idx >= this.tabs.length - 1);
      },
      refreshDocumentTitle() {
        const title = document.getElementById('active-document-title');
        if (!title) return;
        const tab = this.activeTab;
        const name = tab ? tab.name : 'TizuMark';
        const path = tab && tab.filePath || name;
        // 文件名主色 + 全路径弱化，两段结构；完整路径写进 title 供悬停查看。
        // 用 DOM 节点而非 textContent 拼接，样式才能分别控制主/次色。
        title.replaceChildren();
        const nameEl = document.createElement('span');
        nameEl.className = 'doc-name';
        nameEl.textContent = name;
        title.appendChild(nameEl);
        // 未保存醒目标识：与标签页文件名后的 * 同语义，顶栏用实色徽章更醒目
        if (tab && tab.isModified) title.appendChild(this._buildDocUnsavedBadge());
        if (path && path !== name) {
          const pathEl = document.createElement('span');
          pathEl.className = 'doc-path';
          pathEl.textContent = path;
          title.appendChild(pathEl);
        }
        title.title = path;
        this._syncDocPathOverflow();
      },
      // 路径段显示策略（2026-12-27 用户要求）：优先显示全路径；宽度不够被截断
      // （ellipsis 生效）时整段隐藏只留文件名，悬停经 title 仍能看到完整路径。
      // 窗口缩放由 ResizeObserver（initDocumentChrome）触发 refreshDocumentTitle
      // 重走此检查；jsdom 无布局（scrollWidth=0）视为未截断。
      _syncDocPathOverflow() {
        const title = document.getElementById('active-document-title');
        if (!title) return;
        const pathEl = title.querySelector('.doc-path');
        if (!pathEl) { title.classList.remove('path-overflow'); return; }
        // 之前隐藏过则先恢复显示再测量，避免拿 display:none 的 0 尺寸误判
        title.classList.remove('path-overflow');
        const truncated = pathEl.scrollWidth > pathEl.clientWidth + 1;
        title.classList.toggle('path-overflow', truncated);
      },
      // 构造顶栏「未保存」徽章：独立成方法供 refreshDocumentTitle 与
      // refreshDocumentDirtyBadge（脏状态翻转时重建）共用
      _buildDocUnsavedBadge() {
        const badge = document.createElement('span');
        badge.className = 'doc-unsaved';
        badge.textContent = this.t('docUnsaved');
        badge.title = this.t('docUnsavedTip');
        return badge;
      },
      // 轻量刷新顶栏未保存徽章（chrome key 不含 isModified，脏状态翻转走这里）：
      // 打字（cm change→updateTabDisplay→refreshDocumentChrome）、保存、外部变更等
      // 路径自动生效；已挂载且仍需要 → 不动，缺失/多余 → 重建/移除
      refreshDocumentDirtyBadge() {
        const title = document.getElementById('active-document-title');
        if (!title) return;
        const badge = title.querySelector('.doc-unsaved');
        const need = !!(this.activeTab && this.activeTab.isModified);
        if (need && !badge) {
          // 插到文件名之后、路径之前，与全量渲染的结构一致
          const nameEl = title.querySelector('.doc-name');
          const el = this._buildDocUnsavedBadge();
          if (nameEl && nameEl.nextSibling) title.insertBefore(el, nameEl.nextSibling);
          else title.insertBefore(el, title.firstChild);
        } else if (!need && badge) {
          badge.remove();
        }
      },
      revealActiveTab() {
        const container = document.getElementById('tab-bar-scroll');
        const active = document.querySelector('#tab-bar .tab.active');
        if (!container || !active) return;
        const viewport = container.getBoundingClientRect();
        const rect = active.getBoundingClientRect();
        if (rect.left < viewport.left) container.scrollLeft += rect.left - viewport.left;
        else if (rect.right > viewport.right) container.scrollLeft += rect.right - viewport.right;
        if (this.updateTabScrollArrows) this.updateTabScrollArrows();
      },
      showOpenedDocuments(show) {
        const panel = document.getElementById('folder-content');
        const btn = document.getElementById('opened-documents-tab');
        const filesTab = document.getElementById('files-tab');
        const list = document.getElementById('opened-documents-panel');
        if (!panel || !btn || !list) return;
        panel.classList.toggle('show-opened-documents', show);
        list.classList.toggle('hidden', !show);
        btn.setAttribute('aria-selected', String(show));
        btn.classList.toggle('active', show);
        if (filesTab) {
          filesTab.setAttribute('aria-selected', String(!show));
          filesTab.classList.toggle('active', !show);
        }
        if (show) {
          if (this.settings.filesCollapsed && this.togglePanel) this.togglePanel('files');
          this.renderOpenedDocuments(true);
          document.getElementById('opened-documents-search').focus();
        }
        this._refreshSidebarFolderButtonTitle?.();
      },
      // 侧栏文件夹按钮的 tooltip 随当前 tab 语义切换（工作区选择 / 打开当前文档所在目录），
      // 语言切换时由 i18n.applyLanguage 复用同一方法刷新。
      _refreshSidebarFolderButtonTitle() {
        const btn = document.getElementById('btn-sidebar-open-folder');
        if (!btn) return;
        const panel = document.getElementById('folder-content');
        const isOpenedDocs = !!(panel && panel.classList.contains('show-opened-documents'));
        const title = isOpenedDocs ? this.t('openContainingFolder') : this.t('openWorkspaceFolderTitle');
        btn.title = title;
        btn.setAttribute('aria-label', title);
      },
      renderOpenedDocuments(force = false) {
        const list = document.getElementById('opened-documents-list');
        const input = document.getElementById('opened-documents-search');
        if (!list || !input || typeof input.value !== 'string') return;
        const query = input.value.trim().toLocaleLowerCase();
        const signature = JSON.stringify([query, this.activeTabIndex, this.settings.language,
          this.tabs.map(t => [t.name, t.filePath, t.isModified])]);
        if (!force && this._openedDocsSignature === signature) return;
        this._openedDocsSignature = signature;
        const fragment = document.createDocumentFragment();
        this.tabs.forEach((tab, index) => {
          if (query && !tab.name.toLocaleLowerCase().includes(query) &&
            !(tab.filePath || '').toLocaleLowerCase().includes(query)) return;
          const row = document.createElement('button');
          row.type = 'button';
          row.className = 'opened-document-row' + (index === this.activeTabIndex ? ' active' : '');
          row.dataset.index = String(index);
          row.title = tab.filePath || tab.name;
          if (index === this.activeTabIndex) row.setAttribute('aria-current', 'true');
          const name = document.createElement('span');
          name.className = 'opened-document-name';
          name.textContent = tab.name + (tab.isModified ? ' *' : '');
          row.appendChild(name);
          if (tab.filePath) {
            const path = document.createElement('span');
            path.className = 'opened-document-path';
            path.textContent = tab.filePath;
            row.appendChild(path);
          }
          row.addEventListener('click', () => {
            const currentIndex = this.tabs.indexOf(tab);
            if (currentIndex >= 0) this.switchTab(currentIndex);
          });
          row.addEventListener('keydown', e => {
            const sibling = e.key === 'ArrowDown' ? row.nextElementSibling :
              e.key === 'ArrowUp' ? row.previousElementSibling : null;
            if (sibling) { e.preventDefault(); sibling.focus(); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); input.focus(); }
          });
          fragment.appendChild(row);
        });
        if (!fragment.childNodes.length) {
          const empty = document.createElement('div');
          empty.className = 'opened-documents-empty';
          empty.textContent = this.t(query ? 'openedDocsNoMatch' : 'openedDocsEmpty');
          fragment.appendChild(empty);
        }
        const scroll = list.scrollTop;
        list.replaceChildren(fragment);
        list.scrollTop = query && force ? 0 : scroll;
        const active = list.querySelector('.active');
        if (!query && active && list.clientHeight) {
          const r = active.getBoundingClientRect(), v = list.getBoundingClientRect();
          if (r.top < v.top) list.scrollTop += r.top - v.top;
          else if (r.bottom > v.bottom) list.scrollTop += r.bottom - v.bottom;
        }
      },
      refreshDocumentChrome(force = false) {
        const tab = this.activeTab;
        const key = JSON.stringify([this.activeTabIndex, tab && tab.name, tab && tab.filePath]);
        if (force || key !== this._documentChromeKey) {
          this._documentChromeKey = key;
          this.refreshDocumentTitle();
          this.revealActiveTab();
        }
        // 脏状态（isModified）不在 chrome key 里：轻量同步一次顶栏未保存徽章，
        // 打字（cm change→updateTabDisplay）/保存（saveFile→updateTabDisplay）自动生效
        this.refreshDocumentDirtyBadge();
        this.renderOpenedDocuments();
        this.refreshDocumentActions();
      },
      initTabScroll() {
        this.scrollContainer = document.getElementById('tab-bar-scroll');
        this.scrollLeftBtn = document.getElementById('tab-scroll-left');
        this.scrollRightBtn = document.getElementById('tab-scroll-right');
  
        if (!this.scrollContainer) return;
  
        const updateArrows = () => {
          const maxScroll = this.scrollContainer.scrollWidth - this.scrollContainer.clientWidth;
          if (maxScroll <= 1) {
            this.scrollLeftBtn.classList.add('hidden');
            this.scrollRightBtn.classList.add('hidden');
          } else {
            this.scrollLeftBtn.classList.toggle('hidden', this.scrollContainer.scrollLeft <= 1);
            this.scrollRightBtn.classList.toggle('hidden', this.scrollContainer.scrollLeft >= maxScroll - 1);
          }
        };
  
        this.scrollContainer.addEventListener('scroll', updateArrows, { passive: true });
  
        this.scrollContainer.addEventListener('wheel', (e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            this.scrollContainer.scrollLeft += e.deltaY;
            e.preventDefault();
          }
        }, { passive: false });
  
        this.scrollLeftBtn.addEventListener('click', () => {
          this.scrollContainer.scrollBy({ left: -200, behavior: 'auto' });
        });
  
        this.scrollRightBtn.addEventListener('click', () => {
          this.scrollContainer.scrollBy({ left: 200, behavior: 'auto' });
        });
  
        // Update arrows after tab bar changes or window resize
        const observer = new ResizeObserver(() => {
          updateArrows();
          this.revealActiveTab();
        });
        observer.observe(this.scrollContainer);
  
        // Also observe the tab bar itself for changes when tabs are added/removed
        const tabBar = document.getElementById('tab-bar');
        if (tabBar) {
          const tabObserver = new ResizeObserver(updateArrows);
          tabObserver.observe(tabBar);
        }
  
        // Store updateArrows for external calls (e.g. after updateTabBar)
        this.updateTabScrollArrows = updateArrows;
        this.initDocumentChrome();
      },
  };

  const api = { mixin };
  window.TMToolbar = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
