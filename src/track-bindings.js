'use strict';
/**
 * 现场歌曲 ↔ 歌词工程绑定：
 *  - 以原始音频文件路径为主键（路径哈希），没有文件时退化到曲名+艺人
 *  - 记录识别结果、上屏状态、样式/素材、写回状态，跨重启持久化
 * 文件：data/track-bindings.json
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function normPath(file) {
  let s = String(file == null ? '' : file).trim();
  if (!s) return '';
  try { s = path.resolve(s); } catch {}
  return process.platform === 'win32' ? s.toLowerCase() : s;
}

function normText(s) {
  return String(s == null ? '' : s)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[\s_\-—.–·/\\()[\]（）【】]+/g, '')
    .trim();
}

function keyForPath(file) {
  const n = normPath(file);
  if (!n) return '';
  return 'p:' + crypto.createHash('sha1').update(n).digest('hex').slice(0, 24);
}

function keyForTrack({ file, title, artist } = {}) {
  const p = keyForPath(file);
  if (p) return p;
  const text = [normText(title), normText(artist)].filter(Boolean).join('|');
  if (!text) return '';
  return 't:' + crypto.createHash('sha1').update(text).digest('hex').slice(0, 20);
}

function clean(value, max) {
  return String(value == null ? '' : value).trim().slice(0, max || 200);
}

function makeTrackBindings(dataDir) {
  const ROOT = path.resolve(dataDir);
  fs.mkdirSync(ROOT, { recursive: true });
  const FILE = path.join(ROOT, 'track-bindings.json');
  const MAX_ITEMS = 600;

  const empty = () => ({ version: 1, current: null, items: {}, updatedAt: Date.now() });

  function read() {
    try {
      const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      if (!raw || typeof raw !== 'object') return empty();
      return {
        version: 1,
        current: raw.current && typeof raw.current === 'object' ? raw.current : null,
        items: raw.items && typeof raw.items === 'object' && !Array.isArray(raw.items) ? raw.items : {},
        updatedAt: Number(raw.updatedAt) || Date.now()
      };
    } catch {
      return empty();
    }
  }

  function write(state) {
    state.updatedAt = Date.now();
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
    return state;
  }

  function list() {
    const s = read();
    return Object.values(s.items)
      .filter(x => x && typeof x === 'object')
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
  }

  function get(key) {
    if (!key) return null;
    const s = read();
    return s.items[key] || null;
  }

  function upsert(key, patch = {}) {
    if (!key) throw new Error('缺少歌曲标识');
    const s = read();
    const prev = s.items[key] && typeof s.items[key] === 'object' ? s.items[key] : {};
    const next = {
      ...prev,
      ...patch,
      trackKey: key,
      updatedAt: Date.now()
    };
    if (typeof next.path === 'string') next.path = normPathRaw(next.path);
    if (typeof next.title === 'string') next.title = clean(next.title, 160);
    if (typeof next.artist === 'string') next.artist = clean(next.artist, 160);
    if (typeof next.styleName === 'string') next.styleName = clean(next.styleName, 80);
    if (typeof next.styleKey === 'string') next.styleKey = clean(next.styleKey, 80);
    if (typeof next.materialId === 'string') next.materialId = clean(next.materialId, 80);
    s.items[key] = next;
    const keys = Object.keys(s.items);
    if (keys.length > MAX_ITEMS) {
      keys.sort((a, b) => (Number(s.items[a].updatedAt) || 0) - (Number(s.items[b].updatedAt) || 0));
      for (const k of keys.slice(0, keys.length - MAX_ITEMS)) delete s.items[k];
    }
    write(s);
    return next;
  }

  function normPathRaw(file) {
    const s = String(file == null ? '' : file).trim();
    if (!s) return '';
    try { return path.resolve(s); } catch { return s; }
  }

  function remove(key) {
    const s = read();
    if (s.items[key]) {
      delete s.items[key];
      write(s);
    }
  }

  function getCurrent() {
    return read().current;
  }

  function setCurrent(current) {
    const s = read();
    if (!current || typeof current !== 'object') {
      s.current = null;
      return write(s).current;
    }
    const next = {
      manual: current.manual === true,
      songId: clean(current.songId, 64),
      file: normPathRaw(current.file),
      title: clean(current.title, 160),
      artist: clean(current.artist, 160),
      durationMs: Math.max(0, Number(current.durationMs) || 0),
      trackKey: clean(current.trackKey, 80) || keyForTrack({ file: current.file, title: current.title, artist: current.artist }),
      updatedAt: Date.now()
    };
    s.current = next;
    return write(s).current;
  }

  function findByPath(file) {
    const target = normPath(file);
    if (!target) return null;
    const hit = list().find(x => normPath(x.path) === target);
    return hit || null;
  }

  function findByTitleArtist(title, artist, durationMs) {
    const nt = normText(title);
    const na = normText(artist);
    if (!nt) return null;
    const dur = Number(durationMs) || 0;
    const hits = list().filter(x => normText(x.title) === nt && (!na || !normText(x.artist) || normText(x.artist) === na));
    // 同名同歌手在混音音频里非常常见（例如所有 superdj 音源都写入同一个标题标签），
    // 有现场时长时必须按 ±3 秒校验，避免把另一首歌的旧歌词错配到当前曲目。
    if (dur > 0) {
      return hits.find(x => {
        const d = Number(x.durationMs) || 0;
        return !d || Math.abs(d - dur) <= 3000;
      }) || null;
    }
    return hits[0] || null;
  }

  return {
    FILE, read, list, get, upsert, remove, getCurrent, setCurrent, findByPath, findByTitleArtist
  };
}

module.exports = { makeTrackBindings, keyForPath, keyForTrack, normPath, normText };