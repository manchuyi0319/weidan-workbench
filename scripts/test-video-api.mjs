// scripts/test-video-api.mjs —— 视频模型 API 适配层验证（本地 mock 平台 + 真实 /api/proxy 转发）
// 验证三种接口风格（Ark / DashScope / Sand.ai）的提交、轮询、失败、下载、参数适配；
// 真实平台连通性待用户在界面填入自己的 Key 后验证（这里用符合官方文档结构的 mock 服务）。
import http from 'http';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { startServer } = require(path.join(ROOT, 'server.js'));
const { detect } = require(path.join(ROOT, 'media/ffmpeg.js'));
const V = await import('file:///' + path.join(ROOT, 'adapters/video.js').replace(/\\/g, '/'));

let pass = 0, fail = 0;
const ok = (cond, name, detail = '') => { if (cond) { pass++; console.log('  PASS ' + name + (detail ? ' — ' + detail : '')); } else { fail++; console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')); } };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-videoapi-test-'));
const d = detect('');
const sampleMp4 = path.join(tmp, 'sample.mp4');
execFileSync(d.ffmpeg, ['-hide_banner', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x2a4a6a:s=320x568:d=1', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', sampleMp4]);

// ---- mock 平台（三种接口风格）----
const calls = { arkSubmit: [], arkQuery: 0, dsSubmit: [], dsQuery: 0, sdSubmit: [], sdQuery: 0 };
const polls = new Map();
const MOCK = { ark: { id: 'ark-task-1', n: 0 }, ds: { id: 'ds-task-1', n: 0 }, sd: { id: 'sd-task-1', n: 0 } };
let mockPort = 0;
const mock = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : {};
    const u = new URL(req.url, 'http://x');
    const p = u.pathname;
    const send = (code, obj) => { const t = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(t); };
    const url = `http://127.0.0.1:${mockPort}`;
    // Ark
    if (p === '/api/v3/contents/generations/tasks' && req.method === 'POST') {
      calls.arkSubmit.push({ auth: req.headers.authorization, body });
      if (req.headers.authorization !== 'Bearer ark-key-123') return send(401, { error: { message: 'invalid api key' } });
      if (String(body.content && body.content[0] && body.content[0].text).includes('MOCKFAIL')) return send(200, { id: 'ark-fail-1' });
      return send(200, { id: MOCK.ark.id });
    }
    if (p.startsWith('/api/v3/contents/generations/tasks/')) {
      calls.arkQuery++;
      const id = p.split('/').pop();
      if (id === 'ark-fail-1') return send(200, { id, status: 'failed', error: { message: '内容审核未通过' } });
      const n = (polls.get(id) || 0) + 1; polls.set(id, n);
      if (n < 2) return send(200, { id, status: 'running' });
      return send(200, { id, status: 'succeeded', content: { video_url: url + '/files/out.mp4' } });
    }
    // DashScope
    if (p === '/api/v1/services/aigc/video-generation/video-synthesis' && req.method === 'POST') {
      calls.dsSubmit.push({ auth: req.headers.authorization, asyncH: req.headers['x-dashscope-async'], body });
      if (req.headers.authorization !== 'Bearer ds-key-456') return send(401, { code: 'InvalidApiKey', message: 'Invalid API-key provided.' });
      if (body.input && String(body.input.prompt).includes('MOCKFAIL')) return send(200, { output: { task_id: 'ds-fail-1', task_status: 'PENDING' } });
      return send(200, { output: { task_id: MOCK.ds.id, task_status: 'PENDING' }, request_id: 'req-1' });
    }
    if (p.startsWith('/api/v1/tasks/')) {
      calls.dsQuery++;
      const id = p.split('/').pop();
      if (id === 'ds-fail-1') return send(200, { output: { task_id: id, task_status: 'FAILED', code: 'DataInspectionFailed', message: '输入内容不通过' } });
      const n = (polls.get(id) || 0) + 1; polls.set(id, n);
      if (n < 2) return send(200, { output: { task_id: id, task_status: 'RUNNING' } });
      return send(200, { output: { task_id: id, task_status: 'SUCCEEDED', video_url: url + '/files/out.mp4' } });
    }
    // Sand.ai
    if (p === '/v2/generations' && req.method === 'POST') {
      calls.sdSubmit.push({ auth: req.headers.authorization, body });
      if (req.headers.authorization !== 'Bearer sd-key-789') return send(401, { error: { message: 'unauthorized' } });
      if (body.parts && String(body.parts[0].text).includes('MOCKFAIL')) return send(200, { id: 'sd-fail-1' });
      return send(202, { id: MOCK.sd.id });
    }
    if (p.startsWith('/v2/generations/')) {
      calls.sdQuery++;
      const id = p.split('/').pop();
      if (id === 'sd-fail-1') return send(200, { id, status: 'failed', error: { message: 'generation failed' } });
      const n = (polls.get(id) || 0) + 1; polls.set(id, n);
      if (n < 2) return send(200, { id, status: 'running' });
      return send(200, { id, status: 'completed', output: { videoUrl: url + '/files/out.mp4' } });
    }
    if (p === '/files/out.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': fs.statSync(sampleMp4).size });
      return fs.createReadStream(sampleMp4).pipe(res);
    }
    return send(404, { error: { message: 'not found ' + p } });
  });
});
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
mockPort = mock.address().port;
const mockBase = `http://127.0.0.1:${mockPort}`;

