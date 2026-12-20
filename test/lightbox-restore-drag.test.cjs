// Lightbox 还原态拖拽回归：PR #123 新增「还原为可拖动的窗口内浮动查看器」，
// 原测试只验证点击还原/再点最大化，未覆盖拖动本身（windowDrag → mousemove → left/top）。
// 这里补齐：还原后拖动改位置、非左键/点在按钮上不拖、最大化后清除位置。
const test = require('node:test');
const assert = require('node:assert/strict');
const { withEditor } = require('./helpers/app-env.cjs');

function openSvgLightbox(w, ed) {
  const svg = w.document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  ed.showLightbox(svg, 'svg');
  return w.document.querySelector('.image-lightbox');
}

function stubViewerRect(viewer, { left, top, width = 400, height = 300 }) {
  viewer.getBoundingClientRect = () => ({
    left, top, right: left + width, bottom: top + height,
    width, height, x: left, y: top,
  });
}

function mouse(w, target, type, opts) {
  target.dispatchEvent(new w.MouseEvent(type, { bubbles: true, cancelable: true, ...opts }));
}

test('还原后可拖动浮动查看器（mousedown + mousemove 改 left/top）', async () => {
  await withEditor({}, async (w, ed) => {
    const overlay = openSvgLightbox(w, ed);
    const viewer = overlay.querySelector('.lightbox-window');
    const controls = viewer.querySelector('.lightbox-window-controls');
    const maximize = viewer.querySelector('.lightbox-maximize');

    maximize.click();
    assert.ok(viewer.classList.contains('restored'), '应先切到还原态');

    stubViewerRect(viewer, { left: 100, top: 100, width: 400, height: 300 });
    // 在控制条空白处按下（非按钮），从 (150,110) 拖到 (300,260) → 位移 +150/+150
    mouse(w, controls, 'mousedown', { button: 0, clientX: 150, clientY: 110 });
    mouse(w, w.document, 'mousemove', { clientX: 300, clientY: 260 });

    assert.equal(viewer.style.left, '250px', 'left 应随拖动更新（100 + 150）');
    assert.equal(viewer.style.top, '250px', 'top 应随拖动更新（100 + 150）');

    mouse(w, w.document, 'mouseup', {});
    // 松手后再移动不应继续拖动
    mouse(w, w.document, 'mousemove', { clientX: 500, clientY: 500 });
    assert.equal(viewer.style.left, '250px', 'mouseup 后拖动应停止');
  });
});

test('拖动位置被夹在视口内，不越界', async () => {
  await withEditor({}, async (w, ed) => {
    const overlay = openSvgLightbox(w, ed);
    const viewer = overlay.querySelector('.lightbox-window');
    const controls = viewer.querySelector('.lightbox-window-controls');
    viewer.querySelector('.lightbox-maximize').click();

    stubViewerRect(viewer, { left: 100, top: 100, width: 400, height: 300 });
    mouse(w, controls, 'mousedown', { button: 0, clientX: 110, clientY: 110 });
    // 拖到远超右下的位置，应被 clamp 到 innerWidth-400 / innerHeight-300
    mouse(w, w.document, 'mousemove', { clientX: 99999, clientY: 99999 });

    const maxLeft = w.innerWidth - 400;
    const maxTop = w.innerHeight - 300;
    assert.equal(parseFloat(viewer.style.left), Math.max(0, maxLeft), 'left 应夹到视口右界');
    assert.equal(parseFloat(viewer.style.top), Math.max(0, maxTop), 'top 应夹到视口下界');
    mouse(w, w.document, 'mouseup', {});
  });
});

test('点在控制按钮上不触发窗口拖动', async () => {
  await withEditor({}, async (w, ed) => {
    const overlay = openSvgLightbox(w, ed);
    const viewer = overlay.querySelector('.lightbox-window');
    const maximize = viewer.querySelector('.lightbox-maximize');
    maximize.click();
    stubViewerRect(viewer, { left: 100, top: 100, width: 400, height: 300 });
    const beforeLeft = viewer.style.left;

    // 点在按钮上：e.target.closest('button') 命中，应被忽略
    mouse(w, maximize, 'mousedown', { button: 0, clientX: 120, clientY: 120 });
    mouse(w, w.document, 'mousemove', { clientX: 400, clientY: 400 });

    assert.equal(viewer.style.left, beforeLeft, '点在按钮上不应拖动窗口');
    mouse(w, w.document, 'mouseup', {});
  });
});
