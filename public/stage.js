'use strict';
/**
 * 现场大屏（独立输出窗口）
 *
 * 渲染已统一到 Canvas（RenderCore）：与导出共用同一套排版/扫色/描边/动画，
 * 不再依赖 DOM 与 CSS 动画。编辑页通过 BroadcastChannel 同步时间轴与播放状态。
 */
const $ = id => document.getElementById(id);
function stagePerf() {
  const perf = window.yinshuNative && window.yinshuNative.perf;
  if (perf && typeof perf === 'object') return perf;
  return { tier: 'a', dprCap: 2, maxCanvasSide: 0, defaultMaterialQuality: 'original', preloadNextBgVideo: true, bgVideoPreload: 'auto' };
}
const bc = new BroadcastChannel('lyriclab-stage');
const stageInstanceId = 'stage-' + Math.random().toString(36).slice(2) + '-' + Date.now().toString(36);

const STORE_KEY = 'lyriclab.stage.settings';
const PRESET_KEY = 'lyriclab.stage.presets';
const DATA_URL = { s2t: '/data/s2t.json', t2s: '/data/t2s.json' };

let settings = loadSettings();
const pageQuery = new URLSearchParams(location.search);
const stageEmbed = pageQuery.get('embed') === '1';
if (stageEmbed) document.documentElement.classList.add('stage-embed');
if (pageQuery.get('portrait') === '1') settings.portrait.enabled = true;
if (pageQuery.get('green') === '1') settings.portrait.green = true;
if (pageQuery.get('caption')) settings.portrait.caption = pageQuery.get('caption');
let timeline = null;
let title = '';
let audioId = '';
let projectId = '';
let state = { playing: false, baseMs: 0, baseWall: 0, rate: 1 };
const converters = {};

const canvas = $('stageCanvas');
const ctx = canvas.getContext('2d', { alpha: false });
let dirty = false;
let lastEcoFrameAt = 0;
let stageFrameRaf = 0;
let stageFrameTimer = 0;
let lastT = -1;
let activeTplTab = 'club';

/* ---------- 设置 ---------- */

function loadSettings() {
  let raw = {};
  try { raw = JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); } catch {}
  return StageStyle.normalizeSettings(raw);
}

function saveSettings() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch {}
}

function ensureFontLoaded(font) {
  if (!font || !document.fonts || !document.fonts.load) return;
  document.fonts.load(`100px "${font}"`, '夜色慢慢降临').catch(() => {}).then(() => {
    RenderCore.clearMeasureCache();
    markDirty();
  });
}

function applySettings() {
  document.body.classList.toggle('hide-lyrics', settings.hideLyrics);
  document.body.classList.toggle('blackout', settings.blackout);
  document.body.classList.toggle('portrait', !!settings.portrait.enabled);
  document.body.classList.toggle('green-screen', !!(settings.portrait.enabled && settings.portrait.green));
  const bHide = $('btnHide'), bBlack = $('btnBlack'), bStyle = $('btnStyle');
  if (bHide) bHide.classList.toggle('on', settings.hideLyrics);
  if (bBlack) bBlack.classList.toggle('on', settings.blackout);
  if (bStyle) bStyle.classList.toggle('on', !$('stylePanel').hidden);
  applyTicker();
  applyQr();
  applyLogo();
  syncStageDynAvailability();
  applyStreamStageClasses();
  markDirty();
}

/* ---------- 顶部滚条 ---------- */

let liveTracks = { current: null, next: null };
let stageDeckPrepSig = '';
let stageDeckPrepDecks = [];
let stageDeckPrepSeq = 0;
let currentBrightness = 100;
let tickerSig = '';
let screenMode = 'contain';
try { screenMode = localStorage.getItem('lyriclab.stage.screenMode') === 'cover' ? 'cover' : 'contain'; } catch {}
let lyricOffsetMs = 0;
let lagEcoStage = false;      // 手动防卡顿（首页按钮 / 大屏控制）
let remoteAutoLean = false;   // 首页自动检测同步过来的防卡顿
let localAutoLean = false;    // 大屏自身检测（帧率 / 长帧 / 内存）
let localAutoReason = '';
let leanMode = false;
let leanReason = '';
let lastLeanReportAt = 0;
let stagePerfGuard = (window.PerfGuard && typeof window.PerfGuard.createGuard === 'function')
  ? window.PerfGuard.createGuard() : null;
let stagePerfObserver = null;
try {
  if (stagePerfGuard && window.PerformanceObserver && PerformanceObserver.supportedEntryTypes
      && PerformanceObserver.supportedEntryTypes.indexOf('longtask') >= 0) {
    stagePerfObserver = new PerformanceObserver(list => {
      for (const e of list.getEntries()) stagePerfGuard.recordLongTask(e.duration);
    });
    stagePerfObserver.observe({ entryTypes: ['longtask'] });
  }
} catch (e) {}
let streamMode = null;
let streamAccentCanvas = null;
let liveLyricCanvas = null;
const STAGE_TO_LIVE_ENTER = { none: 'none', fade: 'fade', 'fade-up': 'rise', 'fade-down': 'fall', 'slide-right': 'left', 'slide-left': 'right', 'zoom-in': 'zoom', 'zoom-out': 'settle', 'bounce-in': 'pop', 'tilt': 'tilt-left', 'flip-in': 'flip-x', 'wipe': 'wipe', 'breathe': 'breathe', 'swing': 'swing' };
const STAGE_TO_LIVE_EXIT = { none: 'none', 'fade-out': 'fade', 'fade-up-out': 'rise', 'fade-down-out': 'fall', 'slide-out-left': 'left', 'slide-out-right': 'right', 'zoom-out-soft': 'zoom', 'zoom-in-out': 'settle', 'pop-out': 'pop', 'swing-out': 'swing', 'flip-out': 'flip-x', 'wipe-out': 'wipe', 'blur-out': 'breathe' };
function hasLiveTemplate() {
  const id = settings && settings.template;
  if (!id || !window.FanyuLiveEffects || !window.FanyuLyricPreview || !window.FanyuLiveStyle) return false;
  const presets = window.FanyuLiveEffects.presets || [];
  for (let i = 0; i < presets.length; i++) if (presets[i] && presets[i].id === id) return true;
  return false;
}
function paintLiveTemplate(tMs) {
  if (!hasLiveTemplate() || !timeline || !Array.isArray(timeline.segments) || !timeline.segments.length) return false;
  const segs = timeline.segments;
  const lines = [];
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const text = conv(seg.text);
    const start = (Number(seg.startMs) || 0) / 1000, end = (Number(seg.endMs) || 0) / 1000;
    if (!text || !(end > start)) continue;
    const line = { start, end, text };
    if (Array.isArray(seg.words) && seg.words.length) {
      line.words = seg.words.map(w => ({ text: conv(w.text), start: (Number(w.startMs) || 0) / 1000, end: (Number(w.endMs) || 0) / 1000 })).filter(w => w.text && w.end > w.start);
      if (!line.words.length) delete line.words;
    }
    lines.push(line);
  }
  if (!lines.length) return false;
  if (!liveLyricCanvas) { liveLyricCanvas = document.createElement('canvas'); liveLyricCanvas.width = 1920; liveLyricCanvas.height = 1080; }
  const lctx = liveLyricCanvas.getContext('2d');
  lctx.setTransform(1, 0, 0, 1, 0, 0);
  lctx.clearRect(0, 0, 1920, 1080);
  const s = settings;
  const pos = ['top', 'middle', 'bottom'].includes(s.position) ? s.position : 'bottom';
  const adjY = pos === 'top' ? -12 : pos === 'middle' ? -8 : 0;
  const size = Math.round((Number(s.fontSize) || 5.2) * 18.4);
  const gradientOn = !!(s.gradient && s.gradient.enabled);
  const liveStyle = {
    font: s.fontCjk || 'PingFang SC', size,
    base: s.unsungColor || '#ffffff', fill: s.sungColor || '#20bfff',
    outline: s.strokeColor || '#111111', outlineWidth: Number(s.strokeWidth) || 0,
    shadow: !!(s.shadow && s.shadow.enabled),
    gradient: gradientOn,
    gradientColors: gradientOn ? [s.gradient.c0, s.gradient.c1, s.gradient.c2] : [s.sungColor || '#20bfff', s.unsungColor || '#ffffff'],
    offsetX: Math.round(Math.max(-144, Math.min(144, (Number(s.offsetX) || 0) * 19.2))),
    offsetY: Math.round(Math.max(-600, Math.min(60, ((Number(s.offsetY) || 0) - adjY) * 10.8))),
    position: pos, sweep: true,
    sweepMode: (gradientOn && s.gradient.sweep === 'follow') ? 'auto' : 'uniform',
    enterEffect: STAGE_TO_LIVE_ENTER[s.enter] || 'fade', exitEffect: STAGE_TO_LIVE_EXIT[s.exit] || 'fade',
    fadeIn: Math.max(0.05, (Number(s.fadeInMs) || 300) / 1000),
    fadeOut: Math.max(0.05, (Number(s.fadeOutMs) || 300) / 1000),
    tailHold: s.holdTail === false ? 0 : Math.max(0, (Number(s.tailHoldMs) || 600) / 1000),
    staggerMs: Math.max(0, Math.min(80, Number(s.staggerMs) || 0)),
    charRandom: s.charRandom === true,
    hitMs: Math.max(100, Math.min(1000, Number(s.hitMs) || 380)),
    windowMs: Math.max(100, Math.min(1000, Number(s.windowMs) || 350)),
    emphasis: (s.emphasis && typeof s.emphasis === 'object') ? {
      enabled: s.emphasis.enabled === true,
      words: s.emphasis.words || '',
      color: s.emphasis.color || '#ffe24a',
      scale: Math.max(1, Math.min(1.6, Number(s.emphasis.scale) || 1.15)),
      box: s.emphasis.box === true
    } : { enabled: false, words: '', color: '#ffe24a', scale: 1.15, box: false }
  };
  const prefs = window.FanyuLiveEffects.settings({ effect: s.template, intensity: Math.max(0, Math.min(1, Number(s.intensity) || 0)), style: liveStyle });
  const style = window.FanyuLiveStyle.apply({ size, font: liveStyle.font }, prefs);
  window.FanyuLiveEffects.paint(liveLyricCanvas, lines, style, Math.max(0, tMs) / 1000, prefs, window.FanyuLyricPreview);
  const cw = canvas.width, ch = canvas.height;
  const k = screenMode === 'contain' ? Math.min(cw / 1920, ch / 1080) : Math.max(cw / 1920, ch / 1080);
  const dw = 1920 * k, dh = 1080 * k, dx = (cw - dw) / 2, dy = (ch - dh) / 2;
  ctx.drawImage(liveLyricCanvas, dx, dy, dw, dh);
  return true;
}
function mapStyleRawToStream(raw) {
  if (!raw || !window.FanyuStreamEngine) return null;
  const fx = { relay: 'dual_stack', star: 'starlight', clear: 'qingxu', white: 'fuguang' }[raw.streamFx] || 'dual_stack';
  const bg = { led: 'material', green916: 'green_916', greenFull: 'green_full', black916: 'black_916', none: 'material' }[raw.streamBg] || 'material';
  try {
    return window.FanyuStreamEngine.sanitizeState({
      enabled: !!raw.streamOn, effect: fx, bgMode: bg,
      showGuide: raw.streamGuide !== false, demoPreview: !!raw.streamDemo,
      boxX: raw.streamX, boxY: raw.streamY, boxWidth: raw.streamW, fontScale: raw.streamSize,
      starlightSplit: raw.streamStarSplit !== false, fuguangQuotes: raw.streamQuotes !== false
    });
  } catch { return null; }
}
function loadStreamFromStyleState() {
  try { return mapStyleRawToStream(JSON.parse(localStorage.getItem('yinshu.live.style.v1') || '{}')); } catch { return null; }
}
streamMode = loadStreamFromStyleState();
function applyStreamStageClasses() {
  const active = !!(streamMode && streamMode.enabled);
  const bg = active ? streamMode.bgMode : '';
  const winPortrait = (window.innerHeight || 0) > (window.innerWidth || 0) * 0.92;
  const crop916 = active && winPortrait && (bg === 'green_916' || bg === 'black_916');
  document.body.classList.toggle('stream-mode', active);
  document.body.classList.toggle('stream-portrait-crop', crop916);
  document.body.classList.toggle('stream-green-full', active && (bg === 'green_full' || (crop916 && bg === 'green_916')));
  document.body.classList.toggle('stream-black-bg', active && (bg === 'black_916' || crop916));
}

function cleanTrackName(track) {
  let s = typeof track === 'string' ? track : (track && track.title) || '';
  s = String(s).trim();
  if (!s) return '';
  if (window.FanyuTrackCleaner300 && window.FanyuTrackCleaner300.cleanTrackDisplay) {
    try {
      const r = window.FanyuTrackCleaner300.cleanTrackDisplay({ title: s, artist: (track && track.artist) || '', blockWords: settings.ticker.blockWords || '' });
      const clean = String((r && r.title) || '').trim();
      if (r && r.ok !== false && clean && clean !== '未知歌曲') return clean;
      return '';
    } catch {}
  }
  s = s.replace(/https?:\/\/\S+/gi, ' ')
    .replace(/(?:微信|wechat|vx|wx|qq|电话|tel)[:：]?\s*[\w+-]{3,}/gi, ' ')
    .replace(/[\[\]【】]/g, ' ')
    .replace(/[（(][^）)]{0,40}(?:remix|rmx|mix|bpm|dj|抖音|慢摇|串烧|完整版|无损|高品质)[^）)]{0,40}[）)]/gi, ' ')
    .replace(/\b(?:320k|192k|128k|kbps|flac|wav|mp3|hq|sq)\b/gi, ' ');
  for (const word of (settings.ticker.blockWords || '').split(/[,，\n\r]+/)) {
    const w = word.trim();
    if (w) s = s.split(w).join(' ');
  }
  return s.replace(/\s+/g, ' ').trim();
}

function applyTickerTokens(text) {
  return String(text || '').replace(/\{song\}/g, title || '现场');
}

function tickerSegments() {
  const t = settings.ticker;
  const segs = [];
  const current = cleanTrackName(liveTracks.current || (title ? { title } : null));
  if (t.showWelcome && t.welcomeText) segs.push(applyTickerTokens(t.welcomeText));
  if (t.showCurrent && current) segs.push('当前播放：' + current);
  const next = cleanTrackName(liveTracks.next);
  if (t.showNext && next && next !== current) segs.push('下一首：' + next);
  if (t.showContact && t.contactText) segs.push(applyTickerTokens(t.contactText));
  if (!segs.length && t.text) segs.push(applyTickerTokens(t.text));
  return segs;
}

function applyTicker(force) {
  const bar = $('tickerBar'), track = $('tickerText');
  if (!bar || !track) return;
  if (!settings.ticker.enabled || settings.blackout || settings.portrait.enabled || (streamMode && streamMode.enabled)) {
    bar.hidden = true;
    track.style.animation = 'none';
    tickerSig = '';
    return;
  }
  const welcomeBox = $('welcomeOverlay'), blessWall = $('blessingWall');
  const overlayOn = !!(welcomeBox && !welcomeBox.hidden) || !!(blessWall && !blessWall.hidden);
  const segs = tickerSegments();
  if (overlayOn || !segs.length) {
    bar.hidden = true;
    track.style.animation = 'none';
    tickerSig = '';
    return;
  }
  const t = settings.ticker;
  const sig = segs.join('||') + '@' + t.speed + '@' + t.fontSize + '@' + t.opacity;
  bar.hidden = false;
  if (!force && sig === tickerSig) return;
  tickerSig = sig;
  const unit = segs.map(x => `<span>${esc(x)}</span>`).join('<em>✦</em>');
  track.innerHTML = `<div class="tickerUnit">${unit}</div><div class="tickerUnit">${unit}</div>`;
  track.style.fontSize = Math.round(t.fontSize) + 'px';
  bar.style.height = Math.max(38, Math.round(t.fontSize) + 20) + 'px';
  const alpha = Math.max(0.4, Math.min(1, t.opacity / 100));
  bar.style.background = `linear-gradient(90deg, rgba(4,7,14,${alpha}), rgba(24,10,38,${(alpha * 0.72).toFixed(2)}) 60%, rgba(4,7,14,${alpha}))`;
  track.style.animation = 'none';
  void track.offsetWidth;
  const width = Math.max(1, track.scrollWidth / 2);
  const duration = Math.max(6, width / Math.max(20, t.speed));
  track.style.animation = `tickerMove ${duration.toFixed(2)}s linear infinite`;
}

let __liveCache = { at: 0, data: null };
async function fetchLiveShared(maxAgeMs) {
  const ttl = maxAgeMs == null ? 1200 : maxAgeMs;
  const now = Date.now();
  if (__liveCache.data && now - __liveCache.at < ttl) return __liveCache.data;
  const r = await fetch('/api/live', { cache: 'no-store' });
  const d = await r.json();
  __liveCache = { at: Date.now(), data: d };
  return d;
}

/* ── SSE：服务端主动推送（替代 2s/4s 轮询）；断线后自动回退低频轮询 ── */
let sseOk = false;
let sseES = null;
let sseRetry = 0;
let sseLastEventAt = 0;
let sseReconnectTimer = null;
function noteSseAlive() {
  sseOk = true;
  sseRetry = 0;
  sseLastEventAt = Date.now();
}
function scheduleSseReconnect(delay) {
  if (sseReconnectTimer) return;
  sseReconnectTimer = setTimeout(() => {
    sseReconnectTimer = null;
    connectEvents();
  }, Math.max(300, Number(delay) || 800));
}

