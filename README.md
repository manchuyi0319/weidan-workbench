# 微单工坊（Weidan Workbench）

本地优先、单用户的个人创作工作台 —— 把「接单 → 拆任务 → 出稿 → 版本 → 交付」和「一键成片」收进一个 Windows 桌面应用。**一个主题进去，一支带配音、字幕、AI 标识的 MP4 成片出来**，数据只存在你自己的电脑里。

- 桌面端：Electron 45（MIT），Windows x64，绿色免安装，双击即用。
- 生成台 · **一键成片**：分镜 → 分镜图（本机 ComfyUI 或云端 API）→ 口播配音（Edge 免费在线朗读，断网自动退 Windows 离线语音）→ 字幕 / BGM / AI 标识 → 本地 ffmpeg 运镜合成，或调用**你自己的**线上视频模型（HappyWan / MAGI-2 / Seedance 2.6 / 即梦 / Muse）**整片直出 / 逐镜出片** → 入库版本 + 一键交付包。
- **产品参考图（一致性锚点）**：生成一张干净产品底图（或导入商家真实产品照）设为 `@图1`——分镜图走图生图锁定产品，整片 / 逐镜视频把参考图作为 `reference_image` 随提示词一起提交，避免各镜产品长得不一样。
- **图文成品**：产品底图 + 版式 + 文字（全部程序排版）→ 主图白底版 / 主图卖点版 / 详情长图 / 促销海报 / 开业海报共 5 个模板，离屏渲染导出 PNG（1000×1000 / 750×2400 / 1080×1440），可入库为订单版本。
- 应用内自动更新：启动后自动检查 GitHub Releases，有新版本点一下就能下载、替换、重启完成升级。
- 开源免费（MIT）：软件本身不收费、没有内置付费账号或激活码；只有你主动接入的第三方服务（DeepSeek、线上视频平台）按它们自己的规则计费，Key 填在你本机设置里。

## 下载与安装（普通用户）

1. 打开 [Releases](../../releases) 下载最新版 `weidan-workbench-<版本>-win32-x64.zip`。
2. 解压到任意目录（免安装绿色版），双击 `微单工坊.exe`。
3. **首次启动自动在桌面创建「微单工坊」快捷方式**（只建一次；删掉后可在 设置 → 应用更新 → 创建桌面快捷方式 重新创建）。
4. 首次使用：左侧「设置 → 工作区 → 选择工作区」，选一个空文件夹。应用会在其中建立：

```
工作台数据.json
素材库/  回收槽/  订单交付/  交付包/
```

### 免费依赖（按需自行准备）

| 依赖 | 是否随应用捆绑 | 说明 |
|---|---|---|
| Electron 运行时 | 是（在 zip 里） | MIT 开源，桌面窗口与本地服务 |
| **ffmpeg / ffprobe** | **否**（体积大、且各系统 build 许可不同） | 成片合成与媒体探测**必须**。装法：`winget install Gyan.FFmpeg` 或到 gyan.dev 下载 full build 解压，把 `ffmpeg.exe` 所在目录加入 PATH；也可在 设置 → 成片与配音 里直接填 `ffmpeg.exe` 路径 |
| 配音（Edge 在线朗读） | 不需要安装 | 免费、免 Key，合成时连微软朗读服务；断网或不可用时自动退到 Windows 自带离线语音（`System.Speech`，Win10/11 自带） |
| DeepSeek API | 不需要安装 | 可选。用于「DeepSeek 写分镜 / 优化提示词」；不填也能手写分镜 |
| 本机 ComfyUI | 否 | 可选。本机出图通道（默认 `127.0.0.1:3198`）；不装可在 设置 → 云端 API 通道 配云端出图 |
| 线上视频模型 | 否 | 可选。按平台计费，用**你自己的** Key；不填也能用本地「分镜图 + 运镜」出片 |

> 没装 ffmpeg 时：写分镜、出分镜图、配音都能用，点「一键成片」会明确报「未找到 ffmpeg」并在 设置 → 环境自检 里标红提示。不需要单独安装 Node.js。

## 一键成片怎么用（核心）

