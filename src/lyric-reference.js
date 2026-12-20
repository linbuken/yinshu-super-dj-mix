'use strict';
/**
 * 参考歌词校准：
 *  - 参考歌词绑定「音频 SHA-256」，确认后保存为本地参考记录
 *  - 用全局序列对齐（Needleman-Wunsch）把参考句子匹配到识别句
 *  - 文字不一致时用参考写法校正识别文本，保留原句起止时间；词级时间按原词槽位比例重新分配
 *  - 一段识别文本对应多句参考时，若原句有足够的词槽位，按词边界拆分为多句
 *  - 未匹配的参考句不改动识别结果；每处修改都进入 changes 供界面核对
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PUNCT = /[\s\u3000，。！？、；：,.!?;:'"“”‘’（）()\[\]【】《》<>·—\-_~～…]/g;
const norm = s => String(s || '').replace(PUNCT, '').toLowerCase();

function similarity(a, b) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const bigrams = s => {
    const arr = Array.from(s);
    const m = new Map();
    if (arr.length === 1) m.set(arr[0], 1);
    for (let i = 0; i + 1 < arr.length; i++) {
      const k = arr[i] + arr[i + 1];
      m.set(k, (m.get(k) || 0) + 1);
    }
    return m;
  };
  const A = bigrams(x), B = bigrams(y);
  let inter = 0, ca = 0, cb = 0;
  for (const v of A.values()) ca += v;
  for (const v of B.values()) cb += v;
  for (const [k, v] of A) if (B.has(k)) inter += Math.min(v, B.get(k));
  const dice = (2 * inter) / Math.max(1, ca + cb);
  const lenRatio = Math.min(x.length, y.length) / Math.max(x.length, y.length);
  return Math.max(0, Math.min(1, 0.75 * dice + 0.25 * lenRatio));
}

/** 全局对齐：返回 [{segIndex, refIndex, score}] */
function alignSegments(segTexts, refLines, { threshold = 0.45 } = {}) {
  const m = segTexts.length, n = refLines.length;
  if (!m || !n) return [];
  const GAP = -0.55;
  const dp = Array.from({ length: m + 1 }, () => new Float32Array(n + 1));
  const bt = Array.from({ length: m + 1 }, () => new Uint8Array(n + 1)); // 1=diag 2=up 3=left
  for (let i = 1; i <= m; i++) { dp[i][0] = dp[i - 1][0] + GAP; bt[i][0] = 2; }
  for (let j = 1; j <= n; j++) { dp[0][j] = dp[0][j - 1] + GAP; bt[0][j] = 3; }
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const sim = similarity(segTexts[i - 1], refLines[j - 1]);
      const diag = dp[i - 1][j - 1] + (sim >= threshold ? sim * 2 : -0.35 + sim * 0.4);
      const up = dp[i - 1][j] + GAP;
      const left = dp[i][j - 1] + GAP;
      let best = diag, d = 1;
      if (up > best) { best = up; d = 2; }
      if (left > best) { best = left; d = 3; }
      dp[i][j] = best; bt[i][j] = d;
    }
  }
  const pairs = [];
  let i = m, j = n;
  while (i > 0 || j > 0) {
    const d = bt[i][j];
    if (i > 0 && j > 0 && d === 1) {
      const sim = similarity(segTexts[i - 1], refLines[j - 1]);
      if (sim >= threshold) pairs.push({ segIndex: i - 1, refIndex: j - 1, score: +sim.toFixed(3) });
      i--; j--;
    } else if (i > 0 && (j === 0 || d === 2)) i--;
    else j--;
  }
  return pairs.reverse();
}

/** 把新文本按字符比例分配到旧词槽位的时间段里，保留原词级起止时间。 */
function retimeTokens(tl, seg, newText) {
  const oldTokens = (seg.tokenIds || []).map(id => tl.tokens[id]).filter(Boolean);
  if (!oldTokens.length) {
    seg.tokenIds = [];
    seg.timingSource = 'reference-text-only';
    return false;
  }
  const chars = Array.from(newText);
  const weights = oldTokens.map(t => Math.max(1, Array.from(t.text || '').length));
  const total = weights.reduce((a, b) => a + b, 0);
  // 保留旧 token 对象（时间不变），只重分配文字
  let cursor = 0;
  const newTokenIds = [];
  for (let k = 0; k < oldTokens.length; k++) {
    let take = k === oldTokens.length - 1 ? chars.length - cursor : Math.max(1, Math.round(chars.length * weights[k] / total));
    if (cursor + take > chars.length) take = Math.max(0, chars.length - cursor);
    const piece = chars.slice(cursor, cursor + take).join('');
    cursor += take;
    if (!piece) continue;
    oldTokens[k].text = piece;
    newTokenIds.push(oldTokens[k].id);
  }
  // 末尾可能因取整剩下的字并入最后一个 token
  if (cursor < chars.length && oldTokens.length) {
    const lastToken = oldTokens[oldTokens.length - 1];
    lastToken.text += chars.slice(cursor).join('');
  }
  seg.tokenIds = newTokenIds.length ? newTokenIds : oldTokens.map(t => t.id);
  seg.timingSource = 'reference-text-only';
  return true;
}

