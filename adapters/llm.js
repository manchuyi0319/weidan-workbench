// adapters/llm.js —— DeepSeek（OpenAI 兼容接口）客户端 + 分镜生成 / 提示词优化
// 配置在 设置 → 生成模型（state.settings.gen.llm）：apiKey、baseUrl、model。
// 请求经本地 server.js 的 /api/proxy 转发（绕过浏览器 CORS）；Key 只存本机工作台数据，不写进代码。

import { newShot } from '../storyboard.js';
import { VIDEO_MODELS, modelInfo, guideOf, guideTextForLLM, EXCLUSIONS } from '../prompt-guides.js';

const PROXY = '/api/proxy?url=';

export function llmCfg(state) {
  const c = (state && state.settings && state.settings.gen && state.settings.gen.llm) || {};
  return {
    apiKey: String(c.apiKey || '').trim(),
    baseUrl: String(c.baseUrl || 'https://api.deepseek.com').trim().replace(/\/+$/, ''),
    model: String(c.model || 'deepseek-chat').trim(),
    temperature: c.temperature === undefined || c.temperature === '' ? 0.8 : Number(c.temperature),
  };
}

export function llmConfigured(state) {
  return !!llmCfg(state).apiKey;
}

/** 解析模型返回的 JSON（去掉 ```json 围栏、截取首尾花括号） */
export function parseJsonLoose(text) {
  let t = String(text || '').trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try { return JSON.parse(t); } catch (e) {}
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try { return JSON.parse(t.slice(a, b + 1)); } catch (e) {}
  }
  throw new Error('模型返回的不是合法 JSON：' + t.slice(0, 120));
}

/**
 * 调 DeepSeek 对话接口，返回文本内容。
 * @param {{state:object, messages:Array, json?:boolean, temperature?:number, maxTokens?:number, timeoutMs?:number}} p
 */
