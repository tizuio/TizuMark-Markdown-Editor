## ⬇️ Download

> **🏆 Recommended for most users:** [⬇ TizuMark_1.2.9_x64-setup.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.2.9/TizuMark_1.2.9_x64-setup.exe)
>
> **🛠 Enterprise/bulk deployment:** [⬇ TizuMark_1.2.9_x64_en-US.msi](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.2.9/TizuMark_1.2.9_x64_en-US.msi)
>
> **📦 Portable (no install):** [⬇ TizuMark_1.2.9_x64.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.2.9/TizuMark_1.2.9_x64.exe)

### Package Comparison

| Package | Audience | Notes |
|---------|---------|------|
| ⭐ **NSIS installer (.exe)** — **Recommended** | Most Windows users | Traditional setup wizard: custom install path, desktop shortcut, file association. |
| **MSI installer (.msi)** | Enterprise IT admins | Standard Windows Installer: group policy deployment, silent install (`msiexec /i TizuMark_1.2.9_x64_en-US.msi /qn`). |
| **Portable (.exe)** | Portable-use lovers | Single file, no installation, no registry writes. |

---

## ✨ v1.2.9 Changelog

### Added

- Tab list panel: click the list button on the tab bar or press Ctrl+Shift+B to fuzzy-search open tabs by name/folder, switch with ↑↓+Enter, close inline with ×, hover for the full path.
- Selection word count: selecting text in the editor or preview now shows "selected characters" in the status bar, including per-cursor counts for multi-selection.
- Insert-link dialog gains a scheme dropdown (http / https custom dropdown).
- Custom body padding setting (merged into max-width; auto-converges when the window is too narrow).

### Improved

- Tab dragging rebuilt: the dragged tab follows the cursor smoothly without jitter, a dashed placeholder marks the drop slot, and it settles smoothly on release. Dragging a tab out of the tab bar and dropping opens it in a new window (Chrome-style; copies by default, Ctrl+drag moves).
- No more white flash on first frame in dark mode.
- The loading top bar stays usable while exporting.

### Fixed

- Cross-document links like "file.md#anchor" no longer glue the anchor into the file name: non-ASCII file names open correctly and jump to the matching heading.
- Chinese IME: the first space after composing no longer fails to commit.
- IME candidate window is re-anchored after the window is moved or resized.
- Switching views repeatedly no longer loses position: the collapsed preview pane restores by reading anchor.
- Reload keeps your reading position, and WYSIWYG overlay failures are fixed.
- A "|" inside inline math is no longer mistaken for a table column separator.
- KaTeX completion: Tab no longer breaks globally when there is no placeholder to jump to.
- PDF export no longer changes code-block fonts (fonts are re-injected on export).

> Questions? Join QQ group: 1035294939
