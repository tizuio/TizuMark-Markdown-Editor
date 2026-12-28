# TizuMark 测试规范与经验教训

> 2026-12-28 因 v1.4.0 连续出现 #134–#137（侧边栏收不起、外部修改横幅消不掉、自定义字体导出丢失、深色模式导出弹框变浅色）而制定的强制规范。
> 2026-12-28 用户拍板两级制度：**平时开发走路线 A（快速目标测试 + 真浏览器 E2E）；发版前全量必须真前端 + 真 Rust 后端 + 真磁盘，完全模拟用户真实使用。**
> 核心结论：**jsdom 全绿不等于应用可用；TauriMock 全绿也不等于前后端可用。**

## 1. 分层策略与两级运行入口

| 层 | 文件 / 入口 | 能证明什么 | 不能证明什么 |
|---|---|---|---|
| L1 单元与契约 | `test/*.test.cjs`（jsdom，约 200 文件） | 纯函数、数据流、事件接线、静态契约 | 任何 CSS 布局、优先级、过渡、真实输入/点击结果；**不得作为「功能可用」证据** |
| L2 真实浏览器 E2E（日常 A） | `test/browser/*.test.cjs`，主力 `test/browser/playwright-e2e.test.cjs` | 真实渲染宽度、计算样式、真实点击/键盘、跨帧状态 | 不覆盖 Rust 原生后端与真实磁盘（`TAURI_MOCK` 模拟 IPC） |
| L3 发版前全量真前后端 | `scripts/release-full-e2e.cjs`（`npm run test:release-full`） | 真 `npm run dev` + 真 Rust 后端 + 真 WebView2 + 真磁盘 + 真导出落盘，模拟用户全流程 | 原生文件保存对话框由 IPC 桩代替，需发版人工抽检 |
| WYSIWYG 专项 | `scripts/wysiwyg-browser-check.mjs` | 阅读模式与所见即所得像素级对比（Edge/WebView2 同引擎） | 仅 WYSIWYG 场景 |

```bash
# 平时开发（路线 A）：只跑改动相关的目标文件（遵守「不自行跑全量」红线）
node scripts/run-tests.cjs sidebar-split.test.cjs file-watcher.test.cjs

# 平时开发：涉及 UI / 主题 / 交互 / 导出改动，必须追加真实浏览器 E2E（dev-server + TauriMock）
npm run test:e2e

# 发版前全量（用户主动发起）：L1+L2 全量 + L3 真前后端全流程
npm run test:release          # = npm test && npm run test:release-full
```

## 2. 断言准则（强制）

- **允许**：`getBoundingClientRect().width`、`getComputedStyle(el).backgroundColor/fontFamily`、`page.click()`、`page.keyboard.type()`、`data-theme` 与真实计算样式联动断言。
- **禁止作为「功能可用」的唯一证据**：`classList.contains('hidden')`、inline style 字符串、对源码做正则/字符窗口匹配。这类断言只能作为补充接线检查。
- **等待真实过渡**：`body` 有 `background-color .3s` 过渡，主题切换后需 `waitForTimeout(400)` 再取计算背景色，否则会拿到渐变中间态（白）导致误判。
- **真实浏览器优先 Edge**：`channel: 'msedge'` 与 Tauri WebView2 同引擎；Playwright 的 `waitUntil` 用 `domcontentloaded` + `waitForFunction(() => window.editor && window.editor.preview)`，不用 `networkidle`（应用有长连接会超时）。

## 3. 发版前必测清单（E2E 登记簿）

`test/browser/playwright-e2e.test.cjs` 必须覆盖以下各项；新增核心 UI 行为或修复线上 bug 时同步扩充：

