'use strict';
/**
 * 本地歌曲库：扫描目录、索引、搜索、预览
 * 文件：data/library.json
 */
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const { readAudioTags } = require('./audio-tags');

const AUDIO_EXT = new Set(['.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.opus', '.aiff', '.aif', '.wma']);

/** 从文件名 / 目录名推断语言与风格（可在界面手动改，扫描只做初值）。 */
const LANG_RULES = [
  { code: 'yue', re: /粤语|粵語|cantonese|\byue\b|\[yue\]/i },
  { code: 'en', re: /英语|英文|english|\ben\b|\[en\]/i },
  { code: 'mixed', re: /中英|mixed|双语|bilingual/i },
  { code: 'zh', re: /国语|普通话|中文|华语|mandarin|\bzh\b|\[zh\]/i }
];
const STYLE_RULES = [
  { name: '电音', re: /电音|电音现场|edm|electro|house|techno|trance|dubstep|电子/i },
  { name: '嘻哈', re: /嘻哈|说唱|rap|hiphop|hip-hop|trap/i },
  { name: '流行', re: /流行|pop|华语流行/i },
  { name: '摇滚', re: /摇滚|rock|metal|朋克/i },
  { name: '民谣', re: /民谣|folk|民乐|古风/i },
  { name: '国潮', re: /国潮|国风|新春|贺岁|古典|戏曲/i },
  { name: '爵士', re: /爵士|jazz|blues|蓝调/i },
  { name: 'R&B', re: /rnb|r&b|soul|灵魂/i },
  { name: '舞曲', re: /舞曲|dance|disco|remix|串烧/i }
];

function inferLanguage(text) {
  const s = String(text || '');
  for (const r of LANG_RULES) if (r.re.test(s)) return r.code;
  return '';
}
function inferStyle(text) {
  const s = String(text || '');
  for (const r of STYLE_RULES) if (r.re.test(s)) return r.name;
  return '';
}

