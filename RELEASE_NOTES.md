## ⬇️ 下载

> **🏆 推荐大多数用户选择：** [⬇ TizuMark_1.3.0_x64-setup.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.3.0/TizuMark_1.3.0_x64-setup.exe)
>
> **🛠 企业/批量部署：** [⬇ TizuMark_1.3.0_x64_en-US.msi](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.3.0/TizuMark_1.3.0_x64_en-US.msi)
>
> **📦 绿色版（免安装）：** [⬇ TizuMark_1.3.0_x64.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v1.3.0/TizuMark_1.3.0_x64.exe)

### 三种安装包说明

| 安装包 | 适用人群 | 特点 |
|--------|---------|------|
| ⭐ **NSIS 安装包 (.exe)** — **推荐** | 绝大多数 Windows 用户 | 传统的 setup 向导安装，支持自定义安装路径、创建桌面快捷方式、自动注册文件关联。双击即装，即装即用。 |
| **MSI 安装包 (.msi)** | 企业 IT 管理员、需要批量部署的用户 | 标准的 Windows Installer 格式，支持组策略推送、静默安装（msiexec /i TizuMark_1.3.0_x64_en-US.msi /qn）、适合企业环境集中管理。 |
| **绿色版 (.exe)** | 追求便携的用户 | 单文件免安装，解压即用，适合 U 盘携带、临时使用，不写注册表。 |

---

## ✨ v1.3.0 更新内容

### 新增

- 文件目录拖拽插入：按住图片或 md 文件拖到编辑器，源码模式按落点精确插入图片引用 ![名](相对路径)，md 文件插入跨文档跳转链接 [名](相对路径)；实时预览模式插入到当前光标处；悬停有 copy 光标与描边落点提示，直接引用原位置不复制文件
- 记住上次视图：关闭软件时是什么视图（阅读/源码/实时预览），下次打开直接还原，无需每次重新切换
- 顶栏未保存徽章：文件有未保存修改时，顶部文件名旁显示醒目红色「未保存」标识（轻微脉冲提醒），与标签页 * 同语义，保存后消失
- 视图切换按钮显示当前模式名：按钮文字跟随当前视图（阅读/源码/实时预览）三语同步，一眼可见所在模式

### 改进

- GitHub CI 拉全历史与 tags，消除发布提交单独推送时测试误报

### 修复

- 大文档虚拟预览下，点击目录/文内锚点/跨文档「文件.md#锚点」时目标标题不在当前预览窗口会静默失败，现自动重定位预览窗口并滚动到目标（PR #126 by BalderSKY，fixes #124）
- 打开软件时视图切换下拉框默认展开，恢复为默认收起

> 使用中遇到问题欢迎加 QQ 群：1035294939

---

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
