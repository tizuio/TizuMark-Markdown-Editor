## ⬇️ 下载

> **🏆 推荐大多数用户选择：** [⬇ TizuMark_1.2.9_x64-setup.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.2.9/TizuMark_1.2.9_x64-setup.exe)
>
> **🛠 企业/批量部署：** [⬇ TizuMark_1.2.9_x64_en-US.msi](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.2.9/TizuMark_1.2.9_x64_en-US.msi)
>
> **📦 绿色版（免安装）：** [⬇ TizuMark_1.2.9_x64.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.2.9/TizuMark_1.2.9_x64.exe)

### 三种安装包说明

| 安装包 | 适用人群 | 特点 |
|--------|---------|------|
| ⭐ **NSIS 安装包 (.exe)** — **推荐** | 绝大多数 Windows 用户 | 传统的 setup 向导安装，支持自定义安装路径、创建桌面快捷方式、自动注册文件关联。双击即装，即装即用。 |
| **MSI 安装包 (.msi)** | 企业 IT 管理员、需要批量部署的用户 | 标准的 Windows Installer 格式，支持组策略推送、静默安装（msiexec /i TizuMark_1.2.9_x64_en-US.msi /qn）、适合企业环境集中管理。 |
| **绿色版 (.exe)** | 追求便携的用户 | 单文件免安装，解压即用，适合 U 盘携带、临时使用，不写注册表。 |

---

## ✨ v1.2.9 更新内容

### 新增

- 标签页列表面板：点标签栏列表按钮或 Ctrl+Shift+B 打开，按文件名/目录模糊搜索、↑↓+Enter 键盘切换，行内 × 直接关闭，悬停显示完整路径
- 选中内容字数统计：编辑器与预览区选中文本时，状态栏显示「选中字数」，多选显示处数
- 插入链接对话框新增协议下拉框（http / https 自绘下拉）
- 正文边距可自定义（并入最大宽度设置，窗口过窄自动收敛）

### 改进

- 标签页拖拽全面重构：拖动跟手不抖、落点虚线框指示、松手丝滑落位；拖出标签栏松手即开新窗（Chrome 同款，默认复制、Ctrl+拖拽移动）
- 暗色模式启动首帧防闪，不再白屏闪烁
- 导出过程中 loading 顶栏保持可用

### 修复

- 跨文档链接「文件.md#锚点」不再把锚点拼进文件名：中文等非 ASCII 文件名可正常打开，并自动定位到对应标题
- 中文输入法首次敲空格无法上屏（组合输入期跳过重置）
- 窗口移动/缩放后输入法候选框错位（按编辑器位置重新锚定）
- 反复切换视图后定位跳变：折叠预览栏按阅读锚点还原位置
- 窗口重载后阅读位置保持，实时预览遮罩失效修复
- 行内公式中的「|」不再误判为表格列分隔符
- KaTeX 补全无占位符可跳时 Tab 不再全局失效
- PDF 导出后代码块字体变化（导出时重注入字体）

> 使用中遇到问题欢迎加 QQ 群：1035294939

---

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
