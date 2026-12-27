## ⬇️ 下载

> **🏆 推荐大多数用户选择：** [⬇ TizuMark_1.4.0_x64-setup.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.4.0/TizuMark_1.4.0_x64-setup.exe)
>
> **🛠 企业/批量部署：** [⬇ TizuMark_1.4.0_x64_en-US.msi](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.4.0/TizuMark_1.4.0_x64_en-US.msi)
>
> **📦 绿色版（免安装）：** [⬇ TizuMark_1.4.0_x64.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.4.0/TizuMark_1.4.0_x64.exe)

### 三种安装包说明

| 安装包 | 适用人群 | 特点 |
|--------|---------|------|
| ⭐ **NSIS 安装包 (.exe)** — **推荐** | 绝大多数 Windows 用户 | 传统的 setup 向导安装，支持自定义安装路径、创建桌面快捷方式、自动注册文件关联。双击即装，即装即用。 |
| **MSI 安装包 (.msi)** | 企业 IT 管理员、需要批量部署的用户 | 标准的 Windows Installer 格式，支持组策略推送、静默安装（msiexec /i TizuMark_1.4.0_x64_en-US.msi /qn）、适合企业环境集中管理。 |
| **绿色版 (.exe)** | 追求便携的用户 | 单文件免安装，解压即用，适合 U 盘携带、临时使用，不写注册表。 |

---

## ✨ v1.4.0 更新内容

### 新增

- 灯箱缩放控制：点击预览区图片或 Mermaid 图打开灯箱后，新增「缩小 / 放大 / 适应宽度 / 100% 原始尺寸 / 适应窗口」五个按钮与实时百分比显示，极端宽高比的图表（如几十个节点的横向流程图）一键恢复可读；滚轮改为乘法缩放（放大快缩小慢），支持键盘 + / - / 0 快捷缩放，已到位的按钮自动置灰
- 导出结果弹框：HTML / DOCX / PNG / PDF 导出完成后弹框显示导出文件路径，一键「打开所在文件夹」；导出失败时明确显示失败原因，不再一闪而过的提示
- 外部修改自动重载（默认关闭，设置中开启）：文件被其他程序修改并保存后自动重新加载，有未保存修改的标签页会提示确认，不会丢改动
- 表格行列增删全入口：主菜单、源码表格右键、实时预览表格右键均可插入/删除行与列
- 表格长内容自动换行（默认开启，设置中可关）：长文本列不再把表格撑出屏幕

### 改进

- 视图切换改回常驻三标签（阅读 / 源码 / 实时预览）一次点击直达，顶栏收窄至 32px，文件路径智能折叠、悬停显示完整路径
- 搜索清空输入即去掉全文高亮，新增清空按钮，当前匹配与其它匹配配色区分

### 修复

- 极端宽高比的 Mermaid 图打开灯箱后缩成一条细线、文字不可读（按 viewBox 真实尺寸显示修复）
- 侧栏与提示横幅重叠、文件夹跳转误判
- 窗口标题栏偶发空标题、悬停不显示完整路径

> 使用中遇到问题欢迎加 QQ 群：1035294939

---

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
