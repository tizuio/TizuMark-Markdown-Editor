// 分享为 ZIP（share-zip.js）纯函数单测：
//   - extractLocalRefs：md 图片/链接/HTML img/引用式定义；排除 http(s)/data:/blob:/锚点/其他 scheme
//   - resolveRefPath：相对路径、/ 开头（相对 md 目录口径）、file:// 剥前缀、URL 解码、锚点剥离
//   - computeCommonAncestor / relativeTo：公共祖先为 zip 根的口径
//   - collectDocs：文件夹递归展开为 md 清单（去重/排序/非 md 排除）
//   - buildZipItems：md + 本地引用资源入 items（递归追踪被引用 md 的引用、防环）；
//     读取失败的 md 进 skipped；跨盘报错
// UI（ShareDialog）依赖真实布局，浏览器行为由 E2E 覆盖。
const test = require('node:test');
const assert = require('node:assert');
const { buildEnv, cleanup, delay } = require('./helpers/app-env.cjs');

async function makeEnv() {
  const { w } = await buildEnv({ captureInitErr: true });
  await delay(200);
  return { w, SZ: w.ShareZip };
}

test('share: extractLocalRefs 覆盖四类引用并排除外链/锚点', async () => {
  const { w, SZ } = await makeEnv();
  try {
    const md = [
      '![图](./images/a.png)',
      '![带标题](img/b.jpg "标题")',
      '[链接到另一篇](other.md)',
      '<img src="assets/pic.webp" alt="x">',
      '[ref]: docs/def.md',
      '![外链](https://example.com/x.png)',
      '[外链页](http://example.com)',
      '![data](data:image/png;base64,AAAA)',
      '[锚点](#section)',
      '[mailto](mailto:a@b.c)',
    ].join('\n');
    const refs = SZ.extractLocalRefs(md);
    assert.ok(refs.includes('./images/a.png'), '相对图片应收录: ' + JSON.stringify(refs));
    assert.ok(refs.includes('img/b.jpg'), '带标题图片应收录');
    assert.ok(refs.includes('other.md'), '本地链接应收录');
    assert.ok(refs.includes('assets/pic.webp'), 'HTML img 应收录');
    assert.ok(refs.includes('docs/def.md'), '引用式定义应收录');
    assert.strictEqual(refs.filter(r => /example\.com/.test(r)).length, 0, '外链应排除');
    assert.ok(!refs.includes('data:image/png;base64,AAAA'), 'data URI 应排除');
    assert.ok(!refs.includes('#section'), '锚点应排除');
    assert.ok(!refs.includes('mailto:a@b.c'), 'mailto 应排除');
    void w;
  } finally { cleanup(w); }
});

test('share: resolveRefPath 相对/父级/根相对/file:///URL编码口径', async () => {
  const { w, SZ } = await makeEnv();
  try {
    assert.strictEqual(SZ.resolveRefPath('./a.png', 'C:/root/docs'), 'C:/root/docs/a.png');
    assert.strictEqual(SZ.resolveRefPath('a.png', 'C:/root/docs'), 'C:/root/docs/a.png');
    assert.strictEqual(SZ.resolveRefPath('../b/a.png', 'C:/root/docs'), 'C:/root/b/a.png');
    assert.strictEqual(SZ.resolveRefPath('/top.png', 'C:/root/docs'), 'C:/root/docs/top.png',
      '/ 开头按相对 md 目录解析（与导出管线 _inlineImagesForExport 同口径）');
    assert.strictEqual(SZ.resolveRefPath('file:///C:/abs/x.png', 'C:/root'), 'C:/abs/x.png');
    assert.strictEqual(SZ.resolveRefPath('a%20b.png', 'C:/root'), 'C:/root/a b.png',
      'URL 编码应解码');
    assert.strictEqual(SZ.resolveRefPath('x.png#frag', 'C:/root'), 'C:/root/x.png', '锚点应剥离');
    assert.strictEqual(SZ.resolveRefPath('../../out.png', 'C:/root'), 'C:/out.png',
      '.. 越过根后拼到盘符根');
    assert.strictEqual(SZ.resolveRefPath('https://x.com/a.png', 'C:/root'), null, 'http 不解析');
    void w;
  } finally { cleanup(w); }
});

