(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LivePlayhead = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function sourceReady(src) {
    return !!(src && src.connected && src.deck && src.deck.ready);
  }

  /**
   * 按服务端 activeSource 选择当前活跃播放源；缺失 activeSource 时保持旧行为：
   * 优先 serato，其次 rekordbox。
   */
  function pickActiveState(payload) {
    const p = payload || {};
    const active = String(p.activeSource || '').toLowerCase();
    const rb = p.rekordbox || null;
    const sr = p.serato || null;
    if (active === 'rekordbox') {
      if (sourceReady(rb)) return { source: 'rekordbox', state: rb };
      if (sourceReady(sr)) return { source: 'serato', state: sr };
      return { source: 'rekordbox', state: rb || {} };
    }
    if (active === 'serato') {
      if (sourceReady(sr)) return { source: 'serato', state: sr };
      if (sourceReady(rb)) return { source: 'rekordbox', state: rb };
      return { source: 'serato', state: sr || {} };
    }
    if (sourceReady(sr)) return { source: 'serato', state: sr };
    if (sourceReady(rb)) return { source: 'rekordbox', state: rb };
    return { source: '', state: {} };
  }

  /**
   * 把服务端现场快照换算为同一套播放头：
   * - 只有 playState=playing 且时钟未 stale 才外推；
   * - 使用服务端 serverNow 作为锚点，补偿快照到浏览器之间的延迟；
   * - 首页预览和大屏都调用这个纯函数，避免两边各自用 deck.rate 判断导致状态分叉。
   */
  function resolveLivePlayhead(state, opts) {
    const o = opts || {};
    const s = state || {};
    const deck = s.deck || {};
    const nowMs = Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now();
    const sentAtRaw = Number(o.sentAt);
    const sentAt = Number.isFinite(sentAtRaw) && sentAtRaw > 0 ? sentAtRaw : nowMs;
    const clockFreshness = String(s.clockFreshness || deck.clockFreshness || '');
    let clockStale = !!(s.clockStale || deck.clockStale || clockFreshness === 'stale' ||
      s.playState === 'stale' || deck.playState === 'stale');
    let playState = String(s.playState || deck.playState || '');
    if (!playState) {
      if (clockStale) playState = 'stale';
      else if (!s.connected) playState = 'unknown';
      else if (Math.abs(Number(deck.rate) || 0) > 0.001) playState = 'playing';
      else playState = 'paused';
    }
    if (clockStale) playState = 'stale';
    const playing = !clockStale && playState === 'playing';
    const rawRate = Number(deck.rate);
    const rate = playing ? (Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 1) : 0;
    const rawPosMs = Math.max(0, (Number(deck.position) || 0) * 1000);
    const durationMs = Math.max(0, (Number(deck.duration) || 0) * 1000);
    let lagMs = 0;
    if (playing) lagMs = Math.max(0, Math.min(1500, nowMs - sentAt));
    let positionMs = Math.max(0, rawPosMs + lagMs * rate);
    if (durationMs > 0) positionMs = Math.min(durationMs, positionMs);
    return {
      valid: sourceReady(s),
      playing,
      playState,
      clockStale,
      clockFreshness,
      rate: playing ? rate : 1,
      timeRate: rate,
      positionMs,
      positionAt: sentAt,
      sentAt,
      lagMs
    };
  }

  return { pickActiveState, resolveLivePlayhead };
});