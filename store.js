// store.js —— 默认数据、状态结构、通用助手

export const ORDER_STATUS = ['待确认', '制作中', '待验收', '已完成', '已取消'];
export const TASK_STATUS = ['待开始', '制作中', '待审稿', '改稿中', '待验收', '已完成'];

export const TASK_STATUS_COLOR = {
  待开始: '#9a9488',
  制作中: '#3b74c4',
  待审稿: '#d07a26',
  改稿中: '#7a54b8',
  待验收: '#1f8f8f',
  已完成: '#2f7d57',
};

export const ORDER_STATUS_COLOR = {
  待确认: '#9a9488',
  制作中: '#3b74c4',
  待验收: '#1f8f8f',
  已完成: '#2f7d57',
  已取消: '#b04a3a',
};

export const SCENE_CATEGORIES = {
  电商图片: ['商品主图', '详情页', '促销图', '海报'],
  电商视频: ['口播带货', '商品展示', '混剪营销', '信息流投流'],
  短视频制作: ['生活记录', '知识口播', '测评种草', '剧情短片'],
};

const IMG_CHECK = ['主体与实物一致，无变形', '无错别字、无乱码文字', '尺寸与平台要求一致', '背景干净，无多余元素', '无平台违禁元素'];
const VID_CHECK = ['画面主体与实物一致', '卖点字幕无错别字', '时长符合交付要求', '分辨率 1080p 及以上', '无平台违禁元素'];

export const DEFAULT_TEMPLATES = [
  ['电商图片', '商品主图', '主图 5 张（1:1，≥800×800，含白底图）', '1:1 1000×1000', IMG_CHECK],
  ['电商图片', '详情页', '详情页 1 套（宽 750px，按屏切图）', '宽 750px，按屏切图', IMG_CHECK],
  ['电商图片', '促销图', '促销图 3 张（按投放尺寸）', '1:1 1000×1000 / 按投放位', IMG_CHECK],
  ['电商图片', '海报', '海报 1 张（按用途尺寸）', '按用途尺寸', IMG_CHECK],
  ['电商视频', '口播带货', '口播视频 1 条（30–60s，9:16）', '9:16 1080×1920，30–60s', VID_CHECK],
  ['电商视频', '商品展示', '商品展示视频 1 条（15–30s，9:16）', '9:16 1080×1920，15–30s', VID_CHECK],
  ['电商视频', '混剪营销', '混剪视频 1 条（30–60s）', '9:16 1080×1920，30–60s', VID_CHECK],
  ['电商视频', '信息流投流', '投流素材 3 条（15s 内）', '9:16 1080×1920，≤15s', VID_CHECK],
  ['短视频制作', '生活记录', '短视频 1 条（60s 内）', '9:16 1080×1920，≤60s', VID_CHECK],
  ['短视频制作', '知识口播', '知识口播 1 条（60s 内）', '9:16 1080×1920，≤60s', VID_CHECK],
  ['短视频制作', '测评种草', '测评种草 1 条（30–60s）', '9:16 1080×1920，30–60s', VID_CHECK],
  ['短视频制作', '剧情短片', '剧情短片 1 条（60–90s）', '9:16 1080×1920，60–90s', VID_CHECK],
].map(([scene, category, deliverables, spec, checklist]) => ({
  id: 'tpl-' + category,
  scene, category, deliverables, spec,
  price: null, days: null, revisions: null, checklist: checklist.slice(),
}));

