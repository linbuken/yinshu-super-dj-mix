'use strict';
// 音术 3.0.4 · 流式 DJ 混音 DSP 渲染引擎 + 同步歌词拼接 + 交付包导出
// 全程纯 Node.js Float32Array 流式分块渲染（30 首串烧内存 < 80MB），FFmpeg 仅做高速保调解码与最终封装。
// 核心 DSP：
// - 4 阶 Linkwitz-Riley 200Hz 低切（低频交换 Bass Swap，相位对齐不糊低音）
// - 动态共振扫频滤波器（High-to-Low / Low-to-High）
// - BPM 节拍同步高通立体声回声（Echo Out，专治 BPM 差 >8% 或不稳拍）
// - 等功率交叉淡化（Fade）与节拍硬切（Cut）
// - 12ms 余弦微交叉无缝 Loop 补拍（零咔嗒爆音）
// - 纯 DSP 过门白噪拉升 + 底鼓落地炸点（Riser / Impact，零版权风险）
// - DJ 个人语音水印/报幕自动闪避叠加（-4.5 dB Ducking）
// - 5ms 前瞻 / 80ms 释放防削波母带限制器（-0.5 dBTP）
// - 音术独有：自动映射拼接所有单曲本地 .live-lyrics 同步歌词，导出 .lrc/.srt 并回写音术缓存！

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const RENDER_SR = 44100;
const CHANNELS = 2;

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function dbToLin(db) {
  return Math.pow(10, db / 20);
}

// 构造合法的 FFmpeg atempo 滤镜链（单段允许 0.5~2.0）
function buildAtempoChain(ratio) {
  let r = Number(ratio) || 1;
  if (!Number.isFinite(r) || r <= 0) return [];
  if (Math.abs(r - 1) < 0.0005) return [];
  const filters = [];
  while (r > 2.0) { filters.push('atempo=2.0'); r /= 2.0; }
  while (r < 0.5) { filters.push('atempo=0.5'); r /= 0.5; }
  if (Math.abs(r - 1) >= 0.0005) filters.push(`atempo=${r.toFixed(6)}`);
  return filters;
}

// 构造含变速（支持变速不变调 / 变速变调）+ 可选半音移调（-2..+2）的音频滤镜
function buildDecodeAudioFilter(tempoRatio, pitchSemitones, preservePitch = true) {
  const filters = [];
  const st = clamp(Math.round(Number(pitchSemitones) || 0), -2, 2);
  const ratio = clamp(Number(tempoRatio) || 1, 0.5, 2.0);
  const pitchFactor = st !== 0 ? Math.pow(2, st / 12) : 1.0;

  if (preservePitch === false) {
    // 变速变调（黑胶/CDJ 关 Master Tempo 质感）：速度与音高同步自然变化，零时间拉伸伪影！
    // 3.2.9 M2-P0-1：必须先重采样到 RENDER_SR，否则 48kHz/96kHz 歌曲经 asetrate 会直接变慢 8.2%～半速！
    const rateFactor = clamp(ratio * pitchFactor, 0.4, 2.5);
    if (Math.abs(rateFactor - 1) >= 0.0005) {
      filters.push(`aresample=${RENDER_SR}`);
      filters.push(`asetrate=${Math.round(RENDER_SR * rateFactor)}`);
      filters.push(`aresample=${RENDER_SR}`);
    }
    return filters.join(',');
  }

  // 默认：变速不变调（Master Tempo 保调）
  let effectiveAtempo = ratio;
  if (st !== 0) {
    filters.push(`aresample=${RENDER_SR}`);
    filters.push(`asetrate=${Math.round(RENDER_SR * pitchFactor)}`);
    filters.push(`aresample=${RENDER_SR}`);
    effectiveAtempo = effectiveAtempo / pitchFactor;
  }
  filters.push(...buildAtempoChain(effectiveAtempo));
  return filters.join(',');
}

// 构造歌中空拍平滑变速（如 128→150 BPM）零漂移 12 阶分段滤镜图（支持变速不变调与变速变调，供试听与导出共用！）
function buildMidRampFilterComplex({ startSrcSec, endSrcSec, inRatio, outRatio, pitchSemitones = 0, preservePitch = true, gainDb = 0, offsetSrcSec = 0 }) {
  const rIn = clamp(Number(inRatio) || 1, 0.5, 2.0);
  const rOut = clamp(Number(outRatio) || 1, 0.5, 2.0);
  const relStart = Math.max(0.05, Number(startSrcSec) - (Number(offsetSrcSec) || 0));
  const relEnd = Math.max(relStart + 0.5, Number(endSrcSec) - (Number(offsetSrcSec) || 0));
  const rampSrcSpan = relEnd - relStart;
  const steps = 12;
  const avgRatio = 0.5 * (rIn + rOut);
  const stepPlay = (rampSrcSpan / avgRatio) / steps;
  const totalParts = steps + 2;

  const splitLabels = [];
  for (let i = 0; i < totalParts; i++) splitLabels.push(`[s${i}]`);
  const parts = [`[0:a]aresample=${RENDER_SR},asplit=${totalParts}${splitLabels.join('')}`];

  const fIn = buildDecodeAudioFilter(rIn, pitchSemitones, preservePitch);
  parts.push(`[s0]atrim=start=0:end=${relStart.toFixed(4)},asetpts=PTS-STARTPTS${fIn ? (',' + fIn) : ''}[a0]`);

  let curT = relStart;
  for (let k = 0; k < steps; k++) {
    const rk = rIn + (rOut - rIn) * ((k + 0.5) / steps);
    const nextT = (k === steps - 1) ? relEnd : (curT + rk * stepPlay);
    const fk = buildDecodeAudioFilter(rk, pitchSemitones, preservePitch);
    parts.push(`[s${k + 1}]atrim=start=${curT.toFixed(4)}:end=${nextT.toFixed(4)},asetpts=PTS-STARTPTS${fk ? (',' + fk) : ''}[a${k + 1}]`);
    curT = nextT;
  }

  const fOut = buildDecodeAudioFilter(rOut, pitchSemitones, preservePitch);
  parts.push(`[s${steps + 1}]atrim=start=${relEnd.toFixed(4)},asetpts=PTS-STARTPTS${fOut ? (',' + fOut) : ''}[a${steps + 1}]`);

  const concatInputs = [];
  for (let i = 0; i < totalParts; i++) concatInputs.push(`[a${i}]`);
  const gainPart = Math.abs(Number(gainDb) || 0) >= 0.05 ? `,volume=${Number(gainDb).toFixed(2)}dB` : '';
  parts.push(`${concatInputs.join('')}concat=n=${totalParts}:v=0:a=1${gainPart}[out]`);
  return parts.join(';');
}

// 使用 FFmpeg 解码指定片段到 44.1kHz Stereo Float32Array（返回交错立体声 [L0, R0, L1, R1, ...]）
function decodeSpanFloat32(ffmpegBin, filePath, { startSec = 0, durationSec = 10, tempoRatio = 1, pitchSemitones = 0, gainDb = 0, preservePitch = true, midRamp = null, signal = null, trackChild = null } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('已取消导出'));
    const safeStart = Math.max(0, Number(startSec) || 0);
    const safeDur = Math.max(0.1, Number(durationSec) || 1);
    const args = ['-v', 'error', '-nostdin'];
    if (safeStart > 0.01) args.push('-ss', safeStart.toFixed(4));
    args.push('-t', safeDur.toFixed(4), '-i', filePath, '-vn', '-sn', '-dn');

    const useMidRamp = !!(midRamp && midRamp.enabled && midRamp.startSrcSec > safeStart + 0.1 && midRamp.endSrcSec < safeStart + safeDur - 0.1);
    if (useMidRamp) {
      const fc = buildMidRampFilterComplex({
        startSrcSec: midRamp.startSrcSec,
        endSrcSec: midRamp.endSrcSec,
        inRatio: midRamp.inRatio,
        outRatio: midRamp.outRatio,
        pitchSemitones,
        preservePitch,
        gainDb,
        offsetSrcSec: safeStart
      });
      args.push('-filter_complex', fc, '-map', '[out]');
    } else {
      const afParts = [];
      const tp = buildDecodeAudioFilter(tempoRatio, pitchSemitones, preservePitch);
      if (tp) afParts.push(tp);
      if (Math.abs(gainDb) >= 0.05) afParts.push(`volume=${Number(gainDb).toFixed(2)}dB`);
      if (afParts.length) args.push('-af', afParts.join(','));
    }

    args.push('-ac', String(CHANNELS), '-ar', String(RENDER_SR), '-f', 'f32le', 'pipe:1');

    const child = spawn(ffmpegBin, args, { windowsHide: true });
    if (typeof trackChild === 'function') { try { trackChild(child); } catch {} }
    const chunks = [];
    const errChunks = [];
    let aborted = false;
    const onAbort = () => {
      aborted = true;
      try { child.kill('SIGKILL'); } catch {}
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', c => chunks.push(c));
    child.stderr.on('data', c => { if (errChunks.length < 100) errChunks.push(c); });
    child.on('error', err => {
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('close', code => {
      if (signal) signal.removeEventListener('abort', onAbort);
      if (aborted || (signal && signal.aborted)) return reject(new Error('已取消导出'));
      if (code !== 0) {
        return reject(new Error(`解码失败 (${path.basename(filePath)}): ${Buffer.concat(errChunks).toString('utf8').slice(-300)}`));
      }
      const buf = Buffer.concat(chunks);
      const count = Math.floor(buf.byteLength / 4);
      const out = new Float32Array(count);
      for (let i = 0; i < count; i++) out[i] = buf.readFloatLE(i * 4);
      resolve(out);
    });
  });
}

// 无缝前/尾奏 Loop 延长（12ms 等功率余弦微交叉，零爆音咔嗒声）
function extendWithLoop(pcm, loopFrames, atEnd) {
  if (!loopFrames || loopFrames < 2048 || !pcm || pcm.length < loopFrames * 2) return pcm;
  const srcFrames = Math.floor(pcm.length / 2);
  const fadeFrames = Math.min(Math.round(RENDER_SR * 0.012), Math.floor(loopFrames / 4));
  const out = new Float32Array((srcFrames + loopFrames) * 2);

  if (atEnd) {
    // 拷贝主体，在末尾追加最后 loopFrames，接缝处做 12ms 微交叉
    out.set(pcm, 0);
    const tailStart = srcFrames - loopFrames;
    for (let i = 0; i < loopFrames; i++) {
      const dstIdx = (srcFrames + i) * 2;
      const srcIdx = (tailStart + i) * 2;
      out[dstIdx] = pcm[srcIdx];
      out[dstIdx + 1] = pcm[srcIdx + 1];
    }
    // 接缝微交叉（srcFrames - fadeFrames .. srcFrames）
    for (let k = 0; k < fadeFrames; k++) {
      const t = k / fadeFrames;
      const gA = Math.cos(t * Math.PI * 0.5);
      const gB = Math.sin(t * Math.PI * 0.5);
      const idxA = (srcFrames - fadeFrames + k) * 2;
      const idxB = (tailStart + Math.max(0, loopFrames - fadeFrames) + k) * 2;
      if (idxB + 1 < pcm.length) {
        out[idxA] = pcm[idxA] * gA + pcm[idxB] * gB;
        out[idxA + 1] = pcm[idxA + 1] * gA + pcm[idxB + 1] * gB;
      }
    }
  } else {
    // 在开头前置前 loopFrames，接缝处做 12ms 微交叉
    for (let i = 0; i < loopFrames; i++) {
      out[i * 2] = pcm[i * 2];
      out[i * 2 + 1] = pcm[i * 2 + 1];
    }
    out.set(pcm, loopFrames * 2);
    for (let k = 0; k < fadeFrames; k++) {
      const t = k / fadeFrames;
      const gA = Math.cos(t * Math.PI * 0.5);
      const gB = Math.sin(t * Math.PI * 0.5);
      const dst = (loopFrames - fadeFrames + k) * 2;
      const src = k * 2;
      out[dst] = out[dst] * gA + pcm[src] * gB;
      out[dst + 1] = out[dst + 1] * gA + pcm[src + 1] * gB;
    }
  }
  return out;
}

// ===== 专业 DJ DSP 组件 =====

