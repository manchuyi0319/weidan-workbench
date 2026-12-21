// prompt-guides.js —— 视频模型「官方提示词规范」与分镜→提示词编译器
// 依据（2026-12-20 核对官方文档）：
//   HappyWan：https://alidocs.dingtalk.com/i/nodes/gvNG4YZ7Jnxop15OCoMx7Ye7W2LD0oRE
//            （官方镜像：docs.modelstudio.console.alibabacloud.com/tc/model-studio/happywan-video-generation-prompt-guide）
//   MAGI-2  ：https://sandai.cn/resource/magi-2-prompt-guide/
//   Muse / Seedance 2.6：暂未录入官方提示词文档，走「通用分镜规范」，拿到文档后只改本文件。
//
// 用法：
//   VIDEO_MODELS                 模型元信息（选择器 / 设置页）
//   guideOf(id)                  该模型的规范对象（参数上限、结构、要点、示例、文档链接）
//   compileShot(id, sb, shot, i) 把单镜编译成该模型的提示词（逐镜生成用，时间从 0 开始）
//   compileStoryboard(id, sb)    把整条分镜编译成全片提示词（带累计时间码；传 sb.shots 子集可编分段）
//   modelDuration(id)            该模型单次生成时长上下限（整片超过上限按它自动分段）
//   lintPrompt(id, text)         字数上限 / 必备排除项检查，返回提示数组
// 参考素材：sb.refs（分镜级产品参考图，全片一致性的唯一锚点，按顺序对应 @图1…）；旧数据逐镜 shot.ref 仍兼容。
// 口播句（shot.voice）不进视频提示词：视频模型只负责画面 + 环境声，口播由后期 TTS 叠加、字幕后期烧录。

export const EXCLUSIONS = '无对白、无旁白、不要字幕、不要BGM、不要水印';

export const VIDEO_MODELS = [
  {
    id: 'happywan', name: 'HappyWan', vendor: '阿里 Wan 团队', official: true,
    docUrl: 'https://alidocs.dingtalk.com/i/nodes/gvNG4YZ7Jnxop15OCoMx7Ye7W2LD0oRE',
    brief: '2–45 秒直出 · 最多 70 路参考素材 · 原生声音',
  },
  {
    id: 'magi2', name: 'MAGI-2', vendor: 'Sand AI', official: true,
    docUrl: 'https://sandai.cn/resource/magi-2-prompt-guide/',
    brief: '4–30 秒 · 1080p 25fps · 结构化时间码分镜',
  },
  {
    id: 'muse', name: 'Muse', vendor: '', official: false,
    docUrl: '',
    brief: '通用分镜规范（官方提示词文档待录入）',
  },
  {
    id: 'seedance26', name: 'Seedance 2.6', vendor: '字节跳动', official: false,
    docUrl: '',
    brief: '通用分镜规范（官方提示词文档待录入）',
  },
];

