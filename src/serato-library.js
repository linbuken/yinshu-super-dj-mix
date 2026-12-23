'use strict';
/**
 * Serato DJ Pro 曲库定位（只读）。
 * 直接读取 Serato 4/5 的 master.sqlite（只读打开，绝不写入），按原始路径 / U 盘相对路径 /
 * 曲名 + 歌手 + 时长定位音频文件；用于解决只识别到标题或外接盘换盘符时找不到文件的问题。
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const INDEX_TTL_MS = 30 * 1000;

function normText(v) {
  return String(v || '').toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[\s_\-—.–·/\\()[\]（）【】]+/g, '');
}

function normalizePath(p) {
  let s = String(p || '').trim().replace(/\\/g, '/');
  if (!s) return '';
  return s.replace(/\/{2,}/g, '/');
}

function isFile(p) {
  try { return !!p && fs.statSync(p).isFile(); } catch { return false; }
}

function candidateRoots() {
  const roots = [];
  const seen = new Set();
  const add = r => {
    const v = String(r || '').replace(/\\/g, '/').replace(/\/+$/, '') + '/';
    const k = v.toLowerCase();
    if (!seen.has(k)) { seen.add(k); roots.push(v); }
  };
  if (process.platform === 'win32') {
    const sys = process.env.SystemDrive ? process.env.SystemDrive.replace(/\//g, '') + '/' : 'C:/';
    try { if (fs.existsSync(sys)) add(sys); } catch {}
    for (let c = 65; c <= 90; c++) {
      const root = String.fromCharCode(c) + ':/';
      try { if (fs.existsSync(root)) add(root); } catch {}
    }
  } else {
    const homeVol = '/Volumes/';
    try {
      for (const name of fs.readdirSync(homeVol)) {
        if (name === 'Macintosh HD' || name.startsWith('.')) continue;
        const root = homeVol + name + '/';
        try { if (fs.existsSync(root)) add(root); } catch {}
      }
    } catch {}
    add('/');
  }
  return roots;
}

/** 去掉盘符/卷名前缀，得到相对卷根的路径（Serato 的 portable_id 本身就是相对路径） */
function relativeToVolume(p) {
  let s = normalizePath(p);
  if (!s) return '';
  s = s.replace(/^[A-Za-z]:\//, '');
  s = s.replace(/^\/Volumes\/[^/]+\//, '');
  s = s.replace(/^\/+/, '');
  return s;
}

function resolveAudioPath(storedPath, roots, locationPath) {
  const raw = normalizePath(storedPath);
  const loc = normalizePath(locationPath);
  if (raw && path.isAbsolute(raw) && isFile(raw)) return path.resolve(raw);
  if (loc) {
    const direct = path.isAbsolute(raw) ? raw : normalizePath(loc.replace(/\/+$/, '') + '/' + raw.replace(/^\/+/, ''));
    if (direct && isFile(direct)) return path.resolve(direct);
    // 外接盘（location 是 /Volumes/xxx）换盘符：尝试同卷内相对路径
    const relLoc = relativeToVolume(direct);
    for (const root of (roots || candidateRoots())) {
      const t = root.replace(/\/+$/, '') + '/' + relLoc;
      if (isFile(t)) return path.resolve(t);
    }
  }
  const rel = relativeToVolume(raw);
  if (!rel) return '';
  const bases = [];
  // 同时尝试“根 + 原始相对路径”和“根 + 去掉首段后”的路径，兼容 portable_id 带卷名的情况
  bases.push(rel);
  const seg = rel.split('/');
  if (seg.length > 2 && /^volumes$/i.test(seg[0])) bases.push(seg.slice(2).join('/'));
  for (const root of (roots || candidateRoots())) {
    for (const b of bases) {
      const t = root.replace(/\/+$/, '') + '/' + b;
      if (isFile(t)) return path.resolve(t);
    }
  }
  return '';
}

function scoreEntry(entry, q) {
  if (!entry) return 0;
  const nt = normText(q.title);
  const na = normText(q.artist);
  const et = normText(entry.title);
  const ea = normText(entry.artist || '');
  const en = normText(entry.fileName || path.basename(entry.path || ''));
  let score = 0;
  if (nt) {
    if (et === nt || en === nt) score = 100;
    else if (et && (et.endsWith(nt) || nt.endsWith(et))) score = 75;
    else if (et && et.includes(nt)) score = 60;
  }
  if (!score) return 0;
  if (na && ea) {
    if (ea === na || ea.includes(na) || na.includes(ea)) score += 20;
    else if (entry.title && normText(entry.title).includes(na)) score += 10;
  }
  const qd = Number(q.durationMs) || 0;
  const ed = Number(entry.durationMs) || 0;
  if (qd && ed) {
    const diff = Math.abs(qd - ed);
    if (diff <= 1500) score += 15;
    else if (diff <= 4000) score += 8;
    else if (diff > 12000) score -= 18;
  }
  return score;
}

function rankEntries(entries, q) {
  const list = [];
  for (const e of (entries || [])) {
    const score = scoreEntry(e, q);
    if (score > 0) list.push({ entry: e, score });
  }
  list.sort((a, b) => b.score - a.score);
  return list;
}

function defaultDbCandidates(env, home) {
  const out = [];
  const explicit = String(env.SERATO_LIBRARY_DB || '').trim();
  if (explicit) out.push(explicit);
  if (process.platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    out.push(path.join(local, 'Serato', 'Library', 'master.sqlite'));
    const appdata = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    out.push(path.join(appdata, 'Serato', 'Library', 'master.sqlite'));
  } else if (process.platform === 'darwin') {
    out.push(path.join(home, 'Library', 'Application Support', 'Serato', 'Library', 'master.sqlite'));
    out.push(path.join(home, 'Library', 'Application Support', 'Serato', 'Library', 'root.sqlite'));
  } else {
    out.push(path.join(home, '.serato', 'Library', 'master.sqlite'));
  }
  return [...new Set(out.filter(Boolean))];
}

function createSeratoLibrary(opts = {}) {
  const env = opts.env || process.env;
  const home = opts.home || os.homedir();
  const rootsOverride = opts.roots || null;
  const dbOverride = opts.dbFile || '';
  const state = {
    entries: [],
    byPath: new Map(),
    loadedAt: 0,
    error: '',
    dbFile: '',
    available: false,
    refreshing: false
  };

  function reset() {
    state.entries = [];
    state.byPath = new Map();
    state.error = '';
    state.available = false;
  }

  function pushEntry(e) {
    if (!e || !e.path) return;
    const p = normalizePath(e.path);
    const key = process.platform === 'win32' ? p.toLowerCase() : p;
    if (state.byPath.has(key)) return;
    const item = {
      path: p,
      locationPath: normalizePath(e.locationPath || ''),
      fileName: e.fileName || path.basename(p),
      title: String(e.title || '').trim() || String(e.fileName || path.basename(p)).replace(/\.[^.]+$/, ''),
      artist: String(e.artist || '').trim(),
      durationMs: Number(e.durationMs) || 0,
      bpm: Number(e.bpm) || 0,
      key: String(e.musicKey || '').trim(),
      source: 'serato-master.sqlite'
    };
    state.byPath.set(key, item);
    state.entries.push(item);
  }

  function load() {
    const candidates = dbOverride ? [dbOverride] : defaultDbCandidates(env, home);
    let file = '';
    for (const c of candidates) {
      try { if (fs.statSync(c).isFile()) { file = c; break; } } catch {}
    }
    if (!file) { state.error = '未找到 Serato master.sqlite'; return; }
    state.dbFile = file;
    let DatabaseSync;
    try { ({ DatabaseSync } = require('node:sqlite')); } catch (e) {
      state.error = '当前 Node 版本不支持只读 SQLite（需要 Node 22.5+）';
      return;
    }
    let db = null;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      try { db.exec('PRAGMA busy_timeout = 1500'); } catch {}
      state.available = true;
      let rows = [];
      try {
        rows = db.prepare(
          'SELECT a.portable_id, a.file_name, a.name, a.artist, a.length_ms, a.bpm, a.key AS music_key, a.is_missing, l.path AS location_path ' +
          'FROM asset a LEFT JOIN location l ON l.id = a.location_id ' +
          'WHERE (a.type IS NULL OR a.type = \'\' OR lower(a.type) = \'audio\') AND a.is_missing = 0'
        ).all();
      } catch {
        // 兼容没有 location 表或字段差异的数据库版本
        rows = db.prepare(
          'SELECT portable_id, file_name, name, artist, length_ms, bpm, key AS music_key, is_missing FROM asset WHERE is_missing = 0'
        ).all();
      }
      for (const r of (rows || [])) {
        const portable = normalizePath(r.portable_id || '');
        const locPath = normalizePath(r.location_path || '');
        let full = portable;
        // Serato 的 portable_id 多数相对卷根；若带显式绝对路径前缀则保留
        if (!portable) continue;
        if (locPath && !path.isAbsolute(portable)) full = normalizePath(locPath.replace(/\/+$/, '') + '/' + portable);
        pushEntry({
          path: full,
          locationPath: locPath,
          fileName: r.file_name || '',
          title: r.name || '',
          artist: r.artist || '',
          durationMs: Number(r.length_ms) || (Number(r.length_sec) || 0) * 1000,
          bpm: r.bpm,
          musicKey: r.music_key
        });
      }
      state.error = '';
    } catch (e) {
      state.error = String(e.message || e);
    } finally {
      try { if (db && typeof db.close === 'function') db.close(); } catch {}
    }
  }

  function refresh(force = false) {
    const now = Date.now();
    if (!force && state.loadedAt && now - state.loadedAt < INDEX_TTL_MS) return state;
    if (state.refreshing) return state;
    state.refreshing = true;
    try {
      reset();
      load();
      state.loadedAt = now;
    } finally {
      state.refreshing = false;
    }
    return state;
  }

  function lookup(q = {}) {
    refresh();
    const roots = rootsOverride || candidateRoots();
    const inputFile = normalizePath(q.file);
    if (inputFile) {
      const directKey = process.platform === 'win32' ? inputFile.toLowerCase() : inputFile;
      let direct = state.byPath.get(directKey) || null;
      if (!direct) {
        const rel = relativeToVolume(inputFile).toLowerCase();
        for (const [k, v] of state.byPath) {
          if (relativeToVolume(k).toLowerCase() === rel) { direct = v; break; }
        }
      }
      if (direct) {
        const resolved = resolveAudioPath(direct.path, roots, direct.locationPath);
        return { ...direct, resolvedFile: resolved, exists: !!resolved, matchedBy: 'file' };
      }
      if (isFile(inputFile)) return { path: inputFile, resolvedFile: path.resolve(inputFile), exists: true, matchedBy: 'input-file' };
    }
    const ranked = rankEntries(state.entries, q);
    if (!ranked.length) return null;
    for (const hit of ranked.slice(0, 8)) {
      const e = hit.entry;
      const resolved = resolveAudioPath(e.path, roots, e.locationPath);
      if (resolved) return { ...e, resolvedFile: resolved, exists: true, score: hit.score, matchedBy: 'title' };
      if (hit === ranked[0]) return { ...e, resolvedFile: '', exists: false, score: hit.score, matchedBy: 'title' };
    }
    return null;
  }

  function status() {
    refresh();
    return {
      ready: state.entries.length > 0,
      total: state.entries.length,
      sources: { masterSqlite: state.entries.length },
      masterDbAvailable: state.available,
      masterDbPath: state.dbFile,
      error: state.error,
      updatedAt: state.loadedAt || null
    };
  }

  return { refresh, lookup, status, entries: () => state.entries.slice() };
}

module.exports = {
  createSeratoLibrary,
  resolveAudioPath,
  relativeToVolume,
  scoreEntry,
  rankEntries,
  normText,
  defaultDbCandidates
};