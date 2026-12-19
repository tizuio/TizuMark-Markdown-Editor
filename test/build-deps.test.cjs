const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { check } = require('../scripts/check-build-deps.cjs');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

test('dependency validation adopts existing matching npm ci install and rejects stale/incomplete installs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tm-build-deps-'));
  const write = (name, obj) => {
    const dest = path.join(dir, name);
    fs.mkdirSync(path.dirname(dest), {recursive:true});
    fs.writeFileSync(dest, JSON.stringify(obj));
  };
  try {
    const manifest = {dependencies:{foo:'1.0.0'}};
    const foo = {version:'1.0.0',resolved:'https://example.invalid/foo.tgz',integrity:'sha512-example'};
    const win = {version:'1.0.0',optional:true,os:['win32'],cpu:['x64']};
    const linux = {version:'1.0.0',optional:true,os:['linux']};
    write('package.json',manifest);
    const lock = {packages:{'':manifest,'node_modules/foo':foo,'node_modules/win':win,'node_modules/linux':linux}};
    write('package-lock.json',lock);
    const hidden = {packages:{'node_modules/foo':foo,'node_modules/win':win}};
    write('node_modules/.package-lock.json',hidden);
    write('node_modules/foo/package.json',{version:'1.0.0'});
    write('node_modules/win/package.json',{version:'1.0.0'});
    assert.equal(check(dir,'win32','x64'),true);
    delete hidden.packages['node_modules/win'];
    write('node_modules/.package-lock.json',hidden);
    assert.throws(()=>check(dir,'win32','x64'),/Missing cached dependency/);
    hidden.packages['node_modules/win']=win;
    write('node_modules/.package-lock.json',hidden);
    write('node_modules/foo/package.json',{version:'2.0.0'});
    assert.throws(()=>check(dir,'win32','x64'),/Installed version differs/);
    write('node_modules/foo/package.json',{version:'1.0.0'});
    lock.packages['node_modules/foo']={...foo, integrity:'sha512-new'};
    write('package-lock.json',lock);
    assert.throws(()=>check(dir,'win32','x64'),/Dependency changed/);
    write('package.json',{dependencies:{foo:'2.0.0'}});
    assert.throws(()=>check(dir,'win32','x64'),/disagree/);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('double-click build entry points pause and propagate exact result',()=>{
  for (const mode of ['incremental','full']) {
    const s=read('build_'+mode+'.bat');
    assert.ok(s.includes('call "%~dp0build_windows.bat" '+mode));
    assert.match(s,/set "BUILD_RESULT=%errorlevel%"/);
    assert.match(s,/pause/);
    assert.match(s,/exit \/b %BUILD_RESULT%/);
    assert.ok(s.includes('\r\n'));
  }
});

test('incremental branch avoids clean and npm ci on matching cache; full cleans only project target',()=>{
  const s=read('build_windows.bat');
  const quick=s.slice(s.indexOf('echo === INCREMENTAL'),s.indexOf('\r\n:repair_deps\r\n'));
  assert.match(quick,/set "CARGO_NET_OFFLINE=true"/);
  assert.match(quick,/node scripts\/check-build-deps\.cjs/);
  assert.match(quick,/goto :check/);
  assert.doesNotMatch(quick,/cargo clean|npm ci/);
  // Anchor to the actual label, not the goto line.
  const fullBlock=s.slice(s.indexOf('\r\n:full_deps\r\n'),s.indexOf('\r\n:check\r\n'));
  assert.match(fullBlock,/set "CARGO_NET_OFFLINE=false"/);
  assert.match(fullBlock,/npm ci --prefer-offline/);
  assert.match(fullBlock,/cargo clean --manifest-path "src-tauri\\Cargo.toml" --target-dir "%CARGO_TARGET_DIR%"/);
  assert.match(s,/set "CARGO_TARGET_DIR=%CD%\\src-tauri\\target"/);
  assert.doesNotMatch(s,/npm cache clean|cargo cache|\.cargo\\registry/);
});
