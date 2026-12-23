# 音术 Super DJ Mix · 本地工作台

一个**本地运行的歌词识别 / 排轴 / 现场大屏 / 导出工具**。当前版本 **0.1.18**：语音识别走云端账户，歌词缓存、现场联动、Serato/rekordbox 曲库定位与预识别队列都在本机保存；桌面端由 Electron 打包为 Windows / macOS 安装包。

> 文档中的历史章节仍保留早期调试版描述；以本节与 `FEATURES.md` 末尾「当前版本新增能力」为准。

---

## 当前版本（0.1.18）关键能力

- **现场健康中心**：首页顶栏「现场健康」或 `Alt+H`，统一查看读盘软件联动、最小化/权限告警、预识别队列、识别分段耗时、缓存占用与容量；支持清理识别缓存。
- **预识别队列持久化**：队列写入 `data/prep-queue.json`，重启后恢复；B 盘预先准备歌曲，切歌命中缓存。
- **Serato / rekordbox 曲库定位**：只读 `master.sqlite` / `master.db`，按标题/艺人/时长或路径找回音频，U 盘换盘符后按相对路径重定位。
- **识别计时与缓存治理**：`/api/cache/stats` 返回命中率、分段耗时 p50/p95；缓存默认最多 300 条 / 256MB，按最久未用淘汰。
- **曲库工具**：重复歌曲检测与合并索引、批量编辑、智能歌单（按筛选条件保存动态歌单）。
- **热键 / MIDI / Stream Deck 中控**：首页顶栏「中控 / 热键」；内置「音术默认（Alt 全局）」与「rekordbox 风格键位」两套预设，支持逐项录制自定义并持久化到 `data/control-hotkeys.json`。rekordbox 风格参考 Performance 1 双 Deck 布局（Z/N 锁 Deck A/B、C/M 锁 C/D、Q 自动选盘、W/E 调偏移、A 重置、B 黑场），单键只在音术窗口内生效避免抢占 rekordbox；全局热键仅注册带修饰键的组合。支持 Web MIDI 与带 Key 的 HTTP 控制接口 `/api/control/action`。
- **低置信度歌词校对助手**：首页顶栏「歌词校对」，按风险列出可疑句子，支持改词/改起止时间并同步重建逐字时间轴。
- **点歌审核与队列治理**：点歌申请自动标注重复点歌、刷屏、广告/联系方式、屏蔽词、曲库未收录与超出上限，支持勾选批量接受/忽略、一键忽略高风险；治理配置持久化到 `data/request-governance.json`。

---

## 一、怎么跑

```powershell
cd D:\phpstudy_pro\WWW\bendi.com\lyriclab
node src/server.js          # 本地服务，默认 http://127.0.0.1:10850
npm run desktop             # Electron 桌面端（可打包前本地调试）
npm test                    # 单元与接口回归测试
npm run smoke               # 冒烟检查
```

> ffmpeg 查找顺序：配置 → 环境变量 → `bin/` → `tools/ffmpeg/bin` → PATH。
> 交付机器上建议用 `npm run fetch-ffmpeg` 自带一份，避免依赖用户环境。

### 本地 AI 人声分离（Demucs htdemucs）

与目标软件一致，使用本地 **Demucs htdemucs** 模型（`955717e8-8726e21a.th`），一次推理输出 **人声 / 伴奏 / 鼓点** 三轨，支持 MP3 320k / WAV 16bit / FLAC、进度、取消与缓存复用：

- 模型目录：`assets/models/demucs/hub/checkpoints/955717e8-8726e21a.th`
- Windows 运行时：`runtime/demucs/python.exe`（内置 Python + PyTorch + Demucs，约 1.2GB）
- macOS 运行时：安装包内置 `runtime/demucs-mac-arm64/` 或 `runtime/demucs-mac-x64/`（独立 Python + PyTorch + Demucs），模型随包放在 `assets/models/demucs`；也支持通过环境变量外挂：
  `LYRICLAB_SEPARATION_PYTHON`（或 `FANYU_SEPARATION_PYTHON`）+ `LYRICLAB_SEPARATION_MODEL`（或 `FANYU_SEPARATION_MODEL`，指向模型文件或 hub/checkpoints 目录）
