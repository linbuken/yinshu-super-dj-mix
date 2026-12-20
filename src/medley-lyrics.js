'use strict';
/**
 * 把多首已识别工程的时间轴按串烧音频的偏移合并，输出：
 *  - timeline：给 Canvas 导出用的单条时间轴
 *  - lrc：可直接播放的合并歌词
 */
function mergeTimelines(items, { crossfadeMs = 0 } = {}) {
  if (!Array.isArray(items) || !items.length) throw new Error('没有可合并的歌词');
  const x = Math.max(0, Number(crossfadeMs) || 0);
  const segments = [];
  const tokens = [];
  let cursor = 0;
  let style = null;

  items.forEach((item, idx) => {
    const tl = item && item.timeline;
    if (!tl || !Array.isArray(tl.segments)) return;
    const duration = Number(tl.durationMs) || 0;
    const shift = Math.max(0, cursor - idx * x);
    const tokenMap = new Map();

    for (const t of (tl.tokens || [])) {
      const nid = tokens.length;
      tokenMap.set(t.id, nid);
      tokens.push({
        ...t,
        id: nid,
        startMs: Number(t.startMs || 0) + shift,
        endMs: Number(t.endMs || 0) + shift
      });
    }

    for (const s of tl.segments) {
      const nid = segments.length;
      segments.push({
        ...s,
        id: nid,
        startMs: Number(s.startMs || 0) + shift,
        endMs: Number(s.endMs || 0) + shift,
        tokenIds: (s.tokenIds || []).map(id => tokenMap.has(id) ? tokenMap.get(id) : -1).filter(id => id >= 0)
      });
    }
    if (!style && item.style) style = item.style;
    cursor += duration;
  });

  if (!segments.length) throw new Error('所选歌曲还没有识别歌词，请先批量识别');
  segments.sort((a, b) => a.startMs - b.startMs || a.id - b.id);
  const durationMs = Math.max(0, cursor - Math.max(0, items.length - 1) * x);
  return {
    timeline: {
      version: 2, unit: 'ms', durationMs,
      lineCount: segments.length, tokenCount: tokens.length,
      segments, tokens, startsMs: segments.map(s => s.startMs)
    },
    style
  };
}

function lrcTime(ms) {
  const v = Math.max(0, Math.round(Number(ms) || 0));
  const m = Math.floor(v / 60000);
  const s = Math.floor((v % 60000) / 1000);
  const cs = Math.floor((v % 1000) / 10);
  return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}]`;
}

function toLrc(timeline, { title = '串烧', artist = '' } = {}) {
  const head = [`[ti:${title}]`];
  if (artist) head.push(`[ar:${artist}]`);
  head.push('[by:音术 Super DJ Mix]');
  const lines = (timeline.segments || [])
    .slice()
    .sort((a, b) => a.startMs - b.startMs)
    .map(s => `${lrcTime(s.startMs)}${String(s.text || '').trim()}`)
    .filter(x => !/^\[[^\]]+\]$/.test(x));
  return head.concat(lines).join('\n') + '\n';
}

module.exports = { mergeTimelines, toLrc, lrcTime };