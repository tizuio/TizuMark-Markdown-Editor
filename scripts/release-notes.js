#!/usr/bin/env node
'use strict';
/**
 * scripts/release-notes.js —— 自动生成 Release Note（单一来源）。
 *
 * ⚠️⚠️ 格式红线（绝对不可更改）⚠️⚠️
 * 发布说明的「骨架」必须与 Gitee 上 v1.2.0 真实发布内容完全一致：
 *   1. `## ⬇️ 下载` + 三行下载链接（版本号随当前版本变化）
 *   2. `### 三种安装包说明` + 三行对比表格（NSIS/MSI/绿色版，文件名随版本变化）
 *   3. `---` 分隔线
 *   4. `## ✨ v<版本> 更新内容` + `### 新增` / `### 改进` / `### 修复` 三个分类小节
 *   5. 尾部 `> 使用中遇到问题欢迎加 QQ 群：1035294939`
 * 只允许变化：版本号、文件名、分类下的条目内容。结构、标题、表格列、说明文字一律不动。
 * 历史教训：曾把 v1.2.1 生成成「自 v1.2.0 起共 N 项提交 + 平铺列表」的自定义格式，
 *           与 v1.2.0 模板不一致被用户纠正。此后任何发布说明必须生成上述模板格式。
 *
 * 用途：每次「打包 / 发布」时，检查「自上次版本发布标签至今」的全部提交，
 *       把每个改动 / 需求用简短语言归纳成发布说明，满足：
 *         - 防止漏掉某次重要提交未写入发布说明；
 *         - release.js / github-release.js 直接 require 本文件取 VERSION 与 notesLines，
 *           保证 Gitee / GitHub 两个平台的发布说明完全一致。
 *
 * 双语：中文全文由本脚本自动生成（下方骨架，红线不可改）；其后紧跟 `---` 分隔线，
 *       再追加英文全文。英文全文来自 release/RELEASE_NOTES_en.md（由 AI 根据中文发布说明生成，
 *       非人工撰写；即原发往 GitHub 的英文说明），下载链接用 Gitee 域名以便 github-release.js 改写。
 *       最终 body = 中文全文 + `\n\n---\n\n` + 英文全文，Gitee / GitHub 两端一致。
 *
 * 版本号来源：package.json（发布前由人工 bump）。
 * 上次发布标签：严格取「小于当前 VERSION」的最大发布 tag（见 lastTag，勿改回 git describe）。
 *
 * 作为主脚本运行（node scripts/release-notes.js）时会把说明写入
 *   release/RELEASE_NOTES_v<VERSION>.md 并打印摘要；
 * 被 require 时只产出内存中的 VERSION / notesLines（供发布脚本使用，不落盘）。
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const RELEASE_DIR = path.join(ROOT, 'release');

function readPkg() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
}
const VERSION = readPkg().version;

function git(args) {
  try {
    return execSync('git ' + args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return '';
  }
}

function cmpVer(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

// 上次发布标签：取「小于当前 VERSION」的最大发布 tag。
// 注意：绝不能用 `git describe --tags --abbrev=0`——它会返回「当前 VERSION 对应的 tag 自身」，
// 导致 0 提交 + "自 X 起" 这种空内容（例如发布 v1.2.2 时它返回 v1.2.2 自身）。
// 必须显式按版本号筛选「小于当前 VERSION 的最大 tag」作为基准，即动态的上一个发布版本。
function lastTag() {
  const all = git('tag --list')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((t) => /^v?\d+\.\d+\.\d+$/.test(t));
  if (!all.length) return '';
  const candidates = all.filter((t) => cmpVer(t, VERSION) < 0);
  if (candidates.length) return candidates.sort(cmpVer).pop();
  // 没有任何更早的发布 tag（首发版本）→ 返回空，让 collectCommits 输出全部提交
  return '';
}

// 收集自 lastTag 至今的提交（仅在 git 仓库内有效）
function collectCommits(sinceTag) {
  const range = sinceTag ? `${sinceTag}..HEAD` : 'HEAD';
  const out = git(`log ${range} --pretty=format:%s`);
  if (!out) return [];
  return out
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

// 把一条提交信息归纳成一句话（去前缀、压缩「代码描述」风格大段）
function summarize(raw) {
  if (!raw) return '';
  let s = raw.replace(/\s+/g, ' ').trim();

  // 1) 去掉常见的 Conventional Commits 类型前缀，但保留中文语义
  s = s.replace(/^(feat|fix|refactor|perf|test|chore|docs|style|build|ci|revert)(\([^)]*\))?\s*[:：]\s*/i, '');

  // 2) 形如「代码描述：【TizuMark】修复 xxx - 点1 - 点2 ...」→ 取第一个「-」之前的主句
  const bulletIdx = s.indexOf(' - ');
  if (bulletIdx > 0 && s.length > bulletIdx + 2) {
    s = s.slice(0, bulletIdx).replace(/代码描述[：:]\s*【[^】]*】\s*/, '');
  } else {
    s = s.replace(/^代码描述[：:]\s*【[^】]*】\s*/, '');
  }

  // 3) 去掉「需求名称：...」「开发进度：...」等尾随元信息
  s = s.replace(/[；;]?\s*(需求名称|开发进度|任务编号|关联)\s*[：:].*$/i, '');

  s = s.trim();
  // 4) 首字母大写更工整
  if (s) s = s[0].toUpperCase() + s.slice(1);
  return s;
}

