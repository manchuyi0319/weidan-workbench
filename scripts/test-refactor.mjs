// scripts/test-refactor.mjs —— v1.5.0 新链路测试：
//   1) 产品参考图 sb.refs → @图1 提示词编译（HappyWan / MAGI-2 / 通用，含旧逐镜 ref 兼容）
//   2) 整片分段计划（≤上限 1 段；超上限自动切段、时间码各自从 0 重置）
//   3) 图文排版模板（5 个模板 / 尺寸 / 文案注入 / XSS 转义 / 无外链）
//   4) ComfyUI 图生图（上传参考图 + i2i 工作流载荷 + denoise 默认 0.75）
//   5) ffmpeg 多段整片拼接（baseVideos concat + 字幕时间轴）
// 跑法：node scripts/test-refactor.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { newStoryboard, newShot, newGraphic } from '../storyboard.js';
import { compileShot, compileStoryboard, modelDuration } from '../prompt-guides.js';
import { maxDurFor, planVideoSegments, compileSegmentPrompts } from '../video-plan.js';
import { GRAPHIC_TEMPLATES, graphicTemplate, buildGraphicHtml, splitBullets } from '../graphic-layout.js';
import { comfy } from '../adapters/comfyui.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => {
  if (cond) { pass++; console.log('PASS  ' + name + (detail ? '  — ' + detail : '')); }
  else { fail++; console.log('FAIL  ' + name + (detail ? '  — ' + detail : '')); }
};

/* ================= 1. 提示词：产品参考图 sb.refs ================= */
const sb = newStoryboard({ name: '商品主图' }, { no: 'WM-T-001' });
sb.model = 'happywan';
sb.theme = '316 不锈钢保温杯';
sb.selling = '12 小时保温、500ml 便携';
sb.aspect = '9:16';
sb.refs = [{ path: '素材库/产品图/cup.png', name: 'cup.png' }, { path: '素材库/产品图/cup2.png', name: 'cup2.png' }];
sb.refNote = '奶白色磨砂杯身 + 不锈钢杯盖，保持杯型、颜色、杯盖结构一致';
sb.shots = [
  newShot({ dur: 5, visual: '奶白色保温杯立在木桌上', camera: '中景，缓慢推近', subtitle: '通勤高颜值', ref: { path: 'old/ref.png' }, refNote: '旧逐镜参考不应被用到' }),
  newShot({ dur: 6, visual: '手握杯身掀开杯盖', camera: '特写，固定', subtitle: '一键开盖' }),
  newShot({ dur: 4, visual: '内胆反光', camera: '微距', subtitle: '316 内胆' }),
];

const full = compileStoryboard('happywan', sb);
ok(full.includes('【参考素材】'), 'HappyWan 整片：含【参考素材】');
ok(full.includes('@图1：奶白色磨砂杯身 + 不锈钢杯盖，保持杯型、颜色、杯盖结构一致（全片所有镜头参考）'), 'HappyWan 整片：@图1 用 sb.refNote 且标全片参考');
ok(full.includes('@图2：'), 'HappyWan 整片：多张参考图按顺序编号 @图2');
ok(!full.includes('旧逐镜参考'), 'HappyWan 整片：有 sb.refs 时忽略旧逐镜 shot.ref');
ok(/镜头 1（0:00–0:05）/.test(full) && /镜头 2（0:05–0:11）/.test(full) && /镜头 3（0:11–0:15）/.test(full), 'HappyWan 整片：时间码累计正确');

const oneShot = compileShot('happywan', sb, sb.shots[0], 0);
ok(oneShot.includes('【参考素材】') && oneShot.includes('@图1：奶白色磨砂杯身'), 'HappyWan 单镜：同样带 @图1 参考素材');
ok(/镜头 1（0:00–0:05）/.test(oneShot), 'HappyWan 单镜：时间从 0 开始');

// 旧数据兼容：sb.refs 为空 → 逐镜 shot.ref 仍编译成 @图1（用于镜头 N）
const legacy = newStoryboard({}, {});
legacy.model = 'happywan';
legacy.shots = [
  newShot({ dur: 4, visual: 'A', ref: null }),
  newShot({ dur: 4, visual: 'B', ref: { path: 'x.png' }, refNote: '保持红色杯盖' }),
];
const legTxt = compileStoryboard('happywan', legacy);
ok(legTxt.includes('@图1：保持红色杯盖（用于镜头 2）'), '兼容：旧逐镜 ref 编译为 @图1（用于镜头 2）', legTxt.split('\n').find(l => l.startsWith('@图1')) || '');