// 立体声 Biquad 滤波器
class StereoBiquad {
  constructor() {
    this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0;
    this.lx1 = 0; this.lx2 = 0; this.ly1 = 0; this.ly2 = 0;
    this.rx1 = 0; this.rx2 = 0; this.ry1 = 0; this.ry2 = 0;
  }
  configure(type, freq, q, sr = RENDER_SR) {
    const f = clamp(freq, 22, sr * 0.46);
    const w0 = 2 * Math.PI * f / sr;
    const cos = Math.cos(w0);
    const sin = Math.sin(w0);
    const alpha = sin / (2 * Math.max(0.25, q));
    let b0, b1, b2, a0, a1, a2;
    if (type === 'highpass') {
      b0 = (1 + cos) * 0.5; b1 = -(1 + cos); b2 = (1 + cos) * 0.5;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
    } else {
      b0 = (1 - cos) * 0.5; b1 = 1 - cos; b2 = (1 - cos) * 0.5;
      a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0;
    this.a1 = a1 / a0; this.a2 = a2 / a0;
  }
  stepL(x) {
    const y = this.b0 * x + this.b1 * this.lx1 + this.b2 * this.lx2 - this.a1 * this.ly1 - this.a2 * this.ly2;
    this.lx2 = this.lx1; this.lx1 = x; this.ly2 = this.ly1; this.ly1 = y;
    return y;
  }
  stepR(x) {
    const y = this.b0 * x + this.b1 * this.rx1 + this.b2 * this.rx2 - this.a1 * this.ry1 - this.a2 * this.ry2;
    this.rx2 = this.rx1; this.rx1 = x; this.ry2 = this.ry1; this.ry1 = y;
    return y;
  }
}

// 4 阶 Linkwitz-Riley 200Hz 低切/低通分频器（用于 Bass Swap 无相消低频交换）
class LR4Crossover {
  constructor(cutoffHz = 200) {
    this.hp1 = new StereoBiquad();
    this.hp2 = new StereoBiquad();
    this.hp1.configure('highpass', cutoffHz, 0.7071);
    this.hp2.configure('highpass', cutoffHz, 0.7071);
  }
  process(l, r, lowGain) {
    const hiL = this.hp2.stepL(this.hp1.stepL(l));
    const hiR = this.hp2.stepR(this.hp1.stepR(r));
    const loL = l - hiL;
    const loR = r - hiR;
    return [hiL + loL * lowGain, hiR + loR * lowGain];
  }
}

// DJM-900NXS2 三段隔离分频器（300Hz 低切 / 300-2800Hz 中频 / >2800Hz 高频：low + mid + high === 输入，零相位抵消！）
class LR4ThreeBand {
  constructor(lowHz = 300, highHz = 2800) {
    this.lpCut1 = new StereoBiquad();
    this.lpCut2 = new StereoBiquad();
    this.lpCut1.configure('highpass', lowHz, 0.7071);
    this.lpCut2.configure('highpass', lowHz, 0.7071);
    this.hpCut1 = new StereoBiquad();
    this.hpCut2 = new StereoBiquad();
    this.hpCut1.configure('highpass', highHz, 0.7071);
    this.hpCut2.configure('highpass', highHz, 0.7071);
  }
  process(l, r, gLow, gMid, gHigh) {
    const mhL = this.lpCut2.stepL(this.lpCut1.stepL(l));
    const mhR = this.lpCut2.stepR(this.lpCut1.stepR(r));
    const loL = l - mhL;
    const loR = r - mhR;
    const hiL = this.hpCut2.stepL(this.hpCut1.stepL(mhL));
    const hiR = this.hpCut2.stepR(this.hpCut1.stepR(mhR));
    const miL = mhL - hiL;
    const miR = mhR - hiR;
    return [
      loL * gLow + miL * gMid + hiL * gHigh,
      loR * gLow + miR * gMid + hiR * gHigh
    ];
  }
}

// 5ms 前瞻 / 80ms 释放 防削波母带限制器（-0.5 dBTP 天花板）
class LookaheadLimiter {
  constructor(sr = RENDER_SR, ceilingDb = -0.5, releaseSec = 0.08) {
    this.lookahead = Math.max(16, Math.round(sr * 0.005));
    this.ceiling = dbToLin(ceilingDb);
    this.bufL = new Float32Array(this.lookahead);
    this.bufR = new Float32Array(this.lookahead);
    this.pos = 0;
    this.gain = 1.0;
    this.releaseCoeff = 1 - Math.exp(-1 / (sr * releaseSec));
    this.attackCoeff = 1 - Math.exp(-1 / (sr * 0.0012));
  }
  processInPlace(pcm) {
    const frames = Math.floor(pcm.length / 2);
    for (let i = 0; i < frames; i++) {
      const inL = pcm[i * 2];
      const inR = pcm[i * 2 + 1];
      const peak = Math.max(Math.abs(inL), Math.abs(inR));
      const targetGain = peak > this.ceiling ? (this.ceiling / peak) : 1.0;
      if (targetGain < this.gain) {
        this.gain += (targetGain - this.gain) * this.attackCoeff;
      } else {
        this.gain += (targetGain - this.gain) * this.releaseCoeff;
      }
      const outL = this.bufL[this.pos] * this.gain;
      const outR = this.bufR[this.pos] * this.gain;
      this.bufL[this.pos] = inL;
      this.bufR[this.pos] = inR;
      this.pos = (this.pos + 1) % this.lookahead;
      pcm[i * 2] = clamp(outL, -0.995, 0.995);
      pcm[i * 2 + 1] = clamp(outR, -0.995, 0.995);
    }
    return pcm;
  }
}

// 纯 DSP 合成夜店过门特效音（Riser 白噪扫频拉升 + Swap 点 Sub Impact 低频落地炸点，零版权风险）
function mixRiserImpact(outPcm, mixFrames, swapRatio, bpm) {
  const swapFrame = Math.floor(mixFrames * clamp(swapRatio, 0.15, 0.85));
  const beatFrames = Math.round((60 / Math.max(60, bpm || 128)) * RENDER_SR);
  const riserLen = Math.min(swapFrame, beatFrames * 8);
  const riserStart = Math.max(0, swapFrame - riserLen);
  const impactLen = Math.min(mixFrames - swapFrame, Math.round(RENDER_SR * 1.4));

  const bp = new StereoBiquad();
  let seed = 0x1234567;
  function rand() {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  }

  // 1. 白噪带通扫频拉升（350Hz → 6500Hz，柔和 -15dB 不抢人声）
  for (let i = 0; i < riserLen; i++) {
    const p = i / Math.max(1, riserLen);
    if (i % 64 === 0) {
      const freq = 350 * Math.pow(6500 / 350, p * p);
      bp.configure('highpass', freq, 1.8);
    }
    const nL = rand();
    const nR = rand();
    const env = Math.pow(p, 2.2) * 0.14 * (1 - Math.max(0, (p - 0.96) / 0.04));
    const idx = (riserStart + i) * 2;
    outPcm[idx] += bp.stepL(nL) * env;
    outPcm[idx + 1] += bp.stepR(nR) * env;
  }

  // 2. 交换点 Sub-Bass 落地炸点（95Hz → 36Hz 指数下潜）
  let phase = 0;
  for (let i = 0; i < impactLen; i++) {
    const t = i / RENDER_SR;
    const freq = 36 + 59 * Math.exp(-t * 6.5);
    phase += (2 * Math.PI * freq) / RENDER_SR;
    const env = Math.exp(-t * 3.8) * (1 - Math.exp(-t * 140)) * 0.24;
    const sig = Math.sin(phase) * env;
    const idx = (swapFrame + i) * 2;
    if (idx + 1 < outPcm.length) {
      outPcm[idx] += sig;
      outPcm[idx + 1] += sig;
    }
  }
}

function sampleCurve(pts, p, fallback) {
  if (!Array.isArray(pts) || !pts.length) return fallback;
  if (p <= pts[0][0]) return clamp(Number(pts[0][1]), 0, 1);
  const last = pts[pts.length - 1];
  if (p >= last[0]) return clamp(Number(last[1]), 0, 1);
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (p >= a[0] && p <= b[0]) {
      const span = Math.max(1e-5, b[0] - a[0]);
      const t = (p - a[0]) / span;
      return clamp(a[1] + (b[1] - a[1]) * t, 0, 1);
    }
  }
  return fallback;
}

function applyVolumeEnvelope(pcm, startSrcSec, tempoRatio, volumePoints) {
  if (!Array.isArray(volumePoints) || !volumePoints.length || !pcm || !pcm.length) return;
  const frames = Math.floor(pcm.length / 2);
  const ratio = Number(tempoRatio) || 1.0;
  for (let f = 0; f < frames; f++) {
    const srcT = startSrcSec + (f / RENDER_SR) * ratio;
    let db = 0;
    if (srcT <= volumePoints[0].t) {
      db = volumePoints[0].db;
    } else if (srcT >= volumePoints[volumePoints.length - 1].t) {
      db = volumePoints[volumePoints.length - 1].db;
    } else {
      for (let i = 0; i < volumePoints.length - 1; i++) {
        const a = volumePoints[i], b = volumePoints[i + 1];
        if (srcT >= a.t && srcT <= b.t) {
          const t = (srcT - a.t) / Math.max(1e-5, b.t - a.t);
          db = a.db + (b.db - a.db) * t;
          break;
        }
      }
    }
    if (Math.abs(db) > 0.01) {
      const g = dbToLin(db);
      pcm[f * 2] *= g;
      pcm[f * 2 + 1] *= g;
    }
  }
}

// 归一化单拍（256 格/拍，<2ms 精度）双频（110Hz 低音底鼓 + 500Hz 鼓锤敲击瞬态）轮廓提取：
// Stage 1: 全周期 ±234ms 110Hz 低音底鼓互相关（无盲区，彻底拉正 ±150~227ms 大相位差，且免疫半拍反拍镲片！）
// Stage 2: 在低音底鼓共识点 ±55ms 精窗内，用零群延迟 500Hz 鼓锤瞬态钉死 0.0ms（消除 19ms 低音尾双响！）
function buildNormalizedBeatKickProfile(pcm, startFrame, numFrames, bpm, sr = RENDER_SR) {
  const M = 256;
  const hop = Math.max(1, Math.round(sr / 500));
  const bins = Math.floor(numFrames / hop);
  const beatSec = 60 / clamp(Number(bpm) || 128, 65, 195);
  const beatBins = beatSec * (sr / hop);
  const fold = new Float32Array(M);
  const foldLp = new Float32Array(M);
  if (bins < 16) return { fold, foldLp, M, sharpness: 0 };

  const aLp = (2 * Math.PI * 110) / (2 * Math.PI * 110 + sr);
  const aHp = 1 / (1 + (2 * Math.PI * 500) / sr);
  let lp = 0, px = 0, py = 0;
  const rmsLp = new Float32Array(bins);
  const rmsHp = new Float32Array(bins);
  const totalFrames = Math.floor(pcm.length / 2);

  for (let b = 0; b < bins; b++) {
    let sL = 0, sH = 0;
    const base = startFrame + b * hop;
    for (let k = 0; k < hop; k++) {
      const f = base + k;
      if (f < 0 || f >= totalFrames) continue;
      const mono = 0.5 * (pcm[f * 2] + pcm[f * 2 + 1]);
      lp += aLp * (mono - lp);
      const h = aHp * (py + mono - px);
      px = mono;
      py = h;
      sL += lp * lp;
      sH += h * h;
    }
    rmsLp[b] = Math.sqrt(sL / hop);
    rmsHp[b] = Math.sqrt(sH / hop);
  }

  const rawLp = new Float32Array(M);
  const rawHp = new Float32Array(M);
  const cnt = new Float32Array(M);
  for (let b = 2; b < bins; b++) {
    const phase = ((b % beatBins) + beatBins) % beatBins / beatBins;
    const idx = Math.min(M - 1, Math.floor(phase * M));
    const oL = rmsLp[b] - rmsLp[b - 2];
    const oH = rmsHp[b] - rmsHp[b - 2];
    if (oL > 0) rawLp[idx] += oL;
    if (oH > 0) rawHp[idx] += oH;
    cnt[idx] += 1;
  }

  for (let i = 0; i < M; i++) {
    const c = Math.max(1, cnt[i]);
    rawLp[i] /= c;
    rawHp[i] /= c;
  }

  let maxV = 0, sumV = 0;
  for (let i = 0; i < M; i++) {
    foldLp[i] = 0.15 * rawLp[(i - 1 + M) % M] + 0.7 * rawLp[i] + 0.15 * rawLp[(i + 1) % M];
    const v = 0.15 * rawHp[(i - 1 + M) % M] + 0.7 * rawHp[i] + 0.15 * rawHp[(i + 1) % M];
    fold[i] = v;
    if (v > maxV) maxV = v;
    sumV += v;
  }
  const sharpness = sumV > 1e-9 ? maxV / (sumV / M) : 0;
  return { fold, foldLp, M, sharpness };
}

