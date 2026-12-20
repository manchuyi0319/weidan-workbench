// media/edge-tts.js —— Edge 朗读 TTS 客户端（免费、无需 Key）
// 走微软 Edge 朗读服务的 WebSocket 协议；自带最小 RFC6455 客户端（只依赖 Node 的 https/crypto），
// 不引入任何 npm 运行时依赖。Sec-MS-GEC 使用公开逆向得到的 v2 校验算法。
// 协议若被微软调整而失败，调用方（media/tts.js）会自动退回 Windows 离线语音（SAPI）。
const https = require('https');
const crypto = require('crypto');

const TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const WSS_HOST = 'speech.platform.bing.com';
const WSS_PATH = '/consumer/speech/synthesize/readaloud/edge/v1';
const GEC_VERSION = '2-143.0.3650.96';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';
const ORIGIN = 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold';

/* ---------- Sec-MS-GEC v2 ---------- */
const COPYRIGHT = 'Copyright (C) Microsoft Corporation. All rights reserved.';
const SWAP_FIRST = { swappedWord: 0xEF0569FB, swappedSum: 0x76F50F34, swappedProduct: 0xC3EFEA97 };
const SWAP_SECOND = { swappedWord: 0xC31713DB, swappedSum: 0x1881CE3C, swappedProduct: 0x35BD1EC9 };
const MIX_FIRST = [0xCF98B111, 0x87085B9F, 0x12CEB96D, 0x257E1D83];
const MIX_SECOND = [0xA27416F5, 0xD38396FF, 0x7C932B89, 0xBFA49F69];

const swapHalves = (v) => ((v << 16) | (v >>> 16)) >>> 0;
function swapTerm(word, key, m) {
  const sum = Math.imul(word, key) + Math.imul(swapHalves(word), m.swappedWord);
  const product = Math.imul(swapHalves(sum), m.swappedSum) >>> 0;
  return (Math.imul(swapHalves(product), m.swappedProduct) + product) >>> 0;
}
function swapAndMul(v, ms) {
  for (const m of ms) v = Math.imul(swapHalves(v), m) >>> 0;
  return v;
}
const hex = (buf) => Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();

function hashSecMsGecV2(ticksAndToken) {
  const message = Buffer.from(COPYRIGHT + ticksAndToken, 'utf8');
  const digest = crypto.createHash('sha256').update(message).digest();
  const k1 = (digest.readUInt32LE(0) | 1) >>> 0;
  const k2 = (digest.readUInt32LE(4) | 1) >>> 0;
  const padded = Buffer.alloc(Math.ceil(message.length / 8) * 8);
  message.copy(padded);
  let swapSum = 0, lastSwap = 0, mix = 0, mixSum = 0;
  for (let o = 0; o < padded.length; o += 8) {
    const w1 = padded.readUInt32LE(o);
    const w2 = padded.readUInt32LE(o + 4);
    lastSwap = swapTerm(w2, k2, SWAP_SECOND);
    swapSum = (swapSum + swapTerm(w1, k1, SWAP_FIRST) + lastSwap) >>> 0;
    mix = swapAndMul(Math.imul(mix + w1, k1), MIX_FIRST);
    mixSum = (mixSum + mix) >>> 0;
    mix = swapAndMul(Math.imul(mix + w2, k2), MIX_SECOND);
    mixSum = (mixSum + mix) >>> 0;
  }
  const cs = Buffer.alloc(8);
  cs.writeUInt32LE((lastSwap ^ mix) >>> 0, 0);
  cs.writeUInt32LE((swapSum ^ mixSum) >>> 0, 4);
  return `${hex(cs)}-${hex(digest)}`;
}

function buildSynthPath() {
  const ticks = Math.floor(Date.now() / 1000) + 11644473600;
  const windowsTicks = (ticks - (ticks % 300)) * 10000000;
  const gec = hashSecMsGecV2(`${windowsTicks}${TOKEN}`);
  const connId = crypto.randomUUID().replace(/-/g, '');
  return `${WSS_PATH}?TrustedClientToken=${TOKEN}&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=${GEC_VERSION}&ConnectionId=${connId}`;
}

/* ---------- 最小 WebSocket 客户端（https upgrade） ---------- */
function encodeFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const mask = crypto.randomBytes(4);
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(6);
    header[1] = 0x80 | len;
    mask.copy(header, 2);
  } else if (len < 65536) {
    header = Buffer.alloc(8);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
    mask.copy(header, 4);
  } else {
    header = Buffer.alloc(14);
    header[1] = 0x80 | 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(len, 6);
    mask.copy(header, 10);
  }
  header[0] = 0x80 | (opcode & 0x0f);
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = data[i] ^ mask[i & 3];
  return Buffer.concat([header, masked]);
}

/**
 * 合成一段语音，返回 MP3 Buffer。
 * @param {{text:string, voice?:string, rate?:number|string, pitch?:number|string, timeoutMs?:number}} opts
 *   rate: 语速百分比（如 +20 表示快 20%）；也接受字符串 '+20%'
 */
