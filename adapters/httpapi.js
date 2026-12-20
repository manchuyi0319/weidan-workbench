// adapters/httpapi.js —— 云端 API 通用适配器（输出通道二，预留）
// 配置放在 设置 → 云端 API：地址、方法、请求头 JSON、请求体模板、结果字段路径。
// 请求经 server.js /api/proxy 转发，避开 CORS；密钥写在本地设置里，不写进代码。

const PROXY = '/api/proxy?url=';
const DEFAULT_NEG = '水印, 文字变形, 多余手指, 低清晰度';

function tpl(str, vars) {
  return String(str || '').replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? String(vars[k]) : ''));
}

function getPath(obj, path) {
  if (!path) return obj;
  return String(path).split('.').reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), obj);
}

function extOf(type, url) {
  const t = String(type || '').toLowerCase();
  if (t.includes('jpeg') || t.includes('jpg')) return 'jpg';
  if (t.includes('webp')) return 'webp';
  if (t.includes('gif')) return 'gif';
  if (t.includes('png')) return 'png';
  const m = String(url || '').match(/\.(png|jpe?g|webp|gif)(\?|$)/i);
  return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : 'png';
}

async function dataUrlToBlob(dataUrl) {
  const r = await fetch(dataUrl);
  return await r.blob();
}

export const httpapi = {
  id: 'httpapi',
  label: '云端 API',
  kind: 'api',

  enabled(state) {
    const c = state && state.settings && state.settings.api;
    return !!(c && c.enabled && c.url);
  },

  /** 云端接口不主动探测（会花钱），只校验配置是否填全 */
  async health(state) {
    const c = state && state.settings && state.settings.api;
    if (!c || !c.url) throw new Error('云端 API 还没有填地址（设置 → 云端 API）');
    if (!/^https?:\/\//i.test(c.url)) throw new Error('接口地址需以 http(s):// 开头');
    return { ok: true, devices: ['配置已填写（未发请求，避免扣费）'] };
  },

  /** 统一生成接口：返回 [{blob, ext}] */
  async generate({ state, prompt, negative = DEFAULT_NEG, width = 1024, height = 1024, count = 1, seed, onStatus }) {
    const c = (state && state.settings && state.settings.api) || {};
    if (!c.url) throw new Error('云端 API 未配置地址');
    const method = (c.method || 'POST').toUpperCase();
    const vars = { prompt: prompt || '', negative, width, height, count, seed: seed === undefined ? '' : seed };
    const body = tpl(c.bodyTemplate || '{}', vars);
    let headers = {};
    try { headers = JSON.parse(c.headers || '{}'); } catch (e) { throw new Error('请求头不是合法 JSON'); }

    onStatus && onStatus('请求云端 API…');
    const res = await fetch(PROXY + encodeURIComponent(c.url), {
      method,
      headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
      body: method === 'GET' ? undefined : body,
    });
    if (!res.ok) {
      let t = '';
      try { t = (await res.text()).slice(0, 300); } catch (e) {}
      throw new Error(`API 返回 ${res.status} ${t}`);
    }
    const data = await res.json();
    const raw = getPath(data, c.resultPath || 'data.images');
    const list = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    if (!list.length) throw new Error('结果里没取到图片：检查「结果字段路径」（当前 ' + (c.resultPath || 'data.images') + '）');

    onStatus && onStatus('取回图片…');
    const out = [];
    for (const item of list) {
      let src = '';
      if (typeof item === 'string') src = item;
      else if (item && typeof item === 'object') src = item.url || item.image_url || item.imageUrl || item.b64_json || item.base64 || item.data || '';
      if (!src) continue;
      if (src.startsWith('data:')) {
        const blob = await dataUrlToBlob(src);
        out.push({ blob, ext: extOf(blob.type, '') });
      } else if (/^https?:\/\//i.test(src)) {
        const r2 = await fetch(PROXY + encodeURIComponent(src), { cache: 'no-store' });
        if (!r2.ok) throw new Error('下载结果图片失败 (' + r2.status + ')');
        const blob = await r2.blob();
        out.push({ blob, ext: extOf(blob.type, src) });
      } else if (/^[A-Za-z0-9+/=\s]+$/.test(src) && src.length > 200) {
        const blob = await dataUrlToBlob('data:image/png;base64,' + src.replace(/\s/g, ''));
        out.push({ blob, ext: 'png' });
      }
    }
    if (!out.length) throw new Error('结果字段里没有可用的图片 URL / base64');
    return out;
  },
};
