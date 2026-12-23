'use strict';
/**
 * 后台预识别队列持久化。
 * 服务重启后恢复 queued / recognizing 任务、保留最近失败冷却与就绪记录，避免重新装盘或重复排队。
 * 只保存轻量元信息，不保存音频内容。
 */
const fs = require('node:fs');
const path = require('node:path');

const VERSION = 1;
const RECORD_TTL_MS = 30 * 60 * 1000;

function loadState(file, opts = {}) {
  const maxItems = Number(opts.maxItems) || 4;
  const now = Number(opts.now) || Date.now();
  const out = { records: new Map(), items: [] };
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return out; }
  if (!raw || raw.version !== VERSION || !Array.isArray(raw.records)) return out;
  const cutoff = now - RECORD_TTL_MS;
  const queuedKeys = new Set();
  for (const r of raw.records) {
    if (!r || !r.trackKey) continue;
    if (r.at && Number(r.at) < cutoff && r.status !== 'queued' && r.status !== 'recognizing') continue;
    const rec = { ...r, status: r.status === 'recognizing' ? 'queued' : r.status };
    if (rec.status === 'queued') rec.at = now;
    out.records.set(rec.trackKey, rec);
  }
  // 优先恢复最近排队的任务，最多 maxItems 个
  const items = (raw.items || []).filter(it => it && it.trackKey && out.records.get(it.trackKey))
    .sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));
  for (const it of items) {
    if (out.items.length >= maxItems) break;
    const key = it.trackKey;
    if (queuedKeys.has(key)) continue;
    const rec = out.records.get(key);
    if (!rec || rec.status !== 'queued') continue;
    queuedKeys.add(key);
    rec.status = 'queued';
    rec.at = now;
    out.items.push({ ...it, record: rec, at: Number(it.at) || now });
  }
  return out;
}

function saveState(file, records, items) {
  try {
    const list = [];
    for (const r of (records instanceof Map ? records.values() : Object.values(records || {}))) {
      if (!r || !r.trackKey) continue;
      list.push({
        trackKey: r.trackKey, source: r.source || 'serato', index: Number.isInteger(r.index) ? r.index : null,
        status: r.status || 'queued', error: r.error || '', projectId: r.projectId || '', audioId: r.audioId || '',
        at: Number(r.at) || Date.now()
      });
    }
    const queue = (items || []).map(it => ({
      trackKey: it.trackKey, source: it.source || 'serato', index: Number.isInteger(it.index) ? it.index : null,
      file: it.file || '', title: it.title || '', artist: it.artist || '', durationMs: Number(it.durationMs) || 0,
      at: Number(it.at) || Date.now()
    }));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: VERSION, updatedAt: Date.now(), records: list, items: queue }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}

module.exports = { loadState, saveState, VERSION, RECORD_TTL_MS };