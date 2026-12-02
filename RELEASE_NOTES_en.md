## ⬇️ Download

> **🏆 Recommended for most users:** [⬇ TizuMark_1.2.8_x64-setup.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.2.8/TizuMark_1.2.8_x64-setup.exe)
>
> **🛠 Enterprise/bulk deployment:** [⬇ TizuMark_1.2.8_x64_en-US.msi](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.2.8/TizuMark_1.2.8_x64_en-US.msi)
>
> **📦 Portable (no install):** [⬇ TizuMark_1.2.8_x64.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.2.8/TizuMark_1.2.8_x64.exe)

### Package Comparison

| Package | Audience | Notes |
|---------|---------|------|
| ⭐ **NSIS installer (.exe)** — **Recommended** | Most Windows users | Traditional setup wizard: custom install path, desktop shortcut, file association. |
| **MSI installer (.msi)** | Enterprise IT admins | Standard Windows Installer: group policy deployment, silent install (`msiexec /i TizuMark_1.2.8_x64_en-US.msi /qn`). |
| **Portable (.exe)** | Portable-use lovers | Single file, no installation, no registry writes. |

---

## ✨ v1.2.8 Changelog

### Added

- KaTeX command completion: type `\` for nearly a thousand commands, with fractions, roots, Greek letters and big operators ranked first; Tab steps through argument placeholders, and every completion includes its required arguments.
- Per-folder sessions: each workspace folder remembers its own tabs and sidebar expansion state.
- Safe new files: creating a file with an existing name auto-renames it instead of overwriting; a failed disk write no longer loses your edits.
- New setting: collapse the preview pane by default in source mode.

### Improved

- Math-heavy documents render faster: formula restoration now uses a single regex pass instead of scanning the whole document once per placeholder.
- Non-Markdown files in source mode now fill the whole editor with no empty preview pane; plain text gets no syntax highlighting.
- Completion menu ranked by frequency and category instead of raw alphabet, so common commands appear first.

### Fixed

- "Open in new window" / "Move to new window" no longer opens a failed-to-load window, and such a window can now be closed.
- New-file overwrite protection now works in the real app (path check did not understand Rust's directory-listing result).
- The bottom red error bar caused by harmless ResizeObserver loops can be dismissed again.
- Live-preview errors, external link jumps, and blank space after splitting the view.
- Pressing Enter after completing a command without placeholders no longer leaves the menu open.

> Questions? Join QQ group: 1035294939
