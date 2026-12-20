'use strict';
/**
 * 腾讯云语音识别 —— 录音文件识别（CreateRecTask / DescribeTaskStatus）
 *
 * 文档：
 *   录音文件识别请求   https://cloud.tencent.com/document/product/1093/37823
 *   录音文件识别结果查询 https://cloud.tencent.com/document/product/1093/37822
 *
 * 链路：CreateRecTask（SourceType=1，base64 音频，≤5MB；超过 5MB 时由适配器先上传公网 URL，改传 SourceType=0 + Url）
 *        → 拿 Data.TaskId → 轮询 DescribeTaskStatus（Status 0 等待 / 1 执行 / 2 成功 / 3 失败）
 *        → ResultDetail[] 映射为统一的 { lines:[{start,end,text,words:[{text,start,end}]}], duration }
 *
 * 鉴权：TC3-HMAC-SHA256（Cloud API 3.0 签名 v3，见 /document/api/1093/35640）
 *   规范请求串：POST\n/\n\ncontent-type:application/json; charset=utf-8\nhost:<host>\n\n
 *               content-type;host\n<sha256(body)>
 *   签名（HMAC 链）： secretKey → dateKey → serviceKey → signingKey → signature
 *   Authorization: TC3-HMAC-SHA256 Credential=<SecretId>/<date>/asr/tc3_request,
 *                  SignedHeaders=content-type;host, Signature=<hex>
 */
const crypto = require('node:crypto');
const fs = require('node:fs');

const HOST = 'asr.tencentcloudapi.com';
const SERVICE = 'asr';
const VERSION = '2019-06-14';

const sleep = ms => new Promise(r => setTimeout(r, ms));

