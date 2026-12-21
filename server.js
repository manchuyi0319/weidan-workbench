// 微单工坊 · 本地服务
// 既可独立 `node server.js` 运行，也由 Electron 主进程内嵌启动（不占固定端口）
// 1) 静态托管工作台页面  2) 代理本机 ComfyUI（/comfyui/*）与云端 API（/api/proxy）
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { handleMedia } = require('./media/router');

const ROOT = __dirname;
const DEFAULT_COMFY = process.env.COMFY_URL || 'http://127.0.0.1:3198';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
};

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function createHandler({ comfyUrl = DEFAULT_COMFY } = {}) {
  const COMFY = String(comfyUrl).replace(/\/$/, '');

  function proxyComfy(req, res, subPath) {
    const target = new URL(COMFY + subPath);
    const headers = { ...req.headers };
    delete headers.host;
    headers.host = target.host;
    // ComfyUI 的 origin_only_middleware 会比对 Host 与 Origin 的端口：经代理后 Host 是 127.0.0.1:3198，
    // 浏览器的 Origin 仍是工作台端口 → 被当成跨站请求返回 403。代理是服务端直连回环地址，去掉浏览器来源头即可。
    delete headers.origin;
    delete headers.referer;
    const mod = target.protocol === 'https:' ? https : http;
    const preq = mod.request(
      { hostname: target.hostname, port: target.port || (target.protocol === 'https:' ? 443 : 80), path: target.pathname + target.search, method: req.method, headers, timeout: 300000 },
      (pres) => {
        res.writeHead(pres.statusCode || 502, {
          'Content-Type': pres.headers['content-type'] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        pres.pipe(res);
      }
    );
    preq.on('timeout', () => { preq.destroy(new Error('ComfyUI 响应超时')); });
    preq.on('error', (err) => {
      if (!res.headersSent) sendJson(res, 502, { error: 'ComfyUI 连接失败 (' + COMFY + ')', detail: String(err.message || err) });
      else res.end();
    });
    req.pipe(preq);
  }

  function proxyAny(req, res, target) {
    let t;
    try { t = new URL(target); } catch (e) { return sendJson(res, 400, { error: 'url 不合法' }); }
    if (!/^https?:$/.test(t.protocol)) return sendJson(res, 400, { error: 'url 需为 http(s) 地址' });
    const mod = t.protocol === 'https:' ? https : http;
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const headers = { ...req.headers };
      delete headers.host; delete headers.origin; delete headers.referer; delete headers['content-length'];
      // 不让上游压缩：Node 代理只回传压缩后的字节却不带 Content-Encoding 时，浏览器拿到的是乱码（DeepSeek 返回无法解析）
      delete headers['accept-encoding'];
      headers.host = t.host;
      if (body.length) headers['content-length'] = body.length;
      const preq = mod.request(
        { hostname: t.hostname, port: t.port || undefined, path: t.pathname + t.search, method: req.method, headers, timeout: 300000 },
        (pres) => {
          const outHeaders = {
            'Content-Type': pres.headers['content-type'] || 'application/octet-stream',
            'Cache-Control': 'no-store',
          };
          if (pres.headers['content-encoding']) outHeaders['Content-Encoding'] = pres.headers['content-encoding'];
          res.writeHead(pres.statusCode || 502, outHeaders);
          pres.pipe(res);
        }
      );
      preq.on('timeout', () => preq.destroy(new Error('上游响应超时')));
      preq.on('error', (err) => {
        if (!res.headersSent) sendJson(res, 502, { error: '代理请求失败', detail: String(err.message || err) });
        else res.end();
      });
      preq.end(body);
    });
  }

  return (req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const pathname = decodeURIComponent(u.pathname);

    if (pathname === '/comfyui' || pathname.startsWith('/comfyui/')) {
      const sub = pathname.replace(/^\/comfyui/, '') || '/';
      return proxyComfy(req, res, sub + (u.search || ''));
    }

    if (pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, comfy: COMFY, root: ROOT });
    }

    // 本地媒体能力：免费配音 / ffmpeg 检测 / 成片合成（桌面端主进程内嵌运行，网页模式同样可用）
    if (pathname === '/api/tts' || pathname.startsWith('/api/media/')) {
      handleMedia(req, res, pathname, u).then((handled) => {
        if (!handled) sendJson(res, 404, { error: '未知的媒体接口：' + pathname });
      }).catch((err) => {
        if (!res.headersSent) sendJson(res, 500, { error: String((err && err.message) || err) });
        else try { res.end(); } catch (e) {}
      });
      return;
    }

    if (pathname === '/api/proxy') {
      const target = u.searchParams.get('url') || '';
      if (!/^https?:\/\//i.test(target)) return sendJson(res, 400, { error: 'url 需为 http(s) 地址' });
      return proxyAny(req, res, target);
    }

    // 静态文件
    const rel = pathname === '/' ? '/index.html' : pathname;
    const filePath = path.normalize(path.join(ROOT, rel));
    if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
      res.writeHead(403);
      return res.end('forbidden');
    }
    fs.readFile(filePath, (err, buf) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('404 ' + rel);
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(buf);
    });
  };
}

/** 启动服务；port=0 时由系统分配空闲端口，返回实际端口 */
function startServer({ port = Number(process.env.PORT || 5173), host = '127.0.0.1', comfyUrl } = {}) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(createHandler({ comfyUrl }));
    server.once('error', reject);
    server.listen(port, host, () => {
      const actual = server.address().port;
      resolve({ server, port: actual, host, url: `http://${host}:${actual}` });
    });
  });
}

module.exports = { startServer, createHandler };

if (require.main === module) {
  startServer()
    .then(({ url, port }) => {
      console.log('');
      console.log('  微单工坊 已启动');
      console.log('  页面地址   ' + url);
      console.log('  ComfyUI   ' + DEFAULT_COMFY + '  （代理在 /comfyui/*）');
      console.log('');
      console.log('  按 Ctrl+C 停止（端口 ' + port + '）');
    })
    .catch((err) => {
      console.error('启动失败：' + (err && err.message ? err.message : err));
      process.exit(1);
    });
}