function applyLivePayload(d) {
  if (!d) return;
  lastLiveEventAt = Date.now();
  // 1) 播放位置：严格按服务端 activeSource 选源，避免双软件同时运行时用错播放头
  const s = d.serato || {};
  const rbState = d.rekordbox || {};
  let activeSrc = String(d.activeSource || '').toLowerCase();
  let activeState = rbState;
  let deck = null;
  if (window.LivePlayhead && LivePlayhead.pickActiveState) {
    const picked = LivePlayhead.pickActiveState(d);
    activeSrc = picked.source || activeSrc;
    activeState = picked.state || rbState;
    deck = activeState && activeState.connected && activeState.deck && activeState.deck.ready ? activeState.deck : null;
  } else {
    if (activeSrc === 'rekordbox' || (!activeSrc && rbState.connected && !s.connected)) activeState = rbState;
    else activeState = s;
    if (activeState.connected && activeState.deck && activeState.deck.ready) deck = activeState.deck;
    if (!deck) {
      const rb = d.rekordbox || null;
      if (rb && rb.connected && rb.deck && rb.deck.ready && Number.isFinite(Number(rb.deck.position))) { activeState = rb; deck = rb.deck; }
    }
  }
  const usingRekordbox = activeSrc === 'rekordbox' || (!activeSrc && rbState.connected && !s.connected);
  const rbMinimized = !!(usingRekordbox && (rbState.minimized || (rbState.running && rbState.windowEmpty && /最小化/.test(String(rbState.windowEmptyTip || rbState.probeReason || '')))));
  const rbMinimizedTip = rbMinimized
    ? (rbState.windowEmptyTip || rbState.probeReason || 'rekordbox 窗口已最小化，无法实时读取曲目；请恢复窗口，恢复后会自动继续同步')
    : '';
  const warnEl = $('liveWarn');
  if (warnEl) {
    warnEl.hidden = !rbMinimizedTip;
    warnEl.textContent = rbMinimizedTip ? ('⚠ ' + rbMinimizedTip) : '';
  }
  const live = window.StageTrackMatch ? StageTrackMatch.liveTrackFromPayload(d) : null;
  const shown = title ? { title, artist: (lastServerTrack && lastServerTrack.artist) || '' } : null;
  const matched = !!(shown && live && StageTrackMatch.matchesShown(live, shown));
  if (deck) {
    // 记录最新的现场有效状态：在此窗口内，编辑页/首页的本地预览广播不能覆盖现场时钟
    liveControlAt = Date.now();
    if (!screenTrackApplied && serverTrackActive()) ensureServerScreenApplied();
    const ph = window.LivePlayhead && LivePlayhead.resolveLivePlayhead
      ? LivePlayhead.resolveLivePlayhead(activeState, { sentAt: Number(d.serverNow) || Date.now(), now: Date.now() })
      : (() => {
          const rate = Number(deck.rate) || 0;
          const rbPlayState = String(rbState.playState || deck.playState || '');
          const clockFresh = String(rbState.clockFreshness || deck.clockFreshness || '');
          const clockStale = !!(rbState.clockStale || deck.clockStale || clockFresh === 'stale');
          const playing = !clockStale && (rbPlayState ? rbPlayState === 'playing' : Math.abs(rate) > 0.001);
          const rawPos = Number(deck.position) || 0;
          const dur = Number(deck.duration) || 0;
          const posSec = dur > 0 ? Math.min(Math.max(0, rawPos), dur) : Math.max(0, rawPos);
          return { playing, playState: rbPlayState, clockStale, rate: playing ? (Math.abs(rate) > 0.001 ? rate : 1) : 1, positionMs: posSec * 1000 };
        })();
    const playing = !!ph.playing;
    const clockStale = !!ph.clockStale || ph.playState === 'stale';
    const rbPlayState = ph.playState;
    if (!shown || matched) {
      // 最小化期间仍按最后一次速度外推当前曲目，恢复窗口后探针会用真实位置校准；
      // 但状态必须明确提示“已最小化”，不能伪装成正常实时同步。
      // 现场流使用更小的硬对齐阈值（80ms），保证大屏与首页预览落在同一句歌词上。
      applyState({ playing, currentTimeMs: ph.positionMs, rate: playing ? ph.rate : 1 }, { hardSeekMs: 80 });
      markDirty();
      if (rbMinimizedTip) setStatus(true, playing, '已连接 · rekordbox 已最小化，请恢复窗口同步');
      else if (clockStale) setStatus(true, false, '已连接 · 同步暂缓，正在重新读取 rekordbox');
      else setStatus(true, playing, '');
    } else if (rbMinimizedTip) {
      setStatus(true, undefined, '已连接 · rekordbox 已最小化，请恢复窗口同步');
    } else {
      // 现场曲目与屏幕曲目不一致：绝不把新歌的进度/暂停态套到旧歌词上，
      // 但必须立刻停住旧歌词时钟，否则会表现为“读盘软件已暂停，歌词仍在播放”。
      applyState({ playing: false, currentTimeMs: nowMs(), rate: 1 });
      setStatus(true, false, '已连接 · 切歌同步中');
      markDirty();
    }
  } else if (rbMinimizedTip) {
    setStatus(true, undefined, '已连接 · rekordbox 已最小化，请恢复窗口同步');
  }
  // 2) A/B 盘曲名与按钮状态
  const remote = (activeState && activeState.remote) || s.remote;
  const remoteOn = !!(remote && remote.connected);
  const decks = (remoteOn && Array.isArray(remote.decks) ? remote.decks : []).filter(x => x && x.valid && x.title);
  const cur = remoteOn ? (decks.find(x => remote.deck && x.title === remote.deck.title && x.artist === remote.deck.artist) || decks[0] || null) : null;
  const next = remoteOn ? (decks.find(x => x !== cur && x.title !== (cur && cur.title)) || null) : null;
  liveTracks = { current: cur, next };
  const idx = remote && (remote.deckIndex === 1 ? 1 : 0);
  const a = $('btnDeckA'), b = $('btnDeckB');
  if (a && b) {
    a.classList.toggle('on', !!(remoteOn && idx === 0));
    b.classList.toggle('on', !!(remoteOn && idx === 1));
    a.disabled = !remoteOn;
    b.disabled = !remoteOn;
    if (!remoteOn) { a.title = '盘 A'; b.title = '盘 B'; }
  }
  if (remoteOn && remote && Array.isArray(remote.decks)) ensureStageDeckPrep(remote.decks, 'serato');
  else if (usingRekordbox && rbState.connected && Array.isArray(rbState.decks)) {
    ensureStageDeckPrep(rbState.decks.map(d => d ? { ...d, index: d.deckIndex, valid: !!(d.title || d.artist) } : null), 'rekordbox');
  }
  if (settings.ticker.enabled) applyTicker();
}

function applyStageDeckTitles() {
  const a = $('btnDeckA'), b = $('btnDeckB');
  const list = [a, b];
  for (let i = 0; i < 2; i++) {
    const btn = list[i];
    if (!btn) continue;
    const p = stageDeckPrepDecks.find(x => x && Number(x.index) === i);
    if (p && p.valid) {
      const msg = (p.preparation && p.preparation.message) || '';
      btn.title = `${p.label || 'AB'[i]} 盘：${p.title || '未命名'}${p.artist ? ' - ' + p.artist : ''}${msg ? ' · ' + msg : ''}`;
      btn.dataset.prep = (p.preparation && p.preparation.status) || '';
    } else {
      btn.title = '盘 ' + 'AB'[i];
      btn.dataset.prep = '';
    }
  }
}

function ensureStageDeckPrep(decks, source) {
  const src = source === 'rekordbox' ? 'rekordbox' : 'serato';
  const sig = src + '|' + decks.slice(0, 4).map(d => d && d.valid ? [d.file || '', d.title || '', d.artist || ''].join('\u0001') : '').join('\u0002');
  if (!decks.some(d => d && d.valid)) { stageDeckPrepSig = ''; stageDeckPrepDecks = []; applyStageDeckTitles(); return; }
  if (sig === stageDeckPrepSig) return;
  stageDeckPrepSig = sig;
  const seq = ++stageDeckPrepSeq;
  fetch('/api/decks/prepare?source=' + encodeURIComponent(src), { cache: 'no-store' })
    .then(r => (r && r.ok ? r.json() : null))
    .then(j => {
      if (seq !== stageDeckPrepSeq || !j || !j.ok) return;
      stageDeckPrepDecks = Array.isArray(j.decks) ? j.decks : [];
      applyStageDeckTitles();
    })
    .catch(() => {});
}

function connectEvents() {
  if (typeof EventSource === 'undefined') return;
  if (sseReconnectTimer) { clearTimeout(sseReconnectTimer); sseReconnectTimer = null; }
  try { if (sseES) sseES.close(); } catch {}
  let es;
  try { es = new EventSource('/api/events'); } catch { return; }
  sseES = es;
  es.addEventListener('open', () => {
    noteSseAlive();
    // 断线期间可能错过曲目切换：连上后立即补拉一次当前大屏状态，不等下一轮轮询
    try { pollScreen(true); } catch {}
    loadMpQr(); syncControlSwitches();
  });
  es.addEventListener('ping', () => { noteSseAlive(); });
  es.addEventListener('screen', ev => {
    noteSseAlive();
    try {
      const data = JSON.parse(ev.data);
      if (data) applyScreen(data);
    } catch {}
    syncControlSwitches();
  });
  es.addEventListener('live', ev => {
    noteSseAlive();
    try { applyLivePayload(JSON.parse(ev.data)); } catch {}
  });
  es.addEventListener('gifts', () => {
    noteSseAlive();
    // 礼物/点歌变化：只在有变化时拉一次（含云端合并的大屏状态）
    fetch('/api/screen', { cache: 'no-store' })
      .then(r => r.json())
      .then(d => { if (d && d.ok && d.screen) applyScreen(d.screen); })
      .catch(() => {});
  });
  es.addEventListener('interact-qr', () => { noteSseAlive(); loadMpQr(); syncControlSwitches(); });
  es.addEventListener('interact-notify', ev => {
    noteSseAlive();
    try {
      const d = JSON.parse(ev.data || '{}');
      if (Array.isArray(d.items)) ingestStageDynItems(d.items);
    } catch {}
  });
  es.addEventListener('error', () => {
    sseOk = false;
    sseRetry += 1;
    // 不能永久关闭 EventSource（之前重试超过 6 次就 close，重启服务后大屏只剩 10 秒轮询，表现就是切歌后歌词慢半拍）。
    // 断开期间立刻拉一次 /api/screen 兜底；若浏览器把它置为 CLOSED，则主动安排重连。
    try { pollScreen(); } catch {}
    try { pollLiveTracks(); } catch {}
    if (es.readyState === 2) scheduleSseReconnect(Math.min(2500, 500 + sseRetry * 400));
  });
}

async function pollLiveTracks() {
  if (sseOk) return; // SSE 正常时不需要轮询
  try {
    const d = await fetchLiveShared(1500);
    if (d) applyLivePayload(d);
  } catch {}
}
pollLiveTracks();
setInterval(() => { if (!document.hidden) pollLiveTracks(); }, 10000); // SSE 断线时的兜底轮询

async function selectDeck(index) {
  try {
    const r = await fetch('/api/serato/remote/select', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ index })
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.ok) throw new Error(d.error || '切换失败');
    $('statusText').textContent = index === 0 ? '已切到 A 盘' : '已切到 B 盘';
    await pollLiveTracks();
  } catch (e) {
    $('statusText').textContent = '切盘失败：' + e.message;
  }
}
$('btnDeckA').addEventListener('click', () => selectDeck(0));
$('btnDeckB').addEventListener('click', () => selectDeck(1));

/* ---------- 二维码 / Logo 图层 ---------- */

const ASSET_KEY = 'lyriclab.stage.assets';

function loadAssetMap() {
  try {
    const raw = JSON.parse(localStorage.getItem(ASSET_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}

function assetMeta(id) {
  if (!id) return null;
  const value = loadAssetMap()[id];
  if (typeof value !== 'string') return null;
  if (value.startsWith('data:image/')) return { kind: 'image', url: value };
  if (value.startsWith('data:video/')) return { kind: 'video', url: value };
  if (value.startsWith('idb:')) return { kind: 'video', id };
  return null;
}

function assetUrl(id) {
  const meta = assetMeta(id);
  return meta && meta.kind === 'image' ? meta.url : '';
}

function registerAsset(id, value) {
  const map = loadAssetMap();
  map[id] = value;
  const keys = Object.keys(map);
  while (keys.length > 10) delete map[keys.shift()];
  try { localStorage.setItem(ASSET_KEY, JSON.stringify(map)); } catch {
    const recent = Object.keys(map).slice(-4).reduce((out, k) => (out[k] = map[k], out), {});
    try { localStorage.setItem(ASSET_KEY, JSON.stringify(recent)); } catch {}
  }
}

function storeAsset(dataUrl) {
  const id = 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  registerAsset(id, dataUrl);
  return id;
}

/* 视频 Logo 体积大，放 IndexedDB，避免撑爆 localStorage */
let assetDbPromise = null;
function openAssetDb() {
  if (assetDbPromise) return assetDbPromise;
  assetDbPromise = new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('当前浏览器不支持视频 Logo'));
    const req = indexedDB.open('lyriclab.assets', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('无法打开素材库'));
  });
  return assetDbPromise;
}

async function putVideoAsset(id, blob) {
  const db = await openAssetDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction('files', 'readwrite');
    tx.objectStore('files').put(blob, id);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error('视频保存失败'));
  });
  registerAsset(id, 'idb:video');
}

async function getVideoAsset(id) {
  const db = await openAssetDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('files', 'readonly');
    const req = tx.objectStore('files').get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error || new Error('视频读取失败'));
  });
}

const videoUrlCache = new Map();
async function videoAssetUrl(id) {
  if (videoUrlCache.has(id)) return videoUrlCache.get(id);
  const meta = assetMeta(id);
  if (!meta) return '';
  if (meta.url) return meta.url;
  const blob = await getVideoAsset(id);
  if (!blob) return '';
  const url = URL.createObjectURL(blob);
  videoUrlCache.set(id, url);
  return url;
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片格式无法识别'));
    img.src = src;
  });
}

async function imageFileToPng(file, maxSide) {
  const raw = await readFileAsDataURL(file);
  const img = await loadImageElement(raw);
  const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.width * scale));
  c.height = Math.max(1, Math.round(img.height * scale));
  const cx = c.getContext('2d');
  cx.imageSmoothingQuality = 'high';
  cx.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/png');
}

function applyQr() {
  const card = $('qrCard');
  if (!card) return;
  const q = settings.qr;
  const url = assetUrl(q.imageId);
  if (!q.enabled || !url || settings.blackout || settings.portrait.enabled || (streamMode && streamMode.enabled)) { card.hidden = true; return; }
  card.hidden = false;
  card.style.width = Math.round(($('stage').clientWidth || 1280) * q.size / 100) + 'px';
  card.style.left = q.x + '%';
  card.style.top = q.y + '%';
  card.style.opacity = q.opacity / 100;
  $('qrTitle').textContent = q.title;
  $('qrTitle').hidden = !q.title;
  $('qrSub').textContent = q.sub;
  $('qrSub').hidden = !q.sub;
  if ($('qrImg').getAttribute('src') !== url) $('qrImg').src = url;
  try { applyMpQr(); } catch {}
}

/* 观众互动 · 微信小程序码：仅当后台开启礼物或点歌时显示 */
let mpQrState = { show: false, code: '', qr: '', gift: false, song: false, scene: '', path: '' };
let mpQrBusy = false;
async function loadMpQr() {
  if (mpQrBusy) return;
  mpQrBusy = true;
  try {
    const r = await fetch('/api/interact/qr', { cache: 'no-store' });
    if (!r.ok) return;
    const d = await r.json();
    mpQrState = {
      show: !!(d && d.show), code: (d && d.code) || '', qr: (d && d.qr) || '',
      gift: !!(d && d.gift), song: !!(d && d.song),
      scene: (d && d.scene) || '', path: (d && d.path) || ''
    };
    applyMpQr();
  } catch {} finally {
    mpQrBusy = false;
  }
}
function applyMpQr() {
  const card = $('mpQrCard');
  if (!card) return;
  const hide = !mpQrState.show || !mpQrState.qr || settings.blackout || settings.portrait.enabled || (streamMode && streamMode.enabled);
  if (hide) { card.hidden = true; return; }
  card.hidden = false;
  const img = $('mpQrImg');
  if (img && img.getAttribute('src') !== mpQrState.qr) img.src = mpQrState.qr;
  const t = $('mpQrTitle');
  if (t) {
    const parts = [];
    if (mpQrState.gift) parts.push('送礼');
    if (mpQrState.song) parts.push('点歌');
    t.textContent = '微信扫码' + (parts.length ? ' · ' + parts.join(' / ') : '');
  }
  const sub = $('mpQrSub');
  if (sub) {
    sub.textContent = '扫码直接进入当前活动现场';
    sub.hidden = false;
  }
}
loadMpQr();
// 二维码状态由 SSE `interact-qr` 事件驱动；仅在独立大屏且 SSE 超过 15s 无事件时兜底拉取。
// 首页嵌入预览（?embed=1）只初始化一次，避免空闲每 20s 请求 /api/interact/qr。
if (!stageEmbed) {
  setInterval(function () {
    if (!document.hidden && Date.now() - sseLastEventAt > 15000) loadMpQr();
  }, 20000);
}

let logoApplyToken = 0;
async function applyLogo() {
  const el = $('stageLogo');
  if (!el) return;
  const img = $('stageLogoImg');
  const video = $('stageLogoVideo');
  const l = settings.logo;
  const token = ++logoApplyToken;
  if (!l.enabled || !l.imageId || settings.blackout || settings.portrait.enabled || (streamMode && streamMode.enabled)) {
    el.hidden = true;
    video.pause();
    return;
  }
  const meta = assetMeta(l.imageId);
  if (!meta) { el.hidden = true; video.pause(); return; }
  el.hidden = false;
  el.style.width = Math.round(($('stage').clientWidth || 1280) * l.size / 100) + 'px';
  el.style.left = l.x + '%';
  el.style.top = l.y + '%';
  el.style.opacity = l.opacity / 100;
  const anim = Math.max(0, Math.min(100, Number(l.anim) || 0));
  el.classList.toggle('logo-anim', anim > 0 && meta.kind !== 'video');
  el.style.setProperty('--logo-anim-dur', Math.max(0.9, 4.2 - anim * 0.032).toFixed(2) + 's');
  el.style.setProperty('--logo-anim-scale', (1 + anim * 0.0008).toFixed(3));
  if (meta.kind === 'video') {
    img.hidden = true;
    video.hidden = false;
    let url = '';
    try { url = await videoAssetUrl(l.imageId); } catch { url = ''; }
    if (token !== logoApplyToken) return;
    if (!url) { el.hidden = true; return; }
    if (video.dataset.assetId !== l.imageId) {
      video.dataset.assetId = l.imageId;
      video.src = url;
      video.load();
    }
    video.play().catch(() => {});
  } else {
    video.pause();
    video.hidden = true;
    img.hidden = false;
    if (img.getAttribute('src') !== meta.url) img.src = meta.url;
  }
}