function synthesizeEdge(opts) {
  const text = String((opts && opts.text) || '').trim();
  if (!text) return Promise.reject(new Error('缺少要合成的文本'));
  const voice = (opts && opts.voice) || 'zh-CN-XiaoxiaoNeural';
  const rateNum = typeof opts.rate === 'string' ? parseInt(opts.rate, 10) || 0 : Number(opts.rate) || 0;
  const rate = `${rateNum >= 0 ? '+' : ''}${Math.max(-50, Math.min(100, Math.round(rateNum)))}%`;
  const pitchNum = Number(opts.pitch) || 0;
  const pitch = `${pitchNum >= 0 ? '+' : ''}${Math.round(pitchNum)}Hz`;
  const timeoutMs = (opts && opts.timeoutMs) || 45000;

  return new Promise((resolve, reject) => {
    let settled = false;
    let audioChunks = [];
    let curOp = 0;
    let fragments = [];
    let buf = Buffer.alloc(0);
    let socket, req;
    const timer = setTimeout(() => finish(new Error('Edge 配音超时（' + Math.round(timeoutMs / 1000) + ' 秒）')), timeoutMs);

    function finish(err, val) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (req) req.destroy(); } catch (e) {}
      try { if (socket) socket.destroy(); } catch (e) {}
      if (err) reject(err); else resolve(val);
    }

    function handleMessage(op, data) {
      if (op === 1) {
        const s = data.toString('utf8');
        if (s.includes('Path:turn.end')) {
          const out = Buffer.concat(audioChunks);
          if (!out.length) return finish(new Error('Edge 配音没有返回音频'));
          return finish(null, out);
        }
        return;
      }
      if (op === 2) {
        const idx = data.indexOf('Path:audio\r\n');
        if (idx >= 0) {
          const start = idx + 'Path:audio\r\n'.length;
          audioChunks.push(data.subarray(start));
        }
      }
    }

    function onFrame(fin, op, payload) {
      if (op === 9) { try { socket.write(encodeFrame(10, payload)); } catch (e) {} return; }
      if (op === 8) { finish(new Error('Edge 配音连接被关闭')); return; }
      if (op === 1 || op === 2) { curOp = op; fragments = [payload]; }
      else if (op === 0) { fragments.push(payload); }
      else return;
      if (fin) handleMessage(curOp, Buffer.concat(fragments));
    }

    function feed(chunk) {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      for (;;) {
        if (buf.length < 2) return;
        const b0 = buf[0], b1 = buf[1];
        const fin = (b0 & 0x80) !== 0;
        const op = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let len = b1 & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < off + 2) return;
          len = buf.readUInt16BE(off); off += 2;
        } else if (len === 127) {
          if (buf.length < off + 8) return;
          const hi = buf.readUInt32BE(off); const lo = buf.readUInt32BE(off + 4);
          len = hi * 4294967296 + lo; off += 8;
        }
        let maskKey = null;
        if (masked) {
          if (buf.length < off + 4) return;
          maskKey = buf.subarray(off, off + 4); off += 4;
        }
        if (buf.length < off + len) return;
        const payload = Buffer.from(buf.subarray(off, off + len));
        if (maskKey) for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i & 3];
        buf = buf.subarray(off + len);
        onFrame(fin, op, payload);
        if (settled) return;
      }
    }

    const key = crypto.randomBytes(16).toString('base64');
    req = https.request({
      host: WSS_HOST,
      path: buildSynthPath(),
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
        Origin: ORIGIN,
        'User-Agent': UA,
        'Accept-Encoding': 'gzip, deflate, br, zstd',
        'Accept-Language': 'en-US,en;q=0.9',
        Pragma: 'no-cache',
        'Cache-Control': 'no-cache',
      },
    });
    req.setTimeout(timeoutMs, () => finish(new Error('Edge 配音连接超时')));
    req.on('upgrade', (res, sock, head) => {
      socket = sock;
      socket.on('data', feed);
      socket.on('error', (e) => finish(new Error('Edge 配音连接出错：' + (e.message || e))));
      socket.on('close', () => { if (!settled) finish(new Error('Edge 配音连接提前关闭')); });
      if (head && head.length) feed(head);

      const ts = new Date().toUTCString() + '+0000';
      const config = `X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
        JSON.stringify({
          context: { synthesis: { audio: {
            metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' },
            outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
          } } },
        });
      const escText = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
      const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'><voice name='${voice}'><prosody pitch='${pitch}' rate='${rate}' volume='+0%'>${escText}</prosody></voice></speak>`;
      const rid = crypto.randomUUID().replace(/-/g, '');
      const msg = `X-RequestId:${rid}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}\r\nPath:ssml\r\n\r\n${ssml}`;
      try {
        socket.write(encodeFrame(1, config));
        socket.write(encodeFrame(1, msg));
      } catch (e) { finish(new Error('Edge 配音发送失败：' + (e.message || e))); }
    });
    req.on('response', (res) => {
      finish(new Error('Edge 配音握手被拒绝（HTTP ' + res.statusCode + '），可能网络不通或被限流'));
    });
    req.on('error', (e) => finish(new Error('连不上 Edge 配音服务：' + (e.message || e))));
    req.end();
  });
}

module.exports = { synthesizeEdge, hashSecMsGecV2 };

// 直接运行时做自检：node media/edge-tts.js [输出路径]
if (require.main === module) {
  const out = process.argv[2] || '';
  synthesizeEdge({ text: '大家好，这是一条配音测试。', voice: 'zh-CN-XiaoxiaoNeural', rate: 0 })
    .then((mp3) => {
      if (out) require('fs').writeFileSync(out, mp3);
      console.log('OK bytes=' + mp3.length);
    })
    .catch((e) => { console.error('FAIL ' + e.message); process.exit(1); });
}
