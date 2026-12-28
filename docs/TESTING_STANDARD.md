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
| 侧边栏收缩钮跟随 | 真实拖动 `#outline-resizer` 与点击收缩/展开后同帧采样：`#sidebar-float-btn` 左缘与侧边栏右缘差 ≤1px（按钮 `left` 全局无缓动） | 拖动与点击收缩跟随滞后 |
| 深色模式导出弹框 | 深色主题下 `exportHTML` 结果弹框出现时 `data-theme=dark` 且 body 背景为深色（无白闪） | #137 |
| 深色模式导出进行中 | 导出遮罩出现时顶栏与遮罩均保持深色（顶栏固化当前主题，不跟随 html 切亮变白条） | #137 |
| 外部修改横幅 | 文件被外部改内容后点「重新加载」消失，且跨过 1.5s 轮询不复现 | #135 |
| 文件缺失横幅 | 文件被移走/删除后横幅为「保留在标签栏/关闭标签页」且标签标红；关闭需二次确认（取消保留、确认移除）、保留后保存须另存为、移回弹「已恢复」横幅；全部关闭为一次批量确认 | #135 交互优化 |
| 自定义字体 | `--font-preview`、预览计算字体、导出字体栈均含用户自定义字体 | #136 |
| 键盘输入与预览 | 真实键盘输入 Markdown → `#preview h1` 渲染对应标题 | 冒烟 |
| 主题切换 | 亮/暗切换后 `data-theme` 与 body 计算背景色同步变化 | 冒烟 |
| 核心面板与导出弹框 | 侧边栏/文件树/大纲/预览真实宽度 >0；导出结果弹框可真实点击取消关闭 | 冒烟 |
| 实时预览激活态样式 | 明暗主题下激活 tab 为中等淡强调底（alpha 0.1~0.3）+ 实线强调色描边（alpha ≥0.95）、无 beta 角标、文字对比度 ≥3.5:1 | 蓝色大色块 / beta 看不清 / 激活态不显眼 |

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
| 7b | #135 文件缺失横幅 | 真移走文件 → missing 横幅与红色标签 → 点「保留」撤横幅但保留红标 → 移回并改内容 → recovered 横幅 → 点「重新加载」更新内容 |
| 8 | 跨文件搜索 | 真 Rust `search_files` + `search_in_files` 命中磁盘内容 |
| 9 | #134 侧边栏收缩 | 真实像素宽度 ≤1px / 重开 ≥230px |
| 10 | #137 深色模式导出顶栏与弹框 | 导出进行中顶栏/遮罩为深色 + 弹框期间 `data-theme=dark` + body 计算背景色为深色 |
| 11 | #136 自定义字体 | `--font-preview` 与预览计算字体同步 |
| 12 | 四种导出真落盘 | HTML/DOCX/PNG 真文件生成，PDF 走真 Rust `print_to_pdf` 且 `%PDF` 头有效 |
| 13 | 侧边栏收缩钮跟随 | 真窗口拖动 `#outline-resizer` 及点击收缩/展开后同帧采样，收缩按钮与边框差 ≤1px |

新增核心功能或修复线上 bug 时，同步扩充本清单与脚本用例。

## 5. 历史漏测复盘（经验教训）

### #134 侧边栏收不起来（v1.4.0 线上）

- **现象**：点击「切换侧边栏」按钮，左侧栏不收起。
- **根因**：`applySidebarState`（`7b79002`）在展开态写入 inline `min-width: 230px`；`toggleSidebar` 收起只清 `style.width`，没清 `style.minWidth`。inline 样式优先级高于 `.outline-sidebar.hidden { min-width: 0 }`，因此 `hidden` 类挂上了、CSS 宽度仍被钳在 230px。
- **为什么全量测试没发现**：`test/sidebar-split.test.cjs:858` 有专门用例，但只断言 `sidebar.classList.contains('hidden')` 与 `settings.sidebarHidden`；212 个测试文件中仅 11 个跑真实浏览器，jsdom 无 CSS 布局引擎，无法暴露 inline 优先级冲突。
- **教训**：涉及显示/隐藏、宽度、折叠、溢出的功能，E2E 必须断言真实像素宽度；只断言 class 等于没测。

### #135 外部修改横幅消不掉 / 文件缺失误报为「外部修改」

