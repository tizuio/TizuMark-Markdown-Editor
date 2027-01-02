## ⬇️ Download

> **🏆 Recommended for most users:** [⬇ TizuMark_1.4.1_x64-setup.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.4.1/TizuMark_1.4.1_x64-setup.exe)
>
> **🛠 Enterprise/bulk deployment:** [⬇ TizuMark_1.4.1_x64_en-US.msi](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.4.1/TizuMark_1.4.1_x64_en-US.msi)
>
> **📦 Portable (no install):** [⬇ TizuMark_1.4.1_x64.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.4.1/TizuMark_1.4.1_x64.exe)

### Package Comparison

| Package | Audience | Notes |
|---------|---------|------|
| ⭐ **NSIS installer (.exe)** — **Recommended** | Most Windows users | Traditional setup wizard: custom install path, desktop shortcut, file association. |
| **MSI installer (.msi)** | Enterprise IT admins | Standard Windows Installer: group policy deployment, silent install (`msiexec /i TizuMark_1.4.1_x64_en-US.msi /qn`). |
| **Portable (.exe)** | Portable-use lovers | Single file, no installation, no registry writes. |

---

## ✨ v1.4.1 Changelog

### Added

- Code block language badge (issue#140): code blocks in the preview now show a language label at the top-left corner (e.g. `cpp` displays as "C++", unspecified languages display as "Plain text"). Click it to open a picker of common languages; selecting one rewrites the source fence and re-renders only that block — highlighting switches instantly, Ctrl+Z can undo, and fence meta parameters / backtick length are preserved untouched.
- Drag-and-drop insertion from File Explorer: drag a markdown or image file from Windows File Explorer onto the editor to insert a reference (images → `![]()`, md → `[]()`). Relative paths are used inside the workspace, absolute paths for files on other drives; multiple files can be dropped together and are inserted in order. Dropping outside the editor keeps the "open file" behavior.
- Share as ZIP: check multiple files/folders in the file tree (checking a folder selects the whole subtree) and export a one-click ZIP bundle. Images and md files referenced by the included markdown are packed automatically (including recursive references), with the directory structure preserved.
- Multi-line folding in source mode: select multiple lines in the source editor to fold them, with the same interaction as single-line folding.
- Cut-state tree marking: nodes cut (Ctrl+X) in the file tree are shown semi-transparent, consistent with Windows File Explorer, preventing accidental pastes.

### Improved

- Cross-file search (Ctrl+H): clicking a result now highlights the current item and syncs the cursor position, making it easy to see which result you are viewing.
- Tab bar and the new-tab button are pinned to the right of the scroll area — no scrolling needed to create a new tab no matter how many tabs are open.

### Fixed

- Root fix for occasional full-window blank screen on maximize/restore (issue#139): after the window size settles, a unified recheck runs — size validation, render refresh, WYSIWYG mask re-mount (with cursor selection protection) and line-anchor scroll restoration; drag operations are not interrupted and IME composition yields gracefully.
- Sidebar collapse not working (issue#134): visibility width is now written through a single entry point — collapsing zeroes the width completely and preferences are no longer wiped; the collapse button now follows the border in real time while dragging the sidebar width.
- The sidebar snap handle was covered by the welcome page; its z-index has been raised above it.
- Dual-state handling for missing files: a tab whose file was moved away is marked red with a notice, and restoring the file prompts recovery with automatic reload. External-change banner, export fonts, and white flash in the dark-mode export dialog were fixed as well.

> Questions? Join QQ group: 1035294939
