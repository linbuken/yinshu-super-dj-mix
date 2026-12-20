# 修复记录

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
