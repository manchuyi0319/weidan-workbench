// video-plan.js —— 整片直出分段计划（纯函数，可单测）
// 规则：≤ 模型/平台单次上限 → 1 段整片直出；超过上限 → 按镜头顺序贪心装段，每段 ≤ 上限，
// 每段各自编译「时间码从 0 开始」的官方格式提示词，并都引用同一批产品参考图（sb.refs → @图1…）。
import { modelDuration, compileStoryboard } from './prompt-guides.js';

/** 单次生成时长上限：提示词模型规范 与 线上平台上限 取更严的一个（HappyWan 45s / MAGI-2 30s / Seedance·Muse 15s） */
export function maxDurFor(modelId, providerMaxDur) {
  const mm = modelDuration(modelId || 'happywan');
  const pm = Number(providerMaxDur) || 0;
  const vals = [mm.max, pm].filter(n => n > 0);
  return Math.max(2, Math.min.apply(null, vals.length ? vals : [45]));
}

/** @returns {Array<{index:number, shots:Array, dur:number}>} */
export function planVideoSegments(sb, maxDur) {
  const max = Math.max(2, Math.round(Number(maxDur) || 15));
  const shots = (sb && Array.isArray(sb.shots)) ? sb.shots : [];
  const segs = [];
  let cur = [], acc = 0;
  const push = () => { if (cur.length) { segs.push({ index: segs.length, shots: cur, dur: acc }); cur = []; acc = 0; } };
  for (const s of shots) {
    const d = Math.max(1, Math.min(max, Math.round(Number(s.dur) || 4)));
    if (cur.length && acc + d > max) push();
    cur.push(s); acc += d;
  }
  push();
  return segs;
}

/** 每段编译成官方格式提示词（时间码各自从 0 开始；参考素材仍取 sb.refs） */
export function compileSegmentPrompts(sb, segs) {
  return (segs || []).map(seg => compileStoryboard(sb.model, Object.assign({}, sb, { shots: seg.shots })));
}
