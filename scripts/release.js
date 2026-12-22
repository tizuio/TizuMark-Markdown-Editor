// 发布前先自检自动更新功能（致命问题中断发布）
const { run: runUpdaterCheck } = require('./check-updater.cjs');
if (!runUpdaterCheck(['--release'])) process.exit(1);

const https = require('https');
const fs = require('fs');
const path = require('path');
const { VERSION, notesLines, writeNotes } = require('./release-notes');
// 打包发布流程：生成（落盘）发布说明，作为本次 Release 的内容来源
writeNotes();

const TOKEN = process.env.GITEE_TOKEN;
if (!TOKEN) {
  console.error('缺少 GITEE_TOKEN 环境变量：请先设置（PowerShell: $env:GITEE_TOKEN="xxx"）');
  process.exit(1);
}

const releaseBody = {
  tag_name: 'v' + VERSION,
  name: 'v' + VERSION,
  target_commitish: 'master',
  body: notesLines.join('\n'),
  prerelease: false,
};

// === 通用 API 请求函数 ===
function apiRequest(method, p, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const options = {
      hostname: 'gitee.com',
      path: `/api/v5/repos/tizu/TizuMark-Markdown-Editor/releases${p}`,
      method,
      headers: { 'Authorization': `Bearer ${TOKEN}`, 'Content-Type': 'application/json; charset=utf-8' },
    };
    if (payload) options.headers['Content-Length'] = Buffer.byteLength(payload, 'utf-8');
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try { resolve(JSON.parse(data)); } catch { resolve(data); }
        } else { reject(new Error(`HTTP ${res.statusCode}: ${data}`)); }
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// === 上传附件函数（multipart/form-data）===
function uploadFile(releaseId, filePath) {
  return new Promise((resolve, reject) => {
    const fileName = path.basename(filePath);
    const boundary = '----' + Date.now();
    const header = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: application/octet-stream\r\n\r\n`;
    const footer = `\r\n--${boundary}--\r\n`;
    const fileContent = fs.readFileSync(filePath);
    const body = Buffer.concat([Buffer.from(header, 'utf-8'), fileContent, Buffer.from(footer, 'utf-8')]);
    const options = {
      hostname: 'gitee.com',
      path: `/api/v5/repos/tizu/TizuMark-Markdown-Editor/releases/${releaseId}/attach_files`,
      method: 'POST',
      headers: { 'Authorization': `Bearer ${TOKEN}`, 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': body.length },
    };
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => {
        // 校验状态码（教训：Gitee 附件 100MB 限制返回 400 时，旧版静默 resolve 还打印 Uploaded）
        if (res.statusCode === 200 || res.statusCode === 201) {
          try { resolve(JSON.parse(data)); } catch { resolve(data); }
        } else {
          reject(new Error(`上传 ${path.basename(filePath)} 失败 HTTP ${res.statusCode}: ${String(data).slice(0, 200)}`));
        }
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// === 上传后核对附件清单（防部分成功静默漏报）===
async function verifyAssets(releaseId, expectedNames) {
  const j = await apiRequest('GET', `/${releaseId}`);
  const actual = (j.assets || []).map(a => a.name);
  const missing = expectedNames.filter(n => !actual.includes(n));
  if (missing.length) throw new Error('附件缺失: ' + missing.join(', ') + '（实际: ' + actual.join(', ') + '）');
  console.log('附件核对通过: ' + expectedNames.join(', '));
}

// === 主流程 ===
(async () => {
  // 附件路径基于脚本位置解析（历史：硬编码 D:/project/... 绝对路径，换机器即坏）
  const releaseDir = path.resolve(__dirname, '..', 'release');
  const files = [
    path.join(releaseDir, `TizuMark_${VERSION}_x64-setup.exe`),
    path.join(releaseDir, `TizuMark_${VERSION}_x64_en-US.msi`),
    path.join(releaseDir, `TizuMark_${VERSION}_x64.exe`),
    path.join(releaseDir, 'update-windows-x86_64.json'),
  ];
  // 🚨 体积硬闸（v1.3.0 教训）：Gitee 附件 100MB 硬限制，且应用内自动更新走
  // Gitee 下载 setup.exe。任何附件超限都在创建 Release 前直接中断——绝不带病上传。
  const MAX_GITEE_ASSET_MB = 100;
  for (const f of files) {
    if (!fs.existsSync(f)) { console.error('MISSING FILE: ' + f); process.exit(1); }
    const mb = fs.statSync(f).size / 1024 / 1024;
    if (mb > MAX_GITEE_ASSET_MB) {
      console.error(`体积红线：${path.basename(f)} 为 ${mb.toFixed(1)}MB，超过 Gitee 附件 ${MAX_GITEE_ASSET_MB}MB 限制！`);
      console.error('常见原因：tauri.conf.json 的 bundle.windows.webviewInstallMode 被改为 offlineInstaller（内嵌 ~290MB WebView2），');
      console.error('或 bundle.resources 混入大文件。恢复默认 downloadBootstrapper / 清理资源后重新 npm run build。');
      process.exit(1);
    }
    console.log(`体积检查通过: ${path.basename(f)} = ${mb.toFixed(1)}MB`);
  }
  const release = await apiRequest('POST', '', releaseBody);
  console.log('Created release #' + release.id);
  for (const f of files) {
    if (!fs.existsSync(f)) { console.error('MISSING FILE: ' + f); continue; }
    await uploadFile(release.id, f);
    console.log('Uploaded: ' + path.basename(f));
  }
  // 上传后核对附件齐全（Gitee 100MB 限制等失败必须暴露）
  await verifyAssets(release.id, files.map(f => path.basename(f)).filter(n =>
    fs.existsSync(path.join(releaseDir, n))));
  console.log('All done!');
})().catch(e => { console.error('FAILED:', e.message); process.exit(1); });
