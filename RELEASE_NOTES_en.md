## ⬇️ Download

> **🏆 Recommended for most users:** [⬇ TizuMark_1.4.0_x64-setup.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.4.0/TizuMark_1.4.0_x64-setup.exe)
>
> **🛠 Enterprise/bulk deployment:** [⬇ TizuMark_1.4.0_x64_en-US.msi](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.4.0/TizuMark_1.4.0_x64_en-US.msi)
>
> **📦 Portable (no install):** [⬇ TizuMark_1.4.0_x64.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.4.0/TizuMark_1.4.0_x64.exe)

### Package Comparison

| Package | Audience | Notes |
|---------|---------|------|
| ⭐ **NSIS installer (.exe)** — **Recommended** | Most Windows users | Traditional setup wizard: custom install path, desktop shortcut, file association. |
| **MSI installer (.msi)** | Enterprise IT admins | Standard Windows Installer: group policy deployment, silent install (`msiexec /i TizuMark_1.4.0_x64_en-US.msi /qn`). |
| **Portable (.exe)** | Portable-use lovers | Single file, no installation, no registry writes. |

---

## ✨ v1.4.0 Changelog

### Added

- Lightbox zoom controls: after opening an image or Mermaid diagram from the preview, five new controls — "Zoom out / Zoom in / Fit width / 100% actual size / Fit window" — plus a live percentage readout let extremely wide or tall diagrams (such as a flowchart with dozens of nodes) become readable in one click. The mouse wheel now zooms multiplicatively (fast to zoom in, gentle to zoom out), keyboard `+` / `-` / `0` shortcuts are supported, and buttons that have nothing to do are automatically disabled.
- Export result dialog: after exporting to HTML / DOCX / PNG / PDF a dialog shows the exported file path with a one-click "Open containing folder" button; failures now clearly show the reason instead of a fleeting toast.
- Auto-reload on external changes (off by default, enable in Settings): when a file is modified and saved by another program, it reloads automatically; tabs with unsaved changes are protected with a confirmation prompt so no edits are lost.
- Table row/column operations everywhere: insert or delete rows and columns from the main menu, the table right-click menu in source mode, and the table right-click menu in live preview.
- Automatic wrapping for long table cell content (on by default, can be turned off in Settings): long text no longer stretches the table beyond the screen.

### Improved

- View switching returns to three always-visible tabs (Read / Source / Live Preview) — one click to switch; the title bar is slimmed down to 32px, with the document path intelligently collapsed and the full path shown on hover.
- Clearing the search input removes all highlights immediately; a clear button was added, and the current match is now color-coded differently from the other matches.

### Fixed

- Mermaid diagrams with extreme aspect ratios collapsed into a thin unreadable line when opened in the lightbox (now displayed at their true viewBox size).
- Sidebar overlapping with notice banners and misjudged folder navigation.
- Occasional empty title in the window title bar and missing full-path tooltip on hover.

> Questions? Join QQ group: 1035294939
