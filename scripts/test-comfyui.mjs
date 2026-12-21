// scripts/test-comfyui.mjs —— 本机 ComfyUI（MOSS + 观澜）链路测试：工作流模板 / 提交载荷 / 代理 Origin 403 / 默认 LoRA 强度
// 不依赖真实 ComfyUI 与 GPU：本地起 mock ComfyUI（复刻 ComfyUI 的 origin_only_middleware：带 Origin 就 403）。
// 跑法：node scripts/test-comfyui.mjs

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { comfy } from '../adapters/comfyui.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

/* ---------- 1. 工作流模板静态校验 ---------- */
const wf = JSON.parse(fs.readFileSync(path.join(ROOT, 'workflows', 'moss-guanlan-t2i.json'), 'utf8'));
check('工作流：节点 1/2/3/4/5/6/7/8/9/10/12 齐全', ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '12'].every((k) => wf[k] && wf[k].class_type));
check('工作流：12 = LoraLoaderModelOnly + KOOK-MOSS-SFT-观澜', wf['12'].class_type === 'LoraLoaderModelOnly' && wf['12'].inputs.lora_name === 'KOOK-MOSS-SFT-观澜.safetensors', wf['12'].inputs.lora_name);
check('工作流：LoRA 接在 UNET(1) → SLG(2) 之间（1 → 12 → 2 → 5）',
  wf['12'].inputs.model[0] === '1' && wf['2'].inputs.model[0] === '12' && wf['5'].inputs.model[0] === '2');
check('工作流：默认强度 0.8 / 25 步 / CFG 2.5 / er_sde / simple / denoise 1.0',
  wf['12'].inputs.strength_model === 0.8 && wf['5'].inputs.steps === 25 && wf['5'].inputs.cfg === 2.5 &&
  wf['5'].inputs.sampler_name === 'er_sde' && wf['5'].inputs.scheduler === 'simple' && wf['5'].inputs.denoise === 1.0);
check('工作流：MOSS 主模型 + Qwen 文本编码器(type=moss_image) + flux2-vae',
  wf['1'].inputs.unet_name === 'moss_image_sft_int8_convrot.safetensors' && wf['4'].inputs.type === 'moss_image' && wf['9'].inputs.vae_name === 'flux2-vae_small.safetensors');
check('工作流：SLG single_layers=22 / 0.0→0.5', wf['2'].inputs.single_layers === '22' && wf['2'].inputs.start_percent === 0.0 && wf['2'].inputs.end_percent === 0.5);

/* ---------- 2. mock ComfyUI（复刻 origin_only_middleware） ---------- */
const mock = { lastPrompt: null, promptCalls: 0, originSeen: [], viewCalls: 0 };
const mockServer = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const bodyStr = Buffer.concat(chunks).toString('utf8');
    if (req.headers.origin) mock.originSeen.push({ path: u.pathname, origin: req.headers.origin });
    const json = (code, obj) => { const s = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(s); };
    // 与 ComfyUI server.py 一致：Host 与 Origin 的端口不一致（或任何 origin）在这里就 403
    if (req.headers.origin) return json(403, { error: 'origin mismatch' });
    if (u.pathname === '/system_stats') return json(200, { devices: [{ name: 'Mock RTX' }] });
    if (u.pathname === '/prompt' && req.method === 'POST') {
      mock.promptCalls += 1;
      try { mock.lastPrompt = JSON.parse(bodyStr).prompt; } catch (e) {}
      return json(200, { prompt_id: 'p-test-1' });
    }
    if (u.pathname.startsWith('/history/')) {
      return json(200, { 'p-test-1': { status: { status_str: 'success' }, outputs: { '10': { images: [{ filename: 'wd_test_00001_.png', subfolder: '', type: 'output' }] } } } });
    }
    if (u.pathname === '/view') {
      mock.viewCalls += 1;
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(PNG);
    }
    json(404, { error: 'mock 未实现 ' + u.pathname });
  });
});
await new Promise((r) => mockServer.listen(0, '127.0.0.1', r));
const mockBase = `http://127.0.0.1:${mockServer.address().port}`;

