// 共享基础层：常量、数据模型与平台桥接。
// 本文件必须在其它业务模块之前加载（index.html 中排在 tauri-api.js 之后；
// 测试 harness 通过 PRIORITY_MODULES 保证顺序）。
//
// 为什么必须显式共享：生产环境用 <script> 加载时，app.js 的顶层 const 会进入全局词法环境，
// 其它脚本「碰巧」能访问；但测试 harness 用 w.eval(appjs) 加载，eval 里的 const 不会泄漏到
// 全局 —— 两边行为不一致。集中到本模块后，消费方一律显式取值，不再依赖加载顺序的巧合。
(function () {
  'use strict';

  // 超大文档预览保护阈值：超过则预览只渲染头部，避免整篇同步解析/渲染卡死主线程
  const MAX_PREVIEW_LINES = 5000;
  const MAX_PREVIEW_CHARS = 4 * 1024 * 1024;
  // 头部渲染的字符上限（防止含超长行的文档渲染耗时过久）
  const HEAD_RENDER_CHAR_CAP = 1.5 * 1024 * 1024;
  // 大文档预览滑动窗口：预览只渲染围绕当前焦点的一段源码，避免整篇渲染卡死，
  // 同时保证任意位置（大纲跳转 / 滚动）都可在预览中落点
  const PREVIEW_WINDOW_LINES = 1200;  // 窗口源码行数上限
  const PREVIEW_WINDOW_LEAD = 200;    // 焦点行前预留行数（让焦点不至于贴顶）

  // 侧栏最小宽度：完整容纳「文件 / 已打开」两个 tab 与其右侧全部操作图标
  // （选择工作区文件夹 / 定位当前文档 / 展开折叠目录 / 折叠面板），含西语最长文案余量。
  // 拖拽钳制与会话设置恢复共用的唯一口径；CSS min-width 由 layout.applySidebarState 同步写入。
  const SIDEBAR_MIN_WIDTH = 230;

  // 块引用行口径（共享收口，2026-10-25）：行首（可带前导空白）为 `>` 的行。
  // 消费方：wysiwyg.js RE.quote（引用块切块 / 回车续行 / 活动行判定）与
  // format.js insertLinePrefix（光标行已是引用行时「插入引用」原位嵌套一级，
  // 不再插无前缀空行拆块——同日用户反馈「引用块内 / 插入引用块要嵌套而非独立盒」）。
  // 改口径只改这一处。
  const BLOCKQUOTE_LINE_RE = /^(\s*)>/;

  // 快捷插入（slash）命令分类：
  //  - 字体相关操作（加粗/斜体/删除线/高亮）默认隐藏并置底；
  //  - 前置高频项（行内代码/水平线/引用块/代码块）默认排在最前；
  //  - 其余项默认显示、保持原相对顺序排在中间。
  const SLASH_FONT_ACTIONS = ['insert-bold', 'insert-italic', 'insert-strikethrough', 'insert-highlight'];
  const SLASH_FRONT_ACTIONS = ['insert-inline-code', 'insert-hr', 'insert-quote', 'insert-code-block'];
  // 2026-10-22 全量比对补齐：渲染器实际支持、旧面板遗漏的内容类型（定义列表/折叠区块/
  // 脚注/进度条/居中块/下划线/插入内容/删除内容/图注/按键标签/缩写词/注音）+ 恢复
  // 历史上移出的上标/下标（动作早已实现，仅面板缺失）。全部进快捷插入排序，
  // 但开关默认关闭（默认不启用，用户在设置里按需开启）。
  const SLASH_NEW_ACTIONS = ['insert-dl', 'insert-details', 'insert-footnote', 'insert-progress',
    'insert-center', 'insert-u', 'insert-ins', 'insert-del', 'insert-figure', 'insert-kbd',
    'insert-abbreviation', 'insert-ruby', 'insert-superscript', 'insert-subscript'];
  // 默认隐藏集合 = 字体类 + 新增项（开关默认关闭）；其余开关默认开启
  const DEFAULT_SLASH_HIDDEN = SLASH_FONT_ACTIONS.concat(SLASH_NEW_ACTIONS);

  // 系统字体由 Rust 命令 list_system_fonts 精确枚举（fontdb，跨平台），
  // 不内置任何字体文件（等线/微软雅黑/苹方等版权字体绝不打包分发）。
  // 下拉框仅展示白名单内、且本机确实已安装的字体（避免几百个系统字体刷屏）；
  // 白名单外的已选中字体仍会保留显示（见 refreshFontSelectors）。
  const SYSTEM_FONT_WHITELIST = [
    // 中文黑体（Windows / macOS / Linux）
    'Microsoft YaHei', 'Microsoft YaHei UI', 'DengXian', 'SimHei',
    'PingFang SC', 'PingFang TC', 'Hiragino Sans GB', 'STHeiti',
    'Noto Sans CJK SC', 'Source Han Sans SC', 'WenQuanYi Micro Hei', 'Noto Sans SC',
    // 中文宋体 / 楷体
    'SimSun', 'NSimSun', 'Songti SC', 'STSong',
    'KaiTi', 'Kaiti SC', 'STKaiti', 'FangSong',
    // 等宽（拉丁为主）
    'Consolas', 'Cascadia Code', 'JetBrains Mono', 'Fira Code', 'Source Code Pro',
    'Menlo', 'Monaco', 'Courier New', 'Courier', 'DejaVu Sans Mono', 'Liberation Mono',
    // 无衬线
    'Segoe UI', 'Tahoma', 'Arial', 'Helvetica Neue', 'Roboto', 'Ubuntu', 'DejaVu Sans', 'Noto Sans',
    // 衬线
    'IBM Plex Serif', 'Times New Roman', 'Georgia', 'DejaVu Serif', 'Liberation Serif', 'Cambria',
  ];
  const SYSTEM_FONT_WHITELIST_SET = new Set(SYSTEM_FONT_WHITELIST.map((s) => s.toLowerCase()));

  // CJK 字体中英文族名映射：英文族名 → 中文显示名（拉丁字体中英文同名，无需映射）。
  // fontdb 枚举返回中英文两套族名（如「Microsoft YaHei」与「微软雅黑」），
  // 显示层按 UI 语言取对应名；存储 value 始终用英文族名（旧设置兼容、CSS 渲染最稳）。
  const FONT_NAME_LOCALE = {
    // Windows
    'Microsoft YaHei': '微软雅黑',
    'DengXian': '等线',
    'SimHei': '黑体',
    'SimSun': '宋体',
    'NSimSun': '新宋体',
    'KaiTi': '楷体',
    'FangSong': '仿宋',
    // macOS
    'PingFang SC': '苹方-简',
    'PingFang TC': '苹方-繁',
    'Hiragino Sans GB': '冬青黑体简体中文',
    'STHeiti': '华文黑体',
    'Songti SC': '宋体-简',
    'STSong': '华文宋体',
    'Kaiti SC': '楷体-简',
    'STKaiti': '华文楷体',
    // Linux
    'WenQuanYi Micro Hei': '文泉驿微米黑',
    'Noto Sans CJK SC': '思源黑体',
    'Source Han Sans SC': '思源黑体',
  };

  // PDF 导出的中文字体尾链（TrueType 优先）：
  // 打印帧若让系统自行回退，中文会落到 Noto Sans SC 等 CFF 轮廓字体，Skia 转 PDF 时会
  // 退化成 Type3（位图化）字体 —— 体积暴涨且文字不可选中/搜索。这里显式钉 TrueType 中文字体。
  // 只作尾链（放在用户字体之后），不覆盖用户的预览字体选择。
  const EXPORT_CJK_FONT_TAIL = '"Microsoft YaHei", "微软雅黑", "DengXian", "SimSun", "NSimSun"';
  // 用户未设置预览字体时的拉丁兜底链（与 styles.css 中 --font-preview 默认值保持一致）
  const EXPORT_FALLBACK_SANS = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial';
  // 归一映射（小写中文名/变体名 → 主族英文 value）：
  // ① 把枚举返回的中文名条目（微软雅黑/宋体…）归一为英文 value，与英文条目合并去重；
  // ② 视觉一致的变体（微软雅黑 UI 中文名同为「微软雅黑」）合并进主族，避免下拉重复。
  const FONT_LOCALE_REV = new Map([
    ...Object.entries(FONT_NAME_LOCALE).map(([en, zh]) => [zh.toLowerCase(), en]),
    ['microsoft yahei ui', 'Microsoft YaHei'],
  ]);

  class Tab {
    constructor(name = '', content = '', filePath = null, kind = 'markdown') {
      this.name = name;
      this.content = content;
      this.savedContent = content;
      this.filePath = filePath;
      // 类型：'markdown' | 'mermaid' | 'image' | 'text' | 'unsupported'（unsupported 不进 Tab，仅用于判断）
      this.kind = kind;
      this.cursorPos = { line: 0, ch: 0 };
      this.scrollPos = { top: 0, left: 0 };
      this.fileMeta = null;
      this.pendingExternalChange = false;
      this._loaded = true;
      this.previewScrollTop = 0;
    }

    get isModified() {
      return this.content !== this.savedContent;
    }
  }

  // Tauri 对话框桥接：tauriApi.dialogOpen 内部已包一层 { options }（Tauri dialog 插件约定
  // 底层的 IPC 命令 'plugin:dialog|open' 收 { options }），这里必须透传，
  // 不能再包一层——否则双重嵌套会让 Rust 侧解析不到参数。
  async function dialogOpen(options = {}) {
    return await TauriApi.dialogOpen(options);
  }

  async function dialogSave(options = {}) {
    return await TauriApi.dialogSave(options);
  }

  // 允许 0 标签：无文档时必须拦截 / 置灰的动作清单，由 3 个集中派发点共用。
  // 菜单按钮用 id；格式与右键动作、全局快捷键用 actionId。清单之外的入口一律放行，
  // 保证新建、打开、文件树、拖放等恢复入口在空态下永远可用（否则用户会被困住）。
  const DOC_REQUIRED_BUTTON_IDS = [
    'btn-save', 'btn-save-as', 'btn-reload', 'btn-reload-menu',
    'btn-export-html', 'btn-export-img', 'btn-export-pdf', 'btn-export-word',
  ];
  const DOC_FREE_MENU_ACTIONS = [
    'file-new-file', 'file-new-folder', 'file-cut', 'file-copy', 'file-paste',
    'file-rename', 'file-copy-path', 'file-delete',
    'folder-open-containing', 'folder-copy-path',
  ];

  // markdown 基础 mode 配置（唯一来源，2026-11-15 定稿）：editor-core 构造编辑器实例
  // 与 files.js 的 _applyCodeMode 打开 .md 文件必须共用同一对象——真机实锤：打开文件时
  // setOption('mode', 'gfm')（裸字符串）会把行内格式 token 中和整个覆盖丢失，
  // **粗体** 等重新变回 cm-strong/cm-em/cm-strikethrough/cm-comment 格式化外观。
  // 放 TMConst 既有命名空间（check-globals 白名单口径：每模块只导出一个全局）。
  const MD_MODE_CFG = {
    name: 'gfm',
    gitHubSpice: false,
    tokenTypeOverrides: { em: 'plain', strong: 'plain', strikethrough: 'plain', codeInline: 'plain' },
  };

  const api = {
    MAX_PREVIEW_LINES,
    MAX_PREVIEW_CHARS,
    HEAD_RENDER_CHAR_CAP,
    PREVIEW_WINDOW_LINES,
    PREVIEW_WINDOW_LEAD,
    SIDEBAR_MIN_WIDTH,
    BLOCKQUOTE_LINE_RE,
    SLASH_FONT_ACTIONS,
    SLASH_FRONT_ACTIONS,
    SLASH_NEW_ACTIONS,
    DEFAULT_SLASH_HIDDEN,
    SYSTEM_FONT_WHITELIST,
    SYSTEM_FONT_WHITELIST_SET,
    FONT_NAME_LOCALE,
    EXPORT_CJK_FONT_TAIL,
    EXPORT_FALLBACK_SANS,
    FONT_LOCALE_REV,
    DOC_REQUIRED_BUTTON_IDS,
    DOC_FREE_MENU_ACTIONS,
    Tab,
    MD_MODE_CFG,
    dialogOpen,
    dialogSave,
  };

  window.TMConst = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
