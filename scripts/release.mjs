#!/usr/bin/env node
// scripts/release.mjs —— 一条命令发布新版本（免费：GitHub Releases 当更新源）
//
// 做四件事：
//   1) 打包 Windows x64 应用（npm run dist）
//   2) 压成 zip（dist/release/weidan-workbench-<版本>-win32-x64.zip）
//   3) 把源码同步到 GitHub main（仅 git 跟踪的文件；dist / node_modules / 本地工作区不会上传）
//   4) 建 Release 并上传 zip（已安装的旧版本启动后会自动发现新版本，点一下就能升级）
//
// 用法：
//   npm run release                          # 正常发布（要求工作区干净、package.json 版本已改）
//   npm run release -- --skip-build          # 跳过打包，用 dist/ 现有产物
//   npm run release -- --skip-build --build-dir=<dir>  # 用 WB_OUT_DIR 打出的临时目录（dist 里的程序正在运行时）
//   npm run release -- --replace --skip-build --build-dir=<dir>  # Release 已存在时覆盖替换 3 个资产（修错包重发）
//   npm run release -- --notes "更新说明"     # 自定义更新说明
//   npm run release -- --notes-file notes.md # 从文件读更新说明
//   npm run release -- --sync-only           # 只同步源码到 GitHub，不发 Release
//   npm run release -- --allow-dirty         # 跳过「工作区干净」检查
//
// 前置：npm install 过；系统有 tar.exe（Win10+ 自带）；gh auth login 过（有 repo 权限）
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OWNER = 'manchuyi0319';
const REPO = 'weidan-workbench';
const SLUG = `${OWNER}/${REPO}`;
const APP_DIR_NAME = '微单工坊-win32-x64';
const EXE_NAME = '微单工坊.exe';
// 提交身份统一用 GitHub noreply 邮箱，不暴露个人邮箱
const AUTHOR_NAME = 'manchuyi0319';
const AUTHOR_EMAIL = '284166786+manchuyi0319@users.noreply.github.com';

const ARGV = process.argv.slice(2);
const flag = (name) => ARGV.includes(name);
// 同时支持 `--name value` 与 `--name=value`（之前只认前者，按本文件注释传等号会被静默忽略 → 误用旧 dist 打包）
const opt = (name) => {
  const eq = ARGV.find((a) => a.startsWith(name + '='));
  if (eq) return eq.slice(name.length + 1);
  const i = ARGV.indexOf(name);
  return i >= 0 && i + 1 < ARGV.length && !ARGV[i + 1].startsWith('--') ? ARGV[i + 1] : '';
};

const log = (msg) => console.log(`\n[release] ${msg}`);
const die = (msg) => {
  console.error(`\n[release] 失败：${msg}`);
  process.exit(1);
};

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', ...opts });
  if (r.status !== 0) die(`${cmd} ${args.join(' ')} 退出码 ${r.status}`);
}

function ghApi(method, endpoint, body, { allowFail = false } = {}) {
  const args = ['api', '--method', method, endpoint, '-H', 'Accept: application/vnd.github+json'];
  let tmp = '';
  if (body !== undefined) {
    tmp = path.join(os.tmpdir(), `weidan-gh-${process.pid}-${Date.now()}.json`);
    fs.writeFileSync(tmp, JSON.stringify(body), 'utf8');
    args.push('--input', tmp);
  }
  const r = spawnSync('gh', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (tmp) {
    try { fs.rmSync(tmp, { force: true }); } catch (e) {}
  }
  if (r.error) die('找不到 gh 命令（需先安装 GitHub CLI 并 gh auth login）');
  if (r.status !== 0) {
    if (allowFail) return null;
    die(`gh api ${method} ${endpoint} 失败：${(r.stderr || r.stdout || '').trim()}`);
  }
  const out = (r.stdout || '').trim();
  return out ? JSON.parse(out) : null;
}

function git(args) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) die(`git ${args.join(' ')} 失败：${(r.stderr || '').trim()}`);
  return r.stdout;
}

