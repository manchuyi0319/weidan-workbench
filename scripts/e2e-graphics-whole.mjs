// scripts/e2e-graphics-whole.mjs —— 真实桌面端（Electron）端到端：v1.5.0 两条新线
//   A 产品参考图（生成产品底图 → refs） + 整片直出（whole）：超过单次上限自动分段、每段带产品参考图、ffmpeg 拼接、入库 v1
//   B 图文成品（主图 / 详情长图 / 营业海报 / 开业海报 / 白底图）：离屏 HTML 渲染成 PNG（wb:renderHtml），尺寸 = 模板像素尺寸，入库 v2
//   C 自由分镜整片 ≤ 上限：一次直出（1 段）、带参考图
//   D wb:importFile（本机产品图导入工作区）
// 不依赖外网：出图 = 本机 mock 云端 API；视频 = 本机 mock 火山方舟接口；合成 = 真实 ffmpeg。
// 跑法：node scripts/e2e-graphics-whole.mjs   （需先 npm i；WB_HIDE_WINDOW=1 不弹窗）

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { emptyState, nowISO } from '../store.js';
import { newStoryboard, newShot, newFreeStoryboard } from '../storyboard.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const { detect, probeFile } = require('../media/ffmpeg.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail: String(detail || '') });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
function summarize() {
  const fail = results.filter((r) => !r.ok);
  console.log(`\n===== E2E(图文/整片) 结果：${results.length - fail.length} 通过 / ${fail.length} 失败 =====`);
  if (fail.length) fail.forEach((f) => console.log('  FAIL:', f.name, f.detail));
  return fail.length === 0;
}

function pngDims(buf) {
  if (!buf || buf.length < 24) return null;
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i++) if (buf[i] !== sig[i]) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/* ---------------- 临时目录 / mock 素材 ---------------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-gfx-e2e-'));
const profileDir = path.join(tmp, 'profile');
const desktopDir = path.join(tmp, 'desktop');
const wsDir = path.join(tmp, 'workspace');
for (const d of [profileDir, desktopDir, wsDir]) fs.mkdirSync(d, { recursive: true });

const sampleDir = path.join(os.tmpdir(), 'wd-graphics-sample');
fs.mkdirSync(sampleDir, { recursive: true });
for (const f of fs.readdirSync(sampleDir)) if (/\.png$/i.test(f)) fs.rmSync(path.join(sampleDir, f), { force: true });

const ff = detect('');
if (!ff.ok) { console.error('找不到 ffmpeg/ffprobe'); process.exit(2); }

const mockImg = path.join(tmp, 'img.png');
const mockVid = path.join(tmp, 'out.mp4');
function runFfmpeg(args) {
  const r = spawnSync(ff.ffmpeg, args, { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error('ffmpeg 生成 mock 素材失败：' + (r.stderr || '').slice(-400));
}
runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1000x1000:rate=1', '-frames:v', '1', mockImg]);
runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=520:sample_rate=48000',
  '-t', '3', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', mockVid]);
const imgBuf = fs.readFileSync(mockImg);
const vidBuf = fs.readFileSync(mockVid);

const mock = { genCalls: 0, arkSubmits: [], queries: 0, taskQueries: {}, base: '' };
const mockServer = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const bodyStr = Buffer.concat(chunks).toString('utf8');
    const json = (code, obj) => { const s = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s) }); res.end(s); };
    if (u.pathname === '/gen' && req.method === 'POST') {
      mock.genCalls += 1;
      return json(200, { code: 0, data: { images: [`${mock.base}/img.png`] } });
    }
    if (u.pathname === '/img.png') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': imgBuf.length });
      return res.end(imgBuf);
    }
    if (u.pathname === '/out.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': vidBuf.length });
      return res.end(vidBuf);
    }
    if (u.pathname === '/api/v3/contents/generations/tasks' && req.method === 'POST') {
      if ((req.headers.authorization || '') !== 'Bearer sk-e2e-mock') return json(401, { error: { message: 'invalid api key' } });
      let j = {};
      try { j = JSON.parse(bodyStr); } catch (e) {}
      mock.arkSubmits.push({ at: Date.now(), body: j });
      return json(200, { id: 'mock-task-' + mock.arkSubmits.length });
    }
    const mTask = u.pathname.match(/^\/api\/v3\/contents\/generations\/tasks\/(mock-task-\d+)$/);
    if (mTask && req.method === 'GET') {
      mock.queries += 1;
      mock.taskQueries[mTask[1]] = (mock.taskQueries[mTask[1]] || 0) + 1;
      if (mock.taskQueries[mTask[1]] === 1) return json(200, { id: mTask[1], status: 'running' });
      return json(200, { id: mTask[1], status: 'succeeded', content: { video_url: `${mock.base}/out.mp4` } });
    }
    json(404, { error: 'mock 未实现：' + req.method + ' ' + u.pathname });
  });
});
await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
mock.base = `http://127.0.0.1:${mockServer.address().port}`;
console.log('mock 服务:', mock.base);

/* ---------------- 种子数据 ---------------- */
const st = emptyState();
st.settings.api = {
  enabled: true, name: 'E2E Mock 云端 API', method: 'POST', url: `${mock.base}/gen`, headers: '',
  bodyTemplate: '{"prompt":"{{prompt}}","negative_prompt":"{{negative}}","width":{{width}},"height":{{height}}}',
  resultPath: 'data.images',
};
st.settings.gen.pipeline.ffmpegPath = ff.ffmpeg;
st.settings.gen.pipeline.voice = 'zh-CN-XiaoxiaoNeural';
st.settings.gen.pipeline.ttsEngine = 'auto';
st.settings.gen.video.seedance26 = {
  enabled: true, apiKey: 'sk-e2e-mock', baseUrl: mock.base, model: 'doubao-seedance-2-6-261215', apiStyle: 'ark',
};

