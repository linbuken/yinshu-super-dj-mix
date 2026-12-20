'use strict';
/**
 * 识别历史：按 SHA-256 + 缓存键归并，记录来源、时长、结果和可复用工程
 * 文件：data/recognition-history.json
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const VERSION = 1;

function makeHistory(dataDir) {
  const DIR = path.resolve(dataDir);
  const FILE = path.join(DIR, 'recognition-history.json');
  fs.mkdirSync(DIR, { recursive: true });

  function read() {
    try {
      const s = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      if (s && s.version === VERSION && Array.isArray(s.items)) return s;
    } catch {}
    return { version: VERSION, items: [] };
  }

  function write(s) {
    const tmp = FILE + '.' + crypto.randomUUID().slice(0, 8) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
  }

  function add(record = {}) {
    const sha256 = String(record.sha256 || '');
    if (!/^[a-f0-9]{64}$/i.test(sha256)) return null;
    const s = read();
    const cacheKey = String(record.cacheKey || '');
    const old = s.items.find(x => x.sha256 === sha256 && x.cacheKey === cacheKey);
    const item = {
      id: old ? old.id : crypto.randomUUID(),
      sha256,
      cacheKey,
      name: String(record.name || old && old.name || '未命名').slice(0, 200),
      source: String(record.source || 'asr').slice(0, 30),
      durationMs: Math.max(0, Number(record.durationMs) || 0),
      lineCount: Math.max(0, Number(record.lineCount) || 0),
      audioId: String(record.audioId || ''),
      projectId: String(record.projectId || old && old.projectId || ''),
      cached: record.cached === true,
      language: String(record.language || old && old.language || '').slice(0, 20),
      model: String(record.model || old && old.model || '').slice(0, 80),
      createdAt: Date.now()
    };
    s.items = s.items.filter(x => x.id !== item.id);
    s.items.unshift(item);
    if (s.items.length > 500) s.items.length = 500;
    write(s);
    return item;
  }

  function update(id, patch = {}) {
    const s = read();
    const item = s.items.find(x => x.id === id);
    if (!item) return null;
    if (patch.projectId) item.projectId = String(patch.projectId);
    write(s);
    return item;
  }

  function get(id) {
    return read().items.find(x => x.id === id) || null;
  }

  function list(q = '') {
    const query = String(q || '').trim().toLowerCase();
    return read().items
      .filter(x => !query || x.name.toLowerCase().includes(query) || x.sha256.startsWith(query))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  return { FILE, add, update, get, list };
}

module.exports = { makeHistory, VERSION };