/** 把 git 跟踪的文件同步成 GitHub main 上的一个提交（走 API，github.com 被墙只通 API 时也能用） */
function syncSource() {
  const remoteRef = ghApi('GET', `repos/${SLUG}/git/ref/heads/main`, undefined, { allowFail: true });
  let parentSha = '';
  let remoteTreeSha = '';
  let remoteTree = {};
  if (remoteRef && remoteRef.object) {
    parentSha = remoteRef.object.sha;
    const commit = ghApi('GET', `repos/${SLUG}/git/commits/${parentSha}`);
    remoteTreeSha = commit.tree.sha;
    const tree = ghApi('GET', `repos/${SLUG}/git/trees/${remoteTreeSha}?recursive=1`);
    for (const ent of tree.tree || []) {
      if (ent.type === 'blob') remoteTree[ent.path] = ent.sha;
    }
  } else {
    // 空仓库不能直接建 tree，先用 Contents API 建一个占位提交，后面再整体替换成真实源码
    ghApi('PUT', `repos/${SLUG}/contents/.bootstrap`, {
      message: 'chore: init',
      content: Buffer.from('init\n').toString('base64'),
      author: { name: AUTHOR_NAME, email: AUTHOR_EMAIL },
      committer: { name: AUTHOR_NAME, email: AUTHOR_EMAIL },
    });
    const ref = ghApi('GET', `repos/${SLUG}/git/ref/heads/main`);
    parentSha = ref.object.sha;
    const commit = ghApi('GET', `repos/${SLUG}/git/commits/${parentSha}`);
    remoteTreeSha = commit.tree.sha;
    remoteTree = { '.bootstrap': 'placeholder' };
  }

  const localTreeSha = git(['rev-parse', 'HEAD^{tree}']).trim();
  if (parentSha && remoteTreeSha === localTreeSha) {
    log('源码无变化，跳过同步');
    return parentSha;
  }

  log('同步源码到 GitHub（仅 git 跟踪文件；dist / node_modules / 本地工作区不会上传）');
  const entries = git(['ls-files', '-s', '-z']).split('\0').filter(Boolean).map((line) => {
    const tab = line.indexOf('\t');
    const meta = line.slice(0, tab).split(' ');
    return { mode: meta[0], sha: meta[1], path: line.slice(tab + 1) };
  });
  const files = entries.map((e) => e.path).sort();
  // 内容统一按 LF 上传，与 git 仓库里的存储格式一致（Windows 工作区可能是 CRLF）
  const tree = entries.map((e) => ({
    path: e.path,
    mode: e.mode,
    type: 'blob',
    content: fs.readFileSync(path.join(ROOT, e.path), 'utf8').replace(/\r\n/g, '\n'),
  }));
  for (const oldPath of Object.keys(remoteTree)) {
    if (!files.includes(oldPath)) tree.push({ path: oldPath, mode: '100644', type: 'blob', sha: null });
  }

  const treeBody = { tree };
  if (parentSha) treeBody.base_tree = remoteTreeSha;
  const newTree = ghApi('POST', `repos/${SLUG}/git/trees`, treeBody);
  const message = opt('--message') || git(['log', '-1', '--pretty=%s']).trim() || 'sync source';
  const identity = { name: AUTHOR_NAME, email: AUTHOR_EMAIL, date: new Date().toISOString() };
  const commit = ghApi('POST', `repos/${SLUG}/git/commits`, {
    message,
    tree: newTree.sha,
    parents: parentSha ? [parentSha] : [],
    author: identity,
    committer: identity,
  });
  if (parentSha) ghApi('PATCH', `repos/${SLUG}/git/refs/heads/main`, { sha: commit.sha, force: false });
  else ghApi('POST', `repos/${SLUG}/git/refs`, { ref: 'refs/heads/main', sha: commit.sha });
  log(`源码已同步：${commit.sha.slice(0, 7)} ${message}`);
  return commit.sha;
}

