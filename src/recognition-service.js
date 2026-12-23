'use strict';

/**
 * 客户端侧的识别入口。
 *
 * 浏览器只认任务号和状态，不应该知道识别引擎、模型名、供应商或额度地址。
 * 本地服务把请求转给同一个云端账户；真正的识别和计费由服务端决定。
 * 这里是任务表，不是供应商适配器：它不保存、不加载任何 ASR 密钥。
 */
const crypto = require('node:crypto');

const STATES = Object.freeze(['queued', 'running', 'ready', 'needs_review', 'failed', 'canceled', 'unknown']);
const PUBLIC_RESULT_KEYS = ['lines', 'duration', 'quality', 'needs_review', 'audioId', 'audioUrl', 'subtitlesUrl', 'timeline',
  'credits', 'account', 'projectId', 'projectUrl', 'savedToLibrary', 'songId', 'librarySong', 'title',
  'language', 'score', 'cached', 'mock', 'remote', 'source'];
const RETRYABLE = new Set(['network', 'cloud-timeout', 'cloud-network', 'cloud-not-configured', 'cloud-bad-response']);
const TERMINAL = new Set(['ready', 'failed', 'canceled']);

const errorText = (status) => {
  if (status === 'ready') return '识别完成，请校对歌词';
  if (status === 'needs_review') return '已有识别结果，部分内容需要校对';
  if (status === 'failed') return '本次识别未完成，可重试或选择一首新歌';
  if (status === 'canceled') return '已取消本次接收，保留原有歌词';
  if (status === 'unknown') return '暂时不能确认识别状态，不要重复提交';
  if (status === 'running') return '正在识别，可继续查看进度';
  return '等待识别';
};

const lineList = (lines) => Array.isArray(lines) && lines.length > 0 && lines.every((x) =>
  x && typeof x.text === 'string' && x.text.trim() && Number.isFinite(Number(x.start)) &&
  Number.isFinite(Number(x.end)) && Number(x.end) > Number(x.start) && Number(x.start) >= 0);

/** 由服务端结果构造，但前端不会拿到任务 id、原路径或错误堆栈。默认不接受空结果。 */
function reviewStatus(data) {
  const lines = data && Array.isArray(data.lines) ? data.lines : [];
  if (!lineList(lines)) return ['failed', '没有收到可用的歌词结果'];
  if (!data.timeline || !Array.isArray(data.timeline.segments) || !data.timeline.segments.length) return ['failed', '识别结果尚未转换为可编辑时间轴'];
  if (data.quality === 'needs_review' || data.needs_review === true || data.review === true) {
    return ['needs_review', '已有识别结果，部分歌词需校对'];
  }
  return ['ready', ''];
}

/**
 * 本机桥：把每个客户端任务幂等地交给服务端。服务端 rec_ id 是唯一真源，
 * 因此本机重启只要缓存 clientKey 到 id 的映射就能继续查原任务，不重复上传。
 */
