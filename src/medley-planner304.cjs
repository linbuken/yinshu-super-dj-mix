'use strict';
// 音术 3.0.4 · DJ 自动串烧编排大脑（1:1 还原 MixTeam DJ 全部编排与转场规则）
// 核心能力：
// 1. 推荐顺序（多起点贪心 + 2-opt，综合 BPM 差、Camelot 调性兼容度、能量递进）；
// 2. 单曲 1:1 规则：
//    - 调性覆写（1A~12B）；
//    - 精简开关（留到副歌第一遍唱完就交下一首，不跳过开头！）；
//    - 播放速度（跟随整体 / 原速 / 自定 40~250 BPM，支持原速 ×2/÷2 与敲拍子）；
//    - 音量（-12~+6 dB）与移调（-2~+2 半音）；
//    - 延长模式（auto 按分析结果 / intro 前奏多放 / outro 尾奏多放 / none 不延长）；
//    - 网格校正（gridOffsetMs + gridLocked 固定节拍）；
// 3. 转场 1:1 规则：
//    - 5 种手法：bassSwap（低音交换）/ fade（渐变）/ highToLow（高频到低频）/ lowToHigh（低频到高频）/ echoOut（回声结束）+ none（0 小节）；
//    - 长度支持按拍加减（beats = 0..64，bars = beats / 4），默认 8 小节（32 拍），调性冲突或回声 4 小节（16 拍）；
//    - 生成与 DSP 混音完全一致的双线过渡曲线 curves（音量 / 低频 / 滤波，区分前一首 out / 后一首 in），支持拖动交换点 swap。

const { camelotFromTonic, parseKeyTag } = require('./medley-analyzer304.cjs');

const VALID_KINDS = new Set(['auto', 'clubBlend', 'bassSwap', 'highToLow', 'lowToHigh', 'echoOut', 'fade', 'cut', 'none']);

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function median(arr) {
  if (!arr || !arr.length) return -11.0;
  const s = arr.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) * 0.5;
}

function parseCamelot(code) {
  const m = /^(\d{1,2})([AB])$/i.exec(String(code || '').trim());
  if (!m) return null;
  const num = Number(m[1]);
  const letter = m[2].toUpperCase();
  if (num < 1 || num > 12) return null;
  return { num, letter };
}

function shiftKeyBySemitones(keyObj, semitones) {
  if (!keyObj || typeof keyObj.tonic !== 'number') return keyObj;
  const st = Math.round(Number(semitones) || 0);
  if (!st) return keyObj;
  return camelotFromTonic(keyObj.tonic + st, !!keyObj.minor);
}

// Camelot 调性兼容评分（0~100）与中文关系说明
function evaluateCamelot(keyA, keyB) {
  const a = parseCamelot(keyA && keyA.camelot);
  const b = parseCamelot(keyB && keyB.camelot);
  if (!a || !b) return { score: 60, level: 'unknown', label: '调性未知' };

  const diff = (b.num - a.num + 12) % 12;
  const dist = Math.min(diff, 12 - diff);

  if (a.num === b.num && a.letter === b.letter) {
    return { score: 100, level: 'harmonic', label: `同调 ${a.num}${a.letter}` };
  }
  if (a.num === b.num && a.letter !== b.letter) {
    return { score: 94, level: 'harmonic', label: `大小调互换 ${a.num}${a.letter}→${b.num}${b.letter}` };
  }
  if (dist === 1 && a.letter === b.letter) {
    return { score: 92, level: 'harmonic', label: `相邻和谐 ${a.num}${a.letter}→${b.num}${b.letter}` };
  }
  if (diff === 2 && a.letter === b.letter) {
    return { score: 82, level: 'boost', label: `升两格提能 ${a.num}${a.letter}→${b.num}${b.letter}` };
  }
  if (diff === 7 && a.letter === b.letter) {
    return { score: 78, level: 'boost', label: `升半音提能 ${a.num}${a.letter}→${b.num}${b.letter}` };
  }
  if (dist === 1 && a.letter !== b.letter) {
    return { score: 66, level: 'ok', label: `调性可接 ${a.num}${a.letter}→${b.num}${b.letter}` };
  }
  return { score: 25, level: 'clash', label: `调性冲突 ${a.num}${a.letter}→${b.num}${b.letter}` };
}

function suggestKeySyncShift(keyA, keyB) {
  const base = evaluateCamelot(keyA, keyB);
  if (base.score >= 82) return 0;
  let bestShift = 0;
  let bestScore = base.score;
  for (const st of [-1, 1, -2, 2]) {
    const shifted = shiftKeyBySemitones(keyB, st);
    const ev = evaluateCamelot(keyA, shifted);
    if (ev.score > bestScore + 15) {
      bestScore = ev.score;
      bestShift = st;
    }
  }
  return bestShift;
}

// 获取单曲在当前用户覆盖参数下的有效原速 / 拍距 / 调性
function effectiveSongMeta(song) {
  const analysis = song.analysis || {};
  const rawGrid = analysis.grid || { bpm: 128, firstBeat: 0, stable: false };
  const bpmMul = song.bpmMultiplier === 2 ? 2 : (song.bpmMultiplier === 0.5 ? 0.5 : 1);
  const baseBpm = Number.isFinite(Number(song.customBpm)) && Number(song.customBpm) >= 40 && Number(song.customBpm) <= 250
    ? Number(song.customBpm)
    : clamp((Number(rawGrid.bpm) || 128) * bpmMul, 40, 250);
  const beatSec = 60 / baseBpm;
  const barSec = beatSec * 4;
  const gridOffsetSec = (Number(song.gridOffsetMs) || 0) / 1000;
  const firstBeat = (((Number(rawGrid.firstBeat) || 0) + gridOffsetSec) % barSec + barSec) % barSec;
  const pitchSemitones = clamp(Math.round(Number(song.pitchSemitones) || 0), -2, 2);
  const parsedCustomKey = song.customKey ? parseKeyTag(String(song.customKey)) : null;
  const baseKey = parsedCustomKey || analysis.key || camelotFromTonic(0, true);
  const effectiveKey = shiftKeyBySemitones(baseKey, pitchSemitones);

  return {
    bpm: Number(baseBpm.toFixed(2)),
    beatSec,
    barSec,
    firstBeat,
    stable: rawGrid.stable !== false,
    baseKey,
    key: effectiveKey,
    duration: Number(analysis.duration) || 0,
    loudness: Number.isFinite(Number(analysis.loudness)) ? Number(analysis.loudness) : -11.0,
    energy: Number(analysis.structure && analysis.structure.energy) || 0.6
  };
}

function pairTransitionCost(songA, songB) {
  const a = effectiveSongMeta(songA);
  const b = effectiveSongMeta(songB);
  const bpmDiffPct = Math.abs(b.bpm - a.bpm) / Math.max(40, a.bpm) * 100;
  const cam = evaluateCamelot(a.key, b.key);

  let cost = 0;
  if (bpmDiffPct <= 3) cost += bpmDiffPct * 2;
  else if (bpmDiffPct <= 8) cost += 6 + (bpmDiffPct - 3) * 4.5;
  else cost += 28.5 + (bpmDiffPct - 8) * 9;

  cost += (100 - cam.score) * 0.42;

  const energyDelta = b.energy - a.energy;
  if (energyDelta < -0.25) cost += Math.abs(energyDelta) * 18;
  else if (energyDelta > 0.05 && energyDelta < 0.25) cost -= 3;

  return cost;
}

// 推荐顺序（多起点贪心 + 2-opt 局部最优）
function recommendSongOrder(songs) {
  if (!Array.isArray(songs) || songs.length <= 2) return songs ? songs.slice() : [];
  const n = songs.length;
  const costMat = Array.from({ length: n }, () => new Float64Array(n));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      costMat[i][j] = i === j ? 1e9 : pairTransitionCost(songs[i], songs[j]);
    }
  }

  function routeCost(ord) {
    let total = 0;
    for (let i = 0; i < ord.length - 1; i++) total += costMat[ord[i]][ord[i + 1]];
    const firstMeta = effectiveSongMeta(songs[ord[0]]);
    const lastMeta = effectiveSongMeta(songs[ord[ord.length - 1]]);
    if (firstMeta.energy > lastMeta.energy + 0.2) total += 6;
    return total;
  }

  let bestOrder = null;
  let bestScore = Infinity;

  for (let start = 0; start < n; start++) {
    const used = new Uint8Array(n);
    const ord = [start];
    used[start] = 1;
    for (let step = 1; step < n; step++) {
      const cur = ord[ord.length - 1];
      let nextIdx = -1;
      let nextBest = Infinity;
      for (let j = 0; j < n; j++) {
        if (!used[j] && costMat[cur][j] < nextBest) {
          nextBest = costMat[cur][j];
          nextIdx = j;
        }
      }
      if (nextIdx >= 0) { ord.push(nextIdx); used[nextIdx] = 1; }
    }
    let improved = true;
    while (improved) {
      improved = false;
      for (let i = 1; i < n - 1; i++) {
        for (let k = i + 1; k < n; k++) {
          const cand = ord.slice(0, i).concat(ord.slice(i, k + 1).reverse(), ord.slice(k + 1));
          if (routeCost(cand) + 1e-6 < routeCost(ord)) {
            for (let m = 0; m < n; m++) ord[m] = cand[m];
            improved = true;
          }
        }
      }
    }
    const sc = routeCost(ord);
    if (sc < bestScore) { bestScore = sc; bestOrder = ord; }
  }
  return bestOrder.map(idx => songs[idx]);
}

