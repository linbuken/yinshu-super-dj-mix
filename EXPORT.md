# 导出 MP4 歌词视频

## 一、怎么用

识别完成后，页面下方 **③ 导出 MP4 歌词视频**：

```
分辨率 [1920×1080 横屏 ▾]   画质 [标准 ▾]   字幕位置 [画面居中 ▾]
背景   [纯色 ▾]  [颜色块]  [选择文件]
样式取自大屏设置：Smiley Sans（中文）+ Anton（英文）· 5.2vw · 已唱/未唱/描边/发光
[开始导出]  [⬇ 下载 MP4]
▓▓▓▓▓▓▓▓▓▓░░░░  渲染 2140 / 7200 帧（30%）· 1920×1080
```

- 样式与大屏共用同一份 localStorage 设置
- 背景：纯色 / 图片 / 视频（视频自动循环、缩放裁切）
- 导出后点 **⬇ 下载 MP4**

---

## 二、实现方式（Canvas 帧管线）

```
timeline + style
   ↓ RenderCore.renderFrame(ctx, scene, t)      ← 与大屏完全同一份代码
背景（纯色填色 / 图片 drawImage / 视频 ffmpeg 解码成 RGBA）
   ↓ canvas.data() → RGBA Buffer（比 getImageData 少一次整帧拷贝）
   ↓ 写入 ffmpeg stdin（-f rawvideo -pix_fmt rgba）
原曲音频 ────────────────────────────────┤
                                          ↓
              源为 AAC：-c:a copy；其他：AAC 192k
                     libx264 / NVENC + MP4（+faststart）
```

为什么不再用 ASS：

- 实测 libass 不认 `public/fonts` 的 woff2。用 `Smiley Sans`、`ZCOOL KuaiLe`、`Monoton` 三种字体生成 ASS，渲染出的 PNG 哈希完全一致——导出一直在用系统回退字体。
- 大屏有 12 种入场、7 种退场，ASS 里一个都没有。
- 两套渲染无法做到"预览=导出"。

现在大屏和导出都调用 `public/render-core.js`，字体、字号、扫色、描边、发光、动画完全同源。

---

## 三、背景处理

| 类型 | 做法 |
|---|---|
| 纯色 | 每帧 `fillRect` |
| 图片 | 启动时 `loadImage` + 等比裁切预渲染成一张画布，每帧 `drawImage` |
| 视频 | `ffmpeg -stream_loop -1 -vf scale/crop,fps -f rawvideo -pix_fmt rgba`，按帧读入后 `putImageData` |

视频背景读取有 3 帧缓冲，渲染慢时自动 `pause` 管道，不会把整段视频读进内存。

---

## 四、参数

| 参数 | 取值 | 说明 |
|---|---|---|
| 分辨率 | 1920×1080 / 1280×720 / 1080×1920 / 720×1280 | 宽高自动取偶数 |
| fps | 10–60（默认 30） | |
| crf | 14–35（默认 20） | 界面「画质」：18 高 / 20 标准 / 24 小体积 / 28 极小；硬件编码自动映射为 cq / global_quality |
| preset | ultrafast…medium（默认 veryfast） | 仅 libx264 |
| 编码器 | auto / cpu / hardware | auto 优先硬件；不可用自动回退 |
| 背景 | color / image / video | |
| 音频 | AAC 源直接 copy | ADTS 自动加 `aac_adtstoasc`；其他源转 AAC 192k |

编码器会**真的编码 1 帧**来验证（`-encoders` 列表里有不等于能用）。
优先级：`h264_nvenc → h264_qsv → h264_amf → h264_videotoolbox → libx264`。
选中硬件后会在目标分辨率再验证一次，失败自动换下一个。

导出前会检查磁盘空间：1080P 按 20Mbps、4K 按 60Mbps 粗估，留 1.4 倍与 200MB 余量。

### 取像素性能

`canvas.data()` 直接返回 RGBA `Buffer`，省掉 `getImageData` 的整帧复制。实测（`npm run bench:render`）：

| 分辨率 | 旧：render + getImageData | 新：render + canvas.data |
|---|---|---|
| 1920×1080 | 8.0 ms/帧 | **3.8 ms/帧** |
| 3840×2160 | 23.5 ms/帧 | **12.0 ms/帧** |

4K 30fps 的取像素预算从 23.5ms 降到 12ms，帧循环不再被 `getImageData` 卡住。

### 任务持久化

`data/exports/jobs.json` 保存最近任务元信息（状态、进度、尺寸、编码器、音频是否直拷、产物大小），最多 800ms 落一次盘：

- 服务重启后 `/api/exports` 仍能列出历史任务，完成的任务可直接重新下载。
- 重启时仍是 `running` 的任务会标记为 `interrupted`，并删除不完整的 MP4。
- 导出页新增「导出记录」，完成项带下载链接。

接口：

```
POST /api/export            { audioId, style, opts } → { jobId }
GET  /api/export/:id        → { status, progress, stage, frames, size, ... }
POST /api/export/:id/cancel → 取消并删除半成品
GET  /api/export/:id/file   → 下载（支持 Range）
POST /api/export/bg         → 上传背景素材（流式 multipart）
GET  /api/exports           → 任务列表
```

---

## 五、验收

- `test/export.test.js`：27 项 ASS 生成单测仍保留（用于对比工具与回归）。
- `test/encoders.test.js`：9 项编码器参数、探测与回退测试。
- `test/export-canvas.test.js`：4 项集成测试
  - 320×180、1 秒 MP3 → 产出 h264 + aac，时长误差 < 0.2s
  - AAC / ADTS AAC 源 → `audioCopy=true`，音频流仍为 aac
  - 取消任务 → 状态 `cancelled`，半成品被删除
- `test/export-jobs.test.js`：3 项持久化测试
  - 完成后写入 `jobs.json`，含状态/标题/尺寸
  - 新进程能读到已完成任务
  - 重启时 `running` 任务标记 `interrupted`，半成品被删除
- 实测数据：
  - 960×540、3 秒、90 帧：纯色 0.95s，视频背景 1.76s（libx264）
  - 1080×1920、3 秒：NVENC 3.3s（含首次探测），横屏 1.6s
  - 本机探测结果：`h264_nvenc` 可用；`h264_qsv` 在列表里但实际无法创建 MFX session，自动回退

---

## 六、限制与后续

- 4K 逐帧 `getImageData` + 编码仍吃 CPU/内存；NVENC 能明显降低编码占用，但 Canvas 渲染本身仍是 CPU。
- 视频背景按目标 fps 解码，长视频会持续占一路解码器。
- 还没有"预览截图 vs 导出帧"的自动像素回归 —— 已由 `npm run parity:stage` 覆盖。