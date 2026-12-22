// 主题、背景色、视图模式与面板折叠
// 从 src/app.js 拆分而来：方法体原样搬运，经 mixin 挂到 MarkdownEditor.prototype，
// 因此方法内的 this 仍指向编辑器实例，模块之间可继续用 this.xxx() 互调。
(function () {
  'use strict';

  // 分屏控制钮的 Lucide 图标（path 数据取自 lucide-static v0.469.0，ISC 许可）：
  // chevron-left/right/up/down = 折叠（箭头指向被收起侧），折叠态反向（= 恢复方向）；
  // columns-2 / rows-2 = 当前分屏方向状态（左右/上下），点击后由 toggleSplitOrientation 翻转。
  const SPLIT_LUCIDE_ICONS = {
    'chevron-left': '<path d="m15 18-6-6 6-6"/>',
    'chevron-right': '<path d="m9 18 6-6-6-6"/>',
    'chevron-up': '<path d="m18 15-6-6-6 6"/>',
    'chevron-down': '<path d="m6 9 6 6 6-6"/>',
    'columns-2': '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M12 3v18"/>',
    'rows-2': '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 12h18"/>',
  };
  const splitLucideSvg = (name) =>
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (SPLIT_LUCIDE_ICONS[name] || '') + '</svg>';

  const mixin = {
      // 同步托盘显隐状态到 Rust 后端
      async applyWindowBehavior() {
        const showTray = this.settings.showTrayIcon !== false;
        try {
          await TauriApi.setWindowBehavior({ showTray });
        } catch (err) {
          console.warn('applyWindowBehavior failed', err);
        }
      },
      // 按 RGB 16 进制计算感知亮度（ITU-R BT.601），越接近 255 越亮。
      _bgLuminance(hex) {
        const m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex || '').trim());
        if (!m) return 255;
        const v = parseInt(m[1], 16);
        const r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
        return 0.299 * r + 0.587 * g + 0.114 * b;
      },
      // 自定义页面底色：编辑+预览区背景用 customBgColor，文字按亮度反色。
      // 实现：在 <html> 上设 --custom-bg/--custom-fg，styles.css 里这两变量优先覆盖编辑/预览区；
      // body 加 custom-bg-active 类作为开关标记。关闭时清除变量与类，恢复主题默认。
      applyCustomBg() {
        const root = document.documentElement;
        const body = document.body;
        if (!root || !body) return;
        if (this.settings.customBgEnabled) {
          const bg = this.settings.customBgColor || '#f8f7f4';
          const lum = this._bgLuminance(bg);
          const fg = lum >= 128 ? '#2c2c2e' : '#d1d2d6';
          root.style.setProperty('--custom-bg', bg);
          root.style.setProperty('--custom-fg', fg);
          body.classList.add('custom-bg-active');
        } else {
          root.style.removeProperty('--custom-bg');
          root.style.removeProperty('--custom-fg');
          body.classList.remove('custom-bg-active');
        }
      },
      async applyThemeMode() {
        const mode = this.settings.themeMode;
        if (mode === 'light') {
          this.isDark = false;
        } else if (mode === 'dark') {
          this.isDark = true;
        } else {
          this.isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        }
        this._applyThemeToDom();
        await this.rerenderMermaid();
      },
      // 把当前 isDark 落到 DOM / 编辑器 —— 主题生效的**唯一出口**。
      // 存在的理由：applyThemeMode（按设置算 isDark）与 toggleTheme（翻转 isDark）此前各抄
      // 一份同样的六步（data-theme / data-color-scheme / 原生 color-scheme / CM 主题 /
      // 主题图标 / 代码高亮 CSS），2026-10-25 加 color-scheme 时就出现过「只改一处会不一致」
      // 的风险（点在按钮上切主题与按设置应用走的是两条路径）。收成一处后新增属性只改这里。
      _applyThemeToDom() {
        const dark = this.isDark;
        document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
        document.documentElement.setAttribute('data-color-scheme', this.settings.colorScheme || 'default');
        this._syncNativeColorScheme();
        this.cm.setOption('theme', dark ? 'material-darker' : 'default');
        this.updateThemeIcon();
        const highlightTheme = document.getElementById('highlight-theme');
        if (highlightTheme) {
          highlightTheme.href = dark
            ? 'lib/highlight.js/github-dark.min.css'
            : 'lib/highlight.js/github.min.css';
        }
      },
      // 浏览器原生 UI 的用色系（滚动条 / 原生表单控件 / 文本 I 型指针）跟随**应用**主题。
      // index.html 的 <meta name="color-scheme" content="light dark"> 只是声明「两套都支持」，
      // 实际用哪套由 UA 按系统的 prefers-color-scheme 决定 —— 应用选亮色、系统却是暗色时，
      // 原生插入符/指针会按暗色渲染成浅色，在白色正文上几乎看不见（2026-10-25 用户反馈
      // 「亮色主题、实时预览模式下鼠标显示成白色，白底上看不到」）。显式写 color-scheme
      // 后 UA 一律按应用当前明暗选原生配色，不再与 OS 主题打架；反方向（暗色应用 + 亮色
      // 系统）同理，原生元素也不会再是亮色。
      _syncNativeColorScheme() {
        try {
          document.documentElement.style.colorScheme = this.isDark ? 'dark' : 'light';
        } catch (_) { /* 老内核不支持则保持 meta 默认行为 */ }
      },
      async rerenderMermaid() {
        if (typeof mermaid === 'undefined') return;
        // 主题切换：旧主题的 SVG 缓存失效，清空后让下次 updatePreview / 本函数按新主题重渲染
        this._mermaidCache.clear();
        // WYSIWYG 块最终 HTML 缓存同步失效（代码高亮类名/mermaid 占位随主题变化；
        // 指纹含 isDark 会在下次进入时兜底清，这里主动清让本次重渲即时生效）
        if (this._wysiwygFinalHtmlCache) this._wysiwygFinalHtmlCache.clear();
        const gen = ++this._mermaidGeneration;

        // 所见即所得：图表挂在 CM 的块遮罩 widget 里（**不在** #preview），旧实现只重建
        // #preview 的容器 → WYSIWYG 下切主题图表配色恒定不变（2026-10-24 用户反馈「切换
        // 暗色、明亮时，图表颜色没有变」）。
        // 注意两条路径都要跑：#preview 里那份（不可见的）副本同样得换成新主题，否则切回
        // 阅读模式会直接展示旧配色的 SVG——小文档切模式时 applyViewMode 不会 updatePreview。
        if (this.viewMode === 'wysiwyg') await this._rerenderWysiwygMermaid(gen);

        const containers = this.preview.querySelectorAll('.mermaid-container');
        if (containers.length === 0) return;
  
        // 保存代码并创建全新容器（避免复用旧容器的渲染状态）
        const containerData = [];
        containers.forEach(container => {
          const code = container.getAttribute('data-code') || container.textContent;
          const sourceLine = container.getAttribute('data-source-line');
          containerData.push({
            code,
            sourceLine,
            nextSibling: container.nextSibling,
            parent: container.parentNode,
          });
        });
  
        // 重建容器
        containerData.forEach((data, i) => {
          const newContainer = document.createElement('div');
          newContainer.className = 'mermaid-container';
          newContainer.id = 'mermaid-' + Date.now() + '-' + i;
          newContainer.setAttribute('data-code', data.code);
          if (data.sourceLine) newContainer.setAttribute('data-source-line', data.sourceLine);
          newContainer.textContent = data.code;
          if (data.nextSibling) {
            data.parent.insertBefore(newContainer, data.nextSibling);
          } else {
            data.parent.appendChild(newContainer);
          }
        });
  
        // 移除旧容器
        containers.forEach(c => c.remove());
  
        if (this._mermaidGeneration !== gen) return;
  
        try {
          mermaid.initialize({
            startOnLoad: false,
            theme: this.isDark ? 'dark' : 'default',
            // 与首次渲染（preview-post.js）和 WYSIWYG 重渲染（_rerenderWysiwygMermaid）统一用
            // 'strict'：原先这里单独写成 'loose'，等于「切一次主题就换一套渲染规则」——
            // 含 HTML 标签的图在切主题后外观会变（宽松模式才解析标签）。导出路径（export.js）
            // 保持 'loose' 是另一回事：导出要的是完整保真，不参与预览一致性。
            securityLevel: 'strict',
            fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-preview').trim() || '-apple-system, sans-serif',
          });
          // 主题切换重渲染全部图表。一次性 mermaid.run(全部节点) 是同步 CPU 密集任务
          // （layout 计算），图表多时阻塞主线程造成明显卡顿（含转圈动画被卡住）。
          // 分批渲染：每批【渲染前】先让出主线程一帧（保证转圈持续转动、不被阻塞），
          // 图表较多时再叠加预览区 loading 提示。
          const nodes = Array.from(this.preview.querySelectorAll('.mermaid-container'));
          const BATCH = 2;
          const showLoading = nodes.length > 6;
          if (showLoading) this._beginPaneLoad();
          try {
            for (let i = 0; i < nodes.length; i += BATCH) {
              if (this._mermaidGeneration !== gen) return; // 中途又切主题，放弃本次
              // 每批渲染前让出主线程一帧：mermaid.run 是同步 CPU 密集，若首批立即执行，
              // 转圈动画帧会被阻塞（表现为"点完停顿一下才开始转"）
              await new Promise((r) => requestAnimationFrame(r));
              const batch = nodes.slice(i, i + BATCH);
              try {
                await mermaid.run({ nodes: batch });
              } catch (e) {
                console.error('Mermaid re-render error:', e);
              }
            }
          } finally {
            if (showLoading) this._endPaneLoad();
          }
        } catch (e) {
          console.error('Mermaid re-render error:', e);
        }
      },
      // 所见即所得模式下的图表重渲染（主题切换专用）。
      // 遮罩内的 .mermaid-container 是 CM line widget 的一部分，不是 #preview 的子节点，
      // 因此不能走上面「重建 #preview 容器」的路径，只能就地重置后重跑：
      //   1) 去掉 mermaid 的 data-processed 标记（v11 run() 里 `getAttribute('data-processed')`
      //      为真就 continue 跳过该节点，不清标记等于什么都不做）；
      //   2) 清空旧主题 SVG，把源码文本写回容器（run() 以节点 innerHTML 实体解码后作为源码）；
      //   3) 按新主题 initialize + 分批 run（一次 run 全部是同步 CPU 密集任务，图表多时卡死转圈）；
      //   4) 渲染成功后回填 mermaidCache，让后续遮罩重建（打字/滚动）直接命中，不重复渲染；
      //   5) 结束补一次遮罩高度刷新（配色变化不改变尺寸，但主题字体度量可能微变）。
      // 返回 true = 已处理遮罩内图表；false = 当前没有可重渲染的图表（视口外/未挂遮罩）。
      // 无论返回值如何，调用方仍需继续处理 #preview 的副本（见 rerenderMermaid 注释）。
      async _rerenderWysiwygMermaid(gen) {
        const cm = this.cm;
        if (!cm || typeof cm.getWrapperElement !== 'function') return false;
        let containers = [];
        try {
          containers = Array.from(cm.getWrapperElement().querySelectorAll('.mermaid-container'));
        } catch (_) { return false; }

        // 光标所在块是「源码态」（未挂遮罩），其中没有容器；其余块图表都在。
        // 视口外（虚拟模式）未挂遮罩的块同样查不到容器——缓存已清空，等它们挂载时
        // 会由 processMermaid 按新主题渲染，无需在此处理。
        const prepared = [];
        for (const c of containers) {
          const code = c.getAttribute('data-code');
          if (!code) continue;
          c.removeAttribute('data-processed');
          c.innerHTML = '';
          c.textContent = code;
          prepared.push({ el: c, code });
        }
        if (prepared.length === 0) return false;

        const themeKey = this.isDark ? 'dark' : 'light';
        try {
          mermaid.initialize({
            startOnLoad: false,
            theme: this.isDark ? 'dark' : 'default',
            // 与首次渲染（PreviewPost.processMermaid）同一安全等级：重渲染不降级
            securityLevel: 'strict',
            fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-preview').trim() || '-apple-system, sans-serif',
          });
        } catch (e) {
          console.error('Mermaid re-render error:', e);
          return true;
        }

        const BATCH = 2;
        const showLoading = prepared.length > 6;
        if (showLoading) this._beginPaneLoad();
        try {
          for (let i = 0; i < prepared.length; i += BATCH) {
            if (this._mermaidGeneration !== gen) return true; // 中途又切主题，放弃本次
            // 每批渲染前让出主线程一帧：run 是同步 CPU 密集，若首批立即执行，
            // 转圈动画帧会被阻塞（表现为"点完停顿一下才开始转"）
            await new Promise((r) => requestAnimationFrame(r));
            const batch = prepared.slice(i, i + BATCH);
            try {
              await mermaid.run({ nodes: batch.map((x) => x.el) });
            } catch (e) {
              console.error('Mermaid re-render error:', e);
            }
            // 回填缓存（仅含 SVG 的成功结果；键格式与 processMermaid 完全一致）
            if (this._mermaidCache) {
              for (const { el, code } of batch) {
                if (el.isConnected && el.querySelector('svg')) {
                  this._mermaidCache.set(themeKey + '::' + code, el.innerHTML);
                }
              }
            }
          }
        } finally {
          if (showLoading) this._endPaneLoad();
          // 图表高度可能微变：重测行高并补偿滚动（内部含表格格编辑期间的延后处理）
          try { if (this._wysiwygRefreshAfterMaskChange) this._wysiwygRefreshAfterMaskChange(); } catch (_) {}
        }
        return true;
      },
      async toggleTheme() {
        // 复用启动 loading（logo + 进度条 + 文字）作全局遮罩。平滑策略：
        //  1) 先把遮罩背景/文字固定为【切换前】主题色（inline style）——切换瞬间 var(--bg-primary)
        //     跳变不会让遮罩"啪"地变色，且遮罩初始色与页面一致，出现时无缝；
        //  2) 双 rAF：第一帧绘制遮罩，第二帧才改主题（单 rAF 回调在绘制前执行会与遮罩同帧）；
        //  3) 完成后的隐藏用 opacity 淡出（合成器属性，不占主线程，mermaid 渲染期间也流畅，
        //     不用 background-color 渐变——那是主线程 repaint，会被渲染阻塞导致跳帧卡顿）。
        const overlay = document.getElementById('loading-overlay');
        const cs = getComputedStyle(document.documentElement);
        overlay.style.backgroundColor = cs.getPropertyValue('--bg-primary').trim() || '#f5f5f5';
        const textEl = document.getElementById('loading-text');
        if (textEl) textEl.style.color = cs.getPropertyValue('--text-secondary').trim();
        overlay.classList.remove('hidden');
        overlay.offsetHeight; // 强制重排，确保下一帧一定绘制遮罩
        const showTime = Date.now();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        try {
          // 「系统跟随」模式不需要先按旧 isDark 算一遍 themeMode：紧随其后的赋值会按**翻转后**
          // 的 isDark 无条件重写，两者结果恒等（旧实现是把同一个值写两遍、setValue 也调两次）。
          this.isDark = !this.isDark;
          this.settings.themeMode = this.isDark ? 'dark' : 'light';
          if (this._selects && this._selects.themeMode) this._selects.themeMode.setValue(this.settings.themeMode, true);
          this.saveSettings();
          this._applyThemeToDom();

          await this.rerenderMermaid();
        } finally {
          // 最小显示时长：图表少/切换很快时遮罩也不一闪而过，保证用户能看清 loading 界面
          const MIN_SHOW_MS = 300;
          const elapsed = Date.now() - showTime;
          if (elapsed < MIN_SHOW_MS) {
            await new Promise((r) => setTimeout(r, MIN_SHOW_MS - elapsed));
          }
          // 清除固定色 → opacity 淡出（0.3s，合成器流畅）→ 隐藏。淡出时页面已是新主题，
          // 旧色遮罩渐渐透明、新主题页面透出，自然交叉过渡
          overlay.style.backgroundColor = '';
          if (textEl) textEl.style.color = '';
          overlay.style.opacity = '0';
          await new Promise((r) => setTimeout(r, 320));
          overlay.style.opacity = '';
          overlay.classList.add('hidden');
        }
        this.setStatus(this.t('themeSwitched', { theme: this.isDark ? this.t('themeDark') : this.t('themeLight') }));
      },
      updateThemeIcon() {
        const svg = document.getElementById('theme-icon');
        const text = document.getElementById('theme-text');
        if (!svg) return;
        if (this.isDark) {
          svg.innerHTML = '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>';
          if (text) text.textContent = this.t('themeDark');
        } else {
          svg.innerHTML = '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>';
          if (text) text.textContent = this.t('themeLight');
        }
      },
      loadTheme() {
        this.applyThemeMode();
        
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
          if (this.settings.themeMode === 'system') {
            this.applyThemeMode();
          }
        });
      },
      // 视图模式跟随当前标签页类型，与「打开文件」逻辑完全一致：
      // 图片 → 预览（单栏）；非 Markdown 明文 → 编辑（无预览栏）；
      // 有路径的 Markdown → 会话记忆（_sessionMdViewMode）优先，其次设置中的默认视图；
      // 未命名（无路径）Markdown → 编辑（当新建文档）。
      // 类型以文件后缀为准（window.FileTypes.classifyFile），避免 tab.kind 因会话恢复等残留旧值。
      // 覆盖「打开文件 / 切换标签 / 当前标签」所有情况。
      syncViewModeToTab() {
        const tab = this.activeTab;
        // 切标签：取消在飞的所见即所得预渲染（它面向旧标签，不能在新标签上切视图，
        // 按钮「渲染中」也要还原）
        if (this._wysiwygPreRendering) this._cancelWysiwygPreRender();
        // 未命名（无路径）不按类型切换，保留当前视图：newFile 已显式 setViewMode('edit')，
        // 初始化则继承 settings.defaultView。与改动前行为一致。
        if (!tab || !tab.filePath) return;
        let kind = window.FileTypes.classifyFile(tab.filePath);
        let target = 'preview';
        if (kind === 'image') target = 'preview';
        else if (kind === 'text' || kind === 'mermaid') target = 'edit';
        else target = this._sessionMdViewMode || this.settings.defaultView || 'preview'; // md：会话记忆优先，其次默认视图
        if (target === 'wysiwyg') {
          // 所见即所得 + 新文档：旧块表/遮罩全部过期，必须走后台预渲染管线（带 loading 层，
          // 完成后携缓存块表消费遮罩）。不能靠 applyViewMode 的 50ms 计时器前台同步预渲染
          // （露数秒源码），更不能什么都不做——「模式本来就是 wysiwyg」时下方常规分支不成立，
          // 新标签的遮罩永不重建，整篇停在源码态（2026-10-11 用户反馈 #3）。
          this._lastViewKind = kind;
          const started = this.beginWysiwygPreRender && this.beginWysiwygPreRender();
          if (!started) {
            // 空文档 / 超 1 万行无法预渲染：回退同步 50ms 计时器（虚拟模式只渲视口，轻量）
            this.viewMode = 'wysiwyg';
            this.applyViewMode();
          }
          return;
        }
        // 视图布局由「模式 + 类型」共同决定：即使模式没变（如 md 编辑 → 文本编辑），
        // 类型变了也需重新 applyViewMode（重新决定 preview-collapsed 等），否则预览栏不会收起。
        if (target !== this.viewMode || this._lastViewKind !== kind) {
          this.viewMode = target;
          this._lastViewKind = kind;
          this.applyViewMode();
        } else {
          this._lastViewKind = kind;
        }
      },
      setViewMode(mode) {
        // 图片只支持预览模式、非 Markdown 明文只支持编辑模式：拦截切换到不支持的视图
        // 类型以文件后缀为准（window.FileTypes.classifyFile），避免 tab.kind 因会话恢复等残留旧值
        const _tab = this.activeTab;
        let _kind = _tab ? _tab.kind : 'markdown';
        if (_tab && _tab.filePath && window.FileTypes && window.FileTypes.classifyFile) {
          _kind = window.FileTypes.classifyFile(_tab.filePath);
        }
        if (_kind === 'image' && mode !== 'preview') { this.showToast(this.t('editUnsupported'), 'warning'); return; }
        if (_kind === 'text' && mode !== 'edit') { this.showToast(this.t('previewUnsupported'), 'warning'); return; }
        // 所见即所得仅对 Markdown 开放（图片无编辑面、明文无渲染面，均无意义）
        if (_kind !== 'markdown' && mode === 'wysiwyg') { this.showToast(this.t('previewUnsupported'), 'warning'); return; }
        if (this.viewMode === mode) return;

        // 所见即所得全量预渲染：行数 ≤ 上限时先在后台预渲染（模式按钮显示「渲染中」），
        // 完成后再切视图——全程不露源码中间态（2026-10-09 用户需求，Q9a）
        if (mode === 'wysiwyg') {
          if (this._wysiwygPreRendering) return; // 预渲染在飞，忽略重复点击
          if (this.beginWysiwygPreRender && this.beginWysiwygPreRender()) return;
        } else if (this._wysiwygPreRendering) {
          this._cancelWysiwygPreRender(); // 用户抢先切到别的模式：取消预渲染
        }

        if (mode === 'preview') {
          document.getElementById('find-panel').classList.add('hidden');
        } else {
          document.getElementById('preview-find-panel').classList.add('hidden');
          this.clearPreviewHighlight();
        }
  
        // 切换前保存滚动位置 + 行锚点。
        // 关键：像素位置（scrollPos / previewScrollTop）与宽度绑定——纯预览 100% 宽与分屏 50% 宽
        // 下同一像素对应不同段落。切换会让预览重排，跨宽度用旧像素定位必然错位。
        // 因此额外算出「视口顶部对应的源码行号」作为宽度无关的锚点，切换后按该行在新宽度下定位。
        this._pendingSwitchAnchorLine = null;
        const swTab = this.activeTab;
        if (swTab) {
          // 预览在分屏/纯预览两种模式都可见，始终记录其像素位置（锚点失效时回退用）
          if (this.preview) swTab.previewScrollTop = this.preview.scrollTop;
          if (this.cm && this.viewMode === 'edit') {
            // 离开编辑（分屏）：编辑器可见，存像素 + 视口顶部源码行
            const si = this.cm.getScrollInfo();
            swTab.scrollPos = { top: si.top, left: si.left };
            try { this._pendingSwitchAnchorLine = this.cm.lineAtHeight(si.top, 'local') + 1; } catch (_) {}
          } else if (this.preview && this.viewMode === 'preview') {
            // 离开纯预览（100% 宽）：预览可见，存视口顶部源码行
            this._pendingSwitchAnchorLine = this._lineAtPreviewTop(this.preview.scrollTop);
          }
        }
  
        this.viewMode = mode;
        // 会话级 md 模式记忆：仅当当前 tab 有 filePath 且为 markdown 时记录，
        // 无路径的新建文档（kind 兜底 markdown）不记录；图片/txt 不触碰记忆，
        // 这样「其他格式按特殊展示 → 再切回 md」仍沿用之前的 md 记忆。
        if (_tab && _tab.filePath && _kind === 'markdown') {
          this._sessionMdViewMode = mode;
          // 跨重启记忆：上次关闭软件时的视图（仅 md 手动切换落盘）。
          // 重启时 app.js 用 viewModeLast 初始化 viewMode 与会话记忆。
          if (this.settings) {
            this.settings.viewModeLast = mode;
            this.saveSettings();
          }
        }
        this.applyViewMode();
      },
      // Ctrl+\ 三模式循环：阅读 → 源码 → 所见即所得 → 阅读。
      // 图片只支持阅读、非 md 明文只支持源码、非 md 不支持所见即所得：
      // 由 setViewMode 的 _kind 守卫逐个弹提示拦截，此处只负责给出下一个候选模式。
      toggleViewMode() {
        const order = this.activeTab && this.activeTab.kind === 'mermaid'
          ? ['preview', 'edit'] : ['preview', 'edit', 'wysiwyg'];
        const cur = order.indexOf(this.viewMode);
        const next = order[(cur + 1) % order.length];
        this.setViewMode(next);
      },
      applyViewMode() {
        this.refreshDocumentActions?.();
        const container = document.querySelector('.editor-container');
        // 模式切换后空行提示的行号可能失效（块折叠/展开会改行结构），重置由光标事件重建
        this.resetEmptyLineHint();
        // 所见即所得：先清旧遮罩，模式/布局稳定后再重建（applyViewMode 末尾有 50ms 定时器）
        this.clearWysiwygMasks();
        // 离开所见即所得且预渲染 loading 层仍持有（用户在 50ms 窗口内快切到别的模式，
        // 下方计时器会被清除、renderWysiwygMasks 永不执行）：在此收尾，覆盖层不残留
        if (this.viewMode !== 'wysiwyg' && this._wysiwygReleasePreRenderLoad) this._wysiwygReleasePreRenderLoad();
        const editorPane = document.getElementById('editor-pane');
        const previewPane = document.getElementById('preview-pane');
        const btnPreview = document.getElementById('btn-view-preview');
        const btnEdit = document.getElementById('btn-view-edit');
        const btnWysiwyg = document.getElementById('btn-view-wysiwyg');

        editorPane.style.flex = '';
        editorPane.style.width = '';
        previewPane.style.flex = '';
        previewPane.style.width = '';

        container.classList.remove('preview-mode', 'editor-collapsed', 'preview-collapsed', 'text-only', 'wysiwyg-mode');
        if (this.viewMode === 'preview') {
          container.classList.add('preview-mode');
        } else if (this.viewMode === 'wysiwyg') {
          container.classList.add('wysiwyg-mode');
        }

        // 源码模式折叠槽：只在 edit 模式挂；离开时先展开所有折叠再卸槽，
        // 防止折叠标记改变行高导致 WYSIWYG 遮罩 / 滚动同步错位。
        this._syncCodeFolding();

        // 源码模式（进入/切回）预览默认折叠（previewCollapsedByDefault，仅对 markdown 生效）：
        // 必须在 applyPreviewPaneWidth 之前加类，让单栏守卫跳过内联 flex/width（官方 toggleCollapse
        // 同款时序），CSS 接管布局；kind 计算紧邻此处，供本分支与下方 text-only 分支共用
        let activeTabKind = this.activeTab ? this.activeTab.kind : 'markdown';
        if (this.activeTab && this.activeTab.filePath && window.FileTypes && window.FileTypes.classifyFile) {
          activeTabKind = window.FileTypes.classifyFile(this.activeTab.filePath);
        }
        // 非 Markdown 明文：编辑器占满整行，无预览栏、无分屏控制钮，只支持编辑。
        // 必须在 applyPreviewPaneWidth 之前挂类：守卫见到 text-only 才跳过内联 flex/width，
        // 否则会写入 65:35 分屏比例，内联样式压过 CSS 的 flex:1，右侧留下大片空白。
        if (activeTabKind === 'text') {
          container.classList.add('text-only');
        }
        if (this.viewMode !== 'preview' && this.viewMode !== 'wysiwyg'
            && activeTabKind === 'markdown' && this.settings.previewCollapsedByDefault) {
          container.classList.add('preview-collapsed');
        }

        // 重新应用分屏比例/方向（合并自 PR #36 的横向宽度 + 上下分屏扩展）：
        // applyViewMode 上方清空了 editor/preview 内联 flex，此处按当前模式与 settings 还原，
        // 保证视图切换（含方向、拖拽比例）不丢失。单栏/折叠态由 applyPreviewPaneWidth 内部守卫跳过。
        this.applyPreviewPaneWidth();

        btnPreview.classList.toggle('active', this.viewMode === 'preview');
        btnEdit.classList.toggle('active', this.viewMode === 'edit');
        if (btnWysiwyg) btnWysiwyg.classList.toggle('active', this.viewMode === 'wysiwyg');

        // 主入口按钮文字跟随当前模式（2026-12-22 用户反馈：收起时看不出在哪个模式）。
        // 所有切换路径（手动切换/切标签按类型强制/图片明文守卫/语言切换）最终都走
        // applyViewMode，此处单一收口；HTML 初始「切换视图」仅作 JS 未就绪兜底。
        const modeBtn = document.getElementById('btn-view-mode');
        if (modeBtn) {
          const label = modeBtn.querySelector('.mode-label');
          const modeText = this.viewMode === 'preview' ? this.t('viewModeRead')
            : this.viewMode === 'edit' ? this.t('viewModeSource')
            : this.t('viewModeWysiwyg');
          if (label) label.textContent = modeText;
          const tip = this.t('viewModeCurrentTip', { mode: modeText });
          modeBtn.title = tip;
          modeBtn.setAttribute('aria-label', tip);
        }
  
        // 图片只支持阅读、非 md 明文只支持源码：三个模式按钮都保留可见；
        // 切到不支持的模式时由 setViewMode 的 _kind 守卫弹提示拦截，不隐藏按钮。
        btnPreview.style.display = '';
        btnEdit.style.display = '';
        if (btnWysiwyg) btnWysiwyg.style.display = '';
  
        // text-only 已在 applyPreviewPaneWidth 之前挂好（见上方 kind 计算处），此处不再重复

        // 分屏折叠钮（拖拽条内 #btn-fold-editor / #btn-fold-preview）：
        // 可见性/停靠由容器状态类驱动 CSS，这里只按「方向 × 折叠态」同步图标与文案。
        // 仅 Markdown 编辑/实预模式有分屏钮；阅读模式与明文/图片由 CSS 守卫隐藏。
        if (activeTabKind === 'markdown' || this.viewMode === 'edit') {
          this._syncFoldButtons();
        }
        // 图片：预览显示图片，但同样不需要侧边收缩/展开按钮（图片不可编辑），保持隐藏
  
        // 存句柄：大纲跳转等用户操作可在本定时器到期前 clearTimeout 取消，
        // 避免「视图模式恢复滚动」在跳转之后晚到、把编辑器/预览又拉回旧位置。
        clearTimeout(this._viewModeRestoreTimer);
        this._viewModeRestoreTimer = setTimeout(() => {
          this.cm.refresh();
          this.updateSideButtons();
          // 所见即所得：cm.refresh() 后行高与坐标已稳定，此时重建块遮罩，
          // 否则 addLineWidget 依据的 charCoords 是切换中的中间值，会算错覆盖位置。
          if (this.viewMode === 'wysiwyg') this.renderWysiwygMasks();
          // 切换视图模式后，若虚拟滚动状态与新模式不一致则按新模式重建预览
          if (this.previewWindow && this._previewVirtual !== (this.viewMode === 'preview')) {
            this.updatePreview();
          }
          // 恢复滚动位置：用切换前算出的「源码行锚点」在新宽度下定位目标面板。
          // 行锚点与宽度无关，能正确跨越分屏(50%)↔纯预览(100%)的重排；像素值只在锚点失效时回退。
          const rTab = this.activeTab;
          if (rTab) {
            const anchor = this._pendingSwitchAnchorLine;
            this._pendingSwitchAnchorLine = null;
            if (this.viewMode === 'preview') {
              // 进入纯预览（100% 宽）：预览已重排，用锚点行在新布局下的预览位置定位
              let restored = false;
              if (anchor != null) {
                this._computedPosition();
                const list = this._previewElementList;
                if (list && anchor - 1 < list.length) {
                  const pMax = Math.max(this.preview.scrollHeight - this.preview.clientHeight, 0);
                  this.preview.scrollTop = Math.min(Math.max(0, list[anchor - 1] || 0), pMax);
                  restored = true;
                }
              }
              if (!restored) {
                const pMax = Math.max(this.preview.scrollHeight - this.preview.clientHeight, 0);
                this.preview.scrollTop = Math.min(rTab.previewScrollTop || 0, pMax);
              }
              // 进入预览后立即按预览位置校准大纲高亮（不依赖 scroll 事件触发）
              this.updateOutlineFromPreview();
            } else {
              // 切回编辑（分屏）：编辑器已 refresh，用锚点行在编辑器里的像素位置定位
              let restored = false;
              if (anchor != null && this.cm) {
                try {
                  const targetTop = this.cm.heightAtLine(Math.max(0, anchor - 1), 'local');
                  if (typeof targetTop === 'number') { this.cm.scrollTo(0, targetTop); restored = true; }
                } catch (_) {}
              }
              if (!restored) {
                const sp = rTab.scrollPos || { top: 0, left: 0 };
                this.cm.scrollTo(sp.left || 0, sp.top || 0);
              }
            }
          }
          requestAnimationFrame(() => this._resumeScroll());
          this._viewModeRestoreTimer = null;
        }, 50);
      },
      // 分屏控制钮（拖拽条内 #btn-fold-editor / #btn-split-orientation / #btn-fold-preview）状态机：
      // 按「分屏方向 × 折叠态」同步 Lucide 图标（chevron-*、columns-2/rows-2）与 title。
      // 可见性（显隐/停靠）由 CSS 按容器状态类接管，这里只负责图标/文案/side-active。
      _syncFoldButtons() {
        const container = document.querySelector('.editor-container');
        const btnFoldEditor = document.getElementById('btn-fold-editor');
        const btnFoldPreview = document.getElementById('btn-fold-preview');
        const btnOrientation = document.getElementById('btn-split-orientation');
        if (!container || !btnFoldEditor || !btnFoldPreview) return;
        const splitRow = document.querySelector('.editor-row');
        const vertical = !!(splitRow && splitRow.classList.contains('split-vertical'));
        const editorCollapsed = container.classList.contains('editor-collapsed');
        const previewCollapsed = container.classList.contains('preview-collapsed');
        const titleEditor = editorCollapsed ? this.t('restoreEditor') : this.t('collapseEditor');
        const titlePreview = previewCollapsed ? this.t('restorePreview') : this.t('collapsePreview');
        this._setSplitBtnIcon(btnFoldEditor, editorCollapsed ? (vertical ? 'chevron-down' : 'chevron-right') : (vertical ? 'chevron-up' : 'chevron-left'));
        this._setSplitBtnIcon(btnFoldPreview, previewCollapsed ? (vertical ? 'chevron-up' : 'chevron-left') : (vertical ? 'chevron-down' : 'chevron-right'));
        if (btnOrientation) this._setSplitBtnIcon(btnOrientation, vertical ? 'rows-2' : 'columns-2');
        btnFoldEditor.title = titleEditor;
        btnFoldEditor.setAttribute('aria-label', titleEditor);
        btnFoldPreview.title = titlePreview;
        btnFoldPreview.setAttribute('aria-label', titlePreview);
        btnFoldEditor.classList.toggle('side-active', editorCollapsed);
        btnFoldPreview.classList.toggle('side-active', previewCollapsed);
      },
      // 按名渲染 Lucide 图标；dataset 去重，避免 resize 等高频路径反复 innerHTML 重排
      _setSplitBtnIcon(btn, name) {
        if (btn.dataset.icon === name) return;
        btn.dataset.icon = name;
        btn.innerHTML = splitLucideSvg(name);
      },
      toggleCollapse(pane) {
        const container = document.querySelector('.editor-container');
        if (this.viewMode === 'preview') {
          this.setStatus(this.t('collapseHint'));
          return;
        }

        // issue #105：折叠改变可见宽度 → lineWrapping 重排 → 同一 scrollTop 像素
        // 落到不同源码行，旧代码回写点击瞬间的原始像素，导致收起/展开各自固定错位。
        // 折叠前采集宽度无关的阅读锚点（视口顶源码行 + 行内偏移 + 预览 data-source-line），
        // 终态按锚点还原。与 toggleSplitOrientation / reloadFile 同口径。
        const anchor = typeof this._captureReadingAnchor === 'function'
          ? this._captureReadingAnchor() : null;

        this._canScroll.editor = false;
        this._canScroll.preview = false;
  
        const editorPane = document.getElementById('editor-pane');
        const previewPane = document.getElementById('preview-pane');
        const previewScrollTop = this.preview.scrollTop;
  
        editorPane.style.flex = '';
        editorPane.style.width = '';
        editorPane.style.height = '';
        previewPane.style.flex = '';
        previewPane.style.width = '';
        previewPane.style.height = '';
  
        if (pane === 'editor') {
          container.classList.toggle('editor-collapsed');
        } else {
          container.classList.toggle('preview-collapsed');
        }
        // 图标/title/激活态统一由状态机按「方向 × 折叠态」同步（方向类在 splitRow 上）
        this._syncFoldButtons();
  
        // 快速连点防重：seq 作废陈旧轮次（旧轮的 280ms 兜底不能覆盖新一论的锚点恢复）
        const seq = (this._collapseRestoreSeq = (this._collapseRestoreSeq || 0) + 1);
        clearTimeout(this._collapseRestoreTimer);
        let restored = false;
        const doRefresh = () => {
          if (restored || seq !== this._collapseRestoreSeq) return;
          restored = true;
          // 展开时内联 flex/宽高已被清空，按 settings 比例重算（纵向像素高度必须重给，否则双栏塌 0）；
          // 折叠态下该函数内部守卫直接返回，无副作用
          this.applyPreviewPaneWidth();
          this.cm.refresh();
          // #105：按锚点还原替代原像素回写。_applyReadingAnchor 内含 canScroll 双锁、
          // 120ms×N 轮收敛（应对过渡期中间宽度/遮罩重排）和 rAF 恢复滚动同步；
          // _restorePreviewAnchor 同步预览侧 data-source-line。折叠态预览宽度 0，
          // 锚点元素的补偿在展开后仍按同一源码行定位，不会落到旧像素。
          if (anchor) {
            this._applyReadingAnchor(anchor);
          } else {
            this.preview.scrollTop = previewScrollTop;
            requestAnimationFrame(() => { this._resumeScroll(); });
          }
          this.updateSideButtons();
        };
        const targetPane = pane === 'editor' ? editorPane : previewPane;
        targetPane.addEventListener('transitionend', (e) => {
          if (e.propertyName === 'flex') doRefresh();
        }, { once: true });
        this._collapseRestoreTimer = setTimeout(doRefresh, 280);
      },
      async openUserGuide() {
        const lang = (this.settings && this.settings.language) || 'zh';
        const fileName = lang === 'en' ? 'guide.en.md' : (lang === 'es' ? 'guide.es.md' : 'guide.md');
        const tabName = lang === 'en' ? 'User Guide.md' : (lang === 'es' ? 'Guía de uso.md' : '使用说明.md');
        const existingIndex = this.tabs.findIndex(t => t.name === tabName);
        if (existingIndex !== -1) {
          await this.switchTab(existingIndex);
          return;
        }
        let content = null;
        // 优先用 fetch 读取打包后的前端资源（开发/多数运行环境）
        // guide.md 位于 src/ 目录，webview 前端路径 frontendDist: ../src 可访问
        try {
          const resp = await fetch(fileName);
          if (resp.ok) {
            const text = await resp.text();
            // 防止静态服务把未知路径回退成 index.html：内容是 HTML 则视为读取失败，走兜底
            const looksLikeHtml = text.trim().startsWith('<!DOCTYPE') || text.trim().startsWith('<html');
            if (!looksLikeHtml) content = text;
          }
        } catch (_) { /* 落到下面的兜底读取 */ }
        // 兜底：通过 Rust 从应用资源目录读取（部分打包/WebView 环境下 fetch 受限）
        if (content === null) {
          try {
            const baseDir = (await TauriApi.resourceDir()) || '';
            const p = baseDir ? (baseDir.replace(/[/\\]$/, '') + '/' + fileName) : fileName;
            content = await TauriApi.readFile({ path: p });
          } catch (e) {
            this.reportError('guide', { error: e });
            return;
          }
          // read_file 也可能返回 HTML（某些资源目录解析不符预期），同样排除
          if (content && (content.trim().startsWith('<!DOCTYPE') || content.trim().startsWith('<html'))) {
            content = null;
          }
        }
        if (content === null) {
          this.reportError('guide');
          return;
        }
        await this.addTab(tabName, content, null);
        this.activeTab.savedContent = content;
        this.activeTab.isGuide = true;
        this.updateTabDisplay();
        this.setStatus(this.t('openedGuide'));
      },
      async _openBundledFile(href, content, filePath = null) {
        const name = filePath ? filePath.split(/[/\\]/).pop() : href.split(/[/\\]/).pop();
        // 去重：有真实路径按路径，无路径（打包资源，如从「使用说明」打开的 demo.md）按名称，
        // 避免同一资源重复打开多个标签页
        const existingIndex = filePath
          ? this.tabs.findIndex(t => t.filePath === filePath)
          : this.tabs.findIndex(t => t.name === name);
        if (existingIndex !== -1) {
          this.switchTab(existingIndex);
          return;
        }
        this.addTab(name, content, filePath);
        this.activeTab.savedContent = content;
        // 标记为打包资源 tab：processImages 仅对这类 tab 启用 read_bundled_image_as_base64
        // 回退（dev 模式 filePath 目录可能读不到图片），普通本地文档不回退，避免误加载打包资源。
        this.activeTab.isBundled = true;
        this.updateTabDisplay();
      },
      // 还原被渲染器编码的链接 URL（%5C→\、%2F→/ 等），得到可读取的真实文件路径。
      // 兼容 Windows 盘符路径（D:\ 或 D:/）与 macOS/Linux 绝对路径（/...），
      // 相对路径原样返回，交由 resolveDocPath 处理。
      normalizeLinkHref(href) {
        let p = href;
        try { p = decodeURIComponent(href); } catch (_) { p = href; }
        return p;
      },
  };

  const api = { mixin };
  window.TMTheme = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