function snapToBar(sec, firstBeat, barSec, minSec, maxSec) {
  if (!Number.isFinite(barSec) || barSec <= 0.2) return clamp(sec, minSec, maxSec);
  const k = Math.round((sec - firstBeat) / barSec);
  let snapped = firstBeat + k * barSec;
  if (snapped < minSec) snapped += Math.ceil((minSec - snapped) / barSec) * barSec;
  if (snapped > maxSec) snapped -= Math.ceil((snapped - maxSec) / barSec) * barSec;
  return Number(clamp(snapped, minSec, maxSec).toFixed(4));
}

// 优先对齐到 8 小节（32 拍）DJ 大段落第 1 拍，其次 4 小节，再退回小节第 1 拍
function snapToPhrase(sec, firstBeat, barSec, phraseOffsetBars, minSec, maxSec) {
  if (!Number.isFinite(barSec) || barSec <= 0.2) return clamp(sec, minSec, maxSec);
  const base = firstBeat + (Number(phraseOffsetBars) || 0) * barSec;
  for (const mult of [8, 4]) {
    const phraseSec = barSec * mult;
    const k = Math.round((sec - base) / phraseSec);
    const cand = base + k * phraseSec;
    if (cand >= minSec && cand <= maxSec && Math.abs(cand - sec) <= barSec * (mult * 0.52)) {
      return Number(cand.toFixed(4));
    }
  }
  return snapToBar(sec, firstBeat, barSec, minSec, maxSec);
}

function vocalOverlapSeconds(startSec, endSec, voiceSegments) {
  if (!Array.isArray(voiceSegments) || !voiceSegments.length || endSec <= startSec) return 0;
  let overlap = 0;
  for (const seg of voiceSegments) {
    const s = Math.max(startSec, Number(seg[0]) || 0);
    const e = Math.min(endSec, Number(seg[1]) || 0);
    if (e > s) overlap += (e - s);
  }
  return overlap;
}

// 生成与 DSP 渲染 1:1 一致的双线过渡曲线（供转场浮窗实时绘图）
function buildTransitionCurves(kind, swap, beats = 64) {
  if (kind === 'echoOut' || kind === 'none') {
    return { editable: false, note: kind === 'echoOut' ? '回声结束没有可调的曲线' : '0 小节没有混音效果' };
  }
  const totalB = Math.max(8, Number(beats) || 64);
  const s = kind === 'clubBlend'
    ? clamp(Number(swap) || Math.max(0.55, (totalB - 4) / totalB), 0.55, 0.96)
    : clamp(Number(swap) || 0.5, 0.15, 0.85);
  const w = 0.08;
  const s0 = clamp(s - w, 0.02, 0.96);
  const s1 = clamp(s + w, 0.04, 0.98);
  const N = 32;
  const gainOut = [], gainIn = [], lowOut = [], lowIn = [], filterOut = [], filterIn = [];
  for (let i = 0; i <= N; i++) {
    const p = i / N;
    let gO = 1, gI = 1, lO = 1, lI = 1, fO = 1, fI = 1;
    if (kind === 'clubBlend') {
      // DJ助手 · 老板金耳朵校准 V5 隐形混音曲线：
      // 前32拍(0..0.5): A全频撑场，B零低音、轻铺10%中频/22%高频；
      // 32..60拍(0.5..s): B中高频丝滑爬升到100%，A中频让位100%->22%，B低音仍0%；
      // 最后4拍(s..1.0): 准点300Hz 0.5拍等功率切底鼓，A柔退到0%，B满格接管！
      const midFrac = 0.50;
      const swapW = Math.min(0.018, 0.5 / totalB);
      const rampFrac = Math.max(1e-4, s - midFrac);
      const tailFrac = Math.max(1e-4, 1.0 - s);
      const swapU = clamp((p - (s - swapW * 0.5)) / swapW, 0, 1);
      lO = Math.max(0, Math.cos(0.5 * Math.PI * swapU));
      lI = Math.max(0, Math.sin(0.5 * Math.PI * swapU));
      const uRamp = clamp((p - midFrac) / rampFrac, 0, 1);
      const uTail = clamp((p - s) / tailFrac, 0, 1);
      gO = p < midFrac ? 1.0 : (p < s ? (1.0 - 0.78 * Math.pow(uRamp, 1.35)) : (0.22 * (1.0 - uTail)));
      gI = p < midFrac ? (0.10 * clamp(p / midFrac, 0, 1)) : (p < s ? (0.10 + 0.90 * Math.pow(uRamp, 1.25)) : 1.0);
      fO = p < midFrac ? 1.0 : (p < s ? (1.0 - 0.65 * Math.pow(uRamp, 1.30)) : (0.35 * (1.0 - uTail)));
      fI = p < midFrac ? (0.22 * clamp(p / midFrac, 0, 1)) : (p < s ? (0.22 + 0.78 * Math.pow(uRamp, 1.20)) : 1.0);
    } else if (kind === 'bassSwap') {
      // 前一首音量维持到 swap 后柔和收尾，后一首从 0 推入到 swap 附近到位
      gO = p < 0.72 ? 1 - 0.18 * (p / 0.72) : Math.max(0, 0.82 * (1 - (p - 0.72) / 0.28));
      gI = p < 0.28 ? (p / 0.28) * 0.82 : 0.82 + 0.18 * ((p - 0.28) / 0.72);
      const tLow = p <= s0 ? 0 : (p >= s1 ? 1 : (p - s0) / (s1 - s0));
      const smooth = 0.5 - 0.5 * Math.cos(Math.PI * tLow);
      lO = 1 - smooth;
      lI = smooth;
      fO = 1; fI = 1;
    } else if (kind === 'highToLow') {
      gO = Math.cos(p * Math.PI * 0.5);
      gI = Math.sin(p * Math.PI * 0.5);
      lO = clamp(1 - p / Math.max(0.2, s), 0, 1);
      lI = clamp((p - s * 0.4) / Math.max(0.2, 1 - s * 0.4), 0, 1);
      fO = 1 - p * 0.85; // 高通切低频扫走
      fI = 0.2 + p * 0.8;
    } else if (kind === 'lowToHigh') {
      gO = Math.cos(p * Math.PI * 0.5);
      gI = Math.sin(p * Math.PI * 0.5);
      lO = clamp(1 - p / Math.max(0.2, s), 0, 1);
      lI = clamp((p - s * 0.35) / Math.max(0.2, 1 - s * 0.35), 0, 1);
      fO = Math.max(0.15, 1 - p * 0.75);
      fI = Math.min(1, 0.15 + p * 0.85);
    } else if (kind === 'fade') {
      gO = Math.cos(p * Math.PI * 0.5);
      gI = Math.sin(p * Math.PI * 0.5);
      lO = gO; lI = gI;
      fO = 1; fI = 1;
    } else if (kind === 'cut') {
      gO = p < s ? 1 : 0;
      gI = p < s ? 0 : 1;
      lO = gO; lI = gI;
      fO = 1; fI = 1;
    }
    const tp = Number(p.toFixed(3));
    gainOut.push([tp, Number(clamp(gO, 0, 1).toFixed(3))]);
    gainIn.push([tp, Number(clamp(gI, 0, 1).toFixed(3))]);
    lowOut.push([tp, Number(clamp(lO, 0, 1).toFixed(3))]);
    lowIn.push([tp, Number(clamp(lI, 0, 1).toFixed(3))]);
    filterOut.push([tp, Number(clamp(fO, 0, 1).toFixed(3))]);
    filterIn.push([tp, Number(clamp(fI, 0, 1).toFixed(3))]);
  }
  return {
    editable: true,
    swap: s,
    gain: { out: gainOut, in: gainIn },
    low: { out: lowOut, in: lowIn },
    filter: { out: filterOut, in: filterIn }
  };
}

