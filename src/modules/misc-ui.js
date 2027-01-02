// 灯箱、外链、拖放与插入对话框
// 从 src/app.js 拆分而来：方法体原样搬运，经 mixin 挂到 MarkdownEditor.prototype，
// 因此方法内的 this 仍指向编辑器实例，模块之间可继续用 this.xxx() 互调。
(function () {
  'use strict';
  const { Tab, dialogOpen } = TMConst;

  const mixin = {
      initScrollTopBtn() {
        const scrollTopBtn = document.getElementById('scroll-top-btn');
        this.preview.addEventListener('scroll', () => {
          if (this.preview.scrollTop > 200) {
            scrollTopBtn.classList.remove('hidden');
          } else {
            scrollTopBtn.classList.add('hidden');
          }
        });
        scrollTopBtn.addEventListener('click', () => {
          this.preview.scrollTo({ top: 0, behavior: 'auto' });
        });
      },
      initExternalLinks() {
        this.preview.addEventListener('click', async (e) => {
          const img = e.target.closest('img');
          if (img && img.src) {
            e.preventDefault();
            e.stopPropagation();
            this.showImageLightbox(img.src);
            return;
          }
  
          const mermaidContainer = e.target.closest('.mermaid-container');
          if (mermaidContainer) {
            e.preventDefault();
            e.stopPropagation();
            // 锚点必须是容器而非 svg：closest('.mermaid-container svg') 只匹配「自身是 svg 且
            // 祖先有 container」的节点——点击 svg 内部（rect/text 等）能向上命中 svg，但点击
            // 容器内边距（两侧灰色区，target 是 div 本身）匹配不到，lightbox 打不开。
            // 改为容器锚点 + 内部取 svg：中央与空白区点击都能打开图表查看器。
            const svg = mermaidContainer.querySelector('svg');
            if (svg) this.showLightbox(svg, 'svg');
            return;
          }
  
          // 任务列表 checkbox：点击切换 [ ] <-> [x] 并回写源码
          const checkbox = e.target.closest('input[type="checkbox"]');
          if (checkbox) {
            // 注意：这里【不】调用 e.preventDefault()。一旦拦截默认行为，原生复选框不会
            // 切换，需手动设置 checkbox.checked —— 但 appearance:none 的自定义勾选框在
            // 真实 WebView 里手动改 checked 不一定重绘 :checked 样式，且我们用
            // _suppressNextPreviewRerender 抑制了整篇重渲染，结果就是「点了没反应」。
            // 正确做法：放行原生默认切换（浏览器自己画勾选态，必然有响应），处理器只
            // 按源码反推目标态写回 [ ]/[x]，不再手动动 checkbox.checked。
            e.stopPropagation();
            this.handleTaskCheckboxToggle(checkbox);
            return;
          }
  
          const link = e.target.closest('a');
          if (!link) return;

          e.preventDefault();
          e.stopPropagation();

          this.handlePreviewLinkClick(link);
        }, true);

        // 2026-11-28 全局外链兜底：更新说明弹窗（#update-notes-body）等非预览区域的
        // markdown 链接之前无人拦截，Tauri WebView 默认同窗口导航 → 整个软件跳成网页。
        // 捕获阶段先于业务 handler 拿到事件；排除 #preview（上面已专门处理，防双开）
        // 与 wysiwyg 遮罩（其 mousedown 已调 handlePreviewLinkClick，防双开）。
        // 只接管「会令 WebView 导航成网页」的链接：http(s)/mailto/tel + 相对链接（绝对化后
        // 交系统浏览器）；# 锚点、带 download 的程序化链接（export.js 的 blob: 下载）、
        // 其他非导航协议（blob:/data:/javascript: …）一律放行——否则 preventDefault 会
        // 掐掉浏览器原生下载，且架构上任何新增的功能性 <a href> 都会被误拦。
        document.addEventListener('click', (e) => {
          const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
          if (!a) return;
          if (this.preview && this.preview.contains(a)) return;
          if (a.closest('.wysiwyg-block-mask')) return;
          if (a.hasAttribute('download')) return; // 程序化下载链接：preventDefault 会取消下载
          const href = a.getAttribute('href') || '';
          if (!href || href.startsWith('#')) return;
          // 白名单协议；无 scheme 的相对路径按相对链接接管（协议相对 //host/path 亦归此类）。
          if (!/^(https?:|mailto:|tel:)/i.test(href) && /^[a-z][a-z0-9+.-]*:/i.test(href)) return;
          let abs = href;
          try { abs = new URL(href, location.href).href; } catch (_) { /* 保留原值 */ }
          e.preventDefault();
          e.stopPropagation();
          this.openExternal(abs);
        }, true);
      },
      // 预览链接统一分派（阅读模式与所见即所得遮罩共用）：
      //   #锚点 → 滚动到目标并闪显；http(s) → 系统浏览器；.md → 打开标签页；mailto/tel → location。
      // 所见即所得下 #锚点 改滚编辑器（目标标题在遮罩节点里，按块偏移还原绝对行号）。
      async handlePreviewLinkClick(link) {
          const href = link.getAttribute('href');
          if (!href) return;

          if (href.startsWith('#')) {
            // href 经 rehype-stringify 后非 ASCII 会被 URL 编码（如 #数学公式 → #%E6%95%B0...），
            // 需 decode 才能匹配 heading 的字面 id（id="数学公式"）。
            const id = decodeURIComponent(href.substring(1));
            if (this.viewMode === 'wysiwyg') {
              this._wysiwygScrollToAnchor(id);
              return;
            }
            let target = null;
            try { target = this.preview.querySelector(`#${CSS.escape(id)}`); } catch (_) {}
            if (target) {
              this._scrollPreviewAnchorToCenter(target);
              return;
            }
            // 大文档滑动窗口未挂载目标标题时，按源码行重定位预览窗口（与侧栏大纲回退一致）
            if (this.previewWindow) {
              const line = this._findHeadingLine(id);
              if (line != null) await this._revealPreviewAnchorInWindow(id, line);
            }
            return;
          }
  
          // 外部 http(s) 链接：即便以 .md 结尾也是 gitee/github 等网页，
          // 一律用系统浏览器打开；不要在 app 内 fetch 渲染（webview 跨域 fetch 必失败且无意义）。
          if (href.startsWith('http://') || href.startsWith('https://')) {
            this.openExternal(href);
            return;
          }
  
          // 先解码再判断：中文文件名会被渲染成百分号编码，# 有时也会变成 %23。
          // 解码后必须把 #锚点 从文件名里切开，否则会去打开「中文.md#模块」。
          const decodedHref = this.normalizeLinkHref(href);
          const docLink = splitDocHref(decodedHref);
          const fileHref = docLink.path;
          const fragment = docLink.fragment;
          if (isMarkdownLink(decodedHref)) {
            try {
              const revealFragment = async () => {
                if (fragment) await this._revealDocFragment(fragment);
              };
              if (href.startsWith('http://') || href.startsWith('https://')) {
                const resp = await fetch(href);
                if (resp.ok) {
                  const content = await resp.text();
                  const name = href.split('/').pop();
                  this.addTab(name, content, null);
                  this.activeTab.savedContent = content;
                  this.updateTabDisplay();
                  return;
                }
              } else if (TauriApi.isAvailable()) {
                // 本地相对链接：相对当前文档所在目录解析成绝对路径，
                // 直接读取文件（不要 fetch webview 源，否则会被 SPA 回退返回 index.html）。
                const tab = this.activeTab;
                if (tab && tab.filePath) {
                  // 简单文件名链接：可能是 bundled 资源（demo.md / guide.md 等，dev 项目根 /
                  // prod 资源目录）。先 read_bundled_file 探针——命中走 _openBundledFile
                  // （isBundled=true，否则 processImages 不启用 read_bundled_image_as_base64
                  // 回退，demo.md 内相对图片会显示失败框）；未命中（用户自己的笔记）再走下方
                  // 本地路径，行为不变。探针只用文件名，不含 #锚点。
                  if (!/[\/\\]/.test(fileHref)) {
                    try {
                      const probe = await TauriApi.readBundledFile({ filename: fileHref });
                      const probeContent = probe && typeof probe === 'object' ? probe.content : probe;
                      if (probeContent && !probeContent.trim().startsWith('<!DOCTYPE') && !probeContent.trim().startsWith('<html')) {
                        const probePath = probe && typeof probe === 'object' ? probe.path : fileHref;
                        await this._openBundledFile(fileHref, probeContent, probePath);
                        await revealFragment();
                        return;
                      }
                    } catch (_) { /* 非 bundled 资源，走下方本地路径 */ }
                  }
                  const targetPath = resolveDocPath(tab.filePath, fileHref);
                  const existingIndex = this.tabs.findIndex(t => t.filePath === targetPath);
                  if (existingIndex !== -1) {
                    await this.switchTab(existingIndex);
                    await revealFragment();
                    return;
                  }
                  const content = await this.readFileNormalized(targetPath);
                  const name = targetPath.split(/[/\\]/).pop();
                  await this.addTab(name, content, targetPath);
                  this.activeTab.savedContent = content;
                  this.updateTabDisplay();
                  await revealFragment();
                  return;
                }
                // 无活动文件（如「使用说明」等打包资源 Tab）：
                // 1) 绝对路径链接（D:\... / D:/... / /...）直接用 Rust read_file 读取，不要走 fetch/URL；
                // 2) 相对打包资源（如 demo.md）走专用命令 read_bundled_file，dev/prod 都能找到。
                if (/^[a-zA-Z]:[\\/]/.test(fileHref) || fileHref.startsWith('/')) {
                  try {
                    const content = await this.readFileNormalized(fileHref);
                    if (content && !content.trim().startsWith('<!DOCTYPE') && !content.trim().startsWith('<html')) {
                      await this._openBundledFile(fileHref, content, fileHref);
                      await revealFragment();
                      return;
                    }
                  } catch (err) {
                    console.error('Failed to open absolute markdown link:', href, err);
                    this.reportError('openLink', { params: { href }, error: err });
                    return;
                  }
                }
                // 相对打包资源（demo.md / screenshots/* 等）：read_bundled_file 在 dev 模式
                // 回退到项目根读取，prod 模式从资源目录读取，统一入口。
                try {
                  const result = await TauriApi.readBundledFile({ filename: fileHref });
                  // 返回 { content, path }：path 是实际读取到的本地路径，
                  // dev 模式 = 项目根（D:/project/tizu-mark/demo.md），
                  // 生产 = 资源目录（C:/Program Files/.../resources/demo.md）。
                  // 用它设 tab.filePath，让 demo.md 内的相对图片能按真实目录解析。
                  const content = result && typeof result === 'object' ? result.content : result;
                  const realPath = result && typeof result === 'object' ? result.path : fileHref;
                  if (content && !content.trim().startsWith('<!DOCTYPE') && !content.trim().startsWith('<html')) {
                    await this._openBundledFile(fileHref, content, realPath);
                    await revealFragment();
                    return;
                  }
                } catch (err) {
                  console.error('Failed to open bundled markdown link:', href, err);
                  this.reportError('openLink', { params: { href }, error: err });
                }
              } else {
                const resp = await fetch(fileHref);
                if (resp.ok) {
                  const content = await resp.text();
                  const name = fileHref.split(/[/\\]/).pop();
                  this.addTab(name, content, null);
                  this.activeTab.savedContent = content;
                  this.updateTabDisplay();
                  return;
                }
              }
            } catch (err) {
              console.error('Failed to open markdown link:', href, err);
              this.reportError('openLink', { params: { href }, error: err });
              return;
            }
          }
  
          if (href.startsWith('mailto:') || href.startsWith('tel:')) {
            // 2026-11-28：location.href/mailto 在 Tauri WebView 里是同窗口导航，
            // 一律改走系统默认浏览器（shell.open），绝不让软件窗口跳走。
            this.openExternal(href);
            return;
          }
  
          // 2026-11-28：兜底分支同样只走系统浏览器（openExternal 内部已处理失败提示），
          // 不再 window.open——那会在 Tauri 下开应用内 WebView 窗口。
          this.openExternal(href);
      },
      // 按标题 id 查 0-based 源码行：大文档虚拟预览未挂载目标节点时用于重定位窗口。
      _findHeadingLine(id) {
        if (!id || !this.cm) return null;
        try {
          const content = this.cm.getValue();
          const headings = (typeof Outline !== 'undefined' && Outline.extractHeadings)
            ? Outline.extractHeadings(content, { headingToId: (t) => this.headingToId(t) })
            : [];
          const hit = headings.find((h) => h.id === id);
          return hit ? hit.line : null;
        } catch (_) { return null; }
      },
      _scrollPreviewAnchorToCenter(target) {
        if (!target || !this.preview) return;
        const previewHeight = this.preview.clientHeight;
        const targetRect = target.getBoundingClientRect();
        const previewRect = this.preview.getBoundingClientRect();
        const top = targetRect.top - previewRect.top + this.preview.scrollTop
                  - (previewHeight / 2) + (targetRect.height / 2);
        this.preview.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
        target.classList.add('footnote-flash');
        setTimeout(() => target.classList.remove('footnote-flash'), 1300);
      },
      // 锚点/目录跳转前取消在途滚动同步，避免程序化滚动把预览反向拉回旧位置。
      _preparePreviewAnchorJump() {
        this._scrollThrottleTimer = null;
        this._scrollThrottlePending = null;
        clearTimeout(this._scrollDebounceTimer);
        this._scrollDebounceTimer = null;
        clearTimeout(this._viewModeRestoreTimer);
        this._viewModeRestoreTimer = null;
        clearTimeout(this._virtualRenderTimer);
        this._virtualRenderTimer = null;
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
        if (this._canScroll) {
          this._canScroll.editor = false;
          this._canScroll.preview = false;
        }
      },
      _finishPreviewAnchorJump() {
        setTimeout(() => {
          if (this._canScroll) {
            this._canScroll.editor = true;
            this._canScroll.preview = true;
          }
        }, 120);
      },
      // 目标标题不在当前窗口切片内：以标题源码行为焦点重渲染预览窗口，再闪显新挂载的标题。
      async _revealPreviewAnchorInWindow(id, line) {
        this._preparePreviewAnchorJump();
        this._previewScrollDriven = false;
        if (Number.isFinite(line)) this._previewFocusLine = line;
        try {
          await this.updatePreview();
          let target = null;
          try { target = this.preview.querySelector('#' + CSS.escape(id)); } catch (_) {}
          if (target) {
            target.classList.add('footnote-flash');
            setTimeout(() => target.classList.remove('footnote-flash'), 1300);
          }
        } finally {
          this._finishPreviewAnchorJump();
        }
      },
      // 跨文档链接打开后，按 #锚点 定位到目标标题。
      // 所见即所得走遮罩行号；阅读/源码按标题 id 对上源码行，并滚动预览。
      async _revealDocFragment(fragment) {
        if (!fragment) return;
        let id = fragment;
        try { id = decodeURIComponent(fragment); } catch (_) { /* 已是明文则保持 */ }
        if (!id) return;
        if (this.viewMode === 'wysiwyg' && this._wysiwygScrollToAnchor) {
          this._wysiwygScrollToAnchor(id);
          return;
        }
        const line = this._findHeadingLine ? this._findHeadingLine(id) : null;
        if (line != null && this.cm) {
          this.cm.setCursor({ line, ch: 0 });
          try {
            const targetTop = this.cm.heightAtLine(line, 'local') - 80;
            this.cm.scrollTo(0, Math.max(0, targetTop));
          } catch (_) { /* 编辑器尚未布局时跳过滚动 */ }
        }
        if (!this.preview || !id) return;
        let target = null;
        try { target = this.preview.querySelector('#' + CSS.escape(id)); } catch (_) {}
        if (target) {
          this._scrollPreviewAnchorToCenter(target);
          return;
        }
        if (line != null && this.previewWindow) {
          await this._revealPreviewAnchorInWindow(id, line);
        }
      },
      showImageLightbox(src) {
        this.showLightbox(src, 'image');
      },
      showLightbox(content, type) {
        if (this._closeLightbox) this._closeLightbox();
        let scale = 1, tx = 0, ty = 0;
        let naturalW = 0, naturalH = 0;
        let isDragging = false, startX = 0, startY = 0, startTx = 0, startTy = 0;
  
        const wasOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
  
        const overlay = document.createElement('div');
        overlay.className = 'image-lightbox';
  
        let el;
        if (type === 'svg') {
          el = document.createElement('div');
          el.className = 'lightbox-svg-wrapper';
          const svg = content.cloneNode(true);
          // Mermaid 产物是 width=100% + max-width 样式的自适应件，克隆进灯箱 wrapper
          // （不定宽 flex 项）会塌到 SVG 默认 300×150，超宽 viewBox 被压成细线，
          // 100% / 适应窗口随之失真（Issue #125）。从 viewBox（其次 width/height 属性）
          // 解析真实原始尺寸，写成显式 px，让测量与缩放基于真实大小。
          let natW = 0, natH = 0;
          const vbAttr = svg.getAttribute && svg.getAttribute('viewBox');
          if (vbAttr) {
            const p = vbAttr.trim().split(/[\s,]+/).map(Number);
            if (p.length === 4 && p[2] > 0 && p[3] > 0) { natW = p[2]; natH = p[3]; }
          }
          if (!natW) {
            const parseSize = (v) => {
              if (v == null) return 0;
              const n = parseFloat(v);
              return (isFinite(n) && n > 0 && !/%$/.test(String(v).trim())) ? n : 0;
            };
            natW = parseSize(svg.getAttribute('width'));
            natH = parseSize(svg.getAttribute('height'));
          }
          if (natW && natH) {
            svg.setAttribute('width', natW);
            svg.setAttribute('height', natH);
            svg.style.maxWidth = 'none';
            svg.style.width = natW + 'px';
            svg.style.height = natH + 'px';
          }
          el.appendChild(svg);
        } else {
          el = document.createElement('img');
          el.src = content;
          el.referrerPolicy = 'no-referrer';
        }
        const viewer = document.createElement('div');
        viewer.className = 'lightbox-window';
        viewer.setAttribute('role', 'dialog');
        viewer.setAttribute('aria-modal', 'true');
        const controls = document.createElement('div');
        controls.className = 'lightbox-window-controls';
        // 缩放控制组（Issue #125）：缩小 / 百分比 / 放大 | 适应宽度 / 100% / 适应窗口
        const makeZoomBtn = (cls, key, svg) => {
          const b = document.createElement('button');
          b.className = 'lightbox-zoom-' + cls;
          b.type = 'button';
          b.title = this.t(key);
          b.setAttribute('aria-label', this.t(key));
          b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">' + svg + '</svg>';
          return b;
        };
        const zoomOutBtn = makeZoomBtn('out', 'lightboxZoomOut', '<circle cx="10" cy="10" r="6"/><path d="M15 15l5 5M7.5 10h5"/>');
        const zoomInBtn = makeZoomBtn('in', 'lightboxZoomIn', '<circle cx="10" cy="10" r="6"/><path d="M15 15l5 5M10 7.5v5M7.5 10h5"/>');
        const zoomLabel = document.createElement('span');
        zoomLabel.className = 'lightbox-zoom-label';
        // 适应宽度/100%/适应窗口用文字按钮（Issue #125 反馈：抽象图标大小不一、含义不明）
        const makeTextBtn = (cls, labelKey, titleKey) => {
          const b = document.createElement('button');
          b.className = 'lightbox-zoom-' + cls + ' lightbox-text-btn';
          b.type = 'button';
          b.title = this.t(titleKey);
          b.setAttribute('aria-label', this.t(titleKey));
          b.textContent = this.t(labelKey);
          return b;
        };
        const fitWidthBtn = makeTextBtn('fit-width', 'lightboxFitWidthLabel', 'lightboxFitWidth');
        const zoom100Btn = makeTextBtn('100', 'lightbox100Label', 'lightbox100');
        const fitBtn = makeTextBtn('fit', 'lightboxFitLabel', 'lightboxFit');
        const sep1 = document.createElement('span');
        sep1.className = 'lightbox-controls-sep';
        const sep2 = document.createElement('span');
        sep2.className = 'lightbox-controls-sep';
        const maximize = document.createElement('button');
        maximize.className = 'lightbox-maximize';
        maximize.type = 'button';
        const closeButton = document.createElement('button');
        closeButton.className = 'lightbox-window-close';
        closeButton.type = 'button';
        closeButton.title = this.t('close');
        closeButton.setAttribute('aria-label', this.t('close'));
        closeButton.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m6 6 12 12M18 6 6 18"/></svg>';
        controls.append(zoomOutBtn, zoomLabel, zoomInBtn, sep1, fitWidthBtn, zoom100Btn, fitBtn, sep2, maximize, closeButton);
        const syncMaximize = () => {
          const restored = viewer.classList.contains('restored');
          const label = this.t(restored ? 'maximize' : 'lightboxRestore');
          maximize.title = label;
          maximize.setAttribute('aria-label', label);
          maximize.innerHTML = restored
            ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="5" y="5" width="14" height="14" rx="1"/></svg>'
            : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M9 5h10v10M5 9h10v10H5z"/></svg>';
        };
        syncMaximize();
        controls.append(maximize, closeButton);
        const stage = document.createElement('div');
        stage.className = 'lightbox-stage';
        stage.appendChild(el);
        const hint = document.createElement('div');
        hint.className = 'lightbox-hint';
        hint.textContent = this.t('lightboxControls');
        viewer.append(controls, stage, hint);
        overlay.appendChild(viewer);
        document.body.appendChild(overlay);
        let fitScale = 1;
        let floatingPosition = null;
        let windowDrag = null;
        const clampFloatingPosition = (x, y) => {
          const r = viewer.getBoundingClientRect();
          const left = Math.max(0, Math.min(x, window.innerWidth - r.width));
          const top = Math.max(0, Math.min(y, window.innerHeight - r.height));
          viewer.style.left = left + 'px';
          viewer.style.top = top + 'px';
          floatingPosition = { left, top };
        };
        const placeFloatingWindow = () => {
          if (!viewer.classList.contains('restored')) return;
          const r = viewer.getBoundingClientRect();
          const pos = floatingPosition || {
            left: (window.innerWidth - r.width) / 2,
            top: (window.innerHeight - r.height) / 2
          };
          clampFloatingPosition(pos.left, pos.top);
        };
        controls.addEventListener('mousedown', e => {
          if (e.button !== 0 || e.target.closest('button') || !viewer.classList.contains('restored')) return;
          const r = viewer.getBoundingClientRect();
          windowDrag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
          e.preventDefault();
        });
        window.addEventListener('resize', placeFloatingWindow);

        const updateTransform = () => {
          el.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
        };
  
        const clampTransform = () => {
          const vw = stage.clientWidth;
          const vh = stage.clientHeight;
          const maxTx = Math.abs(naturalW * scale - vw) / 2;
          const maxTy = Math.abs(naturalH * scale - vh) / 2;
          tx = Math.max(-maxTx, Math.min(maxTx, tx));
          ty = Math.max(-maxTy, Math.min(maxTy, ty));
        };

        // —— 缩放控制（Issue #125）——
        // 上限 8；下限取 min(fitScale, 0.2)：fitScale 极小时仍允许进一步缩小，否则保持 0.2。
        const MAX_SCALE = 8;
        const minScale = () => Math.min(fitScale, 0.2);
        const syncZoomUI = () => {
          zoomLabel.textContent = Math.round(scale * 100) + '%';
          // 目标态置灰：点击不会产生任何变化的按钮（含 fitScale=1 时「适应窗口」≡「100%」）
          const near = (a, b) => Math.abs(a - b) < 1e-9;
          const targetFitWidth = naturalW
            ? Math.max(minScale(), Math.min(MAX_SCALE, stage.clientWidth / naturalW))
            : fitScale;
          zoomOutBtn.disabled = near(Math.max(minScale(), scale / 1.25), scale);
          zoomInBtn.disabled = near(Math.min(MAX_SCALE, scale * 1.25), scale);
          fitBtn.disabled = near(scale, fitScale);
          zoom100Btn.disabled = near(scale, 1);
          fitWidthBtn.disabled = near(scale, targetFitWidth);
        };
        // ax/ay 为相对元素中心的锚点（0,0 = 舞台中心）：滚轮传鼠标位置，按钮/键盘传中心。
        const applyZoom = (newScale, ax = 0, ay = 0) => {
          const oldS = scale;
          scale = Math.max(minScale(), Math.min(MAX_SCALE, newScale));
          const ratio = scale / oldS;
          tx = ax + (tx - ax) * ratio;
          ty = ay + (ty - ay) * ratio;
          clampTransform();
          updateTransform();
          syncZoomUI();
        };
        const recenter = (newScale) => { scale = newScale; tx = 0; ty = 0; clampTransform(); updateTransform(); syncZoomUI(); };
        const zoomToFit = () => recenter(fitScale);
        const zoomToFitWidth = () => {
          const w = stage.clientWidth;
          if (!w || !naturalW) { zoomToFit(); return; }
          recenter(Math.max(minScale(), Math.min(MAX_SCALE, w / naturalW)));
        };
        const zoomTo100 = () => recenter(1);
        zoomOutBtn.addEventListener('click', () => applyZoom(scale / 1.25));
        zoomInBtn.addEventListener('click', () => applyZoom(scale * 1.25));
        fitWidthBtn.addEventListener('click', zoomToFitWidth);
        zoom100Btn.addEventListener('click', zoomTo100);
        fitBtn.addEventListener('click', zoomToFit);
  
        // Fit to viewport on open
        const initFit = () => {
          if (!overlay.isConnected) return;
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            naturalW = rect.width;
            naturalH = rect.height;
            fitScale = Math.min(stage.clientWidth / naturalW, stage.clientHeight / naturalH, 1);
            scale = fitScale;
            tx = 0;
            ty = 0;
            updateTransform();
            syncZoomUI();
          } else {
            requestAnimationFrame(initFit);
          }
        };
        if (type === 'image') {
          if (el.complete) {
            requestAnimationFrame(initFit);
          } else {
            el.addEventListener('load', () => requestAnimationFrame(initFit));
          }
        } else {
          requestAnimationFrame(initFit);
        }
  
        const close = () => {
          overlay.remove();
          document.removeEventListener('keydown', onKey);
          document.removeEventListener('mousemove', onMouseMove);
          document.removeEventListener('mouseup', onMouseUp);
          window.removeEventListener('resize', placeFloatingWindow);
          document.body.style.overflow = wasOverflow;
          if (this._closeLightbox === close) this._closeLightbox = null;
        };
        this._closeLightbox = close;
        closeButton.addEventListener('click', close);
        maximize.addEventListener('click', () => {
          const restored = viewer.classList.toggle('restored');
          overlay.classList.toggle('is-restored', restored);
          viewer.setAttribute('aria-modal', String(!restored));
          if (restored) placeFloatingWindow();
          else { viewer.style.left = ''; viewer.style.top = ''; }
          syncMaximize();
          // Refit image to changed stage, keeping all controls outside it.
          el.style.transform = '';
          scale = 1; tx = 0; ty = 0;
          requestAnimationFrame(initFit);
        });
        overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
        stage.addEventListener('click', (e) => {
          if (e.target === stage) close();
        });
        const onKey = (e) => {
          if (e.key === 'Escape') { close(); return; }
          // 键盘缩放（Issue #125）：+/- 缩放，0 回适应窗口
          if (e.key === '+' || e.key === '=') { e.preventDefault(); applyZoom(scale * 1.25); }
          else if (e.key === '-') { e.preventDefault(); applyZoom(scale / 1.25); }
          else if (e.key === '0') { e.preventDefault(); zoomToFit(); }
        };
        document.addEventListener('keydown', onKey);
  
        stage.addEventListener('wheel', (e) => {
          e.preventDefault();
          const rect = el.getBoundingClientRect();
          const mx = e.clientX - rect.left - rect.width / 2;
          const my = e.clientY - rect.top - rect.height / 2;
          // 乘法步进（Issue #125 b）：大小倍数下手感均匀，替代原 ±0.15 加法
          const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
          applyZoom(scale * factor, mx, my);
        }, { passive: false });
  
        el.addEventListener('mousedown', (e) => {
          isDragging = true;
          startX = e.clientX;
          startY = e.clientY;
          startTx = tx;
          startTy = ty;
          el.style.cursor = 'grabbing';
        });
  
        const onMouseMove = (e) => {
          if (windowDrag) {
            clampFloatingPosition(e.clientX - windowDrag.dx, e.clientY - windowDrag.dy);
            return;
          }
          if (!isDragging) return;
          tx = startTx + (e.clientX - startX);
          ty = startTy + (e.clientY - startY);
          clampTransform();
          updateTransform();
        };
        document.addEventListener('mousemove', onMouseMove);
  
        const onMouseUp = () => {
          windowDrag = null;
          if (!isDragging) return;
          isDragging = false;
          el.style.cursor = '';
        };
        document.addEventListener('mouseup', onMouseUp);
  
        el.addEventListener('dblclick', () => {
          zoomToFit();
        });
      },
      initDragDrop() {
        const app = document.getElementById('app');
        const dragOverlay = document.getElementById('drag-overlay');

        if (TauriApi.isAvailable()) {
          // OS 资源管理器拖入（2027-01-01）：编辑器落点 = 插入引用语义（图片 ![alt](路径) /
          // md [名](路径)，与树拖入同一条 _osDragEditorInsert/_insertOsDragAtEditor 管线），
          // 其余位置维持「打开文件/进工作区」语义。Tauri drag 事件 position 为物理像素，
          // 转 WebView 逻辑坐标需除以 devicePixelRatio 后才能进 elementFromPoint/coordsChar。
          this._osDragLogicalPos = function (position) {
            if (!position || typeof position.x !== 'number' || typeof position.y !== 'number') return null;
            const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
            return { x: position.x / dpr, y: position.y / dpr };
          };
          this._osDragResetUi = function (appEl, overlay) {
            appEl.classList.remove('drag-over');
            if (overlay) overlay.classList.add('hidden');
            document.body.style.cursor = '';
            document.querySelectorAll('.editor-pane.tree-drop-insert').forEach((c) => {
              c.classList.remove('tree-drop-insert');
            });
          };
          this._osDragUpdateUi = function (payload, appEl, overlay) {
            const paths = (payload && payload.paths) || [];
            const pos = this._osDragLogicalPos(payload && payload.position);
            const canInsert = !!(pos && paths.length && this._osDragEditorInsert(paths, pos.x, pos.y));
            if (canInsert) {
              // 插入落点：隐藏全局「打开」遮罩，编辑器容器高亮 + copy 光标
              appEl.classList.remove('drag-over');
              if (overlay) overlay.classList.add('hidden');
              document.body.style.cursor = 'copy';
              document.querySelectorAll('.editor-pane.tree-drop-insert').forEach((c) => {
                if (c !== document.querySelector('.editor-pane')) c.classList.remove('tree-drop-insert');
              });
              const edEl = document.querySelector('.editor-pane');
              if (edEl) edEl.classList.add('tree-drop-insert');
            } else {
              this._osDragResetUi(appEl, overlay);
              if (paths.length > 0) {
                appEl.classList.add('drag-over');
                if (overlay) overlay.classList.remove('hidden');
              }
            }
          };

          TauriApi.onEvent('tauri://drag-enter', (e) => {
            if (e.payload && e.payload.paths && e.payload.paths.length > 0) {
              this._osDragUpdateUi(e.payload, app, dragOverlay);
            }
          });

          TauriApi.onEvent('tauri://drag-over', (e) => {
            if (e.payload && e.payload.paths && e.payload.paths.length > 0) {
              this._osDragUpdateUi(e.payload, app, dragOverlay);
            }
          });

          TauriApi.onEvent('tauri://drag-drop', async (event) => {
            const payload = (event && event.payload) || {};
            const paths = payload.paths || [];
            const pos = this._osDragLogicalPos(payload.position);
            this._osDragResetUi(app, dragOverlay);
            // 编辑器落点：插入引用；返回 false（非图片/md 类型、非编辑器位置、极端时序）
            // 回落打开语义。注意：不要在此先 showLoading——加载遮罩 z-index(10000) 会盖住
            // 确认框导致切换工作区确认框点不到而卡在加载页；加载由 openFolderPath 内部负责。
            if (pos && paths.length && this._insertOsDragAtEditor(paths, pos.x, pos.y)) return;
            await this.openPathsSmart(paths);
          });

          TauriApi.onEvent('tauri://drag-leave', () => {
            this._osDragResetUi(app, dragOverlay);
          });
        } else {
          app.addEventListener('dragover', (e) => {
            e.preventDefault();
            if (e.dataTransfer.types.includes('Files')) {
              app.classList.add('drag-over');
              dragOverlay.classList.remove('hidden');
            }
          });
  
          app.addEventListener('dragleave', (e) => {
            if (!app.contains(e.relatedTarget)) {
              app.classList.remove('drag-over');
              dragOverlay.classList.add('hidden');
            }
          });
  
          app.addEventListener('drop', async (e) => {
            e.preventDefault();
            app.classList.remove('drag-over');
            dragOverlay.classList.add('hidden');
            const files = e.dataTransfer.files;
            if (!files || files.length === 0) return;
  
            for (const file of files) {
              try {
                const content = await new Promise((resolve, reject) => {
                  const reader = new FileReader();
                  reader.onload = () => resolve(reader.result);
                  reader.onerror = () => reject(reader.error);
                  reader.readAsText(file);
                });
                this.addTab(file.name, content, null);
                this.setStatus(`${this.t('opened')}: ${file.name}`);
              } catch (err) {
                this.setStatus(`${this.t('openFailed')}: ${err}`);
              }
            }
          });
        }
      },
      showSaveDialog(title, message, saveLabel, discardLabel, cancelLabel) {
        return Dialogs.showSaveDialog({
          title, message, saveLabel, discardLabel, cancelLabel,
          t: (k, p) => this.t(k, p),
          doc: document,
        });
      },
      // warningTone：'danger'（默认红）| 'soft'（琥珀柔和，DOCX 同款排版，导出 PDF 能力检测通过时用）
      // confirmLabel：确认键自定义文案（如导出场景「导出」，默认保持「确认」）
      showConfirmDialog(title, message, action = null, warning = null, warningTone = 'danger', confirmLabel = null) {
        return Dialogs.showConfirmDialog({
          title, message, action, warning, warningTone, confirmLabel,
          t: (k, p) => this.t(k, p),
          showToast: (msg, type) => this.showToast(msg, type),
          doc: document,
        });
      },
      // 导出结果弹框（issue #128）：成功 → 路径 + [取消][打开所在文件夹]；失败 → 原因 + [取消]。
      // onOpenFolder 仅桌面端注入（内部走 _revealExportedFile：存在性检查 + openContainingFolder）；
      // 浏览器调试不注入 → 弹框自动隐藏「打开所在文件夹」按钮。
      async showExportResultDialog(ok, path, err = null) {
        const canReveal = typeof TauriApi !== 'undefined' && TauriApi.isAvailable && TauriApi.isAvailable();
        return Dialogs.showExportResultDialog({
          ok,
          path,
          reason: err ? (err && err.message ? err.message : String(err)) : '',
          t: (k, p) => this.t(k, p),
          onOpenFolder: canReveal ? (p) => this._revealExportedFile(p) : null,
          doc: document,
        });
      },
      initInsertDialogs() {
        // Insert Link dialog
        // 协议下拉（2026-12-16 用户要求）：http/https 前缀做成下拉框，输入框只填域名/IP/路径。
        // 选项 label 即字面前缀（无需 i18n）；fallback 'https://' 兜底 mock 环境。
        const schemeHost = document.getElementById('insert-link-scheme');
        if (schemeHost) {
          this._linkSchemeSelect = new Select(schemeHost, {
            value: 'https://',
            t: this.t.bind(this),
            ariaLabelKey: 'linkUrl',
            optionsProvider: () => ([
              { value: 'https://', label: 'https://' },
              { value: 'http://', label: 'http://' },
            ]),
          });
        }
        document.getElementById('insert-link-ok').addEventListener('click', () => {
          const text = document.getElementById('insert-link-text').value.trim();
          const rawUrl = document.getElementById('insert-link-url').value.trim();
          if (!rawUrl) return;
          // 用户已自带协议（粘贴完整 URL / mailto: 等）原样使用，避免双前缀；
          // 否则拼上所选协议前缀
          const url = /^[a-z][a-z0-9+.-]*:/i.test(rawUrl)
            ? rawUrl
            : (this._linkSchemeSelect ? this._linkSchemeSelect.getValue() : 'https://') + rawUrl;
          const linkText = this.escapeMdText(text || rawUrl);
          const safeUrl = String(url).replace(/\\/g, '\\\\').replace(/\)/g, '\\)');
          const sel = this.cm.getSelection();
          if (sel) {
            this.cm.replaceSelection(`[${this.escapeMdText(sel)}](${safeUrl})`);
          } else {
            this.insertAtCursor(`[${linkText}](${safeUrl})`, linkText.length + 3);
          }
          this.hideInsertLinkDialog();
          this.cm.focus();
        });
        document.getElementById('insert-link-cancel').addEventListener('click', () => this.hideInsertLinkDialog());
        document.getElementById('insert-link-close').addEventListener('click', () => this.hideInsertLinkDialog());
        document.getElementById('insert-link-dialog').addEventListener('click', (e) => {
          if (e.target.id === 'insert-link-dialog') this.hideInsertLinkDialog();
        });
        document.getElementById('insert-link-url').addEventListener('keydown', (e) => {
          if (e.key === 'Enter') document.getElementById('insert-link-ok').click();
        });
        document.getElementById('insert-link-text').addEventListener('keydown', (e) => {
          if (e.key === 'Enter') document.getElementById('insert-link-ok').click();
        });
  
        // Insert Image dialog
        const sourceHost = document.getElementById('insert-image-source');
        if (sourceHost) {
          this._imageSourceSelect = new Select(sourceHost, {
            value: 'local',
            t: this.t.bind(this),
            ariaLabelKey: 'imageSource',
            optionsProvider: (t) => ([
              { value: 'local', label: t('imageSourceLocal') },
              { value: 'web', label: t('imageSourceWeb') },
            ]),
            onChange: (v) => {
              const isLocal = v === 'local';
              document.getElementById('insert-image-local-field').classList.toggle('hidden', !isLocal);
              document.getElementById('insert-image-alt-field').classList.toggle('hidden', !isLocal);
              document.getElementById('insert-image-web-field').classList.toggle('hidden', isLocal);
            },
          });
        }
        document.getElementById('insert-image-browse').addEventListener('click', async () => {
          try {
            const selected = await dialogOpen({
              multiple: false,
              filters: [
                { name: this.t('imageLocal'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico'] }
              ]
            });
            if (selected) {
              document.getElementById('insert-image-file').value = selected;
            }
          } catch (_) {}
        });
        document.querySelector('#insert-image-alt-hint .hint-text').textContent = this.t('imageAltHint');
        document.querySelector('#insert-image-store-hint .hint-text').textContent = this.t('imageStoreModeHint');
        document.getElementById('insert-image-ok').addEventListener('click', () => this.handleInsertImageOk());
        document.getElementById('insert-image-cancel').addEventListener('click', () => this.hideInsertImageDialog());
        document.getElementById('insert-image-close').addEventListener('click', () => this.hideInsertImageDialog());
        document.getElementById('insert-image-dialog').addEventListener('click', (e) => {
          if (e.target.id === 'insert-image-dialog') this.hideInsertImageDialog();
        });
      },
      initImagePaste() {
        const wrapper = document.getElementById('editor-wrapper');
        if (!wrapper) return;
        wrapper.addEventListener('paste', (e) => {
          const items = Array.from(e.clipboardData.items).filter(i => i.type.startsWith('image/'));
          if (items.length === 0) return;
          e.preventDefault();
          for (const item of items) {
            const file = item.getAsFile();
            if (file) {
              this.handlePasteImage(file).catch(err => {
                this.setStatus(this.t('imagePasteFailed') + ': ' + err);
              });
            } else {
              this.reportError('clipboardImage');
            }
          }
        });
      },
      showInsertLinkDialog() {
        const sel = this.cm.getSelection();
        document.getElementById('insert-link-text').value = sel || '';
        document.getElementById('insert-link-url').value = '';
        if (this._linkSchemeSelect) this._linkSchemeSelect.setValue('https://', true);
        // Clipboard URL detection：完整 URL 拆协议进下拉，输入框只留域名/路径（与下拉口径一致）
        try {
          navigator.clipboard.readText().then(text => {
            const m = /^(https?:\/\/)(.+)$/i.exec((text || '').trim());
            if (m) {
              if (this._linkSchemeSelect) this._linkSchemeSelect.setValue(m[1].toLowerCase(), true);
              document.getElementById('insert-link-url').value = m[2];
              const textInput = document.getElementById('insert-link-text');
              if (!textInput.value) {
                textInput.placeholder = this.t('linkAutoDetected');
              }
            }
          }).catch(() => {});
        } catch (_) {}
        document.getElementById('insert-link-dialog').classList.remove('hidden');
        setTimeout(() => document.getElementById('insert-link-text').focus(), 100);
      },
      hideInsertLinkDialog() {
        document.getElementById('insert-link-dialog').classList.add('hidden');
      },
      showInsertImageDialog() {
        if (this._imageSourceSelect) this._imageSourceSelect.setValue('local', true);
        document.getElementById('insert-image-local-field').classList.remove('hidden');
        document.getElementById('insert-image-alt-field').classList.remove('hidden');
        document.getElementById('insert-image-web-field').classList.add('hidden');
        document.getElementById('insert-image-file').value = '';
        document.getElementById('insert-image-url').value = '';
        document.getElementById('insert-image-alt').value = '';
        document.querySelector('#insert-image-alt-hint .hint-text').textContent = this.t('imageAltHint');
        document.querySelector('#insert-image-store-hint .hint-text').textContent = this.t('imageStoreModeHint');
        document.getElementById('insert-image-dialog').classList.remove('hidden');
        setTimeout(() => {
          const browseBtn = document.getElementById('insert-image-browse');
          if (browseBtn) browseBtn.focus();
        }, 100);
      },
      hideInsertImageDialog() {
        document.getElementById('insert-image-dialog').classList.add('hidden');
      },
      async handleInsertImageOk() {
        const alt = document.getElementById('insert-image-alt').value.trim();
        const localField = document.getElementById('insert-image-local-field');
        const isLocal = !localField.classList.contains('hidden');
  
        if (isLocal) {
          const filePath = document.getElementById('insert-image-file').value.trim();
          if (!filePath) {
            this.showToast(this.t('imageFileRequired'));
            return;
          }
          const storeMode = this.settings.imageInsertMode || 'assets';
  
          if (storeMode === 'assets') {
            if (!this.activeTab || !this.activeTab.filePath) {
              this.showToast(this.t('needSaveFirst'));
              return;
            }
            await this.insertLocalImageAssets(filePath, alt);
          } else {
            await this.insertLocalImageBase64(filePath, alt);
          }
        } else {
          const url = document.getElementById('insert-image-url').value.trim();
          if (!url) {
            this.showToast(this.t('imageUrlRequired'));
            return;
          }
          this.insertImageBlock(`![${this.escapeMdText(alt || 'image')}](${url})`);
        }
        this.hideInsertImageDialog();
        this.cm.focus();
      },
      async insertLocalImageAssets(filePath, alt) {
        const tab = this.activeTab;
        if (!tab.filePath) {
          this.setStatus(this.t('needSaveFirst'));
          return;
        }
        const { assetsDir, refPrefix } = this.getImageAssetPath();
        const extMatch = filePath.match(/\.([^.]+)$/);
        const ext = extMatch ? extMatch[1].toLowerCase() : 'png';
        try {
          const content = await TauriApi.fetchImageAsBase64({ url: filePath });
          const bytes = Uint8Array.from(atob(content), c => c.charCodeAt(0));
          const info = await TauriApi.saveImageToAssets({ bytes: Array.from(bytes), ext, assetsDir });
          const src = refPrefix + '/' + info.filename;
          const w = info.width || '';
          const h = info.height || '';
          const dimAttr = w ? ` width="${w}" height="${h}"` : '';
          const imgTag = `<img src="${src}"${dimAttr} alt="${this.escapeAttr(alt || info.filename)}">`;
          this.insertImageBlock(imgTag);
          this.setStatus(this.t('imagePasted'));
        } catch (err) {
          this.showToast(this.t('imagePasteFailed') + ': ' + err);
        }
      },
      async insertLocalImageBase64(filePath, alt) {
        try {
          const base64 = await TauriApi.fetchImageAsBase64({ url: filePath });
          const extMatch = filePath.match(/\.([^.]+)$/);
          const ext = extMatch ? extMatch[1].toLowerCase() : 'png';
          let mime = 'image/png';
          if (ext === 'jpg' || ext === 'jpeg') mime = 'image/jpeg';
          else if (ext === 'gif') mime = 'image/gif';
          else if (ext === 'svg') mime = 'image/svg+xml';
          else if (ext === 'webp') mime = 'image/webp';
          else if (ext === 'bmp') mime = 'image/bmp';
          else if (ext === 'ico') mime = 'image/x-icon';
          const dataUrl = `data:${mime};base64,${base64}`;
          this.insertImageBlock(`![${alt || 'image'}](${dataUrl})`);
          this.setStatus(this.t('imagePasted'));
        } catch (err) {
          this.showToast(this.t('imagePasteFailed') + ': ' + err);
        }
      },
      async handlePasteImage(file) {
        const mode = this.settings.imageInsertMode || 'assets';
        if (mode === 'assets') {
          if (!this.activeTab || !this.activeTab.filePath) {
            this.showToast(this.t('needSaveFirst'));
            return;
          }
          const { assetsDir, refPrefix } = this.getImageAssetPath();
          const ext = file.type.split('/')[1] || 'png';
          const buf = await file.arrayBuffer();
          const bytes = new Uint8Array(buf);
          const info = await TauriApi.saveImageToAssets({ bytes: Array.from(bytes), ext, assetsDir });
          const alt = 'image';
          const src = refPrefix + '/' + info.filename;
          const w = info.width || '';
          const h = info.height || '';
          const dimAttr = w ? ` width="${w}" height="${h}"` : '';
          this.insertImageBlock(`<img src="${src}"${dimAttr} alt="${this.escapeAttr(alt)}">`);
          this.setStatus(this.t('imagePasted'));
        } else {
          const base64 = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result.split(',')[1]);
            reader.onerror = reject;
            reader.readAsDataURL(file);
          });
          const mime = file.type || 'image/png';
          const dataUrl = `data:${mime};base64,${base64}`;
          this.insertImageBlock(`![image](${dataUrl})`);
          this.setStatus(this.t('imagePasted'));
        }
      },
    // 工具栏下拉菜单的展开/切换/延时收起
    initToolbarMenus() {
      const toolbarDropdowns = [
        { btn: 'btn-file', menu: 'file-menu' },
        { btn: 'btn-help', menu: 'help-menu' },
        // 视图模式已从下拉改为常驻三 tab（2026-12-26 用户反馈），不再走下拉通道
      ];

      let toolbarHideTimer = null;
      let anyToolbarOpen = false;

      toolbarDropdowns.forEach(({ btn, menu }) => {
        const btnEl = document.getElementById(btn);
        const menuEl = document.getElementById(menu);
        // 元素缺失（如 jsdom 测试环境）时跳过该项：单点缺失不得抛错中断
        // initEventListeners 后续步骤（否则 initTabDragEvents 等监听永远挂不上）
        if (!btnEl || !menuEl) return;
        const dropdown = btnEl.closest('.dropdown');
        // 按钮不在 .dropdown 容器内（测试环境动态建元素）同样跳过，理由同上
        if (!dropdown) return;

        const closeMenu = () => {
          toolbarHideTimer = setTimeout(() => {
            if (!dropdown.matches(':hover') && !document.querySelector('.dropdown:hover')) {
              menuEl.classList.add('hidden');
              anyToolbarOpen = false;
            }
          }, 150);
        };

        const cancelClose = () => {
          clearTimeout(toolbarHideTimer);
        };

        btnEl.addEventListener('click', (e) => {
          e.stopPropagation();
          cancelClose();
          toolbarDropdowns.forEach(d => {
            const m = document.getElementById(d.menu);
            if (d.menu !== menu) m.classList.add('hidden');
          });
          const isOpening = menuEl.classList.contains('hidden');
          menuEl.classList.toggle('hidden');
          anyToolbarOpen = isOpening;
          // 无障碍：触发按钮的 aria-expanded 随菜单开合同步
          btnEl.setAttribute('aria-expanded', String(isOpening));
          if (menu === 'file-menu' && !menuEl.classList.contains('hidden')) this.refreshRecentFiles();
        });

        dropdown.addEventListener('mouseenter', () => {
          cancelClose();
          if (anyToolbarOpen && menuEl.classList.contains('hidden')) {
            toolbarDropdowns.forEach(d => {
              document.getElementById(d.menu).classList.add('hidden');
            });
            menuEl.classList.remove('hidden');
            if (menu === 'file-menu') this.refreshRecentFiles();
          }
        });

        dropdown.addEventListener('mouseleave', closeMenu);
      });

      document.addEventListener('click', () => {
        toolbarDropdowns.forEach(d => {
          const m = document.getElementById(d.menu);
          if (m) m.classList.add('hidden');
        });
        this.hideAllContextMenus();
      });
    },
    // 关于/更新对话框关闭与外链徽章
    initDialogDismiss() {
      document.getElementById('about-close').addEventListener('click', () => this.hideAbout());
      document.getElementById('about-dialog').addEventListener('click', (e) => {
        if (e.target.id === 'about-dialog') this.hideAbout();
      });
      document.getElementById('update-close').addEventListener('click', () => this.hideUpdateDialog());
      document.getElementById('update-dialog').addEventListener('click', (e) => {
        if (e.target.id === 'update-dialog') this.hideUpdateDialog();
      });
      document.getElementById('update-action').addEventListener('click', () => this.handleUpdateAction());
      document.getElementById('update-skip').addEventListener('click', () => this.hideUpdateDialog());
      document.getElementById('update-skip-version').addEventListener('click', () => this.skipUpdateVersion());
      document.getElementById('gitee-badge').addEventListener('click', () => {
        const url = document.getElementById('gitee-badge').dataset.url;
        if (url) this.openExternal(url);
      });
      document.getElementById('qq-group-badge').addEventListener('click', () => {
        const badge = document.getElementById('qq-group-badge');
        const url = badge.dataset.joinUrl;
        if (url && !url.includes('YOUR_JOIN_KEY')) {
          this.openExternal(url);
        }
      });
      document.getElementById('github-badge').addEventListener('click', () => {
        const url = document.getElementById('github-badge').dataset.url;
        if (url) this.openExternal(url);
      });
    },
  };

  const api = { mixin };
  window.TMMiscUI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