const GUIDE = {
  happywan: {
    name: 'HappyWan',
    official: true,
    docUrl: VIDEO_MODELS[0].docUrl,
    minDur: 2,
    maxDur: 45,
    limits: {
      chars: 25000,
      duration: '2–45 秒（整秒）',
      aspect: '16:9、21:9、9:16、4:3、3:4、1:1',
      resolution: '480p / 720p / 1080p',
      refs: '最多 70 个：50 张图片 + 10 段视频 + 10 段音频（视频、音频各自合计 ≤45 秒）',
      audio: '画面与声音同步生成；可在提示词里写台词、音效、环境声、配乐',
    },
    // 官方进阶公式：提示词 = 概要 + 参考素材绑定 + 整体设定 + 分镜设计
    structure: [
      ['【概要】', '一句话写清影片类型、核心事件和整体调性。'],
      ['【参考素材】', '按上传顺序引用 @图1 / @视频1 / @音频1，写明每份素材「参考什么、不参考什么、用在哪一镜」。'],
      ['【整体设定】', '场景 + 主体 + 美学 + 全局控制（光线色彩材质、镜头要求、全片排除项、跨镜一致性）。'],
      ['【分镜】', '镜头编号写法「镜头 1（0:00–0:04）」或时间戳写法「0–4 秒」，精确到 0.1 秒；每镜写画面（主体+动作）+ 镜头（景别/机位/运镜）+ 声音（音效/环境声/台词）。'],
      ['【排除项】', '用否定句写清不要什么，如「不要字幕」「不要BGM」「无台词」「不要水印」。'],
    ],
    rules: [
      '提示词不超过 25,000 个字符（每个汉字、字母、符号都算 1 个）。',
      '参考素材按上传顺序编号：第 1 张图写 @图1，第 1 段视频写 @视频1，第 1 段音频写 @音频1。',
      '写清素材职责：只参考外观不沿用背景、只参考运镜不参考人物、只参考音色不用原台词……',
      '分镜连续区间首尾衔接（00:00.0–00:03.1），每段时长要装得下动作和台词。',
      '台词写原句并用引号标出，注明说话人：「送给你呀。」；语速留余量（中文口播约每秒 4–5 字，净发声区间每秒不超过 10 字）。',
      '没有负面提示词栏：不要的东西（字幕、BGM、水印、对白、慢镜头）必须写进提示词里。',
      'HappyWan 默认会生成声音；只要画面就写「无对白、不要字幕、不要BGM」，并写清要保留的环境声。',
      '单镜短生成（几秒）别塞太多事件：内容过少会留发挥空间，内容过多会压缩动作、加快语速或漏台词。',
    ],
    example:
      '【概要】\n10 秒、9:16 竖屏的写实电商短视频，一只银灰色便携咖啡杯在晨光厨房里被拿起、开盖、倒入热咖啡。\n\n【参考素材】\n@图1：银灰咖啡杯，保持杯身颜色、磨砂质感和杯盖结构；不沿用原图背景。\n\n【整体设定】\n场景：清晨的木质厨房台面，窗外侧逆光。\n美学：自然写实，暖调动色、浅景深、细腻水汽。\n全局控制：全片主体外观一致；无人物入画、无对白、不要字幕、不要BGM、不要水印。\n\n【分镜】\n镜头 1（0:00–0:04）\n画面：咖啡杯静置于台面，晨光扫过金属杯身。镜头：中近景，缓慢推近。声音：细微的晨间环境声。\n镜头 2（0:04–0:10）\n画面：一只手入画，旋开杯盖并注入热咖啡，杯口升起轻汽。镜头：近景，固定机位。声音：开盖的咔哒声与倒水声。',
  },

  magi2: {
    name: 'MAGI-2',
    official: true,
    docUrl: VIDEO_MODELS[1].docUrl,
    minDur: 4,
    maxDur: 30,
    limits: {
      chars: 20000,
      duration: '4–30 秒',
      aspect: '21:9、16:9、4:3、1:1、3:4、9:16',
      resolution: '1080p，25 FPS，MP4（H.264）；声音默认开启，提示词增强默认开启',
      refs: '普通参考：图片 ≤10 张、视频 ≤5 段、音频 ≤5 段（合计 ≤20 个；视频、音频各自 ≤30 秒）；图片单张 <30MB',
      audio: '画面与声音同步生成；台词、对白、音效、文字都写在分镜时间码里',
    },
    // 官方文档：参考素材 → 概括故事 → 按时间安排镜头 → 补充全片画面与声音要求
    structure: [
      ['参考素材', '@图1：说明用途（保持脸/发型/服装，不沿用站姿、背景）；多份素材逐个写明取用与忽略的部分。'],
      ['概括故事', '一两句话写清主体、环境、事件：从什么状态开始、发生什么变化、以什么状态结束；带上时长、画幅、风格、情绪。'],
      ['按时间安排镜头', '每段标起止秒数：「镜头 1｜0–3 秒｜准备付款」，写清谁做了什么、道具归属、切镜时点（第 3 秒硬切低机位中景）。'],
      ['全片要求', '集中写全片共用的画风、光线、色彩、材质、表演尺度、一致性与声音；排除项也写在这里。'],
    ],
    rules: [
      '提示词最多 20,000 个字符；时长 4–30 秒，画幅从 21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16 里选。',
      '把抽象情绪写成能拍出来的动作与细节（停手、视线、呼气、小幅表情），不要只写「她很无奈」。',
      '切镜写清时点与景别：「第 3 秒硬切低机位中景」；镜头之间交代首帧状态、动作衔接点和落幅。',
      '动作要写实际位移：步幅、重心、速度、接触与发力；避免站桩摆拍或原地摆腿。',
      '用具体地标固定空间与路线，说明角色自身左右 / 画面方向 / 实际移动方向，避免左右混淆。',
      '需要出现在画面上的文字用引号标出原文，并说明位置与停留时间。',
      '声音写声源、发生时点和延续范围；不要的东西直接写「无背景音乐、无对白、无旁白、无字幕或水印」。',
      '升格 / 快放要写清作用对象、起止时间与恢复点，不要全片统一变速。',
      '复杂动作先简化为可执行的关键步骤（起始、接触、落地、结果），别堆叠互相冲突的要求。',
    ],
    example:
      '生成一段 8 秒、9:16 的写实电商短视频，清晨厨房里一只银灰色便携咖啡杯被拿起、开盖、注入热咖啡。\n\n镜头 1｜0–3 秒｜晨光静物\n咖啡杯静置于木质台面，侧逆光沿磨砂杯身滑过，杯口一点蒸汽缓缓上升。中近景，镜头缓慢推近，固定构图。\n\n镜头 2｜3–8 秒｜开盖注入\n第 3 秒硬切近景。一只手从画面右侧入画，稳住杯身，拇指掀开杯盖，细水流注入杯中，水汽升腾。镜头保持固定，杯身颜色与磨砂质感前后一致。\n\n全片要求：自然写实，暖调晨光，浅景深；杯身颜色、杯盖结构全程一致；保留轻微环境声、开盖咔哒声与倒水声；无人物面部入画、无对白、无旁白、无字幕、无背景音乐、无水印。',
  },

  muse: {
    name: 'Muse',
    official: false,
    docUrl: '',
    minDur: 4,
    maxDur: 15,
    limits: {
      chars: 4000,
      duration: '以平台可选时长为准（通常 4–15 秒）',
      aspect: '9:16、16:9、1:1',
      resolution: '以平台可选规格为准',
      refs: '首帧 / 参考图（以平台实际能力为准）',
      audio: '以平台实际能力为准；提示词按「画面不依赖模型出声」写',
    },
    structure: [
      ['【镜头｜起止】', '主体 + 环境 + 动作（按发生顺序写，一镜一个主要动作）。'],
      ['镜头控制', '景别 + 机位 + 一个明确运镜（推近 / 横移 / 环绕 / 固定）。'],
      ['画面风格', '光线、色彩、材质、氛围；需要参考图时写明 @图1 参考什么。'],
      ['声音与排除', '环境声 / 音效；无对白、无字幕、无 BGM、无水印。'],
    ],
    rules: [
      '官方提示词文档尚未录入，当前使用通用分镜结构；拿到官方文档后只替换本段配置。',
      '一个镜头只写一个主要动作和一个运镜，不要把多个场景塞进几秒里。',
      '主体外观、颜色、材质写具体，避免「高级感」这类空形容词。',
      '要出现在画面上的文字用引号写出原文。',
      '按平台实际接口要求控制时长与画幅（见设置页）。',
    ],
    example:
      '【镜头 1｜0–4 秒】\n浅灰背景前，一只银灰色便携咖啡杯静置在浅木台面上，晨光从左侧洒落，杯身金属磨砂质感清晰；镜头缓慢推近。自然写实，暖调，浅景深；轻微环境声；无对白、无字幕、无BGM、无水印。',
  },

  seedance26: {
    name: 'Seedance 2.6',
    official: false,
    docUrl: '',
    minDur: 4,
    maxDur: 15,
    limits: {
      chars: 4000,
      duration: '以平台可选时长为准（通常 4–15 秒）',
      aspect: '9:16、16:9、1:1、4:3、3:4、21:9（以平台为准）',
      resolution: '以平台可选规格为准',
      refs: '首帧 / 尾帧 / 参考图（以平台实际能力为准）',
      audio: '以平台实际能力为准；提示词按「画面不依赖模型出声」写',
    },
    structure: [
      ['【镜头｜起止】', '主体 + 环境 + 动作（按发生顺序写，一镜一个主要动作）。'],
      ['镜头控制', '景别 + 机位 + 一个明确运镜。'],
      ['画面风格', '光线、色彩、材质、氛围；参考图写明 @图1 参考什么、忽略什么。'],
      ['声音与排除', '环境声 / 音效；无对白、无字幕、无 BGM、无水印。'],
    ],
    rules: [
      '官方提示词文档尚未录入，当前使用通用分镜结构；拿到官方文档后只替换本段配置。',
      '一个镜头只写一个主要动作和一个运镜。',
      '画面描述具体到可见：主体、环境、动作、光线、材质。',
      '要出现在画面上的文字用引号写出原文。',
      '按平台实际接口要求控制时长、画幅与分辨率（见设置页）。',
    ],
    example:
      '【镜头 1｜0–4 秒】\n浅灰背景前，一只银灰色便携咖啡杯静置在浅木台面上，晨光从左侧洒落，杯身金属磨砂质感清晰；镜头缓慢推近。自然写实，暖调，浅景深；轻微环境声；无对白、无字幕、无BGM、无水印。',
  },
};

