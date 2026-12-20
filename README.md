# 微单工坊（Weidan Workbench）

本地优先、单用户的个人创作工作台 —— 把「接单 → 拆任务 → 出稿 → 版本 → 交付」收进一个桌面应用，数据只存在你自己的电脑里。

- 桌面端：Electron 45（MIT），Windows x64，双击即用，不需要另开服务或浏览器。
- 输出通道可插拔：内置本机 **ComfyUI**（HTTP API 代理）与通用 **云端 API** 两个通道。
- 应用内自动更新：启动后自动检查 GitHub Releases，有新版本点一下就能下载、替换、重启完成升级。

## 下载与安装（普通用户）

1. 打开 [Releases](../../releases) 下载最新版 `weidan-workbench-<版本>-win32-x64.zip`。
2. 解压到任意目录（这是免安装的绿色版，没有安装器），双击 `微单工坊.exe`。
3. **首次启动会自动在桌面创建「微单工坊」快捷方式**（只建一次；删掉后可在 设置 → 应用更新 → 创建桌面快捷方式 重新创建）。
4. 首次使用：左侧「设置 → 工作区 → 选择工作区」，选一个空文件夹（或你已有的工作区文件夹）。应用会在其中建立：

```
工作台数据.json
素材库/  回收槽/  订单交付/  交付包/
```

> 不需要单独安装 Node.js 或任何依赖；更新时也不需要重新下载整个应用，应用会自己完成替换。

## 自动更新

- 启动约 2 秒后静默检查 GitHub 最新 Release（`releases/latest`），和当前版本比较。
- 有新版本：左侧栏底部出现 **「发现新版本 vX · 点击更新」**；设置页也有「检查更新」按钮。
- 点击后弹出更新说明，点「立即更新」：下载更新包 → 解压 → 替换 → 自动重启。
- 更新包分两种，按需自动选：**Electron 运行时未变时只下载约 0.2 MB 的应用补丁**（`resources/app.asar`，原地替换后重启，秒级完成）；只有运行时升级才下载完整 zip（约 151 MB）。下载后按 Release 清单里的 SHA-256 校验，校验不过直接中止。
- 更新只替换程序目录；用户选择的**工作区文件夹**与本地应用数据不会被改动，也不会上传任何数据。
- 首次启动还会自动在桌面建一个指向当前 `微单工坊.exe` 的快捷方式；之后更新替换的是同一个目录，快捷方式继续有效（无需重建）。
- 如果更新失败（网络中断、文件被占用等），应用会继续使用旧版本并把错误显示在更新弹窗里；重新打开后可再次更新。
- 手动检查或想绕过自动流程：直接到 Releases 下载新 zip 解压覆盖即可（数据在工作区，不受影响）。

发布说明：Release 的 tag 必须是 `v<package.json 的 version>`（如 `v1.2.1`），并附带：
- `weidan-workbench-<版本>-win32-x64.zip` —— 完整包（给第一次下载的人）
- `weidan-workbench-<版本>-app.zip` —— 快速更新包（仅 `resources/app.asar`）
- `update.json` —— 清单（版本、所需 Electron 版本、上述两个包的 SHA-256）

仓库里的 `npm run release` 会自动生成并上传这三样。

## 数据与隐私

- 所有业务数据（订单、任务、版本、模板、设置、素材、交付文件）都在**本机**：
  - 你选择的工作区文件夹：`工作台数据.json` + 4 个子目录；
  - Electron 用户目录：`localStorage` / `IndexedDB`（缩略图、窗口状态等）。
- 本仓库只包含应用源代码，**不含任何用户数据**：`dist/`、`node_modules/`、`工作区/` 均已 `.gitignore`。
- 设置里的云端 API 密钥只存在你自己的机器上，不会提交到仓库。
- 应用唯一的联网行为：检查/下载 GitHub 更新、你配置的 ComfyUI 或云端 API 通道。

## 功能一览

| 页面 | 作用 |
|---|---|
| 总览 | 正在跑的单、待处理事项、快捷工具 |
| 订单 | 接单、拆任务、复制履约单；搜索 / 状态筛选 |
| 生产线 | 任务看板（待开始 → 制作中 → 待审稿 → 改稿中 → 待验收 → 已完成），拖拽改状态 |
| 回收槽 | 外部工具出稿丢进 `回收槽/`，扫描按文件名（`<编号>__<任务名>__v<版本>.<后缀>`）匹配入库为新版本 |
| 素材库 | 产品图、logo、参考图、字体，缩略图预览 |
| 模板与报价 | 按品类预置交付物、工期、修改次数、验收清单 |
| 能力与作品 | 平台能力标签 + 作品集 |
| 设置 | 工作区、常用工具链接、本机 ComfyUI、云端 API 通道、应用更新、数据备份 / 导入导出 |

