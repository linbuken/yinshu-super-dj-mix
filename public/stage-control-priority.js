'use strict';
/**
 * 大屏播放控制优先级：
 *   现场 SSE live（最新） > 服务端上屏曲目 > 编辑页/首页本地预览 BroadcastChannel
 * 本地预览只能在没有现场有效状态、且不与其他工程冲突时生效，
 * 防止编辑页常驻广播的 playing:false 把大屏覆盖成暂停。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.StageControlPriority = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const LIVE_FRESH_MS = 2500;

  function isLiveFresh(lastLiveAt, now, windowMs) {
    const t = Number(lastLiveAt) || 0;
    if (!t) return false;
    const win = Number(windowMs) > 0 ? Number(windowMs) : LIVE_FRESH_MS;
    return Math.max(0, Number(now) || Date.now()) - t <= win;
  }

  function norm(s) {
    return String(s == null ? '' : s)
      .toLowerCase()
      .replace(/\.[a-z0-9]{2,5}$/i, '')
      .replace(/[\s_\-—.–·/\\()[\]（）【】]+/g, '')
      .trim();
  }

  /** 本地预览消息是否与当前服务端上屏曲目属于同一工程/同一首歌 */
  function previewMatchesServer(msg, serverTrack) {
    if (!msg || !serverTrack) return false;
    const m = msg || {};
    const s = serverTrack || {};
    const pairs = [
      [m.projectId, s.projectId],
      [m.audioId, s.audioId],
      [m.trackKey, s.trackKey]
    ];
    for (const [a, b] of pairs) {
      const x = String(a == null ? '' : a).trim();
      const y = String(b == null ? '' : b).trim();
      if (x && y) return x === y;
    }
    const mt = norm(m.title);
    const st = norm(s.title);
    if (mt && st && mt.length >= 2 && st.length >= 2) {
      return mt === st || (Math.min(mt.length, st.length) >= 4 && (mt.includes(st) || st.includes(mt)));
    }
    return false;
  }

  /**
   * 是否允许处理 BroadcastChannel 的 timeline 消息。
   * ctx: { liveFresh, serverActive, serverTrack }
   */
  function canAcceptPreviewTimeline(msg, ctx) {
    const c = ctx || {};
    if (c.liveFresh) return false;
    if (c.serverActive) return previewMatchesServer(msg, c.serverTrack);
    return true;
  }

  /**
   * 是否允许处理 BroadcastChannel 的 state 消息。
   * 首页转发的现场实时状态（source:'live'）在 SSE 不新鲜时可作为兜底；
   * 本地预览状态必须满足与服务端曲目同源或当前没有上屏曲目。
   */
  function canAcceptPreviewState(msg, ctx) {
    const c = ctx || {};
    if (c.liveFresh) return false;
    const m = msg || {};
    if (m.source === 'live') return true;
    if (c.serverActive) return previewMatchesServer(m, c.serverTrack);
    return true;
  }

  return {
    LIVE_FRESH_MS,
    isLiveFresh,
    previewMatchesServer,
    canAcceptPreviewTimeline,
    canAcceptPreviewState
  };
});