export function guideOf(modelId) {
  return GUIDE[modelId] || GUIDE.happywan;
}

export function modelInfo(modelId) {
  return VIDEO_MODELS.find(m => m.id === modelId) || VIDEO_MODELS[0];
}

/** 秒 → 分:秒（HappyWan 时间码：0:04 / 0:04.5） */
function clock(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60 + 1e-9);
  const r = Math.round((s - m * 60) * 10) / 10;
  const rs = Number.isInteger(r) ? String(r).padStart(2, '0') : r.toFixed(1).padStart(4, '0');
  return `${m}:${rs}`;
}

function clean(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
}

function shotDur(shot) {
  return Math.max(1, Math.round(Number(shot && shot.dur) || 4));
}

/** 该镜是否要用到参考图 */
function hasRef(shot) {
  return !!(shot && shot.ref && (shot.ref.path || shot.ref.thumb));
}

/** 参考素材说明（官方 @图1 写法；不带句末标点，由调用处统一加） */
function refDesc(shot) {
  const s = clean(shot && shot.refNote);
  return (s || '参考图中的产品/主体外观，保持外形、颜色与材质一致；不沿用原图背景与构图').replace(/[。.]+$/, '');
}

/** 分镜级产品参考图（sb.refs）：全片一致性的唯一锚点，按上传顺序对应 @图1… */
function sbRefs(sb) {
  return ((sb && Array.isArray(sb.refs)) ? sb.refs : []).filter(r => r && (r.path || r.thumb || r.name));
}

