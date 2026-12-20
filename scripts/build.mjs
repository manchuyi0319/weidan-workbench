#!/usr/bin/env node
// scripts/build.mjs —— 打包 Windows x64 桌面端到 dist/微单工坊-win32-x64/
// 只打应用自身源码（electron/、adapters/、index.html 等），忽略 dist/.git/scripts/node_modules/工作区
import { packager } from '@electron/packager';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 国内网络默认走 npmmirror 拉 Electron 包；可被外部环境变量覆盖
process.env.ELECTRON_MIRROR = process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/';

const out = await packager({
  dir: ROOT,
  name: '微单工坊',
  platform: 'win32',
  arch: 'x64',
  out: 'dist',
  overwrite: true,
  prune: true,
  asar: true,
  ignore: [/^[\\/](dist|\.git|scripts|node_modules|工作区)([\\/]|$)/, /^[\\/]\.workbuddy([\\/]|$)/],
  quiet: false,
});

console.log('\n[build] 输出：' + out.join(', '));
