'use strict';
/**
 * rekordbox 曲库定位（只读）。
 * 优先直接读取 rekordbox 6/7 的 master.db（通过 rbox-js 解密读取）；
 * 其次读取外接盘/OneLibrary 的 exportLibrary.db、以及手动导出的 rekordbox XML。
 * 只做目录索引和音频文件路径解析，不修改 rekordbox 数据库。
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

function isFile(p) {
  try { return !!p && fs.statSync(p).isFile(); } catch { return false; }
}

function normalizePath(p) {
  let s = String(p || '').trim().replace(/\\/g, '/');
  if (!s) return '';
  s = s.replace(/\/{2,}/g, '/');
  return s;
}

function joinRekordboxPath(folderPath, fileName) {
  const folder = normalizePath(folderPath);
  const name = String(fileName || '').trim().replace(/\\/g, '/');
  if (!folder) return name;
  if (!name) return folder;
  const base = folder.split('/').pop() || '';
  if (base.toLowerCase() === name.toLowerCase()) return folder;
  if (/\.(mp3|m4a|aac|wav|flac|aiff?|ogg|mp4|mov|mkv|webm)$/i.test(folder) && !/\.[a-z0-9]{2,5}$/i.test(name)) return folder;
  return folder.replace(/\/+$/, '') + '/' + name.replace(/^\/+/, '');
}

function candidateRoots() {
  const roots = [];
  if (process.platform === 'win32') {
    for (let c = 65; c <= 90; c++) {
      const root = String.fromCharCode(c) + ':/';
      try { if (fs.existsSync(root)) roots.push(root); } catch {}
    }
  } else {
    try {
      for (const name of fs.readdirSync('/Volumes')) {
        if (name === 'Macintosh HD') continue;
        const root = '/Volumes/' + name + '/';
        try { if (fs.existsSync(root)) roots.push(root); } catch {}
      }
    } catch {}
    roots.push('/');
  }
  return roots;
}

function relativeToVolume(p) {
  const s = normalizePath(p);
  let m;
  if ((m = /^[A-Za-z]:\/(.*)$/.exec(s))) return m[1];
  if ((m = /^\/Volumes\/[^/]+\/(.*)$/.exec(s))) return m[1];
  return s.replace(/^\/+/, '');
}

function resolveAudioPath(storedPath, roots) {
  const s = normalizePath(storedPath);
  if (!s) return '';
  if (isFile(s)) return path.resolve(s);
  // 外接盘/U 盘换盘符：保留卷内相对路径，在当前可用卷上寻找同名文件。
  const rel = relativeToVolume(s);
  if (!rel) return '';
  const tries = [];
  for (const root of (roots || candidateRoots())) {
    tries.push(root.replace(/\/+$/, '') + '/' + rel.replace(/^\/+/, ''));
  }
  if (process.platform === 'win32') {
    for (const t of tries) {
      try { if (fs.existsSync(t) && fs.statSync(t).isFile()) return path.resolve(t); } catch {}
    }
  } else {
    for (const t of tries) {
      try { if (fs.existsSync(t) && fs.statSync(t).isFile()) return path.resolve(t); } catch {}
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
  let titleScore = 0;
  if (nt) {
    if (et === nt || en === nt) titleScore = 100;
    else if (et && (et.endsWith(nt) || nt.endsWith(et))) titleScore = 75;
    else if (et && et.includes(nt)) titleScore = 60;
  }
  if (!titleScore) return 0;
  if (na && ea) {
    if (ea === na || ea.includes(na) || na.includes(ea)) titleScore += 20;
    else if (entry.title && normText(entry.title).includes(na)) titleScore += 10;
  }
  const qd = Number(q.durationMs) || 0;
  const ed = Number(entry.durationMs) || 0;
  if (qd && ed) {
    const diff = Math.abs(qd - ed);
    if (diff <= 1500) titleScore += 15;
    else if (diff <= 4000) titleScore += 8;
    else if (diff > 12000) titleScore -= 18;
  }
  return titleScore;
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

function parseRekordboxXml(xmlText) {
  const out = [];
  const text = String(xmlText || '');
  const re = /<TRACK\b([^>]*?)\/?>/gi;
  let m;
  while ((m = re.exec(text))) {
    const attrs = m[1] || '';
    const get = (name) => {
      const r = new RegExp('\\b' + name + '="([^"]*)"', 'i').exec(attrs);
      if (!r) return '';
      return r[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    };
    const loc = get('Location');
    if (!loc) continue;
    let file = loc;
    try {
      file = decodeURIComponent(loc.replace(/^file:\/\/localhost\//i, '/').replace(/^file:\/\//i, ''));
      if (process.platform === 'win32' && /^\/[A-Za-z]:\//.test(file)) file = file.slice(1);
    } catch {}
    out.push({
      title: get('Name') || path.basename(file).replace(/\.[^.]+$/, ''),
      artist: get('Artist') || '',
      fileName: path.basename(file),
      path: normalizePath(file),
      durationMs: Math.round((Number(get('TotalTime')) || 0) * 1000),
      source: 'rekordbox-xml'
    });
  }
  return out;
}

function createRekordboxLibrary(opts = {}) {
  const env = opts.env || process.env;
  const home = opts.home || os.homedir();
  const rootsOverride = opts.roots || null;
  const state = {
    entries: [],
    byPath: new Map(),
    loadedAt: 0,
    error: '',
    sources: { masterDb: 0, oneLibrary: 0, xml: 0 },
    masterDbAvailable: false,
    refreshing: false
  };

  function reset() {
    state.entries = [];
    state.byPath = new Map();
    state.error = '';
    state.sources = { masterDb: 0, oneLibrary: 0, xml: 0 };
    state.masterDbAvailable = false;
  }

  function pushEntry(e) {
    if (!e || !e.path) return;
    const p = normalizePath(e.path);
    const key = process.platform === 'win32' ? p.toLowerCase() : p;
    if (state.byPath.has(key)) return;
    const item = {
      path: p,
      fileName: e.fileName || path.basename(p),
      title: String(e.title || '').trim() || path.basename(p).replace(/\.[^.]+$/, ''),
      artist: String(e.artist || '').trim(),
      durationMs: Number(e.durationMs) || 0,
      source: e.source || ''
    };
    state.byPath.set(key, item);
    state.entries.push(item);
  }

  function loadMasterDb() {
    let MasterDb;
    try { ({ MasterDb } = require('rbox-js')); } catch (e) { state.error = 'rbox-js 不可用：' + e.message; return; }
    const explicit = String(env.REKORDBOX_MASTER_DB || '').trim();
    let db = null;
    try {
      db = explicit ? new MasterDb(explicit) : MasterDb.open();
      state.masterDbAvailable = true;
      const rows = typeof db.getContentsWithRelations === 'function' ? db.getContentsWithRelations() : db.getContents();
      for (const row of rows || []) {
        const c = row && row.content ? row.content : row;
        if (!c) continue;
        const fileName = String(c.fileNameL || c.fileNameS || '').trim();
        const stored = joinRekordboxPath(c.folderPath || c.orgFolderPath || '', fileName);
        const artist = (row && row.artist && row.artist.name) || '';
        pushEntry({
          path: stored,
          fileName: fileName || path.basename(stored),
          title: c.title || '',
          artist,
          durationMs: Math.round((Number(c.length) || 0) * 1000),
          source: 'master.db'
        });
        state.sources.masterDb++;
      }
    } catch (e) {
      state.error = String(e.message || e);
    } finally {
      try { if (db && typeof db.close === 'function') db.close(); } catch {}
    }
  }

  function loadOneLibrary() {
    let OneLibrary;
    try { ({ OneLibrary } = require('rbox-js')); } catch { return; }
    const files = [];
    const explicit = String(env.REKORDBOX_ONELIB_DB || '').trim();
    if (explicit) {
      try {
        const st = fs.statSync(explicit);
        if (st.isDirectory()) files.push(path.join(explicit, 'exportLibrary.db'));
        else files.push(explicit);
      } catch {}
    }
    for (const root of (rootsOverride || candidateRoots())) {
      const f = path.join(root, 'PIONEER', 'rekordbox', 'exportLibrary.db');
      try { if (fs.statSync(f).isFile()) files.push(f); } catch {}
    }
    const seen = new Set();
    for (const f of files) {
      const key = process.platform === 'win32' ? f.toLowerCase() : f;
      if (seen.has(key)) continue;
      seen.add(key);
      let db = null;
      try {
        db = OneLibrary.fromPath(f);
        const tracks = db.getTracks ? db.getTracks() : db.getContents();
        for (const t of tracks || []) {
          const p = normalizePath(t.path || '');
          if (!p) continue;
          pushEntry({
            path: p,
            fileName: t.fileName || path.basename(p),
            title: t.title || '',
            artist: t.artist || t.artistName || '',
            durationMs: Math.round((Number(t.length) || 0) * 1000),
            source: 'exportLibrary.db'
          });
          state.sources.oneLibrary++;
        }
      } catch (e) {
        if (!state.error) state.error = 'OneLibrary 读取失败：' + e.message;
      } finally {
        try { if (db && typeof db.close === 'function') db.close(); } catch {}
      }
    }
  }

  function loadXml() {
    const candidates = [];
    const explicit = String(env.REKORDBOX_XML || '').trim();
    if (explicit) candidates.push(explicit);
    else {
      candidates.push(path.join(home, 'Documents', 'rekordbox.xml'));
      candidates.push(path.join(home, 'Music', 'rekordbox.xml'));
      candidates.push(path.join(home, 'Desktop', 'rekordbox.xml'));
    }
    for (const f of candidates) {
      try {
        if (!fs.statSync(f).isFile()) continue;
        const list = parseRekordboxXml(fs.readFileSync(f, 'utf8'));
        for (const e of list) { pushEntry(e); state.sources.xml++; }
        break;
      } catch {}
    }
  }

  function refresh(force = false) {
    const now = Date.now();
    if (!force && state.loadedAt && now - state.loadedAt < INDEX_TTL_MS) return state;
    if (state.refreshing) return state;
    state.refreshing = true;
    try {
      reset();
      loadMasterDb();
      loadOneLibrary();
      loadXml();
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
      const key = process.platform === 'win32' ? inputFile.toLowerCase() : inputFile;
      const direct = state.byPath.get(key);
      if (direct) {
        const resolved = resolveAudioPath(direct.path, roots);
        return { ...direct, resolvedFile: resolved, exists: !!resolved, matchedBy: 'file' };
      }
      if (isFile(inputFile)) return { ...(direct || {}), path: inputFile, resolvedFile: path.resolve(inputFile), exists: true, matchedBy: 'input-file' };
    }
    const ranked = rankEntries(state.entries, q);
    if (!ranked.length) return null;
    for (const hit of ranked.slice(0, 8)) {
      const e = hit.entry;
      const resolved = resolveAudioPath(e.path, roots);
      if (resolved) return { ...e, resolvedFile: resolved, exists: true, score: hit.score, matchedBy: 'title' };
      // 曲库有这首歌但文件不在线：仅在没有其他候选文件时返回，供上层给出“曲库有但文件缺失”的提示。
      if (hit === ranked[0]) return { ...e, resolvedFile: '', exists: false, score: hit.score, matchedBy: 'title' };
    }
    return null;
  }

  function status() {
    refresh();
    return {
      ready: state.entries.length > 0,
      total: state.entries.length,
      sources: { ...state.sources },
      masterDbAvailable: state.masterDbAvailable,
      error: state.error,
      updatedAt: state.loadedAt || null
    };
  }

  return { refresh, lookup, status, entries: () => state.entries.slice() };
}

module.exports = {
  createRekordboxLibrary,
  resolveAudioPath,
  joinRekordboxPath,
  parseRekordboxXml,
  rankEntries,
  normText
};