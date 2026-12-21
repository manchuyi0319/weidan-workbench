// app.js —— 微单工坊状态、渲染、事件
import * as FSA from './fs.js';
import { comfy } from './adapters/comfyui.js';
import { suggestInbox, nextVersionNo } from './adapters/inbox.js';
import { adapterById, availableAdapters } from './adapters/registry.js';
import { llmConfigured, llmCfg, writeStoryboard, polishShotPrompt, testConnection } from './adapters/llm.js';
import { ASPECTS, aspectSize, newShot, ensureStoryboard, totalDur, storyboardText, normalizeStoryboard, newFreeStoryboard } from './storyboard.js';
import { VIDEO_MODELS, modelInfo, guideOf, compileShot, compileStoryboard, lintPrompt } from './prompt-guides.js';
import {
  VIDEO_PROVIDERS, API_STYLES, providerDef, videoCfg, videoReady, readyProviders,
  pickVideoProvider, fitParams, validateVideoConfig, generateVideo,
} from './adapters/video.js';
import { getMediaStatus, ttsGenerate, probeMedia, startAssemble, waitAssemble, cancelAssemble } from './adapters/media.js';
import {
  ORDER_STATUS, TASK_STATUS, TASK_STATUS_COLOR, ORDER_STATUS_COLOR, SCENE_CATEGORIES,
  uid, nowISO, today, emptyState, normalizeState, nextOrderNo, safeName, templateOf,
  buildPrompt, buildContract, splitTasksFromDeliverables, copyText, esc, fmtSize, monthKey,
} from './store.js';

const LS_KEY = 'weidan-state-v1';

let state = normalizeState(JSON.parse(localStorage.getItem(LS_KEY) || 'null'));
let ws = { handle: null, status: 'none' }; // none | prompt | granted | denied
let page = 'overview';
const ui = {
  orderId: null,
  taskId: null,
  inboxList: null,
  inboxScanning: false,
  lineOrder: null,
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/* ============================== 基础 ============================== */

function toast(msg, err = false) {
  const wrap = $('#toast');
  const el = document.createElement('div');
  el.className = 'toast-item' + (err ? ' err' : '');
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; }, 2200);
  setTimeout(() => el.remove(), 2600);
}

let saveTimer = null;
function saveState({ immediate = false } = {}) {
  state.meta.updatedAt = nowISO();
  try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (e) {}
  clearTimeout(saveTimer);
  const write = async () => {
    if (!(ws.handle && ws.status === 'granted')) return;
    try {
      await FSA.writeJsonAt(ws.handle, '工作台数据.json', JSON.stringify(state, null, 2));
    } catch (e) {
      toast('写回 工作台数据.json 失败：' + e.message, true);
    }
  };
  if (immediate) return write();
  saveTimer = setTimeout(write, 500);
}

async function writeNow() {
  if (!(ws.handle && ws.status === 'granted')) return;
  await FSA.writeJsonAt(ws.handle, '工作台数据.json', JSON.stringify(state, null, 2));
}

function wsLabel() {
  if (ws.status === 'granted' && ws.handle) return ws.handle.name || '工作区';
  if (ws.handle && ws.status !== 'none') return (ws.handle.name || '工作区') + '（待授权）';
  return '';
}

function updateWsIndicator() {
  const el = $('#wsIndicator');
  el.classList.remove('ok', 'warn');
  if (ws.status === 'granted') { el.classList.add('ok'); el.textContent = '● 工作区已连接\n' + wsLabel(); }
  else if (ws.handle) { el.classList.add('warn'); el.textContent = '○ 工作区待授权\n' + wsLabel(); }
  else el.textContent = '○ 工作区未连接';
}

function modalOpen(html, wide = false) {
  const root = $('#modalRoot');
  root.innerHTML = `<div class="modal-root open"><div class="modal-mask" id="modalMask"></div><div class="modal ${wide ? 'wide' : ''}">${html}</div></div>`;
  const mask = $('#modalMask');
  if (mask) mask.addEventListener('click', modalClose);
  return $('.modal', root);
}

function modalClose() {
  $('#modalRoot').innerHTML = '';
}

function confirmModal(title, text, okText = '确定', danger = false) {
  return new Promise((resolve) => {
    const m = modalOpen(`
      <h2>${esc(title)}</h2>
      <div class="modal-sub">${esc(text || '')}</div>
      <div class="modal-actions">
        <button class="btn" id="cmCancel">取消</button>
        <button class="btn ${danger ? 'danger' : 'primary'}" id="cmOk">${esc(okText)}</button>
      </div>`);
    $('#cmCancel', m).onclick = () => { modalClose(); resolve(false); };
    $('#cmOk', m).onclick = () => { modalClose(); resolve(true); };
    const mask = $('#modalMask');
    if (mask) mask.addEventListener('click', () => resolve(false));
  });
}

const fmtMoney = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? '【待填】' : '¥' + Number(v));

function orderOf(task) { return state.orders.find(o => o.id === task.orderId); }
function tasksOf(orderId) { return state.tasks.filter(t => t.orderId === orderId); }
function taskById(id) { return state.tasks.find(t => t.id === id); }
function orderById(id) { return state.orders.find(o => o.id === id); }

/* ============================== 工作区 ============================== */

async function connectWorkspace() {
  try {
    const h = await FSA.pickWorkspace();
    ws.handle = h;
    ws.status = 'granted';
    await FSA.ensureStructure(h);
    const disk = await FSA.readJsonAt(h, '工作台数据.json');
    if (disk) {
      const ok = await confirmModal('载入工作区已有数据？', '该文件夹里已有 工作台数据.json。载入会覆盖当前浏览器里的数据；取消则用当前浏览器数据写回。', '载入');
      if (ok) state = normalizeState(disk);
      else await writeNow();
    } else {
      await writeNow();
    }
    state.settings.workspaceLabel = h.name || '';
    saveState();
    toast('工作区已连接：' + (h.name || ''));
    render();
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    toast('连接工作区失败：' + (e.message || e), true);
  }
}

async function restorePermission() {
  if (!ws.handle) return;
  const r = await FSA.requestWorkspacePermission(ws.handle);
  ws.status = r;
  if (r === 'granted') {
    await FSA.ensureStructure(ws.handle);
    const disk = await FSA.readJsonAt(ws.handle, '工作台数据.json');
    if (disk) state = normalizeState(disk);
    toast('工作区已恢复');
    render();
  } else {
    toast('未获得授权', true);
  }
}

/* ============================== 顶部 / 路由 ============================== */

const PAGE_META = {
  overview: ['总览', '一眼看清正在跑的单与待处理的事'],
  orders: ['订单', '接单、拆任务、复制履约单'],
  line: ['生产线', '任务看板：拖拽改变状态'],
  studio: ['生成台', '一键成片：DeepSeek 写分镜 → 逐镜出画面 → 配音 / 字幕 → 线上视频模型或本地运镜 → 合成 MP4 入库交付'],
  inbox: ['回收槽', '外部工具出稿 → 扫描 → 入库为版本'],
  assets: ['素材库', '产品图、logo、参考图、字体'],
  templates: ['模板与报价', '按品类预置交付物 / 工期 / 修改次数 / 验收清单'],
  works: ['能力与作品', '对齐企鹅微单口径的能力标签 + 作品集'],
  settings: ['设置', '工作区连接、工具链接、ComfyUI、应用更新、数据备份'],
};

function render() {
  $$('#nav .nav-btn').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  const meta = PAGE_META[page] || PAGE_META.overview;
  $('#pageTitle').textContent = meta[0];
  $('#pageSub').textContent = meta[1];
  updateWsIndicator();
  $('#banner').innerHTML = renderBanner();
  const bc = $('#btnConnect'); if (bc) bc.onclick = connectWorkspace;
  const br = $('#btnRestore'); if (br) br.onclick = restorePermission;

  $('#topActions').innerHTML = '';
  const view = $('#view');
  const map = {
    overview: renderOverview, orders: renderOrders, line: renderLine, studio: renderStudio, inbox: renderInbox,
    assets: renderAssets, templates: renderTemplates, works: renderWorks, settings: renderSettings,
  };
  map[page](view);
}

function renderBanner() {
  if (!FSA.fsSupported) return `<div class="banner">当前浏览器不支持 File System Access API（Chrome / Edge 才有），文件无法落盘，只能当纯记录用。</div>`;
  if (ws.status === 'granted') return '';
  if (ws.handle) return `<div class="banner">工作区「${esc(wsLabel())}」权限待恢复（浏览器重启后需重新授权一次）<button class="btn sm accent" id="btnRestore">恢复工作区</button></div>`;
  return `<div class="banner">还没连接工作区文件夹。数据现在只存在浏览器本地缓存，不会写进工作区。<button class="btn sm accent" id="btnConnect">选择工作区</button></div>`;
}

function go(p) { page = p; try { localStorage.setItem('wd-page', p); } catch (e) {} render(); }

/* ============================== 总览 ============================== */

