/**
 * ime-anchor.js —— issue #113 输入法候选框失锚护栏（WebView2 重锚）
 *
 * 背景（同栈 Tauri 2 + wry 0.55 + WebView2 已验证的解法，上游 WebView2Feedback#5675）：
 *   候选框由系统 TextInputHost.exe 绘制，输入法通过 TSF 向浏览器问「光标矩形在哪」。
 *   窗口移动/缩放后，Chromium 渲染进程侧缓存的 caret 矩形过期，输入法拿不到有效锚点，
 *   回退到屏幕左上角；ALT+TAB 重建焦点后恢复——因为焦点变化会逼渲染进程重发
 *   TextInputState，按新窗口坐标重新上报 caret 矩形。
 *
 * 修法（照搬同栈验证有效的机制）：
 *   窗口几何稳定后（防抖 120ms）→ 编辑输入域 blur() → 等 60ms → cm.focus() + 还原选区/滚动。
 *   必须 blur + focus 且间隔 ≥60ms（落在两个任务帧），只 focus / 同步 blur+focus /
 *   setTimeout(0) 都被同栈实测证伪（浏览器把同一 task 内的焦点变化合并，不会重发）。
 *
 * 关键约束：
 *   - 触发面挂 Tauri 原生 onMoved + onResized（Windows 纯移动窗口不发 resize），
 *     DOM resize 兜底（非 Tauri / 测试场景）。
 *   - 组字中不打断（pending → compositionend 补做），避免 blur 吞掉半截拼音。
 *   - 仅 Windows 生效；焦点不在编辑器时安全空操作。
 */
(function () {
  'use strict';

  const DEBOUNCE_MS = 120;
  const FOCUS_DELAY_MS = 60;

  const mixin = {
    /**
     * 初始化 IME 重锚护栏。必须在 initEditor() 之后调用（依赖 this.cm 与输入域）。
     */
    initImeAnchor() {
      // 仅 Windows 生效：非 Windows 连用事件都不挂（同栈护栏口径）
      try {
        if (!/Windows/i.test(navigator.userAgent)) return;
      } catch (_) { return; }

      const self = this;
      let debounceTimer = null;
      let focusTimer = null;
      let pending = false;
      let disposed = false;
      let unsubs = [];
      let inputField = null;

      try { inputField = this.cm && this.cm.getInputField ? this.cm.getInputField() : null; } catch (_) {}

      const isComposing = () => !!(self._wysiwygComposing);

      const reanchor = () => {
        if (disposed || !self.cm || !inputField) return;
        // 焦点不在编辑器 → 空操作（别抢别的控件的焦点）
        try {
          if (document.activeElement !== inputField) return;
        } catch (_) { return; }
        // 组字中不打断：吞掉预编辑是最坏结果，pending 到 compositionend 补做
        if (isComposing()) {
          pending = true;
          return;
        }

        let cursor = null;
        let scroll = null;
        try { cursor = self.cm.getCursor(); } catch (_) {}
        try { scroll = self.cm.getScrollInfo(); } catch (_) {}

        // ① blur：制造一次真实的「焦点离开」
        try { inputField.blur(); } catch (_) {}
        // ② 隔 60ms（必须跨任务帧，否则被浏览器合并 = 无效）
        focusTimer = setTimeout(() => {
          focusTimer = null;
          if (disposed) return;
          // ③ focus：重发 TextInputState，caret 矩形按新窗口坐标重新上报 TSF
          try { self.cm.focus(); } catch (_) {}
          // ④ 还原选区 / 滚动，避免焦点转移造成跳动
          try { if (cursor) self.cm.setCursor(cursor, { scroll: false }); } catch (_) {}
          try { if (scroll && typeof self.cm.scrollTo === 'function') self.cm.scrollTo(scroll.left, scroll.top); } catch (_) {}
        }, FOCUS_DELAY_MS);
      };

      const schedule = () => {
        if (disposed) return;
        if (debounceTimer != null) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          debounceTimer = null;
          reanchor();
        }, DEBOUNCE_MS);
      };

      // 组字结束补做 pending 的重锚（compositionstart/end 由 editor-core.js 挂原生监听维护标志）
      const onCompositionEnd = () => {
        if (pending) {
          pending = false;
          schedule();
        }
      };
      if (inputField) {
        try { inputField.addEventListener('compositionend', onCompositionEnd); } catch (_) {}
      }

      // Tauri 原生窗口事件：移动 + 缩放（Windows 纯拖窗口只发 Moved，不发 resize）
      try {
        const win = (typeof TauriApi !== 'undefined' && TauriApi.currentWindow) ? TauriApi.currentWindow() : null;
        if (win) {
          if (typeof win.onMoved === 'function') {
            Promise.resolve(win.onMoved(schedule)).then((off) => { if (typeof off === 'function') unsubs.push(off); }).catch(() => {});
          }
          if (typeof win.onResized === 'function') {
            Promise.resolve(win.onResized(schedule)).then((off) => { if (typeof off === 'function') unsubs.push(off); }).catch(() => {});
          }
        }
      } catch (_) { /* 非 Tauri 环境跳过 */ }

      // DOM resize 兜底（非 Tauri / 测试场景）
      try { window.addEventListener('resize', schedule); } catch (_) {}

      // 暴露给生命周期/测试：销毁时退订，避免窗口重建后重复挂监听
      this._imeAnchorDispose = () => {
        disposed = true;
        if (debounceTimer != null) { clearTimeout(debounceTimer); debounceTimer = null; }
        if (focusTimer != null) { clearTimeout(focusTimer); focusTimer = null; }
        if (inputField) {
          try { inputField.removeEventListener('compositionend', onCompositionEnd); } catch (_) {}
        }
        try { window.removeEventListener('resize', schedule); } catch (_) {}
        unsubs.forEach((off) => { try { off(); } catch (_) {} });
        unsubs = [];
        this._imeAnchorDispose = null;
      };
    },
  };

  const api = { mixin, DEBOUNCE_MS, FOCUS_DELAY_MS };
  window.TMImeAnchor = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