function sbRefNote(sb, r) {
  const s = clean(r && r.note) || clean(sb && sb.refNote) || '产品参考图：保持产品外形、颜色、材质与结构一致；不沿用原图背景与构图';
  return s.replace(/[。.]+$/, '');
}

/**
 * 一条分镜可用的参考素材列表（按 @图1… 编号顺序）。
 * 有产品参考图（sb.refs）时全片统一用它；没有时才退回旧的逐镜 shot.ref。
 * @returns {Array<{note:string, shotIdx?:number}>}
 */
function refsFor(sb, shots) {
  const out = [];
  const list = sbRefs(sb);
  if (list.length) {
    for (const r of list) out.push({ note: sbRefNote(sb, r) });
    return out;
  }
  (shots || []).forEach((s, i) => { if (hasRef(s)) out.push({ note: refDesc(s), shotIdx: i }); });
  return out;
}

function styleOf(sb) {
  return clean(sb && sb.style) || '自然写实';
}

function exclusionsOf(sb) {
  return clean(sb && sb.exclusions) || EXCLUSIONS;
}

function themeOf(sb) {
  return clean(sb && sb.theme) || '商品短视频';
}

/** 单镜画面句：画面 + 镜头控制 */
function shotScene(shot) {
  const visual = clean(shot && shot.visual) || '产品主体置于干净背景中，光线柔和。';
  const camera = clean(shot && shot.camera);
  return camera ? `${visual}。镜头：${camera}。` : `${visual}。`;
}

function soundPhrase(shot) {
  const s = clean(shot && shot.sound);
  return s ? `保留${s}` : '保留轻微环境声';
}

/* ------------------------------ HappyWan ------------------------------ */

function happywanShot(sb, shot, idx, start) {
  const dur = shotDur(shot);
  const rf = refsFor(sb, [shot]);
  const ref = rf.length ? `\n【参考素材】\n${rf.map((r, i) => `@图${i + 1}：${r.note}。`).join('\n')}\n` : '\n';
  return (
    `【概要】\n约 ${dur} 秒、${clean(sb.aspect) || '9:16'} 画幅的${styleOf(sb)}短视频，${themeOf(sb)}。本镜：${clean(shot.subtitle) || clean(shot.visual).slice(0, 18) || '镜头 ' + (idx + 1)}。\n` +
    ref +
    `【整体设定】\n美学：${styleOf(sb)}；全片主体外观、色调与光线一致。\n全局控制：${exclusionsOf(sb)}。\n\n` +
    `【分镜】\n镜头 1（${clock(0)}–${clock(dur)}）\n画面：${shotScene(shot)}\n声音：${soundPhrase(shot)}，无对白。`
  );
}

