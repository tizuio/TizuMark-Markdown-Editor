## ⬇️ 下载

> **🏆 推荐大多数用户选择：** [⬇ TizuMark_1.2.8_x64-setup.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.2.8/TizuMark_1.2.8_x64-setup.exe)
>
> **🛠 企业/批量部署：** [⬇ TizuMark_1.2.8_x64_en-US.msi](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.2.8/TizuMark_1.2.8_x64_en-US.msi)
>
> **📦 绿色版（免安装）：** [⬇ TizuMark_1.2.8_x64.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.2.8/TizuMark_1.2.8_x64.exe)

### 三种安装包说明

| 安装包 | 适用人群 | 特点 |
|--------|---------|------|
| ⭐ **NSIS 安装包 (.exe)** — **推荐** | 绝大多数 Windows 用户 | 传统的 setup 向导安装，支持自定义安装路径、创建桌面快捷方式、自动注册文件关联。双击即装，即装即用。 |
| **MSI 安装包 (.msi)** | 企业 IT 管理员、需要批量部署的用户 | 标准的 Windows Installer 格式，支持组策略推送、静默安装（msiexec /i TizuMark_1.2.8_x64_en-US.msi /qn）、适合企业环境集中管理。 |
| **绿色版 (.exe)** | 追求便携的用户 | 单文件免安装，解压即用，适合 U 盘携带、临时使用，不写注册表。 |

---

## ✨ v1.2.8 更新内容

### 新增

- KaTeX 命令补全：输入 \ 唤起近千条命令候选，分式、根号、希腊字母、求和等高频命令优先，Tab 跳参数占位符；补全项自带所需参数，避免裸用报错导致公式标红
- 按文件夹独立会话：每个工作区文件夹分别记忆标签页与侧边栏展开状态
- 新建文件同名防覆盖：自动改名并同步标签，磁盘写入失败保留正在编辑的内容
- 设置项新增「源码模式预览默认折叠」

### 改进

- 数学公式密集文档渲染提速：公式占位还原改为单趟正则扫描，不再逐占位符全文遍历
- 非 Markdown 文件在源码模式单栏占满，不再留空白预览栏；纯文本零语法高亮
- KaTeX 补全菜单按高频 + 分类排序，常用命令排在最前，前缀过滤同样高频优先

### 修复

- 多窗口「在新窗口打开 / 移动到新窗口」不再加载失败，加载失败页也能正常关闭
- 新建文件真机同名防覆盖失效（路径判定未识别 Rust 目录列表返回）
- 底部红条（ResizeObserver 循环良性通知）叉不掉
- 实时预览报错与外链跳转、分屏后留白
- 无占位符命令补全后按回车菜单不消失

> 使用中遇到问题欢迎加 QQ 群：1035294939

---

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
