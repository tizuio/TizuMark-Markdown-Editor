const test = require('node:test');
const assert = require('node:assert/strict');
const { withEditor } = require('./helpers/app-env.cjs');
const delay = ms => new Promise(r => setTimeout(r,ms));

test('opened document panel stays synchronized and search handles duplicate names and paths', async () => {
  await withEditor({}, async (w, ed) => {
    const d = w.document;
    ed.refreshFileMeta = () => {};
    ed.addRecentFile = () => {};
    ed.saveSession = () => {};
    await ed.addTab('README.md', 'one', 'C:/one/README.md');
    await ed.addTab('README.md', 'two', 'C:/two/README.md');
    await ed.addTab('other.md', 'three', null);
    d.getElementById('opened-documents-tab').click();
    const list = d.getElementById('opened-documents-list');
    const search = d.getElementById('opened-documents-search');
    assert.equal(list.querySelectorAll('.opened-document-row').length, ed.tabs.length);
    search.value = 'README';
    search.dispatchEvent(new w.Event('input'));
    assert.equal(list.querySelectorAll('.opened-document-row').length, 2);
    assert.equal(list.querySelectorAll('.opened-document-row')[1].title, 'C:/two/README.md');
    search.value = 'C:/one/';
    search.dispatchEvent(new w.Event('input'));
    assert.equal(list.querySelectorAll('.opened-document-row').length, 1);
    search.dispatchEvent(new w.KeyboardEvent('keydown', {key:'Enter', bubbles:true}));
    await delay(100);
    assert.equal(ed.activeTab.filePath, 'C:/one/README.md');
    assert.equal(list.querySelector('.active').title, 'C:/one/README.md');
    ed.showOpenedDocuments(false);
    assert.ok(d.getElementById('opened-documents-panel').classList.contains('hidden'));
  });
});

test('title bar shows file name and full path below the view-mode tabs', async () => {
  await withEditor({}, async (w, ed) => {
    const d = w.document;
    await ed.addTab('README.md', 'readme', 'C:/project/docs/README.md');
    ed.refreshDocumentTitle();
    const title = d.getElementById('active-document-title');
    assert.equal(title.title, 'C:/project/docs/README.md', '完整路径应保留在 title 供悬停查看');
    assert.equal(title.querySelector('.doc-name').textContent, 'README.md', '文件名应单独成段');
    assert.equal(title.querySelector('.doc-path').textContent, 'C:/project/docs/README.md', '全路径应单独成段');
    // 无路径的文档只渲染文件名，不产生空的路径段
    await ed.addTab('untitled.md', 'untitled', null);
    ed.refreshDocumentTitle();
    assert.equal(title.querySelector('.doc-name').textContent, 'untitled.md');
    assert.equal(title.querySelector('.doc-path'), null, '无路径时不应渲染路径段');
  });
});