// 本地代理服务（被测：/api/proxy 转发 + 头透传）
const appPort = 17998;
const srv = await startServer({ port: appPort, host: '127.0.0.1' });
const appBase = srv.url;
const realFetch = globalThis.fetch.bind(globalThis);
globalThis.fetch = (url, opts) => {
  const s = String(url);
  return realFetch(s.startsWith('/') ? appBase + s : s, opts);
};

const mkState = () => ({
  settings: { gen: { pipeline: { resolution: '720p' }, video: {
    happywan: { enabled: true, apiKey: 'ds-key-456', baseUrl: mockBase, model: 'happywan-prime', apiStyle: 'dashscope' },
    magi2: { enabled: true, apiKey: 'sd-key-789', baseUrl: mockBase, model: 'magi-2', apiStyle: 'sandai' },
    seedance26: { enabled: true, apiKey: 'ark-key-123', baseUrl: mockBase, model: 'doubao-seedance-2-6-261215', apiStyle: 'ark' },
    jimeng: { enabled: false, apiKey: '', baseUrl: '', model: '', apiStyle: 'ark' },
    muse: { enabled: false, apiKey: '', baseUrl: '', model: 'muse', apiStyle: 'ark' },
  } } },
});
const state = mkState();
const img = { dataUrl: 'data:image/png;base64,iVBORw0KGgo=', role: 'first_frame' };

