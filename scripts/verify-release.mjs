#!/usr/bin/env node
// scripts/verify-release.mjs —— 发布后「上传资产」强校验（防止再出现 1.4.0 把旧 1.3.2 打包上传的事故）
//
// 校验对象是 GitHub Release 上真实上传的资产（不是本地构建目录）：
//   1) update.json：version 与目标一致，app/full 的 name、size 与 Release 资产一致，sha256 为 64 位十六进制
//   2) app.zip：下载后重算 SHA-256 == update.json；解压读 resources/app.asar 内 package.json 的 version == 目标版本，且关键文件齐全
//   3) 全量 zip：不整包下载（151MB 太慢），用 HTTP Range 读 ZIP 中央目录 → 取 resources/app.asar 的 CRC32 / 原始大小，
//      必须与 app.zip 里那份 app.asar 完全一致（CRC32 + 大小）；同时核对资产大小 == update.json
//
// 用法：node scripts/verify-release.mjs [version]   （默认取 package.json 的 version）
// 前置：能访问 api.github.com 与 github.com 下载直链（公开仓库无需登录）。

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SLUG = 'manchuyi0319/weidan-workbench';
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = String(process.argv[2] || pkg.version).replace(/^v/i, '');
const tag = 'v' + version;

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail: String(detail || '') });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

async function fetchBuffer(url, { range = null, accept = 'application/octet-stream', timeoutMs = 180000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const headers = { 'User-Agent': 'weidan-verify', Accept: accept, 'Cache-Control': 'no-cache' };
    if (range) headers.Range = range;
    const res = await fetch(url, { redirect: 'follow', headers, signal: ctrl.signal });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, buf, headers: res.headers, url: res.url };
  } finally { clearTimeout(timer); }
}

function fmtBytes(n) {
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}

/* ---------------- ZIP 中央目录（支持 ZIP64 基础情形） ---------------- */
function findEocd(buf) {
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      return {
        i,
        entries: buf.readUInt16LE(i + 10),
        cdSize: buf.readUInt32LE(i + 12),
        cdOffset: buf.readUInt32LE(i + 16),
      };
    }
  }
  return null;
}