1. 左侧点 **生成台 · 一键成片**（或在总览点「▶ 去生成台一键成片」）。
2. 填「主题 / 卖点」（想要的话把口播稿也贴上），点 **DeepSeek 写分镜**；没有 Key 就点「＋ 加一镜」手写。**不建订单也能用**：没有订单任务时自动开一条「自由分镜」，成片存到 `素材库/成片/`。
3. 先在「产品参考图」生成 / 选一张产品底图（**一致性锚点 `@图1`**，强烈建议）；再看「成片设置」：成片方式（自动 / 整片 AI 视频直出 推荐 / 逐镜 AI 视频 / 分镜图+运镜 本地免费）、线上视频平台、配音音色、字幕、AI 标识、BGM。整片直出会实时显示分段计划（几段、每段几秒、是否带参考图）。
4. 点 **▶ 一键成片**。进度卡实时显示到哪一步；完成后：
   - 订单任务：成片 + 封面写进 `订单交付/<单号>/<任务名>/v<版本>/`，并**入库为该任务的新版本**；
   - 自由分镜：写进 `素材库/成片/`，不产生订单版本。
   - 点「播放成片」直接预览，点「在文件夹中显示」打开所在目录。
5. 到 任务抽屉 / 交付包 生成交付说明与交付包（交付说明自动附「AI 生成说明」：成片方式、平台、AI 标识、配音引擎）。

### 三条成片路线

| 成片方式 | 怎么出画面 | 费用 | 前提 |
|---|---|---|---|
| 分镜图 + 运镜（本地免费） | 逐镜出分镜图（有产品参考图时走图生图保产品）→ ffmpeg `zoompan` 推拉摇移 | 0（只耗本机算力） | ffmpeg + 一个出图通道 |
| 逐镜 AI 视频（线上 API） | 分镜图/产品参考图随提示词提交，逐镜调用线上视频模型 → 本地统一叠配音/字幕/AI 标识 | 按平台计费（你自己的 Key） | 设置 → 视频生成平台 填 Key 并勾选启用 |
| 整片 AI 视频直出（推荐） | 全片一条提示词出整片：**≤ 单次上限（HappyWan 45s / MAGI-2 30s / Seedance·Muse 15s）一段直出；超过上限自动分段**，每段都引用同一张产品参考图，再由本地 ffmpeg 拼接 | 按平台计费 | 同上 |

### 图文成品（主图 / 详情长图 / 海报）

1. 生成台中部「产品参考图」：点「生成产品底图」（当前出图通道出一张干净产品图，约 40 秒；本机 ComfyUI 未启动会自动拉起），或「选本机产品图」导入商家实拍，或「从素材库选」。
2. 下方「图文成品」选模板（白底纯净版 / 卖点版 / 详情长图 / 促销海报 / 开业海报），填品牌 / 标题 / 副标题 / 卖点条 / 价格 / 角标 / 底部信息，可「预览成品」。
3. 点「导出成品图」→ 离屏渲染成 PNG 存 `素材库/图文/<单号>_<任务名>/`（或自由分镜 `<主题>/`）；订单任务可再点「入库为 vN」写进 `订单交付/<单号>/<任务>/vN/`。文字 100% 代码排版，不让模型写字；长图 / 海报在窗口超出屏幕时自动分块截图再拼接，不裁切不变形。

调用线上视频平台前会弹一次**计费确认**（写明平台名、段数、消耗账户额度），取消不会发请求。已生成的分镜图 / 配音 / 视频片段会复用，再次一键成片不会重复扣费。

### 设置项说明