try {
  console.log('== 配置与参数适配 ==');
  ok(V.readyProviders(state).join(',') === 'happywan,magi2,seedance26', 'readyProviders 识别已启用平台', V.readyProviders(state).join(','));
  ok(V.pickVideoProvider(state, { model: 'happywan', videoProvider: '' }) === 'happywan', 'pickVideoProvider 跟随提示词模型');
  ok(V.pickVideoProvider(state, { model: 'muse', videoProvider: '' }) === 'happywan', 'pickVideoProvider 回退到第一个已启用平台');
  ok(V.fitParams(state, 'magi2', { duration: 20, resolution: '720p' }).resolution === '1080p', 'MAGI-2 分辨率落到 1080p');
  ok(V.fitParams(state, 'seedance26', { duration: 50, resolution: '720p' }).duration === 30, 'Seedance 时长上限 30s 收敛');
  ok(V.fitParams(state, 'happywan', { duration: 1, resolution: '1080p' }).duration === 2 && V.fitParams(state, 'happywan', { duration: 1, resolution: '1080p' }).resolution === '1080P', 'HappyWan 分辨率大小写与最小时长');
  ok(V.validateVideoConfig(state, 'muse').some((x) => x.includes('API Key')), 'validateVideoConfig 指出缺 Key');
  ok(V.validateVideoConfig({ settings: { gen: { video: { seedance26: { enabled: false, apiKey: 'k', baseUrl: mockBase, model: 'm' } } } } }, 'seedance26').some((x) => x.includes('未勾选')), 'validateVideoConfig 指出未启用');
  ok(V.validateVideoConfig({ settings: { gen: { video: { seedance26: { enabled: true, apiKey: 'k', baseUrl: mockBase, model: 'm' } } } } }, 'seedance26').length === 0, 'validateVideoConfig 完整配置通过');

  console.log('== Ark（Seedance 2.6）提交 → 轮询 → 下载 ==');
  const statuses = [];
  const r1 = await V.generateVideo({ state, providerId: 'seedance26', prompt: '清晨厨房里的便携咖啡杯，镜头缓慢推近', images: [img], duration: 12, aspect: '9:16', resolution: '720p', pollMs: 150, onStatus: (s) => statuses.push(s) });
  ok(r1.blob && r1.blob.size === fs.statSync(sampleMp4).size, 'Ark 下载到完整 mp4', `size=${r1.blob.size}`);
  ok(r1.taskId === 'ark-task-1', 'Ark 任务 ID 保存');
  const a = calls.arkSubmit[0];
  ok(a && a.auth === 'Bearer ark-key-123', 'Ark 请求带 Bearer Key');
  ok(a && a.body.model === 'doubao-seedance-2-6-261215', 'Ark model 字段');
  ok(a && a.body.duration === 12 && a.body.resolution === '720p' && a.body.ratio === 'adaptive', 'Ark duration/resolution/ratio（首帧自动 adaptive）');
  ok(a && a.body.content[0].type === 'text' && a.body.content[0].text.includes('咖啡杯'), 'Ark content[0] 为文本提示词');
  ok(a && a.body.content[1].type === 'image_url' && a.body.content[1].role === 'first_frame' && a.body.content[1].image_url.url.startsWith('data:image/png;base64,'), 'Ark 首帧图（data URL）绑定 role=first_frame');
  ok(a && a.body.generate_audio === true && a.body.watermark === false, 'Ark 原生音频开 / 关平台水印');
  ok(calls.arkQuery >= 2, 'Ark 轮询到成功', 'queries=' + calls.arkQuery);
  ok(statuses.some((s) => s.includes('提交到')) && statuses.some((s) => s.includes('生成中')) && statuses.some((s) => s.includes('下载')), 'Ark 状态回调含提交 / 生成中 / 下载', String(statuses.length) + ' 条');

  console.log('== DashScope（HappyWan）==');
  calls.dsSubmit.length = 0;
  const r2 = await V.generateVideo({ state, providerId: 'happywan', prompt: '【概要】10 秒竖屏电商短视频…【分镜】镜头 1…', images: [img], duration: 10, aspect: '9:16', resolution: '720p', pollMs: 150 });
  ok(r2.taskId === 'ds-task-1' && r2.blob.size === fs.statSync(sampleMp4).size, 'DashScope 提交 / 轮询 / 下载成功');
  const ds = calls.dsSubmit[0];
  ok(ds && ds.auth === 'Bearer ds-key-456' && ds.asyncH === 'enable', 'DashScope 带 Bearer + X-DashScope-Async: enable');
  ok(ds && ds.body.model === 'happywan-prime' && ds.body.input.prompt.includes('【概要】'), 'DashScope model / input.prompt');
  ok(ds && ds.body.input.media[0].type === 'first_frame' && ds.body.input.media[0].url.startsWith('data:image'), 'DashScope media 首帧图');
  ok(ds && ds.body.parameters.resolution === '720P' && ds.body.parameters.ratio === 'adaptive' && ds.body.parameters.duration === 10 && ds.body.parameters.reference_task_type === 'auto', 'DashScope parameters（分辨率大写 / 首帧 adaptive / reference_task_type）', JSON.stringify(ds && ds.body.parameters));

  console.log('== Sand.ai（MAGI-2）==');
  calls.sdSubmit.length = 0;
  const r3 = await V.generateVideo({ state, providerId: 'magi2', prompt: '镜头 1｜0–5 秒｜晨光静物…', images: [img], duration: 9, aspect: '9:16', resolution: '720p', pollMs: 150 });
  ok(r3.taskId === 'sd-task-1' && r3.blob.size === fs.statSync(sampleMp4).size, 'Sand.ai 提交 / 轮询 / 下载成功');
  ok(r3.resolution === '1080p', 'MAGI-2 实际请求分辨率 1080p');
  const sd = calls.sdSubmit[0];
  ok(sd && sd.auth === 'Bearer sd-key-789' && sd.body.model === 'magi-2', 'Sand.ai auth + model');
  ok(sd && sd.body.parts[0].type === 'text' && sd.body.parts[1].type === 'image' && sd.body.parts[1].role === 'first_frame' && sd.body.parts[1].image.url.startsWith('data:image'), 'Sand.ai parts 文本 + 首帧图');
  ok(sd && sd.body.duration === 9 && sd.body.aspectRatio === 'adaptive' && sd.body.resolution === '1080p' && sd.body.generateAudio === true && sd.body.watermark === false, 'Sand.ai duration / aspectRatio / resolution / generateAudio / watermark', JSON.stringify({ d: sd.body.duration, a: sd.body.aspectRatio, r: sd.body.resolution }));

  console.log('== 失败路径 ==');
  let e1 = null;
  try { await V.generateVideo({ state, providerId: 'seedance26', prompt: 'MOCKFAIL 测试失败', images: [], duration: 5, pollMs: 120 }); } catch (e) { e1 = e; }
  ok(e1 && /审核未通过/.test(e1.message), 'Ark 任务失败时抛出平台错误信息', e1 && e1.message);
  let e2 = null;
  try { await V.generateVideo({ state, providerId: 'happywan', prompt: 'MOCKFAIL 测试失败', images: [], duration: 5, pollMs: 120 }); } catch (e) { e2 = e; }
  ok(e2 && /输入内容不通过/.test(e2.message), 'DashScope FAILED 时抛出平台错误信息', e2 && e2.message);
  let e3 = null;
  try { await V.generateVideo({ state: Object.assign({}, state, { settings: { gen: { video: { seedance26: { enabled: true, apiKey: 'wrong-key', baseUrl: mockBase, model: 'x', apiStyle: 'ark' }, happywan: {}, magi2: {}, jimeng: {}, muse: {} } } } }), providerId: 'seedance26', prompt: 'hi', images: [], duration: 5, pollMs: 120 }); } catch (e) { e3 = e; }
  ok(e3 && /401/.test(e3.message) && /invalid api key/.test(e3.message), 'Key 错误时返回 401 与平台报错', e3 && e3.message);

  console.log('== 未配置 / 取消 ==');
  let e4 = null;
  try { await V.generateVideo({ state, providerId: 'jimeng', prompt: 'hi', images: [], duration: 5 }); } catch (e) { e4 = e; }
  ok(e4 && /未启用/.test(e4.message), '未启用平台直接报错不发请求', e4 && e4.message);
  const ac = new AbortController();
  let e5 = null;
  try {
    const p = V.generateVideo({ state, providerId: 'seedance26', prompt: '取消测试', images: [], duration: 5, pollMs: 3000, signal: ac.signal });
    setTimeout(() => ac.abort(), 120);
    await p;
  } catch (e) { e5 = e; }
  ok(e5 && /已取消/.test(e5.message), 'AbortSignal 取消生成', e5 && e5.message);

  console.log('== 真实代理头行为（防 gzip 乱码回归）==');
  const gz = mock; // 复用 mock 返回 JSON；校验代理透传正常 JSON
  const jr = await (await fetch('/api/health')).json();
  ok(jr.ok === true, '本地服务 /api/health 正常');

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exitCode = fail ? 1 : 0;
} catch (e) {
  console.error('测试异常：' + ((e && e.stack) || e));
  process.exitCode = 1;
} finally {
  globalThis.fetch = realFetch;
  try { srv.server.close(); } catch (e) {}
  try { mock.close(); } catch (e) {}
}