const order = {
  id: 'o-gfx', no: 'WD-E2E-002', title: 'E2E 保温杯图文+整片', client: 'E2E 客户', channel: '企鹅微单',
  scene: '电商图片', category: '商品主图', price: 500, deposit: 150, deadline: '', revisions: 1,
  brief: 'E2E 测试单：整片直出 + 图文成品', refs: [], status: '制作中', rating: null, comment: '', deliveredAt: '', createdAt: nowISO(),
};
// 4 镜 × 5s = 20s；Seedance 单次上限 15s → 自动分 2 段（15s / 5s）
const sb = newStoryboard({ duration: 20, shotCount: 4 });
sb.theme = '便携保温杯';
sb.selling = '保温十二小时；轻便防漏；316 不锈钢内胆；500ml 容量';
sb.style = '暖光家居';
sb.aspect = '9:16';
sb.model = 'seedance26';
sb.duration = 20;
sb.shotCount = 4;
sb.imageChannel = 'httpapi';
sb.videoMode = 'whole';
sb.refs = [];
sb.shots = [
  newShot({ dur: 5, visual: '白色保温杯立在木桌上，暖光从左侧打来', camera: '镜头缓慢推近', subtitle: '保温十二小时', voice: '' }),
  newShot({ dur: 5, visual: '手拿起保温杯旋开杯盖，热气升腾', camera: '镜头向右横移', subtitle: '随时喝上热水', voice: '' }),
  newShot({ dur: 5, visual: '保温杯放进通勤包侧袋，轻巧不占位', camera: '固定机位', subtitle: '轻便防漏', voice: '' }),
  newShot({ dur: 5, visual: '办公桌上一杯热茶倒入杯中，质感特写', camera: '镜头缓慢拉远', subtitle: '316 不锈钢内胆', voice: '' }),
];
const task = {
  id: 't-gfx', orderId: order.id, name: '主图与海报', status: '制作中', prompt: '', checklist: [], notes: [],
  versions: [], currentVersion: null, storyboard: sb,
};

// 自由分镜：2 镜 × 4s = 8s ≤ 15s → 整片一次直出（1 段）；预置 1 张参考图
fs.mkdirSync(path.join(wsDir, '素材库', '产品图'), { recursive: true });
fs.copyFileSync(mockImg, path.join(wsDir, '素材库', '产品图', '杯.png'));
const sbFree = newFreeStoryboard();
sbFree.theme = '冰咖啡';
sbFree.selling = '冷萃 12 小时';
sbFree.style = '清新';
sbFree.aspect = '9:16';
sbFree.model = 'seedance26';
sbFree.duration = 8;
sbFree.shotCount = 2;
sbFree.imageChannel = 'httpapi';
sbFree.videoMode = 'whole';
sbFree.refs = [{ path: '素材库/产品图/杯.png', thumb: '', name: '杯.png' }];
sbFree.shots = [
  newShot({ dur: 4, visual: '冰咖啡倒入玻璃杯，冰块碰撞', camera: '镜头推近', subtitle: '冷萃 12 小时', voice: '' }),
  newShot({ dur: 4, visual: '杯壁挂满水珠，阳光透过', camera: '固定机位', subtitle: '清爽一夏', voice: '' }),
];

st.orders.push(order);
st.tasks.push(task);
st.freeStoryboards.push(sbFree);
fs.writeFileSync(path.join(wsDir, '工作台数据.json'), JSON.stringify(st, null, 2), 'utf8');