function happywanStoryboard(sb) {
  const shots = sb.shots || [];
  let t = 0;
  const rf = refsFor(sb, shots);
  const refs = rf.map((r, i) => `@图${i + 1}：${r.note}${r.shotIdx !== undefined ? '（用于镜头 ' + (r.shotIdx + 1) + '）' : '（全片所有镜头参考）'}`);
  const body = shots.map((s, i) => {
    const dur = shotDur(s);
    const a = t, b = t + dur; t = b;
    const sub = clean(s.subtitle);
    return `镜头 ${i + 1}（${clock(a)}–${clock(b)}）${sub ? '｜' + sub : ''}\n画面：${shotScene(s)}\n声音：${soundPhrase(s)}，无对白。`;
  }).join('\n');
  return (
    `【概要】\n${t} 秒、${clean(sb.aspect) || '9:16'} 画幅的${styleOf(sb)}短视频，${themeOf(sb)}${clean(sb.selling) ? '；核心卖点：' + clean(sb.selling) : ''}。\n\n` +
    (refs.length ? `【参考素材】\n${refs.join('\n')}\n\n` : '') +
    `【整体设定】\n美学：${styleOf(sb)}；全片主体外观、色调与光线一致；跨镜头保持道具归位与动作衔接。\n全局控制：${exclusionsOf(sb)}。\n\n` +
    `【分镜】\n${body}`
  );
}

/* ------------------------------- MAGI-2 ------------------------------- */

function magi2Header(sb, total, single) {
  const lines = [];
  const shots = sb.shots || [];
  if (!single) {
    const rf = refsFor(sb, shots);
    const refs = rf.map((r, i) => `@图${i + 1}：${r.note}${r.shotIdx !== undefined ? '（镜头 ' + (r.shotIdx + 1) + ' 参考）' : '（全片所有镜头参考）'}`);
    if (refs.length) lines.push(`参考素材：\n${refs.join('\n')}\n`);
    lines.push(`生成一段 ${total} 秒、${clean(sb.aspect) || '9:16'} 的${styleOf(sb)}短视频，共 ${shots.length} 个镜头。${themeOf(sb)}${clean(sb.selling) ? '；核心卖点：' + clean(sb.selling) : ''}。`);
  } else {
    const s = shots[0] || {};
    const rf = refsFor(sb, [s]);
    if (rf.length) lines.push(`${rf.map((r, i) => `@图${i + 1}：${r.note}`).join('\n')}。\n`);
    lines.push(`生成一段 ${total} 秒、${clean(sb.aspect) || '9:16'} 的${styleOf(sb)}短视频。${themeOf(sb)}：${clean(s.visual) || '产品展示'}。`);
  }
  return lines.join('\n');
}

function magi2Req(sb) {
  return `全片要求：${styleOf(sb)}；主体外观、颜色与材质全片一致；${soundPhrase({})}与动作音效；${exclusionsOf(sb)}。`;
}

function magi2Shot(sb, shot) {
  const dur = shotDur(shot);
  const sub = clean(shot.subtitle);
  const line =
    `镜头 1｜0–${dur} 秒${sub ? '｜' + sub : ''}：${shotScene(shot)}`;
  const single = Object.assign({}, sb, { shots: [shot] });
  return `${magi2Header(single, dur, true)}\n${line}\n${soundLineForMagi(sb, shot)}\n\n${magi2Req(sb)}`;
}

function soundLineForMagi(sb, shot) {
  return `声音：${soundPhrase(shot)}，无对白。`;
}

function magi2Storyboard(sb) {
  const shots = sb.shots || [];
  let t = 0;
  const lines = shots.map((s, i) => {
    const dur = shotDur(s); const a = t, b = t + dur; t = b;
    const sub = clean(s.subtitle);
    return `镜头 ${i + 1}｜${a}–${b} 秒${sub ? '｜' + sub : ''}：${shotScene(s)} 声音：${soundPhrase(s)}，无对白。`;
  });
  return `${magi2Header(sb, t, false)}\n\n${lines.join('\n')}\n\n${magi2Req(sb)}`;
}

/* --------------------------- Muse / Seedance --------------------------- */

