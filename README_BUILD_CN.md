# TizuMark — Mermaid 12 / MMD 本地测试工程

基于上游 [TizuMark-Markdown-Editor](https://github.com/tizuio/TizuMark-Markdown-Editor) master 提交
`5ec9f838598a1ecafb4f11e0ae8e63e398ba4ee4`，应用版本保持 1.2.8（本地修改版，非官方发行）。
遵循上游 GPL-3.0，LICENSE、完整前端/Rust 源码及两个锁文件随工程保留。

## 1. Windows 构建环境（x64）

- Windows 10/11，Microsoft Edge WebView2 Runtime（运行时）。
- Node.js 24 LTS（也可使用 >=22.13.0 的 22 LTS），npm。
- Git for Windows。
- Rust stable，默认目标 `x86_64-pc-windows-msvc`；如需切换：
  `rustup default stable-x86_64-pc-windows-msvc`。
- Visual Studio 2022 Build Tools：勾选「使用 C++ 的桌面开发」、MSVC 工具集、Windows SDK。
- 首次构建需要联网访问 npm registry、crates.io 及 GitHub（上游 Cargo.lock 中包含 Git 依赖）；首次安装包构建还需要下载 NSIS 工具及 WebView2 离线安装文件。
- 解压到短英文路径，例如 `D:\Build\TizuMark`，避免长路径和特殊字符。

## 2. 直接运行

解压到工程目录后，直接双击下列两个批处理之一，不需要打开 CMD 或输入命令：

| 文件 | 用途 |
|---|---|
| `build_incremental.bat` | **日常推荐**：保留 Rust target 和现有正确 npm 依赖，Cargo 离线增量编译 |
| `build_full.bat` | 首次构建/依赖异常/希望从零重新编译：按锁文件重装 npm 依赖、清理本工程 Rust target，保留全局下载缓存 |

两个脚本均生成绿色 EXE 和 NSIS x64 离线安装包（含 WebView2 Runtime）；完成或失败均保留窗口，显示结果后按任意键退出。

- 绿色版：`src-tauri/target/release/TizuMark_1.2.8_x64.exe`
- 安装包：`src-tauri/target/release/bundle/nsis/TizuMark_1.2.8_x64-setup.exe`

增量构建检查已有依赖是否与 package-lock.json 一致；一致时不执行 npm ci，仅从本地依赖刷新 vendor 资产。缺失或变化时自动尝试 npm ci --prefer-offline（优先缓存，缺少资源时联网）。Cargo 增量模式强制离线；若提示缺少 Cargo 缓存，则双击 build_full.bat。

全量构建不删除 Cargo/npm 下载缓存、Rust 工具链、NSIS/WebView2 缓存、源码或用户文档，但清理本工程 target 中的旧编译产物，请先备份需要的旧 EXE/安装包并关闭正在运行的软件。

兼容旧入口：`build_windows.bat`、`build_installer.bat` 默认增量安装包模式；此外保留 `build_windows.bat dev`、`build_windows.bat test`、`build_windows.bat portable`。

测试版保留原应用标识和版本号，已有应用的配置可能共用。建议先备份原安装及用户配置，
优先用独立 EXE 测试，不要同时运行原版与测试版。官方更新入口默认停用，防止覆盖修改版；
未改动上游其他主题或编辑功能。安装器关联扩展名，Windows 默认打开方式仍由用户选择。

## 3. 新增 Markdown 围栏

在工具栏「结构插入 → Flowchart 流程图」即可插入横向流程图模板；右键菜单、
输入 `/flowchart` 的快捷插入和快捷键设置也提供该项。原 Mermaid 图表菜单保留。

完整写法：

````markdown
```flowchart
flowchart LR
    A["SYNC0"] --> B["计算"] --> C["发送"]
```
````

省略 flowchart 关键字，只给方向：

````markdown
```flowchart
LR
    A --> B --> C
```
````

省略方向，默认 TD：

````markdown
```flowchart
    A --> B
    B --> C
```
````

三种围栏写法都只在渲染时转换，不改 Markdown 文本。原 `mermaid` 围栏和 `mmd` 围栏也支持；
后二者需要包含完整的 Mermaid 图定义。

## 4. .mmd / .mermaid 文件

打开普通的纯文本文件，例如 `examples/mermaid/01_250us_flowchart.mmd`。
文件首行可以是 `flowchart LR`，也可以以 YAML frontmatter 开始。不需要 Markdown 围栏。
默认进入源码 + 图形分屏，也可切到纯图形阅读；所见即所得仅保留给 Markdown。
Ctrl+S 保存的是原始图源码（沿用上游 CRLF/LF 归一化，不承诺字节级保留原编码）。
文件选择、文件树、拖放/最近文件/会话恢复沿用原程序的打开链路，已将扩展名加入分类及 Windows 文件关联。
另存为可选 Mermaid 类型。文件内容不自动做 MD/MMD 格式互转。
源码编辑暂用纯文本模式，未新增 Mermaid 专属语法高亮。

## 5. ELK 和 Mermaid 12

依赖精确锁定：`mermaid@12.4.1`、`@mermaid-js/layout-elk@1.0.2`。
ELK 推荐配置：

```yaml
---
config:
  layout: elk
---
```

Mermaid 12 已移除部分旧的 defaultRenderer 配置，旧文档应迁移为 layout。
Mermaid 12 的步进动画 SVG 已测试；示例中 stepNumbers 的徽章未在本次测试布局中出现，
因此不承诺所有新视觉效果/布局均能完全显示。参考官方文档：https://mermaid.js.org/syntax/flowchart

## 6. 测试

直接测试：
- `examples/mermaid/01_250us_flowchart.mmd`：250 µs 周期横向分组、节点新形状、ELK、颜色。
  该示例是示意图，非机台实际测量数据。
- `examples/mermaid/02_v12_edge_steps.mmd`：12.3+ edge step 语法。
- `examples/mermaid/03_markdown_fences.md`：旧 Mermaid 围栏、完整/简写 flowchart、mmd 围栏。
- `test/mermaid-mmd.test.cjs`：分类、打开、读写原始源码、视图切换、围栏归一化。
- `test/mermaid-browser-smoke.html`：使用真实离线渲染引擎检查 SVG 和动画节点；
  npm ci 后，在根目录用 `python -m http.server 8080` 启动静态服务器，
  用浏览器打开 http://localhost:8080/test/mermaid-browser-smoke.html 检查 PASS。

Windows 验收建议：逐个打开上述三个示例、修改节点文本验证实时预览、保存关闭重新打开、
明暗主题切换、从大图导出 PDF/PNG/HTML/DOCX（导出仍走原有管线，未逐项真机验证）。

本次实际验证环境为 Linux + Node 24 + Chromium，不含 Windows MSVC / WebView2，因此
未生成或运行 Windows EXE/安装包；需在 Windows 执行构建命令完成原生验收。

## 多文档 UI 更新（已成功编译的 Windows 工程）

先关闭应用，备份源码，将补丁直接解压覆盖原工程根目录。保留 node_modules 及 src-tauri/target，双击 build_incremental.bat 即可。需要彻底重新编译时改为双击 build_full.bat。安装包与绿色 EXE 输出路径见上文。

测试多文档 UI 功能，可执行 `node --test --test-concurrency=1 test/document-navigation.test.cjs`；构建脚本测试见 `test/build-deps.test.cjs`。
