// media/assemble.js —— 本地成片合成（ffmpeg）：分镜画面/视频片段 + 配音 + 字幕 + AI 标识 + BGM → MP4
// 规格（spec）由页面传入（全部为绝对路径）：
// {
//   outPath, coverPath, width, height, fps,
//   baseVideo: 整片直出时的视频路径（可选），
//   shots: [{ kind:'image'|'video', path, dur, motion, voicePath, hasAudio, keepAudio, subtitle }],
//   subtitles: { enabled, scale, position:'bottom'|'middle'|'top', color:'white'|'yellow' },
//   label: { enabled, text:'内容由AI生成' },
//   bgm: { path, volume } | null,
//   voiceVolume, ffmpegPath, preset, crf
// }
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { detect, probeFile } = require('./ffmpeg');

const ACTIVE = new Map(); // jobId -> child

function even(n, min = 256) {
  const v = Math.max(min, Math.round(Number(n) || 0));
  return v % 2 ? v + 1 : v;
}

/* ---------- ASS 字幕 ---------- */
function assTime(sec) {
  let t = Math.max(0, Number(sec) || 0);
  const h = Math.floor(t / 3600); t -= h * 3600;
  const m = Math.floor(t / 60); t -= m * 60;
  let s = Math.floor(t);
  let cs = Math.round((t - s) * 100);
  if (cs >= 100) { cs = 99; }
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${h}:${p(m)}:${p(s)}.${p(cs)}`;
}

function assEscape(t) {
  return String(t || '')
    .replace(/\\/g, '＼')
    .replace(/\{/g, '｛')
    .replace(/\}/g, '｝')
    .replace(/\r?\n/g, '\\N');
}

function buildAss({ width, height, totalDur, ranges, subtitles, label }) {
  const W = width, H = height;
  const subOn = !subtitles || subtitles.enabled !== false;
  const scale = Math.max(0.6, Math.min(2, Number(subtitles && subtitles.scale) || 1));
  const pos = (subtitles && subtitles.position) || 'bottom';
  const color = (subtitles && subtitles.color) === 'yellow' ? '&H0000EEFF' : '&H00FFFFFF';
  const fs0 = Math.max(20, Math.round(Math.min(W, H) * 0.062 * scale));
  const align = pos === 'middle' ? 5 : pos === 'top' ? 8 : 2;
  const mv = pos === 'middle' ? 0 : Math.round(H * (pos === 'top' ? 0.10 : 0.13));
  const ml = Math.round(W * 0.07), mr = Math.round(W * 0.07);
  const outline = Math.max(2, Math.round(fs0 * 0.08));
  const shadow = Math.max(1, Math.round(fs0 * 0.03));
  const labelOn = label && label.enabled !== false;
  const labelText = assEscape((label && label.text) || '内容由AI生成');
  const ls = Math.max(16, Math.round(Math.min(W, H) * 0.030));

  const L = [];
  L.push('[Script Info]');
  L.push('ScriptType: v4.00+');
  L.push(`PlayResX: ${W}`);
  L.push(`PlayResY: ${H}`);
  L.push('WrapStyle: 0');
  L.push('ScaledBorderAndShadow: yes');
  L.push('YCbCr Matrix: TV.709');
  L.push('');
  L.push('[V4+ Styles]');
  L.push('Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding');
  L.push(`Style: Sub,Microsoft YaHei,${fs0},${color},${color},&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,${outline},${shadow},${align},${ml},${mr},${mv},1`);
  L.push(`Style: Label,Microsoft YaHei,${ls},&H50FFFFFF,&H50FFFFFF,&H50000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,3,24,22,18,1`);
  L.push('');
  L.push('[Events]');
  L.push('Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text');
  if (subOn) {
    for (const r of ranges || []) {
      const txt = assEscape(r.text || '').trim();
      if (!txt) continue;
      const a = Math.max(0, r.start);
      const b = Math.min(totalDur, r.end);
      if (b - a < 0.2) continue;
      L.push(`Dialogue: 0,${assTime(a)},${assTime(b)},Sub,,0,0,0,,{\\fad(120,120)}${txt}`);
    }
  }
  if (labelOn) {
    L.push(`Dialogue: 0,${assTime(0)},${assTime(totalDur)},Label,,0,0,0,,{\\fad(200,0)}${labelText}`);
  }
  return L.join('\n');
}

/* ---------- 运镜（分镜图 Ken Burns） ---------- */
function motionExpr(motion, frames) {
  const den = Math.max(1, frames - 1);
  const zIn = '1+0.10*on/' + den;
  const zOut = '1.10-0.10*on/' + den;
  const centerX = 'iw/2-(iw/zoom/2)';
  const centerY = 'ih/2-(ih/zoom/2)';
  switch (motion) {
    case 'zoom-out': return [zOut, centerX, centerY];
    case 'pan-left': return ['1.12', `(iw-iw/zoom)*(1-on/${den})`, centerY];
    case 'pan-right': return ['1.12', `(iw-iw/zoom)*(on/${den})`, centerY];
    case 'tilt-up': return ['1.12', centerX, `(ih-ih/zoom)*(1-on/${den})`];
    case 'tilt-down': return ['1.12', centerX, `(ih-ih/zoom)*(on/${den})`];
    case 'still': return ['1.04', centerX, centerY];
    case 'zoom-in':
    default: return [zIn, centerX, centerY];
  }
}

function pushInput(ffArgs, inputs, spec) {
  const idx = inputs.length;
  inputs.push({ spec });
  for (const a of spec) ffArgs.push(a);
  return idx;
}

/** 构建 ffmpeg 参数与 filter 脚本（不含执行）；供测试与渲染共用 */
async function buildPlan(spec) {
  const d = detect(spec.ffmpegPath || '');
  if (!d.ok) throw new Error(d.error);
  if (!d.filters.ass && !d.filters.subtitles) {
    throw new Error('当前 ffmpeg 没有字幕滤镜（libass）：请换用 https://www.gyan.dev/ffmpeg/builds/ 的 full build（含 libass）。');
  }
  const W = even(spec.width || 720, 256);
  const H = even(spec.height || 1280, 256);
  const fps = Math.max(12, Math.min(60, Math.round(Number(spec.fps) || 30)));
  const baseList = (Array.isArray(spec.baseVideos) ? spec.baseVideos : []).filter(Boolean);
  if (!baseList.length && spec.baseVideo) baseList.push(spec.baseVideo);
  const hasBase = baseList.length > 0;
  const probes = [];
  for (const bp of baseList) {
    const pr = await probeFile(bp, spec.ffmpegPath);
    if (!pr.ok) throw new Error('整片视频读取失败：' + (pr.error || ''));
    probes.push(pr);
  }
  const shots = (Array.isArray(spec.shots) ? spec.shots : []).filter((s) => s && typeof s === 'object' && (hasBase || (s.path && (s.kind === 'image' || s.kind === 'video'))));
  if (!hasBase && !shots.length) throw new Error('没有可合成的镜头画面');

  // 时长与字幕时间区间
  const weights = shots.map((s) => Math.max(0.2, Number(s.dur) || 1));
  const weightsSum = weights.reduce((a, b) => a + b, 0) || 1;
  let totalDur = 0;
  if (hasBase) totalDur = probes.reduce((a, p) => a + Math.max(0.5, Number(p.duration) || 1), 0);
  else totalDur = Math.round(weights.reduce((a, b) => a + b, 0) * 1000) / 1000;

  const ranges = [];
  if (hasBase) {
    if (probes.length === 1) {
      // 单段整片：各镜字幕按镜头时长权重铺满整片
      let t = 0;
      shots.forEach((s, i) => {
        const dur = (weights[i] / weightsSum) * totalDur;
        const txt = s.subtitle !== undefined ? s.subtitle : '';
        ranges.push({ start: Math.round(t * 1000) / 1000, end: Math.round((t + dur) * 1000) / 1000, text: txt });
        t += dur;
      });
    } else {
      // 多段整片：每段用它自己的实际时长；段内镜头按 segIndex 归组、按权重分配
      let t0 = 0;
      for (let bi = 0; bi < probes.length; bi++) {
        const segDur = Math.max(0.5, Number(probes[bi].duration) || 1);
        const idxs = shots.map((s, i) => i).filter((i) => (Number(shots[i].segIndex) || 0) === bi);
        const wSum = idxs.reduce((a, i) => a + weights[i], 0) || 1;
        let t = t0;
        for (const i of idxs) {
          const dur = (weights[i] / wSum) * segDur;
          const txt = shots[i].subtitle !== undefined ? shots[i].subtitle : '';
          ranges.push({ start: Math.round(t * 1000) / 1000, end: Math.round((t + dur) * 1000) / 1000, text: txt });
          t += dur;
        }
        t0 += segDur;
      }
    }
  } else {
    let t = 0;
    shots.forEach((s, i) => {
      const dur = Math.max(0.2, Number(s.dur) || 1);
      const txt = s.subtitle !== undefined ? s.subtitle : '';
      ranges.push({ start: Math.round(t * 1000) / 1000, end: Math.round((t + dur) * 1000) / 1000, text: txt });
      t += dur;
    });
  }

  const ffArgs = ['-hide_banner', '-y', '-nostdin', '-loglevel', 'error', '-progress', 'pipe:1', '-nostats'];
  const inputs = [];
  const fc = [];
  let vbaseLabel = 'vbase';
  let abaseLabel = 'abase';

  if (hasBase) {
    if (probes.length === 1) {
      const vi = pushInput(ffArgs, inputs, ['-i', baseList[0]]);
      fc.push(`[${vi}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${fps},format=yuv420p,trim=duration=${totalDur},setpts=PTS-STARTPTS[${vbaseLabel}]`);
      if (probes[0].hasAudio) {
        fc.push(`[${vi}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${totalDur},asetpts=PTS-STARTPTS[${abaseLabel}]`);
      } else {
        fc.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${totalDur},asetpts=PTS-STARTPTS[${abaseLabel}]`);
      }
    } else {
      // 多段（超过模型单次时长上限自动分段生成）：逐段规整 → 音画一起 concat
      const vLabels = [], aLabels = [];
      baseList.forEach((bp, bi) => {
        const d = Math.max(0.5, Number(probes[bi].duration) || 1);
        const vi = pushInput(ffArgs, inputs, ['-i', bp]);
        fc.push(`[${vi}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${fps},format=yuv420p,tpad=stop_mode=clone:stop_duration=0.4,trim=duration=${d},setpts=PTS-STARTPTS[vb${bi}]`);
        if (probes[bi].hasAudio) {
          fc.push(`[${vi}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${d},asetpts=PTS-STARTPTS[ab${bi}]`);
        } else {
          fc.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${d},asetpts=PTS-STARTPTS[ab${bi}]`);
        }
        vLabels.push(`[vb${bi}]`);
        aLabels.push(`[ab${bi}]`);
      });
      const pairs = vLabels.map((v, i) => `${v}${aLabels[i]}`).join('');
      fc.push(`${pairs}concat=n=${baseList.length}:v=1:a=1[${vbaseLabel}][${abaseLabel}]`);
    }
  } else {
    // 逐镜画面
    const audioParts = [];
    shots.forEach((s, i) => {
      const dur = Math.max(0.2, Number(s.dur) || 1);
      let mediaIdx = -1;
      if (s.kind === 'image') {
        mediaIdx = pushInput(ffArgs, inputs, ['-i', s.path]);
        const frames = Math.max(2, Math.round(dur * fps));
        const [z, x, y] = motionExpr(s.motion || 'zoom-in', frames);
        fc.push(`[${mediaIdx}:v]scale=${W * 2}:${H * 2}:force_original_aspect_ratio=increase,crop=${W * 2}:${H * 2},zoompan=z='${z}':x='${x}':y='${y}':d=${frames}:s=${W}x${H}:fps=${fps},setsar=1,format=yuv420p[v${i}]`);
      } else {
        mediaIdx = pushInput(ffArgs, inputs, ['-i', s.path]);
        fc.push(`[${mediaIdx}:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${fps},format=yuv420p,tpad=stop_mode=clone:stop_duration=${Math.ceil(dur) + 1},trim=duration=${dur},setpts=PTS-STARTPTS[v${i}]`);
      }
      // 每镜音频片段（等长于镜头时长，便于顺序拼接）
      if (s.voicePath) {
        const ai = pushInput(ffArgs, inputs, ['-i', s.voicePath]);
        fc.push(`[${ai}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${dur},asetpts=PTS-STARTPTS[a${i}]`);
      } else if (s.kind === 'video' && s.hasAudio && s.keepAudio !== false) {
        // 视频片段自带的原生声音（该镜没有口播 TTS 时保留）
        fc.push(`[${mediaIdx}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${dur},asetpts=PTS-STARTPTS[a${i}]`);
      } else {
        fc.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${dur},asetpts=PTS-STARTPTS[a${i}]`);
      }
      audioParts.push(`[a${i}]`);
    });
    const vLabels = shots.map((_, i) => `[v${i}]`).join('');
    fc.push(`${vLabels}concat=n=${shots.length}:v=1:a=0[vcat]`);
    fc.push(`[vcat]trim=duration=${totalDur},setpts=PTS-STARTPTS[${vbaseLabel}]`);
    fc.push(`${audioParts.join('')}concat=n=${shots.length}:v=0:a=1[voicecat]`);
    abaseLabel = 'voicecat';
  }

  // 配音音量 + BGM 混音。老版本 ffmpeg 的 amix 固定按输入数均分，所以混音前各乘回输入数，保证目标音量不失真。
  const voiceVol = Math.max(0, Math.min(3, spec.voiceVolume === undefined ? 1 : Number(spec.voiceVolume) || 0));
  const bgm = spec.bgm && spec.bgm.path ? spec.bgm : null;
  let aout = 'aout';
  if (bgm) {
    const bi = pushInput(ffArgs, inputs, ['-stream_loop', '-1', '-i', bgm.path]);
    const bv = Math.max(0, Math.min(1, bgm.volume === undefined ? 0.15 : Number(bgm.volume) || 0));
    fc.push(`[${bi}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${(bv * 2).toFixed(3)},atrim=duration=${totalDur},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.4,afade=t=out:st=${Math.max(0, totalDur - 1.2)}:d=1.2[bgm]`);
    fc.push(`[${abaseLabel}]volume=${(voiceVol * 2).toFixed(3)}[vmain]`);
    fc.push(`[vmain][bgm]amix=inputs=2:duration=first:dropout_transition=0[${aout}]`);
  } else {
    fc.push(`[${abaseLabel}]volume=${voiceVol.toFixed(3)}[${aout}]`);
  }

  // 字幕 + AI 标识（ASS 一次烧录）
  const labelOn = spec.label && spec.label.enabled !== false;
  const subOn = !spec.subtitles || spec.subtitles.enabled !== false;
  const hasSubText = subOn && ranges.some((r) => String(r.text || '').trim());
  let assText = '';
  if (hasSubText || labelOn) {
    assText = buildAss({ width: W, height: H, totalDur, ranges: subOn ? ranges : [], subtitles: spec.subtitles, label: spec.label });
    fc.push(`[${vbaseLabel}]ass=subs.ass[vout]`);
    vbaseLabel = 'vout';
  }

  return {
    ffmpeg: d.ffmpeg, ffprobe: d.ffprobe, width: W, height: H, fps, totalDur,
    ffArgs, inputsCount: inputs.length, filterScript: fc.join(';\n'), assText,
    vout: vbaseLabel, aout, probeBase: probes[0] || null,
  };
}

function runFfmpeg(bin, args, { cwd, totalUs, onProgress, jobId, tailLines = 40 }) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { cwd, windowsHide: true });
    if (jobId) ACTIVE.set(jobId, p);
    let errTail = '';
    let left = '';
    p.stderr.on('data', (b) => { errTail = (errTail + b.toString('utf8')).slice(-4000); });
    p.stdout.on('data', (b) => {
      left += b.toString('utf8');
      const lines = left.split(/\r?\n/); left = lines.pop() || '';
      for (const ln of lines) {
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(ln); // 新版/旧版 ffmpeg 均输出微秒值
        if (m && totalUs > 0 && onProgress) {
          const pct = Math.max(0, Math.min(0.99, Number(m[1]) / totalUs));
          onProgress(pct);
        } else if (ln.startsWith('progress=end')) {
          if (onProgress) onProgress(1);
        }
      }
    });
    p.on('error', (e) => { if (jobId) ACTIVE.delete(jobId); reject(new Error('ffmpeg 启动失败：' + e.message)); });
    p.on('close', (code) => {
      if (jobId) ACTIVE.delete(jobId);
      if (code === 0) resolve();
      else reject(new Error('ffmpeg 合成失败（退出码 ' + code + '）：' + (errTail.trim().split(/\r?\n/).slice(-4).join(' / ') || '无错误输出')));
    });
  });
}

