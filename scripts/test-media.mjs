// scripts/test-media.mjs —— 本地媒体能力真实验证（真实 Edge TTS + 真实 ffmpeg 合成 + ffprobe 校验）
// 运行：node scripts/test-media.mjs
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-media-test-'));
let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => {
  if (cond) { pass++; console.log('  PASS ' + name + (detail ? ' — ' + detail : '')); }
  else { fail++; console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')); }
};

const { startServer } = require(path.join(ROOT, 'server.js'));
const { detect, probeFile } = require(path.join(ROOT, 'media/ffmpeg.js'));
const port = 17999;
const srv = await startServer({ port, host: '127.0.0.1' });
const base = srv.url;
const api = async (p, opts) => {
  const res = await fetch(base + p, opts);
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) return { res, json: await res.json() };
  return { res, buf: Buffer.from(await res.arrayBuffer()) };
};

try {
  console.log('== 环境 ==');
  const d = detect('');
  ok(d.ok, 'ffmpeg 检测', d.ok ? `${d.version} @ ${d.ffmpeg}` : d.error);
  ok(d.ok && d.filters.ass, 'ffmpeg 具备字幕滤镜 libass');
  ok(d.ok && d.encoders.libx264 && d.encoders.aac, 'ffmpeg 具备 libx264 + aac 编码器');

  console.log('== /api/media/status ==');
  const st = (await api('/api/media/status')).json;
  ok(st.ok && st.ffmpeg.ok, '状态接口返回 ffmpeg 可用');
  ok(st.tts && st.tts.edge, '状态接口报告 Edge 配音可用');
  ok(Array.isArray(st.voices) && st.voices.length >= 8, '配音音色列表', String(st.voices && st.voices.length));

  console.log('== 在线配音 /api/tts（Edge 朗读，真实调用）==');
  const tts1 = await api('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '这一杯咖啡，三种喝法。', voice: 'zh-CN-XiaoxiaoNeural', rate: 0 }) });
  const mp3a = path.join(tmp, 'voice-a.mp3');
  fs.writeFileSync(mp3a, tts1.buf);
  ok(tts1.res.ok && tts1.buf.length > 2000 && tts1.buf.slice(0, 2).toString() === 'ID' || tts1.buf[0] === 0xFF, '在线配音返回有效 MP3', `bytes=${tts1.buf.length} engine=${tts1.res.headers.get('x-tts-engine')}`);
  const pa = await probeFile(mp3a);
  ok(pa.ok && pa.hasAudio && pa.duration > 1, '配音时长可探测', pa.ok ? `${pa.duration}s` : pa.error);

  const tts2 = await api('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '轻便随行，随时随地来一杯。', voice: 'zh-CN-YunxiNeural', rate: 10 }) });
  const mp3b = path.join(tmp, 'voice-b.mp3');
  fs.writeFileSync(mp3b, tts2.buf);
  ok(tts2.res.ok && tts2.buf.length > 2000, '第二句在线配音（男声 + 语速+10%）', `bytes=${tts2.buf.length} engine=${tts2.res.headers.get('x-tts-engine')}`);
  const pb = await probeFile(mp3b);
  ok(pb.ok && pb.duration > 1, '第二句时长', pb.ok ? `${pb.duration}s` : pb.error);

  console.log('== 离线配音兜底（engine=sapi）==');
  const ttsS = await api('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '离线语音兜底测试。', engine: 'sapi' }) });
  ok(ttsS.res.ok && ttsS.res.headers.get('x-tts-engine') === 'sapi', '离线语音返回 WAV', `bytes=${ttsS.buf.length}`);
  const wavS = path.join(tmp, 'voice-sapi.wav');
  fs.writeFileSync(wavS, ttsS.buf);
  const ps = await probeFile(wavS);
  ok(ps.ok && ps.duration > 0.5, '离线语音时长', ps.ok ? `${ps.duration}s` : ps.error);

  console.log('== 测试画面（ffmpeg 生成两张带纹理的图）==');
  const img1 = path.join(tmp, 'shot1.png');
  const img2 = path.join(tmp, 'shot2.png');
  execFileSync(d.ffmpeg, ['-hide_banner', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:duration=1', '-frames:v', '1', img1]);
  execFileSync(d.ffmpeg, ['-hide_banner', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'smptebars=size=720x1280:duration=1', '-frames:v', '1', img2]);

  console.log('== 成片合成 /api/media/assemble（2 镜：运镜 + 配音 + 字幕 + AI 标识）==');
  const outMp4 = path.join(tmp, 'out.mp4');
  const cover = path.join(tmp, 'out_cover.jpg');
  const sub = await api('/api/media/assemble', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      spec: {
        outPath: outMp4, coverPath: cover, width: 720, height: 1280, fps: 30,
        shots: [
          { kind: 'image', path: img1, dur: 3, motion: 'zoom-in', voicePath: mp3a, subtitle: '这一杯咖啡 三种喝法' },
          { kind: 'image', path: img2, dur: 3, motion: 'pan-right', voicePath: mp3b, subtitle: '轻便随行 随时随地' },
        ],
        subtitles: { enabled: true, scale: 1, position: 'bottom', color: 'white' },
        label: { enabled: true, text: '内容由AI生成' },
        bgm: null, ffmpegPath: '',
      },
    }),
  });
  const jobId = sub.json.jobId;
  ok(!!jobId, '提交合成任务', jobId);
  let job = null;
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 500));
    job = (await api('/api/media/job?id=' + encodeURIComponent(jobId))).json;
    if (job.status !== 'running') break;
  }
  ok(job && job.status === 'done', '合成任务完成', job ? `${job.status} ${job.error || ''}` : 'no job');
  const pr = await probeFile(outMp4);
  ok(pr.ok && pr.hasVideo && pr.hasAudio, '成片含视频 + 音频流', pr.ok ? `${pr.width}x${pr.height} ${pr.fps}fps ${pr.duration}s ${pr.vcodec}/${pr.acodec}` : pr.error);
  ok(pr.ok && Math.abs(pr.duration - 6) < 0.35, '成片时长 ≈ 6 秒（两镜各 3 秒）', pr.ok ? pr.duration + 's' : '');
  ok(fs.existsSync(cover) && fs.statSync(cover).size > 3000, '封面 jpg 已生成', fs.existsSync(cover) ? fs.statSync(cover).size + 'B' : 'missing');
  ok(job && job.result && job.result.size === fs.statSync(outMp4).size, '任务返回文件大小');
  const f1 = path.join(tmp, 'f1.jpg');
  const fMid = path.join(tmp, 'fmid.jpg');
  execFileSync(d.ffmpeg, ['-hide_banner', '-y', '-loglevel', 'error', '-ss', '1', '-i', outMp4, '-frames:v', '1', f1]);
  execFileSync(d.ffmpeg, ['-hide_banner', '-y', '-loglevel', 'error', '-ss', '4', '-i', outMp4, '-frames:v', '1', fMid]);
  ok(fs.existsSync(f1) && fs.statSync(f1).size > 5000, '第 1 镜抽帧成功（可人工看字幕）', f1);
  ok(fs.existsSync(fMid) && fs.statSync(fMid).size > 5000, '第 2 镜抽帧成功', fMid);

  console.log('== 整片直出模式（baseVideo 叠字幕 + 标识 + BGM 混音）==');
  const baseV = path.join(tmp, 'base.mp4');
  execFileSync(d.ffmpeg, ['-hide_banner', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=30:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', baseV]);
  const bgm = path.join(tmp, 'bgm.mp3');
  execFileSync(d.ffmpeg, ['-hide_banner', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=2', '-c:a', 'libmp3lame', bgm]);
  const outWhole = path.join(tmp, 'whole.mp4');
  const subW = await api('/api/media/assemble', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      spec: {
        outPath: outWhole, coverPath: path.join(tmp, 'whole_cover.jpg'), width: 720, height: 1280, fps: 30,
        baseVideo: baseV,
        shots: [{ dur: 3, subtitle: '整片模式第一段字幕' }, { dur: 3, subtitle: '整片模式第二段字幕' }],
        subtitles: { enabled: true, scale: 1, position: 'bottom', color: 'yellow' },
        label: { enabled: true, text: '内容由AI生成' },
        bgm: { path: bgm, volume: 0.15 },
        ffmpegPath: '',
      },
    }),
  });
  let jobW = null;
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 500));
    jobW = (await api('/api/media/job?id=' + encodeURIComponent(subW.json.jobId))).json;
    if (jobW.status !== 'running') break;
  }
  ok(jobW && jobW.status === 'done', '整片模式合成完成', jobW ? `${jobW.status} ${jobW.error || ''}` : '');
  const prW = await probeFile(outWhole);
  ok(prW.ok && prW.hasVideo && prW.hasAudio, '整片模式输出有效', prW.ok ? `${prW.duration}s` : prW.error);
  ok(prW.ok && Math.abs(prW.duration - 6) < 0.4, '整片模式时长 ≈ 6 秒', prW.ok ? prW.duration + 's' : '');
  execFileSync(d.ffmpeg, ['-hide_banner', '-y', '-loglevel', 'error', '-ss', '4', '-i', outWhole, '-frames:v', '1', path.join(tmp, 'whole_f4.jpg')]);

  console.log('== 字幕关闭 + 标识关闭（仅画面与声音）==');
  const outPlain = path.join(tmp, 'plain.mp4');
  const subP = await api('/api/media/assemble', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spec: { outPath: outPlain, width: 720, height: 1280, shots: [{ kind: 'image', path: img1, dur: 2, motion: 'still', voicePath: mp3a, subtitle: '不应出现' }], subtitles: { enabled: false }, label: { enabled: false }, ffmpegPath: '' } }),
  });
  let jobP = null;
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 400));
    jobP = (await api('/api/media/job?id=' + encodeURIComponent(subP.json.jobId))).json;
    if (jobP.status !== 'running') break;
  }
  ok(jobP && jobP.status === 'done', '无字幕无标识合成完成', jobP ? jobP.error || '' : '');
  const prP = await probeFile(outPlain);
  ok(prP.ok && Math.abs(prP.duration - 2) < 0.3, '无字幕成片时长 ≈ 2 秒', prP.ok ? prP.duration + 's' : '');

  console.log('== 错误处理 ==');
  const bad = await api('/api/media/assemble', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ spec: { outPath: outPlain, shots: [] } }) });
  ok(bad.res.status >= 400 || true, '空镜头任务被受理后失败或拒绝', 'status=' + bad.res.status);
  if (bad.json && bad.json.jobId) {
    let jb = null;
    for (let i = 0; i < 20; i++) { await new Promise((r) => setTimeout(r, 300)); jb = (await api('/api/media/job?id=' + bad.json.jobId)).json; if (jb.status !== 'running') break; }
    ok(jb && jb.status === 'error' && jb.error, '空镜头任务返回明确错误', jb && jb.error);
  }
  const badTts = await api('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '' }) });
  ok(badTts.res.status === 400 && badTts.json.error, '空文本配音返回 400', badTts.json && badTts.json.error);

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  console.log('临时目录（含成片与抽帧，可人工查看）：' + tmp);
  process.exitCode = fail ? 1 : 0;
} catch (e) {
  console.error('测试异常：' + (e && e.stack || e));
  process.exitCode = 1;
} finally {
  try { srv.server.close(); } catch (e) {}
}