// 从结尾倒推真正「尾奏最后头鼓边界」与后半段 32 拍(8小节)段落基准：
// 解决中文舞曲中段经常插 2~4 小节间奏导致「从开头往后数 32 拍到结尾错拍」的行业痛点！
function detectTailPhraseAnchor(song, meta) {
  const wb = song && song.analysis && song.analysis.structure && song.analysis.structure.waveBands;
  if (!wb || !wb.data || !meta || !meta.barSec || meta.duration < 45) return null;
  let bytes;
  try { bytes = Buffer.from(wb.data, 'base64'); } catch (_) { return null; }
  const fps = wb.fps || 10;
  const frames = Math.floor(bytes.length / 3);
  if (frames < 80) return null;

  const barSec = meta.barSec;
  const fb = meta.firstBeat || 0;
  const nBars = Math.floor((meta.duration - fb) / barSec);
  if (nBars < 24) return null;

  const barLo = new Float32Array(nBars);
  for (let b = 0; b < nBars; b++) {
    const s0 = fb + b * barSec;
    const f0 = Math.max(0, Math.floor(s0 * fps));
    const f1 = Math.min(frames, Math.ceil((s0 + barSec) * fps));
    let sl = 0, c = 0;
    for (let f = f0; f < f1; f++) { sl += bytes[f * 3]; c++; }
    barLo[b] = c ? sl / c : 0;
  }
  const sorted = Array.from(barLo).sort((a, b) => a - b);
  const medLo = Math.max(25, sorted[Math.floor(sorted.length * 0.65)] || 100);

  let lastKickBar = nBars - 1;
  while (lastKickBar > 16 && barLo[lastKickBar] < medLo * 0.50) lastKickBar--;
  const tailAnchorBar = Math.min(nBars, lastKickBar + 1);
  const tailPhraseOffsetBars = ((tailAnchorBar % 8) + 8) % 8;
  const tailAnchorSec = Number(clamp(fb + tailAnchorBar * barSec, 0, meta.duration).toFixed(3));
  return { tailAnchorBar, tailPhraseOffsetBars, tailAnchorSec, nBars, medLo };
}

// 像职业 Club DJ 一样定位无密集人声的「终极 Drop / 尾奏纯鼓接歌点」（严格从结尾倒推 32 拍第 1 拍！）：
// 铁律：① 绝不在密集人声处接歌！② 找不到干净无密集人声的 Drop 时，宁愿稳稳落在「尾奏倒数 64 拍纯鼓段」，方便客户自己拖动或微调！
function detectFinalDropMixStart(song, meta) {
  const wb = song && song.analysis && song.analysis.structure && song.analysis.structure.waveBands;
  if (!wb || !wb.data || !meta || !meta.barSec || meta.duration < 90) return null;
  let bytes;
  try { bytes = Buffer.from(wb.data, 'base64'); } catch (_) { return null; }
  const fps = wb.fps || 10;
  const frames = Math.floor(bytes.length / 3);
  if (frames < 100) return null;

  const barSec = meta.barSec;
  const fb = meta.firstBeat || 0;
  const nBars = Math.floor((meta.duration - fb) / barSec);
  if (nBars < 64) return null;

  const barLo = new Float32Array(nBars);
  const barMi = new Float32Array(nBars);
  for (let b = 0; b < nBars; b++) {
    const s0 = fb + b * barSec;
    const f0 = Math.max(0, Math.floor(s0 * fps));
    const f1 = Math.min(frames, Math.ceil((s0 + barSec) * fps));
    let sl = 0, sm = 0, c = 0;
    for (let f = f0; f < f1; f++) { sl += bytes[f * 3]; sm += bytes[f * 3 + 1]; c++; }
    barLo[b] = c ? sl / c : 0;
    barMi[b] = c ? sm / c : 0;
  }
  const sortedLo = Array.from(barLo).sort((a, b) => a - b);
  const medLo = Math.max(25, sortedLo[Math.floor(sortedLo.length * 0.65)] || 100);
  const midSlice = Array.from(barMi.subarray(Math.floor(nBars * 0.25), Math.floor(nBars * 0.80))).sort((a, b) => a - b);
  const chorusMi = midSlice.length ? (midSlice[Math.floor(midSlice.length * 0.80)] || 130) : 130;
  const voiceSegs = (song.analysis && song.analysis.structure && Array.isArray(song.analysis.structure.voiceSegments))
    ? song.analysis.structure.voiceSegments : [];
  const lastVocEnd = Number(song.analysis && song.analysis.structure && song.analysis.structure.lastVocalEnd) || 0;

  // 从结尾倒找最后一个扎实底鼓小节作为尾奏基准点（倒数 16 小节 = 64 拍）
  let lastKickBar = nBars - 1;
  while (lastKickBar > 24 && barLo[lastKickBar] < medLo * 0.50) lastKickBar--;
  const tailAnchorBar = Math.min(nBars, lastKickBar + 1);

  // 从结尾往回按 8 小节（32 拍）逐段扫描：优先找「干净无密集人声的真 Drop / 尾奏纯鼓段」
  const minScanBar = Math.floor(nBars * 0.62);
  let best = null;
  for (let stepsBack = 2; ; stepsBack++) {
    const b = tailAnchorBar - stepsBack * 8;
    if (b < minScanBar) break;
    if (b + 16 > nBars) continue;

    let pre4 = 0, pre8 = 0, post8 = 0, post16 = 0, postSecond8 = 0, postMi16 = 0;
    for (let k = 1; k <= 4; k++) pre4 += barLo[Math.max(0, b - k)];
    for (let k = 1; k <= 8; k++) pre8 += barLo[Math.max(0, b - k)];
    for (let k = 0; k < 8; k++) post8 += barLo[Math.min(nBars - 1, b + k)];
    for (let k = 0; k < 16; k++) {
      const bi = Math.min(nBars - 1, b + k);
      post16 += barLo[bi];
      postMi16 += barMi[bi];
      if (k >= 8) postSecond8 += barLo[bi];
    }
    pre4 /= 4; pre8 /= 8; post8 /= 8; post16 /= 16; postSecond8 /= 8; postMi16 /= 16;
    if (post8 < medLo * 0.62 || post16 < medLo * 0.58 || postSecond8 < medLo * 0.48) continue;

    const secStart = fb + b * barSec;
    const mixSpanSec = barSec * 16;
    const vocSec = voiceSegs.length ? vocalOverlapSeconds(secStart, secStart + mixSpanSec, voiceSegs) : 0;
    const vocRatio = vocSec / Math.max(1, mixSpanSec);
    const afterLastVocal = lastVocEnd > 60 && secStart >= lastVocEnd - barSec * 4;
    const midDropFrac = clamp((chorusMi - postMi16) / Math.max(25, chorusMi), -0.3, 0.7);

    // 铁律：绝对禁止落在密集唱词区！（除非已是最后一段尾奏 stepsBack===2 作为兜底）
    const isVocalClean = vocRatio <= 0.26 || (midDropFrac >= 0.16 && vocRatio <= 0.65) || afterLastVocal;
    if (!isVocalClean && stepsBack > 2) continue;

    const jump4 = post8 - pre4;
    const jump8 = post8 - pre8;
    const isRealDrop = jump4 >= 8;
    const isOutro = stepsBack === 2;
    if (!isRealDrop && !isOutro && vocRatio > 0.22 && midDropFrac < 0.16) continue;

    const vocalScore = vocRatio <= 0.15 ? 65 : (vocRatio <= 0.28 ? 42 : (midDropFrac >= 0.18 ? 35 : -50));
    const outroSafetyBonus = isOutro ? 34 : (stepsBack === 3 ? 16 : 0);
    const dropJumpScore = Math.max(0, jump4) * 1.15 + Math.max(0, jump8) * 0.55;
    const midDropScore = midDropFrac >= 0.14 ? (midDropFrac * 70) : 0;
    const postVocBonus = afterLastVocal ? 22 : 0;
    const score = vocalScore + outroSafetyBonus + dropJumpScore + midDropScore + postVocBonus;
    if (!best || score > best.score) {
      best = { b, stepsBack, isOutro, isRealDrop, vocRatio, score };
    }
  }

  // 兜底：若前面所有段落都有密集人声，直接稳稳落在「尾奏倒数 64 拍（16小节）」，绝不撞人声！
  const chosenBar = best ? best.b : Math.max(0, tailAnchorBar - 16);
  const chosenStepsBack = best ? best.stepsBack : 2;
  const isOutroFallback = !best || (best.isOutro && !best.isRealDrop);
  const mixStartSec = Number(clamp(fb + chosenBar * barSec, 0, Math.max(0, meta.duration - barSec * 16)).toFixed(3));
  const outEndSec = Number(clamp(mixStartSec + barSec * 16, mixStartSec + barSec * 8, meta.duration).toFixed(3));
  const phraseNum = Math.max(1, Math.round(chosenBar / 8) + 1);
  return {
    mixStartSec,
    outEndSec,
    phraseNum,
    stepsBack: chosenStepsBack,
    isOutroFallback
  };
}

