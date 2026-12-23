'use strict';
/**
 * 时间轴对齐（subtitle timeline alignment）
 *
 * 目标：把 ASR 返回的「句子 / 逐词」整理成播放器可以直接跟着走的时间轴。
 *
 * 处理内容：
 *   1. 统一成毫秒整数（避免浮点误差累积）
 *   2. 修掉常见的时序问题：
 *      - 句子重叠（下一句开始早于上一句结束）
 *      - 零长度 / 负长度
 *      - 乱序
 *      - 超出音频总时长
 *   3. 补齐逐词时间：ASR 没给词级结果时，按字符宽度在句内均匀分配
 *   4. 生成二分查找索引（nextIndexAt / indexAt），前方端按 ms 找到当前行
 *   5. 输出两种视图：
 *      - segments: 句子级（提词大屏用）
 *      - tokens:   词级（卡拉OK逐字用），带绝对时间
 */

const MIN_LINE_MS = 120;   // 过短的句子会被合并/拉长，避免闪一下

const toMs = s => Math.max(0, Math.round(Number(s) * 1000) || 0);

/**
 * 主函数
 * @param {{lines:Array, duration:number}} raw  ASR 原始结果（秒）
 * @param {{durationMs?:number}} opts
 */
function buildTimeline(raw, opts = {}) {
  const lines = Array.isArray(raw && raw.lines) ? raw.lines : [];
  const totalMs = Math.round(
    (opts.durationMs ||
      toMs(raw && raw.duration) ||
      toMs(raw && raw.source && raw.source.duration) ||
      toMs(lines.length ? lines[lines.length - 1].end : 0))
  );

  // 1) 规整 + 排序
  let segs = lines
    .map((ln, i) => {
      const text = String(ln.text == null ? '' : ln.text);
      let start = toMs(ln.start);
      let end = toMs(ln.end);
      const rawConf = Number(ln.confidence != null ? ln.confidence : (ln.score != null ? ln.score : NaN));
      return { i, text, start, end, words: Array.isArray(ln.words) ? ln.words : [], ...(Number.isFinite(rawConf) ? { confidence: rawConf } : {}) };
    })
    .filter(s => s.text.trim() !== '')
    .sort((a, b) => a.start - b.start || a.i - b.i);

  // 2) 修正时序
  for (let k = 0; k < segs.length; k++) {
    const s = segs[k];
    // 总时长边界
    if (totalMs > 0) {
      s.start = Math.min(s.start, totalMs);
      s.end = Math.min(s.end, totalMs);
    }
    // 负长度 / 零长度
    if (s.end <= s.start) s.end = s.start + MIN_LINE_MS;
    // 与上一句重叠：把本句起点推到上一句结束
    if (k > 0 && s.start < segs[k - 1].end) {
      const prev = segs[k - 1];
      // 如果重叠太多（> 句长一半），说明是 ASR 抖动，改为从上一句之后重排
      const overlap = prev.end - s.start;
      const dur = s.end - s.start;
      if (overlap > dur * 0.5 && dur > MIN_LINE_MS * 2) {
        s.start = prev.end;
        if (s.end <= s.start) s.end = s.start + MIN_LINE_MS;
      } else {
        prev.end = Math.max(prev.start + MIN_LINE_MS, s.start);
      }
    }
  }

  // 3) 再兜一遍：确保严格递增、无重叠
  for (let k = 1; k < segs.length; k++) {
    if (segs[k].start < segs[k - 1].end) {
      segs[k].start = segs[k - 1].end;
      if (segs[k].end <= segs[k].start) segs[k].end = segs[k].start + MIN_LINE_MS;
    }
  }

  // 4) 构造 segments + tokens
  const segments = [];
  const tokens = [];
  let tokenId = 0;

  segs.forEach((s, idx) => {
    const dur = s.end - s.start;

    // 词级时间：优先用 ASR 的 words；但必须覆盖整句文本，否则按字符宽度重新分配
    let words = normalizeWords(s.words, s.start, s.end);
    const joined = words.map(w => w.text).join('').replace(/\s+/g, '');
    if (!words.length || joined !== s.text.replace(/\s+/g, '')) {
      words = distributeByWidth(s.text, s.start, s.end);
    }

    const lineTokens = words.map(w => {
      const t = {
        id: tokenId++,
        seg: idx,
        text: w.text,
        startMs: w.start,
        endMs: w.end
      };
      tokens.push(t);
      return t.id;
    });

    segments.push({
      id: idx,
      startMs: s.start,
      endMs: s.end,
      durationMs: dur,
      text: s.text,
      tokenIds: lineTokens,
      charCount: Array.from(s.text).length,
      ...(Number.isFinite(s.confidence) ? { confidence: s.confidence } : {})
    });
  });

  // 5) 兜底：最后一句不要超出总时长
  if (totalMs > 0 && segments.length) {
    const last = segments[segments.length - 1];
    if (last.endMs > totalMs) {
      last.endMs = totalMs;
      last.durationMs = last.endMs - last.startMs;
      // 重新裁一次末句的词
      for (const id of last.tokenIds) {
        if (tokens[id].endMs > totalMs) tokens[id].endMs = totalMs;
        if (tokens[id].startMs > totalMs - 10) tokens[id].startMs = totalMs - 10;
      }
    }
  }

  return {
    version: 2,
    unit: 'ms',
    durationMs: totalMs,
    lineCount: segments.length,
    tokenCount: tokens.length,
    segments,
    tokens,
    // 前方端用：所有句子起点（升序），配合二分查找
    startsMs: segments.map(s => s.startMs)
  };
}

