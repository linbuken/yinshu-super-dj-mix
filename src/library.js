'use strict';
/**
 * 本地歌曲库：扫描目录、索引、搜索、预览
 * 文件：data/library.json
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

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

  function walk(dir, out, depth = 0) {
    if (depth > 8 || out.length > 20000) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, out, depth + 1);
      else if (e.isFile() && AUDIO_EXT.has(path.extname(e.name).toLowerCase())) out.push(p);
    }
  }

  function scan(root) {
    if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('请填写绝对路径');
    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error('目录不存在');
    const files = [];
    walk(root, files);
    const s = read();
    if (!s.roots.includes(root)) s.roots.push(root);
    let added = 0;
    const now = Date.now();
    const rootAbs = path.resolve(root);
    for (const file of files) {
      const stat = fs.statSync(file);
      const id = idFor(file);
      if (s.items.some(x => x.id === id)) continue;
      const folder = path.dirname(path.resolve(file));
      const hint = `${path.basename(file)} ${path.basename(folder)}`;
      s.items.push({
        id,
        path: file,
        name: path.basename(file),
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
      });
      added++;
    }
    write(s);
    return { roots: s.roots, scanned: files.length, added, total: s.items.length };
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
    const textFields = ['projectId', 'status', 'language', 'style', 'sha256', 'lastError'];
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

  return { FILE, scan, list, facets, updateMany, get, update, remove, ensureUploadedSong, AUDIO_EXT, inferLanguage, inferStyle };
}

module.exports = { makeStore, AUDIO_EXT, inferLanguage, inferStyle };