- **成片与配音**：成片方式默认、配音音色（晓晓 / 云希 / 云健 等 10 种）与语速、配音引擎（自动 / Edge 在线 / 离线）、字幕开关 / 字号 / 位置 / 颜色、**AI 标识**（默认开，文字默认「内容由AI生成」，可改；会烧录在成片画面角落并写入交付说明）、BGM 文件与音量、口播音量、输出分辨率（默认 720p，可选 1080p）、ffmpeg 路径、「环境自检」。
- **视频生成平台**（5 个，各填各的 Key，只存本机 `工作台数据.json`）：
  - HappyWan（阿里云 Model Studio · DashScope 异步接口）
  - MAGI-2（Sand AI · 原生 `/v2/generations`）
  - Seedance 2.6（字节跳动 · 火山方舟 Ark 接口）
  - 即梦（Seedance 通道 · 同一套 Ark 接口）
  - Muse（官方文档未录入，通用 Ark 兼容通道；地址 / 模型 / 接口风格都可改）
  - 每个平台可改「接口地址 / 模型 ID 或接入点 / 接口风格（Ark / DashScope / Sand.ai）/ 启用」，点「校验配置」检查格式是否完整。**真实连通性由平台在你提交生成任务时验证**——本应用不内置任何平台 Key，也不代付费用。
- **生成模型**：DeepSeek API Key、接口地址、模型、温度；「测试连接」。
- **本机 ComfyUI**：地址默认 `http://127.0.0.1:3198`；**「启动 ComfyUI」一键拉起本机引擎**（默认目录 `D:\ComfyUI\ComfyUI V-30.0\ComfyUI V-30.0\ComfyUI-V30`，可在设置里改；约 30–60 秒；由工作台启动的 ComfyUI 在关闭工作台时一并关闭）；生成台出图时若 ComfyUI 未启动也会**自动拉起**。可调：观澜 LoRA 强度（默认 0.8，0 = 不用 LoRA）/ 步数（25）/ 默认宽高。工作流模板 `workflows/moss-guanlan-t2i.json`：MOSS-Image 主模型 + KOOK 观澜 LoRA（`LoraLoaderModelOnly`，只改 model 不碰 clip）+ SLG(22) + KSampler 25 步 / CFG 2.5 / er_sde；图生图模板 `workflows/moss-guanlan-i2i.json`（LoadImage → ImageScale → VAEEncode → KSampler，denoise 默认 0.75，实测 0.75 产品外形 / 杯盖结构保持一致，0.85 换场景更明显但会改产品细节）。
- **云端 API 通道**：通用 HTTP 出图（地址 / 方法 / 请求头 JSON / 请求体模板 / 结果字段路径），勾选启用后出现在生成台通道下拉里。
- **环境自检**：一键检查 工作区 / 运行方式 / ffmpeg 与配音 / DeepSeek / 线上视频平台 / ComfyUI，哪里没配好直接写怎么补。

## 数据与隐私

- 所有业务数据（订单、任务、版本、模板、设置、素材、成片）都在**本机**：
  - 你选择的工作区文件夹：`工作台数据.json` + `素材库/ 回收槽/ 订单交付/ 交付包/`；
  - Electron 用户目录：`localStorage` / `IndexedDB`（本地缓存、缩略图等）。
- 本仓库只包含应用源代码，**不含任何用户数据、API Key 或私有路径**：`dist/`、`node_modules/`、`工作区/` 均已 `.gitignore`。
- 你的 API Key（DeepSeek / 云端 API / 视频平台）只写在本机 `工作台数据.json`，请求经本机 localhost 服务转发到**你自己填写的地址**，不经过任何中间服务器。
- 联网行为仅限：检查/下载 GitHub 更新；访问你配置的 DeepSeek、出图通道、视频平台地址；调用 Edge 在线朗读合成配音（只发送要朗读的文字，不发送你的文件或 Key）；本机 ComfyUI 是 127.0.0.1。断网时软件照常打开，配音自动退离线语音。
- **AI 标识合规**：默认在成片右下角烧录「内容由AI生成」并写入交付说明；如平台/商家有特殊要求可在 设置 → 成片与配音 改文字或关闭（关闭后请自行确认符合发布平台的 AI 内容标注要求）。

## 自动更新

