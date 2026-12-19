# 测试记录

- 基线：5ec9f838598a1ecafb4f11e0ae8e63e398ba4ee4，应用 1.2.8
- Linux / Node.js v24.24.0 / npm 11.21.3
- Mermaid 12.4.1，ELK 1.0.2

| 项目 | 结果 |
|---|---|
| npm ci（含 prepare、重新生成 vendor） | PASS |
| npm run build-frontend | PASS |
| npm run check（含上游 IME 全局白名单小修） | PASS |
| 相关模块回归测试 | 10/10 测试文件 PASS |
| 新增 MMD + 围栏 + 保存 + 菜单 | 4/4 PASS |
| 结构菜单、快捷键、斜杠命令和排序回归 | 4/4 测试文件 PASS（slash 18/18，slash-order 16/16） |
| Chromium 实际 SVG：ELK 明/暗、V12 步进动画明/暗、Markdown 五图 | 9 个图通过 |
| Windows 原生 WebView2、安装器与 EXE | 未执行（当前环境无 Windows/MSVC/Rust） |

已实际检查 V12 动画 SVG 的三组 edge-step-dot；stepNumbers 的徽章未出现，不承诺该视觉特性。
导出复用现有应用路径，但未对四种导出格式做 Windows 真机验收。
本轮未执行全量上游测试套件。

## 离线安装包修改补充验证

- npm run check：通过。
- Tauri CLI 2.11.3 JSON schema 配置检查：通过。
- Cargo.toml / Cargo.lock TOML 结构及 open 版本锁定一致性检查：通过。
- node --test test/installer.test.cjs test/external-link-browser.test.cjs test/capabilities.test.cjs：13/13 通过。
- 未运行 Windows Rust 编译，未生成或测试 Windows NSIS 安装包。需用 Windows 主机进行最终验收。

## 多文档 UI 更新验证

- npm run check：通过。
- document-navigation 新增 4 个行为测试：全部通过，包括同名文档完整路径、搜索与切换、单文档撤销历史隔离、模式按钮位置、SVG 查看器还原/最大化与关闭。
- 相关 9 个测试文件回归通过（app-tabs、empty-tabs、tab-detach、tab-drag、tab-rename、view-mode-wysiwyg、wysiwyg-tab-switch、document-navigation、lightbox-theme）；后续新增浮动查看器时重新执行查看器与图表点击测试，10/10 通过。
- Chromium 1200×800、900×700：活动长标签全宽可见、标题栏按空间切换完整路径/文件名、状态栏与图片显示区分离。
- 未运行 Windows 原生构建与 WebView2 真机测试。
- Chromium 浮动查看器验证：900×700 窗口还原为 630×490；拖动顶栏由 (135,105) 移动到 (190,150)；再最大化恢复 900 像素宽、关闭按钮正常关闭。顶栏与底栏均不覆盖图片区域，浮动窗之外背景文档可点击。

## 双击编译脚本验证

- 本地真实 node_modules 锁文件与已安装版本校验通过，能够直接接纳已有 npm ci 缓存。
- build-deps / installer 两个文件的 6 个测试通过（缓存命中、缺失/版本/完整性不匹配，Windows 特定可选依赖，双击入口退出码、全量清理范围及安装包配置）。
- Linux 上未执行 Windows CMD 或 Rust/NSIS 编译，仍需 Windows 主机双击验证。