- 支持音频时长：1 秒～10 分钟（可用 `LYRICLAB_SEPARATION_MAX_SECONDS` 调整上限）；CPU 推理耗时较长。
- 结果缓存：数据目录 `separated/cache/`；同一首歌同一格式再次分离直接复用缓存。

启动后浏览器打开终端里显示的地址，默认：

```
http://127.0.0.1:10850
```

> 端口可在启动日志或 `data/config.json` 中确认；桌面端与本机浏览器调试共用同一本地服务。早期版本曾使用随机端口 5313，该说明已过期。

---

## 二、账号与识别（历史 Mock 说明，已过期）

> 当前版本已接入云端账户与真实语音识别（识别任务状态见 `src/recognition-service.js`）；下列本地 Mock 账号/积分仅保留为离线开发或测试时的历史说明，不再代表默认运行方式。未登录云端时识别接口会明确提示「请先登录云端账号后再识别」。

早期调试版曾自动登录一个本地调试账号：

```
夜场小王子 · ID FY20260086 · PRO 年卡
初始积分 1280 · 1 积分 = 1 分钟
```

- 历史 Mock 数据保存在 `data/mock-account.json`；真实账户状态由云端登录会话决定。
- 识别失败、缓存命中不扣积分；真实计费与额度以云端账户返回为准。

> 当前默认识别链路不再使用 `src/mock-asr.js`，而是由本地服务转发到云端识别账户。
> 服务端异步识别任务（`asr/tasks`，含在线链接与上传音频）依赖 `php think asr:worker` 常驻；部署脚本见 `tasks/yinshu_asr_worker.sh`（Linux/宝塔）与 `tasks/yinshu_asr_worker.bat`（Windows）。

---

## 三、界面功能

| 区域 | 功能 |
|---|---|
| ① 账号与识别 | 调试账号、积分、流水、模拟充值；选模型 / 语言 |
| ② 选歌识别 | 本地文件 / 在线链接 → Mock 识别 → 播放器跟唱 → 歌词编辑/时间轴微调 → 现场大屏 → 导出 |
| ③ 导出 MP4 | 横竖屏、画质、编码器、背景、导出记录（重启保留） |
| ④ 工程 / 歌词 | 保存工程、搜索、LRC/SRT/ASS 导入导出 |

**两种识别方式**

| 方式 | 说明 |
|---|---|
| **本地文件** | 读取本地时长，按 1 积分/分钟模拟扣费，识别结果为本地 Mock |
| **在线链接** | 按固定 3 分钟估算，只生成 Mock 时间轴，播放器直接拉远程音频 |

**模型选项**（保留给后续接真实 ASR）
- `qwen3-asr-flash-filetrans`（默认）
- `qwen-audio-3.0-asr-flash-filetrans`
- `paraformer-v2`

调试阶段不再选地域、不需要业务空间 ID。

---

## 四、目录结构

```
D:\phpstudy_pro\WWW\bendi.com\lyriclab\
├─ src\
│  ├─ server.js     本地 HTTP 服务（127.0.0.1 + Host 校验 + 会话 Token）
│  ├─ account.js    调试账号 / 积分 / 流水（本地 JSON）
│  ├─ mock-asr.js   本地 Mock 识别（不联网）
│  ├─ asr.js        旧云端链路（仅保留哈希/契约测试，不再被页面调用）
│  ├─ audio.js      ffmpeg 封装（探测/压缩）
│  ├─ config.js     配置（模型/语言；Key 存储代码仅作历史兼容）
│  └─ doctor.js     环境自检
├─ public\
│  ├─ index.html    界面
│  ├─ app.js        前端逻辑
│  └─ style.css     样式
├─ data\
│  ├─ mock-account.json  调试账号（自动生成）
│  ├─ config.json   配置（自动生成）
│  └─ tmp\          临时文件
└─ out\             识别结果 JSON / 导出任务
```

---

## 五、识别链路（历史 Mock 说明，已过期）

> 当前链路：本地探测时长/哈希 → 本地识别缓存 → 云端识别任务 → 时间轴对齐（`src/timeline.js`）→ 写入工程/曲库；失败与耗时记录在 `/api/cache/stats` 与 `/api/live/health`。以下 Mock 说明仅作历史参考。

