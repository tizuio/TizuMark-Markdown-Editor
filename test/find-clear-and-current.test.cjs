'use strict';
// 回归测试：搜索清空 x / 清空后不留高亮 / 关闭搜索栏清高亮 / 当前匹配与普通匹配色区分
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { buildEnv, cleanup, delay } = require('./helpers/app-env.cjs');

const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles.css'), 'utf8');
const TEXT = 'foo bar foo\nbaz foo end';

async function withFind(fn, text = TEXT) {
  const { w } = await buildEnv({ captureInitErr: true });
  await delay(300);
  const ed = w.editor;
  ed.viewMode = 'edit';
  // jsdom 无 scrollIntoView，补空实现避免滚动调用抛错
  w.HTMLElement.prototype.scrollIntoView = () => {};
  ed.cm.setValue(text);
  // jsdom harness 不跑完整预览渲染管线，直接挂载一个与编辑器文本一致的预览节点
  const pv = w.document.createElement('div');
  pv.className = 'preview-content';
  pv.textContent = text;
  w.document.body.appendChild(pv);
  ed.preview = pv;
  try { await fn({ w, ed }); } finally { cleanup(w); }
}

function inputFind(w, val) {
  const fi = w.document.getElementById('find-input');
  fi.value = val;
  fi.dispatchEvent(new w.Event('input'));
}

function currentMarks(ed) {
  return ed.findMarks.filter(m => m && m.className && m.className.includes('search-match-current'));
}

