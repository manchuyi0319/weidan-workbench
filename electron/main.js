// electron/main.js —— 微单工坊 桌面端主进程
// 内嵌静态服务（固定本机端口 17321，保证 localStorage / IndexedDB 跨重启保留）→ BrowserWindow 加载；工作区读写走原生 fs（经 preload 暴露）
// 更新替换模式：--apply-update=<manifest> 启动的是临时目录里的新版本，只负责替换安装目录并重启
const { app, BrowserWindow, dialog, ipcMain, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');
const { startServer } = require('../server.js');
const updater = require('./updater.js');

const applyManifest = (() => {
  const a = process.argv.find((x) => typeof x === 'string' && x.startsWith('--apply-update='));
  return a ? a.slice('--apply-update='.length) : '';
})();

let mainWindow = null;
let httpServer = null;
let serverUrl = '';
let shortcutNotice = '';

// 固定本机端口：localStorage / IndexedDB 按「协议 + 主机 + 端口」隔离存储。
// 之前每次启动随机端口 → 每次重启/更新后本地数据（DeepSeek Key、工作区路径、未写回工作区的订单/自由分镜）全部丢失。
const APP_PORT = Number(process.env.WB_PORT || 17321);

if (applyManifest) {
  // 不抢单实例锁，也换到独立用户数据目录，避免和正常实例/用户数据互相干扰
  app.setPath('userData', path.join(os.tmpdir(), 'weidan-update', 'apply-profile'));
  app.whenReady().then(() => updater.runApplyUpdate(applyManifest));
} else {
  // 测试用：WB_USER_DATA 指向临时目录（不影响正式用户数据，也独立单实例锁）
  if (process.env.WB_USER_DATA) app.setPath('userData', path.resolve(process.env.WB_USER_DATA));
  // 单实例：再次双击只唤起已有窗口
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    });
  }
}

const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  bmp: 'image/bmp', svg: 'image/svg+xml', mp4: 'video/mp4', mov: 'video/quicktime',
  txt: 'text/plain', md: 'text/markdown', json: 'application/json', pdf: 'application/pdf',
};

function mimeOf(name) {
  const e = path.extname(String(name || '')).slice(1).toLowerCase();
  return MIME[e] || '';
}

/** 把相对路径限制在工作区根目录内，防止 ../ 越界 */
function safeJoin(root, rel) {
  if (!root) throw new Error('工作区未设置');
  const base = path.resolve(root);
  const full = path.resolve(base, String(rel || '').replace(/[\\/]+/g, path.sep));
  if (full !== base && !full.startsWith(base + path.sep)) throw new Error('路径越出工作区：' + rel);
  return full;
}

// ---- 桌面快捷方式（Electron 自带 shell.writeShortcutLink，不需要安装器）----
function shortcutMarkerPath() {
  return path.join(app.getPath('userData'), 'shortcut-created.flag');
}

function desktopDir() {
  // 测试时可用 WB_DESKTOP_DIR 指到临时目录，避免在真实桌面留下测试快捷方式
  return process.env.WB_DESKTOP_DIR || app.getPath('desktop');
}

/** 创建桌面快捷方式；首次启动自动调用一次（靠 marker 记住，删了不会每次重弹）；force=true 忽略 marker */
function createDesktopShortcut(force = false) {
  if (!app.isPackaged) return { ok: false, reason: '开发模式不创建桌面快捷方式' };
  if (process.platform !== 'win32') return { ok: false, reason: '仅支持 Windows' };
  const marker = shortcutMarkerPath();
  if (!force && fs.existsSync(marker)) return { ok: true, skipped: true, path: '' };
  try {
    const lnk = path.join(desktopDir(), '微单工坊.lnk');
    const ok = shell.writeShortcutLink(lnk, 'create', {
      target: process.execPath,
      cwd: path.dirname(process.execPath),
      description: '微单工坊 · 个人创作工作台',
      icon: process.execPath,
      iconIndex: 0,
    });
    if (!ok) throw new Error('系统未能写入快捷方式');
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, new Date().toISOString(), 'utf8');
    return { ok: true, skipped: false, path: lnk };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// ---- 本机 ComfyUI：一键启动（只管理本进程拉起的那个子进程，退出时一并关闭）----
let comfyChild = null;
const COMFY_PORT = Number(process.env.WB_COMFY_PORT || 3198);
const COMFY_DEFAULT_DIR = 'D:\\ComfyUI\\ComfyUI V-30.0\\ComfyUI V-30.0\\ComfyUI-V30';

function comfyHealthy(timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get({ hostname: '127.0.0.1', port: COMFY_PORT, path: '/system_stats', timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { try { req.destroy(); } catch (e) {} resolve(false); });
  });
}