// 真实 PCM 双频共识锁相（支持全周期 ±234ms 大偏移拉正 + 500Hz 0.0ms 鼓锤精锁 + 文件头防截断绕回）
function computeKickPhaseShiftFrames(leftPcm, leftStartFrame, rightPcm, nominalRightFrame, mixFrames, leftBpm, sr = RENDER_SR, rightBpm = null, rightMixFrames = null, skipClapParity = false) {
  const leftTotal = Math.floor(leftPcm.length / 2);
  const rightTotal = Math.floor(rightPcm.length / 2);
  const safeLeftMix = Math.min(mixFrames, leftTotal - leftStartFrame);
  const safeRightMix = Math.min(rightMixFrames || mixFrames, rightTotal - nominalRightFrame);
  if (safeLeftMix < sr * 1.2 || safeRightMix < sr * 1.2) {
    return { shiftFrames: 0, shiftMs: 0, gainRatio: 1, zeroCorr: 0, bestCorr: 0 };
  }

  const rBpm = rightBpm || leftBpm;
  const pL = buildNormalizedBeatKickProfile(leftPcm, leftStartFrame, safeLeftMix, leftBpm, sr);
  const pR = buildNormalizedBeatKickProfile(rightPcm, nominalRightFrame, safeRightMix, rBpm, sr);
  if (pL.sharpness < 1.6 || pR.sharpness < 1.6) {
    return { shiftFrames: 0, shiftMs: 0, gainRatio: 1, zeroCorr: 0, bestCorr: 0 };
  }

  const M = pL.M;
  const halfM = Math.floor(M / 2);
  function corrArrays(a, b, lag) {
    let dot = 0, sA = 0, sB = 0;
    for (let i = 0; i < M; i++) {
      const j = (i + lag + M * 4) % M;
      dot += a[i] * b[j];
      sA += a[i] * a[i];
      sB += b[j] * b[j];
    }
    const den = Math.sqrt(sA * sB);
    return den > 1e-12 ? dot / den : 0;
  }

  const rightBeatSec = 60 / clamp(Number(rBpm) || 128, 65, 195);

  // Stage 1: 全周期 ±234ms 110Hz 低音底鼓互相关定位真正底鼓共识偏移 lpLag（杜绝半拍镲片，也能修 ±227ms 偏差！）
  let lpLag = 0;
  let lpBest = -1;
  for (let lag = -halfM; lag <= halfM; lag++) {
    const c = corrArrays(pL.foldLp, pR.foldLp, lag);
    if (c > lpBest) { lpBest = c; lpLag = lag; }
  }

  // Stage 2: 在 lpLag ±55ms 精窗内用 500Hz 鼓锤瞬态钉死 0.0ms！
  const refineR = Math.max(8, Math.round((0.055 / rightBeatSec) * M));
  const zeroCorr = corrArrays(pL.fold, pR.fold, 0);
  let bestLag = lpLag;
  let bestCorr = -1;
  for (let d = -refineR; d <= refineR; d++) {
    let lag = lpLag + d;
    if (lag > halfM) lag -= M;
    if (lag < -halfM) lag += M;
    const c = corrArrays(pL.fold, pR.fold, lag);
    if (c > bestCorr) { bestCorr = c; bestLag = lag; }
  }

  const deltaBeat = bestLag / M;
  const shiftFrames = Math.round(deltaBeat * rightBeatSec * sr);
  const shiftMs = Number(((shiftFrames / sr) * 1000).toFixed(1));
  const gainRatio = zeroCorr > 1e-6 ? bestCorr / zeroCorr : (bestCorr > 0.25 ? 2.0 : 1.0);

  // 二级防反拍校验：对比两首歌 1200Hz 以上军鼓/拍手在奇偶拍上的能量，若奇偶反相则自动补 ±1 拍！
  function clapParitySign(pcm, sFrame, nFrames, bpmVal) {
    const totalF = Math.floor(pcm.length / 2);
    const beatF = (60 / clamp(Number(bpmVal) || 128, 65, 195)) * sr;
    const nBeats = Math.floor(Math.min(nFrames, totalF - sFrame) / beatF);
    if (nBeats < 6) return 0;
    const aHp = 1 / (1 + 2 * Math.PI * 1200 / sr);
    let px = 0, py = 0, evenE = 0, oddE = 0, evenC = 0, oddC = 0;
    const winF = Math.min(Math.floor(beatF * 0.4), Math.floor(0.16 * sr));
    for (let b = 0; b < nBeats; b++) {
      const f0 = sFrame + Math.floor(b * beatF);
      const f1 = Math.min(totalF, f0 + winF);
      let s = 0;
      for (let f = f0; f < f1; f++) {
        const m = 0.5 * (pcm[f * 2] + pcm[f * 2 + 1]);
        const h = aHp * (py + m - px); px = m; py = h;
        s += h * h;
      }
      const rms = Math.sqrt(s / Math.max(1, f1 - f0));
      if (b % 2 === 0) { evenE += rms; evenC++; } else { oddE += rms; oddC++; }
    }
    const eAvg = evenE / Math.max(1, evenC);
    const oAvg = oddE / Math.max(1, oddC);
    if (oAvg > eAvg * 1.35) return 1;  // 军鼓/拍手明确压倒性在 2/4 拍（正拍，绝不误判空灵鼓木鱼！）
    if (eAvg > oAvg * 1.35) return -1; // 军鼓/拍手明确压倒性在 1/3 拍（反拍）
    return 0;
  }

  let finalShiftFrames = shiftFrames;
  if (bestCorr < 0.35 || Math.abs(shiftMs) < 1.5 || (gainRatio < 1.05 && bestCorr - zeroCorr < 0.04)) {
    finalShiftFrames = 0;
  }

  // 防文件开头 0 秒截断：若负偏移导致 nominalRightFrame + finalShiftFrames < 0，先按单拍周期 +1 拍绕回（同相零误差、绝不丢偏移！）
  const oneBeatFrames = Math.round(rightBeatSec * sr);
  if (nominalRightFrame + finalShiftFrames < 0 && nominalRightFrame + finalShiftFrames + oneBeatFrames + safeRightMix <= rightTotal) {
    finalShiftFrames += oneBeatFrames;
  }

  // 若两首歌在当前偏移下奇偶拍军鼓恰好相反（一首 2/4、一首 1/3），若缓冲允许且非用户手动±1拍微调则自动补 ±1 拍彻底根治反拍！
  if (!skipClapParity) {
    const pSignL = clapParitySign(leftPcm, leftStartFrame, safeLeftMix, leftBpm);
    const pSignR = clapParitySign(rightPcm, clamp(nominalRightFrame + finalShiftFrames, 0, Math.max(0, rightTotal - 1)), safeRightMix, rBpm);
    if (pSignL !== 0 && pSignR !== 0 && pSignL !== pSignR) {
      if (nominalRightFrame + finalShiftFrames + oneBeatFrames + safeRightMix <= rightTotal) {
        finalShiftFrames += oneBeatFrames;
      } else if (nominalRightFrame + finalShiftFrames - oneBeatFrames >= 0) {
        finalShiftFrames -= oneBeatFrames;
      }
    }
  }

  const finalShiftMs = Number(((finalShiftFrames / sr) * 1000).toFixed(1));
  return {
    shiftFrames: finalShiftFrames,
    shiftMs: finalShiftMs,
    gainRatio: Number(gainRatio.toFixed(2)),
    zeroCorr: Number(zeroCorr.toFixed(4)),
    bestCorr: Number(bestCorr.toFixed(4))
  };
}

// 4 点 Hermite 三次插值平滑渐变速重采样（用于 perSong 原速模式下接缝内从 startBpm 丝滑推速到 endBpm，全程每一拍 100% 咬死！）
function resampleWithTempoRamp(pcm, startFrame, srcBpm, startBpm, endBpm, outFrames, sr = RENDER_SR) {
  const out = new Float32Array(outFrames * 2);
  const totalFrames = Math.floor(pcm.length / 2);
  if (outFrames <= 0 || totalFrames < 4) return out;
  const srcBeatFrames = (60 / clamp(Number(srcBpm) || 128, 65, 195)) * sr;
  const invDur = 1 / Math.max(1, outFrames - 1);

  for (let f = 0; f < outFrames; f++) {
    const t = f / sr;
    const p = f * invDur;
    // 闭式积分：elapsedBeats(t) = (startBpm * t + 0.5 * (endBpm - startBpm) * t * p) / 60
    const elapsedBeats = (startBpm * t + 0.5 * (endBpm - startBpm) * t * p) / 60;
    const pos = startFrame + elapsedBeats * srcBeatFrames;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const idxM1 = clamp(i0 - 1, 0, totalFrames - 1);
    const idx0 = clamp(i0, 0, totalFrames - 1);
    const idx1 = clamp(i0 + 1, 0, totalFrames - 1);
    const idx2 = clamp(i0 + 2, 0, totalFrames - 1);

    for (let ch = 0; ch < 2; ch++) {
      const xm1 = pcm[idxM1 * 2 + ch];
      const x0 = pcm[idx0 * 2 + ch];
      const x1 = pcm[idx1 * 2 + ch];
      const x2 = pcm[idx2 * 2 + ch];
      const c1 = 0.5 * (x1 - xm1);
      const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
      const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
      out[f * 2 + ch] = ((c3 * frac + c2) * frac + c1) * frac + x0;
    }
  }
  return out;
}

function shouldPhaseLockTransition(plan, tr) {
  if (!tr || tr.beatMismatch) return false;
  if (plan && plan.options && plan.options.autoSync === false) return false;
  const k = tr.resolvedKind || tr.kind || 'bassSwap';
  return k !== 'echoOut' && k !== 'none';
}

function prependZeroFrames(pcm, zeroFrames) {
  if (!zeroFrames || zeroFrames <= 0) return pcm;
  const out = new Float32Array(pcm.length + zeroFrames * 2);
  out.set(pcm, zeroFrames * 2);
  return out;
}

