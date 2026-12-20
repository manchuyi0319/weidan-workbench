// electron/updater.js —— 应用内自动更新（基于 GitHub Releases，免费，不依赖第三方更新服务）
//
// 流程：
//   1. 页面请求检查更新 → 查 GitHub 最新 Release（tag 如 v1.2.1），与 app.getVersion() 比大小
//   2. 用户点「立即更新」→ 下载 Release 里的 Windows x64 zip 到系统临时目录 → 解压
//   3. 用临时目录里的新版本 exe 以 --apply-update=<manifest> 启动（不抢单实例锁、不碰用户数据目录）
//   4. 旧进程退出 → 新版本把临时目录覆盖到安装目录 → 启动安装目录里的新版本 → 自己退出
// 用户数据（工作区文件夹、localStorage）只在本机，更新过程不上传任何数据。
const { app, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const https = require('https');
const { spawn } = require('child_process');

const REPO_OWNER = 'manchuyi0319';
const REPO_NAME = 'weidan-workbench';
const UA = 'weidan-workbench-updater';
const STAGE_DIR = path.join(os.tmpdir(), 'weidan-update');

// 测试时可指向本地模拟的 GitHub API；正式运行走 GitHub
const apiLatestUrl = () =>
  process.env.WB_UPDATE_API || `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`;

function cleanEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  return env;
}

function openStream(url, headers = {}, redirects = 6) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { reject(new Error('更新地址无效')); return; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') { reject(new Error('只支持 http/https 地址')); return; }
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.get(u, { headers: { 'User-Agent': UA, ...headers }, timeout: 20000 }, (res) => {
      const code = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
        res.resume();
        if (redirects <= 0) { reject(new Error('重定向次数过多')); return; }
        const next = new URL(res.headers.location, u).toString();
        openStream(next, headers, redirects - 1).then(resolve, reject);
        return;
      }
      resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error('网络超时')));
    req.on('error', reject);
  });
}

function readBody(res) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve(Buffer.concat(chunks)));
    res.on('error', reject);
  });
}

async function fetchJson(url) {
  const res = await openStream(url, { Accept: 'application/vnd.github+json' });
  const body = await readBody(res);
  if (res.statusCode === 404) return null;
  if (res.statusCode !== 200) throw new Error(`GitHub API 返回 ${res.statusCode}`);
  return JSON.parse(body.toString('utf8'));
}

function parseVer(v) {
  return String(v || '').replace(/^v/i, '').split(/[.\-+]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
}

function cmpVer(a, b) {
  const A = parseVer(a);
  const B = parseVer(b);
  for (let i = 0; i < 3; i++) {
    if ((A[i] || 0) !== (B[i] || 0)) return (A[i] || 0) > (B[i] || 0) ? 1 : -1;
  }
  return 0;
}

/** 查询 GitHub 最新 Release，返回是否有新版本 */
async function checkUpdate() {
  const current = app.getVersion();
  const base = { ok: true, current, repo: `${REPO_OWNER}/${REPO_NAME}` };
  const rel = await fetchJson(apiLatestUrl());
  if (!rel) return { ...base, available: false, reason: '尚无发布版本' };
  const latest = String(rel.tag_name || '').replace(/^v/i, '');
  if (!latest) return { ...base, available: false, reason: '发布信息缺少版本号' };
  const assets = Array.isArray(rel.assets) ? rel.assets : [];
  const asset = assets.find((a) => /win.*x64.*\.zip$/i.test(a.name)) || assets.find((a) => /\.zip$/i.test(a.name));
  const available = cmpVer(latest, current) > 0 && !!asset;
  return {
    ...base,
    available,
    latest,
    notes: String(rel.body || '').slice(0, 4000),
    pageUrl: rel.html_url || `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`,
    publishedAt: rel.published_at || '',
    asset: asset
      ? {
          name: asset.name,
          size: asset.size || 0,
          apiUrl: asset.url || `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/assets/${asset.id}`,
          browserUrl: asset.browser_download_url || '',
        }
      : null,
  };
}

function downloadOne(url, dest, sizeHint, onProgress) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    openStream(url, { Accept: 'application/octet-stream' }).then((res) => {
      if (res.statusCode !== 200) {
        res.resume();
        fail(new Error(`下载失败（HTTP ${res.statusCode}）`));
        return;
      }
      const total = Number(res.headers['content-length']) || sizeHint || 0;
      let received = 0;
      let lastTick = 0;
      const ws = fs.createWriteStream(dest);
      res.on('data', (chunk) => {
        received += chunk.length;
        const now = Date.now();
        if (onProgress && (now - lastTick > 150 || (total && received >= total))) {
          lastTick = now;
          onProgress({
            phase: 'download',
            received,
            total,
            percent: total ? Math.min(100, (received / total) * 100) : 0,
          });
        }
      });
      res.on('error', (e) => { ws.destroy(); fail(e); });
      ws.on('error', (e) => { res.destroy(); fail(e); });
      ws.on('finish', () => {
        if (settled) return;
        if (!received) { fail(new Error('下载到的文件为空')); return; }
        if (total && received !== total) { fail(new Error('下载不完整，请重试')); return; }
        settled = true;
        if (onProgress) onProgress({ phase: 'download', received, total: total || received, percent: 100 });
        resolve();
      });
      res.pipe(ws);
    }, fail);
  });
}