| 项 | 验证内容 | 对应回归 |
|---|---|---|
| 侧边栏收缩 | 真实点击把手后 `#outline-sidebar` 宽度 ≤1px、重开 ≥230px（前置 `applySidebarState` 写 inline min-width） | #134 |
| 深色模式导出弹框 | 深色主题下 `exportHTML` 结果弹框出现时 `data-theme=dark` 且 body 背景为深色（无白闪） | #137 |
| 外部修改横幅 | 文件移走后横幅点「重新加载」消失，且跨过 1.5s 轮询不复现 | #135 |
| 自定义字体 | `--font-preview`、预览计算字体、导出字体栈均含用户自定义字体 | #136 |
| 键盘输入与预览 | 真实键盘输入 Markdown → `#preview h1` 渲染对应标题 | 冒烟 |
| 主题切换 | 亮/暗切换后 `data-theme` 与 body 计算背景色同步变化 | 冒烟 |
| 核心面板与导出弹框 | 侧边栏/文件树/大纲/预览真实宽度 >0；导出结果弹框可真实点击取消关闭 | 冒烟 |

## 4. 发版门禁（真前后端全量）

发版前执行 `npm run test:release`（= `npm test` + `npm run test:release-full`），全部通过才允许发版：

1. `npm test` 全绿：全量 L1 + L2；`run-tests.cjs` 在全量模式下检测不到真实浏览器驱动时**直接失败退出**，不允许输出 SKIP 后假装通过。
2. `npm run test:release-full` 全绿：**真 `npm run dev` + 真 Rust 后端 + 真 WebView2 + 真磁盘**，不是 TauriMock。
   - 原理：以 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222 --remote-allow-origins=*"` 启动真实应用，Playwright `chromium.connectOverCDP` 附着到真实主窗口（微软官方支持的 WebView2 调试方式，零 Rust 改动）。
   - 唯一桩点：initScript 仅拦截 `plugin:dialog|save` 返回用例临时路径，其余 IPC 100% 透传真实 Rust；原生保存/打开文件对话框由发版人工抽检。
   - 禁止降级：连不上 CDP 或 `appDataDir()` 返回桩值直接失败，绝不允许退回 TauriMock 蒙混过关。
   - 前置：先关闭正在运行的 TizuMark 实例（单实例锁 + 端口冲突）；脚本会真实启动 `npm run dev`（可能触发增量编译），需用户授权执行。
3. 发版人工抽检：原生「打开文件 / 另存为」对话框、系统打印机 PDF 回退、更新检查与安装。
4. 发布说明中列出本次新增/修复的 E2E 用例。

### 发版全量真前后端场景登记簿（`scripts/release-full-e2e.cjs`）

| # | 场景 | 真后端 / 真磁盘验证点 |
|---|---|---|
| 1 | 真 Rust IPC 基础命令 | `app_data_dir`、`list_system_fonts`、`generate_toc`、`read_bundled_file` 返回真实系统数据 |
| 2 | 文件读写与元数据 | `write_file`/`read_file`/`file_meta`/`ensure_dir`/`list_dir`，Node 侧比对同一真实磁盘文件 |
| 3 | 文件树增删改移动 | `rename_path`/`copy_path`/`remove_path`，磁盘真实存在性断言 |
| 4 | 工作区打开 | `openFolderPath` + 文件树真实渲染 |
| 5 | 打开文件 + 三视图 + 键盘输入 | `openFilePath` + 真实键盘输入 → 预览渲染 |
| 6 | 保存落盘 | 点 `#btn-save` 走真 Rust `write_file`，磁盘内容含键盘输入 |
| 7 | #135 外部修改横幅 | 外部进程真改盘 → 轮询弹横幅 → 点「重新加载」→ 跨过 1.5s 轮询不复现 |
| 8 | 跨文件搜索 | 真 Rust `search_files` + `search_in_files` 命中磁盘内容 |
| 9 | #134 侧边栏收缩 | 真实像素宽度 ≤1px / 重开 ≥230px |
| 10 | #137 深色模式导出弹框 | 弹框期间 `data-theme=dark` + body 计算背景色为深色 |
| 11 | #136 自定义字体 | `--font-preview` 与预览计算字体同步 |
| 12 | 四种导出真落盘 | HTML/DOCX/PNG 真文件生成，PDF 走真 Rust `print_to_pdf` 且 `%PDF` 头有效 |

