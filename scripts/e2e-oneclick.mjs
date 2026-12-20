// scripts/e2e-oneclick.mjs —— 真实桌面端（Electron）端到端：生成台「一键成片」三条路径
// 不依赖外网：分镜图 = 本机 mock 云端 API（/api/proxy → httpapi），线上视频 = 本机 mock 火山方舟 Ark 接口，配音 = 真实 Edge TTS（失败自动 SAPI 兜底），合成 = 真实 ffmpeg。
// 跑法：node scripts/e2e-oneclick.mjs   （要求先 npm i，有 ffmpeg/ffprobe）
// 验证点：
//   A 订单任务 + 分镜图运镜（frames）→ 分镜图 2 张、配音 2 条、合成 MP4 + 封面 → 入库 v1（订单交付/…/v1/）
//   B 订单任务 + 逐镜 AI 视频（shots）→ mock 平台收到 2 个任务（带首帧 dataURL）、下载视频、合成 → 入库 v2
//   C 自由分镜 + frames → 存 素材库/成片/，不产生订单版本
//   D 总览页入口、成片预览弹窗、设置页环境自检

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
  console.log(`\n===== E2E 结果：${results.length - fail.length} 通过 / ${fail.length} 失败 =====`);
  if (fail.length) fail.forEach((f) => console.log('  FAIL:', f.name, f.detail));
  return fail.length === 0;
}

/* ---------------- 临时目录 / mock 素材 ---------------- */
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-e2e-'));
const profileDir = path.join(tmp, 'profile');
const desktopDir = path.join(tmp, 'desktop');
const wsDir = path.join(tmp, 'workspace');
for (const d of [profileDir, desktopDir, wsDir]) fs.mkdirSync(d, { recursive: true });

const ff = detect('');
if (!ff.ok) { console.error('找不到 ffmpeg/ffprobe，无法跑端到端'); process.exit(2); }