// ════════════════════════════════════════════════════════════════════
// 发布说明模板 —— 严格对齐 Gitee 上 v1.2.0 的真实发布格式（红线，禁止改结构）
// ════════════════════════════════════════════════════════════════════

function downloadSection() {
  return [
    '## ⬇️ 下载',
    '',
    '> **🏆 推荐大多数用户选择：** [⬇ TizuMark_' + VERSION + '_x64-setup.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v' + VERSION + '/TizuMark_' + VERSION + '_x64-setup.exe)',
    '>',
    '> **🛠 企业/批量部署：** [⬇ TizuMark_' + VERSION + '_x64_en-US.msi](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v' + VERSION + '/TizuMark_' + VERSION + '_x64_en-US.msi)',
    '>',
    '> **📦 绿色版（免安装）：** [⬇ TizuMark_' + VERSION + '_x64.exe](https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/download/v' + VERSION + '/TizuMark_' + VERSION + '_x64.exe)',
    '',
    '### 三种安装包说明',
    '',
    '| 安装包 | 适用人群 | 特点 |',
    '|--------|---------|------|',
    '| ⭐ **NSIS 安装包 (.exe)** — **推荐** | 绝大多数 Windows 用户 | 传统的 setup 向导安装，支持自定义安装路径、创建桌面快捷方式、自动注册文件关联。双击即装，即装即用。 |',
    '| **MSI 安装包 (.msi)** | 企业 IT 管理员、需要批量部署的用户 | 标准的 Windows Installer 格式，支持组策略推送、静默安装（msiexec /i TizuMark_' + VERSION + '_x64_en-US.msi /qn）、适合企业环境集中管理。 |',
    '| **绿色版 (.exe)** | 追求便携的用户 | 单文件免安装，解压即用，适合 U 盘携带、临时使用，不写注册表。 |',
    '',
    '---',
    '',
  ];
}

// 内部发布/打包类提交（客户看不到，发布说明里应过滤）：
//   - chore: release v1.2.1 / release: v1.2.0 重新打包 …
function isInternalReleaseCommit(raw) {
  return /^release\s*[:：]?\s*v?\d/i.test(raw) || /^chore(\s*\([^)]*\))?\s*[:：]\s*release/i.test(raw);
}

// 非用户可见的噪声提交（开发过程/基础设施/文档元数据），发布说明里应过滤。
// 注意：宁可漏过、不要误杀——含用户可见改动的提交（如「PDF 字体链…；修复 CI 红灯」）
// 即使带了 CI 字眼也保留，这里只匹配纯内部性质的提交。
function isNoiseCommit(raw) {
  const s = String(raw).toLowerCase();
  const noise = [
    '实现计划', '设计文档', 'gitignore', 'rust job 的 apt',
    '发布说明改为', '中英文双语', '发布 v1.2', 'v1.2.2 发布说明', 'v1.2.2 更新说明',
    'release_notes', 'promotion', 'readme', '仓库重命名', '同步更新链接测试',
    '使用说明', '文档核对', '事实错误修正', '英文元描述', 'meta description',
    '更新面板发布说明排版', 'vendor 打包', 'worker 按统一 payload', 'dom→docx 中间结构',
    'dirlisting 实现 deref', 'index.html 接入 export-docx', 'startdragging 前 stoppropagation',
    'cargo 缓存',
  ];
  return noise.some((n) => s.includes(n));
}