function renderOverview(view) {
  const active = state.orders.filter(o => o.status !== '已完成' && o.status !== '已取消');
  const review = state.tasks.filter(t => t.status === '待审稿');
  const accept = state.tasks.filter(t => t.status === '待验收');
  const curM = monthKey(nowISO());
  const income = state.orders
    .filter(o => o.status === '已完成' && o.deliveredAt && monthKey(o.deliveredAt) === curM)
    .reduce((s, o) => s + (Number(o.price) || 0), 0);

  const pending = ui.inboxList ? ui.inboxList.filter(e => !state.inbox.processed[e.key]).length : null;

  const recent = [...state.orders].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')).slice(0, 6);
  const tools = (state.settings.tools || []).map(t => `<a class="btn sm" href="${esc(t.url)}" target="_blank" rel="noreferrer">${esc(t.name)} ↗</a>`).join('');

  view.innerHTML = `
    <div class="ov-film">
      <div>
        <b>一键成片</b>
        <span>写分镜 → 出画面 → 配音字幕 → 合成 MP4，在生成台点一次跑完全程。</span>
      </div>
      <button class="btn primary" id="ovStudio">▶ 去生成台一键成片</button>
    </div>
    <div class="grid stats">
      <div class="stat" data-goto="orders" style="cursor:pointer"><div class="k">进行中订单 →</div><div class="v">${active.length}<small>单</small></div></div>
      <div class="stat" data-goto="line" style="cursor:pointer"><div class="k">待审稿 →</div><div class="v">${review.length}<small>项</small></div></div>
      <div class="stat" data-goto="line" style="cursor:pointer"><div class="k">待验收 →</div><div class="v">${accept.length}<small>项</small></div></div>
      <div class="stat"><div class="k">本月已收</div><div class="v">¥${income}<small>元</small></div></div>
    </div>
    ${state.orders.length === 0 ? `
      <div class="empty">
        <b>还没有订单</b>
        直接去生成台出一支成片（不需要订单），或者新建一单 / 载入示例数据看看流程。
        <div class="row" style="justify-content:center;margin-top:12px">
          <button class="btn primary" id="ovStudio2">去生成台一键成片</button>
          <button class="btn" id="ovNew">新建订单</button>
          <button class="btn" id="ovSample">载入示例数据</button>
        </div>
      </div>` : `
      <div class="two-col">
        <div class="card">
          <h3>最近订单 <small>${state.orders.length} 单</small></h3>
          <table class="tbl">
            <thead><tr><th>编号</th><th>标题 / 品类</th><th>状态</th><th class="right">报价</th></tr></thead>
            <tbody>
              ${recent.map(o => `
                <tr data-order="${o.id}" style="cursor:pointer">
                  <td class="num nowrap">${esc(o.no)}</td>
                  <td>${esc(o.title || o.client || '未命名')}<div class="small muted">${esc(o.scene)} / ${esc(o.category)}</div></td>
                  <td><span class="badge" style="background:${ORDER_STATUS_COLOR[o.status] || '#888'}">${esc(o.status)}</span></td>
                  <td class="right num">${fmtMoney(o.price)}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
        <div class="stack">
          <div class="card">
            <h3>回收槽待处理</h3>
            <div class="row" style="justify-content:space-between">
              <div class="v" style="font-family:var(--serif);font-size:26px;font-weight:700">${pending === null ? '—' : pending}</div>
              <button class="btn sm" id="ovScan">扫描回收槽</button>
            </div>
            <p class="hint" style="margin:8px 0 0">把外部工具出稿丢进工作区 回收槽/ 文件夹，扫描后确认入库。</p>
          </div>
          <div class="card">
            <h3>快捷工具</h3>
            <div class="row">${tools || '<span class="muted small">还没有工具链接，去「设置」添加</span>'}</div>
          </div>
        </div>
      </div>`}
  `;

  const ovNew = $('#ovNew', view); if (ovNew) ovNew.onclick = openNewOrderModal;
  const ovSample = $('#ovSample', view); if (ovSample) ovSample.onclick = loadSample;
  const ovStudio = $('#ovStudio', view); if (ovStudio) ovStudio.onclick = () => go('studio');
  const ovStudio2 = $('#ovStudio2', view); if (ovStudio2) ovStudio2.onclick = () => go('studio');
  const ovScan = $('#ovScan', view); if (ovScan) ovScan.onclick = async () => { await scanInbox(); go('inbox'); };
  $$('tr[data-order]', view).forEach(tr => {
    tr.onclick = () => { ui.orderId = tr.dataset.order; page = 'orders'; render(); };
  });
  $$('.stat[data-goto]', view).forEach(el => { el.onclick = () => go(el.dataset.goto); });
}

function loadSample() {
  const tpl = templateOf(state, '电商图片', '商品主图');
  const no = nextOrderNo(state.orders);
  const order = {
    id: uid('o'), no, title: '示例：保温杯主图 5 张', client: '示例商家', channel: '企鹅微单',
    scene: '电商图片', category: '商品主图', price: null, deposit: null, deadline: '',
    revisions: null, brief: '示例需求原话：需要一套白底主图，突出保温效果，风格简洁。', refs: [],
    status: '制作中', rating: null, comment: '', deliveredAt: '', createdAt: nowISO(),
  };
  const task = {
    id: uid('t'), orderId: order.id, name: '商品主图', status: '待审稿',
    prompt: buildPrompt({ name: '商品主图' }, order, state),
    checklist: (tpl ? tpl.checklist : []).map(text => ({ text, done: false })),
    notes: [], versions: [], currentVersion: null,
  };
  state.orders.push(order); state.tasks.push(task);
  saveState(); recalcInboxPending(); render();
  toast('已载入示例订单 ' + no);
}

function recalcInboxPending() { /* 预留：总览读 ui.inboxList */ }

/* ============================== 订单 ============================== */

function renderOrders(view) {
  if (ui.orderId) return renderOrderDetail(view, ui.orderId);

  $('#topActions').innerHTML = `<button class="btn primary" id="btnNewOrder">新建订单</button>`;
  $('#btnNewOrder').onclick = openNewOrderModal;

  if (!state.orders.length) {
    view.innerHTML = `<div class="empty"><b>还没有订单</b>点右上角「新建订单」，或 去总览 载入示例数据。</div>`;
    return;
  }
  const list = [...state.orders].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  view.innerHTML = `
    <div class="row" style="margin-bottom:12px">
      <input class="input" id="odSearch" placeholder="搜编号 / 标题 / 客户 / 品类" style="max-width:300px" />
      <select class="input" id="odFilter" style="width:auto">
        <option value="">全部状态</option>
        ${ORDER_STATUS.map(s => `<option>${s}</option>`).join('')}
      </select>
      <span class="hint" id="odCount"></span>
    </div>
    <div class="stack order-list">
    ${list.map(o => {
      const ts = tasksOf(o.id);
      const hay = `${o.no} ${o.title || ''} ${o.client || ''} ${o.scene} ${o.category}`.toLowerCase();
      return `<div class="card order-row" data-order="${o.id}" data-hay="${esc(hay)}" data-st="${esc(o.status)}" style="cursor:pointer">
        <div>
          <div class="num">${esc(o.no)}</div>
          <div class="small muted">${esc(o.channel || '')}</div>
        </div>
        <div>
          <div class="title">${esc(o.title || '未命名订单')}</div>
          <div class="sub">${esc(o.scene)} / ${esc(o.category)} · 任务 ${ts.length} 项 · 交付 ${esc(o.deadline || '待定')}</div>
        </div>
        <div class="row">
          <span class="badge" style="background:${ORDER_STATUS_COLOR[o.status] || '#888'}">${esc(o.status)}</span>
          <span class="num">${fmtMoney(o.price)}</span>
        </div>
      </div>`;
    }).join('')}
    </div>`;
  const applyFilter = () => {
    const q = ($('#odSearch', view).value || '').trim().toLowerCase();
    const st = $('#odFilter', view).value;
    let shown = 0;
    $$('.order-row', view).forEach(el => {
      const ok = (!q || el.dataset.hay.includes(q)) && (!st || el.dataset.st === st);
      el.style.display = ok ? '' : 'none';
      if (ok) shown++;
    });
    $('#odCount', view).textContent = `显示 ${shown} / ${list.length} 单`;
  };
  $('#odSearch', view).oninput = applyFilter;
  $('#odFilter', view).onchange = applyFilter;
  applyFilter();
  $$('div[data-order]', view).forEach(el => { el.onclick = () => { ui.orderId = el.dataset.order; render(); }; });
}

function renderOrderDetail(view, id) {
  const o = orderById(id);
  if (!o) { ui.orderId = null; return renderOrders(view); }
  const ts = tasksOf(o.id);
  const tpl = templateOf(state, o.scene, o.category);

  $('#topActions').innerHTML = `
    <button class="btn" id="odBack">← 返回列表</button>
    <button class="btn" id="odContract">复制履约单</button>
    <button class="btn danger" id="odDel">删除订单</button>`;
  $('#odBack').onclick = () => { ui.orderId = null; render(); };
  $('#odContract').onclick = () => copyText(buildContract(o, ts, state), toast);
  $('#odDel').onclick = async () => {
    const ok = await confirmModal('删除订单', `删除 ${o.no} 及其 ${ts.length} 个任务记录？磁盘文件不会删除。`, '删除', true);
    if (!ok) return;
    state.orders = state.orders.filter(x => x.id !== o.id);
    state.tasks = state.tasks.filter(t => t.orderId !== o.id);
    ui.orderId = null; saveState(); render(); toast('已删除');
  };

  const deposit = o.deposit ?? (o.price !== null && o.price !== undefined && o.price !== '' ? Math.round(Number(o.price) * 0.3) : null);
  const rest = (o.price !== null && o.price !== undefined && o.price !== '' && deposit !== null) ? Number(o.price) - Number(deposit) : null;

  view.innerHTML = `
    <div class="stack">
      <div class="card">
        <div class="spread">
          <h3 style="margin:0">${esc(o.title || '未命名订单')} <small class="mono">${esc(o.no)}</small></h3>
          <select class="input" id="odStatus" style="width:auto">
            ${ORDER_STATUS.map(s => `<option ${s === o.status ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
        </div>
        <dl class="kv" style="margin-top:14px">
          <dt>需求方</dt><dd>${esc(o.client || '—')}</dd>
          <dt>渠道</dt><dd>${esc(o.channel || '—')}</dd>
          <dt>场景 / 品类</dt><dd>${esc(o.scene)} / ${esc(o.category)}</dd>
          <dt>报价 / 定金</dt><dd>${fmtMoney(o.price)} ${deposit !== null && deposit !== '' ? ' / 定金 ¥' + deposit + ' / 尾款 ¥' + rest : ''}</dd>
          <dt>工期 / 截止</dt><dd>${o.days ? o.days + ' 天 · ' : ''}${esc(o.deadline || '待定')}</dd>
          <dt>修改次数</dt><dd>${o.revisions !== null && o.revisions !== undefined && o.revisions !== '' ? o.revisions + ' 次' : '【待定】'}</dd>
          <dt>需求原话</dt><dd style="white-space:pre-wrap">${esc(o.brief || '—')}</dd>
        </dl>
      </div>

      <div class="card">
        <h3>交付物任务 <small>${ts.length} 项</small></h3>
        ${ts.length ? `<table class="tbl">
          <thead><tr><th>任务</th><th>状态</th><th>版本</th><th>当前版本</th><th></th></tr></thead>
          <tbody>${ts.map(t => {
            const cur = t.versions.find(v => v.id === t.currentVersion);
            return `<tr>
              <td>${esc(t.name)}</td>
              <td><span class="badge" style="background:${TASK_STATUS_COLOR[t.status] || '#888'}">${esc(t.status)}</span></td>
              <td class="num">${t.versions.length}</td>
              <td>${cur ? 'v' + cur.n : '—'}</td>
              <td class="right"><button class="btn sm" data-open-task="${t.id}">打开</button></td>
            </tr>`;
          }).join('')}</tbody>
        </table>` : `<div class="muted small">没有任务。删除订单重建成带交付物的订单即可自动拆任务。</div>`}
      </div>

      <div class="card">
        <h3>履约单 <small>复制后发到商单群 @小单</small></h3>
        <pre class="box">${esc(buildContract(o, ts, state))}</pre>
      </div>

      <div class="card">
        <h3>评价</h3>
        ${o.status === '已完成' ? `
          <div class="form-grid">
            <div class="field"><label>星级</label>
              <select class="input" id="odRating">${[0, 1, 2, 3, 4, 5].map(n => `<option value="${n}" ${Number(o.rating) === n ? 'selected' : ''}>${n === 0 ? '未评' : '★'.repeat(n)}</option>`).join('')}</select>
            </div>
            <div class="field"><label>完成日期</label><input class="input" type="date" id="odDeliverDate" value="${esc((o.deliveredAt || '').slice(0, 10) || today())}" /></div>
            <div class="field full"><label>评价内容</label><textarea class="input" id="odComment">${esc(o.comment || '')}</textarea></div>
          </div>
          <div class="row mt8"><button class="btn primary" id="odSaveEval">保存评价</button></div>
        ` : `<div class="muted small">订单状态改为「已完成」后可记评价。</div>`}
      </div>
    </div>
  `;

  $('#odStatus', view).onchange = (e) => {
    o.status = e.target.value;
    if (o.status === '已完成' && !o.deliveredAt) o.deliveredAt = nowISO();
    saveState(); render();
  };
  $$('[data-open-task]', view).forEach(b => { b.onclick = () => openTaskDrawer(b.dataset.openTask); });
  const saveEval = $('#odSaveEval', view);
  if (saveEval) saveEval.onclick = () => {
    o.rating = Number($('#odRating', view).value) || null;
    o.comment = $('#odComment', view).value.trim();
    const dv = $('#odDeliverDate', view).value;
    if (dv) o.deliveredAt = new Date(dv + 'T12:00:00').toISOString();
    saveState(); render(); toast('评价已保存');
  };
  void tpl;
}

/* -------- 新建订单 -------- */

function openNewOrderModal() {
  const scenes = Object.keys(SCENE_CATEGORIES);
  const m = modalOpen(`
    <h2>新建订单</h2>
    <div class="modal-sub">粘贴客户原话，选场景 / 品类，模板自动带入交付物与验收清单。</div>
    <div class="form-grid">
      <div class="field full"><label>客户原话 / 需求（从微信复制）</label><textarea class="input" id="noBrief" placeholder="把群里的需求原话粘贴进来"></textarea></div>
      <div class="field"><label>需求方称呼</label><input class="input" id="noClient" placeholder="如：张老板 / 小王" /></div>
      <div class="field"><label>订单标题 / 摘要</label><input class="input" id="noTitle" /></div>
      <div class="field"><label>渠道</label><select class="input" id="noChannel"><option>企鹅微单</option><option>其他</option></select></div>
      <div class="field"><label>业务场景</label><select class="input" id="noScene">${scenes.map(s => `<option>${s}</option>`).join('')}</select></div>
      <div class="field"><label>服务品类</label><select class="input" id="noCat"></select></div>
      <div class="field"><label>截止日期</label><input class="input" type="date" id="noDeadline" /></div>
      <div class="field full"><label>交付物（每行一项，保存时自动拆成任务）</label><textarea class="input" id="noDeliverables"></textarea></div>
      <div class="field"><label>报价（元，可空）</label><input class="input" id="noPrice" type="number" min="0" placeholder="平台定了再填" /></div>
      <div class="field"><label>定金（元，空 = 报价 30%）</label><input class="input" id="noDeposit" type="number" min="0" /></div>
      <div class="field"><label>工期（天，可空）</label><input class="input" id="noDays" type="number" min="1" /></div>
      <div class="field"><label>修改次数（可空）</label><input class="input" id="noRev" type="number" min="0" /></div>
    </div>
    <div class="modal-actions">
      <button class="btn" id="noCancel">取消</button>
      <button class="btn primary" id="noSave">创建订单</button>
    </div>`, true);

  const sceneSel = $('#noScene', m), catSel = $('#noCat', m);
  const fillCats = () => {
    const cats = SCENE_CATEGORIES[sceneSel.value] || [];
    catSel.innerHTML = cats.map(c => `<option>${c}</option>`).join('');
    fillFromTemplate();
  };
  const fillFromTemplate = () => {
    const tpl = templateOf(state, sceneSel.value, catSel.value);
    if (!tpl) return;
    $('#noDeliverables', m).value = tpl.deliverables || '';
    $('#noRev', m).value = tpl.revisions ?? '';
    $('#noDays', m).value = tpl.days ?? '';
    $('#noPrice', m).value = tpl.price ?? '';
    if (tpl.days) {
      const d = new Date(); d.setDate(d.getDate() + Number(tpl.days));
      const p = (n) => String(n).padStart(2, '0');
      $('#noDeadline', m).value = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    }
  };
  sceneSel.onchange = fillCats;
  catSel.onchange = fillFromTemplate;
  fillCats();
  $('#noCancel', m).onclick = modalClose;

  $('#noSave', m).onclick = () => {
    const brief = $('#noBrief', m).value.trim();
    const deliverables = $('#noDeliverables', m).value.trim();
    if (!brief && !deliverables) { toast('至少填需求原话或交付物', true); return; }
    const scene = sceneSel.value, category = catSel.value;
    const tpl = templateOf(state, scene, category);
    const priceRaw = $('#noPrice', m).value;
    const depRaw = $('#noDeposit', m).value;
    const daysRaw = $('#noDays', m).value;
    const revRaw = $('#noRev', m).value;

    const order = {
      id: uid('o'),
      no: nextOrderNo(state.orders),
      title: $('#noTitle', m).value.trim() || brief.slice(0, 18) || (scene + ' / ' + category),
      client: $('#noClient', m).value.trim(),
      channel: $('#noChannel', m).value,
      scene, category,
      price: priceRaw === '' ? null : Number(priceRaw),
      deposit: depRaw === '' ? null : Number(depRaw),
      days: daysRaw === '' ? null : Number(daysRaw),
      deadline: $('#noDeadline', m).value || '',
      revisions: revRaw === '' ? null : Number(revRaw),
      brief,
      refs: [],
      status: '待确认',
      rating: null, comment: '', deliveredAt: '',
      createdAt: nowISO(),
    };

    const rawNames = splitTasksFromDeliverables(deliverables, category);
    const names = (rawNames.length === 1 && tpl) ? [category] : rawNames;
    const tasks = names.map(name => {
      const t = {
        id: uid('t'), orderId: order.id, name, status: '待开始',
        prompt: '', checklist: (tpl ? tpl.checklist : []).map(text => ({ text, done: false })),
        notes: [], versions: [], currentVersion: null,
      };
      t.prompt = buildPrompt(t, order, state);
      return t;
    });

    state.orders.push(order);
    state.tasks.push(...tasks);
    saveState();
    modalClose();
    ui.orderId = order.id;
    page = 'orders';
    render();
    toast('已创建 ' + order.no + '，拆出 ' + tasks.length + ' 个任务');
  };
}

/* ============================== 生产线（看板） ============================== */

function renderLine(view) {
  const opts = state.orders.map(o => `<option value="${o.id}" ${ui.lineOrder === o.id ? 'selected' : ''}>${esc(o.no)} · ${esc(o.title || o.category)}</option>`).join('');
  $('#topActions').innerHTML = `
    <select class="input" id="lnOrder" style="width:auto">
      <option value="">全部订单</option>${opts}
    </select>
    <button class="btn" id="lnReload">刷新</button>`;
  $('#lnReload').onclick = render;
  $('#lnOrder').onchange = (e) => { ui.lineOrder = e.target.value || null; render(); };

  if (!state.tasks.length) {
    view.innerHTML = `<div class="empty"><b>生产线是空的</b>先新建订单，交付物会自动拆成任务卡片。</div>`;
    return;
  }
  const tasks = ui.lineOrder ? state.tasks.filter(t => t.orderId === ui.lineOrder) : state.tasks;
  view.innerHTML = `<div class="kanban">
    ${TASK_STATUS.map(st => {
      const list = tasks.filter(t => t.status === st);
      return `<div class="kcol" data-status="${st}">
        <div class="kcol-head"><span>${st}</span><span class="cnt">${list.length}</span></div>
        ${list.map(t => {
          const o = orderOf(t) || {};
          const cur = t.versions.find(v => v.id === t.currentVersion);
          return `<div class="kcard" draggable="true" data-task="${t.id}" style="border-left-color:${TASK_STATUS_COLOR[st]}">
            <div class="no">${esc(o.no || '')}</div>
            <div class="nm">${esc(t.name)}</div>
            <div class="meta"><span>v${cur ? cur.n : 0}</span><span>${(t.notes || []).length ? '要点 ' + t.notes.length : ''}</span></div>
          </div>`;
        }).join('')}
      </div>`;
    }).join('')}
  </div>`;

  $$('.kcard', view).forEach(card => {
    card.ondragstart = (e) => {
      e.dataTransfer.setData('text/plain', card.dataset.task);
      e.dataTransfer.effectAllowed = 'move';
    };
    card.onclick = () => openTaskDrawer(card.dataset.task);
  });
  $$('.kcol', view).forEach(col => {
    col.ondragover = (e) => { e.preventDefault(); col.classList.add('over'); };
    col.ondragleave = () => col.classList.remove('over');
    col.ondrop = (e) => {
      e.preventDefault(); col.classList.remove('over');
      const id = e.dataTransfer.getData('text/plain');
      const t = taskById(id);
      if (!t) return;
      t.status = col.dataset.status;
      saveState(); render();
      toast(`「${t.name}」→ ${t.status}`);
    };
  });
}

/* ============================== 任务抽屉 ============================== */

function openTaskDrawer(taskId) {
  ui.taskId = taskId;
  $('#drawer').classList.add('open');
  $('#drawer').setAttribute('aria-hidden', 'false');
  renderDrawer();
}

function closeTaskDrawer() {
  ui.taskId = null;
  $('#drawer').classList.remove('open');
  $('#drawer').setAttribute('aria-hidden', 'true');
  $('#drawerPanel').innerHTML = '';
  refreshCurrentPage();
}

function refreshCurrentPage() {
  if (page === 'line' || page === 'orders' || page === 'overview' || page === 'inbox') render();
}

function renderDrawer() {
  const panel = $('#drawerPanel');
  if (!ui.taskId) return;
  const t = taskById(ui.taskId);
  if (!t) return closeTaskDrawer();
  const o = orderOf(t);
  const cur = t.versions.find(v => v.id === t.currentVersion);

  panel.innerHTML = `
    <div class="drawer-head">
      <div>
        <h2>${esc(t.name)}</h2>
        <div class="sub">${esc(o ? o.no + ' · ' + (o.title || '') : '')}</div>
      </div>
      <button class="btn sm" id="dwClose">关闭</button>
    </div>
    <div class="drawer-body">
      <div class="drawer-sec">
        <h4>状态</h4>
        <select class="input" id="dwStatus">
          ${TASK_STATUS.map(s => `<option ${s === t.status ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
      </div>

      <div class="drawer-sec">
        <h4>提示词 <span class="hint" style="text-transform:none;letter-spacing:0">可编辑，改完点保存</span></h4>
        <textarea class="input" id="dwPrompt" style="min-height:170px">${esc(t.prompt || '')}</textarea>
        <div class="row mt8">
          <button class="btn sm" id="dwCopyPrompt">复制提示词</button>
          <button class="btn sm" id="dwSavePrompt">保存提示词</button>
          <button class="btn sm" id="dwRegenPrompt">按模板重置</button>
        </div>
        <div class="row mt8">
          <button class="btn sm accent" id="dwStudio">去生成台做分镜</button>
          <span class="hint">${t.storyboard && t.storyboard.shots && t.storyboard.shots.length ? '已有 ' + t.storyboard.shots.length + ' 镜分镜（' + esc(modelInfo(t.storyboard.model).name) + '）' : '一键成片：DeepSeek 写分镜 → 逐镜出画面 → 编译视频提示词'}</span>
        </div>
      </div>

      <div class="drawer-sec">
        <h4>生成并入库 <span class="hint" style="text-transform:none;letter-spacing:0">本地 ComfyUI / 云端 API</span></h4>
        <div class="form-grid">
          <div class="field full"><label>输出通道</label>
            <select class="input" id="dwChannel">
              ${availableAdapters(state).map(a => `<option value="${a.id}" ${a.id === (localStorage.getItem('wd-channel') || 'comfyui') ? 'selected' : ''}>${esc(a.label)}${a.kind === 'local' ? '（本机 · 3198）' : '（云端配置）'}</option>`).join('')}
            </select>
          </div>
          <div class="field"><label>宽</label><input class="input" id="dwW" type="number" value="${state.settings.comfy.defaultWidth || 1024}" /></div>
          <div class="field"><label>高</label><input class="input" id="dwH" type="number" value="${state.settings.comfy.defaultHeight || 1024}" /></div>
          <div class="field"><label>张数（1–4）</label><input class="input" id="dwCount" type="number" min="1" max="4" value="1" /></div>
          <div class="field"><label>种子（空 = 随机）</label><input class="input" id="dwSeed" type="number" placeholder="随机" /></div>
        </div>
        <div class="row mt8">
          <button class="btn accent" id="dwGen">生成并入库</button>
          <button class="btn sm" id="dwHealth">测连通</button>
          <span class="gen-status" id="dwGenStatus"></span>
        </div>
        <p class="hint mt8">用上方提示词作正向提示；负向固定：水印、文字变形、多余手指、低清晰度。结果写入工作区新版本（需已连接工作区）。云端 API 在「设置 → 云端 API」配置，未启用时不出现在通道里。</p>
      </div>

      <div class="drawer-sec">
        <h4>验收清单 <span class="hint" style="text-transform:none;letter-spacing:0">不强制全勾</span></h4>
        <div id="dwChecklist">
          ${(t.checklist || []).map((c, i) => `
            <label class="ck-row ${c.done ? 'done' : ''}">
              <input type="checkbox" data-ck="${i}" ${c.done ? 'checked' : ''} />
              <span>${esc(c.text)}</span>
            </label>`).join('') || '<div class="muted small">没有清单</div>'}
        </div>
        <div class="row mt8">
          <button class="btn" id="dwDeliver">完成并生成交付包</button>
          <button class="btn sm" id="dwCopyNote">复制交付说明</button>
        </div>
      </div>

      <div class="drawer-sec">
        <h4>修改要点</h4>
        <div class="row">
          <input class="input" id="dwNoteInput" placeholder="录一条审稿修改要点" style="flex:1" />
          <button class="btn sm" id="dwNoteAdd">添加</button>
        </div>
        <div id="dwNotes" class="mt8">
          ${(t.notes || []).map((n, i) => `
            <div class="note-row ${n.done ? 'done' : ''}">
              <input type="checkbox" data-note="${i}" ${n.done ? 'checked' : ''} />
              <span style="flex:1">${esc(n.text)} <span class="hint">${esc((n.createdAt || '').slice(0, 10))}</span></span>
              <button class="btn sm ghost" data-note-del="${i}">删</button>
            </div>`).join('') || '<div class="muted small">还没有修改要点</div>'}
        </div>
      </div>

      <div class="drawer-sec">
        <h4>版本 <span class="hint" style="text-transform:none;letter-spacing:0">${t.versions.length} 个</span></h4>
        <div id="dwVersions">
          ${t.versions.length ? t.versions.slice().reverse().map(v => `
            <div class="ver-item ${v.id === t.currentVersion ? 'cur' : ''}">
              <div class="ver-head">
                <span class="ver-title">v${v.n} <span class="hint" style="font-family:var(--sans);font-weight:400">${esc(v.note || '')}</span></span>
                <span class="row">
                  ${v.id === t.currentVersion ? '<span class="badge soft">当前</span>' : `<button class="btn sm" data-ver-cur="${v.id}">设为当前</button>`}
                  <button class="btn sm" data-ver-work="${v.id}">设为作品</button>
                  <button class="btn sm danger" data-ver-del="${v.id}">删除</button>
                </span>
              </div>
              <div class="ver-files">
                ${v.files.length ? v.files.map(f => `
                  <span class="file-chip" data-preview="${esc(f.relPath)}" title="${esc(f.relPath)}">
                    ${f.thumb ? `<img src="${f.thumb}" alt="" />` : ''}
                    <span>${esc(f.name)}</span><span class="hint">${fmtSize(f.size)}</span>
                  </span>`).join('') : '<span class="hint">无文件</span>'}
              </div>
            </div>`).join('') : '<div class="muted small">还没有版本。从回收槽入库、上传文件或 ComfyUI 生成。</div>'}
        </div>
        <div class="row mt8">
          <button class="btn sm" id="dwUpload">上传已有文件为新版本</button>
          <input type="file" id="dwUploadInput" multiple hidden />
        </div>
      </div>
    </div>
  `;

  $('#dwClose', panel).onclick = closeTaskDrawer;
  $('#dwStatus', panel).onchange = (e) => { t.status = e.target.value; saveState(); renderDrawer(); refreshCurrentPage(); };

  $('#dwCopyPrompt', panel).onclick = () => copyText($('#dwPrompt', panel).value, toast);
  $('#dwStudio', panel).onclick = () => { studioSetTask(t.id); studio.msgs = {}; closeTaskDrawer(); go('studio'); };
  $('#dwSavePrompt', panel).onclick = () => { t.prompt = $('#dwPrompt', panel).value; saveState(); toast('提示词已保存'); };
  $('#dwRegenPrompt', panel).onclick = () => {
    t.prompt = buildPrompt(t, o, state);
    saveState(); renderDrawer(); toast('已按模板重置');
  };

  const statusEl = $('#dwGenStatus', panel);
  const setGenStatus = (txt, cls = '') => { statusEl.textContent = txt; statusEl.className = 'gen-status ' + cls; };
  const chSel = $('#dwChannel', panel);
  const getAdapter = () => adapterById(chSel.value);
  chSel.onchange = () => { localStorage.setItem('wd-channel', chSel.value); setGenStatus(''); };

  $('#dwHealth', panel).onclick = async () => {
    setGenStatus('检查中…');
    try {
      const r = await getAdapter().health(state);
      setGenStatus('可用：' + ((r && r.devices) || []).join(' / '), 'ok');
    } catch (e) { setGenStatus(e.message, 'err'); }
  };

  $('#dwGen', panel).onclick = async () => {
    if (ws.status !== 'granted' || !ws.handle) { toast('先连接工作区文件夹', true); return; }
    const adp = getAdapter();
    const btn = $('#dwGen', panel);
    btn.disabled = true;
    const prompt = $('#dwPrompt', panel).value.trim();
    const width = Number($('#dwW', panel).value) || 1024;
    const height = Number($('#dwH', panel).value) || 1024;
    const count = Math.max(1, Math.min(4, Number($('#dwCount', panel).value) || 1));
    const seedVal = $('#dwSeed', panel).value;
    const seed = seedVal === '' ? undefined : Number(seedVal);
    try {
      const results = await adp.generate({
        state, prompt, negative: '水印, 文字变形, 多余手指, 低清晰度', width, height, count, seed,
        onStatus: (txt) => setGenStatus(txt),
      });
      setGenStatus('写入工作区…');
      const n = nextVersionNo(t);
      const relDir = `订单交付/${safeName(o.no)}/${safeName(t.name)}/v${n}`;
      const files = [];
      let i = 1;
      for (const r of results) {
        const blob = r.blob;
        const ext = r.ext || 'png';
        const type = blob.type || ('image/' + (ext === 'jpg' ? 'jpeg' : ext));
        const fname = `${safeName(o.no)}_${safeName(t.name)}_v${n}_${i}.${ext}`;
        await FSA.writeFileAt(ws.handle, `${relDir}/${fname}`, blob);
        const thumb = await FSA.makeThumb(new File([blob], fname, { type }));
        files.push({ id: uid('f'), name: fname, size: blob.size, type, relPath: `${relDir}/${fname}`, thumb });
        i++;
      }
      t.versions.push({ id: uid('v'), n, files, note: (adp.label || '生成') + ' 生成', createdAt: nowISO() });
      t.currentVersion = t.versions[t.versions.length - 1].id;
      if (['待开始', '制作中', '改稿中'].includes(t.status)) t.status = '待审稿';
      saveState();
      renderDrawer();
      refreshCurrentPage();
      toast(`已生成 v${n}（${files.length} 张）`);
    } catch (e) {
      setGenStatus(e.message || String(e), 'err');
      btn.disabled = false;
    }
  };

  $$('[data-ck]', panel).forEach(cb => {
    cb.onchange = () => {
      t.checklist[Number(cb.dataset.ck)].done = cb.checked;
      cb.closest('.ck-row')?.classList.toggle('done', cb.checked);
      saveState();
    };
  });

  $('#dwDeliver', panel).onclick = async () => {
    if (ws.status !== 'granted' || !ws.handle) { toast('先连接工作区文件夹', true); return; }
    if (!t.versions.length) { toast('还没有版本，先入库或上传文件', true); return; }
    const unchecked = (t.checklist || []).filter(c => !c.done).length;
    if (unchecked) {
      const ok = await confirmModal('还有未勾选的验收项', `验收清单还有 ${unchecked} 项没勾（可继续）。确认生成交付包？`, '仍然生成');
      if (!ok) return;
    }
    try {
      const dir = await FSA.buildDeliveryPack(ws.handle, o, t);
      t.status = '已完成';
      const allDone = tasksOf(o.id).every(x => x.status === '已完成');
      if (allDone) {
        o.status = '已完成';
        if (!o.deliveredAt) o.deliveredAt = nowISO();
      }
      saveState();
      renderDrawer(); refreshCurrentPage();
      toast('交付包已生成：' + dir);
    } catch (e) { toast('生成交付包失败：' + e.message, true); }
  };

  $('#dwCopyNote', panel).onclick = () => {
    const curV = t.versions.find(v => v.id === t.currentVersion) || t.versions[t.versions.length - 1];
    if (!curV) { toast('还没有版本，复制不了交付说明', true); return; }
    copyText(FSA.deliveryNoteText(o, t, curV), toast);
  };

  $('#dwNoteAdd', panel).onclick = () => {
    const inp = $('#dwNoteInput', panel);
    const txt = inp.value.trim();
    if (!txt) return;
    t.notes = t.notes || [];
    t.notes.push({ text: txt, done: false, createdAt: nowISO() });
    saveState(); renderDrawer();
  };
  $('#dwNoteInput', panel).onkeydown = (e) => { if (e.key === 'Enter') $('#dwNoteAdd', panel).click(); };
  $$('[data-note]', panel).forEach(cb => {
    cb.onchange = () => {
      t.notes[Number(cb.dataset.note)].done = cb.checked;
      cb.closest('.note-row')?.classList.toggle('done', cb.checked);
      saveState();
    };
  });
  $$('[data-note-del]', panel).forEach(b => {
    b.onclick = () => { t.notes.splice(Number(b.dataset.noteDel), 1); saveState(); renderDrawer(); };
  });

  $$('[data-ver-cur]', panel).forEach(b => {
    b.onclick = () => { t.currentVersion = b.dataset.verCur; saveState(); renderDrawer(); };
  });
  $$('[data-ver-del]', panel).forEach(b => {
    b.onclick = async () => {
      const v = t.versions.find(x => x.id === b.dataset.verDel);
      const ok = await confirmModal('删除版本记录', `删除 v${v.n} 的记录？磁盘文件不会删除。`, '删除', true);
      if (!ok) return;
      t.versions = t.versions.filter(x => x.id !== v.id);
      if (t.currentVersion === v.id) t.currentVersion = t.versions.length ? t.versions[t.versions.length - 1].id : null;
      saveState(); renderDrawer(); refreshCurrentPage();
    };
  });
  $$('[data-ver-work]', panel).forEach(b => {
    b.onclick = async () => {
      const v = t.versions.find(x => x.id === b.dataset.verWork);
      if (!v) return;
      let cover = '';
      const first = v.files.find(f => f.thumb) || v.files[0];
      if (first && first.thumb) cover = first.thumb;
      else if (first && ws.status === 'granted') {
        try { const file = await FSA.readFileAt(ws.handle, first.relPath); cover = (await FSA.makeThumb(file)) || ''; } catch (e) {}
      }
      state.works.unshift({
        id: uid('w'), title: `${o.category} · v${v.n}`, scene: o.scene, category: o.category,
        cover, note: `来自订单 ${o.no} / ${t.name} / v${v.n}`, source: 'version', createdAt: nowISO(),
      });
      saveState(); toast('已设为作品');
    };
  });

  $('#dwUpload', panel).onclick = () => $('#dwUploadInput', panel).click();
  $('#dwUploadInput', panel).onchange = async (e) => {
    const fs = Array.from(e.target.files || []);
    if (!fs.length) return;
    if (ws.status !== 'granted' || !ws.handle) { toast('先连接工作区文件夹', true); return; }
    try {
      const n = nextVersionNo(t);
      const relDir = `订单交付/${safeName(o.no)}/${safeName(t.name)}/v${n}`;
      const files = [];
      for (const file of fs) {
        const fname = safeName(file.name);
        await FSA.writeFileAt(ws.handle, `${relDir}/${fname}`, file);
        const thumb = await FSA.makeThumb(file);
        files.push({ id: uid('f'), name: fname, size: file.size, type: file.type || '', relPath: `${relDir}/${fname}`, thumb });
      }
      t.versions.push({ id: uid('v'), n, files, note: '手动上传', createdAt: nowISO() });
      t.currentVersion = t.versions[t.versions.length - 1].id;
      if (['待开始', '制作中', '改稿中'].includes(t.status)) t.status = '待审稿';
      saveState(); renderDrawer(); refreshCurrentPage(); toast('已上传为 v' + n);
    } catch (err) { toast('上传失败：' + err.message, true); }
  };

  $$('[data-preview]', panel).forEach(chip => {
    chip.onclick = () => previewFile(chip.dataset.preview);
  });
}

async function previewFile(relPath) {
  if (ws.status !== 'granted' || !ws.handle) { toast('未连接工作区，无法读取文件', true); return; }
  try {
    const file = await FSA.readFileAt(ws.handle, relPath);
    const url = URL.createObjectURL(file);
    const type = file.type || '';
    const isImg = type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(relPath);
    const isVid = type.startsWith('video/') || /\.(mp4|mov|webm|m4v)$/i.test(relPath);
    const isAud = type.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|aac)$/i.test(relPath);
    const m = modalOpen(`
      <h2>${esc(relPath.split('/').pop())}</h2>
      <div class="modal-sub mono">${esc(relPath)} · ${fmtSize(file.size)}</div>
      ${isImg ? `<img src="${url}" style="max-width:100%;border-radius:8px;border:1px solid var(--line)" />`
        : isVid ? `<video src="${url}" controls autoplay playsinline style="max-width:100%;max-height:70vh;border-radius:8px;background:#000"></video>`
        : isAud ? `<audio src="${url}" controls autoplay style="width:100%"></audio>`
        : `<div class="muted">该文件类型不支持预览。<button class="btn sm" id="pvReveal">在文件夹中显示</button></div>`}
      <div class="modal-actions">${isVid || isImg ? `<button class="btn sm" id="pvReveal">在文件夹中显示</button>` : ''}<button class="btn" id="pvOk">关闭</button></div>`, true);
    const rv = $('#pvReveal', m);
    if (rv) rv.onclick = () => { FSA.revealAt(ws.handle, relPath); };
    $('#pvOk', m).onclick = () => {
      const v = $('video', m); if (v) v.pause();
      const a = $('audio', m); if (a) a.pause();
      URL.revokeObjectURL(url); modalClose();
    };
  } catch (e) { toast('读取失败：' + e.message, true); }
}

/* ============================== 生成台（一键成片 · 分镜工作台） ============================== */

const studio = {
  taskId: null,
  guideModel: '',
  busyShot: {},
  msgs: {},
};

/** 生成台选中项：订单任务（task）或自由分镜（free），id 统一存在 studio.taskId */
function studioTarget(id) {
  if (!id) return null;
  const t = taskById(id);
  if (t) return { kind: 'task', t };
  const sb = (state.freeStoryboards || []).find(x => x.id === id);
  if (sb) return { kind: 'free', sb };
  return null;
}

function studioPickTask() {
  let saved = studio.taskId || '';
  if (!saved) { try { saved = localStorage.getItem('wd-studio-task') || ''; } catch (e) {} }
  if (saved && studioTarget(saved)) { studio.taskId = saved; return saved; }
  studio.taskId = null;
  if (state.tasks.length) { studio.taskId = state.tasks[0].id; return studio.taskId; }
  if ((state.freeStoryboards || []).length) {
    studio.taskId = state.freeStoryboards[state.freeStoryboards.length - 1].id;
    return studio.taskId;
  }
  return null;
}

function studioSetTask(id) {
  studio.taskId = id || null;
  studio.guideModel = '';
  try { localStorage.setItem('wd-studio-task', id || ''); } catch (e) {}
}

function openExternalUrl(url) {
  if (FSA.isNativeApp && window.wbNative && window.wbNative.openExternal) window.wbNative.openExternal(url);
  else window.open(url, '_blank', 'noreferrer');
}

function paintShotMsg(view, id) {
  const el = view.querySelector(`[data-msg="${CSS.escape(id)}"]`);
  const m = studio.msgs[id];
  if (el && m) { el.textContent = m.text; el.className = 'shot-state ' + (m.cls || ''); }
}

function shotCardHtml(sb, s, i) {
  const msg = studio.msgs[s.id] || { text: '', cls: '' };
  const busy = !!studio.busyShot[s.id];
  const frameThumb = s.frame && s.frame.thumb;
  const refThumb = s.ref && s.ref.thumb;
  return `<div class="shot-card" data-shot="${s.id}">
    <div class="shot-head">
      <span class="shot-no">S${String(i + 1).padStart(2, '0')}</span>
      <label class="shot-dur">时长 <input class="inline-input" type="number" min="1" max="45" value="${Math.max(1, Math.round(Number(s.dur) || 4))}" data-f="dur" /> 秒</label>
      <span class="shot-state ${msg.cls}" data-msg="${esc(s.id)}">${esc(msg.text)}</span>
      <span class="shot-tools">
        <button class="btn sm" data-sh-up="${i}" ${i === 0 ? 'disabled' : ''} title="上移">↑</button>
        <button class="btn sm" data-sh-down="${i}" ${i === sb.shots.length - 1 ? 'disabled' : ''} title="下移">↓</button>
        <button class="btn sm danger" data-sh-del="${esc(s.id)}">删</button>
      </span>
    </div>
    <div class="shot-body">
      <div class="shot-col">
        <div class="field"><label>口播句 <span class="hint">（后期配音；不写进视频提示词）</span></label><textarea class="input" data-f="voice" style="min-height:50px">${esc(s.voice)}</textarea></div>
        <div class="field"><label>字幕 <span class="hint">（后期上屏，建议 ≤14 字）</span></label><input class="input" data-f="subtitle" value="${esc(s.subtitle)}" /></div>
        <div class="field"><label>画面 <span class="hint">（主体 + 场景 + 动作，按发生顺序）</span></label><textarea class="input" data-f="visual" style="min-height:62px">${esc(s.visual)}</textarea></div>
        <div class="grid-2">
          <div class="field"><label>景别 / 运镜</label><input class="input" data-f="camera" value="${esc(s.camera)}" /></div>
          <div class="field"><label>环境声 / 音效 <span class="hint">（给视频模型）</span></label><input class="input" data-f="sound" value="${esc(s.sound)}" /></div>
        </div>
      </div>
      <div class="shot-col shot-side">
        <div class="shot-frame ${frameThumb ? 'has' : ''}" ${s.frame && s.frame.path ? `data-frame-preview="${esc(s.frame.path)}"` : ''}>
          ${frameThumb ? `<img src="${esc(frameThumb)}" alt="分镜图" />` : '<span>分镜图 / 首帧<br/>未生成</span>'}
        </div>
        <div class="row">
          <button class="btn sm accent" data-sh-img="${esc(s.id)}" ${busy ? 'disabled' : ''}>${frameThumb ? '重出画面' : '生成画面'}</button>
          <span class="hint">${esc(adapterById(sb.imageChannel || 'comfyui').label || '')}</span>
        </div>
        <div class="shot-assets">
          <span class="chip ${s.voiceFile ? 'ok' : ''}">${s.voiceFile ? `配音 ${Number(s.voiceFile.dur || 0).toFixed(1)}s${s.voiceFile.engine === 'sapi' ? '·离线' : ''}` : '未配音'}</span>
          ${s.voiceFile ? `<button class="btn sm ghost" data-sh-voice="${esc(s.id)}">试听</button>` : ''}
          <span class="chip ${s.video ? 'ok' : ''}">${s.video ? `视频 ${Number(s.video.dur || 0).toFixed(1)}s${s.video.provider ? ' · ' + esc(s.video.provider) : ''}` : '未出视频'}</span>
          ${s.video ? `<button class="btn sm ghost" data-video-preview="${esc(s.video.path)}">预览</button>` : ''}
          <button class="btn sm" data-sh-video="${esc(s.id)}" ${busy ? 'disabled' : ''}>${s.video ? '重出视频' : '生成此镜视频'}</button>
        </div>
        <div class="field"><label>生图提示词 <span class="hint">（空 = 画面 + 风格）</span></label><textarea class="input" data-f="imagePrompt" style="min-height:44px">${esc(s.imagePrompt)}</textarea></div>
        <div class="field"><label>视频提示词 · ${esc(modelInfo(sb.model).name)}</label><textarea class="input mono-sm" data-f="videoPrompt" style="min-height:120px" placeholder="点「按官方格式生成」自动编译，或让 DeepSeek 按官方规范优化">${esc(s.videoPrompt)}</textarea></div>
        <div class="row">
          <button class="btn sm" data-sh-compile="${esc(s.id)}">按官方格式生成</button>
          <button class="btn sm" data-sh-polish="${esc(s.id)}" ${busy ? 'disabled' : ''}>DeepSeek 优化</button>
          <button class="btn sm ghost" data-sh-copy="${esc(s.id)}">复制</button>
        </div>
        <div class="field"><label>参考图 <span class="hint">（产品/主体，给 @图1 用）</span></label>
          <div class="row">
            ${refThumb ? `<span class="mini-thumb" ${s.ref.path ? `data-ref-preview="${esc(s.ref.path)}"` : ''}><img src="${esc(refThumb)}" alt="" /></span>` : '<span class="hint">未选</span>'}
            <button class="btn sm" data-sh-pick="${esc(s.id)}">从素材库选</button>
            ${s.ref ? `<button class="btn sm ghost" data-sh-unref="${esc(s.id)}">移除</button>` : ''}
          </div>
        </div>
        ${s.ref ? `<input class="input" data-f="refNote" placeholder="参考图用途：如保持杯身颜色和磨砂质感，不沿用原图背景" value="${esc(s.refNote)}" />` : ''}
      </div>
    </div>
  </div>`;
}

function refreshStudioPreview(view, sb) {
  const full = compileStoryboard(sb.model, sb);
  const pre = $('#sbFullPrompt', view);
  if (pre) pre.textContent = full || '（还没有镜头：先写分镜，或点「＋ 加一镜」手写）';
  const chars = Array.from(full).length;
  const lim = guideOf(sb.model).limits.chars;
  const cnt = $('#sbFullCount', view);
  if (cnt) {
    cnt.textContent = `字数 ${chars} / ${lim.toLocaleString()} · ${sb.shots.length} 镜合计 ${totalDur(sb)} 秒（目标 ${sb.duration} 秒）`;
    cnt.className = 'hint' + (chars > lim ? ' bad' : '');
  }
  const lintEl = $('#sbLint', view);
  if (lintEl) {
    if (!sb.shots.length) lintEl.innerHTML = '';
    else {
      const lints = lintPrompt(sb.model, full);
      lintEl.innerHTML = lints.length
        ? `<div class="lint-warn"><b>提示词检查（${lints.length} 项待补）</b><ul>${lints.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>`
        : '<div class="lint-ok">✓ 字数上限与必备排除项（字幕 / BGM / 水印）检查通过</div>';
    }
  }
  const sum = $('#sbSum', view);
  if (sum) sum.textContent = `${sb.shots.length} 镜 · 合计 ${totalDur(sb)} 秒 / 目标 ${((sb.duration) || 0)} 秒`;
}

function pickAssetModal() {
  return new Promise((resolve) => {
    const m = modalOpen(`
      <h2>从素材库选参考图</h2>
      <div class="modal-sub">产品图 / 主体参考，给 @图1 用；选主体清楚、背景干净的图</div>
      ${state.assets.length
        ? `<div class="asset-picker">${state.assets.map(a => `<button class="asset-pick" data-pick="${esc(a.id)}">${a.thumb ? `<img src="${esc(a.thumb)}" alt="" />` : '<span class="ph">无预览</span>'}<span class="nm">${esc(a.name)}</span></button>`).join('')}</div>`
        : '<div class="empty">素材库是空的：先到「素材库」上传产品图。</div>'}
      <div class="modal-actions"><button class="btn" id="apCancel">取消</button></div>`, true);
    const close = (v) => { modalClose(); resolve(v); };
    $('#apCancel', m).onclick = () => close(null);
    $$('[data-pick]', m).forEach(b => { b.onclick = () => close(state.assets.find(x => x.id === b.dataset.pick) || null); });
  });
}

function shotImagePrompt(sb, s) {
  const visual = (s.visual || '').trim();
  return [((s.imagePrompt || '').trim() || visual), (s.imagePrompt ? '' : (s.camera || '').trim()), (s.imagePrompt ? '' : (sb.style || '').trim())].filter(Boolean).join('，');
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error('读取图片失败'));
    fr.readAsDataURL(file);
  });
}

/** 本机 ComfyUI 出图前：未连通则自动拉起（仅桌面端；网页版只报错提示） */
async function ensureComfyStarted(onStatus) {
  try { await comfy.health(); return; } catch (e) {
    if (!(typeof window !== 'undefined' && window.wbNative && window.wbNative.comfyStart)) throw e;
    onStatus && onStatus('本机 ComfyUI 未连通，正在自动启动（约 30–60 秒）…');
    const st = await window.wbNative.comfyStart({ dir: ((state.settings.comfy || {}).dir || '').trim() || undefined });
    if (!st || !st.ok) throw new Error('自动启动 ComfyUI 失败：' + ((st && st.error) || '未知原因'));
    onStatus && onStatus('ComfyUI 已启动，开始出图…');
  }
}

/** 生成（或复用）一镜的分镜图，返回 s.frame */
async function ensureShotFrame(t, o, sb, s, onStatus) {
  if (s.frame && s.frame.path) return s.frame;
  if (ws.status !== 'granted' || !ws.handle) throw new Error('先连接工作区文件夹（设置 → 工作区）');
  const prompt = shotImagePrompt(sb, s);
  if (!prompt) throw new Error('镜头还没填「画面」或「生图提示词」');
  const adp = adapterById(sb.imageChannel || 'comfyui');
  const { width, height } = aspectSize(sb.aspect);
  if (adp.id === 'comfyui') await ensureComfyStarted(onStatus);
  const results = await adp.generate({
    state, prompt, negative: '水印, 文字变形, 乱码文字, 多余手指, 低清晰度', width, height, count: 1,
    onStatus: onStatus || (() => {}),
  });
  const r0 = results && results[0];
  if (!r0 || !r0.blob) throw new Error('通道没有返回图片');
  const ext = (r0.ext || 'png').toLowerCase();
  const type = r0.blob.type || ('image/' + (ext === 'jpg' ? 'jpeg' : ext));
  const dir = `素材库/分镜/${safeName(o.no || '未编号')}_${safeName(t.name)}`;
  const fname = `${safeName(t.name)}_${s.id.slice(-3)}_${Date.now().toString(36)}.${ext}`;
  const rel = `${dir}/${fname}`;
  await FSA.writeFileAt(ws.handle, rel, r0.blob);
  const thumb = await FSA.makeThumb(new File([r0.blob], fname, { type }), 480);
  s.frame = { path: rel, thumb, name: fname };
  s.status = '已有画面';
  sb.updatedAt = nowISO();
  saveState();
  return s.frame;
}

/** 生成（或复用）一镜的口播配音，返回 s.voiceFile；配音变长时自动延长镜头时长 */
async function ensureShotVoice(t, o, sb, s, { signal } = {}) {
  const text = String(s.voice || '').trim();
  if (!text) return null;
  const pl = state.settings.gen.pipeline;
  const wantEngine = pl.ttsEngine || 'auto';
  const vf = s.voiceFile;
  if (vf && vf.path && vf.text === text && vf.voice === pl.voice && Number(vf.rate) === Number(pl.rate)
    && (wantEngine === 'auto' || vf.engine === wantEngine)) return vf;
  if (ws.status !== 'granted' || !ws.handle) throw new Error('先连接工作区文件夹（设置 → 工作区）');
  const r = await ttsGenerate({ text, voice: pl.voice, rate: Number(pl.rate) || 0, engine: wantEngine, signal });
  const dir = `素材库/配音/${safeName(o.no || '未编号')}_${safeName(t.name)}`;
  const fname = `${safeName(t.name)}_${s.id.slice(-3)}_${Date.now().toString(36)}.${r.ext}`;
  const rel = `${dir}/${fname}`;
  await FSA.writeFileAt(ws.handle, rel, r.blob);
  let dur = 0;
  try {
    const abs = FSA.nativePath(ws.handle, rel);
    const pr = await probeMedia(abs, pl.ffmpegPath || '');
    dur = Number(pr.duration) || 0;
  } catch (e) { dur = 0; }
  if (!dur || !isFinite(dur)) {
    const factor = 1 + Math.max(-50, Math.min(100, Number(pl.rate) || 0)) / 100;
    dur = Math.max(0.6, Array.from(text.replace(/\s+/g, '')).length / 4.6 / factor);
  }
  dur = Math.round(dur * 100) / 100;
  s.voiceFile = { path: rel, dur, voice: pl.voice, rate: Number(pl.rate) || 0, text, ext: r.ext, engine: r.engine, fallback: r.fallback || '' };
  const need = Math.ceil(dur + 0.35);
  if ((Number(s.dur) || 0) < need) s.dur = Math.max(1, Math.min(45, need));
  sb.updatedAt = nowISO();
  saveState();
  return s.voiceFile;
}

/** 生成（或复用）一镜的线上视频片段，返回 s.video */
async function ensureShotVideo(sb, s, idx, opts = {}) {
  if (ws.status !== 'granted' || !ws.handle) throw new Error('先连接工作区文件夹（设置 → 工作区）');
  if (!FSA.isNativeApp) throw new Error('视频成片需要桌面客户端（Windows 版）');
  const pl = state.settings.gen.pipeline;
  const providerId = opts.providerId || pickVideoProvider(state, sb);
  if (!providerId) throw new Error('还没配置线上视频平台（设置 → 视频生成平台 填 Key 并启用）');
  const prompt = String(s.videoPrompt || '').trim() || compileShot(sb.model, sb, s, idx);
  if (s.video && s.video.path && s.video.prompt === prompt && s.video.provider === providerId) return s.video;
  const images = [];
  try {
    if (s.frame && s.frame.path) {
      images.push({ dataUrl: await fileToDataUrl(await FSA.readFileAt(ws.handle, s.frame.path)), role: 'first_frame' });
    } else if (s.ref && s.ref.path) {
      images.push({ dataUrl: await fileToDataUrl(await FSA.readFileAt(ws.handle, s.ref.path)), role: 'reference_image' });
    }
  } catch (e) { throw new Error('读取参考图失败：' + (e.message || e)); }
  const r = await generateVideo({
    state, providerId, prompt, images, duration: Number(s.dur) || 4, aspect: sb.aspect,
    resolution: pl.resolution, audio: true, onStatus: opts.onStatus, signal: opts.signal, pollMs: 5000,
  });
  const label = `${safeName((opts.o && opts.o.no) || '未编号')}_${safeName((opts.t && opts.t.name) || sb.theme || '未命名')}`;
  const dir = `素材库/视频/${label}`;
  const fname = `${safeName((opts.t && opts.t.name) || sb.theme || '镜头')}_${s.id.slice(-3)}_${Date.now().toString(36)}.mp4`;
  const rel = `${dir}/${fname}`;
  await FSA.writeFileAt(ws.handle, rel, new Blob([r.blob], { type: 'video/mp4' }));
  let info = { duration: r.duration, hasAudio: true };
  try { info = await probeMedia(FSA.nativePath(ws.handle, rel), pl.ffmpegPath || ''); } catch (e) {}
  s.video = {
    path: rel, provider: providerId, model: videoCfg(state, providerId).model,
    dur: Math.round((Number(info.duration) || r.duration || 4) * 100) / 100,
    hasAudio: info.hasAudio !== false, prompt, at: nowISO(),
  };
  s.status = '已有视频';
  sb.updatedAt = nowISO();
  saveState();
  return s.video;
}

async function generateShotImage(view, t, o, sb, s) {
  if (studio.busyShot[s.id]) return;
  if (!shotImagePrompt(sb, s)) { toast('先填「画面」或「生图提示词」', true); return; }
  const adp = adapterById(sb.imageChannel || 'comfyui');
  studio.busyShot[s.id] = true;
  studio.msgs[s.id] = { text: '提交 ' + adp.label + '…', cls: '' };
  paintShotMsg(view, s.id);
  const btn = view.querySelector(`[data-sh-img="${CSS.escape(s.id)}"]`);
  if (btn) btn.disabled = true;
  try {
    await ensureShotFrame(t, o, sb, s, (txt) => { studio.msgs[s.id] = { text: txt, cls: '' }; paintShotMsg(view, s.id); });
    studio.busyShot[s.id] = false;
    studio.msgs[s.id] = { text: '已存 素材库/分镜', cls: 'ok' };
    renderStudio(view);
    toast('分镜图已生成');
  } catch (err) {
    studio.busyShot[s.id] = false;
    studio.msgs[s.id] = { text: '生成失败：' + (err.message || err), cls: 'err' };
    if (btn) btn.disabled = false;
    paintShotMsg(view, s.id);
  }
}

/* ---------- 成片设置 / 一键成片 ---------- */

const VOICE_LIST = [
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓 · 女声 · 自然亲切' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊 · 女声 · 活泼年轻' },
  { id: 'zh-CN-YunxiNeural', name: '云希 · 男声 · 年轻清爽' },
  { id: 'zh-CN-YunjianNeural', name: '云健 · 男声 · 浑厚有力' },
  { id: 'zh-CN-YunyangNeural', name: '云扬 · 男声 · 专业播报' },
  { id: 'zh-CN-YunxiaNeural', name: '云夏 · 少年音' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', name: '晓北 · 女声 · 东北话' },
  { id: 'zh-CN-shaanxi-XiaoniNeural', name: '晓妮 · 女声 · 陕西话' },
  { id: 'zh-HK-HiuMaanNeural', name: '曉曼 · 粤语女声' },
  { id: 'zh-TW-HsiaoChenNeural', name: '曉臻 · 台湾女声' },
];
function voiceName(id) { const v = VOICE_LIST.find(x => x.id === id); return v ? v.name : (id || '默认音色'); }

function filmModeLabel(m) {
  return ({
    frames: '分镜图 + 运镜（本地免费）',
    shots: '逐镜 AI 视频（线上 API 计费）',
    whole: '整片 AI 视频直出（线上 API 计费）',
  })[m] || m;
}

/** 本次成片走哪条路：分镜指定 → 全局默认 → 自动（有已启用视频平台就走逐镜视频，否则本地分镜图运镜） */
function resolveFilmMode(sb, st) {
  const pl = (st || state).settings.gen.pipeline;
  const want = sb.videoMode || pl.mode || 'auto';
  if (want === 'frames' || want === 'shots' || want === 'whole') return want;
  return pickVideoProvider(st || state, sb) ? 'shots' : 'frames';
}

/** 由景别/运镜文字推断分镜图运镜方式 */
function motionFromCamera(camera) {
  const c = String(camera || '');
  if (/拉远|拉镜|后拉|后退|zoom\s*out|缩小/i.test(c)) return 'zoom-out';
  if (/横移|左移|向左|左摇|pan\s*left/i.test(c)) return 'pan-left';
  if (/横移|右移|向右|右摇|跟拍|跟随|pan\s*right/i.test(c)) return 'pan-right';
  if (/上摇|上移|仰拍|升起|tilt\s*up/i.test(c)) return 'tilt-up';
  if (/下摇|下移|俯拍|下降|tilt\s*down/i.test(c)) return 'tilt-down';
  if (/固定|静止|定机位|不动|still/i.test(c)) return 'still';
  if (/推近|推进|推镜|zoom\s*in|推/i.test(c)) return 'zoom-in';
  return 'zoom-in';
}

function filmCardHtml(f, isFree) {
  if (!f) return '';
  const meta = f.meta || {};
  return `<div class="film-result">
    <div class="film-thumb">${f.thumb ? `<img src="${esc(f.thumb)}" alt="" />` : '<span class="ph">MP4</span>'}</div>
    <div class="film-info">
      <b>${esc(String(f.rel || '').split('/').pop())}</b>
      <div class="small muted">${Number(f.dur || 0).toFixed(1)} 秒 · ${esc(meta.modeLabel || '')}${meta.provider ? ' · ' + esc(meta.provider) : ''}${f.n ? ' · 已入库 v' + f.n : ''}${meta.aiLabel ? ' · 已标「' + esc(meta.aiLabel) + '」' : ''}</div>
      <div class="small mono muted" style="margin-top:2px">${esc(f.rel || '')}</div>
      <div class="row mt8">
        <button class="btn sm accent" data-film-play="${esc(f.rel)}">播放成片</button>
        <button class="btn sm" data-film-reveal="${esc(f.rel)}">在文件夹中显示</button>
        ${isFree || !f.n ? `<button class="btn sm" data-film-work="${esc(f.rel)}">设为作品</button>` : ''}
      </div>
    </div>
  </div>`;
}

function pipeBoxHtml() {
  const p = studio.pipeline;
  if (!p) return '';
  const cls = p.error ? 'err' : p.running ? 'run' : 'ok';
  const title = p.running ? '一键成片进行中…' : p.error ? '成片未完成' : '成片已完成';
  const log = (p.log || []).slice(-4).map(esc).join('<br>');
  return `<div class="pipe-card ${cls}">
    <div class="pipe-head">
      <b>${title}</b>
      <span class="pipe-label">${esc(p.label || '')}</span>
      <span style="flex:1"></span>
      ${p.running ? '<button class="btn sm" data-pipe-cancel="1">取消</button>' : '<button class="btn sm ghost" data-pipe-close="1">收起</button>'}
    </div>
    <div class="pipe-bar"><i style="width:${Math.max(2, Math.min(100, p.pct || 0))}%"></i></div>
    ${p.error ? `<div class="pipe-err">${esc(p.error)}</div>` : ''}
    ${log ? `<div class="pipe-log">${log}</div>` : ''}
    ${p.result && !p.running ? filmCardHtml(p.result, p.isFree) : ''}
  </div>`;
}

function paintPipe(view) {
  const el = $('#pipeBox', view);
  if (el) el.innerHTML = pipeBoxHtml();
}

/**
 * 一键成片：分镜 → 分镜图（需要时）→ 配音（需要时）→ 线上视频（可选）→ ffmpeg 合成 → 入库/存素材库
 */
async function runOneClick(view, { isFree, t, o, sb }) {
  if (studio.pipeline && studio.pipeline.running) { toast('正在成片中，请稍候', true); return; }
  if (!FSA.isNativeApp) { toast('成片合成需要 Windows 桌面客户端（本地 ffmpeg）', true); return; }
  if (ws.status !== 'granted' || !ws.handle) { toast('先连接工作区文件夹', true); return; }
  const pl = state.settings.gen.pipeline;
  const pipe = { running: true, cancelled: false, abort: new AbortController(), pct: 0, label: '准备…', log: [], error: '', result: null, isFree, jobId: '' };
  studio.pipeline = pipe;
  const step = (label, pct, log = true) => {
    pipe.label = label; if (pct !== undefined && pct !== null) pipe.pct = Math.max(pipe.pct, pct);
    if (log) { pipe.log.push(label); if (pipe.log.length > 30) pipe.log.shift(); }
    paintPipe(view);
  };
  const btn = $('#sbOneClick', view);
  if (btn) { btn.disabled = true; btn.textContent = '成片生成中…'; }
  paintPipe(view);

  try {
    const mode = resolveFilmMode(sb, state);
    const providerId = mode === 'frames' ? '' : pickVideoProvider(state, sb);
    if (mode !== 'frames' && !providerId) {
      throw new Error('还没配置线上视频平台：设置 → 视频生成平台 填好 Key 并勾选启用；或把成片方式改为「分镜图 + 运镜（本地免费）」');
    }
    // 0. 没有分镜 → DeepSeek 自动写
    if (!sb.shots.length) {
      if (!llmConfigured(state)) throw new Error('还没有分镜：先点「DeepSeek 写分镜」（需在设置填 DeepSeek Key），或点「＋ 加一镜」手写');
      if (String(sb.theme || '').trim().length < 2) throw new Error('先填「主题 / 产品」，再一键成片');
      step('DeepSeek 写分镜中…', 2);
      const r = await writeStoryboard({
        state,
        brief: { theme: sb.theme, selling: sb.selling, script: sb.script, style: sb.style, aspect: sb.aspect, duration: sb.duration, shotCount: sb.shotCount },
        onStatus: (txt) => step(txt, 3, false),
      });
      sb.title = r.title || sb.title;
      sb.script = r.script || sb.script;
      sb.shots = r.shots;
      sb.updatedAt = nowISO();
      saveState();
    }
    if (!sb.shots.length) throw new Error('分镜为空，无法成片');

    // 线上视频计费确认（只问一次）
    if (mode === 'shots' || mode === 'whole') {
      const def = providerDef(providerId) || {};
      if (mode === 'whole') {
        const want = Math.round(sb.shots.reduce((a, s) => a + (Number(s.dur) || 4), 0));
        if (want > (def.maxDur || 30)) throw new Error(`${def.name || providerId} 整片直出最长 ${def.maxDur || 30} 秒，当前分镜合计 ${want} 秒：请缩短目标时长，或改用「逐镜 AI 视频」/「分镜图 + 运镜」`);
      }
      const ok = await confirmModal(
        mode === 'whole' ? '用线上视频模型整片直出？' : '用线上视频模型逐镜生成？',
        `将调用 ${def.name || providerId}（${def.vendor || ''}）生成${mode === 'whole' ? ' 1 段整片视频' : ` ${sb.shots.length} 段镜头视频`}，消耗你平台账户额度（按平台计费规则扣费）。本地配音、字幕、合成不产生费用。继续？`,
        '开始生成'
      );
      if (!ok) { studio.pipeline = null; renderStudio(view); return; }
    }

    const taskLabel = isFree ? { name: sb.theme || sb.title || '未命名' } : t;
    const orderLabel = isFree ? { no: '自由创作' } : o;
    const nShots = sb.shots.length;
    const pctBase = (from, to, i) => from + Math.round(((to - from) * i) / Math.max(1, nShots));

    // 1. 分镜图（逐镜视频 / 分镜图运镜 都需要）
    if (mode === 'frames' || mode === 'shots') {
      for (let i = 0; i < nShots; i++) {
        const s = sb.shots[i];
        if (s.frame && s.frame.path) { step(`分镜图 ${i + 1}/${nShots} 已有，跳过`, pctBase(4, 35, i + 1), false); continue; }
        step(`生成分镜图 ${i + 1}/${nShots}…`, pctBase(4, 35, i), false);
        await ensureShotFrame(taskLabel, orderLabel, sb, s, (txt) => step(`S${i + 1} 分镜图：${txt}`, undefined, false));
        step(`分镜图 ${i + 1}/${nShots} 完成`, pctBase(4, 35, i + 1));
      }
    }

    // 2. 配音（逐镜视频 / 分镜图运镜；整片直出用视频模型原生声音）
    let usedVoiceEngine = '';
    if (mode === 'frames' || mode === 'shots') {
      for (let i = 0; i < nShots; i++) {
        const s = sb.shots[i];
        if (!String(s.voice || '').trim()) continue;
        step(`配音 ${i + 1}/${nShots}…`, pctBase(35, 48, i), false);
        const vf = await ensureShotVoice(taskLabel, orderLabel, sb, s, { signal: pipe.abort.signal });
        if (vf && vf.engine === 'sapi') usedVoiceEngine = 'sapi';
        else if (vf && !usedVoiceEngine) usedVoiceEngine = 'edge';
        step(`配音 ${i + 1}/${nShots} 完成（${Number(vf.dur || 0).toFixed(1)}s${vf.engine === 'sapi' ? ' · 离线语音' : ''}）`, pctBase(35, 48, i + 1));
      }
    }

    // 3. 视频模型
    let wholeFilm = null;
    if (mode === 'shots') {
      const pname = (providerDef(providerId) || {}).name || providerId;
      for (let i = 0; i < nShots; i++) {
        const s = sb.shots[i];
        step(`AI 视频 ${i + 1}/${nShots}（${pname}）…`, pctBase(48, 80, i), false);
        if (s.video && s.video.path) {
          const prompt = String(s.videoPrompt || '').trim() || compileShot(sb.model, sb, s, i);
          if (s.video.prompt === prompt && s.video.provider === providerId) { step(`S${i + 1} 视频已有，跳过`, pctBase(48, 80, i + 1)); continue; }
        }
        await ensureShotVideo(sb, s, i, {
          providerId, t: taskLabel, o: orderLabel, signal: pipe.abort.signal,
          onStatus: (txt) => step(`S${i + 1} ${txt}`, undefined, false),
        });
        step(`S${i + 1} 视频完成`, pctBase(48, 80, i + 1));
      }
    } else if (mode === 'whole') {
      const pname = (providerDef(providerId) || {}).name || providerId;
      step(`整片 AI 视频生成中（${pname}）…`, 50);
      const prompt = compileStoryboard(sb.model, sb);
      const wantDur = Math.round(sb.shots.reduce((a, s) => a + (Number(s.dur) || 4), 0));
      const r = await generateVideo({
        state, providerId, prompt, images: [], duration: wantDur, aspect: sb.aspect, resolution: pl.resolution,
        audio: true, signal: pipe.abort.signal, pollMs: 5000,
        onStatus: (txt) => step('整片：' + txt, undefined, false),
      });
      const dir = `素材库/视频/${safeName(orderLabel.no)}_${safeName(taskLabel.name)}`;
      const fname = `${safeName(taskLabel.name)}_整片_${Date.now().toString(36)}.mp4`;
      const rel = `${dir}/${fname}`;
      await FSA.writeFileAt(ws.handle, rel, new Blob([r.blob], { type: 'video/mp4' }));
      let info = { duration: r.duration, hasAudio: true };
      try { info = await probeMedia(FSA.nativePath(ws.handle, rel), pl.ffmpegPath || ''); } catch (e) {}
      wholeFilm = { path: rel, provider: providerId, dur: Number(info.duration) || r.duration || wantDur, hasAudio: info.hasAudio !== false };
      step(`整片视频完成（${wholeFilm.dur.toFixed(1)}s）`, 78);
    }

    // 4. 合成成片
    step('准备合成（ffmpeg）…', 80);
    const stamp = (() => {
      const d = new Date(); const p = (x) => String(x).padStart(2, '0');
      return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    })();
    const verNo = isFree ? 0 : nextVersionNo(t);
    const relDir = isFree ? '素材库/成片' : `订单交付/${safeName(o.no)}/${safeName(t.name)}/v${verNo}`;
    const stem = isFree ? `${safeName(sb.theme || sb.title || '自由创作')}_${stamp}` : `${safeName(o.no)}_${safeName(t.name)}_成片_v${verNo}`;
    const outRel = `${relDir}/${stem}.mp4`;
    const coverRel = `${relDir}/${stem}_封面.jpg`;
    const outAbs = FSA.nativePath(ws.handle, outRel);
    const coverAbs = FSA.nativePath(ws.handle, coverRel);
    const { width, height } = aspectSize(sb.aspect);
    const keepAudio = pl.keepNativeAudio !== false;
    let shotsSpec;
    if (mode === 'whole') {
      shotsSpec = sb.shots.map((s) => ({ kind: 'image', path: '', dur: Math.max(0.2, Number(s.dur) || 4), subtitle: s.subtitle || '' }));
    } else {
      shotsSpec = sb.shots.map((s) => {
        const dur = Math.max(0.2, Number(s.dur) || 4);
        const voicePath = (String(s.voice || '').trim() && s.voiceFile && s.voiceFile.path) ? FSA.nativePath(ws.handle, s.voiceFile.path) : '';
        const sub = pl.subtitle && pl.subtitle.enabled !== false ? (s.subtitle || '') : '';
        if (mode === 'shots' && s.video && s.video.path) {
          return { kind: 'video', path: FSA.nativePath(ws.handle, s.video.path), dur, voicePath, hasAudio: !!s.video.hasAudio, keepAudio, subtitle: sub, motion: 'still' };
        }
        if (!s.frame || !s.frame.path) throw new Error('有镜头缺少分镜图，请重新成片');
        return { kind: 'image', path: FSA.nativePath(ws.handle, s.frame.path), dur, voicePath, subtitle: sub, motion: motionFromCamera(s.camera) };
      });
    }
    const spec = {
      outPath: outAbs, coverPath: coverAbs, width, height, fps: 30,
      baseVideo: wholeFilm ? FSA.nativePath(ws.handle, wholeFilm.path) : null,
      shots: shotsSpec,
      subtitles: { enabled: pl.subtitle ? pl.subtitle.enabled !== false : true, scale: Number(pl.subtitle && pl.subtitle.scale) || 1, position: (pl.subtitle && pl.subtitle.position) || 'bottom', color: (pl.subtitle && pl.subtitle.color) || 'white' },
      label: { enabled: pl.aiLabel !== false, text: pl.aiLabelText || '内容由AI生成' },
      voiceVolume: Number(pl.voiceVolume) || 1,
      bgm: pl.bgmPath ? { path: pl.bgmPath, volume: Number(pl.bgmVolume) || 0.15 } : null,
      ffmpegPath: pl.ffmpegPath || '',
    };
    const jobId = await startAssemble(spec);
    pipe.jobId = jobId;
    step('ffmpeg 合成中…', 82, false);
    const result = await waitAssemble(jobId, {
      onProgress: (p, stage) => { pipe.pct = Math.max(pipe.pct, 82 + Math.round(p * 13)); if (stage) pipe.label = stage; paintPipe(view); },
      shouldStop: () => pipe.cancelled,
    });
    step('写入工作区并入库…', 96, false);
    let thumb = '';
    try {
      const cf = await FSA.readFileAt(ws.handle, coverRel);
      thumb = (await FSA.makeThumb(cf, 480)) || '';
    } catch (e) { thumb = ''; }
    const meta = {
      ai: true, mode, modeLabel: filmModeLabel(mode),
      provider: mode === 'frames' ? '' : ((providerDef(providerId) || {}).name || providerId),
      aiLabel: pl.aiLabel !== false ? (pl.aiLabelText || '内容由AI生成') : '',
      voiceEngine: usedVoiceEngine, shots: nShots,
    };
    const film = { rel: outRel, cover: coverRel, thumb, dur: Number(result && result.duration) || 0, at: nowISO(), meta: Object.assign({}, meta) };
    if (!isFree) {
      const n = verNo;
      const files = [{ id: uid('f'), name: `${stem}.mp4`, size: (result && result.size) || 0, type: 'video/mp4', relPath: outRel, thumb, dur: film.dur }];
      const coverSize = await coverSizeSafe(coverRel);
      if (coverSize > 0) files.push({ id: uid('f'), name: `${stem}_封面.jpg`, size: coverSize, type: 'image/jpeg', relPath: coverRel, thumb });
      t.versions.push({ id: uid('v'), n, files, note: `一键成片 · ${meta.modeLabel}`, createdAt: nowISO(), meta });
      t.currentVersion = t.versions[t.versions.length - 1].id;
      if (['待开始', '制作中', '改稿中'].includes(t.status)) t.status = '待审稿';
      film.n = n;
    }
    sb.film = film;
    sb.updatedAt = nowISO();
    pipe.running = false; pipe.pct = 100; pipe.label = isFree ? '已存 素材库/成片' : `已入库为 v${film.n}`;
    pipe.log.push(isFree ? `成片已保存：${outRel}` : `成片已入库：v${film.n}（${outRel}）`);
    pipe.result = film;
    saveState();
    renderStudio(view);
    toast(isFree ? '成片已保存到 素材库/成片' : `一键成片完成，已入库为 v${film.n}`);
  } catch (err) {
    const msg = (err && err.message) || String(err);
    pipe.running = false;
    pipe.error = pipe.cancelled || /已取消/.test(msg) ? '已取消（已生成的素材会保留，可再次一键成片续跑）' : msg;
    pipe.label = pipe.cancelled ? '已取消' : '失败';
    studio.pipeline = pipe;
    saveState();
    renderStudio(view);
    if (!pipe.cancelled) toast('一键成片失败：' + msg, true);
  }
}

/** 单镜「生成此镜视频」：缺分镜图先出图，再走线上视频模型 */
async function generateShotVideoInline(view, { isFree, t, o, sb, s, idx }) {
  if (studio.busyShot[s.id]) return;
  if (!FSA.isNativeApp) { toast('视频生成需要 Windows 桌面客户端', true); return; }
  if (ws.status !== 'granted' || !ws.handle) { toast('先连接工作区文件夹', true); return; }
  const providerId = pickVideoProvider(state, sb);
  if (!providerId) { toast('先到 设置 → 视频生成平台 填 Key 并启用', true); return; }
  const tl = isFree ? { name: sb.theme || sb.title || '未命名' } : t;
  const ol = isFree ? { no: '自由创作' } : o;
  studio.busyShot[s.id] = true;
  studio.msgs[s.id] = { text: '准备生成视频…', cls: '' };
  paintShotMsg(view, s.id);
  const btn = view.querySelector(`[data-sh-video="${CSS.escape(s.id)}"]`);
  if (btn) btn.disabled = true;
  try {
    if (!s.frame || !s.frame.path) {
      studio.msgs[s.id] = { text: '先生成分镜图…', cls: '' }; paintShotMsg(view, s.id);
      await ensureShotFrame(tl, ol, sb, s, (txt) => { studio.msgs[s.id] = { text: txt, cls: '' }; paintShotMsg(view, s.id); });
    }
    const v = await ensureShotVideo(sb, s, idx, {
      providerId, t: tl, o: ol,
      onStatus: (txt) => { studio.msgs[s.id] = { text: txt, cls: '' }; paintShotMsg(view, s.id); },
    });
    studio.busyShot[s.id] = false;
    studio.msgs[s.id] = { text: `视频已生成（${Number(v.dur || 0).toFixed(1)}s）`, cls: 'ok' };
    renderStudio(view);
    toast('此镜视频已生成');
  } catch (err) {
    studio.busyShot[s.id] = false;
    studio.msgs[s.id] = { text: '视频失败：' + (err.message || err), cls: 'err' };
    if (btn) btn.disabled = false;
    paintShotMsg(view, s.id);
  }
}

async function coverSizeSafe(rel) {
  try { const f = await FSA.readFileAt(ws.handle, rel); return f.size || 0; } catch (e) { return 0; }
}

function renderStudio(view) {
  let tid = studioPickTask();
  if (!tid && !state.tasks.length) {
    // 没有订单任务：直接开一条自由分镜，生成台不依赖订单也能用
    const sb0 = newFreeStoryboard();
    state.freeStoryboards.push(sb0);
    studioSetTask(sb0.id);
    saveState();
    tid = sb0.id;
  }
  const target = tid ? studioTarget(tid) : null;
  if (!target) { view.innerHTML = '<div class="empty">生成台加载失败，请刷新</div>'; return; }
  const isFree = target.kind === 'free';
  const t = isFree ? null : target.t;
  const o = isFree ? {} : (orderOf(t) || {});
  let sb;
  if (isFree) {
    sb = normalizeStoryboard(target.sb, null, {});
  } else {
    const hadSb = !!(t.storyboard && typeof t.storyboard === 'object');
    sb = ensureStoryboard(t, o);
    if (!hadSb) saveState();
  }

  const taskOpts = state.tasks.map(x => { const ox = orderOf(x) || {}; return `<option value="${esc(x.id)}" ${x.id === tid ? 'selected' : ''}>${esc(ox.no || '')} · ${esc(x.name)}（${esc(x.status)}）</option>`; }).join('');
  const freeOpts = (state.freeStoryboards || []).map(x => `<option value="${esc(x.id)}" ${x.id === tid ? 'selected' : ''}>自由分镜 · ${esc(x.theme || x.title || '未命名')}（${(x.shots || []).length} 镜）</option>`).join('');
  $('#topActions').innerHTML = `<select class="input" id="stuTask" style="width:auto;max-width:440px">${taskOpts}${freeOpts ? `<optgroup label="自由分镜（不绑定订单）">${freeOpts}</optgroup>` : ''}</select><button class="btn" id="stuNewFree">＋ 新建自由分镜</button>`;
  const sel = $('#stuTask');
  if (sel) sel.onchange = () => { studioSetTask(sel.value); studio.msgs = {}; studio.busyShot = {}; renderStudio(view); };
  $('#stuNewFree').onclick = () => {
    const x = newFreeStoryboard();
    state.freeStoryboards.push(x);
    studioSetTask(x.id); studio.msgs = {}; studio.busyShot = {};
    saveState(); renderStudio(view);
    toast('已新建自由分镜');
  };

  const adapters = availableAdapters(state);
  if (!sb.imageChannel || !adapters.some(a => a.id === sb.imageChannel)) sb.imageChannel = adapters[0] ? adapters[0].id : 'comfyui';
  const guideModel = studio.guideModel || sb.model;
  const g = guideOf(guideModel);
  const gm = modelInfo(guideModel);
  const llm = llmCfg(state);
  const pl = state.settings.gen.pipeline;
  const resolvedMode = resolveFilmMode(sb, state);
  const curProvider = pickVideoProvider(state, sb);
  const readyProvs = VIDEO_PROVIDERS.filter(p => videoReady(state, p.id));

  view.innerHTML = `
    <div id="pipeBox">${pipeBoxHtml()}</div>
    <div class="stack studio">
      <div class="card">
        <div class="spread">
          <h3 style="margin:0">项目输入 <small>${isFree ? '自由分镜 · 不绑定订单，自动保存' : esc(o.no || '') + ' · ' + esc(t.name)}</small></h3>
          <span class="row">
            ${isFree ? '<button class="btn sm ghost" id="sbDelFree">删除此分镜</button>' : ''}
            <span class="hint">${llmConfigured(state) ? 'DeepSeek 已配置：' + esc(llm.model) : 'DeepSeek 未配置 Key'}</span>
          </span>
        </div>
        <div class="form-grid mt12">
          <div class="field"><label>主题 / 产品</label><input class="input" id="sbTheme" value="${esc(sb.theme)}" placeholder="如：便携咖啡杯 / 夏日防晒衣" /></div>
          <div class="field"><label>风格</label><input class="input" id="sbStyle" value="${esc(sb.style)}" /></div>
          <div class="field full"><label>卖点 / 要求 <span class="hint">（给 DeepSeek 的创作依据）</span></label><textarea class="input" id="sbSelling" style="min-height:56px" placeholder="如：一杯三用、磨砂手感、300ml 轻便；目标人群通勤白领">${esc(sb.selling)}</textarea></div>
          <div class="field full"><label>口播稿 <span class="hint">（可空：空 = DeepSeek 直接写；填了 = 按稿拆分镜，不大改原意）</span></label><textarea class="input" id="sbScript" style="min-height:56px">${esc(sb.script)}</textarea></div>
          <div class="field"><label>画幅</label><select class="input" id="sbAspect">${ASPECTS.map(a => `<option value="${a.v}" ${sb.aspect === a.v ? 'selected' : ''}>${a.label}</option>`).join('')}</select></div>
          <div class="field"><label>视频模型（提示词规范）</label><select class="input" id="sbModel">${VIDEO_MODELS.map(m => `<option value="${m.id}" ${sb.model === m.id ? 'selected' : ''}>${m.name}${m.official ? '' : '（通用规范）'}</option>`).join('')}</select></div>
          <div class="field"><label>目标时长（秒）</label><input class="input" id="sbDuration" type="number" min="4" max="300" value="${Number(sb.duration) || 30}" /></div>
          <div class="field"><label>镜头数</label><input class="input" id="sbShotCount" type="number" min="1" max="20" value="${Number(sb.shotCount) || 6}" /></div>
          <div class="field"><label>分镜画面出图通道</label><select class="input" id="sbImgChannel">${adapters.map(a => `<option value="${a.id}" ${sb.imageChannel === a.id ? 'selected' : ''}>${esc(a.label)}${a.kind === 'local' ? '（本机 · 3198）' : '（云端配置）'}</option>`).join('')}</select></div>
          <div class="field"><label>全片排除项（写进提示词的否定句）</label><input class="input" id="sbExclusions" value="${esc(sb.exclusions)}" /></div>
        </div>
        <div class="row mt12">
          <button class="btn accent" id="sbWrite">DeepSeek 写分镜</button>
          <button class="btn sm" id="sbGoSettings">DeepSeek 设置</button>
          <span class="gen-status" id="sbWriteMsg"></span>
        </div>
        <p class="hint mt8">DeepSeek 按主题 / 卖点 / 时长 / 镜头数输出分镜（每镜：口播句、字幕、画面、景别运镜、环境声）。之后逐镜改、逐镜出分镜图、按视频模型官方规范编译提示词，再点「一键成片」自动出片并入库。</p>
      </div>

      <div class="card section-gap">
        <div class="spread">
          <h3 style="margin:0">成片设置 <small>一键成片按这里的设置执行</small></h3>
          <button class="btn sm" id="sbGoFilmSettings">改配音 / 字幕 / AI 标识 / BGM</button>
        </div>
        <div class="form-grid mt12">
          <div class="field"><label>成片方式</label>
            <select class="input" id="sbVideoMode">
              <option value="" ${sb.videoMode === '' ? 'selected' : ''}>自动（有已启用的视频平台就走逐镜视频，否则走到分镜图运镜）→ 当前：${esc(filmModeLabel(resolvedMode))}</option>
              <option value="frames" ${sb.videoMode === 'frames' ? 'selected' : ''}>分镜图 + 运镜（本地免费，不调用线上视频模型）</option>
              <option value="shots" ${sb.videoMode === 'shots' ? 'selected' : ''}>逐镜 AI 视频（分镜图作首帧，逐镜调用线上视频模型）</option>
              <option value="whole" ${sb.videoMode === 'whole' ? 'selected' : ''}>整片 AI 视频直出（一条提示词生成整片，再用 ffmpeg 叠字幕 / 标识）</option>
            </select>
          </div>
          <div class="field"><label>线上视频平台 <span class="hint">（逐镜 / 整片时使用）</span></label>
            <select class="input" id="sbVideoProvider">
              <option value="" ${!sb.videoProvider ? 'selected' : ''}>自动（跟随提示词模型 / 第一个已启用平台）${curProvider ? ' → ' + esc((providerDef(curProvider) || {}).name || curProvider) : ' → 未配置'}</option>
              ${readyProvs.map(p => `<option value="${p.id}" ${sb.videoProvider === p.id ? 'selected' : ''}>${esc(p.name)}（${esc(p.vendor)}）</option>`).join('')}
            </select>
          </div>
          <div class="field full"><label>当前成片参数 <span class="hint">（在 设置 → 成片与配音 里修改）</span></label>
            <div class="cfg-chips">
              <span class="chip">配音：${esc(voiceName(pl.voice))}${Number(pl.rate) ? ' · 语速 ' + (Number(pl.rate) > 0 ? '+' : '') + pl.rate + '%' : ''}</span>
              <span class="chip ${pl.subtitle && pl.subtitle.enabled !== false ? 'ok' : ''}">字幕：${pl.subtitle && pl.subtitle.enabled !== false ? '开' : '关'}</span>
              <span class="chip ${pl.aiLabel !== false ? 'ok' : ''}">AI 标识：${pl.aiLabel !== false ? '开 · ' + esc(pl.aiLabelText || '内容由AI生成') : '关'}</span>
              <span class="chip ${pl.bgmPath ? 'ok' : ''}">BGM：${pl.bgmPath ? '已选' : '无'}</span>
              <span class="chip">视频分辨率：${esc(pl.resolution || '720p')}</span>
              <span class="chip ${readyProvs.length ? 'ok' : ''}">视频平台：${readyProvs.length ? readyProvs.map(p => esc(p.name)).join(' / ') : '未配置（仅本地成片）'}</span>
            </div>
          </div>
        </div>
        ${resolvedMode !== 'frames' && !curProvider ? '<p class="hint mt8" style="color:var(--danger)">当前成片方式需要线上视频平台：请到 设置 → 视频生成平台 填 Key 并启用，或把成片方式切到「分镜图 + 运镜」。</p>' : ''}
      </div>

      <div class="card section-gap">
        <div class="spread">
          <h3 style="margin:0">分镜表 <small id="sbSum"></small></h3>
          <div class="row">
            <button class="btn primary" id="sbOneClick" title="分镜 → 分镜图 → 配音 → 视频 → 合成 → 入库，一次跑完">▶ 一键成片</button>
            <button class="btn sm" id="sbAddShot">＋ 加一镜</button>
            <button class="btn sm" id="sbCompileAll">全部按官方格式重编提示词</button>
          </div>
        </div>
        <div class="shot-list mt12">
          ${sb.shots.length ? sb.shots.map((s, i) => shotCardHtml(sb, s, i)).join('') : `<div class="empty"><b>还没有分镜</b>填好上面的主题 / 卖点，点「DeepSeek 写分镜」自动拆镜；也可以点「＋ 加一镜」手写。写好分镜直接点右上角「一键成片」。</div>`}
        </div>
      </div>

      ${!studio.pipeline && sb.film ? `<div class="card section-gap"><h3 style="margin:0 0 10px">最近成片</h3>${filmCardHtml(sb.film, isFree)}</div>` : ''}

      <div class="card section-gap">
        <div class="spread">
          <h3 style="margin:0">模型规范 &amp; 全片提示词</h3>
          <div class="row">
            <label class="hint">查看规范</label>
            <select class="input" id="sbGuideModel" style="width:auto">
              ${VIDEO_MODELS.map(m => `<option value="${m.id}" ${guideModel === m.id ? 'selected' : ''}>${m.name}${m.official ? '' : '（通用）'}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="guide-grid mt12">
          <div class="guide-box">
            <div class="guide-head"><b>${esc(gm.name)}</b> ${g.official ? '<span class="badge soft">官方规范</span>' : '<span class="badge soft">通用规范</span>'} ${g.docUrl ? `<a href="${esc(g.docUrl)}" target="_blank" rel="noreferrer" data-ext="${esc(g.docUrl)}">官方提示词文档</a>` : '<span class="hint">官方文档待录入，先按通用分镜写法</span>'}</div>
            <dl class="guide-limits">
              <dt>字数上限</dt><dd>${g.limits.chars.toLocaleString()} 字符</dd>
              <dt>时长</dt><dd>${esc(g.limits.duration)}</dd>
              <dt>画幅</dt><dd>${esc(g.limits.aspect)}</dd>
              <dt>规格</dt><dd>${esc(g.limits.resolution)}</dd>
              <dt>参考素材</dt><dd>${esc(g.limits.refs)}</dd>
              <dt>声音</dt><dd>${esc(g.limits.audio)}</dd>
            </dl>
            <div class="guide-sec"><b>${g.official ? '官方结构' : '结构'}</b>
              <ul>${g.structure.map(([k, v]) => `<li><code>${esc(k)}</code> ${esc(v)}</li>`).join('')}</ul>
            </div>
            <details class="guide-details"><summary>写作要点（${g.rules.length} 条）</summary><ol>${g.rules.map(r => `<li>${esc(r)}</li>`).join('')}</ol></details>
            <details class="guide-details"><summary>官方示例</summary><pre class="box">${esc(g.example)}</pre></details>
          </div>
          <div class="guide-box">
            <div class="spread"><b>全片提示词 <span class="hint">按 ${esc(modelInfo(sb.model).name)} 规范实时编译</span></b>
              <span class="row"><button class="btn sm" id="sbCopyFull">复制全片提示词</button><button class="btn sm ghost" id="sbCopyScript">复制分镜脚本</button></span>
            </div>
            <pre class="box prompt-box" id="sbFullPrompt"></pre>
            <div class="row mt8"><span class="hint" id="sbFullCount"></span></div>
            <div id="sbLint" class="lint-box"></div>
            <p class="hint mt8">口播句不写进视频提示词（后期配音），画面不要出现字幕/文字（后期叠加）。「全片提示词」适合一条提示词直出多镜头；逐镜生成请用每镜卡片里的「视频提示词」。</p>
          </div>
        </div>
      </div>
    </div>`;

  // —— 顶部字段 ——
  const setTop = (id, fn, ev = 'input') => {
    const el = $(id, view);
    if (!el) return;
    el.addEventListener(ev, () => { fn(el.value); sb.updatedAt = nowISO(); saveState(); refreshStudioPreview(view, sb); });
  };
  setTop('#sbTheme', v => { sb.theme = v; });
  setTop('#sbSelling', v => { sb.selling = v; });
  setTop('#sbScript', v => { sb.script = v; });
  setTop('#sbStyle', v => { sb.style = v; });
  setTop('#sbExclusions', v => { sb.exclusions = v; });
  setTop('#sbDuration', v => { sb.duration = Math.max(1, Math.round(Number(v) || 1)); });
  setTop('#sbShotCount', v => { sb.shotCount = Math.max(1, Math.min(20, Math.round(Number(v) || 1))); });
  $('#sbAspect', view).addEventListener('change', (e) => { sb.aspect = e.target.value; saveState(); refreshStudioPreview(view, sb); });
  $('#sbImgChannel', view).addEventListener('change', (e) => { sb.imageChannel = e.target.value; saveState(); renderStudio(view); });
  $('#sbModel', view).addEventListener('change', (e) => {
    sb.model = e.target.value; studio.guideModel = ''; saveState(); renderStudio(view);
    toast(`提示词规范切到 ${modelInfo(sb.model).name}：点「全部按官方格式重编提示词」刷新各镜`);
  });
  $('#sbGuideModel', view).onchange = (e) => { studio.guideModel = e.target.value; renderStudio(view); };
  $('#sbGoSettings', view).onclick = () => go('settings');
  const gfs = $('#sbGoFilmSettings', view); if (gfs) gfs.onclick = () => go('settings');
  const modeSel = $('#sbVideoMode', view);
  if (modeSel) modeSel.onchange = (e) => { sb.videoMode = e.target.value; sb.updatedAt = nowISO(); saveState(); renderStudio(view); };
  const provSel = $('#sbVideoProvider', view);
  if (provSel) provSel.onchange = (e) => { sb.videoProvider = e.target.value; sb.updatedAt = nowISO(); saveState(); renderStudio(view); };

  // —— 镜头字段（输入即存） ——
  $$('[data-shot]', view).forEach(card => {
    const s = sb.shots.find(x => x.id === card.dataset.shot);
    if (!s) return;
    $$('[data-f]', card).forEach(el => {
      el.addEventListener('input', () => {
        const f = el.dataset.f;
        s[f] = f === 'dur' ? Math.max(1, Math.round(Number(el.value) || 1)) : el.value;
        sb.updatedAt = nowISO();
        saveState();
        if (f !== 'videoPrompt') refreshStudioPreview(view, sb);
      });
    });
  });

  // —— 按钮（事件委托） ——
  view.onclick = async (e) => {
    const link = e.target.closest('a[data-ext]');
    if (link) { e.preventDefault(); openExternalUrl(link.dataset.ext); return; }
    const fprev = e.target.closest('[data-frame-preview]');
    if (fprev) { previewFile(fprev.dataset.framePreview); return; }
    const rprev = e.target.closest('[data-ref-preview]');
    if (rprev) { previewFile(rprev.dataset.refPreview); return; }
    const vprev = e.target.closest('[data-video-preview]');
    if (vprev) { previewFile(vprev.dataset.videoPreview); return; }
    const b = e.target.closest('button');
    if (!b) return;

    if (b.dataset.pipeCancel) {
      const p = studio.pipeline;
      if (p && p.running) {
        p.cancelled = true;
        if (p.jobId) cancelAssemble(p.jobId);
        try { if (p.abort) p.abort.abort(); } catch (err) {}
        p.label = '正在取消…';
        paintPipe(view);
      }
      return;
    }
    if (b.dataset.pipeClose) { studio.pipeline = null; renderStudio(view); return; }
    if (b.dataset.filmPlay) { previewFile(b.dataset.filmPlay); return; }
    if (b.dataset.filmReveal) { FSA.revealAt(ws.handle, b.dataset.filmReveal); return; }
    if (b.dataset.filmWork) {
      const rel = b.dataset.filmWork;
      const f = (studio.pipeline && studio.pipeline.result && studio.pipeline.result.rel === rel) ? studio.pipeline.result : (sb.film && sb.film.rel === rel ? sb.film : null);
      if (!f) return;
      state.works.unshift({ id: uid('w'), title: sb.theme || sb.title || '成片作品', scene: '', category: '', cover: f.thumb || '', note: '生成台一键成片', source: 'bench', relPath: f.rel, createdAt: nowISO() });
      saveState(); toast('已设为作品（能力与作品 页可查看）');
      return;
    }
    if (b.id === 'sbOneClick') {
      await runOneClick(view, { isFree, t, o, sb });
      return;
    }

    if (b.id === 'sbDelFree') {
      const ok = await confirmModal('删除自由分镜', `删除「${sb.theme || sb.title || '未命名'}」（${sb.shots.length} 镜）？删除后不可恢复。`, '删除', true);
      if (!ok) return;
      state.freeStoryboards = (state.freeStoryboards || []).filter(x => x.id !== sb.id);
      if (studio.taskId === sb.id) studio.taskId = null;
      studio.msgs = {}; studio.busyShot = {};
      saveState(); renderStudio(view);
      toast('已删除自由分镜');
      return;
    }
    if (b.id === 'sbAddShot') {
      sb.shots.push(newShot({ dur: 4 }));
      sb.updatedAt = nowISO(); saveState(); renderStudio(view);
      toast('已加一镜');
      return;
    }
    if (b.id === 'sbCompileAll') {
      if (!sb.shots.length) { toast('还没有镜头', true); return; }
      sb.shots.forEach((s, i) => { s.videoPrompt = compileShot(sb.model, sb, s, i); });
      sb.updatedAt = nowISO(); saveState(); renderStudio(view);
      toast(`已按 ${modelInfo(sb.model).name} 规范编译 ${sb.shots.length} 镜提示词`);
      return;
    }
    if (b.id === 'sbCopyFull') { copyText(compileStoryboard(sb.model, sb), toast); return; }
    if (b.id === 'sbCopyScript') { copyText(storyboardText(sb), toast); return; }
    if (b.id === 'sbWrite') {
      if (!llmConfigured(state)) { toast('先在 设置 → 生成模型 填 DeepSeek API Key', true); return; }
      if (sb.shots.length) {
        const ok = await confirmModal('用 DeepSeek 重写分镜', `会覆盖当前 ${sb.shots.length} 个镜头，确定？`, '重写分镜', true);
        if (!ok) return;
      }
      const btn = $('#sbWrite', view);
      const msgEl = $('#sbWriteMsg', view);
      const setMsg = (txt, cls = '') => { if (msgEl) { msgEl.textContent = txt; msgEl.className = 'gen-status ' + cls; } };
      btn.disabled = true;
      try {
        const r = await writeStoryboard({
          state,
          brief: { theme: sb.theme, selling: sb.selling, script: sb.script, style: sb.style, aspect: sb.aspect, duration: sb.duration, shotCount: sb.shotCount },
          onStatus: (txt) => setMsg(txt),
        });
        sb.title = r.title || sb.title;
        sb.script = r.script || sb.script;
        sb.shots = r.shots;
        sb.updatedAt = nowISO();
        studio.msgs = {};
        studio.busyShot = {};
        saveState();
        toast(`DeepSeek 已写出 ${r.shots.length} 镜`);
        renderStudio(view);
      } catch (err) {
        setMsg('写分镜失败：' + (err.message || err), 'err');
        btn.disabled = false;
      }
      return;
    }

    const delId = b.dataset.shDel;
    if (delId) {
      const i = sb.shots.findIndex(x => x.id === delId);
      if (i < 0) return;
      const ok = await confirmModal('删除镜头', `删除 S${String(i + 1).padStart(2, '0')}？`, '删除', true);
      if (!ok) return;
      sb.shots.splice(i, 1); sb.updatedAt = nowISO(); saveState(); renderStudio(view);
      return;
    }
    if (b.dataset.shUp !== undefined || b.dataset.shDown !== undefined) {
      const up = b.dataset.shUp !== undefined;
      const i = Number(up ? b.dataset.shUp : b.dataset.shDown);
      const j = up ? i - 1 : i + 1;
      if (j < 0 || j >= sb.shots.length) return;
      const tmp = sb.shots[i]; sb.shots[i] = sb.shots[j]; sb.shots[j] = tmp;
      sb.updatedAt = nowISO(); saveState(); renderStudio(view);
      return;
    }
    const id = b.dataset.shImg || b.dataset.shPick || b.dataset.shUnref || b.dataset.shCompile || b.dataset.shPolish || b.dataset.shCopy || b.dataset.shVideo || b.dataset.shVoice;
    if (!id) return;
    const idx = sb.shots.findIndex(x => x.id === id);
    const s = idx >= 0 ? sb.shots[idx] : null;
    if (!s) return;

    if (b.dataset.shVoice) {
      try {
        if (!s.voiceFile || !s.voiceFile.path) { toast('这一镜还没配音', true); return; }
        const f = await FSA.readFileAt(ws.handle, s.voiceFile.path);
        const url = URL.createObjectURL(f);
        const a = new Audio(url);
        a.onended = () => URL.revokeObjectURL(url);
        await a.play();
        toast(`播放配音（${Number(s.voiceFile.dur || 0).toFixed(1)}s）`);
      } catch (err) { toast('播放失败：' + (err.message || err), true); }
      return;
    }
    if (b.dataset.shVideo) {
      await generateShotVideoInline(view, { isFree, t, o, sb, s, idx });
      return;
    }

    if (b.dataset.shImg) {
      await generateShotImage(view, isFree ? { name: sb.theme || sb.title || '未命名' } : t, isFree ? { no: '自由创作' } : o, sb, s);
      return;
    }
    if (b.dataset.shPick) {
      const a = await pickAssetModal();
      if (!a) return;
      s.ref = { path: a.relPath, thumb: a.thumb || '', name: a.name };
      sb.updatedAt = nowISO(); saveState(); renderStudio(view);
      toast('已设为参考图（@图1）');
      return;
    }
    if (b.dataset.shUnref) { s.ref = null; s.refNote = ''; sb.updatedAt = nowISO(); saveState(); renderStudio(view); return; }
    if (b.dataset.shCompile) {
      s.videoPrompt = compileShot(sb.model, sb, s, idx);
      sb.updatedAt = nowISO(); saveState(); renderStudio(view);
      toast(`S${String(idx + 1).padStart(2, '0')} 已按 ${modelInfo(sb.model).name} 规范生成`);
      return;
    }
    if (b.dataset.shCopy) { copyText(s.videoPrompt || compileShot(sb.model, sb, s, idx), toast); return; }
    if (b.dataset.shPolish) {
      if (!llmConfigured(state)) { toast('先在 设置 → 生成模型 填 DeepSeek API Key', true); return; }
      if (studio.busyShot[s.id]) return;
      studio.busyShot[s.id] = true;
      studio.msgs[s.id] = { text: 'DeepSeek 按规范优化中…', cls: '' };
      paintShotMsg(view, s.id);
      b.disabled = true;
      try {
        const txt = await polishShotPrompt({ state, modelId: sb.model, sb, shot: s, idx });
        s.videoPrompt = txt;
        studio.busyShot[s.id] = false;
        studio.msgs[s.id] = { text: 'DeepSeek 已优化', cls: 'ok' };
        sb.updatedAt = nowISO(); saveState(); renderStudio(view);
        toast('已按 ' + modelInfo(sb.model).name + ' 规范优化');
      } catch (err) {
        studio.busyShot[s.id] = false;
        studio.msgs[s.id] = { text: '优化失败：' + (err.message || err), cls: 'err' };
        b.disabled = false;
        paintShotMsg(view, s.id);
      }
    }
  };

  refreshStudioPreview(view, sb);
}

/* ============================== 回收槽 ============================== */

async function scanInbox() {
  if (ws.status !== 'granted' || !ws.handle) { toast('先连接工作区文件夹', true); return null; }
  try {
    await FSA.ensureStructure(ws.handle);
    ui.inboxList = await FSA.scanInbox(ws.handle);
    return ui.inboxList;
  } catch (e) {
    toast('扫描失败：' + e.message, true);
    return null;
  }
}

function renderInbox(view) {
  $('#topActions').innerHTML = `
    <button class="btn primary" id="ibScan">扫描回收槽</button>
    <button class="btn" id="ibOpenDir">回收槽放文件说明</button>`;
  $('#ibScan').onclick = async () => {
    if (ui.inboxScanning) return;
    ui.inboxScanning = true;
    const btn = $('#ibScan'); btn.disabled = true; btn.textContent = '扫描中…';
    await scanInbox();
    ui.inboxScanning = false;
    btn.disabled = false; btn.textContent = '扫描回收槽';
    render();
    toast(ui.inboxList ? `扫到 ${ui.inboxList.length} 个文件` : '扫描失败');
  };
  $('#ibOpenDir').onclick = () => modalOpen(`
    <h2>回收槽怎么用</h2>
    <div class="modal-sub">V1 的交接靠文件夹完成</div>
    <div class="stack">
      <p>1. 外部工具（ComfyUI / 即梦 / 可灵）出稿后，把文件丢进工作区的 <span class="mono">回收槽/</span> 文件夹（可以建子文件夹）。</p>
      <p>2. 点「扫描回收槽」，下面列出新文件；已入库 / 已忽略的不会再出现。</p>
      <p>3. 建议命名：<span class="mono">&lt;订单编号&gt;__&lt;任务名&gt;__v&lt;版本&gt;.png</span>，例如 <span class="mono">WM-261220-001__商品主图__v2.png</span>，系统会按文件名自动预选任务。</p>
      <p>4. 选好任务点「入库为版本」：文件复制到 <span class="mono">订单交付/编号/任务/vN/</span>，原件留在回收槽不删。</p>
    </div>
    <div class="modal-actions"><button class="btn" id="ibHelpOk">知道了</button></div>`).querySelector('#ibHelpOk').onclick = modalClose;

  if (!FSA.fsSupported) {
    view.innerHTML = `<div class="empty"><b>浏览器不支持本地目录访问</b>请用 Chrome / Edge 打开。</div>`;
    return;
  }
  if (ws.status !== 'granted') {
    view.innerHTML = `<div class="empty"><b>先连接工作区</b>回收槽位于工作区文件夹里的 <span class="mono">回收槽/</span>。</div>`;
    return;
  }
  if (!ui.inboxList) {
    view.innerHTML = `<div class="empty"><b>还没有扫描</b>点右上角「扫描回收槽」。</div>`;
    return;
  }
  if (!ui.inboxList.length) {
    view.innerHTML = `<div class="empty"><b>回收槽是空的</b>把外部工具出稿的文件丢进 工作区/回收槽/ 再扫描。</div>`;
    return;
  }
  if (!state.tasks.length) {
    view.innerHTML = `<div class="empty"><b>还没有任务可分配</b>先新建订单，拆出交付物任务。</div>`;
    return;
  }

  const taskOptions = (selectedId) => `<option value="">— 选任务 —</option>` + state.tasks.map(t => {
    const o = orderOf(t) || {};
    return `<option value="${t.id}" ${t.id === selectedId ? 'selected' : ''}>${esc(o.no || '')} · ${esc(t.name)}</option>`;
  }).join('');

  view.innerHTML = `<div class="card">
    <table class="tbl inbox-tbl">
      <thead><tr><th>文件</th><th>大小 / 时间</th><th>分配任务</th><th>操作</th></tr></thead>
      <tbody>
        ${ui.inboxList.map(e => {
          const proc = state.inbox.processed[e.key];
          const sug = suggestInbox(e, state.orders, state.tasks);
          return `<tr data-key="${esc(e.key)}">
            <td><b>${esc(e.name)}</b><div class="small muted">${e.sub ? esc(e.sub) + '/' : ''}${esc(sug.reason)}</div></td>
            <td class="small muted">${fmtSize(e.size)}<br>${new Date(e.lastModified).toLocaleString('zh-CN', { hour12: false })}</td>
            <td>${proc ? `<span class="badge ${proc.action === 'imported' ? '' : 'soft'}" style="${proc.action === 'imported' ? 'background:var(--ok)' : ''}">${proc.action === 'imported' ? '已入库' : '已忽略'}</span>` : `<select class="input" data-sel="${esc(e.key)}">${taskOptions(sug.taskId)}</select>`}</td>
            <td>${proc ? '' : `<div class="row"><button class="btn sm accent" data-import="${esc(e.key)}">入库为版本</button><button class="btn sm" data-ignore="${esc(e.key)}">忽略</button></div>`}</td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>
  </div>`;

  const entryOf = (key) => ui.inboxList.find(x => x.key === key);
  $$('[data-import]', view).forEach(b => {
    b.onclick = async () => {
      const key = b.dataset.import;
      const entry = entryOf(key);
      const sel = $(`select[data-sel="${CSS.escape(key)}"]`, view);
      const taskId = sel ? sel.value : '';
      const t = taskById(taskId);
      if (!t) { toast('先给这个文件选一个任务', true); return; }
      const o = orderOf(t);
      if (!o) { toast('订单不存在', true); return; }
      try {
        const n = nextVersionNo(t);
        const relDir = `订单交付/${safeName(o.no)}/${safeName(t.name)}/v${n}`;
        const fname = safeName(entry.name);
        const src = await FSA.readInboxFile(ws.handle, entry);
        const thumb = await FSA.makeThumb(src);
        const rec = await FSA.copyInboxTo(ws.handle, entry, relDir, fname);
        filesPush(t, { id: uid('f'), name: rec.name, size: rec.size, type: rec.type, relPath: rec.relPath, thumb }, n, relDir);
        state.inbox.processed[key] = { action: 'imported', at: nowISO(), taskId: t.id };
        saveState(); render(); refreshCurrentPage();
        toast(`已入库为「${t.name}」v${n}`);
      } catch (e) { toast('入库失败：' + e.message, true); }
    };
  });
  $$('[data-ignore]', view).forEach(b => {
    b.onclick = () => {
      state.inbox.processed[b.dataset.ignore] = { action: 'ignored', at: nowISO() };
      saveState(); render(); toast('已忽略');
    };
  });
}

function filesPush(t, fileRec, n, relDir) {
  t.versions.push({ id: uid('v'), n, files: [fileRec], note: '回收槽入库', createdAt: nowISO() });
  t.currentVersion = t.versions[t.versions.length - 1].id;
  if (['待开始', '制作中', '改稿中'].includes(t.status)) t.status = '待审稿';
  void relDir;
}

/* ============================== 素材库 ============================== */

function renderAssets(view) {
  $('#topActions').innerHTML = `<button class="btn primary" id="asUpload">上传素材</button>`;
  $('#asUpload').onclick = () => $('#asInput').click();

  view.innerHTML = `
    <input type="file" id="asInput" multiple hidden />
    ${state.assets.length ? `<div class="asset-grid">
      ${state.assets.map(a => `
        <div class="asset">
          <div class="thumb" data-preview-asset="${esc(a.relPath)}">
            ${a.thumb ? `<img src="${a.thumb}" alt="" />` : `<span class="ph">${esc((a.name.split('.').pop() || 'FILE').toUpperCase())}</span>`}
          </div>
          <div class="info">
            <div class="name">${esc(a.name)}</div>
            <div class="meta">${fmtSize(a.size)} · ${esc((a.createdAt || '').slice(0, 10))}</div>
            <div class="tags">${(a.tags || []).map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div>
            <div class="row" style="margin-top:4px">
              <button class="btn sm" data-tag-asset="${a.id}">改标签</button>
              <button class="btn sm danger" data-del-asset="${a.id}">删</button>
            </div>
          </div>
        </div>`).join('')}
    </div>` : `<div class="empty"><b>素材库是空的</b>上传产品图、logo、参考图、字体，跨订单复用。</div>`}`;

  $('#asInput', view).onchange = async (e) => {
    const fs = Array.from(e.target.files || []);
    if (!fs.length) return;
    if (ws.status !== 'granted' || !ws.handle) { toast('先连接工作区文件夹', true); return; }
    try {
      const d = new Date();
      const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      for (const file of fs) {
        const fname = `${stamp}_${safeName(file.name)}`;
        const relPath = `素材库/${fname}`;
        await FSA.writeFileAt(ws.handle, relPath, file);
        const thumb = await FSA.makeThumb(file);
        state.assets.unshift({ id: uid('a'), name: file.name, relPath, size: file.size, type: file.type || '', tags: [], thumb, createdAt: nowISO() });
      }
      saveState(); render(); toast(`已上传 ${fs.length} 个素材`);
    } catch (err) { toast('上传失败：' + err.message, true); }
  };

  $$('[data-preview-asset]', view).forEach(el => { el.onclick = () => previewFile(el.dataset.previewAsset); });

  $$('[data-tag-asset]', view).forEach(b => {
    b.onclick = () => {
      const a = state.assets.find(x => x.id === b.dataset.tagAsset);
      if (!a) return;
      const m = modalOpen(`
        <h2>编辑标签</h2>
        <div class="modal-sub">${esc(a.name)}</div>
        <div class="field"><label>标签（逗号分隔）</label><input class="input" id="tagInput" value="${esc((a.tags || []).join(', '))}" /></div>
        <div class="modal-actions"><button class="btn" id="tagCancel">取消</button><button class="btn primary" id="tagSave">保存</button></div>`);
      $('#tagCancel', m).onclick = modalClose;
      $('#tagSave', m).onclick = () => {
        a.tags = $('#tagInput', m).value.split(/[,，]/).map(s => s.trim()).filter(Boolean);
        saveState(); modalClose(); render();
      };
    };
  });

  $$('[data-del-asset]', view).forEach(b => {
    b.onclick = async () => {
      const a = state.assets.find(x => x.id === b.dataset.delAsset);
      if (!a) return;
      const ok = await confirmModal('删除素材记录', `删除「${a.name}」的记录？磁盘文件保留。`, '删除', true);
      if (!ok) return;
      state.assets = state.assets.filter(x => x.id !== a.id);
      saveState(); render();
    };
  });
}

/* ============================== 模板与报价 ============================== */

function renderTemplates(view) {
  $('#topActions').innerHTML = `<button class="btn primary" id="tpNew">新建模板</button>`;
  $('#tpNew').onclick = () => openTemplateModal(null);

  view.innerHTML = `
    <div class="card">
      <h3>品类模板 <small>报价 / 工期 / 修改次数为空时显示【待填】</small></h3>
      <table class="tbl">
        <thead><tr><th>业务场景</th><th>服务品类</th><th>默认交付物</th><th>报价</th><th>工期</th><th>修改</th><th></th></tr></thead>
        <tbody>
          ${state.templates.map(t => `
            <tr>
              <td class="nowrap">${esc(t.scene)}</td>
              <td class="nowrap"><b>${esc(t.category)}</b></td>
              <td>${esc(t.deliverables || '')}</td>
              <td class="num nowrap">${fmtMoney(t.price)}</td>
              <td class="nowrap">${t.days ?? '【待填】'}</td>
              <td class="nowrap">${t.revisions ?? '【待填】'}</td>
              <td class="right"><button class="btn sm" data-tpl-edit="${t.id}">编辑</button></td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>

    <div class="card section-gap">
      <div class="spread">
        <h3 style="margin:0">尺寸预设 <small>新增品类 / 平台只改数据</small></h3>
        <button class="btn sm" id="psAdd">添加预设</button>
      </div>
      <table class="tbl mt12">
        <thead><tr><th>分组</th><th>平台</th><th>用途</th><th>常用尺寸</th><th>比例</th><th></th></tr></thead>
        <tbody id="psBody">
          ${state.sizePresets.map(p => presetRow(p)).join('')}
        </tbody>
      </table>
    </div>`;

  $$('[data-tpl-edit]', view).forEach(b => { b.onclick = () => openTemplateModal(b.dataset.tplEdit); });
  $('#psAdd', view).onclick = () => {
    state.sizePresets.push({ id: uid('ps'), group: '自媒体', platform: '', usage: '', size: '', ratio: '' });
    saveState(); render();
  };
  bindPresetRows(view);
}

function presetRow(p) {
  return `<tr data-ps="${p.id}">
    <td><input class="input inline-input" data-psf="group" value="${esc(p.group || '')}" /></td>
    <td><input class="input inline-input" data-psf="platform" value="${esc(p.platform || '')}" /></td>
    <td><input class="input inline-input" data-psf="usage" value="${esc(p.usage || '')}" /></td>
    <td><input class="input inline-input" data-psf="size" value="${esc(p.size || '')}" /></td>
    <td><input class="input inline-input" data-psf="ratio" value="${esc(p.ratio || '')}" style="width:70px" /></td>
    <td class="right"><button class="btn sm danger" data-ps-del="${p.id}">删</button></td>
  </tr>`;
}

function bindPresetRows(view) {
  $$('[data-ps]', view).forEach(tr => {
    const p = state.sizePresets.find(x => x.id === tr.dataset.ps);
    if (!p) return;
    $$('[data-psf]', tr).forEach(inp => {
      inp.onchange = () => { p[inp.dataset.psf] = inp.value.trim(); saveState(); };
    });
  });
  $$('[data-ps-del]', view).forEach(b => {
    b.onclick = () => { state.sizePresets = state.sizePresets.filter(x => x.id !== b.dataset.psDel); saveState(); render(); };
  });
}

function openTemplateModal(tplId) {
  const t = tplId ? state.templates.find(x => x.id === tplId) : null;
  const isNew = !t;
  const scenes = Object.keys(SCENE_CATEGORIES);
  const m = modalOpen(`
    <h2>${isNew ? '新建模板' : '编辑模板'}</h2>
    <div class="modal-sub">模板驱动新建订单的默认值</div>
    <div class="form-grid">
      <div class="field"><label>业务场景</label>
        <select class="input" id="tmScene">${scenes.map(s => `<option ${t && t.scene === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
      </div>
      <div class="field"><label>服务品类</label><input class="input" id="tmCat" value="${esc(t ? t.category : '')}" /></div>
      <div class="field full"><label>默认交付物</label><textarea class="input" id="tmDel">${esc(t ? t.deliverables : '')}</textarea></div>
      <div class="field full"><label>输出规格（写进提示词）</label><input class="input" id="tmSpec" value="${esc(t ? (t.spec || '') : '')}" /></div>
      <div class="field"><label>报价（元，空 = 待填）</label><input class="input" id="tmPrice" type="number" min="0" value="${t && t.price !== null && t.price !== undefined ? t.price : ''}" /></div>
      <div class="field"><label>工期（天，空 = 待填）</label><input class="input" id="tmDays" type="number" min="1" value="${t && t.days !== null && t.days !== undefined ? t.days : ''}" /></div>
      <div class="field"><label>修改次数（空 = 待填）</label><input class="input" id="tmRev" type="number" min="0" value="${t && t.revisions !== null && t.revisions !== undefined ? t.revisions : ''}" /></div>
      <div class="field full"><label>验收清单（每行一条）</label><textarea class="input" id="tmCheck" style="min-height:110px">${esc(t ? (t.checklist || []).map(c => c.text).join('\n') : '')}</textarea></div>
    </div>
    <div class="modal-actions">
      ${isNew ? '' : `<button class="btn danger" id="tmDelBtn" style="margin-right:auto">删除模板</button>`}
      <button class="btn" id="tmCancel">取消</button>
      <button class="btn primary" id="tmSave">保存</button>
    </div>`, true);

  $('#tmCancel', m).onclick = modalClose;
  $('#tmSave', m).onclick = () => {
    const scene = $('#tmScene', m).value;
    const category = $('#tmCat', m).value.trim();
    if (!category) { toast('品类不能为空', true); return; }
    const dup = state.templates.find(x => x.scene === scene && x.category === category && (!t || x.id !== t.id));
    if (dup) { toast('该场景下已有同名品类模板', true); return; }
    const num = (v) => (v === '' ? null : Number(v));
    const data = {
      scene, category,
      deliverables: $('#tmDel', m).value.trim(),
      spec: $('#tmSpec', m).value.trim(),
      price: num($('#tmPrice', m).value),
      days: num($('#tmDays', m).value),
      revisions: num($('#tmRev', m).value),
      checklist: $('#tmCheck', m).value.split(/\r?\n/).map(s => s.trim()).filter(Boolean).map(text => ({ text, done: false })),
    };
    if (t) Object.assign(t, data);
    else state.templates.push(Object.assign({ id: uid('tpl') }, data));
    saveState(); modalClose(); render(); toast('模板已保存');
  };
  const delBtn = $('#tmDelBtn', m);
  if (delBtn) delBtn.onclick = () => {
    state.templates = state.templates.filter(x => x.id !== t.id);
    saveState(); modalClose(); render(); toast('模板已删除');
  };
}

/* ============================== 能力与作品 ============================== */

function renderWorks(view) {
  const cap = state.capability;
  const sel = cap.selected || {};
  view.innerHTML = `
    <div class="card">
      <h3>接单能力 <small>对齐企鹅微单口径，决定平台派什么单</small></h3>
      <div class="form-grid">
        <div class="field"><label>接单状态</label>
          <label class="row" style="cursor:pointer"><input type="checkbox" id="capAccept" ${cap.accepting ? 'checked' : ''} /> <span>接单中（平台可派单）</span></label>
        </div>
        <div class="field"><label>每周接单量</label><input class="input" id="capWeekly" type="number" min="0" value="${cap.weeklyCapacity ?? 0}" /></div>
        <div class="field full"><label>简介 / 能力说明</label><textarea class="input" id="capBio" placeholder="擅长品类、交付速度、工具栈等">${esc(cap.bio || '')}</textarea></div>
      </div>
      <div class="mt12">
        <div class="small muted" style="margin-bottom:4px">内容形式</div>
        <div class="row">
          ${['图文', '短视频', '口播', '混剪', '直播切片'].map(f => {
            const on = (cap.formats || []).includes(f);
            return `<label class="row" style="cursor:pointer;border:1px solid ${on ? 'var(--accent)' : 'var(--line)'};border-radius:7px;padding:4px 10px;background:${on ? '#fff4ee' : 'var(--card)'}">
              <input type="checkbox" data-cap-format="${f}" ${on ? 'checked' : ''} /><span>${f}</span>
            </label>`;
          }).join('')}
        </div>
      </div>
      <div class="mt12">
        ${Object.keys(SCENE_CATEGORIES).map(scene => `
          <div style="margin-top:10px">
            <div class="small muted" style="margin-bottom:4px">${scene}</div>
            <div class="row">
              ${SCENE_CATEGORIES[scene].map(cat => {
                const on = (sel[scene] || []).includes(cat);
                return `<label class="row" style="cursor:pointer;border:1px solid ${on ? 'var(--accent)' : 'var(--line)'};border-radius:7px;padding:4px 10px;background:${on ? '#fff4ee' : 'var(--card)'}">
                  <input type="checkbox" data-cap-scene="${scene}" data-cap-cat="${cat}" ${on ? 'checked' : ''} />
                  <span>${cat}</span>
                </label>`;
              }).join('')}
            </div>
          </div>`).join('')}
      </div>
      <div class="row mt12"><button class="btn primary" id="capSave">保存能力标签</button></div>
    </div>

    <div class="card section-gap">
      <div class="spread">
        <h3 style="margin:0">作品集 <small>${state.works.length} 件</small></h3>
        <div><button class="btn sm primary" id="wkAdd">上传作品</button><input type="file" id="wkInput" accept="image/*" multiple hidden /></div>
      </div>
      ${state.works.length ? `<div class="asset-grid mt12">
        ${state.works.map(w => `
          <div class="asset">
            <div class="thumb">${w.cover ? `<img src="${w.cover}" alt="" />` : '<span class="ph">无封面</span>'}</div>
            <div class="info">
              <div class="name">${esc(w.title)}</div>
              <div class="meta">${esc(w.scene)} / ${esc(w.category)}</div>
              <div class="meta">${esc(w.note || '')}</div>
              <div class="row" style="margin-top:4px">
                <button class="btn sm" data-edit-work="${w.id}">编辑</button>
                <button class="btn sm danger" data-del-work="${w.id}">删</button>
              </div>
            </div>
          </div>`).join('')}
      </div>` : `<div class="empty mt12"><b>还没有作品</b>在任务的版本里点「设为作品」，或点右上角上传。</div>`}
    </div>`;

  $('#capSave', view).onclick = () => {
    cap.accepting = $('#capAccept', view).checked;
    cap.weeklyCapacity = Number($('#capWeekly', view).value) || 0;
    cap.bio = $('#capBio', view).value.trim();
    const next = {};
    $$('[data-cap-scene]', view).forEach(cb => {
      if (!cb.checked) return;
      const s = cb.dataset.capScene;
      (next[s] = next[s] || []).push(cb.dataset.capCat);
    });
    cap.selected = next;
    cap.formats = $$('[data-cap-format]', view).filter(cb => cb.checked).map(cb => cb.dataset.capFormat);
    saveState(); render(); toast('能力标签已保存');
  };

  $('#wkAdd', view).onclick = () => $('#wkInput', view).click();
  $('#wkInput', view).onchange = async (e) => {
    const fs = Array.from(e.target.files || []);
    if (!fs.length) return;
    for (const file of fs) {
      const cover = await FSA.makeThumb(file, 480);
      state.works.unshift({
        id: uid('w'), title: file.name.replace(/\.[^.]+$/, ''), scene: '', category: '',
        cover: cover || '', note: '手动上传', source: 'upload', createdAt: nowISO(),
      });
    }
    saveState(); render(); toast('作品已添加');
  };
  $$('[data-edit-work]', view).forEach(b => {
    b.onclick = () => {
      const w = state.works.find(x => x.id === b.dataset.editWork);
      if (!w) return;
      openWorkModal(w);
    };
  });
  $$('[data-del-work]', view).forEach(b => {
    b.onclick = () => { state.works = state.works.filter(x => x.id !== b.dataset.delWork); saveState(); render(); toast('已删除'); };
  });
}

function openWorkModal(w) {
  const scenes = Object.keys(SCENE_CATEGORIES);
  const m = modalOpen(`
    <h2>编辑作品</h2>
    <div class="modal-sub">${esc(w.note || '')}</div>
    <div class="form-grid">
      <div class="field full"><label>标题</label><input class="input" id="wkTitle" value="${esc(w.title || '')}" /></div>
      <div class="field"><label>业务场景</label>
        <select class="input" id="wkScene">
          <option value="">— 不填 —</option>
          ${scenes.map(s => `<option ${w.scene === s ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
      </div>
      <div class="field"><label>服务品类</label>
        <select class="input" id="wkCat"><option value="">— 不填 —</option></select>
      </div>
      <div class="field full"><label>说明</label><textarea class="input" id="wkNote">${esc(w.note || '')}</textarea></div>
    </div>
    <div class="modal-actions"><button class="btn" id="wkCancel">取消</button><button class="btn primary" id="wkSave">保存</button></div>`);
  const sceneSel = $('#wkScene', m), catSel = $('#wkCat', m);
  const fillCats = (sel) => {
    const cats = SCENE_CATEGORIES[sceneSel.value] || [];
    catSel.innerHTML = `<option value="">— 不填 —</option>` + cats.map(c => `<option ${c === sel ? 'selected' : ''}>${c}</option>`).join('');
  };
  fillCats(w.category || '');
  sceneSel.onchange = () => fillCats('');
  $('#wkCancel', m).onclick = modalClose;
  $('#wkSave', m).onclick = () => {
    w.title = $('#wkTitle', m).value.trim() || w.title;
    w.scene = sceneSel.value;
    w.category = catSel.value;
    w.note = $('#wkNote', m).value.trim();
    saveState(); modalClose(); render(); toast('作品已更新');
  };
}

/* ============================== 设置 ============================== */

/** 环境自检：工作区、运行方式、ffmpeg、配音、DeepSeek、视频平台、ComfyUI */
async function runSelfCheck(view, sel = '#scBox', ffmpegPathOverride) {
  const box = $(sel, view);
  if (!box) return;
  const rows = [];
  const paintSc = () => {
    box.innerHTML = rows.map(r => `<div class="sc-row ${r.ok === true ? 'ok' : r.ok === false ? 'err' : 'wait'}"><span class="sc-ico">${r.ok === true ? '✓' : r.ok === false ? '✗' : '…'}</span><b>${esc(r.label)}</b><span class="hint">${esc(r.detail || '')}</span></div>`).join('');
  };
  rows.push({ ok: ws.status === 'granted', label: '工作区', detail: ws.status === 'granted' ? '已连接：' + wsLabel() : '未连接：到「设置 → 工作区」选择文件夹（成片与素材都写进这里）' });
  rows.push({ ok: FSA.isNativeApp ? true : false, label: '运行方式', detail: FSA.isNativeApp ? 'Windows 桌面客户端（本地成片合成可用）' : '当前是浏览器网页版：可写分镜 / 出图，成片合成需桌面客户端' });
  rows.push({ ok: null, label: 'ffmpeg / 配音服务', detail: '检测中…' });
  paintSc();
  const pl = state.settings.gen.pipeline;
  let st = null;
  try {
    const fp = ffmpegPathOverride !== undefined ? ffmpegPathOverride : (pl.ffmpegPath || '');
    st = await getMediaStatus(fp);
    const f = st.ffmpeg || {};
    if (f.ok) {
      const hasSub = f.filters && (f.filters.ass || f.filters.subtitles);
      const hasEnc = f.encoders && f.encoders.libx264 && f.encoders.aac;
      rows[2] = { ok: !!(hasSub && hasEnc), label: 'ffmpeg', detail: `可用（${f.version}）· ${f.ffmpeg}${hasSub ? '' : ' · 缺少字幕滤镜 libass，请换 full build'}${hasEnc ? '' : ' · 缺少 libx264 / aac 编码器'}` };
    } else {
      rows[2] = { ok: false, label: 'ffmpeg', detail: (f.error || '未找到 ffmpeg') };
    }
    rows.push({ ok: true, label: '配音', detail: 'Edge 在线朗读（免费，无需 Key）' + (st.tts && st.tts.sapi ? '；失败时自动退 Windows 离线语音' : '；当前系统无离线语音兜底') });
  } catch (e) {
    rows[2] = { ok: false, label: 'ffmpeg / 配音服务', detail: '本地媒体服务不可用：' + (e.message || e) };
  }
  rows.push({ ok: llmConfigured(state), label: 'DeepSeek', detail: llmConfigured(state) ? '已配置：' + llmCfg(state).model + '（写分镜 / 优化提示词）' : '未填 Key：仍可手写分镜；自动写分镜需先填（设置 → 生成模型）' });
  const rp = readyProviders(state);
  rows.push({ ok: rp.length ? true : null, label: '线上视频平台', detail: rp.length ? '已启用：' + rp.map(id => (providerDef(id) || {}).name || id).join('、') : '未配置：可用「分镜图 + 运镜」本地免费成片；要 AI 视频再到「视频生成平台」填 Key' });
  const ci = rows.length;
  rows.push({ ok: null, label: 'ComfyUI（本机出图）', detail: '检测中…' });
  paintSc();
  try { await comfy.health(); rows[ci] = { ok: true, label: 'ComfyUI（本机出图）', detail: '已连通 127.0.0.1:3198' }; }
  catch (e) { rows[ci] = { ok: null, label: 'ComfyUI（本机出图）', detail: '未连通（先启动 ComfyUI；或在 设置 → 云端 API 通道 启用云端出图）' }; }
  paintSc();
}

function renderSettings(view) {
  const comfyCfg = state.settings.comfy;
  const apiCfg = state.settings.api;
  const genCfg = state.settings.gen;
  const llmCfgNow = genCfg.llm;
  const pl = genCfg.pipeline || {};
  const subCfg = pl.subtitle || { enabled: true, scale: 1, position: 'bottom', color: 'white' };
  view.innerHTML = `
    <div class="stack">
      <div class="card">
        <h3>工作区</h3>
        <p class="small">当前：${ws.status === 'granted' ? '已连接 <b>' + esc(wsLabel()) + '</b>' : (ws.handle ? '待授权 <b>' + esc(wsLabel()) + '</b>' : '<span class="muted">未连接</span>')}</p>
        <div class="row">
          <button class="btn primary" id="stConnect">${ws.handle ? '重新选择工作区' : '选择工作区'}</button>
          ${ws.handle && ws.status !== 'granted' ? '<button class="btn accent" id="stRestore">恢复工作区授权</button>' : ''}
          <button class="btn" id="stWrite">立即写回 工作台数据.json</button>
        </div>
        <p class="hint mt8">工作区文件夹内会自动建：素材库/、回收槽/、订单交付/、交付包/ 与 工作台数据.json。</p>
      </div>

      <div class="card">
        <h3>常用工具链接 <small>显示在总览快捷工具</small></h3>
        <table class="tbl">
          <thead><tr><th>名称</th><th>链接</th><th></th></tr></thead>
          <tbody id="stTools">
            ${(state.settings.tools || []).map((t, i) => `
              <tr data-tool="${i}">
                <td><input class="input inline-input" data-tf="name" value="${esc(t.name)}" /></td>
                <td><input class="input inline-input" data-tf="url" value="${esc(t.url)}" style="width:100%" /></td>
                <td class="right"><button class="btn sm danger" data-tool-del="${i}">删</button></td>
              </tr>`).join('')}
          </tbody>
        </table>
        <div class="row mt8">
          <button class="btn sm" id="stToolAdd">添加工具</button>
          <button class="btn sm primary" id="stToolSave">保存工具</button>
        </div>
      </div>

      <div class="card">
        <h3>本机 ComfyUI <small>MOSS + 观澜 LoRA 出图</small></h3>
        <div class="form-grid">
          <div class="field full"><label>ComfyUI 目录 <span class="hint">（留空 = 默认 D:\\ComfyUI\\ComfyUI V-30.0\\ComfyUI V-30.0\\ComfyUI-V30）</span></label><input class="input" id="stComfyDir" placeholder="D:\\ComfyUI\\...\\ComfyUI-V30" value="${esc(comfyCfg.dir || '')}" /></div>
          <div class="field"><label>观澜 LoRA 强度 <span class="hint">（0 = 不用 LoRA；建议 0.8）</span></label><input class="input" id="stLoraStrength" type="number" step="0.1" min="0" max="2" value="${comfyCfg.loraStrength ?? 0.8}" /></div>
          <div class="field"><label>步数 <span class="hint">（MOSS 固定 25）</span></label><input class="input" id="stSteps" type="number" min="1" value="${comfyCfg.steps ?? 25}" /></div>
          <div class="field"><label>默认宽</label><input class="input" id="stW" type="number" value="${comfyCfg.defaultWidth ?? 1024}" /></div>
          <div class="field"><label>默认高</label><input class="input" id="stH" type="number" value="${comfyCfg.defaultHeight ?? 1024}" /></div>
        </div>
        <div class="row mt8">
          <button class="btn accent" id="stComfyStart">启动 ComfyUI</button>
          <button class="btn" id="stComfyTest">测试连接</button>
          <button class="btn primary" id="stComfySave">保存</button>
          <span class="gen-status" id="stComfyMsg"></span>
        </div>
        <p class="hint mt8">桌面端「启动 ComfyUI」自动拉起本机引擎（端口 3198，约 30–60 秒；关闭工作台时一并关闭）；生成台出图时若未启动也会自动拉起。出图不经过云端，工作流模板：<code>workflows/moss-guanlan-t2i.json</code>（MOSS 主模型 + 观澜 LoRA + 25 步 / CFG 2.5）。</p>
      </div>

      <div class="card">
        <h3>云端 API 通道 <small>第二个输出通道 · 预留</small></h3>
        <div class="form-grid">
          <div class="field"><label>启用</label>
            <label class="row" style="cursor:pointer"><input type="checkbox" id="apiEnabled" ${apiCfg.enabled ? 'checked' : ''} /> <span>启用云端 API 出图</span></label>
          </div>
          <div class="field"><label>名称（显示在通道下拉）</label><input class="input" id="apiName" value="${esc(apiCfg.name || '')}" /></div>
          <div class="field full"><label>接口地址</label><input class="input" id="apiUrl" placeholder="https://api.example.com/v1/images/generations" value="${esc(apiCfg.url || '')}" /></div>
          <div class="field"><label>方法</label><select class="input" id="apiMethod"><option ${apiCfg.method === 'POST' ? 'selected' : ''}>POST</option><option ${apiCfg.method === 'GET' ? 'selected' : ''}>GET</option></select></div>
          <div class="field"><label>结果字段路径（点号）</label><input class="input" id="apiResultPath" value="${esc(apiCfg.resultPath || '')}" placeholder="data.images" /></div>
          <div class="field full"><label>请求头（JSON；密钥放这里，仅存本机）</label><textarea class="input mono" id="apiHeaders" placeholder='{"Authorization":"Bearer sk-..."}'>${esc(apiCfg.headers || '')}</textarea></div>
          <div class="field full"><label>请求体模板（占位符：{{prompt}} {{negative}} {{width}} {{height}} {{count}} {{seed}}）</label><textarea class="input mono" id="apiBody">${esc(apiCfg.bodyTemplate || '')}</textarea></div>
        </div>
        <div class="row mt8">
          <button class="btn" id="apiTest">校验配置</button>
          <button class="btn primary" id="apiSave">保存</button>
          <span class="gen-status" id="apiMsg"></span>
        </div>
        <p class="hint mt8">按平台文档填地址 / 请求头 / 请求体模板；结果字段路径指向返回 JSON 里图片 URL 或 base64 的数组（如 data.images）。请求经本地 /api/proxy 发出，避开浏览器 CORS。启用保存后，任务抽屉的「输出通道」才会出现「云端 API」。</p>
      </div>

      <div class="card" id="cardFilm">
        <h3>成片与配音 <small>本地免费：Edge 朗读 / Windows 离线语音 + ffmpeg 合成；字幕、AI 标识自动烧进成片</small></h3>
        <div class="form-grid">
          <div class="field"><label>默认成片方式</label>
            <select class="input" id="plMode">
              <option value="auto" ${pl.mode === 'auto' ? 'selected' : ''}>自动（有已启用的视频平台 → 逐镜 AI 视频；否则 → 分镜图 + 运镜）</option>
              <option value="frames" ${pl.mode === 'frames' ? 'selected' : ''}>分镜图 + 运镜（本地免费）</option>
              <option value="shots" ${pl.mode === 'shots' ? 'selected' : ''}>逐镜 AI 视频（线上 API 计费）</option>
              <option value="whole" ${pl.mode === 'whole' ? 'selected' : ''}>整片 AI 视频直出（线上 API 计费）</option>
            </select>
          </div>
          <div class="field"><label>口播音色 <span class="hint">（Edge 在线朗读，免费）</span></label>
            <select class="input" id="plVoice">${VOICE_LIST.map(v => `<option value="${v.id}" ${pl.voice === v.id ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}</select>
          </div>
          <div class="field"><label>语速（%，-50 ~ +100）</label><input class="input" id="plRate" type="number" min="-50" max="100" step="5" value="${Number(pl.rate) || 0}" /></div>
          <div class="field"><label>配音引擎</label>
            <select class="input" id="plTtsEngine">
              <option value="auto" ${pl.ttsEngine === 'auto' ? 'selected' : ''}>自动（先 Edge 在线，失败自动退 Windows 离线语音）</option>
              <option value="edge" ${pl.ttsEngine === 'edge' ? 'selected' : ''}>只用 Edge 在线朗读（音质好）</option>
              <option value="sapi" ${pl.ttsEngine === 'sapi' ? 'selected' : ''}>只用 Windows 离线语音（断网也能用）</option>
            </select>
          </div>
          <div class="field"><label>视频分辨率 <span class="hint">（线上视频模型输出）</span></label>
            <select class="input" id="plRes">
              <option value="480p" ${pl.resolution === '480p' ? 'selected' : ''}>480p（最快最省）</option>
              <option value="720p" ${pl.resolution === '720p' ? 'selected' : ''}>720p</option>
              <option value="1080p" ${pl.resolution === '1080p' ? 'selected' : ''}>1080p</option>
            </select>
          </div>
          <div class="field"><label>字幕</label>
            <label class="row" style="cursor:pointer"><input type="checkbox" id="plSubOn" ${subCfg.enabled !== false ? 'checked' : ''}/> <span>把每镜「字幕」烧进画面</span></label>
          </div>
          <div class="field"><label>字幕字号</label><select class="input" id="plSubScale"><option value="0.85" ${Number(subCfg.scale) === 0.85 ? 'selected' : ''}>小</option><option value="1" ${Number(subCfg.scale) === 1 || !subCfg.scale ? 'selected' : ''}>标准</option><option value="1.2" ${Number(subCfg.scale) === 1.2 ? 'selected' : ''}>大</option></select></div>
          <div class="field"><label>字幕位置</label><select class="input" id="plSubPos"><option value="bottom" ${subCfg.position === 'bottom' ? 'selected' : ''}>底部（推荐，避开平台按钮）</option><option value="middle" ${subCfg.position === 'middle' ? 'selected' : ''}>居中</option><option value="top" ${subCfg.position === 'top' ? 'selected' : ''}>顶部</option></select></div>
          <div class="field"><label>字幕颜色</label><select class="input" id="plSubColor"><option value="white" ${subCfg.color !== 'yellow' ? 'selected' : ''}>白色描边</option><option value="yellow" ${subCfg.color === 'yellow' ? 'selected' : ''}>黄色描边</option></select></div>
          <div class="field"><label>AI 生成标识 <span class="hint">（合规：默认开启）</span></label>
            <label class="row" style="cursor:pointer"><input type="checkbox" id="plAiLabel" ${pl.aiLabel !== false ? 'checked' : ''}/> <span>在成片角落标注 AI 生成</span></label>
          </div>
          <div class="field"><label>标识文字</label><input class="input" id="plAiLabelText" value="${esc(pl.aiLabelText || '内容由AI生成')}" /></div>
          <div class="field full"><label>背景音乐 BGM <span class="hint">（可选；本地音频文件，混进成片并自动淡出）</span></label>
            <div class="row"><input class="input" id="plBgmPath" style="flex:1" placeholder="未选择" value="${esc(pl.bgmPath || '')}" /><button class="btn sm" id="plBgmPick">选择音频…</button><button class="btn sm ghost" id="plBgmClear">清除</button></div>
          </div>
          <div class="field"><label>BGM 音量（0–1）</label><input class="input" id="plBgmVol" type="number" min="0" max="1" step="0.05" value="${pl.bgmVolume ?? 0.15}" /></div>
          <div class="field"><label>ffmpeg 路径 <span class="hint">（留空自动查找；可填 ffmpeg.exe 或所在文件夹）</span></label>
            <div class="row"><input class="input" id="plFfmpeg" style="flex:1" placeholder="自动查找 PATH / 常见目录" value="${esc(pl.ffmpegPath || '')}" /><button class="btn sm" id="plFfmpegPick">选择…</button></div>
          </div>
        </div>
        <div class="row mt8">
          <button class="btn primary" id="plSave">保存成片设置</button>
          <button class="btn" id="plCheck">检测 ffmpeg / 配音</button>
          <button class="btn sm" id="plVoiceTest">试听配音</button>
          <span class="gen-status" id="plMsg"></span>
        </div>
        <div id="plMediaBox" class="selfcheck mt8"></div>
        <p class="hint mt8">配音默认走 Edge 在线朗读（免费、无需 Key，仅合成时联网）；断网或服务不可用时自动退回 Windows 离线语音。成片合成用本机 ffmpeg（免费开源，需自行安装，推荐 gyan.dev 的 full build；不随程序捆绑）。</p>
      </div>

      <div class="card" id="cardVideoApi">
        <h3>视频生成平台 <small>线上视频模型：按平台计费，用你自己的 Key（只存本机）；不填也能用本地「分镜图 + 运镜」成片</small></h3>
        <div class="stack">
          ${VIDEO_PROVIDERS.map(p => {
            const c = videoCfg(state, p.id);
            return `
          <div class="video-plat" data-plat="${p.id}">
            <div class="spread">
              <div><b>${esc(p.name)}</b> <span class="hint">${esc(p.vendor || '')} · ${p.minDur}–${p.maxDur} 秒 · ${esc(p.resolutions.join(' / '))}${p.hasNativeAudio ? ' · 原生声音' : ''}</span></div>
              <label class="row" style="cursor:pointer"><input type="checkbox" data-pf="enabled" ${c.enabled ? 'checked' : ''}/> <span>启用</span></label>
            </div>
            <div class="form-grid mt8">
              <div class="field"><label>API Key（只存本机）</label><input class="input" type="password" autocomplete="off" data-pf="apiKey" placeholder="平台 API Key" value="${esc(c.apiKey)}" /></div>
              <div class="field"><label>接口地址</label><input class="input" data-pf="baseUrl" placeholder="https://…" value="${esc(c.baseUrl)}" /></div>
              <div class="field"><label>模型 ID / 接入点</label><input class="input" data-pf="model" value="${esc(c.model)}" /></div>
              <div class="field"><label>接口风格</label><select class="input" data-pf="apiStyle">${API_STYLES.map(s => `<option value="${s.v}" ${c.apiStyle === s.v ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}</select></div>
            </div>
            <div class="row mt8" style="flex-wrap:wrap"><span class="hint" style="flex:1;min-width:240px">${esc(p.note)}</span>${p.docUrl ? `<a href="${esc(p.docUrl)}" target="_blank" rel="noreferrer" data-ext="${esc(p.docUrl)}">官方文档</a>` : ''}<button class="btn sm" data-plat-test="${p.id}">校验配置</button><span class="gen-status" data-plat-msg="${p.id}"></span></div>
          </div>`;
          }).join('')}
        </div>
        <div class="row mt8"><button class="btn primary" id="plSaveVideo">保存视频平台配置</button><span class="hint">Key 只保存在本机工作台数据；提交生成任务时经本地代理发往你填写的平台地址。</span></div>
      </div>

      <div class="card">
        <h3>生成模型 <small>DeepSeek 写分镜 / 优化提示词 · 视频模型提示词规范</small></h3>
        <div class="form-grid">
          <div class="field"><label>DeepSeek API Key（只存本机）</label><input class="input" id="llmKey" type="password" autocomplete="off" placeholder="sk-..." value="${esc(llmCfgNow.apiKey || '')}" /></div>
          <div class="field"><label>接口地址</label><input class="input" id="llmBase" value="${esc(llmCfgNow.baseUrl || 'https://api.deepseek.com')}" /></div>
          <div class="field"><label>模型</label><input class="input" id="llmModel" list="llmModels" value="${esc(llmCfgNow.model || 'deepseek-chat')}" /><datalist id="llmModels"><option value="deepseek-chat"></option><option value="deepseek-reasoner"></option></datalist></div>
          <div class="field"><label>温度（0–1.5，越高越发散）</label><input class="input" id="llmTemp" type="number" step="0.1" min="0" max="1.5" value="${llmCfgNow.temperature ?? 0.8}" /></div>
        </div>
        <div class="row mt8">
          <button class="btn primary" id="llmSave">保存</button>
          <button class="btn" id="llmTest">测试连接</button>
          <span class="gen-status" id="llmMsg"></span>
        </div>
        <table class="tbl mt12">
          <thead><tr><th>视频模型</th><th>厂商</th><th>能力</th><th>提示词规范</th></tr></thead>
          <tbody>${VIDEO_MODELS.map(m => `<tr><td class="nowrap"><b>${esc(m.name)}</b></td><td class="nowrap">${esc(m.vendor || '—')}</td><td>${esc(m.brief)}</td><td class="nowrap">${m.official ? '官方规范已录入' : '通用分镜（官方文档待录入）'}</td></tr>`).join('')}</tbody>
        </table>
        <p class="hint mt8">DeepSeek 负责在「生成台」写分镜、按所选视频模型的官方规范优化提示词。视频模型（HappyWan / MAGI-2 / Muse / Seedance 2.6）本版做提示词规范与编译；各平台接口调用下一迭代接入，届时在这里填平台 Key。请求经本地 /api/proxy 发出，Key 只存本机工作台数据、不写进代码。</p>
      </div>

      <div class="card">
        <h3>环境自检 <small>换电脑 / 首次使用先跑一遍</small></h3>
        <div class="row"><button class="btn accent" id="scRun">一键自检</button><span class="hint">检查：工作区 · ffmpeg · 配音 · DeepSeek · 视频平台 · ComfyUI</span></div>
        <div id="scBox" class="selfcheck mt8"></div>
      </div>

      <div class="card">
        <h3>应用更新 <small>GitHub Releases</small></h3>
        <p class="small">当前版本：<b>${updater.info ? 'v' + esc(updater.info.version) : (hasUpdater() ? '（读取中）' : '浏览器网页版')}</b>${updater.info && !updater.info.packaged ? ' · <span class="muted">开发模式</span>' : ''} · 仓库 <a href="https://github.com/${UPDATE_REPO}" target="_blank" rel="noreferrer" id="stRepoLink">${UPDATE_REPO}</a></p>
        <div class="row">
          <button class="btn" id="stUpdateCheck" ${hasUpdater() ? '' : 'disabled'}>检查更新</button>
          <button class="btn" id="stShortcut" ${hasUpdater() && updater.info && updater.info.packaged ? '' : 'disabled'}>创建桌面快捷方式</button>
          ${updater.latest && updater.latest.available ? `<button class="btn primary" id="stUpdateGo">下载并更新到 v${esc(updater.latest.latest)}</button>` : ''}
          <span class="gen-status" id="stUpdateMsg"></span>
        </div>
        <p class="hint mt8">${hasUpdater() ? '启动后自动检查最新版本；有新版本时左侧栏会出现提示，点击即可下载、替换程序文件并自动重启。首次启动会自动在桌面创建「微单工坊」快捷方式（只建一次，删了可点上面的按钮重建）。更新只动程序目录，工作区里的数据不受影响，也不会上传任何数据。' : '浏览器网页版不支持应用内更新；Windows 桌面版启动后会自动检查更新，点击即可一键升级。'}</p>
      </div>

      <div class="card">
        <h3>数据备份</h3>
        <div class="row">
          <button class="btn" id="stExport">导出数据 JSON</button>
          <button class="btn" id="stImportBtn">导入数据 JSON</button>
          <input type="file" id="stImport" accept=".json,application/json" hidden />
        </div>
        <p class="hint mt8">常规备份靠工作区文件夹整体拷贝；导出 / 导入用于手动迁移。</p>
      </div>
    </div>`;

  const c = $('#stConnect', view); if (c) c.onclick = connectWorkspace;
  const r = $('#stRestore', view); if (r) r.onclick = restorePermission;
  $('#stWrite', view).onclick = async () => {
    if (ws.status !== 'granted') { toast('工作区未连接', true); return; }
    try { await writeNow(); toast('已写回 工作台数据.json'); } catch (e) { toast('写回失败：' + e.message, true); }
  };

  // 工具链接
  const readTools = () => $$('#stTools tr', view).map(tr => ({
    id: state.settings.tools[Number(tr.dataset.tool)]?.id || uid('tool'),
    name: $('[data-tf="name"]', tr).value.trim(),
    url: $('[data-tf="url"]', tr).value.trim(),
  })).filter(t => t.name || t.url);
  $('#stToolAdd', view).onclick = () => {
    state.settings.tools = readTools();
    state.settings.tools.push({ id: uid('tool'), name: '', url: '' });
    saveState(); render();
  };
  $('#stToolSave', view).onclick = () => {
    state.settings.tools = readTools();
    saveState(); render(); toast('工具链接已保存');
  };
  $$('[data-tool-del]', view).forEach(b => {
    b.onclick = () => { state.settings.tools = readTools(); state.settings.tools.splice(Number(b.dataset.toolDel), 1); saveState(); render(); };
  });

  // ComfyUI
  const msg = $('#stComfyMsg', view);
  $('#stComfyStart', view).onclick = async () => {
    const dir = $('#stComfyDir', view).value.trim();
    comfyCfg.dir = dir;
    if (!window.wbNative || !window.wbNative.comfyStart) {
      msg.textContent = '「启动 ComfyUI」仅桌面客户端可用；网页版请手动启动 ComfyUI 后点「测试连接」';
      msg.className = 'gen-status err';
      return;
    }
    msg.textContent = await (async () => { try { await comfy.health(); return '已在运行（127.0.0.1:3198），无需重复启动'; } catch (e) { return null; } })() || '';
    if (msg.textContent) { msg.className = 'gen-status ok'; return; }
    msg.textContent = '正在启动 ComfyUI（首次约 30–60 秒）…'; msg.className = 'gen-status';
    try {
      const r = await window.wbNative.comfyStart({ dir: dir || undefined });
      if (!r || !r.ok) { msg.textContent = '启动失败：' + ((r && r.error) || '未知原因'); msg.className = 'gen-status err'; return; }
      msg.textContent = r.already ? 'ComfyUI 已在运行（127.0.0.1:3198）' : `ComfyUI 已启动（约 ${r.seconds ?? '?'} 秒，端口 3198）`;
      msg.className = 'gen-status ok';
    } catch (e) { msg.textContent = '启动失败：' + (e.message || e); msg.className = 'gen-status err'; }
  };
  $('#stComfyTest', view).onclick = async () => {
    msg.textContent = '检查中…'; msg.className = 'gen-status';
    try { const rr = await comfy.health(); msg.textContent = '已连通：' + (rr.devices.join(' / ') || 'ComfyUI'); msg.className = 'gen-status ok'; }
    catch (e) { msg.textContent = e.message; msg.className = 'gen-status err'; }
  };
  $('#stComfySave', view).onclick = () => {
    const g = (sel, def) => { const v = $(sel, view).value; return v === '' ? def : Number(v); };
    comfyCfg.dir = $('#stComfyDir', view).value.trim();
    comfyCfg.loraStrength = Math.max(0, Math.min(2, Number.isFinite(g('#stLoraStrength', 0.8)) ? g('#stLoraStrength', 0.8) : 0.8));
    comfyCfg.steps = g('#stSteps', 25);
    comfyCfg.defaultWidth = g('#stW', 1024);
    comfyCfg.defaultHeight = g('#stH', 1024);
    saveState(); toast('已保存');
  };

  // 云端 API 通道
  const apiMsg = $('#apiMsg', view);
  $('#apiSave', view).onclick = () => {
    const headers = $('#apiHeaders', view).value.trim();
    if (headers) {
      try { JSON.parse(headers); } catch (e) { apiMsg.textContent = '请求头不是合法 JSON'; apiMsg.className = 'gen-status err'; return; }
    }
    apiCfg.enabled = $('#apiEnabled', view).checked;
    apiCfg.name = $('#apiName', view).value.trim() || '云端 API';
    apiCfg.url = $('#apiUrl', view).value.trim();
    apiCfg.method = $('#apiMethod', view).value;
    apiCfg.resultPath = $('#apiResultPath', view).value.trim() || 'data.images';
    apiCfg.headers = headers;
    apiCfg.bodyTemplate = $('#apiBody', view).value.trim();
    saveState(); render(); toast('云端 API 配置已保存');
  };
  $('#apiTest', view).onclick = async () => {
    apiMsg.textContent = '校验中…'; apiMsg.className = 'gen-status';
    try {
      const r = await adapterById('httpapi').health(state);
      apiMsg.textContent = '可用：' + ((r && r.devices) || []).join(' / '); apiMsg.className = 'gen-status ok';
    } catch (e) { apiMsg.textContent = e.message; apiMsg.className = 'gen-status err'; }
  };

  // 生成模型（DeepSeek）
  const llmMsg = $('#llmMsg', view);
  const readLlmForm = () => ({
    apiKey: $('#llmKey', view).value.trim(),
    baseUrl: ($('#llmBase', view).value.trim() || 'https://api.deepseek.com').replace(/\/+$/, ''),
    model: $('#llmModel', view).value.trim() || 'deepseek-chat',
    temperature: Math.min(1.5, Math.max(0, Number($('#llmTemp', view).value) || 0.8)),
  });
  $('#llmSave', view).onclick = () => {
    const v = readLlmForm();
    if (v.apiKey && !/^sk-/.test(v.apiKey)) { llmMsg.textContent = 'API Key 一般以 sk- 开头，请再核对一下（仍会保存）'; llmMsg.className = 'gen-status'; }
    state.settings.gen.llm = Object.assign({}, state.settings.gen.llm, v);
    saveState(); render(); toast('生成模型配置已保存');
  };
  $('#llmTest', view).onclick = async () => {
    const v = readLlmForm();
    if (!v.apiKey) { llmMsg.textContent = '还没填 DeepSeek API Key'; llmMsg.className = 'gen-status err'; return; }
    state.settings.gen.llm = Object.assign({}, state.settings.gen.llm, v);
    llmMsg.textContent = '连接测试中…'; llmMsg.className = 'gen-status';
    try {
      const reply = await testConnection(state);
      llmMsg.textContent = '连接正常：DeepSeek 回复「' + reply + '」'; llmMsg.className = 'gen-status ok';
    } catch (e) {
      llmMsg.textContent = (e && e.message) || String(e); llmMsg.className = 'gen-status err';
    }
  };

  // 成片与配音（本地免费管线）
  const plMsg = $('#plMsg', view);
  const setPlMsg = (t, cls = '') => { if (plMsg) { plMsg.textContent = t; plMsg.className = 'gen-status ' + cls; } };
  const readPlForm = () => {
    const num = (sel, def, min, max) => { const v = Number($(sel, view).value); return isFinite(v) ? Math.max(min, Math.min(max, v)) : def; };
    return {
      mode: $('#plMode', view).value,
      voice: $('#plVoice', view).value,
      rate: Math.round(num('#plRate', 0, -50, 100)),
      ttsEngine: $('#plTtsEngine', view).value,
      resolution: $('#plRes', view).value,
      subtitle: { enabled: $('#plSubOn', view).checked, scale: num('#plSubScale', 1, 0.6, 2), position: $('#plSubPos', view).value, color: $('#plSubColor', view).value },
      aiLabel: $('#plAiLabel', view).checked,
      aiLabelText: ($('#plAiLabelText', view).value.trim() || '内容由AI生成'),
      bgmPath: $('#plBgmPath', view).value.trim(),
      bgmVolume: num('#plBgmVol', 0.15, 0, 1),
      ffmpegPath: $('#plFfmpeg', view).value.trim(),
    };
  };
  const savePl = () => { Object.assign(pl, readPlForm()); saveState(); };
  $('#plBgmPick', view).onclick = async () => {
    try {
      const f = await FSA.pickAbsFile({ title: '选择背景音乐（mp3 / wav / m4a）', filters: [{ name: '音频', extensions: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'] }] });
      if (f) { $('#plBgmPath', view).value = f; setPlMsg('已选择 BGM，记得点「保存成片设置」'); }
    } catch (e) { setPlMsg(e.message || String(e), 'err'); }
  };
  $('#plBgmClear', view).onclick = () => { $('#plBgmPath', view).value = ''; setPlMsg('已清除 BGM（记得保存）'); };
  $('#plFfmpegPick', view).onclick = async () => {
    try {
      const f = await FSA.pickAbsFile({ title: '选择 ffmpeg.exe', filters: [{ name: 'ffmpeg', extensions: ['exe'] }] });
      if (f) { $('#plFfmpeg', view).value = f; setPlMsg('已选择 ffmpeg，记得点「保存成片设置」'); }
    } catch (e) { setPlMsg(e.message || String(e), 'err'); }
  };
  $('#plSave', view).onclick = () => { savePl(); render(); toast('成片设置已保存'); };
  $('#plCheck', view).onclick = async () => {
    savePl(); setPlMsg('检测中…');
    await runSelfCheck(view, '#plMediaBox', pl.ffmpegPath || '');
    setPlMsg('检测完成', 'ok');
  };
  $('#plVoiceTest', view).onclick = async () => {
    const f = readPlForm(); savePl();
    setPlMsg('合成试听音频…');
    try {
      const r = await ttsGenerate({ text: '大家好，这是一条配音试听，成片时会自动按分镜配音。', voice: f.voice, rate: f.rate, engine: f.ttsEngine });
      const url = URL.createObjectURL(r.blob);
      const a = new Audio(url);
      a.onended = () => URL.revokeObjectURL(url);
      await a.play();
      setPlMsg(r.engine === 'sapi' ? ('离线语音播放中' + (r.fallback ? '（在线失败：' + r.fallback + '）' : '')) : ('在线配音播放中（' + r.voice + '）'), 'ok');
    } catch (e) { setPlMsg('试听失败：' + (e.message || e), 'err'); }
  };

  // 视频生成平台（用户自己的 Key）
  const readVideoPlats = () => {
    $$('.video-plat', view).forEach(el => {
      const id = el.dataset.plat;
      if (!state.settings.gen.video[id]) state.settings.gen.video[id] = {};
      const obj = state.settings.gen.video[id];
      $$('[data-pf]', el).forEach(inp => { obj[inp.dataset.pf] = inp.type === 'checkbox' ? inp.checked : inp.value.trim(); });
    });
  };
  $('#plSaveVideo', view).onclick = () => { readVideoPlats(); saveState(); render(); toast('视频平台配置已保存'); };
  $$('[data-plat-test]', view).forEach(btn => {
    btn.onclick = () => {
      readVideoPlats();
      const id = btn.dataset.platTest;
      const errs = validateVideoConfig(state, id);
      const m = $(`[data-plat-msg="${id}"]`, view);
      if (!m) return;
      if (errs.length) { m.textContent = '待补：' + errs.join('；'); m.className = 'gen-status'; }
      else { m.textContent = '配置格式完整；真实连通性在生成任务提交时由平台验证'; m.className = 'gen-status ok'; }
    };
  });

  // 环境自检
  const scRun = $('#scRun', view);
  if (scRun) scRun.onclick = () => { savePl(); runSelfCheck(view, '#scBox'); };
  $$('a[data-ext]', view).forEach(a => a.addEventListener('click', (e) => { e.preventDefault(); openExternalUrl(a.dataset.ext); }));

  // 应用更新
  const upMsg = $('#stUpdateMsg', view);
  const upCheck = $('#stUpdateCheck', view);
  if (upCheck) upCheck.onclick = async () => {
    if (!hasUpdater()) return;
    upMsg.textContent = '检查中…'; upMsg.className = 'gen-status';
    try {
      const r = await window.wbNative.checkUpdate();
      if (!r || !r.ok) throw new Error((r && r.error) || '检查失败');
      updater.latest = r;
      paintUpdatePill();
      if (r.available) { render(); openUpdateModal(); }
      else { upMsg.textContent = '已是最新版本（v' + r.current + '）'; upMsg.className = 'gen-status ok'; }
    } catch (e) {
      upMsg.textContent = '检查失败：' + (e.message || e); upMsg.className = 'gen-status err';
    }
  };
  const upGo = $('#stUpdateGo', view);
  if (upGo) upGo.onclick = () => openUpdateModal();
  const scBtn = $('#stShortcut', view);
  if (scBtn) scBtn.onclick = async () => {
    try {
      const r = await window.wbNative.createShortcut();
      if (r && r.ok) toast('已创建桌面快捷方式「微单工坊」');
      else toast('创建快捷方式失败：' + ((r && (r.error || r.reason)) || '未知错误'), true);
    } catch (e) {
      toast('创建快捷方式失败：' + (e.message || e), true);
    }
  };
  const repoLink = $('#stRepoLink', view);
  if (repoLink) repoLink.onclick = (e) => { e.preventDefault(); window.wbNative.openExternal(repoLink.href); };

  // 导出 / 导入
  $('#stExport', view).onclick = () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `工作台数据_${today()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  $('#stImportBtn', view).onclick = () => $('#stImport', view).click();
  $('#stImport', view).onchange = async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const ok = await confirmModal('导入数据', '导入会覆盖当前所有订单、任务、模板等数据，确定？', '覆盖导入', true);
      if (!ok) return;
      state = normalizeState(data);
      saveState({ immediate: true }); render(); toast('导入成功');
    } catch (err) { toast('导入失败：' + err.message, true); }
  };
}

/* ============================== 应用更新 ============================== */

const UPDATE_REPO = 'manchuyi0319/weidan-workbench';
const updater = {
  info: null,      // { version, packaged, repo }
  latest: null,    // checkUpdate() 结果
  progress: null,  // 当前进度事件
  busy: false,
};

function hasUpdater() {
  return FSA.isNativeApp && !!(window.wbNative && typeof window.wbNative.checkUpdate === 'function');
}

async function initUpdater() {
  if (!hasUpdater()) return;
  try { updater.info = await window.wbNative.getVersion(); } catch (e) {}
  paintVersion();
  if (updater.info && updater.info.shortcutNotice) toast('已在桌面创建快捷方式「微单工坊」');
  // 刚完成更新重启：给个提示
  try {
    const pending = localStorage.getItem('wd-updating-to');
    if (pending && updater.info && pending === updater.info.version) {
      localStorage.removeItem('wd-updating-to');
      toast('已更新到 v' + updater.info.version);
    }
  } catch (e) {}
  window.wbNative.onUpdateProgress((p) => {
    updater.progress = p;
    paintUpdateProgress();
  });
  // 启动后静默检查一次，有新版本就亮出提示
  setTimeout(() => { silentCheckUpdate(); }, 2500);
}

function paintVersion() {
  const el = $('#appVer');
  if (el && updater.info && updater.info.version) el.textContent = 'v' + updater.info.version;
}

async function silentCheckUpdate() {
  if (!hasUpdater() || updater.busy) return;
  try {
    const r = await window.wbNative.checkUpdate();
    if (r && r.ok && r.available) {
      updater.latest = r;
      paintUpdatePill();
    }
  } catch (e) {}
}

function paintUpdatePill() {
  const pill = $('#updatePill');
  if (!pill) return;
  const r = updater.latest;
  if (r && r.available) {
    pill.hidden = false;
    pill.textContent = '发现新版本 v' + r.latest + ' · 点击更新';
    pill.onclick = () => openUpdateModal();
  } else {
    pill.hidden = true;
    pill.onclick = null;
  }
}

function openUpdateModal() {
  if (!hasUpdater()) return;
  const r = updater.latest;
  if (!r || !r.available) { toast('当前已是最新版本'); return; }
  const sizeMb = r.asset && r.asset.size ? (r.asset.size / 1048576).toFixed(1) + ' MB' : '';
  const notes = r.notes ? esc(r.notes).slice(0, 2000).replace(/\r?\n/g, '<br>') : '（本次发布未附更新说明）';
  const m = modalOpen(`
    <h2>发现新版本 v${esc(r.latest)}</h2>
    <div class="modal-sub">当前 v${esc(r.current)} → 最新 v${esc(r.latest)}${sizeMb ? ' · 安装包 ' + esc(sizeMb) : ''}${r.publishedAt ? ' · 发布 ' + esc(String(r.publishedAt).slice(0, 10)) : ''}</div>
    <div class="upd-notes">${notes}</div>
    <div class="upd-progress" id="updProgress" hidden>
      <div class="upd-bar"><span id="updBar"></span></div>
      <div class="upd-text" id="updText"></div>
    </div>
    <div class="modal-actions">
      <button class="btn" id="updLater">稍后</button>
      <button class="btn primary" id="updGo">立即更新</button>
    </div>`, true);

  $('#updLater', m).onclick = () => { if (!updater.busy) modalClose(); };
  const goBtn = $('#updGo', m);
  goBtn.onclick = async () => {
    if (updater.busy) return;
    updater.busy = true;
    updater.progress = { phase: 'download', percent: 0 };
    goBtn.disabled = true; $('#updLater', m).disabled = true;
    $('#updProgress', m).hidden = false;
    paintUpdateProgress();
    try { localStorage.setItem('wd-updating-to', r.latest); } catch (e) {}
    let res = null;
    try { res = await window.wbNative.applyUpdate(); } catch (e) { res = { ok: false, error: (e && e.message) || String(e) }; }
    if (res && res.ok) {
      // 主进程会关闭服务并退出，替换模式的新进程会完成覆盖并重新打开应用
      const txt = $('#updText', m);
      if (txt) { txt.className = 'upd-text'; txt.textContent = '正在安装并重启应用，请稍候…'; }
      const bar = $('#updBar', m); if (bar) bar.style.width = '100%';
      return;
    }
    updater.busy = false;
    try { localStorage.removeItem('wd-updating-to'); } catch (e) {}
    const txt = $('#updText', m);
    if (txt) { txt.className = 'upd-text err'; txt.textContent = '更新失败：' + ((res && res.error) || '未知错误'); }
    const later = $('#updLater', m);
    if (later) { later.disabled = false; later.textContent = '关闭'; }
    goBtn.disabled = false;
  };
}

function paintUpdateProgress() {
  const p = updater.progress;
  const bar = $('#updBar');
  const txt = $('#updText');
  if (!p || !bar || !txt) return;
  if (p.phase === 'download') {
    const pct = Math.max(0, Math.min(100, p.percent || 0));
    bar.style.width = pct + '%';
    const rec = ((p.received || 0) / 1048576).toFixed(1);
    const tot = p.total ? ' / ' + (p.total / 1048576).toFixed(1) + ' MB' : ' MB';
    txt.className = 'upd-text';
    txt.textContent = `正在下载更新包… ${pct.toFixed(0)}%（${rec}${tot}）`;
  } else if (p.phase === 'extract') {
    bar.style.width = '100%';
    txt.className = 'upd-text';
    txt.textContent = '下载完成，正在解压…';
  } else if (p.phase === 'launch') {
    bar.style.width = '100%';
    txt.className = 'upd-text';
    txt.textContent = '正在应用更新，应用即将重启…';
  } else if (p.phase === 'error') {
    txt.className = 'upd-text err';
    txt.textContent = p.message || '更新失败';
  }
}

/* ============================== 启动 ============================== */

async function boot() {
  // 导航
  $$('#nav .nav-btn').forEach(b => { b.onclick = () => go(b.dataset.page); });
  $('#drawerMask').onclick = closeTaskDrawer;

  // 记住上次所在页
  try {
    const savedPage = localStorage.getItem('wd-page');
    if (savedPage && PAGE_META[savedPage]) page = savedPage;
  } catch (e) {}

  // Esc：关弹窗 / 关抽屉
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if ($('#modalRoot').innerHTML.trim()) { if (!updater.busy) modalClose(); return; }
    if (ui.taskId) closeTaskDrawer();
  });

  // 恢复工作区句柄
  const h = await FSA.restoreWorkspaceHandle();
  if (h) {
    ws.handle = h;
    ws.status = await FSA.permissionStatus(h);
    if (ws.status === 'granted') {
      try {
        await FSA.ensureStructure(h);
        const disk = await FSA.readJsonAt(h, '工作台数据.json');
        if (disk) state = normalizeState(disk);
        else await writeNow();
      } catch (e) { /* 授权失效等，banner 会提示 */ }
    }
  }

  render();

  // 有工作区就静默扫一次回收槽，用于总览计数
  if (ws.status === 'granted' && ws.handle) {
    try { ui.inboxList = await FSA.scanInbox(ws.handle); if (page === 'overview') render(); } catch (e) {}
  }
  window.addEventListener('beforeunload', () => {});
  initUpdater();
}

boot();
