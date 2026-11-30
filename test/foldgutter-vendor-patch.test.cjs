// foldgutter 空指针竞态 vendor 补丁守卫（2026-11-28 用户反馈：实时预览模式报错
// `Cannot read properties of null (reading 'options')`）：
// CM5 的 onViewportChange 排 400ms 定时器，期间关闭 foldGutter（离开源码模式）会把
// cm.state.foldGutter 置 null 而不取消定时器，回调到期读 null.options 抛错。
// 修复只存在于 gitignore 的 vendor 副本 src/lib/codemirror/addon/fold/foldgutter.js，
// 由 ensure-vendor 从 node_modules 确定性再生后自动重打（applyTizuMarkFoldGutterPatches，
// 幂等 marker + 锚点丢失 exit 1）。本测试守住补丁链路不静默丢失。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

test('vendor 补丁①：ensure-vendor 含 foldgutter 补丁重打步骤且被调用', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'ensure-vendor.mjs'), 'utf8');
  assert.match(
    src,
    /function applyTizuMarkFoldGutterPatches\(\) \{/,
    'ensure-vendor 缺 foldgutter 补丁重打步骤（vendor 再生会抹掉实时预览空指针修复）'
  );
  assert.match(
    src,
    /applyTizuMarkFoldGutterPatches\(\);\s*\n/,
    'ensure-vendor 的 foldgutter 补丁步骤未被调用'
  );
});

test('vendor 补丁②：三处补丁项均有幂等 marker', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'ensure-vendor.mjs'), 'utf8');
  const fn = src.slice(src.indexOf('function applyTizuMarkFoldGutterPatches()'));
  const end = fn.indexOf('}\n\napplyTizuMarkFoldGutterPatches();');
  assert.notStrictEqual(end, -1, '无法定位 applyTizuMarkFoldGutterPatches 函数体');
  const body = fn.slice(0, end);
  assert.ok(body.includes('if (!cm.state.foldGutter) return;'), '缺 updateFoldInfo 空守卫补丁项');
  assert.ok(body.includes('if (tmState && tmState.changeUpdate) clearTimeout(tmState.changeUpdate);'), '缺 teardown 取消定时器补丁项');
  assert.ok(body.includes('if (cm.state.foldGutter !== state) return;'), '缺迟到回调实例一致性校验补丁项');
});

test('vendor 补丁③：锚点丢失时 exit 1（静默跳过 = 修复悄悄消失）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'ensure-vendor.mjs'), 'utf8');
  const fn = src.slice(src.indexOf('function applyTizuMarkFoldGutterPatches()'));
  const end = fn.indexOf('}\n\napplyTizuMarkFoldGutterPatches();');
  assert.match(
    fn.slice(0, end),
    /if \(bad > 0\) \{[\s\S]{0,200}process\.exit\(1\);/,
    'ensure-vendor foldgutter 补丁锚点丢失时未 exit 1'
  );
});

test('vendor 补丁④：工作区 vendor 副本当前已含三处修复（补丁缺失 = 实时预览空指针复发）', () => {
  const f = path.join(ROOT, 'src', 'lib', 'codemirror', 'addon', 'fold', 'foldgutter.js');
  assert.ok(fs.existsSync(f), 'src/lib/codemirror/addon/fold/foldgutter.js 缺失（先 npm install 触发 ensure-vendor）');
  const lib = fs.readFileSync(f, 'utf8');
  assert.ok(lib.includes('if (!cm.state.foldGutter) return;'), 'vendor 副本缺 updateFoldInfo 空守卫');
  assert.ok(lib.includes('if (tmState && tmState.changeUpdate) clearTimeout(tmState.changeUpdate);'), 'vendor 副本缺 teardown 取消定时器');
  assert.ok(lib.includes('if (cm.state.foldGutter !== state) return;'), 'vendor 副本缺迟到回调实例一致性校验');
  // 三处补丁 marker 均应恰好出现一次（幂等，无重复打补丁）
  assert.strictEqual((lib.match(/if \(!cm\.state\.foldGutter\) return;/g) || []).length, 1, '空守卫应恰好一处');
  assert.strictEqual((lib.match(/clearTimeout\(tmState\.changeUpdate\)/g) || []).length, 1, 'teardown 取消定时器应恰好一处');
  assert.strictEqual((lib.match(/cm\.state\.foldGutter !== state/g) || []).length, 1, '实例校验应恰好一处');
});
