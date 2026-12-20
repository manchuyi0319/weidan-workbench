// adapters/video.js —— 线上视频模型 API 客户端（用户自己的平台 Key，只存本机工作台数据）
// 已覆盖三种主流异步任务接口风格：
//   ark       ：火山方舟 / Seedance 2.6 / 即梦（POST /api/v3/contents/generations/tasks → GET …/tasks/{id}）
//   dashscope ：阿里云 DashScope / HappyWan（POST /api/v1/services/aigc/video-generation/video-synthesis → GET /api/v1/tasks/{id}）
//   sandai    ：Sand AI MAGI-2（POST /v2/generations → GET /v2/generations/{id}）
// 接口请求经本地 /api/proxy 转发（绕过浏览器 CORS，Key 不写进代码、不落日志）。
// 说明：真实调用需要用户在「设置 → 视频生成平台」填自己的 Key；未填 Key 时整个模块不会被触发。

const PROXY = '/api/proxy?url=';

export const API_STYLES = [
  { v: 'ark', label: 'Ark 兼容（火山方舟 / Seedance / 即梦）' },
  { v: 'dashscope', label: 'DashScope 异步（HappyWan / 通义万相）' },
  { v: 'sandai', label: 'Sand.ai 原生（MAGI-2）' },
];

export const VIDEO_PROVIDERS = [
  {
    id: 'happywan', name: 'HappyWan', vendor: '阿里云 Model Studio', style: 'dashscope',
    baseUrl: 'https://dashscope.aliyuncs.com', model: 'happywan-prime',
    minDur: 2, maxDur: 45, resolutions: ['480P', '720P', '1080P'], hasNativeAudio: true,
    docUrl: 'https://help.aliyun.com/zh/model-studio/happywan-video-generation-api-reference',
    note: 'DashScope 异步任务，4–45 秒可带原生声音。若控制台给的是工作空间域名（https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com），把接口地址换成它。',
  },
  {
    id: 'magi2', name: 'MAGI-2', vendor: 'Sand AI', style: 'sandai',
    baseUrl: 'https://api.sand.ai', model: 'magi-2',
    minDur: 4, maxDur: 30, resolutions: ['1080p'], hasNativeAudio: true,
    docUrl: 'https://sandbase.ai/docs/api-reference/magi-2',
    note: '原生 /v2/generations 接口；1080p、25fps、4–30 秒，自带声音。如平台给的是兼容接口，可在接口风格里切到 Ark。',
  },
  {
    id: 'seedance26', name: 'Seedance 2.6', vendor: '字节跳动 · 火山方舟', style: 'ark',
    baseUrl: 'https://ark.cn-beijing.volces.com', model: 'doubao-seedance-2-6-261215',
    minDur: 4, maxDur: 30, resolutions: ['720p', '1080p'], hasNativeAudio: true,
    docUrl: 'https://console.volcengine.com/ark/region:cn-beijing/docs/seedance-2-5',
    note: '方舟 Ark 视频生成任务接口；4–30 秒，720p / 1080p / 4K，模型 ID 以方舟控制台为准（可填推理接入点 ep-…）。',
  },
  {
    id: 'jimeng', name: '即梦（Seedance 通道）', vendor: '火山引擎 / 即梦', style: 'ark',
    baseUrl: 'https://ark.cn-beijing.volces.com', model: 'doubao-seedance-2-6-261215',
    minDur: 4, maxDur: 30, resolutions: ['720p', '1080p'], hasNativeAudio: true,
    docUrl: 'https://console.volcengine.com/ark/region:cn-beijing/docs/seedance-2-5',
    note: '即梦视频模型与方舟 Seedance 同源，走同一套 Ark 接口；模型 ID / 接入点按你开通的通道填。',
  },
  {
    id: 'muse', name: 'Muse', vendor: '（官方文档待录入 · 通用通道）', style: 'ark',
    baseUrl: '', model: 'muse',
    minDur: 4, maxDur: 30, resolutions: ['720p', '1080p'], hasNativeAudio: true,
    docUrl: '',
    note: '未收录官方文档：默认按 Ark 兼容格式请求，接口地址、模型 ID 与接口风格（Ark / DashScope / Sand.ai）都可在设置里改。',
  },
];

