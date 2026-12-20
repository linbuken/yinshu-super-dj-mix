'use strict';
/**
 * 歌词文件解析：LRC / SRT / VTT / ASS → 统一片段数组
 *
 * 输出：{ segments: [{ startMs, endMs, text }], meta: { title, artist, ... }, format }
 * 词级时间由后续 buildTimeline 按字符宽度分配（导入的歌词通常没有逐字时间）。
 */

const clean = s => String(s == null ? '' : s)
  .replace(/\r/g, '')
  .replace(/\\N/gi, ' ')
  .replace(/\\h/gi, ' ')
  .trim();

/** 去掉 ASS 的覆盖块 {\...} 与 karaoke 标签 */
const stripAss = s => String(s || '')
  .replace(/\{[^}]*\}/g, '')
  .replace(/\\N/gi, ' ')
  .replace(/\\h/gi, ' ')
  .trim();

const ms = (h, m, sec, frac) => {
  const f = String(frac || '0').padEnd(3, '0').slice(0, 3);
  return (Number(h) || 0) * 3600000 + (Number(m) || 0) * 60000 + (Number(sec) || 0) * 1000 + Number(f);
};

/* ---------- LRC ---------- */

function parseLrc(text) {
  const meta = {};
  const out = [];
  let offsetMs = 0;
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    // 元信息
    const m = /^\[([a-zA-Z#]+):(.*)\]$/.exec(line);
    if (m && !/^\d/.test(m[1])) {
      const key = m[1].toLowerCase(), val = m[2].trim();
      if (key === 'offset') {
        const n = Number(val);
        if (Number.isFinite(n)) offsetMs = n;
      } else if (key === 'ti') meta.title = val;
      else if (key === 'ar') meta.artist = val;
      else if (key === 'al') meta.album = val;
      else if (key === 'by') meta.by = val;
      continue;
    }
    // 时间标签（一行可有多个）
    const tags = [...line.matchAll(/\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g)];
    if (!tags.length) continue;
    const body = line.replace(/\[[^\]]*\]/g, '').trim();
    if (!body) continue;                       // 纯时间标签（分隔行）忽略
    for (const t of tags) {
      out.push({ startMs: ms(0, t[1], t[2], t[3]) + offsetMs, text: body });
    }
  }
  out.sort((a, b) => a.startMs - b.startMs);
  // LRC 没有结束时间：用下一条开始时间兜底
  const segs = [];
  for (let i = 0; i < out.length; i++) {
    const start = Math.max(0, Math.round(out[i].startMs));
    const next = i + 1 < out.length ? Math.round(out[i + 1].startMs) : start + 5000;
    segs.push({ startMs: start, endMs: Math.max(start + 300, next), text: out[i].text });
  }
  return { segments: dedupe(segs), meta, format: 'lrc' };
}

/* ---------- SRT / VTT ---------- */

function parseSubRip(text) {
  const body = String(text || '').replace(/^\uFEFF/, '');
  const isVtt = /^WEBVTT/i.test(body.trim());
  const blocks = body.split(/\n\s*\n/);
  const out = [];
  for (const b of blocks) {
    const lines = b.split('\n').map(l => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    const timeIdx = lines.findIndex(l => /-->\s*/.test(l.replace(/\s+/g, ' ')));
    if (timeIdx === -1) continue;
    const t = lines[timeIdx].replace(/\s+/g, ' ');
    const m = /(\d{1,2}):(\d{2}):(\d{2})[.,](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[.,](\d{1,3})/.exec(t);
    if (!m) continue;
    const startMs = ms(m[1], m[2], m[3], m[4]);
    const endMs = ms(m[5], m[6], m[7], m[8]);
    const textLines = lines.slice(timeIdx + 1)
      .map(l => l.replace(/<[^>]+>/g, ''))
      .join(' ')
      .trim();
    if (!textLines) continue;
    out.push({ startMs, endMs: Math.max(endMs, startMs + 300), text: textLines });
  }
  out.sort((a, b) => a.startMs - b.startMs);
  return { segments: dedupe(out), meta: {}, format: isVtt ? 'vtt' : 'srt' };
}

/* ---------- ASS / SSA ---------- */

function parseAss(text) {
  const body = String(text || '').replace(/^\uFEFF/, '');
  const meta = {};
  const lines = body.split('\n');
  let inEvents = false;
  let fmt = null;
  const out = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (/^\[Script Info\]/i.test(line)) { inEvents = false; continue; }
    if (/^\[Events\]/i.test(line)) { inEvents = true; continue; }
    if (/^\[/.test(line)) { inEvents = false; continue; }
    if (!inEvents) {
      const m = /^(Title|Artist|Album)\s*:\s*(.*)$/i.exec(line);
      if (m) meta[m[1].toLowerCase()] = m[2].trim();
      continue;
    }
    if (/^Format\s*:/i.test(line)) {
      fmt = line.slice(line.indexOf(':') + 1).split(',').map(s => s.trim().toLowerCase());
      continue;
    }
    if (!/^Dialogue\s*:/i.test(line)) continue;
    const vals = line.slice(line.indexOf(':') + 1).split(',');
    // 文本字段可能含逗号：前 9 个固定，其余合并
    const head = vals.slice(0, 9).map(s => s.trim());
    const textVal = vals.slice(9).join(',');
    const keys = fmt && fmt.length >= 10 ? fmt : ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
    const startIdx = keys.indexOf('start'), endIdx = keys.indexOf('end'), textIdx = keys.length - 1;
    const start = parseAssTime(head[startIdx] || vals[1]);
    const end = parseAssTime(head[endIdx] || vals[2]);
    const t = stripAss(textVal || '');
    if (start == null || !t) continue;
    out.push({ startMs: start, endMs: Math.max(start + 300, end == null ? start + 4000 : end), text: t });
  }
  out.sort((a, b) => a.startMs - b.startMs);
  return { segments: dedupe(out), meta, format: 'ass' };
}

function parseAssTime(v) {
  const m = /(\d+):(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?/.exec(String(v || ''));
  if (!m) return null;
  return ms(m[1], m[2], m[3], m[4]);
}

/* ---------- 公共后处理 ---------- */

/** 去掉完全重复（同时间同文本）与空文本 */
function dedupe(segs) {
  const seen = new Set();
  const out = [];
  for (const s of segs) {
    const text = clean(s.text);
    if (!text) continue;
    const key = `${s.startMs}|${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      startMs: Math.round(s.startMs), endMs: Math.round(s.endMs), text,
      ...(Array.isArray(s.words) && s.words.length ? { words: s.words } : {})
    });
  }
  return out;
}

/** 逐字 JSON：支持本应用导出的 {segments,tokens} 或 {timeline:{...}} */
function parseJson(text) {
  let data;
  try { data = JSON.parse(String(text || '')); }
  catch { throw new Error('JSON 解析失败，请检查文件格式'); }
  const tl = data && data.timeline && typeof data.timeline === 'object' ? data.timeline : data;
  if (!tl || !Array.isArray(tl.segments)) throw new Error('JSON 里没有 segments 数组');
  const tokens = Array.isArray(tl.tokens) ? tl.tokens : [];
  const out = [];
  for (const s of tl.segments) {
    const textValue = clean(s && s.text);
    if (!textValue) continue;
    const startMs = Math.round(Number(s.startMs));
    let endMs = Math.round(Number(s.endMs));
    if (!Number.isFinite(startMs) || startMs < 0) continue;
    if (!Number.isFinite(endMs) || endMs <= startMs) endMs = startMs + 500;
    const words = (Array.isArray(s.tokenIds) ? s.tokenIds : [])
      .map(id => tokens[id])
      .filter(t => t && t.text)
      .map(t => ({ text: String(t.text), start: Number(t.startMs) / 1000, end: Number(t.endMs) / 1000 }));
    out.push({ startMs, endMs, text: textValue, ...(words.length ? { words } : {}) });
  }
  out.sort((a, b) => a.startMs - b.startMs);
  return { segments: dedupe(out), meta: {}, format: 'json' };
}

/** 自动识别格式并解析 */
function parse(text, hint) {
  const body = String(text || '');
  if (!body.trim()) return { segments: [], meta: {}, format: 'empty' };
  const ext = String(hint || '').toLowerCase().replace(/^\./, '');
  let r;
  if (ext === 'json' || (!ext && /^\s*(\{|\[\s*\{)/.test(body))) r = parseJson(body);
  else if (ext === 'lrc' || (!ext && /\[\d{1,3}:\d{2}/.test(body))) r = parseLrc(body);
  else if (ext === 'ass' || ext === 'ssa' || (!ext && /\[Events\]|Dialogue:/i.test(body))) r = parseAss(body);
  else if (ext === 'srt' || ext === 'vtt' || (!ext && /-->/.test(body))) r = parseSubRip(body);
  else if (/^\d{1,2}:\d{2}/.test(body.trim())) r = parseLrc(body.replace(/^(\d{1,2}:\d{2}(?:[.:]\d{1,3})?)/gm, '[$1]'));
  else r = { segments: [], meta: {}, format: 'unknown' };

  // 修正重叠：后一条起点不得早于前一条终点
  for (let i = 1; i < r.segments.length; i++) {
    const prev = r.segments[i - 1], cur = r.segments[i];
    if (cur.startMs < prev.endMs) prev.endMs = Math.max(prev.startMs + 200, cur.startMs);
  }
  return r;
}

module.exports = { parse, parseLrc, parseSubRip, parseAss, parseJson, dedupe, clean };
