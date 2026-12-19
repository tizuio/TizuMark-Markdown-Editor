// 标签页列表面板（2026-12-18，Chrome「搜索标签页」同款）：列出当前已打开的所有标签，
// 支持按文件名/路径模糊搜索、键盘导航、点击切换、行内 × 关闭。
// 数据源 = editor.tabs 内存数组（零 IPC、打开即渲染、永远即时）——注意与 Ctrl+P
// 文件搜索（file-search.js，扫描磁盘全工作区）职责不同，勿合并。
// 悬停行 title 显示完整绝对路径（tab 元素本身已有 title=全路径，此处对齐口径）。
(function () {
  'use strict';

  const mixin = {
      // 一次性接线：按钮点击 + 点外部关闭。由 app.js 构造期调用。
      initTabList() {
        this.tabListPanelEl = document.getElementById('tab-list-panel');
        this.tabListInputEl = document.getElementById('tab-list-input');
        this.tabListListEl = document.getElementById('tab-list-list');
        const btn = document.getElementById('btn-tab-list');
        if (!this.tabListPanelEl || !this.tabListInputEl || !this.tabListListEl || !btn) return;
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.toggleTabListPanel();
        });
        // 点面板外关闭（file-search 同款 document 级 mousedown 判定）
        document.addEventListener('mousedown', (e) => {
          if (!this.isTabListOpen()) return;
          if (this.tabListPanelEl.contains(e.target)) return;
          if (btn.contains(e.target)) return; // 按钮点击走自身 toggle，避免先关后开
          this.closeTabListPanel();
        });
        // 搜索输入：实时过滤；键盘导航
        // 阻止所有键盘事件冒泡到编辑器（file-search 同款）；Escape 挂在面板级——
        // 行内 × 点击后焦点在按钮上，input 级监听收不到（真机探针抓到）
        this.tabListPanelEl.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Escape') { e.preventDefault(); this.closeTabListPanel(); }
        });

        this.tabListInputEl.addEventListener('input', () => this._renderTabList());
        this.tabListInputEl.addEventListener('keydown', (e) => {
          e.stopPropagation(); // 阻止冒泡到编辑器/全局快捷键（file-search 同款）
          // Escape 在 input 内也要处理（stopPropagation 会挡住面板级监听）
          if (e.key === 'Escape') { e.preventDefault(); this.closeTabListPanel(); return; }
          const rows = this._tabListFiltered();
          if (!rows.length) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            this._tabListSel = this._tabListSel < 0 ? 0 : (this._tabListSel + 1) % rows.length;
            this._renderTabList();
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            this._tabListSel = this._tabListSel < 0 ? rows.length - 1
              : (this._tabListSel - 1 + rows.length) % rows.length;
            this._renderTabList();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            const row = rows[this._tabListSel >= 0 ? this._tabListSel : 0];
            if (row) this._tabListActivate(row.index);
          }
        });
      },
      isTabListOpen() {
        return !!this.tabListPanelEl && !this.tabListPanelEl.classList.contains('hidden');
      },
      toggleTabListPanel() {
        if (this.isTabListOpen()) this.closeTabListPanel();
        else this.openTabListPanel();
      },
      openTabListPanel() {
        if (!this.tabListPanelEl) return;
        // fixed 定位锚点：右对齐入口按钮、悬于其下方 4px（wrapper overflow:hidden 不能用 absolute）
        const btn = document.getElementById('btn-tab-list');
        if (btn) {
          const r = btn.getBoundingClientRect();
          this.tabListPanelEl.style.top = Math.round(r.bottom + 4) + 'px';
          this.tabListPanelEl.style.right =
            Math.max(8, Math.round(window.innerWidth - r.right)) + 'px';
          this.tabListPanelEl.style.left = 'auto';
        }
        this._tabListSel = -1;
        this.tabListInputEl.value = '';
        this._renderTabList();
        this.tabListPanelEl.classList.remove('hidden');
        this.tabListInputEl.focus();
      },
      closeTabListPanel() {
        if (!this.tabListPanelEl) return;
        this.tabListPanelEl.classList.add('hidden');
        this.tabListInputEl.value = '';
        this.tabListListEl.innerHTML = '';
        this._tabListSel = -1;
        if (this.cm && this.cm.focus) this.cm.focus();
      },
      // 过滤后的行数据：[{ index, name, path, dir, modified, active }]
      // q 按文件名 + 目录路径 includes 小写匹配（与 Ctrl+P 口径一致）。
      _tabListFiltered() {
        if (!this.tabs) return [];
        const q = (this.tabListInputEl && this.tabListInputEl.value || '').trim().toLowerCase();
        const ws = this.workspaceFolder;
        const rows = this.tabs.map((t, i) => {
          const p = t.filePath || '';
          let dir = '';
          if (p) {
            const k = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
            dir = k >= 0 ? p.slice(0, k) : '';
            if (ws && dir.toLowerCase().startsWith(ws.toLowerCase())) {
              dir = dir.length > ws.length ? dir.slice(ws.length).replace(/^[\\/]/, '') : '.';
            }
          }
          return { index: i, name: t.name || '', path: p, dir, modified: !!t.isModified, active: i === this.activeTabIndex };
        });
        if (!q) return rows;
        return rows.filter(r => r.name.toLowerCase().includes(q) || r.dir.toLowerCase().includes(q));
      },
      _renderTabList() {
        if (!this.tabListListEl) return;
        const rows = this._tabListFiltered();
        if (!this.tabs.length) {
          this.tabListListEl.innerHTML = '<div class="tab-list-empty">' + this.t('tabListNoTabs') + '</div>';
          return;
        }
        if (!rows.length) {
          this.tabListListEl.innerHTML = '<div class="tab-list-empty">' + this.t('tabListEmpty') + '</div>';
          return;
        }
        this.tabListListEl.innerHTML = rows.map((r, i) => {
          const cls = 'tab-list-item' + (i === this._tabListSel ? ' selected' : '') + (r.active ? ' active' : '');
          return '<div class="' + cls + '" data-index="' + r.index + '" title="' + this._escapeAttr(r.path || r.name) + '">'
            + '<span class="tab-list-name">' + this._escapeHtml(r.name) + (r.modified ? '<span class="tab-list-modified"> •</span>' : '') + '</span>'
            + '<span class="tab-list-dir">' + this._escapeHtml(r.dir) + '</span>'
            + '<button class="tab-list-close" data-index="' + r.index + '" title="' + this.t('close') + '">&times;</button>'
            + '</div>';
        }).join('');
        const items = this.tabListListEl.querySelectorAll('.tab-list-item');
        items.forEach((el) => {
          el.addEventListener('click', (e) => {
            if (e.target.closest('.tab-list-close')) return; // × 由自己的 handler 处理
            this._tabListActivate(parseInt(el.dataset.index, 10));
          });
        });
        this.tabListListEl.querySelectorAll('.tab-list-close').forEach((btn) => {
          btn.addEventListener('click', (e) => {
            e.stopPropagation();
            this._tabListCloseAt(parseInt(btn.dataset.index, 10));
          });
        });
        const selEl = this.tabListListEl.querySelector('.tab-list-item.selected');
        if (selEl && selEl.scrollIntoView) selEl.scrollIntoView({ block: 'nearest' }); // jsdom 无此方法
      },
      // 行激活 = 切换到该标签并关面板；面板关闭后行索引需重取（switchTab 不重排 tabs 数组，直接用）。
      _tabListActivate(index) {
        if (index < 0 || index >= this.tabs.length) return;
        this.closeTabListPanel();
        this.switchTab(index);
      },
      // 行内 ×：关闭该标签；面板保持打开并重渲染（tabs 数组收缩后索引前移，重渲染即对齐）；
      // 全部关完则收起面板（空态由 closeTab 自身的空态逻辑接管）。
      async _tabListCloseAt(index) {
        if (index < 0 || index >= this.tabs.length) return;
        await this.closeTab(index);
        if (!this.tabs.length) { this.closeTabListPanel(); return; }
        this._tabListSel = -1;
        this._renderTabList();
        // 重渲染销毁了被点的 × 按钮（焦点落回 body，Escape/键盘导航失灵）——收回输入框
        if (this.tabListInputEl) this.tabListInputEl.focus();
      },
      _escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, (c) => ({
          '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        }[c]));
      },
      _escapeAttr(s) { return this._escapeHtml(s); },
  };

  const api = { mixin };
  window.TMTabList = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
