// adapters/media.js —— 调本地媒体服务：配音（/api/tts）、ffmpeg 状态、媒体探测、成片合成任务
// 服务由 server.js 提供（桌面端主进程内嵌 / 浏览器模式 node server.js 均可），全部本机 127.0.0.1 调用。

async function readErr(res) {
  const t = await res.text().catch(() => '');
  try { const j = JSON.parse(t); return j.error || j.message || t; } catch (e) { return t || ('HTTP ' + res.status); }
}

export async function getMediaStatus(ffmpegPath = '') {
  const q = ffmpegPath ? ('?ffmpegPath=' + encodeURIComponent(ffmpegPath)) : '';
  const res = await fetch('/api/media/status' + q);
  if (!res.ok) throw new Error(await readErr(res));
  return await res.json();
}

/** 合成一句配音；返回 { blob, ext, engine, voice, fallback } */
export async function ttsGenerate({ text, voice = 'zh-CN-XiaoxiaoNeural', rate = 0, engine = 'auto', signal } = {}) {
  let res;
  try {
    res = await fetch('/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice, rate, engine }),
      signal,
    });
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('已取消');
    throw new Error('配音服务连不上：' + ((e && e.message) || e));
  }
  if (!res.ok) throw new Error(await readErr(res));
  const blob = await res.blob();
  if (!blob || blob.size < 200) throw new Error('配音返回空音频');
  const ext = res.headers.get('X-TTS-Ext') || 'mp3';
  const type = ext === 'wav' ? 'audio/wav' : 'audio/mpeg';
  return {
    blob: blob.type ? blob : new Blob([blob], { type }),
    ext,
    engine: res.headers.get('X-TTS-Engine') || 'edge',
    voice: decodeURIComponent(res.headers.get('X-TTS-Voice') || ''),
    fallback: decodeURIComponent(res.headers.get('X-TTS-Fallback') || ''),
  };
}

export async function probeMedia(absPath, ffmpegPath = '') {
  const res = await fetch('/api/media/probe', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: absPath, ffmpegPath }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.ok) throw new Error(j.error || '媒体探测失败');
  return j;
}

export async function startAssemble(spec) {
  const res = await fetch('/api/media/assemble', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spec }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.jobId) throw new Error(j.error || '提交合成任务失败');
  return j.jobId;
}

export async function jobStatus(jobId) {
  const res = await fetch('/api/media/job?id=' + encodeURIComponent(jobId));
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || '查询合成任务失败');
  return j;
}

export async function cancelAssemble(jobId) {
  try {
    await fetch('/api/media/cancel', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId }),
    });
  } catch (e) {}
}

/** 轮询合成任务直到完成/失败；shouldStop() 返回 true 时停止等待 */
export async function waitAssemble(jobId, { onProgress, shouldStop, intervalMs = 700 } = {}) {
  let lastPct = -1;
  for (;;) {
    if (shouldStop && shouldStop()) throw new Error('已取消');
    const j = await jobStatus(jobId);
    if (onProgress && typeof j.progress === 'number') {
      const pct = Math.round(j.progress * 100);
      if (pct !== lastPct) { lastPct = pct; onProgress(j.progress, j.stage || ''); }
    }
    if (j.status === 'done') return j.result || { outPath: j.outPath };
    if (j.status === 'error') throw new Error(j.error || '合成失败');
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}
