// 搜索高亮配色回归测试
// 复现 bug：搜索高亮原来是黄色（#ffe24d），与 Markdown ==高亮== 的黄色（var(--color-warning)）几乎一样，
// 预览里搜索高亮是 <mark> 元素，还会被 .preview-content mark 的黄色规则以更高特异性覆盖，导致两者无法区分。
// 修复：搜索高亮改为薄荷马卡龙 #b8e6d4（其余匹配，深字）/ 墨松绿 #2c5a48（当前匹配，白字），
// 与 Markdown ==高亮== 的黄色明显区分；无渐变、无边框/描边、无阴影。
// 本测试直接从 styles.css 断言规则，避免 jsdom 不加载外部样式的不可靠性。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles.css'), 'utf8');

test('search highlight: 其余匹配为薄荷奶绿，当前匹配为墨松绿白字，且与 Markdown 黄色高亮区分', () => {
  // 1) 编辑区 .search-match 背景为薄荷马卡龙纯色 + 深字，无描边/阴影
  const m = css.match(/\.search-match\s*\{([^}]*)\}/);
  assert.ok(m, '.search-match 规则应存在');
  assert.ok(/background-color:\s*#b8e6d4/i.test(m[1]),
    '.search-match 背景应为薄荷奶绿 #b8e6d4，而非黄色或高饱和蓝绿');
  assert.ok(/color:\s*#1c4237/i.test(m[1]),
    '.search-match 文字应为深墨绿 #1c4237');
  assert.ok(!/background-color:\s*#ffe24d/i.test(m[1]),
    '.search-match 不应再是旧黄色 #ffe24d');
  assert.ok(!/box-shadow|border:|gradient/i.test(m[1]),
    '.search-match 不应有描边、边框或渐变');

  // 2) 预览中的搜索高亮是 <mark>，需更高特异性规则覆盖 .preview-content mark 的黄色
  const pm = css.match(/\.preview-content\s+mark\.search-match\s*\{([^}]*)\}/);
  assert.ok(pm, '应存在 .preview-content mark.search-match 规则，确保预览搜索高亮不被 Markdown 黄色覆盖');
  assert.ok(/background-color:\s*#b8e6d4/i.test(pm[1]),
    '预览搜索高亮背景也应为 #b8e6d4');
  assert.ok(/color:\s*#1c4237/i.test(pm[1]),
    '预览搜索高亮文字也应为 #1c4237');
  assert.ok(!/box-shadow|border:|gradient/i.test(pm[1]),
    '预览搜索高亮不应有描边、边框或渐变');

  // 3) 当前匹配为低饱和墨松绿实底 + 白字，与其余薄荷奶绿拉开明度差
  const cur = css.match(/\.search-match\.search-match-current\s*\{([^}]*)\}/);
  assert.ok(cur && /background-color:\s*#2c5a48/i.test(cur[1]) && /color:\s*#ffffff/i.test(cur[1]),
    '当前匹配应为墨松绿 #2c5a48 配白字');
  assert.ok(!/box-shadow|border:|gradient/i.test(cur[1]),
    '当前匹配不应有描边、边框或渐变');

  // 4) 暗色主题覆盖：其余深墨绿白字、当前松绿白字
  assert.ok(/\[data-theme="dark"\][^{]*\.search-match[^{]*\{[^}]*background-color:\s*#264d43[^}]*color:\s*#ffffff/i.test(css),
    '暗色主题其余匹配应为深墨绿 #264d43 配白字');
  assert.ok(/\[data-theme="dark"\][^{]*\.search-match\.search-match-current[^{]*\{[^}]*background-color:\s*#3d8a6e[^}]*color:\s*#ffffff/i.test(css),
    '暗色主题当前匹配应为松绿 #3d8a6e 配白字');

  // 5) Markdown ==高亮== 仍保持黄色（var(--color-warning)），与搜索色不同
  assert.ok(
    /\.preview-content\s+mark\s*\{[^}]*background-color:\s*var\(--color-warning\)/s.test(css),
    'Markdown ==高亮== 应保持黄色 var(--color-warning)'
  );
});
