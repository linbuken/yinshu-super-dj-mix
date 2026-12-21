# 音术 Super DJ Mix · 本地工作台

一个**本地运行的歌词识别 / 排轴 / 大屏 / 导出工具**，界面复刻「泛娱词动」的首页与制作台。
当前为**调试版**：不需要阿里云 Key，账号、积分、识别结果全部本地 Mock，打开即用。

---

## 一、怎么跑

```bat
cd D:\tools\lyriclab
npm run fetch-ffmpeg   :: 首次：下载 ffmpeg/ffprobe 到 bin/（约 120MB 下载 / 220MB 落盘）
node src/doctor.js     :: 自检：确认 ffmpeg 来自 bin/、libx264 可用
node src/server.js     :: 或用 npm start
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

启动后浏览器打开终端里显示的地址，例如：

```
http://127.0.0.1:5313
```

> 每次启动端口是随机的（只绑 `127.0.0.1`）。想固定端口，在 `data/config.json`
> 里把 `app.port` 改成 8080 之类即可。

---

## 二、调试账号与积分

不再需要填 API Key。启动后自动登录一个本地调试账号：

```
夜场小王子 · ID FY20260086 · PRO 年卡
初始积分 1280 · 1 积分 = 1 分钟
```

- 右上角显示头像 / 昵称 / 积分；点开可看账号详情、积分流水、模拟充值。
- 识别成功按歌曲时长扣积分（向上取整到分钟）；**缓存命中、识别失败不扣**。
- 积分不足会返回 402，前端自动打开充值弹层。
- 账号数据保存在 `data/mock-account.json`，可随时「重置调试账号」恢复 1280 分。
- 充值有 500 / 1200 / 3000 三档，纯本地模拟，不产生真实支付。

> 识别结果由 `src/mock-asr.js` 本地生成，不联网、不上传音频、不调用任何云端 ASR。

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
D:\tools\lyriclab\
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

## 五、识别链路（Mock）

```
选文件
  ↓ ffprobe 探测时长/编码
  ↓ 计算积分：ceil(时长秒 / 60)，余额不足直接 402
  ↓ sha256(原始文件) → 命中 data/recognition-cache/ 则免费返回
  ↓ src/mock-asr.js 生成同结构时间轴 { start, end, text, words[] }
  ↓ 扣积分 + 写 mock-account.json 流水
  ↓ 返回前端 + 落盘 out/result-*.json + 写入识别缓存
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