async function fetchZipCentralDirectory(url, totalSize) {
  // 先取尾部 256KB（EOCD + 中央目录通常在尾部）
  const tailLen = Math.min(totalSize, 256 * 1024);
  const tailRes = await fetchBuffer(url, { range: `bytes=${totalSize - tailLen}-${totalSize - 1}` });
  if (tailRes.status !== 206) {
    throw new Error(`Release 下载地址不支持 Range（HTTP ${tailRes.status}），无法免整包校验全量 zip`);
  }
  const tail = tailRes.buf;
  let eocd = findEocd(tail);
  if (!eocd) throw new Error('未在 zip 尾部找到 EOCD');
  let cdSize = eocd.cdSize;
  let cdOffset = eocd.cdOffset;
  let entries = eocd.entries;
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff || entries === 0xffff) {
    // ZIP64：locator 紧挨 EOCD 前 20 字节
    const loc = eocd.i - 20;
    if (loc >= 0 && tail.readUInt32LE(loc) === 0x07064b50) {
      const z64Off = Number(tail.readBigUInt64LE(loc + 8));
      const zr = await fetchBuffer(url, { range: `bytes=${z64Off}-${z64Off + 55}` });
      if (zr.status !== 206 || zr.buf.length < 56 || zr.buf.readUInt32LE(0) !== 0x06064b50) throw new Error('ZIP64 EOCD 读取失败');
      entries = Number(zr.buf.readBigUInt64LE(32));
      cdSize = Number(zr.buf.readBigUInt64LE(40));
      cdOffset = Number(zr.buf.readBigUInt64LE(48));
    }
  }
  let cd;
  const cdStartInTail = cdOffset - (totalSize - tailLen);
  if (cdStartInTail >= 0 && cdStartInTail + cdSize <= tail.length) {
    cd = tail.slice(cdStartInTail, cdStartInTail + cdSize);
  } else {
    const cr = await fetchBuffer(url, { range: `bytes=${cdOffset}-${cdOffset + cdSize - 1}` });
    if (cr.status !== 206 || cr.buf.length !== cdSize) throw new Error(`中央目录读取失败（HTTP ${cr.status}，${cr.buf.length}/${cdSize}）`);
    cd = cr.buf;
  }
  const list = [];
  let p = 0;
  while (p + 46 <= cd.length && cd.readUInt32LE(p) === 0x02014b50) {
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    const name = cd.slice(p + 46, p + 46 + nameLen).toString('utf8');
    list.push({
      name,
      method: cd.readUInt16LE(p + 10),
      crc: cd.readUInt32LE(p + 16),
      csize: cd.readUInt32LE(p + 20),
      usize: cd.readUInt32LE(p + 24),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return { entries, list };
}

function extractWithTar(zipPath, destDir) {
  const sysTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const bin = fs.existsSync(sysTar) ? sysTar : 'tar';
  const r = spawnSync(bin, ['-xf', zipPath, '-C', destDir], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error('解压失败：' + ((r.stderr || r.stdout || '').slice(0, 300)));
}

async function main() {
  console.log(`校验 Release ${tag}（${SLUG}）\n`);

  // 加 cb 防缓存：GitHub API 未认证 GET 可能命中 CDN 缓存（替换资产后仍返回旧列表）
  const apiRes = await fetchBuffer(`https://api.github.com/repos/${SLUG}/releases/tags/${tag}?cb=${Date.now()}`, { accept: 'application/vnd.github+json', timeoutMs: 60000 });
  if (apiRes.status !== 200) throw new Error(`读取 Release ${tag} 失败（HTTP ${apiRes.status}）：${apiRes.buf.toString('utf8').slice(0, 200)}`);
  const rel = JSON.parse(apiRes.buf.toString('utf8'));
  const assets = Array.isArray(rel.assets) ? rel.assets : [];
  const byName = new Map(assets.map((a) => [a.name, a]));
  // 优先用 API 资产地址（api.github.com 可直连，302 到 release-assets）；github.com 直链本机可能不通
  const assetUrl = (a) => a.url || a.browser_download_url;

  const appName = `weidan-workbench-${version}-app.zip`;
  const fullName = `weidan-workbench-${version}-win32-x64.zip`;
  check('R1 Release 存在且包含 3 个资产', !!byName.get('update.json') && !!byName.get(appName) && !!byName.get(fullName),
    assets.map((a) => `${a.name}(${fmtBytes(a.size)})`).join(' | '));
  if (!byName.get('update.json') || !byName.get(appName) || !byName.get(fullName)) return finish();

  /* 1) update.json */
  const mRes = await fetchBuffer(assetUrl(byName.get('update.json')), { timeoutMs: 60000 });
  let manifest = null;
  try { manifest = JSON.parse(mRes.buf.toString('utf8')); } catch (e) {}
  check('R2 update.json 可解析且 version 匹配', !!manifest && String(manifest.version) === version, manifest ? `version=${manifest.version} electron=${manifest.electron}` : '解析失败');
  if (!manifest) return finish();
  check('R3 清单里的包名/大小与 Release 资产一致',
    manifest.app && manifest.app.name === appName && manifest.app.size === byName.get(appName).size
    && manifest.full && manifest.full.name === fullName && manifest.full.size === byName.get(fullName).size,
    `app ${fmtBytes(manifest.app && manifest.app.size)} / full ${fmtBytes(manifest.full && manifest.full.size)}`);
  check('R4 清单 sha256 格式有效', /^[0-9a-f]{64}$/i.test(String(manifest.app && manifest.app.sha256 || '')) && /^[0-9a-f]{64}$/i.test(String(manifest.full && manifest.full.sha256 || '')));

  /* 2) app.zip 完整下载 + SHA-256 + 解包读 asar */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-verify-'));
  try {
    const appRes = await fetchBuffer(assetUrl(byName.get(appName)));
    const appBuf = appRes.buf;
    check('R5 app.zip 下载大小 == 资产大小', appBuf.length === byName.get(appName).size, `${appBuf.length} B`);
    check('R6 app.zip SHA-256 == update.json', sha256(appBuf) === String(manifest.app.sha256).toLowerCase(), sha256(appBuf).slice(0, 16) + '…');
    const appZipPath = path.join(tmp, appName);
    fs.writeFileSync(appZipPath, appBuf);
    const outDir = path.join(tmp, 'appzip');
    fs.mkdirSync(outDir, { recursive: true });
    extractWithTar(appZipPath, outDir);
    const asarPath = path.join(outDir, 'resources', 'app.asar');
    check('R7 app.zip 解压后存在 resources/app.asar', fs.existsSync(asarPath), fs.existsSync(asarPath) ? `${fmtBytes(fs.statSync(asarPath).size)}` : '缺失');
    if (!fs.existsSync(asarPath)) return finish();

    const asar = require('@electron/asar');
    const innerPkg = JSON.parse(asar.extractFile(asarPath, 'package.json').toString('utf8'));
    check('R8 app.asar 内 package.json version == 目标版本', String(innerPkg.version) === version, `app.asar 是 v${innerPkg.version}，目标 v${version}`);
    const files = asar.listPackage(asarPath).map((x) => String(x).replace(/\\/g, '/').replace(/^\/+/, ''));
    const need = ['media/assemble.js', 'media/tts.js', 'media/router.js', 'adapters/video.js', 'electron/updater.js', 'app.js', 'index.html'];
    const missing = need.filter((f) => !files.includes(f));
    check('R9 app.asar 含一键成片关键文件', missing.length === 0, missing.length ? '缺少：' + missing.join(', ') : `${files.length} 个文件`);
    const appJs = asar.extractFile(asarPath, 'app.js').toString('utf8');
    check('R10 app.asar 的 app.js 为新版（含 runOneClick / ovStudio）', appJs.includes('runOneClick') && appJs.includes('ovStudio'));

    /* 3) 全量 zip：Range 读中央目录，比对 resources/app.asar 的 CRC32 + 原始大小 */
    const asarBuf = fs.readFileSync(asarPath);
    const asarCrc = zlib.crc32(asarBuf) >>> 0;
    const fullAsset = byName.get(fullName);
    const fullUrl = assetUrl(fullAsset);
    const cd = await fetchZipCentralDirectory(fullUrl, fullAsset.size);
    const entry = cd.list.find((e) => e.name.replace(/\\/g, '/') === 'resources/app.asar');
    check('R11 全量 zip 中央目录解析完整', cd.entries >= 60 && cd.list.length === cd.entries, `entries=${cd.entries}, 解析=${cd.list.length}`);
    check('R12 全量 zip 内 resources/app.asar 与 app.zip 完全一致（CRC32 + 大小）',
      !!entry && entry.usize === asarBuf.length && (entry.crc >>> 0) === asarCrc,
      entry ? `usize=${entry.usize}/${asarBuf.length} crc=${(entry.crc >>> 0).toString(16)}/${asarCrc.toString(16)}` : '未找到条目');
    check('R13 全量 zip 资产大小 == update.json full.size', fullAsset.size === manifest.full.size, `${fullAsset.size} B`);
    const locals = cd.list.map((e) => e.name).filter((n) => !n.includes('/'));
    check('R14 全量 zip 含主程序 exe 与 resources 目录', cd.list.some((e) => /\.exe$/i.test(e.name) && !/resources\//i.test(e.name)) && cd.list.some((e) => e.name === 'resources/app.asar'),
      `顶层条目示例：${locals.slice(0, 6).join(', ')}`);
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }

  finish();
}

function finish() {
  const fail = results.filter((r) => !r.ok);
  console.log(`\n===== 发布校验：${results.length - fail.length} 通过 / ${fail.length} 失败 =====`);
  if (fail.length) {
    fail.forEach((f) => console.log('  FAIL:', f.name, f.detail));
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error('校验异常：', (e && e.stack) || e);
  process.exitCode = 1;
});