```
选文件
  ↓ ffprobe 探测时长/编码
  ↓ 计算积分：ceil(时长秒 / 60)，余额不足直接 402
  ↓ sha256(原始文件) → 命中 data/recognition-cache/ 则免费返回
  ↓ src/mock-asr.js 生成同结构时间轴 { start, end, text, words[] }
  ↓ 扣积分 + 写 mock-account.json 流水
  ↓ 返回前端 + 写入识别缓存（不再落盘 out/result-*.json）
```

缓存键是 `sha256(原始音频) | 模型 | 语言`，索引在 `data/recognition-cache/index.json`。调试账号流水在 `data/mock-account.json`。

---

## 六、验收结果

| 项目 | 结果 |
|---|---|
| 页面加载 | ✅ 200 |
| 调试账号 | ✅ 默认 1280 积分，可充值 / 重置 |
| Mock 识别 | ✅ 10 秒音频生成 3 行时间轴，扣 1 积分 |
| 积分缓存命中 | ✅ 不扣积分 |
| 积分不足 | ✅ 402 + 自动打开充值弹层 |
| Host / 跨站 / Token 防护 | ✅ 伪造 Host、跨站、无 Token 均被拦截 |
| 时间轴 / 样式 / 导出 | ✅ 单元与集成测试通过 |

**跑测试**：
```bat
npm test                     :: 全套 201 项
node test/account.test.js    :: 调试账号 / 积分 / Mock 识别
node test/export-canvas.test.js
node test/export-jobs.test.js
```

---

## 七、下一步

1. 素材商城：官方背景 / 电音节现场按积分购买，本地下载。
2. 账号体系从 Mock 换成真实登录（设备绑定、会话持久化）。
3. 需要真实识别时，把 `mock-asr.js` 替换为云端 ASR 适配器，积分扣费链路已就位。

---

## 八、注意

- 调试模式不会上传音频、不会联网识别；账号和积分只存本机
- 上传是**流式落盘**（不整包读进内存），单曲上限 90 分钟 / 300MB，同时最多 2 个识别任务
- 请求全部 `redirect: 'error'`；本地服务只绑 `127.0.0.1`，校验 Host、`Sec-Fetch-Site`、Origin 和本次进程的随机 Token
- `/api/*` 的 Token 通过 HttpOnly + SameSite=Strict Cookie 下发；服务重启后旧页面会收到 401 并自动刷新
- `data/`、`out/` 里的内容不要提交到代码仓库


## 歌词编辑器（v4）

识别后可直接：改文字、拆分/合并/删除句子、拖时间轴手柄微调起止、整体偏移与归零、撤销/重做、搜索。
详见 [EDITOR.md](./EDITOR.md)。

跑测试：
``bat
npm test
``n

## 现场大屏（v5）

识别后点「🖥 打开大屏」，把窗口拖到投影/副屏按 F 全屏：黑底大字、逐字扫色、上下句预览，与编辑页实时同步。
详见 [STAGE.md](./STAGE.md)。

## 展示字体（v6）

22 个夜店/DJ 风格字体已本地打包（7.66MB，可商用、离线可用），大屏控制条可分别选择中文/英文字体。
预览页：/fonts-preview · 详见 [FONTS.md](./FONTS.md)。

## 大屏样式系统（v7）

大屏按 S 或点「✦ 样式」：已唱/未唱色、描边、发光、字距、12 种入场 + 7 种退场动画、简繁切换，全部本地持久化。
详见 [STYLE.md](./STYLE.md)。

## 导出 MP4（v8）

识别完成后可直接导出带歌词烧录的 MP4（横屏/竖屏、纯色/图片/视频背景、样式自动沿用大屏）。
详见 [EXPORT.md](./EXPORT.md)。

## 工程与歌词文件（v9）

识别/编辑自动保存为工程（重启后仍可打开）；支持导入 LRC/SRT/ASS/VTT 歌词（不花识别费）；可导出 .lrc/.srt/.ass。
详见 [PROJECTS.md](./PROJECTS.md)。