- **根因（两层）**：① 文件被移走后 `fileMeta=null`，点「重新加载」走 `reloadTabFromDisk` 读盘抛 `E_NOT_FOUND`，catch 只报错误，不清 `pendingExternalChange`、不刷 `fileMeta` → 1.5s 轮询重新入队；② 更深层是「内容被外部修改」与「文件被移动/删除」共用 `pendingExternalChange` + 同一条横幅，导致缺失时被误报「文件已在外部被修改」、点「重新加载」只清标记什么也没做、标签仍指向失效路径且「定位到当前文件」报找不到。
- **定稿口径（2026-12-28）**：拆为两套状态——`pendingExternalChange`（外部修改）与 `fileMissing` + `_missingQueue`（移动/删除）。缺失横幅按钮为「保留在标签栏 / 关闭标签页 / 全部保留 / 全部关闭」；保留后标签标红、可编辑、保存须另存为（不写回失效原路径）；文件移回或重建时弹「文件已恢复，是否重新加载？」横幅；自动重载对缺失文件不生效；会话恢复遇缺失路径同口径处理。
- **关闭二次确认（2026-12-28 二轮，用户反馈点 X 直关丢内容）**：缺失标签的内容只存在于内存，关闭即无法找回——X / 中键 / 右键菜单 / 横幅「关闭标签页」一律经 `closeTab` 二次确认（取消保留、确认移除）；「全部关闭」「关闭其他」「全部关闭标签」合并为一次批量确认；已修改标签仍走原保存询问（含强制另存为）不重复弹框。验证方式：jsdom 桩 `showConfirmDialog` 断言取消/确认两路 + 真实浏览器点击 `#confirm-dialog-confirm/cancel`。
- **软件内移动误报缺失（2026-12-28 三轮，真机 screenshot → 根目录必现）**：两层根因——① 1.5s 轮询按 `tab.filePath` 发 `fileMeta`，await 期间软件内移动把路径换到新位置 → 旧路径的过期结果 `null` 被当成缺失（修复：轮询记录发出时的路径，await 返回后若 `tab.filePath` 已变则整条作废）；② **主因**：经 OS 入口打开的 tab 路径是反斜杠 Windows 写法，与文件树正斜杠 `clip.path` 精确匹配失败 → 移动/重命名/删除后标签不跟随 → 旧路径真缺失弹横幅（修复：三处 tab 匹配统一走 `_pathKey`，注释本就写明「直接用字符串相等判断会漏」）。教训：**同一文件经不同入口打开后路径写法可能不同（\ vs /、大小写），所有 tab 路径匹配必须走 `_pathKey` 统一口径**；软件内移动成功反馈维持状态栏（toast 按用户要求撤掉）。验证：jsdom 反斜杠同步用例 + 真浏览器 E2E 全链路（内存 FS + movePath，跨轮询断言无横幅）。
- **教训**：轮询 + 用户操作并发的状态机必须在真实页面里点按钮并跨过至少一轮轮询验证；语义不同的外部事件（内容变更 vs 路径失效）不得复用同一状态标记与按钮文案，否则「提示消失」掩盖「功能不可用」。

### #136 自定义字体在 PDF/PNG 导出丢失

- **根因**：`applyCustomFonts` 只设 `#preview.style.fontFamily`，未同步 `--font-preview`；`styles.css` 大量正文规则用 `var(--font-preview)`。导出容器不带该内联样式，PNG/PDF 主路径回退系统字体。
- **教训**：CSS 变量是跨「编辑态 / 预览态 / 导出态」的隐式契约，字体一类全局设置必须同步变量并在各导出链路显式注入。

### #137 深色模式导出期间变浅色

- **根因（三层）**：① HTML/DOCX/PNG 的 `finally` 里先 `await showExportResultDialog()` 再 `_leaveLightExport()`，弹框期间 `data-theme` 仍是 `light`；② `_leaveLightExport()` 还原主题时先移除禁过渡样式，body 的 `background-color .3s` 过渡在弹框出现瞬间仍显示浅色并渐变回深色（真机白闪）；③ **导出进行中**：`_showExportOverlay()` 已把当前主题固化到遮罩自身，但抬升到遮罩之上的 `header.header`（z-index 10002）未固化，跟着 `_enterLightExport()` 切亮的 `html` 变白条，形成「顶部白、下方深」撕裂。
- **为什么 jsdom 没拦住**：jsdom 不计算 CSS 过渡与 CSS 变量作用域，`data-theme` 断言通过即误判正常；**真实浏览器 E2E 的计算背景色断言才抓出第二、三层白闪**。
- **教训**：所有视觉一致性问题（主题、过渡、白闪）必须用真实浏览器计算样式验证；禁过渡样式必须在主题属性还原并强制 reflow 之后才移除；**凡是浮在导出遮罩之上的 UI 层（顶栏等），必须与遮罩一起固化当前主题，退出时成对撤销**。

## 6. 维护要求

- 平时开发：修改 `src/modules/layout.js`、`export.js`、`notify.js`、`font.js`、`styles.css` 等影响 UI 的模块时，先跑 `npm run test:e2e`，再跑对应 L1 目标测试。
- 每修一个线上 bug：先在 `playwright-e2e.test.cjs` 写一条**在旧代码上必然失败**的用例，再改实现，最后确认新用例通过（防止「测试只是陪跑」）。
- 新增导出入口、主题、侧边栏交互、Rust IPC 命令时，同步更新第 3 节与第 4 节场景清单，不允许只加 L1 断言；发版前用 `npm run test:release-full` 真前后端验证。