// 核心接缝混音函数：将 leftOverlap 与 rightOverlap 按指定 DJ 手法精准混合为 mixFrames 帧立体声
function renderSeamOverlap(leftPcm, rightPcm, transition, { bpm = 128, addRiserFx = false } = {}) {
  const mixFrames = Math.min(Math.floor(leftPcm.length / 2), Math.floor(rightPcm.length / 2));
  const out = new Float32Array(mixFrames * 2);
  if (mixFrames <= 0) return out;

  const kind = transition.resolvedKind || transition.kind || 'clubBlend';
  const swap = clamp(Number(transition.swap) || (kind === 'clubBlend' ? 0.9375 : 0.5), 0.15, 0.96);
  const swapFrame = Math.floor(mixFrames * swap);

  // DJ助手 · 老板金耳朵校准 V5「夜店隐形混音」(clubBlend)：
  // 300Hz/2800Hz 三段隔离分频 + 前32拍无感轻铺 + 32~60拍零低音丝滑接管 + 最后4拍 0.5 拍准点等功率切底鼓 + 俱乐部柔饱和！
  if (kind === 'clubBlend') {
    const eqL = new LR4ThreeBand(300, 2800);
    const eqR = new LR4ThreeBand(300, 2800);
    const totalBeats = Math.max(8, Number(transition.beats) || 64);
    const midFrac = 0.50;
    const swapFrac = clamp(Number(transition.swap) || Math.max(0.55, (totalBeats - 4) / totalBeats), 0.55, 0.96);
    const swapW = Math.min(0.012, 0.5 / totalBeats);
    const rampFrac = Math.max(1e-4, swapFrac - midFrac);
    const tailFrac = Math.max(1e-4, 1.0 - swapFrac);
    const invMix = 1 / Math.max(1, mixFrames - 1);

    for (let i = 0; i < mixFrames; i++) {
      const p = i * invMix;
      const swapU = clamp((p - (swapFrac - swapW * 0.5)) / swapW, 0, 1);
      const aLow = Math.max(0, Math.cos(0.5 * Math.PI * swapU));
      const bLow = Math.max(0, Math.sin(0.5 * Math.PI * swapU));

      const uRamp = clamp((p - midFrac) / rampFrac, 0, 1);
      const uTail = clamp((p - swapFrac) / tailFrac, 0, 1);

      const aMid = p < midFrac ? 1.0 : (p < swapFrac ? (1.0 - 0.78 * Math.pow(uRamp, 1.35)) : (0.22 * (1.0 - uTail)));
      const bMid = p < midFrac ? (0.10 * clamp(p / midFrac, 0, 1)) : (p < swapFrac ? (0.10 + 0.90 * Math.pow(uRamp, 1.25)) : 1.0);

      const aHigh = p < midFrac ? 1.0 : (p < swapFrac ? (1.0 - 0.65 * Math.pow(uRamp, 1.30)) : (0.35 * (1.0 - uTail)));
      const bHigh = p < midFrac ? (0.22 * clamp(p / midFrac, 0, 1)) : (p < swapFrac ? (0.22 + 0.78 * Math.pow(uRamp, 1.20)) : 1.0);

      const [lL, lR] = eqL.process(leftPcm[i * 2], leftPcm[i * 2 + 1], aLow, aMid, aHigh);
      const [rL, rR] = eqR.process(rightPcm[i * 2], rightPcm[i * 2 + 1], bLow, bMid, bHigh);
      out[i * 2] = Math.tanh((lL + rL) * 0.90) / 0.90;
      out[i * 2 + 1] = Math.tanh((lR + rR) * 0.90) / 0.90;
    }
    if (addRiserFx && mixFrames > RENDER_SR * 2) mixRiserImpact(out, mixFrames, swapFrac, bpm);
    return out;
  }
  const customCurves = (transition.curves && transition.curves.custom && transition.curves.editable) ? transition.curves : null;

  if (kind === 'none' || kind === 'cut') {
    const cutFade = Math.min(Math.round(RENDER_SR * 0.008), Math.floor(mixFrames / 4));
    for (let i = 0; i < mixFrames; i++) {
      let l = 0, r = 0;
      if (i < swapFrame - cutFade) {
        l = leftPcm[i * 2]; r = leftPcm[i * 2 + 1];
      } else if (i < swapFrame + cutFade) {
        const t = (i - (swapFrame - cutFade)) / Math.max(1, cutFade * 2);
        const gL = Math.cos(t * Math.PI * 0.5);
        const gR = Math.sin(t * Math.PI * 0.5);
        l = leftPcm[i * 2] * gL + rightPcm[i * 2] * gR;
        r = leftPcm[i * 2 + 1] * gL + rightPcm[i * 2 + 1] * gR;
      } else {
        l = rightPcm[i * 2]; r = rightPcm[i * 2 + 1];
      }
      out[i * 2] = l;
      out[i * 2 + 1] = r;
    }
    if (addRiserFx && mixFrames > RENDER_SR) mixRiserImpact(out, mixFrames, swap, bpm);
    return out;
  }

  if (kind === 'fade') {
    for (let i = 0; i < mixFrames; i++) {
      const p = i / mixFrames;
      const gL = customCurves && customCurves.gain ? sampleCurve(customCurves.gain.out, p, Math.cos(p * Math.PI * 0.5)) : Math.cos(p * Math.PI * 0.5);
      const gR = customCurves && customCurves.gain ? sampleCurve(customCurves.gain.in, p, Math.sin(p * Math.PI * 0.5)) : Math.sin(p * Math.PI * 0.5);
      out[i * 2] = leftPcm[i * 2] * gL + rightPcm[i * 2] * gR;
      out[i * 2 + 1] = leftPcm[i * 2 + 1] * gL + rightPcm[i * 2 + 1] * gR;
    }
    if (addRiserFx && mixFrames > RENDER_SR * 2) mixRiserImpact(out, mixFrames, swap, bpm);
    return out;
  }

  if (kind === 'bassSwap') {
    // 真·DJ 低频交换：支持自由曲线控制点 customCurves 覆盖默认交换曲线
    const lrLeft = new LR4Crossover(205);
    const lrRight = new LR4Crossover(205);
    const swapWidth = Math.max(256, Math.round(mixFrames * 0.045));

    for (let i = 0; i < mixFrames; i++) {
      const p = i / mixFrames;
      const s = clamp((i - (swapFrame - swapWidth * 0.5)) / swapWidth, 0, 1);
      const smoothS = s * s * (3 - 2 * s);

      const leftLowGain = customCurves && customCurves.low ? sampleCurve(customCurves.low.out, p, 1 - smoothS) : (1 - smoothS);
      const rightLowGain = customCurves && customCurves.low ? sampleCurve(customCurves.low.in, p, smoothS) : smoothS;

      const defLeftM = p < swap ? (1 - 0.1 * (p / Math.max(0.01, swap))) : Math.cos(((p - swap) / Math.max(0.01, 1 - swap)) * Math.PI * 0.5) * 0.9;
      const defRightM = p < swap ? Math.sin((p / Math.max(0.01, swap)) * Math.PI * 0.5) * 0.92 : (0.92 + 0.08 * ((p - swap) / Math.max(0.01, 1 - swap)));
      const leftMaster = customCurves && customCurves.gain ? sampleCurve(customCurves.gain.out, p, defLeftM) : defLeftM;
      const rightMaster = customCurves && customCurves.gain ? sampleCurve(customCurves.gain.in, p, defRightM) : defRightM;

      const [lL, lR] = lrLeft.process(leftPcm[i * 2], leftPcm[i * 2 + 1], leftLowGain);
      const [rL, rR] = lrRight.process(rightPcm[i * 2], rightPcm[i * 2 + 1], rightLowGain);

      out[i * 2] = lL * leftMaster + rL * rightMaster;
      out[i * 2 + 1] = lR * leftMaster + rR * rightMaster;
    }
    if (addRiserFx && mixFrames > RENDER_SR * 2) mixRiserImpact(out, mixFrames, swap, bpm);
    return out;
  }

  if (kind === 'highToLow' || kind === 'lowToHigh') {
    // 扫频过渡：每 64 采样平滑更新截止频率，避免拉链噪声
    const fltLeft = new StereoBiquad();
    const fltRight = new StereoBiquad();
    const isH2L = kind === 'highToLow';

    for (let i = 0; i < mixFrames; i++) {
      const p = i / mixFrames;
      if (i % 64 === 0) {
        if (isH2L) {
          // 高频到低频：左歌高通渐收（40Hz→4200Hz 抽空底鼓），右歌低通渐开（280Hz→18000Hz 冲出来）
          const fL = 40 * Math.pow(4200 / 40, Math.pow(p, 1.35));
          const fR = 280 * Math.pow(18000 / 280, Math.pow(p, 1.15));
          fltLeft.configure('highpass', fL, 1.15);
          fltRight.configure('lowpass', fR, 1.05);
        } else {
          // 低频到高频：左歌低通渐暗（18000Hz→260Hz 收下去），右歌高通渐开（3600Hz→35Hz 炸出来）
          const fL = 18000 * Math.pow(260 / 18000, Math.pow(p, 1.15));
          const fR = 3600 * Math.pow(35 / 3600, Math.pow(p, 1.3));
          fltLeft.configure('lowpass', fL, 1.05);
          fltRight.configure('highpass', fR, 1.15);
        }
      }
      const gL = Math.cos(p * Math.PI * 0.5);
      const gR = Math.sin(p * Math.PI * 0.5);
      const lL = fltLeft.stepL(leftPcm[i * 2]);
      const lR = fltLeft.stepR(leftPcm[i * 2 + 1]);
      const rL = fltRight.stepL(rightPcm[i * 2]);
      const rR = fltRight.stepR(rightPcm[i * 2 + 1]);
      out[i * 2] = lL * gL + rL * gR;
      out[i * 2 + 1] = lR * gL + rR * gR;
    }
    if (addRiserFx && mixFrames > RENDER_SR * 2) mixRiserImpact(out, mixFrames, swap, bpm);
    return out;
  }

  // echoOut（BPM 差 >8% 或不稳拍时的金牌救场手法：3/4 拍高通立体声回声收尾 + 右歌干净起拍，绝不叠鼓！）
  const beatSec = 60 / clamp(Number(bpm) || 128, 65, 185);
  const delayFramesL = Math.max(2048, Math.round(beatSec * 0.75 * RENDER_SR));
  const delayFramesR = Math.max(2048, Math.round(beatSec * 0.78 * RENDER_SR)); // 轻微立体声宽化
  const delayBufL = new Float32Array(delayFramesL);
  const delayBufR = new Float32Array(delayFramesR);
  let dPosL = 0, dPosR = 0;
  const echoHp = new StereoBiquad();
  echoHp.configure('highpass', 320, 0.707);

  const echoStopFrame = Math.floor(mixFrames * clamp(swap * 0.75, 0.2, 0.45));
  const rightEnterFrame = Math.floor(mixFrames * clamp(swap * 0.7, 0.18, 0.42));
  const fadeInLen = Math.max(512, Math.round(RENDER_SR * 0.18));

  for (let i = 0; i < mixFrames; i++) {
    // 左歌在前段正常播放并持续喂进回声总线，到达 echoStopFrame 后迅速收干原声只留清澈高通回声尾音
    let dryGain = 1.0;
    if (i > echoStopFrame) {
      dryGain = Math.max(0, 1 - (i - echoStopFrame) / Math.max(512, RENDER_SR * 0.22));
    }
    const inL = leftPcm[i * 2] * dryGain;
    const inR = leftPcm[i * 2 + 1] * dryGain;

    const wetL = delayBufL[dPosL];
    const wetR = delayBufR[dPosR];
    const tailDecay = i > echoStopFrame ? Math.max(0, 1 - (i - echoStopFrame) / Math.max(1, mixFrames - echoStopFrame)) : 1;

    // 交叉反馈 Ping-Pong + 320Hz 高通去浑浊
    const fb = 0.56;
    delayBufL[dPosL] = echoHp.stepL(inL * 0.55 + wetR * fb);
    delayBufR[dPosR] = echoHp.stepR(inR * 0.55 + wetL * fb);
    dPosL = (dPosL + 1) % delayFramesL;
    dPosR = (dPosR + 1) % delayFramesR;

    const wetMix = i > echoStopFrame ? 0.85 * Math.pow(tailDecay, 0.7) : 0.25 * (i / Math.max(1, echoStopFrame));
    let outL = inL + wetL * wetMix;
    let outR = inR + wetR * wetMix;

    // 右歌在 echoStopFrame 附近干净起拍入场（不和左歌底鼓重叠）
    if (i >= rightEnterFrame) {
      const rGain = Math.min(1, (i - rightEnterFrame) / fadeInLen);
      outL += rightPcm[i * 2] * rGain;
      outR += rightPcm[i * 2 + 1] * rGain;
    }

    out[i * 2] = outL;
    out[i * 2 + 1] = outR;
  }
  return out;
}

// 将 Float32Array 打包成 16-bit PCM WAV Buffer（供 1 秒单缝试听秒出声）
function encodeWav16Buffer(floatPcm, sampleRate = RENDER_SR, channels = CHANNELS) {
  const sampleCount = floatPcm.length;
  const dataBytes = sampleCount * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < sampleCount; i++) {
    const s = clamp(floatPcm[i], -1, 1);
    buf.writeInt16LE(s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), 44 + i * 2);
  }
  return buf;
}

