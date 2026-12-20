// storyboard.js —— 「一键成片」分镜数据结构：任务 t.storyboard
// 一个任务一条分镜（主题/卖点/风格/画幅/视频模型 + 若干镜头）。
// 镜头字段：dur 秒、voice 口播句（后期 TTS）、subtitle 字幕、visual 画面描述、
//           camera 景别/机位/运镜、sound 环境声/音效（只给视频模型用）、
//           imagePrompt 生图提示词（空 = 用 visual）、videoPrompt 编译/优化后的模型提示词、
//           ref 参考图 { path, thumb, name }、refNote 参考图用途说明、status 状态。

import { uid, nowISO } from './store.js';

export const ASPECTS = [
  { v: '9:16', w: 720, h: 1280, label: '竖屏 9:16（720×1280）' },
  { v: '16:9', w: 1280, h: 720, label: '横屏 16:9（1280×720）' },
  { v: '1:1', w: 1024, h: 1024, label: '方形 1:1（1024×1024）' },
  { v: '3:4', w: 900, h: 1200, label: '竖图 3:4（900×1200）' },
  { v: '4:3', w: 1200, h: 900, label: '横图 4:3（1200×900）' },
  { v: '21:9', w: 1344, h: 576, label: '宽银幕 21:9（1344×576）' },
];

export function aspectSize(aspect) {
  const a = ASPECTS.find(x => x.v === aspect) || ASPECTS[0];
  return { width: a.w, height: a.h };
}

export const DEFAULT_STYLE = '自然写实，暖调光线，浅景深，画面干净';
export const DEFAULT_EXCLUSIONS = '无对白、无旁白、不要字幕、不要BGM、不要水印';

export function newShot(patch = {}) {
  return Object.assign({
    id: uid('sh'),
    dur: 4,
    voice: '',
    subtitle: '',
    visual: '',
    camera: '',
    sound: '',
    imagePrompt: '',
    videoPrompt: '',
    ref: null,
    refNote: '',
    frame: null,
    voiceFile: null, // { path, dur, voice, rate, text, ext, engine } 后期配音
    video: null,     // { path, provider, model, dur, hasAudio, prompt, at } 视频模型片段
    status: '',
  }, patch);
}

export function newStoryboard(task, order) {
  const o = order || {};
  return {
    id: uid('sb'),
    title: '',
    theme: (task && task.name) || o.title || '',
    selling: o.brief || '',
    script: '',
    style: DEFAULT_STYLE,
    aspect: '9:16',
    duration: 30,
    shotCount: 6,
    model: 'happywan',
    imageChannel: '',
    videoMode: '',       // '' = 自动（已配置视频平台→逐镜视频，否则分镜图运镜）| frames | shots | whole
    videoProvider: '',   // '' = 跟随提示词模型 / 第一个已配置平台
    exclusions: DEFAULT_EXCLUSIONS,
    shots: [],
    createdAt: nowISO(),
    updatedAt: nowISO(),
  };
}

/** 补齐一条分镜的缺失字段（旧数据 / 自由分镜通用） */
export function normalizeStoryboard(sb, task, order) {
  const d = newStoryboard(task || {}, order || {});
  if (!sb || typeof sb !== 'object') sb = d;
  for (const k of ['id', 'title', 'theme', 'selling', 'script', 'style', 'aspect', 'model', 'imageChannel', 'exclusions', 'duration', 'shotCount']) {
    if (sb[k] === undefined || sb[k] === null) sb[k] = d[k];
  }
  if (sb.videoMode === undefined || sb.videoMode === null) sb.videoMode = '';
  if (sb.videoProvider === undefined || sb.videoProvider === null) sb.videoProvider = '';
  if (!Array.isArray(sb.shots)) sb.shots = [];
  sb.shots = sb.shots.map(s => Object.assign(newShot(), s || {}));
  return sb;
}

/** 自由分镜（生成台直接创作，不绑定订单 / 任务） */
export function newFreeStoryboard() {
  const d = newStoryboard({ name: '' }, {});
  d.id = uid('sb');
  d.free = true;
  d.title = '';
  d.theme = '';
  d.selling = '';
  return d;
}

/** 取任务的分镜；没有就按任务/订单建一条空分镜 */
export function ensureStoryboard(task, order) {
  if (!task) return null;
  if (!task.storyboard || typeof task.storyboard !== 'object') {
    task.storyboard = newStoryboard(task, order);
  }
  return normalizeStoryboard(task.storyboard, task, order);
}

/** 分镜总时长（秒） */
export function totalDur(sb) {
  return (sb.shots || []).reduce((a, s) => a + Math.max(1, Math.round(Number(s.dur) || 0)), 0);
}

/** 分镜文本（给 DeepSeek / 存档用的一份可读脚本） */
export function storyboardText(sb) {
  const L = [];
  L.push(`主题：${sb.theme || ''}`);
  if (sb.selling) L.push(`卖点：${sb.selling}`);
  if (sb.style) L.push(`风格：${sb.style}`);
  L.push(`画幅：${sb.aspect} · 模型：${sb.model} · 共 ${sb.shots.length} 镜 ${totalDur(sb)} 秒`);
  sb.shots.forEach((s, i) => {
    L.push(`S${String(i + 1).padStart(2, '0')}｜${s.dur}s｜口播：${s.voice || '—'}｜字幕：${s.subtitle || '—'}｜画面：${s.visual || '—'}｜镜头：${s.camera || '—'}｜声音：${s.sound || '—'}`);
  });
  return L.join('\n');
}