- 启动约 2 秒后静默检查 GitHub 最新 Release（`releases/latest`），和当前版本比较。
- 有新版本：左侧栏底部出现 **「发现新版本 vX · 点击更新」**；设置页也有「检查更新」按钮。
- 更新包分两种，按需自动选：**Electron 运行时未变时只下载约 0.2 MB 的应用补丁**（`resources/app.asar`，原地替换后重启）；只有运行时升级才下载完整 zip。下载后按 Release 清单里的 SHA-256 校验，校验不过直接中止。
- 更新只替换程序目录；**工作区文件夹**与本地应用数据不会被改动，也不会上传任何数据。
- 如果更新失败，应用继续使用旧版本并把错误显示在更新弹窗里。
- 手动更新：直接到 Releases 下载新 zip 解压覆盖即可（数据在工作区，不受影响）。

发布说明：Release 的 tag 必须是 `v<package.json 的 version>`，并附带：
- `weidan-workbench-<版本>-win32-x64.zip` —— 完整包（给第一次下载的人）
- `weidan-workbench-<版本>-app.zip` —— 快速更新包（仅 `resources/app.asar`）
- `update.json` —— 清单（版本、所需 Electron 版本、上述两个包的 SHA-256）

仓库里的 `npm run release` 会自动生成并上传这三样。

## 功能一览

| 页面 | 作用 |
|---|---|
| 总览 | 一键成片入口、进行中订单 / 待审稿 / 待验收、回收槽待处理、快捷工具 |
| 生成台 · 一键成片 | 分镜工作台 + 成片设置 + 一键成片 + 进度卡 + 最近成片（详见上文） |
| 订单 | 接单、拆任务、复制履约单；搜索 / 状态筛选 |
| 生产线 | 任务看板（待开始 → 制作中 → 待审稿 → 改稿中 → 待验收 → 已完成），拖拽改状态 |
| 回收槽 | 外部工具出稿丢进 `回收槽/`，扫描按文件名（`<编号>__<任务名>__v<版本>.<后缀>`）匹配入库为新版本 |
| 素材库 | 产品图、logo、参考图、字体；分镜图 / 配音 / 视频片段 / 成片也归档在这里 |
| 模板与报价 | 按品类预置交付物、工期、修改次数、验收清单 |
| 能力与作品 | 平台能力标签 + 作品集（成片可一键「设为作品」） |
| 设置 | 工作区、工具链接、本机 ComfyUI、云端 API 通道、成片与配音、视频生成平台、生成模型、环境自检、应用更新、数据备份 |

### 生成台细节

- 一个任务一条分镜（存在 `工作台数据.json` 的 `tasks[].storyboard`），不走无限画布；自由分镜存 `freeStoryboards[]`。顶部下拉可切换订单任务 / 自由分镜，或点「＋ 新建自由分镜」。
- **项目输入**：主题 / 卖点 / 口播稿（可空）/ 风格 / 画幅 / 目标时长 / 镜头数 / 分镜出图通道 / 全片排除项。
- **DeepSeek 写分镜**：按镜头数输出每镜 `口播句 / 字幕 / 画面 / 景别运镜 / 环境声`，口播语速按 4–5 字/秒折算；口播稿非空时按原意拆镜。
- **产品参考图（`sb.refs`，最多 8 张）**：生成产品底图 / 从素材库选 / 选本机产品图（复制进 `素材库/产品图/`）；参考说明 `sb.refNote` 写进提示词「参考素材 @图N」。有参考图时，所有镜头的编译都统一引用 `@图1…`（逐镜单独的参考图选择会收起）；分镜图走图生图、整片 / 逐镜视频以 `reference_image` 提交。
- **图文成品**：5 个模板的内联 HTML + dataURL 底图，由主进程隐藏窗口离屏渲染成 PNG（`wb:renderHtml`）；窗口被系统夹小时按视口分块滚动截图，再把各块按页面坐标拼成目标像素尺寸（`wb:importFile` 负责把本机图片导入工作区）。
- **分镜表**：逐镜可改、上下移、删除、加一镜；每镜可设参考图；每镜可单独「生成画面」「生成配音」「生成此镜视频」；配音以真实音频时长为准，变长时自动延长该镜时长。
- **提示词规范**：HappyWan、MAGI-2 已录入官方规范；Muse、Seedance 2.6 先走通用分镜规范（拿到官方文档后只改 `prompt-guides.js` 一处）。口播句与字幕不写进视频提示词，视频提示词只负责画面、镜头、声音。
- **两个出图通道**（adapter 统一接口）：本机 ComfyUI（`/comfyui/*` 反代到 `127.0.0.1:3198`，工作流 `workflows/moss-guanlan-t2i.json`；代理转发前去掉浏览器 `Origin` / `Referer`，否则 ComfyUI 的 origin 校验会拿 Host 端口 3198 与工作台端口比较而返回 403）与云端 API 通用适配器（模板变量 `{{prompt}} {{negative}} {{width}} {{height}} {{count}} {{seed}}`）。接新平台：写 `{id, label, kind, enabled, health, generate}` 挂到 `adapters/registry.js`，不动主流程。
- 桌面端内嵌服务固定本机端口 **17321**（`WB_PORT` 可改）：localStorage / IndexedDB 按端口隔离，端口固定后 Key、工作区路径、订单、自由分镜才能跨重启保留。网页模式（`node server.js`，5173）与桌面端是两套浏览器存储，数据用导出/导入 JSON 或连同一个工作区文件夹迁移。

