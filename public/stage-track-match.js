'use strict';
/**
 * 大屏侧「现场曲目 ↔ 当前屏幕曲目」匹配守卫。
 * 只有确认是同一首歌时，才允许把读盘软件的播放进度/暂停状态套到当前歌词上；
 * 切歌尚未同步时保持旧画面或显示“切歌同步中”，避免把上一首的暂停态套在新曲目上。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.StageTrackMatch = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  function norm(s) {
    return String(s == null ? '' : s)
      .toLowerCase()
      .replace(/\.[a-z0-9]{2,5}$/i, '')
      .replace(/[\s_\-—.–·/\\()[\]（）【】]+/g, '')
      .trim();
  }
  function stripDecor(s) {
    return String(s == null ? '' : s)
      .replace(/\.[a-z0-9]{2,5}$/i, '')
      .replace(/[\(（\[【\{<][^\)）\]】\}>]*[\)）\]】\}>]/g, ' ')
      .replace(/\b(?:feat\.?|ft\.?|featuring)\b.*$/i, ' ')
      .trim();
  }
  function variants(s) {
    const raw = String(s == null ? '' : s).trim();
    if (!raw) return [];
    const lead = raw.split(/[\(（\[【\{<]/)[0].trim();
    const out = [];
    for (const x of [norm(raw), norm(stripDecor(raw)), norm(lead)]) {
      if (x && x.length >= 2 && out.indexOf(x) < 0) out.push(x);
    }
    return out;
  }
  function inclusion(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    const short = a.length <= b.length ? a : b;
    const long = a.length <= b.length ? b : a;
    if (short.length < 2 || !long.includes(short)) return false;
    return short.length >= 4 || /[\u4e00-\u9fff]{2}/.test(short);
  }
  function usableArtist(a) {
    const s = String(a || '').trim();
    if (!s) return '';
    if (/^(?:https?:\/\/|www\.)|\.(?:com|cn|net|org|top|vip|xyz|me|cc)\b/i.test(s)) return '';
    return norm(s);
  }
  function artistCompatible(shownArtist, liveArtist) {
    const a = usableArtist(shownArtist);
    const b = usableArtist(liveArtist);
    if (!a || !b) return true;
    return inclusion(a, b);
  }
  function liveTrackFromPayload(d) {
    if (!d) return null;
    const ser = d.serato || {};
    const rb = d.rekordbox || {};
    const make = (x, source) => {
      if (!x || !x.connected) return null;
      const title = String(x.title || '').trim();
      const artist = String(x.artist || '').trim();
      const file = String(x.file || '').trim();
      if (!title && !artist && !file) return null;
      return { source, title, artist, file };
    };
    const src = String(d.activeSource || '');
    if (src === 'serato') {
      const hit = make(ser, 'serato');
      if (hit) return hit;
    } else if (src === 'rekordbox') {
      const hit = make(rb, 'rekordbox');
      if (hit) return hit;
    }
    return make(ser, 'serato') || make(rb, 'rekordbox');
  }
  function titlesMatch(shownTitle, shownArtist, live) {
    if (!shownTitle || !live) return false;
    const liveTitle = String(live.title || '');
    if (!liveTitle) return false;
    if (!artistCompatible(shownArtist, live.artist)) return false;
    const shownVars = variants(shownTitle).concat(variants([shownArtist || '', shownTitle].join(' ')));
    const liveVars = variants(liveTitle).concat(variants([live.artist || '', liveTitle].join(' ')));
    for (const a of shownVars) {
      for (const b of liveVars) {
        if (inclusion(a, b)) return true;
      }
    }
    return false;
  }
  function matchesShown(live, shown) {
    if (!live || !shown) return false;
    return titlesMatch(shown.title || '', shown.artist || '', live);
  }
  return { norm, variants, titlesMatch, matchesShown, liveTrackFromPayload };
});