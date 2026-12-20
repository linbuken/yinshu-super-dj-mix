'use strict';
/**
 * 本地音频分析：BPM / 调性 / Camelot / 能量。
 * 不依赖原生库；用 ffmpeg 解码 90 秒单声道 PCM，再在 Node 里做能量自相关与色度分析。
 * 结果只用于串烧排序与显示，不参与版权或音质判断。
 */
const { spawn } = require('node:child_process');

const SAMPLE_RATE = 22050;

function decodePcm(ffmpeg, file, seconds = 90) {
  return new Promise((resolve, reject) => {
    const args = ['-v', 'error', '-i', file, '-t', String(seconds), '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1'];
    const child = spawn(ffmpeg, args, { windowsHide: true });
    const chunks = [];
    let err = '';
    child.stdout.on('data', d => chunks.push(d));
    child.stderr.on('data', d => { err += String(d); if (err.length > 3000) err = err.slice(-1500); });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) return reject(new Error('音频解码失败：' + (err.trim() || ('ffmpeg ' + code))));
      const buf = Buffer.concat(chunks);
      const n = Math.floor(buf.length / 2);
      const pcm = new Float32Array(n);
      for (let i = 0; i < n; i++) pcm[i] = buf.readInt16LE(i * 2) / 32768;
      resolve(pcm);
    });
  });
}

function frameEnergy(pcm, frame = 1024, hop = 512) {
  const out = [];
  for (let i = 0; i + frame <= pcm.length; i += hop) {
    let sum = 0;
    for (let j = 0; j < frame; j++) sum += pcm[i + j] * pcm[i + j];
    out.push(Math.sqrt(sum / frame));
  }
  return out;
}

function estimateBpm(pcm) {
  const hop = 512;
  const fps = SAMPLE_RATE / hop;
  const energy = frameEnergy(pcm, 1024, hop);
  if (energy.length < fps * 4) return { bpm: 0, confidence: 0 };
  let mean = energy.reduce((a, b) => a + b, 0) / energy.length;
  const onset = energy.map((e, i) => Math.max(0, e - (i ? energy[i - 1] : e)) * (e > mean * 0.35 ? 1 : 0));
  const minLag = Math.max(2, Math.round(fps * 60 / 200));
  const maxLag = Math.min(onset.length - 2, Math.round(fps * 60 / 60));
  let best = { lag: 0, score: 0 };
  const scores = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0, a = 0, b = 0;
    for (let i = 0; i + lag < onset.length; i++) {
      s += onset[i] * onset[i + lag];
      a += onset[i] * onset[i];
      b += onset[i + lag] * onset[i + lag];
    }
    const norm = s / Math.sqrt(a * b + 1e-9);
    scores.push(norm);
    if (norm > best.score) best = { lag, score: norm };
  }
  if (!best.lag) return { bpm: 0, confidence: 0 };
  let bpm = 60 * fps / best.lag;
  while (bpm < 70) bpm *= 2;
  while (bpm > 190) bpm /= 2;
  return { bpm: Math.round(bpm * 10) / 10, confidence: Math.max(0, Math.min(1, best.score)) };
}

/* 迭代 radix-2 FFT（原地） */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const ur = re[i + j], ui = im[i + j];
        const vr = re[i + j + len / 2] * cr - im[i + j + len / 2] * ci;
        const vi = re[i + j + len / 2] * ci + im[i + j + len / 2] * cr;
        re[i + j] = ur + vr; im[i + j] = ui + vi;
        re[i + j + len / 2] = ur - vr; im[i + j + len / 2] = ui - vi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const CAMELOT_MAJOR = { C: '8B', G: '9B', D: '10B', A: '11B', E: '12B', B: '1B', 'F#': '2B', 'C#': '3B', 'G#': '4B', 'D#': '5B', 'A#': '6B', F: '7B' };
const CAMELOT_MINOR = { A: '8A', E: '9A', B: '10A', 'F#': '11A', 'C#': '12A', 'G#': '1A', 'D#': '2A', 'A#': '3A', F: '4A', C: '5A', G: '6A', D: '7A' };

function corr(a, b) {
  let ma = 0, mb = 0;
  for (let i = 0; i < 12; i++) { ma += a[i]; mb += b[i]; }
  ma /= 12; mb /= 12;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < 12; i++) {
    const x = a[i] - ma, y = b[i] - mb;
    num += x * y; da += x * x; db += y * y;
  }
  return num / Math.sqrt(da * db + 1e-9);
}

function estimateKey(pcm) {
  const N = 4096;
  const chroma = new Float64Array(12);
  const window = new Float64Array(N);
  for (let i = 0; i < N; i++) window[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
  let frames = 0;
  for (let start = 0; start + N <= pcm.length && frames < 400; start += N) {
    let rms = 0;
    for (let i = 0; i < N; i++) rms += pcm[start + i] * pcm[start + i];
    if (Math.sqrt(rms / N) < 0.006) continue;
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = pcm[start + i] * window[i];
    fft(re, im);
    for (let k = 1; k < N / 2; k++) {
      const freq = k * SAMPLE_RATE / N;
      if (freq < 55 || freq > 2000) continue;
      const mag = Math.hypot(re[k], im[k]);
      const midi = 69 + 12 * Math.log2(freq / 440);
      const pc = ((Math.round(midi) % 12) + 12) % 12;
      chroma[pc] += mag;
    }
    frames++;
  }
  if (!frames) return { key: '', camelot: '', confidence: 0 };
  const total = chroma.reduce((a, b) => a + b, 0) || 1;
  const norm = Array.from(chroma, x => x / total);
  let best = { root: 0, minor: false, score: -2 };
  for (let root = 0; root < 12; root++) {
    for (const minor of [false, true]) {
      const profile = minor ? MINOR : MAJOR;
      const rotated = Array.from({ length: 12 }, (_, i) => profile[(i - root + 12) % 12]);
      const score = corr(norm, rotated);
      if (score > best.score) best = { root, minor, score };
    }
  }
  const key = NAMES[best.root] + (best.minor ? 'm' : '');
  return {
    key,
    camelot: (best.minor ? CAMELOT_MINOR : CAMELOT_MAJOR)[NAMES[best.root]] || '',
    confidence: Math.max(0, Math.min(1, best.score))
  };
}

function energyScore(pcm) {
  if (!pcm.length) return 0;
  let sum = 0;
  for (let i = 0; i < pcm.length; i += 4) sum += pcm[i] * pcm[i];
  const rms = Math.sqrt(sum / Math.ceil(pcm.length / 4));
  return Math.max(0, Math.min(100, Math.round(rms * 320)));
}

async function analyze(ffmpeg, file, opts = {}) {
  const seconds = Math.max(10, Math.min(180, Number(opts.seconds) || 90));
  const pcm = await decodePcm(ffmpeg, file, seconds);
  const bpm = estimateBpm(pcm);
  const key = estimateKey(pcm);
  return {
    bpm: bpm.bpm, bpmConfidence: Math.round(bpm.confidence * 100) / 100,
    key: key.key, camelot: key.camelot, keyConfidence: Math.round(key.confidence * 100) / 100,
    energy: energyScore(pcm), analyzedSeconds: Math.min(seconds, pcm.length / SAMPLE_RATE)
  };
}

module.exports = { analyze, estimateBpm, estimateKey, energyScore, SAMPLE_RATE };