test('share: computeCommonAncestor / relativeTo 公共祖先口径', async () => {
  const { w, SZ } = await makeEnv();
  try {
    assert.strictEqual(
      SZ.computeCommonAncestor(['C:/w/a/m.md', 'C:/w/b/img/x.png']),
      'C:/w', '公共祖先取最近公共目录');
    assert.strictEqual(
      SZ.computeCommonAncestor(['C:/w/a/m.md']), 'C:/w/a', '单文件取其所在目录');
    assert.strictEqual(
      SZ.computeCommonAncestor(['C:/w/a/m.md', 'c:/w/a/m2.md']), 'C:/w/a',
      'Windows 大小写不敏感比较');
    assert.strictEqual(SZ.computeCommonAncestor(['C:/a/m.md', 'D:/b/m.md']), null, '跨盘返回 null');
    assert.strictEqual(SZ.relativeTo('C:/w/a/m.md', 'C:/w'), 'a/m.md');
    assert.strictEqual(SZ.relativeTo('C:/w/x.png', 'C:/w'), 'x.png');
    void w;
  } finally { cleanup(w); }
});

test('share: collectDocs 文件夹递归展开为 md 清单', async () => {
  const { w, SZ } = await makeEnv();
  try {
    const tree = {
      'C:/ws': [
        { path: 'C:/ws/docs', isDir: true, name: 'docs' },
        { path: 'C:/ws/readme.md', isDir: false, name: 'readme.md' },
        { path: 'C:/ws/photo.png', isDir: false, name: 'photo.png' },
      ],
      'C:/ws/docs': [
        { path: 'C:/ws/docs/a.md', isDir: false, name: 'a.md' },
        { path: 'C:/ws/docs/sub', isDir: true, name: 'sub' },
        { path: 'C:/ws/docs/note.txt', isDir: false, name: 'note.txt' },
      ],
      'C:/ws/docs/sub': [
        { path: 'C:/ws/docs/sub/b.markdown', isDir: false, name: 'b.markdown' },
      ],
    };
    const listDir = async (dir) => tree[dir] || [];
    const docs = await SZ.collectDocs(
      [{ path: 'C:/ws/docs', isDir: true }, { path: 'C:/ws/readme.md', isDir: false }],
      listDir
    );
    // 跨 realm（jsdom）数组不能 deepStrictEqual 直接比，逐项断言
    assert.deepStrictEqual([...docs], ['C:/ws/docs/a.md', 'C:/ws/docs/sub/b.markdown', 'C:/ws/readme.md'],
      '文件夹递归收录 md；.txt/.png 非 md 不收录');
    // 去重：同一文件夹选两次
    const dup = await SZ.collectDocs(
      [{ path: 'C:/ws/docs', isDir: true }, { path: 'C:/ws/docs', isDir: true }], listDir);
    assert.strictEqual(dup.length, 2);
    void w;
  } finally { cleanup(w); }
});

test('share: collectDocs 目录判定双口径（Rust snake_case is_dir 也能递归）', async () => {
  const { w, SZ } = await makeEnv();
  try {
    // 真机 Rust DirEntryInfo 序列化为 is_dir（无 camelCase rename）；
    // 2026-12-30 曾因只认 isDir 导致弹框里所有目录被当文件过滤、文件夹全部消失
    const tree = {
      'C:/ws': [
        { path: 'C:/ws/docs', is_dir: true, name: 'docs' },
        { path: 'C:/ws/readme.md', is_dir: false, name: 'readme.md' },
      ],
      'C:/ws/docs': [
        { path: 'C:/ws/docs/a.md', is_dir: false, name: 'a.md' },
      ],
    };
    const listDir = async (dir) => tree[dir] || [];
    const docs = await SZ.collectDocs([{ path: 'C:/ws/docs', is_dir: true }], listDir);
    assert.deepStrictEqual([...docs], ['C:/ws/docs/a.md'], 'is_dir 口径的目录应递归收录 md');
    void w;
  } finally { cleanup(w); }
});

