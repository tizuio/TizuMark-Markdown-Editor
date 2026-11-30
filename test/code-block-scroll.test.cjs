// 代码块按需滚动：CSS 默认 overflow-y:hidden（避免 Windows WebView2 always-show
// 滚动条轨道在短代码块上也出现），render 后处理 + MutationObserver 检测内容是否溢出，
// 只有真溢出才改回 auto。锁住 CSS 契约 + 后处理源码契约 + Observer 注册契约
//（jsdom layout 不可靠，不做行为断言）。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles.css'), 'utf8');
const pcSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'controllers/preview-controller.js'), 'utf8');
// 拆分后业务代码分布在 src/modules/，静态断言需覆盖全部源码（按 index.html 顺序拼接）
const appSrc = require('./helpers/app-bundle.cjs').readBundle();

test('styles.css: .code-scroll 默认 overflow-y: hidden（防短代码显示滚动条轨道）', () => {
  const block = css.match(/\.code-scroll\s*\{[^}]*\}/);
  assert.ok(block, '应存在 .code-scroll 规则');
  assert.match(block[0], /overflow-y:\s*hidden/, '默认应 hidden，Windows always-show 滚动条不会再现');
  assert.ok(/max-height:\s*300px/.test(block[0]), 'max-height: 300px 让较长的代码块（>10 行）就触发滚条，避免临界判断');
});

