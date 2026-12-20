'use strict';
/**
 * 串烧双轨波形：用 ffmpeg 解码成 8k 单声道 PCM，按桶取峰值，返回 0–100 的波形数组。
 * 结果按文件大小 + mtime 缓存在内存里，重复请求不再解码。
 */
const fs = require('node:fs');
const { spawn } = require('node:child_process');

const SAMPLE_RATE = 8000;
const cache = new Map();

function decodePcm(ffmpeg, file, seconds = 180) {
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-v', 'error', '-nostdin', '-i', file, '-t', String(seconds),
      '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1'];
    const child = spawn(ffmpeg, args, { windowsHide: true });
    const chunks = [];
    let bytes = 0;
    let err = '';
    child.stdout.on('data', d => { chunks.push(d); bytes += d.length; });
    child.stderr.on('data', d => { err += String(d); if (err.length > 2000) err = err.slice(-1000); });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0 || !bytes) return reject(new Error(err.trim().split('\n').slice(-2).join(' | ') || ('ffmpeg 退出码 ' + code)));
      resolve(Buffer.concat(chunks));
    });
  });
}

function peaksFromPcm(buf, buckets = 120) {
  const samples = Math.floor(buf.length / 2);
  const n = Math.max(1, Math.min(buckets, samples));
  const out = new Array(n).fill(0);
  const per = samples / n;
  for (let b = 0; b < n; b++) {
    const s = Math.floor(b * per), e = Math.min(samples, Math.floor((b + 1) * per));
    let peak = 0;
    for (let i = s; i < e; i++) {
      const v = Math.abs(buf.readInt16LE(i * 2));
      if (v > peak) peak = v;
    }
    out[b] = Math.min(100, Math.round(peak / 32767 * 100));
  }
  // 轻量归一化：最高峰拉到 100，避免小音量歌看不到波形
  const max = Math.max(1, ...out);
  return out.map(v => Math.min(100, Math.round(v / max * 100)));
}

async function waveformOf(ffmpeg, file, { buckets = 120, seconds = 180 } = {}) {
  if (!ffmpeg) throw new Error('找不到 ffmpeg');
  if (!fs.existsSync(file)) throw new Error('音频文件不存在');
  const st = fs.statSync(file);
  const key = `${file}:${st.size}:${Math.round(st.mtimeMs)}:${buckets}:${seconds}`;
  if (cache.has(key)) return { ...cache.get(key), cached: true };
  const pcm = await decodePcm(ffmpeg, file, seconds);
  const samples = Math.floor(pcm.length / 2);
  const durationMs = Math.round(samples / SAMPLE_RATE * 1000);
  const peaks = peaksFromPcm(pcm, buckets);
  const result = { peaks, durationMs, buckets: peaks.length, decodedSeconds: Math.min(seconds, Math.round(durationMs / 1000)) };
  if (cache.size > 300) cache.clear();
  cache.set(key, result);
  return { ...result, cached: false };
}

module.exports = { waveformOf, peaksFromPcm, SAMPLE_RATE };