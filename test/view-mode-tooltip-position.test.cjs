// 模式切换 tooltip 定位回归。2026-12-20 起气泡首选「菜单项左侧、垂直居中」：
// 下拉菜单贴窗口右缘，左边是空的，气泡完全离开菜单区域，不遮挡任何选项
// （旧的上/下定位会盖住相邻菜单项）。左侧空间不足时退回旧的上/下翻转逻辑。
// 另：i18n 不再给菜单项设原生 title——原生 title 与自定义气泡双重弹出（用户截图反馈）。
const test = require('node:test');
const assert = require('node:assert/strict');
const { withEditor } = require('./helpers/app-env.cjs');

function stubRect(btn, { top, bottom, left = 100, width = 80 }) {
  btn.getBoundingClientRect = () => ({
    top, bottom, left, right: left + width, width,
    height: bottom - top, x: left, y: top,
  });
}

function topOf(tip) {
  return parseFloat(tip.style.top);
}

test('view-mode tooltip 首选放菜单项左侧并垂直居中（不遮挡选项）', async () => {
  await withEditor({}, async (w) => {
    const d = w.document;
    const tip = d.getElementById('view-mode-tip');
    const btn = d.getElementById('btn-view-wysiwyg');
    assert.ok(tip && btn, 'tooltip 与模式按钮应存在');

    const TIP_W = 240, TIP_H = 60;
    Object.defineProperty(tip, 'offsetHeight', { configurable: true, value: TIP_H });
    Object.defineProperty(tip, 'offsetWidth', { configurable: true, value: TIP_W });
    // 菜单贴右缘：项 left=1140, width=80 → 气泡 left = 1140-240-8 = 892（左侧空间充足）
    stubRect(btn, { top: 300, bottom: 322, left: 1140, width: 80 });

    btn.dispatchEvent(new w.MouseEvent('mouseenter'));

    assert.equal(parseFloat(tip.style.left), 1140 - TIP_W - 8, '气泡应在菜单项左侧 8px，完全离开菜单');
    // 垂直居中：项中心 311 - 30 = 281
    assert.equal(topOf(tip), (300 + 322) / 2 - TIP_H / 2, '气泡应与菜单项垂直居中');
    assert.ok(!tip.classList.contains('hidden'), '触发后气泡应可见');
  });
});

test('view-mode tooltip 左侧空间不足时兜底：上方优先、不足翻到下方', async () => {
  await withEditor({}, async (w) => {
    const d = w.document;
    const tip = d.getElementById('view-mode-tip');
    const btn = d.getElementById('btn-view-edit');

    const TIP_H = 60;
    Object.defineProperty(tip, 'offsetHeight', { configurable: true, value: TIP_H });
    Object.defineProperty(tip, 'offsetWidth', { configurable: true, value: 200 });
    // jsdom 里 getBoundingClientRect 全 0（未 stub 的项）或 left 很小 → 走兜底分支。
    // 按钮紧贴顶部标题栏：r.top(10) - TIP_H(60) - 8 = -58 < 8，上方放不下
    stubRect(btn, { top: 10, bottom: 32 });

    btn.dispatchEvent(new w.MouseEvent('mouseenter'));

    // 应翻到按钮下方 r.bottom + 8 = 40，而不是夹到 8px 盖住选项文字
    assert.equal(topOf(tip), 40, '左侧不足且上方放不下时应翻到按钮下方');
    assert.ok(topOf(tip) > 32, '气泡 top 应在按钮下方，不与按钮重叠');
  });
});

test('view-mode tooltip 兜底分支水平居中并夹在视口内', async () => {
  await withEditor({}, async (w) => {
    const d = w.document;
    const tip = d.getElementById('view-mode-tip');
    const btn = d.getElementById('btn-view-preview');

    const TIP_W = 240;
    Object.defineProperty(tip, 'offsetHeight', { configurable: true, value: 60 });
    Object.defineProperty(tip, 'offsetWidth', { configurable: true, value: TIP_W });
    // 强制走兜底：项左缘距窗口左边仅 40，40 - 240 - 8 < 8，左侧放不下。
    // 水平居中：中心 40+40-120 = -40 → 夹到 8
    stubRect(btn, { top: 300, bottom: 322, left: 40, width: 80 });

    btn.dispatchEvent(new w.MouseEvent('mouseenter'));

    assert.equal(parseFloat(tip.style.left), 8, '兜底分支 left 应夹到视口内（8px）');
    assert.equal(topOf(tip), 300 - 60 - 8, '兜底分支上方空间充足时应放按钮上方');
  });
});

// 用户截图反馈：原生 title 与自定义气泡同时弹出（一黑一白遮挡选项）。
// i18n 已删掉 btn-view-* 的 setTitle，init 后菜单项不应带任何原生 title。
test('view-mode 菜单项不应有原生 title（避免与自定义气泡双重提示）', async () => {
  await withEditor({}, async (w) => {
    const d = w.document;
    for (const id of ['btn-view-preview', 'btn-view-edit', 'btn-view-wysiwyg']) {
      const btn = d.getElementById(id);
      assert.ok(btn, id + ' 应存在');
      assert.equal(btn.title, '', id + ' 不应被 i18n 设置原生 title');
    }
  });
});
