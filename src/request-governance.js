'use strict';

/**
 * 点歌审核与互动队列治理（纯函数）。
 * 不改变云端数据，只对已拉取到本地的点歌申请做风险标注与建议动作，
 * 由 DJ 一键确认或批量接受/忽略。
 */
const DEFAULT_SETTINGS = Object.freeze({
  maxActive: 20,
  duplicateWindowMs: 10 * 60 * 1000,
  maxPerSender: 3,
  blockLinks: true,
  blockPhones: true,
  blockedWords: [],
  blockedSenders: [],
  blockedSongKeys: []
});

const ACTIVE = new Set(['pending', 'accepted', 'playing']);
const LINK_RE = /(https?:\/\/|www\.|t\.me\/|加微|加v|微信|vx|v信|telegram)/i;
const PHONE_RE = /(?:\+?86[-\s]?)?1[3-9]\d{9}/;

function strList(v, max = 100) {
  return (Array.isArray(v) ? v : []).map(x => String(x || '').trim()).filter(Boolean).slice(0, max);
}

function normalizeSettings(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const num = (v, min, max, d) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : d;
  };
  return {
    maxActive: num(r.maxActive, 1, 200, DEFAULT_SETTINGS.maxActive),
    duplicateWindowMs: num(r.duplicateWindowMs, 0, 3600000, DEFAULT_SETTINGS.duplicateWindowMs),
    maxPerSender: num(r.maxPerSender, 1, 50, DEFAULT_SETTINGS.maxPerSender),
    blockLinks: r.blockLinks !== false,
    blockPhones: r.blockPhones !== false,
    blockedWords: strList(r.blockedWords),
    blockedSenders: strList(r.blockedSenders),
    blockedSongKeys: strList(r.blockedSongKeys)
  };
}

function normalizeName(v) { return String(v || '').trim().toLowerCase().replace(/\s+/g, ' '); }

function keyOfRequest(r) {
  return String((r && (r.songKey || r.songId || r.projectId)) || '').trim();
}

function reviewRequests(items, rawSettings, opts = {}) {
  const settings = normalizeSettings(rawSettings);
  const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
  const localSongKeys = opts.localSongKeys instanceof Set ? opts.localSongKeys : null;
  const list = (Array.isArray(items) ? items : []).filter(x => x && typeof x === 'object');
  const active = list.filter(r => ACTIVE.has(String(r.status || 'pending')));
  const sortedActive = active.slice().sort((a, b) => (Number(a.position) || 0) - (Number(b.position) || 0) || (Number(a.at) || 0) - (Number(b.at) || 0));

  const seenSong = new Map();
  const senderCount = new Map();
  const activeRank = new Map();
  sortedActive.forEach((r, i) => activeRank.set(String(r.id), i));

  const reviewed = list.map(r => {
    const st = String(r.status || 'pending');
    const flags = [];
    const suggestions = [];
    let score = 0;
    const title = String(r.title || '');
    const sender = String(r.sender || '');
    const message = String(r.message || '');
    const haystack = `${title} ${message}`.toLowerCase();
    const songKey = keyOfRequest(r);

    if (ACTIVE.has(st)) {
      const senderKey = normalizeName(sender) || '匿名观众';
      const sc = (senderCount.get(senderKey) || 0) + 1;
      senderCount.set(senderKey, sc);
      if (sc > settings.maxPerSender) {
        score = Math.max(score, 62);
        flags.push(`同一观众已有 ${sc - 1} 条待处理点歌`);
        suggestions.push('建议先忽略本条，等前面的点歌唱完再接受');
      }

      const rank = activeRank.get(String(r.id));
      if (rank !== undefined && rank >= settings.maxActive) {
        score = Math.max(score, 68);
        flags.push(`超出待处理上限（${settings.maxActive} 条）`);
        suggestions.push('队列已满，建议忽略或等队列消化后再处理');
      }

      if (songKey) {
        const prev = seenSong.get(songKey);
        const at = Number(r.at) || 0;
        if (prev && settings.duplicateWindowMs > 0 && Math.abs(at - prev.at) <= settings.duplicateWindowMs) {
          score = Math.max(score, prev.sender === senderKey ? 60 : 46);
          flags.push(prev.sender === senderKey ? '同一观众重复点同一首歌' : `与「${prev.sender}」点了同一首歌`);
          suggestions.push('同一首歌只保留一条，避免重复上屏');
        } else if (!prev) {
          seenSong.set(songKey, { at, sender: senderKey });
        }
      }
    }

    if (settings.blockedSenders.some(x => normalizeName(x) === normalizeName(sender))) {
      score = Math.max(score, 90);
      flags.push('观众在屏蔽名单中');
      suggestions.push('自动忽略该观众的点歌');
    }
    if (songKey && settings.blockedSongKeys.includes(songKey)) {
      score = Math.max(score, 85);
      flags.push('歌曲在屏蔽名单中');
      suggestions.push('这首歌不参与现场点歌');
    }
    const hitWord = settings.blockedWords.find(w => haystack.includes(w.toLowerCase()));
    if (hitWord) {
      score = Math.max(score, 80);
      flags.push(`包含屏蔽词「${hitWord}」`);
      suggestions.push('核对留言后忽略或手动接受');
    }
    if (settings.blockLinks && LINK_RE.test(`${title} ${message}`)) {
      score = Math.max(score, 75);
      flags.push('疑似广告链接/引流');
      suggestions.push('含链接或引流词，建议忽略');
    }
    if (settings.blockPhones && PHONE_RE.test(`${title} ${message}`)) {
      score = Math.max(score, 75);
      flags.push('疑似手机号/联系方式');
      suggestions.push('含联系方式，建议忽略');
    }
    if (localSongKeys && songKey && ACTIVE.has(st) && !localSongKeys.has(songKey)) {
      score = Math.max(score, 38);
      flags.push('本地曲库未收录这首歌');
      suggestions.push('接受前确认本地是否有可播放工程，否则先忽略');
    }

    const level = score >= 65 ? 'high' : score >= 35 ? 'medium' : 'low';
    const recommend = score >= 65 ? 'ignore' : score >= 35 ? 'review' : 'accept';
    return {
      ...r,
      governance: { score, level, flags, suggestions, recommend, active: ACTIVE.has(st) }
    };
  });

  const activeReviewed = reviewed.filter(r => r.governance.active);
  return {
    items: reviewed,
    settings,
    summary: {
      total: reviewed.length,
      active: activeReviewed.length,
      pending: activeReviewed.filter(r => String(r.status || 'pending') === 'pending').length,
      high: activeReviewed.filter(r => r.governance.level === 'high').length,
      medium: activeReviewed.filter(r => r.governance.level === 'medium').length,
      autoIgnore: activeReviewed.filter(r => r.governance.recommend === 'ignore').length,
      maxActive: settings.maxActive,
      overLimit: Math.max(0, activeReviewed.length - settings.maxActive),
      reviewedAt: now
    }
  };
}

module.exports = { DEFAULT_SETTINGS, normalizeSettings, reviewRequests };