export function providerDef(id) {
  return VIDEO_PROVIDERS.find(p => p.id === id) || null;
}

/** 合并用户配置（state.settings.gen.video[id]）与平台默认值 */
export function videoCfg(state, id) {
  const def = providerDef(id) || {};
  const raw = (state && state.settings && state.settings.gen && state.settings.gen.video && state.settings.gen.video[id]) || {};
  const apiStyle = API_STYLES.some(s => s.v === raw.apiStyle) ? raw.apiStyle : (def.style || 'ark');
  return {
    id,
    name: def.name || id,
    enabled: !!raw.enabled,
    apiKey: String(raw.apiKey || '').trim(),
    baseUrl: String(raw.baseUrl === undefined ? (def.baseUrl || '') : raw.baseUrl || '').trim().replace(/\/+$/, ''),
    model: String(raw.model || def.model || '').trim(),
    apiStyle,
    def,
  };
}

/** 配置是否完整（启用 + Key + 地址 + 模型） */
export function videoReady(state, id) {
  const c = videoCfg(state, id);
  return !!(c.enabled && c.apiKey && /^https?:\/\//i.test(c.baseUrl) && c.model);
}

export function readyProviders(state) {
  return VIDEO_PROVIDERS.map(p => p.id).filter(id => videoReady(state, id));
}

/** 校验视频平台配置，返回错误数组（给设置页「校验配置」用） */
export function validateVideoConfig(state, id) {
  const c = videoCfg(state, id);
  const errs = [];
  if (!c.apiKey) errs.push('未填 API Key');
  if (!/^https?:\/\//i.test(c.baseUrl)) errs.push('接口地址需以 http(s):// 开头');
  if (!c.model) errs.push('未填模型 ID / 接入点');
  if (!c.enabled && !errs.length) errs.push('未勾选「启用」（勾选后才会出现在生成台）');
  return errs;
}

/** 选中本次用来出视频的平台：分镜指定 → 跟随提示词模型 → 第一个已启用的平台 */
export function pickVideoProvider(state, sb) {
  const ids = VIDEO_PROVIDERS.map(p => p.id);
  const cand = [sb && sb.videoProvider, sb && sb.model].filter(Boolean);
  for (const id of cand) if (ids.includes(id) && videoReady(state, id)) return id;
  return readyProviders(state)[0] || '';
}

/** 按平台能力把期望分辨率/时长落到平台支持的档位 */
export function fitParams(state, id, { duration, resolution }) {
  const def = providerDef(id) || {};
  const wantRes = String(resolution || '720p');
  let res = def.resolutions.find(r => r.toLowerCase() === wantRes.toLowerCase());
  if (!res) res = def.resolutions.includes('720P') ? '720P' : (def.resolutions.includes('720p') ? '720p' : def.resolutions[0]);
  const min = def.minDur || 4, max = def.maxDur || 30;
  const dur = Math.max(min, Math.min(max, Math.round(Number(duration) || min)));
  return { resolution: res, duration: dur, minDur: min, maxDur: max };
}

/* ---------- HTTP helpers ---------- */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('已取消'));
    const t = setTimeout(resolve, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('已取消')); }, { once: true });
  });
}

function pickPath(obj, path) {
  let cur = obj;
  for (const part of String(path || '').split('.').filter(Boolean)) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[part];
  }
  return cur;
}

function errText(j, raw) {
  if (j) {
    const e = j.error;
    if (e && typeof e === 'object' && e.message) return String(e.message);
    if (typeof e === 'string' && e) return e;
    const cand = [j.message, pickPath(j, 'output.message'), pickPath(j, 'data.message'), j.code, pickPath(j, 'output.code')].filter(Boolean);
    if (cand.length) return String(cand[0]);
  }
  return String(raw || '').replace(/\s+/g, ' ').slice(0, 300);
}