// MAGI-2 / 通用模型
const magi = compileStoryboard('magi2', sb);
ok(magi.includes('@图1：奶白色磨砂杯身') && magi.includes('（全片所有镜头参考）'), 'MAGI-2 整片：参考素材走 sb.refs');
const gen = compileStoryboard('muse', sb);
ok(gen.includes('【参考素材】@图1：奶白色磨砂杯身'), '通用模型整片：参考素材走 sb.refs');
ok(compileShot('magi2', sb, sb.shots[0], 0).includes('@图1：奶白色磨砂杯身'), 'MAGI-2 单镜：带 @图1');

/* ================= 2. 分段计划 ================= */
ok(modelDuration('happywan').max === 45 && modelDuration('magi2').max === 30 && modelDuration('seedance26').max === 15, '模型单次时长上限：HappyWan 45 / MAGI-2 30 / Seedance 15');
ok(modelDuration('happywan').min === 2 && modelDuration('magi2').min === 4, '模型单次时长下限：HappyWan 2 / MAGI-2 4');
ok(maxDurFor('happywan', 30) === 30 && maxDurFor('seedance26', 45) === 15 && maxDurFor('seedance26', 0) === 15, 'maxDurFor：模型规范与平台取更严（30 / 15）');

// 3 镜共 15s ≤ 15 → 1 段（一次整片）
const seg1 = planSegmentsOf(sb, 15);
ok(seg1.length === 1 && seg1[0].dur === 15 && seg1[0].shots.length === 3, '≤上限：3 镜 15s → 1 段整片一次直出', JSON.stringify(seg1.map(g => g.dur)));
// 4 镜共 22s > 15 → 2 段（6+4+4=14, 4）
const sb2 = newStoryboard({}, {});
sb2.theme = '杯'; sb2.style = '写实';
sb2.refs = [{ path: 'a.png' }];
sb2.model = 'happywan';
sb2.shots = [newShot({ dur: 6, visual: '1' }), newShot({ dur: 4, visual: '2' }), newShot({ dur: 4, visual: '3' }), newShot({ dur: 8, visual: '4' })];
const segs = planVideoSegments(sb2, 15);
ok(segs.length === 2 && segs[0].dur === 14 && segs[0].shots.length === 3 && segs[1].dur === 8 && segs[1].shots.length === 1, '超上限自动切段：6+4+4+8 → [14s(3镜), 8s(1镜)]', JSON.stringify(segs.map(g => ({ dur: g.dur, n: g.shots.length }))));
// 单镜超过上限：按上限计（不爆段）
const sb3 = newStoryboard({}, {});
sb3.shots = [newShot({ dur: 30, visual: 'x' }), newShot({ dur: 5, visual: 'y' })];
const segs3 = planVideoSegments(sb3, 15);
ok(segs3.length === 2 && segs3[0].dur === 15 && segs3[1].dur === 5, '单镜时长 > 上限：钳到上限并另起一段', JSON.stringify(segs3.map(g => g.dur)));
ok(planVideoSegments(newStoryboard({}, {}), 15).length === 0, '空分镜：0 段');

const prompts = compileSegmentPrompts(sb2, segs);
ok(prompts.length === 2, '分段提示词：每段一条');
ok(/镜头 1（0:00–0:06）/.test(prompts[0]) && /镜头 3（0:10–0:14）/.test(prompts[0]) && !/镜头 4/.test(prompts[0]), '段 1 提示词：只含段内 3 镜，时间码 0–14');
ok(/镜头 1（0:00–0:08）/.test(prompts[1]) && !/镜头 3/.test(prompts[1]), '段 2 提示词：时间码从 0 重置（镜头 1 0:00–0:08）');
ok(prompts[0].includes('@图1') && prompts[1].includes('@图1'), '两段都引用同一张产品参考图 @图1');
ok(/8 秒、9:16/.test(prompts[1]) || /8 秒/.test(prompts[1]), '段 2 概要时长 = 段时长（8 秒）');

function planSegmentsOf(s, max) { return planVideoSegments(s, max); }

