// app.js —— 微单工坊状态、渲染、事件
import * as FSA from './fs.js';
import { comfy } from './adapters/comfyui.js';
import { suggestInbox, nextVersionNo } from './adapters/inbox.js';
import { adapterById, availableAdapters } from './adapters/registry.js';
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
    overview: renderOverview, orders: renderOrders, line: renderLine, inbox: renderInbox,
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
    <div class="grid stats">
      <div class="stat" data-goto="orders" style="cursor:pointer"><div class="k">进行中订单 →</div><div class="v">${active.length}<small>单</small></div></div>
      <div class="stat" data-goto="line" style="cursor:pointer"><div class="k">待审稿 →</div><div class="v">${review.length}<small>项</small></div></div>
      <div class="stat" data-goto="line" style="cursor:pointer"><div class="k">待验收 →</div><div class="v">${accept.length}<small>项</small></div></div>
      <div class="stat"><div class="k">本月已收</div><div class="v">¥${income}<small>元</small></div></div>
    </div>
    ${state.orders.length === 0 ? `
      <div class="empty">
        <b>还没有订单</b>
        先新建一单，或者载入一份示例数据看看流程。
        <div class="row" style="justify-content:center;margin-top:12px">
          <button class="btn primary" id="ovNew">新建订单</button>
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
    const isImg = (file.type || '').startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(relPath);
    const m = modalOpen(`
      <h2>${esc(relPath.split('/').pop())}</h2>
      <div class="modal-sub mono">${esc(relPath)} · ${fmtSize(file.size)}</div>
      ${isImg ? `<img src="${url}" style="max-width:100%;border-radius:8px;border:1px solid var(--line)" />` : `<div class="muted">该文件类型不支持预览。</div>`}
      <div class="modal-actions"><button class="btn" id="pvOk">关闭</button></div>`, true);
    $('#pvOk', m).onclick = () => { URL.revokeObjectURL(url); modalClose(); };
  } catch (e) { toast('读取失败：' + e.message, true); }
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

function renderSettings(view) {
  const comfyCfg = state.settings.comfy;
  const apiCfg = state.settings.api;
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
        <h3>本机 ComfyUI</h3>
        <div class="form-grid">
          <div class="field"><label>LoRA 强度（0 = 不用 LoRA）</label><input class="input" id="stStrength" type="number" step="0.1" min="0" max="2" value="${comfyCfg.strength ?? 0}" /></div>
          <div class="field"><label>步数</label><input class="input" id="stSteps" type="number" min="1" value="${comfyCfg.steps ?? 25}" /></div>
          <div class="field"><label>默认宽</label><input class="input" id="stW" type="number" value="${comfyCfg.defaultWidth ?? 1024}" /></div>
          <div class="field"><label>默认高</label><input class="input" id="stH" type="number" value="${comfyCfg.defaultHeight ?? 1024}" /></div>
        </div>
        <div class="row mt8">
          <button class="btn" id="stComfyTest">测试连接</button>
          <button class="btn primary" id="stComfySave">保存</button>
          <span class="gen-status" id="stComfyMsg"></span>
        </div>
        <p class="hint mt8">页面通过本地服务代理 /comfyui/* 访问 127.0.0.1:3198；工作流模板在 微单工坊/workflows/moss-t2i.json。</p>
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
  $('#stComfyTest', view).onclick = async () => {
    msg.textContent = '检查中…'; msg.className = 'gen-status';
    try { const rr = await comfy.health(); msg.textContent = '已连通：' + (rr.devices.join(' / ') || 'ComfyUI'); msg.className = 'gen-status ok'; }
    catch (e) { msg.textContent = e.message; msg.className = 'gen-status err'; }
  };
  $('#stComfySave', view).onclick = () => {
    const g = (sel, def) => { const v = $(sel, view).value; return v === '' ? def : Number(v); };
    comfyCfg.strength = g('#stStrength', 0);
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
    txt.textContent = '正在启动安装程序，应用即将重启…';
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
