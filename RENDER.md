# 渲染统一（Canvas）

## 为什么

之前有两条渲染链：

- 大屏：DOM + CSS（`stage.js` / `stage.css`）
- 导出：ASS + libass（`src/export.js`）

同一份样式在两边表现不同，而且实测发现一个更严重的问题：**libass 根本不认 `public/fonts` 里的 woff2**。
用 `Smiley Sans`、`ZCOOL KuaiLe`、`Monoton` 三种完全不同的字体生成 ASS 并渲染，PNG 的 SHA-256 完全一样——导出实际一直在用系统回退字体。

所以导出必须改成"自己画"，而不是继续在 ASS 上补。

## 现在有什么

### `public/render-core.js`

纯 Canvas 2D 渲染器，浏览器与 Node 共用：

```js
RenderCore.renderFrame(ctx, {
  timeline,          // buildTimeline 的输出
  style,             // StageStyle 的那套设置
  width, height,
  background: { type: 'color', color: '#101820' } // 或 {type:'none'} 由调用方先画背景
}, tMs);
```

- 字号：`fontSizeVw / 100 × (16/9) × min(width, height)`，1080P 横竖屏一致
- 字体：按字符切 CJK / Latin，分别用 `fontCjk` / `fontLatin`
- 扫色：token 级进度，token 多字时按字均分
- 描边、发光、字距、简繁（外部传 `convert`）
- 换行：CJK 逐字、拉丁按词，最多不超 92% 宽
- 入场/退场：12 种入场 + 7 种退场的 Canvas 版本
- 主句固定垂直居中，上下句相对排，主句不会因邻句长短跳动

### Node 侧字体

`src/render-fonts.js` 用 `@napi-rs/canvas` 的 `GlobalFonts.registerFromPath` 注册 `public/fonts` 里的 22 个字体（woff2 直接支持，实测全部成功）。

浏览器侧有一个坑：**`ctx.font` 不会触发 `@font-face` 加载**。页面必须显式 `document.fonts.load('100px "Smiley Sans"')`（以及 Anton），加载完成后再 `RenderCore.clearMeasureCache()` 并重绘；否则 Canvas 会一直用系统回退字体，预览比导出宽约 25%。大屏已按这个流程处理。

### 对比工具

```bash
npm run parity -- 1000
```

输出：

- `out/parity/canvas.png`：Canvas 渲染帧
- `out/parity/ass.png`：当前 ASS 导出帧
- `out/parity/side-by-side.png`：并排对比

## 现状

- 文字宽度：ASS 504px vs Canvas 491px（含发光边缘），字号一致。
- 垂直位置差约 17px，属于 libass 与 Skia 的字体度量差异；后续以 Canvas 为唯一基准，不再追 ASS。
- **结论：ASS 这条路无法做到字体正确，直接换 Canvas 导出。**

### 大屏已切到 Canvas

`stage.html` 现在只有一块 `stageCanvas`，`stage.js` 每帧调用 `RenderCore.renderFrame`：

- 时间轴、样式、简繁、字号、动画全部走同一份渲染代码
- 高 DPI 自适应（devicePixelRatio，最多 2×）
- 暂停时只在设置/时间变化时重绘，不空转
- 保留原来的样式面板、全屏/黑场/隐藏、快捷键

截图回归入口（无头 Edge 也能出图）：

```
/stage?demo=1&t=1000&clean=1
```

`clean=1` 会隐藏状态、控制条和样式面板，只留画面。

## 下一步

1. 4K 视频背景解码与 Canvas 渲染并行（可考虑 Worker / 双缓冲）。
2. 导出历史自动清理（保留最近 N 条并删除旧文件）。

> 硬件编码已完成：`src/encoders.js` 会真实编码 1 帧验证 NVENC / QSV / AMF / VideoToolbox，可用则优先，失败自动回退 libx264。

## 预览 = 导出（自动回归）

```bash
npm run parity:stage
```

流程：

1. 起一个临时本地服务（独立数据目录）
2. 无头 Edge 通过 CDP 强制视口 1920×1080 / DPR=1，打开 `/stage?demo=1&t=1000&clean=1` 并截图
3. Node 用 `RenderCore` + `@napi-rs/canvas` 渲染同一时间点
4. 逐像素比较，输出 `out/parity-stage/{stage,node,diff}.png`

> 不要用 `msedge --screenshot --window-size`：Windows 显示缩放 125% 时，CSS 视口只有 1536×864，截图会被放大，文字比导出大 25%，回归必挂。必须走 CDP。

当前结果（1920×1080，t=1.0s）：

```
明显差异像素： 1248 (0.060%)
平均差： 0.067
包围盒偏差： L0 R0 T0 B0
PASS：预览与导出同帧
```

阈值：差异像素 < 3%、平均差 < 3、包围盒偏差 ≤ 6px。

> demo 模式会强制一套固定样式（字体、字号、字距、发光），避免本机 localStorage 影响回归结果。