/** 发布前强校验：待压缩安装目录里的 app.asar 必须就是 package.json 的目标版本，且包含关键模块 */
function verifyBuild(appDir, version) {
  const asarPath = path.join(appDir, 'resources', 'app.asar');
  if (!fs.existsSync(asarPath)) die(`没找到 ${asarPath}（打包产物不完整）`);
  let asar;
  try { asar = require('@electron/asar'); } catch (e) { die('缺少 @electron/asar，无法校验打包产物（先 npm install）'); }
  let pkg = null;
  let files = [];
  try {
    files = asar.listPackage(asarPath).map((x) => String(x).replace(/\\/g, '/').replace(/^\/+/, ''));
    pkg = JSON.parse(asar.extractFile(asarPath, 'package.json').toString('utf8'));
  } catch (e) {
    die(`读取 ${asarPath} 失败：${(e && e.message) || e}`);
  }
  if (String(pkg.version) !== String(version)) {
    die(
      `打包产物版本不一致：${appDir} 的 app.asar 是 v${pkg.version}，package.json 要求 v${version}。\n` +
      `多半是打包到了旧 dist/（可能正被运行中的程序占用）。请用 WB_OUT_DIR=<临时目录> node scripts/build.mjs 打新产物，\n` +
      `再用 --build-dir <临时目录>（或 --build-dir=<临时目录>）发布。`
    );
  }
  const need = ['media/assemble.js', 'media/tts.js', 'media/router.js', 'adapters/video.js', 'electron/updater.js'];
  const missing = need.filter((f) => !files.includes(f));
  if (missing.length) die(`打包产物缺少关键文件：${missing.join(', ')}（${appDir}）`);
  log(`打包产物校验通过：app.asar v${pkg.version}，${files.length} 个文件（${appDir}）`);
}

