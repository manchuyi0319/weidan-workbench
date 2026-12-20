// media/ffmpeg.js —— 查找本机 ffmpeg / ffprobe，探测媒体信息
// 不随安装包分发 ffmpeg 二进制（避免体积膨胀与许可争议）：按以下顺序查找
//   1) 用户在「设置 → 成片与配音」里填的 ffmpeg 路径（可只填目录）
//   2) 环境变量 WB_FFMPEG
//   3) 程序目录下 resources/ffmpeg、以及工作区外常见的 ffmpeg.exe 位置
//   4) 系统 PATH（Windows 10 自带的 winget / 官网压缩包解压后加入 PATH 即可）
const fs = require('fs');
const path = require('path');
const { spawnSync, spawn } = require('child_process');

const IS_WIN = process.platform === 'win32';
const EXE = IS_WIN ? '.exe' : '';

let cached = null;
let cachedKey = '';

function existsFile(p) {
  try { return !!p && fs.statSync(p).isFile(); } catch (e) { return false; }
}

function dirOf(input) {
  if (!input) return null;
  try {
    const st = fs.statSync(input);
    if (st.isDirectory()) return input;
    if (st.isFile()) return path.dirname(input);
  } catch (e) {}
  return null;
}

function pathDirs() {
  return String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
}

