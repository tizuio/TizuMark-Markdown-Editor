const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root,p), 'utf8');

test('Windows installer keeps under gitee 100MB limit and retains file associations', () => {
  const config = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.equal(config.bundle.active, true);
  assert.equal(config.bundle.targets, 'all');
  // 红线：Gitee Release 附件硬限制 100MB，且应用内自动更新走 Gitee 下载 setup.exe。
  // webviewInstallMode:'offlineInstaller' 会内嵌 ~290MB WebView2 离线运行时（v1.3.0 教训），
  // 必须保持默认 downloadBootstrapper（安装时联网下载 WebView2）。
  assert.notEqual(config.bundle.windows.webviewInstallMode?.type, 'offlineInstaller');
  assert.equal(config.bundle.windows.nsis.installMode, 'currentUser');
  assert.equal(config.bundle.windows.nsis.startMenuFolder, 'TizuMark');
  assert.ok(config.bundle.windows.nsis.languages.includes('SimpChinese'));
  for (const ext of ['md','markdown','mmd','mermaid']) {
    assert.ok(config.bundle.fileAssociations.some(a=>a.ext.includes(ext)));
  }
  for (const f of Object.keys(config.bundle.resources)) {
    assert.ok(fs.existsSync(path.resolve(root,'src-tauri',f)), f);
  }
});

test('release scripts enforce gitee 100MB asset size gate before publishing (v1.3.0 lesson)', () => {
  for (const script of ['scripts/release.js', 'scripts/github-release.js']) {
    const src = read(script);
    assert.ok(src.includes('MAX_GITEE_ASSET_MB = 100'), script + ' 必须含 100MB 体积硬闸常量');
    // 守卫必须在创建 Release 之前执行（超限包不得先建出空 Release）
    const gate = src.indexOf('MAX_GITEE_ASSET_MB = 100');
    const createAt = script.includes('github-release.js')
      ? src.indexOf('creating GitHub release')
      : src.indexOf("apiRequest('POST', '', releaseBody)");
    assert.ok(createAt > gate, script + ' 的体积硬闸必须在创建 Release 之前');
  }
});

test('Rust navigation uses existing open crate, not the deprecated shell method', () => {
  const rust = read('src-tauri/src/lib.rs');
  assert.match(rust, /open::that_detached\(target\)/);
  assert.doesNotMatch(rust, /\.shell\(\)\.open\(/);
  assert.doesNotMatch(rust, /use tauri_plugin_shell::ShellExt;/);
  assert.match(rust, /\.plugin\(tauri_plugin_shell::init\(\)\)/);
  assert.match(read('src-tauri/Cargo.toml'), /^open = "=5\.3\.5"$/m);
  const lock = read('src-tauri/Cargo.lock');
  assert.match(lock, /name = "open"\nversion = "5\.3\.5"/);
  const app = lock.split('name = "tizumark"')[1].split('[[package]]')[0];
  assert.match(app, / "open",/);
  assert.match(read('src-tauri/capabilities/default.json'), /shell:allow-open/);
});

test('build script defaults to offline setup and retains a portable mode', () => {
  const bat = read('build_windows.bat');
  assert.match(bat, /if not defined MODE set "MODE=installer"/);
  assert.match(bat, /set "STATIC_VCRUNTIME=true"/);
  assert.match(bat, /call npm run build -- -- --locked/);
  assert.match(bat, /--no-bundle -- --locked/);
});