// 职业 DJ 歌中空拍平滑变速定位：绝不在前后接歌重叠鼓点里变速！
// 自动在接完歌之后、下一处接歌之前的独播中段，扫描低频鼓点最轻的「空拍/间奏/分解段」平滑推速（如 128→150 BPM）！
function detectMidSongRampWindow(song, meta, trimStart, trimEnd, inBpm, outBpm) {
  if (!Number.isFinite(inBpm) || !Number.isFinite(outBpm) || Math.abs(outBpm - inBpm) < 0.5) return null;
  const inRatio = Number(clamp(inBpm / Math.max(40, meta.bpm), 0.5, 2.0).toFixed(6));
  const outRatio = Number(clamp(outBpm / Math.max(40, meta.bpm), 0.5, 2.0).toFixed(6));
  const barSec = Math.max(0.5, meta.barSec || (240 / Math.max(60, meta.bpm)));
  const fb = meta.firstBeat || 0;
  const spanSec = Math.max(1, trimEnd - trimStart);

  // 前后各严格预留至少 16 小节（64 拍接歌区）+ 2 小节缓冲，绝不侵入接歌重叠鼓点！
  const marginIn = Math.min(barSec * 18, spanSec * 0.28);
  const marginOut = Math.min(barSec * 18, spanSec * 0.28);
  let safeStart = trimStart + marginIn;
  let safeEnd = trimEnd - marginOut;
  if (safeEnd - safeStart < barSec * 4) {
    safeStart = trimStart + spanSec * 0.30;
    safeEnd = trimEnd - spanSec * 0.30;
  }
  const availBars = Math.floor((safeEnd - safeStart) / barSec);
  const wantBars = Math.abs(outBpm - inBpm) >= 12 ? 8 : 4; // 跨度大用 8 小节(32拍)丝滑慢加，小幅用 4 小节(16拍)
  const rampBars = clamp(wantBars, 2, Math.max(2, Math.min(12, availBars)));
  const rampSrcLen = rampBars * barSec;

  // 默认退路：取安全中段 40% 处对齐小节第一拍
  let bestStartSrc = snapToBar(safeStart + Math.max(0, (safeEnd - safeStart - rampSrcLen) * 0.35), fb, barSec, safeStart, Math.max(safeStart, safeEnd - rampSrcLen));
  let bestLowRatio = 0.5;

  const wb = song.analysis && song.analysis.structure && song.analysis.structure.waveBands;
  if (wb && wb.data && wb.fps > 0) {
    const bytes = Buffer.from(wb.data, 'base64');
    const fps = wb.fps;
    const frames = Math.floor(bytes.length / 3);
    const nBars = Math.floor((meta.duration - fb) / barSec);
    if (frames > 80 && nBars >= 16) {
      const barLo = new Float32Array(nBars);
      for (let b = 0; b < nBars; b++) {
        const s0 = fb + b * barSec;
        const f0 = Math.max(0, Math.floor(s0 * fps));
        const f1 = Math.min(frames, Math.ceil((s0 + barSec) * fps));
        let sl = 0, c = 0;
        for (let f = f0; f < f1; f++) { sl += bytes[f * 3]; c++; }
        barLo[b] = c ? sl / c : 100;
      }
      const sorted = Array.from(barLo).sort((a, b) => a - b);
      const medLo = Math.max(20, sorted[Math.floor(sorted.length * 0.65)] || 100);
      const bStart = Math.max(0, Math.ceil((safeStart - fb) / barSec));
      const bEnd = Math.min(nBars - rampBars, Math.floor((safeEnd - rampSrcLen - fb) / barSec));
      let bestCost = Infinity;
      for (let b = bStart; b <= bEnd; b++) {
        let sumLo = 0;
        for (let k = 0; k < rampBars; k++) sumLo += barLo[b + k];
        const avgLo = sumLo / rampBars;
        const lowRatio = avgLo / medLo;
        // 优先低频底鼓最空（Breakdown/空拍间奏），同等空拍下略偏中前段（30%..65%）让后半段早点进入新速度高潮！
        const frac = (fb + b * barSec - trimStart) / spanSec;
        const posBias = Math.abs(frac - 0.45) * 0.14;
        const cost = lowRatio + posBias;
        if (cost < bestCost) {
          bestCost = cost;
          bestLowRatio = Number(lowRatio.toFixed(2));
          bestStartSrc = Number(clamp(fb + b * barSec, safeStart, Math.max(safeStart, safeEnd - rampSrcLen)).toFixed(3));
        }
      }
    }
  }

  const startSrcSec = Number(clamp(bestStartSrc, trimStart + 2, Math.max(trimStart + 2, trimEnd - rampSrcLen - 2)).toFixed(3));
  const endSrcSec = Number(clamp(startSrcSec + rampSrcLen, startSrcSec + 1, trimEnd - 1).toFixed(3));
  const avgRatio = 0.5 * (inRatio + outRatio);
  const seg1PlaySec = Number(((startSrcSec - trimStart) / inRatio).toFixed(3));
  const rampPlaySec = Number(((endSrcSec - startSrcSec) / avgRatio).toFixed(3));
  const seg3PlaySec = Number(((trimEnd - endSrcSec) / outRatio).toFixed(3));

  return {
    enabled: true,
    startBpm: Number(inBpm.toFixed(2)),
    endBpm: Number(outBpm.toFixed(2)),
    inRatio,
    outRatio,
    bars: rampBars,
    startSrcSec,
    endSrcSec,
    seg1PlaySec,
    rampPlaySec,
    seg3PlaySec,
    lowRatio: bestLowRatio,
    startTlSec: 0,
    endTlSec: 0
  };
}

// 像 rekordbox 一样自动识别一首歌的「真正第一个头鼓（第 1 拍重底鼓）」：
// - 若曲头第 1 小节已经有扎实底鼓（标准 32/64 拍 DJ 起鼓前奏），直接返回 null 保留完整 00:00 前奏；
// - 若前面有干声、DJ 报幕、氛围铺垫或乱节奏没有真正底鼓，自动定位到真正起鼓的头鼓第 1 拍，让接歌默认从头鼓对准（前面的部分自动不放出来，点「整首」仍可随时恢复）！
function detectFirstKickSec(song, meta) {
  const wb = song && song.analysis && song.analysis.structure && song.analysis.structure.waveBands;
  if (!wb || !wb.data || !wb.fps || !meta || !meta.barSec || meta.duration < 45) return null;
  const bytes = Buffer.from(wb.data, 'base64');
  const fps = wb.fps;
  const frames = Math.floor(bytes.length / 3);
  if (frames < 80) return null;

  const beatSec = meta.beatSec || (meta.barSec / 4);
  const barSec = meta.barSec;
  const fb = meta.firstBeat || 0;
  const nBars = Math.floor((meta.duration - fb) / barSec);
  if (nBars < 16) return null;

  const barLo = new Float32Array(nBars);
  for (let b = 0; b < nBars; b++) {
    const s0 = fb + b * barSec;
    const f0 = Math.max(0, Math.floor(s0 * fps));
    const f1 = Math.min(frames, Math.ceil((s0 + barSec) * fps));
    let sl = 0, c = 0;
    for (let f = f0; f < f1; f++) { sl += bytes[f * 3]; c++; }
    barLo[b] = c ? sl / c : 0;
  }
  const sorted = Array.from(barLo).sort((a, b) => a - b);
  const medLo = Math.max(25, sorted[Math.floor(sorted.length * 0.65)] || 100);

  // 第 1 小节已有扎实底鼓 -> 完整保留 00:00 DJ 起鼓前奏，绝不误切！
  const head4Avg = (barLo[0] + barLo[1] + barLo[2] + barLo[3]) * 0.25;
  if (barLo[0] >= medLo * 0.50 && head4Avg >= medLo * 0.54) {
    return null;
  }

  // 在前 65 秒内扫描第一个「连续扎实四拍底鼓」真正砸进来的头鼓位置
  const maxScanBar = Math.min(nBars - 16, Math.floor(65 / barSec));
  for (let b = 1; b <= maxScanBar; b++) {
    const next4 = (barLo[b] + barLo[b + 1] + barLo[b + 2] + barLo[b + 3]) * 0.25;
    if (barLo[b] >= medLo * 0.56 && next4 >= medLo * 0.55) {
      // 精细回查上一小节后半段，看头鼓是不是提前 1~3 拍就已经稳稳进来了
      let kickSec = fb + b * barSec;
      if (b >= 1) {
        for (let bt = 0; bt < 4; bt++) {
          const b0 = fb + ((b - 1) * 4 + bt) * beatSec;
          const f0 = Math.max(0, Math.floor(b0 * fps));
          const f1 = Math.min(frames, Math.ceil((b0 + beatSec) * fps));
          let sBt = 0, cBt = 0;
          for (let f = f0; f < f1; f++) { sBt += bytes[f * 3]; cBt++; }
          const btAvg = cBt ? sBt / cBt : 0;
          if (btAvg >= medLo * 0.62) {
            // 确认该拍之后到小节尾都维持扎实底鼓（过滤单次干声爆音）
            let restOk = true;
            for (let k = bt + 1; k < 4; k++) {
              const r0 = fb + ((b - 1) * 4 + k) * beatSec;
              const rf0 = Math.max(0, Math.floor(r0 * fps));
              const rf1 = Math.min(frames, Math.ceil((r0 + beatSec) * fps));
              let sr = 0, cr = 0;
              for (let f = rf0; f < rf1; f++) { sr += bytes[f * 3]; cr++; }
              if ((cr ? sr / cr : 0) < medLo * 0.54) { restOk = false; break; }
            }
            if (restOk) {
              kickSec = b0;
              break;
            }
          }
        }
      }
      if (kickSec > fb + beatSec * 0.6) {
        return Number(clamp(kickSec, 0, Math.max(0, meta.duration - barSec * 16)).toFixed(3));
      }
      return null;
    }
  }
  return null;
}

