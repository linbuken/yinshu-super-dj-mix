'use strict';
/**
 * 阿里云百炼 DashScope —— 语音识别（filetrans 异步任务）
 *
 * 链路：getPolicy(取临时上传凭证) → OSS 上传 → 提交转写 → 轮询 → 解析句子/逐词
 *
 * 参考原软件 aliyun-asr.js 的调用要点（重写，非拷贝）：
 *  - Authorization: Bearer <apiKey>
 *  - 异步任务需 X-DashScope-Async: enable
 *  - paraformer-v2 用 file_urls 数组 + timestamp_alignment_enabled
 *  - qwen3 用 file_url + enable_words（逐词）
 *  - 所有请求 redirect:'error'
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const REGION_BASE = {
  'cn-beijing': 'https://dashscope.aliyuncs.com/api/v1',
  'ap-southeast-1': 'https://dashscope-intl.aliyuncs.com/api/v1'
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

class AsrError extends Error {
  constructor(message, code = 'ASR_ERROR', status = null) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function baseUrl(cfg) {
  if (cfg.workspace) {
    // 业务空间：走专属域名
    const region = cfg.region === 'ap-southeast-1' ? 'ap-southeast-1' : 'cn-beijing';
    return `https://${cfg.workspace}.${region}.maas.aliyuncs.com/api/v1`;
  }
  return REGION_BASE[cfg.region] || REGION_BASE['cn-beijing'];
}

async function call(base, endpoint, { apiKey, method = 'POST', body = null, headers = {}, timeout = 60000 }) {
  const url = base + endpoint;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      method,
      redirect: 'error',
      signal: ctrl.signal,
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        ...headers
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 500) }; }
    if (!res.ok || data.code) {
      const rawCode = String(data.code || 'HTTP_' + res.status);
      const rawMsg = String(data.message || '').trim();
      // 把常见错误翻译成人能看懂的
      const hint = explain(rawCode, res.status, rawMsg);
      const err = new AsrError(
        `阿里云请求失败 HTTP ${res.status} ${rawCode}${rawMsg ? ' ' + rawMsg : ''}${hint ? '\n  → ' + hint : ''}`,
        rawCode, res.status);
      err.rejected = res.status >= 400 && res.status < 500;
      throw err;
    }
    return data;
  } catch (e) {
    if (e.name === 'AbortError') throw new AsrError('请求超时：' + endpoint, 'TIMEOUT');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** 常见错误 → 可操作提示 */
function explain(code, status, msg) {
  const c = code + ' ' + msg;
  if (/RequestMethodNotAllowed|405/i.test(c)) {
    return '请求方法不对。请确认使用的是最新版 LyricLab（取上传凭证应为 GET）。';
  }
  if (/InvalidApiKey|Unauthorized|401/i.test(c)) {
    return 'API Key 无效或已失效，请到百炼控制台重新创建后填入。';
  }
  if (/AccessDenied|Forbidden|403/i.test(c)) {
    return '该 Key 没有调用此模型的权限，请在百炼控制台为该 Key 开通对应模型。';
  }
  if (/Model|not.*found|404/i.test(c)) {
    return '模型名或地域不对。北京用 cn-beijing，新加坡用 ap-southeast-1，模型名区分大小写。';
  }
  if (/Quota|Arrearage|balance|余额|欠费/i.test(c)) {
    return '账户余额不足或额度用尽，请充值后重试。';
  }
  if (/Throttling|RateLimit|429/i.test(c)) {
    return '请求太频繁（限流），稍等几秒再试。';
  }
  if (/SUCCESS_WITH_NO_VALID_FRAGMENT|NO_VALID_FRAGMENT/i.test(c)) {
    return '没有识别到人声：这段音频可能是纯音乐/静音，或音量过低。';
  }
  return '';
}

/** 1) 取 OSS 临时上传凭证（注意：这是 GET，不是 POST） */
async function getUploadPolicy(base, apiKey, model) {
  const r = await call(base, `/uploads?action=getPolicy&model=${encodeURIComponent(model)}`, {
    apiKey, method: 'GET'
  });
  const d = r.data || r;
  if (!d || !d.upload_dir || !d.upload_host) {
    throw new AsrError('阿里云未返回有效上传凭证', 'NO_POLICY');
  }
  return d;
}