/** 返回候选 ffmpeg 路径数组（存在且是文件） */
function candidates(explicit) {
  const out = [];
  const pushDir = (dir) => {
    if (!dir) return;
    for (const n of ['ffmpeg.exe', 'ffmpeg']) {
      const p = path.join(dir, n);
      if (existsFile(p) && !out.includes(p)) out.push(p);
    }
  };
  const pushFile = (f) => {
    if (!f) return;
    if (existsFile(f) && /^ffmpeg(\.exe)?$/i.test(path.basename(f)) && !out.includes(f)) out.push(f);
  };
  if (explicit) {
    if (/ffmpeg(\.exe)?$/i.test(explicit)) pushFile(explicit);
    pushDir(dirOf(explicit));
  }
  if (process.env.WB_FFMPEG) {
    if (/ffmpeg(\.exe)?$/i.test(process.env.WB_FFMPEG)) pushFile(process.env.WB_FFMPEG);
    pushDir(dirOf(process.env.WB_FFMPEG));
  }
  // 程序自带 / 同级目录（用户也可把 ffmpeg.exe 放到安装目录）
  const bases = [];
  try { if (process.resourcesPath) bases.push(process.resourcesPath); } catch (e) {}
  bases.push(path.join(__dirname, '..'), process.cwd());
  for (const b of bases) {
    pushDir(path.join(b, 'ffmpeg'));
    pushDir(path.join(b, 'resources', 'ffmpeg'));
    pushDir(b);
  }
  // 常见安装位置（Windows）
  if (IS_WIN) {
    const home = process.env.USERPROFILE || '';
    pushDir('C:\\ffmpeg\\bin');
    pushDir('C:\\Program Files\\ffmpeg\\bin');
    pushDir(path.join(home, 'scoop', 'shims'));
    pushDir(path.join(home, '.workbuddy', 'binaries', 'tools', 'bin'));
    pushDir(path.join(home, 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links'));
  }
  // PATH
  for (const d of pathDirs()) pushDir(d);
  return out;
}

function candidateProbe(ffmpegPath) {
  if (!ffmpegPath) return null;
  const dir = path.dirname(ffmpegPath);
  const names = ['ffprobe.exe', 'ffprobe'];
  for (const n of names) {
    const p = path.join(dir, n);
    if (existsFile(p)) return p;
  }
  for (const d of pathDirs()) {
    for (const n of names) {
      const p = path.join(d, n);
      if (existsFile(p)) return p;
    }
  }
  return null;
}

function tryBin(bin, args) {
  try {
    const r = spawnSync(bin, args, { windowsHide: true, encoding: 'utf8', timeout: 15000 });
    if (r.error || r.status !== 0) return null;
    return String((r.stdout || '') + (r.stderr || ''));
  } catch (e) { return null; }
}

/** 探测 ffmpeg 是否可用（带缓存）；explicit 为设置页填的路径 */
function detect(explicit = '', force = false) {
  const key = String(explicit || '');
  if (!force && cached && cachedKey === key) return cached;
  const list = candidates(explicit);
  let found = null, verOut = '', filtersOut = '', encodersOut = '';
  for (const c of list) {
    verOut = tryBin(c, ['-version']);
    if (!verOut) continue;
    found = c;
    break;
  }
  if (!found) {
    cached = {
      ok: false, ffmpeg: '', ffprobe: '', version: '',
      filters: { ass: false, subtitles: false }, encoders: { libx264: false, aac: false },
      searched: list.slice(0, 6),
      error: '没找到 ffmpeg。请到 https://www.gyan.dev/ffmpeg/builds/ 下载 full build，解压后把 bin/ffmpeg.exe 的路径填到「设置 → 成片与配音 → ffmpeg 路径」，或把 bin 目录加入系统 PATH。',
    };
    cachedKey = key;
    return cached;
  }
  filtersOut = tryBin(found, ['-hide_banner', '-filters']) || '';
  encodersOut = tryBin(found, ['-hide_banner', '-encoders']) || '';
  const m = verOut.match(/ffmpeg version\s+(\S+)/i);
  const probe = candidateProbe(found);
  cached = {
    ok: true,
    ffmpeg: found,
    ffprobe: probe || '',
    version: m ? m[1] : '未知版本',
    filters: {
      ass: /\bass\b/.test(filtersOut),
      subtitles: /\bsubtitles\b/.test(filtersOut),
      zoompan: /\bzoompan\b/.test(filtersOut),
      drawtext: /\bdrawtext\b/.test(filtersOut),
    },
    encoders: {
      libx264: /\blibx264\b/.test(encodersOut),
      aac: /\baac\b/.test(encodersOut),
      h264_nvenc: /\bh264_nvenc\b/.test(encodersOut),
    },
    searched: [],
    error: '',
  };
  cachedKey = key;
  return cached;
}

/** ffprobe：返回 {ok, duration, width, height, fps, hasAudio, hasVideo, codec, error} */
function probeFile(file, explicit = '') {
  const d = detect(explicit);
  const ffp = d.ffprobe || 'ffprobe';
  return new Promise((resolve) => {
    let out = '';
    let p;
    try { p = spawn(ffp, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', String(file)], { windowsHide: true }); }
    catch (e) { return resolve({ ok: false, error: String(e.message || e) }); }
    const timer = setTimeout(() => { try { p.kill(); } catch (e) {} }, 20000);
    p.stdout.on('data', (b) => { out += b.toString('utf8'); });
    p.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: 'ffprobe 启动失败：' + e.message }); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return resolve({ ok: false, error: 'ffprobe 读取失败' });
      try {
        const j = JSON.parse(out);
        const streams = Array.isArray(j.streams) ? j.streams : [];
        const v = streams.find((s) => s.codec_type === 'video');
        const a = streams.find((s) => s.codec_type === 'audio');
        const dur = Number((j.format && j.format.duration) || (v && v.duration) || (a && a.duration) || 0);
        let fps = 0;
        if (v && v.r_frame_rate) {
          const parts = String(v.r_frame_rate).split('/').map(Number);
          fps = parts.length === 2 && parts[1] ? parts[0] / parts[1] : Number(parts[0]) || 0;
        }
        resolve({
          ok: true, duration: Math.round(dur * 1000) / 1000,
          width: v ? Number(v.width) || 0 : 0, height: v ? Number(v.height) || 0 : 0,
          fps: Math.round(fps * 100) / 100,
          hasVideo: !!v, hasAudio: !!a,
          vcodec: v ? v.codec_name || '' : '', acodec: a ? a.codec_name || '' : '',
          format: (j.format && j.format.format_name) || '',
        });
      } catch (e) { resolve({ ok: false, error: 'ffprobe 输出无法解析' }); }
    });
  });
}

module.exports = { detect, probeFile, IS_WIN };
