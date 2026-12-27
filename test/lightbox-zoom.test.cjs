// Issue #125 灯箱缩放控制回归：
// 1) 控制栏新增 缩小/百分比/放大 | 适应宽度/100%/适应窗口 五按钮 + 分隔线；
// 2) 乘法滚轮（×1.15，替代 ±0.15 加法）、键盘 +/-/0；
// 3) 缩放上下界（min(fitScale,0.2) ~ 8）与按钮禁用态；
// 4) 三语文案齐全；既有交互（双击重置/Esc 关闭/最大化还原）不回归。
const test = require('node:test');
const assert = require('node:assert/strict');
const { withEditor } = require('./helpers/app-env.cjs');

const ZOOM_KEYS = ['lightboxZoomOut', 'lightboxZoomIn', 'lightboxFitWidth', 'lightbox100', 'lightboxFit'];
const frame = () => new Promise((r) => setTimeout(r, 60));

// 打开 SVG 灯箱并给固定尺寸：自然 2000x1000，舞台 800x300
// → fitScale = min(800/2000, 300/1000, 1) = 0.3；minScale = min(0.3, 0.2) = 0.2
function openLightbox(w, ed) {
  const svg = w.document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  ed.showLightbox(svg, 'svg');
  const overlay = w.document.querySelector('.image-lightbox');
  const el = overlay.querySelector('.lightbox-svg-wrapper');
  const stage = overlay.querySelector('.lightbox-stage');
  el.getBoundingClientRect = () => ({
    width: 2000, height: 1000, left: 0, top: 0, right: 2000, bottom: 1000, x: 0, y: 0,
  });
  Object.defineProperty(stage, 'clientWidth', { configurable: true, get: () => 800 });
  Object.defineProperty(stage, 'clientHeight', { configurable: true, get: () => 300 });
  return { overlay, el, stage };
}

const curScale = (el) => {
  const m = /scale\(([\d.]+)\)/.exec(el.style.transform);
  return m ? parseFloat(m[1]) : null;
};

test('控制栏渲染：5 缩放按钮 + 百分比标签 + 分隔线，title/aria-label 齐全', async () => {
  await withEditor({}, async (w, ed) => {
    const { overlay, el } = openLightbox(w, ed);
    await frame();

    const q = (c) => overlay.querySelector('.lightbox-zoom-' + c);
    for (const c of ['out', 'in', 'fit-width', '100', 'fit']) {
      assert.ok(q(c), '应存在 .lightbox-zoom-' + c);
      assert.ok(q(c).getAttribute('aria-label'), c + ' 应有 aria-label');
      assert.ok(q(c).title, c + ' 应有 title');
    }
    assert.equal(overlay.querySelectorAll('.lightbox-controls-sep').length, 2, '应有两条分组分隔线');
    const label = overlay.querySelector('.lightbox-zoom-label');
    assert.ok(label, '应有百分比标签');

    // title 与三语文案一致（默认 zh）
    assert.equal(q('out').title, ed.t('lightboxZoomOut'));
    assert.equal(q('in').title, ed.t('lightboxZoomIn'));
    assert.equal(q('fit-width').title, ed.t('lightboxFitWidth'));
    assert.equal(q('100').title, ed.t('lightbox100'));
    assert.equal(q('fit').title, ed.t('lightboxFit'));

    // 适应宽度/100%/适应窗口为文字按钮（Issue #125 反馈：图标大小不一、含义不明）
    assert.equal(q('fit-width').textContent, ed.t('lightboxFitWidthLabel'));
    assert.equal(q('100').textContent, ed.t('lightbox100Label'));
    assert.equal(q('fit').textContent, ed.t('lightboxFitLabel'));
    assert.equal(q('fit-width').textContent, '适应宽度');
    assert.equal(q('100').textContent, '100%');

    // initFit 后：fitScale=0.3，标签 30%，无禁用
    assert.equal(label.textContent, '30%', '初始应显示适应窗口的 30%');
    assert.equal(curScale(el), 0.3, '初始 transform 应为 scale(0.3)');
    assert.equal(q('out').disabled, false, '0.3 > minScale 0.2，缩小不应禁用');
    assert.equal(q('in').disabled, false, '放大不应禁用');
    assert.equal(q('fit').disabled, true, '初始已在适应窗口态，该按钮置灰');
    assert.equal(q('100').disabled, false, '100% 与当前不同，可用');
  });
});

