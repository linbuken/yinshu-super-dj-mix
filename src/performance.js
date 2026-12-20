'use strict';
/**
 * 演出小结：记录本场播放过的曲目、匹配到歌词的曲目，结束时可导出 PNG/JSON。
 * 文件：data/performance.json，图片：data/performance/*.png
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function cleanText(v, max = 120) {
  return String(v == null ? '' : v).replace(/[\x00-\x1f]/g, ' ').trim().slice(0, max);
}

function emptyRecord(now) {
  return { startedAt: now, endedAt: null, songs: [], recognized: [], materials: [] };
}

function makePerformance(dataDir) {
  const DIR = path.join(path.resolve(dataDir), 'performance');
  const FILE = path.join(DIR, 'performance.json');
  fs.mkdirSync(DIR, { recursive: true });

  function read() {
    try {
      const s = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      return { version: 1, current: s.current || null, last: s.last || null };
    } catch {
      return { version: 1, current: null, last: null };
    }
  }

  function write(s) {
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
    return s;
  }

  function add(list, key, name) {
    if (!key || !name) return false;
    const hit = list.find(x => x.key === key);
    if (hit) {
      if (hit.name !== name) { hit.name = name; return true; }
      return false;
    }
    if (list.length >= 2000) return false;
    list.push({ key, name });
    return true;
  }

  function start(now = Date.now()) {
    const s = read();
    if (s.current) return s;
    s.current = emptyRecord(now);
    return write(s);
  }

  /** 软件启动：把上次未正常关闭的残留场次收尾，并新开本场（以软件打开时间为开始）。 */
  function open(now = Date.now()) {
    const s = read();
    if (s.current) {
      const started = Number(s.current.startedAt) || now;
      const lastSeen = Number(s.current.updatedAt) || started;
      s.current.endedAt = Math.max(started, Math.min(now, lastSeen));
      s.last = s.current;
    }
    s.current = emptyRecord(now);
    s.current.updatedAt = now;
    return write(s);
  }

  /** 软件关闭：以关闭时间为结束。 */
  function end(now = Date.now()) {
    const s = read();
    if (!s.current) return s;
    s.current.endedAt = Math.max(s.current.startedAt, now);
    s.current.updatedAt = s.current.endedAt;
    s.last = s.current;
    s.current = null;
    return write(s);
  }

  /** 每次 /api/live 轮询时观察，只记录在播 Deck。
   *  场次起止：软件打开/关闭是主控；连接断开且本场已有记录时自动收尾，
   *  重新连接时（current 已为空）再开新场次。 */
  function observe(live, projects = []) {
    let s = read();
    if (!s.current) {
      // 只有真正连上 DJ 软件时才开新场次；断开时不新建空场次
      if (!live || live.connected !== true) return s;
      s.current = emptyRecord(Date.now());
      s.current.updatedAt = Date.now();
      s = write(s);
    }
    if (!live || live.connected !== true) {
      // 连接断开视为本场结束：保留有记录的场次，避免断开重连把整场拆散
      if (s.current && (s.current.songs.length || s.current.recognized.length || s.current.materials.length)) {
        const now = Date.now();
        s.current.endedAt = Math.max(s.current.startedAt, now);
        s.current.updatedAt = s.current.endedAt;
        s.last = s.current;
        s.current = null;
        s = write(s);
      }
      return s;
    }
    let changed = false;
    const decks = Array.isArray(live.decks) ? live.decks : [];
    for (const d of decks) {
      if (!d || !d.valid || !Number.isFinite(d.rate) || Math.abs(d.rate) <= 0.001) continue;
      const title = cleanText(d.title);
      const artist = cleanText(d.artist);
      if (!title) continue;
      changed = add(s.current.songs, JSON.stringify([title, artist]), artist ? artist + ' · ' + title : title) || changed;
      const hit = projects.find(p => {
        const n = String(p.name || '').toLowerCase();
        const t = title.toLowerCase();
        return n === t || n.includes(t) || (artist && n.includes(artist.toLowerCase()) && n.includes(t));
      });
      if (hit) changed = add(s.current.recognized, hit.id, hit.name) || changed;
    }
    if (changed) {
      s.current.updatedAt = Date.now();
      return write(s);
    }
    return s;
  }

  function snapshot() {
    return read();
  }

  function saveImage(dataUrl) {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) throw new Error('小结图片格式不正确');
    const b64 = dataUrl.slice('data:image/png;base64,'.length);
    if (b64.length > 12 * 1024 * 1024) throw new Error('小结图片过大');
    const bytes = Buffer.from(b64, 'base64');
    if (bytes.length < 57 || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw new Error('小结图片不是有效 PNG');
    if (bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') throw new Error('小结图片损坏');
    const w = bytes.readUInt32BE(16), h = bytes.readUInt32BE(20);
    if (w < 1 || w > 2160 || h < 1 || h > 16000) throw new Error('小结图片尺寸不正确');
    const file = path.join(DIR, `演出小结-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}.png`);
    fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
    return file;
  }

  return { DIR, start, open, end, observe, snapshot, saveImage };
}

module.exports = { makePerformance, cleanText };