function makeStore(dataDir) {
  const ROOT = path.resolve(dataDir);
  const FILE = path.join(ROOT, 'library.json');
  fs.mkdirSync(ROOT, { recursive: true });

  function read() {
    try {
      const s = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      if (Array.isArray(s.items)) return s;
    } catch {}
    return { roots: [], items: [] };
  }
  function write(s) {
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
  }

  function idFor(file) {
    return crypto.createHash('sha1').update(path.resolve(file)).digest('hex').slice(0, 16);
  }

  const SKIP_DIRS = new Set(['$recycle.bin', 'system volume information', 'recycler', 'node_modules', '.git', '.trashes', '.spotlight-v100', '.fseventsd', 'msocache', 'windows', 'program files', 'program files (x86)', 'appdata']);

  function walk(dir, out, depth = 0) {
    if (depth > 10 || out.length > 50000) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        // 外接盘根目录常混有回收站/系统目录，跳过避免白扫和权限报错
        if (SKIP_DIRS.has(e.name.toLowerCase())) continue;
        walk(p, out, depth + 1);
      } else if (e.isFile() && AUDIO_EXT.has(path.extname(e.name).toLowerCase())) out.push(p);
    }
  }

  function rootKey(root) {
    let s = String(root || '').trim();
    if (!s) return '';
    try { s = path.resolve(s); } catch {}
    if (process.platform === 'win32') s = s.toLowerCase();
    return s.replace(/[\\/]+$/, '') || s;
  }

  function cleanRoot(root) {
    let s = String(root || '').trim();
    if (s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'"))) {
      s = s.slice(1, -1).trim();
    }
    if (!s || !path.isAbsolute(s)) throw new Error('请填写绝对路径');
    let abs;
    try { abs = path.resolve(s); } catch { throw new Error('目录路径无效'); }
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new Error('目录不存在');
    return abs;
  }

  function dedupeRoots(input) {
    const out = [];
    const seen = new Set();
    for (const raw of (Array.isArray(input) ? input : [])) {
      const s = String(raw || '').trim();
      const k = rootKey(s);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(s);
    }
    return out;
  }

  /** 扫描偏好：外接 U 盘 / 移动硬盘默认自动检测并扫描进曲库 */
  function getPrefs() {
    const s = read();
    const p = (s.prefs && typeof s.prefs === 'object') ? s.prefs : {};
    return { autoDetectExternal: p.autoDetectExternal !== false };
  }
  function setPrefs(patch = {}) {
    const s = read();
    const next = { ...getPrefs() };
    if (typeof patch.autoDetectExternal === 'boolean') next.autoDetectExternal = patch.autoDetectExternal;
    s.prefs = next;
    if (!Array.isArray(s.roots)) s.roots = [];
    if (!Array.isArray(s.items)) s.items = [];
    write(s);
    return next;
  }

  function getRoots() {
    return dedupeRoots(read().roots);
  }

  /** 只记住曲库文件夹位置（不扫描），已保存过则不会重复写入。 */
  function rememberRoot(root) {
    const abs = cleanRoot(root);
    const s = read();
    const roots = dedupeRoots(s.roots);
    const k = rootKey(abs);
    const hit = roots.findIndex(r => rootKey(r) === k);
    if (hit >= 0) roots[hit] = abs;
    else roots.push(abs);
    s.roots = roots;
    write(s);
    return roots;
  }

  function scan(root) {
    const rootAbs = cleanRoot(root);
    const files = [];
    walk(rootAbs, files);
    const s = read();
    if (!Array.isArray(s.roots)) s.roots = [];
    if (!Array.isArray(s.items)) s.items = [];
    const rootK = rootKey(rootAbs);
    const roots = dedupeRoots(s.roots);
    const rootIdx = roots.findIndex(r => rootKey(r) === rootK);
    if (rootIdx >= 0) roots[rootIdx] = rootAbs;
    else roots.push(rootAbs);
    s.roots = roots;
    let added = 0;
    const now = Date.now();
    const byId = new Map(s.items.map(x => [x && x.id, x]));
    for (const file of files) {
      let stat = null;
      try { stat = fs.statSync(file); } catch { continue; } // 扫描期间被拔盘/删除的文件直接跳过，不中断整次扫描
      if (!stat || !stat.isFile()) continue;
      const id = idFor(file);
      const old = byId.get(id);
      if (old) {
        const changed = stat.size !== old.size || Math.abs((stat.mtimeMs || 0) - (old.mtime || 0)) > 1000;
        if (stat.size !== old.size) old.size = stat.size;
        if (Math.abs((stat.mtimeMs || 0) - (old.mtime || 0)) > 1000) old.mtime = stat.mtimeMs;
        // 老索引没有音频标签（或文件变了）时补读一次，随机文件名歌曲才能按曲名/歌手匹配
        if (changed || (!old.title && !old.artist)) {
          const tags = readAudioTags(file);
          if (tags.title) old.title = tags.title.slice(0, 240);
          if (tags.artist) old.artist = tags.artist.slice(0, 160);
          if (tags.album) old.album = tags.album.slice(0, 160);
        }
        continue;
      }
      const folder = path.dirname(path.resolve(file));
      const hint = `${path.basename(file)} ${path.basename(folder)}`;
      const tags = readAudioTags(file);
      const item = {
        id,
        path: file,
        name: path.basename(file),
        title: tags.title ? tags.title.slice(0, 240) : '',
        artist: tags.artist ? tags.artist.slice(0, 160) : '',
        album: tags.album ? tags.album.slice(0, 160) : '',
        ext: path.extname(file).toLowerCase(),
        size: stat.size,
        mtime: stat.mtimeMs,
        addedAt: now,
        status: 'new',
        language: inferLanguage(hint),
        style: folder === rootAbs ? (inferStyle(hint) || '') : (inferStyle(path.basename(folder)) || path.basename(folder).slice(0, 40)),
        durationMs: 0,
        bpm: 0,
        musicalKey: ''
      };
      s.items.push(item);
      byId.set(id, item);
      added++;
    }
    write(s);
    return { roots: s.roots, scanned: files.length, added, total: s.items.length };
  }

  async function walkAsync(dir, out, depth = 0, lastYield = { t: Date.now() }) {
    if (depth > 10 || out.length > 50000) return;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name.toLowerCase())) continue;
        await walkAsync(p, out, depth + 1, lastYield);
      } else if (e.isFile() && AUDIO_EXT.has(path.extname(e.name).toLowerCase())) out.push(p);
      if (Date.now() - lastYield.t > 12) {
        await new Promise(r => setImmediate(r));
        lastYield.t = Date.now();
      }
    }
  }

  const nextTick = () => new Promise(r => setImmediate(r));

  /**
   * 异步扫描：目录遍历、stat 与标签读取分阶段让出事件循环，
   * 避免扫描 U 盘 / 大曲库时阻塞 Electron 主进程导致界面卡死。
   */
  async function doScanAsync(root) {
    const rootAbs = cleanRoot(root);
    const files = [];
    await walkAsync(rootAbs, files);
    const entries = [];
    let lastYield = Date.now();
    for (const file of files) {
      let stat = null;
      try { stat = await fsp.stat(file); } catch { continue; }
      if (!stat || !stat.isFile()) continue;
      entries.push({ file, stat });
      if (Date.now() - lastYield > 12) { await nextTick(); lastYield = Date.now(); }
    }
    // 先按当前快照判断哪些文件需要读标签；读标签阶段只读不写，不会覆盖并发修改
    const snap = read();
    const oldById = new Map((Array.isArray(snap.items) ? snap.items : []).map(x => [x && x.id, x]));
    const tagById = new Map();
    let lastTagYield = Date.now();
    for (const ent of entries) {
      const id = idFor(ent.file);
      const old = oldById.get(id);
      const changed = old && (ent.stat.size !== old.size || Math.abs((ent.stat.mtimeMs || 0) - (old.mtime || 0)) > 1000);
      const needTags = !old || changed || (!old.title && !old.artist);
      if (needTags) tagById.set(id, readAudioTags(ent.file));
      if (Date.now() - lastTagYield > 12) { await nextTick(); lastTagYield = Date.now(); }
    }
    // 应用阶段一次性同步写回，避免和并发更新交错覆盖
    const s = read();
    if (!Array.isArray(s.roots)) s.roots = [];
    if (!Array.isArray(s.items)) s.items = [];
    const rootK = rootKey(rootAbs);
    const roots = dedupeRoots(s.roots);
    const rootIdx = roots.findIndex(r => rootKey(r) === rootK);
    if (rootIdx >= 0) roots[rootIdx] = rootAbs;
    else roots.push(rootAbs);
    s.roots = roots;
    let added = 0;
    const now = Date.now();
    const byId = new Map(s.items.map(x => [x && x.id, x]));
    for (const ent of entries) {
      const { file, stat } = ent;
      const id = idFor(file);
      const old = byId.get(id);
      if (old) {
        const changed = stat.size !== old.size || Math.abs((stat.mtimeMs || 0) - (old.mtime || 0)) > 1000;
        if (stat.size !== old.size) old.size = stat.size;
        if (Math.abs((stat.mtimeMs || 0) - (old.mtime || 0)) > 1000) old.mtime = stat.mtimeMs;
        if (changed || (!old.title && !old.artist)) {
          const tags = tagById.get(id) || {};
          if (tags.title) old.title = tags.title.slice(0, 240);
          if (tags.artist) old.artist = tags.artist.slice(0, 160);
          if (tags.album) old.album = tags.album.slice(0, 160);
        }
        continue;
      }
      const folder = path.dirname(path.resolve(file));
      const hint = `${path.basename(file)} ${path.basename(folder)}`;
      const tags = tagById.get(id) || {};
      const item = {
        id,
        path: file,
        name: path.basename(file),
        title: tags.title ? tags.title.slice(0, 240) : '',
        artist: tags.artist ? tags.artist.slice(0, 160) : '',
        album: tags.album ? tags.album.slice(0, 160) : '',
        ext: path.extname(file).toLowerCase(),
        size: stat.size,
        mtime: stat.mtimeMs,
        addedAt: now,
        status: 'new',
        language: inferLanguage(hint),
        style: folder === rootAbs ? (inferStyle(hint) || '') : (inferStyle(path.basename(folder)) || path.basename(folder).slice(0, 40)),
        durationMs: 0,
        bpm: 0,
        musicalKey: ''
      };
      s.items.push(item);
      byId.set(id, item);
      added++;
    }
    write(s);
    return { roots: s.roots, scanned: files.length, added, total: s.items.length };
  }

  let scanChain = Promise.resolve();
  function scanAsync(root) {
    const run = scanChain.then(() => doScanAsync(root));
    scanChain = run.catch(() => {});
    return run;
  }

  /**
   * 列表 + 筛选：q 关键字；status: new|recognized|error；language: zh|en|yue|mixed|none；
   * style: 风格名或 none（未分类）。兼容旧调用 list('keyword')。
   */
  function list(filter = '') {
    const f = typeof filter === 'string' ? { q: filter } : (filter || {});
    const query = String(f.q || '').trim().toLowerCase();
    const status = String(f.status || '').trim();
    const language = String(f.language || '').trim();
    const style = String(f.style || '').trim();
    return read().items
      .map(x => {
        // 老数据没有风格 / 语言时，用文件名和目录名做一次轻量推断（不落盘，用户手动标记优先）
        if (!x.style || !x.language) {
          const hint = `${x.name || ''} ${path.basename(path.dirname(x.path || ''))}`;
          if (!x.language) x.language = inferLanguage(hint);
          if (!x.style) x.style = inferStyle(hint);
        }
        return { ...x, status: x.status || (x.projectId ? 'recognized' : 'new') };
      })
      .filter(x => {
        if (query && !x.name.toLowerCase().includes(query) && !x.path.toLowerCase().includes(query) &&
            !String(x.title || '').toLowerCase().includes(query) &&
            !String(x.artist || '').toLowerCase().includes(query) &&
            !String(x.style || '').toLowerCase().includes(query)) return false;
        if (status && status !== 'all' && x.status !== status) return false;
        if (language && language !== 'all') {
          if (language === 'none' ? !!x.language : (x.language || '') !== language) return false;
        }
        if (style && style !== 'all') {
          if (style === 'none' ? !!(x.style || '').trim() : (x.style || '') !== style) return false;
        }
        return true;
      })
      .sort((a, b) => b.addedAt - a.addedAt);
  }

  /** 曲库里实际出现过的风格 / 语言统计，供筛选下拉和批量准备使用。 */
  function facets() {
    const items = read().items;
    const styles = new Map();
    const languages = new Map();
    const statuses = new Map();
    for (const x of items) {
      const st = x.style || '未分类';
      styles.set(st, (styles.get(st) || 0) + 1);
      const lg = x.language || '未标';
      languages.set(lg, (languages.get(lg) || 0) + 1);
      const s = x.status || (x.projectId ? 'recognized' : 'new');
      statuses.set(s, (statuses.get(s) || 0) + 1);
    }
    return {
      styles: [...styles].map(([name, count]) => ({ name, count })),
      languages: [...languages].map(([code, count]) => ({ code, count })),
      statuses: [...statuses].map(([status, count]) => ({ status, count }))
    };
  }

  /** 批量写风格 / 语言 / 状态，返回更新后的条目。 */
  function updateMany(ids, patch = {}) {
    const wanted = new Set((Array.isArray(ids) ? ids : []).map(String));
    if (!wanted.size) return [];
    const s = read();
    const updated = [];
    for (const item of s.items) {
      if (!wanted.has(item.id)) continue;
      const next = {};
      if (typeof patch.language === 'string') next.language = patch.language === 'none' ? '' : patch.language;
      if (typeof patch.style === 'string') next.style = patch.style === 'none' ? '' : patch.style;
      if (typeof patch.status === 'string' && ['new', 'recognized', 'error'].includes(patch.status)) next.status = patch.status;
      Object.assign(item, next);
      updated.push(item);
    }
    write(s);
    return updated;
  }

  function get(id) {
    return read().items.find(x => x.id === id) || null;
  }

  function remove(id) {
    const s = read();
    const n = s.items.length;
    s.items = s.items.filter(x => x.id !== id);
    write(s);
    return s.items.length < n;
  }

  /**
   * 上传识别成功后直接写入曲库：按路径 / sha256 去重；
   * 若命中已扫描的同一文件（sha256 相同）则把该条目标记为已识别，避免产生重复歌曲。
   */
  function ensureUploadedSong(input = {}) {
    const filePath = input.path ? path.resolve(String(input.path)) : '';
    if (!filePath) throw new Error('缺少音频路径');
    const s = read();
    const now = Date.now();
    let stat = null;
    try { stat = fs.statSync(filePath); } catch {}
    const sha = typeof input.sha256 === 'string' ? input.sha256 : '';
    const name = String(input.name || path.basename(filePath)).slice(0, 240);
    const ext = (path.extname(filePath) || path.extname(name) || '').toLowerCase();
    const language = typeof input.language === 'string' ? input.language : '';
    const hint = `${name} ${path.basename(path.dirname(filePath))}`;
    const style = typeof input.style === 'string' ? input.style : (inferStyle(hint) || '');

    let item = s.items.find(x => x.path && path.resolve(x.path) === filePath);
    if (!item && sha) item = s.items.find(x => x.sha256 && x.sha256 === sha);

    if (!item) {
      item = {
        id: idFor(filePath),
        path: filePath,
        name,
        ext,
        size: stat ? stat.size : Number(input.size) || 0,
        mtime: stat ? stat.mtimeMs : now,
        addedAt: now,
        status: 'recognized',
        language: language || inferLanguage(hint),
        style,
        durationMs: Math.max(0, Number(input.durationMs) || 0),
        bpm: 0,
        musicalKey: '',
        projectId: String(input.projectId || ''),
        sha256: sha,
        audioId: String(input.audioId || ''),
        source: 'upload',
        recognizedAt: now
      };
      s.items.push(item);
    } else {
      item.status = 'recognized';
      item.lastError = '';
      if (input.projectId) item.projectId = String(input.projectId);
      if (sha) item.sha256 = sha;
      if (input.audioId) item.audioId = String(input.audioId);
      if (Number(input.durationMs) > 0) item.durationMs = Number(input.durationMs);
      if (language) item.language = language;
      else if (!item.language) item.language = inferLanguage(hint);
      if (!item.style && style) item.style = style;
      if (!item.name) item.name = name;
      item.recognizedAt = now;
      item.source = item.source || 'upload';
    }
    write(s);
    return { ...item, status: item.status || 'recognized' };
  }

  function update(id, patch) {
    const s = read();
    const item = s.items.find(x => x.id === id);
    if (!item) return null;
    if (!patch || typeof patch !== 'object') return item;
    const textFields = ['projectId', 'status', 'language', 'style', 'sha256', 'lastError', 'audioId'];
    for (const key of textFields) {
      if (typeof patch[key] === 'string') item[key] = patch[key].slice(0, key === 'lastError' ? 300 : 80);
    }
    for (const key of ['durationMs', 'bpm']) {
      if (Number.isFinite(Number(patch[key]))) item[key] = Math.max(0, Number(patch[key]));
    }
    if (typeof patch.musicalKey === 'string') item.musicalKey = patch.musicalKey.slice(0, 20);
    if (Number.isFinite(Number(patch.recognizedAt))) item.recognizedAt = Number(patch.recognizedAt);
    write(s);
    return item;
  }

  return { FILE, scan, scanAsync, rememberRoot, getRoots, getPrefs, setPrefs, rootKey, list, facets, updateMany, get, update, remove, ensureUploadedSong, AUDIO_EXT, inferLanguage, inferStyle };
}

module.exports = { makeStore, AUDIO_EXT, inferLanguage, inferStyle };