test('「100%」回原始尺寸、「适应窗口」回 fitScale、最大化还原后重新适应', async () => {
  await withEditor({}, async (w, ed) => {
    const { overlay, el } = openLightbox(w, ed);
    await frame();
    const q = (c) => overlay.querySelector('.lightbox-zoom-' + c);

    q('100').click();
    assert.equal(curScale(el), 1, '点 100% 后 scale 应为 1');
    assert.equal(overlay.querySelector('.lightbox-zoom-label').textContent, '100%');

    q('fit').click();
    assert.equal(curScale(el), 0.3, '点适应窗口后应回 fitScale 0.3');
    assert.equal(overlay.querySelector('.lightbox-zoom-label').textContent, '30%');

    // 最大化/还原切换后重新 initFit，仍回 30%（既有行为不回归）
    overlay.querySelector('.lightbox-maximize').click();
    await frame();
    assert.equal(curScale(el), 0.3, '切换最大化/还原后应重新适应舞台');
    assert.equal(overlay.querySelector('.lightbox-zoom-label').textContent, '30%');
  });
});

test('「适应宽度」按舞台宽/图宽计算（800/2000 = 40%）', async () => {
  await withEditor({}, async (w, ed) => {
    const { overlay, el } = openLightbox(w, ed);
    await frame();
    overlay.querySelector('.lightbox-zoom-fit-width').click();
    assert.equal(curScale(el), 0.4, '适应宽度应为 舞台宽/图宽 = 0.4');
    assert.equal(overlay.querySelector('.lightbox-zoom-label').textContent, '40%');
  });
});

test('放大/缩小按钮 ×1.25，到边界置灰禁用', async () => {
  await withEditor({}, async (w, ed) => {
    const { overlay, el } = openLightbox(w, ed);
    await frame();
    const q = (c) => overlay.querySelector('.lightbox-zoom-' + c);
    const label = overlay.querySelector('.lightbox-zoom-label');

    q('in').click();
    assert.equal(curScale(el), 0.375, '放大一次应为 0.3×1.25 = 0.375');
    assert.equal(label.textContent, '38%', '标签四舍五入为 38%');

    q('out').click(); // 0.375/1.25 = 0.3
    q('out').click(); // 0.3/1.25 = 0.24（仍高于下限）
    assert.equal(curScale(el), 0.24, '缩小两次应为 0.24，尚未到下限');
    assert.equal(q('out').disabled, false, '未到下限不应禁用');
    q('out').click(); // 0.24/1.25 = 0.192 → 夹到 minScale 0.2
    assert.equal(curScale(el), 0.2, '缩小三次后应夹到下限 0.2');
    assert.equal(label.textContent, '20%');
    assert.equal(q('out').disabled, true, '到达下限后缩小按钮应禁用');

    q('in').click();
    assert.equal(q('out').disabled, false, '离开下限后应恢复可用');

    // 连续放大到上限 8
    for (let i = 0; i < 30; i++) q('in').click();
    assert.equal(curScale(el), 8, '连续放大应封顶在 8');
    assert.equal(q('in').disabled, true, '到达上限后放大按钮应禁用');
    assert.equal(label.textContent, '800%');
  });
});

test('滚轮乘法缩放：×1.15 / ÷1.15（替代原 ±0.15 加法）', async () => {
  await withEditor({}, async (w, ed) => {
    const { overlay, el, stage } = openLightbox(w, ed);
    await frame();

    stage.dispatchEvent(new w.WheelEvent('wheel', { deltaY: -100, clientX: 400, clientY: 150, bubbles: true, cancelable: true }));
    assert.equal(curScale(el), 0.345, '上滚应为 0.3×1.15 = 0.345');
    assert.equal(overlay.querySelector('.lightbox-zoom-label').textContent, '35%');

    stage.dispatchEvent(new w.WheelEvent('wheel', { deltaY: 100, clientX: 400, clientY: 150, bubbles: true, cancelable: true }));
    assert.equal(curScale(el), 0.3, '下滚应回到 0.3');
  });
});

test('键盘 +/-/0：加号放大、减号缩小、0 回适应窗口；Esc 仍关闭', async () => {
  await withEditor({}, async (w, ed) => {
    const { overlay, el } = openLightbox(w, ed);
    await frame();

    w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: '+' }));
    assert.equal(curScale(el), 0.375, '+ 应放大 1.25 倍');
    w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: '=' }));
    assert.equal(curScale(el), 0.375 * 1.25, '= 等同 +');
    w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: '-' }));
    assert.equal(curScale(el), 0.375, '- 应缩小 1.25 倍');
    w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: '0' }));
    assert.equal(curScale(el), 0.3, '0 应回适应窗口');

    w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape' }));
    assert.equal(w.document.querySelector('.image-lightbox'), null, 'Esc 应关闭灯箱');
  });
});