// 1 秒单缝试听：仅解码左歌尾前 4 秒 + 混音框 + 右歌头后 4 秒，立刻返回可播放 WAV
async function renderAuditionSeam(ffmpegBin, plan, transitionIndex, { preSec = 4.0, postSec = 4.0, addRiserFx = false } = {}) {
  const tr = plan.transitions[transitionIndex];
  if (!tr) throw new Error('找不到对应接缝');
  const left = plan.songs[transitionIndex];
  const right = plan.songs[transitionIndex + 1];
  if (!left || !right) throw new Error('接缝对应歌曲无效');

  const preservePitch = !(plan && plan.options && plan.options.preservePitch === false);
  const leftSeamRatio = left.outTempoRatio || left.tempoRatio;
  const rightSeamRatio = right.inTempoRatio || right.tempoRatio;
  const rightSeamBpm = right.inBpm || right.playBpm;
  const mixPlaySec = Math.max(0.5, tr.mixDurationSec || 4);
  const useRamp = !!(tr.tempoRamp && tr.tempoRamp.enabled);
  const leftOverlapPlaySec = useRamp ? ((tr.leftMixSrcSec || mixPlaySec * leftSeamRatio) / leftSeamRatio) : mixPlaySec;
  const rightOverlapPlaySec = useRamp ? ((tr.rightMixSrcSec || mixPlaySec * rightSeamRatio) / rightSeamRatio) : mixPlaySec;
  const leftPlayBarSec = left.barSec / leftSeamRatio;
  const rightPlayBarSec = right.barSec / rightSeamRatio;
  const loopOutPlaySec = (left.effectiveLoopOutroBars || 0) * leftPlayBarSec;
  const loopInPlaySec = (right.effectiveLoopIntroBars || 0) * rightPlayBarSec;

  // 解码左歌结尾（含 preSec + leftOverlapPlaySec，考虑尾奏循环补拍）
  const leftNeedPlay = preSec + leftOverlapPlaySec;
  const leftSrcNeed = Math.max(1, (leftNeedPlay - loopOutPlaySec) * leftSeamRatio + (loopOutPlaySec > 0 ? left.barSec * left.effectiveLoopOutroBars : 0));
  const leftDecodeStart = Math.max(left.trimStart, left.trimEnd - leftSrcNeed);
  let leftPcm = await decodeSpanFloat32(ffmpegBin, left.path, {
    startSec: leftDecodeStart,
    durationSec: Math.max(0.5, left.trimEnd - leftDecodeStart),
    tempoRatio: leftSeamRatio,
    pitchSemitones: left.pitchSemitones,
    gainDb: left.totalGainDb,
    preservePitch
  });
  if (left.effectiveLoopOutroBars > 0) {
    leftPcm = extendWithLoop(leftPcm, Math.round(loopOutPlaySec * RENDER_SR), true);
  }

  // 解码右歌开头（含前后 ±0.6 拍锁相缓冲 + rightOverlapPlaySec + postSec，考虑前奏循环补拍）
  const phasePadPlaySec = shouldPhaseLockTransition(plan, tr) ? (60 / clamp(rightSeamBpm || 128, 65, 195)) * 0.6 : 0;
  const phasePadSrcSec = phasePadPlaySec * rightSeamRatio;
  const rightDecodeStart = Math.max(0, right.trimStart - phasePadSrcSec);
  const actualPrePadPlaySec = (right.trimStart - rightDecodeStart) / rightSeamRatio;
  const rightNeedPlay = actualPrePadPlaySec + rightOverlapPlaySec + postSec + phasePadPlaySec;
  const rightSrcNeed = Math.max(1, rightNeedPlay * rightSeamRatio);
  const rightDecodeDur = Math.min(Math.max(0.5, right.duration - rightDecodeStart), rightSrcNeed);
  let rightPcm = await decodeSpanFloat32(ffmpegBin, right.path, {
    startSec: rightDecodeStart,
    durationSec: Math.max(0.5, rightDecodeDur),
    tempoRatio: rightSeamRatio,
    pitchSemitones: right.pitchSemitones,
    gainDb: right.totalGainDb,
    preservePitch
  });
  let nominalRightFrame = Math.round(actualPrePadPlaySec * RENDER_SR);
  if (phasePadPlaySec > 0 && actualPrePadPlaySec < phasePadPlaySec * 0.9) {
    const missingPre = Math.round((phasePadPlaySec - actualPrePadPlaySec) * RENDER_SR);
    rightPcm = prependZeroFrames(rightPcm, missingPre);
    nominalRightFrame += missingPre;
  }
  if (right.effectiveLoopIntroBars > 0) {
    const bodyAfterNominal = rightPcm.subarray(nominalRightFrame * 2);
    const looped = extendWithLoop(bodyAfterNominal, Math.round(loopInPlaySec * RENDER_SR), false);
    const preSlice = rightPcm.subarray(0, nominalRightFrame * 2);
    const merged = new Float32Array(preSlice.length + looped.length);
    merged.set(preSlice, 0);
    merged.set(looped, preSlice.length);
    rightPcm = merged;
  }

  const leftFrames = Math.floor(leftPcm.length / 2);
  const rightFrames = Math.floor(rightPcm.length / 2);
  const leftMixFrames = Math.min(Math.round(leftOverlapPlaySec * RENDER_SR), leftFrames);
  const rightMixFrames = Math.min(Math.round(rightOverlapPlaySec * RENDER_SR), Math.max(0, rightFrames - nominalRightFrame));
  const outMixFrames = useRamp ? Math.max(1, Math.round(mixPlaySec * RENDER_SR)) : Math.min(leftMixFrames, rightMixFrames);
  const leftOverlapStart = Math.max(0, leftFrames - leftMixFrames);

  let phaseInfo = { shiftFrames: 0, shiftMs: 0, gainRatio: 1, zeroCorr: 0, bestCorr: 0 };
  if (shouldPhaseLockTransition(plan, tr) && leftMixFrames >= RENDER_SR && rightMixFrames >= RENDER_SR) {
    phaseInfo = computeKickPhaseShiftFrames(leftPcm, leftOverlapStart, rightPcm, nominalRightFrame, leftMixFrames, left.playBpm, RENDER_SR, right.playBpm, rightMixFrames, !!(tr && tr.manualBeatNudge));
  }
  const rightOverlapStart = clamp(nominalRightFrame + phaseInfo.shiftFrames, 0, Math.max(0, rightFrames - rightMixFrames));

  const preFrames = Math.min(Math.round(preSec * RENDER_SR), leftOverlapStart);
  const postFrames = Math.min(Math.round(postSec * RENDER_SR), Math.max(0, rightFrames - (rightOverlapStart + rightMixFrames)));

  const leftOverlap = useRamp
    ? resampleWithTempoRamp(leftPcm, leftOverlapStart, left.playBpm, tr.tempoRamp.startBpm, tr.tempoRamp.endBpm, outMixFrames, RENDER_SR)
    : leftPcm.subarray(leftOverlapStart * 2, (leftOverlapStart + outMixFrames) * 2);
  const rightOverlap = useRamp
    ? resampleWithTempoRamp(rightPcm, rightOverlapStart, right.playBpm, tr.tempoRamp.startBpm, tr.tempoRamp.endBpm, outMixFrames, RENDER_SR)
    : rightPcm.subarray(rightOverlapStart * 2, (rightOverlapStart + outMixFrames) * 2);
  const mixedOverlap = renderSeamOverlap(leftOverlap, rightOverlap, tr, { bpm: useRamp ? (tr.tempoRamp.startBpm + tr.tempoRamp.endBpm) * 0.5 : left.playBpm, addRiserFx });

  const mixFrames = Math.floor(mixedOverlap.length / 2);
  const totalFrames = preFrames + mixFrames + postFrames;
  const combined = new Float32Array(totalFrames * 2);
  if (preFrames > 0) {
    combined.set(leftPcm.subarray((leftOverlapStart - preFrames) * 2, leftOverlapStart * 2), 0);
  }
  combined.set(mixedOverlap, preFrames * 2);
  if (postFrames > 0) {
    combined.set(rightPcm.subarray((rightOverlapStart + rightMixFrames) * 2, (rightOverlapStart + rightMixFrames + postFrames) * 2), (preFrames + mixFrames) * 2);
  }

  // 头尾加 0.25s 柔和淡入淡出防试听起止突兀 + 母带限制器
  const edgeFade = Math.min(Math.round(RENDER_SR * 0.25), Math.floor(totalFrames / 6));
  for (let i = 0; i < edgeFade; i++) {
    const g = i / edgeFade;
    combined[i * 2] *= g;
    combined[i * 2 + 1] *= g;
    const j = totalFrames - 1 - i;
    combined[j * 2] *= g;
    combined[j * 2 + 1] *= g;
  }

  const limiter = new LookaheadLimiter(RENDER_SR, -0.5, 0.08);
  limiter.processInPlace(combined);

  return {
    wavBuffer: encodeWav16Buffer(combined),
    durationSec: Number((totalFrames / RENDER_SR).toFixed(2)),
    preSec: Number((preFrames / RENDER_SR).toFixed(2)),
    mixSec: Number((mixFrames / RENDER_SR).toFixed(2)),
    postSec: Number((postFrames / RENDER_SR).toFixed(2)),
    phaseShiftMs: phaseInfo.shiftMs
  };
}

// 把单个 Float32Array 写入可写流（带背压等待，防止爆内存）
function writeFloat32ToStream(stream, floatArr) {
  return new Promise((resolve, reject) => {
    const buf = Buffer.from(floatArr.buffer, floatArr.byteOffset, floatArr.byteLength);
    const ok = stream.write(buf, err => { if (err) reject(err); });
    if (ok) resolve();
    else stream.once('drain', resolve);
  });
}

// 在音频帧序列中叠加 DJ 个人语音水印/报幕（自动闪避背景音乐 -4.5 dB）
function applyVoiceWatermarkChunk(chunkPcm, chunkStartFrame, watermarkPcm, triggerFrames) {
  if (!watermarkPcm || !watermarkPcm.length || !triggerFrames.length) return;
  const wmFrames = Math.floor(watermarkPcm.length / 2);
  const chunkFrames = Math.floor(chunkPcm.length / 2);
  const chunkEndFrame = chunkStartFrame + chunkFrames;
  const duckRamp = Math.round(RENDER_SR * 0.18);
  const duckFloor = dbToLin(-4.5);

  for (const trig of triggerFrames) {
    const start = trig - duckRamp;
    const end = trig + wmFrames + duckRamp;
    if (end <= chunkStartFrame || start >= chunkEndFrame) continue;

    const i0 = Math.max(0, start - chunkStartFrame);
    const i1 = Math.min(chunkFrames, end - chunkStartFrame);
    for (let i = i0; i < i1; i++) {
      const gFrame = chunkStartFrame + i;
      let duck = 1.0;
      if (gFrame < trig) {
        const t = (gFrame - start) / duckRamp;
        duck = 1 - (1 - duckFloor) * t;
      } else if (gFrame < trig + wmFrames) {
        duck = duckFloor;
      } else {
        const t = (gFrame - (trig + wmFrames)) / duckRamp;
        duck = duckFloor + (1 - duckFloor) * t;
      }
      chunkPcm[i * 2] *= duck;
      chunkPcm[i * 2 + 1] *= duck;
      if (gFrame >= trig && gFrame < trig + wmFrames) {
        const wIdx = (gFrame - trig) * 2;
        chunkPcm[i * 2] += watermarkPcm[wIdx] * 0.95;
        chunkPcm[i * 2 + 1] += watermarkPcm[wIdx + 1] * 0.95;
      }
    }
  }
}

