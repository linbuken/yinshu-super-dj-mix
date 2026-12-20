'use strict';
/**
 * 识别结果缓存（跨进程/跨重启）
 *
 * 目的：同一首歌（内容哈希相同）用同一模型、同一语言再识别时，直接复用上次结果，
 *       不再请求云端、不再扣费。之前缓存在内存 Map 里，服务一重启就全丢。
 *
 * 存储：
 *   <DATA_DIR>/recognition-cache/index.json    索引（key → 元信息）
 *   <DATA_DIR>/recognition-cache/<id>.json     时间轴本体
 *
 * key = sha256(原始音频) | 模型 | 语言
 * 只缓存「完整整首」的识别结果；局部识别以后加 range 再扩展 key。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const VERSION = 1;
const SAFE_ID = /^[a-f0-9]{16,64}$/;

function atomicWrite(file, text) {
  const tmp = file + '.' + crypto.randomUUID().slice(0, 8) + '.tmp';
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function makeCache(dataDir, opts = {}) {
  const ROOT = path.resolve(dataDir);
  const DIR = path.join(ROOT, 'recognition-cache');
  fs.mkdirSync(DIR, { recursive: true });
  const INDEX = path.join(DIR, 'index.json');
  const audioExists = typeof opts.audioExists === 'function' ? opts.audioExists : () => true;

  let entries = {};
  const timelineFile = id => path.join(DIR, id + '.json');
  load();

  function load() {
    try {
      const j = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
      if (j && j.version === VERSION && j.entries && typeof j.entries === 'object') {
        entries = j.entries;
      }
    } catch (e) {
      if (e.code !== 'ENOENT') console.warn('[cache] 索引读取失败，按空索引处理：', e.message);
      entries = {};
    }
    // 清理：时间轴文件丢了，或音频已经被删掉
    let changed = false;
    for (const [k, e] of Object.entries(entries)) {
      if (!e || !SAFE_ID.test(String(e.id || '')) || !fs.existsSync(timelineFile(e.id)) || !audioExists(e.audioId)) {
        delete entries[k];
        changed = true;
      }
    }
    if (changed) persist();
  }

  function persist() {
    atomicWrite(INDEX, JSON.stringify({ version: VERSION, entries }, null, 0));
  }

  function key(sha256, model, language) {
    return [String(sha256 || ''), String(model || ''), String(language || '')].join('|');
  }

  function get(k) {
    const e = entries[k];
    if (!e) return null;
    if (!audioExists(e.audioId)) {
      removeKey(k);
      return null;
    }
    try {
      const j = JSON.parse(fs.readFileSync(timelineFile(e.id), 'utf8'));
      if (!j || !j.timeline || !Array.isArray(j.timeline.segments) || !j.timeline.segments.length) {
        removeKey(k);
        return null;
      }
      return { entry: e, timeline: j.timeline };
    } catch {
      removeKey(k);
      return null;
    }
  }

  /** 写入缓存；同一 audioId 的旧模型结果会被清掉，避免返回错误模型的时间轴 */
  function set(k, meta, timeline) {
    if (!timeline || !Array.isArray(timeline.segments) || !timeline.segments.length) {
      throw new Error('缓存内容为空');
    }
    const id = crypto.createHash('sha256').update(k).digest('hex').slice(0, 32);
    atomicWrite(timelineFile(id), JSON.stringify({ version: VERSION, timeline }));

    for (const [oldKey, old] of Object.entries(entries)) {
      if (oldKey !== k && old && old.audioId === meta.audioId) {
        delete entries[oldKey];
        try { fs.unlinkSync(timelineFile(old.id)); } catch {}
      }
    }

    const entry = {
      id,
      audioId: String(meta.audioId || ''),
      sha256: String(meta.sha256 || ''),
      model: String(meta.model || ''),
      language: String(meta.language || ''),
      durationMs: Number(meta.durationMs) || 0,
      lineCount: timeline.segments.length,
      taskId: meta.taskId || null,
      createdAt: Date.now()
    };
    entries[k] = entry;
    persist();
    return entry;
  }

  function removeKey(k) {
    const e = entries[k];
    delete entries[k];
    if (e) { try { fs.unlinkSync(timelineFile(e.id)); } catch {} }
    persist();
  }

  function removeAudio(audioId) {
    let n = 0;
    for (const [k, e] of Object.entries(entries)) {
      if (e && e.audioId === audioId) {
        delete entries[k];
        try { fs.unlinkSync(timelineFile(e.id)); } catch {}
        n++;
      }
    }
    if (n) persist();
    return n;
  }

  function removeSha(sha256) {
    const sha = String(sha256 || '');
    if (!sha) return 0;
    let n = 0;
    for (const [k, e] of Object.entries(entries)) {
      if (e && e.sha256 === sha) {
        delete entries[k];
        try { fs.unlinkSync(timelineFile(e.id)); } catch {}
        n++;
      }
    }
    if (n) persist();
    return n;
  }

  function list() {
    return Object.entries(entries)
      .map(([k, e]) => ({ key: k, ...e }))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  function stats() {
    return { count: Object.keys(entries).length, dir: DIR };
  }

  return { DIR, key, get, set, removeAudio, removeSha, list, stats };
}

module.exports = { makeCache, VERSION };