test('html/css: 搜索框内有清空 x；当前匹配色与其余匹配色不同', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.html'), 'utf8');
  assert.ok(/id="find-clear"/.test(html), '编辑/双栏查找框应含清空按钮 #find-clear');
  assert.ok(/id="preview-find-clear"/.test(html), '预览查找框应含清空按钮 #preview-find-clear');
  assert.ok(/\.find-clear-btn\.hidden\s*\{[^}]*display:\s*none/.test(css), '清空按钮隐藏规则应显式定义');

  const other = css.match(/\.search-match\s*\{([^}]*)\}/);
  const cur = css.match(/\.search-match\.search-match-current\s*\{([^}]*)\}/);
  const pcur = css.match(/\.preview-content\s+mark\.search-match\.preview-search-hl-current\s*\{([^}]*)\}/);
  assert.ok(other && cur && pcur, '普通 / 编辑当前 / 预览当前三条规则均应存在');
  const bg = s => (s.match(/background-color:\s*(#[0-9a-f]+)/i) || [])[1];
  assert.strictEqual(bg(other[1]), '#b8e6d4', '其余匹配为薄荷奶绿');
  assert.strictEqual(bg(cur[1]), '#2c5a48', '编辑区当前匹配为墨松绿');
  assert.strictEqual(bg(pcur[1]), bg(cur[1]), '预览当前匹配与编辑区当前匹配同色');
  assert.ok(!/box-shadow|border:|gradient/i.test(other[1] + cur[1] + pcur[1]), '高亮为纯色，无描边/边框/渐变');
});

test('find: 点搜索框 x 立即清空高亮（编辑区 + 预览），面板保持打开且替换框不清', async () => {
  await withFind(async ({ w, ed }) => {
    const fi = w.document.getElementById('find-input');
    const ri = w.document.getElementById('replace-input');
    const clearBtn = w.document.getElementById('find-clear');
    const panel = w.document.getElementById('find-panel');
    panel.classList.remove('hidden'); // 前置：查找栏处于打开状态
    ri.value = 'replacement';
    inputFind(w, 'foo');
    await delay(220);
    assert.strictEqual(ed.findMarks.length, 3, '前置：3 处 foo 高亮');
    assert.ok(ed.preview.querySelectorAll('mark.preview-search-hl').length >= 1, '前置：预览有高亮');
    assert.ok(!clearBtn.classList.contains('hidden'), '有内容时清空 x 可见');

    clearBtn.click();
    assert.strictEqual(fi.value, '', '点 x 后搜索框为空');
    assert.strictEqual(ed.findMarks.length, 0, '编辑区高亮立即清空');
    assert.strictEqual(ed.preview.querySelectorAll('mark.search-match').length, 0, '预览高亮立即清空');
    assert.strictEqual(currentMarks(ed).length, 0, '当前匹配高亮清空');
    assert.strictEqual(w.document.getElementById('find-count').textContent, '', '计数清空');
    assert.ok(!panel.classList.contains('hidden'), '点 x 不关闭查找栏');
    assert.strictEqual(ri.value, 'replacement', '点 x 不清替换框');
    assert.ok(clearBtn.classList.contains('hidden'), '空搜索框时清空 x 隐藏');
    await delay(220); // 确认防抖任务不会复活高亮
    assert.strictEqual(ed.findMarks.length, 0, '防抖后仍无残留高亮');
  });
});

test('find: 手动删字清空搜索框（不点 x）同样清除高亮', async () => {
  await withFind(async ({ w, ed }) => {
    inputFind(w, 'foo');
    await delay(220);
    assert.strictEqual(ed.findMarks.length, 3, '前置：3 处高亮');
    inputFind(w, '');
    assert.strictEqual(ed.findMarks.length, 0, '删空后编辑区高亮清空');
    assert.strictEqual(ed.preview.querySelectorAll('mark.search-match').length, 0, '删空后预览高亮清空');
    assert.strictEqual(w.document.getElementById('find-count').textContent, '', '删空后计数清空');
  });
});

test('find: 关闭搜索栏（点 × / Ctrl+F 二次触发）清除两处高亮', async () => {
  await withFind(async ({ w, ed }) => {
    const fi = w.document.getElementById('find-input');
    inputFind(w, 'foo');
    await delay(220);
    assert.strictEqual(ed.findMarks.length, 3, '前置：编辑区高亮');
    assert.ok(ed.preview.querySelectorAll('mark.search-match').length >= 1, '前置：预览高亮');

    w.document.getElementById('find-close').click();
    assert.strictEqual(ed.findMarks.length, 0, '点 × 关闭后编辑区无高亮');
    assert.strictEqual(ed.preview.querySelectorAll('mark.search-match').length, 0, '点 × 关闭后预览无高亮');

    // 再按 Ctrl+F 打开（保留上次关键词重建高亮），再按一次关闭
    ed.toggleFindPanel();
    assert.strictEqual(ed.findMarks.length, 3, '重新打开恢复高亮');
    ed.toggleFindPanel();
    assert.strictEqual(ed.findMarks.length, 0, 'Ctrl+F 二次关闭后编辑区无高亮');
    assert.strictEqual(ed.preview.querySelectorAll('mark.search-match').length, 0, 'Ctrl+F 二次关闭后预览无高亮');
    assert.strictEqual(ed.findCurrentIndex, -1, '当前匹配索引复位');
    assert.ok(fi.value === 'foo', '关闭面板不清空搜索框内容');
  });
});

test('find: 上一个/下一个切换当前匹配，current 类始终恰好 1 处且位置同步移动', async () => {
  await withFind(async ({ w, ed }) => {
    inputFind(w, 'foo');
    await delay(220);
    assert.strictEqual(ed.findMarks.length, 3, '3 处匹配');
    assert.strictEqual(ed.findCurrentIndex, 0, '初始当前项为第 1 处');
    assert.strictEqual(currentMarks(ed).length, 1, '编辑区仅 1 处当前高亮');
    assert.ok(ed.findMarks[0].className.includes('search-match-current'), '第 1 处带 current 类');
    assert.ok(!ed.findMarks[1].className.includes('search-match-current'), '第 2 处不带 current 类');
    assert.strictEqual(ed.preview.querySelectorAll('mark.preview-search-hl-current').length, 1, '预览仅 1 处当前高亮');

    // 现有 find-next 从光标出发（第一次点仍在首个匹配），点两次移到第 2 处
    w.document.getElementById('find-next').click();
    w.document.getElementById('find-next').click();
    assert.strictEqual(ed.findCurrentIndex, 1, '下一个移到第 2 处');
    assert.strictEqual(currentMarks(ed).length, 1, '编辑区仍仅 1 处当前高亮');
    assert.ok(ed.findMarks[1].className.includes('search-match-current'), '第 2 处带 current 类');
    assert.ok(!ed.findMarks[0].className.includes('search-match-current'), '第 1 处已还原普通高亮');
    assert.strictEqual(ed.preview.querySelectorAll('mark.preview-search-hl-current').length, 1, '预览同步仅 1 处当前高亮');

    w.document.getElementById('find-prev').click();
    assert.strictEqual(ed.findCurrentIndex, 0, '上一个回到第 1 处');
    assert.strictEqual(currentMarks(ed).length, 1, '编辑区仍仅 1 处当前高亮');
    assert.strictEqual(ed.preview.querySelectorAll('mark.preview-search-hl-current').length, 1, '预览同步仅 1 处当前高亮');
  });
});

test('preview-find: 预览搜索框 x 清空与当前匹配色', async () => {
  await withFind(async ({ w, ed }) => {
    const pfi = w.document.getElementById('preview-find-input');
    const pclear = w.document.getElementById('preview-find-clear');
    const ppanel = w.document.getElementById('preview-find-panel');
    ppanel.classList.remove('hidden'); // 前置：预览查找栏处于打开状态
    pfi.value = 'foo';
    pfi.dispatchEvent(new w.Event('input'));
    await delay(220);
    const marks = ed.preview.querySelectorAll('mark.preview-search-hl');
    assert.ok(marks.length >= 1, '前置：预览匹配高亮');
    assert.ok(!pclear.classList.contains('hidden'), '预览搜索框有内容时 x 可见');

    w.document.getElementById('preview-find-next').click();
    assert.strictEqual(ed.preview.querySelectorAll('mark.preview-search-hl-current').length, 1, '预览当前匹配仅 1 处');

    pclear.click();
    assert.strictEqual(pfi.value, '', '预览搜索框已清空');
    assert.strictEqual(ed.preview.querySelectorAll('mark.search-match').length, 0, '预览高亮清空');
    assert.strictEqual(w.document.getElementById('preview-find-count').textContent, '', '预览计数清空');
    assert.ok(!ppanel.classList.contains('hidden'), '点预览搜索框 x 不关闭面板');
    assert.ok(pclear.classList.contains('hidden'), '预览搜索框空时 x 隐藏');
  });
});
