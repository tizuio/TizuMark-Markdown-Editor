// 外链一律系统浏览器打开（2026-11-28 用户反馈：点更新说明里的网址整个软件跳成网页）：
// Tauri WebView 默认对 <a href> 同窗口导航；capabilities 放行 create-webview-window 后
// window.open('_blank') 也会开应用内窗口——两者都不是系统默认浏览器。
// 修复：全局捕获委托接管非 # 锚点链接（排除 #preview 与 wysiwyg 遮罩防双开）→ openExternal
// → TauriApi.shellOpen；shellOpen 失败仅提示可复制 URL，不再 window.open。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { withEditor } = require('./helpers/app-env.cjs');

const ROOT = path.resolve(__dirname, '..');

test('源码静态守卫：无 window.open / location.href 外链回退，全局委托排除双开区域', () => {
  const misc = fs.readFileSync(path.join(ROOT, 'src', 'modules', 'misc-ui.js'), 'utf8');
  const updater = fs.readFileSync(path.join(ROOT, 'src', 'modules', 'updater.js'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');

  // 全局捕获委托 + 排除 #preview / wysiwyg 遮罩（防双开）
  assert.match(misc, /document\.addEventListener\('click',[\s\S]{0,2400}\btrue\);/, '缺全局捕获阶段委托');
  assert.ok(misc.includes('this.preview.contains(a)'), '全局委托未排除 #preview（会与预览拦截双开浏览器）');
  assert.ok(misc.includes("a.closest('.wysiwyg-block-mask')"), '全局委托未排除 wysiwyg 遮罩（会与 mousedown 分派双开浏览器）');
  assert.ok(misc.includes("href.startsWith('#')"), '全局委托未跳过 # 锚点（会误伤应用内跳转）');
  assert.ok(misc.includes("a.hasAttribute('download')"), '全局委托未排除带 download 的程序化下载链接（会掐掉导出下载）');
  assert.ok(/https\?:.*mailto:.*tel:/.test(misc), '全局委托缺协议白名单（会误伤 blob:/data: 等非导航链接）');
  assert.ok(misc.includes('new URL(href, location.href)'), '相对链接未绝对化');

  // openExternal 不含 window.open fallback（剔除注释行，只查实际代码）
  const stripComments = (s) => s.split('\n').filter((line) => !line.trimStart().startsWith('//')).join('\n');
  const openExternalBody = stripComments(updater.slice(updater.indexOf('openExternal(url) {'), updater.indexOf('async minimizeWindow()')));
  assert.ok(!openExternalBody.includes('window.open'), 'openExternal 仍含 window.open 回退（会在应用内开 WebView 窗口）');
  assert.ok(openExternalBody.includes("this.t('openExternalFailed')"), 'openExternal 缺失败提示');
  assert.match(openExternalBody, /mailto:\|tel:/, 'mailto/tel 失败时缺 location.href 回退（浏览器调试页会退化成不可用）');
  assert.ok(!/https\?:[\s\S]{0,120}location\.href/.test(openExternalBody), 'http(s) 不得回退 location.href（会把软件窗口导航成网页）');

  // 预览区尾部兜底、mailto/tel、EULA 均不再用 window.open / location.href
  const handleLinkBody = stripComments(misc.slice(misc.indexOf('async handlePreviewLinkClick(link)'), misc.indexOf('showImageLightbox(src)')));
  assert.ok(!handleLinkBody.includes('window.location.href'), 'mailto/tel 仍用 location.href（同窗口导航）');
  assert.ok(!handleLinkBody.includes('window.open'), '预览链接兜底仍用 window.open');
  const gplBody = stripComments(app.slice(app.indexOf("gplLink.addEventListener('click'"), app.indexOf("gplLink.addEventListener('click'") + 300));
  assert.ok(gplBody.includes('this.openExternal('), 'EULA 链接未改走 openExternal');
  assert.ok(!gplBody.includes('window.open'), 'EULA 链接仍用 window.open');

  // 三种语言均补了提示文案
  const i18n = fs.readFileSync(path.join(ROOT, 'src', 'modules', 'i18n-data.js'), 'utf8');
  assert.strictEqual((i18n.match(/openExternalFailed:/g) || []).length, 3, 'openExternalFailed 应有 zh/en/es 三份文案');
});

test('源码静态守卫：Rust 全局 on_navigation 兜底拦截外链（issue #106 第二道防线）', () => {
  // 前端 preventDefault 可被中键/右键/拖放/<meta refresh> 绕过；Rust 侧必须有全局导航守卫，
  // 拦截外链交系统浏览器，防止 WebView 跳走后自定义标题栏消失、窗口关不掉。
  const lib = fs.readFileSync(path.join(ROOT, 'src-tauri', 'src', 'lib.rs'), 'utf8');
  assert.ok(lib.includes('fn allow_navigation('), 'lib.rs 缺 allow_navigation 导航判定函数');
  assert.match(lib, /fn navigation_guard_plugin[<(]/, 'lib.rs 缺 navigation_guard_plugin 全局守卫');
  assert.match(lib, /\.on_navigation\(\|_?webview, url\|/, '守卫插件未注册 on_navigation hook');
  assert.match(lib, /\.plugin\(navigation_guard_plugin\(\)\)/, 'navigation_guard_plugin 未注册到 Builder（不会生效）');
  // 自身页面白名单 + 外链交浏览器 + 未知协议拦截
  assert.ok(lib.includes('tauri.localhost'), '未放行生产自身页面 tauri.localhost');
  assert.ok(lib.includes('localhost') && lib.includes('127.0.0.1'), '未放行 dev 自身页面');
  assert.match(lib, /scheme == "mailto" \|\| scheme == "tel"/, 'mailto/tel 未交系统浏览器');
  assert.match(lib, /open::that_detached\(target\)/, '外链未通过 open::that_detached 交系统浏览器');
  // Rust 单测存在
  assert.match(lib, /fn test_allow_navigation_internal_and_external\(/, '缺内部/外部导航判定单测');
  assert.match(lib, /fn test_allow_navigation_external_goes_browser_blocked\(/, '缺外链交浏览器/未知协议拦截单测');
});

test('更新说明链接点击：preventDefault 且走系统浏览器（不导航软件窗口）', async () => {
  await withEditor({}, async (w, ed) => {
    let opened = null;
    w.TauriApi.shellOpen = async (url) => { opened = url; return true; };

    // 模拟更新弹窗发布说明里的链接（不在 #preview 内）
    const body = w.document.getElementById('update-notes-body');
    assert.ok(body, '应存在 #update-notes-body');
    const a = w.document.createElement('a');
    a.href = 'https://gitee.com/tizu/TizuMark-Markdown-Editor/releases/tag/v1.2.7';
    a.textContent = 'release';
    body.appendChild(a);

    const ev = new w.MouseEvent('click', { bubbles: true, cancelable: true });
    a.dispatchEvent(ev);

    assert.strictEqual(ev.defaultPrevented, true, '外链点击应 preventDefault（阻止 WebView 同窗口导航）');
    assert.strictEqual(opened, a.href, '应调 TauriApi.shellOpen 用系统浏览器打开');
  });
});

test('全局委托不误伤程序化下载链接与 blob:/data: 协议（导出下载回归）', async () => {
  await withEditor({}, async (w, ed) => {
    let opened = [];
    w.TauriApi.shellOpen = async (url) => { opened.push(url); return true; };

    const cases = [
      { href: 'blob:http://tauri.localhost/abc-123', download: 'export.docx' }, // export.js 降级导出
      { href: 'blob:http://tauri.localhost/abc-123', download: null },          // 无 download 属性的 blob
      { href: 'data:text/plain;base64,SGVsbG8=', download: null },             // data: 内联资源
      { href: 'javascript:void(0)', download: null },                          // 非导航协议
    ];
    for (const c of cases) {
      const a = w.document.createElement('a');
      a.href = c.href;
      if (c.download) a.setAttribute('download', c.download);
      w.document.body.appendChild(a);
      const ev = new w.MouseEvent('click', { bubbles: true, cancelable: true });
      a.dispatchEvent(ev);
      assert.strictEqual(ev.defaultPrevented, false, `${c.href} 不应被 preventDefault（会掐掉下载/内联行为）`);
      a.remove();
    }
    assert.deepStrictEqual(opened, [], '非白名单协议不应调系统浏览器');
  });
});

test('全局委托接管 http(s) / mailto / tel / 相对链接（防软件跳走）', async () => {
  await withEditor({}, async (w, ed) => {
    const opened = [];
    w.TauriApi.shellOpen = async (url) => { opened.push(url); return true; };

    const body = w.document.getElementById('update-notes-body');
    const hrefs = [
      'https://gitee.com/tizu/TizuMark-Markdown-Editor/releases',
      'mailto:someone@example.com',
      'tel:+8613800138000',
      'releases/tag/v1.2.7', // 相对链接 → 绝对化
      '//gitee.com/tizu/TizuMark-Markdown-Editor', // 协议相对
    ];
    for (const href of hrefs) {
      const a = w.document.createElement('a');
      a.setAttribute('href', href);
      body.appendChild(a);
      const ev = new w.MouseEvent('click', { bubbles: true, cancelable: true });
      a.dispatchEvent(ev);
      assert.strictEqual(ev.defaultPrevented, true, `${href} 应被接管`);
      a.remove();
    }
    assert.strictEqual(opened.length, hrefs.length, '每个白名单链接都应调一次系统浏览器');
    assert.ok(opened.some((u) => /^mailto:/.test(u)), 'mailto 应以绝对 URL 交 shellOpen');
    assert.ok(opened.some((u) => /releases\/tag\/v1\.2\.7$/.test(u)), '相对链接应绝对化后交 shellOpen');
  });
});

test('全局委托不误伤应用内 # 锚点', async () => {
  await withEditor({}, async (w, ed) => {
    let opened = null;
    w.TauriApi.shellOpen = async (url) => { opened = url; return true; };

    const body = w.document.getElementById('update-notes-body');
    const a = w.document.createElement('a');
    a.href = '#local-anchor';
    body.appendChild(a);
    const ev = new w.MouseEvent('click', { bubbles: true, cancelable: true });
    a.dispatchEvent(ev);

    assert.strictEqual(opened, null, '# 锚点不应触发系统浏览器');
    assert.strictEqual(ev.defaultPrevented, false, '# 锚点不应被全局委托 preventDefault');
  });
});