function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const version = pkg.version;
  const tag = 'v' + version;

  if (!flag('--allow-dirty')) {
    const dirty = git(['status', '--porcelain']).trim();
    if (dirty) die('工作区不干净，先 commit 再发布（或加 --allow-dirty 跳过检查）：\n' + dirty);
  }

  const auth = spawnSync('gh', ['auth', 'status'], { cwd: ROOT, encoding: 'utf8' });
  if (auth.status !== 0) die('gh 未登录，先运行 gh auth login');

  // 1) 打包（--build-dir 可指向 WB_OUT_DIR 打出来的临时目录，避开被运行中程序占用的 dist/）
  const buildDir = opt('--build-dir') ? path.resolve(opt('--build-dir')) : path.join(ROOT, 'dist');
  const appDir = path.join(buildDir, APP_DIR_NAME);
  if (opt('--build-dir')) log(`使用指定打包目录：${appDir}`);
  else if (flag('--skip-build')) log(`未指定 --build-dir，使用默认 dist：${appDir}`);
  if (!flag('--skip-build')) {
    log('打包 Windows x64 应用（scripts/build.mjs）');
    const env = {
      ...process.env,
      ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/',
    };
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs')], { cwd: ROOT, stdio: 'inherit', env });
    if (r.status !== 0) die('打包失败');
  } else {
    log('跳过打包，使用已打好的产物');
  }
  if (!fs.existsSync(path.join(appDir, EXE_NAME))) die(`没找到打包产物：${appDir}\\${EXE_NAME}`);
  verifyBuild(appDir, version);

  // 2) 压缩 zip（排除调试日志）
  const relDir = path.join(ROOT, 'dist', 'release');
  fs.mkdirSync(relDir, { recursive: true });
  const zipName = `weidan-workbench-${version}-win32-x64.zip`;
  const zipPath = path.join(relDir, zipName);
  try { fs.rmSync(zipPath, { force: true }); } catch (e) {}
  log(`压缩 ${zipName}`);
  const entries = fs.readdirSync(appDir).filter((n) => !/\.log$/i.test(n));
  const tarExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  run(fs.existsSync(tarExe) ? tarExe : 'tar', ['-a', '-c', '-f', zipPath, '-C', appDir, ...entries]);
  const zipSize = fs.statSync(zipPath).size;
  log(`压缩完成：${zipName}（${(zipSize / 1048576).toFixed(1)} MB）`);

  // 2b) 快速更新包：只含 resources/app.asar（约 0.2MB），应用内更新默认下这个
  const appZipName = `weidan-workbench-${version}-app.zip`;
  const appZipPath = path.join(relDir, appZipName);
  try { fs.rmSync(appZipPath, { force: true }); } catch (e) {}
  run(fs.existsSync(tarExe) ? tarExe : 'tar', ['-a', '-c', '-f', appZipPath, '-C', appDir, path.join('resources', 'app.asar')]);
  const appZipSize = fs.statSync(appZipPath).size;
  log(`压缩完成：${appZipName}（${(appZipSize / 1024).toFixed(0)} KB，应用内快速更新包）`);

  // 更新清单：告诉应用该下哪个包 + SHA-256 校验
  const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  const electronVer = fs.readFileSync(path.join(appDir, 'version'), 'utf8').trim();
  const manifest = {
    version,
    // +fast 标记：v1.2.2/1.2.3 旧更新器只认不带后缀的 electron 值，会走整包下载；
    // 新版更新器会剥掉 + 后缀再比较，走 app.asar 快速更新
    electron: `${electronVer}+fast`,
    app: { name: appZipName, size: appZipSize, sha256: sha256(appZipPath) },
    full: { name: zipName, size: zipSize, sha256: sha256(zipPath) },
  };
  const manifestPath = path.join(relDir, 'update.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  log(`更新清单 update.json：electron ${electronVer}，快速包 ${(appZipSize / 1024).toFixed(0)} KB`);

  // 3) 同步源码
  const sha = syncSource();
  if (flag('--sync-only')) {
    log('--sync-only：已同步源码，不发 Release');
    return;
  }

  // 4) 建 Release 并上传安装包（--replace：Release 已存在时覆盖替换资产，用于修错包重发）
  const notesText = opt('--notes-file')
    ? fs.readFileSync(path.resolve(ROOT, opt('--notes-file')), 'utf8')
    : (opt('--notes') ||
      `### 微单工坊 ${tag}\n\n- 应用内更新：启动后自动检查新版本，点击左侧提示即可下载、替换并重启完成升级（Electron 运行时不变时只下载约 0.2 MB 的应用补丁）\n- 用户数据只存本机工作区，更新不上传任何数据\n`);
  const notesPath = path.join(os.tmpdir(), `weidan-release-notes-${process.pid}.md`);
  fs.writeFileSync(notesPath, notesText, 'utf8');

  const exists = ghApi('GET', `repos/${SLUG}/releases/tags/${tag}`, undefined, { allowFail: true });
  if (exists) {
    if (!flag('--replace')) {
      try { fs.rmSync(notesPath, { force: true }); } catch (e) {}
      die(`Release ${tag} 已存在。要覆盖修包加 --replace；或先执行 gh release delete ${tag} --yes`);
    }
    log(`Release ${tag} 已存在：--replace 覆盖替换 3 个资产（全量 ${(zipSize / 1048576).toFixed(1)} MB / 快速包 ${(appZipSize / 1024).toFixed(0)} KB / update.json）`);
    const upAll = spawnSync('gh', ['release', 'upload', tag, zipPath, appZipPath, manifestPath, '--repo', SLUG, '--clobber'], { cwd: ROOT, stdio: 'inherit' });
    if (upAll.status !== 0) { try { fs.rmSync(notesPath, { force: true }); } catch (e) {} die('替换 Release 资产失败'); }
    if (opt('--notes') || opt('--notes-file')) {
      const ed = spawnSync('gh', ['release', 'edit', tag, '--repo', SLUG, '--notes-file', notesPath], { cwd: ROOT, stdio: 'inherit' });
      if (ed.status !== 0) log('⚠️ 更新说明编辑失败（资产已替换成功，可稍后手动改说明）');
    }
    try { fs.rmSync(notesPath, { force: true }); } catch (e) {}
    log(`替换发布完成：https://github.com/${SLUG}/releases/tag/${tag}（源码 ${String(sha).slice(0, 7)}，快速包 ${(appZipSize / 1024).toFixed(0)} KB）`);
    return;
  }

  log(`创建 Release ${tag} 并上传完整安装包（${(zipSize / 1048576).toFixed(1)} MB，上传需要一点时间）`);
  const r = spawnSync('gh', ['release', 'create', tag, zipPath, '--repo', SLUG, '--target', 'main', '--title', `微单工坊 ${tag}`, '--notes-file', notesPath], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  try { fs.rmSync(notesPath, { force: true }); } catch (e) {}
  if (r.status !== 0) die('创建 Release 失败');

  log('上传快速更新包与 update.json');
  const up = spawnSync('gh', ['release', 'upload', tag, appZipPath, manifestPath, '--repo', SLUG], { cwd: ROOT, stdio: 'inherit' });
  if (up.status !== 0) die('上传快速更新包失败');
  log(`发布完成：https://github.com/${SLUG}/releases/tag/${tag}（源码 ${String(sha).slice(0, 7)}，快速包 ${(appZipSize / 1024).toFixed(0)} KB）`);
}

main();