/** 规整 ASR 的词级结果：裁剪到句子范围内、过滤空文本、保证递增 */
function normalizeWords(words, segStart, segEnd) {
  if (!Array.isArray(words) || !words.length) return [];
  const out = [];
  let prev = segStart;
  for (const w of words) {
    let text = String(w && w.text != null ? w.text : '');
    if (typeof w.punctuation === 'string' && w.punctuation) text += w.punctuation;
    if (!text) continue;
    let start = toMs(w.start);
    let end = toMs(w.end);
    if (!Number.isFinite(start)) start = prev;
    if (!Number.isFinite(end) || end <= start) end = start + 80;
    // 夹在句子范围内
    start = Math.max(segStart, Math.min(start, segEnd));
    end = Math.max(start + 40, Math.min(end, segEnd));
    if (start < prev) start = prev;
    if (end <= start) end = start + 40;
    out.push({ text, start, end });
    prev = end;
  }
  return out;
}

/**
 * 没有词级时间时，按字符显示宽度在句内分配时间。
 * 中文/全角算 1，拉丁字母/数字算 0.5，标点算 0.15（减少标点占用）
 */
function distributeByWidth(text, startMs, endMs) {
  const chars = Array.from(text);
  if (!chars.length) return [];
  const weights = chars.map(c => {
    const code = c.codePointAt(0);
    if (/\s/.test(c)) return 0.2;
    if (/[\u3000-\u303f\uff00-\uffef]/.test(c)) return 0.15; // 中文标点
    if (/[!-/:-@\[-`{-~]/.test(c)) return 0.15;              // 半角标点
    if (code > 0x2e80) return 1;                             // CJK
    return 0.5;                                              // 拉丁/数字
  });
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const span = Math.max(endMs - startMs, chars.length * 40);

  const out = [];
  let t = startMs;
  chars.forEach((c, i) => {
    const w = (weights[i] / total) * span;
    const s = Math.round(t);
    let e = Math.round(t + w);
    if (e <= s) e = s + 40;
    out.push({ text: c, start: Math.min(s, endMs - 40), end: Math.min(e, endMs) });
    t += w;
  });
  // 修正越界
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].end <= out[i].start) out[i].end = out[i].start + 40;
  }
  return out;
}

/**
 * 二分查找：返回 timeMs 时刻正在播放的句子下标；无则 -1
 */
function indexAt(timeline, timeMs) {
  const segs = timeline.segments;
  if (!segs.length) return -1;
  let lo = 0, hi = segs.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].startMs <= timeMs) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  // ans 是「起点<=time」的最后一个，再确认它没结束
  if (ans >= 0 && timeMs >= segs[ans].endMs) {
    // 可能是句间空隙
    return ans;
  }
  return ans;
}

/**
 * 校验并重建客户端编辑后的时间轴
 * body = { durationMs, segments: [{ startMs, endMs, text, words?: [{text,startMs,endMs}] }] }
 * 复用 buildTimeline，保证不重叠 / 递增 / 毫秒整数
 */
function normalizeEdited(body) {
  if (!body || typeof body !== 'object') throw new Error('请求体无效');
  const segsIn = Array.isArray(body.segments) ? body.segments : null;
  if (!segsIn || segsIn.length > 5000) throw new Error('歌词行数无效');
  const durationMs = Number.isFinite(Number(body.durationMs))
    ? Math.max(0, Math.min(Number(body.durationMs), 12 * 3600 * 1000))
    : 0;
  const lines = [];
  for (const s of segsIn) {
    const start = Number(s.startMs), end = Number(s.endMs);
    if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error('时间无效');
    const text = String(s.text == null ? '' : s.text).slice(0, 2000);
    if (!text.trim()) continue;
    const words = Array.isArray(s.words)
      ? s.words.filter(w => w && typeof w.text === 'string' && w.text).slice(0, 800).map(w => ({
          start: Math.max(0, Number(w.startMs) || 0) / 1000,
          end: Math.max(0, Number(w.endMs) || 0) / 1000,
          text: String(w.text).slice(0, 200)
        }))
      : [];
    lines.push({
      start: Math.max(0, start) / 1000,
      end: Math.max(0, end) / 1000,
      text,
      words
    });
  }
  if (!lines.length) throw new Error('不能没有任何歌词');
  return buildTimeline({ lines, duration: durationMs / 1000 }, { durationMs });
}

module.exports = { buildTimeline, indexAt, distributeByWidth, normalizeWords, normalizeEdited };