function rebuildIndexes(tl) {
  const segments = tl.segments || [];
  const tokens = tl.tokens || [];
  segments.forEach((s, i) => {
    s.id = i;
    s.charCount = Array.from(s.text || '').length;
    s.durationMs = Math.max(0, s.endMs - s.startMs);
  });
  tokens.forEach((t, i) => { t.id = i; });
  // 重新映射 tokenIds（删掉的 token 已不在数组中）
  const valid = new Set(tokens.map(t => t.id));
  for (const s of segments) s.tokenIds = (s.tokenIds || []).filter(id => valid.has(id));
  tl.segments = segments;
  tl.tokens = tokens;
  tl.lineCount = segments.length;
  tl.tokenCount = tokens.length;
  tl.startsMs = segments.map(s => s.startMs);
  return tl;
}

/**
 * 用参考歌词校准时间轴（不修改入参，返回新对象）。
 * @param {object} timeline
 * @param {string} refText 参考歌词，一行一句
 * @param {{threshold?:number}} opts
 */
function calibrateTimeline(timeline, refText, opts = {}) {
  if (!timeline || !Array.isArray(timeline.segments)) throw new Error('时间轴无效');
  const refLines = String(refText || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  if (!refLines.length) throw new Error('参考歌词不能为空');
  const tl = JSON.parse(JSON.stringify(timeline));
  const segTexts = tl.segments.map(s => s.text || '');
  const pairs = alignSegments(segTexts, refLines, { threshold: Number(opts.threshold) || 0.45 });

  const changes = [];
  const evidence = [];
  let corrected = 0, splitCount = 0;
  const matchedRef = new Set(pairs.map(p => p.refIndex));

  // 尝试识别「一段识别文本 = 连续多句参考歌词」并拆分
  const pairBySeg = new Map(pairs.map(p => [p.segIndex, p]));
  const splitInsertions = new Map(); // segIndex -> [{text,startMs,endMs,tokenIds}]

  for (const p of pairs) {
    const seg = tl.segments[p.segIndex];
    const ref = refLines[p.refIndex];
    const nextPair = pairBySeg.get(p.segIndex + 1);
    let extra = null;
    if (!matchedRef.has(p.refIndex + 1) && p.refIndex + 1 < refLines.length && seg.tokenIds && seg.tokenIds.length >= 2) {
      const mergedRef = ref + refLines[p.refIndex + 1];
      const mergedSim = similarity(seg.text, mergedRef);
      const boundaryNext = nextPair ? nextPair.refIndex : refLines.length;
      const nextUnmatched = !nextPair || nextPair.refIndex >= p.refIndex + 2;
      // 参考里下一句没被任何识别句匹配，而更后面的参考句对上了下一条识别句（或没有下一条）：
      // 说明这条识别句很可能是把连续两句参考合并识别成了一句
      if (nextUnmatched && p.refIndex + 1 < boundaryNext && mergedSim >= 0.35) {
        extra = { text: refLines[p.refIndex + 1], refIndex: p.refIndex + 1 };
      }
    }
    if (extra) {
      const tokens = seg.tokenIds.map(id => tl.tokens[id]).filter(Boolean);
      const totalChars = tokens.reduce((a, t) => a + Math.max(1, Array.from(t.text || '').length), 0);
      const refChars = Math.max(1, Array.from(norm(ref)).length);
      const ratio = Math.min(0.8, Math.max(0.2, refChars / Math.max(1, Array.from(norm(seg.text)).length)));
      let taken = 0, cut = Math.floor(tokens.length * ratio);
      cut = Math.max(1, Math.min(tokens.length - 1, cut));
      const firstTokens = tokens.slice(0, cut);
      const secondTokens = tokens.slice(cut);
      const splitAt = secondTokens[0].startMs;
      const original = seg.text;
      const firstText = ref;
      const secondText = extra.text;
      // 第一段保留原起点，第二段从词边界开始
      const oldEnd = seg.endMs;
      seg.text = firstText;
      seg.endMs = Math.max(seg.startMs + 120, splitAt);
      seg.tokenIds = firstTokens.map(t => t.id);
      retimeTokens(tl, seg, firstText);
      const newSeg = {
        id: -1,
        startMs: seg.endMs,
        endMs: oldEnd,
        text: secondText,
        tokenIds: secondTokens.map(t => t.id),
        timingSource: 'reference-text-only'
      };
      retimeTokens(tl, newSeg, secondText);
      splitInsertions.set(p.segIndex, [newSeg]);
      matchedRef.add(extra.refIndex);
      splitCount++;
      changes.push({ kind: 'split', segIndex: p.segIndex, before: original, after: [firstText, secondText], timing: 'existing-word-boundary', score: +similarity(original, firstText + secondText).toFixed(3) });
      evidence.push({ segIndex: p.segIndex, refIndex: p.refIndex, status: 'split', score: p.score, before: original, after: [firstText, secondText] });
      continue;
    }

    const before = seg.text;
    const textChanged = norm(before) !== norm(ref);
    const exact = before === ref;
    if (textChanged) {
      seg.text = ref;
      retimeTokens(tl, seg, ref);
      corrected++;
      changes.push({ kind: 'text', segIndex: p.segIndex, before, after: ref, timing: seg.tokenIds.length ? 'inherited-asr-slot' : 'sentence-only', score: p.score });
    } else if (!exact) {
      // 只有标点 / 空格差异：采用参考写法的标点与空格，词级时间不动
      seg.text = ref;
      changes.push({ kind: 'format', segIndex: p.segIndex, before, after: ref, timing: 'unchanged', score: p.score });
    }
    evidence.push({ segIndex: p.segIndex, refIndex: p.refIndex, status: textChanged ? 'corrected' : (exact ? 'matched' : 'format'), exact, score: p.score, before, after: ref });
  }

  // 插入拆分出来的新句（按 segIndex 倒序插，避免索引漂移）
  for (const [segIndex, list] of [...splitInsertions].sort((a, b) => b[0] - a[0])) {
    tl.segments.splice(segIndex + 1, 0, ...list);
  }

  // 重新排列 tokens 使 id 与 segments 顺序一致
  const orderedTokens = [];
  for (const s of tl.segments) {
    for (const oldId of s.tokenIds || []) {
      const t = tl.tokens[oldId];
      if (t) { t.id = orderedTokens.length; orderedTokens.push(t); }
    }
  }
  // 把 segment.tokenIds 里的旧 id 替换为新的 id
  let cursor = 0;
  for (const s of tl.segments) {
    const n = (s.tokenIds || []).length;
    s.tokenIds = Array.from({ length: n }, (_, k) => cursor + k);
    cursor += n;
  }
  tl.tokens = orderedTokens;
  rebuildIndexes(tl);

  const unmatched = refLines.length - matchedRef.size;
  const parts = [];
  parts.push(corrected ? `已用参考歌词校字 ${corrected} 处` : '校字 0 处');
  if (splitCount) parts.push(`按词边界分句 ${splitCount} 处`);
  if (unmatched > 0) parts.push(`${unmatched} 句参考未匹配，保留原识别`);
  parts.push('词级时间沿用原 ASR 槽位，未做声学重对齐');
  return {
    timeline: tl,
    changes,
    evidence,
    stats: { corrected, split: splitCount, matched: pairs.length, unmatched, totalRefLines: refLines.length, totalSegments: tl.segments.length },
    message: parts.join('；')
  };
}

/* ---------------- 参考歌词存储：data/references/<audioSha256>.json ---------------- */

const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');

function makeReferenceStore(dataDir) {
  const DIR = path.join(path.resolve(dataDir), 'references');
  fs.mkdirSync(DIR, { recursive: true });

  function fileOf(audioSha) {
    if (!/^[a-f0-9]{64}$/.test(String(audioSha || ''))) throw new Error('音频标识无效');
    return path.join(DIR, audioSha + '.json');
  }

  function save(audioSha, { text, confirmed, sourceIdentifier = 'manual-current-song' }) {
    if (confirmed !== true) throw new Error('请明确确认这是当前歌曲的参考歌词');
    if (typeof text !== 'string' || !text.trim()) throw new Error('参考歌词不能为空');
    if (text.length > 100000) throw new Error('参考歌词过长');
    const lines = text.split(/\r?\n/).filter(x => x.trim());
    if (lines.length > 200) throw new Error('参考歌词最多 200 行');
    if (lines.some(x => Array.from(x).length > 160)) throw new Error('单行参考歌词不能超过 160 字');
    const record = {
      schema: 1,
      audioSha256: audioSha,
      text,
      referenceSha256: sha256(text),
      version: 'text-sha256:' + sha256(text),
      confirmed: true,
      source: { type: 'user-confirmed', identifier: String(sourceIdentifier).slice(0, 200) },
      savedAt: new Date().toISOString()
    };
    const file = fileOf(audioSha);
    const tmp = file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return record;
  }

  function lookup(audioSha) {
    try {
      const rec = JSON.parse(fs.readFileSync(fileOf(audioSha), 'utf8'));
      if (rec.schema !== 1 || rec.audioSha256 !== audioSha || rec.confirmed !== true) return null;
      if (rec.referenceSha256 !== sha256(rec.text)) return null;
      return rec;
    } catch { return null; }
  }

  return { DIR, save, lookup, fileOf };
}

module.exports = { similarity, alignSegments, calibrateTimeline, makeReferenceStore, sha256 };