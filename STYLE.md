# 大屏样式系统（颜色 / 描边 / 发光 / 字距 / 动画 / 简繁）

对应差距分析里的 **#3**，让大屏能按不同场合调外观。

打开方式：大屏底部 **✦ 样式**，或按 **S**。

---

## 一、可调项

| 项 | 范围 | 说明 |
|---|---|---|
| **已唱色** | 任意颜色 | 已经唱过的字 |
| **未唱色** | 任意颜色 | 还没唱到的字 |
| **描边色 + 粗细** | 0–10px | 用 `-webkit-text-stroke`，霓虹勾边 |
| **发光滑 + 强度** | 0–50px | 两层 `text-shadow`，0 = 关闭 |
| **字距** | −0.05–0.35em | 负值更紧凑 |
| **入场动画** | 12 种 | 见下表 |
| **退场动画** | 7 种 | 旧句在叠加层播放，不影响排版 |
| **简繁** | 跟随原文 / 转繁體 / 转简体 | 逐字转换，中英混排安全 |
| 字号 / 字体 / 黑场 / 隐藏 | — | 沿用上一版 |

所有设置存 `localStorage`，重开保留；「恢复默认」只重置样式，不动字体。

---

## 二、动画清单

**入场（12）**

| id | 名称 | | id | 名称 |
|---|---|---|---|---|
| `none` | 直接出现 | | `slide-left` | 从右滑入 |
| `fade` | 柔和淡入 | | `slide-right` | 从左滑入 |
| `fade-up` | 上升入场 ⭐默认 | | `blur-in` | 虚化聚焦 |
| `fade-down` | 下降入场 | | `flip-in` | 翻入 |
| `zoom-in` | 放大入场 | | `neon-pop` | 霓虹跳亮 ⭐ |
| `zoom-out` | 收拢入场 | | `bounce-in` | 弹入 |

**退场（7）**：`none`、`fade-out`（默认）、`fade-up-out`、`fade-down-out`、`zoom-out-soft`、`blur-out`、`slide-out-up`

> 已加 `prefers-reduced-motion` 支持：系统开启「减少动态效果」时自动停用动画。

---

## 三、实现

### 纯逻辑独立成模块（可测）

`public/stage-style.js`（UMD，浏览器用 `window.StageStyle`，Node 可 `require`）：

```js
sanitizeColor(v, fallback)      // 只接受 #rgb / #rrggbb，其余回落
normalizeSettings(raw)          // 越界裁剪、非法回落默认
styleVars(settings)             // → { '--sung': ..., '--glow': ..., ... }
applyVars(el, settings)
makeConverter(map)              // 逐字映射，未知字符原样
createConverter(map)            // 带缓存版
ENTER / EXIT                    // 动画清单
```

界面只负责把控件值塞进 `normalizeSettings`，再 `applyVars` 写 CSS 变量，
渲染层只读变量，所以**任何非法输入都不会破坏样式**。

### CSS 变量

```css
.line.now {
  font-family: var(--font-latin), var(--font-cjk), "Microsoft YaHei", sans-serif;
  letter-spacing: var(--ls);
  text-shadow: var(--glow, none);
  -webkit-text-stroke: var(--stroke-w, 0px) var(--stroke-color, #000);
  paint-order: stroke fill;
}
.w {  /* 逐字扫色：已唱色 → 未唱色 */
  background-image: linear-gradient(90deg, var(--sung) var(--p), var(--unsung) var(--p));
  -webkit-background-clip: text; color: transparent;
}
```

### 退场动画怎么做

当前句在流式布局里，旧句要退场又不能挤动新句，所以用**叠加层**：

```
换句 → 把旧句文字克隆成 .fxLayer .ghost（绝对定位居中）
     → 挂 anim-<退场> 类播放
     → animationend 或 1.5s 兜底移除
新句照常走 .line.now + 入场动画
```

### 简繁词表

`public/data/s2t.json`（2771 条）与 `t2s.json`（3254 条），来自 `@lazy-cjk/zh-convert-table`，
合计 94KB，按需加载（选「跟随原文」时不下载）。

> 逐字映射，一词多义的情况（如「干」对应 幹/乾/干）取常用项。
> 歌词场景够用；要精确到语境需要分词，属后续增强。

---

## 四、验收

### 单元测试 `node test/style.test.js` — 17/17 通过

```
✓ 合法颜色通过（3 位与 6 位十六进制）
✓ 非法颜色回落到默认值（含 'red'、'#12'、'javascript:alert(1)'、null）
✓ 字号越界被裁剪到 2–12vw
✓ 描边/发光数值越界被裁剪
✓ 未知动画名回落到默认
✓ 简繁模式只接受 off/s2t/t2s
✓ 字体名注入被当作字符串处理（不会提前闭合 CSS 变量）
✓ styleVars 生成完整变量集
✓ 发光为 0 时输出 none
✓ 发光开启时生成两层光晕
✓ applyVars 写入元素 style
✓ 按映射表逐字转换，未知字符原样保留
✓ 空映射不报错
✓ 转换函数对 null/undefined 安全
✓ 带缓存的转换器结果一致
✓ 入场/退场动画 id 唯一且非空
✓ 默认动画在清单内
```

### 浏览器实测

| 项目 | 结果 |
|---|---|
| 样式脚本加载 / 面板选项 | ✅ 入场 12 项、退场 7 项 |
| 已唱色 → `#ffe066` | ✅ CSS 变量生效 |
| 未唱色 → `#42506b` | ✅ |
| 描边 3px + 粉色 | ✅ 计算样式 `webkit-text-stroke-width: 3px` |
| 发光 34px | ✅ 两层 `0 0 20px …, 0 0 34px …` |
| 字距 0.06em | ✅ |
| 入场动画切换 | ✅ 类名换成 `anim-neon-pop` / `anim-bounce-in` |
| 退场动画 | ✅ 叠加层生成 `.ghost.anim-blur-out` |
| 转繁體 | ✅ 三行同时转换：`我們跟隨節拍一起律動` / `夜色慢慢降臨這座城市` / `音樂不會停下來` |
| 逐字层同步转换 | ✅ 单字 span 也变繁體（我/們/跟/隨/節/拍） |
| 切回「跟随原文」 | ✅ 恢复简体 |
| 设置持久化 | ✅ 写入 localStorage，重开保留 |
| 清空后默认值 | ✅ `fade-up` / 白字 / 描边 0 |
| 控制台报错 | ✅ 0 |

---

## 五、还没做

- 背景图片 / 视频 / Logo 图层
- 词组级简繁（当前逐字，「干」这类多义字取常用项）
- 多套样式预设（如「霓虹」「极简」「黑金」一键切换）
- 样式随歌曲保存进工程（目前存浏览器）