async function requestJson(url, { method = 'GET', headers = {}, body, signal, timeoutMs = 60000 } = {}) {
  const target = /^https?:\/\//i.test(url) ? PROXY + encodeURIComponent(url) : url;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) { clearTimeout(timer); throw new Error('已取消'); }
    signal.addEventListener('abort', onAbort, { once: true });
  }
  let res, raw;
  try {
    res = await fetch(target, {
      method,
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    raw = await res.text();
  } catch (e) {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
    if (e && e.name === 'AbortError') {
      throw new Error(signal && signal.aborted ? '已取消' : '接口请求超时');
    }
    throw new Error('连不上视频平台：' + ((e && e.message) || e));
  }
  clearTimeout(timer);
  if (signal) signal.removeEventListener('abort', onAbort);
  let j = null;
  try { j = raw ? JSON.parse(raw) : null; } catch (e) {}
  if (!res.ok) {
    const e = new Error(`平台返回 ${res.status}：${errText(j, raw)}`);
    e.status = res.status;
    throw e;
  }
  if (j === null) throw new Error('平台返回无法解析：' + String(raw || '').slice(0, 120));
  return j;
}

function authHeaders(cfg) {
  return { Authorization: 'Bearer ' + cfg.apiKey };
}

function imageUrlOf(im) {
  return (im && (im.dataUrl || im.url)) || '';
}

/* ---------- 三种接口风格 ---------- */
async function submitTask(cfg, p) {
  const { prompt, images = [], duration, aspect, resolution, audio } = p;
  const imgs = images.filter(im => imageUrlOf(im));
  const hasFirstFrame = imgs.some(im => im.role === 'first_frame');
  const style = cfg.apiStyle;

  if (style === 'ark') {
    const content = [{ type: 'text', text: prompt }];
    for (let i = 0; i < imgs.length; i++) {
      const im = imgs[i];
      content.push({
        type: 'image_url',
        image_url: { url: imageUrlOf(im) },
        role: im.role || (i === 0 ? 'first_frame' : 'reference_image'),
      });
    }
    const body = {
      model: cfg.model,
      content,
      duration: Math.round(duration),
      ratio: hasFirstFrame ? 'adaptive' : (aspect || 'adaptive'),
      resolution,
      generate_audio: audio !== false,
      watermark: false,
    };
    const j = await requestJson(`${cfg.baseUrl}/api/v3/contents/generations/tasks`, { method: 'POST', headers: authHeaders(cfg), body, timeoutMs: 120000 });
    const id = j.id || j.task_id || pickPath(j, 'data.id') || pickPath(j, 'data.task_id');
    if (!id) throw new Error('平台没有返回任务 ID：' + errText(j, ''));
    return { taskId: String(id), raw: j };
  }

  if (style === 'dashscope') {
    const input = { prompt };
    const media = imgs.map((im, i) => ({
      type: im.role || (i === 0 ? 'first_frame' : 'reference_image'),
      url: imageUrlOf(im),
    }));
    if (media.length) input.media = media;
    const resUp = String(resolution || '720P').toUpperCase();
    const parameters = {
      resolution: resUp === '1080P' ? '1080P' : resUp === '480P' ? '480P' : '720P',
      ratio: hasFirstFrame ? 'adaptive' : (aspect || 'adaptive'),
      duration: Math.round(duration),
      audio: audio !== false,
      watermark: false,
    };
    if (/happywan/i.test(cfg.model)) parameters.reference_task_type = 'auto';
    const body = { model: cfg.model, input, parameters };
    const j = await requestJson(`${cfg.baseUrl}/api/v1/services/aigc/video-generation/video-synthesis`, {
      method: 'POST',
      headers: Object.assign(authHeaders(cfg), { 'X-DashScope-Async': 'enable' }),
      body, timeoutMs: 120000,
    });
    const id = pickPath(j, 'output.task_id') || j.task_id || j.id;
    if (!id) throw new Error('平台没有返回任务 ID：' + errText(j, ''));
    return { taskId: String(id), raw: j };
  }

  // sandai 原生
  const parts = [{ type: 'text', text: prompt }];
  for (let i = 0; i < imgs.length; i++) {
    const im = imgs[i];
    parts.push({ type: 'image', image: { url: imageUrlOf(im) }, role: im.role || (i === 0 ? 'first_frame' : 'reference_image') });
  }
  const body = {
    model: cfg.model,
    parts,
    duration: Math.round(duration),
    aspectRatio: hasFirstFrame ? 'adaptive' : (aspect || '16:9'),
    resolution: /1080/i.test(String(resolution)) ? '1080p' : String(resolution || '1080p'),
    generateAudio: audio !== false,
    watermark: false,
  };
  const j = await requestJson(`${cfg.baseUrl}/v2/generations`, { method: 'POST', headers: authHeaders(cfg), body, timeoutMs: 120000 });
  const id = j.id || j.generationId || j.task_id || pickPath(j, 'data.id') || pickPath(j, 'data.task_id');
  if (!id) throw new Error('平台没有返回任务 ID：' + errText(j, ''));
  return { taskId: String(id), raw: j };
}

async function queryTask(cfg, taskId) {
  const style = cfg.apiStyle;
  if (style === 'ark') {
    const j = await requestJson(`${cfg.baseUrl}/api/v3/contents/generations/tasks/${encodeURIComponent(taskId)}`, { headers: authHeaders(cfg), timeoutMs: 30000 });
    const st = String(j.status || pickPath(j, 'data.status') || '').toLowerCase();
    if (st === 'succeeded' || st === 'success' || st === 'completed') {
      const url = pickPath(j, 'content.video_url') || pickPath(j, 'content.video_urls.0') || j.video_url || pickPath(j, 'data.video_url');
      return { state: url ? 'done' : 'failed', videoUrl: url || '', message: url ? '' : '平台任务成功但没有返回视频地址' };
    }
    if (['failed', 'expired', 'cancelled', 'canceled', 'error'].includes(st)) {
      return { state: 'failed', message: errText(j, '任务失败（' + st + '）') };
    }
    return { state: 'running', statusText: st || 'queued' };
  }
  if (style === 'dashscope') {
    const j = await requestJson(`${cfg.baseUrl}/api/v1/tasks/${encodeURIComponent(taskId)}`, { headers: authHeaders(cfg), timeoutMs: 30000 });
    const st = String(pickPath(j, 'output.task_status') || j.task_status || '').toUpperCase();
    if (st === 'SUCCEEDED' || st === 'SUCCESS') {
      const url = pickPath(j, 'output.video_url') || pickPath(j, 'output.video_urls.0') || pickPath(j, 'output.results.video_url');
      return { state: url ? 'done' : 'failed', videoUrl: url || '', message: url ? '' : '平台任务成功但没有返回视频地址' };
    }
    if (['FAILED', 'CANCELED', 'CANCELLED', 'UNKNOWN'].includes(st)) {
      return { state: 'failed', message: errText(j, '任务失败（' + st + '）') };
    }
    return { state: 'running', statusText: st || 'PENDING' };
  }
  const j = await requestJson(`${cfg.baseUrl}/v2/generations/${encodeURIComponent(taskId)}`, { headers: authHeaders(cfg), timeoutMs: 30000 });
  const st = String(j.status || j.state || pickPath(j, 'data.status') || '').toLowerCase();
  if (['completed', 'succeeded', 'success', 'done'].includes(st)) {
    const url = pickPath(j, 'output.videoUrl') || pickPath(j, 'output.video_url') || j.videoUrl || j.video_url || pickPath(j, 'data.videoUrl');
    return { state: url ? 'done' : 'failed', videoUrl: url || '', message: url ? '' : '平台任务成功但没有返回视频地址' };
  }
  if (['failed', 'error', 'cancelled', 'canceled', 'timeout'].includes(st)) {
    return { state: 'failed', message: errText(j, '任务失败（' + st + '）') };
  }
  return { state: 'running', statusText: st || 'queued' };
}

/** 下载视频（经本地代理绕过 CORS；同源/相对地址直接取） */
export async function downloadVideoBlob(videoUrl, { signal } = {}) {
  if (!videoUrl) throw new Error('没有视频地址');
  const target = /^https?:\/\//i.test(videoUrl) ? PROXY + encodeURIComponent(videoUrl) : videoUrl;
  let res;
  try {
    res = await fetch(target, { signal });
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('已取消');
    throw new Error('下载视频失败：' + ((e && e.message) || e));
  }
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error('下载视频失败：' + (res.status + ' ' + t.slice(0, 120)));
  }
  const blob = await res.blob();
  if (!blob || blob.size < 1000) throw new Error('下载到的视频文件为空');
  return blob;
}