export async function chat({ state, messages, json = false, temperature, maxTokens = 3000, timeoutMs = 180000 }) {
  const cfg = llmCfg(state);
  if (!cfg.apiKey) throw new Error('还没填 DeepSeek API Key（设置 → 生成模型）');
  if (!/^https?:\/\//i.test(cfg.baseUrl)) throw new Error('DeepSeek 接口地址需以 http(s):// 开头');
  const payload = {
    model: cfg.model,
    messages,
    temperature: temperature === undefined ? cfg.temperature : temperature,
    max_tokens: maxTokens,
    stream: false,
  };
  if (json) payload.response_format = { type: 'json_object' };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(PROXY + encodeURIComponent(cfg.baseUrl + '/chat/completions'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    if (e && e.name === 'AbortError') throw new Error('DeepSeek 请求超时（' + Math.round(timeoutMs / 1000) + ' 秒）');
    throw new Error('连不上 DeepSeek：' + (e.message || e));
  }
  clearTimeout(timer);
  const raw = await res.text();
  if (!res.ok) {
    let msg = raw.slice(0, 200);
    try { const j = JSON.parse(raw); if (j && j.error && j.error.message) msg = j.error.message; } catch (e) {}
    throw new Error(`DeepSeek 返回 ${res.status}：${msg}`);
  }
  let data;
  try { data = JSON.parse(raw); } catch (e) { throw new Error('DeepSeek 返回无法解析'); }
  const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!content) throw new Error('DeepSeek 没有返回内容');
  return String(content).trim();
}

/** 测试连通性 */
export async function testConnection(state) {
  const txt = await chat({
    state,
    messages: [{ role: 'user', content: '只回复两个字：可用' }],
    temperature: 0,
    maxTokens: 16,
    timeoutMs: 30000,
  });
  return txt;
}

const SB_SYSTEM = `你是资深电商短视频编导，负责把商品主题和卖点拆成可直接生成的短视频分镜。
只输出一个合法 JSON 对象，不要 markdown 代码块，不要任何解释。JSON 结构：
{
  "title": "这条视频的主题标题（12 字内）",
  "script": "整段口播稿（把下面的所有镜头口播句按顺序连起来，可直接给配音用）",
  "shots": [
    {
      "dur": 4,
      "voice": "这一镜的口播句：口语、短句、一句只讲一个信息点",
      "subtitle": "这一镜上屏字幕，≤14 个字",
      "visual": "画面里发生什么：主体 + 场景 + 动作，按发生顺序写，让人能照着拍",
      "camera": "景别 + 机位 + 一个运镜（推近 / 横移 / 俯拍 / 固定 等），只写一个运镜",
      "sound": "这一镜的环境声 / 动作音效（只写声音，不写对白和 BGM）"
    }
  ]
}
硬性要求：
1. 镜头数严格等于用户给的数字；每镜 dur 为 2–8 之间的整数秒；所有 dur 相加约等于目标总时长。
2. 口播（voice）全程语速按每秒 4–5 个汉字估算，不能超出时长装不下；必须口语、有节奏、不堆砌书面语。
3. 画面（visual）要具体可见：**每一镜的 visual 都必须重复写出产品的颜色 + 材质 + 形状**（如「奶白色磨砂保温杯」「银色不锈钢内胆」），保证各镜出图是同一件产品；写清场景、光线、主体动作；禁止「高级感」「大气」这类空形容词，也不要安排与卖点无关的夸张动作（如把杯子倒置、凭空多出第二个产品）。
4. 不要写真人明星、不要写品牌 logo、不要写画面里出现字幕或文字；字幕是后期叠加的。
5. 镜头之间要有衔接（前后景、动作延续或切镜逻辑），第一镜通常是产品亮相，最后一镜是卖点收束/使用结果。`;

/**
 * DeepSeek 写分镜。
 * @param {{state:object, brief:{theme:string, selling:string, script?:string, style?:string, aspect?:string, duration:number, shotCount:number}, onStatus?:Function}} p
 * @returns {Promise<{title:string, script:string, shots:Array}>}
 */
export async function writeStoryboard({ state, brief, onStatus }) {
  const b = brief || {};
  const theme = String(b.theme || '').trim();
  if (!theme || theme.length < 2) throw new Error('先填主题 / 产品名（至少 2 个字），DeepSeek 才知道要写什么');
  const duration = Math.max(4, Math.min(300, Math.round(Number(b.duration) || 30)));
  const shotCount = Math.max(1, Math.min(20, Math.round(Number(b.shotCount) || 6)));
  const style = String(b.style || '').trim() || '自然写实';
  const aspect = b.aspect || '9:16';
  const script = String(b.script || '').trim();

  const lines = [
    `主题 / 产品：${theme}`,
    `核心卖点 / 要求：${String(b.selling || '').trim() || '（没写，按电商短视频常见卖点合理展开，别编造具体参数和数据）'}`,
    `视频风格：${style}`,
    `画幅：${aspect}`,
    `目标总时长：${duration} 秒`,
    `镜头数：${shotCount} 镜`,
  ];
  if (script) lines.push(`用户已有口播稿（请保留原意与关键句，拆到各镜的 voice 里，不要大改）：\n${script}`);

  if (onStatus) onStatus('DeepSeek 写分镜中（约 10–40 秒）…');
  const raw = await chat({
    state,
    messages: [
      { role: 'system', content: SB_SYSTEM },
      { role: 'user', content: lines.join('\n') },
    ],
    json: true,
    temperature: 0.85,
    maxTokens: 4000,
    timeoutMs: 180000,
  });
  const data = parseJsonLoose(raw);
  const shots = Array.isArray(data.shots) ? data.shots : [];
  if (!shots.length) throw new Error('DeepSeek 返回的分镜为空，重试一次');
  return {
    title: String(data.title || '').trim(),
    script: String(data.script || '').trim(),
    shots: shots.slice(0, 24).map(s => newShot({
      dur: Math.max(2, Math.min(10, Math.round(Number(s.dur) || 4))),
      voice: String(s.voice || '').trim(),
      subtitle: String(s.subtitle || '').trim(),
      visual: String(s.visual || '').trim(),
      camera: String(s.camera || '').trim(),
      sound: String(s.sound || '').trim(),
    })),
  };
}

/**
 * 按某模型官方规范优化/撰写单镜视频提示词。
 * 走 DeepSeek：把官方规范 + 分镜信息喂进去，只让它输出提示词正文。
 */
export async function polishShotPrompt({ state, modelId, sb, shot, idx = 0, onStatus }) {
  const info = modelInfo(modelId);
  const g = guideOf(modelId);
  const system = [
    `你是 ${info.name} 视频模型的官方提示词专家。严格按照下面的官方规范写这一镜的提示词。`,
    '',
    guideTextForLLM(modelId),
    '',
    '输出规则：',
    '1. 只输出最终提示词正文，不要解释、不要标题说明、不要 markdown 代码块。',
    '2. 结构按官方规范组织；该写的字段/段落用中文标清。',
    '3. 不要编造分镜以外的新事实（不新增商品参数、价格、品牌、人物）；可以补充光线、材质、环境声等画面细节。',
    '4. 口播句是后期配音，不进视频提示词；屏幕字幕后期叠加，视频画面里不要出现任何文字。',
    '5. 必须写清排除项：' + (String(sb.exclusions || '').trim() || EXCLUSIONS) + '。',
    '6. 若本镜有参考图，用 @图1 写清参考什么、忽略什么。',
  ].join('\n');

  const u = [
    `【项目】主题：${sb.theme || ''}${sb.selling ? '；卖点：' + sb.selling : ''}`,
    `【全局】风格：${sb.style || ''}；画幅：${sb.aspect}；全片排除项：${sb.exclusions || EXCLUSIONS}`,
    `【本镜】第 ${idx + 1} 镜，时长 ${Math.max(1, Math.round(Number(shot.dur) || 4))} 秒`,
    `画面：${shot.visual || '（未填，按主题合理发挥，但不要偏离产品）'}`,
    `镜头：${shot.camera || '（未填，选一个稳妥的运镜）'}`,
    `环境声/音效：${shot.sound || '（未填，写轻微环境声）'}`,
    `口播句（仅供你理解本镜在讲什么，不要写进视频提示词）：${shot.voice || '（无）'}`,
    `字幕（仅供理解，不要写进画面）：${shot.subtitle || '（无）'}`,
    shot.ref ? `参考图：有（${shot.ref.name || '工作区素材'}，提示词里用 @图1 指代）。参考用途：${shot.refNote || '保持主体外观、颜色与材质；不沿用原图背景与构图'}` : '参考图：无',
    shot.videoPrompt ? `当前草稿（可在其基础上改好，也可重写）：\n${shot.videoPrompt}` : '',
    `请输出符合 ${info.name} 官方规范的这一镜完整提示词。`,
  ].filter(Boolean).join('\n');

  if (onStatus) onStatus(`DeepSeek 按 ${info.name} 规范写提示词…`);
  const txt = await chat({
    state,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: u },
    ],
    temperature: 0.5,
    maxTokens: 2500,
    timeoutMs: 180000,
  });
  if (!txt) throw new Error('DeepSeek 返回为空');
  return txt.replace(/^```[a-z]*\s*/i, '').replace(/\s*```$/i, '').trim();
}

/** 给设置页展示的模型清单 */
export function videoModelList() {
  return VIDEO_MODELS.map(m => ({ id: m.id, name: m.name, vendor: m.vendor, brief: m.brief, official: m.official }));
}