/** 2) 上传到 OSS（表单直传），返回 oss:// 路径供提交任务使用 */
async function uploadToOss(policy, filePath, keyName, onProgress) {
  const buf = await fs.promises.readFile(filePath);
  const key = `${policy.upload_dir}/${keyName}`;
  const host = /^https?:\/\//.test(policy.upload_host) ? policy.upload_host : 'https://' + policy.upload_host;
  const form = new FormData();
  const fields = {
    OSSAccessKeyId: policy.oss_access_key_id,
    Signature: policy.signature,
    policy: policy.policy,
    'x-oss-object-acl': policy.x_oss_object_acl,
    'x-oss-forbid-overwrite': policy.x_oss_forbid_overwrite,
    key,
    success_action_status: '200'
  };
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null) form.append(k, String(v));
  }
  const mime = /\.mp3$/i.test(filePath) ? 'audio/mpeg'
             : /\.flac$/i.test(filePath) ? 'audio/flac'
             : /\.wav$/i.test(filePath) ? 'audio/wav'
             : 'application/octet-stream';
  form.append('file', new Blob([buf], { type: mime }), path.basename(filePath));

  // 上传超时按文件大小放宽（大文件别卡死在 60 秒）
  const uploadTimeout = Math.min(3600000, Math.max(300000, Math.ceil(buf.length / 5000) * 1000));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), uploadTimeout);
  let res;
  try {
    res = await fetch(host, { method: 'POST', body: form, redirect: 'error', signal: ctrl.signal });
  } catch (e) {
    if (e.name === 'AbortError') throw new AsrError('OSS 上传超时', 'OSS_UPLOAD_TIMEOUT');
    throw new AsrError('OSS 上传失败：' + e.message, 'OSS_UPLOAD_FAILED');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new AsrError(`OSS 上传失败 HTTP ${res.status} ${t.slice(0, 300)}`, 'OSS_UPLOAD_FAILED', res.status);
  }
  onProgress && onProgress('已上传到阿里云 OSS');
  // DashScope 临时文件使用 oss://<upload_dir>/<文件名>，提交时需带 OssResourceResolve 头
  return {
    ossPath: `oss://${key}`,
    url: host.replace(/\/+$/, '') + '/' + key,
    key
  };
}

function buildBody(model, fileRef, language) {
  const parameters = { channel_id: [0] };
  let input;
  if (model === 'paraformer-v2') {
    input = { file_urls: [fileRef] };
    Object.assign(parameters, {
      timestamp_alignment_enabled: true,
      disfluency_removal_enabled: false
    });
  } else if (model === 'qwen-audio-3.0-asr-flash-filetrans') {
    input = { file_urls: [fileRef] };
    if (language === 'zh' || language === 'en') parameters.language_hints = [language];
  } else {
    // qwen3-asr-flash-filetrans
    input = { file_url: fileRef };
    Object.assign(parameters, { enable_itn: false, enable_words: true });
    if (language === 'zh' || language === 'en') parameters.language_hints = [language];
  }
  return { model, input, parameters };
}

/** 3) 提交 + 4) 轮询 */
async function submitAndWait(base, apiKey, body, { onProgress, pollMs = 2500, maxWaitMs = 30 * 60 * 1000 } = {}) {
  const sub = await call(base, '/services/audio/asr/transcription', {
    apiKey, body, headers: {
      'X-DashScope-Async': 'enable',
      // 私有 OSS 临时上传对象需要该头，DashScope 才会去解析 oss:// 资源
      'X-DashScope-OssResourceResolve': 'enable'
    }
  });
  const taskId = sub.output && sub.output.task_id;
  if (!taskId) throw new AsrError('未返回 task_id', 'NO_TASK_ID');
  onProgress && onProgress({ stage: 'submitted', taskId });

  const started = Date.now();
  for (;;) {
    await sleep(pollMs);
    if (Date.now() - started > maxWaitMs) {
      throw new AsrError('识别超时（任务可能仍在云端继续）', 'POLL_TIMEOUT');
    }
    const r = await call(base, `/tasks/${encodeURIComponent(taskId)}`, { apiKey, method: 'GET' });
    const st = r.output && r.output.task_status;
    if (st === 'SUCCEEDED') return { taskId, output: r.output };
    if (st === 'FAILED' || st === 'CANCELED') {
      throw new AsrError(`识别失败：${r.output.message || st}（${r.output.code || ''}）`,
        r.output.code || 'TASK_FAILED');
    }
    onProgress && onProgress({ stage: st || 'RUNNING', taskId });
  }
}