// 把提交信息粗略归类到「新增 / 改进 / 修复」（先看前缀，再看归纳后文本）
function categorize(raw) {
  const s = String(raw).trim();
  if (!s) return 'improve';
  if (/^(feat|feature|feat\()/i.test(s) || /^(新增|支持|添加|增加|引入|实现)/.test(s)) return 'new';
  if (/^(fix|bugfix|hotfix|fix\()/i.test(s) || /^(修复|修正|解决)/.test(s)) return 'fix';
  const one = summarize(s);
  if (/^(修复|修正|解决)/.test(one)) return 'fix';
  if (/^(新增|支持|添加|增加|引入|实现)/.test(one)) return 'new';
  return 'improve'; // refactor / perf / test / chore / docs / 优化 / 调整 等
}

// 英文全文：由 AI 根据中文发布说明生成并写入 release/RELEASE_NOTES_en.md（即原 GitHub 英文说明）。
// 下载链接用 Gitee 域名，github-release.js 会按需改写为 GitHub 域名。
function englishSection() {
  const enPath = path.join(ROOT, 'RELEASE_NOTES_en.md');
  if (!fs.existsSync(enPath)) return [];
  const lines = fs.readFileSync(enPath, 'utf8').replace(/\r\n/g, '\n').split('\n');
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines;
}

// ════════════════════════════════════════════════════════════════════
// 精选发布说明（按版本覆盖）：版本号命中时优先使用，跳过「逐条归纳提交」。
// 背景：v1.2.5 起单版本提交量大（WYSIWYG 迭代 70+ 条），逐条归纳会产生
// 大量「S91/S92」内部编号噪声，不适合直接作为发布页文案。
// 结构红线不变：仅三个分类键（new/improve/fix），渲染仍走同一模板骨架。
// ════════════════════════════════════════════════════════════════════
const CURATED_NOTES = {
  '1.4.1': {
    new: [
      '代码块语言徽章（issue#140）：预览区代码块左上角显示语言标识（如 cpp 显示 C++，未指定语言显示「纯文本」），点击弹出常用语言选择面板，选中后直接改写源码围栏并只重渲染该代码块——高亮语法即时切换，Ctrl+Z 可撤销，围栏上的元参数与反引号长度原样保留',
      '资源管理器拖文件插入：从 Windows 资源管理器拖 markdown 或图片文件到编辑器上即可插入引用（图片 → ![]()、md → []()），工作区内自动用相对路径、盘外自动用绝对路径，支持多文件一起拖入按顺序插入；拖到编辑器外仍是打开文件语义',
      '分享为 ZIP：文件树勾选多个文件/文件夹（勾选文件夹自动选中整棵子树）一键打包导出 ZIP，自动带上 markdown 引用的图片与被引用的 md（含递归引用），并保留目录结构',
      '源码模式多行折叠：源码编辑器中选中多行即可折叠，与单行折叠同款交互',
      '剪切态树节点半透明标记：文件树中被剪切（Ctrl+X）的节点半透明显示，与 Windows 资源管理器一致，避免误粘贴',
    ],
    improve: [
      '跨文件搜索（Ctrl+H）点击结果高亮当前项并同步游标位置，一眼看清正在查看哪条结果',
      '标签栏 + 新建按钮固定在滚动区右侧，标签再多也无需滚动即可新建',
    ],
    fix: [
      '最大化/还原偶发整窗白屏根治（issue#139）：窗口尺寸停稳后统一体检——尺寸校验、渲染刷新、所见即所得遮罩重挂（保护光标选区）与行锚点恢复；拖拽期间不打断，组字期间让位',
      '侧边栏收起失效修复（issue#134）：显隐宽度统一单一写入口，收起后宽度彻底归零、偏好不再被洗掉；拖动侧边栏宽度时收缩按钮实时贴合边框',
      '侧栏吸附把手被欢迎页遮挡，已提层级至其上',
      '文件缺失双状态处理：文件被移走时标签页标红提示，移回后提示恢复并自动重载；外部修改横幅、导出字体、深色模式导出弹框白闪等问题一并修复',
    ],
  },
  '1.4.0': {
    new: [
      '灯箱缩放控制：点击预览区图片或 Mermaid 图打开灯箱后，新增「缩小 / 放大 / 适应宽度 / 100% 原始尺寸 / 适应窗口」五个按钮与实时百分比显示，极端宽高比的图表（如几十个节点的横向流程图）一键恢复可读；滚轮改为乘法缩放（放大快缩小慢），支持键盘 + / - / 0 快捷缩放，已到位的按钮自动置灰',
      '导出结果弹框：HTML / DOCX / PNG / PDF 导出完成后弹框显示导出文件路径，一键「打开所在文件夹」；导出失败时明确显示失败原因，不再一闪而过的提示',
      '外部修改自动重载（默认关闭，设置中开启）：文件被其他程序修改并保存后自动重新加载，有未保存修改的标签页会提示确认，不会丢改动',
      '表格行列增删全入口：主菜单、源码表格右键、实时预览表格右键均可插入/删除行与列',
      '表格长内容自动换行（默认开启，设置中可关）：长文本列不再把表格撑出屏幕',
    ],
    improve: [
      '视图切换改回常驻三标签（阅读 / 源码 / 实时预览）一次点击直达，顶栏收窄至 32px，文件路径智能折叠、悬停显示完整路径',
      '搜索清空输入即去掉全文高亮，新增清空按钮，当前匹配与其它匹配配色区分',
    ],
    fix: [
      '极端宽高比的 Mermaid 图打开灯箱后缩成一条细线、文字不可读（按 viewBox 真实尺寸显示修复）',
      '侧栏与提示横幅重叠、文件夹跳转误判',
      '窗口标题栏偶发空标题、悬停不显示完整路径',
    ],
  },
  '1.3.0': {
    new: [
      '文件目录拖拽插入：按住图片或 md 文件拖到编辑器，源码模式按落点精确插入图片引用 ![名](相对路径)，md 文件插入跨文档跳转链接 [名](相对路径)；实时预览模式插入到当前光标处；悬停有 copy 光标与描边落点提示，直接引用原位置不复制文件',
      '记住上次视图：关闭软件时是什么视图（阅读/源码/实时预览），下次打开直接还原，无需每次重新切换',
      '顶栏未保存徽章：文件有未保存修改时，顶部文件名旁显示醒目红色「未保存」标识（轻微脉冲提醒），与标签页 * 同语义，保存后消失',
      '视图切换按钮显示当前模式名：按钮文字跟随当前视图（阅读/源码/实时预览）三语同步，一眼可见所在模式',
    ],
    improve: [
      'GitHub CI 拉全历史与 tags，消除发布提交单独推送时测试误报',
    ],
    fix: [
      '大文档虚拟预览下，点击目录/文内锚点/跨文档「文件.md#锚点」时目标标题不在当前预览窗口会静默失败，现自动重定位预览窗口并滚动到目标（PR #126 by BalderSKY，fixes #124）',
      '打开软件时视图切换下拉框默认展开，恢复为默认收起',
    ],
  },
  '1.2.5': {
    new: [
      '实时预览（所见即所得）模式：正文保持排版效果、光标所在块就地显示源码，像 Typora 一样直接写作；表格格内编辑与行列拖拽、任务复选框点击勾选、代码块编辑态语法高亮，编辑态与阅读态像素级对齐',
      '编辑模式上下分屏：左右/上下分屏一键切换（双击分隔条或点按钮），分屏方向与比例持久化',
      '标签页右键重命名（已保存文件同步修改磁盘文件名）',
      '文件树：工作区标题「上一级」按钮；点击「文件」标题弹出目录选择切换工作区、点击路径打开所在文件夹；文件/文件夹拖放移动',
      '更新器：安装包磁盘缓存（已下载不再重复下载）与「跳过此版本」',
    ],
    improve: [
      '实时预览性能：进入暖启动 449→374ms、单块预渲染 131→34ms，结构编辑改为增量刷新',
      '导出 PDF：支持直接导出（仅极旧 WebView2 回退系统打印），确认弹框排版对齐 DOCX，修复暗色主题灰底',
      '编辑器与预览顶部内容对齐（左右与上下分屏）',
      '行内公式定界符 \\(...\\) 默认按公式渲染，不再退化为字面括号',
      '中文输入法（IME）在列表、标题场景的输入体验修复',
      '分屏折叠控制钮收进拖拽条，折叠后以贴边半圆把手常驻',
    ],
    fix: [
      '滚动同步偏差：编辑器滚动定位系统性偏移（横向差 2~10 行、纵向差 24~30 行），预览跟随不准',
      '窗口最大化/还原后分栏消失',
      '导出 PDF 灰圈根因（WebView2 背景色）',
      '实时预览编辑态大量细节修复（引用块嵌套、块间距与阅读态不一致、文末回车等）',
    ],
  },
  '1.2.6': {
    new: [
      '多窗口：标签页可拖拽撕离为独立编辑器窗口，右键「在新窗口打开 / 移动到新窗口」双入口，Ctrl+拖拽即移动；多窗口关闭协调、退出握手与会话恢复',
      '全局对齐方式：设置面板新增「对齐方式」（默认 / 两端 / 居中 / 右对齐），阅读、实时预览与 DOCX 导出统一生效',
      'PDF 导出：新增书签大纲与纸面目录页',
      '文件树自动定位当前文档并高亮，支持路径归一化匹配',
      '大纲面板：标签内的公式支持 KaTeX 渲染',
    ],
    improve: [
      '暗色模式对比度全面优化：表格边框、代码块、行内代码、分割线、标题下划线等内容边界提亮，暗色下清晰可辨（issue #100）',
      '暗色模式下图片增加棋盘格衬底，透明图片不再融入背景',
      '界面多处元素（复选框、标签页、提示条、视图切换等）对比度提升，亮暗两套主题同步',
    ],
    fix: [
      '阅读模式长代码块不再永久失去滚动条（滚动测量坏写入自愈兜底，issue #89）',
      '多标签切换不再闪现「加载中」提示（loading 层按需挂载，issue #74）',
      '容器内表格单元格行内公式不再残留占位符字面文本',
      '行内公式 HTML 标签判定收紧，避免把普通内容误判为公式',
      '阅读模式图片缓存修复：被引用的图片不再被误回收（LRU 上限处理）',
    ],
  },
  '1.2.7': {
    new: [],
    improve: [],
    fix: [
      '修复应用内「下载更新」完全失效：检查更新能发现新版本、点下载却立刻报错（v1.2.5 引入的更新器磁盘缓存功能读错了更新元数据字段名 rawJson，v1.2.5 / v1.2.6 全部受影响）',
    ],
  },
  '1.2.8': {
    new: [
      'KaTeX 命令补全：输入 \\ 唤起近千条命令候选，分式、根号、希腊字母、求和等高频命令优先，Tab 跳参数占位符；补全项自带所需参数，避免裸用报错导致公式标红',
      '按文件夹独立会话：每个工作区文件夹分别记忆标签页与侧边栏展开状态',
      '新建文件同名防覆盖：自动改名并同步标签，磁盘写入失败保留正在编辑的内容',
      '设置项新增「源码模式预览默认折叠」',
    ],
    improve: [
      '数学公式密集文档渲染提速：公式占位还原改为单趟正则扫描，不再逐占位符全文遍历',
      '非 Markdown 文件在源码模式单栏占满，不再留空白预览栏；纯文本零语法高亮',
      'KaTeX 补全菜单按高频 + 分类排序，常用命令排在最前，前缀过滤同样高频优先',
    ],
    fix: [
      '多窗口「在新窗口打开 / 移动到新窗口」不再加载失败，加载失败页也能正常关闭',
      '新建文件真机同名防覆盖失效（路径判定未识别 Rust 目录列表返回）',
      '底部红条（ResizeObserver 循环良性通知）叉不掉',
      '实时预览报错与外链跳转、分屏后留白',
      '无占位符命令补全后按回车菜单不消失',
    ],
  },
  '1.2.9': {
    new: [
      '标签页列表面板：点标签栏列表按钮或 Ctrl+Shift+B 打开，按文件名/目录模糊搜索、↑↓+Enter 键盘切换，行内 × 直接关闭，悬停显示完整路径',
      '选中内容字数统计：编辑器与预览区选中文本时，状态栏显示「选中字数」，多选显示处数',
      '插入链接对话框新增协议下拉框（http / https 自绘下拉）',
      '正文边距可自定义（并入最大宽度设置，窗口过窄自动收敛）',
    ],
    improve: [
      '标签页拖拽全面重构：拖动跟手不抖、落点虚线框指示、松手丝滑落位；拖出标签栏松手即开新窗（Chrome 同款，默认复制、Ctrl+拖拽移动）',
      '暗色模式启动首帧防闪，不再白屏闪烁',
      '导出过程中 loading 顶栏保持可用',
    ],
    fix: [
      '跨文档链接「文件.md#锚点」不再把锚点拼进文件名：中文等非 ASCII 文件名可正常打开，并自动定位到对应标题',
      '中文输入法首次敲空格无法上屏（组合输入期跳过重置）',
      '窗口移动/缩放后输入法候选框错位（按编辑器位置重新锚定）',
      '反复切换视图后定位跳变：折叠预览栏按阅读锚点还原位置',
      '窗口重载后阅读位置保持，实时预览遮罩失效修复',
      '行内公式中的「|」不再误判为表格列分隔符',
      'KaTeX 补全无占位符可跳时 Tab 不再全局失效',
      'PDF 导出后代码块字体变化（导出时重注入字体）',
    ],
  },
};

// 顶部醒目公告（按版本注入，置于「## ⬇️ 下载」之前；未命中的版本不带公告，
// 骨架红线不受影响）。v1.2.7：v1.2.5/1.2.6 的应用内更新死锁，必须手动下载本版。
const TOP_NOTICES = {
  '1.2.7': [
    '> [!IMPORTANT]',
    '> **⚠️ v1.2.5 / v1.2.6 用户：此两个版本不支持软件内在线升级（更新器缺陷），请手动下载本版安装包重新安装。**',
    '>',
    '> 安装本版（v1.2.7）后，软件内在线更新即恢复正常，后续版本无需再手动下载。',
    '>',
    '> - Gitee 发布页：https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/tag/v1.2.7',
    '> - GitHub 发布页：https://github.com/tizuio/TizuMark-Markdown-Editor/releases/tag/v1.2.7',
    '>',
    '> **提示**：安装时直接覆盖安装即可，配置、会话与文档数据全部保留。',
    '',
  ],
};

function buildNotes() {
  const tag = lastTag();
  const commits = collectCommits(tag);
  const grouped = { new: [], improve: [], fix: [] };
  const curated = CURATED_NOTES[VERSION];
  if (curated) {
    grouped.new = curated.new.slice();
    grouped.improve = curated.improve.slice();
    grouped.fix = curated.fix.slice();
  } else {
    const seen = new Set();
    for (const c of commits) {
      if (isInternalReleaseCommit(c)) continue; // 过滤发布/打包内部提交
      if (isNoiseCommit(c)) continue; // 过滤开发过程/基础设施/文档元数据噪声
      const cat = categorize(c);
      const one = summarize(c);
      if (one && !seen.has(one)) {
        seen.add(one);
        grouped[cat].push(one);
      }
    }
  }

  const section = (title, items) =>
    ['### ' + title, ''].concat(items.length ? items.map((i) => '- ' + i) : ['- （无）'], ['']);

  const head = [
    '## ✨ v' + VERSION + ' 更新内容',
    '',
  ];

  const zh = (TOP_NOTICES[VERSION] || [])
    .concat(downloadSection())
    .concat(head, section('新增', grouped.new), section('改进', grouped.improve), section('修复', grouped.fix), [
      '> 使用中遇到问题欢迎加 QQ 群：1035294939',
    ]);
  const en = englishSection();
  if (en.length) {
    return zh.concat(['', '---', ''], en);
  }
  return zh;
}

const notesLines = buildNotes();

// 落盘发布说明。被 release.js / github-release.js 在「打包发布」流程中调用，
// 也可在 `node scripts/release-notes.js` 直接运行时触发。
function writeNotes() {
  try {
    if (!fs.existsSync(RELEASE_DIR)) fs.mkdirSync(RELEASE_DIR, { recursive: true });
    const outFile = path.join(RELEASE_DIR, `RELEASE_NOTES_v${VERSION}.md`);
    fs.writeFileSync(outFile, notesLines.join('\n') + '\n', 'utf8');
    console.log('📝 已生成发布说明: ' + outFile);
    console.log('   版本 ' + VERSION + ' | 提交区间见上方说明头部');
    return outFile;
  } catch (e) {
    console.error('生成发布说明失败（不影响发布）: ' + e.message);
    return null;
  }
}

if (require.main === module) {
  writeNotes();
}

module.exports = { VERSION, notesLines, lastTag, collectCommits, summarize, categorize, isInternalReleaseCommit, writeNotes };