test('share: ShareDialog 整行点击勾选 + 多实例派发（二次打开不丢勾选）', async () => {
  const { w, SZ } = await makeEnv();
  const document = w.document;
  try {
    const tree = {
      'C:/ws': [
        { path: 'C:/ws/docs', is_dir: true, name: 'docs' },
        { path: 'C:/ws/a.md', is_dir: false, name: 'a.md' },
      ],
      'C:/ws/docs': [
        { path: 'C:/ws/docs/b.md', is_dir: false, name: 'b.md' },
      ],
    };
    const deps = () => ({
      listDir: async (d) => tree[d] || [],
      readTextFile: async (p) => '# ' + p,
      dialogSave: async () => null, // 取消保存，避免真实打包
      exportShareZip: async () => [],
      t: (k) => k,
    });
    const dlgA = new SZ.ShareDialog(deps());
    await dlgA.open('C:/ws');
    const el = document.getElementById('share-dialog');
    // 目录（is_dir 双口径）应渲染为侧边栏同款 .tree-node/.tree-row/.tree-arrow/.tree-icon/.tree-label
    let rows = Array.from(el.querySelectorAll('#share-tree .tree-row'));
    assert.strictEqual(rows.length, 2, '目录 + md 各一行，目录不再被过滤');
    assert.ok(rows[0].querySelector('.tree-arrow svg'), '首行应为目录（目录优先 + SVG 箭头）');
    assert.ok(rows[0].closest('.tree-node').classList.contains('tree-folder'), '目录节点带 tree-folder');
    assert.ok(rows[0].querySelector('.tree-icon.folder svg'), '目录用侧边栏同款文件夹图标');
    assert.strictEqual(rows[0].querySelector('.tree-label').textContent, 'docs');
    assert.ok(rows[1].querySelector('.tree-icon.file svg'), 'md 用侧边栏同款文件图标');
    assert.ok(rows[0].closest('.tree-node').querySelector('.tree-children.hidden'), '子级容器同款 tree-children');
    assert.ok(rows[0].children[1].classList.contains('share-check'), '复选框紧贴文件夹图标（箭头之后）');
    await dlgA.close();

    // 二次打开 = 新实例（复现「勾选后点分享提示未勾选」的场景）
    const dlgB = new SZ.ShareDialog(deps());
    await dlgB.open('C:/ws');
    assert.strictEqual(el._dlg, dlgB, '对话框元素应派发给当前打开的实例');
    // 整行点击（落在 label 上）应切换勾选，不必点方框
    const rowsB = Array.from(el.querySelectorAll('#share-tree .tree-row'));
    const aRow = rowsB.find(r => r.querySelector('.tree-label').textContent === 'a.md');
    const label = aRow.querySelector('.tree-label');
    label.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    const cb = aRow.querySelector('input.share-check');
    assert.strictEqual(cb.checked, true, '点行（label）应勾选');
    assert.strictEqual(dlgB.checked.get('C:/ws/a.md').checked, true, '勾选态写入当前实例');
    // 点分享按钮 → 派发到 dlgB.confirm → 选中项送达 dialogSave（到达保存阶段 = 未误判空选）
    let saveCalls = 0;
    let saveOpts = null;
    dlgB.deps.dialogSave = async (opts) => { saveCalls++; saveOpts = opts; return null; };
    document.getElementById('share-confirm').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    await delay(150);
    assert.strictEqual(saveCalls, 1, '勾选后点分享应到达保存对话框（不再提示未勾选）');
    assert.match(saveOpts.defaultPath, /^ws-分享包-\d{8}-\d{6}\.zip$/, '另存为应带自动生成的默认文件名');
    await dlgB.close();
    void w;
  } finally { cleanup(w); }
});

