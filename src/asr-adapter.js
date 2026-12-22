'use strict';
/**
 * ASR 适配器：默认本地 Mock；制作台可切云端（Key 仅本机加密保存）。
 * 云端走 DashScope 临时 OSS 上传 + 异步文件转写。
 */
const fs = require('node:fs');
const path = require('node:path');
const mock = require('./mock-asr');
const asr = require('./asr');
const tencentAsr = require('./asr-tencent');
const config = require('./config');

let cloudForUpload = null;
function getCloudForUpload() {
  if (!cloudForUpload) {
    const { makeCloud } = require('./cloud');
    cloudForUpload = makeCloud(config.DATA_DIR);
  }
  return cloudForUpload;
}

/** 腾讯云 SourceType=1 只支持 ≤5MB；大文件先上传到云端公网中转，再用 SourceType=0 的 Url 提交 */
async function uploadTencentPublicUrl(filePath) {
  const cloud = getCloudForUpload();
  if (!cloud.readSession()) {
    throw new tencentAsr.TencentAsrError('音频超过 5MB 需要改用公网 URL（SourceType=0）识别，请先登录云端账号以启用中转上传', 'NO_CLOUD_SESSION');
  }
  const data = await cloud.uploadFile('yinshu/asr/upload', filePath, { field: 'file', filename: path.basename(filePath), mime: 'audio/mpeg', timeoutMs: 180000 });
  const url = String((data && (data.url || data.public_url)) || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new tencentAsr.TencentAsrError('云端未返回可用的公网音频 URL，无法使用 SourceType=0 识别', 'NO_PUBLIC_URL');
  }
  return url;
}

async function cloudProxyRecognize({ filePath, url, language, onProgress }) {
  const cloud = getCloudForUpload();
  if (!cloud.readSession()) {
    throw new Error('请先登录云端账号：歌曲识别统一由云端服务完成，端侧不直连第三方识别接口');
  }
  const lang = ['zh', 'en', 'yue', 'mixed'].includes(language) ? language : 'zh';
  let data;
  if (filePath) {
    data = await cloud.uploadFile('yinshu/asr/recognize', filePath, {
      field: 'file', filename: path.basename(filePath), mime: 'audio/mpeg', timeoutMs: 20 * 60 * 1000,
      fields: { language: lang }
    });
  } else if (url) {
    data = await cloud.request('POST', 'yinshu/asr/recognize', {
      body: { url, language: lang }, timeoutMs: 20 * 60 * 1000
    });
  } else {
    throw new Error('缺少音频文件或公网 URL');
  }
  if (!data || !Array.isArray(data.lines)) throw new Error('云端识别返回数据异常');
  return {
    lines: data.lines,
    duration: data.duration == null ? null : Number(data.duration),
    model: data.model || '',
    taskId: data.task_id || '',
    via: 'cloud-proxy'
  };
}

function provider() {
  if (process.env.LYRICLAB_ASR === 'cloud') return 'cloud';
  if (process.env.LYRICLAB_ASR === 'tencent') return 'tencent';
  if (process.env.LYRICLAB_ASR === 'mock') return 'mock';
  try {
    if (getCloudForUpload().readSession()) return 'proxy';
  } catch {}
  const p = config.readConfig().asr.provider;
  if (p === 'mock') return 'mock';
  return 'proxy';
}

function isMock() {
  return provider() === 'mock';
}

function tencentReady() {
  const k = config.getTencentKey();
  return !!(k && k.secretId && k.secretKey);
}

function info() {
  const p = provider();
  const label = (p === 'tencent') ? '腾讯云 ASR' : (p === 'cloud' || p === 'proxy') ? '云端识别' : '本地识别';
  let cloudReady = false;
  try {
    if (p === 'proxy') cloudReady = !!getCloudForUpload().readSession();
    else if (p === 'cloud') cloudReady = !!config.getApiKey();
    else if (p === 'tencent') cloudReady = tencentReady();
  } catch {}
  return {
    provider: p,
    mock: p === 'mock',
    cloudReady,
    label
  };
}

async function recognize({ name, filePath, url, durationMs, language, onProgress }) {
  const p = provider();
  if (p === 'proxy') {
    return cloudProxyRecognize({ filePath, url, language, onProgress });
  }
  if (p === 'tencent' && tencentReady()) {
    const c = config.readConfig().tencent;
    const k = config.getTencentKey();
    const cfg = { ...c, secretId: k.secretId, secretKey: k.secretKey };
    if (filePath) {
      const st = await fs.promises.stat(filePath).catch(() => null);
      if (st && st.size > tencentAsr.DIRECT_LIMIT) {
        const publicUrl = await uploadTencentPublicUrl(filePath);
        return tencentAsr.recognizeUrl(publicUrl, cfg, { onProgress: () => {} });
      }
      return tencentAsr.recognize(filePath, cfg, { onProgress: () => {} });
    }
    if (url) return tencentAsr.recognizeUrl(url, cfg, { onProgress: () => {} });
    throw new tencentAsr.TencentAsrError('腾讯云 ASR 缺少本地文件或公网 URL', 'NO_SOURCE');
  }
  if (p === 'cloud' && config.getApiKey()) {
    const cfg = config.readConfig().dashscope;
    if (filePath) return asr.recognize(filePath, cfg, { onProgress: () => {} });
    if (url) return asr.recognizeUrl(url, cfg, { onProgress: () => {} });
  }
  return mock.recognize({ name, durationMs, language });
}

module.exports = { provider, isMock, info, recognize, tencentReady, uploadTencentPublicUrl, cloudProxyRecognize };