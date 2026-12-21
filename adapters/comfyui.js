// adapters/comfyui.js —— 本机 ComfyUI 适配层（经 server.js 代理 /comfyui/*）

const BASE = '/comfyui';
// MOSS + 观澜 LoRA（写实人像 / 真实质感）；基础 MOSS 文生图模板是 ./workflows/moss-t2i.json
const WORKFLOW_URL = './workflows/moss-guanlan-t2i.json';
const DEFAULT_LORA = 0.8;

let wfRaw = null;

async function loadWorkflow() {
  if (wfRaw) return JSON.parse(JSON.stringify(wfRaw));
  const res = await fetch(WORKFLOW_URL, { cache: 'no-store' });
  if (!res.ok) throw new Error('工作流文件缺失：' + WORKFLOW_URL);
  wfRaw = await res.json();
  return JSON.parse(JSON.stringify(wfRaw));
}

async function jsonOrThrow(res, what) {
  if (!res.ok) {
    let msg = '';
    try { msg = await res.text(); } catch (e) {}
    throw new Error(`${what}失败 (${res.status}) ${msg.slice(0, 200)}`);
  }
  return res.json();
}

export const comfy = {
  /** 连通性检查 */
  async health() {
    const res = await fetch(BASE + '/system_stats', { cache: 'no-store' });
    const data = await jsonOrThrow(res, 'ComfyUI 连通检查');
    return { ok: true, devices: (data.devices || []).map(d => d.name || d.device), raw: data };
  },

  /** 提交生成，返回 prompt_id */
  async submit({ prompt, negative = '', width = 1024, height = 1024, steps = 25, seed, count = 1, loraStrength = DEFAULT_LORA, prefix = 'weidan' }) {
    const wf = await loadWorkflow();
    if (wf['3'] && wf['3'].inputs) wf['3'].inputs.text = prompt || '';
    if (wf['6'] && wf['6'].inputs) wf['6'].inputs.text = negative || '';
    if (wf['5'] && wf['5'].inputs) {
      wf['5'].inputs.seed = Number.isFinite(Number(seed)) && Number(seed) > 0 ? Number(seed) : Math.floor(Math.random() * 1e12);
      if (steps) wf['5'].inputs.steps = Number(steps);
    }
    if (wf['7'] && wf['7'].inputs) {
      wf['7'].inputs.width = Number(width) || 1024;
      wf['7'].inputs.height = Number(height) || 1024;
      wf['7'].inputs.batch_size = Math.max(1, Math.min(4, Number(count) || 1));
    }
    if (wf['10'] && wf['10'].inputs) wf['10'].inputs.filename_prefix = String(prefix || 'weidan');
    if (wf['12'] && wf['12'].inputs) {
      const s = Number(loraStrength);
      wf['12'].inputs.strength_model = Number.isFinite(s) ? s : DEFAULT_LORA;
    }

    const clientId = 'weidan-' + Math.random().toString(36).slice(2);
    const res = await fetch(BASE + '/prompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: wf, client_id: clientId }),
    });
    const data = await jsonOrThrow(res, '提交任务');
    if (data.node_errors && Object.keys(data.node_errors).length) {
      throw new Error('工作流校验失败：' + JSON.stringify(data.node_errors).slice(0, 300));
    }
    if (!data.prompt_id) throw new Error('ComfyUI 未返回 prompt_id');
    return data.prompt_id;
  },

  /** 等待完成，返回图片列表 [{filename, subfolder, type}] */
  async wait(promptId, onTick) {
    const started = Date.now();
    while (Date.now() - started < 15 * 60 * 1000) {
      const res = await fetch(BASE + '/history/' + promptId, { cache: 'no-store' });
      let data = null;
      try { data = await res.json(); } catch (e) {}
      const item = data && data[promptId];
      if (item) {
        const st = item.status && item.status.status_str;
        if (st === 'error') {
          const msg = (item.status.messages || []).map(m => JSON.stringify(m)).join(' ').slice(0, 400);
          throw new Error('ComfyUI 生成失败：' + (msg || '未知错误'));
        }
        const imgs = [];
        const outputs = item.outputs || {};
        for (const nodeId of Object.keys(outputs)) {
          const im = outputs[nodeId].images || outputs[nodeId].gifs || [];
          for (const f of im) imgs.push(f);
        }
        if (imgs.length) return imgs;
        if (st === 'success') throw new Error('任务已完成但没有输出图片');
      }
      onTick && onTick(Math.round((Date.now() - started) / 1000));
      await new Promise(r => setTimeout(r, 1500));
    }
    throw new Error('等待 ComfyUI 超时（15 分钟）');
  },

  /** 取回图片二进制 */
  async fetchImage(img) {
    const q = new URLSearchParams({ filename: img.filename, subfolder: img.subfolder || '', type: img.type || 'output' });
    const res = await fetch(BASE + '/view?' + q.toString(), { cache: 'no-store' });
    if (!res.ok) throw new Error('取回图片失败 (' + res.status + ')');
    return await res.blob();
  },

  /** 中断当前队列（尽量） */
  async interrupt() {
    try { await fetch(BASE + '/interrupt', { method: 'POST' }); } catch (e) {}
  },

  id: 'comfyui',
  label: '本机 ComfyUI',
  kind: 'local',

  /** 统一生成接口（输出通道一）：返回 [{blob, ext}] */
  async generate({ state, prompt, negative = '水印, 文字变形, 多余手指, 低清晰度', width, height, count, seed, onStatus }) {
    const cfg = (state && state.settings && state.settings.comfy) || {};
    const w = Number(width) || cfg.defaultWidth || 1024;
    const h = Number(height) || cfg.defaultHeight || 1024;
    // 观澜 LoRA 强度：未设置 / 空 → 用默认 0.8；显式 0 表示不用 LoRA（旧版 strength 字段已废弃）
    const ls = (cfg.loraStrength === undefined || cfg.loraStrength === null || cfg.loraStrength === '') ? DEFAULT_LORA : Number(cfg.loraStrength);
    onStatus && onStatus('提交任务…');
    const pid = await this.submit({
      prompt, negative, width: w, height: h,
      steps: cfg.steps, seed, count, loraStrength: Number.isFinite(ls) ? ls : DEFAULT_LORA, prefix: 'weidan',
    });
    onStatus && onStatus('排队 / 生成中… 0s');
    const imgs = await this.wait(pid, (s) => onStatus && onStatus(`生成中… ${s}s`));
    const out = [];
    for (const img of imgs) {
      const res = await fetch(BASE + '/view?' + new URLSearchParams({ filename: img.filename, subfolder: img.subfolder || '', type: img.type || 'output' }).toString(), { cache: 'no-store' });
      if (!res.ok) throw new Error('取回图片失败 (' + res.status + ')');
      const blob = await res.blob();
      const ext = (img.filename.split('.').pop() || 'png').toLowerCase();
      out.push({ blob, ext });
    }
    return out;
  },
};