async function startComfy(opts = {}) {
  if (await comfyHealthy(1200)) return { ok: true, already: true };
  if (!(comfyChild && comfyChild.exitCode === null)) {
    const dir = String(opts.dir || process.env.WB_COMFY_DIR || COMFY_DEFAULT_DIR).trim();
    const py = path.join(dir, 'python', 'python.exe');
    const mainPy = path.join(dir, 'main.py');
    if (!fs.existsSync(py) || !fs.existsSync(mainPy)) {
      return { ok: false, error: `找不到本机 ComfyUI（${dir}）；请确认目录，或在设置里填 ComfyUI 目录` };
    }
    const args = ['-s', 'main.py', '--port', String(COMFY_PORT), '--preview-method', 'auto', '--disable-smart-memory', '--cuda-malloc'];
    try {
      comfyChild = spawn(py, args, { cwd: dir, windowsHide: true, stdio: 'ignore' });
    } catch (e) {
      return { ok: false, error: '启动 ComfyUI 失败：' + String((e && e.message) || e) };
    }
    comfyChild.on('exit', () => { comfyChild = null; });
    comfyChild.on('error', () => { comfyChild = null; });
  }
  const started = Date.now();
  while (Date.now() - started < 150000) {
    if (await comfyHealthy(1500)) return { ok: true, already: false, seconds: Math.round((Date.now() - started) / 1000) };
    if (!comfyChild) return { ok: false, error: 'ComfyUI 进程启动后退出（检查 D:\\ComfyUI 目录或显存 / 驱动）' };
    await new Promise((r) => setTimeout(r, 1500));
  }
  return { ok: false, error: '启动 ComfyUI 超时（150 秒）' };
}

app.on('will-quit', () => {
  if (comfyChild && comfyChild.exitCode === null) {
    try { comfyChild.kill(); } catch (e) {}
  }
});

