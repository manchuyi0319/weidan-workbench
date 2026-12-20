// media/router.js —— 本地媒体能力接口（挂到 server.js 的 /api/tts、/api/media/*）
// 配音（免费 TTS）、ffmpeg 检测、媒体探测、成片合成任务（异步 + 进度查询 + 取消）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { detect, probeFile } = require('./ffmpeg');
const { synthesizeTTS, sapiAvailable, VOICES } = require('./tts');
const { renderFilm, cancelJob } = require('./assemble');

const JOBS = new Map();
const JOB_TTL = 30 * 60 * 1000;

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req, limit = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch (e) { throw new Error('请求 JSON 无法解析'); }
}

function cleanJobs() {
  const now = Date.now();
  for (const [id, j] of JOBS) {
    if (j.finishedAt && now - j.finishedAt > JOB_TTL) JOBS.delete(id);
  }
}

function grabFrame(ffmpeg, file, atSec, outW) {
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-loglevel', 'error', '-ss', String(Math.max(0, Number(atSec) || 0)), '-i', file, '-frames:v', '1'];
    const w = Math.max(64, Math.min(960, Math.round(Number(outW) || 480)));
    args.push('-vf', `scale=${w}:-2`, '-q:v', '4', '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1');
    const p = spawn(ffmpeg, args, { windowsHide: true });
    const chunks = [];
    let err = '';
    const timer = setTimeout(() => { try { p.kill(); } catch (e) {} reject(new Error('封面抽帧超时')); }, 20000);
    p.stdout.on('data', (c) => chunks.push(c));
    p.stderr.on('data', (c) => { err += c.toString('utf8'); });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0 && chunks.length) resolve(Buffer.concat(chunks));
      else reject(new Error('抽帧失败：' + err.slice(-200)));
    });
  });
}

/** 处理 /api/tts 与 /api/media/*；返回 true 表示已处理 */
async function handleMedia(req, res, pathname, u) {
  if (pathname === '/api/tts' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      if (!String(body.text || '').trim()) return sendJson(res, 400, { error: '缺少配音文本' });
      if (String(body.text).length > 2000) return sendJson(res, 400, { error: '单句配音文本过长（≤2000 字）' });
      const r = await synthesizeTTS({ text: body.text, voice: body.voice, rate: body.rate, engine: body.engine || 'auto' });
      const isWav = r.ext === 'wav';
      res.writeHead(200, {
        'Content-Type': isWav ? 'audio/wav' : 'audio/mpeg',
        'Content-Length': r.audio.length,
        'Cache-Control': 'no-store',
        'X-TTS-Engine': r.engine,
        'X-TTS-Ext': r.ext,
        'X-TTS-Voice': encodeURIComponent(r.voice || ''),
        'X-TTS-Fallback': encodeURIComponent(r.fallbackReason || ''),
      });
      return res.end(r.audio);
    } catch (e) {
      return sendJson(res, 500, { error: String((e && e.message) || e) });
    }
  }

  if (pathname === '/api/media/status' && req.method === 'GET') {
    cleanJobs();
    const explicit = u.searchParams.get('ffmpegPath') || '';
    const d = detect(explicit);
    return sendJson(res, 200, {
      ok: true,
      platform: process.platform,
      ffmpeg: d,
      tts: { edge: true, sapi: sapiAvailable() },
      voices: VOICES,
      activeJobs: Array.from(JOBS.keys()).length,
    });
  }

  if (pathname === '/api/media/probe' && req.method === 'POST') {
    try {
      const b = await readJsonBody(req);
      if (!b.path) return sendJson(res, 400, { error: '缺少 path' });
      const r = await probeFile(b.path, b.ffmpegPath || '');
      return sendJson(res, r.ok ? 200 : 500, r);
    } catch (e) { return sendJson(res, 500, { error: String((e && e.message) || e) }); }
  }

  if (pathname === '/api/media/assemble' && req.method === 'POST') {
    try {
      const b = await readJsonBody(req);
      const spec = b.spec || b;
      if (!spec || !spec.outPath || !/\.mp4$/i.test(String(spec.outPath))) return sendJson(res, 400, { error: '缺少输出 mp4 路径' });
      const id = 'job-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex');
      const job = { id, status: 'running', progress: 0, stage: '准备素材…', outPath: spec.outPath, error: '', result: null, startedAt: Date.now(), finishedAt: 0, cancelled: false };
      JOBS.set(id, job);
      renderFilm(spec, {
        jobId: id,
        onStage: (txt) => { job.stage = txt; },
        onProgress: (p) => { job.progress = Math.max(job.progress, Math.min(1, Number(p) || 0)); },
      }).then((r) => {
        job.status = 'done'; job.progress = 1; job.stage = '合成完成'; job.result = r; job.finishedAt = Date.now();
      }).catch((e) => {
        job.status = 'error'; job.error = job.cancelled ? '已取消合成' : String((e && e.message) || e); job.finishedAt = Date.now();
      });
      return sendJson(res, 200, { ok: true, jobId: id });
    } catch (e) { return sendJson(res, 500, { error: String((e && e.message) || e) }); }
  }

  if (pathname === '/api/media/job' && req.method === 'GET') {
    const j = JOBS.get(u.searchParams.get('id') || '');
    if (!j) return sendJson(res, 404, { error: '任务不存在或已过期' });
    return sendJson(res, 200, { status: j.status, progress: Math.round(j.progress * 1000) / 1000, stage: j.stage, error: j.error, result: j.result, outPath: j.outPath });
  }

  if (pathname === '/api/media/cancel' && req.method === 'POST') {
    try {
      const b = await readJsonBody(req);
      const j = JOBS.get(b.jobId || '');
      if (!j) return sendJson(res, 404, { error: '任务不存在' });
      j.cancelled = true;
      const ok = cancelJob(b.jobId);
      if (!ok) { j.status = 'error'; j.error = '已取消合成'; j.finishedAt = Date.now(); }
      return sendJson(res, 200, { ok: true });
    } catch (e) { return sendJson(res, 500, { error: String((e && e.message) || e) }); }
  }

  if (pathname === '/api/media/frame' && req.method === 'GET') {
    try {
      const file = u.searchParams.get('path') || '';
      if (!file || !fs.existsSync(file)) return sendJson(res, 404, { error: '文件不存在' });
      const d = detect(u.searchParams.get('ffmpegPath') || '');
      if (!d.ok) return sendJson(res, 500, { error: d.error });
      const jpg = await grabFrame(d.ffmpeg, file, u.searchParams.get('t') || 0.5, u.searchParams.get('w') || 480);
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': jpg.length, 'Cache-Control': 'no-store' });
      return res.end(jpg);
    } catch (e) { return sendJson(res, 500, { error: String((e && e.message) || e) }); }
  }

  return false;
}

module.exports = { handleMedia, JOBS };
