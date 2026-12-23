'use strict';
/**
 * 现场歌词「本曲偏移」持久化。
 *
 * 目标软件允许在现场按单曲校准歌词偏移（提前/延后 0.1 秒），并按歌曲记住；
 * 另有一个全局偏移。这里负责单曲偏移的本地持久化与多标识查找：
 * - 优先按 projectId 关联；
 * - 没有 projectId（例如读盘软件只给了文件/曲名）时，允许通过 trackKey / 文件路径 / 曲名+歌手 命中同一条记录；
 * - 后续同一首歌在识别/绑定后补出 projectId，也能继续沿用之前的单曲偏移。
 *
 * 存储：<dataDir>/live-offsets.json
 */
const fs = require('node:fs');
const path = require('node:path');

const MIN_OFFSET_MS = -3000;
const MAX_OFFSET_MS = 3000;
const MAX_ITEMS = 2000;

function cleanText(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
}

function normKeyText(v) {
  return cleanText(v).toLowerCase().replace(/[\s_\-—.–·/\\()[\]（）【】]+/g, '');
}

function normFile(v) {
  const s = cleanText(v);
  if (!s) return '';
  try {
    const resolved = path.isAbsolute(s) ? s : path.resolve(s);
    const lower = resolved.toLowerCase();
    return process.platform === 'win32' ? lower : lower;
  } catch {
    return s.toLowerCase();
  }
}

function clampOffset(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error('offsetMs 必须是数字');
  // 以 10ms 为最小粒度，避免浮点秒数换算造成脏数据
  const rounded = Math.round(n / 10) * 10;
  return Math.max(MIN_OFFSET_MS, Math.min(MAX_OFFSET_MS, rounded));
}

function primaryKey(input) {
  const projectId = cleanText(input && input.projectId);
  if (projectId) return 'p:' + projectId;
  const trackKey = cleanText(input && input.trackKey);
  if (trackKey) return 'k:' + trackKey;
  const file = normFile(input && input.file);
  if (file) return 'f:' + file;
  const text = normKeyText(input && input.title) + '|' + normKeyText(input && input.artist);
  if (text !== '|') return 't:' + text;
  return '';
}

function makeLiveOffsets(dataDir) {
  const dir = dataDir || path.join(process.cwd(), 'data');
  const file = path.join(dir, 'live-offsets.json');
  let cache = null;

  function readAll() {
    if (cache) return cache;
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { raw = null; }
    const items = raw && raw.items && typeof raw.items === 'object' ? raw.items : {};
    cache = { version: 1, items };
    return cache;
  }

  function saveAll(all) {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(all, null, 2));
      fs.renameSync(tmp, file);
    } catch {}
  }

  function matches(rec, input) {
    if (!rec || !input) return false;
    const ip = cleanText(input.projectId), rp = cleanText(rec.projectId);
    const ik = cleanText(input.trackKey), rk = cleanText(rec.trackKey);
    const inf = normFile(input.file), rf = normFile(rec.file);
    // 两边都有强标识（projectId / trackKey / 文件路径）且不一致时，禁止用曲名兜底串到别的歌。
    if (ip && rp && ip !== rp) return false;
    if (ik && rk && ik !== rk) return false;
    if (inf && rf && inf !== rf) return false;
    if (ip && ip === rp) return true;
    if (ik && ik === rk) return true;
    if (inf && inf === rf) return true;
    // 查询带了 projectId/文件路径，而记录只有其它强标识、且没有同项可核对：
    // 不允许再按曲名兜底，避免同名歌曲串偏移。
    if ((inf || ip) && (rf || rp || rk)) return false;
    const it = normKeyText(input.title), ia = normKeyText(input.artist);
    const rt = normKeyText(rec.title), ra = normKeyText(rec.artist);
    if (it && rt && it === rt && (!ia || !ra || ia === ra)) return true;
    return false;
  }

  function findRecord(all, input) {
    const k = primaryKey(input);
    let rec = k && all.items[k] ? all.items[k] : null;
    if (rec) return { key: k, rec };
    for (const [key, r] of Object.entries(all.items)) {
      if (matches(r, input)) return { key, rec: r };
    }
    return { key: k, rec: null };
  }

  function get(input) {
    const all = readAll();
    const hit = findRecord(all, input || {});
    const offsetMs = hit.rec ? Number(hit.rec.offsetMs) || 0 : 0;
    return {
      key: hit.key || '',
      offsetMs,
      updatedAt: hit.rec ? Number(hit.rec.updatedAt) || 0 : 0,
      found: !!hit.rec
    };
  }

  function set(input, offsetMs) {
    const inp = input || {};
    const offset = clampOffset(offsetMs);
    const k = primaryKey(inp);
    if (!k) throw new Error('缺少歌曲标识，无法保存本曲偏移');
    const all = readAll();
    const hit = findRecord(all, inp);
    const prev = hit.rec || {};
    const rec = {
      ...prev,
      projectId: cleanText(inp.projectId) || prev.projectId || '',
      trackKey: cleanText(inp.trackKey) || prev.trackKey || '',
      file: cleanText(inp.file) || prev.file || '',
      title: cleanText(inp.title) || prev.title || '',
      artist: cleanText(inp.artist) || prev.artist || '',
      offsetMs: offset,
      updatedAt: Date.now()
    };
    // 若别名查询命中旧键而当前主键不同，迁移到当前主键，避免同一首歌保存多条。
    if (hit.key && hit.key !== k) { try { delete all.items[hit.key]; } catch {} }
    all.items[k] = rec;
    const keys = Object.keys(all.items);
    if (keys.length > MAX_ITEMS) {
      keys.sort((a, b) => (Number(all.items[a].updatedAt) || 0) - (Number(all.items[b].updatedAt) || 0));
      for (const old of keys.slice(0, keys.length - MAX_ITEMS)) delete all.items[old];
    }
    cache = all;
    saveAll(all);
    return { ...rec, key: k, found: true };
  }

  function resetCache() { cache = null; }

  return { file, get, set, resetCache };
}

module.exports = { makeLiveOffsets, clampOffset, primaryKey, normKeyText, normFile, MIN_OFFSET_MS, MAX_OFFSET_MS };