function bindLogoDrag() {
  const el = $('stageLogo');
  if (!el) return;
  let drag = null;
  el.addEventListener('pointerdown', e => {
    if (!settings.logo.enabled) return;
    const stageRect = $('stage').getBoundingClientRect();
    drag = {
      sx: e.clientX, sy: e.clientY,
      ox: settings.logo.x, oy: settings.logo.y,
      w: Math.max(1, stageRect.width), h: Math.max(1, stageRect.height)
    };
    el.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  el.addEventListener('pointermove', e => {
    if (!drag) return;
    const x = Math.max(2, Math.min(98, drag.ox + (e.clientX - drag.sx) / drag.w * 100));
    const y = Math.max(2, Math.min(98, drag.oy + (e.clientY - drag.sy) / drag.h * 100));
    settings = StageStyle.normalizeSettings({
      ...settings,
      logo: { ...settings.logo, x: Math.round(x), y: Math.round(y) }
    });
    saveSettings();
    $('stLogoX').value = Math.round(x);
    $('vLogoX').textContent = Math.round(x) + '%';
    $('stLogoY').value = Math.round(y);
    $('vLogoY').textContent = Math.round(y) + '%';
    applyLogo();
  });
  const end = () => { drag = null; };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

/* ---------- 字体列表 ---------- */

async function loadFontOptions() {
  let fonts = [];
  try {
    fonts = await (await fetch('/fonts/fonts.json')).json();
  } catch {
    return;
  }
  const fill = (sel, lang, current) => {
    if (!sel) return;
    const items = fonts.filter(f => f.lang === lang);
    sel.innerHTML = items.map(f =>
      `<option value="${f.family}"${f.family === current ? ' selected' : ''}>${f.label}</option>`
    ).join('');
    if (current && !items.some(f => f.family === current)) {
      const o = document.createElement('option');
      o.value = current; o.textContent = current; o.selected = true;
      sel.appendChild(o);
    }
    sel.value = current;
  };
  fill($('fontLatin'), 'latin', settings.fontLatin);
  fill($('fontCjk'), 'zh', settings.fontCjk);
}

/* ---------- 简繁转换 ---------- */

async function ensureConverter(mode) {
  if (mode === 'off' || converters[mode]) return;
  try {
    const map = await (await fetch(DATA_URL[mode])).json();
    converters[mode] = StageStyle.createConverter(map);
  } catch (e) {
    console.warn('简繁词表加载失败', mode, e);
    converters[mode] = t => String(t == null ? '' : t);
  }
  markDirty();
}

function conv(text) {
  const fn = converters[settings.variant];
  return fn ? fn(text) : String(text == null ? '' : text);
}

/* ---------- 时间 ---------- */

const clock = StageClock.create();
const nowMs = () => clock.now(performance.now());

function applyState(m, opts) {
  clock.update(m, performance.now(), opts || null);
  state.playing = m.playing === true;
}

/* ---------- 渲染 ---------- */

let lastResizeKey = '';
function resize() {
  const perf = stagePerf();
  const dprCap = Math.min(2, Math.max(1, Number(perf.dprCap) || 2));
  const dpr = Math.min(dprCap, window.devicePixelRatio || 1);
  const hostW = Math.max(1, window.innerWidth || 1280);
  const hostH = Math.max(1, window.innerHeight || 720);
  const portrait = !!(settings && settings.portrait && settings.portrait.enabled);
  let cssW, cssH, left = null, top = null;
  if (portrait) {
    cssH = hostH;
    cssW = cssH * 9 / 16;
    if (cssW > hostW) { cssW = hostW; cssH = cssW * 16 / 9; }
    cssW = Math.round(cssW);
    cssH = Math.round(cssH);
    left = Math.round((hostW - cssW) / 2);
    top = Math.round((hostH - cssH) / 2);
  } else if (screenMode === 'contain') {
    cssW = hostW; cssH = cssW * 9 / 16;
    if (cssH > hostH) { cssH = hostH; cssW = cssH * 16 / 9; }
    cssW = Math.max(1, Math.round(cssW));
    cssH = Math.max(1, Math.round(cssH));
    left = Math.round((hostW - cssW) / 2);
    top = Math.round((hostH - cssH) / 2);
  } else {
    cssW = hostW;
    cssH = hostH;
  }
  let w = Math.max(1, Math.round(cssW * dpr));
  let h = Math.max(1, Math.round(cssH * dpr));
  const maxCanvasSide = Math.max(0, Number(perf.maxCanvasSide) || 0);
  if (maxCanvasSide > 0 && Math.max(w, h) > maxCanvasSide) {
    const scale = maxCanvasSide / Math.max(w, h);
    w = Math.max(1, Math.round(w * scale));
    h = Math.max(1, Math.round(h * scale));
  }
  const sm = streamMode || {};
  const safe = $('portraitSafe');
  const safeVisible = !!(safe && portrait && settings.portrait.safe !== false);
  // 只在布局真正变化时写 DOM：视频背景每帧都会重绘，逐帧改 style / class 会触发布局与样式重算，导致画面抖动
  const layoutKey = [dpr, hostW, hostH, screenMode, portrait ? 1 : 0, w, h, left, top,
    sm.enabled ? 1 : 0, sm.bgMode || '', sm.demoPreview ? 1 : 0, safeVisible ? 1 : 0].join('|');
  if (layoutKey === lastResizeKey) return;
  lastResizeKey = layoutKey;
  applyStreamStageClasses();
  if (portrait || screenMode === 'contain') {
    canvas.style.inset = 'auto';
    canvas.style.left = left + 'px';
    canvas.style.top = top + 'px';
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
  } else {
    ['inset', 'left', 'top', 'width', 'height'].forEach(k => { canvas.style[k] = ''; });
  }
  if (canvas.width !== w || canvas.height !== h) {
    // 改画布尺寸会清空内容 → 先把当前画面备份，改完立刻贴回，避免闪黑
    let snapshot = null;
    try {
      if (canvas.width > 0 && canvas.height > 0) {
        snapshot = document.createElement('canvas');
        snapshot.width = canvas.width;
        snapshot.height = canvas.height;
        snapshot.getContext('2d').drawImage(canvas, 0, 0);
      }
    } catch {}
    canvas.width = w;
    canvas.height = h;
    if (snapshot) {
      try { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(snapshot, 0, 0, w, h); } catch {}
    }
    markDirty();
  }
  if (safe) {
    safe.hidden = !safeVisible;
    if (safeVisible) {
      const padX = Math.round(cssW * 0.05), padY = Math.round(cssH * 0.05);
      safe.style.left = (left + padX) + 'px';
      safe.style.top = (top + padY) + 'px';
      safe.style.width = (cssW - padX * 2) + 'px';
      safe.style.height = (cssH - padY * 2) + 'px';
    }
  }
}

/* ---------- 现场背景 / 照片轮播 ---------- */

const bgMedia = new Map();

const STAGE_MATERIAL_QUALITY_KEY = 'yinshu.material.quality.v1';
function stageMaterialQuality(id) {
  try {
    const map = JSON.parse(localStorage.getItem(STAGE_MATERIAL_QUALITY_KEY) || '{}');
    const explicit = map && map[String(id || '')];
    if (explicit === '1080') return '1080';
    if (explicit === 'original') return 'original';
    return stagePerf().defaultMaterialQuality === '1080' ? '1080' : 'original';
  } catch { return stagePerf().defaultMaterialQuality === '1080' ? '1080' : 'original'; }
}
function stageMaterialFileUrl(id, inline = true) {
  const key = String(id || '').trim();
  if (!key) return '';
  const base = `/api/materials/${encodeURIComponent(key)}/file?inline=1`;
  return stageMaterialQuality(key) === '1080' ? base + '&quality=1080' : base;
}
function bgMediaUrl(item) {
  return stageMaterialFileUrl(item.materialId, true);
}

function ensureBgMedia(item) {
  if (!item || !item.materialId) return null;
  const key = item.materialId + ':' + item.kind;
  let rec = bgMedia.get(key);
  if (rec) return rec;
  rec = { kind: item.kind, el: null, ready: false, iw: 0, ih: 0 };
  if (item.kind === 'video') {
    const v = document.createElement('video');
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    v.preload = stagePerf().bgVideoPreload === 'metadata' ? 'metadata' : 'auto';
    v.src = bgMediaUrl(item);
    // 只预载、不自动播放：由 drawBackground 决定当前该播哪一条，
    // 否则多个素材会同时解码，导致顺序轮播时掉帧抖动。
    const markDimensions = () => {
      if (v.videoWidth && v.videoHeight) { rec.iw = v.videoWidth; rec.ih = v.videoHeight; }
    };
    const markReady = () => {
      markDimensions();
      // 只有拿到首帧（HAVE_CURRENT_DATA）才算就绪，避免元数据到了就切过去画黑帧。
      if (rec.ready || v.readyState < 2) return;
      rec.ready = true;
      markDirty();
    };
    v.addEventListener('loadedmetadata', markDimensions);
    v.addEventListener('loadeddata', markReady);
    v.addEventListener('canplay', markReady);
    rec.el = v;
  } else {
    const img = new Image();
    img.onload = () => { rec.ready = true; rec.iw = img.naturalWidth || 0; rec.ih = img.naturalHeight || 0; markDirty(); };
    img.onerror = () => { rec.ready = false; };
    img.src = bgMediaUrl(item);
    rec.el = img;
  }
  bgMedia.set(key, rec);
  return rec;
}

// 背景轮播使用独立于歌词时钟的连续毫秒时钟，暂停/跳播不会让素材跳回或来回切。
let bgSeqStartAt = (typeof performance !== 'undefined' ? performance.now() : Date.now());
let bgSeqSig = '';
function bgClockMs() {
  const b = settings.background || {};
  const sig = (b.items || []).map(x => String(x.materialId || '') + ':' + String(x.kind || '')).join('|')
    + '|' + Number(b.seconds || 0) + '|' + String(b.playMode || 'seq') + '|' + Number(b.activeIndex || 0);
  const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  if (sig !== bgSeqSig) { bgSeqSig = sig; bgSeqStartAt = now; }
  return Math.max(0, now - bgSeqStartAt);
}

function bgSlotIndex(b, tMs) {
  const items = b.items || [];
  const n = items.length;
  if (!n) return -1;
  const mode = b.playMode || 'seq';
  if (mode === 'single') return 0;
  if (mode === 'music') return Math.max(0, Math.min(n - 1, Number(b.activeIndex) || 0));
  // tMs 是毫秒，b.seconds 是秒；之前漏乘 1000 导致多素材每秒切换上百次（看起来就是两个视频闪烁）。
  const spanMs = Math.max(1, Number(b.seconds) || 1) * 1000;
  const slot = Math.floor(Math.max(0, Number(tMs) || 0) / spanMs);
  if (mode === 'random') {
    const cycle = Math.floor(slot / n), pos = slot % n;
    let seed = 2166136261 ^ Math.imul(cycle + 1, 2654435761);
    for (const item of items) {
      const id = String(item.materialId || '');
      for (let i = 0; i < id.length; i++) { seed ^= id.charCodeAt(i); seed = Math.imul(seed, 16777619); }
    }
    const arr = items.map((_, i) => i);
    for (let i = arr.length - 1; i > 0; i--) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const j = seed % (i + 1);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr[pos];
  }
  return slot % n;
}

let lastBgRec = null;   // 上一帧成功绘制的素材（切换瞬间兜底，避免黑帧）
let lastBgKey = '';

function pauseOtherBgVideo(keep) {
  for (const rec of bgMedia.values()) {
    if (rec === keep) continue;
    if (rec.kind === 'video' && rec.el && !rec.el.paused) {
      try { rec.el.pause(); } catch {}
    }
  }
}

function drawBackground() {
  const b = settings.background;
  if (!b || !b.enabled || !b.items.length || settings.blackout) return false;
  const idx = bgSlotIndex(b, bgClockMs());
  if (idx < 0) return false;
  const items = b.items;
  const n = items.length;
  const item = items[idx];

  // 预载下一个素材：短暂 play 一下促使浏览器缓冲（随后立即暂停），切过去时已经 ready
  // C 档（老 Intel / 低内存）关闭预载，避免同时创建第二个视频解码器。
  if (n > 1 && stagePerf().preloadNextBgVideo !== false) {
    try {
      const nextRec = ensureBgMedia(items[(idx + 1) % n]);
      if (nextRec && nextRec.kind === 'video' && nextRec.el && !nextRec.ready && !nextRec.el.dataset.warmed) {
        nextRec.el.dataset.warmed = '1';
        nextRec.el.play().then(() => { try { nextRec.el.pause(); } catch {} }).catch(() => {});
      }
    } catch {}
  }

  const rec = ensureBgMedia(item);
  const key = String(item.materialId || '') + ':' + (item.kind || 'image');

  let use = null;
  if (rec && rec.ready && rec.el) {
    use = rec;
    lastBgRec = rec;
    lastBgKey = key;
  } else if (lastBgRec && lastBgRec.el) {
    // 目标素材还没就绪：继续画上一帧的素材（宁可晚一帧切换，也不要黑屏闪一下）
    use = lastBgRec;
  } else {
    return false;
  }

  const el = use.el;
  const isVideo = use.kind === 'video';
  let iw = isVideo ? (el.videoWidth || 0) : (el.naturalWidth || 0);
  let ih = isVideo ? (el.videoHeight || 0) : (el.naturalHeight || 0);
  if (iw && ih) { use.iw = iw; use.ih = ih; }
  else { iw = use.iw || 0; ih = use.ih || 0; }
  if (!iw || !ih) return false;

  // 只让当前素材播放，其它视频暂停：多个视频同时解码是顺序轮播抖动的主因
  if (isVideo) {
    pauseOtherBgVideo(use);
    if (el.paused) { try { el.play().catch(() => {}); } catch {} }
  }

  const W = canvas.width, H = canvas.height;
  let dw, dh, dx, dy;
  if (b.fit === 'contain') {
    const k = Math.min(W / iw, H / ih);
    dw = iw * k; dh = ih * k; dx = (W - dw) / 2; dy = (H - dh) / 2;
  } else {
    const k = Math.max(W / iw, H / ih);
    dw = iw * k; dh = ih * k; dx = (W - dw) / 2; dy = (H - dh) / 2;
  }
  dw = Math.round(dw); dh = Math.round(dh); dx = Math.round(dx); dy = Math.round(dy);
  ctx.save();
  ctx.drawImage(el, dx, dy, dw, dh);
  if (b.dim > 0) {
    ctx.fillStyle = `rgba(0,0,0,${Math.min(0.9, b.dim / 100)})`;
    ctx.fillRect(0, 0, W, H);
  }
  // 现场推子只压画面，不压歌词；歌词由 RenderCore 在背景之后绘制。
  if (currentBrightness < 100) {
    ctx.fillStyle = `rgba(0,0,0,${Math.min(1, (100 - currentBrightness) / 100)})`;
    ctx.fillRect(0, 0, W, H);
  }
  ctx.restore();
  return true;
}

const ovWelcomeCanvas = document.createElement('canvas');
ovWelcomeCanvas.width = 1920; ovWelcomeCanvas.height = 1080;
const ovBlessingCanvas = document.createElement('canvas');
ovBlessingCanvas.width = 1920; ovBlessingCanvas.height = 1080;
let overlayWelcome = null;
let overlayBlessing = null;
let lastScreenUpdatedAt = 0;
const stagePhotoCache = new Map();

function stageClamp(v, min, max, fb) { const n = Number(v); return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fb; }
function normalizeStageWelcome(w) {
  const raw = Object.assign({}, FanyuAnnouncement.defaults, (w && w.settings) || {});
  if (w && w.text != null && (!w.settings || w.settings.text == null)) raw.text = w.text;
  if (w && w.settings && w.settings.text != null) raw.text = w.settings.text;
  return {
    text: String(raw.text == null ? '' : raw.text).replace(/\r\n?/g, '\n').slice(0, 280),
    video: String(raw.video == null ? '' : raw.video).slice(0, 400),
    font: (FanyuAnnouncement.defaults && raw.font) || 'PingFang SC',
    size: stageClamp(raw.size, 32, 160, 88),
    color: /^#[0-9a-f]{6}$/i.test(String(raw.color || '')) ? raw.color : '#ffd576',
    motion: FanyuAnnouncement.motions[raw.motion] ? raw.motion : 'still',
    duration: stageClamp(raw.duration, 0, 120, 25),
    interval: stageClamp(raw.interval, 10, 600, 30),
    y: stageClamp(raw.y, 10, 90, 50),
    displayMode: raw.displayMode === 'segments' ? 'segments' : 'legacy',
    segmentSeconds: stageClamp(raw.segmentSeconds, 1, 600, 10)
  };
}
function normalizeStageBlessing(raw) {
  const base = { text: '', font: 'PingFang SC', size: 88, color: '#ffd576', motion: 'fade', duration: 30, interval: 30, x: 50, y: 30, width: 88 };
  const m = Object.assign({}, base, raw || {});
  m.text = String(m.text == null ? '' : m.text).replace(/\r\n?/g, '\n').slice(0, 280);
  if (!['PingFang SC', 'Microsoft YaHei', 'SimHei', 'sans-serif', 'serif'].includes(m.font)) m.font = 'PingFang SC';
  if (!/^#[0-9a-f]{6}$/i.test(String(m.color || ''))) m.color = '#ffd576';
  if (!window.FanyuBlessing || !FanyuBlessing.motions[m.motion]) m.motion = 'fade';
  m.size = stageClamp(m.size, 32, 160, 88);
  m.duration = stageClamp(m.duration, 0, 120, 30);
  if (m.duration !== 0 && m.duration < 3) m.duration = 3;
  m.interval = stageClamp(m.interval, 10, 600, 30);
  m.x = stageClamp(m.x, 0, 100, 50);
  m.y = stageClamp(m.y, 10, 90, 30);
  m.width = stageClamp(m.width, 10, 96, 88);
  return m;
}
function normalizeStagePhoto(raw) {
  const base = { motion: 'polaroid', interval: 5, transition: 0.85, x: 50, y: 50, width: 52, height: 64, frame: true, rounded: true, shadow: true, fit: 'contain' };
  const m = Object.assign({}, base, raw || {});
  if (!window.FanyuPhotoLayer || !FanyuPhotoLayer.motions[m.motion]) m.motion = 'polaroid';
  m.interval = stageClamp(m.interval, 2, 60, 5);
  m.transition = stageClamp(m.transition, 0.1, 2, 0.85);
  if (m.transition > m.interval / 2) m.transition = Math.max(0.1, m.interval / 2);
  m.x = stageClamp(m.x, 0, 100, 50);
  m.y = stageClamp(m.y, 0, 100, 50);
  m.width = stageClamp(m.width, 10, 96, 52);
  m.height = stageClamp(m.height, 10, 90, 64);
  m.fit = m.fit === 'cover' ? 'cover' : 'contain';
  return m;
}
function stagePhotoImages(photos) {
  const out = [];
  (photos || []).forEach(p => {
    if (!p || !p.id) return;
    let rec = stagePhotoCache.get(p.id);
    if (!rec) {
      const img = new Image();
      rec = { img, ready: false };
      img.onload = () => { rec.ready = true; markDirty(); };
      img.src = '/api/screen/photos/' + encodeURIComponent(p.id);
      stagePhotoCache.set(p.id, rec);
    }
    if (rec.ready) out.push({ name: p.name || '', image: rec.img });
  });
  return out;
}
function stageAlbumElapsed(b, now) {
  const a = (b && b.album) || {};
  const base = Number(a.baseElapsed) || 0;
  const run = a.paused ? 0 : Math.max(0, now - (Number(a.anchor) || now)) / 1000;
  const offset = Number(a.offset) || 0;
  const interval = Math.max(2, Number(b && b.photoSettings && b.photoSettings.interval) || 4);
  return base + run + offset * interval;
}
function stageAlbumExpired(b, now) {
  if (!b || b.mode !== 'album' || !b.show || b.repeat) return false;
  const dur = Number(b.settings && b.settings.duration);
  return dur > 0 && stageAlbumElapsed(b, now) >= dur;
}
let warmupVideoUrl = '';
let warmupVideoReady = false;
function warmupSrc(idOrUrl) {
  const v = String(idOrUrl || '').trim();
  if (!v) return '';
  if (/^(https?:|\/)/i.test(v)) return v;
  return stageMaterialFileUrl(v, true);
}
function syncWarmupVideo(url) {
  const v = $('warmupVideo');
  if (!v) return;
  const want = warmupSrc(url);
  if (want === warmupVideoUrl) {
    if (want && v.paused) { try { v.play().catch(() => {}); } catch {} }
    return;
  }
  warmupVideoUrl = want;
  warmupVideoReady = false;
  if (!want) {
    try { v.pause(); } catch {}
    v.removeAttribute('src');
    try { v.load(); } catch {}
    return;
  }
  v.src = want;
  v.muted = true; v.loop = true; v.playsInline = true;
  v.onloadeddata = () => { warmupVideoReady = true; markDirty(); };
  try { v.play().catch(() => {}); } catch {}
}
function paintWarmupVideoFrame(ctx, W, H) {
  const v = $('warmupVideo');
  if (!overlayWelcome || !overlayWelcome.show || !v || !warmupVideoReady || v.readyState < 2 || !v.videoWidth) return false;
  try {
    const vr = v.videoWidth / v.videoHeight, cr = W / H;
    let dw = W, dh = H, dx = 0, dy = 0;
    if (vr > cr) { dw = W * cr / vr; dx = (W - dw) / 2; } else { dh = H * vr / cr; dy = (H - dh) / 2; }
    ctx.save();
    ctx.fillStyle = '#05070d'; ctx.fillRect(0, 0, W, H);
    ctx.drawImage(v, dx, dy, dw, dh);
    ctx.restore();
    return true;
  } catch (e) { return false; }
}
function overlayNeedsFrame() {
  return !!((overlayWelcome && overlayWelcome.show) || (overlayBlessing && overlayBlessing.show));
}
function drawStageOverlays() {
  if (!(overlayWelcome && overlayWelcome.show)) syncWarmupVideo('');
  if (!overlayWelcome && !overlayBlessing) return;
  const now = Date.now();
  const W = canvas.width, H = canvas.height;
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, (Number(currentBrightness) || 100) / 100));
  let drew = false;
  if (overlayWelcome && overlayWelcome.show) {
    const ws = normalizeStageWelcome(overlayWelcome);
    syncWarmupVideo(ws.video);
    if (ws.video && paintWarmupVideoFrame(ctx, W, H)) drew = true;
  }
  if (overlayWelcome && overlayWelcome.show && window.FanyuAnnouncement) {
    try {
      const settings = normalizeStageWelcome(overlayWelcome);
      if (settings.text) {
        FanyuAnnouncement.paint(ovWelcomeCanvas, { active: { settings, startedAt: Number(overlayWelcome.startedAt) || now, repeat: !!overlayWelcome.repeat } }, now);
        ctx.drawImage(ovWelcomeCanvas, 0, 0, W, H);
        drew = true;
      }
    } catch (e) {}
  }
  if (overlayBlessing && overlayBlessing.show && window.FanyuBlessing && window.FanyuPhotoLayer) {
    const b = overlayBlessing;
    const bctx = ovBlessingCanvas.getContext('2d');
    bctx.clearRect(0, 0, 1920, 1080);
    let painted = false;
    try {
      if (b.mode === 'album') {
        if (!stageAlbumExpired(b, now)) {
          const imgs = stagePhotoImages(b.photos);
          if (imgs.length) {
            FanyuPhotoLayer.paint(bctx, imgs, normalizeStagePhoto(b.photoSettings), stageAlbumElapsed(b, now));
            painted = true;
          }
        }
      } else {
        const text = (b.settings && b.settings.text) || b.text || '';
        const bs = normalizeStageBlessing(Object.assign({}, b.settings || {}, { text }));
        const startedAt = Number(b.startedAt) || now;
        const repeat = !!b.repeat;
        let timing = { visible: true, elapsed: 0 };
        if (bs.text) {
          timing = FanyuBlessing.phase({ active: { settings: bs, startedAt, repeat } }, now);
          if (!timing.visible) timing = null;
        }
        if (timing) {
          const imgs = stagePhotoImages(b.photos);
          if (imgs.length) {
            FanyuPhotoLayer.paint(bctx, imgs, normalizeStagePhoto(b.photoSettings), timing.elapsed);
            painted = true;
          }
          if (bs.text) {
            FanyuBlessing.paint(bctx, { active: { settings: bs, startedAt, repeat } }, now);
            painted = true;
          }
        }
      }
    } catch (e) {}
    if (painted) { ctx.drawImage(ovBlessingCanvas, 0, 0, W, H); drew = true; }
  }
  ctx.restore();
  if (drew) { /* drawn into stageCanvas above background, below lyrics */ }
}

/* ---------- 防卡顿极简歌词模式 ---------- */

function pauseStageMediaForLean() {
  try { pauseOtherBgVideo(null); } catch (e) {}
  for (const id of ['warmupVideo', 'stageLogoVideo']) {
    const v = $(id);
    if (v) { try { v.pause(); } catch (e) {} }
  }
}

function updateLeanMode(force) {
  // 防卡顿极简歌词只作用于首页嵌入预览（?embed=1）；独立大屏始终保留全部现场元素。
  const wantLean = !!(lagEcoStage || remoteAutoLean || localAutoLean);
  const next = stageEmbed && wantLean;
  const reason = next ? (lagEcoStage ? 'manual' : (localAutoLean ? (localAutoReason || 'auto') : (remoteAutoLean ? 'auto' : ''))) : '';
  if (!force && next === leanMode && reason === leanReason) return;
  const prev = leanMode;
  leanMode = next;
  leanReason = reason;
  document.body.classList.toggle('lean-mode', leanMode);
  try { document.body.dataset.leanReason = reason || ''; } catch (e) {}
  if (leanMode) {
    pauseStageMediaForLean();
    try { if (stageGiftLayer && typeof stageGiftLayer.stop === 'function') stageGiftLayer.stop(); } catch (e) {}
    stageGiftPlayingId = '';
    lastGiftState = null;
    markDirty();
  } else if (prev) {
    try { applyLogo(); applyQr(); applyTicker(); } catch (e) {}
    if (lastGiftState) {
      const gs = lastGiftState;
      lastGiftState = null;
      try { applyGiftState(gs); } catch (e) {}
    }
    markDirty();
  }
}

function reportStageLean(force) {
  if (!stageEmbed) return;
  const now = performance.now();
  if (!force && now - lastLeanReportAt < 2500) return;
  lastLeanReportAt = now;
  try {
    bc.postMessage({
      type: 'lean-state',
      id: stageInstanceId,
      autoLean: !!localAutoLean,
      reason: localAutoLean ? (localAutoReason || 'lag') : ''
    });
  } catch (e) {}
}

function sampleStagePerf(nowPf) {
  // 只让预览嵌入页参与自动防卡顿；独立大屏不因自身性能采样进入极简模式。
  if (!stageEmbed || !stagePerfGuard) return;
  if (document.hidden) { try { stagePerfGuard.suspend(); } catch (e) {} return; }
  try {
    const heap = window.PerfGuard && typeof window.PerfGuard.readHeap === 'function' ? window.PerfGuard.readHeap() : null;
    const res = stagePerfGuard.sample(nowPf, heap);
    if (res && res.changed) {
      localAutoLean = !!res.lean;
      localAutoReason = res.lean ? (res.changedReason || res.reason || 'lag') : '';
      updateLeanMode();
      reportStageLean(true);
    }
  } catch (e) {}
}

function draw(t) {
  resize();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const streamActive = !!(streamMode && streamMode.enabled && window.FanyuStreamEngine);
  if (streamActive) {
    const cw = canvas.width, ch = canvas.height;
    const bgMode = streamMode.bgMode;
    const isGreen916 = bgMode === 'green_916', isBlack916 = bgMode === 'black_916';
    const winPortrait = ch > cw * 1.05;
    const crop916 = winPortrait && (isGreen916 || isBlack916);
    if (settings.blackout) {
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cw, ch);
      return;
    }
    if (leanMode) {
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cw, ch);
    } else if (bgMode === 'green_full') {
      ctx.fillStyle = '#00ff00'; ctx.fillRect(0, 0, cw, ch);
    } else if (crop916) {
      ctx.fillStyle = isGreen916 ? '#00ff00' : '#000000'; ctx.fillRect(0, 0, cw, ch);
    } else if (isGreen916) {
      ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, cw, ch);
      const sliceW = cw * (9 / 16) / (16 / 9);
      ctx.fillStyle = '#00ff00'; ctx.fillRect((cw - sliceW) / 2, 0, sliceW, ch);
    } else if (isBlack916) {
      ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, cw, ch);
    } else {
      ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, cw, ch);
      if (bgMode === 'material' && settings.background && settings.background.enabled) drawBackground(t);
    }
    const tLyr = (t - lyricOffsetMs) / 1000;
    const hasTl = !!(timeline && timeline.segments && timeline.segments.length);
    const useSourceDemo = !!streamMode.demoPreview && !title;
    let lines = [];
    let tt = 0;
    if (useSourceDemo || !hasTl) {
      lines = window.FanyuStreamEngine.DEMO_LINES;
      tt = (((tLyr % 16) + 16) % 16);
    } else {
      lines = timeline.segments.map(seg => ({ start: (Number(seg.startMs) || 0) / 1000, end: (Number(seg.endMs) || 0) / 1000, text: conv(seg.text) })).filter(x => x.text && x.end > x.start);
      tt = Math.max(0, tLyr);
    }
    if (!lines.length) return;
    if (!streamAccentCanvas) { streamAccentCanvas = document.createElement('canvas'); streamAccentCanvas.width = 1920; streamAccentCanvas.height = 1080; }
    const sctx = streamAccentCanvas.getContext('2d');
    sctx.clearRect(0, 0, 1920, 1080);
    window.FanyuStreamEngine.paintStreamCanvas(streamAccentCanvas, lines, tt, streamMode);
    if (crop916) {
      const cropW = 1080 * 9 / 16;
      ctx.drawImage(streamAccentCanvas, (1920 - cropW) / 2, 0, cropW, 1080, 0, 0, cw, ch);
    } else {
      const k = Math.min(cw / 1920, ch / 1080);
      const dw = 1920 * k, dh = 1080 * k, dx = (cw - dw) / 2, dy = (ch - dh) / 2;
      ctx.drawImage(streamAccentCanvas, dx, dy, dw, dh);
    }
    return;
  }
  const green = !leanMode && !!(settings.portrait.enabled && settings.portrait.green);
  ctx.fillStyle = green ? '#00ff00' : '#000';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  if (settings.blackout) return;
  if (!green && !leanMode) drawBackground(t);
  if (!leanMode) drawStageOverlays();
  if (!timeline || !timeline.segments || !timeline.segments.length) return;
  if (settings.hideLyrics) return;

  const style = settings.portrait.enabled
    ? { ...settings, layout: settings.portrait.caption || 'standard' }
    : settings;
  const tLyrMs = t - lyricOffsetMs;
  if (!leanMode && hasLiveTemplate() && paintLiveTemplate(tLyrMs)) {
    if (window.RenderCore && typeof RenderCore.drawTitleCard === 'function') {
      try { RenderCore.drawTitleCard(ctx, style, canvas.width, canvas.height, tLyrMs); } catch (e) {}
    }
    return;
  }
  RenderCore.renderFrame(ctx, {
    timeline,
    style,
    width: canvas.width,
    height: canvas.height,
    background: { type: 'none' },
    convert: conv
  }, tLyrMs, { lean: leanMode });
}