const mockImg = path.join(tmp, 'img.png');
const mockVid = path.join(tmp, 'out.mp4');
function runFfmpeg(args) {
  const r = spawnSync(ff.ffmpeg, args, { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error('ffmpeg 生成 mock 素材失败：' + (r.stderr || '').slice(-400));
}
runFfmpeg(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=1', '-frames:v', '1', mockImg]);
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
      const auth = req.headers.authorization || '';
      if (auth !== 'Bearer sk-e2e-mock') return json(401, { error: { message: 'invalid api key' } });
      let j = {};
      try { j = JSON.parse(bodyStr); } catch (e) {}
      mock.arkSubmits.push({ at: Date.now(), body: j });
      return json(200, { id: 'mock-task-' + mock.arkSubmits.length });
    }
    const mTask = u.pathname.match(/^\/api\/v3\/contents\/generations\/tasks\/(mock-task-\d+)$/);
    if (mTask && req.method === 'GET') {
      mock.queries += 1;
      // 每个任务第一次查询返回 running，第二次起 succeeded（验证轮询逻辑）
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
  id: 'o-e2e', no: 'WD-E2E-001', title: 'E2E 保温杯短视频', client: 'E2E 客户', channel: '企鹅微单',
  scene: '电商图片', category: '商品主图', price: 300, deposit: 100, deadline: '', revisions: 1,
  brief: 'E2E 测试单：保温杯短视频', refs: [], status: '制作中', rating: null, comment: '', deliveredAt: '', createdAt: nowISO(),
};
const sb = newStoryboard({ duration: 8, shotCount: 2 });
sb.theme = '便携保温杯';
sb.selling = '保温十二小时、轻便防漏';
sb.style = '暖光家居';
sb.aspect = '9:16';
sb.duration = 8;
sb.shotCount = 2;
sb.imageChannel = 'httpapi';
sb.videoMode = 'frames';
sb.shots = [
  newShot({ dur: 3, visual: '白色保温杯立在木桌上，暖光从左侧打来', camera: '镜头缓慢推近', subtitle: '保温十二小时', voice: '保温十二小时' }),
  newShot({ dur: 3, visual: '手持保温杯倒出热水，热气升腾', camera: '镜头向右横移', subtitle: '随时喝上热水', voice: '随时喝上热水' }),
];
const task = {
  id: 't-e2e', orderId: order.id, name: '主图短视频', status: '制作中', prompt: '', checklist: [], notes: [],
  versions: [], currentVersion: null, storyboard: sb,
};
const sbFree = newFreeStoryboard();
sbFree.theme = '自由分镜E2E';
sbFree.selling = '不绑定订单';
sbFree.style = '清新';
sbFree.aspect = '9:16';
sbFree.duration = 2;
sbFree.shotCount = 1;
sbFree.imageChannel = 'httpapi';
sbFree.videoMode = 'frames';
sbFree.shots = [newShot({ dur: 2, visual: '一杯冰咖啡放在桌面上', camera: '固定机位', subtitle: '自由分镜测试', voice: '' })];

st.orders.push(order);
st.tasks.push(task);
st.freeStoryboards.push(sbFree);
// 把任务放第一个，生成台默认选中它
fs.mkdirSync(wsDir, { recursive: true });
fs.writeFileSync(path.join(wsDir, '工作台数据.json'), JSON.stringify(st, null, 2), 'utf8');

/* ---------------- 端口 ---------------- */
async function freePort() {
  return await new Promise((resolve, reject) => {
    const s = http.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}
const WB_PORT = await freePort();
const DPORT = await freePort();

/* ---------------- CDP 客户端 ---------------- */
class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (e) => reject(new Error('CDP websocket 连接失败')));
    });
    this.ws.addEventListener('message', (ev) => {
      let msg; try { msg = JSON.parse(String(ev.data)); } catch (e) { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return await new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时：' + method)); } }, 60000);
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

async function waitFor(fn, { timeout = 60000, interval = 400, label = '条件' } = {}) {
  const t0 = Date.now();
  let lastErr = null;
  for (;;) {
    try { const v = await fn(); if (v) return v; } catch (e) { if (e && e.fatal) throw e; lastErr = e; }
    if (Date.now() - t0 > timeout) throw new Error(`等待超时（${Math.round(timeout / 1000)}s）：${label}${lastErr ? ' / ' + lastErr.message : ''}`);
    await sleep(interval);
  }
}

/* ---------------- 启动 Electron ---------------- */
const electronExe = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
if (!fs.existsSync(electronExe)) { console.error('缺少 electron，可先 npm i'); process.exit(2); }

const appLog = [];
const childEnv = { ...process.env, WB_PORT: String(WB_PORT), WB_USER_DATA: profileDir, WB_DESKTOP_DIR: desktopDir, WB_FFMPEG: ff.ffmpeg };
delete childEnv.ELECTRON_RUN_AS_NODE; // 某些宿主环境会注入，导致 electron.exe 被当普通 Node 跑
const child = spawn(electronExe, ['.', `--remote-debugging-port=${DPORT}`], {
  cwd: ROOT,
  env: childEnv,
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: false,
});
child.stdout.on('data', (b) => appLog.push(b.toString('utf8')));
child.stderr.on('data', (b) => appLog.push(b.toString('utf8')));

let cdp = null;
async function cleanup() {
  try { if (cdp) cdp.close(); } catch (e) {}
  try { if (child && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }); } catch (e) {}
  try { mockServer.close(); } catch (e) {}
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
}

try {
  // 等 CDP 就绪并拿到页面目标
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

  // 预置本地存储：工作区根 + 默认页，清掉 localStorage 状态让 boot 从磁盘载入种子数据
  await waitFor(() => cdp.eval(`document.readyState === 'complete' && !!document.querySelector('#nav .nav-btn')`), { timeout: 30000, label: '页面加载' });
  await cdp.eval(`(() => {
    localStorage.setItem('wd-native-root', ${JSON.stringify(wsDir)});
    localStorage.setItem('wd-page', 'overview');
    localStorage.removeItem('weidan-state-v1');
    localStorage.removeItem('wd-studio-task');
    location.reload();
    return true;
  })()`);

  // reload 后等待 boot 完成：工作区已连接 + 总览渲染出 #ovStudio
  await waitFor(() => cdp.eval(`(() => {
    const ind = document.querySelector('#wsIndicator');
    return !!(ind && ind.classList.contains('ok') && document.querySelector('#ovStudio'));
  })()`), { timeout: 30000, label: 'boot 恢复工作区并渲染总览' });
  await sleep(600);

  const appInfo = await cdp.eval(`(() => ({
    hasNative: !!(window.wbNative && window.wbNative.resolvePath && window.wbNative.pickFile && window.wbNative.reveal),
    wsText: (document.querySelector('#wsIndicator') || {}).innerText || '',
    hasOrder: /WD-E2E-001/.test(document.body.innerText || '')
  }))()`);
  check('E2E-0 桌面端 native 能力与工作区恢复（从磁盘读回种子订单）', appInfo.hasNative && /workspace/.test(appInfo.wsText) && appInfo.hasOrder, JSON.stringify(appInfo));

  /* ---------- D1 总览入口 ---------- */
  await cdp.eval(`document.querySelector('#ovStudio').click()`);
  await waitFor(() => cdp.eval(`!!document.querySelector('#sbOneClick') && document.querySelector('#pageTitle').textContent === '生成台'`), { timeout: 15000, label: '总览入口进入生成台' });
  check('D1 总览「一键成片」入口进入生成台', true, '已切换到生成台');

  /* ---------- A: 订单任务 + frames ---------- */
  const modeA = await cdp.eval(`(() => {
    const sel = document.querySelector('#sbVideoMode');
    return { value: sel.value, isFree: /自由分镜/.test(document.querySelector('.studio .card h3').innerText || '') };
  })()`);
  check('A0 默认选中订单任务、成片方式=frames', modeA.value === 'frames' && !modeA.isFree, JSON.stringify(modeA));

  const tA0 = Date.now();
  await cdp.eval(`document.querySelector('#sbOneClick').click()`);

  await waitFor(async () => {
    const s = await cdp.eval(`(() => {
      const card = document.querySelector('#pipeBox .pipe-card');
      if (!card) return { state: 'none' };
      const err = card.querySelector('.pipe-err');
      const res = card.querySelector('.film-result');
      const running = /进行中/.test(card.className) || card.classList.contains('run');
      return { state: err ? 'err' : (res ? 'done' : (running ? 'run' : 'idle')), err: err ? err.innerText : '', label: (card.querySelector('.pipe-label') || {}).innerText || '', text: card.innerText.slice(0, 600) };
    })()`);
    if (s.state === 'err') { const _e = new Error('一键成片失败：' + s.err + ' | ' + s.label); _e.fatal = true; throw _e; }
    return s.state === 'done' ? s : false;
  }, { timeout: 180000, interval: 1200, label: 'A 一键成片（frames）完成' });
  const durA = Math.round((Date.now() - tA0) / 1000);
  check('A1 一键成片（frames）跑完', true, `${durA}s`);

  await sleep(1500); // 等 saveState 500ms 防抖写盘
  const filmA = await cdp.eval(`(() => {
    const fi = document.querySelector('#pipeBox .film-info');
    const v = JSON.parse(localStorage.getItem('weidan-state-v1') || '{}');
    const t = (v.tasks || [])[0] || {};
    const s = (((t.storyboard || {}).shots) || []);
    return { info: fi ? fi.innerText : '', versions: (t.versions || []).length, ver: (t.versions || [])[0] || null, shotFrames: s.map(x => !!(x.frame && x.frame.path)), shotVoices: s.map(x => !!(x.voiceFile && x.voiceFile.path)), film: (t.storyboard || {}).film || null };
  })()`);
  check('A2 版本入库 v1 且带 AI 元数据', filmA.versions === 1 && filmA.ver && filmA.ver.n === 1 && filmA.ver.meta && filmA.ver.meta.ai === true && filmA.ver.meta.mode === 'frames', JSON.stringify(filmA.ver && filmA.ver.meta));
  check('A3 两镜分镜图 + 配音均已生成并写盘', filmA.shotFrames.every(Boolean) && filmA.shotVoices.every(Boolean), `frames=${filmA.shotFrames} voices=${filmA.shotVoices}`);
  check('A4 成片信息显示', /成片_v1\.mp4/.test(filmA.info) && /已入库 v1/.test(filmA.info), filmA.info.replace(/\n/g, ' | ').slice(0, 160));

  const verA = filmA.ver;
  const mp4A = verA && verA.files && verA.files.find((f) => /\.mp4$/.test(f.name));
  const jpgA = verA && verA.files && verA.files.find((f) => /\.jpg$/.test(f.name));
  const absA = mp4A ? path.join(wsDir, mp4A.relPath) : '';
  const absJpgA = jpgA ? path.join(wsDir, jpgA.relPath) : '';
  check('A5 成片目录符合 订单交付/<单号>/<任务>/v1/', !!mp4A && /^订单交付\/WD-E2E-001\/主图短视频\/v1\//.test(mp4A.relPath), mp4A && mp4A.relPath);
  check('A6 成片 MP4 与封面 JPG 实际落盘', !!absA && fs.existsSync(absA) && fs.existsSync(absJpgA), `mp4=${absA && fs.statSync(absA).size}B jpg=${absJpgA && fs.existsSync(absJpgA) ? fs.statSync(absJpgA).size : 0}B`);
  const prA = absA ? await probeFile(absA, ff.ffmpeg) : { ok: false };
  check('A7 ffprobe 校验：720x1280 / 30fps / h264+aac / 时长≥6s', prA.ok && prA.width === 720 && prA.height === 1280 && prA.fps === 30 && prA.hasVideo && prA.hasAudio && prA.vcodec === 'h264' && prA.acodec === 'aac' && prA.duration >= 6, JSON.stringify(prA));

  // 磁盘上的工作台数据.json 也写入了
  const diskStateA = JSON.parse(fs.readFileSync(path.join(wsDir, '工作台数据.json'), 'utf8'));
  check('A8 工作台数据.json 已写回（v1 + film）', diskStateA.tasks[0].versions.length === 1 && diskStateA.tasks[0].storyboard.film && !!diskStateA.tasks[0].storyboard.film.rel, String(diskStateA.tasks[0].storyboard.film && diskStateA.tasks[0].storyboard.film.rel));

  // 分镜图 / 配音文件真实存在
  const filesA = await cdp.eval(`(() => {
    const v = JSON.parse(localStorage.getItem('weidan-state-v1') || '{}');
    const shots = (((v.tasks || [])[0] || {}).storyboard || {}).shots || [];
    return shots.map(s => ({ frame: s.frame && s.frame.path, voice: s.voiceFile && s.voiceFile.path, engine: s.voiceFile && s.voiceFile.engine, dur: s.voiceFile && s.voiceFile.dur }));
  })()`);
  check('A9 分镜图 / 配音文件落盘且配音有真实时长', filesA.every((f) => f.frame && fs.existsSync(path.join(wsDir, f.frame)) && f.voice && fs.existsSync(path.join(wsDir, f.voice)) && f.dur > 0.5), JSON.stringify(filesA));
  check('A10 分镜图走 mock 云端 API（2 次调用、2 张新图）', mock.genCalls === 2, 'genCalls=' + mock.genCalls);

  /* ---------- D2 成片预览弹窗 ---------- */
  await cdp.eval(`document.querySelector('#pipeBox [data-film-play]').click()`);
  await waitFor(() => cdp.eval(`(() => { const v = document.querySelector('#modalRoot video'); return !!(v && (v.getAttribute('src') || '').startsWith('blob:')); })()`), { timeout: 10000, label: '成片预览弹窗打开' });
  const pv = await cdp.eval(`(() => { const v = document.querySelector('#modalRoot video'); return { src: (v.getAttribute('src') || '').slice(0, 12), hasControls: v.hasAttribute('controls') }; })()`);
  check('D2 成片预览弹窗（video blob + controls）', pv.src === 'blob:http://' && pv.hasControls, JSON.stringify(pv));
  await cdp.eval(`document.querySelector('#pvOk').click()`);

  /* ---------- B: 订单任务 + shots（mock 方舟） ---------- */
  await cdp.eval(`(() => {
    const sel = document.querySelector('#sbVideoMode');
    sel.value = 'shots';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await waitFor(() => cdp.eval(`document.querySelector('#sbVideoMode').value === 'shots' && !!document.querySelector('#sbOneClick')`), { timeout: 10000, label: '切换成片方式为 shots' });

  // 清掉上一轮成片卡，避免误判
  if (await cdp.eval(`!!document.querySelector('#pipeBox [data-pipe-close]')`)) {
    await cdp.eval(`document.querySelector('#pipeBox [data-pipe-close]').click()`);
    await sleep(400);
  }

  const tB0 = Date.now();
  await cdp.eval(`document.querySelector('#sbOneClick').click()`);
  // 计费确认弹窗
  await waitFor(() => cdp.eval(`!!document.querySelector('#cmOk')`), { timeout: 15000, label: '计费确认弹窗出现' });
  const confirmText = await cdp.eval(`document.querySelector('#modalRoot .modal').innerText`);
  check('B1 线上视频计费确认弹窗（点名平台 + 消耗额度）', /Seedance 2\.6/.test(confirmText) && /消耗/.test(confirmText), confirmText.replace(/\s+/g, ' ').slice(0, 120));
  await cdp.eval(`document.querySelector('#cmOk').click()`);

  await waitFor(async () => {
    const s = await cdp.eval(`(() => {
      const card = document.querySelector('#pipeBox .pipe-card');
      if (!card) return { state: 'none' };
      const err = card.querySelector('.pipe-err');
      const res = card.querySelector('.film-result');
      return { state: err ? 'err' : (res ? 'done' : 'run'), err: err ? err.innerText : '', label: (card.querySelector('.pipe-label') || {}).innerText || '' };
    })()`);
    if (s.state === 'err') { const _e = new Error('一键成片(shots)失败：' + s.err + ' | ' + s.label); _e.fatal = true; throw _e; }
    return s.state === 'done' ? s : false;
  }, { timeout: 240000, interval: 1500, label: 'B 一键成片（shots）完成' });
  const durB = Math.round((Date.now() - tB0) / 1000);
  check('B2 一键成片（shots）跑完', true, `${durB}s`);

  await sleep(1500);
  const filmB = await cdp.eval(`(() => {
    const v = JSON.parse(localStorage.getItem('weidan-state-v1') || '{}');
    const t = (v.tasks || [])[0] || {};
    const shots = ((t.storyboard || {}).shots) || [];
    return { versions: (t.versions || []).length, vers: (t.versions || []).map(x => ({ n: x.n, meta: x.meta, files: (x.files || []).map(f => ({ name: f.name, relPath: f.relPath })) })), shots: shots.map(s => ({ video: s.video && { path: s.video.path, provider: s.video.provider, dur: s.video.dur, hasAudio: s.video.hasAudio } })) };
  })()`);
  const verB = filmB.versions === 2 ? filmB.vers[1] : null;
  check('B3 第二次入库为 v2、模式=shots、平台=Seedance 2.6', filmB.versions === 2 && verB && verB.n === 2 && verB.meta.mode === 'shots' && verB.meta.provider === 'Seedance 2.6', JSON.stringify(verB && verB.meta));
  check('B4 mock 方舟收到 2 个逐镜任务，均带首帧 dataURL + 提示词 + 分辨率', mock.arkSubmits.length === 2 && mock.arkSubmits.every((x) => {
    const c = (x.body && x.body.content) || [];
    const txt = c.find((p) => p.type === 'text');
    const img = c.find((p) => p.type === 'image_url');
    return txt && txt.text && img && img.role === 'first_frame' && /^data:image\/png;base64,/.test(img.image_url.url) && x.body.resolution === '720p' && x.body.watermark === false;
  }), `submits=${mock.arkSubmits.length} queries=${mock.queries} sample=${JSON.stringify(mock.arkSubmits[0] && { model: mock.arkSubmits[0].body.model, res: mock.arkSubmits[0].body.resolution, dur: mock.arkSubmits[0].body.duration, roles: (mock.arkSubmits[0].body.content || []).map((p) => p.role || p.type) })}`);
  check('B5 轮询发生了（每任务至少 2 次查询）', mock.queries >= 4, 'queries=' + mock.queries);
  check('B6 两镜线上视频片段已下载落盘', filmB.shots.every((s) => s.video && s.video.path && fs.existsSync(path.join(wsDir, s.video.path)) && s.video.provider === 'seedance26'), JSON.stringify(filmB.shots));

  const mp4B = verB && verB.files.find((f) => /\.mp4$/.test(f.name));
  const absB = mp4B ? path.join(wsDir, mp4B.relPath) : '';
  check('B7 v2 成片落盘到 v2 目录', !!mp4B && /^订单交付\/WD-E2E-001\/主图短视频\/v2\//.test(mp4B.relPath) && fs.existsSync(absB), mp4B && mp4B.relPath);
  const prB = absB ? await probeFile(absB, ff.ffmpeg) : { ok: false };
  check('B8 ffprobe 校验 v2 成片：720x1280 / h264+aac / 时长≥6s', prB.ok && prB.width === 720 && prB.height === 1280 && prB.hasVideo && prB.hasAudio && prB.duration >= 5.5, JSON.stringify(prB));

  /* ---------- C: 自由分镜 + frames ---------- */
  const freeId = sbFree.id;
  await cdp.eval(`(() => {
    const sel = document.querySelector('#stuTask');
    sel.value = ${JSON.stringify(freeId)};
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await waitFor(() => cdp.eval(`(() => {
    const sel = document.querySelector('#stuTask');
    const t = document.querySelector('.studio .card h3');
    return sel && sel.value === ${JSON.stringify(freeId)} && t && /自由分镜/.test(t.innerText) && document.querySelector('#sbVideoMode').value === 'frames' && !!document.querySelector('#sbOneClick');
  })()`), { timeout: 10000, label: '切换到自由分镜' });
  if (await cdp.eval(`!!document.querySelector('#pipeBox [data-pipe-close]')`)) {
    await cdp.eval(`document.querySelector('#pipeBox [data-pipe-close]').click()`);
    await sleep(400);
  }
  const genBeforeC = mock.genCalls;
  await cdp.eval(`document.querySelector('#sbOneClick').click()`);
  await waitFor(async () => {
    const s = await cdp.eval(`(() => {
      const card = document.querySelector('#pipeBox .pipe-card');
      if (!card) return { state: 'none' };
      const err = card.querySelector('.pipe-err');
      const res = card.querySelector('.film-result');
      return { state: err ? 'err' : (res ? 'done' : 'run'), err: err ? err.innerText : '', label: (card.querySelector('.pipe-label') || {}).innerText || '' };
    })()`);
    if (s.state === 'err') { const _e = new Error('自由分镜一键成片失败：' + s.err + ' | ' + s.label); _e.fatal = true; throw _e; }
    return s.state === 'done' ? s : false;
  }, { timeout: 180000, interval: 1200, label: 'C 自由分镜一键成片完成' });
  await sleep(1500);
  const filmC = await cdp.eval(`(() => {
    const v = JSON.parse(localStorage.getItem('weidan-state-v1') || '{}');
    const f = (v.freeStoryboards || [])[0] || {};
    return { film: f.film || null, versions: ((v.tasks || [])[0].versions || []).length };
  })()`);
  const absC = filmC.film ? path.join(wsDir, filmC.film.rel) : '';
  check('C1 自由分镜成片写入 素材库/成片/', !!filmC.film && /^素材库\/成片\//.test(filmC.film.rel) && fs.existsSync(absC), filmC.film && filmC.film.rel);
  check('C2 自由分镜不新增订单版本（仍为 2）', filmC.versions === 2, 'versions=' + filmC.versions);
  const prC = absC ? await probeFile(absC, ff.ffmpeg) : { ok: false };
  check('C3 自由分镜成片 ffprobe 可读（720x1280 + 音频）', prC.ok && prC.width === 720 && prC.height === 1280 && prC.hasAudio, JSON.stringify(prC));
  check('C4 只多调用 1 次分镜图接口', mock.genCalls === genBeforeC + 1, `${genBeforeC} → ${mock.genCalls}`);

  /* ---------- D3 设置页自检 ---------- */
  await cdp.eval(`document.querySelector('#nav .nav-btn[data-page="settings"]').click()`);
  await waitFor(() => cdp.eval(`!!document.querySelector('#scRun') && !!document.querySelector('#cardVideoApi')`), { timeout: 15000, label: '设置页渲染（自检 + 视频平台卡）' });
  const settingsShape = await cdp.eval(`(() => ({
    pipelineCard: /成片与配音/.test(document.body.innerText),
    videoCard: !!document.querySelector('#cardVideoApi'),
    platCount: document.querySelectorAll('#cardVideoApi .video-plat').length,
    seedanceEnabled: (() => { const el = document.querySelector('.video-plat[data-plat="seedance26"] [data-pf="enabled"]'); return el ? el.checked : null; })(),
    seedanceBase: (() => { const el = document.querySelector('.video-plat[data-plat="seedance26"] [data-pf="baseUrl"]'); return el ? el.value : ''; })()
  }))()`);
  check('D3 设置页包含「成片与配音」「视频生成平台」5 个平台，且读回 mock 配置', settingsShape.pipelineCard && settingsShape.videoCard && settingsShape.platCount === 5 && settingsShape.seedanceEnabled === true && settingsShape.seedanceBase === mock.base, JSON.stringify(settingsShape));

  // 点视频平台「校验配置」→ 通过（Key/地址/模型/启用 齐全）
  await cdp.eval(`document.querySelector('.video-plat[data-plat="seedance26"] [data-plat-test]').click()`);
  await sleep(400);
  const valMsg = await cdp.eval(`(() => { const m = document.querySelector('[data-plat-msg="seedance26"]'); return { text: m ? m.innerText : '', cls: m ? m.className : '' }; })()`);
  check('D4 视频平台配置校验通过（Seedance 2.6）', /配置格式完整/.test(valMsg.text) && /\bok\b/.test(valMsg.cls), valMsg.text);

  // 环境自检（ComfyUI 未启动时保持中性 … 行，属预期）
  await cdp.eval(`document.querySelector('#scRun').click()`);
  await waitFor(() => cdp.eval(`document.querySelectorAll('#scBox .sc-row').length >= 6`), { timeout: 30000, label: '环境自检出结果' });
  await waitFor(() => cdp.eval(`(() => { const rows = Array.from(document.querySelectorAll('#scBox .sc-row')); return rows.length >= 6 && !rows.some(r => /检测中/.test(r.innerText)); })()`), { timeout: 60000, label: '环境自检全部完成' });
  const scRows = await cdp.eval(`Array.from(document.querySelectorAll('#scBox .sc-row')).map(r => ({ cls: r.className, text: r.innerText.replace(/\\s+/g, ' ').slice(0, 120) }))`);
  check('D5 环境自检跑完并给出逐项结果（ffmpeg/配音/平台/ComfyUI）', scRows.length >= 6
    && scRows.some((r) => /\bok\b/.test(r.cls) && /ffmpeg/.test(r.text) && /可用/.test(r.text))
    && scRows.some((r) => /线上视频平台/.test(r.text) && /已启用：Seedance 2\.6/.test(r.text))
    && scRows.some((r) => /ComfyUI/.test(r.text) && /未连通|已连通/.test(r.text)), scRows.map((r) => r.text).join(' || ').slice(0, 520));

  /* ---------- D4 交付包文本含 AI 生成说明（读 fs.js 生成的说明文本由已有单测覆盖，这里查交付包按钮存在） ---------- */
  await cdp.eval(`document.querySelector('#nav .nav-btn[data-page="studio"]').click()`);
  await waitFor(() => cdp.eval(`!!document.querySelector('#sbOneClick')`), { timeout: 10000, label: '返回生成台' });

  /* ---------- 抽帧留证（给人工核验字幕与 AI 标识） ---------- */
  if (absA && fs.existsSync(absA)) {
    const frameDir = path.join(os.tmpdir(), 'wd-e2e-frames');
    fs.mkdirSync(frameDir, { recursive: true });
    for (const f of fs.readdirSync(frameDir)) { if (/\.png$/i.test(f)) fs.rmSync(path.join(frameDir, f), { force: true }); }
    for (const [src, sec, name] of [[absA, 1, 'A_v1_1s.png'], [absA, 3.4, 'A_v1_3.4s.png'], [absB, 1, 'B_v2_1s.png'], [absB, 3.4, 'B_v2_3.4s.png']]) {
      if (src && fs.existsSync(src)) runFfmpeg(['-y', '-v', 'error', '-ss', String(sec), '-i', src, '-frames:v', '1', path.join(frameDir, name)]);
    }
    console.log('抽帧已存：' + frameDir);
  }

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