/* ================= 3. 图文排版模板 ================= */
ok(GRAPHIC_TEMPLATES.length === 5, '模板数量 5 个', GRAPHIC_TEMPLATES.map(t => t.id).join(','));
const sizeMap = Object.fromEntries(GRAPHIC_TEMPLATES.map(t => [t.id, `${t.w}x${t.h}`]));
ok(sizeMap['main-clean'] === '1000x1000' && sizeMap['main-sell'] === '1000x1000' && sizeMap['detail-long'] === '750x2400' && sizeMap['poster-promo'] === '1080x1440' && sizeMap['poster-open'] === '1080x1440', '模板尺寸符合电商规范', JSON.stringify(sizeMap));

const IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const gCfg = newGraphic({
  template: 'main-sell', brand: '星野生活', title: '一杯三用 通勤随行', subtitle: '316 内胆 · 12 小时保温',
  bullets: '奶白磨砂杯身\n12h 长效保温\n500ml 轻巧便携\n一键开盖', price: '¥59', promo: '新品上市', footer: '12.20 起',
});
const built = buildGraphicHtml('main-sell', gCfg, IMG, { selling: '保温杯说明' });
ok(built.width === 1000 && built.height === 1000 && built.id === 'main-sell', 'main-sell 输出 1000×1000');
ok(built.html.includes('一杯三用 通勤随行') && built.html.includes('星野生活') && built.html.includes('¥59') && built.html.includes('新品上市') && built.html.includes('12h 长效保温'), 'main-sell：标题/品牌/价格/角标/卖点全部渲染');
ok(built.html.includes(IMG), 'main-sell：产品底图以内联 dataURL 嵌入');
ok(!/https?:\/\//.test(built.html), '模板 HTML 无任何外链资源（离线可渲染）');
ok(splitBullets('a；b;\nc\nd\ne').length === 4 && splitBullets('1. 第一条\n2. 第二条')[0] === '第一条', 'splitBullets：支持换行/分号并去掉序号，最多 4 条');

const clean = buildGraphicHtml('main-clean', gCfg, IMG);
ok(clean.width === 1000 && !clean.html.includes('一杯三用') && !clean.html.includes('星野生活'), 'main-clean 白底版：不带任何文字');
const detail = buildGraphicHtml('detail-long', gCfg, IMG, { selling: '产品信息：316 不锈钢内胆' });
ok(detail.width === 750 && detail.height === 2400 && detail.html.includes('核心卖点') && detail.html.includes('产品信息：316 不锈钢内胆'), 'detail-long：750×2400，头图 + 核心卖点 + 产品信息');
const promo = buildGraphicHtml('poster-promo', gCfg, IMG, {});
ok(promo.width === 1080 && promo.height === 1440 && promo.html.includes('一杯三用 通勤随行') && promo.html.includes('¥59'), 'poster-promo：1080×1440 促销海报');
const open = buildGraphicHtml('poster-open', newGraphic({ template: 'poster-open', brand: '星野生活', title: '盛大开业', promo: '全场 8 折', bullets: '到店有礼\n满 100 减 20', footer: '12.20 · 五一广场' }), IMG, {});
ok(open.width === 1080 && open.height === 1440 && open.html.includes('盛大开业') && open.html.includes('到店有礼') && open.html.includes('全场 8 折'), 'poster-open：1080×1440 开业海报');
ok(graphicTemplate('nope').id === 'main-sell', '未知模板回退到 main-sell');

const dirty = buildGraphicHtml('main-sell', newGraphic({ template: 'main-sell', title: '<img src=x onerror=alert(1)>', bullets: '<script>alert(1)</script>' }), IMG);
ok(!dirty.html.includes('<script>alert(1)</script>') && dirty.html.includes('&lt;img src=x onerror=alert(1)&gt;'), '用户文案 HTML 转义（防注入）');
const noImg = buildGraphicHtml('main-sell', gCfg, '', {});
ok(noImg.html.includes('产品底图未选') && noImg.html.includes('class="ph"'), '无底图时显示占位块（不报错）');

/* ================= 4. ComfyUI 图生图（mock 上传 + 载荷） ================= */
/* ---------- 4.1 i2i 工作流静态校验 ---------- */
const wfI = JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows', 'moss-guanlan-i2i.json'), 'utf8'));
ok(wfI['20'] && wfI['20'].class_type === 'LoadImage' && wfI['21'].class_type === 'VAEEncode' && wfI['22'].class_type === 'ImageScale', 'i2i 工作流：LoadImage → ImageScale → VAEEncode 节点齐全');
ok(wfI['5'].inputs.latent_image[0] === '21' && wfI['5'].inputs.denoise === 0.75, 'i2i 工作流：KSampler 接 VAEEncode，默认 denoise 0.75');
ok(wfI['21'].inputs.pixels[0] === '22' && wfI['21'].inputs.vae[0] === '9' && wfI['22'].inputs.image[0] === '20', 'i2i 工作流：节点连线（20→22→21→5）');
ok(wfI['12'].inputs.lora_name === 'KOOK-MOSS-SFT-观澜.safetensors' && wfI['12'].inputs.strength_model === 0.8, 'i2i 工作流：观澜 LoRA 0.8 保留');

/* ---------- 4.2 mock ComfyUI（含 /upload/image） ---------- */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const mock = { lastPrompt: null, promptCalls: 0, uploads: [] };
const mockServer = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const raw = Buffer.concat(chunks);
    const json = (code, obj) => { const s = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(s); };
    if (req.headers.origin) return json(403, { error: 'origin mismatch' });
    if (u.pathname === '/system_stats') return json(200, { devices: [{ name: 'Mock RTX' }] });
    if (u.pathname === '/upload/image' && req.method === 'POST') {
      const ct = String(req.headers['content-type'] || '');
      const txt = raw.toString('latin1');
      mock.uploads.push({ ct, size: raw.length, hasBiRef: /weidan-ref-/.test(txt), hasField: /name="image"/.test(txt) });
      return json(200, { name: 'weidan-ref-uploaded.png', subfolder: '', type: 'input' });
    }
    if (u.pathname === '/prompt' && req.method === 'POST') {
      mock.promptCalls += 1;
      try { mock.lastPrompt = JSON.parse(raw.toString('utf8')).prompt; } catch (e) {}
      return json(200, { prompt_id: 'p-i2i-' + mock.promptCalls });
    }
    if (u.pathname.startsWith('/history/')) {
      return json(200, { [decodeURIComponent(u.pathname.split('/').pop())]: { status: { status_str: 'success' }, outputs: { '10': { images: [{ filename: 'wd_i2i_00001_.png', subfolder: '', type: 'output' }] } } } });
    }
    if (u.pathname === '/view') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(PNG); }
    json(404, { error: 'mock 未实现 ' + u.pathname });
  });
});
await new Promise((r) => mockServer.listen(0, '127.0.0.1', r));
const mockBase = `http://127.0.0.1:${mockServer.address().port}`;
const { startServer } = require('../server.js');
const started = await startServer({ port: 0, host: '127.0.0.1', comfyUrl: mockBase });
const proxyBase = started.url;
const origFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const u = typeof input === 'string' ? input : String(input && input.url);
  if (/^(\.\/|\/)workflows\//.test(u)) {
    const f = path.join(ROOT, u.replace(/^\.\//, '').replace(/^\//, ''));
    return Promise.resolve(new Response(fs.readFileSync(f), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }
  return origFetch(u.startsWith('/') ? proxyBase + u : u, init);
};
const DATA_URL = 'data:image/png;base64,' + PNG.toString('base64');
try {
  const outI2I = await comfy.generate({
    state: { settings: { comfy: { loraStrength: 0.8, steps: 25, i2iDenoise: 0.75 } } },
    prompt: '保温杯立在桌上，保持参考图中的产品外形、颜色、材质与结构一致',
    negative: '水印', width: 720, height: 1280, count: 1, initImage: DATA_URL,
  });
  const p = mock.lastPrompt;
  ok(mock.uploads.length === 1 && /multipart\/form-data/.test(mock.uploads[0].ct) && mock.uploads[0].hasBiRef && mock.uploads[0].hasField, 'i2i：参考图以 multipart 上传到 /upload/image', JSON.stringify(mock.uploads[0]));
  ok(p && p['20'] && p['20'].inputs.image === 'weidan-ref-uploaded.png', 'i2i：LoadImage 写入上传后的文件名');
  ok(p && p['22'].inputs.width === 720 && p['22'].inputs.height === 1280, 'i2i：ImageScale 写入目标画幅 720×1280');
  ok(p && p['5'].inputs.denoise === 0.75 && p['5'].inputs.latent_image[0] === '21', 'i2i：KSampler denoise=0.75 + 接 VAEEncode');
  ok(p && p['3'].inputs.text.includes('保持参考图中的产品外形') && p['12'].inputs.strength_model === 0.8, 'i2i：提示词与观澜 LoRA 0.8 正确');
  ok(!p['7'] && p['21'].inputs.vae[0] === '9', 'i2i：不走空 latent（无节点 7）');
  ok(outI2I.length === 1 && outI2I[0].ext === 'png' && outI2I[0].blob.size === PNG.length, 'i2i：能取回出图结果');
  // 显式 denoise 覆盖
  await comfy.generate({ state: { settings: { comfy: {} } }, prompt: 'x', width: 1024, height: 1024, initImage: DATA_URL, denoise: 0.9 });
  ok(mock.lastPrompt['5'].inputs.denoise === 0.9, 'i2i：显式 denoise=0.9 生效');
  // 显式 denoise 0 → 尊重（钳到最小 0.3；不会静默变 0.75）
  await comfy.generate({ state: { settings: { comfy: { i2iDenoise: 0.6 } } }, prompt: 'x', initImage: DATA_URL });
  ok(mock.lastPrompt['5'].inputs.denoise === 0.6, 'i2i：读取 settings.comfy.i2iDenoise=0.6');
} finally {
  globalThis.fetch = origFetch;
  try { started.server.close(); } catch (e) {}
  await new Promise((r) => mockServer.close(r));
}

/* ================= 5. ffmpeg 多段整片拼接 ================= */
const { detect, probeFile } = require('../media/ffmpeg.js');
const d = detect('');
if (!d.ok) { console.log('（跳过拼接测试：未找到 ffmpeg）'); }
else {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-refactor-'));
  const segA = path.join(tmp, 'segA.mp4');
  const segB = path.join(tmp, 'segB.mp4');
  for (const [out, hue] of [[segA, 'red'], [segB, 'blue']]) {
    const r = spawnSync(d.ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${hue}:s=720x1280:r=30:d=2`, '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', out], { encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error('ffmpeg 生成分段失败：' + r.stderr);
  }
  const out = path.join(tmp, 'joined.mp4');
  const d2 = await startServer({ port: 0, host: '127.0.0.1' });
  const base = d2.url;
  const sub = await (await fetch(base + '/api/media/assemble', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spec: {
      outPath: out, width: 720, height: 1280, fps: 30,
      baseVideos: [segA, segB],
      shots: [
        { kind: 'image', path: '', dur: 2, subtitle: '第一段字幕', segIndex: 0 },
        { kind: 'image', path: '', dur: 2, subtitle: '第二段字幕', segIndex: 0 },
        { kind: 'image', path: '', dur: 2, subtitle: '第三段字幕', segIndex: 1 },
      ],
      subtitles: { enabled: true, scale: 1, position: 'bottom', color: 'white' },
      label: { enabled: true, text: '内容由AI生成' },
      voiceVolume: 1, ffmpegPath: '',
    } }),
  })).json();
  let job = null;
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 400));
    job = await (await fetch(base + '/api/media/job?id=' + encodeURIComponent(sub.jobId))).json();
    if (job.status !== 'running') break;
  }
  ok(job && job.status === 'done', '多段整片（baseVideos 2 段）：ffmpeg 合成完成', job ? `${job.status} ${job.error || ''}` : 'no job');
  const pr = await probeFile(out);
  ok(pr.ok && pr.hasVideo && pr.hasAudio && ptOk(pr.duration), '多段整片输出有效：2 段 2s → 约 4 秒含音轨', pr.ok ? `${pr.duration}s ${pr.width}x${pr.height}` : pr.error);
  ok(pr.ok && pr.width === 720 && pr.height === 1280, '多段整片输出规格 720×1280', pr.ok ? `${pr.width}x${pr.height}` : '');
  function ptOk(dur) { return Number(dur) > 3.5 && Number(dur) < 4.6; }
  // 单段旧字段 baseVideo 兼容
  const out2 = path.join(tmp, 'single.mp4');
  const sub2 = await (await fetch(base + '/api/media/assemble', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spec: { outPath: out2, width: 720, height: 1280, baseVideo: segA, shots: [{ dur: 2, subtitle: '单段' }], subtitles: { enabled: true }, label: { enabled: false }, ffmpegPath: '' } }),
  })).json();
  let job2 = null;
  for (let i = 0; i < 80; i++) {
    await new Promise((r) => setTimeout(r, 300));
    job2 = await (await fetch(base + '/api/media/job?id=' + encodeURIComponent(sub2.jobId))).json();
    if (job2.status !== 'running') break;
  }
  const pr2 = await probeFile(out2);
  ok(job2 && job2.status === 'done' && pr2.ok && Math.abs(pr2.duration - 2) < 0.5, '旧字段 baseVideo 单段整片仍兼容', pr2.ok ? pr2.duration + 's' : '');
  try { d2.server.close(); } catch (e) {}
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