/** 5) 拉取结果 JSON 并解析成统一结构
 *
 * 注意：不同模型/版本返回结构不一样，必须都兼容：
 *   A. qwen3 / qwen-audio（实测）：output.result = { transcription_url }   ← 单对象
 *   B. paraformer-v2：output.results = [ { transcription_url, subtask_status } ]  ← 数组
 */
async function fetchResult(output) {
  const url = pickTranscriptionUrl(output);
  if (!url) {
    // 把实际结构打印出来，方便排查
    const keys = output && typeof output === 'object' ? Object.keys(output) : [];
    throw new AsrError(
      `没有拿到转写结果地址。返回字段：${keys.join(', ') || '(空)'}。` +
      (output && output.task_status && output.task_status !== 'SUCCEEDED'
        ? `任务状态仍是 ${output.task_status}。`
        : ''),
      'NO_RESULT_URL');
  }

  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new AsrError('结果下载失败 HTTP ' + res.status, 'RESULT_DOWNLOAD_FAILED');
  const data = await res.json();
  return parseTranscript(data);
}

/** 从各种可能的结构里找出 transcription_url */
function pickTranscriptionUrl(output) {
  if (!output || typeof output !== 'object') return null;

  // A. 单对象：output.result.transcription_url（qwen3 实测）
  if (output.result && typeof output.result === 'object' && output.result.transcription_url) {
    return output.result.transcription_url;
  }
  // B. 数组：output.results[0].transcription_url
  if (Array.isArray(output.results)) {
    for (const item of output.results) {
      if (!item) continue;
      if (item.subtask_status && item.subtask_status !== 'SUCCEEDED' && !item.transcription_url) {
        throw new AsrError('子任务失败：' + (item.message || item.subtask_status), 'SUBTASK_FAILED');
      }
      if (item.transcription_url) return item.transcription_url;
    }
  }
  // C. 兜底：任何位置的 transcription_url
  if (output.transcription_url) return output.transcription_url;
  return null;
}

/** 把结果 JSON 解析成 { lines, duration } */
function parseTranscript(data) {
  const lines = [];
  let maxEndMs = 0;

  for (const track of data.transcripts || []) {
    if (track.channel_id != null && track.channel_id !== 0) continue;
    for (const s of track.sentences || []) {
      const text = typeof s.text === 'string' && s.text.trim()
        ? s.text
        : (s.words || []).map(w => (w.text || '') + (w.punctuation || '')).join('');
      if (!text.trim()) continue;

      const startMs = Number(s.begin_time);
      const endMs = Number(s.end_time);
      if (Number.isFinite(endMs)) maxEndMs = Math.max(maxEndMs, endMs);

      const words = (s.words || [])
        .filter(w => typeof w.text === 'string' && w.text)
        .map(w => ({
          start: Number(w.begin_time) / 1000,
          end: Number(w.end_time) / 1000,
          text: w.text,
          // 标点是独立字段，补回文本里，否则 LRC 没有标点
          punctuation: typeof w.punctuation === 'string' ? w.punctuation : ''
        }));

      lines.push({
        start: round3((Number.isFinite(startMs) ? startMs : maxEndMs) / 1000),
        end: round3((Number.isFinite(endMs) ? endMs : startMs + 500) / 1000),
        text,
        language: s.language || null,
        emotion: s.emotion || null,
        words
      });
    }
  }

  // 结果文件不总带总时长；用「最后一句结束」兜底
  let duration = null;
  const p = data.properties || {};
  if (Number.isFinite(p.original_duration_in_milliseconds)) {
    duration = round3(p.original_duration_in_milliseconds / 1000);
  } else if (data.audio_info && Number.isFinite(data.audio_info.duration)) {
    duration = round3(data.audio_info.duration / 1000);
  } else if (maxEndMs > 0) {
    duration = round3(maxEndMs / 1000);
  }

  return {
    lines,
    duration,
    rawProperties: p,
    audioInfo: data.audio_info || null
  };
}

