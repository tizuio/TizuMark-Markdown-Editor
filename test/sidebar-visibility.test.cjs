// 侧边栏显隐「唯一写入口」回归测试（issue #139 / #134 口径收口）。
//
// 背景：v1.4.0 的 toggleSidebar 收起时漏清 applySidebarState 展开时写的 inline
// min-width(230px) → hidden 类挂上但侧栏仍占 230px（#134，1147fe0 修复）。为防两套
// 代码再分叉，显隐/宽度收口成 setSidebarVisibility 单一函数。本文件覆盖：
//   A. toggleSidebar 收起：hidden 类 + inline width/minWidth 全清 + 只在宽度有效时记忆
//   B. toggleSidebar 展开：宽度 clamp 到下限、minWidth 同步写
//   C. setSidebarVisibility(false) 的有效宽度记忆守卫（offsetWidth >= 230 才记住）
//   D. applySidebarState 与 toggleSidebar 收起后 inline 状态逐字段一致（口径统一），
//      且完整行为（applySplitterRatio/applyPanelCollapse）不回退
//
// jsdom 无布局（offsetWidth 恒 0）：「收起后真实宽度 = 0」的像素级断言由
// test/browser/sidebar-collapse-width.test.cjs 用真实浏览器覆盖。
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { withEditor } = require('./helpers/app-env.cjs');

const layoutSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'modules', 'layout.js'), 'utf8');
const MIN = 230; // TMConst.SIDEBAR_MIN_WIDTH

test('static: 显隐/宽度唯一写入口收口（toggle/show/apply 全走 setSidebarVisibility）', () => {
  assert.ok(/setSidebarVisibility\(visible\) \{/.test(layoutSrc), '应定义 setSidebarVisibility');
  assert.ok(/this\.setSidebarVisibility\(wasHidden\)/.test(layoutSrc), 'toggleSidebar 应走唯一写入口');
  assert.ok(/this\.setSidebarVisibility\(true\)/.test(layoutSrc), 'showSidebar 应走唯一写入口');
  assert.ok(/this\.setSidebarVisibility\(!this\.settings\.sidebarHidden\)/.test(layoutSrc),
    'applySidebarState 应走唯一写入口');
  // 守卫注释锚点：收起前只在量到的宽度有效时记忆
  assert.ok(/offsetWidth >= minWidth/.test(layoutSrc), '宽度记忆必须有下限守卫');
});

test('sidebar: toggleSidebar 收起/展开的 inline 状态与记忆守卫', async () => {
  await withEditor(async () => {}, async (w, ed) => {
    const sidebar = w.document.getElementById('outline-sidebar');
    assert.ok(!sidebar.classList.contains('hidden'), '初始应展开');

    let saves = 0;
    const origSave = ed.saveSettings.bind(ed);
    ed.saveSettings = () => { saves++; origSave(); };
    const widthBefore = ed.settings.outlineWidth;

    // 收起：hidden + width/minWidth 全清；jsdom offsetWidth=0 < 230 → 不洗掉偏好
    ed.toggleSidebar();
    assert.strictEqual(sidebar.classList.contains('hidden'), true, '收起应挂 hidden');
    assert.strictEqual(sidebar.style.minWidth, '', '收起必须清 inline min-width（#134 回归锚点）');
    assert.strictEqual(sidebar.style.width, '', '收起必须清 inline width');
    assert.strictEqual(ed.settings.sidebarHidden, true, 'settings.sidebarHidden 应同步');
    assert.strictEqual(ed.settings.outlineWidth, widthBefore, '无效宽度（<230px）不得写入偏好');

    // 展开：宽度 clamp 到下限、minWidth 同步写
    ed.toggleSidebar();
    assert.strictEqual(sidebar.classList.contains('hidden'), false, '再点应展开');
    assert.strictEqual(sidebar.style.minWidth, MIN + 'px', '展开应写 inline min-width');
    assert.strictEqual(parseInt(sidebar.style.width, 10), Math.max(MIN, widthBefore ?? 240),
      '展开宽度 = clamp(下限, 记忆值 ?? 240)');
    assert.strictEqual(ed.settings.sidebarHidden, false, 'settings.sidebarHidden 应同步');
    assert.ok(saves >= 2, 'toggle 两向都应 saveSettings');
  });
});

test('sidebar: setSidebarVisibility(false) 只在量到有效宽度时记忆', async () => {
  await withEditor(async () => {}, async (w, ed) => {
    const sidebar = w.document.getElementById('outline-sidebar');
    // 用 defineProperty 模拟真实布局量到的宽度（jsdom offsetWidth 恒 0）
    const setFakeWidth = (v) => {
      Object.defineProperty(sidebar, 'offsetWidth', { configurable: true, value: v });
    };
    try {
      setFakeWidth(260);
      ed.setSidebarVisibility(false);
      assert.strictEqual(ed.settings.outlineWidth, 260, '有效宽度应被记住');

      ed.setSidebarVisibility(true);
      setFakeWidth(120); // 低于下限的异常时刻
      ed.settings.outlineWidth = 260;
      ed.setSidebarVisibility(false);
      assert.strictEqual(ed.settings.outlineWidth, 260, '低于下限的宽度不得洗掉偏好');
    } finally {
      delete sidebar.offsetWidth; // 移除实例属性，恢复原型 getter
    }
  });
});

test('sidebar: applySidebarState 与 toggleSidebar 收起后 inline 状态逐字段一致，完整行为不回退', async () => {
  await withEditor(async () => {}, async (w, ed) => {
    const sidebar = w.document.getElementById('outline-sidebar');
    let splitCount = 0, collapseCount = 0;
    const origSplit = ed.applySplitterRatio.bind(ed);
    const origCollapse = ed.applyPanelCollapse.bind(ed);
    ed.applySplitterRatio = () => { splitCount++; origSplit(); };
    ed.applyPanelCollapse = () => { collapseCount++; origCollapse(); };

    // applySidebarState 收起
    ed.settings.sidebarHidden = true;
    ed.applySidebarState();
    const applyState = {
      hidden: sidebar.classList.contains('hidden'),
      width: sidebar.style.width,
      minWidth: sidebar.style.minWidth,
    };
    assert.ok(splitCount > 0 && collapseCount > 0, 'applySidebarState 必须保留比例/折叠重算副作用');

    // toggleSidebar 收起（先展开复位）
    ed.settings.sidebarHidden = false;
    ed.applySidebarState();
    ed.toggleSidebar();
    assert.deepStrictEqual(
      {
        hidden: sidebar.classList.contains('hidden'),
        width: sidebar.style.width,
        minWidth: sidebar.style.minWidth,
      },
      applyState,
      '两条路径收起后的 inline 状态必须逐字段一致'
    );
  });
});