/**
 * 合成成片。hooks: { onProgress(0..1), jobId, onStage(text) }
 * @returns {Promise<{outPath:string, coverPath:string, duration:number, width:number, height:number}>}
 */
async function renderFilm(spec, hooks = {}) {
  if (!spec || !spec.outPath) throw new Error('缺少输出路径');
  const outPath = path.resolve(spec.outPath);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const plan = await buildPlan(spec);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'weidan-render-'));
  try {
    if (plan.assText) fs.writeFileSync(path.join(workDir, 'subs.ass'), plan.assText, 'utf8');
    fs.writeFileSync(path.join(workDir, 'filter.txt'), plan.filterScript, 'utf8');
    const args = [
      ...plan.ffArgs,
      '-filter_complex_script', 'filter.txt',
      '-map', `[${plan.vout}]`, '-map', `[${plan.aout}]`,
      '-c:v', 'libx264', '-preset', spec.preset || 'veryfast', '-crf', String(spec.crf || 21),
      '-pix_fmt', 'yuv420p', '-r', String(plan.fps),
      '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2',
      '-t', String(plan.totalDur), '-movflags', '+faststart', '-max_muxing_queue_size', '2048',
      outPath,
    ];
    if (hooks.onStage) hooks.onStage('正在合成画面与声音…');
    await runFfmpeg(plan.ffmpeg, args, {
      cwd: workDir, totalUs: plan.totalDur * 1e6, onProgress: hooks.onProgress, jobId: hooks.jobId,
    });
    if (!fs.existsSync(outPath) || fs.statSync(outPath).size < 1000) throw new Error('ffmpeg 没有输出有效视频文件');

    let coverPath = '';
    if (spec.coverPath) {
      coverPath = path.resolve(spec.coverPath);
      fs.mkdirSync(path.dirname(coverPath), { recursive: true });
      const at = Math.min(1, plan.totalDur / 3);
      try {
        await runFfmpeg(plan.ffmpeg, ['-hide_banner', '-y', '-loglevel', 'error', '-ss', String(at), '-i', outPath, '-frames:v', '1', '-q:v', '3', coverPath], { cwd: workDir, totalUs: 0 });
      } catch (e) { coverPath = ''; }
    }
    if (hooks.onProgress) hooks.onProgress(1);
    return { outPath, coverPath, duration: plan.totalDur, width: plan.width, height: plan.height, size: fs.statSync(outPath).size };
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (e) {}
  }
}