function scheduleStageFrame(delayMs) {
  if (document.hidden) return;
  if (stageFrameRaf || stageFrameTimer) return;
  if (delayMs > 0) {
    stageFrameTimer = setTimeout(() => {
      stageFrameTimer = 0;
      if (!document.hidden) stageFrameRaf = requestAnimationFrame(frame);
    }, delayMs);
  } else {
    stageFrameRaf = requestAnimationFrame(frame);
  }
}
function markDirty() {
  dirty = true;
  if (stageFrameTimer) { clearTimeout(stageFrameTimer); stageFrameTimer = 0; }
  scheduleStageFrame(0);
}
/** 当前是否处于播放中（时钟在走），用于判断需要连续重绘 */
function playingNow() {
  try {
    const st = state || {};
    if (st.playing === true) return true;
    if (typeof clock !== 'undefined' && clock && typeof clock.playing === 'function') return !!clock.playing();
    if (typeof clock !== 'undefined' && clock && clock.playing != null) return !!clock.playing;
  } catch {}
  return false;
}

function frame() {
  stageFrameRaf = 0;
  if (document.hidden) return;
  const nowPf = performance.now();
  sampleStagePerf(nowPf);
  reportStageLean(false);
  // 防卡顿（仅首页预览）：限到 ~30fps 渲染并隐藏非歌词功能；大屏不降级
  if (stageEmbed && (lagEcoStage || leanMode) && nowPf - lastEcoFrameAt < 30) {
    scheduleStageFrame(Math.max(1, 30 - (nowPf - lastEcoFrameAt)));
    return;
  }
  lastEcoFrameAt = nowPf;
  const t = clock.step(nowPf);
  const b = settings.background;
  const videoBg = !leanMode && b && b.enabled && b.items.some(x => x.kind === 'video');
  const movingGradient = !leanMode && settings.gradient && settings.gradient.enabled && settings.gradient.sweep === 'follow';
  const streamMoving = !!(streamMode && streamMode.enabled);
  const overlayMoving = !leanMode && overlayNeedsFrame();
  const playing = playingNow();
  // 只要画面里还有动态内容（视频/动效/叠加层/正在播放）就每帧重绘；静态暂停画面靠 dirty 唤醒，
  // 空闲时改为 220ms 检查一次，不跑 60fps 空转（状态变化由 markDirty 立即唤醒）。
  const needFrame = dirty || videoBg || movingGradient || streamMoving || overlayMoving || playing;
  if (needFrame) {
    draw(t);
    lastT = t;
    dirty = false;
  }
  const continuous = !!(videoBg || movingGradient || streamMoving || overlayMoving || playing);
  if (continuous) scheduleStageFrame(0);
  else scheduleStageFrame(220);
}
function pauseStageVideosForHidden() {
  for (const id of ['stageLogoVideo', 'warmupVideo']) {
    const v = $(id);
    if (v) { try { v.pause(); } catch {} }
  }
  for (const rec of bgMedia.values()) {
    if (rec && rec.kind === 'video' && rec.el) { try { rec.el.pause(); } catch {} }
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    pauseStageVideosForHidden();
    return;
  }
  try { applyLogo(); } catch {}
  try {
    if (overlayWelcome && overlayWelcome.show) {
      const ws = normalizeStageWelcome(overlayWelcome);
      if (ws.video) syncWarmupVideo(ws.video);
    }
  } catch {}
  markDirty();
});

/* ---------- 连接状态 ---------- */

let connected = false;
let statusPlaying = false;
let statusModeText = '';
function setStatus(on, playing, modeText) {
  connected = !!on;
  if (typeof playing === 'boolean') statusPlaying = playing;
  if (modeText !== undefined) statusModeText = String(modeText || '');
  if (!connected) statusModeText = '';
  const dot = $('dot'), txt = $('statusText');
  if (!dot || !txt) return;
  dot.classList.toggle('live', connected);
  txt.textContent = connected
    ? (statusModeText || (statusPlaying ? '已连接 · 播放中' : '已连接 · 已暂停'))
    : '等待编辑页连接…';
}

/* ---------- 消息 ---------- */

bc.onmessage = e => {
  const m = e.data || {};
  if (m.type === 'timeline') {
    // 现场 SSE 有效期内、或服务端已有上屏曲目时，禁止编辑页/首页的预览时间轴覆盖大屏
    const isLyricEditReply = m.source === 'lyric-edit';
    const allowTimeline = (isLyricEditReply && window.StageControlPriority)
      ? (!serverTrackActive() || StageControlPriority.previewMatchesServer(m, lastServerTrack))
      : canAcceptBcTimeline(m);
    if (!allowTimeline) return;
    timelineRevision++;
    screenTrackApplied = false;
    const has = !!(m.timeline && m.timeline.segments && m.timeline.segments.length);
    if (has) {
      bcPreviewActive = true;
      timeline = m.timeline;
      title = m.title || '';
      audioId = m.audioId || '';
      projectId = m.projectId || '';
      $('titleText').textContent = title ? '· ' + title : '';
      applyTicker();
      $('waiting').hidden = true;
      setStatus(true, state.playing, '');
      markDirty();
    } else if (serverTrackActive()) {
      // 编辑页清空本地预览时，若服务端仍绑定着大屏曲目，则恢复服务端曲目，避免误清屏
      bcPreviewActive = false;
      applyScreenTrackFromServer(lastServerTrack, true);
    } else {
      bcPreviewActive = false;
      timeline = null;
      title = '';
      audioId = '';
      projectId = '';
      $('titleText').textContent = '';
      applyTicker();
      $('waiting').hidden = false;
      setStatus(false, state.playing);
      markDirty();
    }
  } else if (m.type === 'state') {
    // 现场播放中，编辑页常驻广播的 paused 状态不能把大屏时钟改成暂停
    if (!canAcceptBcState(m)) return;
    applyState(m);
    setStatus(connected || !!timeline, state.playing);
    markDirty();
  } else if (m.type === 'stream' && m.streamMode) {
    streamMode = window.FanyuStreamEngine ? window.FanyuStreamEngine.sanitizeState(m.streamMode) : m.streamMode;
    applyStreamStageClasses();
    resize();
    applyTicker(); applyQr(); applyLogo();
    markDirty();
  } else if (m.type === 'style' && m.settings) {
    settings = StageStyle.normalizeSettings(m.settings);
    applySettings();
    ensureFontLoaded(settings.fontCjk); ensureFontLoaded(settings.fontLatin);
    RenderCore.clearMeasureCache();
    if (typeof syncPanel === 'function') syncPanel();
    if (typeof paintStageSwitches === 'function') paintStageSwitches();
    markDirty();
  } else if (m.type === 'control') {
    if (typeof m.blackout === 'boolean') {
      settings.blackout = m.blackout;
      applySettings();
      saveSettings();
    }
    if (typeof m.brightness === 'number') {
      currentBrightness = Math.max(0, Math.min(100, m.brightness));
      syncQuickControls();
      markDirty();
    }
    if (m.screenMode === 'contain' || m.screenMode === 'cover') {
      screenMode = m.screenMode;
      try { localStorage.setItem('lyriclab.stage.screenMode', screenMode); } catch {}
      resize();
      applyQr(); applyLogo();
      markDirty();
    }
    if (typeof m.offsetMs === 'number') { lyricOffsetMs = m.offsetMs; markDirty(); }
    if (typeof m.lagEco === 'boolean') { if (stageEmbed) { lagEcoStage = m.lagEco; updateLeanMode(); markDirty(); } }
    if (typeof m.autoLean === 'boolean') { if (stageEmbed) { remoteAutoLean = m.autoLean; updateLeanMode(); markDirty(); } }
    if (m.resetAuto && stageEmbed) {
      localAutoLean = false;
      localAutoReason = '';
      try { stagePerfGuard && stagePerfGuard.reset(performance.now()); } catch (e) {}
      if (leanMode && !lagEcoStage && !remoteAutoLean) updateLeanMode();
      reportStageLean(true);
    }
    markDirty();
  } else if (m.type === 'welcome') {
    overlayWelcome = { show: !!m.show, text: m.text || '', settings: m.settings || null, startedAt: Number(m.startedAt) || 0, repeat: !!m.repeat };
    if (Number(m.updatedAt) > lastScreenUpdatedAt) lastScreenUpdatedAt = Number(m.updatedAt) || 0;
    const box = $('welcomeOverlay'); if (box) box.hidden = true;
    applyTicker();
    markDirty();
  } else if (m.type === 'blessing') {
    overlayBlessing = m.blessing || null;
    if (Number(m.updatedAt) > lastScreenUpdatedAt) lastScreenUpdatedAt = Number(m.updatedAt) || 0;
    markDirty();
  } else if (m.type === 'dj-show') {
    setDjShow(!!m.on);
  } else if (m.type === 'scheme-applied') {
    // 应用了新的演出方案：刷新大屏，按恢复后的本地配置重新初始化
    location.reload();
  }
};

function esc(s) {
  return String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

let lastWelcomeSig = '';
function welcomeFontStack(font) {
  const map = {
    'PingFang SC': '"PingFang SC","Microsoft YaHei",sans-serif',
    'Hiragino Sans GB': '"Hiragino Sans GB","Microsoft YaHei",sans-serif',
    'Heiti SC': 'SimHei,"Microsoft YaHei",sans-serif',
    'Songti SC': 'SimSun,"Songti SC",serif',
    'Kaiti SC': 'KaiTi,"Kaiti SC",serif',
    'PingFang TC': '"PingFang TC","Microsoft JhengHei",sans-serif',
    'Heiti TC': '"Microsoft JhengHei",sans-serif',
    'Songti TC': '"PMingLiU",serif',
    'Kaiti TC': '"DFKai-SB",KaiTi,serif',
    'Arial': 'Arial,Helvetica,sans-serif',
    'Helvetica Neue': '"Helvetica Neue",Helvetica,Arial,sans-serif',
    'Avenir Next': '"Avenir Next",Avenir,Arial,sans-serif',
    'Georgia': 'Georgia,serif',
    'Times New Roman': '"Times New Roman",serif',
    'Verdana': 'Verdana,sans-serif'
  };
  return map[font] || map['PingFang SC'];
}
function applyWelcomeOverlay(data) {
  const box = $('welcomeOverlay');
  if (!box) return;
  const show = !!(data && data.show);
  const s = (data && data.settings) || {};
  const text = String((data && data.text) || s.text || '欢迎来到我的现场');
  const sig = JSON.stringify({ show, text, s });
  if (sig === lastWelcomeSig) return;
  lastWelcomeSig = sig;
  box.hidden = !show;
  if (!show) return;
  const b = box.querySelector('b'), sub = box.querySelector('span');
  if (b) b.textContent = text;
  const styled = Object.keys(s).length > 0;
  if (sub) sub.style.display = styled ? 'none' : '';
  if (styled) {
    const vw = window.innerWidth || 1920;
    const scale = Math.max(0.35, Math.min(2, vw / 1920));
    const size = Number(s.size) || 88;
    box.style.fontFamily = welcomeFontStack(s.font || 'PingFang SC');
    box.style.fontSize = Math.round(size * scale) + 'px';
    box.style.color = s.color || '#ffd576';
    box.style.textShadow = '0 0 26px ' + (s.color || '#ffd576') + 'aa, 0 4px 0 rgba(0,0,0,.72), 0 0 4px rgba(0,0,0,.95)';
    box.style.top = Math.max(10, Math.min(90, Number(s.y) || 50)) + '%';
    box.style.whiteSpace = (s.motion === 'left' || s.motion === 'right') ? 'nowrap' : 'pre-wrap';
    box.classList.remove('wm-still', 'wm-fade', 'wm-slide', 'wm-down', 'wm-up', 'wm-left', 'wm-right');
    box.classList.add('wm-' + (s.motion || 'still'));
    box.style.animation = 'none';
    void box.offsetWidth;
    box.style.animation = '';
  } else {
    box.style.cssText = '';
    box.style.top = '50%';
    box.style.whiteSpace = '';
    box.classList.remove('wm-still', 'wm-fade', 'wm-slide', 'wm-down', 'wm-up', 'wm-left', 'wm-right');
    if (sub) { sub.style.display = ''; const subText = data && data.sub; if (subText) sub.textContent = subText; }
  }
}

let stageGiftLayer = null;
let stageGiftPlayingId = '';
let stagePreloadedGiftId = '';
let lastGiftState = null;
let lastSongRequestSig = '';
try {
  if (window.YinshuGift) {
    stageGiftLayer = window.YinshuGift.createLayer({
      overlay: $('giftOverlay'),
      effect: $('giftEffect'),
      canvasBox: $('giftCanvasBox'),
      banner: $('giftBanner'),
      senderEl: $('giftSender'),
      nameEl: $('giftName'),
      msgEl: $('giftMsg')
    });
  }
} catch (e) { console.warn('礼物层初始化失败', e); }

function applyGiftState(gs) {
  ingestStageGiftState(gs);
  if (!gs || !stageGiftLayer) return;
  lastGiftState = gs;
  if (leanMode) return; // 极简歌词模式暂停礼物动画，退出后由下一次实时推送恢复
  const q = Array.isArray(gs.queue) ? gs.queue : [];
  if (!q.length) return;
  if (stageGiftPlayingId) {
    // 当前播放中：延迟预加载下一款，避免与首帧渲染抢主线程
    if (q.length > 1 && q[1].id && q[1].id !== stagePreloadedGiftId) {
      stagePreloadedGiftId = q[1].id;
      const nextGift = q[1];
      setTimeout(function () {
        if (stageGiftPlayingId) stageGiftLayer.preload(nextGift);
      }, 450);
    }
    return;
  }
  const ev = q[0];
  if (!ev || !ev.id) return;
  stageGiftPlayingId = ev.id;
  const gift = Object.assign({}, ev, { svgaUrl: ev.svgaUrl || ('/gifts/' + ev.giftId + '.svga') });
  stageGiftLayer.play(gift, gs.settings || {}).then(function () {
    fetch('/api/gifts/ack', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: ev.id })
    }).catch(function () {});
    stageGiftPlayingId = '';
  }).catch(function () {
    stageGiftPlayingId = '';
  });
}

