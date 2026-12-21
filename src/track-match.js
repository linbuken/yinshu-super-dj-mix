'use strict';
/**
 * 现场曲目 → 工程名匹配。
 * 只做本地、可解释的标题匹配，不调用外部服务。
 */
function normalize(v) {
  return String(v || '').toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[\s_\-—.–·/\\()[\]（）【】]+/g, '');
}

function scoreProject(name, { title = '', artist = '' } = {}) {
  const n = normalize(name);
  const t = normalize(title);
  const rawArtist = String(artist || '').trim();
  // 站点 URL 常被写进脏标签，不能当歌手参与匹配
  const noisyArtist = /^(?:https?:\/\/|www\.)|\.(?:com|cn|net|org|top|vip|xyz|me|cc)\b/i.test(rawArtist);
  const a = noisyArtist ? '' : normalize(rawArtist);
  if (!n || !t) return 0;
  // 项目名带「歌手 - 歌名」而现场歌手明确对不上时，即使标题+fuzzy时长碰巧接近也不能复用工程
  if (a && !n.includes(a)) {
    const m = String(name || '').match(/^(.{1,40}?)\s*[-–—]\s+/);
    const prefix = m ? normalize(m[1]) : '';
    if (prefix) return 0;
  }
  if (n === t) return 100;
  if (a && n === a + t) return 95;
  if (n.endsWith(t)) return 85;
  if (n.includes(t)) return 75;
  if (a && n.includes(a) && n.includes(t)) return 70;
  return 0;
}

/** 歌曲时长相差超过 3 秒视为不同版本（同名不同 remix / 改版很常见，不能只按标题匹配） */
function durationsCompatible(aMs, bMs) {
  const a = Number(aMs) || 0;
  const b = Number(bMs) || 0;
  if (!a || !b) return true;
  return Math.abs(a - b) <= 3000;
}

function projectDurationMs(p) {
  if (!p) return 0;
  const timeline = p.timeline || {};
  return Number(p.durationMs || timeline.durationMs || (timeline.duration != null ? Number(timeline.duration) * 1000 : 0) || 0) || 0;
}

function matchProject(projects, track) {
  if (!Array.isArray(projects) || !track || !track.title) return null;
  let best = null;
  let bestScore = 0;
  for (const p of projects) {
    if (!durationsCompatible(track.durationMs, projectDurationMs(p))) continue;
    const s = scoreProject(p.name, track);
    if (s > bestScore) { best = p; bestScore = s; }
  }
  return best ? { project: best, score: bestScore } : null;
}

module.exports = { normalize, scoreProject, matchProject, durationsCompatible, projectDurationMs };