// adapters/registry.js —— 输出通道注册表（本地 ComfyUI / 云端 API）
// 新接一个平台：写一个 adapter（{id,label,kind,enabled,health,generate}）挂到 ADAPTERS 即可，
// 不动订单 / 任务 / 版本主流程。

import { comfy } from './comfyui.js';
import { httpapi } from './httpapi.js';

export const ADAPTERS = [comfy, httpapi];

export function adapterById(id) {
  return ADAPTERS.find(a => a.id === id) || comfy;
}

export function availableAdapters(state) {
  return ADAPTERS.filter(a => a.id === 'comfyui' || (a.enabled && a.enabled(state)));
}
