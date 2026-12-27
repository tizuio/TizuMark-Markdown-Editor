// 通用对话框（保存 / 确认）抽取：从 app.js 的 showSaveDialog / showConfirmDialog 拆出。
// 设计：纯 DOM + 回调，不依赖渲染管线；i18n(t) 与提示(showToast)通过 opts 注入，
// 与 preview-post / outline 模块的注入风格一致，降低改动爆炸半径。
//   - showSaveDialog({ title, message, saveLabel, discardLabel, cancelLabel, t, doc }): Promise<'save'|'discard'|'cancel'>
//   - showConfirmDialog({ title, message, action, warning, warningTone, t, showToast, doc }): Promise<boolean>
//   - showExportResultDialog({ ok, path, reason, t, onOpenFolder, doc }): Promise<'open'|'cancel'>

function showSaveDialog(opts) {
  const doc = opts.doc || document;
  const t = opts.t || ((k) => k);
  return new Promise((resolve) => {
    const dialog = doc.getElementById('save-dialog');
    const titleEl = doc.getElementById('save-dialog-title');
    const msgEl = doc.getElementById('save-dialog-message');
    const saveBtn = doc.getElementById('save-dialog-save');
    const discardBtn = doc.getElementById('save-dialog-discard');
    const cancelBtn = doc.getElementById('save-dialog-cancel');

    const origTitle = titleEl.textContent;
    const origMsg = msgEl.textContent;
    const origSave = saveBtn.textContent;
    const origDiscard = discardBtn.textContent;
    const origCancel = cancelBtn.textContent;

    if (opts.title !== undefined) titleEl.textContent = opts.title;
    if (opts.message !== undefined) msgEl.textContent = opts.message;
    if (opts.saveLabel) saveBtn.textContent = opts.saveLabel;
    if (opts.discardLabel) discardBtn.textContent = opts.discardLabel;
    if (opts.cancelLabel) cancelBtn.textContent = opts.cancelLabel;
    dialog.classList.remove('hidden');

    const cleanup = () => {
      dialog.classList.add('hidden');
      titleEl.textContent = origTitle;
      msgEl.textContent = origMsg;
      saveBtn.textContent = origSave;
      discardBtn.textContent = origDiscard;
      cancelBtn.textContent = origCancel;
      saveBtn.removeEventListener('click', onSave);
      discardBtn.removeEventListener('click', onDiscard);
      cancelBtn.removeEventListener('click', onCancel);
    };
    const onSave = () => { cleanup(); resolve('save'); };
    const onDiscard = () => { cleanup(); resolve('discard'); };
    const onCancel = () => { cleanup(); resolve('cancel'); };

    saveBtn.addEventListener('click', onSave);
    discardBtn.addEventListener('click', onDiscard);
    cancelBtn.addEventListener('click', onCancel);
  });
}

