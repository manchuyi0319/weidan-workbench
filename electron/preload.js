// electron/preload.js —— 把工作区文件读写与更新能力暴露给页面（window.wbNative）
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wbNative', {
  pickWorkspace: () => ipcRenderer.invoke('wb:pick'),
  ensureStructure: (root) => ipcRenderer.invoke('wb:ensure', root),
  readJson: (root, fname) => ipcRenderer.invoke('wb:readJson', root, fname),
  writeJson: (root, fname, str) => ipcRenderer.invoke('wb:writeJson', root, fname, str),
  writeFile: (root, relPath, bytes) => ipcRenderer.invoke('wb:writeFile', root, relPath, bytes),
  readFile: (root, relPath) => ipcRenderer.invoke('wb:readFile', root, relPath),
  scanInbox: (root) => ipcRenderer.invoke('wb:scanInbox', root),
  copyInbox: (root, srcRel, relDir, targetName) => ipcRenderer.invoke('wb:copyInbox', root, srcRel, relDir, targetName),
  resolvePath: (root, relPath) => {
    const r = ipcRenderer.sendSync('wb:resolveSync', root, relPath);
    if (r && r.ok) return r.path;
    throw new Error((r && r.error) || '路径解析失败');
  },
  pickFile: (opts) => ipcRenderer.invoke('wb:pickFile', opts || {}),
  importFile: (root, absPath, relDir) => ipcRenderer.invoke('wb:importFile', root, absPath, relDir),
  // 图文成品导出：离屏 HTML → PNG 字节
  renderHtml: (opts) => ipcRenderer.invoke('wb:renderHtml', opts || {}),
  reveal: (root, relPath, absPath) => ipcRenderer.invoke('wb:reveal', root, relPath, absPath),

  // 本机 ComfyUI 一键启动（由主进程拉起并随本次退出关闭）
  comfyStart: (opts) => ipcRenderer.invoke('wb:comfyStart', opts || {}),

  // 应用更新
  getVersion: () => ipcRenderer.invoke('wb:getVersion'),
  createShortcut: () => ipcRenderer.invoke('wb:createShortcut'),
  checkUpdate: () => ipcRenderer.invoke('wb:checkUpdate'),
  applyUpdate: () => ipcRenderer.invoke('wb:applyUpdate'),
  openExternal: (url) => ipcRenderer.invoke('wb:openExternal', url),
  onUpdateProgress: (cb) => {
    const listener = (_e, p) => { try { cb(p); } catch (err) {} };
    ipcRenderer.on('wb:updateProgress', listener);
    return () => ipcRenderer.removeListener('wb:updateProgress', listener);
  },
});