function cancelJob(jobId) {
  const c = ACTIVE.get(jobId);
  if (!c) return false;
  try { c.kill(); } catch (e) {}
  ACTIVE.delete(jobId);
  return true;
}

module.exports = { renderFilm, buildPlan, buildAss, cancelJob, motionExpr };

// 直接运行：用两张纯色图 + 静音测试合成（node media/assemble.js）
if (require.main === module) {
  (async () => {
    const dir = path.join(os.tmpdir(), 'wd-assemble-smoke');
    fs.mkdirSync(dir, { recursive: true });
    const { execFileSync } = require('child_process');
    const d = detect('');
    if (!d.ok) throw new Error(d.error);
    const img = (color, name) => {
      const p = path.join(dir, name);
      execFileSync(d.ffmpeg, ['-hide_banner', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=720x1280:d=1`, '-frames:v', '1', p]);
      return p;
    };
    const a = img('0x336699', 'a.png'); const b = img('0xcc8844', 'b.png');
    const out = path.join(dir, 'out.mp4');
    const r = await renderFilm({
      outPath: out, coverPath: path.join(dir, 'cover.jpg'), width: 720, height: 1280, fps: 30,
      shots: [
        { kind: 'image', path: a, dur: 2, motion: 'zoom-in', subtitle: '第一镜字幕测试' },
        { kind: 'image', path: b, dur: 2, motion: 'pan-right', subtitle: '第二镜字幕测试，内容由AI生成' },
      ],
      subtitles: { enabled: true, scale: 1, position: 'bottom', color: 'white' },
      label: { enabled: true, text: '内容由AI生成' },
    });
    console.log(JSON.stringify(r));
  })().catch((e) => { console.error('FAIL ' + e.message); process.exit(1); });
}