function showConfirmDialog(opts) {
  const doc = opts.doc || document;
  const t = opts.t || ((k) => k);
  const showToast = opts.showToast || (() => {});
  return new Promise((resolve) => {
    const dialog = doc.getElementById('confirm-dialog');
    const confirmBtn = doc.getElementById('confirm-dialog-confirm');
    const cancelBtn = doc.getElementById('confirm-dialog-cancel');
    const closeBtn = doc.getElementById('confirm-dialog-close');
    const titleEl = doc.getElementById('confirm-dialog-title');
    const origTitleText = titleEl ? titleEl.textContent : null;
    const origConfirmLabel = confirmBtn.textContent;
    const origMsgEl = doc.getElementById('confirm-dialog-message');
    const origMsg = origMsgEl ? origMsgEl.textContent : '';
    // soft 色调（琥珀柔和）= DOCX 弹框同款排版：说明文字置灰、警示行在下、字号缩小。
    // 挂在弹框容器上，CSS 据此对 message/warning 做 DOCX 同款排版。
    const docxStyle = opts.warningTone === 'soft';
    dialog.classList.toggle('confirm-dialog-docx', docxStyle);
    titleEl.textContent = opts.title || t('confirm');
    if (opts.confirmLabel) confirmBtn.textContent = opts.confirmLabel;
    // 安全：message 一律按纯文本渲染（历史 bug：innerHTML 会让含 <img onerror> 的
    // 目录路径 / 用户文本在确认框执行，跨平台路径注入 XSS）。需要换行用 \n + pre-line。
    origMsgEl.textContent = opts.message || '';
    // 可选警示块：默认隐藏，由调用方传 opts.warning 时打开（同样 textContent 防 XSS）。
    // warningTone：'danger'（默认，红色警示块）/ 'soft'（琥珀色柔和提示，DOCX 同风格）。
    // DOM 不存在时静默跳过——dialogs.test.cjs 的 buildDom() 只造了 4 个 id，不含此节点。
    const warnEl = doc.getElementById('confirm-dialog-warning');
    const warnTextEl = doc.getElementById('confirm-dialog-warning-text');
    if (warnEl) {
      warnEl.classList.toggle('dialog-warning-soft', opts.warningTone === 'soft');
      if (opts.warning) {
        if (warnTextEl) warnTextEl.textContent = opts.warning;
        warnEl.classList.remove('hidden');
      } else {
        if (warnTextEl) warnTextEl.textContent = '';
        warnEl.classList.add('hidden');
      }
    }
    dialog.classList.remove('hidden');

    const cleanup = () => {
      dialog.classList.add('hidden');
      // 复位：标题/确认键文案、message、警示块（含 soft/danger 色调），避免单例对话框
      // 下次给"删除字体/重置设置/切换工作区"用时残留导出 PDF 的样式与文案
      if (titleEl) titleEl.textContent = origTitleText;
      confirmBtn.textContent = origConfirmLabel;
      if (origMsgEl) origMsgEl.textContent = origMsg;
      dialog.classList.remove('confirm-dialog-docx');
      if (warnEl) {
        warnEl.classList.add('hidden');
        warnEl.classList.remove('dialog-warning-soft');
      }
      if (warnTextEl) warnTextEl.textContent = '';
      confirmBtn.removeEventListener('click', onConfirm);
      cancelBtn.removeEventListener('click', onCancel);
      if (closeBtn) closeBtn.removeEventListener('click', onClose);
    };
    const onConfirm = async () => {
      if (opts.action) {
        confirmBtn.disabled = true;
        cancelBtn.disabled = true;
        const originalHTML = confirmBtn.innerHTML;
        confirmBtn.innerHTML = `<span class="btn-spinner"></span>` + t('processing');
        try {
          await opts.action();
        } catch (e) {
          showToast(t('deleteFont') + ' ' + t('failed') + ': ' + e, 'danger');
        } finally {
          confirmBtn.disabled = false;
          cancelBtn.disabled = false;
          confirmBtn.innerHTML = originalHTML;
        }
      }
      cleanup();
      resolve(true);
    };
    const onCancel = () => { cleanup(); resolve(false); };
    // 标题栏 × 关闭（与 DOCX 弹框一致）= 取消
    const onClose = () => { cleanup(); resolve(false); };

    confirmBtn.addEventListener('click', onConfirm);
    cancelBtn.addEventListener('click', onCancel);
    if (closeBtn) closeBtn.addEventListener('click', onClose);
  });
}

// 关闭窗口确认对话框：返回 { action: 'quit'|'minimize', remember: boolean }，取消则 resolve(null)。
function showCloseDialog(opts) {
  const doc = opts.doc || document;
  const t = opts.t || ((k) => k);
  return new Promise((resolve) => {
    const dialog = doc.getElementById('close-confirm-dialog');
    const quitBtn = doc.getElementById('close-dialog-quit');
    const minimizeBtn = doc.getElementById('close-dialog-minimize');
    const rememberCb = doc.getElementById('close-dialog-remember');
    const overlay = dialog;

    dialog.classList.remove('hidden');

    const cleanup = () => {
      dialog.classList.add('hidden');
      quitBtn.removeEventListener('click', onQuit);
      minimizeBtn.removeEventListener('click', onMinimize);
      overlay.removeEventListener('click', onOverlay);
    };

    const onQuit = () => {
      cleanup();
      resolve({ action: 'quit', remember: rememberCb.checked });
    };
    const onMinimize = () => {
      cleanup();
      resolve({ action: 'minimize', remember: rememberCb.checked });
    };
    const onOverlay = (e) => {
      if (e.target === overlay) {
        cleanup();
        resolve(null);
      }
    };

    quitBtn.addEventListener('click', onQuit);
    minimizeBtn.addEventListener('click', onMinimize);
    overlay.addEventListener('click', onOverlay);
  });
}