### 两个输出通道（adapter 统一接口）

任务抽屉 →「生成并入库」→ 输出通道下拉：

| 通道 | 说明 | 配置位置 |
|---|---|---|
| 本机 ComfyUI | 走 `/comfyui/*` 反代到 `127.0.0.1:3198`；工作流 `workflows/moss-t2i.json` | 设置 → 本机 ComfyUI |
| 云端 API | 通用 HTTP：地址 / 方法 / 请求头 JSON / 请求体模板（`{{prompt}}` `{{negative}}` `{{width}}` `{{height}}` `{{count}}` `{{seed}}`）/ 结果字段路径；经 `/api/proxy` 转发 | 设置 → 云端 API 通道（勾选启用后出现） |

接新平台：写一个 `{id, label, kind, enabled, health, generate}` 的 adapter，挂进 `adapters/registry.js`，不用动订单 / 任务 / 版本主流程。

### 本机 ComfyUI

- 默认端口 **3198**（`server.js` 里 `COMFY_URL` 可改）
- 工作流模板 `workflows/moss-t2i.json`，节点约定：`3` 正向提示词 / `6` 负向提示词 / `5` KSampler（seed、steps）/ `7` 宽高与张数 / `10` 保存前缀 / `12` LoRA 强度（0 = 不用 LoRA）
- 换工作流时保持上述节点编号即可，否则改 `adapters/comfyui.js` 的 `submit()`

## 本地开发

需要 Node.js 20+ 与 npm。国内网络可先设镜像：`npm config set registry https://registry.npmmirror.com`。

```bash
npm install
npm start                 # 开发模式运行 Electron 桌面端
npm run dist              # 打包到 dist/微单工坊-win32-x64/
node server.js            # 备用：网页模式 http://localhost:5173（Chrome / Edge）
```

- `npm run dist` 打包若下载 Electron 慢，可设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`。
- 开发模式（未打包）不支持应用内更新，只会读版本号；要用打包后的 exe 测试。
- 调试更新流程可设置环境变量 `WB_UPDATE_API` 指向本地模拟的 GitHub API（返回 `releases/latest` 同结构 JSON）。

### 发布新版本

1. 改代码并更新 `package.json` 的 `version`（如 `1.2.0` → `1.2.1`）。
2. 提交干净（`git status` 无未提交改动）。
3. 一条命令：

```bash
npm run release
# 等价于 node scripts/release.mjs
# 可选：npm run release -- --notes "本次更新内容" / --skip-build / --sync-only
```

脚本会：打包 → 压完整 zip 和快速更新包（app.asar）到 `dist/release/` 并生成 `update.json` → 把 git 跟踪的源码同步到 GitHub `main` → 创建 `v<版本>` Release 并上传这三个文件。
已安装的旧版本下次启动（或点「检查更新」）就会看到新版本并一键升级。

> 前置：已 `gh auth login`（有 `repo` 权限）。脚本走 GitHub API，不依赖 `git push` 直连。

## 目录结构

```
index.html            单页入口（8 个页面 + 任务抽屉 + 弹窗）
styles.css            单份样式（语义变量）
app.js                状态、渲染、事件、更新提示与弹窗
store.js              默认模板 / 尺寸预设 / 状态结构 / 提示词与履约单生成
fs.js                 工作区读写（桌面端原生 fs / 浏览器 File System Access API）
adapters/inbox.js     回收槽文件名匹配（自动建议、人工确认）
adapters/registry.js  输出通道注册表
adapters/comfyui.js   本机 ComfyUI 适配器（/comfyui/* 经 server.js 代理）
adapters/httpapi.js   云端 API 通用适配器（/api/proxy 转发）
workflows/moss-t2i.json  ComfyUI API 格式工作流（改自 MOSS 柯达胶片 LoRA 工作流）
server.js             本地静态服务 + ComfyUI / 云端 API 代理
electron/main.js      桌面端主进程（内嵌服务 + 窗口 + 原生 fs + 更新 IPC）
electron/preload.js   暴露 window.wbNative（工作区读写、扫描、复制、更新）
electron/updater.js   应用内更新（检查 / 下载 / 解压 / 替换并重启）
scripts/release.mjs   一键发布脚本（打包 + 同步源码 + Release）
start-workbench.bat   旧：网页模式启动脚本
```

## 开发纪律

- 改流程、字段、页面前先想清楚数据兼容（`store.js` 的 `normalizeState` 负责旧数据补齐）。
- 密钥不写入 `工作台数据.json`，不进本仓库。
- 状态写回 `工作台数据.json` 防抖 500ms；缩略图存记录（长边 ≤ 480 JPEG 0.75）。
- 每次发布只提交源码，不提交 `dist/`、`node_modules/` 或任何本地数据。

## License

[MIT](LICENSE)
