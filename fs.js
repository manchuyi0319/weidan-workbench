// fs.js —— 工作区目录读写、回收槽扫描、入库、交付包、缩略图
// 两条通道：
//   1) 桌面端（Electron）→ window.wbNative（主进程 Node fs，无权限弹窗、无目录句柄）
//   2) 浏览器 → File System Access API（Chrome / Edge，需选目录 + 授权）

const DB_NAME = 'weidan-workbench';
const KV = 'kv';
const HANDLE_KEY = 'workspace-dir-handle';
const NATIVE_KEY = 'wd-native-root';

const NA = (typeof window !== 'undefined' && window.wbNative) ? window.wbNative : null;

export const isNativeApp = !!NA;
export const fsSupported = !!NA || (typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function');

function nativeHandle(root) {
  return { nativeRoot: root, name: root.split(/[\\/]/).filter(Boolean).pop() || '工作区' };
}

function mimeOf(name) {
  const e = (String(name).split('.').pop() || '').toLowerCase();
  return ({
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
    bmp: 'image/bmp', svg: 'image/svg+xml', mp4: 'video/mp4', mov: 'video/quicktime',
    txt: 'text/plain', md: 'text/markdown', json: 'application/json', pdf: 'application/pdf',
  })[e] || '';
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(KV)) req.result.createObjectStore(KV); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(KV, 'readonly').objectStore(KV).get(key);
    tx.onsuccess = () => resolve(tx.result);
    tx.onerror = () => reject(tx.error);
  });
}

async function idbSet(key, val) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction(KV, 'readwrite').objectStore(KV).put(val, key);
    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error);
  });
}

export async function pickWorkspace() {
  if (NA) {
    const root = await NA.pickWorkspace();
    if (!root) { const e = new Error('取消选择'); e.name = 'AbortError'; throw e; }
    try { localStorage.setItem(NATIVE_KEY, root); } catch (e) {}
    return nativeHandle(root);
  }
  if (!fsSupported) throw new Error('当前浏览器不支持 File System Access API，请用 Chrome / Edge');
  const handle = await window.showDirectoryPicker({ id: 'weidan-workspace', mode: 'readwrite' });
  await idbSet(HANDLE_KEY, handle);
  return handle;
}

export async function restoreWorkspaceHandle() {
  if (NA) {
    let root = null;
    try { root = localStorage.getItem(NATIVE_KEY); } catch (e) {}
    return root ? nativeHandle(root) : null;
  }
  try {
    const h = await idbGet(HANDLE_KEY);
    return h || null;
  } catch (e) { return null; }
}

export async function permissionStatus(handle) {
  if (!handle) return 'none';
  if (handle.nativeRoot) return 'granted';
  try {
    if (!handle.queryPermission) return 'granted';
    return await handle.queryPermission({ mode: 'readwrite' });
  } catch (e) { return 'prompt'; }
}

export async function requestWorkspacePermission(handle) {
  if (!handle) return 'none';
  if (handle.nativeRoot) return 'granted';
  try {
    if (!handle.requestPermission) return 'granted';
    return await handle.requestPermission({ mode: 'readwrite' });
  } catch (e) { return 'denied'; }
}

export async function ensureStructure(root) {
  if (root.nativeRoot) return NA.ensureStructure(root.nativeRoot);
  for (const name of ['素材库', '回收槽', '订单交付', '交付包']) {
    await root.getDirectoryHandle(name, { create: true });
  }
}

/** 按相对路径取目录句柄（仅浏览器通道） */
export async function dirAt(root, rel, create = true) {
  let h = root;
  for (const part of rel.split('/').filter(Boolean)) {
    h = await h.getDirectoryHandle(part, { create });
  }
  return h;
}

/** 写文件（自动建目录） */
export async function writeFileAt(root, relPath, blob) {
  const fname = relPath.split('/').pop();
  if (root.nativeRoot) {
    const u8 = new Uint8Array(await blob.arrayBuffer());
    await NA.writeFile(root.nativeRoot, relPath, u8);
    return fname;
  }
  const dir = await dirAt(root, relPath.split('/').slice(0, -1).join('/'), true);
  const fh = await dir.getFileHandle(fname, { create: true });
  const w = await fh.createWritable();
  await w.write(blob);
  await w.close();
  return fname;
}