// 导出结果对话框（issue #128，2026-12-27）：替代导出成功/失败 toast。
//   - 成功：标题「导出成功」+ 正文完整路径（可选中复制、长路径换行、悬停看全）+
//     [取消] [打开所在文件夹(primary)]
//   - 失败：标题「导出失败」+ 正文失败原因（超长换行）+ [取消]
// 返回 Promise<'open' | 'cancel'>。打开动作由 opts.onOpenFolder(path) 注入
// （misc-ui.js 包装层提供，内部含文件仍在原位的检查），dialogs 层不直接依赖 TauriApi
// —— 浏览器调试 / 失败态 / 未注入回调时「打开所在文件夹」按钮自动隐藏。
// path / reason 一律按纯文本渲染（与 showConfirmDialog 同一 XSS 口径）。
// DOM 缺失（单测 buildDom 未造节点 / 异常环境）时立即 resolve('cancel')，不阻塞导出流程。
function showExportResultDialog(opts) {
  const doc = opts.doc || document;
  const t = opts.t || ((k) => k);
  return new Promise((resolve) => {
    const dialog = doc.getElementById('export-result-dialog');
    if (!dialog) { resolve('cancel'); return; }
    const titleEl = doc.getElementById('export-result-title');
    const pathEl = doc.getElementById('export-result-path');
    const reasonEl = doc.getElementById('export-result-reason');
    const openBtn = doc.getElementById('export-result-open');
    const cancelBtn = doc.getElementById('export-result-cancel');
    const closeBtn = doc.getElementById('export-result-close');

    const ok = !!opts.ok;
    const path = opts.path || '';
    if (titleEl) titleEl.textContent = ok ? t('exportSuccess') : t('exportError');
    if (ok) {
      if (pathEl) { pathEl.textContent = path; pathEl.title = path; pathEl.classList.remove('hidden'); }
      if (reasonEl) { reasonEl.textContent = ''; reasonEl.classList.add('hidden'); }
    } else {
      if (pathEl) { pathEl.textContent = ''; pathEl.title = ''; pathEl.classList.add('hidden'); }
      if (reasonEl) { reasonEl.textContent = opts.reason || t('exportFailedNoReason'); reasonEl.classList.remove('hidden'); }
    }
    // 打开按钮只在「成功 + 拿得到路径 + 注入了打开回调」时出现
    const canOpen = ok && !!path && typeof opts.onOpenFolder === 'function';
    if (openBtn) {
      openBtn.classList.toggle('hidden', !canOpen);
      if (canOpen) openBtn.textContent = t('openContainingFolder');
    }
    if (cancelBtn) cancelBtn.textContent = t('cancel');
    dialog.classList.remove('hidden');

    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      dialog.classList.add('hidden');
      if (openBtn) openBtn.removeEventListener('click', onOpen);
      if (cancelBtn) cancelBtn.removeEventListener('click', onCancel);
      if (closeBtn) closeBtn.removeEventListener('click', onCancel);
      resolve(val);
    };
    const onOpen = () => {
      finish('open');
      // 打开动作在弹框关闭后执行（回调内部自带存在性检查与错误上报，不阻塞弹框关闭）
      try { Promise.resolve(opts.onOpenFolder(path)).catch((e) => console.error('[export-result] open folder failed:', e)); }
      catch (e) { console.error('[export-result] open folder failed:', e); }
    };
    const onCancel = () => finish('cancel');

    if (openBtn) openBtn.addEventListener('click', onOpen);
    if (cancelBtn) cancelBtn.addEventListener('click', onCancel);
    if (closeBtn) closeBtn.addEventListener('click', onCancel);
  });
}

const Dialogs = { showSaveDialog, showConfirmDialog, showCloseDialog, showExportResultDialog };

// 浏览器：作为独立 <script> 加载，挂到全局 Dialogs
if (typeof window !== 'undefined' && typeof module === 'undefined') {
  window.Dialogs = Dialogs;
}
// Node（测试 / 构建）：CommonJS 导出
if (typeof module !== 'undefined' && module.exports) {
  module.exports = Dialogs;
}