### 成片输出规格

- MP4：H.264（libx264，yuv420p）+ AAC 48kHz 立体声，`-movflags +faststart`，30fps；分辨率按画幅（9:16 → 720×1280，16:9 → 1280×720，1:1 → 720×720，默认 720p，设置可选 1080p）。
- 字幕：ASS 烧录（微软雅黑，可调字号 / 位置 / 颜色）；AI 标识：右下角半透明烧录（可改文字 / 可关）。
- 同时输出 `_封面.jpg`；订单任务的成片 + 封面自动入库为版本文件。

## 测试（真实链路，非占位）

```bash
node scripts/test-media.mjs        # 媒体管线：环境检测 / 真实 Edge TTS / SAPI 离线 / 真实 ffmpeg 合成（2 镜运镜+配音+字幕+AI标识 / 整片+BGM）/ 错误路径；28 项
node scripts/test-video-api.mjs    # 视频模型适配：mock 三平台（Ark 方舟 / DashScope / Sand.ai）+ 本地服务代理，提交字段/轮询/下载/报错/取消/参数适配；35 项
node scripts/e2e-oneclick.mjs      # 真实 Electron 桌面端端到端（临时 profile 与工作区，不碰你正在用的应用）：mock 出图 API + mock 方舟 + 真实 Edge TTS + 真实 ffmpeg；frames 入库 v1、shots 入库 v2、自由分镜存素材库、预览弹窗、设置校验、环境自检；29 项
node scripts/test-comfyui.mjs      # 本机 ComfyUI 链路：工作流模板静态校验（观澜 LoRA / 25 步 / CFG 2.5 / er_sde）+ mock ComfyUI 复刻 origin 403 + 代理去 Origin/Referer + 提交载荷（观澜名称/强度/默认 0.8/显式 0/旧 strength 忽略）；18 项
node scripts/test-refactor.mjs     # v1.5.0 新线单测：refs 编译（@图1…）、整片分段计划（上限 45/30/15s）、图文 5 模板尺寸与文案/转义、ComfyUI i2i 上传与工作流载荷、ffmpeg 多段整片拼接；54 项
node scripts/e2e-graphics-whole.mjs # 真实桌面端端到端：产品底图生成 → 整片直出分段（mock 方舟收 2 段 × reference_image + 真实 ffmpeg 拼接）→ 5 模板图文导出 PNG 尺寸校验 → 图文入库 v2 → 自由分镜单段直出 → wb:importFile；28 项
node scripts/test-live-comfy-i2i.mjs # 手动跑的真机 ComfyUI 图生图实测（本机 3198 已启动时）：文生图产品底图 → 图生图换场景；可加 --denoise=0.8 --reuse=<png>
```