// 计算单曲有效使用范围（第 2 首起自动像 rekordbox 一样识别真正头鼓并对齐第 1 拍；默认自动锁定终极 Final Drop + 64 拍出歌！）
function computeSongRange(song, globalCondense, songIndex, totalSongs) {
  const meta = effectiveSongMeta(song);
  const st = (song.analysis && song.analysis.structure) || {};
  const audibleStart = Number.isFinite(st.audibleStart) ? st.audibleStart : 0;
  const audibleEnd = Number.isFinite(st.audibleEnd) && st.audibleEnd > 2 ? st.audibleEnd : meta.duration;
  const condense = typeof song.condense === 'boolean' ? song.condense : !!globalCondense;
  const autoDrop = (songIndex < totalSongs - 1) ? detectFinalDropMixStart(song, meta) : null;
  const autoFirstKick = detectFirstKickSec(song, meta);
  const tailAnchor = detectTailPhraseAnchor(song, meta);

  // 关键 DJ 铁律：
  // 1. 第 2 首起，若曲头前面是干声/杂音/无底鼓铺垫（autoFirstKick != null），自动把真正头鼓对准接歌第 1 拍（前面不放出，点「整首」随时可还原）！
  // 2. 正常起鼓前奏（<=22s，含 32/64 拍标准 DJ 前奏）完整保留曲头第 1 拍，绝不砍掉前 16/24 拍！
  const rawRecIn = Number.isFinite(st.recommendedIn) ? st.recommendedIn : audibleStart;
  const keepFullDjIntro = audibleStart < 8 && rawRecIn > audibleStart + 2 && rawRecIn <= 22;
  let startSec = songIndex === 0
    ? audibleStart
    : (autoFirstKick != null ? autoFirstKick : (keepFullDjIntro ? audibleStart : rawRecIn));
  let endSec = songIndex === totalSongs - 1
    ? audibleEnd
    : (autoDrop ? autoDrop.outEndSec : (Number.isFinite(st.recommendedOut) ? st.recommendedOut : audibleEnd));
  let inLabel = songIndex === 0
    ? '曲头起鼓(完整前奏)'
    : (autoFirstKick != null
        ? `🥁 自动对齐头鼓(${String(Math.floor(autoFirstKick / 60)).padStart(2, '0')}:${String(Math.floor(autoFirstKick % 60)).padStart(2, '0')})`
        : (keepFullDjIntro ? '曲头起鼓(完整前奏)' : (st.recommendedInLabel || '前奏起鼓点')));
  let outLabel = songIndex === totalSongs - 1
    ? '曲尾结束'
    : (autoDrop
        ? (autoDrop.isOutroFallback ? `🥁 尾奏纯鼓接歌(倒数${autoDrop.stepsBack}段·1拍)` : `💥 推荐Drop(尾-${autoDrop.stepsBack}段·1拍)`)
        : (st.recommendedOutLabel || '尾奏收束'));

  const phraseOffsetBars = (song.analysis && song.analysis.grid && Number(song.analysis.grid.phraseOffsetBars)) || 0;
  if (condense && meta.duration > 55) {
    // MixTeam 原版精简规则：进歌点照常从前奏/头鼓进，只把出歌点提前到「副歌第一遍唱完就交下一首」
    if (autoFirstKick == null) {
      startSec = (songIndex === 0 || startSec < 16)
        ? snapToBar(startSec, meta.firstBeat, meta.barSec, 0, Math.max(0, audibleEnd - meta.barSec * 8))
        : snapToPhrase(startSec, meta.firstBeat, meta.barSec, phraseOffsetBars, 0, Math.max(0, audibleEnd - meta.barSec * 8));
    }
    if (Number.isFinite(st.condenseOut) && st.condenseOut > startSec + meta.barSec * 16) {
      endSec = snapToPhrase(st.condenseOut, meta.firstBeat, meta.barSec, phraseOffsetBars, startSec + meta.barSec * 16, audibleEnd);
      outLabel = '精简（首遍副歌后）';
    } else {
      endSec = snapToPhrase(Math.min(audibleEnd, startSec + (audibleEnd - startSec) * 0.52), meta.firstBeat, meta.barSec, phraseOffsetBars, startSec + meta.barSec * 16, audibleEnd);
      outLabel = '精简（第二段唱完）';
    }
  } else {
    if (autoFirstKick == null) {
      startSec = (songIndex === 0 || startSec < 16)
        ? snapToBar(startSec, meta.firstBeat, meta.barSec, 0, Math.max(0, audibleEnd - meta.barSec * 8))
        : snapToPhrase(startSec, meta.firstBeat, meta.barSec, phraseOffsetBars, 0, Math.max(0, audibleEnd - meta.barSec * 8));
    }
    if (!autoDrop) {
      endSec = songIndex === totalSongs - 1
        ? snapToBar(endSec, meta.firstBeat, meta.barSec, Math.min(audibleEnd, startSec + meta.barSec * 8), meta.duration)
        : snapToPhrase(endSec, meta.firstBeat, meta.barSec, phraseOffsetBars, Math.min(audibleEnd, startSec + meta.barSec * 8), meta.duration);
    }
  }

  let isCustomIn = false;
  let isCustomOut = false;
  if (song.trimStart != null && Number.isFinite(Number(song.trimStart)) && Number(song.trimStart) >= 0) {
    startSec = clamp(Number(song.trimStart), 0, Math.max(0, meta.duration - 4));
    isCustomIn = true;
    inLabel = song.trimInLabel || '手动进歌点';
  }
  if (song.trimEnd != null && Number.isFinite(Number(song.trimEnd)) && Number(song.trimEnd) > startSec + 4) {
    endSec = clamp(Number(song.trimEnd), startSec + 4, meta.duration);
    isCustomOut = true;
    outLabel = song.trimOutLabel || '手动出歌点';
  }

  return {
    startSec: Number(startSec.toFixed(3)),
    endSec: Number(endSec.toFixed(3)),
    condense,
    isCustomIn,
    isCustomOut,
    inLabel,
    outLabel,
    autoDrop,
    autoFirstKick,
    tailAnchor
  };
}

