'use strict';

/**
 * 低置信度歌词校对助手（纯函数）：
 * - 对现场歌词时间轴做启发式体检，挑出最可能需要人工核对的句子；
 * - 支持按句改词/改起止时间，并重建逐字时间轴。
 * 说明：识别结果不总是带逐句置信度；有 confidence/score 时优先使用，
 * 没有时通过时长、混排、重复字符、异常字词时长等可观测信号估算风险分。
 */
const { buildTimeline } = require('./timeline');

const PUNCT_RE = /[\s\p{P}\p{S}]/gu;
const CJK_RE = /[\u3400-\u9fff]/;
const LATIN_RE = /[A-Za-z]/;

function clampScore(n) { return Math.max(0, Math.min(100, Math.round(n))); }

function readConfidence(seg, tokens) {
  const vals = [];
  for (const k of ['confidence', 'score', 'prob']) {
    if (Number.isFinite(Number(seg && seg[k]))) vals.push(Number(seg[k]));
  }
  for (const t of tokens) {
    for (const k of ['confidence', 'score', 'prob']) {
      if (Number.isFinite(Number(t && t[k]))) vals.push(Number(t[k]));
    }
  }
  if (!vals.length) return null;
  const min = Math.min(...vals);
  // 兼容 0–1 与 0–100 两种量纲
  return min > 1 ? min / 100 : min;
}

function riskForSegment(seg, tokens, index) {
  const text = String((seg && seg.text) || '');
  const meaningful = text.replace(PUNCT_RE, '');
  const startMs = Number(seg && seg.startMs) || 0;
  const endMs = Number(seg && seg.endMs) || 0;
  const dur = Math.max(0, endMs - startMs);
  const reasons = [];
  const suggestions = [];
  let score = 0;
  let explicitConfidence = null;

  if (Number.isFinite(Number(seg && (seg.durationMs))) && Number(seg.durationMs) !== dur && dur > 0) {
    // durationMs 与起止不一致时以起止为准，不单独扣分
  }

  const conf = readConfidence(seg, tokens);
  if (conf !== null) {
    explicitConfidence = Math.round(conf * 100) / 100;
    if (conf < 0.65) {
      score = Math.max(score, (0.65 - conf) * 120 + 25);
      reasons.push(`识别置信度偏低（${Math.round(conf * 100)}%）`);
      suggestions.push('重点复听该句，核对是否同音/近音错词');
    }
  }

  if (!meaningful) {
    score = Math.max(score, 70);
    reasons.push('只有符号或空白');
    suggestions.push('删除该空句，或补全实际歌词');
  } else {
    if (dur > 0 && dur < 600 && meaningful.length >= 2) {
      score = Math.max(score, 58);
      reasons.push(`单句仅 ${dur} ms，可能漏字或被提前切断`);
      suggestions.push('复听该时间点，补全歌词或放宽结束时间');
    }
    if (dur > 12000) {
      score = Math.max(score, 52);
      reasons.push(`单句长达 ${(dur / 1000).toFixed(1)} 秒，可能漏掉换行`);
      suggestions.push('检查是否把多句合并成了一句，必要时拆行');
    }
    if (CJK_RE.test(text) && LATIN_RE.test(text)) {
      score = Math.max(score, 46);
      reasons.push('中英混排，疑似把口头禅/和声识别进歌词');
      suggestions.push('确认是否为真实歌词；口头禅可删除，英文歌词请保留');
    }
    const repeated = /(.)\1{3,}/u.exec(text);
    if (repeated) {
      score = Math.max(score, 40);
      reasons.push(`出现连续重复字符「${repeated[1].repeat(4)}」`);
      suggestions.push('确认是歌词重复还是识别抖动；抖动则改回正常文本');
    }
    const shortTokens = tokens.filter(t => {
      const tt = String((t && t.text) || '').replace(PUNCT_RE, '');
      if (!tt) return false;
      return (Number(t.endMs) - Number(t.startMs)) < 80;
    });
    if (shortTokens.length) {
      score = Math.max(score, 36);
      reasons.push(`${shortTokens.length} 个字词时长不足 80 ms，逐字提词可能跳动异常`);
      suggestions.push('检查逐字时间；必要时只调整句子起止时间后重新保存');
    }
    const oddSpacing = /\s{3,}/.test(text) || /[?？]{2,}|…{2,}|\.{4,}/.test(text);
    if (oddSpacing) {
      score = Math.max(score, 32);
      reasons.push('标点或空格异常');
      suggestions.push('清理多余空格和重复标点');
    }
    if (index === 0 && dur > 8000) {
      score = Math.max(score, 34);
      reasons.push('首句时长偏长，可能包含前奏人声或环境噪声');
      suggestions.push('复听开头，确认首句起点和文本');
    }
  }

  return {
    segId: Number(seg && seg.id),
    index,
    startMs,
    endMs,
    durationMs: dur,
    text,
    score: clampScore(score),
    explicitConfidence,
    reasons,
    suggestions
  };
}

