// scripts/test-live-comfy-i2i.mjs —— 真机 ComfyUI（3198）图生图实测（手动跑，不在默认单测里）
// 1) 文生图出一张产品底图（MOSS + 观澜 LoRA）
// 2) 用这张图做 initImage，换场景 + denoise 0.75 图生图，检查产品是否保持一致
// 跑法：node scripts/test-live-comfy-i2i.mjs   （要求本机 ComfyUI 已在 3198 运行）

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.WB_COMFY_BASE || 'http://127.0.0.1:3198';
const outDir = path.join(os.tmpdir(), 'wd-comfy-live');
fs.mkdirSync(outDir, { recursive: true });

const realFetch = globalThis.fetch;
globalThis.fetch = (u, opts) => {
  const s = String(u);
  if (s.startsWith('/comfyui/')) return realFetch(BASE + s.slice('/comfyui'.length), opts);
  if (s.startsWith('./workflows/')) {
    const file = path.join(ROOT, s.replace(/^\.\//, ''));
    try {
      const raw = fs.readFileSync(file, 'utf8');
      JSON.parse(raw);
      return Promise.resolve(new Response(raw, { status: 200, headers: { 'Content-Type': 'application/json' } }));
    } catch (e) {
      return Promise.resolve(new Response('not found', { status: 404 }));
    }
  }
  return realFetch(u, opts);
};

const { comfy } = await import('../adapters/comfyui.js');
const state = { settings: { comfy: { steps: 25, loraStrength: 0.8, i2iDenoise: 0.75 } } };

const t0 = Date.now();
const h = await comfy.health();
console.log('ComfyUI 健康：', h.ok, h.devices.join(','));
// 可选参数：--reuse=<已有底图 png> 跳过文生图；--denoise=<0.75> 指定图生图强度；--label=<后缀>
const arg = (name) => { const a = process.argv.find((x) => x.startsWith('--' + name + '=')); return a ? a.slice(name.length + 3) : ''; };
const reuse = arg('reuse');
const denoise = Number(arg('denoise')) || 0.75;
const label = arg('label') || '';

let f1 = reuse || '';
if (!reuse) {
  console.log('\n[1/2] 文生图：产品底图…');
  const t1 = Date.now();
  const r1 = await comfy.generate({
    state,
    prompt: '电商产品底图：一只奶白色磨砂不锈钢保温杯，黑色杯盖带提环，杯身有极简银色线条，单个产品居中完整展示，浅米色纯色影棚背景，柔和自然光，材质与细节真实清晰，画面干净，无文字，无道具，无人物，写实商业摄影',
    negative: '水印, 文字, 文字变形, 乱码文字, 低清晰度, 多个产品, 杂物',
    width: 1024, height: 1024, count: 1,
    onStatus: (s) => process.stdout.write('  ' + s + '\r'),
  });
  f1 = path.join(outDir, '1_t2i_product.png');
  fs.writeFileSync(f1, Buffer.from(await r1[0].blob.arrayBuffer()));
  console.log(`  完成 ${((Date.now() - t1) / 1000).toFixed(1)}s → ${f1} (${Math.round(fs.statSync(f1).size / 1024)} KB)`);
}

console.log(`\n[2/2] 图生图：以产品底图为起点换场景（denoise ${denoise}）…`);
const b64 = fs.readFileSync(f1).toString('base64');
const initImage = 'data:image/png;base64,' + b64;
const t2 = Date.now();
const r2 = await comfy.generate({
  state,
  prompt: '把图中的奶白色磨砂保温杯放在原木办公桌上，旁边有一本打开的笔记本和一小盆绿植，暖色窗光从左侧照入，背景是虚化的家居环境，保持杯子的外形、颜色、杯盖结构和材质完全不变，写实商业摄影',
  negative: '水印, 文字, 文字变形, 乱码文字, 低清晰度, 多个杯子, 杯型改变, 改变颜色',
  width: 1024, height: 1024, count: 1, initImage, denoise,
  onStatus: (s) => process.stdout.write('  ' + s + '\r'),
});
const f2 = path.join(outDir, `2_i2i_scene${label ? '_' + label : ''}.png`);
fs.writeFileSync(f2, Buffer.from(await r2[0].blob.arrayBuffer()));
console.log(`  完成 ${((Date.now() - t2) / 1000).toFixed(1)}s → ${f2} (${Math.round(fs.statSync(f2).size / 1024)} KB)`);
console.log(`\n总计 ${((Date.now() - t0) / 1000).toFixed(1)}s · 输出目录：${outDir}`);
