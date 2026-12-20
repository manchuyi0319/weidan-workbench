// media/tts.js —— 配音合成：Edge 在线朗读（免费、默认）→ Windows 离线语音 SAPI（兜底）
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { synthesizeEdge } = require('./edge-tts');

// 常用中文音色（Edge 朗读）。免费、无需 Key；只在合成时联网，不占用任何付费额度。
const VOICES = [
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓 · 女声 · 自然亲切', hint: '口播带货首选' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊 · 女声 · 活泼年轻', hint: '种草 / 美妆' },
  { id: 'zh-CN-YunxiNeural', name: '云希 · 男声 · 年轻清爽', hint: '测评 / 数码' },
  { id: 'zh-CN-YunjianNeural', name: '云健 · 男声 · 浑厚有力', hint: '促销 / 大促' },
  { id: 'zh-CN-YunyangNeural', name: '云扬 · 男声 · 专业播报', hint: '知识口播' },
  { id: 'zh-CN-YunxiaNeural', name: '云夏 · 少年音', hint: '亲子 / 趣味' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', name: '晓北 · 女声 · 东北话', hint: '方言剧情' },
  { id: 'zh-CN-shaanxi-XiaoniNeural', name: '晓妮 · 女声 · 陕西话', hint: '方言剧情' },
  { id: 'zh-HK-HiuMaanNeural', name: '曉曼 · 粤语女声', hint: '粤语内容' },
  { id: 'zh-TW-HsiaoChenNeural', name: '曉臻 · 台湾女声', hint: '台湾腔' },
];

function sapiAvailable() {
  return process.platform === 'win32';
}

function runFile(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { windowsHide: true, ...opts });
    let err = '';
    let timer = null;
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', (e) => { if (timer) clearTimeout(timer); reject(e); });
    p.on('close', (code) => { if (timer) clearTimeout(timer); resolve({ code, err }); });
    if (opts.timeoutMs) timer = setTimeout(() => { try { p.kill(); } catch (e) {} }, opts.timeoutMs);
    if (timer && timer.unref) timer.unref();
  });
}

function psQuote(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

/** Windows 离线语音（System.Speech）。语速 rate: -50..100 → SAPI -10..10 */
async function synthesizeSapi({ text, rate }) {
  if (!sapiAvailable()) throw new Error('当前系统不支持 Windows 离线语音');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-sapi-'));
  const txtPath = path.join(dir, 'text.txt');
  const wavPath = path.join(dir, 'out.wav');
  try {
    fs.writeFileSync(txtPath, String(text), 'utf8');
    const sapiRate = Math.max(-10, Math.min(10, Math.round(Number(rate || 0) / 10)));
    const script = [
      '$ErrorActionPreference = "Stop"',
      'Add-Type -AssemblyName System.Speech',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
      `$s.Rate = ${sapiRate}`,
      '$vs = @($s.GetInstalledVoices() | Where-Object { $_.Enabled })',
      '$zh = $vs | Where-Object { $_.VoiceInfo.Culture.Name -like "zh-*" } | Select-Object -First 1',
      'if ($zh) { $s.SelectVoice($zh.VoiceInfo.Name) }',
      `$s.SetOutputToWaveFile(${psQuote(wavPath)})`,
      `$t = [IO.File]::ReadAllText(${psQuote(txtPath)}, [Text.Encoding]::UTF8)`,
      '$s.Speak($t)',
      '$s.SetOutputToNull()',
      '$s.Dispose()',
    ].join('; ');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const r = await runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { timeoutMs: 60000 });
    if (r.code !== 0 || !fs.existsSync(wavPath) || fs.statSync(wavPath).size < 200) {
      throw new Error('Windows 离线语音合成失败：' + (r.err || '无输出').slice(0, 200));
    }
    const audio = fs.readFileSync(wavPath);
    return { audio, ext: 'wav', engine: 'sapi', voice: 'Windows 离线语音' };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  }
}

/**
 * 合成配音。engine: auto（默认，先 Edge 再离线）| edge | sapi
 * @returns {Promise<{audio:Buffer, ext:'mp3'|'wav', engine:'edge'|'sapi', voice:string, fallbackReason?:string}>}
 */
async function synthesizeTTS({ text, voice = 'zh-CN-XiaoxiaoNeural', rate = 0, engine = 'auto' } = {}) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) throw new Error('配音文本为空');
  let edgeErr = null;
  if (engine !== 'sapi') {
    try {
      const audio = await synthesizeEdge({ text: clean, voice, rate });
      return { audio, ext: 'mp3', engine: 'edge', voice };
    } catch (e) {
      edgeErr = e;
      if (engine === 'edge') throw e;
    }
  }
  try {
    const r = await synthesizeSapi({ text: clean, rate });
    if (edgeErr) r.fallbackReason = edgeErr.message || String(edgeErr);
    return r;
  } catch (e) {
    const base = engine === 'sapi' ? e.message : `在线配音失败（${edgeErr && edgeErr.message}），离线语音也不可用（${e.message}）`;
    throw new Error(base);
  }
}

module.exports = { synthesizeTTS, sapiAvailable, VOICES };

// 直接运行：node media/tts.js "文本" [输出路径] [voice]
if (require.main === module) {
  const text = process.argv[2] || '大家好，这是一条配音测试。';
  const out = process.argv[3] || '';
  const voice = process.argv[4] || 'zh-CN-XiaoxiaoNeural';
  synthesizeTTS({ text, voice, rate: 0 })
    .then((r) => {
      if (out) fs.writeFileSync(out, r.audio);
      console.log('OK engine=' + r.engine + ' ext=' + r.ext + ' bytes=' + r.audio.length + (r.fallbackReason ? ' fallback=' + r.fallbackReason : ''));
    })
    .catch((e) => { console.error('FAIL ' + e.message); process.exit(1); });
}