/* ---------- 3. 本地服务代理 /comfyui/*：去掉 Origin/Referer 后不再 403 ---------- */
const { startServer } = require('../server.js');
const started = await startServer({ port: 0, host: '127.0.0.1', comfyUrl: mockBase });
const proxyBase = started.url;
const direct = await fetch(mockBase + '/prompt', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:17321' }, body: '{}' });
check('对照：直连 mock 带 Origin 会被 403（复刻 ComfyUI 行为）', direct.status === 403, 'status=' + direct.status);
const viaProxy = await fetch(proxyBase + '/comfyui/prompt', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:17321', Referer: 'http://127.0.0.1:17321/' },
  body: '{}',
});
const viaJson = await viaProxy.json();
check('本地服务代理 /comfyui/prompt 不再被 Origin 校验拦 403', viaProxy.status === 200 && viaJson.prompt_id === 'p-test-1', `status=${viaProxy.status}`);
const hs = await fetch(proxyBase + '/comfyui/system_stats', { cache: 'no-store' });
check('本地服务代理 /comfyui/system_stats 正常', hs.status === 200 && (await hs.json()).devices[0].name === 'Mock RTX');

/* ---------- 4. 适配器：把页面相对路径 /comfyui/* 重定向到本地服务 ---------- */
const origFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const u = typeof input === 'string' ? input : String(input && input.url);
  // 页面里取工作流模板是相对路径（./workflows/…）→ 从仓库目录直接读
  if (/^(\.\/|\/)workflows\//.test(u)) {
    const f = path.join(ROOT, u.replace(/^\.\//, '').replace(/^\//, ''));
    return Promise.resolve(new Response(fs.readFileSync(f), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }
  return origFetch(u.startsWith('/') ? proxyBase + u : u, init);
};

const H = await comfy.health();
check('comfy.health() 通过代理拿到设备', H.ok && H.devices.join() === 'Mock RTX', JSON.stringify(H.devices));

mock.promptCalls = 0;
const pid = await comfy.submit({ prompt: '奶白色磨砂保温杯，浅米色背景，柔光', negative: '水印, 低清晰度', width: 1024, height: 768, steps: 25, loraStrength: 0.8, prefix: 'weidan' });
const p = mock.lastPrompt;
check('comfy.submit 返回 prompt_id', pid === 'p-test-1');
check('提交载荷：正面/负面提示词写入 3 / 6', p['3'].inputs.text.startsWith('奶白色磨砂保温杯') && p['6'].inputs.text === '水印, 低清晰度');
check('提交载荷：尺寸写入 7（1024×768）', p['7'].inputs.width === 1024 && p['7'].inputs.height === 768);
check('提交载荷：LoRA 名称=观澜、强度=0.8、前缀=weidan', p['12'].inputs.lora_name === 'KOOK-MOSS-SFT-观澜.safetensors' && p['12'].inputs.strength_model === 0.8 && p['10'].inputs.filename_prefix === 'weidan');

// generate：未配置 loraStrength → 默认 0.8；显式 0 尊重；旧 strength 字段忽略
await comfy.generate({ state: { settings: { comfy: { steps: 25 } } }, prompt: '测试 A', width: 1024, height: 1024 });
check('generate 未配 loraStrength → 默认 0.8', mock.lastPrompt['12'].inputs.strength_model === 0.8, 'strength=' + mock.lastPrompt['12'].inputs.strength_model);
const outDefault = await comfy.generate({ state: { settings: { comfy: { loraStrength: 0.8 } } }, prompt: '测试 B', width: 1024, height: 1024 });
check('generate 返回图片 blob（1 张 png）', Array.isArray(outDefault) && outDefault.length === 1 && outDefault[0].ext === 'png' && outDefault[0].blob.size === PNG.length, `size=${outDefault[0] && outDefault[0].blob.size}`);
await comfy.generate({ state: { settings: { comfy: { loraStrength: 0 } } }, prompt: '测试 C', width: 1024, height: 1024 });
check('显式 loraStrength=0 → 不用 LoRA', mock.lastPrompt['12'].inputs.strength_model === 0);
await comfy.generate({ state: { settings: { comfy: { strength: 0 } } }, prompt: '测试 D', width: 1024, height: 1024 });
check('旧字段 strength=0 被忽略 → 仍用 0.8（旧配置自动迁移到观澜）', mock.lastPrompt['12'].inputs.strength_model === 0.8);

globalThis.fetch = origFetch;
try { started.server.close(); } catch (e) {}
await new Promise((r) => mockServer.close(r));

const fail = results.filter((r) => !r.ok);
console.log(`\n结果：${results.length - fail.length} 通过 / ${fail.length} 失败`);
process.exit(fail.length ? 1 : 0);