test('title mode cascade: full path first, collapse button texts, then filename fallback', async () => {
  await withEditor({}, async (w, ed) => {
    const d = w.document;
    await ed.addTab('README.md', 'readme', 'C:/project/docs/README.md');
    ed.refreshDocumentTitle();
    const title = d.getElementById('active-document-title');
    const pathEl = title.querySelector('.doc-path');
    // 空间足够（stub 布局：路径需求 500、可用 1000）→ 最优档：全路径独占显示
    Object.defineProperty(pathEl, 'scrollWidth', { configurable: true, value: 500 });
    Object.defineProperty(pathEl, 'clientWidth', { configurable: true, value: 1000 });
    ed._syncDocTitleMode();
    assert.ok(title.classList.contains('title-mode-path'), '空间足够时应为 title-mode-path（全路径独占）');
    assert.ok(!title.classList.contains('title-mode-name'), '不应退到文件名兜底');
    assert.ok(!d.body.classList.contains('title-compact-btns'), '未截断时不应折叠按钮文字');
    assert.equal(title.title, 'C:/project/docs/README.md', '悬停 title 保留完整路径');
    // 全路径独占时文件名与分隔符隐藏（DOM 保留，textContent 断言不受影响）
    assert.equal(title.querySelector('.doc-name').textContent, 'README.md', '文件名节点仍存在');

    // 不可测量（clientWidth=0，路径被其他规则隐藏/未布局）→ 直接落文件名兜底：
    // 全路径独占模式会藏掉文件名，若路径又被别的规则藏掉标题栏会两端全空
    // （2026-12-27 用户截图反馈的根因，双保险防回归）
    Object.defineProperty(pathEl, 'clientWidth', { configurable: true, value: 0 });
    ed._syncDocTitleMode();
    assert.ok(title.classList.contains('title-mode-name'), '路径不可测量时应退到文件名兜底（标题栏不留空）');
    assert.ok(!title.classList.contains('title-mode-path'), '不可测量时不得停留全路径独占模式');
    assert.ok(!d.body.classList.contains('title-compact-btns') && !d.body.classList.contains('title-compact-tabs'),
      '不可测量时不应折叠按钮/tab 文字');
    assert.ok(title.querySelector('.doc-name'), '文件名节点仍应保留（保证标题栏有内容）');
    assert.equal(title.title, 'C:/project/docs/README.md', '悬停 title 仍保留完整路径');

    // 模拟真实布局：clientWidth 随折叠类增长（按钮/tab 文字收起会腾出空间），
    // scrollWidth 为路径内容需求（恒 500）
    const stubWidths = (base, withBtns, withTabs) => {
      Object.defineProperty(pathEl, 'scrollWidth', { configurable: true, value: 500 });
      Object.defineProperty(pathEl, 'clientWidth', {
        configurable: true,
        get() {
          if (d.body.classList.contains('title-compact-tabs')) return withTabs;
          if (d.body.classList.contains('title-compact-btns')) return withBtns;
          return base;
        },
      });
    };

    // 一级折叠即可放下的场景：按钮文字收起后路径保住，tab 不动
    stubWidths(400, 520, 600);
    ed._syncDocTitleMode();
    assert.ok(d.body.classList.contains('title-compact-btns'), '截断时应先折叠按钮文字');
    assert.ok(!d.body.classList.contains('title-compact-tabs'), '一级折叠够用时不应再折 tab 文字');
    assert.ok(title.classList.contains('title-mode-path'), '按钮折叠后路径应保住（不退文件名）');

    // 二级折叠场景：按钮不够，tab 也收起后路径保住
    stubWidths(400, 450, 520);
    ed._syncDocTitleMode();
    assert.ok(d.body.classList.contains('title-compact-btns'), '应保持按钮折叠');
    assert.ok(d.body.classList.contains('title-compact-tabs'), '仍不够时应折叠 tab 文字');
    assert.ok(title.classList.contains('title-mode-path'), 'tab 折叠后路径应保住');

    // 兜底场景：两级折叠都放不下 → 只显示文件名，折叠复位
    stubWidths(400, 450, 450);
    ed._syncDocTitleMode();
    assert.ok(title.classList.contains('title-mode-name'), '两级折叠仍不够应退到只显示文件名');
    assert.ok(!title.classList.contains('title-mode-path'), '全路径模式应退出');
    assert.ok(!d.body.classList.contains('title-compact-btns') && !d.body.classList.contains('title-compact-tabs'),
      '文件名兜底时折叠应复位（文件名很短无需折叠）');
    assert.equal(title.title, 'C:/project/docs/README.md', '兜底后悬停仍能看到全路径');

    // 拖宽复位：空间足够 → 回到全路径独占，折叠类清空
    stubWidths(1000, 1000, 1000);
    ed._syncDocTitleMode();
    assert.ok(title.classList.contains('title-mode-path') && !title.classList.contains('title-mode-name'),
      '变宽后应恢复全路径独占');
    assert.ok(!d.body.classList.contains('title-compact-btns') && !d.body.classList.contains('title-compact-tabs'),
      '变宽后按钮/tab 文字应恢复显示');
  });
});

