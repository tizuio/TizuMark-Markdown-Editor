# TizuMark 1.2.8 本地修改版 — Windows x64 离线安装包

## 对已经成功编译的工程

关闭 TizuMark，备份源码与用户数据，将补丁 ZIP 解压覆盖工程根目录。双击以下入口之一：

- `build_incremental.bat`：常用，复用 npm 依赖和 Rust 编译缓存；Rust 强制离线，npm 缺失时从缓存优先修复。
- `build_full.bat`：全量重新编译，重新安装锁定的 npm 依赖，清除且重建本工程 Rust target。保留全局 npm/Cargo/NSIS/WebView2 下载缓存；缓存不足时允许联网。

无需输入命令。两个入口完成后均显示结果、保留终端窗口。全量会删除 target 中原有的旧编译产物，先备份需要保留的安装文件。

构建结束后，将 src-tauri\target\release\bundle\nsis\ 中的 *-setup.exe 单独复制到目标电脑安装。预期文件名 TizuMark_1.2.8_x64-setup.exe，以实际输出为准。版本化便携 EXE 仍由 postbuild 生成。

## 本次修改

- Rust 全局导航守卫改用已锁定的 open 5.3.5 的 that_detached API，消除 Shell::open 弃用调用，不屏蔽警告。保持协议检查及前端 Shell IPC 不变。
- Tauri NSIS 安装包，当前用户安装、中文/英文/西班牙语安装向导、开始菜单项、卸载注册、Markdown/MMD 文件关联。
- 内嵌 Microsoft WebView2 离线安装器，目标系统缺少 WebView2 时静默安装，不必在线下载运行时。
- STATIC_VCRUNTIME=true 静态链接 VC runtime（Tauri CLI 支持）；不要求目标电脑安装 Rust、Node.js、Visual Studio、Git 或开发 SDK。
- 保留 Mermaid 12 / flowchart 围栏和插入菜单 / mmd 文件支持；保持版本号与原应用标识，原安装可能被覆盖。备份配置与笔记，避免误覆盖官方版。
- 本地修改版未提供代码签名；Windows SmartScreen 可能提示未知发布者。仅从可信来源安装。

首次打包机器仍需联网下载 NSIS 及 WebView2 离线安装文件。安装包体积预计比普通包增加约 127 MB（实际随运行时调整）。支持目标为 Windows 10/11 x64，并满足 WebView2 系统要求；企业策略可能仍要求管理员授权。

## 验收

当前 Linux 环境仅可进行源代码、配置及前端测试，没有生成 Windows 安装器或执行 Windows 原生验证。请使用干净 Windows 10/11 x64 虚拟机，断网且未安装开发工具、最好尚未安装 WebView2 Runtime，验证：
1. 安装包可正常运行，缺少的 WebView2 安装成功。
2. 开始菜单启动，Markdown、Mermaid 12、flowchart 围栏、插入菜单和 mmd 打开/保存正常。
3. 外链在系统浏览器打开，应用窗口不跳转。
4. 在 Windows 已安装应用列表正常卸载。
5. 编译输出不再有 src/lib.rs 中 Shell::open 弃用警告；如有其他警告，需结合实际日志检查。