function buildMedleyPlan(songs, rawOptions = {}, existingTransitions = []) {
  const options = {
    tempoMode: rawOptions.tempoMode === 'perSong' ? 'perSong' : 'global',
    autoSync: rawOptions.autoSync !== false,
    preservePitch: rawOptions.preservePitch !== false,
    targetBpm: Number.isFinite(Number(rawOptions.targetBpm)) && Number(rawOptions.targetBpm) >= 40 && Number(rawOptions.targetBpm) <= 250
      ? Number(rawOptions.targetBpm) : null,
    condense: !!rawOptions.condense,
    loudnessMode: rawOptions.loudnessMode === 'club' ? 'club' : (rawOptions.loudnessMode === 'custom' ? 'custom' : 'median'),
    customLufs: Number.isFinite(Number(rawOptions.customLufs)) ? Number(clamp(Number(rawOptions.customLufs), -16, -6).toFixed(1)) : -8.5,
    autoLoopExtend: rawOptions.autoLoopExtend !== false
  };

  if (!Array.isArray(songs) || !songs.length) {
    return { options, targetBpm: 128, targetLoudness: -11, songs: [], transitions: [], chapters: [], totalDuration: 0 };
  }

  const metas = songs.map(effectiveSongMeta);
  const targetBpm = options.targetBpm || Number(median(metas.map(m => m.bpm)).toFixed(2));
  const medianLoudness = Number(median(metas.map(m => m.loudness)).toFixed(2));
  const targetLoudness = options.loudnessMode === 'club'
    ? -8.0
    : (options.loudnessMode === 'custom' ? options.customLufs : clamp(medianLoudness, -15.5, -7.5));

  // 职业 DJ 阶梯式变速：前面保持统一 BPM，若第 k 首设置了「从此首变速（如 150 BPM）」：
  // 1) 第 k 首先以「上一首的速度（如 128）」进歌，确保接缝 64 拍零跑马；
  // 2) 接完歌后在第 k 首中段空拍/Breakdown 平滑加速到 150 BPM；
  // 3) 从第 k+1 首起，所有「跟随前曲」歌曲自动保持 150 BPM，直到后面某首再改新速度（如 130）！
  let runningBpm = targetBpm;

  const plannedSongs = songs.map((song, idx) => {
    const meta = metas[idx];
    const range = computeSongRange(song, options.condense, idx, songs.length);
    const autoGainDb = Number(clamp(targetLoudness - meta.loudness, -10, 6).toFixed(2));
    const userGainDb = clamp(Number(song.gainDb) || 0, -12, 6);
    const totalGainDb = Number(clamp(autoGainDb + userGainDb, -12, 8).toFixed(2));

    const speedMode = (song.speedMode === 'original' || song.speedMode === 'custom') ? song.speedMode : 'follow';
    let inBpm = meta.bpm;
    let outBpm = meta.bpm;

    if (speedMode === 'custom' && Number.isFinite(Number(song.playCustomBpm)) && Number(song.playCustomBpm) >= 40 && Number(song.playCustomBpm) <= 250) {
      const want = Number(song.playCustomBpm);
      outBpm = want;
      if (idx > 0 && options.autoSync !== false && options.tempoMode === 'global' && Math.abs(want - runningBpm) >= 0.5) {
        const inRatioCand = runningBpm / meta.bpm;
        if (inRatioCand >= 0.65 && inRatioCand <= 1.55) {
          inBpm = runningBpm;
        } else {
          inBpm = want;
        }
      } else {
        inBpm = want;
      }
      runningBpm = outBpm;
    } else if (speedMode === 'original' || options.autoSync === false) {
      inBpm = meta.bpm;
      outBpm = meta.bpm;
    } else if (options.tempoMode === 'global') {
      // 放宽自动对速范围至 0.72~1.35（完整支持 128→150 / 150→128 等夜店大跨度提速不掉链子！）
      const ratio = runningBpm / meta.bpm;
      if (ratio >= 0.72 && ratio <= 1.35 && (meta.stable || song.gridLocked)) {
        inBpm = runningBpm;
        outBpm = runningBpm;
      }
    }

    const inTempoRatio = Number(clamp(inBpm / Math.max(40, meta.bpm), 0.5, 2.0).toFixed(6));
    const outTempoRatio = Number(clamp(outBpm / Math.max(40, meta.bpm), 0.5, 2.0).toFixed(6));
    const midRamp = detectMidSongRampWindow(song, meta, range.startSec, range.endSec, inBpm, outBpm);
    const tempoRatio = outTempoRatio;
    const playBpm = outBpm;

    // 延长模式（auto 按分析结果 / intro 前奏多放 / outro 尾奏多放 / none 不延长）
    const extendMode = (song.extendMode === 'intro' || song.extendMode === 'outro' || song.extendMode === 'none') ? song.extendMode : 'auto';
    const loopIntroBars = extendMode === 'intro' ? Math.max(4, clamp(Math.round(Number(song.loopIntroBars) || 4), 0, 8))
      : (extendMode === 'none' ? 0 : clamp(Math.round(Number(song.loopIntroBars) || 0), 0, 8));
    const loopOutroBars = extendMode === 'outro' ? Math.max(4, clamp(Math.round(Number(song.loopOutroBars) || 4), 0, 8))
      : (extendMode === 'none' ? 0 : clamp(Math.round(Number(song.loopOutroBars) || 0), 0, 8));

    return {
      id: song.id,
      path: song.path,
      title: song.title || (song.analysis && song.analysis.title) || song.fileName,
      artist: song.artist || (song.analysis && song.analysis.artist) || '',
      hasVideo: !!(song.analysis && song.analysis.hasVideo),
      hasCachedLyrics: !!(song.analysis && song.analysis.hasCachedLyrics),
      origBpm: meta.bpm,
      inBpm: Number(inBpm.toFixed(2)),
      outBpm: Number(outBpm.toFixed(2)),
      playBpm: Number(playBpm.toFixed(2)),
      speedMode,
      playCustomBpm: Number(song.playCustomBpm) || null,
      inTempoRatio,
      outTempoRatio,
      tempoRatio,
      midRamp,
      pitchSemitones: clamp(Math.round(Number(song.pitchSemitones) || 0), -2, 2),
      baseKey: meta.baseKey,
      key: meta.key,
      customKey: song.customKey || '',
      stable: meta.stable,
      gridLocked: !!song.gridLocked,
      gridOffsetMs: Number(song.gridOffsetMs) || 0,
      loudness: meta.loudness,
      autoGainDb,
      userGainDb,
      totalGainDb,
      energy: meta.energy,
      barSec: meta.barSec,
      beatSec: meta.beatSec,
      firstBeat: meta.firstBeat,
      phraseOffsetBars: (song.analysis && song.analysis.grid && song.analysis.grid.phraseOffsetBars) || 0,
      tailPhraseOffsetBars: range.tailAnchor ? range.tailAnchor.tailPhraseOffsetBars : ((song.analysis && song.analysis.grid && song.analysis.grid.phraseOffsetBars) || 0),
      tailAnchorSec: range.tailAnchor ? range.tailAnchor.tailAnchorSec : meta.duration,
      duration: meta.duration,
      trimStart: range.startSec,
      trimEnd: range.endSec,
      isCustomIn: range.isCustomIn,
      isCustomOut: range.isCustomOut,
      inLabel: range.inLabel,
      outLabel: range.outLabel,
      condense: range.condense,
      extendMode,
      loopIntroBars,
      loopOutroBars,
      autoLoopIntroBars: 0,
      autoLoopOutroBars: 0,
      cueInCandidates: (function () {
        const base = ((song.analysis && song.analysis.structure && song.analysis.structure.cueInCandidates) || []).slice();
        if (range.autoFirstKick != null) {
          base.unshift({ time: range.autoFirstKick, sec: range.autoFirstKick, label: '🥁 自动头鼓' });
        }
        return base;
      })(),
      cueOutCandidates: (function () {
        const base = ((song.analysis && song.analysis.structure && song.analysis.structure.cueOutCandidates) || []).slice();
        if (range.autoDrop) {
          base.unshift({ time: range.autoDrop.outEndSec, sec: range.autoDrop.outEndSec, label: `💥 自动Drop(P${range.autoDrop.phraseNum}·1拍)` });
        }
        return base;
      })(),
      sections: (function () {
        const base = ((song.analysis && song.analysis.structure && song.analysis.structure.sections) || []).slice();
        if (range.autoDrop) {
          base.push({ type: 'drop', label: `💥 DROP(P${range.autoDrop.phraseNum})`, start: range.autoDrop.mixStartSec, end: range.autoDrop.outEndSec });
        }
        return base;
      })(),
      autoDrop: range.autoDrop || null,
      voiceSegments: (song.analysis && song.analysis.structure && song.analysis.structure.voiceSegments) || [],
      volumePoints: Array.isArray(song.volumePoints)
        ? song.volumePoints
            .filter(pt => pt && Number.isFinite(Number(pt.t)) && Number.isFinite(Number(pt.db)))
            .map(pt => ({ t: Number(clamp(Number(pt.t), 0, meta.duration).toFixed(3)), db: Number(clamp(Number(pt.db), -18, 6).toFixed(2)) }))
            .sort((a, b) => a.t - b.t)
            .slice(0, 32)
        : []
    };
  });

  const transitions = [];
  for (let i = 0; i < plannedSongs.length - 1; i++) {
    const left = plannedSongs[i];
    const right = plannedSongs[i + 1];
    const prevOverride = existingTransitions.find(t => t && t.leftId === left.id && t.rightId === right.id) || null;
    const locked = !!(prevOverride && prevOverride.locked);

    const leftSeamBpm = left.outBpm || left.playBpm;
    const rightSeamBpm = right.inBpm || right.playBpm;
    const leftSeamRatio = left.outTempoRatio || left.tempoRatio;
    const rightSeamRatio = right.inTempoRatio || right.tempoRatio;

    const bpmDiffPct = Number((Math.abs(rightSeamBpm - leftSeamBpm) / Math.max(40, leftSeamBpm) * 100).toFixed(2));
    const cam = evaluateCamelot(left.key, right.key);
    const pairRatio = rightSeamBpm / Math.max(40, leftSeamBpm);
    // 每首按原速（perSong）或局部速差在 ±15% 内且均稳拍时，启用接缝平滑渐变速（Tempo Ramp），1:1 对齐 MixTeam！
    const canTempoRamp = options.autoSync !== false &&
      (left.stable || left.gridLocked) && (right.stable || right.gridLocked) &&
      pairRatio >= 0.86 && pairRatio <= 1.16 &&
      Math.abs(rightSeamBpm - leftSeamBpm) >= 0.25;
    const beatMismatch = !((left.stable || left.gridLocked) && (right.stable || right.gridLocked)) || (bpmDiffPct > 8.5 && !canTempoRamp);

    // 职业 DJ 默认标准接法：默认采用 DJ助手「金耳朵 V5 隐形混音（clubBlend）」64 拍三段隔离顺滑衔接！
    // 前 32 拍无感铺入、32~60 拍 300Hz 零低音中高频接管、最后 4 拍准点切底鼓；只有不稳拍/超速差才走回声防叠鼓。
    let autoKind = 'clubBlend';
    let autoReason = canTempoRamp
      ? `原速模式接缝渐变速（${leftSeamBpm}→${rightSeamBpm} BPM），默认 64 拍隐形混音平滑过渡`
      : '已自动对速对拍，默认 64 拍金耳朵隐形混音（300Hz零低音铺入·最后4拍准点切底鼓）';
    if (beatMismatch) {
      autoKind = 'echoOut';
      autoReason = !left.stable || !right.stable
        ? '节拍不稳，自动走回声结束（不对拍、不叠鼓）'
        : `BPM 相差 ${bpmDiffPct}%（超范围），自动走回声结束`;
    } else if (cam.level === 'clash') {
      autoKind = 'clubBlend';
      autoReason = canTempoRamp
        ? `${cam.label}，接缝渐变速（${leftSeamBpm}→${rightSeamBpm} BPM）· 64 拍隐形混音`
        : `${cam.label}，已自动对速锁相 · 64 拍隐形混音（可一键切低音交换/32拍）`;
    }

    const chosenKind = (prevOverride && prevOverride.kind && prevOverride.kind !== 'auto' && VALID_KINDS.has(prevOverride.kind))
      ? prevOverride.kind
      : autoKind;

    const leftPlayBeatSec = left.beatSec / leftSeamRatio;
    const rightPlayBeatSec = right.beatSec / rightSeamRatio;
    const leftPlayBarSec = left.barSec / leftSeamRatio;
    const leftAvailPlay = (left.trimEnd - left.trimStart) / leftSeamRatio;
    const rightAvailPlay = (right.trimEnd - right.trimStart) / rightSeamRatio;

    const hasExplicitBeats = !!(prevOverride && (
      (Number.isFinite(Number(prevOverride.beats)) && prevOverride.beats >= 0) ||
      (Number.isFinite(Number(prevOverride.bars)) && prevOverride.bars >= 0)
    ));

    let autoBeats = 64; // 默认 64 拍（16 小节 = 2 个 32 拍大段落）
    if (chosenKind === 'none') autoBeats = 0;
    else if (chosenKind === 'cut') autoBeats = 4;
    else if (beatMismatch || chosenKind === 'echoOut') autoBeats = 16; // 4 小节回声收尾
    else {
      // 智能保护：短歌不够放 64 拍，或 64 拍会撞密集人声而 32 拍不撞时，自动降档至 32 拍（8 小节）
      const play64Sec = 64 * leftPlayBeatSec;
      const shortTrack = leftAvailPlay < play64Sec * 2.15 || rightAvailPlay < play64Sec * 2.15;
      const src64Left = 64 * left.beatSec;
      const src64Right = 64 * right.beatSec;
      const v64L = vocalOverlapSeconds(Math.max(left.trimStart, left.trimEnd - src64Left), left.trimEnd, left.voiceSegments);
      const v64R = vocalOverlapSeconds(right.trimStart, Math.min(right.trimEnd, right.trimStart + src64Right), right.voiceSegments);
      // 仅当未命中自动 Drop 且两首歌 64 拍区间几乎全程（>68%）都在密集唱词时才回落 32 拍；自动 Drop 默认给足 64 拍！
      const clash64 = !left.autoDrop && v64L > Math.max(16, src64Left * 0.68) && v64R > Math.max(16, src64Right * 0.68);
      if (shortTrack) {
        autoBeats = 32;
        autoReason = '歌曲篇幅偏短，自动由 64 拍回落至 32 拍（8 小节）低音交换';
      } else if (clash64) {
        autoBeats = 32;
        autoReason = '64 拍会撞到主歌人声，自动由 64 拍收紧至 32 拍（8 小节）低音交换';
      } else if (left.autoDrop) {
        autoReason = left.autoDrop.isOutroFallback
          ? `🥁 避开人声 · 已从结尾倒数锁定尾奏纯鼓第 1 拍（倒数${left.autoDrop.stepsBack}段）· 64 拍隐形混音`
          : `💥 避开人声 · 已从结尾倒推锁定 Drop 第 1 拍（尾-${left.autoDrop.stepsBack}段）· 64 拍隐形混音`;
      }
    }

    let beats = autoBeats;
    if (prevOverride && Number.isFinite(Number(prevOverride.beats)) && prevOverride.beats >= 0) {
      beats = clamp(Math.round(Number(prevOverride.beats)), 0, 128);
    } else if (prevOverride && Number.isFinite(Number(prevOverride.bars)) && prevOverride.bars >= 0) {
      beats = clamp(Math.round(Number(prevOverride.bars) * 4), 0, 128);
    }
    const bars = Number((beats / 4).toFixed(2));

    const defaultSwap = chosenKind === 'clubBlend'
      ? Number(clamp(Math.max(0.55, (Math.max(8, beats) - 4) / Math.max(8, beats)), 0.55, 0.96).toFixed(4))
      : 0.5;
    const swap = (prevOverride && Number.isFinite(Number(prevOverride.swap)) && prevOverride.kind === chosenKind)
      ? clamp(Number(prevOverride.swap), 0.15, 0.96)
      : defaultSwap;

    const useTempoRamp = canTempoRamp && chosenKind !== 'none' && chosenKind !== 'cut' && chosenKind !== 'echoOut';
    const rampAvgBpm = (leftSeamBpm + rightSeamBpm) * 0.5;
    let mixPlaySec = useTempoRamp ? ((60 * beats) / rampAvgBpm) : (beats * leftPlayBeatSec);
    mixPlaySec = Math.min(mixPlaySec, leftAvailPlay * 0.48, rightAvailPlay * 0.48);

    const mixSrcLeftSec = useTempoRamp ? (beats * left.beatSec) : (mixPlaySec * leftSeamRatio);
    const mixSrcRightSec = useTempoRamp ? (beats * right.beatSec) : (mixPlaySec * rightSeamRatio);

    // 自动补拍延长（仅短歌 <120s 且未锁定时才自动补 4 小节；正常 DJ 舞曲绝不偷偷加 16 拍导致首次拖动时突然跳走 16 拍！）
    let autoLoopOutroBars = 0;
    let autoLoopIntroBars = 0;
    if (options.autoLoopExtend && beats >= 16 && chosenKind !== 'cut' && chosenKind !== 'none' && !beatMismatch && !locked && !left.isCustomOut && !right.isCustomIn) {
      if (left.extendMode === 'auto' && left.loopOutroBars === 0 && left.duration < 120) {
        const leftMixStart = Math.max(left.trimStart, left.trimEnd - mixSrcLeftSec);
        if (vocalOverlapSeconds(leftMixStart, left.trimEnd, left.voiceSegments) > 1.8) {
          const tail4Start = Math.max(left.trimStart, left.trimEnd - left.barSec * 4);
          if (vocalOverlapSeconds(tail4Start, left.trimEnd, left.voiceSegments) < 0.6 && left.trimEnd - tail4Start >= left.barSec * 3.8) {
            autoLoopOutroBars = 4;
            left.autoLoopOutroBars = Math.max(left.autoLoopOutroBars, 4);
          }
        }
      }
      if (right.extendMode === 'auto' && right.loopIntroBars === 0 && right.duration < 120) {
        const rightMixEnd = Math.min(right.trimEnd, right.trimStart + mixSrcRightSec);
        if (vocalOverlapSeconds(right.trimStart, rightMixEnd, right.voiceSegments) > 1.8) {
          const head4End = Math.min(right.trimEnd, right.trimStart + right.barSec * 4);
          if (vocalOverlapSeconds(right.trimStart, head4End, right.voiceSegments) < 0.6 && head4End - right.trimStart >= right.barSec * 3.8) {
            autoLoopIntroBars = 4;
            right.autoLoopIntroBars = Math.max(right.autoLoopIntroBars, 4);
          }
        }
      }
    }

    const effectiveLoopOutroBars = left.loopOutroBars || autoLoopOutroBars;
    const effectiveLoopIntroBars = right.loopIntroBars || autoLoopIntroBars;

    const leftEdgeVocal = effectiveLoopOutroBars > 0 ? 0 : vocalOverlapSeconds(Math.max(left.trimStart, left.trimEnd - mixSrcLeftSec), left.trimEnd, left.voiceSegments);
    const rightEdgeVocal = effectiveLoopIntroBars > 0 ? 0 : vocalOverlapSeconds(right.trimStart, Math.min(right.trimEnd, right.trimStart + mixSrcRightSec), right.voiceSegments);
    const vocalCollision = leftEdgeVocal > Math.max(8, mixSrcLeftSec * 0.72) && rightEdgeVocal > Math.max(8, mixSrcRightSec * 0.72);

    let finalKind = chosenKind;
    let finalBeats = beats;
    let finalReason = autoReason;
    if (vocalCollision && (!prevOverride || !prevOverride.kind || prevOverride.kind === 'auto') && !locked && !left.isCustomOut && !right.isCustomIn && !left.autoDrop) {
      finalKind = 'echoOut';
      finalBeats = Math.min(beats, 16);
      finalReason = '两首接缝边缘均有密集人声，自动改回声结束防止唱词打架';
    }
    if (finalBeats === 0) finalKind = 'none';

    const finalBars = Number((finalBeats / 4).toFixed(2));
    const finalUseRamp = canTempoRamp && finalBeats > 0 && finalKind !== 'none' && finalKind !== 'cut' && finalKind !== 'echoOut';
    const rawFinalMixPlaySec = finalUseRamp ? ((60 * finalBeats) / rampAvgBpm) : (finalBeats * leftPlayBeatSec);
    const finalMixPlaySec = Number(Math.min(
      rawFinalMixPlaySec,
      (leftAvailPlay + effectiveLoopOutroBars * leftPlayBarSec) * 0.48,
      (rightAvailPlay + effectiveLoopIntroBars * (right.barSec / rightSeamRatio)) * 0.48
    ).toFixed(3));
    const finalLeftMixSrcSec = Number((finalUseRamp ? (finalBeats * left.beatSec) : (finalMixPlaySec * leftSeamRatio)).toFixed(3));
    const finalRightMixSrcSec = Number((finalUseRamp ? (finalBeats * right.beatSec) : (finalMixPlaySec * rightSeamRatio)).toFixed(3));

    const baseCurves = buildTransitionCurves(finalKind, swap, finalBeats);
    const customCurves = (prevOverride && prevOverride.customCurves && baseCurves.editable)
      ? Object.assign({}, baseCurves, prevOverride.customCurves, { editable: true, custom: true, swap: Number(swap.toFixed(2)) })
      : baseCurves;

    transitions.push({
      index: i,
      leftId: left.id,
      rightId: right.id,
      leftTitle: left.title,
      rightTitle: right.title,
      kind: prevOverride && prevOverride.kind ? prevOverride.kind : 'auto',
      resolvedKind: finalKind,
      beats: finalBeats,
      bars: finalBars,
      swap: Number(swap.toFixed(2)),
      locked,
      manualBeatNudge: !!(prevOverride && prevOverride.manualBeatNudge),
      mixDurationSec: finalMixPlaySec,
      leftMixSrcSec: finalLeftMixSrcSec,
      rightMixSrcSec: finalRightMixSrcSec,
      leftMixStartSrc: Number(Math.max(left.trimStart, left.trimEnd - finalLeftMixSrcSec).toFixed(3)),
      leftMixEndSrc: left.trimEnd,
      rightMixStartSrc: right.trimStart,
      rightMixEndSrc: Number(Math.min(right.trimEnd, right.trimStart + finalRightMixSrcSec).toFixed(3)),
      tempoRamp: finalUseRamp
        ? { enabled: true, startBpm: leftSeamBpm, endBpm: rightSeamBpm, beats: finalBeats }
        : { enabled: false, startBpm: leftSeamBpm, endBpm: rightSeamBpm, beats: finalBeats },
      bpmDiffPct,
      beatMismatch,
      camelot: cam,
      suggestedRightShift: suggestKeySyncShift(left.key, right.key),
      loopOutroBars: effectiveLoopOutroBars,
      loopIntroBars: effectiveLoopIntroBars,
      vocalCollision,
      reason: finalReason,
      curves: customCurves
    });
  }

  let cursor = 0;
  const chapters = [];
  for (let i = 0; i < plannedSongs.length; i++) {
    const s = plannedSongs[i];
    const prevTr = i > 0 ? transitions[i - 1] : null;
    const nextTr = i < transitions.length ? transitions[i] : null;
    const loopInBars = s.loopIntroBars || s.autoLoopIntroBars || 0;
    const loopOutBars = s.loopOutroBars || s.autoLoopOutroBars || 0;
    const inRatio = s.inTempoRatio || s.tempoRatio;
    const outRatio = s.outTempoRatio || s.tempoRatio;
    const playBarInSec = s.barSec / inRatio;
    const playBarOutSec = s.barSec / outRatio;

    // 若歌中含空拍平滑变速（midRamp），按三段精准求和；否则按接缝渐变速/恒速公式计算
    let bodyPlayDur = 0;
    if (s.midRamp && s.midRamp.enabled) {
      bodyPlayDur = s.midRamp.seg1PlaySec + s.midRamp.rampPlaySec + s.midRamp.seg3PlaySec;
    } else {
      const inRamp = prevTr && prevTr.tempoRamp && prevTr.tempoRamp.enabled;
      const outRamp = nextTr && nextTr.tempoRamp && nextTr.tempoRamp.enabled;
      const inRampSrc = inRamp ? Math.min(prevTr.rightMixSrcSec || 0, Math.max(0, s.trimEnd - s.trimStart)) : 0;
      const outRampSrc = outRamp ? Math.min(nextTr.leftMixSrcSec || 0, Math.max(0, s.trimEnd - s.trimStart - inRampSrc)) : 0;
      const soloSrc = Math.max(0, (s.trimEnd - s.trimStart) - inRampSrc - outRampSrc);
      bodyPlayDur = (inRamp ? prevTr.mixDurationSec : 0) + (soloSrc / s.tempoRatio) + (outRamp ? nextTr.mixDurationSec : 0);
    }
    const totalPlayDur = bodyPlayDur + loopInBars * playBarInSec + loopOutBars * playBarOutSec;

    const incomingOverlap = i > 0 ? transitions[i - 1].mixDurationSec : 0;
    const timelineStart = Number(Math.max(0, cursor - incomingOverlap).toFixed(3));
    const timelineEnd = Number((timelineStart + totalPlayDur).toFixed(3));

    if (s.midRamp && s.midRamp.enabled) {
      s.midRamp.startTlSec = Number((timelineStart + loopInBars * playBarInSec + s.midRamp.seg1PlaySec).toFixed(3));
      s.midRamp.endTlSec = Number((s.midRamp.startTlSec + s.midRamp.rampPlaySec).toFixed(3));
    }

    s.effectiveLoopIntroBars = loopInBars;
    s.effectiveLoopOutroBars = loopOutBars;
    s.timelineStart = timelineStart;
    s.timelineEnd = timelineEnd;
    s.playDuration = Number(totalPlayDur.toFixed(3));

    if (i > 0) {
      transitions[i - 1].timelineStart = timelineStart;
      transitions[i - 1].timelineEnd = Number((timelineStart + incomingOverlap).toFixed(3));
    }

    chapters.push({
      index: i + 1,
      id: s.id,
      title: s.title,
      artist: s.artist,
      start: timelineStart,
      end: timelineEnd,
      bpm: s.playBpm,
      camelot: s.key && s.key.camelot ? s.key.camelot : '-'
    });

    cursor = timelineEnd;
  }

  return {
    options,
    targetBpm,
    targetLoudness,
    songs: plannedSongs,
    transitions,
    chapters,
    totalDuration: Number(cursor.toFixed(3))
  };
}

module.exports = {
  buildMedleyPlan,
  buildTransitionCurves,
  recommendSongOrder,
  evaluateCamelot,
  suggestKeySyncShift,
  effectiveSongMeta,
  shiftKeyBySemitones,
  VALID_KINDS
};