function applySongRequestState(rs) {
  ingestStageSongState(rs);
  const box = $('songRequestOverlay');
  if (!box) return;
  const now = rs && rs.now;
  if (!now) { box.hidden = true; lastSongRequestSig = ''; return; }
  const sig = [now.id, now.status, now.title, now.sender, now.message, rs.pendingCount || 0].join('|');
  if (sig === lastSongRequestSig) { box.hidden = false; return; }
  lastSongRequestSig = sig;
  box.hidden = false;
  const tag = $('songRequestTag'), title = $('songRequestTitle'), meta = $('songRequestMeta');
  if (tag) tag.textContent = now.status === 'playing' ? '正在演唱' : '观众点歌';
  if (title) title.textContent = now.title || '现场点歌';
  const extra = [];
  if (now.sender) extra.push('来自 ' + now.sender);
  if (now.message) extra.push('“' + now.message + '”');
  if (rs.pendingCount > 1) extra.push('还有 ' + (rs.pendingCount - 1) + ' 首排队中');
  if (meta) meta.textContent = extra.join(' · ');
  box.classList.toggle('is-playing', now.status === 'playing');
}

/* ---------- 现场动态（仅工作台主大屏；第二屏/首页内嵌预览不展示） ---------- */
let stageDynFeed = [];
let stageDynPanelOpen = false;
let stageDynLastAddedAt = 0;
const STAGE_DYN_MAX = 30;

function stageDynFmtTime(at) {
  if (!at) return '';
  const d = new Date(at);
  if (isNaN(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return sameDay ? (p(d.getHours()) + ':' + p(d.getMinutes())) : (p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()));
}

function normalizeStageDynItem(kind, raw) {
  if (!raw || (kind !== 'gift' && kind !== 'song')) return null;
  const at = Number(raw.at) || Number(raw.created_at) * 1000 || Date.now();
  const id = String(raw.id != null ? raw.id : (raw.requestId || raw.request_id || ('t' + at)));
  const sender = String(raw.sender || '现场观众').slice(0, 40);
  const message = String(raw.message || '').slice(0, 120);
  if (kind === 'gift') {
    const giftName = String(raw.giftName || raw.name || raw.giftId || '礼物').slice(0, 40);
    const count = Math.max(1, Number(raw.count) || 1);
    return {
      key: 'gift:' + id, kind, id, sender, giftName, count, message, at,
      main: sender + ' 送出「' + giftName + '」' + (count > 1 ? ' ×' + count : ''),
      fresh: Date.now() - at < 15000
    };
  }
  const title = String(raw.title || raw.songName || '现场点歌').slice(0, 60);
  return {
    key: 'song:' + id, kind, id, sender, title, message, at,
    main: sender + ' 点歌《' + title + '》',
    fresh: Date.now() - at < 15000
  };
}

function upsertStageDynItem(item) {
  if (!item) return false;
  const idx = stageDynFeed.findIndex(x => x.key === item.key);
  if (idx >= 0) {
    stageDynFeed[idx] = Object.assign({}, stageDynFeed[idx], item, { fresh: stageDynFeed[idx].fresh || item.fresh });
    return false;
  }
  stageDynFeed.unshift(item);
  if (stageDynFeed.length > STAGE_DYN_MAX) stageDynFeed.length = STAGE_DYN_MAX;
  stageDynLastAddedAt = Date.now();
  return true;
}

function ingestStageDynItems(items) {
  let added = false;
  for (const it of Array.isArray(items) ? items : []) {
    const kind = it && (it.kind === 'gift' || it.kind === 'song') ? it.kind : '';
    if (!kind) continue;
    const item = normalizeStageDynItem(kind, it);
    if (upsertStageDynItem(item)) added = true;
  }
  if (added || stageDynPanelOpen) renderStageDynPanel();
}

function ingestStageGiftState(gs) {
  const q = gs && Array.isArray(gs.queue) ? gs.queue : [];
  if (!q.length) return;
  const mapped = q.map(g => normalizeStageDynItem('gift', g)).filter(Boolean);
  let added = false;
  for (const item of mapped) if (upsertStageDynItem(item)) added = true;
  if (added) renderStageDynPanel();
}

function ingestStageSongState(rs) {
  if (!rs) return;
  const list = [];
  if (rs.now) list.push(rs.now);
  if (Array.isArray(rs.queue)) list.push(...rs.queue.filter(x => x && (!rs.now || String(x.id) !== String(rs.now.id))));
  if (!list.length) return;
  let added = false;
  for (const r of list) {
    const item = normalizeStageDynItem('song', r);
    if (upsertStageDynItem(item)) added = true;
  }
  if (added) renderStageDynPanel();
}

function renderStageDynPanel() {
  const panel = $('stageDynPanel');
  if (!panel) return;
  const box = $('stageDynList');
  const sub = $('stageDynSub');
  if (!box) return;
  const list = stageDynFeed.slice().sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
  if (sub) sub.textContent = list.length ? ('礼物与点歌 · 共 ' + list.length + ' 条') : '礼物与点歌';
  if (!list.length) {
    box.innerHTML = '<div class="stageDynEmpty">暂无礼物 / 点歌动态</div>';
    return;
  }
  const now = Date.now();
  box.innerHTML = list.slice(0, 8).map(item => {
    const fresh = item.fresh || (now - (Number(item.at) || 0) < 15000);
    const icon = item.kind === 'gift' ? '🎁' : '🎵';
    const meta = [];
    if (item.message) meta.push(item.kind === 'gift' ? ('留言：' + item.message) : ('留言：“' + item.message + '”'));
    if (item.kind === 'song') meta.push('正在演唱 / 排队中');
    return '<div class="stageDynItem' + (fresh ? ' is-fresh' : '') + '">'
      + '<span class="stageDynIcon">' + icon + '</span>'
      + '<div class="stageDynBody"><div class="stageDynMain">' + esc(item.main || '') + '</div>'
      + (meta.length ? '<div class="stageDynMeta">' + esc(meta.join(' · ')) + '</div>' : '')
      + '</div><span class="stageDynTime">' + esc(stageDynFmtTime(item.at)) + '</span></div>';
  }).join('');
}

function syncStageDynAvailability() {
  const ok = !stageEmbed && !(settings && settings.portrait && settings.portrait.enabled);
  const btn = $('btnDynToggle');
  const panel = $('stageDynPanel');
  if (!ok) stageDynPanelOpen = false;
  if (btn) {
    btn.hidden = !ok;
    btn.classList.toggle('on', !!(ok && stageDynPanelOpen));
    btn.textContent = '动态 · ' + (ok && stageDynPanelOpen ? '开' : '关');
  }
  if (panel) panel.hidden = !(ok && stageDynPanelOpen);
  if (ok && stageDynPanelOpen) renderStageDynPanel();
}

function toggleStageDynPanel() {
  if (stageEmbed || (settings && settings.portrait && settings.portrait.enabled)) return;
  stageDynPanelOpen = !stageDynPanelOpen;
  syncStageDynAvailability();
}

let screenTrackSig = '';
let screenTrackSeq = 0;
let screenTrackApplied = false;
let timelineRevision = 0;
let lastServerTrack = null;
let bcPreviewActive = false;
let liveControlAt = 0;
let lastLiveEventAt = 0;
let restoringServerTrack = false;

function liveControlFresh() {
  if (window.StageControlPriority) return StageControlPriority.isLiveFresh(liveControlAt, Date.now());
  return liveControlAt > 0 && Date.now() - liveControlAt <= 2500;
}

function bcContext() {
  return {
    liveFresh: liveControlFresh(),
    serverActive: serverTrackActive(),
    serverTrack: lastServerTrack
  };
}

function canAcceptBcTimeline(m) {
  if (window.StageControlPriority) return StageControlPriority.canAcceptPreviewTimeline(m, bcContext());
  return !liveControlFresh();
}

function canAcceptBcState(m) {
  if (window.StageControlPriority) return StageControlPriority.canAcceptPreviewState(m, bcContext());
  return !liveControlFresh();
}

function serverTrackActive() {
  return !!(lastServerTrack && lastServerTrack.active !== false && (lastServerTrack.audioId || lastServerTrack.projectId));
}

function ensureServerScreenApplied() {
  if (restoringServerTrack || screenTrackApplied || !serverTrackActive()) return;
  restoringServerTrack = true;
  Promise.resolve(applyScreenTrackFromServer(lastServerTrack, true)).finally(() => {
    restoringServerTrack = false;
  });
}

async function applyScreenTrackFromServer(tr, force) {
  const active = !!(tr && tr.active !== false && (tr.audioId || tr.projectId));
  if (active) lastServerTrack = tr;
  else if (!tr) lastServerTrack = null;
  const sig = active ? [tr.trackKey || '', tr.audioId || '', tr.projectId || '', tr.title || '', tr.startedAt || ''].join('|') : '';
  if (!force && sig === screenTrackSig) return;
  const hadServerTrack = !!screenTrackSig;
  screenTrackSig = sig;
  if (!active) {
    if (hadServerTrack && !bcPreviewActive) {
      screenTrackApplied = false;
      screenTrackSeq++;
      timelineRevision++;
      timeline = null;
      title = '';
      audioId = '';
      projectId = '';
      const tt = $('titleText');
      if (tt) tt.textContent = '';
      applyTicker();
      const waiting = $('waiting');
      if (waiting) waiting.hidden = false;
      setStatus(false, false);
      markDirty();
    }
    return;
  }
  const seq = ++screenTrackSeq;
  const rev = timelineRevision;
  screenTrackApplied = false;
  // 服务端写屏时会在 SSE 的 track 上附带一次性的 _timeline（不落盘），大屏可直接应用，省掉一轮 /api/subtitles 请求
  let tl = (tr._timeline && Array.isArray(tr._timeline.segments) && tr._timeline.segments.length) ? tr._timeline : null;
  if (!tl && tr.audioId) {
    try {
      const r = await fetch('/api/subtitles/' + encodeURIComponent(tr.audioId), { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json();
        if (d && Array.isArray(d.segments) && d.segments.length) tl = d;
      }
    } catch {}
  }
  if (!tl && tr.projectId) {
    try {
      const r = await fetch('/api/projects/' + encodeURIComponent(tr.projectId), { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json();
        const p = d && d.project;
        if (p && p.timeline && Array.isArray(p.timeline.segments) && p.timeline.segments.length) tl = p.timeline;
      }
    } catch {}
  }
  if (seq !== screenTrackSeq || rev !== timelineRevision) return;
  if (tl && tl.segments && tl.segments.length) {
    bcPreviewActive = false;
    timeline = tl;
    title = tr.title || '';
    audioId = tr.audioId || '';
    projectId = tr.projectId || '';
    screenTrackApplied = true;
    timelineRevision++;
    const tt = $('titleText');
    if (tt) tt.textContent = title ? '· ' + title : '';
    applyTicker();
    const waiting = $('waiting');
    if (waiting) waiting.hidden = true;
    setStatus(true, state.playing, '');
    markDirty();
  }
}

function applyScreen(s) {
  if (!s) return;
  if (Number(s.updatedAt) > lastScreenUpdatedAt) lastScreenUpdatedAt = Number(s.updatedAt);
  applyGiftState(s.gifts);
  applySongRequestState(s.songRequests);
  applyScreenTrackFromServer(s.track);
  ctlScreen = s;
  setDjShow(!!s.djShow);
  const box = $('welcomeOverlay');
  if (box) box.hidden = true;
  if (s.welcome) {
    overlayWelcome = { show: !!s.welcome.show, text: s.welcome.text || '', settings: s.welcome.settings || null, startedAt: Number(s.welcome.startedAt) || 0, repeat: !!s.welcome.repeat };
  }
  if (s.blessing) overlayBlessing = s.blessing;
  if (typeof s.blackout === 'boolean' && s.blackout !== settings.blackout) {
    settings.blackout = s.blackout;
    applySettings();
  }
  if (typeof s.brightness === 'number') {
    currentBrightness = Math.max(0, Math.min(100, s.brightness));
    syncQuickControls();
    markDirty();
  }
  const wall = $('blessingWall'), list = $('bwList');
  if (wall && list) {
    const items = Array.isArray(s.blessings) ? s.blessings.slice(0, 6) : [];
    wall.hidden = !items.length;
    const sig = items.map(x => x.id).join(',');
    if (sig !== applyScreen.sig) {
      applyScreen.sig = sig;
      list.innerHTML = items.map(x => `<div class="bwItem"><b>${esc(x.from || '现场观众')}</b>${esc(x.text)}</div>`).join('');
    }
  }
  applyTicker();
  // 只有内容真的变了才重绘：SSE 会周期性推送 screen，
  // 无条件 dirty=true 会每推一次就整屏重画 → 视觉上就是闪烁。
  const sig = screenSignature(s);
  if (sig !== applyScreen.lastSig) {
    applyScreen.lastSig = sig;
    markDirty();
  }
}

/** 大屏状态的内容签名（忽略 updatedAt，只认真正影响画面的字段） */
function screenSignature(s) {
  try {
    return JSON.stringify({
      t: s.track && (s.track.trackKey || s.track.projectId || s.track.title || ''),
      ta: s.track && s.track.title || '',
      bo: !!s.blackout,
      dj: !!s.djShow,
      br: Number(s.brightness) || 0,
      w: s.welcome && s.welcome.show ? (s.welcome.text || '') + '|' + (s.welcome.startedAt || 0) : '',
      bl: s.blessing ? JSON.stringify(s.blessing).slice(0, 400) : '',
      bs: Array.isArray(s.blessings) ? s.blessings.map(x => x.id).join(',') : '',
      g: s.gifts && s.gifts.queue ? s.gifts.queue.map(x => x.id).join(',') : '',
      q: s.songRequests && s.songRequests.now ? String(s.songRequests.now.id || '') : ''
    });
  } catch { return String(Math.random()); }
}

let playheadSyncing = false;
async function syncLivePlayhead() {
  // SSE 暂停后服务端不会继续推送变化的 live 状态；服务端空闲时约 2.5s 发一次 live 心跳，
  // 超过 7s 没有 live 事件才用 /api/live 低频校准一次，避免空闲态每 1s 轮询。
  const liveEventFresh = lastLiveEventAt > 0 && (Date.now() - lastLiveEventAt) <= 7000;
  if ((sseOk && liveEventFresh) || playheadSyncing || document.hidden) return;
  playheadSyncing = true;
  try {
    const data = await fetchLiveShared(1500);
    let activeState = data && data.serato ? data.serato : {};
    let deck = activeState && activeState.connected && activeState.deck && activeState.deck.ready ? activeState.deck : null;
    if (window.LivePlayhead && LivePlayhead.pickActiveState) {
      const picked = LivePlayhead.pickActiveState(data);
      activeState = picked.state || {};
      deck = activeState && activeState.connected && activeState.deck && activeState.deck.ready ? activeState.deck : null;
    }
    if (!deck) {
      const rb = data && data.rekordbox ? data.rekordbox : null;
      if (rb && rb.connected && rb.deck && rb.deck.ready && Number.isFinite(Number(rb.deck.position))) { activeState = rb; deck = rb.deck; }
    }
    if (!deck) return;
    const live = window.StageTrackMatch ? StageTrackMatch.liveTrackFromPayload(data) : null;
    const shown = title ? { title, artist: (lastServerTrack && lastServerTrack.artist) || '' } : null;
    const matched = !!(shown && live && StageTrackMatch.matchesShown(live, shown));
    liveControlAt = Date.now();
    if (shown && live && !matched) {
      applyState({ playing: false, currentTimeMs: nowMs(), rate: 1 });
      setStatus(true, false, '已连接 · 切歌同步中');
      markDirty();
      return;
    }
    const ph = window.LivePlayhead && LivePlayhead.resolveLivePlayhead
      ? LivePlayhead.resolveLivePlayhead(activeState, { sentAt: Number(data && data.serverNow) || Date.now(), now: Date.now() })
      : (() => {
          const rate = Number(deck.rate) || 0;
          const rbPlayState = String(deck.playState || (data && data.rekordbox && data.rekordbox.playState) || '');
          const clockFresh = String(deck.clockFreshness || (data && data.rekordbox && data.rekordbox.clockFreshness) || '');
          const clockStale = !!(deck.clockStale || clockFresh === 'stale');
          const playing = !clockStale && (rbPlayState ? rbPlayState === 'playing' : Math.abs(rate) > 0.001);
          const rawPos = Number(deck.position) || 0;
          const dur = Number(deck.duration) || 0;
          const posSec = dur > 0 ? Math.min(Math.max(0, rawPos), dur) : Math.max(0, rawPos);
          return { playing, playState: rbPlayState, clockStale, rate: playing ? (Math.abs(rate) > 0.001 ? rate : 1) : 1, positionMs: posSec * 1000 };
        })();
    const playing = !!ph.playing;
    const clockStale = !!ph.clockStale || ph.playState === 'stale';
    applyState({ playing, currentTimeMs: ph.positionMs, rate: playing ? ph.rate : 1 }, { hardSeekMs: 80 });
    setStatus(true, playing, clockStale
      ? '已连接 · 同步暂缓，正在重新读取 rekordbox'
      : (playing ? '' : undefined));
    markDirty();
  } catch {} finally {
    playheadSyncing = false;
  }
}

let screenPollBusy = false;
async function pollScreen(force) {
  if ((sseOk && !force) || screenPollBusy) return;
  screenPollBusy = true;
  try {
    const r = await fetch('/api/screen', { cache: 'no-store' });
    if (!r.ok) return;
    const data = await r.json();
    if (data.ok) applyScreen(data.screen);
    if (screenTrackApplied) syncLivePlayhead();
  } catch {} finally {
    screenPollBusy = false;
  }
}
pollScreen();
pollLiveTracks();
connectEvents();
// SSE 断线/暂停静默时的兜底轮询：1 秒检查一次，SSE 正常且 live 新鲜时内部会自动跳过
setInterval(() => { if (document.hidden) return; pollScreen(); syncLivePlayhead(); }, 1000);
// SSE 看门狗：服务端每 3 秒发 ping；超过 12 秒没有任何事件视为半开连接，主动重建
setInterval(() => {
  if (document.hidden) return;
  const now = Date.now();
  if (sseES && sseOk && sseLastEventAt && now - sseLastEventAt > 12000) {
    sseOk = false;
    try { sseES.close(); } catch {}
    connectEvents();
    pollScreen();
    return;
  }
  if (!sseES || sseES.readyState === 2) scheduleSseReconnect(500);
}, 2000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (!sseOk || !sseLastEventAt || Date.now() - sseLastEventAt > 12000) {
    try { if (sseES) sseES.close(); } catch {}
    connectEvents();
    pollScreen();
  }
});

function hello() { bc.postMessage({ type: 'hello' }); }
hello();
let helloCount = 0;
const helloTimer = setInterval(() => {
  if (timeline || helloCount++ > 12) { clearInterval(helloTimer); return; }
  hello();
}, 1200);

/* ---------- 控件 ---------- */

function pushScreen(patch) {
  fetch('/api/screen', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch)
  }).catch(() => {});
}

/* ---------- 现场快速改词 ---------- */

let lqIndex = -1;

