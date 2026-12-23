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
  const PATHS = path.join(DIR, 'paths.json');
  const audioExists = typeof opts.audioExists === 'function' ? opts.audioExists : () => true;
  const MAX_ENTRIES = Math.max(10, Number(opts.maxEntries) || Number(process.env.LYRICLAB_CACHE_MAX_ENTRIES) || 300);
  const MAX_BYTES = Math.max(16, Number(opts.maxBytes) || Math.round(Number(process.env.LYRICLAB_CACHE_MAX_MB || 256) * 1024 * 1024));
  const metrics = { hits: 0, misses: 0, evictions: 0, evictedBytes: 0 };

  let entries = {};
  let pathEntries = {};
  const timelineFile = id => path.join(DIR, id + '.json');
  load();
  loadPaths();

  function filePathKey(file, st) {
    const abs = path.resolve(String(file || ''));
    const norm = process.platform === 'win32' ? abs.toLowerCase() : abs;
    return norm + '|' + st.size + '|' + Math.round(st.mtimeMs);
  }

  function loadPaths() {
    try {
      const j = JSON.parse(fs.readFileSync(PATHS, 'utf8'));
      if (j && j.version === 1 && j.entries && typeof j.entries === 'object') pathEntries = j.entries;
    } catch (e) {
      if (e.code !== 'ENOENT') console.warn('[cache] 路径索引读取失败，按空索引处理：', e.message);
      pathEntries = {};
    }
  }

  function persistPaths() {
    try {
      const rows = Object.entries(pathEntries);
      if (rows.length > 2000) {
        rows.sort((a, b) => (Number(b[1] && b[1].at) || 0) - (Number(a[1] && a[1].at) || 0));
        pathEntries = Object.fromEntries(rows.slice(0, 2000));
      }
      atomicWrite(PATHS, JSON.stringify({ version: 1, entries: pathEntries }, null, 0));
    } catch (e) { console.warn('[cache] 路径索引写入失败：', e.message); }
  }

  /** 用「路径 + 大小 + 修改时间」快查已知文件哈希；文件内容变了 mtime/size 会变化，自动失效 */
  function lookupPath(file, st) {
    if (!file || !st || !st.isFile || !st.isFile()) return '';
    const e = pathEntries[filePathKey(file, st)];
    const sha = e && String(e.sha256 || '');
    return /^[a-f0-9]{64}$/i.test(sha) ? sha : '';
  }

  function rememberPath(file, st, sha256) {
    const sha = String(sha256 || '');
    if (!file || !st || !st.isFile || !st.isFile() || !/^[a-f0-9]{64}$/i.test(sha)) return;
    const k = filePathKey(file, st);
    if (pathEntries[k] && pathEntries[k].sha256 === sha) {
      pathEntries[k].at = Date.now();
      return;
    }
    pathEntries[k] = { sha256: sha, at: Date.now() };
    persistPaths();
  }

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
    if (!e) { metrics.misses++; return null; }
    if (!audioExists(e.audioId)) {
      metrics.misses++;
      removeKey(k);
      return null;
    }
    try {
      const j = JSON.parse(fs.readFileSync(timelineFile(e.id), 'utf8'));
      if (!j || !j.timeline || !Array.isArray(j.timeline.segments) || !j.timeline.segments.length) {
        metrics.misses++;
        removeKey(k);
        return null;
      }
      metrics.hits++;
      e.lastHitAt = Date.now();
      return { entry: e, timeline: j.timeline };
    } catch {
      metrics.misses++;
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
      createdAt: Date.now(),
      lastHitAt: Date.now()
    };
    entries[k] = entry;
    persist();
    try { prune(); } catch {}
    return entry;
  }

  function entrySize(e) {
    try { return e && e.id ? fs.statSync(timelineFile(e.id)).size : 0; } catch { return 0; }
  }

  /** 容量淘汰：先清音频已删除/文件丢失的条目，再按最久未使用（lastHitAt/createdAt）清理到上限内 */
  function prune(limits = {}) {
    const maxEntries = Math.max(10, Number(limits.maxEntries) || MAX_ENTRIES);
    const maxBytes = Math.max(16, Number(limits.maxBytes) || MAX_BYTES);
    let changed = false;
    for (const [k, e] of Object.entries(entries)) {
      if (!e || !SAFE_ID.test(String(e.id || '')) || !fs.existsSync(timelineFile(e.id)) || !audioExists(e.audioId)) {
        delete entries[k]; changed = true;
      }
    }
    let rows = Object.entries(entries).map(([k, e]) => ({ k, e, size: entrySize(e) }));
    let total = rows.reduce((a, b) => a + b.size, 0);
    const byOldest = (a, b) => (Number(a.e.lastHitAt || a.e.createdAt) || 0) - (Number(b.e.lastHitAt || b.e.createdAt) || 0);
    let removed = 0;
    while (rows.length > maxEntries || (total > maxBytes && rows.length > 1)) {
      rows.sort(byOldest);
      const victim = rows.shift();
      if (!victim) break;
      delete entries[victim.k];
      try { fs.unlinkSync(timelineFile(victim.e.id)); } catch {}
      metrics.evictions++;
      metrics.evictedBytes += victim.size;
      removed++;
      total -= victim.size;
      changed = true;
    }
    if (changed) persist();
    return { removed, totalBytes: total, entries: rows.length };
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
    const rows = Object.entries(entries).map(([k, e]) => ({ key: k, createdAt: Number(e.createdAt) || 0, size: entrySize(e), lineCount: Number(e.lineCount) || 0 }));
    const totalBytes = rows.reduce((a, b) => a + b.size, 0);
    const totalLines = rows.reduce((a, b) => a + b.lineCount, 0);
    const times = rows.map(r => r.createdAt).filter(Boolean).sort((a, b) => a - b);
    return {
      count: rows.length, entries: rows.length, dir: DIR,
      totalBytes, limitMb: Math.round(MAX_BYTES / 1048576), maxEntries: MAX_ENTRIES, maxBytes: MAX_BYTES,
      hits: metrics.hits, misses: metrics.misses,
      hitRate: metrics.hits + metrics.misses > 0 ? Math.round(metrics.hits / (metrics.hits + metrics.misses) * 1000) / 1000 : null,
      evictions: metrics.evictions, evictedBytes: metrics.evictedBytes,
      totalLines, oldestAt: times[0] || null, newestAt: times[times.length - 1] || null
    };
  }

  /** 手动清空识别缓存（可指定只清最早 N 条）；返回清掉的条数与字节 */
  function clear(keep = 0) {
    const rows = Object.entries(entries).map(([k, e]) => ({ k, e, size: entrySize(e), at: Number(e.createdAt) || 0 }))
      .sort((a, b) => a.at - b.at);
    const n = Math.max(0, rows.length - Math.max(0, Number(keep) || 0));
    for (let i = 0; i < n; i++) {
      const r = rows[i];
      delete entries[r.k];
      try { fs.unlinkSync(timelineFile(r.e.id)); } catch {}
      metrics.evictions++;
      metrics.evictedBytes += r.size;
    }
    if (n) persist();
    return { removed: n, removedBytes: rows.slice(0, n).reduce((a, b) => a + b.size, 0), stats: stats() };
  }

  return { DIR, key, get, set, prune, clear, removeAudio, removeSha, list, stats, lookupPath, rememberPath };
}

module.exports = { makeCache, VERSION };