/**
 * 外部修改自动重载（2026-12-26）——接线与行为回归测试
 *
 * 覆盖三个易回归点：
 *   ① 接线守卫（静态）：横幅「始终自动重载」按钮存在、点击绑定、轮询检测处的
 *      「设置开启 + 非脏 tab」分流、i18n 三语文案、提示走状态栏。
 *   ② 行为（jsdom）：_notifyAutoReload 提示写入底部状态栏（2026-12-26 用户反馈
 *      toast 太显眼，改用最轻的文字通道，不弹层）。
 *   ③ 行为（jsdom）：persistSettingsKey 单键落盘——不把其他设置一起写进去。
 *
 * 端到端「外部改文件 → 自动重载」由轮询定时器驱动，涉及真实文件系统与 1.5s 轮询，
 * 不在本文件模拟；分流条件以静态断言锁定。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const indexHtml = fs.readFileSync(path.join(ROOT, 'src', 'index.html'), 'utf8');
const notifyJs = fs.readFileSync(path.join(ROOT, 'src', 'modules', 'notify.js'), 'utf8');
const i18nData = fs.readFileSync(path.join(ROOT, 'src', 'modules', 'i18n-data.js'), 'utf8');

// ---------- ① 接线守卫（静态） ----------

test('index.html 横幅含「始终自动重载」按钮（ecb-auto）', () => {
  assert.match(indexHtml, /<button\s+class="ecb-btn\s+ecb-auto"\s+type="button"><\/button>/,
    '横幅动作区必须有 ecb-auto 按钮');
});

test('notify.js 绑定 ecb-auto 点击 → enableAutoReloadExternal', () => {
  assert.match(notifyJs,
    /banner\.querySelector\('\.ecb-auto'\)\.addEventListener\('click',\s*\(\)\s*=>\s*this\.enableAutoReloadExternal\(\)\)/,
    'ecb-auto 必须绑定 enableAutoReloadExternal');
});

test('enableAutoReloadExternal：开启设置 + 单键落盘 + 重载队列 + 状态栏提示', () => {
  const fn = notifyJs.match(/async\s+enableAutoReloadExternal\(\)\s*\{([\s\S]*?)\n\s*\},/);
  assert.ok(fn, 'notify.js 缺少 enableAutoReloadExternal');
  const body = fn[1];
  assert.match(body, /persistSettingsKey\('autoReloadExternal',\s*true\)/,
    '必须单键落盘（不得把面板内其他未应用设置一起写入）');
  assert.match(body, /reloadTabFromDisk/, '必须重载当前排队的变更');
  assert.match(body, /_notifyAutoReload/, '重载后必须有状态栏轻提示');
});

test('轮询检测分流：自动重载要求「设置开启 且 tab 非脏」，否则仍弹横幅', () => {
  assert.match(notifyJs,
    /this\.settings\s*&&\s*this\.settings\.autoReloadExternal\s*&&\s*!tab\.isModified/,
    '自动重载条件必须同时含 autoReloadExternal 与 !tab.isModified（脏 tab 保护）');
  assert.match(notifyJs, /autoReload\.push\(tab\)/, '满足条件的变更进入自动重载收集桶');
  // 文件被删除分支不得自动重载（reloadTabFromDisk 会报 IO 错）
  const deletedBranch = notifyJs.match(/if\s*\(tab\.fileMeta\s*!==\s*null\s*&&\s*!tab\.pendingExternalChange\)\s*this\.enqueueExternalChange\(tab\);/);
  assert.ok(deletedBranch, '文件被删除时仍走 enqueueExternalChange（横幅确认）');
});

test('i18n 三语含自动重载与表格换行文案', () => {
  for (const [lang, keys] of [
    ['zh', ["ecbAuto: '始终自动重载'", "autoReloadToast: '已自动重新加载：{name}（{time}）'", "autoReloadToastMulti: '已自动重新加载 {n} 个文件（{time}）'", "tableWrapLong: '表格长内容自动换行'"]],
    ['en', ["ecbAuto: 'Always Auto-reload'", "autoReloadToastMulti: 'Reloaded {n} files automatically (at {time})'"]],
    ['es', ["ecbAuto: 'Recargar siempre'", "autoReloadToastMulti: 'Se recargaron {n} archivos automáticamente (a las {time})'"]],
  ]) {
    for (const frag of keys) {
      assert.ok(i18nData.includes(frag), `${lang} 缺少文案：${frag}`);
    }
  }
});

test('状态栏绿色提示带呼吸绿点（方案 D，纯 CSS 伪元素）', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src', 'styles.css'), 'utf8');
  const rule = css.match(/#status-text\.status-ok::before\s*\{([\s\S]*?)\n\}/);
  assert.ok(rule, 'styles.css 缺少 #status-text.status-ok::before 规则');
  assert.match(rule[1], /animation:\s*status-breathe/, '绿点必须带呼吸动画');
  assert.match(css, /@keyframes\s+status-breathe\s*\{/, '缺少 status-breathe 关键帧');
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?#status-text\.status-ok::before\s*\{[^}]*animation:\s*none/,
    '系统减少动态效果时必须停用呼吸动画');
  assert.doesNotMatch(css.match(/#status-text\.status-ok\s*\{[^}]*\}/)[0], /background/,
    '文字部分不加底色（方案 D 是绿点+绿字，不是胶囊底）');
});

test('自动重载提示走状态栏（setStatus）+ 绿色强调 + 秒级时间戳，不再弹 toast', () => {
  const fn = notifyJs.match(/_notifyAutoReload\(reloaded\)\s*\{([\s\S]*?)\n\s*\},/);
  assert.ok(fn, 'notify.js 缺少 _notifyAutoReload');
  assert.match(fn[1], /this\.setStatus\(text,\s*\{\s*cls:\s*'status-ok',\s*duration:\s*5000\s*\}\)/,
    '必须以 status-ok 绿色强调类写状态栏（2026-12-26 用户要求稍显眼一点）');
  assert.match(fn[1], /toTimeString\(\)\.slice\(0,\s*8\)/, '时间戳必须精确到秒（HH:MM:SS）');
  assert.doesNotMatch(notifyJs, /toast-auto-reload/,
    'toast 方案已废弃，不得残留 toast-auto-reload 标记类');
});

test('i18n 三语 autoReloadToast 文案含 {time} 时间戳参数', () => {
  assert.match(i18nData, /autoReloadToast: '已自动重新加载：\{name\}（\{time\}）'/);
  assert.match(i18nData, /autoReloadToastMulti: '已自动重新加载 \{n\} 个文件（\{time\}）'/);
  assert.match(i18nData, /autoReloadToast: 'Reloaded automatically: \{name\} \(at \{time\}\)'/);
  assert.match(i18nData, /autoReloadToast: 'Recargado automáticamente: \{name\} \(a las \{time\}\)'/);
});

// ---------- ② ③ 行为（jsdom） ----------

const { buildEnv, cleanup, delay } = require('./helpers/app-env.cjs');

async function makeEditor() {
  const { w, getInitErr } = await buildEnv({ captureInitErr: true });
  await delay(300);
  return { w, ed: w.editor, getInitErr };
}

test('auto-reload 提示：状态栏绿色强调 + 秒级时间，单/多文件文案正确', async () => {
  const { w, ed, getInitErr } = await makeEditor();
  try {
    assert.strictEqual(getInitErr(), null, '初始化不应报错');
    assert.ok(ed.statusText && ed.statusText.textContent !== undefined, '状态栏元素应已初始化');

    ed._notifyAutoReload([{ name: 'a.md' }]);
    assert.match(ed.statusText.textContent, /^已自动重新加载：a\.md（\d{2}:\d{2}:\d{2}）$/,
      '单文件提示含文件名与秒级时间');
    assert.ok(ed.statusText.classList.contains('status-ok'), '应挂绿色强调类');

    ed._notifyAutoReload([{ name: 'a.md' }, { name: 'b.md' }]);
    assert.match(ed.statusText.textContent, /^已自动重新加载 2 个文件（\d{2}:\d{2}:\d{2}）$/,
      '多文件合并为一条计数提示');
  } finally { cleanup(w); }
});

test('setStatus：新提示自动清除上一条的 status-ok 强调类', async () => {
  const { w, ed, getInitErr } = await makeEditor();
  try {
    assert.strictEqual(getInitErr(), null, '初始化不应报错');
    ed._notifyAutoReload([{ name: 'a.md' }]);
    assert.ok(ed.statusText.classList.contains('status-ok'));
    ed.setStatus('其他消息'); // 常规调用不带强调类
    assert.strictEqual(ed.statusText.classList.contains('status-ok'), false,
      '强调类不得残留到后续普通状态文字');
    assert.strictEqual(ed.statusText.textContent, '其他消息');
  } finally { cleanup(w); }
});

test('persistSettingsKey：单键落盘，不影响其他已存键', async () => {
  const { w, ed, getInitErr } = await makeEditor();
  try {
    assert.strictEqual(getInitErr(), null, '初始化不应报错');
    // 预置一个只含两个键的存档，模拟旧版本 localStorage
    w.localStorage.setItem('tizumark-settings',
      JSON.stringify({ fontSize: 15, themeMode: 'dark' }));
    ed.persistSettingsKey('autoReloadExternal', true);
    const stored = JSON.parse(w.localStorage.getItem('tizumark-settings'));
    assert.strictEqual(stored.autoReloadExternal, true, '目标键已写入');
    assert.strictEqual(stored.fontSize, 15, '其他键不受影响');
    assert.strictEqual(stored.themeMode, 'dark', '其他键不受影响');
    assert.strictEqual(ed.settings.autoReloadExternal, true, '内存设置同步更新');
  } finally { cleanup(w); }
});