- 测试要求本机有 ffmpeg/ffprobe（`test-media` / `e2e-oneclick`）；`test-video-api` 纯 Node。
- **线上视频平台的真实请求未在自动化里发生**（避免产生费用，也没有内置 Key）：自动化用符合官方接口格式的本地 mock 验证代码路径；你填好自己的 Key 后第一次真实生成请在 设置 → 视频生成平台 点「校验配置」，再在生成台看计费确认后提交。
- **本机 ComfyUI 真实出图**：桌面端在 设置 → 本机 ComfyUI 点「启动 ComfyUI」（或直接在生成台点「生成画面」，未启动会自动拉起），在 环境自检 里看到「ComfyUI 已连通」即可；不跑 ComfyUI 时可用云端 API 通道或 mock。MOSS + 观澜一镜约 38–50 秒（RTX 4060 8G，1024×1024 / 25 步）。

## 本地开发

需要 Node.js 20+ 与 npm。国内网络可先设镜像：`npm config set registry https://registry.npmmirror.com`。

```bash
npm install
npm start                 # 开发模式运行 Electron 桌面端
npm run dist              # 打包到 dist/微单工坊-win32-x64/
node server.js            # 备用：网页模式 http://localhost:5173（Chrome / Edge，可写分镜/出图，不能本地合成）
```