/**
 * 调用线上视频模型生成一段视频（提交任务 → 轮询 → 下载）。
 * @param {{state:object, providerId:string, prompt:string, images?:Array<{dataUrl?:string,url?:string,role?:string}>, duration:number, aspect?:string, resolution?:string, audio?:boolean, onStatus?:Function, signal?:AbortSignal, pollMs?:number, timeoutMs?:number, _test?:{submit?:Function,query?:Function}}} p
 * @returns {Promise<{blob:Blob, ext:string, videoUrl:string, taskId:string, providerId:string, resolution:string, duration:number}>}
 */
export async function generateVideo(p) {
  const cfg = videoCfg(p.state, p.providerId);
  if (!cfg.def) throw new Error('未知的视频平台：' + p.providerId);
  if (!cfg.enabled) throw new Error(`${cfg.name} 未启用（设置 → 视频生成平台）`);
  if (!cfg.apiKey) throw new Error(`${cfg.name} 未填 API Key（设置 → 视频生成平台）`);
  if (!/^https?:\/\//i.test(cfg.baseUrl)) throw new Error(`${cfg.name} 接口地址需以 http(s):// 开头`);
  if (!String(p.prompt || '').trim()) throw new Error('视频提示词为空');
  const fit = fitParams(p.state, p.providerId, { duration: p.duration, resolution: p.resolution });
  const onStatus = typeof p.onStatus === 'function' ? p.onStatus : () => {};
  const submit = (p._test && p._test.submit) || submitTask;
  const query = (p._test && p._test.query) || queryTask;

  onStatus(`提交到 ${cfg.name}（${fit.duration}s · ${fit.resolution}）…`);
  const sub = await submit(cfg, {
    prompt: String(p.prompt).trim(), images: Array.isArray(p.images) ? p.images : [],
    duration: fit.duration, aspect: p.aspect || '9:16', resolution: fit.resolution, audio: p.audio !== false,
  });
  const taskId = sub.taskId;
  const pollMs = Math.max(300, Number(p.pollMs) || 5000);
  const timeoutMs = Math.max(30000, Number(p.timeoutMs) || 20 * 60 * 1000);
  const t0 = Date.now();
  let last = '';
  onStatus(`已提交（任务 ${String(taskId).slice(0, 18)}），等待 ${cfg.name} 生成…`);
  for (;;) {
    if (p.signal && p.signal.aborted) throw new Error('已取消');
    const elapsed = Math.round((Date.now() - t0) / 1000);
    if (Date.now() - t0 > timeoutMs) throw new Error(`${cfg.name} 生成超时（已等 ${Math.round(timeoutMs / 60000)} 分钟），任务 ID：${taskId}`);
    await sleep(pollMs, p.signal);
    const r = await query(cfg, taskId);
    if (r.state === 'done') {
      onStatus('生成完成，下载视频…');
      const blob = await downloadVideoBlob(r.videoUrl, { signal: p.signal });
      return { blob, ext: 'mp4', videoUrl: r.videoUrl, taskId, providerId: cfg.id, resolution: fit.resolution, duration: fit.duration };
    }
    if (r.state === 'failed') throw new Error(`${cfg.name} 生成失败：${r.message || '未知原因'}（任务 ${taskId}）`);
    const st = `生成中（${elapsed}s · ${r.statusText || 'running'}）…`;
    if (st !== last) { last = st; onStatus(st); }
  }
}