test('render 后处理 .code-scroll 按 scrollHeight/clientHeight 判溢出（RenderPost 共享 stage，两模式同一函数）', () => {
  // 该逻辑收敛在 src/modules/render-post.js 的 applyCodeScrollOverflow（阅读模式 render()
  // 与实时预览遮罩异步 pass 共用），静态断言走生产顺序拼接的源码全集
  assert.match(appSrc, /querySelectorAll\(['"]\.code-scroll['"]\)/, '应遍历 .code-scroll');
  assert.match(
    appSrc,
    /scrollHeight\s*>\s*el\.clientHeight\s*\+\s*1\s*\?\s*'auto'\s*:\s*'hidden'/,
    '按 scrollHeight/clientHeight+1 判溢出，溢出显式 auto（覆盖 CSS hidden）否则 hidden；注意不能清空 inline 让 CSS 接管（CSS 已是 hidden）',
  );
});

test('app.js: 注册 MutationObserver 监听 preview 子树，自动跑 .code-scroll 后处理（rAF debounce）', () => {
  // LiveReload 推新 JS 后已渲染的代码块不会重新触发 render，单靠 render 末尾调用会漏；
  // 必须有 observer 兜底任何时机出现的 .code-scroll。
  assert.match(appSrc, /new\s+MutationObserver\(/, 'DOMContentLoaded 里应 new MutationObserver');
  assert.match(appSrc, /pruneCodeScrolls/, '应有 pruneCodeScrolls 函数');
  assert.match(
    appSrc,
    /requestAnimationFrame\(pruneCodeScrolls\)/,
    'observer 回调应 rAF 内调用 pruneCodeScrolls（去抖）',
  );
  assert.match(
    appSrc,
    /\.observe\([^)]*\.preview[^)]*subtree:\s*true/,
    'observer 应监听 preview 的 childList + subtree（捕获任意位置新增的 .code-scroll）',
  );
});

test('app.js: ResizeObserver 自愈兜底——坏测量写死的 inline hidden 会被重测纠正（issue #89）', () => {
  // 坏写入只可能来自非渲染态（display:none/未入文档 → 两值均 0 → 误写 hidden）。
  // 双保险互补：① RO 覆盖「隐藏态跨帧后再显示」（0×0→实际尺寸必派发）；
  // ② rAF 延迟重测覆盖「同帧内隐藏→测量→恢复」（恢复后尺寸与 RO 上次派发值相同，
  //    RO 不派发——真机探针实锤的盲区），rAF 时布局已稳定。
  assert.match(
    appSrc,
    /typeof\s+ResizeObserver\s*!==\s*'undefined'/,
    '必须有 typeof 守卫（jsdom 无 ResizeObserver，不能让初始化崩掉）',
  );
  assert.match(appSrc, /new\s+ResizeObserver\(/, '应创建单例 ResizeObserver');
  // RO 回调里用同一谓词重测（与 prune/applyCodeScrollOverflow 一致）
  assert.match(
    appSrc,
    /el\.style\.overflowY\s*=\s*el\.scrollHeight\s*>\s*el\.clientHeight\s*\+\s*1\s*\?\s*'auto'\s*:\s*'hidden'/g,
  );
  // rAF 延迟重测：pendingScrollRecheck 防抖（每轮 mutation 只补测一次，不自我续期）
  assert.match(appSrc, /pendingScrollRecheck/, '应有 rAF 延迟重测的防抖标记');
  assert.match(
    appSrc,
    /requestAnimationFrame\(\s*\(\)\s*=>\s*\{\s*pendingScrollRecheck\s*=\s*false/,
    'prune 后应 rAF 补测一次（同帧隐藏→恢复场景 RO 不派发，唯一纠正路径）',
  );
  // 断连清扫：RO 回调感知 isConnected（唯一能收到已脱离元素回调的时机）+ prune sweep
  assert.match(
    appSrc,
    /if\s*\(\s*!el\.isConnected\s*\)\s*\{\s*codeScrollRO\.unobserve\(el\)/,
    'RO 回调应对断连元素 unobserve（元素替换后的旧目标不再有尺寸变化，只能在这里卸载）',
  );
  assert.match(
    appSrc,
    /codeScrollRO\.observe\(el\)/,
    'prune 写完 inline 后应把元素交给 RO 观察（observe 幂等，重复调用无副作用）',
  );
});

test('app.js: RO 回调写 overflowY 必须幂等且移出回调到 rAF（loop completed 回归）', () => {
  // 2026-11-28 用户反馈实时预览报错 `ResizeObserver loop completed with undelivered
  // notifications`：RO 回调里同步写被观察元素自身 overflowY 会改 content-box 宽度 →
  // 同帧二次投递。修复：先算 next 并幂等判断，样式写入移进 rAF 跨过本帧投递窗口。
  const roCb = appSrc.slice(appSrc.indexOf('new ResizeObserver((entries)'), appSrc.indexOf(': null;', appSrc.indexOf('new ResizeObserver((entries)')));
  assert.ok(roCb.includes('const nextOverflow ='), 'RO 回调应先算目标值（写前幂等）');
  assert.match(roCb, /el\.style\.overflowY === nextOverflow\) continue/, '值未变应跳过，避免无谓写入触发二次投递');
  assert.match(roCb, /requestAnimationFrame\(\(\) => \{[\s\S]*el\.style\.overflowY = /, 'overflowY 写入应移出 RO 回调到 rAF');
});

test('styles.css: 关闭「代码块滚动条」时 .preview-content.code-no-scroll .code-scroll 撑开高度不滚动', () => {
  const block = css.match(/\.preview-content\.code-no-scroll\s+\.code-scroll\s*\{[^}]*\}/);
  assert.ok(block, '应存在 .preview-content.code-no-scroll .code-scroll 规则');
  assert.ok(/max-height:\s*none\s*!important/.test(block[0]), '应 max-height: none 撑开高度随内容');
  assert.ok(/overflow:\s*visible\s*!important/.test(block[0]), '应 overflow: visible 不出现滚动条');
});

test('设置 codeScroll=false 时跳过 .code-scroll 溢出后处理（改由 CSS 撑开；条件唯一来源在共享管线）', () => {
  assert.match(appSrc, /codeScroll\s*===\s*false/, '后处理应在 settings.codeScroll === false 时跳过，不写 inline overflowY');
  // 两模式共用同一条件来源：阅读模式与遮罩都必须调 RenderPost.applyCodeScrollOverflow
  assert.match(appSrc, /RenderPost\.applyCodeScrollOverflow\(this\.app\.preview/, '阅读模式未走共享滚动条 stage（条件会分叉）');
  assert.match(appSrc, /RenderPost\.applyCodeScrollOverflow\(node/, '遮罩未走共享滚动条 stage（条件会分叉——曾写反成 === false）');
});