新增核心功能或修复线上 bug 时，同步扩充本清单与脚本用例。

## 5. 历史漏测复盘（经验教训）

### #134 侧边栏收不起来（v1.4.0 线上）

- **现象**：点击「切换侧边栏」按钮，左侧栏不收起。
- **根因**：`applySidebarState`（`7b79002`）在展开态写入 inline `min-width: 230px`；`toggleSidebar` 收起只清 `style.width`，没清 `style.minWidth`。inline 样式优先级高于 `.outline-sidebar.hidden { min-width: 0 }`，因此 `hidden` 类挂上了、CSS 宽度仍被钳在 230px。
- **为什么全量测试没发现**：`test/sidebar-split.test.cjs:858` 有专门用例，但只断言 `sidebar.classList.contains('hidden')` 与 `settings.sidebarHidden`；212 个测试文件中仅 11 个跑真实浏览器，jsdom 无 CSS 布局引擎，无法暴露 inline 优先级冲突。
- **教训**：涉及显示/隐藏、宽度、折叠、溢出的功能，E2E 必须断言真实像素宽度；只断言 class 等于没测。

### #135 外部修改横幅消不掉

- **根因**：文件被移走后 `fileMeta=null`，点「重新加载」走 `reloadTabFromDisk` 读盘抛 `E_NOT_FOUND`，catch 只报错误，不清 `pendingExternalChange`、不刷 `fileMeta` → 1.5s 轮询重新入队。
- **教训**：轮询 + 用户操作并发的状态机必须在真实页面里点按钮并跨过至少一轮轮询验证，不能只测单次 `dismissExternalChange` 调用。

### #136 自定义字体在 PDF/PNG 导出丢失

- **根因**：`applyCustomFonts` 只设 `#preview.style.fontFamily`，未同步 `--font-preview`；`styles.css` 大量正文规则用 `var(--font-preview)`。导出容器不带该内联样式，PNG/PDF 主路径回退系统字体。
- **教训**：CSS 变量是跨「编辑态 / 预览态 / 导出态」的隐式契约，字体一类全局设置必须同步变量并在各导出链路显式注入。

### #137 深色模式导出结果弹框变浅色

- **根因（两层）**：① HTML/DOCX/PNG 的 `finally` 里先 `await showExportResultDialog()` 再 `_leaveLightExport()`，弹框期间 `data-theme` 仍是 `light`；② `_leaveLightExport()` 还原主题时先移除禁过渡样式，body 的 `background-color .3s` 过渡在弹框出现瞬间仍显示浅色并渐变回深色（真机白闪）。
- **为什么 jsdom 没拦住**：jsdom 不计算 CSS 过渡，`data-theme` 断言通过即误判正常；**真实浏览器 E2E 的 body 计算背景色断言才抓出第二层白闪**。
- **教训**：所有视觉一致性问题（主题、过渡、白闪）必须用真实浏览器计算样式验证，且禁过渡样式必须在主题属性还原并强制 reflow 之后才移除。

## 6. 维护要求

- 平时开发：修改 `src/modules/layout.js`、`export.js`、`notify.js`、`font.js`、`styles.css` 等影响 UI 的模块时，先跑 `npm run test:e2e`，再跑对应 L1 目标测试。
- 每修一个线上 bug：先在 `playwright-e2e.test.cjs` 写一条**在旧代码上必然失败**的用例，再改实现，最后确认新用例通过（防止「测试只是陪跑」）。
- 新增导出入口、主题、侧边栏交互、Rust IPC 命令时，同步更新第 3 节与第 4 节场景清单，不允许只加 L1 断言；发版前用 `npm run test:release-full` 真前后端验证。
