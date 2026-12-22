## ⬇️ Download

> **🏆 Recommended for most users:** [⬇ TizuMark_1.3.0_x64-setup.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.3.0/TizuMark_1.3.0_x64-setup.exe)
>
> **🛠 Enterprise/bulk deployment:** [⬇ TizuMark_1.3.0_x64_en-US.msi](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.3.0/TizuMark_1.3.0_x64_en-US.msi)
>
> **📦 Portable (no install):** [⬇ TizuMark_1.3.0_x64.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.3.0/TizuMark_1.3.0_x64.exe)

### Package Comparison

| Package | Audience | Notes |
|---------|---------|------|
| ⭐ **NSIS installer (.exe)** — **Recommended** | Most Windows users | Traditional setup wizard: custom install path, desktop shortcut, file association. |
| **MSI installer (.msi)** | Enterprise IT admins | Standard Windows Installer: group policy deployment, silent install (`msiexec /i TizuMark_1.3.0_x64_en-US.msi /qn`). |
| **Portable (.exe)** | Portable-use lovers | Single file, no installation, no registry writes. |

---

## ✨ v1.3.0 Changelog

### Added

- Drag-and-drop insert from the file tree: drag an image or markdown file from the sidebar onto the editor — in source mode the reference `![name](relative-path)` is inserted exactly at the drop point, and md files insert a cross-document link `[name](relative-path)`; in live preview it goes to the current cursor. Hover shows a copy cursor and an accent outline; files are referenced in place, never copied.
- Remember last view: whatever view (read / source / live preview) you close the app in is restored on the next launch.
- Top-bar unsaved badge: when a file has unsaved changes, a prominent red "Unsaved" badge (gentle pulse) appears next to the file name — same meaning as the tab's `*`, and it disappears on save.
- View-switch button shows the current mode: the button label follows the active view (Read / Source / Live Preview) in all three languages, so the current mode is visible at a glance.

### Improved

- GitHub CI now fetches full history and tags, eliminating false test failures when a release-only commit is pushed alone.

### Fixed

- In large-document virtualized preview, clicking a TOC entry, in-document anchor, or cross-document "file.md#anchor" silently failed when the target heading was outside the current preview window; it now re-positions the preview window and scrolls to the target (PR #126 by BalderSKY, fixes #124).
- The view-switch dropdown no longer starts expanded on launch; it is collapsed by default again.

> Questions? Join QQ group: 1035294939
