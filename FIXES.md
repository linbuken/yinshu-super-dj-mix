# 修复记录

## v0.1.17 · 三阶段稳定性与体验优化（2026-12-31）

### 第一阶段：稳定性收口
- 预识别队列持久化到 `data/prep-queue.json`，重启后恢复排队项，识别中任务复位为排队。
- 新增 `src/serato-library.js` 只读 Serato `master.sqlite`；Serato/rekordbox 双向曲库定位，支持换盘符后按相对路径找回音频。
- 新增 `src/live-health.js` 与 `/api/live/health`，首页「现场健康」中心统一展示联动、权限、队列、缓存、识别耗时和告警。
- 无音频路径/预识别无文件提示改为明确可操作说明；README/FEATURES/GAP/FIXES 补充当前版本状态。

### 第二阶段：效率提升
- `src/cache.js` 增加命中/未命中统计、LRU 容量淘汰（默认 300 条 / 256MB，可配环境变量）与 `prune/clear`；新增 `/api/cache/stats`、`/api/cache/clear`。
- 新增 `src/recognition-metrics.js`，识别返回 `timing` 分段耗时（probe/hash/cache/prepare/asr/timeline/total）与 p50/p95 汇总。
- 曲库支持更多筛选参数、扩展批量编辑字段、重复检测与合并索引、动态智能歌单；新增曲库工具弹窗。
- 抽出 `serato-library`、`prep-queue-store`、`live-health`、`recognition-metrics`、`lyrics-review`、`request-governance` 等独立模块；大文件完整拆分仍待后续。

### 第三阶段：体验扩展
- Electron 注册全局热键（Alt+B、Alt+1-4、Alt+0、Alt+,/./、Alt+H）；新增 Web MIDI 监听与 Stream Deck HTTP 控制接口 `/api/control/action`（独立控制 Key）。
- 热键改为可配置：新增 `src/hotkeys.js`、`data/control-hotkeys.json`、`/api/control/hotkeys`；默认使用 **rekordbox 风格**预设（Z/N 锁 Deck A/B、C/M 锁 C/D、Q 自动选盘、W/E 歌词偏移、A 重置、B 黑场；单键仅窗口内生效，不抢占 rekordbox），可切换「音术默认 Alt 全局」或逐项录制自定义；Electron 通过 `yinshu:shortcuts:apply` 动态重注册全局热键。
- 新增低置信度歌词校对助手：`/api/lyrics/review`、`/api/lyrics/review/apply`，支持风险排序、改词/改起止时间并重建逐字时间轴。
- 点歌审核与互动队列治理：重复点歌、同一观众堆积、广告/联系方式、屏蔽词、曲库未收录、超出上限等标注；支持筛选、勾选批量接受/忽略、一键忽略高风险与本地治理配置。

### 测试
- 新增 `serato-library`、`prep-queue-store`、`live-health`、`recognition-metrics`、`lyrics-review`、`request-governance` 单元测试（详见 `test/`）。

---

## v3 · 修复 405 RequestMethodNotAllowed（2026-12-14）

### 现象

```
阿里云请求 HTTP 405 BadRequest.RequestMethodNotAllowed
The method is not allowed for the requested URL.
```

在「测试连通性 / 开始识别」第一步（取上传凭证）就失败了。

### 根因

**取 OSS 临时上传凭证的接口只接受 `GET`，我写成了 `POST`。**

对照原软件 `aliyun-asr.js` 的真实实现：

```js
// 原软件：request() 里 method 由是否有 body 决定
method: body ? 'POST' : 'GET'

// 取凭证时没有传 body → 走 GET
const policy = (await request('/uploads?action=getPolicy&model=' + ...)).data;
```

而我的实现是：

```js
call(base, `/uploads?action=getPolicy&model=${model}`, { method: 'POST', body: {} })
//                                                            ^^^^^^^^^^^^^^ 错
```

### 修复

| 位置 | 改动 |
|---|---|
| `getUploadPolicy()` | `POST` + `body:{}` → **`GET` 且不带 body** |
| `uploadToOss()` | 返回值改为 `{ ossPath, url, key }` |
| 提交任务 | 优先用 **`oss://<key>`** 内部路径（DashScope 官方推荐），失败再退回公网 URL |
| 上传 | 超时按文件大小放宽（最大 1 小时），并带上正确的 `Content-Type` |
| 错误提示 | 新增 `explain()`，把 401/403/404/405/429/欠费 翻译成可操作说明 |

### 验证

**1. 请求契约测试（离线，拦截 fetch 检查方法）**

```bat
node test/contract.test.js
```

```
  ✓ getPolicy 使用 GET（这是 405 的根因）
  ✓ 提交转写任务使用 POST
  ✓ 轮询任务状态使用 GET
  ✓ baseUrl：北京 / 新加坡
  ✓ baseUrl：业务空间用专属域名
  ✓ 405 错误被翻译成可读提示
  ✓ 401 错误提示重新创建 Key

结果：7 通过，0 失败
```

**2. 真实云端验证**

用格式合法但无效的 Key 请求阿里云：

| | 修复前 | 修复后 |
|---|---|---|
| 返回 | HTTP **405** 方法不允许 | HTTP **401** InvalidApiKey |

→ 说明请求已经打到**正确的接口和方法**，只是 Key 无效（符合预期）。

### 顺带发现的另一个隐患

原软件提交任务时传的是 **`oss://<upload_dir>/<key>`**，而不是 `https://...` 公网地址。
公网地址虽然有时也能用，但依赖 OSS 对象可公开读取；用 `oss://` 更稳。
现在已改为优先 `oss://`，失败自动回退公网 URL。

---

## v2 · 时间轴对齐

见 [TIMELINE.md](./TIMELINE.md)
