// 本软件已识别歌词 → 目标串烧工坊 .live-lyrics 缓存桥接
// 目标串烧分析器只认 .live-lyrics 目录下 content-*.json（含 source.file 与 lines[{start,end,text}]）；
// 这里只读本软件曲库/project 数据，生成桥接缓存供目标引擎读取，不改动本软件工程与字幕原数据。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const cacheByOutDir = new Map();

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function buildWords(tokens, seg, text) {
  if (!Array.isArray(tokens) || !tokens.length) return null;
  const words = [];
  for (const t of tokens) {
    if (!t || t.seg !== seg.id) continue;
    const s = Number(t.startMs) / 1000;
    const e = Number(t.endMs) / 1000;
    const tx = String(t.text || '');
    if (!tx || !Number.isFinite(s) || !Number.isFinite(e) || e <= s) return null;
    words.push({ start: Number(s.toFixed(3)), end: Number(e.toFixed(3)), text: tx });
  }
  if (!words.length) return null;
  if (words.map(w => w.text).join('') !== text) return null;
  return words;
}

function segmentsToLines(timeline) {
  const segs = timeline && Array.isArray(timeline.segments) ? timeline.segments : [];
  const tokens = timeline && Array.isArray(timeline.tokens) ? timeline.tokens : [];
  const lines = [];
  for (const seg of segs) {
    if (!seg) continue;
    const text = String(seg.text || '').trim();
    const s = Number(seg.startMs) / 1000;
    const e = Number(seg.endMs) / 1000;
    if (!text || !Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
    const line = { start: Number(s.toFixed(3)), end: Number(e.toFixed(3)), text };
    const words = buildWords(tokens, seg, String(seg.text || '').trim());
    if (words) line.words = words;
    lines.push(line);
  }
  return lines;
}

function syncLiveLyrics(dataDir, outDir, { force = false } = {}) {
  const index = new Map();
  if (!dataDir || !outDir) return { written: 0, skipped: 0, index };
  const libFile = path.join(dataDir, 'library.json');
  const projectsDir = path.join(dataDir, 'projects');
  const lib = readJson(libFile);
  const items = lib && Array.isArray(lib.items) ? lib.items : [];
  if (!items.length) return { written: 0, skipped: 0, index };

  // 轻量签名：library.json + 关联 project 文件的 mtime/size 不变时跳过重复解析
  const sigParts = [];
  try { const st = fs.statSync(libFile); sigParts.push(`${st.mtimeMs}:${st.size}`); } catch {}
  for (const it of items) {
    if (!it || !it.path || !it.projectId) continue;
    try { const st = fs.statSync(path.join(projectsDir, it.projectId + '.json')); sigParts.push(`${it.id}:${st.mtimeMs}:${st.size}`); } catch {}
  }
  const sig = crypto.createHash('sha1').update(sigParts.join('|')).digest('hex');
  const cached = cacheByOutDir.get(outDir);
  if (!force && cached && cached.sig === sig) return { written: 0, skipped: 0, index: cached.index };

  fs.mkdirSync(outDir, { recursive: true });
  let written = 0;
  let skipped = 0;

  for (const it of items) {
    if (!it || !it.path || it.status !== 'recognized' || !it.projectId) continue;
    const project = readJson(path.join(projectsDir, it.projectId + '.json'));
    if (!project) { skipped++; continue; }
    const timeline = project.timeline || (project.audio && project.audio.timeline) || null;
    const lines = segmentsToLines(timeline);
    if (lines.length < 2) { skipped++; continue; }

    const title = String(project.name || it.name || path.basename(it.path, path.extname(it.path))).trim();
    const artist = String(it.artist || project.artist || '').trim();
    const payload = {
      version: 1,
      bridge: 'yinshu-library',
      source: { file: it.path, title, artist },
      lines
    };
    const key = crypto.createHash('sha1').update(String(it.path).toLowerCase()).digest('hex').slice(0, 24);
    const target = path.join(outDir, `content-yslib-${key}.json`);
    let same = false;
    try {
      const old = readJson(target);
      if (old && JSON.stringify({ source: old.source, lines: old.lines }) === JSON.stringify({ source: payload.source, lines: payload.lines })) same = true;
    } catch {}
    if (!same) {
      try { fs.writeFileSync(target, JSON.stringify(payload), 'utf8'); written++; } catch { skipped++; continue; }
    }
    index.set(it.path.toLowerCase(), { title, artist, lyricsCount: lines.length, updatedAt: Number(it.recognizedAt || it.recognizedMtime || 0) });
  }

  cacheByOutDir.set(outDir, { sig, index });
  return { written, skipped, index };
}

module.exports = { syncLiveLyrics, segmentsToLines };