/* ---------------- 端口 / CDP ---------------- */
async function freePort() {
  return await new Promise((resolve, reject) => {
    const s = http.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
const WB_PORT = await freePort();
const DPORT = await freePort();

class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', () => reject(new Error('CDP websocket 连接失败')));
    });
    this.ws.addEventListener('message', (ev) => {
      let msg; try { msg = JSON.parse(String(ev.data)); } catch (e) { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        this.handlers.forEach((h) => { try { h(msg); } catch (e) {} });
      }
    });
  }
  onEvent(fn) { this.handlers.push(fn); }
  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return await new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时：' + method)); } }, 120000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r && r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('页面脚本异常：' + ((d.exception && (d.exception.description || d.exception.value)) || d.text));
    }
    return r && r.result ? r.result.value : undefined;
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

async function waitFor(fn, { timeout = 60000, interval = 500, label = '条件' } = {}) {
  const t0 = Date.now();
  let lastErr = null;
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch (e) { if (e && e.fatal) throw e; lastErr = e; }
    if (Date.now() - t0 > timeout) throw new Error(`等待超时（${Math.round(timeout / 1000)}s）：${label}${lastErr ? ' / ' + lastErr.message : ''}`);
    await sleep(interval);
  }
}

const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
if (!fs.existsSync(electronExe)) { console.error('缺少 electron，可先 npm i'); process.exit(2); }

const appLog = [];
const childEnv = {
  ...process.env, WB_PORT: String(WB_PORT), WB_USER_DATA: profileDir, WB_DESKTOP_DIR: desktopDir,
  WB_FFMPEG: ff.ffmpeg, WB_HIDE_WINDOW: '1',
};
delete childEnv.ELECTRON_RUN_AS_NODE;
const child = spawn(electronExe, ['.', `--remote-debugging-port=${DPORT}`], {
  cwd: ROOT, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
});
child.stdout.on('data', (b) => appLog.push(b.toString('utf8')));
child.stderr.on('data', (b) => appLog.push(b.toString('utf8')));

let cdp = null;
const pageErrors = [];
async function cleanup() {
  try { if (cdp) cdp.close(); } catch (e) {}
  try { if (child && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }); } catch (e) {}
  try { mockServer.close(); } catch (e) {}
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
}

const readState = () => cdp.eval(`(() => { try { return JSON.parse(localStorage.getItem('weidan-state-v1') || '{}'); } catch (e) { return {}; } })()`);

async function exportTpl(tpl, fields) {
  await cdp.eval(`(() => {
    const sel = document.querySelector('#grTpl');
    if (sel && sel.value !== ${JSON.stringify(tpl)}) { sel.value = ${JSON.stringify(tpl)}; sel.dispatchEvent(new Event('change', { bubbles: true })); }
    return true;
  })()`);
  await waitFor(() => cdp.eval(`(() => { const s = document.querySelector('#grTpl'); return !!(s && s.value === ${JSON.stringify(tpl)} && document.querySelector('#sbGrExport')); })()`), { timeout: 15000, label: '切换图文模板 ' + tpl });
  if (fields && Object.keys(fields).length) {
    await cdp.eval(`(() => {
      const F = ${JSON.stringify(fields)};
      for (const [id, v] of Object.entries(F)) { const el = document.querySelector('#' + id); if (el) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); } }
      return true;
    })()`);
    await sleep(150);
  }
  const sbNow = await cdp.eval(`(() => { const s = JSON.parse(localStorage.getItem('weidan-state-v1') || '{}'); return ((((s.tasks || [])[0] || {}).storyboard || {}).graphics) || []; })()`);
  const before = (sbNow || []).length;
  await cdp.eval(`document.querySelector('#sbGrExport').click()`);
  const got = await waitFor(async () => {
    const r = await cdp.eval(`(() => {
      const s = JSON.parse(localStorage.getItem('weidan-state-v1') || '{}');
      const g = ((((s.tasks || [])[0] || {}).storyboard || {}).graphics) || [];
      const msgEl = document.querySelector('#grMsg');
      return { n: g.length, top: g[0] || null, msg: msgEl ? msgEl.innerText : '' };
    })()`);
    if (r.n > before) return r;
    if (/失败/.test(r.msg)) { const e = new Error('导出失败：' + r.msg); e.fatal = true; throw e; }
    return false;
  }, { timeout: 60000, interval: 400, label: '导出图文 ' + tpl });
  return got.top;
}