/**
 * @param {object} timeline
 * @param {{threshold?:number}} opts
 */
function analyzeTimeline(timeline, opts = {}) {
  const threshold = Number.isFinite(Number(opts.threshold)) ? Number(opts.threshold) : 30;
  const segments = Array.isArray(timeline && timeline.segments) ? timeline.segments : [];
  const allTokens = Array.isArray(timeline && timeline.tokens) ? timeline.tokens : [];
  const bySeg = new Map();
  for (const t of allTokens) {
    const k = Number(t.seg);
    if (!bySeg.has(k)) bySeg.set(k, []);
    bySeg.get(k).push(t);
  }
  const analyzed = segments.map((seg, i) => riskForSegment(seg, bySeg.get(Number(seg.id)) || [], i));
  const items = analyzed
    .filter(x => x.score >= threshold)
    .sort((a, b) => b.score - a.score || a.startMs - b.startMs);
  return {
    ok: true,
    total: segments.length,
    flagged: items.length,
    threshold,
    items,
    summary: {
      total: segments.length,
      flagged: items.length,
      highRisk: items.filter(x => x.score >= 60).length,
      withExplicitConfidence: analyzed.filter(x => x.explicitConfidence !== null).length
    }
  };
}

/**
 * 应用人工校对：edits = [{ segId, text?, startMs?, endMs? }]
 * 未修改句子的逐字时间保持不变；修改文本的句子会按字宽重新分配逐字时间。
 */
function applyEdits(timeline, edits, opts = {}) {
  if (!Array.isArray(edits) || !edits.length) {
    const e = new Error('没有需要保存的校对修改'); e.code = 'no-edits'; throw e;
  }
  const segments = Array.isArray(timeline && timeline.segments) ? timeline.segments : [];
  const tokens = Array.isArray(timeline && timeline.tokens) ? timeline.tokens : [];
  if (!segments.length) { const e = new Error('当前工程没有歌词时间轴'); e.code = 'no-timeline'; throw e; }
  const byId = new Map();
  for (const e of edits) {
    if (!e || e.segId === undefined || e.segId === null) continue;
    byId.set(String(e.segId), e);
  }
  if (!byId.size) { const e = new Error('校对修改缺少 segId'); e.code = 'invalid-edit'; throw e; }
  const tokenBySeg = new Map();
  for (const t of tokens) {
    const k = String(t.seg);
    if (!tokenBySeg.has(k)) tokenBySeg.set(k, []);
    tokenBySeg.get(k).push(t);
  }
  const validIds = new Set(segments.map(s => String(s.id)));
  for (const k of byId.keys()) {
    if (!validIds.has(k)) { const e = new Error(`找不到第 ${k} 句歌词`); e.code = 'segment-not-found'; throw e; }
  }
  const durationMs = Number(opts.durationMs) || Number(timeline && timeline.durationMs) || 0;
  const lines = segments.map(seg => {
    const k = String(seg.id);
    const edit = byId.get(k);
    let text = typeof (edit && edit.text) === 'string' ? edit.text.trim() : String(seg.text || '').trim();
    let startMs = edit && edit.startMs !== undefined ? Number(edit.startMs) : Number(seg.startMs);
    let endMs = edit && edit.endMs !== undefined ? Number(edit.endMs) : Number(seg.endMs);
    if (!text) { const e = new Error(`第 ${k} 句歌词不能为空`); e.code = 'empty-text'; throw e; }
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 || endMs <= startMs) {
      const e = new Error(`第 ${k} 句起止时间无效`); e.code = 'invalid-time'; throw e;
    }
    if (durationMs > 0 && endMs > durationMs + 5) {
      const e = new Error(`第 ${k} 句结束时间超出歌曲时长`); e.code = 'time-out-of-range'; throw e;
    }
    const oldTokens = tokenBySeg.get(k) || [];
    const words = oldTokens.map(t => ({
      start: Number(t.startMs) / 1000,
      end: Number(t.endMs) / 1000,
      text: String(t.text || '')
    }));
    return { start: startMs / 1000, end: endMs / 1000, text, words, ...(Number.isFinite(Number(seg.confidence)) ? { confidence: Number(seg.confidence) } : {}) };
  });
  const next = buildTimeline({ lines }, { durationMs: durationMs || undefined });
  if (!next || !Array.isArray(next.segments) || !next.segments.length) {
    const e = new Error('重建时间轴失败'); e.code = 'rebuild-failed'; throw e;
  }
  return next;
}

module.exports = { analyzeTimeline, applyEdits, riskForSegment };