test('share: 勾选目录后懒加载子目录自动勾选，半选可下钻排除子项', async () => {
  const { w, SZ } = await makeEnv();
  const document = w.document;
  try {
    const tree = {
      'C:/ws': [
        { path: 'C:/ws/docs', is_dir: true, name: 'docs' },
        { path: 'C:/ws/a.md', is_dir: false, name: 'a.md' },
      ],
      'C:/ws/docs': [
        { path: 'C:/ws/docs/sub', is_dir: true, name: 'sub' },
        { path: 'C:/ws/docs/b.md', is_dir: false, name: 'b.md' },
      ],
      'C:/ws/docs/sub': [
        { path: 'C:/ws/docs/sub/c.md', is_dir: false, name: 'c.md' },
      ],
    };
    const dlg = new SZ.ShareDialog({
      listDir: async (d) => tree[d] || [],
      readTextFile: async (p) => '# ' + p,
      dialogSave: async () => null,
      exportShareZip: async () => [],
      t: (k, vars) => k === 'shareDialogSelected' ? '已选 ' + (vars && vars.n) + ' 项' : k,
    });
    await dlg.open('C:/ws');
    const el = document.getElementById('share-dialog');
    const rowOf = (name) => Array.from(el.querySelectorAll('#share-tree .tree-row'))
      .find(r => r.querySelector('.tree-label').textContent === name);
    const cbOf = (name) => rowOf(name).querySelector('input.share-check');

    // 1. 勾选 docs（sub 尚未加载）→ 一次勾选整棵子树
    rowOf('docs').querySelector('.tree-label').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    assert.strictEqual(cbOf('docs').checked, true);
    assert.strictEqual(document.getElementById('share-count').textContent, '已选 1 项');
    assert.deepStrictEqual([...dlg.buildSelection()].map(x => [x.path, x.isDir]), [['C:/ws/docs', true]]);

    // 2. 展开 docs 与 sub → 懒加载出的子目录/文件应自动继承勾选（不再逐个点）
    rowOf('docs').querySelector('.tree-arrow').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    await delay(50);
    assert.strictEqual(cbOf('sub').checked, true, '懒加载子目录自动勾选');
    assert.strictEqual(cbOf('b.md').checked, true, '懒加载文件自动勾选');
    rowOf('sub').querySelector('.tree-arrow').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    await delay(50);
    assert.strictEqual(cbOf('c.md').checked, true, '深层文件自动勾选');
    assert.strictEqual(document.getElementById('share-count').textContent, '已选 1 项', '整棵子树仍只算 docs 一项');

    // 3. 取消深层 c.md → sub/docs 半选，buildSelection 只保留 b.md（不把 c.md 带进包）
    rowOf('c.md').querySelector('.tree-label').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    assert.strictEqual(cbOf('sub').checked, false, 'sub 唯一子项取消 → sub 未勾选');
    assert.strictEqual(cbOf('docs').indeterminate, true, 'docs 半选');
    assert.deepStrictEqual([...dlg.buildSelection()].map(x => x.path), ['C:/ws/docs/b.md'],
      '半选目录只下钻已勾选项，排除被取消的子项');

    // 4. 重新勾上 c.md → 整棵 docs 恢复全选
    rowOf('c.md').querySelector('.tree-label').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    assert.strictEqual(cbOf('docs').checked, true);
    assert.strictEqual(cbOf('docs').indeterminate, false);
    assert.deepStrictEqual([...dlg.buildSelection()].map(x => x.path), ['C:/ws/docs']);
    await dlg.close();
    void w;
  } finally { cleanup(w); }
});

