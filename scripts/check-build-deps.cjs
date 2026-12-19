// Check an existing npm ci installation against the current lockfile without networking.
// The hidden npm lock describes installed package identities/integrities. Check actual
// package.json versions too, and ignore only explicitly incompatible optional packages.
const fs = require('node:fs');
const path = require('node:path');

function accepts(list, current) {
  if (!Array.isArray(list) || list.length === 0) return true;
  if (list.includes('!' + current)) return false;
  const positives = list.filter(v => !v.startsWith('!'));
  return !positives.length || positives.includes(current);
}
function incompatible(pkg, platform, arch, libc) {
  return !accepts(pkg.os, platform) || !accepts(pkg.cpu, arch) ||
    (libc && !accepts(pkg.libc, libc));
}
function check(root, platform = process.platform, arch = process.arch, libc = null) {
  const json = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
  const lock = json('package-lock.json');
  const installed = json('node_modules/.package-lock.json');
  const manifest = json('package.json');
  if (!lock.packages || !lock.packages[''] || !installed.packages) throw new Error('Missing npm lock metadata');
  const top = lock.packages[''];
  for (const key of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const a = manifest[key] || {}, b = top[key] || {};
    if (Object.keys(a).length !== Object.keys(b).length || Object.keys(a).some(k => a[k] !== b[k])) {
      throw new Error('package.json and package-lock.json disagree: ' + key);
    }
  }
  for (const [rel, expected] of Object.entries(lock.packages)) {
    if (!rel) continue;
    if (expected.optional && incompatible(expected, platform, arch, libc)) continue;
    const actual = installed.packages[rel];
    if (!actual) throw new Error('Missing cached dependency: ' + rel);
    for (const key of ['version', 'integrity', 'resolved']) {
      if (actual[key] !== expected[key]) throw new Error('Dependency changed: ' + rel + ' (' + key + ')');
    }
    if (json(path.join(rel, 'package.json')).version !== expected.version)
      throw new Error('Installed version differs: ' + rel);
  }
  return true;
}
if (require.main === module) {
  try {
    const libc = process.platform === 'linux'
      ? (process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl') : null;
    check(path.resolve(__dirname, '..'), process.platform, process.arch, libc);
    console.log('Existing node_modules matches package-lock.json. Reusing local dependencies.');
  } catch (error) {
    console.log('Local dependencies need repair: ' + error.message);
    process.exitCode = 1;
  }
}
module.exports = { check, accepts };