- `npm run dist` 打包若下载 Electron 慢，可设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`。
- 开发模式（未打包）不支持应用内更新，会读版本号；测试更新要用打包后的 exe。
- 调试更新流程可设置环境变量 `WB_UPDATE_API` 指向本地模拟的 GitHub API。

### 发布新版本

1. 改代码并更新 `package.json` 的 `version`。
2. 提交干净（`git status` 无未提交改动）。
3. 一条命令：

```bash
npm run release
# 可选：npm run release -- --notes "本次更新内容" / --skip-build / --sync-only
```

脚本会：**先校验打包产物 `app.asar` 的版本号/关键文件与目标版本一致（不一致直接中止）** → 压完整 zip 和快速更新包（app.asar）到 `dist/release/` 并生成 `update.json` → 把 git 跟踪的源码同步到 GitHub `main` → 创建 `v<版本>` Release 并上传三个文件。**发布后务必跑一次 `node scripts/verify-release.mjs`**：它直接校验 GitHub 上已上传的资产（update.json、app.zip 解包读版本 + SHA-256、全量 zip 内 app.asar 的 CRC32）。已存在的 Release 要替换资产（修错包）时加 `--replace`：`npm run release -- --replace --skip-build --build-dir=<dir>`。

> 如果本机 `dist/微单工坊-win32-x64/微单工坊.exe` 正在运行，打包删不掉旧目录：改用 `WB_OUT_DIR=%TEMP%\wd-build node scripts/build.mjs` 打到临时目录，再 `npm run release -- --skip-build --build-dir=%TEMP%\wd-build`。
> 前置：已 `gh auth login`（有 `repo` 权限）。脚本走 GitHub API，不依赖 `git push` 直连。

## 常见问题

- **点一键成片提示「未找到 ffmpeg」**：装 ffmpeg 并加入 PATH，或 设置 → 成片与配音 → ffmpeg.exe 选文件；然后在 环境自检 看 ffmpeg 行是否变绿。
- **没有声音 / 配音失败**：设置里配音引擎保持「自动」。联网时会走 Edge 在线朗读；断网会自动退 Windows 离线语音（在设置页「试听」可确认）。若两路都失败，环境自检里配音行会提示。
- **线上视频生成报 401 / 403 / 404**：检查平台 Key、接口地址、模型 ID（方舟可用推理接入点 `ep-…`）和接口风格是否与平台控制台一致；先点「校验配置」确认格式，再看生成台的进度卡报错文本（会带平台返回的消息）。
- **一键成片做到一半失败**：已生成的分镜图 / 配音 / 视频片段会保留，直接再点「一键成片」会从断点续跑（不重复计费）；失败原因显示在进度卡上。
- **工作区切换 / 数据在哪**：所有数据在工作区文件夹与 `工作台数据.json`；换电脑把工作区拷走再在新机器选这个文件夹即可。
- **Windows 10/11**：桌面端仅提供 Windows x64 构建；网页模式可在 Chrome / Edge 使用（成片合成需桌面端）。

## 目录结构

```
index.html            单页入口（9 个页面 + 任务抽屉 + 弹窗）
styles.css            单份样式（语义变量）
app.js                状态、渲染、事件、更新提示与弹窗（含生成台一键成片）
prompt-guides.js      视频模型官方提示词规范数据 + 分镜 → 提示词编译器 + lint + 分镜产品参考图 refs 注入
storyboard.js         分镜数据结构（ASPECTS、newShot、newGraphic、ensureStoryboard、totalDur、storyboardText、自由分镜）
graphic-layout.js     图文成品版式：5 个模板（主图白底 / 卖点版 / 详情长图 / 促销海报 / 开业海报）→ 固定像素 HTML
video-plan.js         整片直出分段计划（按模型 / 平台单次上限装段）+ 每段提示词编译
store.js              默认模板 / 尺寸预设 / 状态结构（含成片、视频平台设置）/ 提示词与履约单生成
fs.js                 工作区读写（桌面端原生 fs / 浏览器 File System Access API）、路径解析、文件选择、交付说明
adapters/inbox.js     回收槽文件名匹配
adapters/registry.js  输出通道注册表
adapters/comfyui.js   本机 ComfyUI 适配器
adapters/httpapi.js   云端 API 通用适配器
adapters/llm.js       DeepSeek 客户端：写分镜 / 提示词优化 / 测连通
adapters/media.js     本地媒体服务客户端：配音 / 探测 / 合成任务
adapters/video.js     线上视频模型客户端（Ark / DashScope / Sand.ai 三种接口风格）
media/edge-tts.js     Edge 在线朗读 WebSocket 客户端（零依赖，MIT 实现参考 msedge-tts 的算法）
media/tts.js          配音统一入口（Edge 优先 → SAPI 离线兜底）
media/ffmpeg.js       ffmpeg/ffprobe 查找、能力探测、媒体信息读取
media/assemble.js     成片合成（逐镜运镜 / 视频片段 / 配音对齐 / 字幕 ASS / AI 标识 / BGM）
media/router.js       本地媒体接口（/api/tts、/api/media/*）
workflows/moss-guanlan-t2i.json  ComfyUI API 格式工作流（MOSS + 观澜 LoRA，生成台出图 / 产品底图）
workflows/moss-guanlan-i2i.json  ComfyUI API 格式图生图工作流（LoadImage → ImageScale → VAEEncode → KSampler，分镜图锁定产品）
workflows/moss-t2i.json          ComfyUI API 格式工作流（旧版柯达胶片壳，保留备用）
server.js             本地静态服务 + ComfyUI / 云端 API 代理 + 媒体接口
electron/main.js      桌面端主进程（内嵌服务 + 窗口 + 原生 fs/路径 IPC + 更新 IPC）
electron/preload.js   暴露 window.wbNative（工作区读写、扫描、路径解析、选文件、在文件夹显示、更新）
electron/updater.js   应用内更新（检查 / 下载 / 解压 / 替换并重启）
scripts/test-media.mjs / test-video-api.mjs / test-comfyui.mjs / e2e-oneclick.mjs / test-refactor.mjs / e2e-graphics-whole.mjs  自动化测试
scripts/test-live-comfy-i2i.mjs  手动跑的真机 ComfyUI 图生图实测
scripts/release.mjs   一键发布脚本（打包 + 同步源码 + Release）
scripts/verify-release.mjs  发布后校验上传资产（版本号 / SHA-256 / 全量 zip 内 app.asar CRC）
scripts/build.mjs     打包脚本
```

## 开发纪律

- 改流程、字段、页面前先想清楚数据兼容（`store.js` 的 `normalizeState` 负责旧数据补齐）。
- 仓库里不出现任何真实 Key、本机私有路径或用户数据；Key 只存用户本机的 `工作台数据.json`。
- 状态写回 `工作台数据.json` 防抖 500ms；缩略图存记录（长边 ≤ 480 JPEG 0.75）。
- 每次发布只提交源码，不提交 `dist/`、`node_modules/` 或任何本地数据。

## License

[MIT](LICENSE) —— 可自由使用、修改、再分发与商用，保留版权与许可声明即可。