// 格式化时间戳工具（LRC / SRT / Tracklist）
function fmtMmSs(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}
function fmtLrcTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `[${String(m).padStart(2, '0')}:${r.toFixed(2).padStart(5, '0')}]`;
}
function fmtSrtTime(sec) {
  const msTotal = Math.max(0, Math.round((Number(sec) || 0) * 1000));
  const h = Math.floor(msTotal / 3600000);
  const m = Math.floor((msTotal % 3600000) / 60000);
  const s = Math.floor((msTotal % 60000) / 1000);
  const ms = msTotal % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

// 音术王牌杀手锏：把每首歌本地 .live-lyrics 缓存歌词无损映射并拼成整张串烧同步歌词（LRC + SRT + 音术缓存 JSON）
function filterMedleySongLyrics(lines, title) {
  try {
    const layoutPath = path.join(__dirname, 'public-safari13', 'lyric-layout.js');
    const layout = require(layoutPath);
    if (layout && typeof layout.liveDisplayLines === 'function') {
      return layout.liveDisplayLines(lines, { title: String(title || '') });
    }
  } catch {}
  return lines;
}

function buildMergedMedleyLyrics(plan, findCachedLyricsForFile) {
  const mergedLines = [];
  let matchedSongs = 0;

  for (let i = 0; i < plan.songs.length; i++) {
    const song = plan.songs[i];
    const cached = typeof findCachedLyricsForFile === 'function' ? findCachedLyricsForFile(song.path) : null;
    if (!cached || !Array.isArray(cached.lines) || !cached.lines.length) continue;
    const displayLines = filterMedleySongLyrics(cached.lines, song.title);
    if (!displayLines.length) continue;
    matchedSongs++;

    const songInRatio = song.inTempoRatio || song.tempoRatio || 1;
    const loopIntroPlaySec = (song.effectiveLoopIntroBars || 0) * (song.barSec / songInRatio);
    const songTimelineBodyStart = song.timelineStart + loopIntroPlaySec;
    const prevOverlap = i > 0 ? (plan.transitions[i - 1].mixDurationSec || 0) : 0;
    const nextOverlap = i < plan.transitions.length ? (plan.transitions[i].mixDurationSec || 0) : 0;

    // 3.2.9 M2-P0-5：歌中平滑变速（midRamp）按 12 阶分段精确积分映射歌词时间，彻底消除 3~20 秒漂移！
    const mr = song.midRamp && song.midRamp.enabled && Number.isFinite(song.midRamp.startSrcSec) && Number.isFinite(song.midRamp.endSrcSec) && song.midRamp.endSrcSec > song.midRamp.startSrcSec + 0.1
      ? song.midRamp : null;
    const mapSrcSecToTimeline = (srcSec) => {
      const s = Number(srcSec);
      if (!mr) return songTimelineBodyStart + (s - song.trimStart) / (song.tempoRatio || 1);
      const rIn = clamp(Number(mr.inRatio) || songInRatio, 0.5, 2.0);
      const rOut = clamp(Number(mr.outRatio) || song.outTempoRatio || song.tempoRatio || 1, 0.5, 2.0);
      const rs = Math.max(song.trimStart, mr.startSrcSec);
      const re = Math.max(rs + 0.2, mr.endSrcSec);
      if (s <= rs) return songTimelineBodyStart + (s - song.trimStart) / rIn;
      const prePlay = (rs - song.trimStart) / rIn;
      const steps = 12;
      const rampSpan = re - rs;
      const avgR = 0.5 * (rIn + rOut);
      const stepPlay = (rampSpan / avgR) / steps;
      let curSrc = rs;
      let accPlay = prePlay;
      for (let k = 0; k < steps; k++) {
        const fk = rIn + (rOut - rIn) * ((k + 0.5) / steps);
        const stepSrc = stepPlay * fk;
        const nextSrc = k === steps - 1 ? re : Math.min(re, curSrc + stepSrc);
        if (s <= nextSrc) {
          return songTimelineBodyStart + accPlay + (s - curSrc) / fk;
        }
        accPlay += (nextSrc - curSrc) / fk;
        curSrc = nextSrc;
      }
      return songTimelineBodyStart + accPlay + (s - re) / rOut;
    };

    // 有效歌词显示窗口：避开被切掉的片段，并防止接缝前后两首歌歌词重叠
    const visibleStart = song.timelineStart + prevOverlap * 0.45;
    const visibleEnd = song.timelineEnd - nextOverlap * 0.45;

    for (const ln of displayLines) {
      const rawStart = Number(ln && ln.start);
      const rawEnd = Number(ln && ln.end);
      const text = String((ln && ln.text) || '').trim();
      if (!text || !Number.isFinite(rawStart) || !Number.isFinite(rawEnd) || rawEnd <= rawStart) continue;
      if (rawEnd <= song.trimStart || rawStart >= song.trimEnd) continue;

      const mappedStart = mapSrcSecToTimeline(rawStart);
      const mappedEnd = mapSrcSecToTimeline(rawEnd);
      if (mappedEnd <= visibleStart || mappedStart >= visibleEnd) continue;

      const finalStart = Number(clamp(mappedStart, visibleStart, visibleEnd - 0.1).toFixed(3));
      const finalEnd = Number(clamp(mappedEnd, finalStart + 0.15, visibleEnd).toFixed(3));
      if (!(finalEnd > finalStart)) continue;

      // 3.2.9 M2-P0-2：同步映射并清洗逐字时间，确保每个字严格 end > start 且文字拼合 === text，否则安全退化整句绝不毒化缓存！
      let mappedWords = undefined;
      if (Array.isArray(ln.words) && ln.words.length) {
        const joined = ln.words.map(w => (w && typeof w.text === 'string' ? w.text : '')).join('');
        if (joined === text && (finalEnd - finalStart) >= ln.words.length * 0.002) {
          const cleanWords = [];
          let cursor = finalStart;
          let validWords = true;
          for (let wi = 0; wi < ln.words.length; wi++) {
            const w = ln.words[wi];
            if (!w || typeof w.text !== 'string' || !w.text) { validWords = false; break; }
            const remMin = (ln.words.length - 1 - wi) * 0.002;
            const rawWs = mapSrcSecToTimeline(Number.isFinite(Number(w.start)) ? Number(w.start) : rawStart);
            const rawWe = mapSrcSecToTimeline(Number.isFinite(Number(w.end)) ? Number(w.end) : rawEnd);
            const ws = Number(Math.max(cursor, Math.min(rawWs, finalEnd - remMin - 0.002)).toFixed(3));
            const we = Number(Math.min(finalEnd, Math.max(ws + 0.002, Math.min(rawWe, finalEnd - remMin))).toFixed(3));
            if (!(we > ws) || we > finalEnd) { validWords = false; break; }
            cleanWords.push({ ...w, start: ws, end: we });
            cursor = we;
          }
          if (validWords && cleanWords.length === ln.words.length) mappedWords = cleanWords;
        }
      }

      mergedLines.push({
        start: finalStart,
        end: finalEnd,
        text,
        ...(mappedWords ? { words: mappedWords } : {}),
        songTitle: song.title
      });
    }
  }

  mergedLines.sort((a, b) => a.start - b.start);
  // 清洗同屏双行时间重叠，确保 100% 通过 karaoke.validate
  const safeLines = [];
  for (let idx = 0; idx < mergedLines.length; idx++) {
    const cur = { ...mergedLines[idx] };
    if (safeLines.length >= 1 && cur.start < safeLines[safeLines.length - 1].start) {
      cur.start = safeLines[safeLines.length - 1].start;
      delete cur.words;
    }
    if (safeLines.length >= 2 && safeLines[safeLines.length - 2].end > cur.start) {
      const prev2 = safeLines[safeLines.length - 2];
      const cut = Number((cur.start - 0.005).toFixed(3));
      if (cut > prev2.start + 0.05) {
        prev2.end = cut;
        delete prev2.words;
      } else {
        cur.start = Number((prev2.end + 0.005).toFixed(3));
        delete cur.words;
      }
    }
    if (cur.end <= cur.start + 0.04) continue;
    safeLines.push(cur);
  }
  mergedLines.length = 0;
  for (const row of safeLines) mergedLines.push(row);

  const lrcRows = [];
  const srtRows = [];
  for (let idx = 0; idx < mergedLines.length; idx++) {
    const ln = mergedLines[idx];
    lrcRows.push(`${fmtLrcTime(ln.start)}${ln.text}`);
    srtRows.push(`${idx + 1}\n${fmtSrtTime(ln.start)} --> ${fmtSrtTime(ln.end)}\n${ln.text}\n`);
  }

  return {
    matchedSongs,
    totalLines: mergedLines.length,
    lines: mergedLines,
    lrcText: lrcRows.join('\n') + (lrcRows.length ? '\n' : ''),
    srtText: srtRows.join('\n')
  };
}

// 生成 FFmpeg 章节元数据文本（让 MP3 / MP4 支持播放器章节跳转！）
function buildFfmetadataChapters(plan, medleyName) {
  const lines = [';FFMETADATA1', `title=${String(medleyName || '音术自动串烧').replace(/[=;#\\\n]/g, ' ')}`, 'artist=音术 DJ 自动串烧'];
  for (const ch of plan.chapters) {
    lines.push('[CHAPTER]');
    lines.push('TIMEBASE=1/1000');
    lines.push(`START=${Math.round(ch.start * 1000)}`);
    lines.push(`END=${Math.round(ch.end * 1000)}`);
    lines.push(`title=${String(ch.title || `Track ${ch.index}`).replace(/[=;#\\\n]/g, ' ')}`);
  }
  return lines.join('\n') + '\n';
}

// 生成《歌单时间轴清单 tracklist.txt》（直接复制发抖音/网易云/交客户！）
function buildTracklistText(plan, medleyName) {
  const header = [
    `【${medleyName || '音术自动串烧'}】`,
    `总时长：${fmtMmSs(plan.totalDuration)} ｜ 曲目数：${plan.songs.length} 首 ｜ 速度模式：${plan.options.tempoMode === 'global' ? `统一 ${plan.targetBpm} BPM` : '每首原速过渡'} ｜ 响度标准：${plan.options.loudnessMode === 'club' ? '夜店大波形 (-7.5 LUFS)' : `智能中位数 (${plan.targetLoudness} LUFS)`}`,
    '------------------------------------------------------------'
  ];
  const body = plan.chapters.map((ch, idx) => {
    const tr = idx > 0 ? plan.transitions[idx - 1] : null;
    const kindMap = { clubBlend: '隐形混音', bassSwap: '低频交换', highToLow: '高→低扫频', lowToHigh: '低→高扫频', echoOut: '回声收尾', fade: '柔和叠化', cut: '节拍硬切', none: '直拼' };
    const trNote = tr ? `  [接歌: ${kindMap[tr.resolvedKind] || tr.resolvedKind} · ${tr.bars}小节]` : '  [开场曲]';
    return `${fmtMmSs(ch.start)}  ${String(ch.index).padStart(2, '0')}. ${ch.title}  (${ch.bpm} BPM / ${ch.camelot})${trNote}`;
  });
  return header.concat(body).join('\n') + '\n';
}

// ===== 完整串烧流式渲染器（内存常驻 < 80MB，支持 MP3 / WAV / MP4 + 歌词缓存写入 + 水印 + 特效） =====
async function renderFullMedley({
  ffmpegBin,
  plan,
  outputDir,
  medleyName = '音术串烧',
  format = 'mp3', // 'mp3' | 'wav' | 'mp4'
  addRiserFx = false,
  watermarkPath = '',
  watermarkEverySongs = 3,
  backgroundVideoPath = '',
  exportLyrics = true,
  findCachedLyricsForFile = null,
  liveLyricsTargetDir = '',
  onProgress = () => {},
  signal = null,
  trackChild = null
}) {
  if (!plan || !Array.isArray(plan.songs) || plan.songs.length < 1) {
    throw new Error('请至少添加 1 首歌曲');
  }
  const safeBase = String(medleyName || '音术串烧').replace(/[\\/:*?"<>|]/g, '_').trim() || '音术串烧';
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
  const bundleDir = path.join(outputDir, `${safeBase}_${stamp}`);
  fs.mkdirSync(bundleDir, { recursive: true });

  const tempPcmPath = path.join(bundleDir, '._stream_master.f32');
  const tempMetaPath = path.join(bundleDir, '._chapters.ffmeta');
  const finalExt = format === 'wav' ? 'wav' : (format === 'mp4' ? 'mp4' : 'mp3');
  const finalMediaPath = path.join(bundleDir, `${safeBase}.${finalExt}`);

  const checkAbort = () => {
    if (signal && signal.aborted) throw new Error('已取消导出');
  };

  // 可选加载 DJ 语音报幕/水印音频
  let watermarkPcm = null;
  const watermarkTriggers = [];
  if (watermarkPath && fs.existsSync(watermarkPath)) {
    onProgress({ percent: 3, stage: '加载 DJ 语音报幕/水印…' });
    watermarkPcm = await decodeSpanFloat32(ffmpegBin, watermarkPath, { startSec: 0, durationSec: 15, gainDb: 0, signal, trackChild });
    const every = Math.max(1, Math.round(Number(watermarkEverySongs) || 3));
    for (let i = 0; i < plan.songs.length; i++) {
      if (i === 0) {
        watermarkTriggers.push(Math.round(Math.min(3.5, plan.songs[0].playDuration * 0.15) * RENDER_SR));
      } else if (i % every === 0 && plan.transitions[i - 1]) {
        const tr = plan.transitions[i - 1];
        const trigSec = (tr.timelineStart || 0) + (tr.mixDurationSec || 4) * (tr.swap || 0.5);
        watermarkTriggers.push(Math.round(trigSec * RENDER_SR));
      }
    }
  }

  // ===== 第 1 阶段：流式逐曲解码与接缝混音，写入临时 Float32 母带流（峰值内存 < 80MB） =====
  const limiter = new LookaheadLimiter(RENDER_SR, -0.5, 0.08);
  const outStream = fs.createWriteStream(tempPcmPath);
  let outStreamError = null;
  let outStreamClosed = false;
  outStream.on('error', err => { outStreamError = err; });
  outStream.on('close', () => { outStreamClosed = true; });
  let totalWrittenFrames = 0;
  let pendingTailPcm = null; // 上一首留给下一处接缝的尾巴
  let exportSucceeded = false;
  const actualStarts = [];
  const actualEnds = [];

  try {
    for (let i = 0; i < plan.songs.length; i++) {
      checkAbort();
      if (outStreamError) throw outStreamError;
      const song = plan.songs[i];
      const pct = Math.round(5 + (i / plan.songs.length) * 65);
      onProgress({ percent: pct, stage: `正在处理第 ${i + 1}/${plan.songs.length} 首：${song.title}` });

      // 解码当前曲目（单曲有效段 + 前置 ±0.6 拍锁相余量；支持变速不变调/变调 & 歌中空拍平滑变速 midRamp！）
      const preservePitch = !(plan && plan.options && plan.options.preservePitch === false);
      const songInRatio = song.inTempoRatio || song.tempoRatio;
      const songInBpm = song.inBpm || song.playBpm;
      const songOutRatio = song.outTempoRatio || song.tempoRatio;
      const prevTr = i > 0 ? plan.transitions[i - 1] : null;
      const needPrePad = prevTr && shouldPhaseLockTransition(plan, prevTr);
      const prePadPlaySec = needPrePad ? (60 / clamp((plan.songs[i - 1] && (plan.songs[i - 1].outBpm || plan.songs[i - 1].playBpm)) || songInBpm || 128, 65, 195)) * 0.6 : 0;
      const prePadSrcSec = prePadPlaySec * songInRatio;
      const decodeStartSrc = Math.max(0, song.trimStart - prePadSrcSec);
      const actualPrePadPlaySec = (song.trimStart - decodeStartSrc) / songInRatio;

      let curPcm = await decodeSpanFloat32(ffmpegBin, song.path, {
        startSec: decodeStartSrc,
        durationSec: Math.max(1, song.trimEnd - decodeStartSrc),
        tempoRatio: songInRatio,
        pitchSemitones: song.pitchSemitones,
        gainDb: song.totalGainDb,
        preservePitch,
        midRamp: song.midRamp || null,
        signal,
        trackChild
      });
      if (song.volumePoints && song.volumePoints.length) {
        applyVolumeEnvelope(curPcm, decodeStartSrc, songInRatio, song.volumePoints);
      }

      let nominalStartFrame = Math.round(actualPrePadPlaySec * RENDER_SR);
      if (prePadPlaySec > 0 && actualPrePadPlaySec < prePadPlaySec * 0.9) {
        const missingPre = Math.round((prePadPlaySec - actualPrePadPlaySec) * RENDER_SR);
        curPcm = prependZeroFrames(curPcm, missingPre);
        nominalStartFrame += missingPre;
      }

      const playBarInSec = song.barSec / songInRatio;
      const playBarOutSec = song.barSec / songOutRatio;
      if (song.effectiveLoopIntroBars > 0) {
        const bodySlice = curPcm.subarray(nominalStartFrame * 2);
        const looped = extendWithLoop(bodySlice, Math.round(song.effectiveLoopIntroBars * playBarInSec * RENDER_SR), false);
        const preSlice = curPcm.subarray(0, nominalStartFrame * 2);
        const merged = new Float32Array(preSlice.length + looped.length);
        merged.set(preSlice, 0);
        merged.set(looped, preSlice.length);
        curPcm = merged;
      }
      if (song.effectiveLoopOutroBars > 0) {
        curPcm = extendWithLoop(curPcm, Math.round(song.effectiveLoopOutroBars * playBarOutSec * RENDER_SR), true);
      }

      let curStartFrame = nominalStartFrame;
      const curTotalFrames = Math.floor(curPcm.length / 2);

      // 记录每首歌曲实际落盘起始帧（3.2.9 M2-P0-5：消除接缝锁相与变速造成的累计漂移）
      actualStarts[i] = totalWrittenFrames;

      // 1) 如果不是第一首，先和上一首留下的 pendingTailPcm 做 2ms 底鼓锁相 + 专业 DJ 接缝混音（支持原速渐变速 Tempo Ramp）！
      if (i > 0 && pendingTailPcm) {
        const tr = plan.transitions[i - 1];
        const leftSong = plan.songs[i - 1];
        const leftOutBpm = leftSong.outBpm || leftSong.playBpm;
        const useRamp = !!(tr.tempoRamp && tr.tempoRamp.enabled);
        const leftTailFrames = Math.floor(pendingTailPcm.length / 2);
        const rightConsumeFrames = useRamp
          ? Math.min(Math.round(((tr.rightMixSrcSec || tr.mixDurationSec * songInRatio) / songInRatio) * RENDER_SR), Math.max(0, curTotalFrames - nominalStartFrame))
          : Math.min(leftTailFrames, Math.max(0, curTotalFrames - nominalStartFrame));
        const outMixFrames = useRamp ? Math.max(1, Math.round(tr.mixDurationSec * RENDER_SR)) : rightConsumeFrames;

        let shiftFrames = 0;
        if (shouldPhaseLockTransition(plan, tr) && leftTailFrames >= RENDER_SR && rightConsumeFrames >= RENDER_SR) {
          const lock = computeKickPhaseShiftFrames(pendingTailPcm, 0, curPcm, nominalStartFrame, leftTailFrames, leftOutBpm, RENDER_SR, songInBpm, rightConsumeFrames, !!(tr && tr.manualBeatNudge));
          shiftFrames = lock.shiftFrames;
        }
        const rightStartFrame = clamp(nominalStartFrame + shiftFrames, 0, Math.max(0, curTotalFrames - rightConsumeFrames));
        const leftHead = useRamp
          ? resampleWithTempoRamp(pendingTailPcm, 0, leftOutBpm, tr.tempoRamp.startBpm, tr.tempoRamp.endBpm, outMixFrames, RENDER_SR)
          : pendingTailPcm.subarray(0, outMixFrames * 2);
        const rightHead = useRamp
          ? resampleWithTempoRamp(curPcm, rightStartFrame, songInBpm, tr.tempoRamp.startBpm, tr.tempoRamp.endBpm, outMixFrames, RENDER_SR)
          : curPcm.subarray(rightStartFrame * 2, (rightStartFrame + outMixFrames) * 2);
        const mixed = renderSeamOverlap(leftHead, rightHead, tr, {
          bpm: useRamp ? (tr.tempoRamp.startBpm + tr.tempoRamp.endBpm) * 0.5 : leftOutBpm,
          addRiserFx
        });
        applyVoiceWatermarkChunk(mixed, totalWrittenFrames, watermarkPcm, watermarkTriggers);
        limiter.processInPlace(mixed);
        await writeFloat32ToStream(outStream, mixed);
        totalWrittenFrames += Math.floor(mixed.length / 2);
        curStartFrame = rightStartFrame + rightConsumeFrames;
        pendingTailPcm = null;
      }

      // 2) 确定留给下一处接缝的尾巴长度（原速渐变速时按 leftMixSrcSec 精准预留）
      const nextTr = i < plan.transitions.length ? plan.transitions[i] : null;
      const nextReservePlaySec = nextTr
        ? ((nextTr.tempoRamp && nextTr.tempoRamp.enabled && nextTr.leftMixSrcSec) ? (nextTr.leftMixSrcSec / song.tempoRatio) : (nextTr.mixDurationSec || 0))
        : 0;
      const reserveTailFrames = nextTr
        ? Math.min(Math.round(nextReservePlaySec * RENDER_SR), Math.max(0, curTotalFrames - curStartFrame))
        : 0;

      const bodyEndFrame = Math.max(curStartFrame, curTotalFrames - reserveTailFrames);

      // 3) 流式写出当前歌曲的中间主体段（分块写，避免单次大缓冲）
      const CHUNK_FRAMES = RENDER_SR * 8;
      for (let f = curStartFrame; f < bodyEndFrame; f += CHUNK_FRAMES) {
        checkAbort();
        const endF = Math.min(bodyEndFrame, f + CHUNK_FRAMES);
        const slice = new Float32Array(curPcm.subarray(f * 2, endF * 2));
        applyVoiceWatermarkChunk(slice, totalWrittenFrames, watermarkPcm, watermarkTriggers);
        limiter.processInPlace(slice);
        await writeFloat32ToStream(outStream, slice);
        totalWrittenFrames += (endF - f);
      }

      // 4) 仅保留下一处接缝所需尾巴（通常 8~20 秒，仅 ~6MB），整首歌内存立刻释放！
      if (reserveTailFrames > 0) {
        pendingTailPcm = new Float32Array(curPcm.subarray(bodyEndFrame * 2, curTotalFrames * 2));
        actualEnds[i] = totalWrittenFrames + reserveTailFrames;
      } else {
        pendingTailPcm = null;
        actualEnds[i] = totalWrittenFrames;
      }
      curPcm = null;
    }

    // 回填每首歌曲实际写入的精确时间轴，确保章节、歌单与合并同步歌词毫秒级精准对齐！
    for (let i = 0; i < plan.songs.length; i++) {
      if (Number.isFinite(actualStarts[i])) plan.songs[i].timelineStart = Number((actualStarts[i] / RENDER_SR).toFixed(3));
      if (Number.isFinite(actualEnds[i])) plan.songs[i].timelineEnd = Number((actualEnds[i] / RENDER_SR).toFixed(3));
      if (Array.isArray(plan.chapters) && plan.chapters[i]) {
        if (Number.isFinite(plan.songs[i].timelineStart)) plan.chapters[i].start = plan.songs[i].timelineStart;
        if (Number.isFinite(plan.songs[i].timelineEnd)) plan.chapters[i].end = plan.songs[i].timelineEnd;
      }
    }
    if (totalWrittenFrames > 0) {
      plan.totalDuration = Number((totalWrittenFrames / RENDER_SR).toFixed(3));
    }

    if (outStreamError) throw outStreamError;
    // 刷出末尾微淡出
    await new Promise((resolve, reject) => {
      if (outStreamError) return reject(outStreamError);
      outStream.once('error', reject);
      outStream.end(resolve);
    });

    checkAbort();

    // ===== 第 2 阶段：写入章节元数据 + 最终封装编码（MP3 320k / WAV / MP4 + 可选夜店大波形 -7.5 LUFS） =====
    fs.writeFileSync(tempMetaPath, buildFfmetadataChapters(plan, safeBase), 'utf8');
    onProgress({ percent: 76, stage: `正在封装最终 ${finalExt.toUpperCase()} 成品…` });

    const customTargetI = Number.isFinite(Number(plan.options.customLufs)) ? clamp(Number(plan.options.customLufs), -16, -6).toFixed(1) : '-8.5';
    const masterAf = plan.options.loudnessMode === 'club'
      ? 'loudnorm=I=-7.5:TP=-1.0:LRA=6:linear=false,alimiter=limit=0.89:attack=2:release=60'
      : (plan.options.loudnessMode === 'custom'
        ? `loudnorm=I=${customTargetI}:TP=-1.0:LRA=6:linear=false,alimiter=limit=0.89:attack=2:release=60`
        : 'alimiter=limit=0.90:attack=3:release=80');

    const encArgs = [
      '-v', 'error', '-y', '-nostdin',
      '-f', 'f32le', '-ar', String(RENDER_SR), '-ac', String(CHANNELS), '-i', tempPcmPath,
      '-i', tempMetaPath
    ];

    if (finalExt === 'mp3') {
      encArgs.push('-map', '0:a', '-map_metadata', '1', '-af', masterAf, '-c:a', 'libmp3lame', '-b:a', '320k', '-id3v2_version', '3', finalMediaPath);
    } else if (finalExt === 'wav') {
      encArgs.push('-map', '0:a', '-map_metadata', '1', '-af', masterAf, '-c:a', 'pcm_s16le', finalMediaPath);
    } else {
      // MP4 视频串烧：优先使用指定背景视频或第一首自带视频流循环作为大屏背景，无视频则生成高级律动黑金背景
      const srcVideo = (backgroundVideoPath && fs.existsSync(backgroundVideoPath))
        ? backgroundVideoPath
        : (plan.songs.find(s => s.hasVideo) ? plan.songs.find(s => s.hasVideo).path : '');
      const durSec = Math.max(1, totalWrittenFrames / RENDER_SR);
      if (srcVideo) {
        encArgs.push('-stream_loop', '-1', '-i', srcVideo);
        encArgs.push(
          '-map', '2:v:0', '-map', '0:a:0', '-map_metadata', '1',
          '-t', durSec.toFixed(3),
          '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:black,fps=30,format=yuv420p',
          '-af', masterAf,
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22',
          '-c:a', 'aac', '-b:a', '320k', '-movflags', '+faststart',
          finalMediaPath
        );
      } else {
        encArgs.push('-f', 'lavfi', '-i', `color=c=#0b0f1a:s=1280x720:r=30:d=${durSec.toFixed(3)}`);
        encArgs.push(
          '-map', '2:v:0', '-map', '0:a:0', '-map_metadata', '1',
          '-af', masterAf,
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
          '-c:a', 'aac', '-b:a', '320k', '-movflags', '+faststart',
          finalMediaPath
        );
      }
    }

    await new Promise((resolve, reject) => {
      const child = spawn(ffmpegBin, encArgs, { windowsHide: true });
      if (typeof trackChild === 'function') { try { trackChild(child); } catch {} }
      const errChunks = [];
      const onAbort = () => { try { child.kill('SIGKILL'); } catch {} };
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      child.stderr.on('data', c => { if (errChunks.length < 100) errChunks.push(c); });
      child.on('error', err => {
        if (signal) signal.removeEventListener('abort', onAbort);
        reject(err);
      });
      child.on('close', code => {
        if (signal) signal.removeEventListener('abort', onAbort);
        if (signal && signal.aborted) return reject(new Error('已取消导出'));
        if (code !== 0) return reject(new Error(`封装编码失败 (code ${code}): ${Buffer.concat(errChunks).toString('utf8').slice(-400)}`));
        resolve();
      });
    });

    // ===== 第 3 阶段：输出完整交付包（歌单清单 + 合并同步歌词 .lrc/.srt + 写入音术缓存 + 工程快照） =====
    onProgress({ percent: 92, stage: '正在生成歌单时间轴、同步歌词与工程快照…' });

    const tracklistPath = path.join(bundleDir, `${safeBase}_歌单时间轴.txt`);
    fs.writeFileSync(tracklistPath, buildTracklistText(plan, safeBase), 'utf8');

    const projectSnapshotPath = path.join(bundleDir, `${safeBase}.fanyu-medley.json`);
    fs.writeFileSync(projectSnapshotPath, JSON.stringify({
      version: 1,
      medleyName: safeBase,
      createdAt: new Date().toISOString(),
      plan
    }, null, 2), 'utf8');

    let lrcPath = '';
    let srtPath = '';
    let mergedLyricsInfo = { matchedSongs: 0, totalLines: 0, cachedToCidong: false };

    if (exportLyrics && typeof findCachedLyricsForFile === 'function') {
      const merged = buildMergedMedleyLyrics(plan, findCachedLyricsForFile);
      mergedLyricsInfo.matchedSongs = merged.matchedSongs;
      mergedLyricsInfo.totalLines = merged.totalLines;
      if (merged.totalLines > 0) {
        lrcPath = path.join(bundleDir, `${safeBase}.lrc`);
        srtPath = path.join(bundleDir, `${safeBase}.srt`);
        fs.writeFileSync(lrcPath, merged.lrcText, 'utf8');
        fs.writeFileSync(srtPath, merged.srtText, 'utf8');

        // 同步写入音术本地 .live-lyrics 缓存（先经 karaoke.validate 严检再落盘，绝不毒化 Serato/rekordbox！）
        if (liveLyricsTargetDir && fs.existsSync(finalMediaPath)) {
          try {
            const karaokeMod = require('./public/karaoke.js');
            let validatedLines = merged.lines;
            try {
              karaokeMod.validate(validatedLines);
            } catch {
              // 兜底剥离不合规逐字后再校验一次，若仍不通过则跳过写入 .live-lyrics 绝不毒化缓存
              validatedLines = merged.lines.map(l => ({ start: l.start, end: l.end, text: l.text }));
              karaokeMod.validate(validatedLines);
            }
            fs.mkdirSync(liveLyricsTargetDir, { recursive: true });
            const fileHash = await new Promise((resolveHash, rejectHash) => {
              const h = crypto.createHash('sha256');
              const rs = fs.createReadStream(finalMediaPath);
              rs.on('data', chunk => h.update(chunk));
              rs.on('error', rejectHash);
              rs.on('end', () => resolveHash(h.digest('hex')));
            });
            const cachePayload = {
              source: { file: finalMediaPath, title: safeBase, sha256: fileHash },
              complete: true,
              medleyMerged: true,
              updatedAt: Date.now(),
              lines: validatedLines
            };
            fs.writeFileSync(path.join(liveLyricsTargetDir, `content-${fileHash}.json`), JSON.stringify(cachePayload), 'utf8');
            mergedLyricsInfo.cachedToCidong = true;
          } catch {}
        }
      }
    }

    exportSucceeded = true;
    onProgress({ percent: 100, stage: '导出完成！' });

    const stat = fs.statSync(finalMediaPath);
    return {
      bundleDir,
      mediaPath: finalMediaPath,
      mediaSizeBytes: stat.size,
      durationSec: Number((totalWrittenFrames / RENDER_SR).toFixed(2)),
      tracklistPath,
      projectSnapshotPath,
      lrcPath,
      srtPath,
      mergedLyrics: mergedLyricsInfo
    };
  } finally {
    // 3.2.9 M2-P0-4：先销毁并等 outStream 释放文件句柄再删除（防止 Windows EBUSY 留下 1.7GB 垃圾文件），中断时顺带清理半截成品
    if (!outStreamClosed) {
      await new Promise(resolve => {
        const t = setTimeout(resolve, 1500);
        outStream.once('close', () => { clearTimeout(t); resolve(); });
        try { outStream.destroy(); } catch { clearTimeout(t); resolve(); }
      });
    }
    const safeUnlinkRetry = (p) => {
      if (!p) return;
      for (let attempt = 0; attempt < 4; attempt++) {
        try { if (fs.existsSync(p)) fs.unlinkSync(p); return; } catch {}
        try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120 * (attempt + 1)); } catch {}
      }
    };
    safeUnlinkRetry(tempPcmPath);
    safeUnlinkRetry(tempMetaPath);
    if (!exportSucceeded) safeUnlinkRetry(finalMediaPath);
  }
}

// 单曲指定时间点极速试听（用于波形点击 / 试听进歌点 / 试听出歌点，<120ms 返回 WAV）
async function renderPointPreview(ffmpegBin, filePath, { startSec = 0, durationSec = 8.0, tempoRatio = 1.0, pitchSemitones = 0, gainDb = 0 } = {}) {
  if (!filePath || !fs.existsSync(filePath)) throw new Error('找不到音频文件');
  const pcm = await decodeSpanFloat32(ffmpegBin, filePath, {
    startSec: Math.max(0, Number(startSec) || 0),
    durationSec: clamp(Number(durationSec) || 8.0, 2.0, 18.0),
    tempoRatio: Number(tempoRatio) || 1.0,
    pitchSemitones: Number(pitchSemitones) || 0,
    gainDb: Number(gainDb) || 0
  });
  const limiter = new LookaheadLimiter(RENDER_SR, -0.5, 0.08);
  limiter.processInPlace(pcm);
  return {
    wavBuffer: encodeWav16Buffer(pcm),
    durationSec: Number((pcm.length / 2 / RENDER_SR).toFixed(2))
  };
}

// 时间轴任意位置实时预览播放（自动无缝跨越任意接缝并用真实 DSP 混音渲染，支持点哪播哪 / 空格播停 / ±5秒跳转）
async function renderTimelineWindow(ffmpegBin, plan, timelineSec = 0, { durationSec = 24.0, addRiserFx = false } = {}) {
  const songs = Array.isArray(plan && plan.songs) ? plan.songs : [];
  const transitions = Array.isArray(plan && plan.transitions) ? plan.transitions : [];
  if (!songs.length) throw new Error('歌单为空');

  const totalDur = Number(plan.totalDuration) || 0;
  const winStart = clamp(Number(timelineSec) || 0, 0, Math.max(0, totalDur - 0.5));
  const winDur = clamp(Number(durationSec) || 24.0, 3.0, 45.0);
  const winEnd = Math.min(totalDur, winStart + winDur);
  const totalFrames = Math.max(1, Math.round((winEnd - winStart) * RENDER_SR));
  const outBuf = new Float32Array(totalFrames * CHANNELS);

  // 检查窗口内是否覆盖某个接缝（或紧贴接缝）
  const coveredTransitions = transitions.filter(tr =>
    tr && tr.mixDurationSec > 0.05 && tr.timelineEnd > winStart && tr.timelineStart < winEnd
  );

  // 先用真实 DSP 渲染窗口内覆盖到的接缝混音框（含 2ms 底鼓锁相 + 原速渐变速 Tempo Ramp），并记录每首入歌的相位偏移
  const songPhaseShiftSec = new Map();
  const renderedSeams = [];
  for (const tr of coveredTransitions) {
    const left = songs[tr.index];
    const right = songs[tr.index + 1];
    if (!left || !right) continue;
    const mixSec = tr.mixDurationSec;
    const useRamp = !!(tr.tempoRamp && tr.tempoRamp.enabled);
    const leftSrcDur = useRamp ? (tr.leftMixSrcSec || mixSec * left.tempoRatio) : (mixSec * left.tempoRatio);
    const rightMixSrcDur = useRamp ? (tr.rightMixSrcSec || mixSec * right.tempoRatio) : (mixSec * right.tempoRatio);
    const padPlaySec = shouldPhaseLockTransition(plan, tr) ? (60 / clamp(right.playBpm || 128, 65, 195)) * 0.6 : 0;
    const padSrcSec = padPlaySec * right.tempoRatio;
    const rightDecodeStart = Math.max(0, right.trimStart - padSrcSec);
    const actualPrePadPlaySec = (right.trimStart - rightDecodeStart) / right.tempoRatio;
    const rightSrcDur = actualPrePadPlaySec * right.tempoRatio + rightMixSrcDur + padSrcSec;

    const [leftPcm, rawRightPcm] = await Promise.all([
      decodeSpanFloat32(ffmpegBin, left.path, {
        startSec: Math.max(left.trimStart, left.trimEnd - leftSrcDur),
        durationSec: Math.max(0.2, leftSrcDur + 0.05),
        tempoRatio: left.tempoRatio,
        pitchSemitones: left.pitchSemitones,
        gainDb: left.totalGainDb
      }),
      decodeSpanFloat32(ffmpegBin, right.path, {
        startSec: rightDecodeStart,
        durationSec: Math.max(0.2, rightSrcDur + 0.05),
        tempoRatio: right.tempoRatio,
        pitchSemitones: right.pitchSemitones,
        gainDb: right.totalGainDb
      })
    ]);

    let rightPcm = rawRightPcm;
    let nominalRightFrame = Math.round(actualPrePadPlaySec * RENDER_SR);
    if (padPlaySec > 0 && actualPrePadPlaySec < padPlaySec * 0.9) {
      const missingPre = Math.round((padPlaySec - actualPrePadPlaySec) * RENDER_SR);
      rightPcm = prependZeroFrames(rightPcm, missingPre);
      nominalRightFrame += missingPre;
    }

    const leftMixFrames = Math.min(Math.round((leftSrcDur / left.tempoRatio) * RENDER_SR), Math.floor(leftPcm.length / 2));
    const rightMixFrames = Math.min(Math.round((rightMixSrcDur / right.tempoRatio) * RENDER_SR), Math.max(0, Math.floor(rightPcm.length / 2) - nominalRightFrame));
    const outMixFrames = useRamp ? Math.max(1, Math.round(mixSec * RENDER_SR)) : Math.min(leftMixFrames, rightMixFrames);

    let shiftFrames = 0;
    if (shouldPhaseLockTransition(plan, tr) && leftMixFrames >= RENDER_SR && rightMixFrames >= RENDER_SR) {
      const lock = computeKickPhaseShiftFrames(leftPcm, 0, rightPcm, nominalRightFrame, leftMixFrames, left.playBpm, RENDER_SR, right.playBpm, rightMixFrames, !!(tr && tr.manualBeatNudge));
      shiftFrames = lock.shiftFrames;
    }
    songPhaseShiftSec.set(tr.index + 1, shiftFrames / RENDER_SR);

    const rightStart = clamp(nominalRightFrame + shiftFrames, 0, Math.max(0, Math.floor(rightPcm.length / 2) - rightMixFrames));
    const leftOverlap = useRamp
      ? resampleWithTempoRamp(leftPcm, 0, left.playBpm, tr.tempoRamp.startBpm, tr.tempoRamp.endBpm, outMixFrames, RENDER_SR)
      : leftPcm.subarray(0, outMixFrames * 2);
    const rightOverlap = useRamp
      ? resampleWithTempoRamp(rightPcm, rightStart, right.playBpm, tr.tempoRamp.startBpm, tr.tempoRamp.endBpm, outMixFrames, RENDER_SR)
      : rightPcm.subarray(rightStart * 2, (rightStart + outMixFrames) * 2);
    const mixed = renderSeamOverlap(
      leftOverlap,
      rightOverlap,
      tr,
      { bpm: useRamp ? (tr.tempoRamp.startBpm + tr.tempoRamp.endBpm) * 0.5 : left.playBpm, addRiserFx }
    );
    renderedSeams.push({ tr, mixed });
  }

  // 为窗口覆盖到的单曲非混音段填入音频（与锁相移位 + 原速渐变速无缝衔接）
  for (let i = 0; i < songs.length; i++) {
    const s = songs[i];
    if (s.timelineEnd <= winStart || s.timelineStart >= winEnd) continue;
    const prevTr = i > 0 ? transitions[i - 1] : null;
    const nextTr = i < transitions.length ? transitions[i] : null;
    const soloStart = prevTr ? prevTr.timelineEnd : s.timelineStart;
    const soloEnd = nextTr ? nextTr.timelineStart : s.timelineEnd;
    const segS = Math.max(winStart, soloStart);
    const segE = Math.min(winEnd, soloEnd);
    if (segE - segS > 0.02) {
      const playBarSec = s.barSec / s.tempoRatio;
      const loopInSec = (s.effectiveLoopIntroBars || 0) * playBarSec;
      const shiftPlaySec = songPhaseShiftSec.get(i) || 0;
      const inRamp = prevTr && prevTr.tempoRamp && prevTr.tempoRamp.enabled;
      const srcBaseAtSoloStart = inRamp
        ? (s.trimStart + (prevTr.rightMixSrcSec || 0))
        : (s.trimStart + Math.max(0, soloStart - s.timelineStart - loopInSec) * s.tempoRatio);
      const srcStart = Math.max(0, srcBaseAtSoloStart + ((segS - soloStart) + shiftPlaySec) * s.tempoRatio);
      const srcDur = (segE - segS) * s.tempoRatio;
      const pcm = await decodeSpanFloat32(ffmpegBin, s.path, {
        startSec: srcStart,
        durationSec: Math.max(0.1, srcDur + 0.05),
        tempoRatio: s.tempoRatio,
        pitchSemitones: s.pitchSemitones,
        gainDb: s.totalGainDb
      });
      if (s.volumePoints && s.volumePoints.length) applyVolumeEnvelope(pcm, srcStart, s.tempoRatio, s.volumePoints);
      const destOffset = Math.round((segS - winStart) * RENDER_SR);
      const copyFrames = Math.min(Math.round((segE - segS) * RENDER_SR), Math.floor(pcm.length / 2), totalFrames - destOffset);
      for (let f = 0; f < copyFrames; f++) {
        outBuf[(destOffset + f) * 2] += pcm[f * 2];
        outBuf[(destOffset + f) * 2 + 1] += pcm[f * 2 + 1];
      }
    }
  }

  for (const { tr, mixed } of renderedSeams) {
    const mixedFrames = Math.floor(mixed.length / 2);
    const trStartFrame = Math.round((tr.timelineStart - winStart) * RENDER_SR);
    for (let f = 0; f < mixedFrames; f++) {
      const dst = trStartFrame + f;
      if (dst < 0 || dst >= totalFrames) continue;
      outBuf[dst * 2] = mixed[f * 2];
      outBuf[dst * 2 + 1] = mixed[f * 2 + 1];
    }
  }

  const limiter = new LookaheadLimiter(RENDER_SR, -0.5, 0.08);
  limiter.processInPlace(outBuf);
  return {
    wavBuffer: encodeWav16Buffer(outBuf),
    timelineStart: Number(winStart.toFixed(3)),
    durationSec: Number((totalFrames / RENDER_SR).toFixed(2))
  };
}

module.exports = {
  renderAuditionSeam,
  renderPointPreview,
  renderTimelineWindow,
  renderFullMedley,
  buildMergedMedleyLyrics,
  buildTracklistText,
  buildDecodeAudioFilter,
  buildMidRampFilterComplex,
  computeKickPhaseShiftFrames,
  RENDER_SR
};