test('share: buildZipItems md+引用资源入 items，缺失 md 进 skipped', async () => {
  const { w, SZ } = await makeEnv();
  try {
    const contents = {
      'C:/ws/docs/a.md': '![图](./img/a.png)\n[另一篇](b.md)',
      'C:/ws/docs/b.md': '# B\n[回链](a.md)',
    };
    const readText = async (p) => {
      if (!(p in contents)) throw new Error('NotFound: ' + p);
      return contents[p];
    };
    const { items, skipped } = await SZ.buildZipItems(
      ['C:/ws/docs/a.md', 'C:/ws/docs/b.md', 'C:/ws/docs/missing.md'], readText);
    // 公共祖先 = C:/ws/docs → dest 相对
    assert.ok(items.find(i => i.src === 'C:/ws/docs/a.md' && i.dest === 'a.md'), 'md 自身入包');
    assert.ok(items.find(i => i.src === 'C:/ws/docs/img/a.png' && i.dest === 'img/a.png'),
      '引用资源按相对结构入包');
    assert.ok(items.find(i => i.src === 'C:/ws/docs/b.md'), '被链接的 md 也入包');
    assert.strictEqual(skipped.length, 1, '读取失败的 md 进 skipped');
    assert.ok(skipped[0].path.includes('missing.md'));
    // 全部 md 缺失 → items 空
    const r2 = await SZ.buildZipItems(['C:/ws/none.md'], readText);
    assert.strictEqual(r2.items.length, 0);
    void w;
  } finally { cleanup(w); }
});

test('share: defaultShareFileName 自动生成带时间戳的安全文件名', async () => {
  const { w, SZ } = await makeEnv();
  try {
    const d = new Date(2026, 11, 30, 22, 10, 2);
    assert.strictEqual(SZ.defaultShareFileName('E:/Project/TizuMark-Markdown-Editor', d),
      'TizuMark-Markdown-Editor-分享包-20261230-221002.zip');
    assert.strictEqual(SZ.defaultShareFileName('C:/ws/a<b>:c?/x*', d),
      'x_-分享包-20261230-221002.zip', 'Windows 非法文件名字符应清洗');
    assert.strictEqual(SZ.defaultShareFileName('', d),
      'TizuMark-分享包-20261230-221002.zip', '无工作区时兜底');
    void w;
  } finally { cleanup(w); }
});

test('share: buildZipItems 递归追踪被引用 md 的图片与互链，环引用不死循环', async () => {
  const { w, SZ } = await makeEnv();
  try {
    // a.md → docs/b.md → docs/sub/c.md → 回链 b.md（环）；外链应排除
    const contents = {
      'C:/ws/a.md': '![a图](./img/a.png)\n[跳到 b](docs/b.md)',
      'C:/ws/docs/b.md': '![b图](../assets/b.jpg)\n[跳到 c](sub/c.md)\n[回链 a](../a.md)',
      'C:/ws/docs/sub/c.md': '![c图](c.webp)\n[外链](https://x.com/y.png)\n[回链 b](../b.md)',
    };
    const readText = async (p) => {
      if (!(p in contents)) throw new Error('NotFound: ' + p);
      return contents[p];
    };
    const { items, skipped } = await SZ.buildZipItems(['C:/ws/a.md'], readText);
    assert.deepStrictEqual([...items].map(i => i.dest).sort(), [
      'a.md', 'assets/b.jpg', 'docs/b.md', 'docs/sub/c.md', 'docs/sub/c.webp', 'img/a.png',
    ], '二级/三级引用的图片与 md 全部递归入包，且保留相对结构');
    assert.strictEqual(skipped.length, 0, '闭环引用不应报错或重复跳过');

    // 被引用的 md 缺失 → 记 skipped，不崩溃
    const r2 = await SZ.buildZipItems(['C:/ws/a.md'], async (p) => {
      if (p !== 'C:/ws/a.md') throw new Error('NotFound');
      return '[缺页](missing.md)';
    });
    assert.strictEqual(r2.skipped.length, 1, '缺失的二级 md 进 skipped');
    assert.ok(r2.skipped[0].path.includes('missing.md'));
    void w;
  } finally { cleanup(w); }
});