/** 读文件，返回 File */
export async function readFileAt(root, relPath) {
  if (root.nativeRoot) {
    const r = await NA.readFile(root.nativeRoot, relPath);
    return new File([new Uint8Array(r.bytes)], r.name, { type: mimeOf(r.name) });
  }
  const fname = relPath.split('/').pop();
  const dir = await dirAt(root, relPath.split('/').slice(0, -1).join('/'), false);
  const fh = await dir.getFileHandle(fname);
  return await fh.getFile();
}

export async function readJsonAt(root, fname) {
  if (root.nativeRoot) {
    try {
      const txt = await NA.readJson(root.nativeRoot, fname);
      if (!txt || !txt.trim()) return null;
      return JSON.parse(txt);
    } catch (e) { return null; }
  }
  try {
    const fh = await root.getFileHandle(fname);
    const f = await fh.getFile();
    const txt = await f.text();
    if (!txt.trim()) return null;
    return JSON.parse(txt);
  } catch (e) {
    return null;
  }
}

export async function writeJsonAt(root, fname, objStr) {
  if (root.nativeRoot) return NA.writeJson(root.nativeRoot, fname, objStr);
  const fh = await root.getFileHandle(fname, { create: true });
  const w = await fh.createWritable();
  await w.write(objStr);
  await w.close();
}

const IGNORE_EXT = /\.(tmp|crdownload|part)$/i;

/** 扫描回收槽：根目录 + 一级子目录，忽略隐藏 / 临时文件 */
export async function scanInbox(root) {
  const out = [];
  if (root.nativeRoot) {
    const rows = await NA.scanInbox(root.nativeRoot);
    return rows.map(r => ({ name: r.name, size: r.size, lastModified: r.lastModified, sub: r.sub || '', key: r.key, relPath: r.relPath }));
  }
  let inbox;
  try { inbox = await root.getDirectoryHandle('回收槽', { create: true }); } catch (e) { return out; }

  async function pushFile(fh, sub) {
    if (fh.kind !== 'file') return;
    const name = fh.name;
    if (name.startsWith('.') || IGNORE_EXT.test(name)) return;
    const f = await fh.getFile();
    out.push({
      name, size: f.size, lastModified: f.lastModified, sub, handle: fh, key: name + '|' + f.size,
      relPath: sub ? `回收槽/${sub}/${name}` : `回收槽/${name}`,
    });
  }

  for await (const [name, h] of inbox.entries()) {
    if (name.startsWith('.')) continue;
    if (h.kind === 'file') {
      await pushFile(h, '');
    } else if (h.kind === 'directory') {
      for await (const [subName, sh] of h.entries()) {
        if (subName.startsWith('.')) continue;
        if (sh.kind === 'file') await pushFile(sh, name);
      }
    }
  }
  return out;
}

/** 把回收槽的一级子目录路径拼成可读的原始相对路径 */
export function inboxOrigin(entry) {
  return entry.relPath || (entry.sub ? `回收槽/${entry.sub}/${entry.name}` : `回收槽/${entry.name}`);
}

/** 读取回收槽文件（返回 File / Blob） */
export async function readInboxFile(root, entry) {
  if (root.nativeRoot) return await readFileAt(root, entry.relPath);
  return await entry.handle.getFile();
}

/** 复制回收槽文件到目标版本目录（不删原件） */
export async function copyInboxTo(root, entry, relDir, targetName) {
  if (root.nativeRoot) {
    const rec = await NA.copyInbox(root.nativeRoot, entry.relPath, relDir, targetName);
    return { name: targetName, size: rec.size, type: mimeOf(targetName), relPath: `${relDir}/${targetName}` };
  }
  const src = await entry.handle.getFile();
  await writeFileAt(root, `${relDir}/${targetName}`, src);
  return { name: targetName, size: src.size, type: src.type || '', relPath: `${relDir}/${targetName}` };
}