/** 先走 GitHub API 资源地址（api.github.com，可拿到 302 直链），失败再退回浏览器下载地址 */
async function downloadAsset(asset, dest, onProgress) {
  const urls = [asset.apiUrl, asset.browserUrl].filter(Boolean);
  let lastErr = null;
  for (const url of urls) {
    try {
      await downloadOne(url, dest, asset.size || 0, onProgress);
      return;
    } catch (e) {
      lastErr = e;
      try { fs.rmSync(dest, { force: true }); } catch (_) {}
    }
  }
  throw lastErr || new Error('没有可用的下载地址');
}

function extractZip(zipPath, destDir) {
  const sysTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const bin = fs.existsSync(sysTar) ? sysTar : 'tar';
  return new Promise((resolve, reject) => {
    const p = spawn(bin, ['-xf', zipPath, '-C', destDir], { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { if (err.length < 2000) err += d.toString(); });
    p.on('error', (e) => reject(new Error('无法解压更新包：' + e.message)));
    p.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error('解压更新包失败' + (err ? '：' + err.trim().slice(0, 300) : `（退出码 ${code}）`)));
    });
  });
}

/** 更新包外层可能多套一层目录，找到含 exe 的那一层 */
function findAppDir(root, exeName) {
  if (fs.existsSync(path.join(root, exeName))) return root;
  const dirs = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(root, e.name));
  for (const sub of dirs) {
    if (fs.existsSync(path.join(sub, exeName))) return sub;
  }
  const lower = exeName.toLowerCase();
  for (const sub of dirs) {
    for (const f of fs.readdirSync(sub)) {
      if (f.toLowerCase() === lower) return sub;
    }
  }
  return null;
}

/** 下载 → 解压 → 启动临时目录里的新 exe（它会完成替换） */
async function downloadAndStage(info, onProgress) {
  if (!app.isPackaged) throw new Error('开发模式（未打包）不支持自动更新');
  if (process.platform !== 'win32') throw new Error('当前只支持 Windows 自动更新');
  if (!info || !info.available || !info.asset) throw new Error('没有可下载的安装包');

  fs.rmSync(STAGE_DIR, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 });
  const stageRoot = path.join(STAGE_DIR, 'v' + info.latest);
  const pkgDir = path.join(stageRoot, 'pkg');
  fs.mkdirSync(pkgDir, { recursive: true });
  const zipPath = path.join(stageRoot, 'update.zip');

  await downloadAsset(info.asset, zipPath, onProgress);
  if (onProgress) onProgress({ phase: 'extract' });
  await extractZip(zipPath, pkgDir);
  try { fs.rmSync(zipPath, { force: true }); } catch (e) {}

  const exeName = path.basename(app.getPath('exe'));
  const stagedDir = findAppDir(pkgDir, exeName);
  if (!stagedDir) throw new Error('更新包里没有找到 ' + exeName);

  const manifestPath = path.join(stageRoot, 'update.json');
  const manifest = {
    appDir: path.dirname(app.getPath('exe')),
    stagingDir: stagedDir,
    exeName,
    fromPid: process.pid,
    version: info.latest,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  if (onProgress) onProgress({ phase: 'launch' });
  await new Promise((resolve, reject) => {
    const child = spawn(path.join(stagedDir, exeName), ['--apply-update=' + manifestPath], {
      cwd: stagedDir,
      detached: true,
      stdio: 'ignore',
      env: cleanEnv(),
    });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
  return manifest;
}

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); }
}

/** 替换模式入口：由 --apply-update=<manifest> 启动，不建窗口 */
async function runApplyUpdate(manifestPath) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const writeLog = (msg) => {
    try { fs.appendFileSync(path.join(os.tmpdir(), 'weidan-update.log'), `[${new Date().toISOString()}] ${msg}\n`); } catch (e) {}
  };
  let info = null;
  try {
    info = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    try { dialog.showErrorBox('微单工坊 更新失败', '读取更新清单失败：' + e.message); } catch (_) {}
    app.exit(1);
    return;
  }
  const relaunchOld = () => {
    try {
      const oldExe = path.join(info.appDir, info.exeName);
      if (fs.existsSync(oldExe)) {
        spawn(oldExe, [], { cwd: info.appDir, detached: true, stdio: 'ignore', env: cleanEnv() }).unref();
      }
    } catch (e) {}
  };
  try {
    // 等旧进程完全退出（最多 30 秒）
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline && pidAlive(info.fromPid)) await sleep(250);
    await sleep(600);

    // 覆盖安装目录；文件被占用（旧进程/杀毒）时重试
    let lastErr = null;
    for (let i = 0; i < 30; i++) {
      try {
        fs.cpSync(info.stagingDir, info.appDir, { recursive: true, force: true });
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        await sleep(500);
      }
    }
    if (lastErr) throw lastErr;

    writeLog(`ok -> v${info.version} (${info.appDir})`);
    const child = spawn(path.join(info.appDir, info.exeName), [], {
      cwd: info.appDir,
      detached: true,
      stdio: 'ignore',
      env: cleanEnv(),
    });
    child.on('error', (e) => writeLog('relaunch error: ' + ((e && e.message) || e)));
    child.unref();
    await sleep(500);
    app.exit(0);
  } catch (e) {
    writeLog('apply failed: ' + ((e && e.stack) || e));
    try {
      dialog.showErrorBox('微单工坊 更新失败', '替换程序文件时出错，将重新打开旧版本。\n' + ((e && e.message) || e));
    } catch (_) {}
    relaunchOld();
    app.exit(1);
  }
}

/** 正常启动时清理上次更新残留的临时目录（尽力而为） */
function cleanupStale() {
  try { fs.rmSync(STAGE_DIR, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 }); } catch (e) {}
}

module.exports = {
  REPO_OWNER,
  REPO_NAME,
  checkUpdate,
  downloadAndStage,
  runApplyUpdate,
  cleanupStale,
};