function genericShot(sb, shot) {
  const dur = shotDur(shot);
  const rf = refsFor(sb, [shot]);
  const ref = rf.length ? rf.map((r, i) => `@图${i + 1}：${r.note}。`).join('') : '';
  return `【镜头 1｜0–${dur} 秒】\n${ref}${shotScene(shot)}${styleOf(sb)}，${clean(sb.aspect) || '9:16'} 画幅。声音：${soundPhrase(shot)}。${exclusionsOf(sb)}。`;
}

function genericStoryboard(sb) {
  const shots = sb.shots || [];
  let t = 0;
  const rf = refsFor(sb, shots);
  const refs = rf.map((r, i) => `@图${i + 1}：${r.note}${r.shotIdx !== undefined ? '（镜头 ' + (r.shotIdx + 1) + '）' : '（全片所有镜头）'}`);
  const lines = shots.map((s, i) => {
    const dur = shotDur(s); const a = t, b = t + dur; t = b;
    return `【镜头 ${i + 1}｜${a}–${b} 秒】${shotScene(s)}声音：${soundPhrase(s)}。`;
  });
  return (
    `【概要】${t} 秒、${clean(sb.aspect) || '9:16'} 画幅的${styleOf(sb)}短视频，${themeOf(sb)}${clean(sb.selling) ? '；核心卖点：' + clean(sb.selling) : ''}。\n` +
    (refs.length ? `【参考素材】${refs.join('；')}。\n` : '') +
    `${lines.join('\n')}\n【全片要求】${styleOf(sb)}；主体外观一致；${exclusionsOf(sb)}。`
  );
}

/* ------------------------------- 对外接口 ------------------------------- */

/**
 * 单镜提示词（逐镜生成视频用）：时间从 0 开始，只含这一镜。
 * @returns {string}
 */
export function compileShot(modelId, sb, shot, idx = 0) {
  const single = Object.assign({}, sb, { shots: [shot] });
  switch (modelId) {
    case 'happywan': return happywanShot(sb, shot, idx, 0);
    case 'magi2': return magi2Shot(sb, shot);
    default: return genericShot(sb, shot);
  }
}

/** 模型单次生成时长上下限（秒）：整片超上限时按它自动分段 */
export function modelDuration(modelId) {
  const g = guideOf(modelId);
  return { min: Number(g.minDur) || 4, max: Number(g.maxDur) || 15 };
}

/** 全片提示词（一条提示词出多镜头成片用）：带累计时间码 */
export function compileStoryboard(modelId, sb) {
  const shots = (sb && sb.shots) || [];
  if (!shots.length) return '';
  switch (modelId) {
    case 'happywan': return happywanStoryboard(sb);
    case 'magi2': return magi2Storyboard(sb);
    default: return genericStoryboard(sb);
  }
}

/** 检查提示词与官方限制的差距，返回提示数组（空数组 = 没问题） */
export function lintPrompt(modelId, text) {
  const g = guideOf(modelId);
  const out = [];
  const t = String(text || '');
  const chars = Array.from(t).length;
  if (!t.trim()) return ['提示词还是空的：先写分镜，再点「按官方格式生成」。'];
  if (chars > g.limits.chars) out.push(`字数 ${chars} 超过官方上限 ${g.limits.chars}，可能被截断或报错。`);
  if (!/(不要字幕|无字幕)/.test(t)) out.push('没写「不要字幕 / 无字幕」：模型可能自作主张加字幕。');
  if (!/(不要\s?BGM|无\s?BGM|不要配乐|无配乐)/i.test(t)) out.push('没写「不要BGM / 无配乐」：模型可能自加配乐。');
  if (!/水印/.test(t)) out.push('没写「不要水印」：参考图带水印时可能被保留。');
  if (!/(@图|@视频|@音频)/.test(t)) {
    // 没有引用参考素材时不提示
  } else if (!/(参考|保持|沿用)/.test(t)) {
    out.push('用了 @图1 等素材引用，但没写清参考什么/不参考什么。');
  }
  return out;
}

/** DeepSeek 优化提示词时注入的「官方规范」文本 */
export function guideTextForLLM(modelId) {
  const g = guideOf(modelId);
  const lines = [];
  lines.push(`模型：${g.name}`);
  lines.push(`字数上限：${g.limits.chars}；时长：${g.limits.duration}；画幅：${g.limits.aspect}；参考素材：${g.limits.refs}`);
  lines.push('官方结构：');
  g.structure.forEach(([k, v]) => lines.push(`- ${k} ${v}`));
  lines.push('写作要点：');
  g.rules.forEach((r, i) => lines.push(`${i + 1}. ${r}`));
  return lines.join('\n');
}