test('Mermaid 超宽 SVG 克隆件按 viewBox 显式定尺寸（修 100%/适应窗口细线塌缩）', async () => {
  await withEditor({}, async (w, ed) => {
    const svg = w.document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 6000 300');
    svg.setAttribute('width', '100%');
    svg.style.maxWidth = '6000px';
    ed.showLightbox(svg, 'svg');
    const overlay = w.document.querySelector('.image-lightbox');
    const clone = overlay.querySelector('.lightbox-svg-wrapper svg');
    assert.equal(clone.getAttribute('width'), '6000', 'width 应写为 viewBox 真实宽，替代 100%');
    assert.equal(clone.getAttribute('height'), '300', 'height 应写为 viewBox 真实高');
    assert.equal(clone.style.maxWidth, 'none', '应移除 max-width 依赖');
    assert.equal(clone.style.width, '6000px');
    assert.equal(clone.style.height, '300px');

    // 真实尺寸 6000x300 下：舞台 800x300 → fitScale = min(800/6000, 1) ≈ 0.1333
    const el = overlay.querySelector('.lightbox-svg-wrapper');
    el.getBoundingClientRect = () => ({
      width: 6000, height: 300, left: 0, top: 0, right: 6000, bottom: 300, x: 0, y: 0,
    });
    const stage = overlay.querySelector('.lightbox-stage');
    Object.defineProperty(stage, 'clientWidth', { configurable: true, get: () => 800 });
    Object.defineProperty(stage, 'clientHeight', { configurable: true, get: () => 300 });
    await frame();

    assert.equal(overlay.querySelector('.lightbox-zoom-label').textContent, '13%', '适应窗口按真实尺寸计算');
    overlay.querySelector('.lightbox-zoom-100').click();
    assert.equal(curScale(el), 1, '100% 即真实原始尺寸（不再细线）');
    overlay.querySelector('.lightbox-zoom-fit-width').click();
    assert.equal(curScale(el), 800 / 6000, '适应宽度 = 舞台宽 / 真实宽');
  });
});

test('小图 fitScale=1（适应窗口≡100%）时等价按钮置灰，放大后恢复可用', async () => {
  await withEditor({}, async (w, ed) => {
    const svg = w.document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 400 200');
    svg.setAttribute('width', '100%');
    ed.showLightbox(svg, 'svg');
    const overlay = w.document.querySelector('.image-lightbox');
    const el = overlay.querySelector('.lightbox-svg-wrapper');
    el.getBoundingClientRect = () => ({
      width: 400, height: 200, left: 0, top: 0, right: 400, bottom: 200, x: 0, y: 0,
    });
    const stage = overlay.querySelector('.lightbox-stage');
    Object.defineProperty(stage, 'clientWidth', { configurable: true, get: () => 800 });
    Object.defineProperty(stage, 'clientHeight', { configurable: true, get: () => 300 });
    await frame();

    const q = (c) => overlay.querySelector('.lightbox-zoom-' + c);
    assert.equal(overlay.querySelector('.lightbox-zoom-label').textContent, '100%', 'fitScale=1，初始即 100%');
    assert.equal(q('fit').disabled, true, '适应窗口与当前态等价 → 置灰');
    assert.equal(q('100').disabled, true, 'scale 已是 1 → 100% 置灰');
    assert.equal(q('fit-width').disabled, false, '适应宽度 800/400=2 可放大，可用');

    q('in').click();
    assert.equal(curScale(el), 1.25, '小图可放大到 125%');
    assert.equal(q('fit').disabled, false, '偏离适应窗口态后按钮恢复可用');
    q('fit').click();
    assert.equal(curScale(el), 1, '点适应窗口回 100%');
  });
});

test('双击仍重置回适应窗口（fitScale），三语缩放文案齐全', async () => {
  await withEditor({}, async (w, ed) => {
    const { overlay, el } = openLightbox(w, ed);
    await frame();

    overlay.querySelector('.lightbox-zoom-100').click();
    el.dispatchEvent(new w.MouseEvent('dblclick', { bubbles: true }));
    assert.equal(curScale(el), 0.3, '双击应重置回 fitScale 0.3');

    const data = w.TMI18nData.I18N;
    for (const lang of ['zh', 'en', 'es']) {
      for (const k of [...ZOOM_KEYS, 'lightboxFitWidthLabel', 'lightbox100Label', 'lightboxFitLabel']) {
        assert.ok(data[lang] && data[lang][k], `I18N.${lang}.${k} 应存在`);
      }
    }
    assert.equal(data.zh.lightboxFitWidth, '适应宽度');
    assert.equal(data.en.lightbox100, '100% actual size');
    assert.equal(data.es.lightboxZoomIn, 'Ampliar');
  });
});
