/**
 * 数学公式补全提示的可见性对齐：
 * 斜杠命令面板、工具栏「结构插入」下拉、右键「结构插入」子菜单三处必须显示
 * 完全一致的「输入 \ 可唤起 KaTeX 命令补全」提示，且样式同源。
 *
 * 运行：node scripts/run-tests.cjs math-hint-wiring
 */
'use strict';
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('math-hint: 三处数学公式入口的提示文案一致', () => {
  const slash = read('src/modules/slash.js');
  const html = read('src/index.html');

  const sm = slash.match(/action:\s*'insert-math-block'[^}]*?desc:\s*'([^']*)'/);
  assert.ok(sm, 'slash 数学公式命令应带 desc');
  // slash.js 里源码写成 '\\'（转义后一个反斜杠），HTML 里是字面 '\'
  const expected = sm[1].replace(/\\\\/g, '\\');
  assert.match(expected, /KaTeX/, '提示应点名 KaTeX');
  assert.match(expected, /\\/, '提示应提示输入反斜杠');

  const re = /<div\s+class="[^"]*has-desc[^"]*"\s+data-action="insert-math-block"[^>]*>[\s\S]*?<span class="menu-desc">([^<]*)<\/span>/g;
  const hits = Array.from(html.matchAll(re));
  assert.strictEqual(hits.length, 2,
    '工具栏结构插入下拉 + 右键结构插入子菜单都应带第二行说明');
  for (const h of hits) {
    assert.strictEqual(h[1], expected, '菜单提示应与斜杠面板文案完全一致');
  }
  assert.match(html, /class="dropdown-item has-desc" data-action="insert-math-block"/,
    '工具栏结构插入项应有 has-desc');
  assert.match(html, /class="context-menu-item has-desc" data-action="insert-math-block"/,
    '右键结构插入项应有 has-desc');
});

test('math-hint: 第二行说明样式与 slash-desc 同源', () => {
  const css = read('src/styles.css');
  assert.match(css, /\.menu-desc\s*\{[\s\S]{0,320}?font-size:\s*calc\(var\(--ui-font-size\)\s*\*\s*0\.7692\)/,
    'menu-desc 应与 slash-desc 同字号');
  assert.match(css, /\.menu-desc\s*\{[\s\S]{0,320}?color:\s*var\(--text-secondary\)/,
    'menu-desc 应与 slash-desc 同色');
  assert.match(css, /\.dropdown-item\.has-desc[\s\S]{0,200}?flex-wrap:\s*wrap/,
    '工具栏项应允许第二行换行');
  assert.match(css, /\.context-menu-item\.has-desc[\s\S]{0,200}?flex-wrap:\s*wrap/,
    '右键项应允许第二行换行');
});