function fmtMs(ms) {
  const n = Math.max(0, Number(ms) || 0);
  const total = Math.floor(n / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  const milli = Math.floor(n % 1000);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(milli).padStart(3, '0')}`;
}

function activeSegmentIndex() {
  if (!timeline || !timeline.segments || !timeline.segments.length) return 0;
  const t = clock.now(performance.now());
  let idx = 0;
  for (let i = 0; i < timeline.segments.length; i++) {
    if (timeline.segments[i].startMs <= t) idx = i; else break;
  }
  return idx;
}

function renderLqList() {
  const list = $('lqList');
  if (!list) return;
  if (!timeline || !timeline.segments || !timeline.segments.length) {
    list.innerHTML = '<div class="lqStatus">当前还没有歌词时间轴。</div>';
    return;
  }
  list.innerHTML = timeline.segments.map((seg, i) => `
    <div class="lqItem${i === lqIndex ? ' active' : ''}" data-lq-index="${i}">
      <em>${fmtMs(seg.startMs)}</em><span>${esc(seg.text)}</span>
    </div>`).join('');
  const active = list.querySelector('.lqItem.active');
  if (active) active.scrollIntoView({ block: 'nearest' });
}

function selectLq(i) {
  if (!timeline || !timeline.segments || !timeline.segments.length) return;
  lqIndex = Math.max(0, Math.min(timeline.segments.length - 1, i));
  const seg = timeline.segments[lqIndex];
  $('lqTime').textContent = `第 ${lqIndex + 1} / ${timeline.segments.length} 句 · ${fmtMs(seg.startMs)} → ${fmtMs(seg.endMs)}`;
  $('lqText').value = seg.text || '';
  renderLqList();
}

function openLyricQuick(force) {
  const box = $('lyricQuick');
  const show = force !== undefined ? force : box.hidden;
  if (show && (!timeline || !timeline.segments || !timeline.segments.length)) {
    setPresetStatus('当前还没有歌词，先打开一首歌');
    return;
  }
  box.hidden = !show;
  $('btnLyric').classList.toggle('on', show);
  if (show) {
    selectLq(activeSegmentIndex());
    $('lqStatus').textContent = projectId ? '改完点「应用到大屏」，再点「保存到工程」。' : '当前是临时时间轴；改完先应用到大屏。';
    $('lqText').focus();
  }
}

async function applyLqEdit() {
  if (!timeline || lqIndex < 0) return;
  const text = $('lqText').value.trim();
  if (!text) { $('lqStatus').textContent = '歌词不能为空。'; return; }
  $('lqStatus').textContent = '正在重建逐字时间…';
  try {
    const r = await fetch('/api/lyrics/edit', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeline, index: lqIndex, text })
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.ok) throw new Error(data.error || '改词失败');
    timeline = data.timeline;
    markDirty();
    selectLq(Math.min(lqIndex, timeline.segments.length - 1));
    $('lqStatus').textContent = '已应用到大屏；' + (projectId ? '可继续保存到工程。' : '当前没有工程，未写回文件。');
    bc.postMessage({ type: 'lyric-edit', timeline, title, audioId, projectId });
  } catch (err) {
    $('lqStatus').textContent = '改词失败：' + (err.message || '未知错误');
  }
}

async function saveLqProject() {
  if (!projectId) {
    $('lqStatus').textContent = '当前没有已保存工程，无法写回；请先在编辑页保存工程。';
    return;
  }
  $('lqStatus').textContent = '正在保存到工程…';
  try {
    const detail = await (await fetch('/api/projects/' + encodeURIComponent(projectId), { cache: 'no-store' })).json();
    if (!detail.ok || !detail.project) throw new Error(detail.error || '工程不存在');
    const p = detail.project;
    p.timeline = timeline;
    const r = await fetch('/api/projects', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(p)
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok || !data.ok) throw new Error(data.error || '保存失败');
    $('lqStatus').textContent = '已保存到工程。';
    bc.postMessage({ type: 'lyric-edit', timeline, title, audioId, projectId });
  } catch (err) {
    $('lqStatus').textContent = '保存失败：' + (err.message || '未知错误');
  }
}

$('btnLyric').addEventListener('click', () => openLyricQuick());
$('lqClose').addEventListener('click', () => openLyricQuick(false));
$('lqList').addEventListener('click', e => {
  const row = e.target.closest('[data-lq-index]');
  if (row) selectLq(Number(row.dataset.lqIndex));
});
$('lqPrev').addEventListener('click', () => selectLq(lqIndex - 1));
$('lqNext').addEventListener('click', () => selectLq(lqIndex + 1));
$('lqApply').addEventListener('click', applyLqEdit);
$('lqSave').addEventListener('click', saveLqProject);

$('btnFull').addEventListener('click', toggleFullscreen);
$('btnBlack').addEventListener('click', () => { settings.blackout = !settings.blackout; applySettings(); saveSettings(); pushScreen({ blackout: settings.blackout }); });
$('btnHide').addEventListener('click', () => { settings.hideLyrics = !settings.hideLyrics; applySettings(); saveSettings(); });
$('btnFontDown').addEventListener('click', () => { settings.fontSize = Math.max(2, settings.fontSize - 0.5); applySettings(); saveSettings(); syncPanel(); });
$('btnFontUp').addEventListener('click', () => { settings.fontSize = Math.min(12, settings.fontSize + 0.5); applySettings(); saveSettings(); syncPanel(); });

$('fontLatin').addEventListener('change', e => {
  settings.fontLatin = e.target.value || settings.fontLatin;
  ensureFontLoaded(settings.fontLatin);
  RenderCore.clearMeasureCache();
  applySettings(); saveSettings();
});
$('fontCjk').addEventListener('change', e => {
  settings.fontCjk = e.target.value || settings.fontCjk;
  ensureFontLoaded(settings.fontCjk);
  RenderCore.clearMeasureCache();
  applySettings(); saveSettings();
});

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    (document.documentElement.requestFullscreen || (() => {})).call(document.documentElement).catch?.(() => {});
  } else {
    document.exitFullscreen?.();
  }
}

document.addEventListener('fullscreenchange', () => {
  $('btnFull').textContent = document.fullscreenElement ? '⛶ 退出全屏' : '⛶ 全屏';
  $('btnFull').classList.toggle('on', !!document.fullscreenElement);
  markDirty();
});

/* ---------- 样式面板 ---------- */

function buildPanelOptions() {
  const opt = (a) => `<option value="${a.id}">${a.label}</option>`;
  $('stLayout').innerHTML = StageStyle.LAYOUTS.map(x => `<option value="${x.id}">${x.name} · ${x.desc}</option>`).join('');
  $('stEnter').innerHTML = StageStyle.ENTER.map(opt).join('');
  $('stExit').innerHTML = StageStyle.EXIT.map(opt).join('');
  $('stTplGallery').innerHTML = StageStyle.TEMPLATES.map(t => `
    <button type="button" class="sp-tplCard" data-tpl-id="${t.id}" data-tpl-kind="${t.kind}" title="${esc(t.desc)}">
      <canvas width="192" height="108" data-tpl-canvas="${t.id}"></canvas>
      <b>${esc(t.name)}</b><small>${esc(t.tag)} · ${esc(t.desc)}</small>
    </button>`).join('');
  const clubTab = document.querySelector('[data-tpl-tab="club"]');
  const fxTab = document.querySelector('[data-tpl-tab="fx"]');
  if (clubTab) clubTab.textContent = `俱乐部模板 ${StageStyle.CLUB_TEMPLATES.length}`;
  if (fxTab) fxTab.textContent = `歌词特效 ${StageStyle.LYRIC_EFFECTS.length}`;
  setTplTab(activeTplTab);
  refreshPresetList();
  renderTemplateThumbs();
}

function setTplTab(tab) {
  activeTplTab = tab === 'fx' ? 'fx' : 'club';
  document.querySelectorAll('[data-tpl-tab]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tplTab === activeTplTab);
  });
  document.querySelectorAll('[data-tpl-kind]').forEach(card => {
    card.hidden = card.dataset.tplKind !== activeTplTab;
  });
  const tpl = StageStyle.TEMPLATES.find(x => x.id === settings.template);
  if (!tpl || tpl.kind !== activeTplTab) {
    $('stTemplateDesc').textContent = '点选模板卡片即可套用字体、配色、版式和入退场动画。';
  }
}

function renderTemplateThumbs() {
  const drawAll = () => {
    if (RenderCore.clearMeasureCache) RenderCore.clearMeasureCache();
    const text = '夜色降临';
    const chars = Array.from(text);
    const tokens = chars.map((c, i) => ({ id: i, text: c, startMs: i * 400, endMs: i * 400 + 450 }));
    const seg = { startMs: 0, endMs: 4000, text, tokenIds: chars.map((_, i) => i) };
    document.querySelectorAll('[data-tpl-canvas]').forEach(canvas => {
      const id = canvas.dataset.tplCanvas;
      const cctx = canvas.getContext('2d');
      try {
        RenderCore.renderFrame(cctx, {
          timeline: { segments: [seg], tokens },
          style: { ...StageStyle.applyTemplate(id), fontSize: 8.5 },
          width: canvas.width,
          height: canvas.height,
          background: { type: 'color', color: '#05070b' }
        }, 900);
      } catch (err) {
        cctx.fillStyle = '#05070b';
        cctx.fillRect(0, 0, canvas.width, canvas.height);
      }
    });
  };
  const fonts = Array.from(new Set(StageStyle.TEMPLATES.map(t => t.font).filter(Boolean)));
  if (document.fonts && document.fonts.load) {
    Promise.all(fonts.map(f => document.fonts.load(`700 40px "${f}"`).catch(() => null)))
      .then(drawAll, drawAll);
  } else {
    drawAll();
  }
}

/* ---------- 跑场方案 ---------- */

function loadPresets() {
  let list = [];
  try {
    const raw = JSON.parse(localStorage.getItem(PRESET_KEY) || '[]');
    if (Array.isArray(raw)) list = raw.filter(x => x && x.id && x.name && x.settings);
  } catch {}
  return list;
}

function savePresets(list) {
  try { localStorage.setItem(PRESET_KEY, JSON.stringify(list.slice(0, 30))); } catch {}
}

function refreshPresetList(selectId) {
  const sel = $('presetList');
  if (!sel) return;
  const list = loadPresets();
  sel.innerHTML = list.length
    ? list.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')
    : '<option value="">（还没有方案）</option>';
  if (selectId && list.some(p => p.id === selectId)) sel.value = selectId;
}

function setPresetStatus(text) {
  const el = $('presetStatus');
  if (el) el.textContent = text || '';
}

function presetSnapshot() {
  return {
    settings: JSON.parse(JSON.stringify(settings)),
    brightness: currentBrightness
  };
}

function renderBgList() {
  const box = $('stBgList');
  if (!box) return;
  const items = settings.background.items || [];
  $('stBgInfo').textContent = items.length ? `${items.length} 个素材 · 按顺序循环` : '未添加';
  box.innerHTML = items.map((item, i) => `
    <div class="sp-bgItem" data-bg-index="${i}">
      <b title="${esc(item.title)}">${esc(item.title)}</b>
      <small>${item.kind === 'video' ? '视频' : '图片'}</small>
      <button type="button" data-bg-act="up" title="上移"${i === 0 ? ' disabled' : ''}>↑</button>
      <button type="button" data-bg-act="down" title="下移"${i === items.length - 1 ? ' disabled' : ''}>↓</button>
      <button type="button" class="danger" data-bg-act="remove" title="移除">移除</button>
    </div>`).join('');
}

function syncPanel() {
  const setSelect = (id, value) => {
    const el = $(id);
    if (el && Array.from(el.options || []).some(o => o.value === value)) el.value = value;
  };
  setSelect('fontLatin', settings.fontLatin);
  setSelect('fontCjk', settings.fontCjk);
  document.querySelectorAll('[data-tpl-id]').forEach(card => {
    card.classList.toggle('active', card.dataset.tplId === settings.template);
  });
  const tpl = StageStyle.TEMPLATES.find(x => x.id === settings.template);
  if (tpl && tpl.kind !== activeTplTab) setTplTab(tpl.kind);
  const activeCard = document.querySelector('[data-tpl-id].active');
  const gallery = $('stTplGallery');
  if (activeCard && gallery && !activeCard.hidden) {
    const r = activeCard.getBoundingClientRect(), g = gallery.getBoundingClientRect();
    if (r.top < g.top || r.bottom > g.bottom) activeCard.scrollIntoView({ block: 'nearest' });
  }
  $('stTemplateDesc').textContent = tpl
    ? `${tpl.group} · ${tpl.tag} · ${tpl.desc}`
    : '点选模板卡片即可套用字体、配色、版式和入退场动画。';
  $('stLayout').value = settings.layout;
  $('stIntensity').value = settings.intensity;
  $('vIntensity').textContent = Math.round(settings.intensity * 100) + '%';
  $('stFontSize').value = settings.fontSize;
  $('vFontSize').textContent = Number(settings.fontSize).toFixed(1);
  $('stSung').value = settings.sungColor;
  $('stUnsung').value = settings.unsungColor;
  $('stStrokeColor').value = settings.strokeColor;
  $('stStrokeW').value = settings.strokeWidth;
  $('vStroke').textContent = settings.strokeWidth.toFixed(1);
  $('stGlowColor').value = settings.glowColor;
  $('stGlowSize').value = settings.glowSize;
  $('vGlow').textContent = Math.round(settings.glowSize);
  $('stLs').value = settings.letterSpacing;
  $('vLs').textContent = Number(settings.letterSpacing).toFixed(2);
  $('stEnter').value = settings.enter;
  $('stExit').value = settings.exit;
  $('stVariant').value = settings.variant;
  $('stHoldTail').checked = settings.holdTail !== false;
  $('stCountdown').checked = settings.countdown !== false;
  $('stShadowOn').checked = settings.shadow.enabled;
  $('stShadowColor').value = settings.shadow.color;
  $('stShadowBlur').value = settings.shadow.blur;
  $('vShadowBlur').textContent = Math.round(settings.shadow.blur);
  $('stShadowX').value = settings.shadow.x;
  $('vShadowX').textContent = Math.round(settings.shadow.x);
  $('stShadowY').value = settings.shadow.y;
  $('vShadowY').textContent = Math.round(settings.shadow.y);
  $('stShadowOpacity').value = settings.shadow.opacity;
  $('vShadowOpacity').textContent = Math.round(settings.shadow.opacity) + '%';
  $('stGradientOn').checked = settings.gradient.enabled;
  $('stGrad0').value = settings.gradient.c0;
  $('stGrad1').value = settings.gradient.c1;
  $('stGrad2').value = settings.gradient.c2;
  $('stSweepMode').value = settings.gradient.sweep;
  $('stFadeIn').value = settings.fadeInMs;
  $('vFadeIn').textContent = Math.round(settings.fadeInMs) + 'ms';
  $('stFadeOut').value = settings.fadeOutMs;
  $('vFadeOut').textContent = Math.round(settings.fadeOutMs) + 'ms';
  $('stTailHold').value = settings.tailHoldMs;
  $('vTailHold').textContent = Math.round(settings.tailHoldMs) + 'ms';
  $('stStagger').value = settings.staggerMs;
  $('vStagger').textContent = Math.round(settings.staggerMs) + 'ms';
  $('stCharRandom').checked = settings.charRandom === true;
  $('stHitMs').value = settings.hitMs;
  $('vHitMs').textContent = Math.round(settings.hitMs) + 'ms';
  const em = settings.emphasis || {};
  $('stEmphOn').checked = em.enabled === true;
  $('stEmphWords').value = em.words || '';
  $('stEmphColor').value = em.color || '#ffe24a';
  $('stEmphScale').value = em.scale == null ? 1.15 : em.scale;
  $('vEmphScale').textContent = Number(em.scale == null ? 1.15 : em.scale).toFixed(2) + '×';
  $('stEmphBox').checked = em.box === true;
  $('stOffsetX').value = settings.offsetX;
  $('vOffsetX').textContent = Math.round(settings.offsetX) + '%';
  $('stOffsetY').value = settings.offsetY;
  $('vOffsetY').textContent = Math.round(settings.offsetY) + '%';
  $('stPrevOffsetY').value = settings.prevOffsetY;
  $('vPrevOffsetY').textContent = Math.round(settings.prevOffsetY) + '%';
  $('stNextOffsetY').value = settings.nextOffsetY;
  $('vNextOffsetY').textContent = Math.round(settings.nextOffsetY) + '%';
  $('stBgOn').checked = settings.background.enabled;
  $('stBgSeconds').value = settings.background.seconds;
  $('vBgSeconds').textContent = Math.round(settings.background.seconds) + 's';
  $('stBgDim').value = settings.background.dim;
  $('vBgDim').textContent = Math.round(settings.background.dim) + '%';
  $('stBgFit').value = settings.background.fit;
  $('stTitleCardOn').checked = settings.titleCard.enabled;
  $('stTcTitle').value = settings.titleCard.title;
  $('stTcArtist').value = settings.titleCard.artist;
  $('stTcCreator').value = settings.titleCard.creator;
  $('stTcTemplate').value = settings.titleCard.template || 'classic';
  $('stTcStart').value = settings.titleCard.start;
  $('vTcStart').textContent = Number(settings.titleCard.start).toFixed(1) + 's';
  $('stTcEnd').value = settings.titleCard.end;
  $('vTcEnd').textContent = Number(settings.titleCard.end).toFixed(1) + 's';
  $('stTcBase').value = settings.titleCard.base;
  $('stTcOutline').value = settings.titleCard.outline;
  $('stTcOutlineW').value = settings.titleCard.outlineWidth;
  $('vTcOutline').textContent = Math.round(settings.titleCard.outlineWidth);
  $('stTcShadow').checked = settings.titleCard.shadow !== false;
  $('stTcInfo').textContent = settings.titleCard.title || settings.titleCard.artist || settings.titleCard.creator
    ? `显示 ${settings.titleCard.start.toFixed(1)}s – ${settings.titleCard.end.toFixed(1)}s`
    : '按歌曲时间轴出现';
  $('stPortraitOn').checked = settings.portrait.enabled;
  $('stPortraitCaption').value = settings.portrait.caption;
  $('stPortraitSafe').checked = settings.portrait.safe !== false;
  $('stPortraitGreen').checked = settings.portrait.green === true;
  renderBgList();
  $('stTickerOn').checked = settings.ticker.enabled;
  $('stTickerText').value = settings.ticker.welcomeText;
  $('stShowWelcome').checked = settings.ticker.showWelcome;
  $('stShowCurrent').checked = settings.ticker.showCurrent;
  $('stShowNext').checked = settings.ticker.showNext;
  $('stShowContact').checked = settings.ticker.showContact;
  $('stTickerContact').value = settings.ticker.contactText;
  $('stTickerBlock').value = settings.ticker.blockWords;
  $('vTickerSpeed').textContent = Math.round(settings.ticker.speed);
  $('stTickerSpeed').value = settings.ticker.speed;
  $('vTickerFont').textContent = Math.round(settings.ticker.fontSize) + 'px';
  $('stTickerFont').value = settings.ticker.fontSize;
  $('vTickerOpacity').textContent = Math.round(settings.ticker.opacity) + '%';
  $('stTickerOpacity').value = settings.ticker.opacity;

  $('stQrOn').checked = settings.qr.enabled;
  $('stQrTitle').value = settings.qr.title;
  $('stQrSub').value = settings.qr.sub;
  $('stQrSize').value = settings.qr.size;
  $('vQrSize').textContent = Math.round(settings.qr.size) + '%';
  $('stQrX').value = settings.qr.x;
  $('vQrX').textContent = Math.round(settings.qr.x) + '%';
  $('stQrY').value = settings.qr.y;
  $('vQrY').textContent = Math.round(settings.qr.y) + '%';
  $('stQrOpacity').value = settings.qr.opacity;
  $('vQrOpacity').textContent = Math.round(settings.qr.opacity) + '%';
  $('stQrInfo').textContent = settings.qr.imageId
    ? (assetUrl(settings.qr.imageId) ? '已上传' : '图片丢失，请重新上传')
    : '未上传';

  $('stLogoOn').checked = settings.logo.enabled;
  $('stLogoSize').value = settings.logo.size;
  $('vLogoSize').textContent = Math.round(settings.logo.size) + '%';
  $('stLogoX').value = settings.logo.x;
  $('vLogoX').textContent = Math.round(settings.logo.x) + '%';
  $('stLogoY').value = settings.logo.y;
  $('vLogoY').textContent = Math.round(settings.logo.y) + '%';
  $('stLogoOpacity').value = settings.logo.opacity;
  $('vLogoOpacity').textContent = Math.round(settings.logo.opacity) + '%';
  $('stLogoInfo').textContent = settings.logo.imageId
    ? (assetMeta(settings.logo.imageId)
      ? (settings.logo.kind === 'video' ? '已上传视频' : '已上传图片')
      : '素材丢失，请重新上传')
    : '未上传';
  try { syncQuickControls(); } catch (e) {}
}

function bindPanel() {
  const set = (patch, rerenderAfter) => {
    Object.assign(settings, StageStyle.normalizeSettings({ ...settings, ...patch }));
    applySettings(); saveSettings();
    if (rerenderAfter) markDirty();
  };
  const setTicker = patch => {
    settings.ticker = StageStyle.normalizeTicker({ ...settings.ticker, ...patch });
    applyTicker(); saveSettings();
  };
  $('stTplGallery').addEventListener('click', e => {
    const card = e.target.closest('[data-tpl-id]');
    if (!card) return;
    const id = card.dataset.tplId;
    const tpl = StageStyle.TEMPLATES.find(x => x.id === id);
    set(StageStyle.applyTemplate(id), true);
    ensureFontLoaded(tpl && tpl.font);
    syncPanel();
    setPresetStatus('已套用模板「' + (tpl ? tpl.name : id) + '」');
  });
  document.querySelectorAll('[data-tpl-tab]').forEach(btn => {
    btn.addEventListener('click', () => setTplTab(btn.dataset.tplTab));
  });
  $('stTemplateClear').addEventListener('click', () => {
    set({ template: '' });
    syncPanel();
    setPresetStatus('已清空模板，保留当前样式');
  });
  $('stLayout').addEventListener('change', e => {
    set({ layout: e.target.value }, true);
    setPresetStatus('已切换版式：' + (StageStyle.LAYOUTS.find(x => x.id === e.target.value) || {}).name);
  });
  $('stIntensity').addEventListener('input', e => {
    settings.intensity = Number(e.target.value);
    $('vIntensity').textContent = Math.round(settings.intensity * 100) + '%';
    set({ intensity: settings.intensity });
  });
  $('stSung').addEventListener('input', e => set({ sungColor: e.target.value }));
  $('stUnsung').addEventListener('input', e => set({ unsungColor: e.target.value }));
  $('stStrokeColor').addEventListener('input', e => set({ strokeColor: e.target.value }));
  $('stStrokeW').addEventListener('input', e => {
    settings.strokeWidth = Number(e.target.value);
    $('vStroke').textContent = settings.strokeWidth.toFixed(1);
    set({ strokeWidth: settings.strokeWidth });
  });
  $('stGlowColor').addEventListener('input', e => set({ glowColor: e.target.value }));
  $('stGlowSize').addEventListener('input', e => {
    settings.glowSize = Number(e.target.value);
    $('vGlow').textContent = Math.round(settings.glowSize);
    set({ glowSize: settings.glowSize });
  });
  $('stLs').addEventListener('input', e => {
    settings.letterSpacing = Number(e.target.value);
    $('vLs').textContent = settings.letterSpacing.toFixed(2);
    set({ letterSpacing: settings.letterSpacing });
  });
  $('stEnter').addEventListener('change', e => set({ enter: e.target.value }, true));
  $('stExit').addEventListener('change', e => set({ exit: e.target.value }));
  $('stVariant').addEventListener('change', async e => {
    set({ variant: e.target.value });
    await ensureConverter(e.target.value);
    markDirty();
  });
  $('stHoldTail').addEventListener('change', e => set({ holdTail: e.target.checked }, true));
  $('stCountdown').addEventListener('change', e => set({ countdown: e.target.checked }, true));

  const setShadow = patch => set({ shadow: { ...settings.shadow, ...patch } }, true);
  $('stShadowOn').addEventListener('change', e => setShadow({ enabled: e.target.checked }));
  $('stShadowColor').addEventListener('input', e => setShadow({ color: e.target.value }));
  [
    ['stShadowBlur', 'vShadowBlur', 'blur', ''],
    ['stShadowX', 'vShadowX', 'x', ''],
    ['stShadowY', 'vShadowY', 'y', ''],
    ['stShadowOpacity', 'vShadowOpacity', 'opacity', '%']
  ].forEach(([id, vid, key, suffix]) => {
    $(id).addEventListener('input', e => {
      $(vid).textContent = e.target.value + suffix;
      setShadow({ [key]: Number(e.target.value) });
    });
  });

  const setGradient = patch => set({ gradient: { ...settings.gradient, ...patch } }, true);
  $('stGradientOn').addEventListener('change', e => setGradient({ enabled: e.target.checked }));
  $('stGrad0').addEventListener('input', e => setGradient({ c0: e.target.value }));
  $('stGrad1').addEventListener('input', e => setGradient({ c1: e.target.value }));
  $('stGrad2').addEventListener('input', e => setGradient({ c2: e.target.value }));
  $('stSweepMode').addEventListener('change', e => setGradient({ sweep: e.target.value }));

  [
    ['stFadeIn', 'vFadeIn', 'fadeInMs', 'ms'],
    ['stFadeOut', 'vFadeOut', 'fadeOutMs', 'ms'],
    ['stTailHold', 'vTailHold', 'tailHoldMs', 'ms'],
    ['stOffsetX', 'vOffsetX', 'offsetX', '%'],
    ['stOffsetY', 'vOffsetY', 'offsetY', '%'],
    ['stPrevOffsetY', 'vPrevOffsetY', 'prevOffsetY', '%'],
    ['stNextOffsetY', 'vNextOffsetY', 'nextOffsetY', '%']
  ].forEach(([id, vid, key, suffix]) => {
    $(id).addEventListener('input', e => {
      $(vid).textContent = e.target.value + suffix;
      set({ [key]: Number(e.target.value) }, true);
    });
  });
  $('stStagger').addEventListener('input', e => {
    $('vStagger').textContent = e.target.value + 'ms';
    set({ staggerMs: Number(e.target.value) }, true);
  });
  $('stCharRandom').addEventListener('change', e => set({ charRandom: e.target.checked }, true));
  $('stHitMs').addEventListener('input', e => {
    $('vHitMs').textContent = e.target.value + 'ms';
    set({ hitMs: Number(e.target.value), windowMs: Number(e.target.value) }, true);
  });
  const setEmphasis = patch => set({ emphasis: { ...(settings.emphasis || {}), ...patch } }, true);
  $('stEmphOn').addEventListener('change', e => setEmphasis({ enabled: e.target.checked }));
  $('stEmphWords').addEventListener('input', e => setEmphasis({ words: e.target.value }));
  $('stEmphColor').addEventListener('input', e => setEmphasis({ color: e.target.value }));
  $('stEmphScale').addEventListener('input', e => {
    $('vEmphScale').textContent = Number(e.target.value).toFixed(2) + '×';
    setEmphasis({ scale: Number(e.target.value) });
  });
  $('stEmphBox').addEventListener('change', e => setEmphasis({ box: e.target.checked }));
  $('stOffsetReset').addEventListener('click', () => {
    set({ offsetX: 0, offsetY: 0, prevOffsetY: 0, nextOffsetY: 0 }, true);
    syncPanel();
    setPresetStatus('歌词位置已归零');
  });
  $('stFontSize').addEventListener('input', e => {
    $('vFontSize').textContent = Number(e.target.value).toFixed(1);
    set({ fontSize: Number(e.target.value) });
  });

  const setBg = patch => set({ background: { ...settings.background, ...patch } }, true);
  $('stBgOn').addEventListener('change', e => setBg({ enabled: e.target.checked }));
  $('stBgSeconds').addEventListener('input', e => {
    $('vBgSeconds').textContent = e.target.value + 's';
    setBg({ seconds: Number(e.target.value) });
  });
  $('stBgDim').addEventListener('input', e => {
    $('vBgDim').textContent = e.target.value + '%';
    setBg({ dim: Number(e.target.value) });
  });
  $('stBgFit').addEventListener('change', e => setBg({ fit: e.target.value }));
  $('stBgClear').addEventListener('click', () => {
    setBg({ enabled: false, items: [] });
    syncPanel();
    setPresetStatus('已清空现场背景列表');
  });
  $('stBgList').addEventListener('click', e => {
    const btn = e.target.closest('[data-bg-act]');
    if (!btn) return;
    const row = btn.closest('[data-bg-index]');
    const i = Number(row && row.dataset.bgIndex);
    const list = settings.background.items.slice();
    if (!Number.isInteger(i) || i < 0 || i >= list.length) return;
    const act = btn.dataset.bgAct;
    if (act === 'remove') list.splice(i, 1);
    else if (act === 'up' && i > 0) [list[i - 1], list[i]] = [list[i], list[i - 1]];
    else if (act === 'down' && i < list.length - 1) [list[i + 1], list[i]] = [list[i], list[i + 1]];
    else return;
    setBg({ items: list });
    syncPanel();
  });
  $('stBgUpload').addEventListener('click', () => $('stBgFile').click());
  $('stBgFile').addEventListener('change', async e => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    $('stBgInfo').textContent = `上传中 0/${files.length}…`;
    const added = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      try {
        const fd = new FormData();
        fd.append('file', file);
        const r = await fetch('/api/materials/upload', { method: 'POST', body: fd });
        const data = await r.json().catch(() => ({}));
        if (!r.ok || !data.ok || !data.material) throw new Error(data.error || '上传失败');
        const m = data.material;
        const ext = (file.name.split('.').pop() || '').toLowerCase();
        const kind = ['mp4', 'mov', 'webm', 'mkv', 'm4v'].includes(ext) ? 'video' : 'image';
        added.push({ materialId: m.id, title: m.title || file.name, kind });
      } catch (err) {
        setPresetStatus('背景上传失败：' + (err.message || '未知错误'));
      }
      $('stBgInfo').textContent = `上传中 ${i + 1}/${files.length}…`;
    }
    if (added.length) {
      setBg({ enabled: true, items: [...settings.background.items, ...added].slice(0, 20) });
      syncPanel();
      setPresetStatus(`已加入 ${added.length} 个现场背景`);
    } else {
      renderBgList();
    }
    e.target.value = '';
  });

  const setTitleCard = patch => set({ titleCard: { ...settings.titleCard, ...patch } }, true);
  $('stTitleCardOn').addEventListener('change', e => setTitleCard({ enabled: e.target.checked }));
  $('stTcTitle').addEventListener('input', e => setTitleCard({ title: e.target.value }));
  $('stTcArtist').addEventListener('input', e => setTitleCard({ artist: e.target.value }));
  $('stTcCreator').addEventListener('input', e => setTitleCard({ creator: e.target.value }));
  $('stTcTemplate').addEventListener('change', e => setTitleCard({ template: e.target.value }));
  $('stTcBase').addEventListener('input', e => setTitleCard({ base: e.target.value }));
  $('stTcOutline').addEventListener('input', e => setTitleCard({ outline: e.target.value }));
  $('stTcOutlineW').addEventListener('input', e => {
    $('vTcOutline').textContent = e.target.value;
    setTitleCard({ outlineWidth: Number(e.target.value) });
  });
  $('stTcShadow').addEventListener('change', e => setTitleCard({ shadow: e.target.checked }));
  [
    ['stTcStart', 'vTcStart', 'start'],
    ['stTcEnd', 'vTcEnd', 'end']
  ].forEach(([id, vid, key]) => {
    $(id).addEventListener('input', e => {
      $(vid).textContent = Number(e.target.value).toFixed(1) + 's';
      setTitleCard({ [key]: Number(e.target.value) });
    });
  });
  $('stTcFromTrack').addEventListener('click', () => {
    let name = String(title || '').replace(/\.(mp3|m4a|aac|wav|flac|aiff?|ogg|mp4)$/i, '').trim();
    if (!name) { setPresetStatus('还没有当前歌名，先让编辑页推一首歌'); return; }
    let artist = '';
    const parts = name.split(/\s+[-–—]\s+/).map(x => x.trim()).filter(Boolean);
    if (parts.length === 2) { artist = parts[0]; name = parts[1]; }
    setTitleCard({ enabled: true, title: name, artist });
    syncPanel();
    setPresetStatus('已从当前歌名填入标题卡');
  });

  const setPortrait = patch => set({ portrait: { ...settings.portrait, ...patch } }, true);
  $('stPortraitOn').addEventListener('change', e => {
    setPortrait({ enabled: e.target.checked });
    resize();
    markDirty();
  });
  $('stPortraitCaption').addEventListener('change', e => setPortrait({ caption: e.target.value }));
  $('stPortraitSafe').addEventListener('change', e => { setPortrait({ safe: e.target.checked }); resize(); });
  $('stPortraitGreen').addEventListener('change', e => setPortrait({ green: e.target.checked }));
  $('stPortraitOpen').addEventListener('click', () => {
    const w = Math.round(Math.min(720, (window.screen.availHeight || 900) * 9 / 16));
    const h = Math.round(w * 16 / 9);
    window.open('/stage?portrait=1' + (settings.portrait.green ? '&green=1' : '') + '&caption=' + settings.portrait.caption,
      'lyriclab-portrait', `width=${w},height=${h},menubar=no,toolbar=no`);
    setPresetStatus('已打开竖屏窗口，可在 OBS/直播软件里采集这个窗口');
  });

  $('stTickerOn').addEventListener('change', e => setTicker({ enabled: e.target.checked }));
  $('stTickerText').addEventListener('input', e => setTicker({ welcomeText: e.target.value, text: e.target.value }));
  $('stTickerContact').addEventListener('input', e => setTicker({ contactText: e.target.value }));
  $('stTickerBlock').addEventListener('input', e => setTicker({ blockWords: e.target.value }));
  ['Welcome', 'Current', 'Next', 'Contact'].forEach(key => {
    $('stShow' + key).addEventListener('change', e => setTicker({ ['show' + key]: e.target.checked }));
  });
  $('stTickerSpeed').addEventListener('input', e => {
    $('vTickerSpeed').textContent = e.target.value;
    setTicker({ speed: Number(e.target.value) });
  });
  $('stTickerFont').addEventListener('input', e => {
    $('vTickerFont').textContent = e.target.value + 'px';
    setTicker({ fontSize: Number(e.target.value) });
  });
  $('stTickerOpacity').addEventListener('input', e => {
    $('vTickerOpacity').textContent = e.target.value + '%';
    setTicker({ opacity: Number(e.target.value) });
  });

  const setQr = patch => set({ qr: { ...settings.qr, ...patch } });
  const setLogo = patch => set({ logo: { ...settings.logo, ...patch } });

  $('stQrOn').addEventListener('change', e => setQr({ enabled: e.target.checked }));
  $('stQrTitle').addEventListener('input', e => setQr({ title: e.target.value }));
  $('stQrSub').addEventListener('input', e => setQr({ sub: e.target.value }));
  [
    ['stQrSize', 'vQrSize', 'size', '%'],
    ['stQrX', 'vQrX', 'x', '%'],
    ['stQrY', 'vQrY', 'y', '%'],
    ['stQrOpacity', 'vQrOpacity', 'opacity', '%']
  ].forEach(([id, vid, key, suffix]) => {
    $(id).addEventListener('input', e => {
      $(vid).textContent = e.target.value + suffix;
      setQr({ [key]: Number(e.target.value) });
    });
  });

  $('stLogoOn').addEventListener('change', e => setLogo({ enabled: e.target.checked }));
  [
    ['stLogoSize', 'vLogoSize', 'size', '%'],
    ['stLogoX', 'vLogoX', 'x', '%'],
    ['stLogoY', 'vLogoY', 'y', '%'],
    ['stLogoOpacity', 'vLogoOpacity', 'opacity', '%']
  ].forEach(([id, vid, key, suffix]) => {
    $(id).addEventListener('input', e => {
      $(vid).textContent = e.target.value + suffix;
      setLogo({ [key]: Number(e.target.value) });
    });
  });

  const logoPositions = { tl: [8, 12], tr: [92, 12], bl: [8, 88], br: [92, 88] };
  document.querySelectorAll('[data-logo-pos]').forEach(btn => {
    btn.addEventListener('click', () => {
      const pos = logoPositions[btn.dataset.logoPos];
      if (!pos) return;
      setLogo({ x: pos[0], y: pos[1] });
      $('stLogoX').value = pos[0];
      $('vLogoX').textContent = pos[0] + '%';
      $('stLogoY').value = pos[1];
      $('vLogoY').textContent = pos[1] + '%';
    });
  });

  const bindAsset = (kind, prefix, maxSide) => {
    const fileInput = $(prefix + 'File');
    $(prefix + 'Upload').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async e => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        if (kind === 'logo' && String(file.type || '').startsWith('video/')) {
          if (file.size > 24 * 1024 * 1024) throw new Error('视频需小于 24MB');
          const id = 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
          await putVideoAsset(id, file);
          setLogo({ imageId: id, kind: 'video', enabled: true });
          syncPanel();
          applyLogo();
          $(prefix + 'Info').textContent = '已上传视频';
          return;
        }
        const data = await imageFileToPng(file, maxSide);
        const id = storeAsset(data);
        if (kind === 'qr') setQr({ imageId: id, enabled: true });
        else setLogo({ imageId: id, kind: 'image', enabled: true });
        syncPanel();
        $(prefix + 'Info').textContent = '已上传图片';
      } catch (err) {
        $(prefix + 'Info').textContent = '上传失败：' + (err.message || '文件无法读取');
      } finally {
        e.target.value = '';
      }
    });
    $(prefix + 'Remove').addEventListener('click', () => {
      if (kind === 'qr') setQr({ imageId: '', enabled: false });
      else setLogo({ imageId: '', kind: 'image', enabled: false });
      syncPanel();
    });
  };
  bindAsset('qr', 'stQr', 520);
  bindAsset('logo', 'stLogo', 420);

  $('presetSave').addEventListener('click', () => {
    const name = $('presetName').value.trim();
    if (!name) { setPresetStatus('先填写方案名，再保存'); $('presetName').focus(); return; }
    const list = loadPresets();
    const old = list.find(p => p.name === name);
    const item = {
      id: old ? old.id : 'p' + Date.now().toString(36),
      name,
      savedAt: Date.now(),
      brightness: currentBrightness,
      settings: presetSnapshot().settings
    };
    const next = old ? list.map(p => p.id === old.id ? item : p) : [item, ...list];
    savePresets(next);
    refreshPresetList(item.id);
    setPresetStatus('已保存方案「' + name + '」');
  });

  $('presetApply').addEventListener('click', () => {
    const id = $('presetList').value;
    const item = loadPresets().find(p => p.id === id);
    if (!item) return setPresetStatus('请先选择一个方案');
    const keepQr = settings.qr, keepLogo = settings.logo, keepBg = settings.background;
    settings = StageStyle.normalizeSettings(item.settings);
    // 兼容旧方案：旧版没有二维码/Logo/背景字段时，不强行清空当前图层
    if (!item.settings.qr) settings.qr = keepQr;
    if (!item.settings.logo) settings.logo = keepLogo;
    if (!item.settings.background) settings.background = keepBg;
    if (typeof item.brightness === 'number') {
      currentBrightness = Math.max(0, Math.min(100, item.brightness));
      markDirty();
      pushScreen({ brightness: currentBrightness });
    }
    applySettings(); saveSettings(); syncPanel(); markDirty();
    setPresetStatus('已切到方案「' + item.name + '」');
  });

  $('presetDelete').addEventListener('click', () => {
    const id = $('presetList').value;
    const item = loadPresets().find(p => p.id === id);
    if (!item) return setPresetStatus('请先选择一个方案');
    savePresets(loadPresets().filter(p => p.id !== id));
    refreshPresetList();
    setPresetStatus('已删除方案「' + item.name + '」');
  });

  $('stReset').addEventListener('click', () => {
    // 只重置歌词样式，保留主控制里设置的背景 / 标题卡 / 竖屏 / 滚条 / 二维码 / Logo
    settings = StageStyle.normalizeSettings({
      fontLatin: settings.fontLatin, fontCjk: settings.fontCjk,
      background: settings.background, titleCard: settings.titleCard,
      portrait: settings.portrait, ticker: settings.ticker,
      qr: settings.qr, logo: settings.logo
    });
    applySettings(); saveSettings(); syncPanel(); markDirty();
    setPresetStatus('歌词样式已恢复默认');
  });
}

function toggleStylePanel(force) {
  const panel = $('stylePanel');
  const show = force !== undefined ? force : panel.hidden;
  panel.hidden = !show;
  $('btnStyle').classList.toggle('on', show);
  if (show) { wakeControls(); syncPanel(); }
  markDirty();
}

$('btnStyle').addEventListener('click', () => toggleStylePanel());

/* ---------- 鼠标闲置隐藏 ---------- */

let idleTimer = null;
function wakeControls() {
  document.body.classList.add('controls-on');
  document.body.classList.remove('controls-off');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    // 样式面板打开时不隐藏，避免拖滑块时消失
    if (!$('stylePanel').hidden) return wakeControls();
    document.body.classList.remove('controls-on');
    document.body.classList.add('controls-off');
  }, 2500);
}
document.addEventListener('mousemove', wakeControls);
document.addEventListener('touchstart', wakeControls, { passive: true });
wakeControls();

/* ---------- 大屏操作提示与快捷控制（Logo / 亮度） ---------- */

let stageToastEl = null;
let stageToastTimer = null;
function showStageToast(text, ms) {
  if (!text) return;
  if (!stageToastEl) {
    stageToastEl = document.createElement('div');
    stageToastEl.className = 'stageToast';
    stageToastEl.setAttribute('role', 'status');
    document.body.appendChild(stageToastEl);
  }
  stageToastEl.textContent = text;
  stageToastEl.classList.add('show');
  clearTimeout(stageToastTimer);
  stageToastTimer = setTimeout(() => {
    if (stageToastEl) stageToastEl.classList.remove('show');
  }, Math.max(1200, Number(ms) || 2600));
}

function syncQuickControls() {
  const logoHasImage = !!(settings.logo && settings.logo.imageId && assetMeta(settings.logo.imageId));
  const logoOn = !!(settings.logo && settings.logo.enabled && logoHasImage);
  const bLogo = $('btnLogo');
  if (bLogo) {
    bLogo.textContent = logoOn ? 'Logo · 开' : 'Logo · 关';
    bLogo.classList.toggle('on', logoOn);
    bLogo.setAttribute('aria-pressed', logoOn ? 'true' : 'false');
    bLogo.title = logoOn ? '点击隐藏 Logo（显示时可在画面中拖动位置）' : '点击显示 Logo（需先在主控制上传）';
  }
  const lSize = $('qLogoSize'), lSizeVal = $('qLogoSizeVal');
  if (lSize && settings.logo) {
    lSize.value = settings.logo.size;
    if (lSizeVal) lSizeVal.textContent = Math.round(Number(settings.logo.size) || 0) + '%';
  }
  const lOpacity = $('qLogoOpacity'), lOpacityVal = $('qLogoOpacityVal');
  if (lOpacity && settings.logo) {
    lOpacity.value = settings.logo.opacity;
    if (lOpacityVal) lOpacityVal.textContent = Math.round(Number(settings.logo.opacity) || 0) + '%';
  }
  const br = $('qBrightness'), brVal = $('qBrightnessVal');
  if (br) {
    const n = Math.max(20, Math.min(100, Math.round(Number(currentBrightness) || 100)));
    br.value = n;
    if (brVal) brVal.textContent = n + '%';
  }
}

function setQuickLogo(patch) {
  settings = StageStyle.normalizeSettings({
    ...settings,
    logo: { ...settings.logo, ...patch }
  });
  applySettings();
  saveSettings();
  syncQuickControls();
  // 同步隐藏面板中的同名字段，避免再次打开样式面板时显示旧值
  if (patch.size !== undefined) {
    if ($('stLogoSize')) $('stLogoSize').value = settings.logo.size;
    if ($('vLogoSize')) $('vLogoSize').textContent = Math.round(settings.logo.size) + '%';
  }
  if (patch.opacity !== undefined) {
    if ($('stLogoOpacity')) $('stLogoOpacity').value = settings.logo.opacity;
    if ($('vLogoOpacity')) $('vLogoOpacity').textContent = Math.round(settings.logo.opacity) + '%';
  }
  if (patch.enabled !== undefined) {
    if ($('stLogoOn')) $('stLogoOn').checked = settings.logo.enabled;
  }
}

let quickBrightnessPushTimer = null;
function setStageBrightnessFromQuick(n) {
  currentBrightness = Math.max(20, Math.min(100, Number(n) || 100));
  syncQuickControls();
  markDirty();
  clearTimeout(quickBrightnessPushTimer);
  quickBrightnessPushTimer = setTimeout(() => {
    pushScreen({ brightness: currentBrightness });
  }, 180);
  try { bc.postMessage({ type: 'brightness', brightness: currentBrightness }); } catch {}
}

function bindQuickControls() {
  const bLogo = $('btnLogo');
  if (bLogo) bLogo.addEventListener('click', () => {
    const hasImage = !!(settings.logo && settings.logo.imageId && assetMeta(settings.logo.imageId));
    if (settings.logo && settings.logo.enabled && hasImage) {
      setQuickLogo({ enabled: false });
      showStageToast('Logo 已隐藏');
      return;
    }
    if (!hasImage) {
      showStageToast('请先在「主控制 → 二维码 / Logo」上传 Logo，再回到大屏开启');
      return;
    }
    setQuickLogo({ enabled: true });
    showStageToast('Logo 已显示，可在画面中拖动调整位置', 2200);
  });
  const lSize = $('qLogoSize');
  if (lSize) lSize.addEventListener('input', e => setQuickLogo({ size: Number(e.target.value) }));
  const lOpacity = $('qLogoOpacity');
  if (lOpacity) lOpacity.addEventListener('input', e => setQuickLogo({ opacity: Number(e.target.value) }));
  const br = $('qBrightness');
  if (br) br.addEventListener('input', e => setStageBrightnessFromQuick(e.target.value));
  syncQuickControls();
}

/* ---------- 大屏控制面板总开关：暖场 / 祝福 / 相册 / 礼物 / 点歌 ---------- */

let ctlScreen = null;
let ctlPricing = null;
let ctlBusy = false;
let stageBC = null;
try { stageBC = new BroadcastChannel('lyriclab-stage'); } catch {}

function paintStageSwitches() {
  const w = ctlScreen && ctlScreen.welcome;
  const b = ctlScreen && ctlScreen.blessing;
  const en = (ctlPricing && ctlPricing.enabled) || { gift: true, song: true };
  const setBtn = (id, text, on) => {
    const el = $(id);
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('on', !!on);
    el.setAttribute('aria-pressed', on ? 'true' : 'false');
  };
  const warmOn = !!(w && w.show);
  setBtn('btnWarmToggle', warmOn ? '暖场 · 开' : '暖场 · 关', warmOn);
  const blessOn = !!(b && b.show && b.mode !== 'album');
  setBtn('btnBlessToggle', blessOn ? '祝福 · 开' : '祝福 · 关', blessOn);
  const albumOn = !!(b && b.show && b.mode === 'album');
  setBtn('btnAlbumToggle', albumOn ? '相册 · 开' : '相册 · 关', albumOn);
  setBtn('btnGiftToggle', en.gift ? '礼物 · 开' : '礼物 · 关', en.gift);
  setBtn('btnSongToggle', en.song ? '点歌 · 开' : '点歌 · 关', en.song);
  const tickerOn = !!(settings && settings.ticker && settings.ticker.enabled);
  setBtn('btnTickerToggle', tickerOn ? '跑马灯 · 开' : '跑马灯 · 关', tickerOn);
  const djOn = !!(ctlScreen && ctlScreen.djShow);
  setBtn('btnDjToggle', djOn ? 'DJ 形象 · 开' : 'DJ 形象 · 关', djOn);
}
let djShowState = false;
let djProfileCache = null;
function paintDjCard() {
  const box = $('djCard');
  if (!box) return;
  const show = !!djShowState && !!djProfileCache;
  box.hidden = !show;
  if (!show) return;
  const p = djProfileCache;
  box.style.setProperty('--dj-accent', p.accent || '#8552ee');
  const av = $('djCardAvatar');
  if (av) {
    if (p.avatar) av.innerHTML = `<img src="${esc(p.avatar)}" alt="DJ 头像" />`;
    else av.textContent = Array.from(String(p.name || 'DJ'))[0] || 'D';
  }
  if ($('djCardName')) $('djCardName').textContent = p.name || 'DJ';
  if ($('djCardTag')) { $('djCardTag').textContent = p.tag || ''; $('djCardTag').hidden = !p.tag; }
  if ($('djCardContact')) { $('djCardContact').textContent = p.contact || ''; $('djCardContact').hidden = !p.contact; }
}
async function loadDjProfile() {
  try {
    const r = await fetch('/api/dj-profile', { cache: 'no-store' }).then(x => x.json());
    if (r && r.ok && r.profile && r.profile.name) {
      djProfileCache = r.profile;
      paintDjCard();
    }
  } catch {}
}
function setDjShow(show) {
  djShowState = !!show;
  if (djShowState && !djProfileCache) loadDjProfile();
  paintDjCard();
  if (typeof paintStageSwitches === 'function') paintStageSwitches();
}
async function onStageDjToggle() {
  if (ctlBusy) return; ctlBusy = true;
  try {
    await syncControlSwitches();
    const next = !djShowState;
    if (next && !djProfileCache) await loadDjProfile();
    if (next && !djProfileCache) {
      showStageToast('请先在「主控制 → DJ 形象」保存形象资料，再回到大屏开启');
      return;
    }
    await postStageScreen({ djShow: next });
    setDjShow(next);
    try { stageBC && stageBC.postMessage({ type: 'dj-show', on: next }); } catch {}
  } finally { ctlBusy = false; }
}
async function syncControlSwitches() {
  try {
    const [sRes, pRes] = await Promise.all([
      fetch('/api/screen', { cache: 'no-store' }).then(r => r.json()).catch(() => null),
      fetch('/api/interaction/pricing', { cache: 'no-store' }).then(r => r.json()).catch(() => null)
    ]);
    if (sRes && sRes.ok && sRes.screen) ctlScreen = sRes.screen;
    if (pRes && pRes.ok && pRes.pricing) ctlPricing = pRes.pricing;
    paintStageSwitches();
  } catch (e) {}
}
async function postStageScreen(patch) {
  try {
    const r = await fetch('/api/screen', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }).then(x => x.json());
    if (r && r.ok && r.screen) ctlScreen = r.screen;
    paintStageSwitches();
    return r;
  } catch (e) { return null; }
}
async function postStagePricing(patch) {
  try {
    const r = await fetch('/api/interaction/pricing', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }).then(x => x.json());
    if (r && r.ok && r.pricing) ctlPricing = r.pricing;
    paintStageSwitches();
    return r;
  } catch (e) { return null; }
}
function stageWarmupSettings() {
  const cur = ctlScreen && ctlScreen.welcome;
  if (cur && cur.settings && (cur.settings.text || cur.text)) return cur.settings;
  try {
    const raw = JSON.parse(localStorage.getItem('lyriclab.welcome.settings.v1') || 'null');
    if (raw && typeof raw === 'object') return raw;
  } catch {}
  return { text: (cur && cur.text) || '欢迎来到我的现场', font: 'PingFang SC', size: 88, color: '#ffd576', motion: 'still', duration: 0, interval: 30, y: 50, displayMode: 'legacy', segmentSeconds: 10 };
}
async function onStageWarmToggle() {
  if (ctlBusy) return; ctlBusy = true;
  try {
    await syncControlSwitches();
    const cur = ctlScreen && ctlScreen.welcome;
    if (cur && cur.show) {
      await postStageScreen({ welcome: { show: false } });
    } else {
      const s = stageWarmupSettings();
      await postStageScreen({ welcome: { show: true, text: String(s.text || '欢迎来到我的现场'), settings: s, startedAt: Date.now(), repeat: false } });
    }
    try { stageBC && stageBC.postMessage({ type: 'control-changed' }); } catch {}
  } finally { ctlBusy = false; }
}
async function onStageBlessToggle() {
  if (ctlBusy) return; ctlBusy = true;
  try {
    await syncControlSwitches();
    const b = ctlScreen && ctlScreen.blessing;
    if (b && b.show) {
      await postStageScreen({ blessing: { action: 'hide' } });
    } else {
      const customText = String((b && (b.text || (b.settings && b.settings.text))) || '').trim();
      const hasPhotos = !!(b && Array.isArray(b.photos) && b.photos.length);
      if (customText) {
        await postStageScreen({ blessing: { action: 'show-custom', mode: 'custom', text: customText, settings: (b && b.settings) || undefined, photos: (b && b.photos) || [], photoSettings: (b && b.photoSettings) || undefined } });
      } else if (hasPhotos) {
        await postStageScreen({ blessing: { action: 'show-album', mode: 'album', photos: b.photos, photoSettings: b.photoSettings || undefined, settings: b.settings || undefined, startedAt: Date.now() } });
      } else {
        showStageToast('请先在「主控制 → 大屏互动 → 大屏与祝福 / 祝福相册」设置祝福内容或照片');
        return;
      }
    }
    try { stageBC && stageBC.postMessage({ type: 'control-changed' }); } catch {}
  } finally { ctlBusy = false; }
}
async function onStageAlbumToggle() {
  if (ctlBusy) return; ctlBusy = true;
  try {
    await syncControlSwitches();
    const b = ctlScreen && ctlScreen.blessing;
    if (b && b.show && b.mode === 'album') await postStageScreen({ blessing: { action: 'hide' } });
    else if (b && b.photos && b.photos.length) await postStageScreen({ blessing: { action: 'show-album', mode: 'album', photos: b.photos, photoSettings: b.photoSettings || undefined, settings: b.settings || undefined, startedAt: Date.now() } });
    else showStageToast('请先在「主控制 → 大屏互动 → 祝福相册」添加照片，再回到大屏开启');
    try { stageBC && stageBC.postMessage({ type: 'control-changed' }); } catch {}
  } finally { ctlBusy = false; }
}
async function onStageInteractToggle(kind) {
  if (ctlBusy) return; ctlBusy = true;
  try {
    await syncControlSwitches();
    const cur = (ctlPricing && ctlPricing.enabled) || { gift: true, song: true };
    const next = { gift: !!cur.gift, song: !!cur.song };
    next[kind] = !next[kind];
    const r = await postStagePricing({ enabled: next });
    if (!r || !r.ok) {
      showStageToast('请先在「主控制 → 大屏互动 → 礼物点歌」完成现场互动配置');
      return;
    }
    if (kind === 'gift') loadMpQr();
    try { stageBC && stageBC.postMessage({ type: 'interact-toggle', enabled: next }); } catch {}
  } finally { ctlBusy = false; }
}
function onStageTickerToggle() {
  settings.ticker = settings.ticker || {};
  const next = !settings.ticker.enabled;
  settings.ticker.enabled = next;
  saveSettings();
  applyTicker();
  paintStageSwitches();
  // 同步回现场首页的样式状态（同源 localStorage + 广播），保证下次打开仍保持
  try {
    let raw = {};
    try { raw = JSON.parse(localStorage.getItem('yinshu.live.style.v1') || '{}') || {}; } catch {}
    raw.l3Enable = next;
    localStorage.setItem('yinshu.live.style.v1', JSON.stringify(raw));
  } catch {}
  try { stageBC && stageBC.postMessage({ type: 'ticker-toggle', enabled: next }); } catch {}
}

/* ---------- 键盘 ---------- */

document.addEventListener('keydown', e => {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA')) return;
  const k = e.key.toLowerCase();
  if (k === 'f') { e.preventDefault(); toggleFullscreen(); }
  else if (k === 'b') { e.preventDefault(); settings.blackout = !settings.blackout; applySettings(); saveSettings(); }
  else if (k === 'h') { e.preventDefault(); settings.hideLyrics = !settings.hideLyrics; applySettings(); saveSettings(); }
  else if (k === 's') { e.preventDefault(); toggleStylePanel(); }
  else if (k === 'm') { e.preventDefault(); document.body.classList.toggle('controls-locked'); markDirty(); }
  else if (k === 'l') { e.preventDefault(); openLyricQuick(); }
  else if (k === '+' || k === '=') { settings.fontSize = Math.min(12, settings.fontSize + 0.5); applySettings(); saveSettings(); syncPanel(); }
  else if (k === '-') { settings.fontSize = Math.max(2, settings.fontSize - 0.5); applySettings(); saveSettings(); syncPanel(); }
  else if (k.startsWith('arrow')) {
    e.preventDefault();
    const step = e.shiftKey ? 1 : 0.2;
    if (k === 'arrowleft') settings.offsetX = Math.max(-25, settings.offsetX - step);
    if (k === 'arrowright') settings.offsetX = Math.min(25, settings.offsetX + step);
    if (k === 'arrowup') settings.offsetY = Math.max(-25, settings.offsetY - step);
    if (k === 'arrowdown') settings.offsetY = Math.min(25, settings.offsetY + step);
    applySettings(); saveSettings(); syncPanel();
    if (typeof setPresetStatus === 'function') setPresetStatus(`歌词位置 ${Math.round(settings.offsetX)}% / ${Math.round(settings.offsetY)}%`);
  }
  else if (k === 'escape') {
    if (!$('stylePanel').hidden) toggleStylePanel(false);
    else if (document.fullscreenElement) document.exitFullscreen?.();
  }
});

/* ---------- 启动 ---------- */

applyStreamStageClasses();
applySettings();
updateLeanMode(true);
window.addEventListener('pagehide', () => {
  try { bc.postMessage({ type: 'lean-state', id: stageInstanceId, autoLean: false, reason: '' }); } catch (e) {}
});
ensureFontLoaded(settings.fontCjk);
buildPanelOptions();
syncPanel();
bindPanel();
bindQuickControls();
bindLogoDrag();
window.addEventListener('resize', () => { applyQr(); applyLogo(); });
if (new URLSearchParams(location.search).get('panel') === '1') {
  setTimeout(() => toggleStylePanel(true), 200);
}
loadFontOptions().then(syncPanel).catch(() => {});
['btnWarmToggle','btnBlessToggle','btnAlbumToggle','btnGiftToggle','btnSongToggle','btnTickerToggle','btnDjToggle','btnDynToggle'].forEach(id => {
  const el = $(id);
  if (!el) return;
  el.addEventListener('click', () => {
    if (id === 'btnWarmToggle') onStageWarmToggle();
    else if (id === 'btnBlessToggle') onStageBlessToggle();
    else if (id === 'btnAlbumToggle') onStageAlbumToggle();
    else if (id === 'btnGiftToggle') onStageInteractToggle('gift');
    else if (id === 'btnSongToggle') onStageInteractToggle('song');
    else if (id === 'btnTickerToggle') onStageTickerToggle();
    else if (id === 'btnDjToggle') onStageDjToggle();
    else if (id === 'btnDynToggle') toggleStageDynPanel();
  });
});
loadDjProfile();
syncControlSwitches();
/* 大屏映射到其他显示器时自动隐藏操作板；主屏显示操作板 */
(async function detectExternalDisplay() {
  if (stageEmbed) return;
  try {
    let decided = false;
    if (window.getScreenDetails) {
      try {
        const sd = await window.getScreenDetails();
        if (sd && sd.screens) {
          const match = sd.screens.find(sc => window.screenX >= sc.availLeft && window.screenX < sc.availLeft + sc.availWidth && window.screenY >= sc.availTop && window.screenY < sc.availTop + sc.availHeight) || sd.currentScreen;
          if (match) { document.body.classList.toggle('external-display', match.isPrimary === false); decided = true; }
        }
      } catch (e) {}
    }
    if (!decided && window.screen && window.screen.isExtended) {
      const left = Number(window.screen.availLeft) || 0;
      const ext = left !== 0 || window.screenX < 0 || (window.screenX > left + Number(window.screen.availWidth || 0) - 10);
      document.body.classList.toggle('external-display', !!ext);
    }
  } catch (e) {}
})();
ensureConverter(settings.variant).finally(() => {
  $('waiting').hidden = !!timeline;
  setStatus(false);
  markDirty();
});

if (document.fonts && document.fonts.load) {
  // Canvas 的 ctx.font 不会触发 @font-face 加载，必须显式加载后再画
  Promise.all([
    document.fonts.load('100px "Smiley Sans"', '夜色慢慢降临'),
    document.fonts.load('100px "Anton"', 'Screen Test 123')
  ]).catch(() => {}).then(() => {
    RenderCore.clearMeasureCache();
    markDirty();
  });
}
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => {
    RenderCore.clearMeasureCache();   // 字体加载前量过的宽度不能复用
    markDirty();
  });
}

window.addEventListener('resize', () => { markDirty(); applyTicker(); });

// 其他窗口改了同一份设置（比如从调试页）时即时同步
window.addEventListener('storage', e => {
  if (e.key === STAGE_MATERIAL_QUALITY_KEY) {
    for (const rec of bgMedia.values()) {
      if (rec && rec.kind === 'video' && rec.el) {
        try { rec.el.pause(); rec.el.removeAttribute('src'); rec.el.load(); } catch {}
      }
    }
    bgMedia.clear();
    lastBgRec = null;
    lastBgKey = '';
    warmupVideoUrl = '';
    warmupVideoReady = false;
    markDirty();
    return;
  }
  if (e.key === 'yinshu.live.style.v1') {
    streamMode = loadStreamFromStyleState();
    applyStreamStageClasses();
    resize();
    applyTicker(); applyQr(); applyLogo();
    markDirty();
    return;
  }
  if (e.key !== STORE_KEY) return;
  settings = loadSettings();
  applySettings();
  syncPanel();
  markDirty();
});