try {
  const wsUrl = await waitFor(async () => {
    try {
      const r = await fetch(`http://127.0.0.1:${DPORT}/json/list`);
      const list = await r.json();
      const p = list.find((x) => x.type === 'page' && /^http:\/\/127\.0\.0\.1/.test(x.url || ''));
      return p && p.webSocketDebuggerUrl;
    } catch (e) { return null; }
  }, { timeout: 45000, label: 'Electron CDP 页面就绪' });

  cdp = new CDP(wsUrl);
  await cdp.send('Runtime.enable');
  cdp.onEvent((m) => {
    if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params && m.params.exceptionDetails;
      pageErrors.push(((d && d.exception && (d.exception.description || d.exception.value)) || (d && d.text) || 'unknown').slice(0, 300));
    }
  });

  await waitFor(() => cdp.eval(`document.readyState === 'complete' && !!document.querySelector('#nav .nav-btn')`), { timeout: 30000, label: '页面加载' });
  await cdp.eval(`(() => {
    localStorage.setItem('wd-native-root', ${JSON.stringify(wsDir)});
    localStorage.setItem('wd-page', 'overview');
    localStorage.removeItem('weidan-state-v1');
    localStorage.removeItem('wd-studio-task');
    location.reload();
    return true;
  })()`);
  await waitFor(() => cdp.eval(`(() => { const ind = document.querySelector('#wsIndicator'); return !!(ind && ind.classList.contains('ok') && document.querySelector('#ovStudio')); })()`), { timeout: 30000, label: 'boot 恢复工作区' });
  await sleep(500);

  await cdp.eval(`document.querySelector('#ovStudio').click()`);
  await waitFor(() => cdp.eval(`!!document.querySelector('#sbOneClick') && !!document.querySelector('#sbRefCard') && !!document.querySelector('#sbGraphicCard')`), { timeout: 15000, label: '进入生成台（新卡片渲染）' });
  const cards = await cdp.eval(`(() => ({
    refCard: !!document.querySelector('#sbRefCard'), refGen: !!document.querySelector('#sbRefGen'),
    grCard: !!document.querySelector('#sbGraphicCard'), grTpl: (document.querySelector('#grTpl') || {}).value || '',
    grExport: !!document.querySelector('#sbGrExport'), tplCount: document.querySelectorAll('#grTpl option').length,
    allTpl: Array.from(document.querySelectorAll('#grTpl option')).map(o => o.value),
  }))()`);
  check('A0 生成台出现「产品参考图」「图文成品」两张卡（5 个模板）', cards.refCard && cards.refGen && cards.grCard && cards.grExport && cards.tplCount === 5, JSON.stringify(cards));

  /* ---------- A1 生成产品底图（走出图通道，写 素材库/产品图/） ---------- */
  await cdp.eval(`document.querySelector('#sbRefGen').click()`);
  await waitFor(async () => {
    const r = await cdp.eval(`(() => {
      const msg = document.querySelector('#sbRefMsg');
      const s = JSON.parse(localStorage.getItem('weidan-state-v1') || '{}');
      const refs = ((((s.tasks || [])[0] || {}).storyboard || {}).refs) || [];
      return { msg: msg ? msg.innerText : '', n: refs.length, ref0: refs[0] || null };
    })()`);
    if (/失败/.test(r.msg)) { const e = new Error('生成产品底图失败：' + r.msg); e.fatal = true; throw e; }
    return r.n >= 1 ? r : false;
  }, { timeout: 60000, interval: 500, label: '生成产品底图' });
  await sleep(900);
  const refInfo = await cdp.eval(`(() => { const s = JSON.parse(localStorage.getItem('weidan-state-v1') || '{}'); return ((((s.tasks || [])[0] || {}).storyboard || {}).refs) || []; })()`);
  const refPath = refInfo[0] && refInfo[0].path;
  check('A1 点「生成产品底图」→ 落盘 素材库/产品图/ 并设为 @图1', !!refPath && /^素材库\/产品图\/.+\.png$/.test(refPath) && fs.existsSync(path.join(wsDir, refPath)) && mock.genCalls === 1, `${refPath} · genCalls=${mock.genCalls}`);

  /* ---------- A2 整片直出计划：20s → 2 段 ---------- */
  const planText = await cdp.eval(`(() => {
    const cards = Array.from(document.querySelectorAll('.studio .card'));
    const c = cards.find(x => /整片直出计划/.test(x.innerText || ''));
    return c ? c.innerText.replace(/\\s+/g, ' ') : '';
  })()`);
  check('A2 计划提示：合计 20 秒 → 2 段（段 1＝15s，段 2＝5s）· 不再报未选参考图', /整片直出计划：合计 20 秒 → 2 段/.test(planText) && /段 1＝15s（3 镜）/.test(planText) && /段 2＝5s（1 镜）/.test(planText) && !/未选产品参考图/.test(planText), planText.match(/整片直出计划[^·]*/)?.[0] || planText.slice(0, 160));

  /* ---------- A3 一键成片（whole 分段） ---------- */
  const tA = Date.now();
  await cdp.eval(`document.querySelector('#sbOneClick').click()`);
  await waitFor(() => cdp.eval(`!!document.querySelector('#cmOk')`), { timeout: 15000, label: '整片计费确认弹窗' });
  const cmText = await cdp.eval(`document.querySelector('#modalRoot .modal').innerText.replace(/\\s+/g, ' ')`);
  check('A3 确认弹窗说明分段 / 单段上限 / 每段引用参考图', /分 2 段生成（单段上限 15s，合计约 20s）/.test(cmText) && /每段引用 1 张产品参考图（@图1）/.test(cmText) && /Seedance 2\.6/.test(cmText), cmText.slice(0, 200));
  await cdp.eval(`document.querySelector('#cmOk').click()`);
  await waitFor(async () => {
    const s = await cdp.eval(`(() => {
      const card = document.querySelector('#pipeBox .pipe-card');
      if (!card) return { state: 'none' };
      const err = card.querySelector('.pipe-err');
      const res = card.querySelector('.film-result');
      return { state: err ? 'err' : (res ? 'done' : 'run'), err: err ? err.innerText : '', label: (card.querySelector('.pipe-label') || {}).innerText || '' };
    })()`);
    if (s.state === 'err') { const e = new Error('整片成片失败：' + s.err + ' | ' + s.label); e.fatal = true; throw e; }
    return s.state === 'done' ? s : false;
  }, { timeout: 240000, interval: 1200, label: 'A 整片直出（分 2 段）完成' });
  check('A4 整片直出（分 2 段）跑完', true, Math.round((Date.now() - tA) / 1000) + 's');
  await sleep(1600);
  const afterA = await readState();
  const tS = afterA.tasks[0];
  const ver1 = tS.versions[0] || {};
  const sbA = tS.storyboard || {};
  check('A5 入库 v1：meta.mode=whole / segments=2 / refs=1 / provider=Seedance 2.6', tS.versions.length === 1 && ver1.n === 1 && ver1.meta && ver1.meta.mode === 'whole' && ver1.meta.segments === 2 && ver1.meta.refs === 1 && ver1.meta.provider === 'Seedance 2.6', JSON.stringify(ver1.meta));
  const mp4A = (ver1.files || []).find((f) => /\.mp4$/.test(f.name));
  const absA = mp4A ? path.join(wsDir, mp4A.relPath) : '';
  check('A6 v1 成片落盘到 订单交付/WD-E2E-002/主图与海报/v1/', !!mp4A && /^订单交付\/WD-E2E-002\/主图与海报\/v1\/.+\.mp4$/.test(mp4A.relPath) && fs.existsSync(absA), mp4A && mp4A.relPath);
  const prA = absA ? await probeFile(absA, ff.ffmpeg) : { ok: false };
  check('A7 两段 mock 视频（各 3s）已由 ffmpeg 拼接：约 6s / 720×1280 / 有音轨', prA.ok && prA.width === 720 && prA.height === 1280 && prA.hasVideo && prA.hasAudio && prA.duration >= 5.4 && prA.duration <= 7.5, JSON.stringify({ dur: prA.duration, w: prA.width, h: prA.height, audio: prA.hasAudio }));

  const subsA = mock.arkSubmits;
  const arkOk = subsA.length === 2 && subsA.every((x) => {
    const c = (x.body && x.body.content) || [];
    const txt = c.find((p) => p.type === 'text');
    const imgs = c.filter((p) => p.type === 'image_url');
    return txt && /@图1/.test(txt.text || '') && imgs.length === 1 && imgs[0].role === 'reference_image'
      && /^data:image\/png;base64,/.test(imgs[0].image_url.url || '')
      && x.body.generate_audio === true && x.body.watermark === false && x.body.ratio === '9:16'
      && !imgs.some((im) => im.role === 'first_frame');
  });
  check('A8 mock 方舟收到 2 段任务：每段各带 1 张 reference_image（非首帧）+ @图1 提示词', arkOk, `submits=${subsA.length} roles=${subsA.map((x) => ((x.body.content || []).filter((p) => p.type === 'image_url').map((p) => p.role).join(','))).join(' | ')}`);
  check('A9 段时长 = 15s / 5s（按单次上限切分）', subsA.length === 2 && subsA[0].body.duration === 15 && subsA[1].body.duration === 5, subsA.map((x) => x.body.duration).join(' / '));
  const segsA = sbA.videoSegments || [];
  check('A10 两段视频片段已下载落盘（素材库/视频/WD-E2E-002_主图与海报/）', segsA.length === 2 && segsA.every((x) => x.path && /^素材库\/视频\/WD-E2E-002_主图与海报\/.+\.mp4$/.test(x.path) && fs.existsSync(path.join(wsDir, x.path)) && x.provider === 'seedance26'), segsA.map((x) => `${x.path}(${x.dur}s)`).join(' | '));

  /* ---------- B 图文成品：5 个模板导出 PNG ---------- */
  if (absA && fs.existsSync(absA)) runFfmpeg(['-y', '-v', 'error', '-ss', '1', '-i', absA, '-frames:v', '1', path.join(sampleDir, 'A_whole_1s.png')]);

  const baseFields = {
    grBrand: '星野生活旗舰店', grPromo: '新品上市',
    grTitle: '一杯三用 通勤随行',
    grSubtitle: '316 不锈钢内胆 · 12 小时长效保温',
    grBullets: '奶白磨砂杯身\n12h 长效保温\n500ml 轻巧便携\n一键开盖单手喝',
    grPrice: '¥59',
    grFooter: '12.20–1.5 · 长沙市五一广场店 · 0731-88888888',
  };

  const tplExpect = [
    ['main-sell', 1000, 1000, { ...baseFields }, /主图/],
    ['detail-long', 750, 2400, { ...baseFields }, /详情|长图/],
    ['poster-promo', 1080, 1440, { ...baseFields, grPromo: '双 12 狂欢价', grPrice: '限时 ¥49' }, /海报|促销/],
    ['poster-open', 1080, 1440, { ...baseFields, grTitle: '盛大开业 限时 8 折', grPromo: '新店开业', grPrice: '全场 8 折' }, /海报|开业/],
    ['main-clean', 1000, 1000, {}, /白底|主图/],
  ];
  let expIdx = 0;
  const exportedPngs = {};
  for (const [tpl, w, h, fields, nameRe] of tplExpect) {
    expIdx += 1;
    const top = await exportTpl(tpl, fields);
    const abs = top && top.path ? path.join(wsDir, top.path) : '';
    const buf = abs && fs.existsSync(abs) ? fs.readFileSync(abs) : null;
    const dims = pngDims(buf);
    const nameOk = nameRe.test(top && top.tplName || '');
    check(`B${expIdx} ${tpl}：导出 PNG ${w}×${h}（${Math.round((buf ? buf.length : 0) / 1024)} KB）落盘 素材库/图文/`,
      !!top && top.template === tpl && /^素材库\/图文\/WD-E2E-002_主图与海报\//.test(top.path) && dims && dims.width === w && dims.height === h && top.w === w && top.h === h && buf.length > 15000 && nameOk,
      `${top && top.path} · dims=${dims ? dims.width + 'x' + dims.height : 'null'} · tplName=${top && top.tplName}`);
    if (buf && dims) fs.writeFileSync(path.join(sampleDir, `${tpl}_${dims.width}x${dims.height}.png`), buf);
    exportedPngs[tpl] = buf;
  }
  check('B6 白底纯净版与卖点版不是同一张图（白底无文字）', !!exportedPngs['main-clean'] && !!exportedPngs['main-sell'] && Buffer.compare(exportedPngs['main-clean'], exportedPngs['main-sell']) !== 0 && exportedPngs['main-clean'].length < exportedPngs['main-sell'].length,
    `clean=${Math.round((exportedPngs['main-clean'] || []).length / 1024)}KB < sell=${Math.round((exportedPngs['main-sell'] || []).length / 1024)}KB`);

  /* ---------- B7 预览弹窗（切回卖点版：带标题 / 品牌 / 底图） ---------- */
  await cdp.eval(`(() => {
    const sel = document.querySelector('#grTpl');
    sel.value = 'main-sell'; sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await waitFor(() => cdp.eval(`(() => { const s = document.querySelector('#grTpl'); return !!(s && s.value === 'main-sell' && document.querySelector('#sbGrPreview')); })()`), { timeout: 10000, label: '切回 main-sell 预览' });
  await cdp.eval(`document.querySelector('#sbGrPreview').click()`);
  await waitFor(() => cdp.eval(`(() => { const f = document.querySelector('#grPreviewFrame'); return !!(f && /盛大开业|一杯三用|星野生活|316/.test(f.srcdoc || '') && document.querySelector('#grPvClose')); })()`), { timeout: 15000, label: '图文预览弹窗' });
  const pvOk = await cdp.eval(`(() => {
    const f = document.querySelector('#grPreviewFrame');
    const doc = (f && f.srcdoc) || '';
    const titleNow = JSON.parse(localStorage.getItem('weidan-state-v1') || '{}');
    const gNow = ((((titleNow.tasks || [])[0] || {}).storyboard || {}).graphic) || {};
    return { titleField: String(gNow.title || ''), hasTitle: !!String(gNow.title || '').trim() && doc.includes(String(gNow.title).trim()), hasBrand: /星野生活旗舰店/.test(doc), hasImg: /data:image\\/png;base64,/.test(doc), pv: /预览|成品/.test((document.querySelector('#modalRoot .modal') || {}).innerText || '') };
  })()`);
  check('B7 预览成品弹窗：模板 HTML 带当前标题 / 品牌 / 底图（dataURL）', pvOk.titleField && pvOk.hasTitle && pvOk.hasBrand && pvOk.hasImg && pvOk.pv, JSON.stringify(pvOk));
  await cdp.eval(`document.querySelector('#grPvClose').click()`);
  await sleep(300);

  /* ---------- B8 入库为 v2 ---------- */
  const gBefore = await cdp.eval(`(() => { const b = document.querySelector('[data-graphic-version="0"]'); if (!b) return null; const t = b.innerText; b.click(); return t; })()`);
  await waitFor(async () => {
    const v = await cdp.eval(`(() => { const s = JSON.parse(localStorage.getItem('weidan-state-v1') || '{}'); const t = (s.tasks || [])[0] || {}; return { n: (t.versions || []).length, v2: (t.versions || [])[1] || null, st: t.status }; })()`);
    return v.n >= 2 ? v : false;
  }, { timeout: 20000, interval: 400, label: '图文入库 v2' });
  await sleep(700);
  const stB = await readState();
  const tB = stB.tasks[0];
  const ver2 = tB.versions[1] || {};
  const g2 = (ver2.files || [])[0] || {};
  const absG2 = g2.relPath ? path.join(wsDir, g2.relPath) : '';
  const bufG2 = absG2 && fs.existsSync(absG2) ? fs.readFileSync(absG2) : null;
  const dimsG2 = pngDims(bufG2);
  check('B8 「入库为 v2」：订单交付/WD-E2E-002/主图与海报/v2/ 生成 PNG，meta.mode=graphic / 模板 / 尺寸', ver2.n === 2 && ver2.meta && ver2.meta.mode === 'graphic' && ver2.meta.ai === true && /^订单交付\/WD-E2E-002\/主图与海报\/v2\/.+\.png$/.test(g2.relPath || '') && !!dimsG2 && dimsG2.width === ver2.meta.width && dimsG2.height === ver2.meta.height,
    `${g2.relPath} · button=${gBefore} · meta=${JSON.stringify(ver2.meta)} · dims=${dimsG2 ? dimsG2.width + 'x' + dimsG2.height : 'null'} · status=${tB.status}`);
  if (bufG2) fs.writeFileSync(path.join(sampleDir, 'version_v2.png'), bufG2);

  /* ---------- C 自由分镜整片 ≤ 上限 → 一次直出（1 段） ---------- */
  const freeId = sbFree.id;
  await cdp.eval(`(() => {
    const sel = document.querySelector('#stuTask');
    sel.value = ${JSON.stringify(freeId)};
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await waitFor(() => cdp.eval(`(() => {
    const sel = document.querySelector('#stuTask');
    const h = document.querySelector('.studio .card h3');
    return sel && sel.value === ${JSON.stringify(freeId)} && h && /自由分镜/.test(h.innerText || '') && !!document.querySelector('#sbOneClick');
  })()`), { timeout: 15000, label: '切到自由分镜' });
  const planC = await cdp.eval(`(() => {
    const cards = Array.from(document.querySelectorAll('.studio .card'));
    const c = cards.find(x => /整片直出计划/.test(x.innerText || ''));
    return c ? c.innerText.replace(/\\s+/g, ' ') : '';
  })()`);
  check('C1 计划提示：合计 8 秒 → 1 段（一次直出）', /整片直出计划：合计 8 秒 → 1 段/.test(planC) && /段 1＝8s（2 镜）/.test(planC), planC.match(/整片直出计划[^·]*/)?.[0] || planC.slice(0, 140));

  if (await cdp.eval(`!!document.querySelector('#pipeBox [data-pipe-close]')`)) { await cdp.eval(`document.querySelector('#pipeBox [data-pipe-close]').click()`); await sleep(400); }
  const tC = Date.now();
  await cdp.eval(`document.querySelector('#sbOneClick').click()`);
  await waitFor(() => cdp.eval(`!!document.querySelector('#cmOk')`), { timeout: 15000, label: '自由分镜整片确认弹窗' });
  const cmC = await cdp.eval(`document.querySelector('#modalRoot .modal').innerText.replace(/\\s+/g, ' ')`);
  check('C2 确认弹窗：一次生成 1 段整片视频（约 8s）+ 引用 1 张产品参考图', /一次生成 1 段整片视频（约 8s/.test(cmC) && /每段引用 1 张产品参考图（@图1）/.test(cmC), cmC.slice(0, 180));
  await cdp.eval(`document.querySelector('#cmOk').click()`);
  await waitFor(async () => {
    const s = await cdp.eval(`(() => {
      const card = document.querySelector('#pipeBox .pipe-card');
      if (!card) return { state: 'none' };
      const err = card.querySelector('.pipe-err');
      const res = card.querySelector('.film-result');
      return { state: err ? 'err' : (res ? 'done' : 'run'), err: err ? err.innerText : '', label: (card.querySelector('.pipe-label') || {}).innerText || '' };
    })()`);
    if (s.state === 'err') { const e = new Error('自由分镜整片成片失败：' + s.err + ' | ' + s.label); e.fatal = true; throw e; }
    return s.state === 'done' ? s : false;
  }, { timeout: 180000, interval: 1200, label: 'C 自由分镜整片直出完成' });
  check('C3 自由分镜整片直出跑完', true, Math.round((Date.now() - tC) / 1000) + 's');
  await sleep(1500);
  const stC = await readState();
  const fC = (stC.freeStoryboards || []).find((x) => x.id === freeId) || {};
  const filmC = fC.film || {};
  const metaC = filmC.meta || {};
  check('C4 自由分镜成片：1 段直出 / refs=1 / 存 素材库/成片/，不新增订单版本（仍为 2）',
    /^素材库\/成片\//.test(filmC.rel || '') && fs.existsSync(path.join(wsDir, filmC.rel || '')) && metaC.mode === 'whole' && metaC.segments === 1 && metaC.refs === 1 && (stC.tasks[0].versions || []).length === 2,
    `${filmC.rel} · meta=${JSON.stringify(metaC)} · versions=${(stC.tasks[0].versions || []).length}`);
  const lastSub = mock.arkSubmits[mock.arkSubmits.length - 1];
  const subC = lastSub ? lastSub.body : {};
  const imgC = ((subC.content || []).filter((p) => p.type === 'image_url'))[0];
  check('C5 这一次只提交 1 个视频任务：duration=8s + reference_image（第 1 帧不是 first_frame）', mock.arkSubmits.length === 3 && subC.duration === 8 && imgC && imgC.role === 'reference_image' && subC.ratio === '9:16', `submits=${mock.arkSubmits.length} dur=${subC.duration} role=${imgC && imgC.role}`);
  const prC = (filmC.rel && fs.existsSync(path.join(wsDir, filmC.rel))) ? await probeFile(path.join(wsDir, filmC.rel), ff.ffmpeg) : { ok: false };
  check('C6 自由分镜成片 ffprobe 可读（720×1280 + 音轨）', prC.ok && prC.width === 720 && prC.height === 1280 && prC.hasAudio, JSON.stringify({ dur: prC.duration, w: prC.width, h: prC.height, audio: prC.hasAudio }));

  /* ---------- C7 持久化：刷新后 refs / graphics 仍在 ---------- */
  await sleep(900);
  const disk = JSON.parse(fs.readFileSync(path.join(wsDir, '工作台数据.json'), 'utf8'));
  const dTask = disk.tasks[0] || {};
  const dSb = dTask.storyboard || {};
  check('C7 工作台数据.json 已写回：refs=1 / videoSegments=2 / graphics=5 / versions=2',
    (dSb.refs || []).length === 1 && (dSb.videoSegments || []).length === 2 && (dSb.graphics || []).length === 5 && (dTask.versions || []).length === 2,
    `refs=${(dSb.refs || []).length} segs=${(dSb.videoSegments || []).length} graphics=${(dSb.graphics || []).length} versions=${(dTask.versions || []).length}`);

  /* ---------- D wb:importFile（本机产品图 → 素材库/产品图） ---------- */
  const imp1 = await cdp.eval(`window.wbNative.importFile(${JSON.stringify(wsDir)}, ${JSON.stringify(mockImg)}, '素材库/产品图')`);
  const imp2 = await cdp.eval(`window.wbNative.importFile(${JSON.stringify(wsDir)}, ${JSON.stringify(mockImg)}, '素材库/产品图')`);
  check('D1 wb:importFile 复制本机图到 素材库/产品图/；同名同大小再次导入复用（existed=true）',
    imp1 && imp1.ok && imp1.relPath === '素材库/产品图/img.png' && fs.existsSync(path.join(wsDir, imp1.relPath)) && imp2 && imp2.ok && imp2.existed === true && imp2.relPath === imp1.relPath,
    `first=${JSON.stringify(imp1)} second=${JSON.stringify(imp2)}`);

  check('E1 页面运行期间 0 未捕获异常', pageErrors.length === 0, pageErrors.slice(0, 3).join(' || '));

  console.log('\n样本图已存（人工验货用）：' + sampleDir);
  const okAll = summarize();
  if (!okAll) process.exitCode = 1;
} catch (err) {
  console.error('E2E 异常中断：', (err && err.stack) || err);
  console.error('--- 应用日志（末尾）---\n' + appLog.join('').slice(-1500));
  summarize();
  process.exitCode = 1;
} finally {
  await cleanup();
}