export const DEFAULT_PRESETS = [
  ['自媒体', '抖音 / 视频号 / 快手', '竖屏视频、封面', '1080×1920', '9:16'],
  ['自媒体', '小红书', '图文笔记、封面（竖图）', '1080×1440', '3:4'],
  ['自媒体', '小红书', '方图', '1080×1080', '1:1'],
  ['自媒体', 'B 站', '横屏视频', '1920×1080', '16:9'],
  ['自媒体', 'B 站', '视频封面', '1146×717', '16:10'],
  ['自媒体', '微信公众号', '头图封面', '900×383', '2.35:1'],
  ['自媒体', '微信公众号', '正文配图', '宽 1080', '自适应'],
  ['自媒体', '微博', '配图', '1200×900', '4:3'],
  ['自媒体', '微博', '配图', '1080×1080', '1:1'],
  ['自媒体', '知乎', '配图', '1200×675', '16:9'],
  ['商业平台', '淘宝 / 天猫', '主图', '800×800 或 1000×1000', '1:1'],
  ['商业平台', '淘宝 / 天猫', '详情页', '宽 750px，按屏切图', '自适应'],
  ['商业平台', '京东', '主图', '800×800', '1:1'],
  ['商业平台', '京东', '详情页', '宽 750px（部分 790）', '自适应'],
  ['商业平台', '拼多多', '主图 / 轮播', '800×800', '1:1'],
  ['商业平台', '抖店', '主图', '800×800 起', '1:1'],
  ['商业平台', '抖店', '详情页', '宽 750px', '自适应'],
  ['商业平台', '1688', '主图', '800×800 起', '1:1'],
  ['商业平台', '1688', '详情页', '宽 790px', '自适应'],
  ['商业平台', '亚马逊', '主图', '2000×2000（建议）', '1:1'],
].map(([group, platform, usage, size, ratio]) => ({ id: uid('ps'), group, platform, usage, size, ratio }));

