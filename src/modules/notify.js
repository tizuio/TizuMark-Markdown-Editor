// Toast、错误上报、外部变更检测与状态栏
// 从 src/app.js 拆分而来：方法体原样搬运，经 mixin 挂到 MarkdownEditor.prototype，
// 因此方法内的 this 仍指向编辑器实例，模块之间可继续用 this.xxx() 互调。
(function () {
  'use strict';
  const { ERROR_MESSAGES } = TMI18n;

  const mixin = {
      // 后端健康探测（dev 模式"僵尸界面"可见化修复）：启动时 + 每 30s 心跳 ping 一次。
      // 背景：dev 模式下前端页面与 Rust 后端 / Node dev-server 生命周期完全解耦（tauri-api 延迟
      // 求值 + 全降级是防白屏的刻意设计），后端挂掉时页面仍正常显示且无任何提示——用户无法区分
      // 「应用正常」与「后端已死」。这里复用最轻的已有命令 get_cli_args 做心跳，不新增 IPC、
      // 不改 invoke 透传语义（N21 硬约束不受影响）。失败 → 顶部红条；恢复成功 → 自动隐藏。
      initBackendHealth() {
        this._probeBackendHealth();
        this._backendHealthTimer = setInterval(() => this._probeBackendHealth(), 30000);
      },
      async _probeBackendHealth() {
        let down = false;
        try {
          if (!TauriApi.isAvailable()) throw new Error('not in tauri runtime');
          await TauriApi.getCliArgs();
        } catch (_) {
          down = true;
        }
        this._setBackendBanner(down);
      },
      _setBackendBanner(down) {
        const banner = document.getElementById('backend-banner');
        if (!banner) return;
        // 复用兜底报错条样式 .fatal-error-bar（fixed 底部红条），只切 hidden
        banner.classList.toggle('hidden', !down);
        if (down) {
          const txt = document.getElementById('backend-banner-text');
          if (txt) txt.textContent = this.t('backendDown');
        }
      },
      showToast(text, type = 'danger', opts = {}) {
        const container = document.getElementById('toast-container');
        if (!container) return;
        const el = document.createElement('div');
        el.className = 'toast ' + type;
  
        const iconSvg = type === 'danger'
          ? '<circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>'
          : type === 'warning'
            ? '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>'
            : type === 'info'
              ? '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>'
              : '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>';
        const iconSpan = document.createElement('span');
        iconSpan.className = 'toast-icon';
        iconSpan.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' + iconSvg + '</svg>';
  
        const body = document.createElement('div');
        body.className = 'toast-body';
        if (typeof text === 'object' && text !== null) {
          const titleEl = document.createElement('div');
          titleEl.className = 'toast-title';
          titleEl.textContent = text.title || '';
          body.appendChild(titleEl);
          if (text.detail) {
            const detailEl = document.createElement('div');
            detailEl.className = 'toast-detail';
            detailEl.textContent = text.detail;
            body.appendChild(detailEl);
          }
          if (text.code) {
            const codeEl = document.createElement('div');
            codeEl.className = 'toast-code';
            codeEl.textContent = this.t('errorCodePrefix', { code: text.code });
            body.appendChild(codeEl);
          }
        } else {
          body.textContent = text;
        }
  
        const closeBtn = document.createElement('button');
        closeBtn.className = 'toast-close';
        closeBtn.setAttribute('aria-label', this.t('close') || 'Close');
        closeBtn.textContent = this.t('close') || 'Close';
  
        let timer = null;
        const dismiss = () => {
          if (timer) clearTimeout(timer);
          if (!el.parentNode) return;
          el.style.transition = 'opacity 0.25s, transform 0.25s';
          el.style.opacity = '0';
          el.style.transform = 'translateY(-12px) scale(0.98)';
          setTimeout(() => el.remove(), 250);
        };
        closeBtn.addEventListener('click', (e) => { e.stopPropagation(); dismiss(); });
  
        el.appendChild(iconSpan);
        el.appendChild(body);
        el.appendChild(closeBtn);
        container.appendChild(el);
  
        const duration = opts.duration || (type === 'danger' ? 5000 : type === 'warning' ? 4000 : 3000);
        timer = setTimeout(dismiss, duration);
      },
      // 统一错误上报：用户友好提示 + 开发可诊断（错误码 + 上下文写入 console）
      reportError(code, opts = {}) {
        const lang = (this.settings && this.settings.language) || 'zh';
        const dict = ERROR_MESSAGES[code] || {};
        const entry = dict[lang] || dict.en || dict.zh || { title: code, detail: '' };
        let detail = opts.detail || entry.detail || '';
        if (detail && opts.params) {
          for (const [k, v] of Object.entries(opts.params)) {
            detail = detail.replace('{' + k + '}', v == null ? '' : v);
          }
        }
        const title = opts.title || entry.title || code;
        const context = opts.context || {};
        // 开发可诊断：错误码 + 上下文 + 完整堆栈写入 console（用户不可见，但开发可查）
        console.error('[TizuMark]', code, JSON.stringify(context), opts.error && (opts.error.stack || opts.error));
        if (opts.toast === false) {
          this.setStatus(title + (detail ? '：' + detail : ''));
        } else {
          this.showToast({ title, detail, code }, opts.type || 'danger', { duration: opts.duration });
        }
      },
      // 解析 Rust read_file 的结构化错误 JSON，返回带 .code 的 Error 供上层 reportError 使用
      _mapReadFileError(e, path) {
        let kind = 'Io';
        try {
          const raw = typeof e === 'string' ? e : (e && e.message ? e.message : null);
          const obj = raw ? JSON.parse(raw) : null;
          if (obj && obj.kind) kind = obj.kind;
        } catch (_) { /* 非结构化错误，按 Io 处理 */ }
        const codeMap = {
          NotFound: 'E_NOT_FOUND',
          PermissionDenied: 'E_PERMISSION',
          Locked: 'E_LOCKED',
          PathTooLong: 'E_PATH_TOO_LONG',
          InvalidEncoding: 'E_ENCODING',
          Io: 'E_IO',
        };
        const code = codeMap[kind] || 'E_IO';
        const name = path ? path.split(/[/\\]/).pop() : '';
        const err = new Error('读取文件失败: ' + kind);
        err.code = code;
        err.path = path;
        err.params = { name };
        return err;
      },
      // ====== 外部文件变更检测 ======
      async refreshFileMeta(tab) {
        if (!tab) return;
        if (!tab.filePath) { tab.fileMeta = null; return; }
        try {
          tab.fileMeta = await TauriApi.fileMeta({ path: tab.filePath });
        } catch (e) {
          tab.fileMeta = null;
        }
      },
      async reloadTabFromDisk(tab) {
        if (!tab || !tab.filePath) return;
        const isActive = tab === this.activeTab;
        // 外部改动可能让上方内容变长/变短：按「行锚点」记录阅读位置，重载后原样还原
        const anchor = isActive ? this._captureReadingAnchor() : null;
        try {
          const content = await this.readFileNormalized(tab.filePath);
          tab.content = content;
          tab.savedContent = content;
          await this.refreshFileMeta(tab);
          tab.pendingExternalChange = false;
          if (isActive) {
            // 上方增删行会让行号整体漂移：先按行文本把锚点重定位到新文档
            if (anchor) this._resolveAnchorShift(anchor, content);
            this.cm.setValue(content);
            // 取消 change 调度的防抖预览更新：下面显式 updatePreview，
            // 避免旧定时器晚到、按（纯阅读模式下恒为 0 的）编辑器位置把预览刷回顶部
            clearTimeout(this.debounceTimer);
            if (anchor && anchor.cursor) {
              const line = Math.min(anchor.cursor.line, Math.max(this.cm.lineCount() - 1, 0));
              this.cm.setCursor({ line, ch: anchor.cursor.ch });
            }
            // 所见即所得：setValue 销毁全部行 widget，旧遮罩全是死节点 → 整篇重建
            if (this.viewMode === 'wysiwyg' && typeof this.renderWysiwygMasks === 'function') {
              this.renderWysiwygMasks();
            }
            // await：_applyReadingAnchor 依赖重渲染后的 DOM（data-source-line 锚点）
            await this.updatePreview();
            this._applyReadingAnchor(anchor);
            this.updateOutline();
            this.updateWordCount();
          }
          this.updateTabDisplay();
        } catch (e) {
          this.reportError(e.code || 'E_IO', { context: { path: tab.filePath }, error: e, params: e.params, detail: e.detail });
        }
      },
      enqueueExternalChange(tab) {
        if (!tab || !tab.filePath) return;
        if (this._externalQueue.includes(tab)) return;
        tab.pendingExternalChange = true;
        tab.fileMissing = false;
        tab.fileMissingDismissed = false;
        const mi = (this._missingQueue || []).indexOf(tab);
        if (mi !== -1) this._missingQueue.splice(mi, 1);
        this._externalQueue.push(tab);
        this.updateTabDisplay();
        this.updateExternalChangeBanner();
      },
      // 提示条始终反映当前激活标签页的外部变更（优先级：外部修改/恢复 > 文件缺失）
      // 文件缺失与「外部修改」拆为两套状态：fileMissing 走 _missingQueue 与保留/关闭按钮，
      // 不再误报「文件已在外部被修改」或让「重新加载」变成空操作（#135 交互优化）。
      updateExternalChangeBanner() {
        const tab = this.activeTab;
        if (tab && tab.pendingExternalChange) {
          this.renderExternalChangeBanner(tab);
        } else if (tab && tab.fileMissing && !tab.fileMissingDismissed) {
          this.renderExternalChangeBanner(tab);
        } else {
          this.hideExternalChangeBanner();
        }
      },
      async dismissExternalChange(tab, reload) {
        // 与 1.5s 轮询 pass 串行化：pass 若正在读旧 fileMeta，其入队会落在 dismiss 之后
        // 导致横幅立刻复现（#135）。至多等 2s，避免轮询异常卡住时阻塞点击。
        const waitStart = Date.now();
        while (this._watching && Date.now() - waitStart < 2000) {
          await new Promise(r => setTimeout(r, 20));
        }
        const idx = this._externalQueue.indexOf(tab);
        if (idx !== -1) this._externalQueue.splice(idx, 1);
        if (reload) {
          tab.externalRecovered = false;
          await this.reloadTabFromDisk(tab);
        } else {
          tab.externalRecovered = false;
          await this.refreshFileMeta(tab);
          tab.pendingExternalChange = false;
        }
        this.updateTabDisplay();
        this.updateExternalChangeBanner();
      },
      // ====== 文件缺失（移动/删除）专用交互 ======
      keepMissingTab(tab) {
        if (!tab) return;
        const i = (this._missingQueue || []).indexOf(tab);
        if (i !== -1) this._missingQueue.splice(i, 1);
        // 仅撤横幅提醒：保留 fileMissing 标记（标签红点、保存须另存为），
        // 并记 dismissed 防止下一轮轮询反复弹同一提示。
        tab.fileMissingDismissed = true;
        tab.pendingExternalChange = false;
        this.updateTabDisplay();
        this.updateExternalChangeBanner();
        this.setStatus(this.t('fileMissingKeepHint'));
      },
      async closeMissingTab(tab) {
        if (!tab) return;
        const idx = this.tabs.indexOf(tab);
        if (idx === -1) return;
        // closeTab 内对缺失标签有二次确认（用户在确认框取消 → 标签仍在，不能出队）
        await this.closeTab(idx);
        if (this.tabs.indexOf(tab) !== -1) return;
        const i = (this._missingQueue || []).indexOf(tab);
        if (i !== -1) this._missingQueue.splice(i, 1);
        this.updateExternalChangeBanner();
      },
      keepAllMissingTabs() {
        (this._missingQueue || []).slice().forEach(t => this.keepMissingTab(t));
      },
      async closeAllMissingTabs() {
        // 一次批量确认后逐个强制关闭（跳过 closeTab 内的逐个弹框）；
        // 有未保存修改的仍走保存询问（含缺失强制另存为）。
        const missing = (this._missingQueue || []).filter(t => !t.isModified);
        if (missing.length > 0) {
          const ok = await this.showConfirmDialog(
            this.t('fileMissingCloseTitle'),
            this.t('fileMissingCloseBatchMsg', { n: missing.length }),
            null, null, 'danger', this.t('ecbCloseAll')
          );
          if (!ok) return;
        }
        for (const tab of (this._missingQueue || []).slice()) {
          const idx = this.tabs.indexOf(tab);
          if (idx === -1) continue;
          await this.closeTab(idx, true);
          const i = (this._missingQueue || []).indexOf(tab);
          if (i !== -1) this._missingQueue.splice(i, 1);
        }
        this.updateExternalChangeBanner();
      },
      async reloadAllExternalChanges() {
        const queue = this._externalQueue.slice();
        for (const tab of queue) {
          tab.externalRecovered = false;
          await this.reloadTabFromDisk(tab);
          const i = this._externalQueue.indexOf(tab);
          if (i !== -1) this._externalQueue.splice(i, 1);
        }
        this.updateTabDisplay();
        this.updateExternalChangeBanner();
      },
      ignoreAllExternalChanges() {
        this._externalQueue.slice().forEach(t => {
          t.pendingExternalChange = false;
          t.externalRecovered = false;
          this.refreshFileMeta(t);
        });
        this._externalQueue = [];
        this.updateTabDisplay();
        this.updateExternalChangeBanner();
      },
      // 自动重载轻提示：走底部状态栏——绿色瞬时强调（.status-ok）+ 精确到秒的时间戳，
      // 5s 后自动回落「就绪」。仍不弹层、不挡内容；一轮 pass 至多一次调用，
      // 多文件合并为一条「已自动重新加载 N 个文件」。
      _notifyAutoReload(reloaded) {
        const n = reloaded.length;
        const time = new Date().toTimeString().slice(0, 8); // HH:MM:SS
        const text = n === 1
          ? this.t('autoReloadToast', { name: reloaded[0].name || '', time })
          : this.t('autoReloadToastMulti', { n: String(n), time });
        this.setStatus(text, { cls: 'status-ok', duration: 5000 });
      },
      // 始终自动重载（横幅快捷按钮）：开启全局设置 + 单键落盘 + 重载当前全部排队变更
      async enableAutoReloadExternal() {
        this.persistSettingsKey('autoReloadExternal', true);
        const cb = document.getElementById('set-auto-reload-external');
        if (cb) cb.checked = true;
        const queue = this._externalQueue.slice();
        for (const tab of queue) {
          const i = this._externalQueue.indexOf(tab);
          if (i !== -1) this._externalQueue.splice(i, 1);
          tab.externalRecovered = false;
          await this.reloadTabFromDisk(tab);
        }
        this.updateTabDisplay();
        this.updateExternalChangeBanner();
        if (queue.length) this._notifyAutoReload(queue);
      },
      renderExternalChangeBanner(tab) {
        const banner = document.getElementById('external-change-banner');
        if (!banner) return;
        const missing = !tab.pendingExternalChange && !!tab.fileMissing;
        const recovered = !missing && !!tab.externalRecovered;
        const dirty = tab.isModified;
        const setBtn = (sel, text, show) => {
          const btn = banner.querySelector(sel);
          if (!btn) return;
          btn.textContent = text;
          btn.classList.toggle('hidden', !show);
        };
        banner.querySelector('.ecb-name').textContent = tab.name || tab.filePath || '';
        banner.querySelector('.ecb-msg').textContent = missing
          ? this.t('fileMissing', { path: tab.filePath || '' })
          : recovered
            ? this.t('fileRecovered')
            : (dirty ? this.t('externalChangedDirty') : this.t('externalChanged'));
        // 缺失态与「外部修改」共用横幅容器，但按钮语义独立：只出现保留/关闭组
        setBtn('.ecb-reload', this.t('ecbReload'), !missing);
        setBtn('.ecb-ignore', this.t('ecbIgnore'), !missing);
        setBtn('.ecb-reload-all', this.t('ecbReloadAll'), !missing);
        setBtn('.ecb-ignore-all', this.t('ecbIgnoreAll'), !missing);
        setBtn('.ecb-auto', this.t('ecbAuto'), !missing);
        setBtn('.ecb-keep', this.t('ecbKeep'), missing);
        setBtn('.ecb-close', this.t('ecbClose'), missing);
        setBtn('.ecb-keep-all', this.t('ecbKeepAll'), missing);
        setBtn('.ecb-close-all', this.t('ecbCloseAll'), missing);
        banner.dataset.tabIndex = this.activeTabIndex;
        banner.dataset.mode = missing ? 'missing' : recovered ? 'recovered' : 'modified';
        banner.classList.add('visible');
        this._externalBannerVisible = true;
      },
      hideExternalChangeBanner() {
        const banner = document.getElementById('external-change-banner');
        if (banner) banner.classList.remove('visible');
        this._externalBannerVisible = false;
      },
      initFileWatcher() {
        if (this._fileWatcherStarted) return;
        this._fileWatcherStarted = true;
        this._externalQueue = [];
        // 会话恢复可能已先标记缺失标签（restoreSession 在 initFileWatcher 之前），不可清空
        if (!Array.isArray(this._missingQueue)) this._missingQueue = [];
        this._externalBannerVisible = false;
        this._watching = false;
  
        const banner = document.getElementById('external-change-banner');
        if (banner) {
          banner.querySelector('.ecb-reload').addEventListener('click', () => {
            const i = parseInt(banner.dataset.tabIndex, 10);
            const tab = this.tabs[i];
            if (tab) this.dismissExternalChange(tab, true);
          });
          banner.querySelector('.ecb-ignore').addEventListener('click', () => {
            const i = parseInt(banner.dataset.tabIndex, 10);
            const tab = this.tabs[i];
            if (tab) this.dismissExternalChange(tab, false);
          });
          banner.querySelector('.ecb-reload-all').addEventListener('click', () => this.reloadAllExternalChanges());
          banner.querySelector('.ecb-ignore-all').addEventListener('click', () => this.ignoreAllExternalChanges());
          banner.querySelector('.ecb-auto').addEventListener('click', () => this.enableAutoReloadExternal());
          banner.querySelector('.ecb-keep').addEventListener('click', () => {
            const i = parseInt(banner.dataset.tabIndex, 10);
            const tab = this.tabs[i];
            if (tab) this.keepMissingTab(tab);
          });
          banner.querySelector('.ecb-close').addEventListener('click', () => {
            const i = parseInt(banner.dataset.tabIndex, 10);
            const tab = this.tabs[i];
            if (tab) this.closeMissingTab(tab);
          });
          banner.querySelector('.ecb-keep-all').addEventListener('click', () => this.keepAllMissingTabs());
          banner.querySelector('.ecb-close-all').addEventListener('click', () => this.closeAllMissingTabs());
        }
  
        const pass = async () => {
          // 自动重载收集桶：一轮 pass 内全部重载完后合并发一条 toast（2026-12-26）。
          // 条件 = 全局设置开启 且 tab 无未保存修改（脏 tab 仍走横幅确认，防静默丢内容）
          const autoReload = [];
          let missingChanged = false;
          for (const tab of this.tabs) {
            if (!tab.filePath) continue;
            const qPath = tab.filePath;
            let meta;
            try { meta = await TauriApi.fileMeta({ path: qPath }); }
            catch (e) { meta = undefined; }
            // IPC 异常（undefined）不误判为文件缺失；只有明确返回 null 才是磁盘上不存在
            if (meta === undefined) continue;
            // 软件内移动/重命名会在 await 期间把 tab.filePath 换到新路径：本轮拿到的是
            // 旧路径的过期结果（旧位置 null / 旧 mtime），直接作废等下一轮按新路径判定，
            // 否则软件内移动会误弹「文件已被移动或删除」横幅（旧路径 null 被当成缺失）。
            if (tab.filePath !== qPath) continue;
            if (!meta) {
              if (!tab.fileMissing) {
                tab.fileMissing = true;
                tab.fileMissingDismissed = false;
                tab.pendingExternalChange = false;
                tab.externalRecovered = false;
                const qi = this._externalQueue.indexOf(tab);
                if (qi !== -1) this._externalQueue.splice(qi, 1);
                if (!this._missingQueue.includes(tab)) this._missingQueue.push(tab);
                missingChanged = true;
              }
              continue;
            }
            if (tab.fileMissing) {
              // 文件被移回原路径或重新创建：清缺失标记，内容与内存不同则弹横幅询问是否重载
              tab.fileMissing = false;
              tab.fileMissingDismissed = false;
              const mi = this._missingQueue.indexOf(tab);
              if (mi !== -1) this._missingQueue.splice(mi, 1);
              tab.fileMeta = meta;
              let disk = null;
              try { disk = await this.readFileNormalized(tab.filePath); } catch (e) { disk = null; }
              if (disk !== null && disk !== tab.savedContent) {
                tab.externalRecovered = true;
                this.enqueueExternalChange(tab);
              }
              missingChanged = true;
              continue;
            }
            if (!tab.fileMeta) { tab.fileMeta = meta; continue; }
            if (meta.mtime !== tab.fileMeta.mtime || meta.size !== tab.fileMeta.size) {
              let disk = null;
              try { disk = await this.readFileNormalized(tab.filePath); } catch (e) { disk = null; }
              // 磁盘内容换行已归一化为 LF，savedContent 同为 LF，统一比较，避免 CRLF/CR 文件每次轮询误报"外部已修改"
              if (disk !== null && disk !== tab.savedContent) {
                if (this.settings && this.settings.autoReloadExternal && !tab.isModified) {
                  autoReload.push(tab);
                } else {
                  this.enqueueExternalChange(tab);
                }
              }
              else tab.fileMeta = meta;
            }
          }
          if (missingChanged) {
            this.updateTabDisplay();
            this.updateExternalChangeBanner();
          }
          // 自动重载：先重载再统一提示（一轮至多一条状态栏文字，不弹层）
          if (autoReload.length) {
            for (const tab of autoReload) {
              await this.reloadTabFromDisk(tab);
              const i = this._externalQueue.indexOf(tab);
              if (i !== -1) this._externalQueue.splice(i, 1);
            }
            this.updateTabDisplay();
            this.updateExternalChangeBanner();
            this._notifyAutoReload(autoReload);
          }
        };
  
        // 唤醒后 Chromium 会补发挂起期间的定时器，叠加 window.focus 的即时检查 →
        // 对所有 tab 串行发 fileMeta IPC 的洪峰（磁盘/网络盘刚恢复时尤其明显）。
        // 冷却窗口由 lifecycle.js 的唤醒复位设置，窗口内自动轮询整体让路，过后自行恢复。
        const guardedPass = async () => {
          // 唤醒探测的心跳搭在本轮询上（lifecycle.js 的 initWakeRecovery 不另起定时器）：
          // 放在冷却检查之前，保证唤醒后第一个 tick 就能复位卡死的一次性状态。
          if (typeof this._wakeProbe === 'function') this._wakeProbe('heartbeat');
          if (this._watching) return;
          const cooldown = this._wakeCooldownMs || 3000;
          if (this._wakeRecoveredAt && Date.now() - this._wakeRecoveredAt < cooldown) return;
          this._watching = true;
          try { await pass(); } catch (e) { /* ignore */ } finally { this._watching = false; }
        };
        setInterval(guardedPass, 1500);
  
        window.addEventListener('focus', guardedPass);
      },
      setStatus(text, opts = {}) {
        // opts.cls / opts.duration：可选强调样式与停留时长（如自动重载的绿色瞬时提示）。
        // 先清掉上一条可能残留的强调类，避免被新文案"继承"旧样式。
        this.statusText.classList.remove('status-ok');
        this.statusText.textContent = text;
        if (opts.cls) this.statusText.classList.add(opts.cls);
        setTimeout(() => {
          if (this.statusText.textContent === text) {
            this.statusText.textContent = this.t('ready');
            this.statusText.classList.remove('status-ok');
          }
        }, opts.duration || 3000);
      },
      // 选中字数统计（issue #119）：编辑器路径由 cursorActivity 驱动（editor-core），
      // 预览路径由 document selectionchange 驱动（_initSelectionCountListener）。
      // stats = WordCount.countSelectionStats 结果；null/空 → 隐藏 span。
      updateSelectionCount(stats) {
        const el = this.selectionCountEl;
        if (!el) return;
        const ok = stats && stats.count > 0;
        if (!ok) {
          if (!el.hidden) el.hidden = true;
          return;
        }
        const key = stats.ranges > 1 ? 'selectedCharsMulti' : 'selectedChars';
        el.textContent = this.t(key, { ranges: stats.ranges, chars: stats.count });
        if (el.hidden) el.hidden = false;
      },
      resetSelectionCount() {
        this.updateSelectionCount(null);
      },
      // 预览区选中统计（2026-12-18 用户要求预览也支持）：监听 document selectionchange。
      // 排除两类来源：① CodeMirror 内部的 DOM 选择（编辑器口径由 cursorActivity 负责，
      // 避免双计）；② 预览区之外的 UI 选择（侧栏/标签栏等）。拖选过程中事件高频触发，
      // toString() 只对当前选区求长度，加 50ms 尾随节流即可。
      _initSelectionCountListener() {
        if (this._selCountListenerOn) return;
        this._selCountListenerOn = true;
        document.addEventListener('selectionchange', () => {
          clearTimeout(this._selCountThrottle);
          this._selCountThrottle = setTimeout(() => {
            const sel = window.getSelection();
            if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
              this.resetSelectionCount();
              return;
            }
            const inCm = this.cm && this.cm.getWrapperElement
              && this.cm.getWrapperElement().contains(sel.anchorNode);
            if (inCm) return; // 编辑器选中走 cursorActivity 口径
            const inPreview = this.preview && sel.anchorNode
              && this.preview.contains(sel.anchorNode);
            if (!inPreview) {
              this.resetSelectionCount();
              return;
            }
            this.updateSelectionCount(WordCount.countSelectionStats([sel.toString()]));
          }, 50);
        });
      },
      updateWordCount() {
        const { chars, lines } = WordCount.countStats(this.cm.getValue());
        // 原始字数 = 原文文件字符数（含 markdown 标记/空白），预览字数 = 渲染后可见文本字符数。
        // 两者统一按字符数口径，保证「原文 ≥ 预览」恒成立（中文/英文均如此）。
        this.wordCountEl.textContent = `${this.t('words')}: ${chars}`;
        // 预览字数：统计预览渲染后的可见文本字符数（区别于原文口径）。
        // 纯预览大文档（虚拟滚动窗口）时统计的是当前渲染窗口的文本，随滚动重渲染更新。
        const previewChars = (typeof WordCount.countPreviewText === 'function' && this.preview)
          ? WordCount.countPreviewText(this.preview)
          : 0;
        if (this.previewWordCountEl) {
          this.previewWordCountEl.textContent = `${this.t('previewWords')}: ${previewChars}`;
        }
        this.lineCountEl.textContent = `${this.t('lines')}: ${lines}`;
      },
  };

  const api = { mixin };
  window.TMNotify = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