function createRecognitionService(options = {}) {
  const client = options.client;
  const jobMapFile = options.jobMapFile || '';
  const idempotency = options.idempotency || crypto.randomUUID;
  const jobs = new Map();
  let tracks = {};
  if (jobMapFile) try { const v = JSON.parse(require('node:fs').readFileSync(jobMapFile, 'utf8')); if (v && typeof v === 'object' && !Array.isArray(v)) tracks = v; } catch {}
  for (const [id, info] of Object.entries(tracks)) if (info && typeof info === 'object') jobs.set(id, info);
  const saveTracks = () => { if (!jobMapFile) return; try { require('node:fs').writeFileSync(jobMapFile, JSON.stringify(tracks)); } catch {} };
  const err = (message, code, status = 400) => Object.assign(new Error(message), { code, status });
  function assertLogin() {
    if (!client || !client.readSession || !client.readSession()) throw err('请先登录云端账号后再识别', 'login-required', 401);
  }
  function remember(id, record) { jobs.set(id, record); tracks[id] = record.clientKey ? { clientKey:record.clientKey, audioId:record.audioId || '', audioPath:record.audioPath || '', libraryId:record.libraryId || '', url:record.url || '', name:record.name || '', language:record.language || 'zh' } : record.clientKey; saveTracks(); return record; }
  async function remote(call) {
    assertLogin();
    try { return await call(); } catch (e) {
      // 云端客户错误必须有明确状态，原样透传为稳定错误码；不找替代厂商或重新提交。
      const code = String(e && e.code || 'recognition-error').toLowerCase().replace(/[^a-z0-9_-]/g,'').slice(0,64);
      throw Object.assign(err(e && e.message || '识别请求未完成', code), { status: e && e.httpStatus || 502 });
    }
  }
  async function enqueue({ audioPath, audioId, libraryId, name, language, url, clientKey, requeue }) {
    assertLogin();
    const key = clientKey || idempotency();
    // requeue=true 时绕过本地同键短路：用同一 clientKey 重新 POST，由服务端把可重试的失败任务重新入队
    if (!requeue) {
      const known = Object.entries(tracks).find(([id, info]) => info && info.clientKey === key);
      if (known) return get(known[0]);
    }
    const result = await remote(async () => {
      if (audioPath) {
        const data = await client.uploadFile('yinshu/asr/tasks', audioPath, { field: 'file', filename: name || 'audio', mime: 'audio/mpeg',
          fields: { clientKey: key, language: language || 'zh', name: name || '音频' } });
        return data && data.task ? data.task : data;
      }
      const data = await client.request('POST', 'yinshu/asr/tasks', { body: { url, language: language || 'zh', clientKey: key, name: name || String(url || '链接音频') } });
      return data && data.task ? data.task : data;
    });
    if (!result || !/^rec_[a-f0-9]{24}$/.test(result.id || '')) throw err('服务端任务未正确创建', 'invalid-task-response', 502);
    return remember(result.id, { clientKey: key, ...result, audioPath, audioId: audioId || '', libraryId: libraryId || '', name: name || '音频', language: language || 'zh' });
  }
  async function get(id) {
    assertLogin();
    const got = await remote(() => client.request('GET', 'yinshu/asr/tasks/' + encodeURIComponent(id)));
    const t = got && got.task ? got.task : got;
    if (!t || t.id !== id || !['queued','running','ready','needs_review','failed','canceled'].includes(t.status)) throw err('无法读取识别任务状态', 'invalid-task-response', 502);
    const prior = jobs.get(id) || {}; const rec = { ...prior, ...t, audioId: prior.audioId || t.audioId || '' };
    jobs.set(id, rec); if (rec.audioId || rec.clientKey) remember(id, rec); return rec;
  }
  /** 仅轮询原 id；失败后使用同一个 clientKey 重发才会被后端按幂等键认作同一任务。 */
  async function retry(id) {
    const old = jobs.get(id); if (!old) throw err('未找到原任务，请先查询原任务', 'job-not-found', 404);
    return enqueue({ audioPath: old.audioPath, audioId: old.audioId, libraryId: old.libraryId, name: old.name, language: old.language, url: old.url, clientKey: old.clientKey, requeue: true });
  }
  return { enqueue, get, retry, _records: jobs };
}

function normalizeServerTimeline(raw) {
  if (!raw || typeof raw !== 'object') throw Object.assign(new Error('识别结果尚未转换成时间轴'), { code: 'recognition-not-normalized' });
  const segments = Array.isArray(raw.segments) ? raw.segments : [];
  if (!segments.length) throw Object.assign(new Error('识别结果没有歌词时间轴'), { code: 'recognition-not-normalized' });
  const lines = segments.map(s => {
    const start = Number(s.startMs) / 1000, end = Number(s.endMs) / 1000;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || !String(s.text || '').trim()) {
      throw Object.assign(new Error('识别时间轴无效，原歌词未修改'), { code: 'invalid-recognition-result' });
    }
    return { start, end, text: s.text, ...(Array.isArray(s.words) ? { words: s.words.map(w => ({
      start:Number(w.startMs)/1000, end:Number(w.endMs)/1000, text:w.text })) } : {}) };
  });
  const durationMs = Number(raw.durationMs);
  if (!Number.isFinite(durationMs) || durationMs <= 0) throw Object.assign(new Error('识别时间轴缺少有效时长'), { code: 'invalid-recognition-result' });
  const timeline = require('./timeline').buildTimeline({ lines }, { durationMs });
  if (!timeline || !Array.isArray(timeline.segments) || !timeline.segments.length) throw Object.assign(new Error('识别时间轴校验失败'), { code: 'invalid-recognition-result' });
  return timeline;
}

module.exports = { createRecognitionService, normalizeServerTimeline, reviewStatus, STATES, lineList };
