(function () {
  'use strict';
  // 大屏输出页与制作台页不加载，保证 0 性能占用、0 界面干扰
  if (
    (document.body && document.body.classList && document.body.classList.contains('studio-fixed')) ||
    (document.body && document.body.dataset && (document.body.dataset.view === 'output' || document.body.dataset.output === 'true')) ||
    /(?:^|[?&])output=1(?:&|$)/.test(window.location.search || '')
  ) {
    return;
  }
  if (window.FanyuMedleyStudio304) return;

  var KIND_OPTIONS = [
    { id: 'clubBlend', label: '隐形混音' },
    { id: 'bassSwap', label: '低音交换' },
    { id: 'fade', label: '渐变' },
    { id: 'highToLow', label: '高频到低频' },
    { id: 'lowToHigh', label: '低频到高频' },
    { id: 'echoOut', label: '回声结束' }
  ];
  var KIND_LABEL = {
    auto: '自动',
    clubBlend: '隐形混音',
    bassSwap: '低音交换',
    fade: '渐变',
    highToLow: '高频到低频',
    lowToHigh: '低频到高频',
    echoOut: '回声结束',
    cut: '硬切',
    none: '无混音'
  };
  var CAMELOT_KEYS = [
    { code: '1A', label: '1A (Abm)' }, { code: '2A', label: '2A (Ebm)' }, { code: '3A', label: '3A (Bbm)' },
    { code: '4A', label: '4A (Fm)' },  { code: '5A', label: '5A (Cm)' },  { code: '6A', label: '6A (Gm)' },
    { code: '7A', label: '7A (Dm)' },  { code: '8A', label: '8A (Am)' },  { code: '9A', label: '9A (Em)' },
    { code: '10A', label: '10A (Bm)' },{ code: '11A', label: '11A (Gbm)'},{ code: '12A', label: '12A (Dbm)'},
    { code: '1B', label: '1B (B)' },   { code: '2B', label: '2B (Gb)' },  { code: '3B', label: '3B (Db)' },
    { code: '4B', label: '4B (Ab)' },  { code: '5B', label: '5B (Eb)' },  { code: '6B', label: '6B (Bb)' },
    { code: '7B', label: '7B (F)' },   { code: '8B', label: '8B (C)' },   { code: '9B', label: '9B (G)' },
    { code: '10B', label: '10B (D)' }, { code: '11B', label: '11B (A)' }, { code: '12B', label: '12B (E)' }
  ];

  var apiToken = '';
  var rootEl = null;
  var navBtn = null;
  var isOpen = false;
  var toastTimer = 0;
  var audioEl = null; // 兜底播放器（仅在某首歌尚未解码完成时使用）
  var playReqSeq = 0;
  var playRafId = 0;
  var dragSongIdx = -1;
  var waveDecodeCache = Object.create(null);

  // ===== WebAudio 零延迟实时连播混音引擎（0ms 出声、全程无缝连播、500fps 底鼓锁相、独立进/出滤波器防静音） =====
  var webAudio = {
    ctx: null,
    analyser: null,
    buffers: Object.create(null),   // path -> AudioBuffer
    loading: Object.create(null),   // path -> Promise
    phaseCache: Object.create(null),// seamKey -> shiftPlaySec
    seamPhaseMs: Object.create(null),
    trackPhaseOffsetsBuf: [],       // songIdx -> phase shift in buffer seconds (shared by playback & waveform draw!)
    visualRev: 0,
    activeNodes: [],
    startedAtCtx: 0,
    startedAtTimeline: 0,
    stopLimitTimeline: 0,
    playing: false,
    onEndedCb: null
  };

  function getAudioCtx() {
    if (!webAudio.ctx) {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) webAudio.ctx = new Ctx();
    }
    if (webAudio.ctx && webAudio.ctx.state === 'suspended') {
      try { webAudio.ctx.resume(); } catch (e) {}
    }
    return webAudio.ctx;
  }

  function dbToLin(db) { return Math.pow(10, (Number(db) || 0) / 20); }

  function songNeedsTempoRamp(psIndex) {
    if (!state.plan || !state.plan.transitions) return false;
    var prevTr = psIndex > 0 ? state.plan.transitions[psIndex - 1] : null;
    var nextTr = psIndex < state.plan.transitions.length ? state.plan.transitions[psIndex] : null;
    return !!(
      (prevTr && prevTr.tempoRamp && prevTr.tempoRamp.enabled) ||
      (nextTr && nextTr.tempoRamp && nextTr.tempoRamp.enabled)
    );
  }

  function getAudioSpecForPlannedSong(ps, psIndex) {
    if (!ps || !ps.path) return null;
    var preservePitch = !(state.options && state.options.preservePitch === false);
    var hasSeamRamp = typeof psIndex === 'number' ? songNeedsTempoRamp(psIndex) : false;
    var mr = (ps.midRamp && ps.midRamp.enabled) ? ps.midRamp : null;
    var bakedPitch = clamp(Math.round(Number(ps.pitchSemitones) || 0), -2, 2);

    // 1. 歌中空拍平滑变速（如第 3 首 128→150 BPM）：
    //    - 变速不变调(默认)：后台 1s 渲染保调 12 阶平滑变速 WAV，试听与导出 100% 一致；
    //    - 变速变调：直接用原速 WAV + WebAudio 原生线性 playbackRate 斜坡，0ms 实时黑胶推速！
    if (mr) {
      if (preservePitch || bakedPitch !== 0) {
        var mrSig = mr.startSrcSec.toFixed(2) + ',' + mr.endSrcSec.toFixed(2) + ',' + mr.inRatio.toFixed(4) + ',' + mr.outRatio.toFixed(4);
        var mrKey = ps.path + '|mr=' + mrSig + '|p=' + bakedPitch + '|pp=' + (preservePitch ? '1' : '0');
        return {
          path: ps.path,
          key: mrKey,
          bakedRatio: 1.0,
          bakedPitch: bakedPitch,
          preservePitch: preservePitch,
          keyLocked: true,
          midRampBaked: true,
          midRampParam: mrSig
        };
      }
      return {
        path: ps.path,
        key: ps.path,
        bakedRatio: 1.0,
        bakedPitch: 0,
        preservePitch: false,
        keyLocked: false,
        midRampBaked: false,
        midRampParam: ''
      };
    }

    // 2. 常规恒速 / 接缝渐变速歌曲：
    //    - 变速不变调(默认)：烘焙保调 WAV（bakedRatio = ps.tempoRatio）；
    //    - 变速变调：不拉时间（bakedRatio = 1.0），由 WebAudio 原生 playbackRate 自然同步变调！
    var bakedRatio = (hasSeamRamp || !preservePitch) ? 1.0 : clamp(Number(ps.tempoRatio) || 1.0, 0.5, 2.0);
    var keyLocked = Math.abs(bakedRatio - 1.0) >= 0.0005 || bakedPitch !== 0;
    var key = keyLocked ? (ps.path + '|r=' + bakedRatio.toFixed(4) + '|p=' + bakedPitch + '|pp=' + (preservePitch ? '1' : '0')) : ps.path;
    return {
      path: ps.path,
      key: key,
      bakedRatio: bakedRatio,
      bakedPitch: bakedPitch,
      preservePitch: preservePitch,
      keyLocked: keyLocked,
      midRampBaked: false,
      midRampParam: ''
    };
  }

  function getReadyAudioRec(ps, psIndex) {
    var spec = getAudioSpecForPlannedSong(ps, psIndex);
    if (!spec) return null;
    if (webAudio.buffers[spec.key]) {
      webAudio.buffers[spec.key].lastUsedAt = Date.now();
      return webAudio.buffers[spec.key];
    }
    // 兜底：保调 WAV 仍在 0.5s 渲染中时，先用已解码的原曲缓冲秒播，渲染完毕立刻自动热切换
    if (webAudio.buffers[ps.path]) {
      webAudio.buffers[ps.path].lastUsedAt = Date.now();
      return webAudio.buffers[ps.path];
    }
    return null;
  }

  var preloadQueue = [];
  var preloadActive = 0;
  var PRELOAD_MAX_CONCURRENCY = 2;
  var MAX_WEB_AUDIO_BUFFERS = 6;
  var lastPreloadFocusIdx = -1;

  function getFocusSongIndex(songs) {
    if (!Array.isArray(songs) || !songs.length) return 0;
    var focusIdx = 0;
    var curPos = Number(state.timeline && state.timeline.playheadSec) || 0;
    for (var s = 0; s < songs.length; s++) {
      if (curPos >= (songs[s].timelineStart || 0) - 0.5 && curPos <= (songs[s].timelineEnd || 0) + 0.5) {
        focusIdx = s;
        break;
      }
    }
    if (!webAudio.playing && state.selectedSongId) {
      var selIdx = findSongIndexById(state.selectedSongId);
      if (selIdx >= 0 && selIdx < songs.length) focusIdx = selIdx;
    }
    return focusIdx;
  }

  function pruneUnusedAudioBuffers() {
    var keep = Object.create(null);
    var songs = (state.plan && Array.isArray(state.plan.songs)) ? state.plan.songs : [];
    // 3.2.9 M2-P0-9：滑动窗口 LRU 缓存（仅保留当前播放/选中曲目附近最多 6 首 AudioBuffer），彻底防止 20~30 首歌 3~6GB OOM 闪退！
    if (songs.length) {
      var focusIdx = getFocusSongIndex(songs);
      var winStart = Math.max(0, focusIdx - 2);
      var winEnd = Math.min(songs.length - 1, focusIdx + 3);
      for (var i = winStart; i <= winEnd; i++) {
        var sp = getAudioSpecForPlannedSong(songs[i], i);
        if (sp) keep[sp.key] = true;
      }
    }
    var keys = Object.keys(webAudio.buffers);
    for (var j = 0; j < keys.length; j++) {
      if (!keep[keys[j]]) delete webAudio.buffers[keys[j]];
    }
    // 硬上限兜底：超过 MAX_WEB_AUDIO_BUFFERS 按最久未使用淘汰
    var remain = Object.keys(webAudio.buffers);
    if (remain.length > MAX_WEB_AUDIO_BUFFERS) {
      remain.sort(function (a, b) {
        return ((webAudio.buffers[a] && webAudio.buffers[a].lastUsedAt) || 0) - ((webAudio.buffers[b] && webAudio.buffers[b].lastUsedAt) || 0);
      });
      while (remain.length > MAX_WEB_AUDIO_BUFFERS) {
        var evict = remain.shift();
        if (evict) delete webAudio.buffers[evict];
      }
    }
  }

  function pumpPreloadQueue() {
    while (preloadActive < PRELOAD_MAX_CONCURRENCY && preloadQueue.length > 0) {
      var task = preloadQueue.shift();
      if (!task || !task.spec) continue;
      if (webAudio.buffers[task.spec.key]) { task.resolve(webAudio.buffers[task.spec.key]); continue; }
      preloadActive++;
      (function (t) {
        var spec = t.spec;
        var ctx = getAudioCtx();
        if (!ctx) { preloadActive--; t.resolve(null); pumpPreloadQueue(); return; }
        var url = '/api/live/medley/raw-audio?path=' + encodeURIComponent(spec.path);
        if (spec.midRampBaked && spec.midRampParam) {
          url += '&midRamp=' + encodeURIComponent(spec.midRampParam) + '&pitchSemitones=' + encodeURIComponent(String(spec.bakedPitch || 0)) + '&preservePitch=' + (spec.preservePitch === false ? '0' : '1');
        } else if (spec.keyLocked) {
          url += '&tempoRatio=' + encodeURIComponent(spec.bakedRatio.toFixed(5)) + '&pitchSemitones=' + encodeURIComponent(String(spec.bakedPitch || 0)) + '&preservePitch=' + (spec.preservePitch === false ? '0' : '1');
        }
        ensureToken(false).then(function (tok) {
          return fetch(url, { headers: { 'X-Fanyu-Token': tok || '' } });
        }).then(function (r) {
          if (!r.ok) throw new Error('raw-audio ' + r.status);
          return r.arrayBuffer();
        }).then(function (ab) {
          return new Promise(function (resolve, reject) {
            var settled = false;
            function done(ok, val) {
              if (settled) return;
              settled = true;
              if (ok) resolve(val);
              else reject(val);
            }
            try {
              var ret = ctx.decodeAudioData(
                ab,
                function (decoded) { done(true, decoded); },
                function (err) { done(false, err || new Error('decodeAudioData failed')); }
              );
              if (ret && typeof ret.then === 'function') {
                ret.then(
                  function (decoded) { done(true, decoded); },
                  function (err) { done(false, err || new Error('decodeAudioData failed')); }
                );
              }
            } catch (err) {
              done(false, err);
            }
          });
        }).then(function (buf) {
          var rec = { buffer: buf, bakedRatio: spec.bakedRatio, bakedPitch: spec.bakedPitch, keyLocked: spec.keyLocked, midRampBaked: !!spec.midRampBaked, lastUsedAt: Date.now() };
          webAudio.buffers[spec.key] = rec;
          delete webAudio.loading[spec.key];
          webAudio.phaseCache = Object.create(null);
          pruneUnusedAudioBuffers();
          syncWebAudioPhaseOffsetsForDraw();
          updateEngineBadge();
          scheduleDrawPlaylistCanvas();
          t.resolve(rec);
        }).catch(function () {
          delete webAudio.loading[spec.key];
          t.resolve(null);
        }).finally(function () {
          preloadActive = Math.max(0, preloadActive - 1);
          pumpPreloadQueue();
        });
      })(task);
    }
  }

  function preloadSongAudioSpec(spec) {
    if (!spec || !spec.path) return Promise.resolve(null);
    if (webAudio.buffers[spec.key]) return Promise.resolve(webAudio.buffers[spec.key]);
    if (webAudio.loading[spec.key]) return webAudio.loading[spec.key];
    var ctx = getAudioCtx();
    if (!ctx) return Promise.resolve(null);
    var p = new Promise(function (resolve) {
      preloadQueue.push({ spec: spec, resolve: resolve });
      pumpPreloadQueue();
    });
    webAudio.loading[spec.key] = p;
    return p;
  }

  function preloadAllSongsInBackground() {
    pruneUnusedAudioBuffers();
    if (state.plan && state.plan.songs && state.plan.songs.length) {
      var songs = state.plan.songs;
      var focusIdx = getFocusSongIndex(songs);
      lastPreloadFocusIdx = focusIdx;
      var startIdx = Math.max(0, focusIdx - 1);
      var endIdx = Math.min(songs.length - 1, focusIdx + 3);
      for (var i = startIdx; i <= endIdx; i++) {
        var spec = getAudioSpecForPlannedSong(songs[i], i);
        if (spec) preloadSongAudioSpec(spec);
      }
      return;
    }
    var rawLimit = Math.min(state.songs.length, 4);
    for (var j = 0; j < rawLimit; j++) {
      if (state.songs[j] && state.songs[j].path) {
        preloadSongAudioSpec({ path: state.songs[j].path, key: state.songs[j].path, bakedRatio: 1.0, bakedPitch: 0, keyLocked: false });
      }
    }
  }

  function stopWebAudio() {
    webAudio.playing = false;
    webAudio.onEndedCb = null;
    webAudio.analyser = null;
    var list = webAudio.activeNodes;
    webAudio.activeNodes = [];
    for (var i = 0; i < list.length; i++) {
      try { if (list[i].stop) list[i].stop(0); } catch (e) {}
      try { if (list[i].disconnect) list[i].disconnect(); } catch (e) {}
    }
  }

  function getLiveAudioLevelDb() {
    if (!webAudio.analyser || !webAudio.playing) return -120;
    var buf = new Float32Array(webAudio.analyser.fftSize);
    webAudio.analyser.getFloatTimeDomainData(buf);
    var sum = 0;
    for (var i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    var rms = Math.sqrt(sum / Math.max(1, buf.length));
    return Number((20 * Math.log10(rms + 1e-6)).toFixed(1));
  }

  // WebAudio 归一化单拍（256 格/拍，<2ms 精度）双频（110Hz 低音底鼓 + 500Hz 鼓锤瞬态）轮廓提取：
  // Stage 1: 全周期 ±234ms 110Hz 低音底鼓互相关（彻底拉正 ±150~227ms 大相位差，免疫半拍镲片！）
  // Stage 2: 在低音共识点 ±55ms 精窗内用零群延迟 500Hz 鼓锤瞬态钉死 0.0ms（消除 19ms 低音尾双响！）
  function buildWebAudioNormalizedBeatFold(audioBuf, startBufSec, durBufSec, playRate, bpm) {
    var M = 256;
    var sr = audioBuf.sampleRate || 44100;
    var ch0 = audioBuf.getChannelData(0);
    var ch1 = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : ch0;
    var totalSamples = ch0.length;
    var playDurSec = durBufSec / Math.max(0.25, playRate);
    var bins = Math.floor(playDurSec * 500);
    var beatSec = 60 / clamp(Number(bpm) || 128, 65, 195);
    var beatBins = beatSec * 500;
    var fold = new Float32Array(M);
    var foldLp = new Float32Array(M);
    if (bins < 20 || totalSamples < 2048) return { fold: fold, foldLp: foldLp, M: M, sharpness: 0 };

    var subSteps = 16;
    var effSr = 500 * subSteps;
    var aLp = (2 * Math.PI * 110) / (2 * Math.PI * 110 + effSr);
    var aHp = 1 / (1 + (2 * Math.PI * 500) / effSr);
    var lp = 0, px = 0, py = 0;
    var rmsLp = new Float32Array(bins);
    var rmsHp = new Float32Array(bins);
    var dtPlay = 1 / effSr;

    for (var b = 0; b < bins; b++) {
      var sL = 0, sH = 0;
      var tBase = b * 0.002;
      for (var k = 0; k < subSteps; k++) {
        var bufSec = startBufSec + (tBase + k * dtPlay) * playRate;
        var idx = Math.floor(bufSec * sr);
        var mono = (idx >= 0 && idx < totalSamples) ? 0.5 * (ch0[idx] + ch1[idx]) : 0;
        lp += aLp * (mono - lp);
        var h = aHp * (py + mono - px);
        px = mono;
        py = h;
        sL += lp * lp;
        sH += h * h;
      }
      rmsLp[b] = Math.sqrt(sL / subSteps);
      rmsHp[b] = Math.sqrt(sH / subSteps);
    }

    var rawLp = new Float32Array(M);
    var rawHp = new Float32Array(M);
    var cnt = new Float32Array(M);
    for (var bi = 2; bi < bins; bi++) {
      var phase = (((bi % beatBins) + beatBins) % beatBins) / beatBins;
      var fIdx = Math.min(M - 1, Math.floor(phase * M));
      var oL = rmsLp[bi] - rmsLp[bi - 2];
      var oH = rmsHp[bi] - rmsHp[bi - 2];
      if (oL > 0) rawLp[fIdx] += oL;
      if (oH > 0) rawHp[fIdx] += oH;
      cnt[fIdx] += 1;
    }

    for (var i = 0; i < M; i++) {
      var c = Math.max(1, cnt[i]);
      rawLp[i] /= c;
      rawHp[i] /= c;
    }
    var maxV = 0, sumV = 0;
    for (var j = 0; j < M; j++) {
      foldLp[j] = 0.15 * rawLp[(j - 1 + M) % M] + 0.7 * rawLp[j] + 0.15 * rawLp[(j + 1) % M];
      var v = 0.15 * rawHp[(j - 1 + M) % M] + 0.7 * rawHp[j] + 0.15 * rawHp[(j + 1) % M];
      fold[j] = v;
      if (v > maxV) maxV = v;
      sumV += v;
    }
    var sharpness = sumV > 1e-9 ? maxV / (sumV / M) : 0;
    return { fold: fold, foldLp: foldLp, M: M, sharpness: sharpness };
  }

  // 为整张串烧计算每首歌的实时双频底鼓锁相偏移（单位：缓冲秒，兼容保调 WAV 与原速渐变速，前后连播 0 漂移）
  function computeWebAudioTrackPhaseOffsets(songs, transitions) {
    var offsetsBuf = new Array(songs.length);
    for (var z = 0; z < songs.length; z++) offsetsBuf[z] = 0;
    webAudio.seamPhaseMs = Object.create(null);
    if (!state.options || state.options.autoSync === false) return offsetsBuf;

    for (var i = 0; i < transitions.length; i++) {
      var tr = transitions[i];
      var left = songs[i], right = songs[i + 1];
      if (!tr || !left || !right) continue;
      if (tr.beatMismatch || tr.resolvedKind === 'echoOut' || tr.resolvedKind === 'none') continue;
      var mixSec = Number(tr.mixDurationSec) || 0;
      if (mixSec < 1.2) continue;
      var leftRec = getReadyAudioRec(left, i);
      var rightRec = getReadyAudioRec(right, i + 1);
      if (!leftRec || !rightRec) continue;

      var useRamp = !!(tr.tempoRamp && tr.tempoRamp.enabled);
      var leftOutRatio = left.outTempoRatio || left.tempoRatio || 1.0;
      var rightInRatio = right.inTempoRatio || right.tempoRatio || 1.0;
      var leftOutBpm = left.outBpm || left.playBpm || 128;
      var rightInBpm = right.inBpm || right.playBpm || 128;
      var leftMrBaked = !!(leftRec.midRampBaked && left.midRamp && left.midRamp.enabled);
      var rightMrBaked = !!(rightRec.midRampBaked && right.midRamp && right.midRamp.enabled);

      var leftRate = leftMrBaked ? 1.0 : (useRamp ? 1.0 : (leftOutRatio / (leftRec.bakedRatio || 1.0)));
      var rightRate = rightMrBaked ? 1.0 : (useRamp ? 1.0 : (rightInRatio / (rightRec.bakedRatio || 1.0)));
      var leftFoldBpm = useRamp ? (left.origBpm || leftOutBpm) : leftOutBpm;
      var rightFoldBpm = useRamp ? (right.origBpm || rightInBpm) : rightInBpm;
      var leftSrcSpan = useRamp ? (tr.leftMixSrcSec || mixSec * leftOutRatio) : (mixSec * leftOutRatio);
      var rightSrcSpan = useRamp ? (tr.rightMixSrcSec || mixSec * rightInRatio) : (mixSec * rightInRatio);

      var leftBufShift = offsetsBuf[i] || 0;
      var leftStartBuf = leftMrBaked
        ? Math.max(0, (left.trimStart / left.midRamp.inRatio) + (tr.timelineStart - left.timelineStart) + leftBufShift)
        : Math.max(0, (left.trimEnd - leftSrcSpan) / (leftRec.bakedRatio || 1.0) + leftBufShift);
      var leftDurBuf = leftMrBaked ? mixSec : (leftSrcSpan / (leftRec.bakedRatio || 1.0));
      var rightStartBuf = rightMrBaked
        ? Math.max(0, right.trimStart / right.midRamp.inRatio)
        : Math.max(0, right.trimStart / (rightRec.bakedRatio || 1.0));
      var rightDurBuf = rightMrBaked ? mixSec : (rightSrcSpan / (rightRec.bakedRatio || 1.0));

      var cacheKey = [
        'v3',
        left.path, leftRec.bakedRatio.toFixed(4), leftRec.bakedPitch, leftMrBaked ? 'm' : 'n',
        right.path, rightRec.bakedRatio.toFixed(4), rightRec.bakedPitch, rightMrBaked ? 'm' : 'n',
        leftStartBuf.toFixed(4), rightStartBuf.toFixed(4),
        leftDurBuf.toFixed(3), rightDurBuf.toFixed(3),
        Number(leftFoldBpm).toFixed(2), Number(rightFoldBpm).toFixed(2),
        tr.manualBeatNudge ? '1' : '0'
      ].join('|');

      var shiftRightBufSec = webAudio.phaseCache[cacheKey];
      if (shiftRightBufSec === undefined) {
        var pL = buildWebAudioNormalizedBeatFold(leftRec.buffer, leftStartBuf, leftDurBuf, leftRate, leftFoldBpm);
        var pR = buildWebAudioNormalizedBeatFold(rightRec.buffer, rightStartBuf, rightDurBuf, rightRate, rightFoldBpm);
        var rightBeatPlaySec = 60 / clamp(Number(rightFoldBpm) || 128, 65, 195);
        var oneBeatBuf = rightBeatPlaySec * rightRate;
        shiftRightBufSec = 0;

        if (pL.sharpness >= 1.6 && pR.sharpness >= 1.6) {
          var M = pL.M, halfM = Math.floor(M / 2);
          var corrArr = function (a, b, lag) {
            var dot = 0, sA = 0, sB = 0;
            for (var k = 0; k < M; k++) {
              var j = (k + lag + M * 4) % M;
              dot += a[k] * b[j];
              sA += a[k] * a[k];
              sB += b[j] * b[j];
            }
            var den = Math.sqrt(sA * sB);
            return den > 1e-12 ? dot / den : 0;
          };

          // Stage 1: 全周期 ±234ms 110Hz 低音底鼓互相关（解决 ±125~227ms 偏移 + 抗反拍镲片！）
          var lpLag = 0, lpBest = -1;
          for (var l1 = -halfM; l1 <= halfM; l1++) {
            var c1 = corrArr(pL.foldLp, pR.foldLp, l1);
            if (c1 > lpBest) { lpBest = c1; lpLag = l1; }
          }

          // Stage 2: 在 lpLag ±55ms 精窗内用 500Hz 鼓锤瞬态钉死 0.0ms！
          var refineR = Math.max(8, Math.round((0.055 / rightBeatPlaySec) * M));
          var zeroC = corrArr(pL.fold, pR.fold, 0);
          var bestLag = lpLag, bestC = -1;
          for (var d = -refineR; d <= refineR; d++) {
            var lag = lpLag + d;
            if (lag > halfM) lag -= M;
            if (lag < -halfM) lag += M;
            var c2 = corrArr(pL.fold, pR.fold, lag);
            if (c2 > bestC) { bestC = c2; bestLag = lag; }
          }

          var deltaBeat = bestLag / M;
          var candPlayMs = deltaBeat * rightBeatPlaySec * 1000;
          var gainR = zeroC > 1e-6 ? bestC / zeroC : (bestC > 0.25 ? 2.0 : 1.0);
          if (bestC >= 0.35 && Math.abs(candPlayMs) >= 1.5 && (gainR >= 1.05 || bestC - zeroC >= 0.04)) {
            shiftRightBufSec = (deltaBeat * rightBeatPlaySec) * rightRate;
          }
        }

        // 防文件开头 0 秒截断：若负偏移导致 rightStartBuf + shiftRightBufSec < 0，先按单拍 +1 拍绕回（同相零误差、绝不丢偏移！）
        if (rightStartBuf + shiftRightBufSec < 0 && rightStartBuf + shiftRightBufSec + oneBeatBuf < rightRec.buffer.duration - 1) {
          shiftRightBufSec += oneBeatBuf;
        }

        // 二级防反拍护盾：检测两首歌 1200Hz 以上军鼓/拍手奇偶拍是否反相（若用户主动点 ±1 拍微调则尊重手动选择，不抢回）
        if (!tr.manualBeatNudge) (function () {
          function webClapParity(audioBuf, sBufSec, dBufSec, pRate, bpmVal) {
            var sr = audioBuf.sampleRate || 44100;
            var ch0 = audioBuf.getChannelData(0);
            var ch1 = audioBuf.numberOfChannels > 1 ? audioBuf.getChannelData(1) : ch0;
            var beatPlaySec = 60 / clamp(Number(bpmVal) || 128, 65, 195);
            var playDur = dBufSec / Math.max(0.25, pRate);
            var nBeats = Math.min(32, Math.floor(playDur / beatPlaySec));
            if (nBeats < 6) return 0;
            var subSr = 8000;
            var aHp = 1 / (1 + 2 * Math.PI * 1200 / subSr);
            var px = 0, py = 0, evenE = 0, oddE = 0, evenC = 0, oddC = 0;
            var winSteps = Math.floor(0.15 * subSr);
            var dt = 1 / subSr;
            for (var b = 0; b < nBeats; b++) {
              var bStart = sBufSec + (b * beatPlaySec) * pRate;
              var s = 0;
              for (var k = 0; k < winSteps; k++) {
                var idx = Math.floor((bStart + k * dt * pRate) * sr);
                var m = (idx >= 0 && idx < ch0.length) ? 0.5 * (ch0[idx] + ch1[idx]) : 0;
                var h = aHp * (py + m - px); px = m; py = h;
                s += h * h;
              }
              var r = Math.sqrt(s / Math.max(1, winSteps));
              if (b % 2 === 0) { evenE += r; evenC++; } else { oddE += r; oddC++; }
            }
            var eA = evenE / Math.max(1, evenC), oA = oddE / Math.max(1, oddC);
            if (oA > eA * 1.35) return 1;
            if (eA > oA * 1.35) return -1;
            return 0;
          }
          var pSL = webClapParity(leftRec.buffer, leftStartBuf, leftDurBuf, leftRate, leftFoldBpm);
          var pSR = webClapParity(rightRec.buffer, Math.max(0, rightStartBuf + shiftRightBufSec), rightDurBuf, rightRate, rightFoldBpm);
          if (pSL !== 0 && pSR !== 0 && pSL !== pSR) {
            if (rightStartBuf + shiftRightBufSec + oneBeatBuf < rightRec.buffer.duration - 1) {
              shiftRightBufSec += oneBeatBuf;
            } else if (rightStartBuf + shiftRightBufSec - oneBeatBuf >= 0) {
              shiftRightBufSec -= oneBeatBuf;
            }
          }
        })();

        webAudio.phaseCache[cacheKey] = shiftRightBufSec;
      }

      webAudio.seamPhaseMs[i] = Math.round((shiftRightBufSec / Math.max(0.25, rightRate)) * 1000);
      offsetsBuf[i + 1] = shiftRightBufSec;
    }
    webAudio.trackPhaseOffsetsBuf = offsetsBuf.slice();
    return offsetsBuf;
  }

  function syncWebAudioPhaseOffsetsForDraw() {
    if (!state.plan || !state.plan.songs || !state.plan.songs.length) {
      webAudio.trackPhaseOffsetsBuf = [];
      webAudio.visualRev++;
      return;
    }
    computeWebAudioTrackPhaseOffsets(state.plan.songs, state.plan.transitions || []);
    webAudio.visualRev++;
  }

  // 单一真相：时间轴任意秒 tlT -> 第 i 首歌的源曲秒 srcSec（完美支持歌中空拍平滑变速 midRamp + 接缝渐变速！）
  function computeTrackSrcSecAtTimeline(ps, i, tlT, transitions) {
    var inRatio = ps.inTempoRatio || ps.tempoRatio || 1.0;
    var playBarInSec = (ps.barSec || 2.0) / inRatio;
    var loopInSec = (ps.effectiveLoopIntroBars || 0) * playBarInSec;

    if (ps.midRamp && ps.midRamp.enabled) {
      var mr = ps.midRamp;
      var rel = tlT - ps.timelineStart - loopInSec;
      if (loopInSec > 0.1 && rel < 0) rel = ((rel % loopInSec) + loopInSec) % loopInSec;
      else if (rel < 0) rel = 0;
      if (rel <= mr.seg1PlaySec) {
        return ps.trimStart + rel * mr.inRatio;
      }
      if (rel <= mr.seg1PlaySec + mr.rampPlaySec) {
        var dt = rel - mr.seg1PlaySec;
        var p = dt / Math.max(0.01, mr.rampPlaySec);
        return mr.startSrcSec + (mr.inRatio * dt + 0.5 * (mr.outRatio - mr.inRatio) * dt * p);
      }
      return mr.endSrcSec + (rel - mr.seg1PlaySec - mr.rampPlaySec) * mr.outRatio;
    }

    var prevTr = i > 0 && transitions ? transitions[i - 1] : null;
    var nextTr = transitions && i < transitions.length ? transitions[i] : null;
    var inRamp = !!(prevTr && prevTr.tempoRamp && prevTr.tempoRamp.enabled && prevTr.mixDurationSec > 0.05);
    var outRamp = !!(nextTr && nextTr.tempoRamp && nextTr.tempoRamp.enabled && nextTr.mixDurationSec > 0.05);
    var srcAtT = ps.trimStart;
    if (inRamp && tlT >= prevTr.timelineStart) {
      var r0 = clamp(prevTr.tempoRamp.startBpm / Math.max(40, ps.inBpm || ps.playBpm), 0.5, 2.0);
      if (tlT < prevTr.timelineEnd) {
        var dtIn = tlT - prevTr.timelineStart;
        var pIn = dtIn / prevTr.mixDurationSec;
        srcAtT = ps.trimStart + (r0 * dtIn + 0.5 * (1.0 - r0) * dtIn * pIn) * inRatio;
      } else {
        var soloAfter = tlT - prevTr.timelineEnd;
        srcAtT = ps.trimStart + (prevTr.rightMixSrcSec || 0) + soloAfter * inRatio;
      }
    } else {
      var relPlay = tlT - ps.timelineStart - loopInSec;
      if (loopInSec > 0.1 && relPlay < 0) relPlay = ((relPlay % loopInSec) + loopInSec) % loopInSec;
      else if (relPlay < 0) relPlay = 0;
      srcAtT = ps.trimStart + relPlay * inRatio;
    }
    if (outRamp && tlT > nextTr.timelineStart && tlT < nextTr.timelineEnd) {
      var outRatio = ps.outTempoRatio || ps.tempoRatio || 1.0;
      var r1Out = clamp(nextTr.tempoRamp.endBpm / Math.max(40, ps.outBpm || ps.playBpm), 0.5, 2.0);
      var dtOut = tlT - nextTr.timelineStart;
      var pOut = dtOut / nextTr.mixDurationSec;
      var baseBeforeOut = Math.max(ps.trimStart, ps.trimEnd - (nextTr.leftMixSrcSec || 0));
      srcAtT = baseBeforeOut + (dtOut + 0.5 * (r1Out - 1.0) * dtOut * pOut) * outRatio;
    }
    return srcAtT;
  }

  // 统一缓冲秒映射：兼容保调 midRamp 已烘焙 WAV 与未烘焙原速 WAV（画布采样与实时播放 100% 同源！）
  function computeTrackBufSecAtTimeline(ps, i, tlT, transitions, rec) {
    if (rec && rec.midRampBaked && ps.midRamp && ps.midRamp.enabled) {
      var loopInSec = (ps.effectiveLoopIntroBars || 0) * ((ps.barSec || 2.0) / (ps.inTempoRatio || ps.tempoRatio || 1.0));
      var rel = tlT - ps.timelineStart - loopInSec;
      if (loopInSec > 0.1 && rel < 0) rel = ((rel % loopInSec) + loopInSec) % loopInSec;
      else if (rel < 0) rel = 0;
      return (ps.trimStart / ps.midRamp.inRatio) + rel;
    }
    var bakedRatio = (rec && rec.bakedRatio) ? rec.bakedRatio : 1.0;
    return computeTrackSrcSecAtTimeline(ps, i, tlT, transitions) / bakedRatio;
  }

  // DJ助手 V5 金耳朵隐形混音三段实时增益计算（1:1 同源 DSP 曲线，供 WebAudio 三段 LR4 实时试听！）
  function evalClubBlendBands(side, p, beats, swapOpt) {
    var totalB = Math.max(8, Number(beats) || 64);
    var midFrac = 0.50;
    var swapFrac = clamp(Number(swapOpt) || Math.max(0.55, (totalB - 4) / totalB), 0.55, 0.96);
    var swapW = Math.min(0.014, 0.5 / totalB);
    var rampFrac = Math.max(1e-4, swapFrac - midFrac);
    var tailFrac = Math.max(1e-4, 1.0 - swapFrac);
    var swapU = clamp((p - (swapFrac - swapW * 0.5)) / swapW, 0, 1);
    var uRamp = clamp((p - midFrac) / rampFrac, 0, 1);
    var uTail = clamp((p - swapFrac) / tailFrac, 0, 1);
    if (side === 'out') {
      return {
        low: Math.max(0.0001, Math.cos(0.5 * Math.PI * swapU)),
        mid: Math.max(0.0001, p < midFrac ? 1.0 : (p < swapFrac ? (1.0 - 0.78 * Math.pow(uRamp, 1.35)) : (0.22 * (1.0 - uTail)))),
        high: Math.max(0.0001, p < midFrac ? 1.0 : (p < swapFrac ? (1.0 - 0.65 * Math.pow(uRamp, 1.30)) : (0.35 * (1.0 - uTail))))
      };
    }
    return {
      low: Math.max(0.0001, Math.sin(0.5 * Math.PI * swapU)),
      mid: Math.max(0.0001, p < midFrac ? (0.10 * clamp(p / midFrac, 0, 1)) : (p < swapFrac ? (0.10 + 0.90 * Math.pow(uRamp, 1.25)) : 1.0)),
      high: Math.max(0.0001, p < midFrac ? (0.22 * clamp(p / midFrac, 0, 1)) : (p < swapFrac ? (0.22 + 0.78 * Math.pow(uRamp, 1.20)) : 1.0))
    };
  }

  function sampleCurveVal(pts, p, fallback) {
    if (!Array.isArray(pts) || !pts.length) return fallback;
    if (p <= pts[0][0]) return clamp(pts[0][1], 0, 1);
    var last = pts[pts.length - 1];
    if (p >= last[0]) return clamp(last[1], 0, 1);
    for (var i = 0; i < pts.length - 1; i++) {
      var a = pts[i], b = pts[i + 1];
      if (p >= a[0] && p <= b[0]) {
        return clamp(a[1] + (b[1] - a[1]) * ((p - a[0]) / Math.max(1e-5, b[0] - a[0])), 0, 1);
      }
    }
    return fallback;
  }

  function sampleVolEnvDb(volPts, srcSec) {
    if (!Array.isArray(volPts) || !volPts.length) return 0;
    if (srcSec <= volPts[0].t) return volPts[0].db;
    var last = volPts[volPts.length - 1];
    if (srcSec >= last.t) return last.db;
    for (var i = 0; i < volPts.length - 1; i++) {
      var a = volPts[i], b = volPts[i + 1];
      if (srcSec >= a.t && srcSec <= b.t) {
        return a.db + (b.db - a.db) * ((srcSec - a.t) / Math.max(1e-5, b.t - a.t));
      }
    }
    return 0;
  }

  // 启动 WebAudio 实时连续混音播放（startSec 到 endSec，null 表示一路连播到整张串烧结束！）
  function startWebAudioMix(startSec, endSec, onDone) {
    if (!state.plan || !state.plan.songs || !state.plan.songs.length) return false;
    var ctx = getAudioCtx();
    if (!ctx) return false;

    var songs = state.plan.songs;
    var transitions = state.plan.transitions || [];
    var totalDur = Number(state.plan.totalDuration) || 0;
    var fromT = clamp(Number(startSec) || 0, 0, Math.max(0, totalDur - 0.1));
    var toT = endSec != null ? clamp(Number(endSec), fromT + 0.2, totalDur) : totalDur;

    // 检查从当前播放头覆盖的首个活跃曲目是否已解码完成
    var hasActive = false;
    for (var chk = 0; chk < songs.length; chk++) {
      var sChk = songs[chk];
      if (sChk.timelineEnd > fromT && sChk.timelineStart < Math.min(toT, fromT + 20)) {
        hasActive = true;
        if (!getReadyAudioRec(sChk, chk)) return false; // 尚未解码，暂走兜底流并在后台继续预解
      }
    }
    if (!hasActive) return false;

    stopWebAudio();
    if (audioEl) { try { audioEl.pause(); } catch (e) {} }

    // 1. 先完成所有接缝底鼓锁相（必须在采样 ctx.currentTime 之前完成，严禁锁相耗时把 now 拖成过去时间导致 A/B 轨错位跑马！）
    var trackPhaseOffsetsBuf = computeWebAudioTrackPhaseOffsets(songs, transitions);
    webAudio.visualRev++;

    var masterComp = ctx.createDynamicsCompressor();
    masterComp.threshold.value = -1.5;
    masterComp.ratio.value = 6;
    masterComp.attack.value = 0.003;
    masterComp.release.value = 0.08;
    var analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    masterComp.connect(analyser);
    analyser.connect(ctx.destination);
    webAudio.analyser = analyser;
    webAudio.activeNodes.push(masterComp, analyser);

    // 2. 第一阶段（纯建图、不读表、不发声）：先把所有轨的音频节点与连接全部搭好
    var preparedTracks = [];
    for (var i = 0; i < songs.length; i++) {
      var ps = songs[i];
      if (ps.timelineEnd <= fromT || ps.timelineStart >= toT) continue;
      var rec = getReadyAudioRec(ps, i);
      if (!rec || !rec.buffer) continue;
      var buf = rec.buffer;
      var bakedRatio = rec.bakedRatio || 1.0;

      var segStartT = Math.max(fromT, ps.timelineStart);
      var segEndT = Math.min(toT, ps.timelineEnd);
      var playDur = segEndT - segStartT;
      if (playDur <= 0.02) continue;

      var prevTr = i > 0 ? transitions[i - 1] : null;
      var nextTr = i < transitions.length ? transitions[i] : null;
      var inRamp = !!(prevTr && prevTr.tempoRamp && prevTr.tempoRamp.enabled && prevTr.mixDurationSec > 0.05);
      var outRamp = !!(nextTr && nextTr.tempoRamp && nextTr.tempoRamp.enabled && nextTr.mixDurationSec > 0.05);

      var mr = (ps.midRamp && ps.midRamp.enabled) ? ps.midRamp : null;
      var isMrBaked = !!(mr && rec.midRampBaked);
      var baseRate = isMrBaked ? 1.0 : clamp((ps.tempoRatio || 1.0) / bakedRatio, 0.5, 2.0);

      // 与画布真波形 100% 同源的精确缓冲起始秒（完美兼容保调 midRamp WAV + 变速变调原速斜坡 + 锁相偏移！）
      var phaseShiftBuf = trackPhaseOffsetsBuf[i] || 0;
      var offsetBuf = clamp(computeTrackBufSecAtTimeline(ps, i, segStartT, transitions, rec) + phaseShiftBuf, 0, Math.max(0, buf.duration - 0.05));
      var maxBufDur = Math.max(0.05, buf.duration - offsetBuf);

      var srcNode = ctx.createBufferSource();
      srcNode.buffer = buf;

      // 彻底拆分入歌与出歌两级独立滤波链：严禁共用单个 BiquadFilterNode 导致第 2 首被 19kHz 高通彻底静音！
      var lowShelf = ctx.createBiquadFilter();
      lowShelf.type = 'lowshelf';
      lowShelf.frequency.value = 210;
      lowShelf.gain.value = 0;

      var inFilter = null;
      var inPassFreq = 20000;
      if (prevTr && prevTr.mixDurationSec > 0.05 && prevTr.timelineEnd > segStartT) {
        if (prevTr.resolvedKind === 'highToLow') {
          inFilter = ctx.createBiquadFilter();
          inFilter.type = 'lowpass';
          inFilter.Q.value = -3.0103;
          inPassFreq = 20000;
        } else if (prevTr.resolvedKind === 'lowToHigh') {
          inFilter = ctx.createBiquadFilter();
          inFilter.type = 'highpass';
          inFilter.Q.value = -3.0103;
          inPassFreq = 20;
        }
      }

      var outFilter = null;
      var outPassFreq = 20;
      if (nextTr && nextTr.mixDurationSec > 0.05 && nextTr.timelineStart < segEndT) {
        if (nextTr.resolvedKind === 'highToLow') {
          outFilter = ctx.createBiquadFilter();
          outFilter.type = 'highpass';
          outFilter.Q.value = -3.0103;
          outPassFreq = 20;
        } else if (nextTr.resolvedKind === 'lowToHigh') {
          outFilter = ctx.createBiquadFilter();
          outFilter.type = 'lowpass';
          outFilter.Q.value = -3.0103;
          outPassFreq = 20000;
        }
      }

      var gainNode = ctx.createGain();
      var baseGain = dbToLin(ps.totalGainDb || 0);

      // 若出歌是 echoOut，挂一条节拍同步立体声反馈回声支路
      var echoSend = null;
      if (nextTr && nextTr.resolvedKind === 'echoOut' && nextTr.timelineStart < segEndT) {
        var delayNode = ctx.createDelay(2.0);
        delayNode.delayTime.value = clamp((60 / Math.max(60, ps.playBpm || 128)) * 0.5, 0.15, 0.8);
        var fbGain = ctx.createGain();
        fbGain.gain.value = 0.52;
        var echoHp = ctx.createBiquadFilter();
        echoHp.type = 'highpass';
        echoHp.frequency.value = 420;
        echoSend = ctx.createGain();
        gainNode.connect(echoSend);
        echoSend.connect(delayNode);
        delayNode.connect(echoHp);
        echoHp.connect(fbGain);
        fbGain.connect(delayNode);
        echoHp.connect(masterComp);
        webAudio.activeNodes.push(delayNode, fbGain, echoHp, echoSend);
      }

      // 检查本曲入歌或出歌是否启用 DJ助手 V5「隐形混音」(clubBlend) 三段 LR4 隔离分频！
      var useThreeBand = !!(
        (prevTr && prevTr.resolvedKind === 'clubBlend' && prevTr.mixDurationSec > 0.05 && prevTr.timelineEnd > segStartT) ||
        (nextTr && nextTr.resolvedKind === 'clubBlend' && nextTr.mixDurationSec > 0.05 && nextTr.timelineStart < segEndT)
      );
      var tbLowGain = null, tbMidGain = null, tbHighGain = null;
      var tbEntry = null, tbSum = null;
      if (useThreeBand) {
        // 300Hz / 2800Hz 级联 4 阶 Linkwitz-Riley 三段分频（WebAudio lowpass/highpass Q 单位为 dB，-3.0103dB = 精确 Butterworth，两级级联直通相加 0.00dB 零凸起！）
        tbEntry = ctx.createGain();
        tbSum = ctx.createGain();
        var lrQ = -3.0103;
        var lp300a = ctx.createBiquadFilter(); lp300a.type = 'lowpass'; lp300a.frequency.value = 300; lp300a.Q.value = lrQ;
        var lp300b = ctx.createBiquadFilter(); lp300b.type = 'lowpass'; lp300b.frequency.value = 300; lp300b.Q.value = lrQ;
        var hp300a = ctx.createBiquadFilter(); hp300a.type = 'highpass'; hp300a.frequency.value = 300; hp300a.Q.value = lrQ;
        var hp300b = ctx.createBiquadFilter(); hp300b.type = 'highpass'; hp300b.frequency.value = 300; hp300b.Q.value = lrQ;
        var lp2800a = ctx.createBiquadFilter(); lp2800a.type = 'lowpass'; lp2800a.frequency.value = 2800; lp2800a.Q.value = lrQ;
        var lp2800b = ctx.createBiquadFilter(); lp2800b.type = 'lowpass'; lp2800b.frequency.value = 2800; lp2800b.Q.value = lrQ;
        var hp2800a = ctx.createBiquadFilter(); hp2800a.type = 'highpass'; hp2800a.frequency.value = 2800; hp2800a.Q.value = lrQ;
        var hp2800b = ctx.createBiquadFilter(); hp2800b.type = 'highpass'; hp2800b.frequency.value = 2800; hp2800b.Q.value = lrQ;
        tbLowGain = ctx.createGain();
        tbMidGain = ctx.createGain();
        tbHighGain = ctx.createGain();
        tbEntry.connect(lp300a); lp300a.connect(lp300b); lp300b.connect(tbLowGain); tbLowGain.connect(tbSum);
        tbEntry.connect(hp300a); hp300a.connect(hp300b);
        hp300b.connect(lp2800a); lp2800a.connect(lp2800b); lp2800b.connect(tbMidGain); tbMidGain.connect(tbSum);
        hp300b.connect(hp2800a); hp2800a.connect(hp2800b); hp2800b.connect(tbHighGain); tbHighGain.connect(tbSum);
        webAudio.activeNodes.push(tbEntry, tbSum, lp300a, lp300b, hp300a, hp300b, lp2800a, lp2800b, hp2800a, hp2800b, tbLowGain, tbMidGain, tbHighGain);
      }

      var tailNode = srcNode;
      if (useThreeBand && tbEntry && tbSum) {
        tailNode.connect(tbEntry);
        tailNode = tbSum;
      }
      tailNode.connect(lowShelf); tailNode = lowShelf;
      if (inFilter) { tailNode.connect(inFilter); tailNode = inFilter; webAudio.activeNodes.push(inFilter); }
      if (outFilter) { tailNode.connect(outFilter); tailNode = outFilter; webAudio.activeNodes.push(outFilter); }
      tailNode.connect(gainNode);
      gainNode.connect(masterComp);
      webAudio.activeNodes.push(srcNode, lowShelf, gainNode);

      // 稀疏关键帧时间表：仅在真实接缝区间（每 0.06s）与手动音量控制点打点，独奏平直段只需首尾 2 点（减少 95% AudioParam 调度耗时！）
      var tlPoints = [segStartT, segEndT];
      var addDenseSpan = function (a, b) {
        var s0 = clamp(a, segStartT, segEndT);
        var s1 = clamp(b, segStartT, segEndT);
        if (s1 <= s0) return;
        if (s0 > segStartT + 0.005) tlPoints.push(s0 - 0.002);
        var nSteps = Math.max(2, Math.ceil((s1 - s0) / 0.06));
        for (var k = 0; k <= nSteps; k++) tlPoints.push(s0 + (k / nSteps) * (s1 - s0));
        if (s1 < segEndT - 0.005) tlPoints.push(s1 + 0.002);
      };
      if (prevTr && prevTr.mixDurationSec > 0.05 && prevTr.timelineEnd > segStartT && prevTr.timelineStart < segEndT) {
        addDenseSpan(prevTr.timelineStart, prevTr.timelineEnd);
      }
      if (nextTr && nextTr.mixDurationSec > 0.05 && nextTr.timelineStart < segEndT && nextTr.timelineEnd > segStartT) {
        addDenseSpan(nextTr.timelineStart, nextTr.timelineEnd);
      }
      if (Array.isArray(ps.volumePoints) && ps.volumePoints.length) {
        var rSp = Math.max(0.25, ps.tempoRatio || 1.0);
        for (var vp = 0; vp < ps.volumePoints.length; vp++) {
          var vpTl = ps.timelineStart + (ps.volumePoints[vp].t - ps.trimStart) / rSp;
          if (vpTl > segStartT + 0.005 && vpTl < segEndT - 0.005) tlPoints.push(vpTl);
        }
      }
      tlPoints.sort(function (a, b) { return a - b; });
      var uniqTl = [tlPoints[0]];
      for (var u = 1; u < tlPoints.length; u++) {
        if (tlPoints[u] - uniqTl[uniqTl.length - 1] >= 0.001) uniqTl.push(tlPoints[u]);
      }

      preparedTracks.push({
        ps: ps, bakedRatio: bakedRatio, segStartT: segStartT, segEndT: segEndT, playDur: playDur,
        prevTr: prevTr, nextTr: nextTr, inRamp: inRamp, outRamp: outRamp, mr: mr, isMrBaked: isMrBaked, baseRate: baseRate,
        offsetBuf: offsetBuf, maxBufDur: maxBufDur, srcNode: srcNode, lowShelf: lowShelf,
        inFilter: inFilter, inPassFreq: inPassFreq, outFilter: outFilter, outPassFreq: outPassFreq,
        gainNode: gainNode, baseGain: baseGain, echoSend: echoSend,
        useThreeBand: useThreeBand, tbLowGain: tbLowGain, tbMidGain: tbMidGain, tbHighGain: tbHighGain,
        uniqTl: uniqTl
      });
    }

    // 3. 第二阶段（统一硬件时钟零漂移起播）：建图全部结束后再读一次 ctx.currentTime，给足 60ms 硬件缓冲，所有轨同表起跑 0.000ms 绝不跑马！
    var now = ctx.currentTime + 0.06;
    for (var ti = 0; ti < preparedTracks.length; ti++) {
      var tk = preparedTracks[ti];
      var when = now + (tk.segStartT - fromT);
      var ps = tk.ps, prevTr = tk.prevTr, nextTr = tk.nextTr;

      if (tk.mr && !tk.isMrBaked) {
        var rIn = clamp(tk.mr.inRatio / tk.bakedRatio, 0.5, 2.0);
        var rOut = clamp(tk.mr.outRatio / tk.bakedRatio, 0.5, 2.0);
        if (tk.segStartT <= tk.mr.startTlSec) {
          tk.srcNode.playbackRate.setValueAtTime(rIn, when);
          if (tk.segEndT > tk.mr.startTlSec) {
            var rampS = when + (tk.mr.startTlSec - tk.segStartT);
            var rampEndTl = Math.min(tk.segEndT, tk.mr.endTlSec);
            var pEnd = clamp((rampEndTl - tk.mr.startTlSec) / Math.max(0.05, tk.mr.rampPlaySec), 0, 1);
            tk.srcNode.playbackRate.setValueAtTime(rIn, rampS);
            tk.srcNode.playbackRate.linearRampToValueAtTime(rIn + (rOut - rIn) * pEnd, when + (rampEndTl - tk.segStartT));
          }
        } else if (tk.segStartT < tk.mr.endTlSec) {
          var pStart = clamp((tk.segStartT - tk.mr.startTlSec) / Math.max(0.05, tk.mr.rampPlaySec), 0, 1);
          var rampEndTl2 = Math.min(tk.segEndT, tk.mr.endTlSec);
          var pEnd2 = clamp((rampEndTl2 - tk.mr.startTlSec) / Math.max(0.05, tk.mr.rampPlaySec), 0, 1);
          tk.srcNode.playbackRate.setValueAtTime(rIn + (rOut - rIn) * pStart, when);
          tk.srcNode.playbackRate.linearRampToValueAtTime(rIn + (rOut - rIn) * pEnd2, when + (rampEndTl2 - tk.segStartT));
        } else {
          tk.srcNode.playbackRate.setValueAtTime(rOut, when);
        }
      } else {
        tk.srcNode.playbackRate.setValueAtTime(tk.baseRate, when);
        if (tk.inRamp && prevTr.timelineEnd > tk.segStartT) {
          var rStartIn = clamp((prevTr.tempoRamp.startBpm / Math.max(40, ps.inBpm || ps.playBpm)) * tk.baseRate, 0.5, 2.0);
          var p0In = clamp((tk.segStartT - prevTr.timelineStart) / prevTr.mixDurationSec, 0, 1);
          var curRateIn = rStartIn + (tk.baseRate - rStartIn) * p0In;
          var rampEndCtxIn = when + (Math.min(tk.segEndT, prevTr.timelineEnd) - tk.segStartT);
          var p1In = clamp((Math.min(tk.segEndT, prevTr.timelineEnd) - prevTr.timelineStart) / prevTr.mixDurationSec, 0, 1);
          var endRateIn = rStartIn + (tk.baseRate - rStartIn) * p1In;
          tk.srcNode.playbackRate.setValueAtTime(curRateIn, when);
          tk.srcNode.playbackRate.linearRampToValueAtTime(endRateIn, rampEndCtxIn);
        }
        if (tk.outRamp && nextTr.timelineStart < tk.segEndT) {
          var rEndOut = clamp((nextTr.tempoRamp.endBpm / Math.max(40, ps.outBpm || ps.playBpm)) * tk.baseRate, 0.5, 2.0);
          var rampStartTl = Math.max(tk.segStartT, nextTr.timelineStart);
          var rampEndTl3 = Math.min(tk.segEndT, nextTr.timelineEnd);
          var p0Out = clamp((rampStartTl - nextTr.timelineStart) / nextTr.mixDurationSec, 0, 1);
          var p1Out = clamp((rampEndTl3 - nextTr.timelineStart) / nextTr.mixDurationSec, 0, 1);
          var startRateOut = tk.baseRate + (rEndOut - tk.baseRate) * p0Out;
          var endRateOut = tk.baseRate + (rEndOut - tk.baseRate) * p1Out;
          tk.srcNode.playbackRate.setValueAtTime(startRateOut, when + (rampStartTl - tk.segStartT));
          tk.srcNode.playbackRate.linearRampToValueAtTime(endRateOut, when + (rampEndTl3 - tk.segStartT));
        }
      }

      if (tk.inFilter) tk.inFilter.frequency.setValueAtTime(tk.inPassFreq, when);
      if (tk.outFilter) tk.outFilter.frequency.setValueAtTime(tk.outPassFreq, when);
      if (tk.echoSend) tk.echoSend.gain.setValueAtTime(0, when);

      for (var st = 0; st < tk.uniqTl.length; st++) {
        var tlT = tk.uniqTl[st];
        var dt = tlT - tk.segStartT;
        var ctxT = when + dt;
        var srcT = ps.trimStart + Math.max(0, tlT - ps.timelineStart) * ps.tempoRatio;
        var envLin = dbToLin(sampleVolEnvDb(ps.volumePoints, srcT));
        var trGain = 1.0;
        var lowDb = 0.0;
        var inFreq = tk.inPassFreq;
        var outFreq = tk.outPassFreq;
        var gLo = 1.0, gMi = 1.0, gHi = 1.0;

        if (prevTr && prevTr.mixDurationSec > 0.05 && tlT >= prevTr.timelineStart && tlT <= prevTr.timelineEnd) {
          var pin = clamp((tlT - prevTr.timelineStart) / prevTr.mixDurationSec, 0, 1);
          var kin = prevTr.resolvedKind;
          if (kin === 'clubBlend' && tk.useThreeBand) {
            var bIn = evalClubBlendBands('in', pin, prevTr.beats, prevTr.swap);
            gLo *= bIn.low; gMi *= bIn.mid; gHi *= bIn.high;
          } else if (prevTr.curves && prevTr.curves.editable) {
            trGain *= sampleCurveVal(prevTr.curves.gain && prevTr.curves.gain.in, pin, Math.sin(pin * Math.PI * 0.5));
            var lowIn = sampleCurveVal(prevTr.curves.low && prevTr.curves.low.in, pin, 1);
            if (kin === 'bassSwap') lowDb = Math.min(lowDb, -26 * (1 - lowIn));
            var fltIn = sampleCurveVal(prevTr.curves.filter && prevTr.curves.filter.in, pin, 1);
            if (kin === 'highToLow') inFreq = 260 * Math.pow(20000 / 260, fltIn);
            else if (kin === 'lowToHigh') inFreq = 3600 * Math.pow(20 / 3600, fltIn);
          } else if (kin === 'echoOut') {
            trGain *= clamp(pin * 2.5, 0, 1);
          }
        }

        if (nextTr && nextTr.mixDurationSec > 0.05 && tlT >= nextTr.timelineStart && tlT <= nextTr.timelineEnd) {
          var pout = clamp((tlT - nextTr.timelineStart) / nextTr.mixDurationSec, 0, 1);
          var kout = nextTr.resolvedKind;
          if (kout === 'clubBlend' && tk.useThreeBand) {
            var bOut = evalClubBlendBands('out', pout, nextTr.beats, nextTr.swap);
            gLo *= bOut.low; gMi *= bOut.mid; gHi *= bOut.high;
          } else if (nextTr.curves && nextTr.curves.editable) {
            trGain *= sampleCurveVal(nextTr.curves.gain && nextTr.curves.gain.out, pout, Math.cos(pout * Math.PI * 0.5));
            var lowOut = sampleCurveVal(nextTr.curves.low && nextTr.curves.low.out, pout, 1);
            if (kout === 'bassSwap') lowDb = Math.min(lowDb, -26 * (1 - lowOut));
            var fltOut = sampleCurveVal(nextTr.curves.filter && nextTr.curves.filter.out, pout, 1);
            if (kout === 'highToLow') outFreq = 20 * Math.pow(4200 / 20, 1 - fltOut);
            else if (kout === 'lowToHigh') outFreq = 260 * Math.pow(20000 / 260, fltOut);
          } else if (kout === 'echoOut') {
            trGain *= Math.max(0, 1 - pout * 1.4);
            if (tk.echoSend) tk.echoSend.gain.setValueAtTime(pout < 0.4 ? 0.65 : 0.0, ctxT);
          }
        }

        var finalG = Math.max(0.0001, tk.baseGain * envLin * trGain);
        if (st === 0) {
          tk.gainNode.gain.setValueAtTime(finalG, ctxT);
          tk.lowShelf.gain.setValueAtTime(lowDb, ctxT);
          if (tk.useThreeBand) {
            tk.tbLowGain.gain.setValueAtTime(gLo, ctxT);
            tk.tbMidGain.gain.setValueAtTime(gMi, ctxT);
            tk.tbHighGain.gain.setValueAtTime(gHi, ctxT);
          }
          if (tk.inFilter) tk.inFilter.frequency.setValueAtTime(clamp(inFreq, 20, 20000), ctxT);
          if (tk.outFilter) tk.outFilter.frequency.setValueAtTime(clamp(outFreq, 20, 20000), ctxT);
        } else {
          tk.gainNode.gain.linearRampToValueAtTime(finalG, ctxT);
          tk.lowShelf.gain.linearRampToValueAtTime(lowDb, ctxT);
          if (tk.useThreeBand) {
            tk.tbLowGain.gain.linearRampToValueAtTime(gLo, ctxT);
            tk.tbMidGain.gain.linearRampToValueAtTime(gMi, ctxT);
            tk.tbHighGain.gain.linearRampToValueAtTime(gHi, ctxT);
          }
          if (tk.inFilter) tk.inFilter.frequency.linearRampToValueAtTime(clamp(inFreq, 20, 20000), ctxT);
          if (tk.outFilter) tk.outFilter.frequency.linearRampToValueAtTime(clamp(outFreq, 20, 20000), ctxT);
        }
      }
      tk.when = when;
    }

    // 紧致循环一次性触发全部音轨起播（微秒级同步，绝不出现前轨已响、后轨延迟起跑的跑马！）
    for (var fi = 0; fi < preparedTracks.length; fi++) {
      var ftk = preparedTracks[fi];
      ftk.srcNode.start(ftk.when, ftk.offsetBuf, ftk.maxBufDur);
      ftk.srcNode.stop(ftk.when + ftk.playDur + 0.02);
    }

    webAudio.startedAtCtx = now;
    webAudio.startedAtTimeline = fromT;
    webAudio.stopLimitTimeline = toT;
    webAudio.playing = true;
    webAudio.onEndedCb = onDone || null;
    state.timeline.playing = true;
    state.timeline.playheadSec = fromT;
    scheduleDrawPlaylistCanvas();
    startPlayRaf();
    updateTransportUI();
    return true;
  }

  function updateEngineBadge() {
    if (!rootEl) return;
    var el = rootEl.querySelector('#flEngineBadge');
    if (!el || !state.songs.length) return;
    var list = (state.plan && state.plan.songs && state.plan.songs.length) ? state.plan.songs : state.songs;
    var ready = 0, exact = 0;
    for (var i = 0; i < list.length; i++) {
      var spec = state.plan && state.plan.songs ? getAudioSpecForPlannedSong(list[i], i) : { path: list[i].path, key: list[i].path };
      if (spec && webAudio.buffers[spec.key]) { ready++; exact++; }
      else if (spec && webAudio.buffers[spec.path]) { ready++; }
    }
    var keepPitch = !(state.options && state.options.preservePitch === false);
    if (exact === list.length) {
      el.textContent = keepPitch ? '就绪' : '变调就绪';
      el.style.color = '#4ade80';
    } else if (ready === list.length) {
      el.textContent = '渲染 ' + exact + '/' + list.length;
      el.style.color = '#38bdf8';
    } else {
      el.textContent = '' + ready + '/' + list.length;
      el.style.color = '#fbbf24';
    }
  }

  function updateVuMeterUI() {
    if (!rootEl) return;
    var barL = rootEl.querySelector('#flVuL');
    var barR = rootEl.querySelector('#flVuR');
    if (!barL || !barR) return;
    if (!webAudio.playing || !webAudio.analyser) {
      barL.style.width = '0%';
      barR.style.width = '0%';
      return;
    }
    var db = getLiveAudioLevelDb();
    var pct = clamp(((db + 48) / 48) * 100, 0, 100);
    barL.style.width = pct.toFixed(0) + '%';
    barR.style.width = clamp(pct * 0.96, 0, 100).toFixed(0) + '%';
  }

  // ===== 状态定义 =====
  var state = {
    songs: [],
    mode: (function () { try { return localStorage.getItem('yinshu_medley_mode') === 'manual' ? 'manual' : 'ai'; } catch (e) { return 'ai'; } })(),
    ai: { loading: true, available: false, ready: false, running: false, jobId: '', percent: 0, stage: '', error: '', lastSummary: '', features: [], capabilities: {} },
    options: {
      tempoMode: 'global',
      autoSync: true,
      preservePitch: true,
      targetBpm: null,
      condense: false,
      loudnessMode: 'median',
      customLufs: -8.5,
      autoLoopExtend: true,
      addRiserFx: false
    },
    transitionOverrides: {},
    plan: null,
    health: null,
    selectedSongId: null,
    selectedTransIdx: 0,
    manualBeatMode: false,
    trpOpen: false,
    exportOpen: false,
    exportKind: 'audio',
    exportFormat: 'mp3',
    exportLyricsFormat: 'lrc',
    exportIncludeLyrics: true,
    exportDir: '',
    exportBgMaterialId: '',
    exportBackgroundPath: '',
    exportBackgroundTitle: '',
    videoMaterials: [],
    medleyName: '音术串烧',
    searchRoots: [],
    savedProjects: [],
    busyText: '',
    undoStack: [],
    redoStack: [],
    timeline: {
      playheadSec: 0,
      playing: false,
      audioBaseTimelineSec: 0,
      audioMode: '',
      queueAll: false,
      queueIdx: -1,
      countdown: false,
      pps: 14,
      scrollLeft: 0
    },
    exportJob: { jobId: '', status: 'idle', percent: 0, stage: '', error: '', result: null }
  };

  function esc(str) {
    return String(str == null ? '' : str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function fmtTime(sec) {
    var s = Math.max(0, Number(sec) || 0);
    var m = Math.floor(s / 60), r = Math.floor(s % 60);
    return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r;
  }
  function fmtTimeDec(sec) {
    var s = Math.max(0, Number(sec) || 0);
    var m = Math.floor(s / 60), r = (s % 60).toFixed(1);
    return (m < 10 ? '0' : '') + m + ':' + (Number(r) < 10 ? '0' : '') + r;
  }
  function fmtBars(beats) {
    var b = Number(beats) || 0;
    if (b === 0) return '0 小节';
    if (b % 4 === 0) return (b / 4) + ' 小节';
    return (b / 4).toFixed(2).replace(/\.?0+$/, '') + ' 小节 (' + b + '拍)';
  }

  function showToast(msg, opts) {
    if (!msg) return;
    var el = document.getElementById('fanyuMedleyToast304');
    if (!el) {
      el = document.createElement('div');
      el.id = 'fanyuMedleyToast304';
      el.className = 'fl-toast';
      document.body.appendChild(el);
    }
    var isErr = !!(opts && opts.isError);
    var duration = (opts && Number(opts.durationMs) > 0) ? Number(opts.durationMs) : (isErr ? 9000 : 2600);
    el.innerHTML = '';
    var txt = document.createElement('span');
    txt.textContent = String(msg);
    el.appendChild(txt);
    if (isErr) {
      el.style.background = '#7f1d1d';
      el.style.border = '1px solid #f87171';
      el.style.color = '#fef2f2';
      el.style.maxWidth = '560px';
      el.style.whiteSpace = 'normal';
      el.style.lineHeight = '1.5';
      el.style.pointerEvents = 'auto';
      var closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.textContent = '✕';
      closeBtn.style.cssText = 'margin-left:10px;background:rgba(255,255,255,.18);border:0;color:#fff;border-radius:4px;padding:1px 7px;cursor:pointer;font-weight:700;';
      closeBtn.addEventListener('click', function () { clearTimeout(toastTimer); el.classList.remove('is-show'); });
      el.appendChild(closeBtn);
    } else {
      el.style.background = '';
      el.style.border = '';
      el.style.color = '';
      el.style.maxWidth = '';
      el.style.whiteSpace = '';
      el.style.lineHeight = '';
      el.style.pointerEvents = '';
    }
    el.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('is-show'); }, duration);
  }

  function showDragTip(text, clientX, clientY) {
    var el = document.getElementById('fanyuMedleyDragTip304');
    if (!el) {
      el = document.createElement('div');
      el.id = 'fanyuMedleyDragTip304';
      el.className = 'fl-drag-tip';
      document.body.appendChild(el);
    }
    if (!text) { el.classList.remove('is-show'); return; }
    el.textContent = text;
    el.style.left = Math.min(window.innerWidth - 280, Math.max(12, clientX + 14)) + 'px';
    el.style.top = Math.max(12, clientY - 34) + 'px';
    el.classList.add('is-show');
  }

  function ensureToken(forceRefresh) {
    if (apiToken && !forceRefresh) return Promise.resolve(apiToken);
    return fetch('/api/health', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (h) { if (h && (h.apiToken || h.token)) apiToken = String(h.apiToken || h.token); return apiToken; })
      .catch(function () { return ''; });
  }
  function apiGet(url) {
    return ensureToken(false).then(function (tok) {
      return fetch(url, { cache: 'no-store', headers: { 'X-Fanyu-Token': tok || '' } })
        .then(function (r) {
          if (r.status === 403) return ensureToken(true).then(function (tok2) { return fetch(url, { cache: 'no-store', headers: { 'X-Fanyu-Token': tok2 || '' } }); });
          return r;
        })
        .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error((d && d.error) || ('请求失败 ' + r.status)); return d; }); });
    });
  }
  function apiPost(url, body, retried) {
    return ensureToken(false).then(function (tok) {
      return fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Fanyu-Token': tok || '' },
        body: JSON.stringify(body || {})
      }).then(function (r) {
        if (r.status === 403 && !retried) { apiToken = ''; return apiPost(url, body, true); }
        return r.json().then(function (d) {
          if (!r.ok) {
            var e = new Error((d && d.error) || ('操作失败 ' + r.status));
            e.status = r.status;
            if (d && d.code) e.code = d.code;
            e.data = d;
            throw e;
          }
          return d;
        });
      });
    });
  }

  // ===== 撤销 & 重做栈（Cmd+Z / Cmd+Shift+Z） =====
  function snapshotForUndo() {
    return JSON.stringify({
      songs: state.songs.map(function (s) {
        return {
          id: s.id, path: s.path, fileName: s.fileName, title: s.title, artist: s.artist, analysis: s.analysis,
          condense: s.condense, speedMode: s.speedMode, playCustomBpm: s.playCustomBpm,
          customBpm: s.customBpm, bpmMultiplier: s.bpmMultiplier, customKey: s.customKey,
          pitchSemitones: s.pitchSemitones, gainDb: s.gainDb, extendMode: s.extendMode,
          loopIntroBars: s.loopIntroBars, loopOutroBars: s.loopOutroBars,
          gridOffsetMs: s.gridOffsetMs, gridLocked: s.gridLocked,
          trimStart: s.trimStart, trimEnd: s.trimEnd, trimInLabel: s.trimInLabel, trimOutLabel: s.trimOutLabel,
          volumePoints: s.volumePoints || []
        };
      }),
      options: state.options,
      transitionOverrides: state.transitionOverrides,
      selectedSongId: state.selectedSongId
    });
  }

  function pushUndo(label) {
    state.undoStack.push({ label: label || '操作', snap: snapshotForUndo() });
    if (state.undoStack.length > 40) state.undoStack.shift();
    state.redoStack = [];
  }

  function applySnapshot(item, toastPrefix) {
    try {
      var parsed = JSON.parse(item.snap);
      state.songs = parsed.songs || [];
      state.options = parsed.options || state.options;
      state.transitionOverrides = parsed.transitionOverrides || {};
      state.selectedSongId = parsed.selectedSongId || (state.songs[0] ? state.songs[0].id : null);
      replan(false).then(function () { showToast(toastPrefix + '：' + item.label); });
    } catch (e) {}
  }

  function doUndo() {
    if (!state.undoStack.length) { showToast('没有可以撤销的操作'); return; }
    var item = state.undoStack.pop();
    state.redoStack.push({ label: item.label, snap: snapshotForUndo() });
    applySnapshot(item, '已撤销');
  }

  function doRedo() {
    if (!state.redoStack.length) { showToast('没有可以重做的操作'); return; }
    var item = state.redoStack.pop();
    state.undoStack.push({ label: item.label, snap: snapshotForUndo() });
    applySnapshot(item, '已重做');
  }

  function pairKey(l, r) { return String(l || '') + '__' + String(r || ''); }
  function findSongById(id) { for (var i = 0; i < state.songs.length; i++) if (state.songs[i].id === id) return state.songs[i]; return null; }
  function findSongIndexById(id) { for (var i = 0; i < state.songs.length; i++) if (state.songs[i].id === id) return i; return -1; }
  function findPlannedSongById(id) {
    if (!state.plan || !state.plan.songs) return null;
    for (var i = 0; i < state.plan.songs.length; i++) if (state.plan.songs[i].id === id) return state.plan.songs[i];
    return null;
  }
  function getTransitionOverridesList() {
    var list = [];
    for (var k in state.transitionOverrides) {
      if (Object.prototype.hasOwnProperty.call(state.transitionOverrides, k) && state.transitionOverrides[k]) list.push(state.transitionOverrides[k]);
    }
    return list;
  }

  function decodeWaveBands(analysis) {
    if (!analysis || !analysis.structure || !analysis.structure.waveBands || !analysis.structure.waveBands.data) return null;
    var key = analysis.fingerprint || analysis.path || '';
    if (key && waveDecodeCache[key]) return waveDecodeCache[key];
    try {
      var wb = analysis.structure.waveBands;
      var bin = atob(wb.data);
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      var out = { fps: wb.fps || 20, frames: Math.floor(bytes.length / 3), bytes: bytes };
      if (key) waveDecodeCache[key] = out;
      return out;
    } catch (e) { return null; }
  }

  // ===== 滚动锁定与缩放 =====
  function captureScroll() {
    if (!rootEl) return;
    var vp = rootEl.querySelector('#flPlViewport');
    if (vp) state.timeline.scrollLeft = vp.scrollLeft;
  }
  function restoreScroll() {
    if (!rootEl) return;
    var vp = rootEl.querySelector('#flPlViewport');
    if (vp) vp.scrollLeft = Math.max(0, state.timeline.scrollLeft || 0);
  }
  function focusTimelineOnSec(sec, smooth) {
    if (!rootEl || !state.plan) return;
    var vp = rootEl.querySelector('#flPlViewport');
    if (!vp) return;
    var target = Math.max(0, sec * state.timeline.pps - vp.clientWidth * 0.45);
    state.timeline.scrollLeft = target;
    if (smooth && vp.scrollTo) vp.scrollTo({ left: target, behavior: 'smooth' });
    else vp.scrollLeft = target;
  }
  var suppressNextCanvasClick = false;
  var scrollDrawRaf = 0;
  var zoomRaf = 0;
  var pendingZoomPps = 0;
  var pendingZoomAnchor = null;

  function scheduleDrawPlaylistCanvas() {
    if (scrollDrawRaf) return;
    scrollDrawRaf = requestAnimationFrame(function () {
      scrollDrawRaf = 0;
      drawPlaylistCanvas();
    });
  }

  function scheduleZoom(newPps, anchorX) {
    pendingZoomPps = newPps;
    pendingZoomAnchor = anchorX;
    if (zoomRaf) return;
    zoomRaf = requestAnimationFrame(function () {
      zoomRaf = 0;
      zoomAroundPoint(pendingZoomPps, pendingZoomAnchor);
    });
  }

  function zoomAroundPoint(newPps, anchorViewportX) {
    if (!rootEl || !state.plan) return;
    var vp = rootEl.querySelector('#flPlViewport');
    var wrap = rootEl.querySelector('#flPlWrap');
    if (!vp) return;
    var oldPps = state.timeline.pps;
    var clampedPps = clamp(newPps, 1.5, 120);
    if (Math.abs(clampedPps - oldPps) < 0.01) return;
    var ax = typeof anchorViewportX === 'number' ? anchorViewportX : (vp.clientWidth * 0.5);
    var secAtAnchor = (vp.scrollLeft + ax) / oldPps;
    state.timeline.pps = clampedPps;
    var totalDur = state.plan && state.plan.totalDuration ? Math.max(15, state.plan.totalDuration) : 60;
    if (wrap) wrap.style.width = Math.max(vp.clientWidth || 400, Math.ceil(totalDur * clampedPps) + 120) + 'px';
    state.timeline.scrollLeft = Math.max(0, secAtAnchor * clampedPps - ax);
    restoreScroll();
    renderPlaylist();
    restoreScroll();
  }
  function focusSeam(idx) {
    if (!state.plan || !state.plan.transitions || !state.plan.transitions[idx]) return;
    state.selectedTransIdx = idx;
    state.timeline.selectedAnchorSec = null;
    state.timeline.selectedAnchorSongIdx = -1;
    var tr = state.plan.transitions[idx];
    if (state.timeline.pps < 12) state.timeline.pps = 16;
    render();
    focusTimelineOnSec((tr.timelineStart || 0) + (tr.mixDurationSec || 0) * 0.5, true);
  }
  function fitTimelineZoom() {
    if (!rootEl || !state.plan || !state.plan.totalDuration) return;
    var vp = rootEl.querySelector('#flPlViewport');
    if (!vp) return;
    state.timeline.pps = clamp(Math.max(400, vp.clientWidth - 28) / Math.max(10, state.plan.totalDuration), 1.5, 45);
    state.timeline.scrollLeft = 0;
    renderPlaylist();
    restoreScroll();
  }

  // ===== 后端同步编排 =====
  function fetchInitialState() {
    var videoPromise = apiGet('/api/live/medley/video-materials').then(function (d) {
      state.videoMaterials = (d && d.materials) || [];
    }).catch(function () {});
    var aiPromise = apiGet('/api/live/medley/ai-status').then(function (d) {
      if (!d) return;
      state.ai.loading = false;
      state.ai.available = !!d.available;
      state.ai.ready = !!d.ready;
      state.ai.error = d.error || '';
      state.ai.features = d.features || [];
      state.ai.capabilities = d.capabilities || {};
    }).catch(function () {
      state.ai.loading = false;
      state.ai.error = '无法连接本地 AI 状态接口';
    });
    return apiGet('/api/live/medley/state').then(function (d) {
      if (!d) return;
      state.searchRoots = d.searchRoots || [];
      state.savedProjects = d.savedProjects || [];
      if (!state.exportDir && d.defaultExportDir) state.exportDir = d.defaultExportDir;
    }).catch(function () {}).then(function () { return Promise.all([videoPromise, aiPromise]); });
  }

  function replan(recommendOrder, autoFocusFirstSeam) {
    captureScroll();
    var wasPlaying = state.timeline.playing;
    var curPlayhead = state.timeline.playheadSec;
    if (!state.songs.length) {
      state.plan = null; state.health = null; state.selectedSongId = null; state.selectedTransIdx = 0; state.trpOpen = false;
      state.timeline.scrollLeft = 0;
      stopPlayback();
      render();
      return Promise.resolve();
    }
    if (!state.selectedSongId || !findSongById(state.selectedSongId)) state.selectedSongId = state.songs[0].id;
    return apiPost('/api/live/medley/plan', {
      songs: state.songs,
      options: state.options,
      transitions: getTransitionOverridesList(),
      recommendOrder: !!recommendOrder
    }).then(function (res) {
      if (recommendOrder && Array.isArray(res.orderedSongIds) && res.orderedSongIds.length === state.songs.length) {
        var map = {};
        for (var i = 0; i < state.songs.length; i++) map[state.songs[i].id] = state.songs[i];
        var next = [];
        for (var j = 0; j < res.orderedSongIds.length; j++) if (map[res.orderedSongIds[j]]) next.push(map[res.orderedSongIds[j]]);
        if (next.length === state.songs.length) state.songs = next;
      }
      state.plan = res.plan || null;
      state.health = res.health || null;
      if (state.plan && state.plan.transitions && state.plan.transitions.length) {
        if (state.selectedTransIdx < 0 || state.selectedTransIdx >= state.plan.transitions.length) state.selectedTransIdx = 0;
      } else {
        state.selectedTransIdx = -1;
        state.trpOpen = false;
      }
      preloadAllSongsInBackground();
      syncWebAudioPhaseOffsetsForDraw();
      render();
      if (autoFocusFirstSeam && state.plan && state.plan.transitions && state.plan.transitions.length) {
        var tr0 = state.plan.transitions[0];
        focusTimelineOnSec((tr0.timelineStart || 0) + (tr0.mixDurationSec || 0) * 0.5, false);
      }
      // 如果正在用 WebAudio 实时播，立刻无缝按最新曲线/音量包络续播！
      if (wasPlaying && webAudio.playing) {
        startWebAudioMix(curPlayhead, null);
      }
    }).catch(function (err) {
      showToast('编排失败：' + (err.message || err));
      render();
    });
  }

  // ===== 添加歌曲 & 分割歌曲（1:1 还原播放头分割） =====
  function createSongRecord(item) {
    var a = (item && item.analysis) ? item.analysis : (item || {});
    return {
      id: (item && item.id) || ('sg_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7)),
      path: (item && item.path) || a.path,
      fileName: (item && item.fileName) || a.fileName,
      title: (item && item.title) || a.title || a.fileName,
      artist: (item && item.artist) || a.artist || '',
      analysis: a,
      condense: null, speedMode: 'follow', playCustomBpm: null, customBpm: null, bpmMultiplier: 1,
      customKey: '', pitchSemitones: 0, gainDb: 0, extendMode: 'auto',
      loopIntroBars: 0, loopOutroBars: 0, gridOffsetMs: 0, gridLocked: false,
      trimStart: null, trimEnd: null, trimInLabel: '', trimOutLabel: '',
      volumePoints: []
    };
  }

  function splitSelectedSongAtPlayhead() {
    var sg = findSongById(state.selectedSongId);
    var ps = findPlannedSongById(state.selectedSongId);
    var idx = findSongIndexById(state.selectedSongId);
    if (!sg || !ps || idx < 0) { showToast('请先选中要分割的歌曲片段'); return; }
    var ph = state.timeline.playheadSec;
    if (ph <= ps.timelineStart + 0.3 || ph >= ps.timelineEnd - 0.5) {
      showToast('播放头不在选中的这首歌里；把播放头移到要切开的地方再分割');
      return;
    }
    if (state.songs.length >= 30) { showToast('歌单已达 30 段上限'); return; }
    var splitSrc = clamp(computeTrackSrcSecAtTimeline(ps, idx, ph, (state.plan && state.plan.transitions) || []), ps.trimStart + 0.25, ps.trimEnd - 0.5);
    pushUndo('分割歌曲');
    var rightCopy = JSON.parse(JSON.stringify(sg));
    rightCopy.id = 'sg_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    rightCopy.trimStart = Number(splitSrc.toFixed(3));
    rightCopy.trimEnd = ps.trimEnd;
    rightCopy.trimInLabel = '分割起点';
    rightCopy.volumePoints = (sg.volumePoints || []).filter(function (pt) { return pt.t >= splitSrc; });

    sg.trimStart = ps.trimStart;
    sg.trimEnd = Number(splitSrc.toFixed(3));
    sg.trimOutLabel = '分割终点';
    sg.volumePoints = (sg.volumePoints || []).filter(function (pt) { return pt.t <= splitSrc; });

    state.songs.splice(idx + 1, 0, rightCopy);
    state.selectedSongId = rightCopy.id;
    replan(false).then(function () { showToast('已分割歌曲；右侧片段已选中，可直接删除'); });
  }

  // 一键切掉选中歌曲绿线前面的干声/杂音/废拍：直接把播放头位置设为这首歌的新开头，原位无缝锁拍接回上一首！
  function trimSelectedSongHeadAtPlayhead() {
    if (!state.plan || !state.plan.songs || !state.plan.songs.length) return;
    var songs = state.plan.songs;
    var curPh = Number(state.timeline.playheadSec) || 0;
    var anchorAge = Date.now() - (state.timeline.selectedAnchorAt || 0);
    var useAnchor = !!(state.timeline.selectedAnchorSec != null && anchorAge < 4000 && (!state.timeline.playing || Math.abs(curPh - state.timeline.selectedAnchorSec) < 3.5));
    var t = clamp(Number(useAnchor ? state.timeline.selectedAnchorSec : curPh) || 0, 0, state.plan.totalDuration || 0);

    var idx = findSongIndexById(state.selectedSongId);
    var ps = idx >= 0 ? songs[idx] : null;
    if (!ps || t <= ps.timelineStart + 0.15 || t >= ps.timelineEnd - 2) {
      // 如果当前选中的不是绿线所在那首歌，自动定位到绿线所在歌曲（优先选入歌那首！）
      var found = -1;
      if (useAnchor && typeof state.timeline.selectedAnchorSongIdx === 'number' && state.timeline.selectedAnchorSongIdx >= 0 && state.timeline.selectedAnchorSongIdx < songs.length) {
        var cPs = songs[state.timeline.selectedAnchorSongIdx];
        if (t > cPs.timelineStart + 0.15 && t < cPs.timelineEnd - 2) found = state.timeline.selectedAnchorSongIdx;
      }
      if (found < 0) {
        for (var i = songs.length - 1; i >= 0; i--) {
          if (t > songs[i].timelineStart + 0.15 && t < songs[i].timelineEnd - 2) { found = i; break; }
        }
      }
      if (found < 0) {
        showToast('请先把鼠标点在这首歌要保留的第一个头鼓上，再点「切掉开头」');
        return;
      }
      idx = found;
      ps = songs[idx];
      state.selectedSongId = ps.id;
    }

    var sg = findSongById(ps.id);
    if (!sg) return;
    var rawSrc = computeTrackSrcSecAtTimeline(ps, idx, t, state.plan.transitions || []);
    // 放大切细节(>=50px/s)时精确切到你点的毫秒，中远景自动贴合最近 1 拍（绝不切歪头鼓！）
    var newStart = rawSrc;
    if ((state.timeline.pps || 14) < 50 && ps.beatSec > 0.15) {
      var beatIdx = Math.round((rawSrc - ps.firstBeat) / ps.beatSec);
      var snapped = ps.firstBeat + beatIdx * ps.beatSec;
      if (Math.abs(snapped - rawSrc) <= ps.beatSec * 0.55) newStart = snapped;
    }
    var minEndMargin = Math.max(4, (ps.barSec || 2) * 4);
    newStart = Number(clamp(newStart, ps.trimStart + 0.1, Math.max(ps.trimStart + 0.1, ps.trimEnd - minEndMargin)).toFixed(3));
    if (newStart <= ps.trimStart + 0.08) {
      showToast('播放头已经在开头了，请往后点到真正的第一个头鼓上再切');
      return;
    }

    var wasPlaying = !!state.timeline.playing;
    var prevTr = idx > 0 && state.plan.transitions ? state.plan.transitions[idx - 1] : null;
    var prevLeftPs = idx > 0 ? songs[idx - 1] : null;
    pushUndo('切掉第 ' + (idx + 1) + ' 首开头杂音/干声');
    sg.trimStart = newStart;
    sg.trimInLabel = '切头(' + fmtTimeDec(newStart) + ')';
    // 锁定上一处接缝 64/32 拍不被回声覆写，让切干净的头鼓直接锁死上一首底鼓！
    if (prevTr && prevLeftPs) {
      var keepBeats = (prevTr.beats >= 16 && prevTr.resolvedKind !== 'echoOut') ? prevTr.beats : 64;
      lockTransitionOverride(prevLeftPs, ps, keepBeats, prevTr);
    }
    webAudio.phaseCache = Object.create(null);

    replan(false).then(function () {
      var updatedPs = findPlannedSongById(sg.id);
      var jumpTl = updatedPs ? updatedPs.timelineStart : 0;
      state.timeline.playheadSec = jumpTl;
      state.timeline.selectedAnchorSec = null;
      state.timeline.selectedAnchorSongIdx = -1;
      updateTransportUI();
      drawPlaylistCanvas();
      if (wasPlaying) playFromTimeline(Math.max(0, jumpTl - 1.5));
      showToast('已切掉开头前面部分，第 ' + (idx + 1) + ' 首现从 ' + fmtTimeDec(newStart) + ' 起鼓接歌（底鼓已自动锁相；点「整首」可恢复）');
    });
  }

  function appendAnalyzedSongs(analyzedList, errors) {
    var wasEmptyOrSingle = state.songs.length < 2;
    var existing = {};
    for (var i = 0; i < state.songs.length; i++) existing[state.songs[i].path] = true;
    var added = 0, dup = 0;
    for (var j = 0; j < analyzedList.length; j++) {
      var rec = createSongRecord(analyzedList[j]);
      if (!rec.path) continue;
      if (existing[rec.path]) { dup++; continue; }
      if (state.songs.length >= 30) break;
      existing[rec.path] = true;
      state.songs.push(rec);
      if (!state.selectedSongId) state.selectedSongId = rec.id;
      added++;
    }
    var parts = [];
    if (added) parts.push('加上 ' + added + ' 首');
    if (dup) parts.push('已在歌单 ' + dup + ' 首');
    if (errors && errors.length) {
      var firstErr = errors[0] || {};
      var fname = firstErr.fileName || (firstErr.path ? String(firstErr.path).split(/[\\/]/).pop() : '');
      var reason = firstErr.error || '文件解析失败';
      var errDetail = '读不了 ' + errors.length + ' 首：' + (fname ? (fname + '（' + reason + '）') : reason);
      if (errors.length > 1) errDetail += ' 等';
      parts.push(errDetail);
      showToast(parts.join('，'), { isError: true, durationMs: 9000 });
    } else if (parts.length) {
      showToast(parts.join('，'));
    }
    return replan(false, wasEmptyOrSingle && state.songs.length >= 2);
  }

  function addSongPaths(paths) {
    if (!paths || !paths.length) return;
    var existing = {};
    for (var i = 0; i < state.songs.length; i++) existing[state.songs[i].path] = true;
    var todo = [];
    for (var j = 0; j < paths.length; j++) if (paths[j] && !existing[paths[j]]) todo.push(paths[j]);
    var remain = Math.max(0, 30 - state.songs.length);
    if (!remain) { showToast('最多支持 30 首歌曲'); return; }
    if (!todo.length) { showToast('所选歌曲已在歌单中'); return; }
    var batch = todo.slice(0, remain);
    pushUndo('添加歌曲');
    state.busyText = '分析 ' + batch.length + ' 首歌曲…';
    render();
    apiPost('/api/live/medley/analyze', { paths: batch }).then(function (res) {
      state.busyText = '';
      appendAnalyzedSongs(res.songs || [], res.errors || []);
    }).catch(function (err) {
      state.busyText = '';
      showToast('分析失败：' + (err.message || err));
      render();
    });
  }

  function addSongAssetIds(assetIds) {
    if (!assetIds || !assetIds.length) return;
    var remain = Math.max(0, 30 - state.songs.length);
    if (!remain) { showToast('最多支持 30 首歌曲'); return; }
    var batch = assetIds.slice(0, remain);
    pushUndo('拖入歌曲');
    state.busyText = '分析拖入的 ' + batch.length + ' 首歌曲…';
    render();
    apiPost('/api/live/medley/analyze', { assetIds: batch }).then(function (res) {
      state.busyText = '';
      appendAnalyzedSongs(res.songs || [], res.errors || []);
    }).catch(function (err) {
      state.busyText = '';
      showToast('分析拖入歌曲失败：' + (err.message || err));
      render();
    });
  }

  var nativePickSeq309 = 0;
  function hasNativePick309() {
    return !!(window.__FANYU_NATIVE_PICK309__ && window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.projectFiles);
  }
  function nativePick309(mode, promptText) {
    return new Promise(function (resolve) {
      var reqId = 'mp309_' + Date.now() + '_' + (++nativePickSeq309);
      function onResult(ev) {
        var d = ev && ev.detail;
        if (!d || d.requestId !== reqId) return;
        window.removeEventListener('fanyu:native-pick309', onResult);
        resolve({ cancelled: !!d.cancelled, paths: Array.isArray(d.paths) ? d.paths : [] });
      }
      window.addEventListener('fanyu:native-pick309', onResult);
      window.webkit.messageHandlers.projectFiles.postMessage({
        action: 'pickNativePaths309',
        requestId: reqId,
        mode: mode || 'files',
        prompt: promptText || ''
      });
    });
  }

  function pickNativeFiles() {
    showToast('正在打开选歌窗口（支持多选）…');
    if (hasNativePick309()) {
      nativePick309('files', '选择要串烧的舞曲（可按 Command 多选）').then(function (r) {
        if (r && !r.cancelled && r.paths && r.paths.length) addSongPaths(r.paths);
      }).catch(function (err) { showToast(err.message || '打开选歌窗口失败', { isError: true }); });
      return;
    }
    apiPost('/api/live/medley/pick', { mode: 'files' }).then(function (r) {
      if (r && !r.cancelled) {
        var ps = [];
        if (r.files && r.files.length) for (var i = 0; i < r.files.length; i++) ps.push(r.files[i].path);
        else if (r.paths && r.paths.length) ps = r.paths;
        if (ps.length) addSongPaths(ps);
      }
    }).catch(function (err) { showToast(err.message || '打开选歌窗口失败', { isError: true }); });
  }

  function pickNativeFolder() {
    if (hasNativePick309()) {
      showToast('请在系统窗口选择歌曲文件夹…');
      nativePick309('folder', '选择包含舞曲的文件夹').then(function (r) {
        if (!r || r.cancelled || !r.paths || !r.paths[0]) return;
        return apiPost('/api/live/medley/scan-folder', { folderPath: r.paths[0] }).then(function (scan) {
          if (scan && scan.files && scan.files.length) {
            var ps = [];
            for (var i = 0; i < scan.files.length; i++) ps.push(scan.files[i].path);
            addSongPaths(ps);
          } else {
            showToast('该文件夹内没有找到支持的舞曲文件', { isError: true, durationMs: 6000 });
          }
        });
      }).catch(function (err) { showToast(err.message || '打开文件夹失败', { isError: true }); });
      return;
    }
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.projectFiles) {
      medleyFolderPendingUntil = Date.now() + 180000;
      showToast('请在系统窗口选择歌曲文件夹…');
      window.webkit.messageHandlers.projectFiles.postMessage({ action: 'importMediaFolder' });
      return;
    }
    showToast('正在打开文件夹选择窗口…');
    apiPost('/api/live/medley/pick', { mode: 'folder' }).then(function (r) {
      if (r && !r.cancelled && r.files && r.files.length) {
        var ps = [];
        for (var i = 0; i < r.files.length; i++) ps.push(r.files[i].path);
        addSongPaths(ps);
      }
    }).catch(function (err) { showToast(err.message || '打开文件夹失败', { isError: true }); });
  }

  // ===== 播放调度：优先 WebAudio 0ms 零延迟连播，未缓冲完自动无缝兜底 =====
  function ensureFallbackAudio() {
    if (!audioEl) {
      audioEl = document.createElement('audio');
      audioEl.style.display = 'none';
      document.body.appendChild(audioEl);
      audioEl.addEventListener('ended', function () {
        if (state.timeline.queueAll && state.plan && state.plan.transitions) {
          var nextIdx = state.timeline.queueIdx + 1;
          if (nextIdx < state.plan.transitions.length) { auditionSeam(nextIdx, true); return; }
        }
        state.timeline.playing = false;
        state.timeline.queueAll = false;
        state.timeline.queueIdx = -1;
        stopPlayRaf();
        updateTransportUI();
      });
      audioEl.addEventListener('pause', function () { state.timeline.playing = false; stopPlayRaf(); updateTransportUI(); });
      audioEl.addEventListener('play', function () { state.timeline.playing = true; startPlayRaf(); updateTransportUI(); });
    }
    return audioEl;
  }

  function stopPlayRaf() { if (playRafId) { cancelAnimationFrame(playRafId); playRafId = 0; } }

  function startPlayRaf() {
    stopPlayRaf();
    function tick() {
      if (!state.timeline.playing) return;
      if (webAudio.playing && webAudio.ctx) {
        var audioLat = Number(webAudio.ctx.outputLatency || webAudio.ctx.baseLatency || 0);
        if (!Number.isFinite(audioLat) || audioLat < 0 || audioLat > 0.18) audioLat = 0;
        var curT = webAudio.startedAtTimeline + Math.max(0, webAudio.ctx.currentTime - webAudio.startedAtCtx - audioLat);
        state.timeline.playheadSec = curT;
        if (curT >= webAudio.stopLimitTimeline - 0.03) {
          var cb = webAudio.onEndedCb;
          stopWebAudio();
          state.timeline.playing = false;
          updateTransportUI();
          drawPlaylistCanvas();
          if (cb) cb();
          return;
        }
      } else if (audioEl) {
        state.timeline.playheadSec = state.timeline.audioBaseTimelineSec + (Number(audioEl.currentTime) || 0);
      }
      if (state.plan && state.plan.songs && state.plan.songs.length) {
        var curFocusIdx = getFocusSongIndex(state.plan.songs);
        if (curFocusIdx !== lastPreloadFocusIdx) {
          preloadAllSongsInBackground();
        }
      }
      updateTransportUI();
      updateVuMeterUI();
      drawPlaylistCanvas();
      playRafId = requestAnimationFrame(tick);
    }
    playRafId = requestAnimationFrame(tick);
  }

  function stopPlayback() {
    playReqSeq++;
    stopWebAudio();
    state.timeline.playing = false;
    state.timeline.queueAll = false;
    state.timeline.queueIdx = -1;
    stopPlayRaf();
    if (audioEl) { try { audioEl.pause(); } catch (e) {} }
    updateTransportUI();
    updateVuMeterUI();
  }

  function playFromTimeline(timelineSec) {
    if (!state.songs.length || !state.plan) return;
    var sec = clamp(Number(timelineSec) || 0, 0, Math.max(0, (state.plan.totalDuration || 0) - 0.2));
    playReqSeq++;
    state.timeline.playheadSec = sec;
    state.timeline.queueAll = false;

    // 优先走浏览器 WebAudio 零延迟全曲实时连播！
    if (startWebAudioMix(sec, null)) {
      preloadAllSongsInBackground();
      return;
    }

    // 兜底：若刚拖进来还没解码完成，先用后端极速流播放并同步继续后台预解码
    preloadAllSongsInBackground();
    var reqId = ++playReqSeq;
    state.timeline.audioMode = 'timeline';
    updateTransportUI();
    drawPlaylistCanvas();
    apiPost('/api/live/medley/timeline-play', {
      songs: state.songs, options: state.options, transitions: getTransitionOverridesList(),
      timelineSec: sec, durationSec: 28
    }).then(function (res) {
      if (reqId !== playReqSeq) return;
      var au = ensureFallbackAudio();
      state.timeline.audioBaseTimelineSec = Number(res.timelineStart) || sec;
      au.src = res.url;
      au.currentTime = 0;
      au.play().catch(function () {});
    }).catch(function (err) {
      if (reqId !== playReqSeq) return;
      showToast('播放失败：' + (err.message || err));
    });
  }

  function togglePlayPause() {
    if (!state.plan || !state.songs.length) return;
    if (state.timeline.playing) {
      stopPlayback();
      return;
    }
    playFromTimeline(state.timeline.playheadSec);
  }

  function auditionSeam(idx, isQueueAll) {
    if (!state.plan || !state.plan.transitions || idx < 0 || idx >= state.plan.transitions.length) {
      showToast('没有可试听的转场');
      return;
    }
    var tr = state.plan.transitions[idx];
    state.selectedTransIdx = idx;
    state.timeline.queueAll = !!isQueueAll;
    state.timeline.queueIdx = isQueueAll ? idx : -1;
    var fromT = Math.max(0, (tr.timelineStart || 0) - 3.5);
    var toT = Math.min(state.plan.totalDuration || 9999, (tr.timelineEnd || 0) + 3.5);
    showToast('试听第 ' + (idx + 1) + ' 处：' + (KIND_LABEL[tr.resolvedKind] || tr.resolvedKind) + ' · ' + fmtBars(tr.beats));
    focusTimelineOnSec((tr.timelineStart || 0) + (tr.mixDurationSec || 0) * 0.5, true);

    var nextFn = isQueueAll ? function () {
      if (idx + 1 < state.plan.transitions.length) auditionSeam(idx + 1, true);
    } : null;

    if (startWebAudioMix(fromT, toT, nextFn)) {
      return;
    }

    var reqId = ++playReqSeq;
    state.timeline.audioMode = 'seam';
    apiPost('/api/live/medley/audition', {
      songs: state.songs, options: state.options, transitions: getTransitionOverridesList(),
      transitionIndex: idx, preSec: 3.5, postSec: 3.5
    }).then(function (res) {
      if (reqId !== playReqSeq) return;
      var au = ensureFallbackAudio();
      state.timeline.audioBaseTimelineSec = Math.max(0, (tr.timelineStart || 0) - (Number(res.preSec) || 3.5));
      state.timeline.playheadSec = state.timeline.audioBaseTimelineSec;
      au.src = res.url;
      au.currentTime = 0;
      au.play().catch(function () {});
    }).catch(function (err) {
      if (reqId !== playReqSeq) return;
      showToast('试听失败：' + (err.message || err));
    });
  }

  function updateTransportUI() {
    if (!rootEl) return;
    var playBtn = rootEl.querySelector('#flPlayBtn');
    if (playBtn) {
      playBtn.textContent = state.timeline.playing ? '⏸' : '▶';
      playBtn.classList.toggle('is-playing', state.timeline.playing);
    }
    var lcdTime = rootEl.querySelector('#flLcdTime');
    var lcdTotal = rootEl.querySelector('#flLcdTotal');
    var total = (state.plan && state.plan.totalDuration) || 0;
    var cur = clamp(state.timeline.playheadSec, 0, total);
    if (lcdTime) lcdTime.textContent = state.timeline.countdown ? ('-' + fmtTimeDec(Math.max(0, total - cur))) : fmtTimeDec(cur);
    if (lcdTotal) lcdTotal.textContent = '/ ' + fmtTime(total);
  }

  function mutateSong(songId, label, fn) {
    var sg = findSongById(songId);
    if (!sg) return;
    pushUndo(label);
    fn(sg);
    replan(false);
  }

  function mutateTransition(idx, label, fn) {
    if (!state.plan || !state.plan.transitions || !state.plan.transitions[idx]) return;
    var tr = state.plan.transitions[idx];
    var pk = pairKey(tr.leftId, tr.rightId);
    pushUndo(label);
    var ov = state.transitionOverrides[pk] ? Object.assign({}, state.transitionOverrides[pk]) : {
      leftId: tr.leftId, rightId: tr.rightId, kind: tr.kind, beats: tr.beats, bars: tr.bars, swap: tr.swap, locked: tr.locked
    };
    fn(ov, tr);
    state.transitionOverrides[pk] = ov;
    replan(false);
  }

  function nudgeSeamPosition(idx, deltaBeats) {
    if (!state.plan || !state.plan.transitions || !state.plan.transitions[idx]) return;
    var tr = state.plan.transitions[idx];
    var leftSong = findSongById(tr.leftId), leftPs = findPlannedSongById(tr.leftId);
    if (!leftSong || !leftPs) return;
    var dBeats = Number(deltaBeats) || 0;
    if (!dBeats) return;
    pushUndo('接歌位置微调 (' + (dBeats > 0 ? '+' : '') + dBeats + '拍)');
    var nextEnd = clamp(leftPs.trimEnd + dBeats * leftPs.beatSec, leftPs.trimStart + leftPs.barSec * 4, leftPs.duration);
    leftSong.trimEnd = Number(nextEnd.toFixed(3));
    leftSong.trimOutLabel = '微调' + (dBeats > 0 ? '+' : '') + dBeats + '拍';
    if (Math.abs(dBeats) % 2 === 1) {
      var pk = pairKey(tr.leftId, tr.rightId);
      var ov = state.transitionOverrides[pk] ? Object.assign({}, state.transitionOverrides[pk]) : {
        leftId: tr.leftId, rightId: tr.rightId, kind: tr.kind, beats: tr.beats, bars: tr.bars, swap: tr.swap, locked: tr.locked
      };
      ov.manualBeatNudge = true;
      state.transitionOverrides[pk] = ov;
    }
    replan(false).then(function () {
      showToast('第 ' + (idx + 2) + ' 首歌已' + (dBeats < 0 ? '提前 ' : '延后 ') + Math.abs(dBeats) + ' 拍（底鼓自动锁相完成）');
    });
  }

  function setTransitionBeats(idx, targetBeats) {
    if (!state.plan || !state.plan.transitions || !state.plan.transitions[idx]) return;
    var tr = state.plan.transitions[idx];
    var nextBeats = clamp(Math.round(Number(targetBeats) || 0), 0, 128);
    if (nextBeats === tr.beats) return;
    var leftSong = findSongById(tr.leftId), leftPs = findPlannedSongById(tr.leftId);
    pushUndo('切换混音拍数 (' + nextBeats + '拍)');
    var pk = pairKey(tr.leftId, tr.rightId);
    var ov = state.transitionOverrides[pk] ? Object.assign({}, state.transitionOverrides[pk]) : {
      leftId: tr.leftId, rightId: tr.rightId, kind: tr.kind, beats: tr.beats, swap: tr.swap, locked: tr.locked
    };
    ov.beats = nextBeats;
    ov.bars = Number((nextBeats / 4).toFixed(2));
    if (nextBeats === 0) ov.kind = 'none';
    else if (ov.kind === 'none') ov.kind = 'bassSwap';
    state.transitionOverrides[pk] = ov;

    // 锚定已对齐的混音起点（第 1 拍不动），只延展或收短第 1 首出歌尾，避免把刚对好的 32 拍段落第 1 拍扯歪！
    if (leftSong && leftPs) {
      var curMixSrc = tr.leftMixSrcSec || (tr.beats * leftPs.beatSec);
      var mixStartSrc = Math.max(leftPs.trimStart, leftPs.trimEnd - curMixSrc);
      var newEnd = clamp(mixStartSrc + nextBeats * leftPs.beatSec, leftPs.trimStart + leftPs.barSec * 4, leftPs.duration);
      leftSong.trimEnd = Number(newEnd.toFixed(3));
    }
    replan(false);
  }

  function adjustTransitionBeats(idx, deltaBeats) {
    if (!state.plan || !state.plan.transitions || !state.plan.transitions[idx]) return;
    var tr = state.plan.transitions[idx];
    var nextBeats = clamp((Number(tr.beats) || 0) + deltaBeats, 0, 128);
    if (nextBeats === tr.beats) return;
    var leftSong = findSongById(tr.leftId), rightSong = findSongById(tr.rightId);
    var leftPs = findPlannedSongById(tr.leftId), rightPs = findPlannedSongById(tr.rightId);
    pushUndo('调整混音框长度');
    var pk = pairKey(tr.leftId, tr.rightId);
    var ov = state.transitionOverrides[pk] ? Object.assign({}, state.transitionOverrides[pk]) : {
      leftId: tr.leftId, rightId: tr.rightId, kind: tr.kind, beats: tr.beats, swap: tr.swap, locked: tr.locked
    };
    ov.beats = nextBeats;
    ov.bars = Number((nextBeats / 4).toFixed(2));
    if (nextBeats === 0) ov.kind = 'none';
    else if (ov.kind === 'none') ov.kind = 'bassSwap';
    state.transitionOverrides[pk] = ov;

    var halfBeats = deltaBeats * 0.5;
    if (leftSong && leftPs && rightSong && rightPs) {
      leftSong.trimEnd = Number(clamp(leftPs.trimEnd + halfBeats * leftPs.beatSec, leftPs.trimStart + leftPs.barSec * 4, leftPs.duration).toFixed(3));
      rightSong.trimStart = Number(clamp(rightPs.trimStart - halfBeats * rightPs.beatSec, 0, Math.max(0, rightPs.trimEnd - rightPs.barSec * 4)).toFixed(3));
    }
    replan(false);
  }

  // ===== 单曲全曲缩略定位条绘制（26px，一眼看清全曲与当前用到区间） =====
  function drawMiniOverview() {
    if (!rootEl || !state.selectedSongId) return;
    var canvas = rootEl.querySelector('#flMiniWaveCanvas');
    if (!canvas) return;
    var sg = findSongById(state.selectedSongId);
    var ps = findPlannedSongById(state.selectedSongId);
    if (!sg || !ps) return;
    var rect = canvas.getBoundingClientRect();
    var w = Math.max(120, Math.floor(rect.width)), h = Math.max(20, Math.floor(rect.height));
    var dpr = window.devicePixelRatio || 1;
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#15191e';
    ctx.fillRect(0, 0, w, h);

    var dur = Math.max(1, ps.duration || 1);
    var inX = (ps.trimStart / dur) * w;
    var outX = (ps.trimEnd / dur) * w;

    // 亮区（用到区间）
    ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
    ctx.fillRect(inX, 0, Math.max(2, outX - inX), h);

    var wf = (sg.analysis && sg.analysis.structure && sg.analysis.structure.waveform) || [];
    if (wf.length) {
      var mid = h * 0.5;
      for (var x = 0; x < w; x += 2) {
        var wi = clamp(Math.floor((x / w) * wf.length), 0, wf.length - 1);
        var amp = Math.max(1.5, (wf[wi] / 100) * (h * 0.44));
        var inside = x >= inX && x <= outX;
        ctx.fillStyle = inside ? '#94a3b8' : '#3b4450';
        ctx.fillRect(x, mid - amp, 1.5, amp * 2);
      }
    }
    // 左右进出点指示线
    ctx.fillStyle = '#2dd4bf';
    ctx.fillRect(Math.round(inX), 0, 2, h);
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(Math.round(outX) - 2, 0, 2, h);
  }

  // ===== FL Playlist 单一大画布绘制（含音量包络折线） =====
  function getLaneMetrics(h) {
    var rulerH = 26, pad = 6;
    var usable = Math.max(120, h - rulerH - pad * 2);
    var gap = 8;
    var trackH = Math.floor((usable - gap) / 2);
    return { rulerH: rulerH, trackH: trackH, laneY: [rulerH + pad, rulerH + pad + trackH + gap] };
  }

  function dbToLaneY(db, y0, trackH) {
    // 顶部留 20px 给标题条；+6dB 在顶，-18dB 在底，0dB 约在 1/4 偏上处
    var top = y0 + 24;
    var bot = y0 + trackH - 6;
    var ratio = clamp((6 - db) / 24, 0, 1);
    return top + ratio * Math.max(10, bot - top);
  }

  function laneYToDb(y, y0, trackH) {
    var top = y0 + 24;
    var bot = y0 + trackH - 6;
    var ratio = clamp((y - top) / Math.max(10, bot - top), 0, 1);
    return Number((6 - ratio * 24).toFixed(1));
  }

  var plStaticCache = { canvas: null, key: '' };

  function buildPlaylistStaticCacheKey(scrollX, vpW, h, dpr, pps) {
    var songs = (state.plan && state.plan.songs) || [];
    var trs = (state.plan && state.plan.transitions) || [];
    var sig = songs.length + ':' + trs.length + ':' + (state.plan ? Number(state.plan.totalDuration || 0).toFixed(3) : '0');
    for (var i = 0; i < songs.length; i++) {
      var s = songs[i];
      var sg = findSongById(s.id);
      var vpLen = (sg && sg.volumePoints) ? sg.volumePoints.length : 0;
      sig += '|' + s.id + ',' + Number(s.timelineStart || 0).toFixed(3) + ',' + Number(s.trimStart || 0).toFixed(3) + ',' + Number(s.trimEnd || 0).toFixed(3) + ',' + Number(s.tempoRatio || 1).toFixed(4) + ',' + Number(s.firstBeat || 0).toFixed(4) + ',' + vpLen;
    }
    for (var ti = 0; ti < trs.length; ti++) {
      var tr = trs[ti];
      sig += '#' + Number(tr.timelineStart || 0).toFixed(3) + ',' + Number(tr.mixDurationSec || 0).toFixed(3) + ',' + Number(tr.swap || 0.5).toFixed(3);
    }
    return [
      Math.round(scrollX), Math.round(vpW), Math.round(h), dpr, pps.toFixed(3),
      state.selectedSongId || '', state.manualBeatMode ? 1 : 0,
      webAudio.visualRev || 0, sig
    ].join(';');
  }

  function drawPlaylistCanvas() {
    if (!rootEl) return;
    var canvas = rootEl.querySelector('#flPlCanvas');
    var wrap = rootEl.querySelector('#flPlWrap');
    var vp = rootEl.querySelector('#flPlViewport');
    if (!canvas || !wrap || !vp) return;

    var totalDur = state.plan && state.plan.totalDuration ? Math.max(15, state.plan.totalDuration) : 60;
    var pps = state.timeline.pps;
    var vpW = Math.max(400, vp.clientWidth);
    var w = Math.max(vpW, Math.ceil(totalDur * pps) + 120);
    var h = Math.max(220, vp.clientHeight || 340);
    wrap.style.width = w + 'px';

    // 视口虚拟化画布：画布宽度永远锁定为可见视口 vpW（<4MB 显存），即使 30 首歌放大到 120px/s 也 60fps 零卡死！
    var scrollX = Math.max(0, vp.scrollLeft || 0);
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var cwPix = Math.round(vpW * dpr);
    var chPix = Math.round(h * dpr);
    if (canvas.width !== cwPix || canvas.height !== chPix) { canvas.width = cwPix; canvas.height = chPix; }
    canvas.style.width = vpW + 'px';
    var mainCtx = canvas.getContext('2d');

    var cacheKey = buildPlaylistStaticCacheKey(scrollX, vpW, h, dpr, pps);
    if (!plStaticCache.canvas) plStaticCache.canvas = document.createElement('canvas');
    if (plStaticCache.canvas.width !== cwPix || plStaticCache.canvas.height !== chPix) {
      plStaticCache.canvas.width = cwPix;
      plStaticCache.canvas.height = chPix;
      plStaticCache.key = '';
    }

    if (plStaticCache.key !== cacheKey) {
      plStaticCache.key = cacheKey;
      var ctx = plStaticCache.canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, -scrollX * dpr, 0);

      var lm = getLaneMetrics(h);
      ctx.fillStyle = '#1b2026';
      ctx.fillRect(scrollX, 0, vpW + 2, h);

      // 仅绘制可见视口内的网格明暗交替
      var refBpm = (state.plan && state.plan.targetBpm) || 128;
      var barPx = (60 / refBpm) * 4 * pps;
      var groupBars = barPx < 10 ? 16 : (barPx < 24 ? 8 : 4);
      var groupPx = barPx * groupBars;
      if (groupPx >= 18) {
        var gStart = Math.max(0, Math.floor(scrollX / groupPx));
        var gEnd = Math.ceil((scrollX + vpW) / groupPx);
        for (var g = gStart; g <= gEnd; g++) {
          var gx = g * groupPx;
          if (g % 2 === 1) { ctx.fillStyle = 'rgba(255,255,255,0.022)'; ctx.fillRect(gx, lm.rulerH, groupPx, h - lm.rulerH); }
          ctx.strokeStyle = 'rgba(255,255,255,0.06)';
          ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(Math.round(gx) + 0.5, lm.rulerH); ctx.lineTo(Math.round(gx) + 0.5, h); ctx.stroke();
        }
      }

      ctx.fillStyle = 'rgba(0,0,0,0.14)';
      ctx.fillRect(scrollX, lm.laneY[0], vpW + 2, lm.trackH);
      ctx.fillRect(scrollX, lm.laneY[1], vpW + 2, lm.trackH);

      // 仅绘制可见视口内的时间标尺
      ctx.fillStyle = '#262d35';
      ctx.fillRect(scrollX, 0, vpW + 2, lm.rulerH);
      ctx.strokeStyle = '#14181d';
      ctx.beginPath(); ctx.moveTo(scrollX, lm.rulerH - 0.5); ctx.lineTo(scrollX + vpW + 2, lm.rulerH - 0.5); ctx.stroke();

      var stepSec = pps >= 50 ? 2 : (pps >= 26 ? 4 : (pps >= 12 ? 10 : (pps >= 5 ? 20 : 60)));
      ctx.fillStyle = '#94a3b8';
      ctx.font = '10px "SF Mono", Menlo, monospace';
      var tsStart = Math.max(0, Math.floor((scrollX / pps) / stepSec) * stepSec);
      var tsEnd = Math.min(totalDur + stepSec, Math.ceil(((scrollX + vpW) / pps) / stepSec) * stepSec + stepSec);
      for (var ts = tsStart; ts <= tsEnd; ts += stepSec) {
        var tx = Math.round(ts * pps) + 0.5;
        ctx.strokeStyle = '#3e4754';
        ctx.beginPath(); ctx.moveTo(tx, 16); ctx.lineTo(tx, lm.rulerH); ctx.stroke();
        ctx.fillText(fmtTime(ts), tx + 4, 14);
      }

      if (!state.plan || !state.plan.songs || !state.plan.songs.length) {
        ctx.fillStyle = '#64748b';
        ctx.font = '14px -apple-system, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('在左侧添加 2～30 首舞曲，这里铺开 FL 双轨大波形（拖混音框移接点 · 双击画音量包络 · 点标尺 0 延迟连播）', scrollX + vpW * 0.5, h * 0.52);
        ctx.textAlign = 'left';
      } else {
        var songs = state.plan.songs;
        var transitions = state.plan.transitions || [];
        var visStartPx = Math.max(0, Math.floor(scrollX - 40));
        var visEndPx = Math.min(w, Math.ceil(scrollX + vpW + 40));

        for (var i = 0; i < songs.length; i++) {
          var ps = songs[i];
          var x0 = ps.timelineStart * pps;
          var cw = Math.max(12, ps.playDuration * pps);
          if (x0 + cw < visStartPx || x0 > visEndPx) continue;
          var sg = findSongById(ps.id);
          var readyRec = getReadyAudioRec(ps, i);
          var bakedRatio = (readyRec && readyRec.bakedRatio) ? readyRec.bakedRatio : 1.0;
          var phaseShiftBuf = (webAudio.trackPhaseOffsetsBuf && typeof webAudio.trackPhaseOffsetsBuf[i] === 'number') ? webAudio.trackPhaseOffsetsBuf[i] : 0;
          var phaseShiftSrc = phaseShiftBuf * bakedRatio;

          var lane = i % 2;
          var y0 = lm.laneY[lane];
          var isSel = ps.id === state.selectedSongId;
          var isLaneA = lane === 0;
          var accent = isLaneA ? '#f59e0b' : '#2dd4bf';
          var headerBg = isLaneA ? (isSel ? 'rgba(245,158,11,0.34)' : 'rgba(245,158,11,0.20)') : (isSel ? 'rgba(45,212,191,0.32)' : 'rgba(45,212,191,0.18)');

          ctx.fillStyle = isSel ? '#262e38' : '#20262e';
          ctx.fillRect(x0, y0, cw, lm.trackH);
          ctx.fillStyle = headerBg;
          ctx.fillRect(x0, y0, cw, 20);
          ctx.strokeStyle = isSel ? accent : (isLaneA ? 'rgba(245,158,11,0.45)' : 'rgba(45,212,191,0.42)');
          ctx.lineWidth = isSel ? 1.5 : 1;
          ctx.strokeRect(x0 + 0.5, y0 + 0.5, cw - 1, lm.trackH - 1);

          // 32 拍（8 小节）DJ 大段落第 1 拍高亮磁吸线 + 4 拍小节线 + 深放大单拍鼓点网格线（同步加上锁相偏移 phaseShiftSrc！）
          if (ps.barSec > 0.3) {
            var phraseOff = Number(ps.phraseOffsetBars) || 0;
            var phraseSec = ps.barSec * 8;
            var phrasePx = (phraseSec / ps.tempoRatio) * pps;
            var barPxSong = (ps.barSec / ps.tempoRatio) * pps;
            var beatPxSong = (ps.beatSec / ps.tempoRatio) * pps;
            var effTrimStart = ps.trimStart + phaseShiftSrc;
            var effTrimEnd = ps.trimEnd + phaseShiftSrc;

            if (beatPxSong >= 14) {
              var startBeatIdx = Math.ceil((effTrimStart - ps.firstBeat) / ps.beatSec);
              ctx.strokeStyle = 'rgba(255,255,255,0.05)';
              ctx.lineWidth = 1;
              for (var btI = startBeatIdx; ; btI++) {
                var btSrc = ps.firstBeat + btI * ps.beatSec;
                if (btSrc > effTrimEnd) break;
                var btx = Math.round(x0 + ((btSrc - effTrimStart) / ps.tempoRatio) * pps) + 0.5;
                if (btx < visStartPx) continue;
                if (btx > visEndPx) break;
                ctx.beginPath(); ctx.moveTo(btx, y0 + 20); ctx.lineTo(btx, y0 + lm.trackH); ctx.stroke();
              }
            }

            if (barPxSong >= 12) {
              var startBarIdx = Math.ceil((effTrimStart - ps.firstBeat) / ps.barSec);
              ctx.strokeStyle = state.manualBeatMode && isSel ? 'rgba(251,191,36,0.42)' : 'rgba(255,255,255,0.09)';
              ctx.lineWidth = 1;
              for (var bIdx = startBarIdx; ; bIdx++) {
                var bSrc = ps.firstBeat + bIdx * ps.barSec;
                if (bSrc > effTrimEnd) break;
                var bx = Math.round(x0 + ((bSrc - effTrimStart) / ps.tempoRatio) * pps) + 0.5;
                if (bx < visStartPx) continue;
                if (bx > visEndPx) break;
                ctx.beginPath(); ctx.moveTo(bx, y0 + 20); ctx.lineTo(bx, y0 + lm.trackH); ctx.stroke();
              }
            }

            if (phrasePx >= 28) {
              var midSongSrc = ps.trimStart + (ps.duration - ps.trimStart) * 0.48;
              var phraseBaseFwd = ps.firstBeat + phraseOff * ps.barSec;
              var tailAnchor = Number.isFinite(Number(ps.tailAnchorSec)) && ps.tailAnchorSec > midSongSrc ? Number(ps.tailAnchorSec) : ps.duration;
              ctx.strokeStyle = isLaneA ? 'rgba(251,191,36,0.34)' : 'rgba(45,212,191,0.34)';
              ctx.lineWidth = 1;
              ctx.font = '600 9px "SF Mono", Menlo, monospace';

              // 前半段：从开头正数 32 拍段落第 1 拍（P1·1拍, P2·1拍...）
              var startPIdx = Math.ceil((effTrimStart - phraseBaseFwd) / phraseSec);
              for (var pIdx = startPIdx; ; pIdx++) {
                var pSrc = phraseBaseFwd + pIdx * phraseSec;
                if (pSrc > Math.min(effTrimEnd, midSongSrc)) break;
                var pxx = Math.round(x0 + ((pSrc - effTrimStart) / ps.tempoRatio) * pps) + 0.5;
                if (pxx < visStartPx) continue;
                if (pxx > visEndPx) break;
                ctx.beginPath(); ctx.moveTo(pxx, y0 + 20); ctx.lineTo(pxx, y0 + lm.trackH); ctx.stroke();
                if (phrasePx >= 52 && pIdx >= 0) {
                  ctx.fillStyle = isLaneA ? 'rgba(253,224,71,0.72)' : 'rgba(94,234,212,0.72)';
                  ctx.fillText('P' + (pIdx + 1) + '·1拍', pxx + 3, y0 + lm.trackH - 5);
                }
              }

              // 后半段（接歌区）：严格从结尾最后头鼓往前倒数 32 拍第 1 拍（尾-2段·1拍、尾-3段·1拍...，彻底解决中段插拍导致后半段错拍！）
              ctx.strokeStyle = isLaneA ? 'rgba(251,191,36,0.44)' : 'rgba(45,212,191,0.44)';
              var maxTailSteps = Math.ceil((tailAnchor - Math.max(effTrimStart, midSongSrc)) / phraseSec);
              for (var tStep = maxTailSteps; tStep >= 0; tStep--) {
                var tSrc = tailAnchor - tStep * phraseSec;
                if (tSrc <= Math.max(effTrimStart, midSongSrc) || tSrc > effTrimEnd) continue;
                var txx = Math.round(x0 + ((tSrc - effTrimStart) / ps.tempoRatio) * pps) + 0.5;
                if (txx < visStartPx) continue;
                if (txx > visEndPx) break;
                ctx.beginPath(); ctx.moveTo(txx, y0 + 20); ctx.lineTo(txx, y0 + lm.trackH); ctx.stroke();
                if (phrasePx >= 52 && tStep > 0) {
                  ctx.fillStyle = isLaneA ? 'rgba(253,224,71,0.85)' : 'rgba(94,234,212,0.85)';
                  ctx.fillText('尾-' + tStep + '段·1拍', txx + 3, y0 + lm.trackH - 5);
                }
              }
            }
          }

          // 人声紫色底纹
          var voices = ps.voiceSegments || [];
          ctx.fillStyle = 'rgba(167,139,250,0.14)';
          for (var vi = 0; vi < voices.length; vi++) {
            var vs = Math.max(ps.trimStart, voices[vi][0]), ve = Math.min(ps.trimEnd, voices[vi][1]);
            if (ve <= vs) continue;
            ctx.fillRect(x0 + ((vs - ps.trimStart - phaseShiftSrc) / ps.tempoRatio) * pps, y0 + 20, ((ve - vs) / ps.tempoRatio) * pps, lm.trackH - 20);
          }

          // 歌曲结构段落视觉标签
          var secs = ps.sections || [];
          if (secs.length) {
            var secPalette = {
              intro: { bg: 'rgba(45,212,191,0.22)', fg: '#5eead4' },
              verse: { bg: 'rgba(96,165,250,0.20)', fg: '#93c5fd' },
              chorus: { bg: 'rgba(245,158,11,0.26)', fg: '#fcd34d' },
              drop: { bg: 'rgba(244,63,94,0.26)', fg: '#fda4af' },
              outro: { bg: 'rgba(167,139,250,0.22)', fg: '#c4b5fd' }
            };
            ctx.font = '600 9px -apple-system, sans-serif';
            for (var si = 0; si < secs.length; si++) {
              var sc = secs[si];
              var ss = Math.max(ps.trimStart, Number(sc.start) || 0);
              var se = Math.min(ps.trimEnd, Number(sc.end) || 0);
              if (se <= ss) continue;
              var sx = x0 + ((ss - ps.trimStart - phaseShiftSrc) / ps.tempoRatio) * pps;
              var sw = ((se - ss) / ps.tempoRatio) * pps;
              if (sx + sw < visStartPx || sx > visEndPx || sw < 14) continue;
              var pal = secPalette[sc.type] || secPalette.verse;
              ctx.fillStyle = pal.bg;
              ctx.fillRect(sx, y0 + 20, Math.max(2, sw - 1), 13);
              if (sw >= 26) {
                ctx.fillStyle = pal.fg;
                ctx.fillText(String(sc.label || sc.type || ''), sx + 4, y0 + 30);
              }
            }
          }

          // 1:1 FL Studio 级真音频波形（优先直接采样已解码的 44.1kHz AudioBuffer + 精确同源 phaseShiftBuf，音画 0.0ms 合一！）
          var waveTop = y0 + 22, waveH = Math.max(24, lm.trackH - 26);
          var waveMid = waveTop + waveH * 0.5, waveAmp = waveH * 0.46;
          var drawStart = Math.max(visStartPx, Math.floor(x0 + 1));
          var drawEnd = Math.min(visEndPx, Math.floor(x0 + cw - 1));

          if (readyRec && readyRec.buffer && drawEnd > drawStart) {
            var aBuf = readyRec.buffer;
            var sr = aBuf.sampleRate || 44100;
            var ch0 = aBuf.getChannelData(0);
            var ch1 = aBuf.numberOfChannels > 1 ? aBuf.getChannelData(1) : ch0;
            var totalSmps = ch0.length;
            var pxStep = pps >= 18 ? 1 : 2;
            var barW = pps >= 18 ? 1 : 1.5;

            for (var px = drawStart; px < drawEnd; px += pxStep) {
              var tl0 = px / pps;
              var tl1 = (px + pxStep) / pps;
              var bSec0 = computeTrackBufSecAtTimeline(ps, i, tl0, transitions, readyRec) + phaseShiftBuf;
              var bSec1 = computeTrackBufSecAtTimeline(ps, i, tl1, transitions, readyRec) + phaseShiftBuf;
              var idx0 = clamp(Math.floor(bSec0 * sr), 0, totalSmps - 1);
              var idx1 = clamp(Math.ceil(bSec1 * sr), idx0 + 1, totalSmps);
              var span = idx1 - idx0;
              var stride = Math.max(1, Math.floor(span / 64));

              var maxPos = 0, minNeg = 0, sumSq = 0, hiSum = 0, loSum = 0, cnt = 0;
              var prevM = 0.5 * (ch0[idx0] + ch1[idx0]);
              var lp = prevM;
              for (var sIdx = idx0; sIdx < idx1; sIdx += stride) {
                var m = 0.5 * (ch0[sIdx] + ch1[sIdx]);
                if (m > maxPos) maxPos = m;
                if (m < minNeg) minNeg = m;
                sumSq += m * m;
                // 轻量实时单步频带分离：低通平滑 -> 底鼓暖橙；一阶差分 -> 军鼓/踩镲亮蓝；中段 -> 人声青绿
                lp += 0.14 * (m - lp);
                loSum += Math.abs(lp);
                hiSum += Math.abs(m - prevM);
                prevM = m;
                cnt++;
              }
              var peak = Math.max(maxPos, -minNeg);
              if (peak < 0.012) continue;

              var rms = Math.sqrt(sumSq / Math.max(1, cnt));
              var loE = loSum / Math.max(1, cnt);
              var hiE = (hiSum / Math.max(1, cnt)) * 1.35;
              var miE = Math.max(0, rms - loE * 0.45 - hiE * 0.35) + rms * 0.35;
              var eSum = loE + miE + hiE + 1e-6;
              var wLo = loE / eSum, wMi = miE / eSum, wHi = hiE / eSum;
              var rCol = Math.round(wLo * 248 + wMi * 52 + wHi * 165);
              var gCol = Math.round(wLo * 148 + wMi * 212 + wHi * 212);
              var bCol = Math.round(wLo * 52 + wMi * 188 + wHi * 252);

              var topH = Math.max(1, Math.min(1, maxPos) * waveAmp);
              var botH = Math.max(1, Math.min(1, -minNeg) * waveAmp);
              // 外层：真实 44.1kHz PCM 精确正负峰值轮廓（放多大都像 FL Studio 一样针尖清晰！）
              ctx.fillStyle = 'rgba(' + rCol + ',' + gCol + ',' + bCol + ',0.78)';
              ctx.fillRect(px, waveMid - topH, barW, topH + botH);
              // 内层：饱满 RMS 能量核（一眼辨认底鼓锤击与停顿）
              var rmsH = Math.max(1, Math.min(1, rms * 1.25) * waveAmp);
              ctx.fillStyle = 'rgba(' + Math.min(255, rCol + 22) + ',' + Math.min(255, gCol + 22) + ',' + Math.min(255, bCol + 22) + ',0.92)';
              ctx.fillRect(px, waveMid - rmsH, barW, rmsH * 2);
            }
          } else {
            // 仅在刚拖入歌单后台 0.5s 解码期间用分析缩略波形过渡（也同步加上锁相偏移）
            var bands = sg ? decodeWaveBands(sg.analysis) : null;
            if (bands && bands.frames > 0 && ps.duration > 0) {
              var bStep = pps >= 38 ? 1 : 2;
              var bW = pps >= 38 ? 1 : 1.5;
              for (var bpx = drawStart; bpx < drawEnd; bpx += bStep) {
                var srcSec = clamp(ps.trimStart + phaseShiftSrc + ((bpx - x0) / pps) * ps.tempoRatio, 0, ps.duration);
                var f0 = clamp(Math.floor(srcSec * bands.fps), 0, bands.frames - 1);
                var f1 = clamp(Math.ceil((srcSec + (bStep / pps) * ps.tempoRatio) * bands.fps), f0 + 1, bands.frames);
                var lo = 0, mi = 0, hi = 0;
                for (var f = f0; f < f1; f++) {
                  var o = f * 3;
                  if (bands.bytes[o] > lo) lo = bands.bytes[o];
                  if (bands.bytes[o + 1] > mi) mi = bands.bytes[o + 1];
                  if (bands.bytes[o + 2] > hi) hi = bands.bytes[o + 2];
                }
                var mag = Math.max(lo, mi, hi) / 255;
                if (mag < 0.02) continue;
                var bh = Math.max(2, mag * waveAmp);
                var sum = lo + mi + hi + 1;
                var r = Math.round((lo / sum) * 245 + (mi / sum) * 56 + (hi / sum) * 147);
                var gr = Math.round((lo / sum) * 145 + (mi / sum) * 206 + (hi / sum) * 197);
                var bl = Math.round((lo / sum) * 58 + (mi / sum) * 185 + (hi / sum) * 250);
                ctx.fillStyle = 'rgba(' + r + ',' + gr + ',' + bl + ',0.78)';
                ctx.fillRect(bpx, waveMid - bh, bW, bh * 2);
              }
            }
          }

          // 音量包络折线
          var vpts = (sg && sg.volumePoints) || [];
          var zeroY = dbToLaneY(0, y0, lm.trackH);
          if (vpts.length) {
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 2;
            ctx.beginPath();
            var firstY = dbToLaneY(vpts[0].db, y0, lm.trackH);
            ctx.moveTo(x0, firstY);
            for (var vpI = 0; vpI < vpts.length; vpI++) {
              var ptX = x0 + ((vpts[vpI].t - ps.trimStart) / ps.tempoRatio) * pps;
              var ptY = dbToLaneY(vpts[vpI].db, y0, lm.trackH);
              ctx.lineTo(clamp(ptX, x0, x0 + cw), ptY);
            }
            ctx.lineTo(x0 + cw, dbToLaneY(vpts[vpts.length - 1].db, y0, lm.trackH));
            ctx.stroke();
          } else {
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.22)';
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 4]);
            ctx.beginPath(); ctx.moveTo(x0 + 2, zeroY); ctx.lineTo(x0 + cw - 2, zeroY); ctx.stroke();
            ctx.setLineDash([]);
          }

          // 歌中空拍平滑变速区（空拍变速 128→150 BPM：绝不在接歌鼓点里变速！）
          if (ps.midRamp && ps.midRamp.enabled && ps.midRamp.endTlSec > ps.midRamp.startTlSec) {
            var mrX0 = ps.midRamp.startTlSec * pps;
            var mrW = Math.max(8, (ps.midRamp.endTlSec - ps.midRamp.startTlSec) * pps);
            if (mrX0 + mrW >= visStartPx && mrX0 <= visEndPx) {
              ctx.fillStyle = 'rgba(139, 92, 246, 0.22)';
              ctx.fillRect(mrX0, y0 + 20, mrW, lm.trackH - 20);
              ctx.strokeStyle = 'rgba(167, 139, 250, 0.85)';
              ctx.lineWidth = 1.5;
              ctx.setLineDash([4, 3]);
              ctx.strokeRect(Math.round(mrX0) + 0.5, y0 + 20.5, Math.max(4, Math.round(mrW) - 1), lm.trackH - 21);
              ctx.setLineDash([]);
              ctx.fillStyle = '#e9d5ff';
              ctx.font = '700 10px -apple-system, sans-serif';
              var mrTxt = '空拍变速 ' + ps.midRamp.startBpm + '→' + ps.midRamp.endBpm + ' BPM';
              ctx.fillText(mrTxt, mrX0 + 5, y0 + lm.trackH - 7);
            }
          }

          // 标题文字
          ctx.save();
          ctx.beginPath(); ctx.rect(x0 + 6, y0, Math.max(0, cw - 12), 20); ctx.clip();
          ctx.fillStyle = '#f8fafc';
          ctx.font = '600 11px -apple-system, sans-serif';
          ctx.fillText((i + 1) + '. ' + ps.title + '   [' + fmtTime(ps.trimStart) + '–' + fmtTime(ps.trimEnd) + ' · ' + ps.playBpm + ' BPM · ' + ((ps.key && ps.key.camelot) || '-') + ']', x0 + 7, y0 + 14);
          ctx.restore();
        }

        // 混音框交换点竖线
        var trs = state.plan.transitions || [];
        for (var ti = 0; ti < trs.length; ti++) {
          var tr = trs[ti];
          if (!tr.mixDurationSec || tr.mixDurationSec <= 0.05) continue;
          var swapX = Math.round((tr.timelineStart + tr.mixDurationSec * (tr.swap || 0.5)) * pps) + 0.5;
          ctx.strokeStyle = 'rgba(251,191,36,0.85)';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([4, 3]);
          ctx.beginPath(); ctx.moveTo(swapX, lm.rulerH); ctx.lineTo(swapX, h - 4); ctx.stroke();
          ctx.setLineDash([]);
        }
      }
    }

    // 合成：0.08ms 贴上缓存真波形 + 实时绘制绿色播放头（扣除声卡延迟，扫到哪拍响哪拍！）
    mainCtx.setTransform(1, 0, 0, 1, 0, 0);
    mainCtx.drawImage(plStaticCache.canvas, 0, 0);
    mainCtx.setTransform(dpr, 0, 0, dpr, -scrollX * dpr, 0);
    var phX = Math.round(state.timeline.playheadSec * pps) + 0.5;
    mainCtx.strokeStyle = '#4ade80';
    mainCtx.lineWidth = 1.5;
    mainCtx.beginPath(); mainCtx.moveTo(phX, 0); mainCtx.lineTo(phX, h); mainCtx.stroke();
    mainCtx.fillStyle = '#4ade80';
    mainCtx.beginPath(); mainCtx.moveTo(phX - 6, 0); mainCtx.lineTo(phX + 6, 0); mainCtx.lineTo(phX, 9); mainCtx.closePath(); mainCtx.fill();
    if (state.timeline.playheadBeatLabel && phX >= scrollX - 40 && phX <= scrollX + vpW + 40) {
      mainCtx.font = '600 9px "SF Mono", Menlo, monospace';
      var lbl = state.timeline.playheadBeatLabel;
      var tw = mainCtx.measureText(lbl).width + 8;
      var lx = Math.min(scrollX + vpW - tw - 4, phX + 7);
      mainCtx.fillStyle = 'rgba(20, 83, 45, 0.92)';
      mainCtx.fillRect(lx, 2, tw, 14);
      mainCtx.strokeStyle = '#4ade80';
      mainCtx.lineWidth = 1;
      mainCtx.strokeRect(lx + 0.5, 2.5, tw - 1, 13);
      mainCtx.fillStyle = '#bbf7d0';
      mainCtx.fillText(lbl, lx + 4, 12);
    }
  }

  function renderPlaylist() {
    if (!rootEl) return;
    var overlay = rootEl.querySelector('#flPlOverlay');
    var vp = rootEl.querySelector('#flPlViewport');
    var zoomLbl = rootEl.querySelector('#flZoomVal');
    var zoomSlider = rootEl.querySelector('#flZoomSlider');
    if (zoomLbl) zoomLbl.textContent = Math.round(state.timeline.pps) + 'px/s';
    if (zoomSlider) zoomSlider.value = String(Math.round(state.timeline.pps));
    if (!overlay || !vp) return;

    drawPlaylistCanvas();
    if (!state.plan || !state.plan.songs || !state.plan.songs.length) { overlay.innerHTML = ''; return; }

    var pps = state.timeline.pps;
    var h = Math.max(220, vp.clientHeight || 340);
    var lm = getLaneMetrics(h);
    var html = '';

    // 1. 音频块左右裁剪边 + 第2首起水果式整轨直拖条 + 磁吸激光线/拖影 + 音量包络控制圆点
    var songs = state.plan.songs;
    for (var i = 0; i < songs.length; i++) {
      var ps = songs[i];
      var sg = findSongById(ps.id);
      var x0 = Math.round(ps.timelineStart * pps);
      var x1 = Math.round(ps.timelineEnd * pps);
      var y0 = lm.laneY[i % 2];
      if (i > 0) {
        html += '<div class="fl-clip-mover" data-clip-move="' + i + '" style="left:' + (x0 + 8) + 'px;top:' + y0 + 'px;width:' + Math.max(24, x1 - x0 - 16) + 'px;" title="像水果软件一样按住左右拖动这首歌：自动吸附到上一首 32 拍段落第 1 拍（放大切 4 拍/1 拍，按住 Option 毫秒微调）"></div>';
      }
      html += '<div class="fl-clip-edge" data-clip-edge="in" data-song-id="' + esc(ps.id) + '" style="left:' + (x0 - 4) + 'px;top:' + y0 + 'px;height:' + lm.trackH + 'px;" title="拖动裁剪进歌点"></div>';
      html += '<div class="fl-clip-edge" data-clip-edge="out" data-song-id="' + esc(ps.id) + '" style="left:' + (x1 - 6) + 'px;top:' + y0 + 'px;height:' + lm.trackH + 'px;" title="拖动裁剪出歌点"></div>';

      var vpts = (sg && sg.volumePoints) || [];
      for (var v = 0; v < vpts.length; v++) {
        var pt = vpts[v];
        if (pt.t < ps.trimStart || pt.t > ps.trimEnd) continue;
        var px = Math.round(x0 + ((pt.t - ps.trimStart) / ps.tempoRatio) * pps);
        var py = Math.round(dbToLaneY(pt.db, y0, lm.trackH));
        html += '<div class="fl-vol-pt" data-vol-song="' + esc(ps.id) + '" data-vol-idx="' + v + '" style="left:' + px + 'px;top:' + py + 'px;" title="拖动调整音量与位置（' + (pt.db >= 0 ? '+' : '') + pt.db + ' dB）；右键可删除"></div>';
      }
    }
    html += '<div class="fl-snap-guide" id="flSnapGuide"></div><div class="fl-drag-ghost" id="flDragGhost"></div>';

    // 2. 发光混音框（直接拖移接点 / 拖左右 ‹ › 改长度 / 双击或点胶囊开自由曲线浮窗）
    var trs = state.plan.transitions || [];
    for (var ti = 0; ti < trs.length; ti++) {
      var tr = trs[ti];
      var mx = Math.round((tr.timelineStart || 0) * pps);
      var mw = Math.max(18, Math.round((tr.mixDurationSec || 0) * pps));
      var selCls = ti === state.selectedTransIdx ? ' is-selected' : '';
      var tagTxt = (tr.locked ? '' : '') + '#' + (ti + 1) + ' ' + (KIND_LABEL[tr.resolvedKind] || tr.resolvedKind) + ' · ' + fmtBars(tr.beats);
      html += '<div class="fl-mixbox' + selCls + '" data-tr-idx="' + ti + '" style="left:' + mx + 'px;width:' + mw + 'px;" title="按住左右拖移接歌位置；拖 ‹ › 改混音长度；双击打开自由曲线">' +
        '<div class="fl-mixbox-tag" data-tr-open="' + ti + '">' + esc(tagTxt) + '</div>' +
        '<div class="fl-mix-handle is-l" data-tr-handle="l" data-tr-idx="' + ti + '">‹</div>' +
        '<div class="fl-mix-handle is-r" data-tr-handle="r" data-tr-idx="' + ti + '">›</div>' +
      '</div>';
    }

    overlay.innerHTML = html;
    bindPlaylistOverlayDrag();
  }

  // 鼠标跟拍吸附核心：离鼠标最近的节拍，优先自动磁吸 32 拍段落第 1 拍！
  function snapTimelineSecToBeat(tlSec, preferredSongIdx, freeMode) {
    if (!state.plan || !state.plan.songs || !state.plan.songs.length) {
      return { tlSec: Math.max(0, Number(tlSec) || 0), songIdx: -1, label: '' };
    }
    var songs = state.plan.songs;
    var t = clamp(Number(tlSec) || 0, 0, state.plan.totalDuration || 0);
    var idx = -1;
    if (typeof preferredSongIdx === 'number' && preferredSongIdx >= 0 && preferredSongIdx < songs.length) {
      var cand = songs[preferredSongIdx];
      if (t >= cand.timelineStart - 0.5 && t <= cand.timelineEnd + 0.5) idx = preferredSongIdx;
    }
    if (idx < 0) {
      // 若落在两首歌重叠接缝里，优先选前一首（即将被接出的那首歌）
      for (var i = 0; i < songs.length; i++) {
        if (t >= songs[i].timelineStart && t <= songs[i].timelineEnd) { idx = i; break; }
      }
    }
    if (idx < 0) idx = songs.length - 1;

    var ps = songs[idx];
    var readyRec = getReadyAudioRec(ps, idx);
    var bakedRatio = (readyRec && readyRec.bakedRatio) ? readyRec.bakedRatio : 1.0;
    var phaseShiftBuf = (webAudio.trackPhaseOffsetsBuf && typeof webAudio.trackPhaseOffsetsBuf[idx] === 'number') ? webAudio.trackPhaseOffsetsBuf[idx] : 0;
    var phaseShiftSrc = (readyRec && readyRec.midRampBaked && ps.midRamp) ? (phaseShiftBuf * ps.midRamp.inRatio) : (phaseShiftBuf * bakedRatio);
    var baseSrc = computeTrackSrcSecAtTimeline(ps, idx, t, state.plan.transitions || []);
    var rawEffSrc = baseSrc + phaseShiftSrc;

    if (freeMode || !ps.beatSec || ps.beatSec < 0.15) {
      return {
        tlSec: t,
        songIdx: idx,
        dropSrcSec: clamp(rawEffSrc - phaseShiftSrc, ps.trimStart, ps.duration),
        label: fmtTime(t),
        phraseNum: 1,
        isOddBeat: false
      };
    }

    var beatS = ps.beatSec;
    var barS = ps.barSec || (beatS * 4);
    var phraseS = barS * 8; // 32 拍 = 8 小节 = 1 个 DJ 大段落
    var phraseOff = Number(ps.phraseOffsetBars) || 0;
    var phraseBase = ps.firstBeat + phraseOff * barS;

    var pIdx = Math.round((rawEffSrc - phraseBase) / phraseS);
    var phraseSnapSrc = phraseBase + pIdx * phraseS;
    var distToPhraseBeats = Math.abs(rawEffSrc - phraseSnapSrc) / beatS;

    var barIdx = Math.round((rawEffSrc - ps.firstBeat) / barS);
    var barSnapSrc = ps.firstBeat + barIdx * barS;

    var beatIdx = Math.round((rawEffSrc - ps.firstBeat) / beatS);
    var beatSnapSrc = ps.firstBeat + beatIdx * beatS;

    // 严格指哪接哪（最大误差 ≤ 0.5 拍 ≈ 0.23 秒！）：只吸附到离鼠标点击「最近的那 1 拍」，绝不自作主张往前或往后跳 2~4 拍！
    var snappedEffSrc = beatSnapSrc;
    var beatInBar = ((beatIdx % 4) + 4) % 4 + 1;
    var pNumBt = Math.max(1, Math.floor((beatSnapSrc - phraseBase) / phraseS) + 1);
    var distToPhraseBeats = Math.abs(beatSnapSrc - phraseSnapSrc) / beatS;
    var snapLabel = distToPhraseBeats < 0.25
      ? ('P' + Math.max(1, pIdx + 1) + '·1拍')
      : (beatInBar === 1 ? ('P' + pNumBt + '·小节1拍') : ('P' + pNumBt + '·第' + beatInBar + '拍'));
    var isOddBeat = (Math.abs(beatIdx) % 2 === 1);

    var minEffSrc = ps.trimStart + phaseShiftSrc;
    var maxEffSrc = ps.duration + phaseShiftSrc;
    snappedEffSrc = clamp(snappedEffSrc, minEffSrc, maxEffSrc);
    var localRatio = (ps.midRamp && ps.midRamp.enabled && baseSrc < ps.midRamp.startSrcSec) ? ps.midRamp.inRatio : (ps.outTempoRatio || ps.tempoRatio || 1.0);
    var snappedTlSec = clamp(t + (snappedEffSrc - rawEffSrc) / Math.max(0.25, localRatio), 0, state.plan.totalDuration || 0);
    var dropSrcSec = clamp(snappedEffSrc - phaseShiftSrc, ps.trimStart, ps.duration);
    var phraseNum = Math.max(1, Math.round((snappedEffSrc - phraseBase) / phraseS) + 1);

    return {
      tlSec: Number(snappedTlSec.toFixed(4)),
      songIdx: idx,
      dropSrcSec: Number(dropSrcSec.toFixed(4)),
      label: snapLabel,
      phraseNum: phraseNum,
      isOddBeat: isOddBeat
    };
  }

  // 统一用正确 pairKey 锁定接缝（保证用户手动拖动 / 从此处接歌后绝不会被后端人声检测偷偷改成 4 小节回声！）
  function lockTransitionOverride(leftPs, rightPs, targetBeats, tr, extra) {
    if (!leftPs || !rightPs) return;
    var pk = pairKey(leftPs.id, rightPs.id);
    var prev = state.transitionOverrides[pk] || {};
    var keepKind = (prev.kind && prev.kind !== 'auto' && prev.kind !== 'echoOut')
      ? prev.kind
      : ((tr && tr.resolvedKind && tr.resolvedKind !== 'echoOut' && tr.resolvedKind !== 'none' && tr.resolvedKind !== 'cut') ? tr.resolvedKind : 'clubBlend');
    var finalBeats = Number.isFinite(Number(targetBeats)) && Number(targetBeats) >= 8 ? Math.round(Number(targetBeats)) : 64;
    var ov = Object.assign({
      leftId: leftPs.id,
      rightId: rightPs.id,
      kind: keepKind,
      beats: finalBeats,
      bars: Number((finalBeats / 4).toFixed(2)),
      swap: tr ? (tr.swap || 0.5) : 0.5,
      locked: true
    }, prev, {
      leftId: leftPs.id,
      rightId: rightPs.id,
      kind: keepKind,
      beats: finalBeats,
      bars: Number((finalBeats / 4).toFixed(2)),
      locked: true
    }, extra || {});
    state.transitionOverrides[pk] = ov;
  }

  // 一键「从此处接歌」：把下一首歌直接跳到当前鼠标选定的节拍点（优先 32 拍第 1 拍），默认 64 拍自动对速锁相衔接！
  function mixNextSongAtPlayhead() {
    if (!state.plan || !state.plan.songs || state.plan.songs.length < 2) {
      showToast('请先添加至少 2 首歌');
      return Promise.resolve();
    }
    var songs = state.plan.songs;
    // 严格指哪接哪：
    // - 暂停时：严格以屏幕上绿色播放头当前位置为准；
    // - 播放中且刚点过波形（6 秒内）：以刚点击的锚点为准（避免移鼠标到顶部按钮那 1~2 秒绿线跑掉）；
    // - 播放中且未刚点击（边听边卡点）：以当下绿色播放头位置为准！
    var curPh = Number(state.timeline.playheadSec) || 0;
    var anchorAge = Date.now() - (state.timeline.selectedAnchorAt || 0);
    var useAnchor = !!(state.timeline.playing && state.timeline.selectedAnchorSec != null && anchorAge < 6000);
    var t = clamp(Number(useAnchor ? state.timeline.selectedAnchorSec : curPh) || 0, 0, state.plan.totalDuration || 0);

    // 确定“当前这首歌”（即将把下一首歌接在它身上）：优先用点击到的那首歌（若非最后一首），否则匹配当前绿线覆盖的歌曲！
    var selIdx = (useAnchor && typeof state.timeline.selectedAnchorSongIdx === 'number' && state.timeline.selectedAnchorSongIdx >= 0 && state.timeline.selectedAnchorSongIdx < songs.length - 1)
      ? state.timeline.selectedAnchorSongIdx
      : findSongIndexById(state.selectedSongId);
    var leftIdx = -1;
    if (selIdx >= 0 && selIdx < songs.length - 1 && t >= songs[selIdx].timelineStart - 0.2 && t <= songs[selIdx].timelineEnd + 0.2) {
      leftIdx = selIdx;
    }
    if (leftIdx < 0) {
      for (var i = 0; i < songs.length - 1; i++) {
        if (t >= songs[i].timelineStart - 0.2 && t <= songs[i].timelineEnd + 0.2) { leftIdx = i; break; }
      }
    }
    if (leftIdx < 0) {
      showToast('请先在前面某首歌的波纹上点一下选定接歌位置，再点「从此处接歌」');
      return Promise.resolve();
    }

    var leftPs = songs[leftIdx];
    var leftSong = findSongById(leftPs.id);
    var rightPs = songs[leftIdx + 1];
    var tr = state.plan.transitions ? state.plan.transitions[leftIdx] : null;
    if (!leftSong || !rightPs) return Promise.resolve();

    var snap = snapTimelineSecToBeat(t, leftIdx, false);
    var beatS = leftPs.beatSec || (60 / Math.max(60, leftPs.origBpm || 128));
    var barS = leftPs.barSec || (beatS * 4);
    var minDropSrc = Math.min(leftPs.duration - barS * 4, leftPs.trimStart + barS * 4);
    var dropSrc = Math.max(minDropSrc, snap.dropSrcSec);

    // 默认 64 拍衔接；若用户已明确切到 32 拍也保留，若离歌尾不够 64 拍则智能退 32/16 拍
    var targetBeats = 64;
    if (tr && tr.locked && (tr.beats === 32 || tr.beats === 64) && tr.resolvedKind !== 'echoOut') {
      targetBeats = tr.beats;
    }
    var availBeats = Math.floor(Math.max(0, leftPs.duration - dropSrc) / beatS);
    if (availBeats < targetBeats) {
      if (availBeats >= 32) targetBeats = 32;
      else if (availBeats >= 16) targetBeats = 16;
      else {
        targetBeats = 32;
        dropSrc = Math.max(minDropSrc, leftPs.duration - targetBeats * beatS);
      }
    }

    var newTrimEnd = Number(clamp(dropSrc + targetBeats * beatS, leftPs.trimStart + barS * 4, leftPs.duration).toFixed(3));
    var wasPlaying = !!state.timeline.playing;
    captureScroll();
    pushUndo('从此处接第 ' + (leftIdx + 2) + ' 首歌（' + targetBeats + '拍）');

    leftSong.trimEnd = newTrimEnd;
    leftSong.trimOutLabel = '自选接点(' + snap.label + ')';
    lockTransitionOverride(leftPs, rightPs, targetBeats, tr, { manualBeatNudge: !!snap.isOddBeat });
    state.selectedSongId = leftPs.id;
    state.selectedTransIdx = leftIdx;
    webAudio.phaseCache = Object.create(null);

    return replan(false).then(function () {
      var newTr = (state.plan && state.plan.transitions) ? state.plan.transitions[leftIdx] : null;
      var newStartTl = newTr ? (newTr.timelineStart || 0) : snap.tlSec;
      state.timeline.playheadSec = newStartTl;
      state.timeline.playheadBeatLabel = snap.label;
      state.timeline.selectedAnchorSec = null;
      state.timeline.selectedAnchorSongIdx = -1;
      // 仅当新接歌点在当前可视屏幕外时才滚屏，绝不把你正在看的位置乱跳走！
      var vpNow = rootEl ? rootEl.querySelector('#flPlViewport') : null;
      if (vpNow) {
        var pxNew = newStartTl * state.timeline.pps;
        if (pxNew < vpNow.scrollLeft + 40 || pxNew > vpNow.scrollLeft + vpNow.clientWidth - 80) {
          focusTimelineOnSec(newStartTl + (newTr ? (newTr.mixDurationSec || 0) * 0.3 : 4), true);
        }
      }
      updateTransportUI();
      drawPlaylistCanvas();
      if (wasPlaying) playFromTimeline(Math.max(0, newStartTl - 1.5));
      showToast('第 ' + (leftIdx + 2) + ' 首已精准接到你点的位置（' + snap.label + '）· ' + targetBeats + ' 拍衔接！');
    });
  }

  // ===== 水果式整轨拖动核心：拖动第 2/3... 首歌直接对齐上一首任意 32 拍大段落的第 1 拍 =====
  function startTrackClipDrag(ev, songIdx) {
    if (!state.plan || !state.plan.songs || songIdx < 1 || songIdx >= state.plan.songs.length) return;
    var ps = state.plan.songs[songIdx];
    var leftPs = state.plan.songs[songIdx - 1];
    var leftSong = leftPs ? findSongById(leftPs.id) : null;
    var tr = state.plan.transitions ? state.plan.transitions[songIdx - 1] : null;
    if (!ps || !leftPs || !leftSong || !tr) return;

    var vp = rootEl ? rootEl.querySelector('#flPlViewport') : null;
    var snapGuide = rootEl ? rootEl.querySelector('#flSnapGuide') : null;
    var dragGhost = rootEl ? rootEl.querySelector('#flDragGhost') : null;
    var h = vp ? Math.max(220, vp.clientHeight || 340) : 340;
    var lm = getLaneMetrics(h);
    var pps = state.timeline.pps;

    captureScroll();
    var startX = ev.clientX;
    var moved = false;
    var mixSrcLeft = tr.leftMixSrcSec || (tr.mixDurationSec * leftPs.tempoRatio);
    var origDropSrc = Math.max(leftPs.trimStart, leftPs.trimEnd - mixSrcLeft);
    var phraseSec = Math.max(1, leftPs.barSec * 8); // 32 拍 = 8 小节 = 1 段落
    var phraseBase = leftPs.firstBeat + (Number(leftPs.phraseOffsetBars) || 0) * leftPs.barSec;
    var minDropSrc = Math.min(leftPs.duration, leftPs.trimStart + leftPs.barSec * 4);
    var maxDropSrc = Math.max(minDropSrc, leftPs.duration - mixSrcLeft);
    var snappedDropSrc = origDropSrc;
    var snappedBeatDelta = 0;
    var targetPhraseNum = Math.max(1, Math.round((origDropSrc - phraseBase) / phraseSec) + 1);
    var snapModeLabel = '逐拍对齐(1拍)';

    function onMove(mv) {
      var dx = mv.clientX - startX;
      if (!moved && Math.abs(dx) < 4) return;
      moved = true;
      var rawDropSrc = origDropSrc + (dx / pps) * leftPs.tempoRatio;
      if (mv.altKey) {
        snappedDropSrc = rawDropSrc;
        snappedBeatDelta = Math.round((snappedDropSrc - origDropSrc) / Math.max(0.15, leftPs.beatSec));
        snapModeLabel = '自由毫秒微调';
      } else {
        // 严格按「最近 1 拍」精准拖动（绝不强跳 4 拍！想挪 1 拍、2 拍、3 拍指哪对哪！）
        var beatIdx = Math.round((rawDropSrc - leftPs.firstBeat) / leftPs.beatSec);
        snappedDropSrc = leftPs.firstBeat + beatIdx * leftPs.beatSec;
        snappedBeatDelta = Math.round((snappedDropSrc - origDropSrc) / Math.max(0.15, leftPs.beatSec));
        var phraseSnapSrc = phraseBase + Math.round((snappedDropSrc - phraseBase) / phraseSec) * phraseSec;
        var beatInBar = ((beatIdx % 4) + 4) % 4 + 1;
        if (Math.abs(snappedDropSrc - phraseSnapSrc) < leftPs.beatSec * 0.25) {
          snapModeLabel = '正中 32拍第1拍';
        } else if (beatInBar === 1) {
          snapModeLabel = '小节第1拍 (1拍步进)';
        } else {
          snapModeLabel = '第 ' + beatInBar + ' 拍 (1拍步进)';
        }
      }
      snappedDropSrc = clamp(snappedDropSrc, minDropSrc, maxDropSrc);
      targetPhraseNum = Math.max(1, Math.round((snappedDropSrc - phraseBase) / phraseSec) + 1);

      var snapTlSec = leftPs.timelineStart + (snappedDropSrc - leftPs.trimStart) / leftPs.tempoRatio;
      var snapPx = Math.round(snapTlSec * pps);
      if (snapGuide) {
        snapGuide.style.display = 'block';
        snapGuide.style.left = snapPx + 'px';
      }
      if (dragGhost) {
        dragGhost.style.display = 'block';
        dragGhost.style.left = snapPx + 'px';
        dragGhost.style.top = lm.laneY[songIdx % 2] + 'px';
        dragGhost.style.width = Math.max(24, Math.round(ps.playDuration * pps)) + 'px';
        dragGhost.style.height = lm.trackH + 'px';
      }
      var deltaStr = (snappedBeatDelta >= 0 ? '+' : '') + snappedBeatDelta + ' 拍';
      showDragTip(snapModeLabel + ' (' + deltaStr + ') · 第 ' + targetPhraseNum + ' 段 ' + fmtTimeDec(snappedDropSrc) + ' · 混音 ' + tr.beats + ' 拍', mv.clientX, mv.clientY);
    }

    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (snapGuide) snapGuide.style.display = 'none';
      if (dragGhost) dragGhost.style.display = 'none';
      showDragTip('');
      if (moved) {
        suppressNextCanvasClick = true;
        setTimeout(function () { suppressNextCanvasClick = false; }, 60);
        if (Math.abs(snappedDropSrc - origDropSrc) > 0.04) {
          var keepBeats = (tr && tr.beats >= 16 && tr.resolvedKind !== 'echoOut') ? tr.beats : 64;
          var keepMixSrc = keepBeats * leftPs.beatSec;
          var finalBeatIdx = Math.round((snappedDropSrc - leftPs.firstBeat) / Math.max(0.15, leftPs.beatSec));
          var isOddBeat = (Math.abs(finalBeatIdx) % 2 === 1);
          pushUndo('逐拍拖动音轨 (' + (snappedBeatDelta >= 0 ? '+' : '') + snappedBeatDelta + '拍)');
          leftSong.trimEnd = Number(clamp(snappedDropSrc + keepMixSrc, leftPs.trimStart + leftPs.barSec * 4, leftPs.duration).toFixed(3));
          leftSong.trimOutLabel = '手动逐拍对齐';
          lockTransitionOverride(leftPs, ps, keepBeats, tr, { manualBeatNudge: isOddBeat });
          state.selectedSongId = ps.id;
          state.selectedTransIdx = songIdx - 1;
          webAudio.phaseCache = Object.create(null);
          replan(false).then(function () {
            showToast('已移动 ' + (snappedBeatDelta >= 0 ? '+' : '') + snappedBeatDelta + ' 拍 · ' + keepBeats + ' 拍衔接（已锁定防变短）');
          });
        }
      }
    }

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function bindPlaylistOverlayDrag() {
    if (!rootEl) return;
    var overlay = rootEl.querySelector('#flPlOverlay');
    var vp = rootEl.querySelector('#flPlViewport');
    if (!overlay || !vp) return;

    // 0. 整轨顶部标题条直拖（水果软件手感）；单击不拖动时也精准落绿线设接歌锚点！
    var movers = overlay.querySelectorAll('.fl-clip-mover');
    for (var mvI = 0; mvI < movers.length; mvI++) {
      (function (mover) {
        var mvIdx = Number(mover.getAttribute('data-clip-move'));
        mover.addEventListener('mousedown', function (ev) {
          if (ev.button !== 0) return;
          ev.preventDefault();
          ev.stopPropagation();
          startTrackClipDrag(ev, mvIdx);
        });
        mover.addEventListener('click', function (ev) {
          if (suppressNextCanvasClick || !state.plan) return;
          ev.stopPropagation();
          var vRect = vp.getBoundingClientRect();
          var sec = clamp(((ev.clientX - vRect.left) + (vp.scrollLeft || 0)) / state.timeline.pps, 0, state.plan.totalDuration || 0);
          var psHit = state.plan.songs && state.plan.songs[mvIdx];
          if (psHit && state.selectedSongId !== psHit.id) { state.selectedSongId = psHit.id; render(); }
          state.timeline.playheadSec = sec;
          state.timeline.playheadBeatLabel = '';
          state.timeline.selectedAnchorSec = sec;
          state.timeline.selectedAnchorSongIdx = mvIdx;
          state.timeline.selectedAnchorAt = Date.now();
          playFromTimeline(sec);
        });
      })(movers[mvI]);
    }

    // 1. 音量包络控制点拖动（上下调 dB、左右调时间）+ 右键删除
    var vDots = overlay.querySelectorAll('.fl-vol-pt');
    for (var v = 0; v < vDots.length; v++) {
      (function (dot) {
        var sid = dot.getAttribute('data-vol-song');
        var vIdx = Number(dot.getAttribute('data-vol-idx'));
        dot.addEventListener('contextmenu', function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          mutateSong(sid, '删除音量控制点', function (s) {
            if (Array.isArray(s.volumePoints)) s.volumePoints.splice(vIdx, 1);
          });
          showToast('已删除音量控制点');
        });
        dot.addEventListener('mousedown', function (ev) {
          if (ev.button !== 0) return;
          ev.preventDefault();
          ev.stopPropagation();
          var sg = findSongById(sid), ps = findPlannedSongById(sid);
          var sIdx = findSongIndexById(sid);
          if (!sg || !ps || !sg.volumePoints || !sg.volumePoints[vIdx]) return;
          captureScroll();
          var lm = getLaneMetrics(Math.max(220, vp.clientHeight || 340));
          var y0 = lm.laneY[sIdx % 2];
          var wrapRect = rootEl.querySelector('#flPlWrap').getBoundingClientRect();
          var latestT = sg.volumePoints[vIdx].t, latestDb = sg.volumePoints[vIdx].db;

          function onMove(mv) {
            var relX = mv.clientX - wrapRect.left;
            var relY = mv.clientY - wrapRect.top;
            var tlSec = relX / state.timeline.pps;
            latestT = Number(clamp(ps.trimStart + (tlSec - ps.timelineStart) * ps.tempoRatio, ps.trimStart, ps.trimEnd).toFixed(3));
            latestDb = laneYToDb(relY, y0, lm.trackH);
            sg.volumePoints[vIdx].t = latestT;
            sg.volumePoints[vIdx].db = latestDb;
            dot.style.left = Math.round((ps.timelineStart + (latestT - ps.trimStart) / ps.tempoRatio) * state.timeline.pps) + 'px';
            dot.style.top = Math.round(dbToLaneY(latestDb, y0, lm.trackH)) + 'px';
            drawPlaylistCanvas();
            showDragTip('音量控制点 ' + (latestDb >= 0 ? '+' : '') + latestDb.toFixed(1) + ' dB @ ' + fmtTimeDec(latestT), mv.clientX, mv.clientY);
          }
          function onUp() {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
            showDragTip('');
            sg.volumePoints.sort(function (a, b) { return a.t - b.t; });
            pushUndo('调整音量控制点');
            replan(false);
          }
          window.addEventListener('mousemove', onMove);
          window.addEventListener('mouseup', onUp);
        });
      })(vDots[v]);
    }

    // 2. 音频块左右边缘直接裁剪进出点
    var edges = overlay.querySelectorAll('.fl-clip-edge');
    for (var e = 0; e < edges.length; e++) {
      (function (edge) {
        edge.addEventListener('mousedown', function (ev) {
          ev.preventDefault(); ev.stopPropagation();
          var which = edge.getAttribute('data-clip-edge');
          var sid = edge.getAttribute('data-song-id');
          var sg = findSongById(sid), ps = findPlannedSongById(sid);
          if (!sg || !ps) return;
          captureScroll();
          edge.classList.add('is-active');
          var startX = ev.clientX, origVal = which === 'in' ? ps.trimStart : ps.trimEnd;
          var origLeftPx = parseFloat(edge.style.left) || 0, finalVal = origVal;

          function onMove(mv) {
            var rawSrc = origVal + ((mv.clientX - startX) / state.timeline.pps) * ps.tempoRatio;
            if (!mv.altKey && ps.barSec > 0.3) rawSrc = ps.firstBeat + Math.round((rawSrc - ps.firstBeat) / ps.barSec) * ps.barSec;
            finalVal = which === 'in'
              ? clamp(rawSrc, 0, Math.max(0, ps.trimEnd - ps.barSec * 4))
              : clamp(rawSrc, Math.min(ps.duration, ps.trimStart + ps.barSec * 4), ps.duration);
            edge.style.left = (origLeftPx + ((finalVal - origVal) / ps.tempoRatio) * state.timeline.pps) + 'px';
            var dBars = Math.round((finalVal - origVal) / Math.max(0.4, ps.barSec));
            showDragTip((which === 'in' ? '进歌点 ' : '出歌点 ') + fmtTimeDec(finalVal) + '（' + (dBars >= 0 ? '+' : '') + dBars + ' 小节）', mv.clientX, mv.clientY);
          }
          function onUp() {
            window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp);
            edge.classList.remove('is-active'); showDragTip('');
            if (Math.abs(finalVal - origVal) > 0.05) {
              mutateSong(sid, which === 'in' ? '拖动进歌点' : '拖动出歌点', function (s) {
                if (which === 'in') { s.trimStart = Number(finalVal.toFixed(3)); s.trimInLabel = '手动进歌点'; }
                else { s.trimEnd = Number(finalVal.toFixed(3)); s.trimOutLabel = '手动出歌点'; }
              });
            } else renderPlaylist();
          }
          window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
        });
      })(edges[e]);
    }

    // 3. 混音框胶囊点击打开曲线浮窗
    var tags = overlay.querySelectorAll('[data-tr-open]');
    for (var t = 0; t < tags.length; t++) {
      (function (tag) {
        tag.addEventListener('mousedown', function (ev) { ev.stopPropagation(); });
        tag.addEventListener('click', function (ev) {
          ev.stopPropagation(); captureScroll();
          state.selectedTransIdx = Number(tag.getAttribute('data-tr-open'));
          state.trpOpen = true;
          render();
        });
      })(tags[t]);
    }

    // 4. 混音框主体左右直拖改接歌位置
    var boxes = overlay.querySelectorAll('.fl-mixbox');
    for (var b = 0; b < boxes.length; b++) {
      (function (box) {
        var idx = Number(box.getAttribute('data-tr-idx'));
        box.addEventListener('dblclick', function (ev) { ev.stopPropagation(); captureScroll(); state.selectedTransIdx = idx; state.trpOpen = true; render(); });
        box.addEventListener('mousedown', function (ev) {
          if (ev.target && (ev.target.getAttribute('data-tr-handle') || ev.target.getAttribute('data-tr-open'))) return;
          ev.preventDefault(); ev.stopPropagation();
          var tr = state.plan && state.plan.transitions ? state.plan.transitions[idx] : null;
          var leftSong = tr ? findSongById(tr.leftId) : null, rightSong = tr ? findSongById(tr.rightId) : null;
          var leftPs = tr ? findPlannedSongById(tr.leftId) : null, rightPs = tr ? findPlannedSongById(tr.rightId) : null;
          if (!tr || !leftSong || !rightSong || !leftPs || !rightPs) return;

          captureScroll(); state.selectedTransIdx = idx;
          var startX = ev.clientX, origLeftPx = parseFloat(box.style.left) || 0, moved = false;
          var newLeftEnd = leftPs.trimEnd, newRightStart = rightPs.trimStart, lastShiftBeats = 0;

          function onMove(mv) {
            var dx = mv.clientX - startX;
            if (!moved && Math.abs(dx) < 4) return;
            moved = true;
            // 混音框左右拖动同样改为「逐 1 拍」精细跟拍（不再一次跳 4 拍！）
            var playBeatSec = leftPs.beatSec / leftPs.tempoRatio;
            var deltaPlaySec = dx / state.timeline.pps;
            var snappedPlaySec = mv.altKey ? deltaPlaySec : (Math.round(deltaPlaySec / playBeatSec) * playBeatSec);
            lastShiftBeats = Math.round(snappedPlaySec / playBeatSec);
            newLeftEnd = clamp(leftPs.trimEnd + snappedPlaySec * leftPs.tempoRatio, leftPs.trimStart + leftPs.barSec * 6, leftPs.duration);
            newRightStart = mv.shiftKey ? clamp(rightPs.trimStart + snappedPlaySec * rightPs.tempoRatio, 0, Math.max(0, rightPs.trimEnd - rightPs.barSec * 6)) : rightPs.trimStart;
            box.style.left = (origLeftPx + ((newLeftEnd - leftPs.trimEnd) / leftPs.tempoRatio) * state.timeline.pps) + 'px';
            showDragTip('接歌位置 ' + (lastShiftBeats >= 0 ? '+' : '') + lastShiftBeats + ' 拍 · 前首出 ' + fmtTimeDec(newLeftEnd), mv.clientX, mv.clientY);
          }
          function onUp(upEv) {
            window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp);
            showDragTip('');
            if (moved && (Math.abs(newLeftEnd - leftPs.trimEnd) > 0.05 || Math.abs(newRightStart - rightPs.trimStart) > 0.05)) {
              var keepBoxBeats = (tr && tr.beats >= 16 && tr.resolvedKind !== 'echoOut') ? tr.beats : 64;
              var isOddShift = (Math.abs(lastShiftBeats) % 2 === 1);
              pushUndo('逐拍拖动接歌位置 (' + (lastShiftBeats >= 0 ? '+' : '') + lastShiftBeats + '拍)');
              leftSong.trimEnd = Number(newLeftEnd.toFixed(3)); leftSong.trimOutLabel = '手动出歌点';
              if (Math.abs(newRightStart - rightPs.trimStart) > 0.05) { rightSong.trimStart = Number(newRightStart.toFixed(3)); rightSong.trimInLabel = '手动进歌点'; }
              lockTransitionOverride(leftPs, rightPs, keepBoxBeats, tr, { manualBeatNudge: isOddShift });
              webAudio.phaseCache = Object.create(null);
              replan(false);
            } else if (!moved && upEv) {
              // 单击混音框内部不拖动时：根据点在上轨还是下轨自动选中对应歌曲，自由试听并记住精准锚点（方便切第2首开头或重选接点）！
              var cEl = rootEl ? rootEl.querySelector('#flPlCanvas') : null;
              var cRect = cEl ? cEl.getBoundingClientRect() : vp.getBoundingClientRect();
              var vRect = vp.getBoundingClientRect();
              var posBox = {
                x: (upEv.clientX - vRect.left) + (vp.scrollLeft || 0),
                y: upEv.clientY - cRect.top,
                h: cRect.height
              };
              var lmBox = getLaneMetrics(posBox.h);
              var clickedLane = posBox.y >= lmBox.laneY[1] ? 1 : 0;
              var hitSongIdx = ((idx + 1) % 2 === clickedLane) ? (idx + 1) : idx;
              var hitSongObj = (state.plan && state.plan.songs) ? state.plan.songs[hitSongIdx] : null;
              if (hitSongObj && state.selectedSongId !== hitSongObj.id) {
                state.selectedSongId = hitSongObj.id;
                render();
              }
              var secBox = clamp(posBox.x / state.timeline.pps, 0, (state.plan && state.plan.totalDuration) || 0);
              state.timeline.playheadSec = secBox;
              state.timeline.playheadBeatLabel = '';
              state.timeline.selectedAnchorSec = secBox;
              state.timeline.selectedAnchorSongIdx = hitSongIdx;
              state.timeline.selectedAnchorAt = Date.now();
              playFromTimeline(secBox);
            } else render();
          }
          window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
        });
      })(boxes[b]);
    }

    // 5. 混音框左右把手 ‹ › 直拖改长度
    var handles = overlay.querySelectorAll('.fl-mix-handle');
    for (var h = 0; h < handles.length; h++) {
      (function (hd) {
        hd.addEventListener('mousedown', function (ev) {
          ev.preventDefault(); ev.stopPropagation(); captureScroll();
          var idx = Number(hd.getAttribute('data-tr-idx')), side = hd.getAttribute('data-tr-handle');
          var tr = state.plan && state.plan.transitions ? state.plan.transitions[idx] : null;
          var leftPs = tr ? findPlannedSongById(tr.leftId) : null;
          if (!tr || !leftPs) return;
          var startX = ev.clientX, origBeats = Number(tr.beats) || 0;
          var pxPerBeat = Math.max(2, (leftPs.beatSec / leftPs.tempoRatio) * state.timeline.pps);
          var appliedDelta = 0;
          function onMove(mv) {
            var signed = side === 'l' ? -(mv.clientX - startX) : (mv.clientX - startX);
            var previewBeats = clamp(origBeats + Math.round((signed * 2) / pxPerBeat), 0, 64);
            appliedDelta = previewBeats - origBeats;
            showDragTip('混音长度：' + fmtBars(previewBeats), mv.clientX, mv.clientY);
          }
          function onUp() {
            window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp);
            showDragTip('');
            if (appliedDelta !== 0) adjustTransitionBeats(idx, appliedDelta);
            else renderPlaylist();
          }
          window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
        });
      })(handles[h]);
    }
  }

  // ===== 自由多点可拖转场双线曲线图（音量 / 低频 / 滤波，每条曲线 5 个自由控制点 + 交换点竖线） =====
  function ensureEditableCurveAnchors(tr) {
    if (!tr || !tr.curves || !tr.curves.editable) return null;
    function toAnchors(series) {
      if (!Array.isArray(series) || series.length <= 6) {
        return series ? series.map(function (p) { return [Number(p[0]), Number(p[1])]; }) : [[0, 1], [0.25, 0.9], [0.5, 0.5], [0.75, 0.1], [1, 0]];
      }
      var xs = [0, 0.25, clamp(tr.swap || 0.5, 0.2, 0.8), 0.75, 1];
      xs.sort(function (a, b) { return a - b; });
      return xs.map(function (x) { return [Number(x.toFixed(3)), Number(sampleCurveVal(series, x, 0.5).toFixed(3))]; });
    }
    if (!tr._anchors) {
      tr._anchors = {
        gain: { out: toAnchors(tr.curves.gain.out), in: toAnchors(tr.curves.gain.in) },
        low: { out: toAnchors(tr.curves.low.out), in: toAnchors(tr.curves.low.in) },
        filter: { out: toAnchors(tr.curves.filter.out), in: toAnchors(tr.curves.filter.in) }
      };
    }
    return tr._anchors;
  }

  var CURVE_LANES = [
    { key: 'gain', label: '音量', y: 6, h: 48 },
    { key: 'low', label: '低频', y: 64, h: 48 },
    { key: 'filter', label: '滤波', y: 122, h: 48 }
  ];

  function drawTrpCurvesCanvas() {
    var canvas = document.getElementById('flTrpCurvesCanvas');
    if (!canvas || !state.plan || !state.plan.transitions) return;
    var tr = state.plan.transitions[state.selectedTransIdx];
    var anchors = ensureEditableCurveAnchors(tr);
    if (!anchors) return;

    var rect = canvas.getBoundingClientRect();
    var dpr = window.devicePixelRatio || 1;
    var w = Math.max(240, Math.floor(rect.width)), h = Math.max(120, Math.floor(rect.height));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#15191e';
    ctx.fillRect(0, 0, w, h);

    var padL = 42, padR = 12, plotW = Math.max(60, w - padL - padR);
    for (var li = 0; li < CURVE_LANES.length; li++) {
      var ln = CURVE_LANES[li];
      ctx.fillStyle = '#1e242c';
      ctx.fillRect(padL, ln.y, plotW, ln.h);
      ctx.strokeStyle = '#333c48';
      ctx.lineWidth = 1;
      ctx.strokeRect(padL + 0.5, ln.y + 0.5, plotW - 1, ln.h - 1);

      ctx.fillStyle = '#94a3b8';
      ctx.font = '11px -apple-system, sans-serif';
      ctx.fillText(ln.label, 6, ln.y + ln.h * 0.5 + 4);

      drawCurveWithHandles(ctx, anchors[ln.key].out, padL, ln.y + 6, plotW, ln.h - 12, '#f59e0b');
      drawCurveWithHandles(ctx, anchors[ln.key].in, padL, ln.y + 6, plotW, ln.h - 12, '#2dd4bf');
    }

    var swap = clamp(Number(tr.swap) || 0.5, 0.15, 0.96);
    var sx = Math.round(padL + swap * plotW) + 0.5;
    ctx.strokeStyle = 'rgba(251,191,36,0.75)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.beginPath(); ctx.moveTo(sx, 4); ctx.lineTo(sx, h - 4); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(sx - 24, 1, 48, 14);
    ctx.fillStyle = '#12161a';
    ctx.font = '700 10px -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('换 ' + Math.round(swap * 100) + '%', sx, 12);
    ctx.textAlign = 'left';
  }

  function drawCurveWithHandles(ctx, pts, x0, y0, w, h, color) {
    if (!pts || !pts.length) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (var i = 0; i < pts.length; i++) {
      var x = x0 + pts[i][0] * w, y = y0 + (1 - pts[i][1]) * h;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
    for (var j = 0; j < pts.length; j++) {
      var hx = x0 + pts[j][0] * w, hy = y0 + (1 - pts[j][1]) * h;
      ctx.fillStyle = '#f8fafc';
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(hx, hy, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  function closeAllMenus() { var ms = document.querySelectorAll('.fl-menu.is-open'); for (var i = 0; i < ms.length; i++) ms[i].classList.remove('is-open'); }
  function openMenuAt(id, anchor) {
    closeAllMenus();
    var m = document.getElementById(id);
    if (!m || !anchor) return;
    var r = anchor.getBoundingClientRect();
    m.style.left = Math.min(window.innerWidth - 255, Math.max(8, r.left)) + 'px';
    m.style.top = (r.bottom + 4) + 'px';
    m.classList.add('is-open');
    if (id === 'flTempoMenu') {
      var inp = m.querySelector('#flGlobalBpmInp');
      if (inp) setTimeout(function () { try { inp.focus(); inp.select(); } catch (e) {} }, 20);
    }
  }

  // ===== AI 处理 / 人工串烧模式 =====
  function setMedleyMode(mode) {
    var next = mode === 'manual' ? 'manual' : 'ai';
    if (state.mode === next) return;
    state.mode = next;
    try { localStorage.setItem('yinshu_medley_mode', next); } catch (e) {}
    if (next === 'ai') refreshAiStatus();
    render();
  }

  function refreshAiStatus() {
    return apiGet('/api/live/medley/ai-status').then(function (d) {
      if (!d) return;
      state.ai.loading = false;
      state.ai.available = !!d.available;
      state.ai.ready = !!d.ready;
      state.ai.error = d.error || '';
      state.ai.features = d.features || [];
      state.ai.capabilities = d.capabilities || {};
      if (rootEl) render();
    }).catch(function () {
      state.ai.loading = false;
    });
  }

  function updateAiPanelDom() {
    if (!rootEl) return;
    var q = function (id) { return rootEl.querySelector('#' + id); };
    var ai = state.ai;
    var st = q('flAiState');
    if (st) st.textContent = ai.running ? '分析中' : (ai.ready ? '已就绪' : '未就绪');
    var btn = q('flAiRunBtn');
    if (btn) {
      btn.disabled = !!(ai.running || !ai.ready || !state.songs.length);
      btn.textContent = ai.running ? ('AI 处理中 ' + (ai.percent || 0) + '%') : 'AI 一键分析并编排';
    }
    var fill = q('flAiProgressFill');
    if (fill) {
      fill.style.width = (ai.percent || 0) + '%';
      if (fill.parentNode) fill.parentNode.classList.toggle('is-on', !!ai.running);
    }
    var stage = q('flAiStage');
    if (stage) stage.textContent = ai.running ? (ai.stage || '准备中…') : (ai.lastSummary || '');
  }

  function sameAudioPath(a, b) {
    return String(a || '').replace(/\\/g, '/').toLowerCase() === String(b || '').replace(/\\/g, '/').toLowerCase();
  }

  function applyAiEnhanceResults(results) {
    var okCount = 0, failCount = 0, summaries = [], firstErr = '';
    for (var i = 0; i < (results || []).length; i++) {
      var r = results[i];
      if (!r || !r.ok) { failCount++; if (!firstErr && r && r.error) firstErr = r.error; continue; }
      var song = null;
      for (var si = 0; si < state.songs.length; si++) {
        if (sameAudioPath(state.songs[si].path, r.input)) { song = state.songs[si]; break; }
      }
      if (!song) { failCount++; continue; }
      try {
        if (!song.analysis) song.analysis = {};
        if (r.grid) {
          song.analysis.grid = Object.assign({}, song.analysis.grid || {}, r.grid);
          if (!song.customBpm && r.bpm) song.analysis.bpm = r.bpm;
        }
        if (r.bpm) {
          song.analysis.bpm = r.bpm;
          if (!song.customBpm) song.bpm = r.bpm;
        }
        var st = Object.assign({}, song.analysis.structure || {});
        if (r.stemFeatures && Array.isArray(r.stemFeatures.voiceSegments) && r.stemFeatures.voiceSegments.length) st.voiceSegments = r.stemFeatures.voiceSegments;
        if (r.structure) {
          if (Array.isArray(r.structure.voiceSegments) && r.structure.voiceSegments.length) st.voiceSegments = r.structure.voiceSegments;
          if (Array.isArray(r.sections) && r.sections.length) { st.sections = r.sections; st.aiSections = r.sections; }
          if (r.structure.dropTime != null) st.dropTime = r.structure.dropTime;
          if (r.structure.chorusStart != null) st.chorusStart = r.structure.chorusStart;
          if (r.structure.chorusEnd != null) st.chorusEnd = r.structure.chorusEnd;
          if (r.structure.firstVocalStart != null) st.firstVocalStart = r.structure.firstVocalStart;
          if (r.structure.lastVocalEnd != null) st.lastVocalEnd = r.structure.lastVocalEnd;
          if (Array.isArray(r.structure.dropCandidates)) {
            st.aiDropCandidates = r.structure.dropCandidates;
            var cands = Array.isArray(st.cueInCandidates) ? st.cueInCandidates.slice() : [];
            var g = song.analysis.grid || {};
            for (var ci = 0; ci < Math.min(3, r.structure.dropCandidates.length); ci++) {
              var dc = r.structure.dropCandidates[ci];
              if (!dc || dc.sec == null) continue;
              cands.push({
                id: 'ai_drop_' + ci,
                label: 'AI ' + (dc.label || '推荐落点') + ' ' + fmtTime(dc.sec),
                sec: dc.sec,
                bar: Math.max(0, Math.round((dc.sec - (g.firstBeat || 0)) / (g.barSec || 1.8)))
              });
            }
            st.cueInCandidates = cands;
          }
          st.ai = {
            summary: r.structure.summary || '',
            dropTime: r.structure.dropTime != null ? r.structure.dropTime : null,
            sections: Array.isArray(r.sections) ? r.sections : [],
            updatedAt: Date.now()
          };
        }
        song.analysis.structure = st;
        song.ai = {
          ready: true,
          summary: (r.structure && r.structure.summary) || ('节拍已校正 · BPM ' + (r.bpm || '—')),
          bpm: r.bpm || null,
          dropTime: r.structure ? r.structure.dropTime : null,
          sections: Array.isArray(r.sections) ? r.sections : [],
          cached: !!r.cached,
          warnings: r.warnings || []
        };
        okCount++;
        if (song.ai.summary) summaries.push(song.ai.summary);
      } catch (e) { failCount++; }
    }
    if (okCount > 0) state.plan = null;
    return { okCount: okCount, failCount: failCount, firstErr: firstErr, summary: summaries.join('；') };
  }

  function pollAiEnhanceJob(jobId) {
    apiGet('/api/live/medley/ai/job?id=' + encodeURIComponent(jobId)).then(function (d) {
      if (!d) throw new Error('AI 任务状态读取失败');
      if (d.status === 'running') {
        state.ai.percent = Number(d.percent) || 0;
        state.ai.stage = d.stage || 'AI 分析中…';
        updateAiPanelDom();
        setTimeout(function () { pollAiEnhanceJob(jobId); }, 750);
        return;
      }
      if (d.status === 'done') {
        state.ai.running = false;
        state.ai.percent = 100;
        state.ai.stage = 'AI 分析完成';
        var applied = applyAiEnhanceResults(d.results || []);
        if (!applied.okCount) {
          state.ai.error = (applied.firstErr || 'AI 分析未返回有效结果');
          render();
          showToast('AI 分析失败：' + state.ai.error, { isError: true });
          return;
        }
        state.ai.error = '';
        state.ai.lastSummary = '已完成 ' + applied.okCount + ' 首' + (applied.failCount ? (' · 失败 ' + applied.failCount + ' 首') : '') + (applied.summary ? ' · ' + applied.summary.split('；')[0] : '');
        render();
        showToast('AI 处理完成，正在按新的节拍与结构重新排歌…');
        replan(false).then(function () {
          showToast('AI 编排完成：可继续手动微调或直接试听/导出');
        }).catch(function () {});
        return;
      }
      state.ai.running = false;
      state.ai.error = d.error || 'AI 分析失败';
      render();
      showToast('AI 分析失败：' + state.ai.error, { isError: true });
    }).catch(function (err) {
      state.ai.running = false;
      state.ai.error = err && err.message ? err.message : String(err);
      render();
      showToast('AI 分析失败：' + state.ai.error, { isError: true });
    });
  }

  function runAiEnhance() {
    if (state.ai.running) return;
    if (!state.ai.ready) { showToast(state.ai.error || '本地 AI 辅助未就绪', { isError: true }); return; }
    if (!state.songs.length) { showToast('请先添加歌曲', { isError: true }); return; }
    var list = [];
    for (var i = 0; i < state.songs.length; i++) {
      if (state.songs[i] && state.songs[i].path) list.push({ path: state.songs[i].path, id: state.songs[i].id });
    }
    if (!list.length) { showToast('已加载歌曲没有本地文件路径', { isError: true }); return; }
    state.ai.running = true;
    state.ai.error = '';
    state.ai.percent = 0;
    state.ai.stage = '提交 AI 分析任务…';
    state.ai.lastSummary = '';
    state.ai.jobId = '';
    render();
    apiPost('/api/live/medley/ai/enhance', { songs: list }).then(function (res) {
      if (!res || !res.jobId) throw new Error((res && res.error) || 'AI 任务创建失败');
      state.ai.jobId = res.jobId;
      pollAiEnhanceJob(res.jobId);
    }).catch(function (err) {
      state.ai.running = false;
      state.ai.error = err && err.message ? err.message : String(err);
      render();
      showToast('启动 AI 分析失败：' + state.ai.error, { isError: true });
    });
  }

  // ===== 主渲染 =====
  function render() {
    if (!rootEl) return;
    captureScroll();

    var plan = state.plan;
    var totalDur = plan ? plan.totalDuration : 0;
    var targetBpm = plan ? plan.targetBpm : (state.options.targetBpm || 128);
    var bpmLabel = state.options.tempoMode === 'perSong' ? '原速' : String(targetBpm);

    var listHtml = '';
    if (!state.songs.length) {
      listHtml = '<div class="fl-empty">' +
        '<strong>把舞曲或文件夹拖进来</strong>' +
        '支持 MP3 / WAV / FLAC / M4A / MP4（最多 30 首）' +
        '<div class="fl-empty-acts">' +
          '<button type="button" class="fl-btn is-orange" id="flEmptyFiles">添加歌曲…</button>' +
          '<button type="button" class="fl-btn" id="flEmptyFolder">文件夹…</button>' +
          '<button type="button" class="fl-btn" id="flEmptyLib">音术曲库</button>' +
        '</div>' +
      '</div>';
    } else {
      for (var i = 0; i < state.songs.length; i++) {
        var sg = state.songs[i];
        var ps = findPlannedSongById(sg.id);
        var isSel = sg.id === state.selectedSongId;
        var bpmTxt = ps
          ? (ps.midRamp && ps.midRamp.enabled
              ? (ps.midRamp.startBpm + '→' + ps.midRamp.endBpm)
              : (Math.abs(ps.playBpm - ps.origBpm) > 0.2 ? (ps.origBpm + '→' + ps.playBpm) : String(ps.origBpm)))
          : '…';
        var keyTxt = ps && ps.key && ps.key.camelot ? ps.key.camelot : '-';
        listHtml += '<div class="fl-chan' + (i % 2 === 1 ? ' is-lane-b' : '') + (isSel ? ' is-selected' : '') + '" draggable="true" data-song-id="' + esc(sg.id) + '" data-song-idx="' + i + '">' +
          '<div class="fl-chan-led"></div>' +
          '<div class="fl-chan-ix">' + (i + 1) + '</div>' +
          '<div class="fl-chan-main">' +
            '<div class="fl-chan-name" title="' + esc(sg.title) + '">' + esc(sg.title) + '</div>' +
            '<div class="fl-chan-meta">' +
              '<span>' + esc(bpmTxt) + ' BPM</span>' +
              (ps && ps.midRamp && ps.midRamp.enabled ? '<span class="fl-pill is-ramp">空拍变速</span>' : '') +
              '<span class="fl-pill is-key">' + esc(keyTxt) + '</span>' +
              (ps ? '<span>' + fmtTime(ps.trimEnd - ps.trimStart) + '</span>' : '') +
              (ps && ps.condense ? '<span class="fl-pill is-cond">精简</span>' : '') +
              (ps && !ps.stable ? '<span class="fl-pill is-warn">不稳</span>' : '') +
              (ps && ps.hasCachedLyrics ? '<span class="fl-pill is-lrc">词</span>' : '') +
              (sg.ai && sg.ai.ready ? '<span class="fl-pill is-ai">AI</span>' : '') +
            '</div>' +
          '</div>' +
          '<button type="button" class="fl-chan-del" data-del-song="' + esc(sg.id) + '" title="移除">✕</button>' +
        '</div>';
      }
    }

    var seamPillsHtml = '';
    if (plan && plan.transitions && plan.transitions.length) {
      seamPillsHtml += '<span class="fl-label" style="margin-right:2px;">接缝</span>';
      for (var ti = 0; ti < plan.transitions.length; ti++) {
        var trItem = plan.transitions[ti];
        var trTip = '跳到第 ' + (ti + 1) + ' 处接缝：' + (KIND_LABEL[trItem.resolvedKind] || trItem.resolvedKind) + ' · ' + fmtBars(trItem.beats);
        seamPillsHtml += '<button type="button" class="fl-seam-pill' + (ti === state.selectedTransIdx ? ' is-active' : '') + '" data-focus-seam="' + ti + '" title="' + esc(trTip) + '">' + (ti + 1) + '</button>';
      }
    }

    var curSong = findSongById(state.selectedSongId);
    var curPs = findPlannedSongById(state.selectedSongId);
    var curIdx = findSongIndexById(state.selectedSongId);
    var songInspHtml = '';
    if (!curSong || !curPs) {
      songInspHtml = '<div style="margin:auto;color:#64748b;">添加并选中歌曲后，可在这里看全曲缩略定位，微调精简、速度、调性、音量与网格</div>';
    } else {
      var keyOpts = '', curKeyCode = curSong.customKey || (curPs.baseKey && curPs.baseKey.camelot) || (curPs.key && curPs.key.camelot) || '';
      for (var ki = 0; ki < CAMELOT_KEYS.length; ki++) keyOpts += '<option value="' + CAMELOT_KEYS[ki].code + '"' + (CAMELOT_KEYS[ki].code === curKeyCode ? ' selected' : '') + '>' + CAMELOT_KEYS[ki].label + '</option>';
      var pitchOpts = '';
      for (var p = -2; p <= 2; p++) pitchOpts += '<option value="' + p + '"' + ((curSong.pitchSemitones || 0) === p ? ' selected' : '') + '>' + (p > 0 ? ('+' + p) : String(p)) + ' 半音</option>';
      var spMode = curSong.speedMode || 'follow', exMode = curSong.extendMode || 'auto';

      songInspHtml = '<div class="fl-insp-head">' +
        '<span class="fl-insp-title">' + (curIdx + 1) + '. ' + esc(curSong.title) + ' <span style="color:#94a3b8;font-weight:400;">(' + fmtTime(curPs.trimStart) + '–' + fmtTime(curPs.trimEnd) + ')</span></span>' +
        '<div style="display:flex;gap:5px;align-items:center;">' +
          '<button type="button" class="fl-btn is-sm is-mint" id="flTrimHeadHereBtn" title="先把鼠标点在这首歌真正的第一个头鼓上，再点此按钮，立刻切掉前面的干声/杂音/废拍！">切掉开头</button>' +
          '<button type="button" class="fl-btn is-sm" id="flResetRangeBtn" title="恢复这首歌从 00:00 完整播放">整首</button>' +
          '<label class="fl-check" title="这首留到副歌第一遍唱完就交给下一首（没有歌词时留到第二段唱完）"><input type="checkbox" id="flCondenseChk"' + (curPs.condense ? ' checked' : '') + '><span>精简</span></label>' +
        '</div>' +
      '</div>' +
      '<div class="fl-mini-overview" id="flMiniOverview" title="全曲缩略图：点击任意位置立即把大画布跳到该处并播放"><canvas id="flMiniWaveCanvas"></canvas></div>' +
      '<div class="fl-insp-grid">' +
        '<div class="fl-field is-full">' +
          '<span class="fl-label">速度</span>' +
          '<div class="fl-ctrl">' +
            '<div class="fl-seg">' +
              '<button type="button" data-speed-mode="follow"' + (spMode === 'follow' ? ' class="is-active"' : '') + ' title="自动延续上一首歌的速度（前面若加速到150，这首自动保持150）">跟随前曲</button>' +
              '<button type="button" data-speed-mode="original"' + (spMode === 'original' ? ' class="is-active"' : '') + '>原速</button>' +
              '<button type="button" data-speed-mode="custom"' + (spMode === 'custom' ? ' class="is-active"' : '') + ' title="接完歌后在这首歌中段空拍处平滑加速/减速到目标 BPM，往后歌曲自动保持此速！">从此首变速</button>' +
            '</div>' +
            (spMode === 'custom'
              ? '<input type="number" class="fl-input is-num is-bpm-target" id="flPlayCustomBpm" min="40" max="250" step="0.5" value="' + esc(curSong.playCustomBpm || curPs.playBpm) + '" title="输入目标 BPM 后回车（如 150）：先按前速接完歌，再在空拍段平滑加速到目标速，往后全跟此速！">' +
                '<span class="fl-label" style="color:#fbbf24;">BPM</span>' +
                (curPs.midRamp && curPs.midRamp.enabled
                  ? '<span class="fl-ramp-badge" title="接完歌后在最空鼓点处自动平滑变速，后续歌曲自动保持 ' + curPs.midRamp.endBpm + ' BPM">空拍 ' + curPs.midRamp.startBpm + '→' + curPs.midRamp.endBpm + '</span>'
                  : '<span style="font-size:10px;color:#a78bfa;">往后全保持此速</span>')
              : '') +
            '<span class="fl-label" style="margin-left:auto;color:#64748b;" title="仅当软件测错这首歌原本的 BPM 时才需要改这里">校准原速</span>' +
            '<input type="number" class="fl-input is-num" style="width:54px;" id="flOrigBpmInput" min="40" max="250" step="0.1" value="' + esc(curPs.origBpm) + '" title="歌曲本身的原始 BPM（不是目标变速）">' +
            '<button type="button" class="fl-btn is-sm" id="flBpmHalf">÷2</button>' +
            '<button type="button" class="fl-btn is-sm" id="flBpmDouble">×2</button>' +
            '<button type="button" class="fl-btn is-sm" id="flTapBpmBtn">敲拍子</button>' +
          '</div>' +
        '</div>' +
        '<div class="fl-field"><span class="fl-label">调性/移调</span><div class="fl-ctrl"><select class="fl-select" id="flKeySel">' + keyOpts + '</select><select class="fl-select" id="flPitchSel">' + pitchOpts + '</select></div></div>' +
        '<div class="fl-field"><span class="fl-label">音量</span><div class="fl-ctrl"><input type="range" class="fl-range" id="flGainRange" min="-12" max="6" step="0.5" value="' + (curSong.gainDb || 0) + '"><span class="fl-val" id="flGainVal">' + ((curSong.gainDb || 0) >= 0 ? '+' : '') + Number(curSong.gainDb || 0).toFixed(1) + 'dB</span></div></div>' +
        '<div class="fl-field"><span class="fl-label">延长</span><div class="fl-ctrl"><div class="fl-seg">' +
          '<button type="button" data-extend-mode="auto"' + (exMode === 'auto' ? ' class="is-active"' : '') + '>自动</button>' +
          '<button type="button" data-extend-mode="intro"' + (exMode === 'intro' ? ' class="is-active"' : '') + '>前奏</button>' +
          '<button type="button" data-extend-mode="outro"' + (exMode === 'outro' ? ' class="is-active"' : '') + '>尾奏</button>' +
          '<button type="button" data-extend-mode="none"' + (exMode === 'none' ? ' class="is-active"' : '') + '>关</button>' +
        '</div></div></div>' +
        '<div class="fl-field"><span class="fl-label">网格</span><div class="fl-ctrl"><input type="range" class="fl-range" id="flGridRange" min="-500" max="500" step="5" value="' + (curSong.gridOffsetMs || 0) + '"><span class="fl-val" id="flGridVal">' + ((curSong.gridOffsetMs || 0) >= 0 ? '+' : '') + (curSong.gridOffsetMs || 0) + 'ms</span><button type="button" class="fl-btn is-sm' + (curSong.gridLocked ? ' is-active' : '') + '" id="flGridLockBtn">' + (curSong.gridLocked ? '已锁' : '固定') + '</button></div></div>' +
        (function () {
          var inCands = (curPs.cueInCandidates || []).slice(0, 3);
          var outCands = (curPs.cueOutCandidates || []).slice(0, 3);
          if (!inCands.length && !outCands.length) return '';
          var html = '<div class="fl-field is-full"><span class="fl-label">候选接点</span><div class="fl-cue-pills">';
          for (var ci = 0; ci < inCands.length; ci++) {
            var ic = inCands[ci];
            var isActIn = Math.abs(curPs.trimStart - ic.time) < 1.0;
            html += '<button type="button" class="fl-cue-pill' + (isActIn ? ' is-active' : '') + '" data-cue-in="' + ic.time + '" title="点击立即设为进歌点并试听">进:' + esc(ic.label || fmtTime(ic.time)) + ' ' + fmtTime(ic.time) + '</button>';
          }
          for (var co = 0; co < outCands.length; co++) {
            var oc = outCands[co];
            var isActOut = Math.abs(curPs.trimEnd - oc.time) < 1.0;
            html += '<button type="button" class="fl-cue-pill is-out' + (isActOut ? ' is-active' : '') + '" data-cue-out="' + oc.time + '" title="点击立即设为出歌点并试听">出:' + esc(oc.label || fmtTime(oc.time)) + ' ' + fmtTime(oc.time) + '</button>';
          }
          html += '</div></div>';
          return html;
        })() +
      '</div>';
    }

    var curTr = (plan && plan.transitions && plan.transitions[state.selectedTransIdx]) ? plan.transitions[state.selectedTransIdx] : null;
    var seamInspHtml = '';
    if (!curTr) {
      seamInspHtml = '<div style="margin:auto;color:#64748b;">添加至少 2 首歌后，可直接在波纹上拖混音框移接点、双击波形画音量包络线、点「自由曲线」手捏过渡曲线</div>';
    } else {
      var kindBtns = '';
      for (var k = 0; k < KIND_OPTIONS.length; k++) {
        var ko = KIND_OPTIONS[k];
        var koTip = ko.id === 'clubBlend' ? ' title="DJ助手金耳朵 V5 默认方案：前32拍无感铺入、32~60拍300Hz零低音丝滑接管、最后4拍准点切底鼓"' : '';
        kindBtns += '<button type="button" class="fl-btn is-sm' + (curTr.resolvedKind === ko.id ? ' is-active' : '') + '" data-quick-kind="' + ko.id + '"' + koTip + '>' + ko.label + '</button>';
      }
      var phaseLockVal = webAudio.seamPhaseMs[curTr.index];
      var syncBadgeHtml = (!curTr.beatMismatch && state.options.autoSync !== false)
        ? '<span style="color:#4ade80;margin-right:8px;">已自动对速 · 底鼓锁相' + (phaseLockVal !== undefined ? (' (' + (phaseLockVal >= 0 ? '+' : '') + phaseLockVal + 'ms → ≤2ms)') : '') + '</span>'
        : '<span style="color:#fbbf24;margin-right:8px;">' + (state.options.autoSync === false ? '未开自动对速' : '不稳拍/速差大，走回声不叠鼓') + '</span>';
      seamInspHtml = '<div class="fl-insp-head">' +
        '<span class="fl-insp-title">接缝 #' + (curTr.index + 1) + '：' + esc(curTr.leftTitle) + ' → ' + esc(curTr.rightTitle) + '</span>' +
        '<div style="display:flex;gap:5px;">' +
          '<button type="button" class="fl-btn is-sm is-orange" id="flQuickListen">▶ 试听</button>' +
          '<button type="button" class="fl-btn is-sm" id="flOpenCurvesBtn">自由曲线…</button>' +
        '</div>' +
      '</div>' +
      '<div class="fl-field"><span class="fl-label">手法</span><div class="fl-ctrl">' + kindBtns + '</div></div>' +
      '<div class="fl-field"><span class="fl-label">长度</span><div class="fl-ctrl fl-len-ctrl">' +
        '<div class="fl-seg">' +
          '<button type="button" data-preset-beats="16"' + (curTr.beats === 16 ? ' class="is-active"' : '') + '>16拍</button>' +
          '<button type="button" data-preset-beats="32"' + (curTr.beats === 32 ? ' class="is-active"' : '') + '>32拍</button>' +
          '<button type="button" data-preset-beats="64"' + (curTr.beats === 64 ? ' class="is-active"' : '') + '>64拍</button>' +
        '</div>' +
        '<button type="button" class="fl-btn is-sm is-icon" id="flQuickMinus">−</button>' +
        '<span class="fl-val" style="min-width:34px;text-align:center;">' + esc(curTr.beats + '拍') + '</span>' +
        '<button type="button" class="fl-btn is-sm is-icon" id="flQuickPlus">+</button>' +
        '<button type="button" class="fl-btn is-sm' + (curTr.locked ? ' is-active' : '') + '" id="flQuickLock">' + (curTr.locked ? '已锁' : '锁定') + '</button>' +
        '<button type="button" class="fl-btn is-sm" id="flQuickReset">恢复自动</button>' +
      '</div></div>' +
      '<div class="fl-field"><span class="fl-label">对拍微调</span><div class="fl-ctrl fl-nudge-ctrl">' +
        '<button type="button" class="fl-btn is-sm" data-nudge-beats="-8" title="把第 ' + (curTr.index + 2) + ' 首歌往前移 8 拍">−8拍</button>' +
        '<button type="button" class="fl-btn is-sm" data-nudge-beats="-4" title="把第 ' + (curTr.index + 2) + ' 首歌往前移 4 拍">−4拍</button>' +
        '<button type="button" class="fl-btn is-sm" data-nudge-beats="-2" title="把第 ' + (curTr.index + 2) + ' 首歌往前移 2 拍">−2拍</button>' +
        '<button type="button" class="fl-btn is-sm" data-nudge-beats="-1" title="把第 ' + (curTr.index + 2) + ' 首歌往前移 1 拍">−1拍</button>' +
        '<button type="button" class="fl-btn is-sm" data-nudge-beats="1" title="把第 ' + (curTr.index + 2) + ' 首歌往后移 1 拍">+1拍</button>' +
        '<button type="button" class="fl-btn is-sm" data-nudge-beats="2" title="把第 ' + (curTr.index + 2) + ' 首歌往后移 2 拍">+2拍</button>' +
        '<button type="button" class="fl-btn is-sm" data-nudge-beats="4" title="把第 ' + (curTr.index + 2) + ' 首歌往后移 4 拍">+4拍</button>' +
        '<button type="button" class="fl-btn is-sm" data-nudge-beats="8" title="把第 ' + (curTr.index + 2) + ' 首歌往后移 8 拍">+8拍</button>' +
      '</div></div>' +
      '<div style="font-size:11px;color:#94a3b8;line-height:1.5;">' +
        syncBadgeHtml + esc(curTr.reason || '') + '<br><span style="color:#64748b;">技巧：直接按住第 2 首歌左右拖动，自动吸附到第 1 首 32 拍段落第 1 拍；滚轮放大可微调</span>' +
      '</div>';
    }

    var trpHtml = '';
    if (state.trpOpen && curTr) {
      var tIdx = curTr.index, tTotal = plan.transitions.length, modalKindBtns = '';
      for (var mk = 0; mk < KIND_OPTIONS.length; mk++) modalKindBtns += '<button type="button" class="fl-btn is-sm' + (curTr.resolvedKind === KIND_OPTIONS[mk].id ? ' is-active' : '') + '" data-trp-kind="' + KIND_OPTIONS[mk].id + '">' + KIND_OPTIONS[mk].label + '</button>';
      var curvesBody = (curTr.curves && curTr.curves.editable)
        ? '<div class="fl-curves-head"><span>抓住圆点自由拖曲线，或拖黄线调交换点（双击恢复默认）</span><div class="fl-legend"><span><i class="fl-dot-out"></i>前一首</span><span><i class="fl-dot-in"></i>后一首</span></div></div><canvas class="fl-curves-canvas" id="flTrpCurvesCanvas"></canvas>'
        : '<div style="padding:26px;text-align:center;color:#94a3b8;">' + esc((curTr.curves && curTr.curves.note) || '回声结束没有可调的曲线') + '</div>';

      trpHtml = '<div class="fl-backdrop is-open" id="flTrpBackdrop"><div class="fl-modal">' +
        '<div class="fl-modal-head"><div style="display:flex;align-items:center;gap:6px;min-width:0;">' +
          '<button type="button" class="fl-btn is-sm is-icon" id="flTrpPrev"' + (tIdx <= 0 ? ' disabled' : '') + '>◀</button>' +
          '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">第 ' + (tIdx + 1) + '/' + tTotal + ' 处混音框 · ' + esc(curTr.leftTitle) + ' → ' + esc(curTr.rightTitle) + '</span>' +
          '<button type="button" class="fl-btn is-sm is-icon" id="flTrpNext"' + (tIdx >= tTotal - 1 ? ' disabled' : '') + '>▶</button>' +
        '</div><button type="button" class="fl-btn is-sm is-ghost" id="flTrpClose">✕</button></div>' +
        '<div class="fl-modal-body">' +
          '<div style="display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap;"><div style="display:flex;gap:6px;">' +
            '<button type="button" class="fl-btn is-sm is-orange" id="flTrpListen">▶ 试听这段</button>' +
            '<button type="button" class="fl-btn is-sm' + (curTr.locked ? ' is-active' : '') + '" id="flTrpLock">' + (curTr.locked ? '解锁' : '锁定') + '</button>' +
            '<button type="button" class="fl-btn is-sm" id="flTrpReset">恢复自动</button>' +
          '</div><button type="button" class="fl-btn is-sm" id="flTrpApplyAll">应用到全部</button></div>' +
          '<div class="fl-field"><span class="fl-label">转场手法</span><div class="fl-ctrl">' + modalKindBtns + '</div></div>' +
          '<div class="fl-field"><span class="fl-label">混音框长度</span><div class="fl-ctrl">' +
            '<button type="button" class="fl-btn is-sm" id="flTrpMinus4">-4拍</button>' +
            '<button type="button" class="fl-btn is-sm is-icon" id="flTrpMinus">−</button>' +
            '<span class="fl-val" style="min-width:86px;text-align:center;">' + esc(fmtBars(curTr.beats)) + '</span>' +
            '<button type="button" class="fl-btn is-sm is-icon" id="flTrpPlus">+</button>' +
            '<button type="button" class="fl-btn is-sm" id="flTrpPlus4">+4拍</button>' +
          '</div></div>' +
          '<div class="fl-curves-box">' + curvesBody + '</div>' +
        '</div></div></div>';
    }

    var exHtml = '';
    if (state.exportOpen) {
      var ext = state.exportKind === 'lyrics' ? state.exportLyricsFormat : (state.exportKind === 'video' ? 'mp4' : state.exportFormat);
      var exRunning = state.exportJob.status === 'running';
      var exDone = state.exportJob.status === 'done' && state.exportJob.result;
      var vMatHtml = '';
      if (state.exportKind === 'video') {
        var vmFoundSelected = false;
        var vmOptions = '<option value="">自动（首曲画面 / 默认背景）</option>';
        for (var vi = 0; vi < state.videoMaterials.length; vi++) {
          var vm = state.videoMaterials[vi];
          var vmSel = !!(state.exportBackgroundPath && vm.path && vm.path === state.exportBackgroundPath);
          if (vmSel) vmFoundSelected = true;
          vmOptions += '<option value="' + esc(vm.id) + '"' + (vmSel ? ' selected' : '') + '>' + esc(vm.title || vm.id) + (vm.seconds ? ' · ' + Math.round(vm.seconds) + '秒' : '') + '</option>';
        }
        if (state.exportBackgroundPath && !vmFoundSelected) {
          vmOptions += '<option value="__local__" selected>' + esc(state.exportBackgroundTitle || String(state.exportBackgroundPath).split(/[\\/]/).pop()) + '</option>';
        }
        vMatHtml = '<div class="fl-field"><span class="fl-label">视频素材</span><div style="flex:1;display:flex;flex-direction:column;gap:5px;min-width:0;">' +
          '<div style="display:flex;gap:6px;min-width:0;align-items:center;">' +
            '<select class="fl-input" id="flExBgSelect" style="flex:1;min-width:0;height:27px;">' + vmOptions + '</select>' +
            '<button type="button" class="fl-btn is-sm" id="flExPickVideo">选择本地视频…</button>' +
            (state.exportBackgroundPath ? '<button type="button" class="fl-btn is-sm is-ghost" id="flExClearVideo">清除</button>' : '') +
          '</div>' +
          '<span class="fl-label" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">当前：' + esc(state.exportBackgroundPath ? (state.exportBackgroundTitle || String(state.exportBackgroundPath).split(/[\\/]/).pop()) : '未选择（自动使用首曲画面 / 默认背景）') + '</span>' +
        '</div></div>';
      }
      exHtml = '<div class="fl-backdrop is-open" id="flExBackdrop"><div class="fl-modal" style="width:500px;">' +
        '<div class="fl-modal-head"><span>导出串烧成品</span><button type="button" class="fl-btn is-sm is-ghost" id="flExClose">✕</button></div>' +
        '<div class="fl-modal-body">' +
          '<div class="fl-field"><span class="fl-label">使用说明</span><span class="fl-val" style="color:#86efac;">免费使用 · 不限次数 · 本地导出</span></div>' +
          '<div class="fl-field"><span class="fl-label">导出类型</span><div class="fl-seg">' +
            '<button type="button" data-ex-kind="audio"' + (state.exportKind === 'audio' ? ' class="is-active"' : '') + '>仅音乐</button>' +
            '<button type="button" data-ex-kind="lyrics"' + (state.exportKind === 'lyrics' ? ' class="is-active"' : '') + '>仅歌词</button>' +
            '<button type="button" data-ex-kind="video"' + (state.exportKind === 'video' ? ' class="is-active"' : '') + '>带画面视频</button>' +
          '</div></div>' +
          vMatHtml +
          '<div class="fl-field"><span class="fl-label">文件名</span><div style="flex:1;display:flex;align-items:center;gap:6px;"><input type="text" class="fl-input" id="flExName" style="flex:1;" value="' + esc(state.medleyName) + '"><span class="fl-label">.' + esc(ext) + '</span></div></div>' +
          (state.exportKind === 'audio'
            ? '<div class="fl-field"><span class="fl-label">音频格式</span><div class="fl-seg"><button type="button" data-ex-fmt="mp3"' + (state.exportFormat === 'mp3' ? ' class="is-active"' : '') + '>MP3 320k</button><button type="button" data-ex-fmt="wav"' + (state.exportFormat === 'wav' ? ' class="is-active"' : '') + '>WAV 无损</button></div></div>' +
              '<div class="fl-field"><span class="fl-label">响度标准</span><div class="fl-ctrl" style="flex-wrap:wrap;"><div class="fl-seg"><button type="button" data-ex-loud="median"' + (state.options.loudnessMode === 'median' ? ' class="is-active"' : '') + '>自然中位数</button><button type="button" data-ex-loud="club"' + (state.options.loudnessMode === 'club' ? ' class="is-active"' : '') + '>夜店大波形 (-7.5)</button><button type="button" data-ex-loud="custom"' + (state.options.loudnessMode === 'custom' ? ' class="is-active"' : '') + '>自定 LUFS</button></div>' +
              (state.options.loudnessMode === 'custom' ? '<input type="range" class="fl-range" id="flExLufsRange" min="-14" max="-6.5" step="0.5" value="' + (state.options.customLufs || -8.5) + '" style="width:92px;"><span class="fl-val" id="flExLufsVal">' + Number(state.options.customLufs || -8.5).toFixed(1) + ' LUFS</span>' : '') + '</div></div>' +
              '<div class="fl-field"><span class="fl-label">同步歌词</span><label class="fl-check"><input type="checkbox" id="flExSyncLrc"' + (state.exportIncludeLyrics ? ' checked' : '') + '><span>同步输出 .lrc/.srt 并写入音术缓存</span></label></div>'
            : '') +
          (state.exportKind === 'lyrics'
            ? '<div class="fl-field"><span class="fl-label">歌词格式</span><div class="fl-seg"><button type="button" data-ex-lrc="lrc"' + (state.exportLyricsFormat === 'lrc' ? ' class="is-active"' : '') + '>LRC</button><button type="button" data-ex-lrc="srt"' + (state.exportLyricsFormat === 'srt' ? ' class="is-active"' : '') + '>SRT</button></div></div>'
            : '') +
          '<div class="fl-field"><span class="fl-label">保存位置</span><div style="flex:1;display:flex;gap:6px;min-width:0;"><div class="fl-path" title="' + esc(state.exportDir) + '">' + esc(state.exportDir || '默认导出目录') + '</div><button type="button" class="fl-btn is-sm" id="flExPickDir">更改…</button></div></div>' +
          (exRunning || state.exportJob.stage ? '<div><div style="display:flex;justify-content:space-between;font-size:11px;color:#fbbf24;margin-bottom:4px;"><span>' + esc(state.exportJob.stage) + '</span><span>' + state.exportJob.percent + '%</span></div><div class="fl-progress"><i style="width:' + state.exportJob.percent + '%"></i></div></div>' : '') +
          (state.exportJob.error ? '<div style="color:#fca5a5;">' + esc(state.exportJob.error) + '</div>' : '') +
          (exDone ? '<div style="display:flex;align-items:center;justify-content:space-between;padding:7px 10px;background:#14261c;border:1px solid #166534;border-radius:4px;color:#86efac;"><span>导出完成</span><button type="button" class="fl-btn is-sm" id="flExReveal">在访达中显示</button></div>' : '') +
        '</div>' +
        '<div class="fl-modal-foot"><span class="fl-label">' + state.songs.length + ' 首 · ' + fmtTime(totalDur) + '</span><div style="display:flex;gap:6px;">' +
          (exRunning ? '<button type="button" class="fl-btn is-danger" id="flExCancel">停止导出</button>' : '<button type="button" class="fl-btn" id="flExClose2">取消</button><button type="button" class="fl-btn is-orange" id="flExStart"' + (!state.songs.length ? ' disabled' : '') + '>开始导出</button>') +
        '</div></div></div></div>';
    }

    var perSongRows = '';
    for (var pi = 0; pi < state.songs.length; pi++) {
      var pItem = findPlannedSongById(state.songs[pi].id);
      if (!pItem) continue;
      perSongRows += '<button type="button" class="fl-menu-item" data-set-global-bpm="' + pItem.origBpm + '"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:140px;">' + (pi + 1) + '. ' + esc(pItem.title) + '</span><span style="color:#94a3b8;">' + pItem.origBpm + ' BPM</span></button>';
    }

    rootEl.innerHTML =
      '<header class="fl-topbar">' +
        '<div class="fl-bar-group">' +
          '<div class="fl-brand"><i class="fl-brand-dot"></i><span>串烧编排台</span></div>' +
          '<div class="fl-transport">' +
            '<button type="button" class="fl-btn is-icon" id="flToStartBtn" title="回到开头">⏮</button>' +
            '<button type="button" class="fl-btn is-icon" id="flPlayBtn" title="0 延迟实时播放 / 暂停（空格）">▶</button>' +
            '<button type="button" class="fl-btn is-icon" id="flStopBtn" title="停止">⏹</button>' +
          '</div>' +
          '<div class="fl-lcd" id="flLcdTimeBox" title="点击切换正数 / 倒数">' +
            '<span class="fl-lcd-time" id="flLcdTime">00:00.0</span><span class="fl-lcd-sub" id="flLcdTotal">/ ' + fmtTime(totalDur) + '</span>' +
          '</div>' +
          '<div class="fl-vu" id="flVuMeter" title="实时立体声输出电平表 (VU)"><div class="fl-vu-track"><div class="fl-vu-bar" id="flVuL"></div></div><div class="fl-vu-track"><div class="fl-vu-bar" id="flVuR"></div></div></div>' +
          '<div class="fl-lcd" id="flLcdBpmBox" title="点击设整体速度 / 每首原速（滚轮微调）">' +
            '<span class="fl-lcd-bpm">' + esc(bpmLabel) + '</span><span class="fl-lcd-sub">BPM ▾</span>' +
          '</div>' +
          '<button type="button" class="fl-btn is-sm' + (state.options.autoSync !== false && state.options.tempoMode === 'global' ? ' is-active' : '') + '" id="flAutoSyncBtn" title="自动对速 + 500fps双频底鼓锁相自动对拍">对速·对拍</button>' +
          '<button type="button" class="fl-btn is-sm' + (state.options.preservePitch !== false ? ' is-active' : '') + '" id="flPreservePitchBtn" title="默认开启「变速不变调」(Master Tempo)；点击切换「变速变调」(黑胶同步升降调)">' + (state.options.preservePitch !== false ? '变速不变调' : '变速变调') + '</button>' +
          (state.songs.length ? '<span id="flEngineBadge" style="font-size:10px;color:#94a3b8;"></span>' : '') +
          (state.busyText ? '<span style="color:#fbbf24;font-size:11px;">⏳ ' + esc(state.busyText) + '</span>' : '') +
        '</div>' +
        '<div class="fl-bar-group">' +
          '<button type="button" class="fl-btn is-icon" id="flUndoBtn"' + (state.undoStack.length ? '' : ' disabled') + ' title="撤销 (⌘Z)">↶</button>' +
          '<button type="button" class="fl-btn is-icon" id="flRedoBtn"' + (state.redoStack.length ? '' : ' disabled') + ' title="重做 (⇧⌘Z)">↷</button>' +
          '<button type="button" class="fl-btn is-smart-sort" id="flRecommendBtn"' + (state.songs.length < 3 ? ' disabled' : '') + ' title="按调性和谐度、BPM 与能量走向一键智能排好最佳接歌顺序">智能排歌</button>' +
          '<button type="button" class="fl-btn" id="flAuditionAllBtn"' + (state.songs.length < 2 ? ' disabled' : '') + '>连听转场</button>' +
          '<button type="button" class="fl-btn is-icon" id="flMoreMenuBtn" title="更多批量操作">⋯</button>' +
          '<button type="button" class="fl-btn" id="flProjectsBtn">工程</button>' +
          '<button type="button" class="fl-btn is-orange" id="flExportBtn"' + (!state.songs.length ? ' disabled' : '') + '>导出…</button>' +
          '<button type="button" class="fl-btn is-ghost" id="flCloseBtn">返回现场</button>' +
        '</div>' +
      '</header>' +

      '<div class="fl-main">' +
        '<aside class="fl-rack" data-drop-kind="medley-songs">' +
          '<div class="fl-mode-tabs">' +
            '<button type="button" data-medley-mode="ai"' + (state.mode === 'ai' ? ' class="is-active"' : '') + '>AI 处理</button>' +
            '<button type="button" data-medley-mode="manual"' + (state.mode === 'manual' ? ' class="is-active"' : '') + '>人工串烧</button>' +
          '</div>' +
          (state.mode === 'ai' ? (
            '<div class="fl-ai-panel">' +
              '<div class="fl-ai-head"><span class="fl-ai-title">本地 AI 辅助</span><span class="fl-ai-state" id="flAiState">' + (state.ai.loading ? '检测中' : (state.ai.running ? '分析中' : (state.ai.ready ? '已就绪' : '未就绪'))) + '</span></div>' +
              '<div class="fl-ai-desc">' + (state.ai.ready ? '结构分析 · 节拍校正 · 人声/鼓点特征，完成后仍可手动微调' : esc(state.ai.loading ? '正在检测本地 AI 环境…' : (state.ai.error || '本地 AI 辅助不可用'))) + '</div>' +
              '<button type="button" class="fl-btn is-orange is-sm fl-ai-run" id="flAiRunBtn"' + ((state.songs.length < 1 || !state.ai.ready || state.ai.running) ? ' disabled' : '') + '>' + (state.ai.running ? 'AI 处理中 ' + (state.ai.percent || 0) + '%' : 'AI 一键分析并编排') + '</button>' +
              '<div class="fl-ai-progress' + (state.ai.running ? ' is-on' : '') + '"><i id="flAiProgressFill" style="width:' + (state.ai.percent || 0) + '%"></i></div>' +
              '<div class="fl-ai-stage" id="flAiStage">' + esc(state.ai.running ? (state.ai.stage || '准备中…') : (state.ai.lastSummary || '')) + '</div>' +
              (state.ai.error && !state.ai.running ? '<div class="fl-ai-err">' + esc(state.ai.error) + '</div>' : '') +
              '<div class="fl-ai-foot">AI 处理与人工串烧共用同一套工程，可随时切换手动微调</div>' +
            '</div>'
          ) : (
            '<div class="fl-manual-tip">人工串烧模式 · 全部参数手动控制</div>'
          )) +
          '<div class="fl-rack-head"><span class="fl-rack-title">歌单 (' + state.songs.length + '/30)</span><button type="button" class="fl-btn is-sm is-orange" id="flAddMenuBtn">+ 添加音乐</button></div>' +
          '<div class="fl-rack-list" id="flRackList">' + listHtml + '</div>' +
        '</aside>' +

        '<section class="fl-stage">' +
          // 1:1 对照 MixTeam 实拍图时间轴工具条：分割 / 删除 / 节拍(手动/固定) / 接缝跳转 / 丝滑缩放滑块 / 适配全曲
          '<div class="fl-pl-bar">' +
            '<div class="fl-pl-bar-left">' +
              '<button type="button" class="fl-btn is-sm is-orange" id="flMixHereBtn"' + (state.songs.length < 2 ? ' disabled' : '') + ' title="先把鼠标点在波纹的任意位置，再点此按钮，下一首歌立刻跳到这里最近的 32 拍第 1 拍 64 拍衔接！">从此处接歌</button>' +
              '<button type="button" class="fl-btn is-sm" id="flAutoDropAllBtn"' + (state.songs.length < 2 ? ' disabled' : '') + ' title="一键自动识别全部歌曲的非人声终极 Drop（起鼓炸点）并按 64 拍对齐衔接">推荐Drop接歌点</button>' +
              '<button type="button" class="fl-btn is-sm" id="flSplitBtn"' + (!curSong ? ' disabled' : '') + ' title="在播放头位置把选中歌曲一刀切开">分割</button>' +
              '<button type="button" class="fl-btn is-sm" id="flDelCurBtn"' + (!curSong ? ' disabled' : '') + ' title="删除选中歌曲">删除</button>' +
              '<span class="fl-label" style="margin-left:4px;">节拍</span>' +
              '<div class="fl-seg">' +
                '<button type="button" id="flManualBeatBtn"' + (state.manualBeatMode ? ' class="is-active"' : '') + ' title="开启后点击波形鼓点直接设为小节第一拍">手动</button>' +
                '<button type="button" id="flTopLockBeatBtn"' + (curSong && curSong.gridLocked ? ' class="is-active"' : '') + ' title="按分析结果固定当前歌曲节拍">固定</button>' +
              '</div>' +
              (seamPillsHtml ? '<div class="fl-seam-pills" style="margin-left:6px;">' + seamPillsHtml + '</div>' : '') +
            '</div>' +
            '<div class="fl-pl-bar-right">' +
              '<button type="button" class="fl-btn is-sm is-icon" id="flZoomOut" title="缩小">−</button>' +
              '<input type="range" class="fl-zoom-slider" id="flZoomSlider" min="2" max="120" step="1" value="' + Math.round(state.timeline.pps) + '" title="拖动滑块或按住 Cmd/Shift+滚轮 丝滑放大缩小波纹（放大切精细微调）">' +
              '<button type="button" class="fl-btn is-sm is-icon" id="flZoomIn" title="放大">+</button>' +
              '<span class="fl-val" id="flZoomVal" style="min-width:44px;text-align:center;">' + Math.round(state.timeline.pps) + 'px/s</span>' +
              '<button type="button" class="fl-btn is-sm" id="flFitBtn">适配全曲</button>' +
            '</div>' +
          '</div>' +

          '<div class="fl-pl-body' + (state.manualBeatMode ? ' is-manual-beat' : '') + '">' +
            '<div class="fl-track-headers">' +
              '<div class="fl-track-hdr"><strong>Track 1</strong><span>A 轨</span></div>' +
              '<div class="fl-track-hdr is-b"><strong>Track 2</strong><span>B 轨</span></div>' +
            '</div>' +
            '<div class="fl-pl-viewport" id="flPlViewport">' +
              '<div class="fl-pl-wrap" id="flPlWrap">' +
                '<canvas class="fl-pl-canvas" id="flPlCanvas"></canvas>' +
                '<div class="fl-pl-overlay" id="flPlOverlay"></div>' +
              '</div>' +
            '</div>' +
          '</div>' +

          '<div class="fl-inspector">' +
            '<div class="fl-insp-sec">' + songInspHtml + '</div>' +
            '<div class="fl-insp-sec">' + seamInspHtml + '</div>' +
          '</div>' +
        '</section>' +
      '</div>' +

      '<div class="fl-menu" id="flTempoMenu">' +
        '<div class="fl-menu-head">整体速度 (BPM)</div>' +
        '<div class="fl-menu-row"><input type="number" class="fl-input is-num" id="flGlobalBpmInp" min="40" max="250" step="0.5" value="' + esc(targetBpm) + '"><span class="fl-label">BPM</span><button type="button" class="fl-btn is-sm is-orange" id="flApplyGlobalBpm">应用</button></div>' +
        '<div class="fl-menu-row" style="gap:4px;margin-top:4px;">' +
          '<button type="button" class="fl-btn is-sm" data-bpm-delta="-2">−2</button>' +
          '<button type="button" class="fl-btn is-sm" data-bpm-delta="-1">−1</button>' +
          '<button type="button" class="fl-btn is-sm" data-bpm-delta="1">+1</button>' +
          '<button type="button" class="fl-btn is-sm" data-bpm-delta="2">+2</button>' +
          '<button type="button" class="fl-btn is-sm" data-set-global-bpm="128">128</button>' +
          '<button type="button" class="fl-btn is-sm" data-set-global-bpm="130">130</button>' +
          '<button type="button" class="fl-btn is-sm" data-set-global-bpm="132">132</button>' +
        '</div>' +
        '<div class="fl-menu-sep"></div>' +
        '<button type="button" class="fl-menu-item' + (state.options.tempoMode === 'perSong' ? ' is-active' : '') + '" id="flPerSongBtn">每首按原速（转场里过渡）</button>' +
        (perSongRows ? '<div class="fl-menu-sep"></div><div class="fl-menu-head">按某一首的原速</div>' + perSongRows : '') +
      '</div>' +
      '<div class="fl-menu" id="flAddMenu">' +
        '<button type="button" class="fl-menu-item" id="flAddFiles">添加歌曲文件…</button>' +
        '<button type="button" class="fl-menu-item" id="flAddFolder">添加文件夹…</button>' +
        '<button type="button" class="fl-menu-item" id="flAddLib">从音术已识别曲库选择…</button>' +
      '</div>' +
      '<div class="fl-menu" id="flMoreMenu">' +
        '<button type="button" class="fl-menu-item" id="flCondenseAll">全部精简（首遍副歌后）</button>' +
        '<button type="button" class="fl-menu-item" id="flFullAll">全部改回完整</button>' +
        '<button type="button" class="fl-menu-item" id="flResetAllTrans">全部转场恢复自动</button>' +
        '<div class="fl-menu-sep"></div>' +
        '<button type="button" class="fl-menu-item is-danger" id="flClearAll">清空歌单</button>' +
      '</div>' +
      trpHtml + exHtml;

    bindEvents();
    updateTransportUI();
    updateEngineBadge();
    drawMiniOverview();
    renderPlaylist();
    restoreScroll();
    if (state.trpOpen) drawTrpCurvesCanvas();
  }

  function bindEvents() {
    if (!rootEl) return;
    var byId = function (id) { return rootEl.querySelector('#' + id); };

    var vp = byId('flPlViewport');
    if (vp) {
      vp.addEventListener('scroll', function () { state.timeline.scrollLeft = vp.scrollLeft; scheduleDrawPlaylistCanvas(); });
      vp.addEventListener('wheel', function (ev) {
        if (ev.metaKey || ev.ctrlKey || ev.shiftKey) {
          ev.preventDefault();
          var rect = vp.getBoundingClientRect();
          scheduleZoom(state.timeline.pps * (ev.deltaY < 0 ? 1.22 : 0.82), ev.clientX - rect.left);
        }
      }, { passive: false });
    }

    if (byId('flCloseBtn')) byId('flCloseBtn').addEventListener('click', closeWorkspace);
    if (byId('flUndoBtn')) byId('flUndoBtn').addEventListener('click', doUndo);
    if (byId('flRedoBtn')) byId('flRedoBtn').addEventListener('click', doRedo);
    if (byId('flToStartBtn')) byId('flToStartBtn').addEventListener('click', function () {
      state.timeline.playheadSec = 0; focusTimelineOnSec(0, true);
      if (state.timeline.playing) playFromTimeline(0); else { updateTransportUI(); drawPlaylistCanvas(); }
    });
    if (byId('flPlayBtn')) byId('flPlayBtn').addEventListener('click', togglePlayPause);
    if (byId('flStopBtn')) byId('flStopBtn').addEventListener('click', stopPlayback);
    if (byId('flLcdTimeBox')) byId('flLcdTimeBox').addEventListener('click', function () { state.timeline.countdown = !state.timeline.countdown; updateTransportUI(); });
    if (byId('flLcdBpmBox')) {
      byId('flLcdBpmBox').addEventListener('click', function (ev) { ev.stopPropagation(); openMenuAt('flTempoMenu', ev.currentTarget); });
      byId('flLcdBpmBox').addEventListener('wheel', function (ev) {
        if (!state.plan) return;
        ev.preventDefault();
        var next = clamp(Number(((Number(state.plan.targetBpm) || 128) + (ev.deltaY < 0 ? (ev.shiftKey ? 1 : 0.5) : (ev.shiftKey ? -1 : -0.5))).toFixed(1)), 40, 250);
        state.options.tempoMode = 'global'; state.options.targetBpm = next; replan(false);
      }, { passive: false });
    }

    if (byId('flAutoSyncBtn')) byId('flAutoSyncBtn').addEventListener('click', function () {
      pushUndo('切换自动对速对拍');
      var turnOn = !(state.options.autoSync !== false && state.options.tempoMode === 'global');
      state.options.autoSync = turnOn;
      state.options.tempoMode = turnOn ? 'global' : 'perSong';
      webAudio.phaseCache = Object.create(null);
      replan(false).then(function () {
        showToast(turnOn ? '已开启自动对速与底鼓自动对拍（误差 ≤2ms）' : '已关闭自动对速（每首按原速播放）');
      });
    });

    if (byId('flPreservePitchBtn')) byId('flPreservePitchBtn').addEventListener('click', function () {
      pushUndo('切换变速不变调');
      var nextKeep = state.options.preservePitch === false;
      state.options.preservePitch = nextKeep;
      webAudio.phaseCache = Object.create(null);
      replan(false).then(function () {
        showToast(nextKeep ? '已切回「变速不变调」（默认：加速/减速保持原唱音调）' : '已切换「变速变调」（加速升调、减速降调，黑胶/打碟机直出）');
      });
    });

    if (byId('flRecommendBtn')) byId('flRecommendBtn').addEventListener('click', function () {
      if (state.songs.length < 3) return; pushUndo('智能排歌'); replan(true).then(function () { showToast('已按调性与能量走向完成智能排歌'); });
    });
    if (byId('flAuditionAllBtn')) byId('flAuditionAllBtn').addEventListener('click', function () {
      if (!state.plan || !state.plan.transitions || !state.plan.transitions.length) return; auditionSeam(0, true);
    });
    if (byId('flProjectsBtn')) byId('flProjectsBtn').addEventListener('click', openProjectsModal);
    if (byId('flExportBtn')) byId('flExportBtn').addEventListener('click', function () { state.exportOpen = true; state.exportJob.error = ''; render(); });
    if (byId('flAddMenuBtn')) byId('flAddMenuBtn').addEventListener('click', function (ev) { ev.stopPropagation(); openMenuAt('flAddMenu', ev.currentTarget); });
    var modeBtns = rootEl.querySelectorAll('[data-medley-mode]');
    for (var mm = 0; mm < modeBtns.length; mm++) {
      modeBtns[mm].addEventListener('click', function () { setMedleyMode(this.getAttribute('data-medley-mode')); });
    }
    if (byId('flAiRunBtn')) byId('flAiRunBtn').addEventListener('click', runAiEnhance);
    if (byId('flMoreMenuBtn')) byId('flMoreMenuBtn').addEventListener('click', function (ev) { ev.stopPropagation(); openMenuAt('flMoreMenu', ev.currentTarget); });

    if (byId('flEmptyFiles')) byId('flEmptyFiles').addEventListener('click', pickNativeFiles);
    if (byId('flEmptyFolder')) byId('flEmptyFolder').addEventListener('click', pickNativeFolder);
    if (byId('flEmptyLib')) byId('flEmptyLib').addEventListener('click', openLibraryPickerModal);

    // 防止点击弹出菜单内部（尤其是 BPM 输入框！）冒泡到 document 导致菜单瞬间闪退关闭！
    var allMenus = rootEl.querySelectorAll('.fl-menu');
    for (var mi = 0; mi < allMenus.length; mi++) {
      allMenus[mi].addEventListener('click', function (ev) { ev.stopPropagation(); });
      allMenus[mi].addEventListener('mousedown', function (ev) { ev.stopPropagation(); });
    }

    var applyGlobalBpm = function () {
      var v = byId('flGlobalBpmInp') ? Number(byId('flGlobalBpmInp').value) : 0;
      if (!Number.isFinite(v) || v < 40 || v > 250) { showToast('整体速度要在 40 到 250 BPM 之间'); return; }
      pushUndo('设置整体速度'); state.options.tempoMode = 'global'; state.options.targetBpm = Number(v.toFixed(2));
      closeAllMenus(); replan(false);
    };
    if (byId('flApplyGlobalBpm')) byId('flApplyGlobalBpm').addEventListener('click', applyGlobalBpm);
    if (byId('flGlobalBpmInp')) byId('flGlobalBpmInp').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') applyGlobalBpm(); });
    var deltaBpms = rootEl.querySelectorAll('[data-bpm-delta]');
    for (var db = 0; db < deltaBpms.length; db++) (function (b) {
      b.addEventListener('click', function () {
        var d = Number(b.getAttribute('data-bpm-delta')) || 0;
        var cur = Number((state.plan && state.plan.targetBpm) || state.options.targetBpm || 128);
        var next = clamp(Number((cur + d).toFixed(1)), 40, 250);
        pushUndo('微调整体速度'); state.options.tempoMode = 'global'; state.options.targetBpm = next;
        closeAllMenus(); replan(false);
      });
    })(deltaBpms[db]);
    if (byId('flPerSongBtn')) byId('flPerSongBtn').addEventListener('click', function () {
      pushUndo('每首按原速'); state.options.tempoMode = 'perSong'; closeAllMenus(); replan(false);
    });
    var setBpms = rootEl.querySelectorAll('[data-set-global-bpm]');
    for (var sb = 0; sb < setBpms.length; sb++) (function (b) {
      b.addEventListener('click', function () { pushUndo('按单曲设整体速度'); state.options.tempoMode = 'global'; state.options.targetBpm = Number(b.getAttribute('data-set-global-bpm')); closeAllMenus(); replan(false); });
    })(setBpms[sb]);

    if (byId('flAddFiles')) byId('flAddFiles').addEventListener('click', function () { closeAllMenus(); pickNativeFiles(); });
    if (byId('flAddFolder')) byId('flAddFolder').addEventListener('click', function () { closeAllMenus(); pickNativeFolder(); });
    if (byId('flAddLib')) byId('flAddLib').addEventListener('click', function () { closeAllMenus(); openLibraryPickerModal(); });
    if (byId('flCondenseAll')) byId('flCondenseAll').addEventListener('click', function () {
      closeAllMenus(); pushUndo('全部精简'); state.options.condense = true;
      for (var i = 0; i < state.songs.length; i++) { state.songs[i].condense = true; state.songs[i].trimEnd = null; }
      replan(false);
    });
    if (byId('flFullAll')) byId('flFullAll').addEventListener('click', function () {
      closeAllMenus(); pushUndo('全部完整'); state.options.condense = false;
      for (var i = 0; i < state.songs.length; i++) { state.songs[i].condense = false; state.songs[i].trimEnd = null; }
      replan(false);
    });
    if (byId('flResetAllTrans')) byId('flResetAllTrans').addEventListener('click', function () { closeAllMenus(); pushUndo('全部恢复自动'); state.transitionOverrides = {}; replan(false); });
    if (byId('flClearAll')) byId('flClearAll').addEventListener('click', function () {
      closeAllMenus(); if (!state.songs.length) return;
      pushUndo('清空歌单'); state.songs = []; state.transitionOverrides = {}; state.plan = null; state.selectedSongId = null; replan(false);
    });

    // 时间轴工具栏：从此处接歌 / 自动找Drop / 分割 / 删除 / 手动节拍 / 固定节拍 / 接缝跳转 / 缩放滑块
    if (byId('flMixHereBtn')) byId('flMixHereBtn').addEventListener('click', mixNextSongAtPlayhead);
    if (byId('flAutoDropAllBtn')) byId('flAutoDropAllBtn').addEventListener('click', function () {
      if (state.songs.length < 2) return;
      pushUndo('一键全部对齐终极 Drop');
      for (var di = 0; di < state.songs.length; di++) {
        state.songs[di].trimStart = null;
        state.songs[di].trimEnd = null;
        state.songs[di].trimInLabel = '';
        state.songs[di].trimOutLabel = '';
        state.songs[di].condense = false;
      }
      state.options.condense = false;
      state.transitionOverrides = {};
      webAudio.phaseCache = Object.create(null);
      replan(false).then(function () {
        showToast('已为全部歌曲推荐最佳 Drop 接歌点（避开人声 · 64 拍低音交换）！');
      });
    });
    if (byId('flSplitBtn')) byId('flSplitBtn').addEventListener('click', splitSelectedSongAtPlayhead);
    if (byId('flDelCurBtn')) byId('flDelCurBtn').addEventListener('click', function () {
      var idx = findSongIndexById(state.selectedSongId);
      if (idx < 0) return;
      pushUndo('删除选中歌曲');
      state.songs.splice(idx, 1);
      state.selectedSongId = state.songs[Math.min(idx, state.songs.length - 1)] ? state.songs[Math.min(idx, state.songs.length - 1)].id : null;
      replan(false);
    });
    if (byId('flManualBeatBtn')) byId('flManualBeatBtn').addEventListener('click', function () {
      state.manualBeatMode = !state.manualBeatMode;
      showToast(state.manualBeatMode ? '节拍网格校正：开（点击波形真实鼓点即可对齐小节第一拍）' : '已退出手动节拍校正');
      render();
    });
    if (byId('flTopLockBeatBtn')) byId('flTopLockBeatBtn').addEventListener('click', function () {
      if (!state.selectedSongId) return;
      mutateSong(state.selectedSongId, '固定节拍', function (s) { s.gridLocked = !s.gridLocked; });
    });

    var seamPills = rootEl.querySelectorAll('[data-focus-seam]');
    for (var sp = 0; sp < seamPills.length; sp++) (function (b) { b.addEventListener('click', function () { focusSeam(Number(b.getAttribute('data-focus-seam'))); }); })(seamPills[sp]);
    if (byId('flZoomIn')) byId('flZoomIn').addEventListener('click', function () { zoomAroundPoint(state.timeline.pps * 1.35); });
    if (byId('flZoomOut')) byId('flZoomOut').addEventListener('click', function () { zoomAroundPoint(state.timeline.pps / 1.35); });
    if (byId('flZoomSlider')) byId('flZoomSlider').addEventListener('input', function (ev) { scheduleZoom(Number(ev.target.value) || 14); });
    if (byId('flFitBtn')) byId('flFitBtn').addEventListener('click', fitTimelineZoom);

    // 单曲全曲缩略图点击定位
    if (byId('flMiniOverview')) byId('flMiniOverview').addEventListener('click', function (ev) {
      var ps = findPlannedSongById(state.selectedSongId);
      if (!ps) return;
      var rect = ev.currentTarget.getBoundingClientRect();
      var srcSec = clamp(((ev.clientX - rect.left) / Math.max(1, rect.width)) * ps.duration, ps.trimStart, ps.trimEnd);
      var tlSec = ps.timelineStart + (srcSec - ps.trimStart) / ps.tempoRatio;
      focusTimelineOnSec(tlSec, true);
      playFromTimeline(tlSec);
    });

    // Playlist 画布点击（普通模式：点哪播哪；按住第 2 首歌左右拖动直接吸附小节/32拍段落第 1 拍；双击加音量控制点！）
    var plCanvas = byId('flPlCanvas');
    if (plCanvas) {
      function getCanvasWorldPos(ev) {
        var cRect = plCanvas.getBoundingClientRect();
        var vRect = vp ? vp.getBoundingClientRect() : cRect;
        return {
          x: (ev.clientX - vRect.left) + (vp ? (vp.scrollLeft || 0) : 0),
          y: ev.clientY - cRect.top,
          h: cRect.height
        };
      }

      plCanvas.addEventListener('mousedown', function (ev) {
        if (ev.button !== 0 || state.manualBeatMode || !state.plan || !state.plan.songs || state.plan.songs.length < 2) return;
        var pos = getCanvasWorldPos(ev);
        var lm = getLaneMetrics(pos.h);
        if (pos.y <= lm.rulerH) return;
        var sec = clamp(pos.x / state.timeline.pps, 0, state.plan.totalDuration || 0);
        var lane = pos.y >= lm.laneY[1] ? 1 : 0;
        for (var i = 1; i < state.plan.songs.length; i++) {
          var ps = state.plan.songs[i];
          if (i % 2 === lane && sec >= ps.timelineStart && sec <= ps.timelineEnd) {
            startTrackClipDrag(ev, i);
            return;
          }
        }
      });

      plCanvas.addEventListener('click', function (ev) {
        if (suppressNextCanvasClick) return;
        if (!state.plan || !state.plan.songs || !state.plan.songs.length) return;
        var pos = getCanvasWorldPos(ev);
        var x = pos.x, y = pos.y;
        var sec = clamp(x / state.timeline.pps, 0, state.plan.totalDuration || 0);
        var lm = getLaneMetrics(pos.h);

        var hitIdx = -1;
        if (y > lm.rulerH) {
          var lane = y >= lm.laneY[1] ? 1 : 0;
          var hitPs = null;
          for (var i = 0; i < state.plan.songs.length; i++) {
            var ps = state.plan.songs[i];
            if (i % 2 === lane && sec >= ps.timelineStart && sec <= ps.timelineEnd) { hitPs = ps; hitIdx = i; break; }
          }
          if (hitPs) {
            if (state.manualBeatMode) {
              // 手动节拍：把点击的鼓点校准为小节第一拍！
              var sg = findSongById(hitPs.id);
              if (sg) {
                var srcSec = hitPs.trimStart + (sec - hitPs.timelineStart) * hitPs.tempoRatio;
                var rawFirst = (sg.analysis && sg.analysis.grid && sg.analysis.grid.firstBeat) || 0;
                var barS = hitPs.barSec || 2.0;
                var diff = ((srcSec - rawFirst) % barS + barS) % barS;
                if (diff > barS * 0.5) diff -= barS;
                mutateSong(sg.id, '手动校准小节第一拍', function (s) { s.gridOffsetMs = Math.round(clamp(diff * 1000, -500, 500)); });
                showToast('已添加小节第一拍（偏移 ' + Math.round(diff * 1000) + 'ms）');
              }
              return;
            }
            if (state.selectedSongId !== hitPs.id) { state.selectedSongId = hitPs.id; render(); }
          }
        }
        // 鼠标点波纹/标尺试听：点哪就从哪播（绝不把你想提前试听的播放头硬拉回第一拍！）；
        // 点击「从此处接歌」时，再把该位置自动磁吸到最近的 32 拍段落第 1 拍！
        state.timeline.playheadSec = sec;
        state.timeline.playheadBeatLabel = '';
        state.timeline.selectedAnchorSec = sec;
        state.timeline.selectedAnchorSongIdx = hitIdx;
        state.timeline.selectedAnchorAt = Date.now();
        playFromTimeline(sec);
      });

      // 双击任意歌曲波形添加音量控制点（1:1 还原：最多 32 个控制点，右键删除）
      plCanvas.addEventListener('dblclick', function (ev) {
        if (!state.plan || !state.plan.songs || !state.plan.songs.length) return;
        var pos = getCanvasWorldPos(ev);
        var x = pos.x, y = pos.y;
        var lm = getLaneMetrics(pos.h);
        if (y <= lm.rulerH) return;
        var sec = clamp(x / state.timeline.pps, 0, state.plan.totalDuration || 0);
        var lane = y >= lm.laneY[1] ? 1 : 0;
        for (var i = 0; i < state.plan.songs.length; i++) {
          var ps = state.plan.songs[i];
          if (i % 2 === lane && sec >= ps.timelineStart && sec <= ps.timelineEnd) {
            var sg = findSongById(ps.id);
            if (!sg) return;
            var pts = Array.isArray(sg.volumePoints) ? sg.volumePoints : [];
            if (pts.length >= 32) { showToast('音量包络线最多添加 32 个控制点'); return; }
            var srcT = Number(clamp(ps.trimStart + (sec - ps.timelineStart) * ps.tempoRatio, ps.trimStart, ps.trimEnd).toFixed(3));
            var db = laneYToDb(y, lm.laneY[lane], lm.trackH);
            mutateSong(sg.id, '添加音量控制点', function (s) {
              if (!Array.isArray(s.volumePoints)) s.volumePoints = [];
              s.volumePoints.push({ t: srcT, db: db });
              s.volumePoints.sort(function (a, b) { return a.t - b.t; });
            });
            showToast('已添加音量控制点（' + (db >= 0 ? '+' : '') + db + ' dB）；拖动调整，右键可删除');
            return;
          }
        }
      });
    }

    // 左侧歌单行
    var chans = rootEl.querySelectorAll('.fl-chan');
    for (var ci = 0; ci < chans.length; ci++) {
      (function (row) {
        var sid = row.getAttribute('data-song-id'), sidx = Number(row.getAttribute('data-song-idx'));
        row.addEventListener('click', function (ev) {
          if (ev.target && ev.target.closest && ev.target.closest('[data-del-song]')) return;
          state.selectedSongId = sid;
          state.timeline.selectedAnchorSec = null;
          state.timeline.selectedAnchorSongIdx = -1;
          render();
          var ps = findPlannedSongById(sid);
          if (ps && vp) {
            var x0 = ps.timelineStart * state.timeline.pps, x1 = ps.timelineEnd * state.timeline.pps;
            if (x1 < vp.scrollLeft || x0 > vp.scrollLeft + vp.clientWidth) focusTimelineOnSec(ps.timelineStart + 2, true);
          }
        });
        row.addEventListener('dragstart', function (ev) { dragSongIdx = sidx; row.classList.add('is-dragging'); if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move'; });
        row.addEventListener('dragend', function () { dragSongIdx = -1; row.classList.remove('is-dragging'); var ds = rootEl.querySelectorAll('.is-drop-before'); for (var d = 0; d < ds.length; d++) ds[d].classList.remove('is-drop-before'); });
        row.addEventListener('dragover', function (ev) { if (dragSongIdx < 0 || dragSongIdx === sidx) return; ev.preventDefault(); row.classList.add('is-drop-before'); });
        row.addEventListener('dragleave', function () { row.classList.remove('is-drop-before'); });
        row.addEventListener('drop', function (ev) {
          row.classList.remove('is-drop-before'); if (dragSongIdx < 0 || dragSongIdx === sidx) return;
          ev.preventDefault(); pushUndo('调整歌曲顺序');
          var moved = state.songs.splice(dragSongIdx, 1)[0];
          state.songs.splice(dragSongIdx < sidx ? sidx - 1 : sidx, 0, moved);
          dragSongIdx = -1; replan(false);
        });
      })(chans[ci]);
    }
    var delBtns = rootEl.querySelectorAll('[data-del-song]');
    for (var di = 0; di < delBtns.length; di++) (function (btn) {
      btn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var sid = btn.getAttribute('data-del-song'), idx = findSongIndexById(sid);
        if (idx < 0) return;
        pushUndo('移除歌曲'); state.songs.splice(idx, 1);
        if (state.selectedSongId === sid) state.selectedSongId = state.songs[Math.min(idx, state.songs.length - 1)] ? state.songs[Math.min(idx, state.songs.length - 1)].id : null;
        replan(false);
      });
    })(delBtns[di]);

    // 底部左半区单曲设置
    var curSong = findSongById(state.selectedSongId), curPs = findPlannedSongById(state.selectedSongId);
    if (curSong && curPs) {
      if (byId('flTrimHeadHereBtn')) byId('flTrimHeadHereBtn').addEventListener('click', trimSelectedSongHeadAtPlayhead);
      if (byId('flResetRangeBtn')) byId('flResetRangeBtn').addEventListener('click', function () {
        mutateSong(curSong.id, '整首不跳过', function (s) { s.trimStart = 0; s.trimEnd = Number(curPs.duration.toFixed(3)); s.condense = false; });
      });
      if (byId('flCondenseChk')) byId('flCondenseChk').addEventListener('change', function (ev) {
        var ck = !!ev.target.checked; mutateSong(curSong.id, ck ? '精简' : '完整', function (s) { s.condense = ck; s.trimEnd = null; });
      });
      var spBtns = rootEl.querySelectorAll('[data-speed-mode]');
      for (var si = 0; si < spBtns.length; si++) (function (b) {
        b.addEventListener('click', function () {
          var mode = b.getAttribute('data-speed-mode');
          mutateSong(curSong.id, '切播放速度', function (s) { s.speedMode = mode; if (mode === 'custom' && !s.playCustomBpm) s.playCustomBpm = curPs.playBpm; });
          if (mode === 'custom') {
            setTimeout(function () {
              var inp = rootEl && rootEl.querySelector('#flPlayCustomBpm');
              if (inp) { try { inp.focus(); inp.select(); } catch (e) {} }
            }, 60);
          }
        });
      })(spBtns[si]);
      if (byId('flPlayCustomBpm')) {
        var commitCustomBpm = function () {
          var el = byId('flPlayCustomBpm');
          var v = el ? Number(el.value) : 0;
          if (Number.isFinite(v) && v >= 40 && v <= 250) {
            var clean = Number(v.toFixed(2));
            webAudio.phaseCache = Object.create(null);
            mutateSong(curSong.id, '从此首变速到 ' + clean + ' BPM', function (s) { s.speedMode = 'custom'; s.playCustomBpm = clean; });
            showToast('已设为 ' + clean + ' BPM：接完歌后在空拍段平滑变速，往后歌曲自动保持 ' + clean + ' BPM');
          }
        };
        byId('flPlayCustomBpm').addEventListener('change', commitCustomBpm);
        byId('flPlayCustomBpm').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') commitCustomBpm(); });
      }
      if (byId('flOrigBpmInput')) byId('flOrigBpmInput').addEventListener('change', function (ev) {
        var v = Number(ev.target.value); if (Number.isFinite(v) && v >= 40 && v <= 250) mutateSong(curSong.id, '改正原速', function (s) { s.customBpm = Number(v.toFixed(2)); s.bpmMultiplier = 1; });
      });
      if (byId('flBpmHalf')) byId('flBpmHalf').addEventListener('click', function () { var n = Number((curPs.origBpm / 2).toFixed(2)); if (n >= 40) mutateSong(curSong.id, '原速减半', function (s) { s.customBpm = n; s.bpmMultiplier = 1; }); });
      if (byId('flBpmDouble')) byId('flBpmDouble').addEventListener('click', function () { var n = Number((curPs.origBpm * 2).toFixed(2)); if (n <= 250) mutateSong(curSong.id, '原速加倍', function (s) { s.customBpm = n; s.bpmMultiplier = 1; }); });
      if (byId('flTapBpmBtn')) byId('flTapBpmBtn').addEventListener('click', function () { openTapBpmModal(curSong); });
      if (byId('flKeySel')) byId('flKeySel').addEventListener('change', function (ev) { mutateSong(curSong.id, '改正调性', function (s) { s.customKey = ev.target.value; }); });
      if (byId('flPitchSel')) byId('flPitchSel').addEventListener('change', function (ev) { mutateSong(curSong.id, '移调', function (s) { s.pitchSemitones = Number(ev.target.value) || 0; }); });
      if (byId('flGainRange')) {
        byId('flGainRange').addEventListener('input', function (ev) { var v = Number(ev.target.value) || 0; if (byId('flGainVal')) byId('flGainVal').textContent = (v >= 0 ? '+' : '') + v.toFixed(1) + 'dB'; });
        byId('flGainRange').addEventListener('change', function (ev) { mutateSong(curSong.id, '调整音量', function (s) { s.gainDb = clamp(Number(ev.target.value) || 0, -12, 6); }); });
      }
      var exBtns = rootEl.querySelectorAll('[data-extend-mode]');
      for (var ei = 0; ei < exBtns.length; ei++) (function (b) {
        b.addEventListener('click', function () { var m = b.getAttribute('data-extend-mode'); mutateSong(curSong.id, '延长方式', function (s) { s.extendMode = m; s.loopIntroBars = m === 'intro' ? 4 : 0; s.loopOutroBars = m === 'outro' ? 4 : 0; }); });
      })(exBtns[ei]);
      if (byId('flGridRange')) {
        byId('flGridRange').addEventListener('input', function (ev) { var v = Number(ev.target.value) || 0; if (byId('flGridVal')) byId('flGridVal').textContent = (v >= 0 ? '+' : '') + v + 'ms'; });
        byId('flGridRange').addEventListener('change', function (ev) { mutateSong(curSong.id, '校正网格', function (s) { s.gridOffsetMs = clamp(Number(ev.target.value) || 0, -500, 500); }); });
      }
      if (byId('flGridLockBtn')) byId('flGridLockBtn').addEventListener('click', function () { mutateSong(curSong.id, '固定节拍', function (s) { s.gridLocked = !s.gridLocked; }); });
      var cueIns = rootEl.querySelectorAll('[data-cue-in]');
      for (var cin = 0; cin < cueIns.length; cin++) (function (b) {
        b.addEventListener('click', function () {
          var t = Number(b.getAttribute('data-cue-in'));
          if (!Number.isFinite(t)) return;
          mutateSong(curSong.id, '切换候选进歌点', function (s) { s.trimStart = Number(t.toFixed(3)); s.trimInLabel = b.textContent.replace(/^进:/, ''); });
        });
      })(cueIns[cin]);
      var cueOuts = rootEl.querySelectorAll('[data-cue-out]');
      for (var cout = 0; cout < cueOuts.length; cout++) (function (b) {
        b.addEventListener('click', function () {
          var t = Number(b.getAttribute('data-cue-out'));
          if (!Number.isFinite(t)) return;
          mutateSong(curSong.id, '切换候选出歌点', function (s) { s.trimEnd = Number(t.toFixed(3)); s.trimOutLabel = b.textContent.replace(/^出:/, ''); });
        });
      })(cueOuts[cout]);
    }

    // 底部右半区当前接缝快捷操控
    var curTr = (state.plan && state.plan.transitions && state.plan.transitions[state.selectedTransIdx]) ? state.plan.transitions[state.selectedTransIdx] : null;
    if (curTr) {
      var qIdx = curTr.index;
      if (byId('flQuickListen')) byId('flQuickListen').addEventListener('click', function () { auditionSeam(qIdx, false); });
      if (byId('flOpenCurvesBtn')) byId('flOpenCurvesBtn').addEventListener('click', function () { state.trpOpen = true; render(); });
      var qKinds = rootEl.querySelectorAll('[data-quick-kind]');
      for (var qk = 0; qk < qKinds.length; qk++) (function (b) {
        b.addEventListener('click', function () {
          var kind = b.getAttribute('data-quick-kind');
          mutateTransition(qIdx, '切换手法', function (ov) { ov.kind = kind; ov.customCurves = null; if (!ov.beats) { ov.beats = kind === 'echoOut' ? 16 : 32; ov.bars = ov.beats / 4; } });
        });
      })(qKinds[qk]);
      var pBeatsBtns = rootEl.querySelectorAll('[data-preset-beats]');
      for (var pb = 0; pb < pBeatsBtns.length; pb++) (function (b) {
        b.addEventListener('click', function () {
          setTransitionBeats(qIdx, Number(b.getAttribute('data-preset-beats')));
        });
      })(pBeatsBtns[pb]);
      var nudgeBtns = rootEl.querySelectorAll('[data-nudge-beats]');
      for (var nb = 0; nb < nudgeBtns.length; nb++) (function (b) {
        b.addEventListener('click', function () {
          nudgeSeamPosition(qIdx, Number(b.getAttribute('data-nudge-beats')));
        });
      })(nudgeBtns[nb]);
      if (byId('flQuickMinus')) byId('flQuickMinus').addEventListener('click', function () { adjustTransitionBeats(qIdx, -4); });
      if (byId('flQuickPlus')) byId('flQuickPlus').addEventListener('click', function () { adjustTransitionBeats(qIdx, 4); });
      if (byId('flQuickLock')) byId('flQuickLock').addEventListener('click', function () { mutateTransition(qIdx, '锁定转场', function (ov) { ov.locked = !ov.locked; }); });
      if (byId('flQuickReset')) byId('flQuickReset').addEventListener('click', function () { pushUndo('恢复自动'); delete state.transitionOverrides[pairKey(curTr.leftId, curTr.rightId)]; replan(false); });
    }

    // 自由多点转场浮窗事件
    if (state.trpOpen && curTr) {
      var tIdx = curTr.index;
      if (byId('flTrpBackdrop')) byId('flTrpBackdrop').addEventListener('click', function (ev) { if (ev.target && ev.target.id === 'flTrpBackdrop') { state.trpOpen = false; render(); } });
      if (byId('flTrpClose')) byId('flTrpClose').addEventListener('click', function () { state.trpOpen = false; render(); });
      if (byId('flTrpPrev')) byId('flTrpPrev').addEventListener('click', function () { if (tIdx > 0) { state.selectedTransIdx = tIdx - 1; render(); } });
      if (byId('flTrpNext')) byId('flTrpNext').addEventListener('click', function () { if (tIdx < state.plan.transitions.length - 1) { state.selectedTransIdx = tIdx + 1; render(); } });
      if (byId('flTrpListen')) byId('flTrpListen').addEventListener('click', function () { auditionSeam(tIdx, false); });
      if (byId('flTrpLock')) byId('flTrpLock').addEventListener('click', function () { mutateTransition(tIdx, '切换锁定', function (ov) { ov.locked = !ov.locked; }); });
      if (byId('flTrpReset')) byId('flTrpReset').addEventListener('click', function () { pushUndo('恢复自动'); delete state.transitionOverrides[pairKey(curTr.leftId, curTr.rightId)]; replan(false); });
      if (byId('flTrpApplyAll')) byId('flTrpApplyAll').addEventListener('click', function () {
        pushUndo('应用到全部');
        for (var i = 0; i < state.plan.transitions.length; i++) {
          var it = state.plan.transitions[i];
          if (it.locked && i !== tIdx) continue;
          state.transitionOverrides[pairKey(it.leftId, it.rightId)] = {
            leftId: it.leftId, rightId: it.rightId, kind: curTr.resolvedKind, beats: curTr.beats, bars: curTr.bars, swap: curTr.swap, locked: it.locked,
            customCurves: curTr._anchors ? JSON.parse(JSON.stringify(curTr._anchors)) : null
          };
        }
        replan(false).then(function () { showToast('已应用到全部未锁定转场'); });
      });
      var mKinds = rootEl.querySelectorAll('[data-trp-kind]');
      for (var mk = 0; mk < mKinds.length; mk++) (function (b) {
        b.addEventListener('click', function () {
          var kind = b.getAttribute('data-trp-kind');
          mutateTransition(tIdx, '切换手法', function (ov) { ov.kind = kind; ov.customCurves = null; if (!ov.beats) { ov.beats = kind === 'echoOut' ? 16 : 32; ov.bars = ov.beats / 4; } });
        });
      })(mKinds[mk]);
      if (byId('flTrpMinus')) byId('flTrpMinus').addEventListener('click', function () { adjustTransitionBeats(tIdx, -1); });
      if (byId('flTrpPlus')) byId('flTrpPlus').addEventListener('click', function () { adjustTransitionBeats(tIdx, 1); });
      if (byId('flTrpMinus4')) byId('flTrpMinus4').addEventListener('click', function () { adjustTransitionBeats(tIdx, -4); });
      if (byId('flTrpPlus4')) byId('flTrpPlus4').addEventListener('click', function () { adjustTransitionBeats(tIdx, 4); });

      // 自由拖动曲线上的任意控制点（或者拖黄线调交换点）
      var cCanvas = byId('flTrpCurvesCanvas');
      if (cCanvas && curTr.curves && curTr.curves.editable) {
        cCanvas.addEventListener('dblclick', function () {
          mutateTransition(tIdx, '恢复默认曲线', function (ov) { ov.swap = 0.5; ov.customCurves = null; });
          showToast('过渡曲线已恢复默认');
        });
        cCanvas.addEventListener('mousedown', function (ev) {
          ev.preventDefault();
          var rect = cCanvas.getBoundingClientRect();
          var padL = 42, plotW = Math.max(60, rect.width - 54);
          var mx = ev.clientX - rect.left, my = ev.clientY - rect.top;
          var anchors = ensureEditableCurveAnchors(curTr);

          // 优先检测是否抓住了某条曲线上的圆点控制点（半径 11px 内）
          var hitPt = null;
          var bestD = 12;
          for (var li = 0; li < CURVE_LANES.length; li++) {
            var ln = CURVE_LANES[li];
            ['out', 'in'].forEach(function (side) {
              var arr = anchors[ln.key][side];
              for (var pi = 0; pi < arr.length; pi++) {
                var hx = padL + arr[pi][0] * plotW;
                var hy = ln.y + 6 + (1 - arr[pi][1]) * (ln.h - 12);
                var d = Math.hypot(mx - hx, my - hy);
                if (d < bestD) { bestD = d; hitPt = { lane: ln, side: side, idx: pi }; }
              }
            });
          }

          if (hitPt) {
            var arr = anchors[hitPt.lane.key][hitPt.side];
            function onMovePt(mv) {
              var rx = mv.clientX - rect.left, ry = mv.clientY - rect.top;
              var val = clamp(1 - (ry - (hitPt.lane.y + 6)) / (hitPt.lane.h - 12), 0, 1);
              var t = arr[hitPt.idx][0];
              if (hitPt.idx > 0 && hitPt.idx < arr.length - 1) {
                var loT = arr[hitPt.idx - 1][0] + 0.04;
                var hiT = arr[hitPt.idx + 1][0] - 0.04;
                t = clamp((rx - padL) / plotW, loT, hiT);
              }
              arr[hitPt.idx] = [Number(t.toFixed(3)), Number(val.toFixed(3))];
              drawTrpCurvesCanvas();
            }
            function onUpPt() {
              window.removeEventListener('mousemove', onMovePt);
              window.removeEventListener('mouseup', onUpPt);
              mutateTransition(tIdx, '自由编辑过渡曲线', function (ov) {
                ov.customCurves = JSON.parse(JSON.stringify(anchors));
              });
            }
            window.addEventListener('mousemove', onMovePt);
            window.addEventListener('mouseup', onUpPt);
          } else {
            // 否则直接拖动黄色竖线调整交换点 swap%
            var latestSwap = curTr.swap || 0.5;
            function onMoveSwap(mv) {
              latestSwap = Number(clamp((mv.clientX - rect.left - padL) / plotW, 0.15, 0.96).toFixed(2));
              curTr.swap = latestSwap;
              drawTrpCurvesCanvas();
            }
            function onUpSwap() {
              window.removeEventListener('mousemove', onMoveSwap);
              window.removeEventListener('mouseup', onUpSwap);
              mutateTransition(tIdx, '拖动交换点', function (ov) { ov.swap = latestSwap; ov.customCurves = null; });
            }
            onMoveSwap(ev);
            window.addEventListener('mousemove', onMoveSwap);
            window.addEventListener('mouseup', onUpSwap);
          }
        });
      }
    }

    // 导出弹窗事件
    if (state.exportOpen) {
      var closeEx = function () { state.exportOpen = false; render(); };
      if (byId('flExBackdrop')) byId('flExBackdrop').addEventListener('click', function (ev) { if (ev.target && ev.target.id === 'flExBackdrop') closeEx(); });
      if (byId('flExClose')) byId('flExClose').addEventListener('click', closeEx);
      if (byId('flExClose2')) byId('flExClose2').addEventListener('click', closeEx);
      if (byId('flExName')) byId('flExName').addEventListener('input', function (ev) { state.medleyName = ev.target.value; });
      if (byId('flExBgSelect')) byId('flExBgSelect').addEventListener('change', function (ev) {
        var val = ev.target.value;
        if (!val) { state.exportBgMaterialId = ''; state.exportBackgroundPath = ''; state.exportBackgroundTitle = ''; render(); return; }
        if (val === '__local__') return;
        for (var mi = 0; mi < state.videoMaterials.length; mi++) {
          if (state.videoMaterials[mi].id === val) {
            state.exportBgMaterialId = val;
            state.exportBackgroundPath = state.videoMaterials[mi].path || '';
            state.exportBackgroundTitle = state.videoMaterials[mi].title || val;
            render();
            return;
          }
        }
      });
      if (byId('flExPickVideo')) byId('flExPickVideo').addEventListener('click', function () {
        apiPost('/api/live/medley/pick', { mode: 'video_single' }).then(function (r) {
          if (r && !r.cancelled && r.files && r.files[0] && r.files[0].path) {
            state.exportBgMaterialId = '';
            state.exportBackgroundPath = r.files[0].path;
            state.exportBackgroundTitle = r.files[0].fileName || String(r.files[0].path).split(/[\\/]/).pop();
            render();
          }
        }).catch(function (err) { showToast('选择视频失败：' + (err && err.message ? err.message : err), { isError: true }); });
      });
      if (byId('flExClearVideo')) byId('flExClearVideo').addEventListener('click', function () {
        state.exportBgMaterialId = ''; state.exportBackgroundPath = ''; state.exportBackgroundTitle = ''; render();
      });
      var ekBtns = rootEl.querySelectorAll('[data-ex-kind]'); for (var ek = 0; ek < ekBtns.length; ek++) (function (b) { b.addEventListener('click', function () { state.exportKind = b.getAttribute('data-ex-kind'); state.exportJob.error = ''; render(); }); })(ekBtns[ek]);
      var efBtns = rootEl.querySelectorAll('[data-ex-fmt]'); for (var ef = 0; ef < efBtns.length; ef++) (function (b) { b.addEventListener('click', function () { state.exportFormat = b.getAttribute('data-ex-fmt'); render(); }); })(efBtns[ef]);
      var elBtns = rootEl.querySelectorAll('[data-ex-loud]'); for (var el = 0; el < elBtns.length; el++) (function (b) { b.addEventListener('click', function () { state.options.loudnessMode = b.getAttribute('data-ex-loud'); replan(false); }); })(elBtns[el]);
      if (byId('flExLufsRange')) {
        byId('flExLufsRange').addEventListener('input', function (ev) { var v = Number(ev.target.value) || -8.5; state.options.customLufs = v; if (byId('flExLufsVal')) byId('flExLufsVal').textContent = v.toFixed(1) + ' LUFS'; });
        byId('flExLufsRange').addEventListener('change', function () { replan(false); });
      }
      var lrBtns = rootEl.querySelectorAll('[data-ex-lrc]'); for (var lr = 0; lr < lrBtns.length; lr++) (function (b) { b.addEventListener('click', function () { state.exportLyricsFormat = b.getAttribute('data-ex-lrc'); render(); }); })(lrBtns[lr]);
      if (byId('flExSyncLrc')) byId('flExSyncLrc').addEventListener('change', function (ev) { state.exportIncludeLyrics = !!ev.target.checked; });
      if (byId('flExPickDir')) byId('flExPickDir').addEventListener('click', function () {
        if (hasNativePick309()) {
          nativePick309('folder', '选择串烧成品保存文件夹').then(function (r) { if (r && !r.cancelled && r.paths && r.paths[0]) { state.exportDir = r.paths[0]; render(); } });
        } else {
          apiPost('/api/live/medley/pick', { mode: 'folder' }).then(function (r) { if (r && !r.cancelled && r.folder) { state.exportDir = r.folder; render(); } });
        }
      });
      if (byId('flExStart')) byId('flExStart').addEventListener('click', startExport);
      if (byId('flExCancel')) byId('flExCancel').addEventListener('click', function () { apiPost('/api/live/medley/export-cancel', { jobId: state.exportJob.jobId }).then(function () { state.exportJob.status = 'cancelled'; state.exportJob.stage = '已停止导出'; render(); }); });
      if (byId('flExReveal')) byId('flExReveal').addEventListener('click', function () { var r = state.exportJob.result; if (r) apiPost('/api/live/medley/reveal', { path: r.bundleDir || r.outDir || r.outPath }); });
    }
  }

  function startExport() {
    if (!state.songs.length) return;
    state.exportJob = { jobId: '', status: 'running', percent: 5, stage: '正在准备导出…', error: '', result: null };
    render();
    if (state.exportKind === 'lyrics') {
      apiPost('/api/live/medley/export-lyrics', {
        songs: state.songs, options: state.options, transitions: getTransitionOverridesList(),
        medleyName: state.medleyName || '音术串烧', format: state.exportLyricsFormat, outputDir: state.exportDir
      }).then(function (res) {
        state.exportJob = { jobId: '', status: 'done', percent: 100, stage: '歌词导出完成（共 ' + res.lineCount + ' 句）', error: '', result: res }; render();
      }).catch(function (err) {
        state.exportJob = { jobId: '', status: 'error', percent: 0, stage: '', error: err.message || '导出失败', result: null }; render();
      });
      return;
    }
    apiPost('/api/live/medley/export', {
      songs: state.songs, options: state.options, transitions: getTransitionOverridesList(),
      medleyName: state.medleyName || '音术串烧', format: state.exportKind === 'video' ? 'mp4' : state.exportFormat,
      outputDir: state.exportDir, exportLyrics: state.exportIncludeLyrics,
      backgroundVideoPath: state.exportKind === 'video' ? (state.exportBackgroundPath || '') : ''
    }).then(function (res) {
      state.exportJob.jobId = res.jobId; pollExportStatus(res.jobId);
    }).catch(function (err) {
      state.exportJob = { jobId: '', status: 'error', percent: 0, stage: '', error: err.message || '启动导出失败', result: null }; render();
    });
  }

  function pollExportStatus(jobId) {
    if (!jobId || state.exportJob.jobId !== jobId) return;
    apiGet('/api/live/medley/export-status?jobId=' + encodeURIComponent(jobId)).then(function (d) {
      if (!d || state.exportJob.jobId !== jobId) return;
      state.exportJob.status = d.status; state.exportJob.percent = d.percent || 0;
      state.exportJob.stage = d.stage || ''; state.exportJob.error = d.error || ''; state.exportJob.result = d.result || null;
      render();
      if (d.status === 'running') setTimeout(function () { pollExportStatus(jobId); }, 650);
      else if (d.status === 'done') {
        showToast('导出完成！');
      }
    }).catch(function () { setTimeout(function () { pollExportStatus(jobId); }, 1200); });
  }

  function openTapBpmModal(song) {
    var mask = document.createElement('div');
    mask.className = 'fl-backdrop is-open';
    var taps = [], calcBpm = 0;
    mask.innerHTML = '<div class="fl-modal" style="width:380px;"><div class="fl-modal-head"><span>敲拍子测原速</span><button type="button" class="fl-btn is-sm is-ghost" data-close="1">✕</button></div><div class="fl-modal-body"><div class="fl-tap-pad" id="flTapPad"><div class="fl-tap-bpm" id="flTapVal">-- BPM</div><div class="fl-label" style="margin-top:8px;">跟着鼓点按空格，或点这里（至少 4 下）</div><div class="fl-label" id="flTapCnt" style="margin-top:4px;">已敲 0 下</div></div><div style="display:flex;justify-content:flex-end;gap:6px;"><button type="button" class="fl-btn" id="flTapReset">重敲</button><button type="button" class="fl-btn is-orange" id="flTapApply" disabled>应用原速</button></div></div></div>';
    function tap() {
      var now = performance.now(); if (taps.length && now - taps[taps.length - 1] > 2500) taps = [];
      taps.push(now); if (taps.length > 16) taps.shift();
      mask.querySelector('#flTapCnt').textContent = '已敲 ' + taps.length + ' 下';
      if (taps.length >= 4) {
        var sum = 0; for (var i = 1; i < taps.length; i++) sum += taps[i] - taps[i - 1];
        calcBpm = Number(clamp(60000 / (sum / (taps.length - 1)), 40, 250).toFixed(1));
        mask.querySelector('#flTapVal').textContent = calcBpm + ' BPM'; mask.querySelector('#flTapApply').disabled = false;
      }
    }
    function onKey(ev) { if (ev.code === 'Space') { ev.preventDefault(); ev.stopPropagation(); tap(); } else if (ev.key === 'Escape') close(); }
    function close() { window.removeEventListener('keydown', onKey, true); if (mask.parentNode) mask.parentNode.removeChild(mask); }
    window.addEventListener('keydown', onKey, true);
    mask.addEventListener('click', function (ev) { if (ev.target === mask || (ev.target && ev.target.getAttribute('data-close') === '1')) close(); });
    mask.querySelector('#flTapPad').addEventListener('click', tap);
    mask.querySelector('#flTapReset').addEventListener('click', function () { taps = []; calcBpm = 0; mask.querySelector('#flTapVal').textContent = '-- BPM'; mask.querySelector('#flTapCnt').textContent = '已敲 0 下'; mask.querySelector('#flTapApply').disabled = true; });
    mask.querySelector('#flTapApply').addEventListener('click', function () { if (calcBpm >= 40) mutateSong(song.id, '敲拍子设原速', function (s) { s.customBpm = calcBpm; s.bpmMultiplier = 1; }); close(); });
    document.body.appendChild(mask);
  }

  function openLibraryPickerModal() {
    apiGet('/api/live/medley/library-songs').then(function (d) {
      var list = (d && d.songs) || [], mask = document.createElement('div');
      mask.className = 'fl-backdrop is-open';
      var rows = !list.length ? '<div class="fl-empty">暂无带本地路径的音术歌词缓存，请直接添加歌曲或拖入。</div>' : list.map(function (s) {
        return '<label style="display:flex;align-items:center;gap:8px;padding:6px 8px;background:#1e2329;border-radius:4px;cursor:pointer;"><input type="checkbox" class="fl-lib-chk" value="' + esc(s.path) + '"><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(s.title || s.fileName) + '</span><span class="fl-pill is-lrc">' + (s.lyricsCount || s.lineCount || 0) + ' 句</span></label>';
      }).join('');
      mask.innerHTML = '<div class="fl-modal"><div class="fl-modal-head"><span>从音术已识别曲库导入</span><button type="button" class="fl-btn is-sm is-ghost" data-close="1">✕</button></div><div class="fl-modal-body">' + rows + '</div><div class="fl-modal-foot"><span class="fl-label">自动带入精准歌词时间戳</span><button type="button" class="fl-btn is-orange" id="flLibAdd">加入歌单</button></div></div>';
      mask.addEventListener('click', function (ev) { if (ev.target === mask || (ev.target && ev.target.getAttribute('data-close') === '1')) { if (mask.parentNode) mask.parentNode.removeChild(mask); } });
      mask.querySelector('#flLibAdd').addEventListener('click', function () {
        var chks = mask.querySelectorAll('.fl-lib-chk:checked'), picked = [];
        for (var c = 0; c < chks.length; c++) picked.push(chks[c].value);
        if (mask.parentNode) mask.parentNode.removeChild(mask);
        if (picked.length) addSongPaths(picked);
      });
      document.body.appendChild(mask);
    }).catch(function (err) { showToast('读取曲库失败：' + (err && err.message ? err.message : err)); });
  }

  function openProjectsModal() {
    fetchInitialState().then(function () {
      var mask = document.createElement('div');
      mask.className = 'fl-backdrop is-open';
      var listHtml = !state.savedProjects.length ? '<div class="fl-empty">暂无已保存工程</div>' : state.savedProjects.map(function (p) {
        return '<div style="display:flex;align-items:center;justify-content:space-between;padding:7px 9px;background:#1e2329;border-radius:4px;"><div><div style="font-weight:600;color:#fff;">' + esc(p.name) + '</div><div class="fl-label">' + (p.songCount || 0) + ' 首</div></div><button type="button" class="fl-btn is-sm is-orange" data-load-proj="' + esc(p.id) + '">打开</button></div>';
      }).join('');
      mask.innerHTML = '<div class="fl-modal"><div class="fl-modal-head"><span>串烧工程</span><button type="button" class="fl-btn is-sm is-ghost" data-close="1">✕</button></div><div class="fl-modal-body"><div style="display:flex;gap:6px;"><input type="text" class="fl-input" id="flProjName" style="flex:1;" value="' + esc(state.medleyName) + '"><button type="button" class="fl-btn is-orange" id="flSaveProj"' + (!state.songs.length ? ' disabled' : '') + '>保存工程</button></div>' + listHtml + '</div></div>';
      mask.addEventListener('click', function (ev) { if (ev.target === mask || (ev.target && ev.target.getAttribute('data-close') === '1')) { if (mask.parentNode) mask.parentNode.removeChild(mask); } });
      var saveBtn = mask.querySelector('#flSaveProj');
      if (saveBtn) saveBtn.addEventListener('click', function () {
        var nameInput = mask.querySelector('#flProjName');
        var name = (nameInput && nameInput.value ? nameInput.value.trim() : '') || state.medleyName; state.medleyName = name;
        apiPost('/api/live/medley/project/save', { name: name, songs: state.songs, options: state.options, transitionOverrides: state.transitionOverrides }).then(function () {
          showToast('已保存工程：' + name);
          if (mask.parentNode) mask.parentNode.removeChild(mask);
        }).catch(function (err) {
          showToast('保存工程失败：' + (err && err.message ? err.message : (err || '未知错误')));
        });
      });
      var lbs = mask.querySelectorAll('[data-load-proj]');
      for (var i = 0; i < lbs.length; i++) (function (b) {
        b.addEventListener('click', function () {
          var projId = b.getAttribute('data-load-proj');
          if (!projId) return;
          apiPost('/api/live/medley/project/load', { id: projId }).then(function (res) {
            var proj = res && res.project; if (!proj) { showToast('工程内容为空或已损坏'); return; }
            state.medleyName = proj.name || state.medleyName; state.songs = Array.isArray(proj.songs) ? proj.songs : [];
            state.options = Object.assign({}, state.options, proj.options || {}); state.transitionOverrides = proj.transitionOverrides || {};
            state.selectedSongId = state.songs[0] ? state.songs[0].id : null;
            if (mask.parentNode) mask.parentNode.removeChild(mask);
            return replan(false, true).then(function () { showToast('已打开工程：' + state.medleyName); }).catch(function (err) {
              showToast('工程重排失败：' + (err && err.message ? err.message : (err || '未知错误')));
            });
          }).catch(function (err) {
            showToast('打开工程失败：' + (err && err.message ? err.message : (err || '未知错误')));
          });
        });
      })(lbs[i]);
      document.body.appendChild(mask);
    }).catch(function (err) {
      showToast('读取工程列表失败：' + (err && err.message ? err.message : (err || '未知错误')));
    });
  }

  function syncLeftOffset() {
    if (!rootEl) return;
    var rail = document.getElementById('fanyuWorkspaceRail');
    var compactNav = document.getElementById('client201CompactNav');
    if (window.innerWidth <= 1000) {
      rootEl.style.left = '0px';
      var topOffset = 0;
      if (rail && rail.getBoundingClientRect) {
        var rr = rail.getBoundingClientRect();
        if (rr.height > 0 && rr.bottom > 0 && rr.width >= window.innerWidth * 0.6) {
          topOffset = Math.max(topOffset, Math.ceil(rr.bottom));
        }
      }
      if (compactNav && compactNav.getBoundingClientRect) {
        var cr = compactNav.getBoundingClientRect();
        if (cr.height > 0 && cr.bottom > 0) {
          topOffset = Math.max(topOffset, Math.ceil(cr.bottom));
        }
      }
      topOffset = Math.max(0, Math.min(topOffset, Math.floor(window.innerHeight * 0.45)));
      rootEl.style.top = topOffset + 'px';
      return;
    }
    rootEl.style.top = '0px';
    if (rail && rail.getBoundingClientRect) {
      var r = rail.getBoundingClientRect();
      if (r.right >= 100 && r.right <= 280) rootEl.style.left = Math.round(r.right) + 'px';
      else rootEl.style.left = '152px';
    }
  }

  function ensureRoot() {
    if (rootEl) return;
    rootEl = document.createElement('div');
    rootEl.id = 'fanyuMedleyStudio304';
    document.body.appendChild(rootEl);
    document.addEventListener('click', function () { closeAllMenus(); });
    window.addEventListener('keydown', function (ev) {
      if (!isOpen) return;
      var tag = ev.target && ev.target.tagName ? ev.target.tagName.toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if ((ev.metaKey || ev.ctrlKey) && ev.shiftKey && ev.key.toLowerCase() === 'z') { ev.preventDefault(); doRedo(); }
      else if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'z') { ev.preventDefault(); doUndo(); }
      else if (ev.code === 'Space') { ev.preventDefault(); togglePlayPause(); }
      else if (ev.key === 'Escape') {
        if (state.trpOpen) { state.trpOpen = false; render(); }
        else if (state.exportOpen) { state.exportOpen = false; render(); }
      }
    });
  }

  function openWorkspace() {
    ensureRoot(); syncLeftOffset(); isOpen = true; rootEl.classList.add('is-open');
    var nav = document.querySelector('#fanyuWorkspaceRail nav');
    if (nav) {
      var entries = nav.querySelectorAll('[data-workspace-entry]');
      for (var i = 0; i < entries.length; i++) {
        if (entries[i] === navBtn) entries[i].setAttribute('aria-current', 'page');
        else entries[i].removeAttribute('aria-current');
      }
    }
    var compactNav = document.getElementById('client201CompactNav');
    if (compactNav) {
      var cBtns = compactNav.querySelectorAll('button');
      for (var ci = 0; ci < cBtns.length; ci++) {
        cBtns[ci].setAttribute('aria-pressed', String(cBtns[ci].getAttribute('data-client201-view') === 'medley'));
      }
    }
    fetchInitialState().then(function () { render(); }).catch(function () { render(); });
  }

  function releaseAudioCachesIfIdle() {
    if (state.exportJob && state.exportJob.status === 'running') return false;
    webAudio.buffers = Object.create(null);
    webAudio.loading = Object.create(null);
    webAudio.phaseCache = Object.create(null);
    webAudio.seamPhaseMs = Object.create(null);
    webAudio.trackPhaseOffsetsBuf = [];
    if (preloadQueue.length) {
      var queued = preloadQueue.splice(0, preloadQueue.length);
      for (var i = 0; i < queued.length; i++) {
        try { if (queued[i] && typeof queued[i].resolve === 'function') queued[i].resolve(null); } catch (e) {}
      }
    }
    waveDecodeCache = Object.create(null);
    if (webAudio.ctx && webAudio.ctx.state === 'running' && typeof webAudio.ctx.suspend === 'function') {
      try { webAudio.ctx.suspend().catch(function () {}); } catch (e) {}
    }
    return true;
  }

  function closeWorkspace() {
    isOpen = false; medleyFolderPendingUntil = 0; stopPlayback(); setDropHighlight(false);
    releaseAudioCachesIfIdle();
    if (rootEl) rootEl.classList.remove('is-open');
    if (navBtn) navBtn.removeAttribute('aria-current');
    var compactMedleyBtn = document.querySelector('#client201CompactNav button[data-client201-view="medley"]');
    if (compactMedleyBtn) compactMedleyBtn.setAttribute('aria-pressed', 'false');
  }

  function setDropHighlight(active) {
    if (!rootEl) return;
    var el = rootEl.querySelector('#flRackList');
    if (el) el.classList.toggle('is-dragover', !!active);
  }

  var medleyDropZones = Object.create(null);
  var medleyFolderPendingUntil = 0;
  function medleyZoneAtPoint(point) {
    if (!isOpen || !rootEl) return null;
    if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
      var el = document.elementFromPoint(point.x, point.y);
      if (el && el.closest && el.closest('#fanyuMedleyStudio304')) return rootEl;
    }
    return null;
  }

  var prevNativeDrag = window.fanyuNativeDrag;
  window.fanyuNativeDrag = function (point) {
    if (isOpen && rootEl) { var hit = !!(point && medleyZoneAtPoint(point)); setDropHighlight(hit); if (hit || !point) return; }
    if (prevNativeDrag) prevNativeDrag(point);
  };
  var prevValidateDrop = window.fanyuValidateNativeDrop;
  window.fanyuValidateNativeDrop = function (point, names) {
    setDropHighlight(false);
    var zone = medleyZoneAtPoint(point);
    if (zone) {
      if (point && point.dropId !== undefined && point.dropId !== null) {
        var did = point.dropId; medleyDropZones[did] = zone;
        setTimeout(function () { delete medleyDropZones[did]; }, 60000);
      }
      return true;
    }
    return prevValidateDrop ? prevValidateDrop(point, names) : false;
  };
  var prevDropScope = window.fanyuNativeDropScope;
  window.fanyuNativeDropScope = function (dropId) { return medleyDropZones[dropId] ? 'medley304' : (prevDropScope ? prevDropScope(dropId) : ''); };
  var prevImportDropped = window.fanyuImportDroppedAssets;
  window.fanyuImportDroppedAssets = async function (assets, point, kind) {
    var dropId = point && point.dropId !== undefined && point.dropId !== null ? point.dropId : null;
    var zone = dropId ? medleyDropZones[dropId] : null;
    if (dropId && zone) delete medleyDropZones[dropId];
    if (!zone) zone = medleyZoneAtPoint(point);
    if (!zone && isOpen && medleyFolderPendingUntil && Date.now() < medleyFolderPendingUntil && (!point || point.picker || typeof point.x !== 'number')) { zone = rootEl; medleyFolderPendingUntil = 0; }
    if (!zone) return prevImportDropped ? prevImportDropped(assets, point, kind) : false;
    var ids = [];
    if (Array.isArray(assets)) {
      for (var i = 0; i < assets.length; i++) {
        var a = assets[i], fname = a ? (a.name || a.filename || '') : '';
        if (a && a.id !== undefined && a.id !== null && typeof fname === 'string' && /\.(mp3|wav|flac|m4a|aac|ogg|aiff?|mp4|mov|m4v|webm)$/i.test(fname)) ids.push(a.id);
      }
    }
    if (!ids.length) { showToast('仅支持拖入 MP3 / WAV / FLAC / M4A / MP4 等音频/视频文件'); return true; }
    addSongAssetIds(ids);
    return true;
  };

  function mountLeftNav() {
    var nav = document.querySelector('#fanyuWorkspaceRail nav:not(#client201CompactNav)') || document.querySelector('#fanyuWorkspaceRail nav');
    if (!nav || document.getElementById('fanyuMedleyNavEntry304')) return false;
    navBtn = document.createElement('button');
    navBtn.type = 'button';
    navBtn.id = 'fanyuMedleyNavEntry304';
    navBtn.className = 'workspace-nav-entry fy304-medley-nav';
    navBtn.setAttribute('data-workspace-entry', 'medley');
    navBtn.title = '打开串烧编排台（WebAudio 0延迟实时混音 · FL水果双轨直拖）';
    navBtn.innerHTML = '<span>一键串烧</span><span class="fy304-nav-badge">新</span>';
    navBtn.addEventListener('click', function () { if (isOpen) closeWorkspace(); else openWorkspace(); });
    nav.appendChild(navBtn);
    var railEl = document.getElementById('fanyuWorkspaceRail');
    if (railEl && !railEl.__fy304MedleyNavBound) {
      railEl.__fy304MedleyNavBound = true;
      railEl.addEventListener('click', function (ev) {
        if (!isOpen) return;
        var compactBtn = ev.target && ev.target.closest ? ev.target.closest('#client201CompactNav button') : null;
        if (compactBtn) {
          var cView = compactBtn.getAttribute('data-client201-view') || '';
          if (cView !== 'medley') closeWorkspace();
          return;
        }
        var target = ev.target && ev.target.closest ? ev.target.closest('[data-workspace-entry]') : null;
        if (target && target !== navBtn && target.getAttribute('data-workspace-entry') !== 'medley') closeWorkspace();
      });
    }
    return true;
  }

  function boot() {
    if (mountLeftNav()) return;
    var tries = 0;
    var timer = setInterval(function () { tries++; if (mountLeftNav() || tries > 40) clearInterval(timer); }, 150);
  }

  window.FanyuMedleyStudio304 = {
    open: openWorkspace,
    close: closeWorkspace,
    addSongPaths: addSongPaths,
    focusSeam: focusSeam,
    playFromTimeline: playFromTimeline,
    stopPlayback: stopPlayback,
    auditionSeam: auditionSeam,
    mutateTransition: mutateTransition,
    setTransitionBeats: setTransitionBeats,
    mixAtPlayhead: mixNextSongAtPlayhead,
    snapSecToBeat: snapTimelineSecToBeat,
    zoomTo: function (pps) { zoomAroundPoint(pps); },
    getAudioLevelDb: getLiveAudioLevelDb,
    getSeamPhaseLockMs: function (idx) { return webAudio.seamPhaseMs[idx]; },
    isAudioReady: function () {
      var list = (state.plan && state.plan.songs && state.plan.songs.length) ? state.plan.songs : state.songs;
      if (!list.length) return false;
      for (var i = 0; i < list.length; i++) {
        var spec = (state.plan && state.plan.songs) ? getAudioSpecForPlannedSong(list[i], i) : { key: list[i].path };
        if (!spec || !webAudio.buffers[spec.key]) return false;
      }
      return true;
    },
    setOptions: function (patch) {
      state.options = Object.assign({}, state.options, patch || {});
      return replan(false);
    },
    mutateSong: mutateSong,
    getState: function () { return state; }
  };

  var resizeTimer = 0;
  window.addEventListener('resize', function () {
    if (!isOpen) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      syncLeftOffset(); drawMiniOverview(); renderPlaylist(); restoreScroll();
      if (state.trpOpen) drawTrpCurvesCanvas();
    }, 80);
  });

  window.addEventListener('scroll', function () {
    if (isOpen && window.innerWidth <= 1000) syncLeftOffset();
  }, true);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