export function uid(prefix = 'id') {
  return prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export function nowISO() { return new Date().toISOString(); }

export function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function emptyState() {
  return {
    meta: { version: 1, updatedAt: nowISO() },
    settings: {
      tools: [
        { id: 'comfyui', name: 'ComfyUI', url: 'http://127.0.0.1:3198' },
        { id: 'jimeng', name: '即梦', url: 'https://jimeng.jianying.com' },
        { id: 'kling', name: '可灵', url: 'https://klingai.kuaishou.com' },
      ],
      comfy: { loraStrength: 0.8, steps: 25, defaultWidth: 1024, defaultHeight: 1024, i2iDenoise: 0.75 },
      api: {
        enabled: false, name: '云端 API', method: 'POST', url: '', headers: '',
        bodyTemplate: '{"prompt":"{{prompt}}","negative_prompt":"{{negative}}","width":{{width}},"height":{{height}},"n":{{count}}}',
        resultPath: 'data.images',
      },
      gen: {
        llm: { apiKey: '', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat', temperature: 0.8 },
        defaultVideoModel: 'happywan',
        // 成片与配音（本地免费：Edge 朗读 / Windows 离线语音 + ffmpeg + AI 标识）
        pipeline: {
          mode: 'auto', // auto | frames（分镜图运镜）| shots（逐镜视频模型）| whole（整片视频模型直出）
          voice: 'zh-CN-XiaoxiaoNeural',
          rate: 0,
          ttsEngine: 'auto', // auto | edge | sapi
          subtitle: { enabled: true, scale: 1, position: 'bottom', color: 'white' },
          aiLabel: true,
          aiLabelText: '内容由AI生成',
          bgmPath: '',
          bgmVolume: 0.15,
          voiceVolume: 1,
          ffmpegPath: '',
          resolution: '720p', // 视频模型输出分辨率（按平台支持回退）
          keepNativeAudio: true, // 视频模型原生声音：该镜没填口播时保留
        },
        // 线上视频模型平台（用户自己的 Key，只存本机；按平台计费，不接不产生费用）
        video: {
          happywan: { enabled: false, apiKey: '', baseUrl: 'https://dashscope.aliyuncs.com', model: 'happywan-prime', apiStyle: 'dashscope' },
          magi2: { enabled: false, apiKey: '', baseUrl: 'https://api.sand.ai', model: 'magi-2', apiStyle: 'sandai' },
          seedance26: { enabled: false, apiKey: '', baseUrl: 'https://ark.cn-beijing.volces.com', model: 'doubao-seedance-2-6-261215', apiStyle: 'ark' },
          jimeng: { enabled: false, apiKey: '', baseUrl: 'https://ark.cn-beijing.volces.com', model: 'doubao-seedance-2-6-261215', apiStyle: 'ark' },
          muse: { enabled: false, apiKey: '', baseUrl: '', model: 'muse', apiStyle: 'ark' },
        },
      },
    },
    templates: DEFAULT_TEMPLATES.map(t => JSON.parse(JSON.stringify(t))),
    sizePresets: DEFAULT_PRESETS.map(p => ({ ...p })),
    orders: [],
    tasks: [],
    freeStoryboards: [],
    assets: [],
    works: [],
    capability: { accepting: false, weeklyCapacity: 3, bio: '', selected: {}, formats: [] },
    inbox: { processed: {} },
  };
}

/** 合并默认值，兼容旧数据 */
export function normalizeState(s) {
  const base = emptyState();
  if (!s || typeof s !== 'object') return base;
  const out = Object.assign({}, base, s);
  out.settings = Object.assign({}, base.settings, s.settings || {});
  out.settings.comfy = Object.assign({}, base.settings.comfy, (s.settings || {}).comfy || {});
  delete out.settings.comfy.strength; // 旧版字段（默认 0 = 没用 LoRA）已废弃，统一走 loraStrength（默认 0.8 观澜）
  out.settings.api = Object.assign({}, base.settings.api, (s.settings || {}).api || {});
  out.settings.gen = Object.assign({}, base.settings.gen, (s.settings || {}).gen || {});
  out.settings.gen.llm = Object.assign({}, base.settings.gen.llm, ((s.settings || {}).gen || {}).llm || {});
  const sgen = (s.settings || {}).gen || {};
  out.settings.gen.pipeline = Object.assign({}, base.settings.gen.pipeline, sgen.pipeline || {});
  out.settings.gen.pipeline.subtitle = Object.assign({}, base.settings.gen.pipeline.subtitle, (sgen.pipeline || {}).subtitle || {});
  out.settings.gen.video = Object.assign({}, base.settings.gen.video);
  for (const pid of Object.keys(base.settings.gen.video)) {
    out.settings.gen.video[pid] = Object.assign({}, base.settings.gen.video[pid], (sgen.video || {})[pid] || {});
  }
  out.settings.tools = Array.isArray((s.settings || {}).tools) ? s.settings.tools : base.settings.tools;
  out.templates = Array.isArray(s.templates) && s.templates.length ? s.templates : base.templates;
  out.sizePresets = Array.isArray(s.sizePresets) && s.sizePresets.length ? s.sizePresets : base.sizePresets;
  out.orders = Array.isArray(s.orders) ? s.orders : [];
  out.tasks = Array.isArray(s.tasks) ? s.tasks : [];
  out.freeStoryboards = (Array.isArray(s.freeStoryboards) ? s.freeStoryboards : [])
    .filter(x => x && typeof x === 'object')
    .map(x => x.id ? x : Object.assign({}, x, { id: uid('sb') }));
  out.assets = Array.isArray(s.assets) ? s.assets : [];
  out.works = Array.isArray(s.works) ? s.works : [];
  out.capability = Object.assign({}, base.capability, s.capability || {});
  out.inbox = Object.assign({}, base.inbox, s.inbox || {});
  out.inbox.processed = out.inbox.processed || {};
  return out;
}

/** 生成订单编号 WM-YYMMDD-NNN */
export function nextOrderNo(orders) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const ymd = String(d.getFullYear()).slice(2) + p(d.getMonth() + 1) + p(d.getDate());
  const prefix = 'WM-' + ymd + '-';
  let max = 0;
  for (const o of orders) {
    if (o.no && o.no.startsWith(prefix)) {
      const n = parseInt(o.no.slice(prefix.length), 10);
      if (!isNaN(n) && n > max) max = n;
    }
  }
  return prefix + String(max + 1).padStart(3, '0');
}

export function safeName(name) {
  return String(name || '').replace(/[\\/:*?"<>|]/g, '_').trim() || '未命名';
}

export function templateOf(state, scene, category) {
  return state.templates.find(t => t.scene === scene && t.category === category) || null;
}

/** 按文档 4.5 生成提示词 */
export function buildPrompt(task, order, state) {
  const tpl = templateOf(state, order.scene, order.category);
  const spec = tpl && tpl.spec ? tpl.spec : '按平台实际规格（见模板与报价 → 尺寸预设）';
  return [
    `任务：${task.name}`,
    `业务场景 / 品类：${order.scene} / ${order.category}`,
    `需求描述：${(order.brief || '（复制客户原话）').trim()}`,
    `交付要求：${tpl ? tpl.deliverables : task.name}`,
    `输出规格：${spec}`,
    `风格参考：${order.refNote || '（按素材库中的参考图或风格描述）'}`,
    `负面提示：水印、文字变形、多余手指、低清晰度`,
  ].join('\n');
}

/** 履约单文本（文档 4.5） */
export function buildContract(order, tasks, state) {
  const tpl = templateOf(state, order.scene, order.category);
  const deliverables = tasks.length ? tasks.map(t => t.name).join('；') : (tpl ? tpl.deliverables : '');
  const hasPrice = order.price !== null && order.price !== undefined && order.price !== '' && !isNaN(Number(order.price));
  const price = hasPrice ? Number(order.price) : null;
  const hasDep = order.deposit !== null && order.deposit !== undefined && order.deposit !== '' && !isNaN(Number(order.deposit));
  const deposit = hasDep ? Number(order.deposit) : (price !== null ? Math.round(price * 0.3) : null);
  const priceText = price === null ? '【待填】' : `¥${price}（定金 ¥${deposit ?? '-'}，尾款 ¥${price - (deposit ?? 0)}）`;
  const rev = (order.revisions ?? (tpl && tpl.revisions) ?? '') !== '' && order.revisions !== null ? order.revisions : ((tpl && tpl.revisions) ?? null);
  const days = (order.days ?? (tpl && tpl.days) ?? '') || (tpl && tpl.days) || null;
  const check = (tasks[0] && tasks[0].checklist) || (tpl && tpl.checklist) || [];
  return [
    `【履约单】${order.no}`,
    `需求方：${order.client || ''}`,
    `业务场景 / 品类：${order.scene} / ${order.category}`,
    `交付物：${deliverables}`,
    `报价：${priceText}`,
    `工期：${days === null || days === undefined || days === '' ? '【待定】' : days} 天（${order.deadline || '待定'} 前交付）`,
    `修改次数：${rev === null || rev === undefined || rev === '' ? '【待定】' : rev + ' 次'}`,
    `验收标准：${check.map(c => c.text).join('；')}`,
  ].join('\n');
}

/** 从交付物文本拆任务名 */
export function splitTasksFromDeliverables(text, fallbackName) {
  const lines = String(text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!lines.length) return [fallbackName || '交付物'];
  const names = lines.map(line => {
    let name = line.split(/[（(]/)[0].trim();
    name = name.replace(/\s*[x×*]?\s*\d+\s*[张条套张份个]?\s*$/, '').trim();
    return safeName(name || fallbackName || '交付物');
  });
  return names.filter((n, i) => names.indexOf(n) === i);
}

export function copyText(text, toast) {
  const done = () => toast && toast('已复制');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
  } else fallbackCopy(text, done);
}

function fallbackCopy(text, cb) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); cb && cb(); } catch (e) {}
  document.body.removeChild(ta);
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function fmtSize(n) {
  if (!n && n !== 0) return '-';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

export function monthKey(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