test('title mode CSS: path cap removed, mode rules and compact cascade present', () => {
  const fs = require('fs');
  const path = require('path');
  const css = fs.readFileSync(path.join(require('./helpers/app-env.cjs').ROOT, 'src', 'styles.css'), 'utf8');
  // 路径优先：去掉旧的 560px 限宽，标题可用整行
  const titleBlock = /#active-document-title\s*\{[^}]*\}/.exec(css);
  assert.ok(titleBlock, '应有 #active-document-title 样式块');
  assert.match(titleBlock[0], /max-width:\s*100%/, '标题不应再限宽 560px（路径优先）');
  // 两种模式规则
  assert.match(css, /#active-document-title\.title-mode-path \.doc-name,\s*#active-document-title\.title-mode-path \.doc-path::before\s*\{\s*display:\s*none;/,
    '全路径独占时应隐藏文件名与分隔符');
  assert.match(css, /#active-document-title\.title-mode-name \.doc-path\s*\{\s*display:\s*none;/,
    '文件名兜底时应隐藏路径段');
  // 级联折叠规则
  assert.match(css, /body\.title-compact-btns \.toolbar-btn span\s*\{\s*display:\s*none;/,
    '一级折叠：按钮文字收起');
  assert.match(css, /body\.title-compact-tabs \.view-mode-tabs \.mode-name\s*\{\s*display:\s*none;/,
    '二级折叠：tab 文字收起');
  // 旧媒体查询不得回归：@media ≤900px 隐藏 .doc-path 会在窄窗（含 125% 缩放的
  // 1080 物理像素窗）把路径藏掉，而 JS 测 display:none 元素得到 0 尺寸误判放得下、
  // 停在全路径独占模式又藏掉文件名 → 标题栏两端全空（2026-12-27 用户截图反馈）
  assert.doesNotMatch(css, /@media[^{]*max-width:\s*900px\s*\{[^}]*#active-document-title \.doc-path/,
    '旧 @media(≤900px) 隐藏 .doc-path 的规则必须删除（窄窗由级联策略接管）');
});

test('history and neighboring tab controls operate on the active document only', async () => {
  await withEditor({}, async (w, ed) => {
    const d = w.document;
    await ed.addTab('one.md', 'one');
    ed.setViewMode('edit');
    ed.cm.replaceRange(' changed', {line:0,ch:3});
    assert.equal(ed.cm.getValue(), 'one changed');
    assert.equal(d.getElementById('btn-document-undo').disabled, false);
    d.getElementById('btn-document-undo').click();
    assert.equal(ed.cm.getValue(), 'one');
    d.getElementById('btn-document-redo').click();
    assert.equal(ed.cm.getValue(), 'one changed');
    await ed.addTab('two.md', 'two');
    assert.equal(d.getElementById('btn-document-next').disabled,true);
    d.getElementById('btn-document-prev').click();
    await delay(100);
    assert.equal(ed.activeTab.name,'one.md');
    d.getElementById('btn-document-undo').click();
    assert.equal(ed.cm.getValue(),'one');
    d.getElementById('btn-document-next').click();
    await delay(100);
    assert.equal(ed.activeTab.name,'two.md');
    assert.equal(ed.cm.getValue(),'two');
    ed.setViewMode('preview');
    assert.equal(d.getElementById('btn-document-undo').disabled,true);
  });
});

test('title bar shows unsaved badge while modified and clears it after save/tab switch', async () => {
  await withEditor({}, async (w, ed) => {
    const d = w.document;
    await ed.addTab('a.md', 'a-content', 'C:/a.md');
    ed.refreshDocumentTitle();
    const title = d.getElementById('active-document-title');
    assert.equal(title.querySelector('.doc-unsaved'), null, '已保存状态不应有未保存徽章');
    // 打字路径：cm change → updateTabDisplay → refreshDocumentChrome → 徽章出现
    ed.setViewMode('edit');
    ed.cm.replaceRange('x', { line: 0, ch: 0 });
    let badge = title.querySelector('.doc-unsaved');
    assert.ok(badge, '修改后顶栏应出现未保存徽章');
    assert.equal(badge.textContent, ed.t('docUnsaved'), '徽章文案走 i18n');
    assert.equal(badge.nextSibling, title.querySelector('.doc-path'), '徽章应在文件名后、路径前');
    // 保存后徽章消失（saveFile → updateTabDisplay 同路径）
    ed.activeTab.savedContent = ed.activeTab.content;
    ed.updateTabDisplay();
    assert.equal(title.querySelector('.doc-unsaved'), null, '保存后徽章应消失');
    // 徽章跟随活动标签：b.md 修改态 → 徽章出现；切回已保存的 a.md → 徽章消失
    await ed.addTab('b.md', 'b-content', 'C:/b.md');
    ed.activeTab.savedContent = '';
    ed.updateTabDisplay();
    assert.ok(title.querySelector('.doc-unsaved'), '切到未保存标签应显示徽章');
    await ed.switchTab(ed.tabs.findIndex((t) => t.name === 'a.md'));
    await delay(50);
    assert.equal(ed.activeTab.name, 'a.md');
    assert.equal(d.getElementById('active-document-title').querySelector('.doc-unsaved'), null,
      '切回已保存标签徽章应消失');
  });
});

test('mode switch is a right-side tab group; lightbox controls are outside the zoom stage and close the viewer', async () => {
  await withEditor({}, async (w, ed) => {
    const d = w.document;
    // 2026-12-26 方案 C：模式切换改为顶栏右侧常驻三 tab（一键直达，宽窗带文字/窄窗纯图标）
    const tabs = d.getElementById('view-mode-tabs');
    assert.ok(tabs && tabs.closest('.toolbar-right'), '三模式 tab 组应在顶栏右侧 .toolbar-right 内');
    for (const id of ['btn-view-preview', 'btn-view-edit', 'btn-view-wysiwyg']) {
      const el = d.getElementById(id);
      assert.ok(el && el.closest('.view-mode-tabs'), '三 tab 应都在 view-mode-tabs 内: ' + id);
    }
    assert.ok(!d.getElementById('btn-view-mode'), '下拉触发按钮应已退役');
    assert.ok(!d.querySelector('.toolbar-center #view-mode-tabs'), '正中不应再保留胶囊容器');
    assert.ok(!d.querySelector('#format-toolbar #view-mode-tabs'), '模式切换不应留在格式工具栏');
    assert.ok(!d.querySelector('footer #view-mode-tabs'), '模式切换不应留在底部状态栏');
    const title = d.getElementById('active-document-title');
    assert.ok(title && title.closest('.toolbar-center'), '文档标题应回到标题栏正中区域');
    const svg = d.createElementNS('http://www.w3.org/2000/svg','svg');
    ed.showLightbox(svg,'svg');
    assert.ok(d.querySelector('.image-lightbox .lightbox-stage svg'));
    assert.ok(d.querySelector('.lightbox-window > .lightbox-hint'));
    assert.equal(d.querySelector('.lightbox-stage .lightbox-hint'),null);
    const max = d.querySelector('.lightbox-maximize');
    assert.ok(d.querySelector('.lightbox-window > .lightbox-window-controls'));
    assert.equal(d.querySelector('.lightbox-stage .lightbox-window-controls'), null);
    max.click();
    assert.ok(d.querySelector('.lightbox-window.restored'));
    assert.ok(d.querySelector('.image-lightbox.is-restored'));
    assert.equal(d.querySelector('.lightbox-window').getAttribute('aria-modal'),'false');
    max.click();
    assert.equal(d.querySelector('.lightbox-window.restored'), null);
    d.querySelector('.lightbox-window-close').click();
    assert.equal(d.querySelector('.image-lightbox'),null);
  });
});

test('closing the active document cannot undo its source into another tab', async () => {
  await withEditor({}, async (w, ed) => {
    await ed.addTab('kept.md', 'kept');
    ed.setViewMode('edit');
    ed.cm.replaceRange(' edit',{line:0,ch:4});
    await ed.addTab('closed.md', 'closed');
    await ed.closeTab(ed.activeTabIndex);
    assert.equal(ed.activeTab.name,'kept.md');
    assert.equal(ed.cm.getValue(),'kept edit');
    ed.runDocumentHistory('undo');
    assert.equal(ed.cm.getValue(),'kept');
  });
});
