/* 充值后继续识别：记录因积分不足中断的识别任务，到账后通知现场页按当前曲目继续 */
(function () {
  'use strict';
  var KEY = 'lyriclab.recognize.pending.v1';
  var TTL_MS = 30 * 60 * 1000;
  var CHANNEL = 'yinshu-recognize-resume';
  var bc = null;

  function read() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return null;
      var p = JSON.parse(raw);
      return (p && typeof p === 'object') ? p : null;
    } catch (e) { return null; }
  }
  function write(p) {
    try { localStorage.setItem(KEY, JSON.stringify(p || {})); } catch (e) {}
  }
  function clear() {
    try { localStorage.removeItem(KEY); } catch (e) {}
  }
  function emit(p) {
    try { window.dispatchEvent(new CustomEvent('yinshu:recognize-resume-paid', { detail: p || null })); } catch (e) {}
    try { if (bc) bc.postMessage({ type: 'paid', paidAt: p && p.paidAt, flow: p && p.flow }); } catch (e) {}
  }
  function norm(info) {
    info = info || {};
    return {
      version: 1,
      at: Date.now(),
      paidAt: 0,
      resumeClaimedAt: 0,
      flow: String(info.flow || 'track-sync'),
      source: String(info.source || ''),
      trackKey: String(info.trackKey || ''),
      songId: String(info.songId || ''),
      file: String(info.file || ''),
      title: String(info.title || ''),
      artist: String(info.artist || ''),
      durationMs: Number(info.durationMs) || 0,
      autoScreen: !!info.autoScreen
    };
  }
  function peek() {
    var p = read();
    if (!p) return null;
    var at = Number(p.at) || 0;
    if (at && Date.now() - at > 24 * 60 * 60 * 1000) { clear(); return null; }
    return p;
  }
  function peekResume() {
    var p = peek();
    if (!p || !p.paidAt) return null;
    if (Date.now() - Number(p.paidAt) > TTL_MS) return null;
    return p;
  }
  function savePending(info) {
    var p = norm(info);
    write(p);
    return p;
  }
  function markPaid() {
    var p = peek();
    if (!p) return null;
    // 只接续最近一次因积分不足中断的识别，避免很久以前的待识别记录被无关充值误触发
    if (!p.at || Date.now() - Number(p.at) > TTL_MS) { clear(); return null; }
    p.paidAt = Date.now();
    p.resumeClaimedAt = 0;
    write(p);
    emit(p);
    return p;
  }
  function finishResume() {
    clear();
  }
  function cancelResume() {
    clear();
  }
  function hasPendingForAuto() {
    return !!peekResume();
  }
  function isMusicResume() {
    var p = peekResume();
    return !!(p && p.flow === 'live-music');
  }

  try {
    if (typeof BroadcastChannel === 'function') {
      bc = new BroadcastChannel(CHANNEL);
      bc.onmessage = function (ev) {
        if (!ev || !ev.data || ev.data.type !== 'paid') return;
        var p = peekResume();
        if (p) emit(p);
      };
    }
  } catch (e) {}
  try {
    window.addEventListener('storage', function (ev) {
      if (!ev || ev.key !== KEY || !ev.newValue) return;
      var p = peekResume();
      if (p) emit(p);
    });
  } catch (e) {}

  window.YinshuRecognizeResume = {
    KEY: KEY,
    savePending: savePending,
    peek: peek,
    peekResume: peekResume,
    markPaid: markPaid,
    finishResume: finishResume,
    cancelResume: cancelResume,
    hasPendingForAuto: hasPendingForAuto,
    isMusicResume: isMusicResume
  };
})();