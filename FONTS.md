# 展示字体（夜店 / DJ 风格）— 已全部打包

全部为 **可商用授权**，**本地文件、离线可用**，共 22 个字体、7.66 MB。

- 预览页：`http://127.0.0.1:<端口>/fonts-preview`
- 字体文件：`public/fonts/*.woff2`
- 样式：`public/fonts/fonts.css`（自动生成）
- 清单：`public/fonts/fonts.json`（界面下拉用）
- 授权：`public/fonts/LICENSE-*.txt`

---

## 一、中文展示体（7 个，中文歌词用）

| 字体 | 风格 | 体积 | 授权 |
|---|---|---|---|
| **得意黑（斜）** Smiley Sans | 粗斜海报感 · 速度感 ⭐ | 1124 KB | OFL 1.1 |
| **站酷庆科黄油体** ZCOOL QingKe HuangYou | 粗圆 · 霓虹灯牌 | 1724 KB | OFL 1.1 |
| **站酷快乐体** ZCOOL KuaiLe | 活泼 · 派对 | 709 KB | OFL 1.1 |
| **思源黑体 Heavy** Noto Sans SC | 中性超粗 · 最稳 | 1097 KB | OFL 1.1 |
| **MiSans Heavy** | 干净现代 | 1088 KB | 小米免费商用 |
| **HarmonyOS Sans Black** | 硬朗 | 934 KB | 华为免费商用 |
| **阿里巴巴普惠体 Black** | 笔直有力 | 889 KB | 阿里免费商用 |

> MiSans / HarmonyOS / 普惠体 原文件是 6–50MB 的 ttf/otf，已按 **GB2312 常用字（7370 字）+ 拉丁/标点** 裁剪，
> 体积降到 0.9–1.1MB，覆盖日常歌词足够；生僻字会自动回落到系统字体。

## 二、拉丁展示体（15 个，英文/数字/歌名用）

| 字体 | 风格 | 体积 | 授权 |
|---|---|---|---|
| **Anton** | 超窄超粗 · 海报 ⭐ | 18 KB | OFL 1.1 |
| **Bebas Neue** | 高瘦大写 · flyer ⭐ | 13 KB | OFL 1.1 |
| **Orbitron Bold** | 几何科技 · 电音 ⭐ | 6 KB | OFL 1.1 |
| **Chakra Petch Bold** | 赛博机甲 | 10 KB | OFL 1.1 |
| **Michroma** | 超宽科技 | 17 KB | OFL 1.1 |
| **Audiowide** | 复古电子 | 14 KB | OFL 1.1 |
| **Monoton** | 霓虹灯管 | 16 KB | OFL 1.1 |
| **Bungee** | 街头潮流 | 14 KB | OFL 1.1 |
| **Rubik Glitch** | 故障艺术 | 71 KB | OFL 1.1 |
| **Saira Stencil One** | 模板喷漆 | 20 KB | OFL 1.1 |
| **Black Ops One** | 军用硬核 | 31 KB | OFL 1.1 |
| **Russo One** | 厚重方头 | 7 KB | OFL 1.1 |
| **Syncopate Bold** | 超宽间距 | 17 KB | OFL 1.1 |
| **Space Grotesk Bold** | 现代极简 | 13 KB | OFL 1.1 |
| **Press Start 2P** | 8-bit 像素 | 12 KB | OFL 1.1 |

## 三、系统字体（不占空间，直接调用）

微软雅黑 · 黑体 SimHei · 宋体 SimSun · 楷体 KaiTi · Impact · Arial Black

---

## 四、怎么用

### 大屏（已接入）

大屏底部控制条：

```
英文 [Orbitron ▾]  中文 [得意黑（斜）▾]  │ ⛶全屏 黑场 隐藏歌词 │ A− A+ │ 字体预览
```

- **中文与英文分别选**：CSS 里把拉丁体排在前面、中文体排后面，浏览器按字符自动挑字体
  → 同一句「我们一起 DROP THE BEAT」中英文各用各的字体
- 选择立即生效，写入 `localStorage`，重开保留
- 点「字体预览」打开全部字体样张页

### 预览页

`/fonts-preview` 按中文 / 拉丁分组，每个字体用同一句样例渲染：

```
夜色慢慢降临 32 DROP THE BASS
```

---

## 五、维护

新增字体：

1. 把 `.woff2` 放进 `public/fonts/`
2. 在 `tools/gen-font-css.js` 的 `META` 里补一条（family / label / lang / note）
3. 运行 `node tools/gen-font-css.js` 重新生成 `fonts.css` 与 `fonts.json`

裁剪大型中文 TTF/OTF（可选）：

```bat
python tools\subset_fonts.py
```
（脚本读取 `data/fontsrc/` 下的源文件，按 GB2312 常用字裁剪成 woff2）

---

## 六、授权说明

| 类型 | 字体 | 说明 |
|---|---|---|
| **OFL 1.1** | 得意黑、站酷两款、思源黑体、全部拉丁体 | 可自由使用/嵌入/再分发，需保留授权文件（已随附） |
| 免费商用（厂商条款） | MiSans、HarmonyOS Sans、阿里巴巴普惠体 | 允许在软件中使用；**不得单独售卖字体**。已附厂商 README/授权文本 |

> 字体只用于界面渲染，不改变授权归属；如需对外分发安装包，保留 `public/fonts/LICENSE-*.txt` 即可。