function registerIpc() {
  ipcMain.handle('wb:pick', async () => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: '选择工作区文件夹',
      buttonLabel: '用这个文件夹',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (r.canceled || !r.filePaths.length) return null;
    return r.filePaths[0];
  });

  ipcMain.handle('wb:ensure', (e, root) => {
    const base = safeJoin(root, '');
    fs.mkdirSync(base, { recursive: true });
    for (const n of ['素材库', '回收槽', '订单交付', '交付包']) {
      fs.mkdirSync(path.join(base, n), { recursive: true });
    }
    return true;
  });

  ipcMain.handle('wb:readJson', (e, root, fname) => {
    try { return fs.readFileSync(safeJoin(root, fname), 'utf8'); } catch (err) { return null; }
  });

  ipcMain.handle('wb:writeJson', (e, root, fname, str) => {
    fs.writeFileSync(safeJoin(root, fname), String(str), 'utf8');
    return true;
  });

  ipcMain.handle('wb:writeFile', (e, root, relPath, bytes) => {
    const full = safeJoin(root, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, Buffer.from(bytes));
    return true;
  });

  ipcMain.handle('wb:readFile', (e, root, relPath) => {
    const full = safeJoin(root, relPath);
    const buf = fs.readFileSync(full);
    // 拷贝一份独立 ArrayBuffer 再回传
    const copy = new Uint8Array(buf.length);
    copy.set(buf);
    return { name: path.basename(full), size: copy.length, bytes: copy };
  });

  // 成片 / 配音 / BGM 用：工作区相对路径 → 本机绝对路径（限制在工作区内）
  // 同步版：页面里 nativePath() 是同步取值（拼 ffmpeg 参数必须当场拿到字符串，不能是 Promise）
  ipcMain.on('wb:resolveSync', (e, root, relPath) => {
    try { e.returnValue = { ok: true, path: safeJoin(root, relPath) }; }
    catch (err) { e.returnValue = { ok: false, error: String((err && err.message) || err) }; }
  });
  ipcMain.handle('wb:resolve', (e, root, relPath) => safeJoin(root, relPath));

  // 选择本机文件（BGM 音频、ffmpeg.exe 等），返回绝对路径
  ipcMain.handle('wb:pickFile', async (e, opts = {}) => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: opts.title || '选择文件',
      properties: ['openFile'],
      filters: Array.isArray(opts.filters) && opts.filters.length ? opts.filters : undefined,
    });
    if (r.canceled || !r.filePaths.length) return null;
    return r.filePaths[0];
  });

  // 在资源管理器中显示文件（工作区内相对路径或绝对路径）
  ipcMain.handle('wb:reveal', (e, root, relPath, absPath) => {
    try {
      const target = (root && relPath) ? safeJoin(root, relPath) : String(absPath || '');
      if (target && fs.existsSync(target)) shell.showItemInFolder(target);
      return true;
    } catch (err) { return false; }
  });

  ipcMain.handle('wb:scanInbox', (e, root) => {
    const out = [];
    const inbox = safeJoin(root, '回收槽');
    if (!fs.existsSync(inbox)) return out;
    const ignore = /\.(tmp|crdownload|part)$/i;
    const push = (full, sub) => {
      const name = path.basename(full);
      if (!name || name.startsWith('.') || ignore.test(name)) return;
      const st = fs.statSync(full);
      if (!st.isFile()) return;
      out.push({
        name, size: st.size, lastModified: st.mtimeMs, sub,
        key: name + '|' + st.size,
        relPath: sub ? `回收槽/${sub}/${name}` : `回收槽/${name}`,
      });
    };
    for (const ent of fs.readdirSync(inbox, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      const full = path.join(inbox, ent.name);
      if (ent.isFile()) push(full, '');
      else if (ent.isDirectory()) {
        for (const sub of fs.readdirSync(full, { withFileTypes: true })) {
          if (sub.name.startsWith('.') || !sub.isFile()) continue;
          push(path.join(full, sub.name), ent.name);
        }
      }
    }
    return out;
  });

  ipcMain.handle('wb:copyInbox', (e, root, srcRel, relDir, targetName) => {
    const src = safeJoin(root, srcRel);
    const dest = safeJoin(root, `${relDir}/${targetName}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    const st = fs.statSync(dest);
    return { size: st.size, type: mimeOf(targetName) };
  });

  // ---- 本机 ComfyUI 启动 ----
  ipcMain.handle('wb:comfyStart', async (e, opts) => {
    try { return await startComfy(opts || {}); }
    catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
  });

  // ---- 应用更新 ----
  ipcMain.handle('wb:getVersion', () => ({
    version: app.getVersion(),
    packaged: app.isPackaged,
    repo: `${updater.REPO_OWNER}/${updater.REPO_NAME}`,
    shortcutNotice, // 首次启动自动建了桌面快捷方式时返回路径
  }));

  ipcMain.handle('wb:createShortcut', () => createDesktopShortcut(true));

  ipcMain.handle('wb:checkUpdate', async () => {
    try {
      return await updater.checkUpdate();
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  ipcMain.handle('wb:openExternal', (e, url) => {
    const u = String(url || '');
    if (/^https?:\/\//i.test(u)) shell.openExternal(u);
    return true;
  });

  ipcMain.handle('wb:applyUpdate', async () => {
    try {
      const info = await updater.checkUpdate();
      if (!info.ok) return { ok: false, error: info.error || '检查更新失败' };
      if (!info.available || !info.asset) return { ok: false, error: `已是最新版本（v${info.current}）` };
      const onProgress = (p) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('wb:updateProgress', p);
      };
      await updater.downloadAndStage(info, onProgress).then((result) => {
        if (result && result.mode === 'app') {
          // 已原地替换 resources/app.asar：重启进程加载新版本
          setTimeout(() => { app.relaunch(); app.exit(0); }, 600);
        } else {
          setTimeout(() => {
            if (httpServer) { try { httpServer.close(); } catch (e) {} }
            app.quit();
          }, 600);
        }
        return result;
      });
      return { ok: true, version: info.latest };
    } catch (e) {
      updater.note('applyUpdate failed: ' + ((e && e.stack) || e));
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1460,
    height: 940,
    minWidth: 1060,
    minHeight: 700,
    title: '微单工坊',
    backgroundColor: '#f4efe5',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.loadURL(serverUrl);

  // 外链（快捷工具）用系统浏览器打开，不在应用里开新窗口
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  // 常用键：Ctrl+R / F5 刷新，F12 开发者工具
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = String(input.key).toLowerCase();
    if (key === 'f12') {
      mainWindow.webContents.toggleDevTools();
      event.preventDefault();
    } else if ((input.control && key === 'r') || key === 'f5') {
      mainWindow.webContents.reload();
      event.preventDefault();
    }
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

if (!applyManifest) {
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    updater.cleanupStale();
    registerIpc();
    try {
      const sc = createDesktopShortcut(false);
      if (sc && sc.ok && !sc.skipped && sc.path) shortcutNotice = sc.path;
    } catch (e) { /* 创建快捷方式失败不影响启动 */ }
    try {
      const started = await startServer({ port: APP_PORT, host: '127.0.0.1' });
      httpServer = started.server;
      serverUrl = started.url;
    } catch (err) {
      const busy = err && err.code === 'EADDRINUSE';
      dialog.showErrorBox('微单工坊 启动失败', busy
        ? `本机端口 ${APP_PORT} 被其他程序占用，无法启动。\n请关闭占用该端口的程序后再打开微单工坊。\n（不要随意改端口：本地数据按端口存放，换端口会读不到原来的 Key 和订单。）`
        : String((err && err.message) || err));
      app.quit();
      return;
    }
    createWindow();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && serverUrl) createWindow();
  });

  app.on('window-all-closed', () => {
    if (httpServer) {
      try { httpServer.close(); } catch (e) {}
      httpServer = null;
    }
    if (process.platform !== 'darwin') app.quit();
  });
}