const round3 = n => Math.round(n * 1000) / 1000;

/**
 * 对外主函数：本地文件 → 带时间轴的歌词
 * @param {string} filePath 本地文件路径
 * @param {object} cfg dashscope 配置
 * @param {object} opts { onProgress, pollMs, remoteUrl? }
 *   remoteUrl 存在时：跳过上传，直接用该公网 URL 识别
 */
async function recognize(filePath, cfg, opts = {}) {
  const { onProgress, pollMs, remoteUrl } = opts;
  const { getApiKey } = require('./config');
  const apiKey = getApiKey();
  if (!apiKey) throw new AsrError('尚未配置阿里云 API Key，请先在设置里填写', 'NO_KEY');

  const base = baseUrl(cfg);
  const model = cfg.model;

  let fileRef = null;
  let sha = null;

  if (remoteUrl) {
    // 直连公网 URL：不取凭证、不上传
    onProgress && onProgress({ stage: 'remote' });
    fileRef = remoteUrl;
  } else {
    onProgress && onProgress({ stage: 'policy' });
    const policy = await getUploadPolicy(base, apiKey, model);

    sha = await sha256File(filePath);
    const ext = (path.extname(filePath) || '.wav').toLowerCase();
    const keyName = `lyriclab-${sha.slice(0, 32)}${ext}`;

    onProgress && onProgress({ stage: 'uploading' });
    const uploaded = await uploadToOss(policy, filePath, keyName, onProgress);
    fileRef = uploaded.ossPath;
    opts._fallbackUrl = uploaded.url;
  }

  onProgress && onProgress({ stage: 'submitting' });
  // 优先用 oss:// 内部路径（DashScope 官方推荐），不行再退回公网 URL
  let taskId, output;
  try {
    const body = buildBody(model, fileRef, cfg.language);
    ({ taskId, output } = await submitAndWait(base, apiKey, body, { onProgress, pollMs }));
  } catch (e) {
    if (opts._fallbackUrl && /InvalidFile|InvalidURL|file_url|Download|OSS/i.test(String(e.message))) {
      console.warn('[asr] oss:// 提交失败，改用公网 URL 重试：', e.message);
      const body2 = buildBody(model, opts._fallbackUrl, cfg.language);
      ({ taskId, output } = await submitAndWait(base, apiKey, body2, { onProgress, pollMs }));
    } else {
      throw e;
    }
  }

  onProgress && onProgress({ stage: 'parsing' });
  const parsed = await fetchResult(output);

  return { model, taskId, sha256: sha, ...parsed };
}

/**
 * 拿到远端音频时长（结果文件不一定带，用 Range 请求读 Content-Range 推算，很便宜）
 */
async function probeRemoteDuration(url, timeout = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Range: 'bytes=0-1' },
      redirect: 'follow',
      signal: ctrl.signal
    });
    const cr = res.headers.get('content-range');
    if (cr) {
      const m = /\/(\d+)\s*$/.exec(cr);
      if (m) return { bytes: Number(m[1]), durationSec: null };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 仅用公网 URL 识别（不上传本地文件）
 */
async function recognizeUrl(url, cfg, opts = {}) {
  if (!/^https?:\/\//i.test(String(url || ''))) {
    throw new AsrError('必须是 http(s) 开头的公网链接', 'BAD_URL');
  }
  if (/^https?:\/\/(127\.0\.0\.1|localhost|0\.0\.0\.0|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(url)) {
    throw new AsrError(
      '这是本机/内网地址，阿里云服务器访问不到。请改用公网可访问的链接，或直接用「本地文件」模式上传。',
      'LOCAL_URL');
  }
  return recognize(null, cfg, { ...opts, remoteUrl: url });
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('data', d => h.update(d))
      .on('end', () => resolve(h.digest('hex')))
      .on('error', reject);
  });
}

module.exports = {
  recognize, recognizeUrl, baseUrl, sha256File, getUploadPolicy, submitAndWait,
  fetchResult, parseTranscript, pickTranscriptionUrl, probeRemoteDuration,
  AsrError, REGION_BASE, explain
};