class TencentAsrError extends Error {
  constructor(message, code = 'TENCENT_ASR_ERROR', status = null) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** 常见错误码 → 人话 */
function explain(code, msg) {
  const c = String(code || '') + ' ' + String(msg || '');
  if (/AuthFailure|InvalidAuthorization|SecretId/i.test(c)) return 'SecretId/SecretKey 不对或已禁用，请到腾讯云「访问管理 → API 密钥管理」核对。';
  if (/UserNotRegistered/i.test(c)) return '还没开通腾讯云语音识别服务，请到控制台开通。';
  if (/UserHasNoAmount|UserHasNoFreeAmount|欠费|资源包/i.test(c)) return '资源包用完或账户欠费，请购买资源包或开通后付费。';
  if (/RequestLimitExceeded/i.test(c)) return '请求太频繁（限流），稍等几秒再试。';
  if (/InvalidParameter|MissingParameter/i.test(c)) return '参数不对（EngineModelType / ChannelNum / SourceType 等）。';
  if (/ErrorDownFile/i.test(c)) return '腾讯云下载音频失败：URL 必须公网可访问。';
  if (/ErrorRecognize/i.test(c)) return '腾讯云识别失败（可能是音频格式/时长不支持）。';
  return '';
}

function hmac(key, msg) { return crypto.createHmac('sha256', key).update(msg).digest(); }
function sha256hex(s) { return crypto.createHash('sha256').update(s).digest('hex'); }

/** TC3-HMAC-SHA256 签名，返回 Authorization 头字符串 */
function signV3({ secretId, secretKey, action, payload, timestamp }) {
  const date = new Date(timestamp * 1000).toISOString().slice(0, 10);
  const contentType = 'application/json; charset=utf-8';
  // 规范请求串
  const canonicalHeaders = 'content-type:' + contentType + '\n' + 'host:' + HOST + '\n';
  const signedHeaders = 'content-type;host';
  const hashedPayload = sha256hex(payload);
  const canonicalRequest = [
    'POST', '/', '',
    canonicalHeaders,
    signedHeaders,
    hashedPayload
  ].join('\n');
  const credentialScope = date + '/' + SERVICE + '/tc3_request';
  const stringToSign = ['TC3-HMAC-SHA256', String(timestamp), credentialScope, sha256hex(canonicalRequest)].join('\n');
  const dateKey = hmac('TC3' + secretKey, date);
  const serviceKey = hmac(dateKey, SERVICE);
  const signingKey = hmac(serviceKey, 'tc3_request');
  const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');
  return 'TC3-HMAC-SHA256 Credential=' + secretId + '/' + credentialScope + ', SignedHeaders=' + signedHeaders + ', Signature=' + signature;
}

/**
 * 调腾讯云云 API：返回 Response 对象（已去掉外层 Response）。
 */
async function call(action, bodyObj, cfg, timeoutMs = 30000) {
  const secretId = String(cfg.secretId || '').trim();
  const secretKey = String(cfg.secretKey || '').trim();
  if (!secretId || !secretKey) throw new TencentAsrError('尚未配置腾讯云 SecretId / SecretKey', 'NO_KEY');
  const payload = JSON.stringify(bodyObj || {});
  const timestamp = Math.floor(Date.now() / 1000);
  const authorization = signV3({ secretId, secretKey, action, payload, timestamp });

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch('https://' + HOST, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Host': HOST,
        'X-TC-Action': action,
        'X-TC-Version': VERSION,
        'X-TC-Timestamp': String(timestamp),
        'X-TC-Region': cfg.region || 'ap-guangzhou',
        'Authorization': authorization
      },
      body: payload
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 500) }; }
    const r = data && data.Response;
    if (!r) throw new TencentAsrError('腾讯云返回异常：' + text.slice(0, 300), 'BAD_RESPONSE', res.status);
    if (r.Error) {
      const code = String(r.Error.Code || 'TENCENT_ASR_ERROR');
      const msg = String(r.Error.Message || '');
      const hint = explain(code, msg);
      const err = new TencentAsrError(
        `腾讯云 ASR 失败 ${code}${msg ? ' ' + msg : ''}${hint ? '\n  → ' + hint : ''}`, code, res.status);
      err.errorCode = code;
      throw err;
    }
    return r;
  } catch (e) {
    if (e.name === 'AbortError') throw new TencentAsrError('请求超时：' + action, 'TIMEOUT');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

const DIRECT_LIMIT = 5 * 1024 * 1024;

/** 创建录音文件识别任务 → TaskId
 *  source 支持：本地文件路径（SourceType=1，≤5MB）或 { url }（SourceType=0，公网 URL，无 5MB 限制）
 */
async function createTask(source, cfg) {
  const body = {
    EngineModelType: cfg.engine || '16k_zh_en_2.0',
    ChannelNum: 1,
    ResTextFormat: Number(cfg.resTextFormat) || 3
  };
  if (typeof source === 'string') {
    const buf = await fs.promises.readFile(source);
    if (buf.length > DIRECT_LIMIT) {
      throw new TencentAsrError(
        '音频超过 5MB（SourceType=1 直传上限），需要先上传为公网 URL 再按 SourceType=0 提交', 'FILE_TOO_LARGE');
    }
    body.SourceType = 1;
    body.Data = buf.toString('base64');
    body.DataLen = buf.length;
  } else {
    const url = String((source && source.url) || '').trim();
    if (!/^https?:\/\//i.test(url)) throw new TencentAsrError('公网音频 URL 无效（需 http/https）', 'BAD_URL');
    body.SourceType = 0;
    body.Url = url;
  }
  if (cfg.extra && typeof cfg.extra === 'string' && cfg.extra.trim()) body.Extra = cfg.extra.trim();
  if (cfg.hotwordList) body.HotwordList = String(cfg.hotwordList);
  if (cfg.filterPunc != null) body.FilterPunc = Number(cfg.filterPunc) || 0;
  if (cfg.filterModal != null) body.FilterModal = Number(cfg.filterModal) || 0;
  if (cfg.sentenceMaxLength) body.SentenceMaxLength = Number(cfg.sentenceMaxLength) || 0;

  const r = await call('CreateRecTask', body, cfg);
  const taskId = r.Data && r.Data.TaskId;
  if (!taskId && taskId !== 0) throw new TencentAsrError('腾讯云未返回 TaskId', 'NO_TASK_ID');
  return { taskId: String(taskId), requestId: r.RequestId || '' };
}

/** 轮询 DescribeTaskStatus 直到 Status 2（成功）/ 3（失败） */
async function waitTask(taskId, cfg, { pollMs = 0, maxWaitMs = 30 * 60 * 1000, onProgress } = {}) {
  const started = Date.now();
  // 自适应轮询：短音频通常 2~5 秒就绪，先快后慢，避免固定 3 秒造成额外等待
  //   pollMs > 0 时按固定间隔（保留外部控制能力）
  const FAST = [300, 500, 700, 900, 1200, 1500];
  let i = 0;
  for (;;) {
    const wait = pollMs > 0 ? pollMs : (i < FAST.length ? FAST[i] : 2000);
    await sleep(wait);
    i++;
    if (Date.now() - started > maxWaitMs) throw new TencentAsrError('识别超时（任务可能仍在云端继续）', 'POLL_TIMEOUT');
    const r = await call('DescribeTaskStatus', { TaskId: Number(taskId) }, cfg);
    const d = r.Data || {};
    const st = Number(d.Status);
    if (onProgress) onProgress({ stage: st === 0 ? 'waiting' : st === 1 ? 'doing' : st === 2 ? 'done' : 'failed', taskId });
    if (st === 2) return d;
    if (st === 3) {
      const hint = explain(d.ErrorMsg || '', '');
      throw new TencentAsrError(`腾讯云识别失败：${d.ErrorMsg || '未知'}${hint ? '\n  → ' + hint : ''}`, 'TASK_FAILED');
    }
  }
}

/**
 * 把 DescribeTaskStatus 的 Data 映射为统一的 lines / duration。
 * ResultDetail[]：{ FinalSentence, StartMs, EndMs, Words:[{Word, OffsetStartMs, OffsetEndMs}] }
 *
 * ⚠ 实测：Words[].OffsetStartMs / OffsetEndMs 是**相对该句 StartMs 的偏移**（不是绝对时间）。
 *   句子时间：StartMs + OffsetStartMs。第 0 句偶尔 OffsetStartMs 超过句长（如 28700）——
 *   那是句子里最后才出声的词，下面会 clamp 回句内。
 */
function parseResult(d) {
  const lines = [];
  let maxEnd = 0;
  const detail = Array.isArray(d.ResultDetail) ? d.ResultDetail : [];
  for (const s of detail) {
    const text = String(s.FinalSentence || '').trim();
    const startMs = Number(s.StartMs);
    const endMs = Number(s.EndMs);
    if (!text) continue;
    if (Number.isFinite(endMs)) maxEnd = Math.max(maxEnd, endMs);
    const base = Number.isFinite(startMs) ? startMs : 0;
    const span = Number.isFinite(endMs) ? Math.max(0, endMs - base) : 0;
    const words = (Array.isArray(s.Words) ? s.Words : [])
      .filter(w => w && w.Word)
      .map(w => {
        let os = Number(w.OffsetStartMs);
        let oe = Number(w.OffsetEndMs);
        if (!Number.isFinite(os)) os = 0;
        if (!Number.isFinite(oe)) oe = os;
        // 少数情况下 Offset 超过句子时长 → 夹回句内（避免越界）
        if (span > 0 && os > span) os = span;
        if (span > 0 && oe > span) oe = span;
        return {
          text: String(w.Word),
          start: (base + os) / 1000,
          end: (base + oe) / 1000
        };
      })
      .filter(w => Number.isFinite(w.start) && Number.isFinite(w.end));
    lines.push({
      start: (Number.isFinite(startMs) ? startMs : maxEnd) / 1000,
      end: (Number.isFinite(endMs) ? endMs : startMs + 800) / 1000,
      text,
      words
    });
  }
  // 偶见腾讯把某句的 StartMs 报得很早（如 1940）而该句第一个词其实在 30.64s 才出声。
  // 这时把句子的 start 收到第一个词的起点，避免「一句跨 30 秒、歌词提前 28 秒出现」。
  for (const l of lines) {
    const w0 = (l.words || [])[0];
    if (w0 && w0.start - l.start > 2) l.start = w0.start;
  }
  const duration = Number(d.AudioDuration) || (maxEnd ? maxEnd / 1000 : null);
  return { lines, duration };
}

/**
 * 对外主函数：本地文件 / 公网 URL → { lines, duration, model, taskId, sha256 }
 * cfg = { secretId, secretKey, region, engine, resTextFormat, extra, ... }
 */
async function recognize(source, cfg, opts = {}) {
  const { onProgress, pollMs = 0, maxWaitMs } = opts;
  const started = Date.now();
  onProgress && onProgress({ stage: 'submitting' });
  const { taskId } = await createTask(source, cfg);
  onProgress && onProgress({ stage: 'submitted', taskId });
  const data = await waitTask(taskId, cfg, { pollMs, maxWaitMs, onProgress });
  onProgress && onProgress({ stage: 'parsing' });
  const parsed = parseResult(data);
  return {
    model: cfg.engine || '16k_zh_en_2.0',
    taskId,
    sha256: null,
    ...parsed
  };
}

/** 公网 URL 识别（SourceType=0，不受 5MB 直传上限限制） */
async function recognizeUrl(url, cfg, opts = {}) {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) throw new TencentAsrError('公网音频 URL 无效（需 http/https）', 'BAD_URL');
  if (/^https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(u)) {
    throw new TencentAsrError('这是本机/内网地址，腾讯云服务器访问不到，需使用公网可下载 URL', 'LOCAL_URL');
  }
  return recognize({ url: u }, cfg, opts);
}

module.exports = { recognize, recognizeUrl, createTask, waitTask, parseResult, call, signV3, explain, TencentAsrError, DIRECT_LIMIT, HOST, VERSION };
