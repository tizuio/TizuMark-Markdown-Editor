// 分享为 ZIP：工具栏「分享」→ 树形复选对话框（遍历当前工作区）→ 选「分享」
// → dialogSave 选保存位置 → Rust export_share_zip 打包落盘。
//
// 设计定案（2026-12-30 用户确认）：
//  · 树形复选框：文件夹复选 = 递归收录其下全部 .md（本地引用递归追踪：
//    被引用 md 再引用的图片 / md 也一并收录，直到闭包收敛，环引用不死锁）；
//  · zip 内以所选文件公共祖先目录为根、保留相对结构 → md 内相对引用解压后原样有效，不改写链接；
//  · http(s) 外链资源不打包、URL 原样保留（离线可用性由接收方网络决定）；
//  · 打包本体在 Rust（zip crate）：前端只传「绝对路径 → zip 内相对路径」清单，
//    大图片不走 IPC；缺失文件由 Rust 逐项容错并回传跳过清单。
//
// 纯函数（extractLocalRefs / computeCommonAncestor / resolveRefPath / buildZipItems）
// 不碰 TauriApi，可直接 jsdom 单测；UI 部分依赖注入（listDir / readTextFile）。
(function () {
  'use strict';

  // ---------- 纯函数区 ----------

  // 收录的文档扩展名（与文件树默认过滤口径一致：markdown 文档）
  const DOC_EXTS = new Set(['md', 'markdown']);

  function extOf(p) {
    const base = String(p).split('/').pop() || '';
    const i = base.lastIndexOf('.');
    return i > 0 ? base.slice(i + 1).toLowerCase() : '';
  }

  function isDocPath(p) {
    return DOC_EXTS.has(extOf(p));
  }

  // 统一路径分隔符为 /（Windows 读盘返回 \）
  function normPath(p) {
    return String(p || '').replace(/\\/g, '/');
  }

  // 目录判定双口径：Rust DirEntryInfo 序列化为 snake_case（is_dir），
  // jsdom 测试 / mock 可能给 camelCase（isDir）。2026-12-30 曾因只认 isDir
  // 导致真实设备上所有目录被当文件过滤、弹框里看不到文件夹。
  function entryIsDir(e) {
    return !!(e && ((e.isDir !== undefined) ? e.isDir : e.is_dir));
  }

  /**
   * 选集展开：把勾选路径（文件/文件夹混合）展开为 md 文档绝对路径数组。
   * @param {Array<{path:string,isDir:boolean}>} selection 勾选清单（已去重）
   * @param {(dir:string)=>Promise<Array<{path:string,isDir:boolean,name:string}>>} listDir 目录列举
   * @returns {Promise<string[]>} md 绝对路径（normPath，去重，稳定排序）
   */
  async function collectDocs(selection, listDir) {
    const seen = new Set();
    const docs = [];
    const walk = async (entry) => {
      const p = normPath(entry.path);
      if (seen.has(p)) return;
      seen.add(p);
      if (!entryIsDir(entry)) {
        if (isDocPath(p)) docs.push(p);
        return;
      }
      let entries = [];
      try {
        entries = await listDir(p) || [];
      } catch (_e) { /* 目录读不到：跳过（Rust 打包端同样容错） */ }
      // 与文件树展示排序一致：目录优先、按名称
      entries.sort((a, b) => (entryIsDir(a) !== entryIsDir(b)) ? (entryIsDir(a) ? -1 : 1)
        : String(a.name || '').localeCompare(String(b.name || ''), 'zh'));
      for (const child of entries) await walk(child);
    };
    for (const entry of (selection || [])) await walk(entry);
    return docs.sort();
  }

  /**
   * 从 md 内容提取本地引用路径（相对/绝对/file://），用于打包资源。
   * 覆盖：md 图片 ![]()、链接 []()（链接到本地 md 也收录，保证互链解压后可点）、
   * HTML <img src>、引用式定义 [ref]: url。
   * 排除：http(s)/data:/blob:/mailto:/含 :// 与纯锚点(#…)。
   * @returns {string[]} 原文书写形式的引用串（未解码，解码在 resolveRefPath 做）
   */
  function extractLocalRefs(content) {
    const text = String(content || '');
    const out = [];
    const push = (raw) => {
      if (!raw) return;
      const s = raw.trim().replace(/^<|>$/g, '');
      if (!s) return;
      if (/^(https?:|data:|blob:|mailto:|file:)?\/\//i.test(s)) {
        // file:// 收录（本地盘引用），其余协议排除
        if (!/^file:/i.test(s)) return;
      }
      if (/^(data:|blob:|mailto:)/i.test(s)) return;
      if (s.startsWith('#')) return;                 // 纯文档内锚点
      if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^file:/i.test(s)) return; // 其他 URI scheme
      out.push(s);
    };
    // md 图片：![alt](path "title")
    const imgRe = /!\[[^\]]*\]\(\s*<?([^)\s>]+)(?:[^)]*)?\)/g;
    // md 链接：[text](path)，用否定环视排除图片（'!' 紧邻 '['）
    const linkRe = /(^|[^!])\[[^\]]*\]\(\s*<?([^)\s>]+)/g;
    // HTML img
    const htmlRe = /<img[^>]*?[\s"']src\s*=\s*["']([^"']+)["']/gi;
    // 引用式定义：[ref]: path
    const defRe = /^\s{0,3}\[[^\]]+\]:\s*<?([^>\s]+)>?\s*$/gm;
    let m;
    while ((m = imgRe.exec(text))) push(m[1]);
    while ((m = linkRe.exec(text))) push(m[2]);
    while ((m = htmlRe.exec(text))) push(m[1]);
    while ((m = defRe.exec(text))) push(m[1]);
    return out;
  }

  /**
   * 把引用串解析为绝对路径（normPath 后）。
   * 口径与 export.js:_inlineImagesForExport 一致：
   *  · '/xxx' 开头 = 相对 md 所在目录（历史上预览管线就这么解释）
   *  · 'file:///C:/...' 剥前缀
   *  · './a' '../b' 'a/b' 相对 md 所在目录；URL 编码（%20）解码
   * @param {string} ref 引用原文
   * @param {string} docDir md 所在目录（normPath）
   * @returns {string|null} 绝对路径；无法解析返回 null
   */
  function resolveRefPath(ref, docDir) {
    let s = normPath(ref).trim();
    if (!s) return null;
    // 协议防御：非 file 协议（http/https/data/blob/mailto…）不是本地资源
    if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^file:/i.test(s)) return null;
    if (/^file:/i.test(s)) {
      // file:///C:/x/y.png → C:/x/y.png；file:///x/y → /x/y（unix 形态原样保留）
      s = s.replace(/^file:\/\/\/?/i, '');
      if (!/^[a-zA-Z]:/.test(s) && !s.startsWith('/')) return null;
    }
    // 剥锚点/查询
    s = s.split('#')[0].split('?')[0];
    if (!s) return null;
    try { s = decodeURIComponent(s); } catch (_e) { /* 含裸 % 时保留原样 */ }
    // Windows 盘符大小写与反斜杠已统一；拼基准目录
    const base = normPath(docDir).replace(/\/+$/, '');
    if (/^[a-zA-Z]:\//.test(s) || s.startsWith('/')) {
      // 绝对路径（盘符或 unix 根）。'/xxx' 口径 = 相对 md 目录（与导出管线一致）
      if (s.startsWith('/') && /^[a-zA-Z]:\//.test(base)) s = base + s;
      return normPath(s);
    }
    // 相对路径逐段消解 . / ..（盘符段不可被 .. 越过：'..' 到盘符根为止）
    const parts = (base + '/' + s).split('/');
    const stack = [];
    for (const seg of parts) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        const last = stack[stack.length - 1];
        if (stack.length === 1 && /^[a-zA-Z]:$/.test(last)) continue; // 盘符根，停
        stack.pop();
      } else {
        stack.push(seg);
      }
    }
    const joined = stack.join('/');
    return joined || null;
  }

  /**
   * 公共祖先目录：所有文件的最近公共目录（zip 根）。
   * 单文件 → 其所在目录；跨盘符 → null（调用方降级：各自目录为根——当前实现直接报错，
   * 因为选集来自同一工作区树，跨盘不可能出现，防御分支仅用于纯函数健壮性）。
   */
  function computeCommonAncestor(paths) {
    const list = (paths || []).map(normPath).filter(Boolean);
    if (!list.length) return null;
    const splitDir = (p) => {
      const segs = p.split('/');
      segs.pop(); // 文件名
      return segs;
    };
    const first = splitDir(list[0]);
    const drive0 = (first[0] || '').toLowerCase();
    let common = first.slice();
    for (const p of list.slice(1)) {
      const segs = splitDir(p);
      if ((segs[0] || '').toLowerCase() !== drive0) return null; // 跨盘
      let i = 0;
      while (i < common.length && i < segs.length &&
        common[i].toLowerCase() === segs[i].toLowerCase()) i++;
      common = common.slice(0, i);
      if (!common.length) break;
    }
    if (!common.length) return null;
    return common.join('/');
  }

  /**
   * 自动生成分享包默认文件名：工作区名 + 时间戳（每次点分享都不重名）。
   * 仅返回文件名（不含目录），与项目其他导出（export.html / export.docx）一致，
   * 由原生「另存为」预填到当前默认目录，避免用户空着文件名直接保存时落到目录路径。
   */
  function defaultShareFileName(workspaceFolder, now = new Date()) {
    const base = normPath(workspaceFolder).split('/').filter(Boolean).pop() || 'TizuMark';
    const safe = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 48) || 'TizuMark';
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
      `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    return `${safe}-分享包-${stamp}.zip`;
  }

  /**
   * 相对化：p 相对于 root 的路径（root 必须是 p 的祖先前缀）。
   */
  function relativeTo(p, root) {
    const pp = normPath(p), rr = normPath(root).replace(/\/+$/, '') + '/';
    if (pp.toLowerCase().startsWith(rr.toLowerCase())) return pp.slice(rr.length);
    // 大小写敏感前缀兜底（罕见：盘符大小写不一致已被公共祖先归一）
    if (pp.startsWith(rr)) return pp.slice(rr.length);
    return pp.split('/').pop(); // 防御：前缀失配只留文件名（不应发生）
  }

  /**
   * 生成打包清单（递归闭包）：
   * 从选中 md 出发提取本地引用；若引用目标是 md/markdown，则继续解析其内容、
   * 把二级/三级…引用的图片与 md 一并收录，直到无新增（seenDocs 防循环引用死循环）。
   * @param {string[]} docs md 绝对路径（种子集合）
   * @param {(path:string)=>Promise<string>} readText 读文本（抛错=该 md 跳过）
   * @returns {Promise<{items:Array<{src:string,dest:string}>, skipped:Array<{path:string,reason:string}>}>}
   *  items 已含全部可达 md 与本地引用资源，dest 以公共祖先为根；Rust 端对 src 做存在性容错。
   */
  async function buildZipItems(docs, readText) {
    const skipped = [];
    const all = new Set();
    const seenDocs = new Set(); // 已解析过的 md，防止 A→B→A 循环引用无限递归
    const queue = (docs || []).map(normPath);
    for (let i = 0; i < queue.length; i++) {
      const p = queue[i];
      if (seenDocs.has(p)) continue;
      seenDocs.add(p);
      let content = null;
      try {
        content = await readText(p);
      } catch (e) {
        skipped.push({ path: p, reason: (e && e.message) || 'read failed' });
        continue;
      }
      all.add(p);
      const dir = p.replace(/\/[^/]*$/, '');
      for (const ref of extractLocalRefs(content)) {
        const abs = resolveRefPath(ref, dir);
        if (!abs) continue;
        all.add(abs);
        if (isDocPath(abs) && !seenDocs.has(abs)) queue.push(abs);
      }
    }
    if (!all.size) return { items: [], skipped };
    const root = computeCommonAncestor(Array.from(all));
    if (!root) throw new Error('所选文件位于不同磁盘分区，无法生成单一相对结构的 ZIP');
    const items = Array.from(all).sort().map((src) => ({ src, dest: relativeTo(src, root) }));
    return { items, skipped };
  }

  // ---------- 对话框 UI ----------

  // 与侧边栏文件树（files.js）完全同源的 Lucide SVG + DOM 类名（.tree-node/.tree-row/
  // .tree-arrow/.tree-icon/.tree-label/.tree-children），保证两处视觉逐像素一致。
  const CHEVRON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6" /></svg>';
  const FOLDER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" /></svg>';
  const FOLDER_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" /></svg>';
  const FILE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" /><path d="M14 2v5a1 1 0 0 0 1 1h5" /></svg>';

  // 树形复选对话框：懒加载目录（展开才 listDir），勾选状态独立于渲染。
  class ShareDialog {
    constructor(deps) {
      // deps: { listDir, readTextFile, dialogSave, exportShareZip, t, revealInFolder }
      this.deps = deps;
      this.el = null;
      this.checked = new Map(); // path -> {isDir, checked:boolean}
      this.indeterminate = new Set();
    }

    t(key, vars) {
      const t = this.deps.t || ((k) => k);
      return t(key, vars);
    }

    async open(workspaceFolder) {
      if (!workspaceFolder) {
        // 无工作区：无内容可分享。走提示 toast（由调用方决定呈现方式），这里直接返回。
        return;
      }
      this.workspaceFolder = normPath(workspaceFolder);
      this.checked = new Map();
      this.indeterminate = new Set();
      this.ensureDom();
      this.el.classList.remove('hidden');
      const treeEl = this.el.querySelector('#share-tree');
      treeEl.innerHTML = '';
      const loadingEl = this.el.querySelector('#share-tree-loading');
      loadingEl.classList.remove('hidden'); // 重开对话框时复位读取中提示
      await this.renderLevel(this.workspaceFolder, treeEl, 0);
      this.updateCount();
      loadingEl.classList.add('hidden');
    }

    ensureDom() {
      let el = document.getElementById('share-dialog');
      if (!el) return;
      this.el = el;
      // 处理器派发给「当前打开的实例」：app.shareAsZip 每次 new ShareDialog，
      // 而 dataset.bound 只绑一次——闭包捕获首实例的话，第二次打开后
      // 勾选写进新实例的 checked，点分享却调旧实例的 confirm → 误判空选。
      el._dlg = this;
      if (!el.dataset.bound) {
        el.dataset.bound = '1';
        const dlg = () => el._dlg;
        el.querySelector('#share-close').addEventListener('click', () => { if (dlg()) dlg().close(); });
        el.querySelector('#share-cancel').addEventListener('click', () => { if (dlg()) dlg().close(); });
        el.querySelector('#share-confirm').addEventListener('click', () => { if (dlg()) dlg().confirm(); });
        // 点击遮罩关闭（与项目其他弹框一致）
        el.addEventListener('mousedown', (e) => { if (e.target === el && dlg()) dlg().close(); });
      }
    }

    close() {
      if (this.el) this.el.classList.add('hidden');
    }

    async renderLevel(dir, container, depth) {
      let entries = [];
      try {
        entries = await this.deps.listDir(dir) || [];
      } catch (_e) { return; }
      entries.sort((a, b) => (entryIsDir(a) !== entryIsDir(b)) ? (entryIsDir(a) ? -1 : 1)
        : String(a.name || '').localeCompare(String(b.name || ''), 'zh'));
      for (const entry of entries) {
        const isDir = entryIsDir(entry);
        if (!isDir && !isDocPath(entry.path)) continue; // 只列 md 与文件夹
        const path = normPath(entry.path);
        // DOM 结构与侧边栏 renderFolderLevel 一致：.tree-node > .tree-row(.tree-arrow/.tree-icon/.tree-label)
        // + .tree-children；复选框紧挨文件/文件夹图标（箭头之后、图标之前），不顶格居左
        const node = document.createElement('div');
        node.className = 'tree-node ' + (isDir ? 'tree-folder' : 'tree-file');
        const row = document.createElement('div');
        row.className = 'tree-row share-tree-row';
        row.style.paddingLeft = (8 + depth * 14) + 'px';
        const arrow = document.createElement('span');
        arrow.className = 'tree-arrow';
        arrow.innerHTML = isDir ? CHEVRON : '';
        const icon = document.createElement('span');
        icon.className = 'tree-icon ' + (isDir ? 'folder' : 'file');
        icon.innerHTML = isDir ? FOLDER : FILE;
        const label = document.createElement('span');
        label.className = 'tree-label';
        label.textContent = entry.name;
        label.title = entry.path;
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'share-check';
        checkbox.dataset.path = path;
        checkbox.dataset.isDir = isDir ? '1' : '0';
        // 懒加载子树首次渲染：优先取显式状态，否则沿祖先链继承「全选目录」的勾选态
        // （修复勾选父目录后展开子目录仍显示未勾选、要逐个再点的问题）
        const st = this.checked.get(path);
        const indet = this.indeterminate.has(path);
        checkbox.checked = st ? (st.checked && !indet) : this.inheritedChecked(path);
        checkbox.indeterminate = indet;
        row.appendChild(arrow);
        row.appendChild(checkbox);
        row.appendChild(icon);
        row.appendChild(label);
        node.appendChild(row);
        container.appendChild(node);

        let childBox = null;
        if (isDir) {
          childBox = document.createElement('div');
          childBox.className = 'tree-children hidden';
          node.appendChild(childBox);
          const toggle = async () => {
            const hidden = childBox.classList.contains('hidden');
            childBox.classList.toggle('hidden');
            node.classList.toggle('expanded', hidden);
            icon.innerHTML = hidden ? FOLDER_OPEN : FOLDER;
            if (hidden && !childBox.dataset.loaded) {
              childBox.dataset.loaded = '1';
              await this.renderLevel(path, childBox, depth + 1);
              this.syncChildrenUp(path);
            }
          };
          // 展开只走箭头（行点击已让位给勾选，见下方整行点击口径）
          arrow.addEventListener('click', (e) => { e.stopPropagation(); toggle(); });
        }
        // 整行点击 = 勾选/取消勾选（2026-12-30 用户要求：点行即勾选，不必点方框；
        // 方框自身与展开箭头走各自的原生/专属处理，避免双重切换）
        row.addEventListener('click', (e) => {
          if (e.target === checkbox || e.target === arrow) return;
          checkbox.checked = !checkbox.checked;
          checkbox.dispatchEvent(new Event('change', { bubbles: true }));
        });
        checkbox.addEventListener('change', () => {
          const val = checkbox.checked;
          this.setChecked(path, isDir, val);
          this.indeterminate.delete(path);
          checkbox.indeterminate = false;
          if (isDir && childBox) {
            // 向下传播只改已加载的 DOM 与状态表，不逐个 dispatch change
            // （否则子级的 syncUpFrom 会在传播中途反过来改写父级勾选态）
            childBox.querySelectorAll('input.share-check').forEach((cb) => {
              cb.checked = val;
              cb.indeterminate = false;
              const p = cb.dataset.path;
              this.setChecked(p, cb.dataset.isDir === '1', val);
              this.indeterminate.delete(p);
            });
          }
          // 一次向上同步祖先链
          this.syncUpFrom(path);
          this.updateCount();
        });
        this.checked.set(path, { isDir, checked: checkbox.checked });
      }
    }

    // 沿祖先链找最近的显式勾选态：全选目录 → 继承 true；半选目录 → 不继承（子项已显式落态）
    inheritedChecked(path) {
      const prefix = normPath(this.workspaceFolder).replace(/\/+$/, '').toLowerCase() + '/';
      let cur = path.replace(/\/[^/]*$/, '');
      while (cur && cur.toLowerCase().startsWith(prefix)) {
        const st = this.checked.get(cur);
        if (st) return this.indeterminate.has(cur) ? false : !!st.checked;
        const parent = cur.replace(/\/[^/]*$/, '');
        if (parent === cur) break;
        cur = parent;
      }
      return false;
    }

    setChecked(path, isDir, val) {
      this.checked.set(path, { isDir, checked: val });
    }

    // 自底向上：父目录勾选态同步（直接子级全勾→父勾；部分→indeterminate 半选）
    syncUpFrom(childPath) {
      const parent = childPath.replace(/\/[^/]*$/, '');
      if (!parent || !this.checked.has(parent) || !this.el) return;
      const prefix = parent + '/';
      let any = false, all = true, total = 0;
      for (const [p, st] of this.checked) {
        // 直接子级：前缀匹配且剩余段不含 '/'（孙级不参与，靠递归向上传播）
        if (!p.startsWith(prefix) || p.slice(prefix.length).includes('/')) continue;
        total++;
        if (st.checked && !this.indeterminate.has(p)) any = true;
        else { all = false; any = any || this.indeterminate.has(p); }
      }
      if (!total) return;
      const cb = this.el.querySelector(`input.share-check[data-path="${CSS.escape(parent)}"]`);
      const st = this.checked.get(parent);
      const indet = any && !all;
      st.checked = all; // 目录勾选语义：全部子级勾选才视为勾选
      if (indet) this.indeterminate.add(parent); else this.indeterminate.delete(parent);
      if (cb) { cb.checked = st.checked; cb.indeterminate = indet; }
      this.syncUpFrom(parent);
    }

    // 子级目录懒加载完成后向上补一次状态（加载前子级未入 checked，父级状态可能滞后）
    syncChildrenUp(dirPath) {
      this.syncUpFrom(dirPath);
    }

    // 生成最终勾选清单：全选目录直接收目录（collectDocs 递归读盘，覆盖未展开子目录）；
    // 半选目录下钻到其已显式落态的直接子级，避免把用户取消勾选的子项带进来
    buildSelection() {
      const rootPrefix = normPath(this.workspaceFolder).replace(/\/+$/, '') + '/';
      const out = [];
      const visit = (path, isDir) => {
        const st = this.checked.get(path);
        if (!st) return;
        if (!this.indeterminate.has(path) && st.checked) { out.push({ path, isDir }); return; }
        if (!isDir) return;
        const prefix = path + '/';
        for (const [p, cs] of this.checked) {
          if (!p.startsWith(prefix) || p.slice(prefix.length).includes('/')) continue;
          visit(p, cs.isDir);
        }
      };
      for (const [p, st] of this.checked) {
        if (!p.toLowerCase().startsWith(rootPrefix.toLowerCase())) continue;
        const rest = p.slice(rootPrefix.length);
        if (!rest || rest.includes('/')) continue;
        visit(p, st.isDir);
      }
      return out;
    }

    // 勾选条目计数（文件夹勾选=递归收录，真正的 md 数在生成阶段由 collectDocs 得出）
    updateCount() {
      const el = this.el && this.el.querySelector('#share-count');
      if (el) el.textContent = this.t('shareDialogSelected', { n: this.buildSelection().length });
    }

    async confirm() {
      const selection = this.buildSelection();
      if (!selection.length) {
        // 空选：明确提示而不是静默返回（2026-12-30 用户反馈「点分享也没反应」）
        this.deps.showToast?.(this.t('shareNothingSelected'));
        return;
      }
      const btn = this.el.querySelector('#share-confirm');
      const origBtnText = btn.textContent;
      btn.disabled = true;
      btn.textContent = this.t('sharePacking'); // 收集/打包阶段可能数秒（大文件），按钮转「正在打包…」
      try {
        const docs = await collectDocs(selection, this.deps.listDir);
        if (!docs.length) {
          this.deps.showToast?.(this.t('shareNoDocs'));
          return;
        }
        const { items, skipped } = await buildZipItems(docs, this.deps.readTextFile);
        if (!items.length) {
          this.deps.showToast?.(this.t('shareNoDocs'));
          return;
        }
        const out = await this.deps.dialogSave({
          title: this.t('shareDialogTitle'),
          defaultPath: defaultShareFileName(this.workspaceFolder),
          filters: [{ name: 'ZIP', extensions: ['zip'] }],
        });
        if (!out) return; // 用户取消
        const rustSkipped = await this.deps.exportShareZip({ items, outPath: out });
        this.close();
        // 结果反馈走注入的 showResult(outPath, skippedCount)（app 侧接结果弹框）
        const skippedCount = skipped.length + ((rustSkipped && rustSkipped.length) || 0);
        if (this.deps.showResult) await this.deps.showResult(out, skippedCount);
      } catch (e) {
        // Tauri v2 的 invoke 对 Rust Err(String) reject 的是裸字符串（非 Error），
        // 只读 e.message 会把真实原因吞掉 → 只显示「生成分享包失败」
        const detail = (e && e.message) ? e.message
          : (typeof e === 'string' ? e : (e ? String(e) : ''));
        this.deps.showToast?.(this.t('shareZipFailed') + (detail ? '：' + detail : ''));
      } finally {
        btn.disabled = false;
        btn.textContent = origBtnText;
      }
    }
  }

  window.ShareZip = {
    // 纯函数（单测口径）
    collectDocs,
    extractLocalRefs,
    resolveRefPath,
    computeCommonAncestor,
    relativeTo,
    defaultShareFileName,
    buildZipItems,
    isDocPath,
    normPath,
    // UI
    ShareDialog,
  };
})();