/** 生成缩略图 dataURL（图片，长边 ≤ 480，JPEG 0.75） */
export async function makeThumb(file, max = 480) {
  if (!file) return null;
  const type = file.type || mimeOf(file.name || '');
  if (!type || !type.startsWith('image/')) return null;
  try {
    let bmp;
    try { bmp = await createImageBitmap(file); } catch (e) { return null; }
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    cv.getContext('2d').drawImage(bmp, 0, 0, w, h);
    bmp.close && bmp.close();
    return cv.toDataURL('image/jpeg', 0.75);
  } catch (e) { return null; }
}

/** 读取文件为 Blob URL（预览用，用完 revoke） */
export async function blobUrlAt(root, relPath) {
  const f = await readFileAt(root, relPath);
  return URL.createObjectURL(f);
}

/** 桌面端：工作区相对路径 → 本机绝对路径（成片合成 / 配音落盘用）；浏览器模式不支持，抛错 */
export function nativePath(handle, relPath) {
  if (!handle || !handle.nativeRoot || !NA || !NA.resolvePath) throw new Error('本功能需要桌面客户端（Windows 版）并已连接工作区');
  return NA.resolvePath(handle.nativeRoot, relPath);
}

/** 桌面端：选择一个本机文件，返回绝对路径（取消返回 null） */
export async function pickAbsFile(opts = {}) {
  if (!NA || !NA.pickFile) throw new Error('选择本机文件需要桌面客户端');
  return await NA.pickFile(opts);
}

/** 桌面端：在资源管理器中显示工作区文件 */
export function revealAt(handle, relPath) {
  if (!handle || !handle.nativeRoot || !NA || !NA.reveal) return false;
  try { NA.reveal(handle.nativeRoot, relPath, ''); return true; } catch (e) { return false; }
}

/** 生成交付包：复制当前版本文件 + 写 交付说明.txt */export async function buildDeliveryPack(root, order, task) {
  const ver = task.versions.find(v => v.id === task.currentVersion) || task.versions[task.versions.length - 1];
  if (!ver) throw new Error('任务没有可交付的版本');
  const destDir = `交付包/${order.no}/${task.name}`;
  if (!root.nativeRoot) await dirAt(root, destDir, true);
  for (const f of ver.files) {
    const file = await readFileAt(root, f.relPath);
    await writeFileAt(root, `${destDir}/${f.name}`, file);
  }
  const text = deliveryNoteText(order, task, ver);
  await writeFileAt(root, `${destDir}/交付说明.txt`, new Blob([text], { type: 'text/plain;charset=utf-8' }));
  return destDir;
}

export function deliveryNoteText(order, task, ver) {
  const L = [];
  L.push('【交付说明】');
  L.push(`订单编号：${order.no}`);
  L.push(`订单标题：${order.title || ''}`);
  L.push(`需求方：${order.client || ''}`);
  L.push(`业务场景 / 品类：${order.scene} / ${order.category}`);
  L.push(`任务：${task.name}`);
  L.push(`交付版本：v${ver.n}（${ver.note || ''}）`);
  L.push(`交付文件：${ver.files.map(f => f.name).join('、')}`);
  L.push('');
  L.push('【验收清单】');
  (task.checklist || []).forEach(c => L.push(`${c.done ? '[x]' : '[ ]'} ${c.text}`));
  L.push('');
  L.push('【修改记录】');
  (task.notes || []).forEach(n => L.push(`${n.done ? '[已处理]' : '[未处理]'} ${n.text}（${n.createdAt || ''}）`));
  L.push('');
  L.push('【AI 生成说明】');
  if (ver.meta && ver.meta.ai) {
    L.push(`本版本含 AI 生成内容：${ver.meta.modeLabel || 'AI 成片'}${ver.meta.provider ? '（视频模型：' + ver.meta.provider + '）' : ''}`);
    L.push(ver.meta.aiLabel ? `成片画面已标注「${ver.meta.aiLabel}」` : '成片未加画面标识（已在设置中关闭），请按平台要求自行声明 AI 生成内容');
    if (ver.meta.voiceEngine) L.push(`配音：${ver.meta.voiceEngine === 'sapi' ? 'Windows 离线语音' : 'Edge 在线朗读（免费）'}`);
  } else {
    L.push('本版本无 AI 成片记录（手动制作 / 上传素材）。');
  }
  L.push('');
  L.push(`生成时间：${new Date().toLocaleString('zh-CN')}`);
  return L.join('\r\n');
}
