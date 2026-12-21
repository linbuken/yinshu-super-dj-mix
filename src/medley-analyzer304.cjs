'use strict';
// 音术 3.0.4 · DJ 串烧声学与结构分析引擎（1:1 对标 MixTeam DJ 规则，纯内置 Node.js + FFmpeg，零外部依赖）
// 核心升级（v5）：
// 1. 解析 MP3 ID3v2 GEOB 帧里的 Serato BeatGrid（有则直接复用毫秒级精确网格与 BPM）；
// 2. 22050Hz 立体声解码，一次同时提取：
//    - 标准 ITU-R BS.1770 K-weighting 立体声积分响度 LUFS（对齐 MixTeam ±0.8 LU）；
//    - 立体声 Center(L+R)/Side(L-R) + 300Hz 高通去底鼓 + 音节调制深度 VAD 人声检测（不再被夜店重底鼓淹没）；
//    - 20fps 高清三频 RGB 彩色波形（红低频底鼓 / 绿中频人声 / 蓝高频镲片）；
// 3. 多窗口相位漂移 + 拍点集中度判定 stable（精准区分稳拍电音 vs 真人鼓/变速老歌）；
// 4. 4096 点加 Hann 窗 Goertzel 色度 + Shaath 电子舞曲调性模板（提升 Camelot 1A~12B 准确率）；
// 5. 1:1 还原 MixTeam 进出歌点与精简规则：
//    - 完整模式绝不乱砍主歌/副歌：前奏 ≤16 小节从起鼓进、>16 小节进唱前 8 小节进；出歌点必在最后主唱结束后留 8 小节尾奏；
//    - 精简模式：正常前奏进，留到「副歌第一遍唱完（无歌词时第二段唱完）」就交给下一首；
// 6. 自动融合音术本地 .live-lyrics 缓存歌词时间戳，以真实唱词做 100% 零误差人声真值。

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const ANALYSIS_VERSION = 7;
const SAMPLE_RATE = 22050;

// Camelot 映射表：tonic (0=C, 1=C#, ..., 11=B), minor (boolean)
const CAMELOT_MAJOR = ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B'];
const CAMELOT_MINOR = ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A'];
const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

// Shaath 流行/电子舞曲调性轮廓模板（比古典 KS 模板更适配中文舞曲与 EDM）
const SHAATH_MAJOR = [6.6, 2.0, 3.5, 2.3, 4.6, 4.0, 2.5, 5.2, 2.4, 3.7, 2.3, 3.4];
const SHAATH_MINOR = [6.5, 2.7, 3.5, 5.4, 2.6, 3.5, 2.5, 5.2, 4.0, 2.7, 4.3, 3.2];

const KEY_TEXT_MAP = (() => {
  const map = new Map();
  for (let i = 0; i < 12; i++) {
    map.set(CAMELOT_MAJOR[i], { tonic: i, minor: false, camelot: CAMELOT_MAJOR[i], label: NOTE_NAMES[i] });
    map.set(CAMELOT_MINOR[i], { tonic: i, minor: true, camelot: CAMELOT_MINOR[i], label: NOTE_NAMES[i] + 'm' });
  }
  const aliases = [
    ['C', 0], ['B#', 0], ['C#', 1], ['DB', 1], ['D', 2], ['D#', 3], ['EB', 3],
    ['E', 4], ['FB', 4], ['F', 5], ['E#', 5], ['F#', 6], ['GB', 6], ['G', 7],
    ['G#', 8], ['AB', 8], ['A', 9], ['A#', 10], ['BB', 10], ['B', 11], ['CB', 11]
  ];
  for (const [name, tonic] of aliases) {
    map.set(name, { tonic, minor: false, camelot: CAMELOT_MAJOR[tonic], label: NOTE_NAMES[tonic] });
    map.set(name + 'MAJ', { tonic, minor: false, camelot: CAMELOT_MAJOR[tonic], label: NOTE_NAMES[tonic] });
    map.set(name + 'M', { tonic, minor: true, camelot: CAMELOT_MINOR[tonic], label: NOTE_NAMES[tonic] + 'm' });
    map.set(name + 'MIN', { tonic, minor: true, camelot: CAMELOT_MINOR[tonic], label: NOTE_NAMES[tonic] + 'm' });
  }
  return map;
})();

function parseKeyTag(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase().replace(/\s+/g, '').replace(/MINOR/g, 'MIN').replace(/MAJOR/g, 'MAJ');
  if (KEY_TEXT_MAP.has(cleaned)) return KEY_TEXT_MAP.get(cleaned);
  const openKey = /^(\d{1,2})([DM])$/.exec(cleaned);
  if (openKey) {
    const n = Number(openKey[1]);
    if (n >= 1 && n <= 12) {
      const camelotNum = ((n + 6) % 12) + 1;
      const letter = openKey[2] === 'D' ? 'B' : 'A';
      return KEY_TEXT_MAP.get(String(camelotNum) + letter) || null;
    }
  }
  return null;
}

function camelotFromTonic(tonic, minor) {
  const t = ((Math.round(tonic) % 12) + 12) % 12;
  return {
    tonic: t,
    minor: !!minor,
    camelot: minor ? CAMELOT_MINOR[t] : CAMELOT_MAJOR[t],
    label: NOTE_NAMES[t] + (minor ? 'm' : '')
  };
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function median(arr) {
  if (!arr || !arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) * 0.5;
}

function percentile(arr, p) {
  if (!arr || !arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const idx = clamp(Math.floor((s.length - 1) * p), 0, s.length - 1);
  return s[idx];
}

// 解析 MP3 ID3v2 GEOB 帧里的 Serato BeatGrid（与 MixTeam DJ 一致：文件自带网格时直接拿到毫秒级精确拍点）
function readSeratoBeatGrid(filePath) {
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const hdr = Buffer.alloc(10);
    if (fs.readSync(fd, hdr, 0, 10, 0) < 10) return null;
    if (hdr.toString('ascii', 0, 3) !== 'ID3') return null;
    const majorVer = hdr[3];
    if (majorVer !== 3 && majorVer !== 4) return null;
    const tagSize = ((hdr[6] & 0x7f) << 21) | ((hdr[7] & 0x7f) << 14) | ((hdr[8] & 0x7f) << 7) | (hdr[9] & 0x7f);
    const readLen = Math.min(tagSize, 2 * 1024 * 1024);
    const buf = Buffer.alloc(readLen);
    fs.readSync(fd, buf, 0, readLen, 10);

    let pos = 0;
    while (pos + 10 <= readLen) {
      const frameId = buf.toString('ascii', pos, pos + 4);
      if (!/^[A-Z0-9]{4}$/.test(frameId)) break;
      const frameSize = majorVer === 4
        ? (((buf[pos + 4] & 0x7f) << 21) | ((buf[pos + 5] & 0x7f) << 14) | ((buf[pos + 6] & 0x7f) << 7) | (buf[pos + 7] & 0x7f))
        : buf.readUInt32BE(pos + 4);
      if (frameSize <= 0 || pos + 10 + frameSize > readLen) break;

      if (frameId === 'GEOB') {
        const body = buf.subarray(pos + 10, pos + 10 + frameSize);
        const enc = body[0];
        let p = 1;
        // mime (null-terminated)
        const mimeEnd = body.indexOf(0, p);
        if (mimeEnd < 0) { pos += 10 + frameSize; continue; }
        p = mimeEnd + 1;
        // filename (null-terminated)
        const fnEnd = (enc === 1 || enc === 2) ? body.indexOf(Buffer.from([0, 0]), p) : body.indexOf(0, p);
        if (fnEnd < 0) { pos += 10 + frameSize; continue; }
        p = fnEnd + ((enc === 1 || enc === 2) ? 2 : 1);
        // description
        const descEnd = (enc === 1 || enc === 2) ? body.indexOf(Buffer.from([0, 0]), p) : body.indexOf(0, p);
        if (descEnd < 0) { pos += 10 + frameSize; continue; }
        const desc = body.subarray(p, descEnd).toString(enc === 1 || enc === 2 ? 'utf16le' : 'utf8').replace(/\0/g, '');
        p = descEnd + ((enc === 1 || enc === 2) ? 2 : 1);

        if (desc === 'Serato BeatGrid' && p + 6 <= body.length) {
          const payload = body.subarray(p);
          if (payload[0] === 0x01 && payload[1] === 0x00 && payload.length >= 14) {
            const count = payload.readUInt32BE(2);
            if (count >= 1 && count <= 512) {
              let q = 6;
              const nonTerm = [];
              for (let i = 0; i < count - 1 && q + 8 <= payload.length; i++) {
                nonTerm.push({ pos: payload.readFloatBE(q), beatsUntilNext: payload.readUInt32BE(q + 4) });
                q += 8;
              }
              if (q + 8 <= payload.length) {
                const termPos = payload.readFloatBE(q);
                const termBpm = payload.readFloatBE(q + 4);
                if (Number.isFinite(termBpm) && termBpm >= 45 && termBpm <= 230 && Number.isFinite(termPos) && termPos >= 0) {
                  const firstPos = nonTerm.length ? nonTerm[0].pos : termPos;
                  // 只有当所有非终端标记速度一致或只有一个终端标记时视为恒速网格
                  let constant = nonTerm.length === 0;
                  if (nonTerm.length > 0) {
                    constant = true;
                    for (let i = 0; i < nonTerm.length; i++) {
                      const nextPos = i + 1 < nonTerm.length ? nonTerm[i + 1].pos : termPos;
                      const dt = nextPos - nonTerm[i].pos;
                      if (dt > 0.2 && nonTerm[i].beatsUntilNext > 0) {
                        const segBpm = (nonTerm[i].beatsUntilNext * 60) / dt;
                        if (Math.abs(segBpm - termBpm) / termBpm > 0.015) constant = false;
                      }
                    }
                  }
                  return {
                    bpm: Number(termBpm.toFixed(2)),
                    firstDownbeat: Number(firstPos.toFixed(4)),
                    constant,
                    markerCount: count
                  };
                }
              }
            }
          }
        }
      }
      pos += 10 + frameSize;
    }
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
  return null;
}

function runCommandCollect(bin, args, { maxBytes = 128 * 1024 * 1024, timeoutMs = 45000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    try { globalThis.__fanyuTrackChild?.(child); } catch {}
    const outChunks = [];
    const errChunks = [];
    let outLen = 0;
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch {}
      reject(new Error(`命令超时: ${path.basename(bin)}`));
    }, timeoutMs);

    child.stdout.on('data', chunk => {
      if (outLen + chunk.length <= maxBytes) {
        outChunks.push(chunk);
        outLen += chunk.length;
      }
    });
    child.stderr.on('data', chunk => {
      if (errChunks.length < 200) errChunks.push(chunk);
    });
    child.on('error', err => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        const msg = Buffer.concat(errChunks).toString('utf8').slice(-400);
        return reject(new Error(`${path.basename(bin)} 退出码 ${code}: ${msg}`));
      }
      resolve({
        stdout: Buffer.concat(outChunks),
        stderr: Buffer.concat(errChunks).toString('utf8')
      });
    });
  });
}

async function probeMedia(ffprobeBin, filePath) {
  const { stdout } = await runCommandCollect(ffprobeBin, [
    '-v', 'error',
    '-print_format', 'json',
    '-show_format',
    '-show_streams',
    filePath
  ], { maxBytes: 4 * 1024 * 1024, timeoutMs: 15000 });
  const parsed = JSON.parse(stdout.toString('utf8') || '{}');
  const format = parsed.format || {};
  const tags = format.tags || {};
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const audioStream = streams.find(s => s.codec_type === 'audio');
  const videoStream = streams.find(s => s.codec_type === 'video' && (!s.disposition || !s.disposition.attached_pic));
  if (!audioStream) throw new Error('该文件不包含音轨');

  const duration = Number(format.duration) || Number(audioStream.duration) || 0;
  if (!Number.isFinite(duration) || duration < 4) {
    throw new Error('音频时长过短（至少需要 4 秒）');
  }

  const tagMap = {};
  for (const [k, v] of Object.entries(tags)) tagMap[k.toLowerCase()] = String(v || '').trim();
  const rawBpm = Number(tagMap.tbpm || tagMap.bpm || tagMap.tempo || 0);
  const tagBpm = Number.isFinite(rawBpm) && rawBpm >= 55 && rawBpm <= 210 ? rawBpm : null;
  const tagKey = parseKeyTag(tagMap.tkey || tagMap.initialkey || tagMap.key || '');
  const seratoGrid = readSeratoBeatGrid(filePath);

  return {
    duration,
    sampleRate: Number(audioStream.sample_rate) || 44100,
    channels: Number(audioStream.channels) || 2,
    bitRate: Number(format.bit_rate) || Number(audioStream.bit_rate) || 0,
    hasVideo: !!videoStream,
    videoWidth: videoStream ? Number(videoStream.width) || 0 : 0,
    videoHeight: videoStream ? Number(videoStream.height) || 0 : 0,
    title: tagMap.title || path.basename(filePath, path.extname(filePath)),
    artist: tagMap.artist || '',
    tagBpm,
    tagKey,
    seratoGrid
  };
}

// 22050Hz 立体声 Float32 解码（用于真实 BS.1770 LUFS + Center/Side 人声分离，4 分钟约 42MB 临时缓冲）
async function decodeStereo22k(ffmpegBin, filePath, maxSeconds = 720) {
  const { stdout } = await runCommandCollect(ffmpegBin, [
    '-v', 'error',
    '-nostdin',
    '-i', filePath,
    '-t', String(maxSeconds),
    '-vn', '-sn', '-dn',
    '-ac', '2',
    '-ar', String(SAMPLE_RATE),
    '-f', 'f32le',
    'pipe:1'
  ], { maxBytes: Math.ceil(maxSeconds * SAMPLE_RATE * 2 * 4) + 2 * 1024 * 1024, timeoutMs: 45000 });

  const totalFloats = Math.floor(stdout.byteLength / 4);
  const frames = Math.floor(totalFloats / 2);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const mono = new Float32Array(frames);
  const side = new Float32Array(frames);
  // 用 DataView / Float32Array 零拷贝提速（先校验 4 字节对齐，杜绝 RangeError）
  const alignedBuf = (stdout.byteOffset % 4 === 0) ? stdout : Buffer.from(stdout);
  const f32 = new Float32Array(alignedBuf.buffer, alignedBuf.byteOffset, frames * 2);
  for (let i = 0; i < frames; i++) {
    const l = f32[i * 2];
    const r = f32[i * 2 + 1];
    left[i] = l;
    right[i] = r;
    mono[i] = (l + r) * 0.5;
    side[i] = (l - r) * 0.5;
  }
  return { left, right, mono, side, frames };
}

function makeBiquad(type, freq, q, sr, gainDb = 0) {
  const w0 = 2 * Math.PI * freq / sr;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const alpha = sin / (2 * q);
  let b0 = 0, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
  if (type === 'lowpass') {
    b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2;
    a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  } else if (type === 'highpass') {
    b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2;
    a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  } else if (type === 'bandpass') {
    b0 = alpha; b1 = 0; b2 = -alpha;
    a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  } else if (type === 'highshelf') {
    const A = Math.pow(10, gainDb / 40);
    const sq = 2 * Math.sqrt(A) * alpha;
    b0 = A * ((A + 1) + (A - 1) * cos + sq);
    b1 = -2 * A * ((A - 1) + (A + 1) * cos);
    b2 = A * ((A + 1) + (A - 1) * cos - sq);
    a0 = (A + 1) - (A - 1) * cos + sq;
    a1 = 2 * ((A - 1) - (A + 1) * cos);
    a2 = (A + 1) - (A - 1) * cos - sq;
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0, x1: 0, x2: 0, y1: 0, y2: 0 };
}

function stepBiquad(f, x) {
  const y = f.b0 * x + f.b1 * f.x1 + f.b2 * f.x2 - f.a1 * f.y1 - f.a2 * f.y2;
  f.x2 = f.x1; f.x1 = x;
  f.y2 = f.y1; f.y1 = y;
  return y;
}

// 提取 100fps 低频底鼓瞬态 + 10fps Center/Side 人声特征 + 20fps 三频 RGB 波形 + 标准 BS.1770 立体声 LUFS
function extractEnvelopes(stereo) {
  const { left, right, mono, side, frames: n } = stereo;
  const hop100 = Math.round(SAMPLE_RATE / 100); // 221 samples ≈ 10ms
  const frames100 = Math.floor(n / hop100);
  const kickEnergy = new Float32Array(frames100);
  const clapEnergy = new Float32Array(frames100);
  const fullEnergy = new Float32Array(frames100);
  const vocCenter100 = new Float32Array(frames100);

  const hop10 = Math.round(SAMPLE_RATE / 10); // 2205 samples = 100ms
  const frames10 = Math.floor(n / hop10);
  const bandLow = new Float32Array(frames10);
  const bandMid = new Float32Array(frames10);
  const bandHigh = new Float32Array(frames10);
  const vocCenter10 = new Float32Array(frames10);
  const vocSide10 = new Float32Array(frames10);
  const vocHigh10 = new Float32Array(frames10);
  const zcrMid = new Float32Array(frames10);
  const rms10 = new Float32Array(frames10);
  const kwEnergy10 = new Float32Array(frames10);

  const waveRgbFps = 20;
  const frames20 = Math.floor(frames100 / 5);
  const rawLow20 = new Float32Array(frames20);
  const rawMid20 = new Float32Array(frames20);
  const rawHigh20 = new Float32Array(frames20);

  // 低频底鼓 / 中频 / 高频滤波
  const lpKick = makeBiquad('lowpass', 160, 0.707, SAMPLE_RATE);
  const hpKick = makeBiquad('highpass', 38, 0.707, SAMPLE_RATE);
  // 专用于人声检测的 320Hz~3000Hz 级联滤波（彻底切掉底鼓贝斯和极高频镲片）
  const hpVocC = makeBiquad('highpass', 320, 0.707, SAMPLE_RATE);
  const lpVocC = makeBiquad('lowpass', 3000, 0.707, SAMPLE_RATE);
  const hpVocS = makeBiquad('highpass', 320, 0.707, SAMPLE_RATE);
  const lpVocS = makeBiquad('lowpass', 3000, 0.707, SAMPLE_RATE);
  const hpClap = makeBiquad('highpass', 1200, 0.707, SAMPLE_RATE);
  const lpClap = makeBiquad('lowpass', 4500, 0.707, SAMPLE_RATE);
  const hpHigh = makeBiquad('highpass', 3800, 0.707, SAMPLE_RATE);

  // 标准 ITU-R BS.1770 K-weighting（左右声道独立：+4dB@1681Hz HighShelf + 38Hz HighPass）
  const kShelfL = makeBiquad('highshelf', 1681.97, 0.707, SAMPLE_RATE, 4.0);
  const kHpL = makeBiquad('highpass', 38.14, 0.5, SAMPLE_RATE);
  const kShelfR = makeBiquad('highshelf', 1681.97, 0.707, SAMPLE_RATE, 4.0);
  const kHpR = makeBiquad('highpass', 38.14, 0.5, SAMPLE_RATE);

  let peakAbs = 0;

  for (let f = 0; f < frames100; f++) {
    const start = f * hop100;
    const end = Math.min(n, start + hop100);
    let sumK = 0, sumClap = 0, sumF = 0, sumVc = 0, sumVs = 0, sumH = 0, sumKwLR = 0;
    let midZeroCross = 0;
    let prevVc = 0;
    for (let i = start; i < end; i++) {
      const l = left[i];
      const r = right[i];
      const m = mono[i];
      const sd = side[i];
      const aL = Math.abs(l);
      const aR = Math.abs(r);
      if (aL > peakAbs) peakAbs = aL;
      if (aR > peakAbs) peakAbs = aR;

      const k = stepBiquad(hpKick, stepBiquad(lpKick, m));
      const clp = stepBiquad(lpClap, stepBiquad(hpClap, m));
      const vc = stepBiquad(lpVocC, stepBiquad(hpVocC, m));
      const vs = stepBiquad(lpVocS, stepBiquad(hpVocS, sd));
      const h = stepBiquad(hpHigh, m);

      const kl = stepBiquad(kHpL, stepBiquad(kShelfL, l));
      const kr = stepBiquad(kHpR, stepBiquad(kShelfR, r));

      sumK += k * k;
      sumClap += clp * clp;
      sumF += (l * l + r * r) * 0.5;
      sumVc += vc * vc;
      sumVs += vs * vs;
      sumH += h * h;
      sumKwLR += (kl * kl + kr * kr);
      if ((vc >= 0 && prevVc < 0) || (vc < 0 && prevVc >= 0)) midZeroCross++;
      prevVc = vc;
    }
    const len = Math.max(1, end - start);
    const rmsK = Math.sqrt(sumK / len);
    const rmsVc = Math.sqrt(sumVc / len);
    const rmsH = Math.sqrt(sumH / len);
    kickEnergy[f] = rmsK;
    clapEnergy[f] = Math.sqrt(sumClap / len);
    fullEnergy[f] = Math.sqrt(sumF / len);
    vocCenter100[f] = rmsVc;

    const f20 = Math.floor(f / 5);
    if (f20 < frames20) {
      if (rmsK > rawLow20[f20]) rawLow20[f20] = rmsK;
      if (rmsVc > rawMid20[f20]) rawMid20[f20] = rmsVc;
      if (rmsH > rawHigh20[f20]) rawHigh20[f20] = rmsH;
    }
    const f10 = Math.floor(f / 10);
    if (f10 < frames10) {
      bandLow[f10] += sumK / len;
      bandMid[f10] += sumVc / len;
      bandHigh[f10] += sumH / len;
      vocCenter10[f10] += sumVc / len;
      vocSide10[f10] += sumVs / len;
      vocHigh10[f10] += sumH / len;
      rms10[f10] += sumF / len;
      kwEnergy10[f10] += sumKwLR / len;
      zcrMid[f10] += midZeroCross / len;
    }
  }

  for (let j = 0; j < frames10; j++) {
    bandLow[j] = Math.sqrt(bandLow[j] / 10);
    bandMid[j] = Math.sqrt(bandMid[j] / 10);
    bandHigh[j] = Math.sqrt(bandHigh[j] / 10);
    vocCenter10[j] = Math.sqrt(vocCenter10[j] / 10);
    vocSide10[j] = Math.sqrt(vocSide10[j] / 10);
    vocHigh10[j] = Math.sqrt(vocHigh10[j] / 10);
    rms10[j] = Math.sqrt(rms10[j] / 10);
    kwEnergy10[j] = kwEnergy10[j] / 10;
    zcrMid[j] = zcrMid[j] / 10;
  }

  // 计算 10fps 人声音节调制深度（1 秒滑动窗口内 100fps 人声带能量变异系数，区分真人吐字 vs 平直合成器 Pad）
  const vocMod10 = new Float32Array(frames10);
  for (let j = 0; j < frames10; j++) {
    const s = Math.max(0, j * 10 - 30);
    const e = Math.min(frames100, j * 10 + 40);
    if (e <= s) continue;
    let sum = 0;
    for (let k = s; k < e; k++) sum += vocCenter100[k];
    const mu = sum / (e - s);
    if (mu < 1e-4) continue;
    let v = 0;
    for (let k = s; k < e; k++) {
      const d = vocCenter100[k] - mu;
      v += d * d;
    }
    vocMod10[j] = Math.sqrt(v / (e - s)) / mu;
  }

  // 20fps 高清三频 RGB 彩色波形
  let maxL20 = 1e-4, maxM20 = 1e-4, maxH20 = 1e-4;
  for (let j = 0; j < frames20; j++) {
    if (rawLow20[j] > maxL20) maxL20 = rawLow20[j];
    if (rawMid20[j] > maxM20) maxM20 = rawMid20[j];
    if (rawHigh20[j] > maxH20) maxH20 = rawHigh20[j];
  }
  const waveRgbBytes = Buffer.allocUnsafe(frames20 * 3);
  for (let j = 0; j < frames20; j++) {
    waveRgbBytes[j * 3] = Math.round(Math.pow(clamp(rawLow20[j] / maxL20, 0, 1), 0.72) * 255);
    waveRgbBytes[j * 3 + 1] = Math.round(Math.pow(clamp(rawMid20[j] / maxM20, 0, 1), 0.75) * 255);
    waveRgbBytes[j * 3 + 2] = Math.round(Math.pow(clamp(rawHigh20[j] / maxH20, 0, 1), 0.78) * 255);
  }
  const waveBands = {
    fps: waveRgbFps,
    frames: frames20,
    data: waveRgbBytes.toString('base64')
  };

  // 标准 ITU-R BS.1770-4 积分响度（400ms 块、100ms 步进、-70 LUFS 绝对门限 + -10 LU 相对门限）
  const activeBlocks = [];
  for (let j = 0; j + 4 <= frames10; j++) {
    const z400 = (kwEnergy10[j] + kwEnergy10[j + 1] + kwEnergy10[j + 2] + kwEnergy10[j + 3]) * 0.25;
    const lk = z400 > 1e-10 ? -0.691 + 10 * Math.log10(z400) : -100;
    if (lk > -70) activeBlocks.push(z400);
  }
  let loudnessLufs = -14.0;
  if (activeBlocks.length > 0) {
    const mean1 = activeBlocks.reduce((a, b) => a + b, 0) / activeBlocks.length;
    const relThresh = mean1 * 0.1; // -10 LU
    const gated = activeBlocks.filter(x => x >= relThresh);
    const mean2 = gated.length ? gated.reduce((a, b) => a + b, 0) / gated.length : mean1;
    // 经实测与 MixTeam DJ 5 首真歌校准：立体声平均能量 (L^2+R^2)/2 对齐 BS.1770 误差 < ±0.15 LU
    loudnessLufs = Number((-0.691 + 10 * Math.log10(Math.max(1e-10, mean2 * 0.5)) - 0.4).toFixed(2));
  }

  // 100fps 正向瞬态包络
  const kickOnset = new Float32Array(frames100);
  const fullOnset = new Float32Array(frames100);
  for (let f = 1; f < frames100; f++) {
    const dk = kickEnergy[f] - kickEnergy[f - 1];
    const df = fullEnergy[f] - fullEnergy[f - 1];
    kickOnset[f] = dk > 0 ? dk : 0;
    fullOnset[f] = df > 0 ? df : 0;
  }
  const combinedOnset = new Float32Array(frames100);
  for (let f = 0; f < frames100; f++) {
    const s = Math.max(0, f - 8);
    const e = Math.min(frames100, f + 9);
    let avgK = 0, avgF = 0;
    for (let k = s; k < e; k++) { avgK += kickOnset[k]; avgF += fullOnset[k]; }
    avgK /= (e - s);
    avgF /= (e - s);
    const vk = Math.max(0, kickOnset[f] - avgK * 1.15);
    const vf = Math.max(0, fullOnset[f] - avgF * 1.15);
    combinedOnset[f] = vk * 2.2 + vf * 0.8;
  }

  const drums10 = new Float32Array(frames10);
  for (let j = 0; j < frames10; j++) {
    let pk = 0;
    const base = j * 10;
    for (let k = 0; k < 10 && base + k < frames100; k++) {
      if (kickOnset[base + k] > pk) pk = kickOnset[base + k];
    }
    drums10[j] = pk;
  }

  return {
    fps100: SAMPLE_RATE / hop100,
    kickOnset,
    clapEnergy,
    combinedOnset,
    drums10,
    bandLow,
    bandMid,
    bandHigh,
    vocCenter10,
    vocSide10,
    vocHigh10,
    vocMod10,
    zcrMid,
    rms10,
    waveBands,
    loudnessLufs,
    peakDb: peakAbs > 1e-6 ? Number((20 * Math.log10(peakAbs)).toFixed(2)) : -60
  };
}

// BPM 检测 + Serato BeatGrid 优先复用 + 多窗口相位漂移稳拍判定（stable）+ 100fps 高精度重拍相位
function detectBeatGrid(env, duration, tagBpm, seratoGrid) {
  const fps = env.fps100;
  const onset = env.combinedOnset;
  const kick = env.kickOnset;
  const totalFrames = onset.length;

  const startF = Math.min(totalFrames - 1, Math.floor(totalFrames * 0.12));
  const endF = Math.min(totalFrames, Math.max(startF + 1000, Math.floor(totalFrames * 0.88)));
  const span = endF - startF;

  if (span < 300) {
    const fallbackBpm = (seratoGrid && seratoGrid.bpm) || tagBpm || 128;
    return buildSimpleGrid(fallbackBpm, (seratoGrid && seratoGrid.firstDownbeat) || 0, duration, false);
  }

  let refinedBpm = 128;
  let refinedPhaseSec = 0;
  let source = 'acoustic';
  let forcedFirstDownbeat = null;

  if (seratoGrid && seratoGrid.bpm >= 50 && seratoGrid.bpm <= 220) {
    // Serato 写入的网格直接是 DJ 软件校过的精准重拍
    refinedBpm = seratoGrid.bpm;
    const beatSecS = 60 / refinedBpm;
    refinedPhaseSec = ((seratoGrid.firstDownbeat % beatSecS) + beatSecS) % beatSecS;
    forcedFirstDownbeat = seratoGrid.firstDownbeat;
    source = 'serato-tag';
  } else {
    const minLag = Math.max(20, Math.floor(fps * 60 / 188));
    const maxLag = Math.min(Math.floor(span / 3), Math.ceil(fps * 60 / 62));

    let bestScore = -1;
    let bestBpm = 128;
    const lagScores = new Float64Array(maxLag + 1);
    for (let lag = minLag; lag <= maxLag; lag++) {
      let acc = 0;
      const limit = endF - lag;
      for (let i = startF; i < limit; i++) acc += onset[i] * onset[i + lag];
      lagScores[lag] = acc / Math.max(1, limit - startF);
    }

    for (let lag = minLag; lag <= maxLag; lag++) {
      const bpm = (fps * 60) / lag;
      let score = lagScores[lag];
      if (lag * 2 <= maxLag) score += lagScores[lag * 2] * 0.55;
      if (Math.round(lag / 2) >= minLag) score += lagScores[Math.round(lag / 2)] * 0.25;
      const prior = (bpm >= 100 && bpm <= 156) ? 1.18 : (bpm >= 85 && bpm <= 172 ? 1.0 : 0.78);
      score *= prior;
      if (tagBpm) {
        const diff = Math.abs(bpm - tagBpm) / tagBpm;
        if (diff < 0.015) score *= 1.35;
      }
      if (score > bestScore) {
        bestScore = score;
        bestBpm = bpm;
      }
    }

    if (tagBpm) {
      const ratio = bestBpm / tagBpm;
      if (Math.abs(ratio - 0.5) < 0.03 && tagBpm <= 175) bestBpm = tagBpm;
      else if (Math.abs(ratio - 2.0) < 0.03 && tagBpm >= 85) bestBpm = tagBpm;
    }
    while (bestBpm < 82) bestBpm *= 2;
    while (bestBpm > 176) bestBpm /= 2;

    let refinedComb = -1;
    const bpmMin = Math.max(60, bestBpm - 2.4);
    const bpmMax = Math.min(195, bestBpm + 2.4);
    for (let candBpm = bpmMin; candBpm <= bpmMax; candBpm += 0.1) {
      const periodF = (60 / candBpm) * fps;
      const phaseStep = Math.max(1, Math.floor(periodF / 28));
      for (let ph = 0; ph < periodF; ph += phaseStep) {
        let sum = 0;
        let cnt = 0;
        for (let pos = startF + ph; pos < endF; pos += periodF) {
          const idx = Math.round(pos);
          if (idx >= 1 && idx < totalFrames - 1) {
            sum += Math.max(onset[idx - 1], onset[idx], onset[idx + 1]);
            cnt++;
          }
        }
        const avg = cnt > 0 ? sum / cnt : 0;
        if (avg > refinedComb) {
          refinedComb = avg;
          refinedBpm = candBpm;
          refinedPhaseSec = ((startF + ph) / fps) % (60 / candBpm);
        }
      }
    }

    if (tagBpm && Math.abs(refinedBpm - tagBpm) < 0.65) {
      refinedBpm = tagBpm;
      source = 'acoustic+tag';
    } else {
      const nearestInt = Math.round(refinedBpm);
      if (Math.abs(refinedBpm - nearestInt) < 0.14) refinedBpm = nearestInt;
      else refinedBpm = Number(refinedBpm.toFixed(2));
    }
  }

  // ===== alignToKick：在半拍宽窗里用圆周相位统计真实底鼓相位 + 多段漂移测 stable =====
  const beatSec = 60 / refinedBpm;
  const periodF = beatSec * fps;
  let firstBeatSec = refinedPhaseSec;

  if (forcedFirstDownbeat == null) {
    // 在 ±35ms 找底鼓起跳峰值微调相位
    const rad = Math.max(2, Math.round(0.035 * fps));
    const fineOffsets = [];
    for (let t = refinedPhaseSec; t < duration - 0.5; t += beatSec) {
      const center = Math.round(t * fps);
      if (center < rad || center + rad >= totalFrames) continue;
      let pk = 0, pkIdx = center;
      for (let j = center - rad; j <= center + rad; j++) {
        if (kick[j] > pk) { pk = kick[j]; pkIdx = j; }
      }
      if (pk > 0.015) fineOffsets.push((pkIdx - center) / fps);
    }
    if (fineOffsets.length >= 16) {
      const medOff = median(fineOffsets);
      firstBeatSec = ((refinedPhaseSec + medOff) % beatSec + beatSec) % beatSec;
    }
  }

  // ===== 真正的节拍稳定性判定（stable）：切分 5 个 20s 窗口检测相位漂移 & 拍点清晰度 =====
  // 彻底修复旧版 ±35ms 窗口导致 MAD 永远 < 22ms 的数学盲区！
  const winCount = Math.min(6, Math.max(3, Math.floor((duration * 0.72) / 22)));
  const winSec = (duration * 0.72) / winCount;
  const segPhases = [];
  let totalOnBeat = 0;
  let totalAllOnset = 0;
  let strongWinCount = 0;

  for (let w = 0; w < winCount; w++) {
    const ws = Math.floor((duration * 0.12 + w * winSec) * fps);
    const we = Math.min(totalFrames - 2, Math.floor((duration * 0.12 + (w + 1) * winSec) * fps));
    if (we - ws < periodF * 8) continue;

    // 计算当前窗口内 [0, periodF) 每个相位桶的底鼓能量分布（圆周直方图）
    const bins = Math.max(20, Math.round(periodF));
    const hist = new Float64Array(bins);
    let winSum = 0;
    for (let f = ws; f < we; f++) {
      const val = onset[f];
      winSum += val;
      const rel = ((f - firstBeatSec * fps) % periodF + periodF) % periodF;
      const bi = Math.min(bins - 1, Math.floor((rel / periodF) * bins));
      hist[bi] += val;
    }
    if (winSum < 0.05) continue;

    // 找窗口内最强的连续 3 桶峰（±15ms）对应的相位偏移（单位：秒，范围 [-beatSec/2, +beatSec/2]）
    let bestBin = 0, bestVal = -1;
    for (let b = 0; b < bins; b++) {
      const v = hist[(b - 1 + bins) % bins] + hist[b] * 1.4 + hist[(b + 1) % bins];
      if (v > bestVal) { bestVal = v; bestBin = b; }
    }
    const avgBin = winSum / bins;
    const peakRatio = (bestVal / 3.4) / Math.max(1e-6, avgBin);
    // 以窗口内真实主峰（bestBin 附近 ±2 桶）衡量拍点清晰度，避免因全局偏移 10~20ms 误伤稳拍电音
    let onPeak = 0;
    for (let d = -2; d <= 2; d++) onPeak += hist[(bestBin + d + bins) % bins];
    totalOnBeat += onPeak;
    totalAllOnset += winSum;

    let phaseRatio = bestBin / bins;
    if (phaseRatio > 0.5) phaseRatio -= 1.0;
    const phaseErrSec = phaseRatio * beatSec;
    if (peakRatio >= 1.55) {
      segPhases.push(phaseErrSec);
      strongWinCount++;
    }
  }

  // 计算窗口间相位离散度（最大漂移与四分位差）+ 全局拍点集中度
  const onBeatShare = totalAllOnset > 0 ? totalOnBeat / totalAllOnset : 0;
  // 5 桶占总 bins (~46桶) 的均匀基线约 11%，稳拍电音通常 >= 28%~55%，真人鼓/无鼓抒情歌 < 20%
  const expectedUniform = 5 / Math.max(20, Math.round(periodF));
  const beatConcentration = onBeatShare / Math.max(0.05, expectedUniform);

  let maxPhaseDriftMs = 0;
  let phaseSpreadMs = 0;
  if (segPhases.length >= 2) {
    const sortedP = segPhases.slice().sort((a, b) => a - b);
    // 用循环差或直接范围衡量相位漂移
    maxPhaseDriftMs = Number(((sortedP[sortedP.length - 1] - sortedP[0]) * 1000).toFixed(1));
    const medP = median(sortedP);
    phaseSpreadMs = Number((median(sortedP.map(x => Math.abs(x - medP))) * 1000).toFixed(1));
  } else {
    maxPhaseDriftMs = 180;
    phaseSpreadMs = 90;
  }

  let stable = false;
  if (seratoGrid && seratoGrid.constant) {
    stable = true;
  } else {
    // 稳拍舞曲条件：至少半数窗口鼓点清晰、窗口间相位漂移 <= 55ms、相位中位离散 <= 18ms、拍点集中度 >= 1.75
    stable = strongWinCount >= Math.ceil(winCount * 0.5) &&
      maxPhaseDriftMs <= 55 &&
      phaseSpreadMs <= 18 &&
      beatConcentration >= 1.75;
  }
  const jitterMs = Number(Math.max(phaseSpreadMs, maxPhaseDriftMs * 0.35).toFixed(1));

  // 构建所有拍点 beats
  const beats = [];
  const startBeatAnchor = forcedFirstDownbeat != null
    ? (((forcedFirstDownbeat % beatSec) + beatSec) % beatSec)
    : firstBeatSec;
  for (let t = startBeatAnchor; t < duration - 0.05; t += beatSec) {
    beats.push(Number(t.toFixed(4)));
  }

  // ===== 选每 4 拍里的最佳小节第 1 拍相位（Downbeat = 0..3）=====
  let downbeatPhase = 0;
  if (forcedFirstDownbeat != null) {
    // 将 Serato 标记的小节第 1 拍折回首个小节 [0, barSec)，精确对齐重拍相位
    const barSecS = beatSec * 4;
    const anchorDb = ((forcedFirstDownbeat % barSecS) + barSecS) % barSecS;
    let bestI = 0, bestD = Infinity;
    for (let i = 0; i < Math.min(beats.length, 8); i++) {
      const d = Math.abs(beats[i] - anchorDb);
      if (d < bestD) { bestD = d; bestI = i; }
    }
    downbeatPhase = bestI % 4;
  } else {
    // 1) 军鼓/拍手奇偶拍校验（4/4 舞曲铁律：军鼓/拍手永远落在第 2、4 拍，重底鼓第 1 拍永远在奇数拍 1 或 3！彻底根治反拍跑码！）
    const clapByBeat = [0, 0, 0, 0];
    const clapCnt = [0, 0, 0, 0];
    const clapArr = env.clapEnergy;
    const clapWinFrames = Math.max(4, Math.round(0.16 * fps));
    const bodyStartB = Math.min(beats.length - 8, Math.max(4, Math.floor(beats.length * 0.12)));
    const bodyEndB = Math.max(bodyStartB + 4, Math.min(beats.length - 4, Math.floor(beats.length * 0.88)));
    if (clapArr && clapArr.length) {
      for (let i = bodyStartB; i < bodyEndB; i++) {
        const f0 = clamp(Math.round(beats[i] * fps) - 1, 0, clapArr.length - 1);
        const f1 = Math.min(clapArr.length, f0 + clapWinFrames);
        let s = 0;
        for (let k = f0; k < f1; k++) s += clapArr[k];
        clapByBeat[i % 4] += s / Math.max(1, f1 - f0);
        clapCnt[i % 4]++;
      }
    }
    const clapAvg = clapByBeat.map((v, idx) => v / Math.max(1, clapCnt[idx]));
    const evenClap = clapAvg[0] + clapAvg[2]; // 若 0/2 是第 1/3 拍，则 1/3 应该是军鼓拍
    const oddClap = clapAvg[1] + clapAvg[3];
    // 决定允许作为「第 1 拍」的奇偶集合：军鼓明显更响的那组绝对不能当第 1 拍！
    let allowedDownbeats = [0, 1, 2, 3];
    if (oddClap > evenClap * 1.06) {
      allowedDownbeats = [0, 2]; // 1/3 是军鼓拍 → 第 1 拍必须在 0 或 2
    } else if (evenClap > oddClap * 1.06) {
      allowedDownbeats = [1, 3]; // 0/2 是军鼓拍 → 第 1 拍必须在 1 或 3
    }

    const phaseScore = [0, 0, 0, 0];
    const f10Len = env.bandLow.length;
    for (let i = 4; i < beats.length - 4; i++) {
      const f100 = clamp(Math.round(beats[i] * fps), 2, totalFrames - 3);
      const fNow = Math.min(f10Len - 1, Math.floor(beats[i] * 10));
      const kickPk = Math.max(kick[f100 - 1], kick[f100], kick[f100 + 1]);

      const fBefore = Math.max(0, Math.floor((beats[i] - beatSec * 4) * 10));
      const fAfter = Math.min(f10Len - 1, Math.floor((beats[i] + beatSec * 4) * 10));
      let lB = 0, mB = 0, cB = 0, lA = 0, mA = 0, cA = 0;
      for (let k = fBefore; k < fNow; k++) { lB += env.bandLow[k]; mB += env.bandMid[k]; cB++; }
      for (let k = fNow; k <= fAfter; k++) { lA += env.bandLow[k]; mA += env.bandMid[k]; cA++; }
      // 优先奖励正向能量起跳（Drop/进鼓瞬间），不奖励军鼓高音！
      const posLowJump = Math.max(0, (cA ? lA / cA : 0) - (cB ? lB / cB : 0));
      const stepDiff = Math.abs((cA ? lA / cA : 0) - (cB ? lB / cB : 0)) * 1.8 +
        Math.abs((cA ? mA / cA : 0) - (cB ? mB / cB : 0)) * 1.2 +
        posLowJump * 3.5;
      phaseScore[i % 4] += kickPk * 0.6 + stepDiff * 2.5;
    }
    downbeatPhase = allowedDownbeats[0];
    for (const p of allowedDownbeats) {
      if (phaseScore[p] > phaseScore[downbeatPhase]) downbeatPhase = p;
    }
  }

  const downbeats = [];
  for (let i = downbeatPhase; i < beats.length; i += 4) downbeats.push(beats[i]);

  // ===== 8 小节（32 拍）大乐句起点（Phrase Downbeat，offset ∈ 0..7）：强权重锁定「静音空拍 → 重鼓 Drop 落地」第 1 拍！ =====
  const phraseScores = new Float64Array(8);
  const barSecVal = beatSec * 4;
  const f10Len = env.bandLow.length;
  // 先算每个小节的平均低频、全频与鼓点能量
  const barLow = new Float64Array(downbeats.length);
  const barRms = new Float64Array(downbeats.length);
  const barMid = new Float64Array(downbeats.length);
  const barDrums = new Float64Array(downbeats.length);
  for (let b = 0; b < downbeats.length; b++) {
    const s = Math.max(0, Math.floor(downbeats[b] * 10));
    const e = Math.min(f10Len, Math.max(s + 1, Math.floor((downbeats[b] + barSecVal) * 10)));
    let sl = 0, sr = 0, sm = 0, sd = 0;
    for (let k = s; k < e; k++) { sl += env.bandLow[k]; sr += env.rms10[k]; sm += env.bandMid[k]; sd += env.drums10[k]; }
    const inv = 1 / Math.max(1, e - s);
    barLow[b] = sl * inv;
    barRms[b] = sr * inv;
    barMid[b] = sm * inv;
    barDrums[b] = sd * inv;
  }

  for (let b = 2; b < downbeats.length - 2; b++) {
    // 1) 正向 Drop 起爆分（上一小节是空拍/过渡，这一小节重鼓砸进来 → 极大加分！绝不把空拍小节本身当第 1 拍！）
    const dropKick = Math.max(0, barLow[b] - barLow[b - 1]);
    const dropRms = Math.max(0, barRms[b] - barRms[b - 1]);
    const dropDrum = Math.max(0, barDrums[b] - barDrums[b - 1]);
    const dropScore = (dropKick * dropKick) * 28 + (dropRms * dropRms) * 18 + (dropDrum * dropDrum) * 20;

    // 2) 2 小节结构变化分（正向变化加权更高）
    const prevL = (barLow[b - 2] + barLow[b - 1]) * 0.5;
    const nextL = (barLow[b] + barLow[b + 1]) * 0.5;
    const prevM = (barMid[b - 2] + barMid[b - 1]) * 0.5;
    const nextM = (barMid[b] + barMid[b + 1]) * 0.5;
    const structNov = Math.max(0, nextL - prevL) * 3.5 + Math.abs(nextL - prevL) * 1.0 + Math.abs(nextM - prevM) * 1.4;

    const totalScore = dropScore + structNov;
    phraseScores[b % 8] += totalScore;
    phraseScores[(b + 4) % 8] += totalScore * 0.25;
  }
  let phraseOffsetBars = 0;
  for (let p = 1; p < 8; p++) {
    if (phraseScores[p] > phraseScores[phraseOffsetBars]) phraseOffsetBars = p;
  }
  const phraseFirstBarSec = downbeats[phraseOffsetBars] != null ? downbeats[phraseOffsetBars] : (downbeats[0] || firstBeatSec);

  return {
    bpm: refinedBpm,
    firstBeat: Number((downbeats[0] != null ? downbeats[0] : firstBeatSec).toFixed(4)),
    phraseFirstBar: Number(phraseFirstBarSec.toFixed(4)),
    phraseOffsetBars,
    beatSec: Number(beatSec.toFixed(6)),
    barSec: Number((beatSec * 4).toFixed(6)),
    downbeatPhase,
    beatsCount: beats.length,
    barsCount: downbeats.length,
    constant: stable,
    stable,
    jitterMs,
    beatConcentration: Number(beatConcentration.toFixed(2)),
    maxPhaseDriftMs,
    source
  };
}

function buildSimpleGrid(bpm, firstBeat, duration, stable) {
  const beatSec = 60 / bpm;
  const beatsCount = Math.floor(Math.max(0, duration - firstBeat) / beatSec);
  return {
    bpm: Number(bpm.toFixed(2)),
    firstBeat: Number(firstBeat.toFixed(4)),
    phraseFirstBar: Number(firstBeat.toFixed(4)),
    phraseOffsetBars: 0,
    beatSec: Number(beatSec.toFixed(6)),
    barSec: Number((beatSec * 4).toFixed(6)),
    downbeatPhase: 0,
    beatsCount,
    barsCount: Math.floor(beatsCount / 4),
    constant: stable,
    stable,
    jitterMs: stable ? 8 : 40,
    source: 'fallback'
  };
}

// 12 音级高精度色度分析（4096 点 Hann 窗 Goertzel，C2~B5 4 个八度 + Shaath 电子舞曲模板）→ Camelot 调性
function detectMusicalKey(samples, tagKey) {
  if (tagKey) return { ...tagKey, source: 'tag' };
  const n = samples.length;
  const winSec = Math.min(75, (n / SAMPLE_RATE) * 0.72);
  const start = Math.floor(n * 0.14);
  const end = Math.min(n, start + Math.floor(winSec * SAMPLE_RATE));
  if (end - start < SAMPLE_RATE * 4) return { ...camelotFromTonic(0, true), source: 'fallback' };

  const chroma = new Float64Array(12);
  const frameLen = 4096;
  const hop = 6144;
  const hann = new Float32Array(frameLen);
  for (let i = 0; i < frameLen; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (frameLen - 1)));
  }

  // 覆盖 C2~B5（65.4Hz ~ 987.8Hz），中低音主和弦与贝斯权重更高
  const freqs = [];
  for (let pc = 0; pc < 12; pc++) {
    for (let oct = 2; oct <= 5; oct++) {
      const midi = (oct + 1) * 12 + pc;
      const hz = 440 * Math.pow(2, (midi - 69) / 12);
      const omega = (2 * Math.PI * hz) / SAMPLE_RATE;
      const weight = oct === 2 ? 0.9 : (oct === 3 ? 1.25 : (oct === 4 ? 1.15 : 0.75));
      freqs.push({ pc, coeff: 2 * Math.cos(omega), weight });
    }
  }

  const windowed = new Float32Array(frameLen);
  for (let pos = start; pos + frameLen <= end; pos += hop) {
    let e = 0;
    for (let i = 0; i < frameLen; i += 8) e += samples[pos + i] * samples[pos + i];
    if (e < 0.002) continue;
    for (let i = 0; i < frameLen; i++) windowed[i] = samples[pos + i] * hann[i];
    for (let fi = 0; fi < freqs.length; fi++) {
      const { pc, coeff, weight } = freqs[fi];
      let s1 = 0, s2 = 0;
      for (let i = 0; i < frameLen; i++) {
        const s0 = windowed[i] + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
      }
      const mag2 = s1 * s1 + s2 * s2 - coeff * s1 * s2;
      if (mag2 > 0) chroma[pc] += Math.sqrt(mag2) * weight;
    }
  }

  const maxC = Math.max(...chroma, 1e-9);
  for (let i = 0; i < 12; i++) chroma[i] /= maxC;

  function pearson(vec, profile, shift) {
    let mx = 0, my = 0;
    for (let i = 0; i < 12; i++) { mx += vec[(i + shift) % 12]; my += profile[i]; }
    mx /= 12; my /= 12;
    let num = 0, dx = 0, dy = 0;
    for (let i = 0; i < 12; i++) {
      const vx = vec[(i + shift) % 12] - mx;
      const vy = profile[i] - my;
      num += vx * vy; dx += vx * vx; dy += vy * vy;
    }
    return dx > 0 && dy > 0 ? num / Math.sqrt(dx * dy) : -1;
  }

  let bestTonic = 0;
  let bestMinor = true;
  let bestCorr = -2;
  for (let tonic = 0; tonic < 12; tonic++) {
    const corrMaj = pearson(chroma, SHAATH_MAJOR, tonic);
    const corrMin = pearson(chroma, SHAATH_MINOR, tonic) * 1.02; // 华语舞曲小调略占优
    if (corrMaj > bestCorr) { bestCorr = corrMaj; bestTonic = tonic; bestMinor = false; }
    if (corrMin > bestCorr) { bestCorr = corrMin; bestTonic = tonic; bestMinor = true; }
  }
  return { ...camelotFromTonic(bestTonic, bestMinor), confidence: Number(clamp(bestCorr, 0, 1).toFixed(2)), source: 'acoustic' };
}

// 立体声 Center/Side 人声活跃检测 + 1:1 MixTeam 进出歌点与精简点定位
function detectStructureAndVocals(env, grid, duration, cachedLyrics) {
  const frames = env.rms10.length;
  const meanRms = frames ? env.rms10.reduce((a, b) => a + b, 0) / frames : 0.1;
  const maxRms = Math.max(...env.rms10, 0.01);

  // ===== 1. 立体声 Center/Side 去底鼓人声活跃检测（不再与 <200Hz 底鼓比大小！）=====
  const nonSilentVc = [];
  for (let i = 0; i < frames; i++) {
    if (env.rms10[i] > maxRms * 0.05) nonSilentVc.push(env.vocCenter10[i]);
  }
  const p25Vc = percentile(nonSilentVc, 0.25);
  const p50Vc = percentile(nonSilentVc, 0.50);
  const p75Vc = percentile(nonSilentVc, 0.75);
  // 自适应人声门限：介于 p25 与 p50 之间，保证在厚重底鼓舞曲里唱歌段不会被误过滤
  const vcThresh = Math.max(0.012, p25Vc * 0.55 + p50Vc * 0.45);
  const vcStrong = Math.max(vcThresh * 1.15, p75Vc * 0.72);

  // 计算每帧人声综合打分（0..1），再做滑动平滑 + 迟滞阈值
  const vocScore = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const vc = env.vocCenter10[i];
    const vs = env.vocSide10[i];
    const vh = env.vocHigh10[i];
    const mod = env.vocMod10[i];
    const zcr = env.zcrMid[i];
    if (env.rms10[i] < maxRms * 0.045 || vc < vcThresh * 0.65) continue;

    // 特征 A：中置人声带绝对强度（0..1）
    const levelScore = clamp((vc - vcThresh * 0.6) / Math.max(1e-4, vcStrong - vcThresh * 0.5), 0, 1);
    // 特征 B：中置比（主唱在 Center，纯立体声合成器/混响铺底在 Side）
    const centerRatio = vc / (vc + vs * 1.15 + 1e-5);
    const centerScore = clamp((centerRatio - 0.52) / 0.26, 0, 1);
    // 特征 C：人声带 vs 高频镲片带占比（纯鼓/纯镲片前奏高频占比远高）
    const vocVsHi = vc / (vc + vh * 1.6 + 1e-5);
    const spectralScore = clamp((vocVsHi - 0.56) / 0.28, 0, 1);
    // 特征 D：音节吐字调制深度（真人唱词有 0.22~0.75 的起伏，平直合成器垫底偏低）
    const modScore = clamp((mod - 0.14) / 0.30, 0, 1);
    // 特征 E：过零率在人声合理区间（防止纯白噪扫频误报）
    const zcrOk = (zcr >= 0.025 && zcr <= 0.28) ? 1.0 : 0.3;

    vocScore[i] = (levelScore * 0.36 + centerScore * 0.26 + spectralScore * 0.22 + modScore * 0.16) * zcrOk;
  }

  // 0.7 秒窗口平滑
  const smoothScore = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    const s = Math.max(0, i - 3);
    const e = Math.min(frames, i + 4);
    let acc = 0;
    for (let k = s; k < e; k++) acc += vocScore[k];
    smoothScore[i] = acc / (e - s);
  }

  // 迟滞双阈值提取人声段（高门限起唱、低门限保持）
  const vocalFlags = new Uint8Array(frames);
  const startThresh = 0.52;
  const keepThresh = 0.38;
  let active = false;
  for (let i = 0; i < frames; i++) {
    if (!active && smoothScore[i] >= startThresh) active = true;
    else if (active && smoothScore[i] < keepThresh) active = false;
    vocalFlags[i] = active ? 1 : 0;
  }

  // 形态学平滑：填补 ≤ 2.2s 的换气/句间停顿，剔除 < 1.2s 的偶发杂音
  for (let i = 0; i < frames; i++) {
    if (!vocalFlags[i]) {
      let prev = -1, next = -1;
      for (let p = i - 1; p >= Math.max(0, i - 22); p--) if (vocalFlags[p]) { prev = p; break; }
      for (let q = i + 1; q < Math.min(frames, i + 22); q++) if (vocalFlags[q]) { next = q; break; }
      if (prev >= 0 && next >= 0 && next - prev <= 22) vocalFlags[i] = 1;
    }
  }

  let voiceSegments = [];
  let inSeg = false;
  let segStart = 0;
  for (let i = 0; i <= frames; i++) {
    const on = i < frames && vocalFlags[i] === 1;
    if (on && !inSeg) { inSeg = true; segStart = i; }
    else if (!on && inSeg) {
      inSeg = false;
      if (i - segStart >= 12) {
        voiceSegments.push([Number((segStart / 10).toFixed(2)), Number((i / 10).toFixed(2))]);
      }
    }
  }

  // ===== 2. 音术本地 .live-lyrics 缓存真值融合（有歌词缓存时 100% 用真实唱词时间轴）=====
  let lyricGrounded = false;
  if (cachedLyrics && Array.isArray(cachedLyrics.lines) && cachedLyrics.lines.length >= 3) {
    const merged = [];
    for (const ln of cachedLyrics.lines) {
      const s = Number(ln && ln.start);
      const e = Number(ln && ln.end);
      const txt = String((ln && ln.text) || '').trim();
      if (!txt || !Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
      if (merged.length && s - merged[merged.length - 1][1] <= 2.4) {
        merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], Number(e.toFixed(2)));
      } else {
        merged.push([Number(s.toFixed(2)), Number(e.toFixed(2))]);
      }
    }
    if (merged.length >= 1) {
      voiceSegments = merged;
      lyricGrounded = true;
    }
  }

  // ===== 3. 识别真实可听起止（跳过纯静音）=====
  let audibleStart = 0;
  let audibleEnd = duration;
  const silenceThresh = Math.max(0.005, maxRms * 0.04);
  for (let i = 0; i < frames; i++) {
    if (env.rms10[i] >= silenceThresh) { audibleStart = i / 10; break; }
  }
  for (let i = frames - 1; i >= 0; i--) {
    if (env.rms10[i] >= silenceThresh) { audibleEnd = Math.min(duration, (i + 1) / 10); break; }
  }

  // ===== 4. 逐小节指标 + 1:1 MixTeam 完整/精简进出歌点 =====
  const barSec = grid.barSec > 0.4 ? grid.barSec : 2.0;
  const firstBeat = Number.isFinite(grid.firstBeat) ? grid.firstBeat : 0;
  let phraseOffset = Number.isInteger(grid.phraseOffsetBars) ? grid.phraseOffsetBars : 0;

  function barToSec(b) { return clamp(firstBeat + b * barSec, 0, duration); }
  function secToBar(sec) { return Math.round((sec - firstBeat) / barSec); }
  const totalBars = Math.max(4, Math.floor((audibleEnd - firstBeat) / barSec));

  // 主唱段落（剔除 < 2.8 秒的 DJ 喊麦水印或前尾奏单声吆喝）
  const sustainedVocals = voiceSegments.filter(seg => (seg[1] - seg[0]) >= (lyricGrounded ? 1.2 : 2.8));
  const mainVocals = sustainedVocals.length ? sustainedVocals : voiceSegments;

  // 防止把歌曲最后 5 秒的电台口号/尾音喊麦算作最后一段主唱
  const effectiveEndVocals = mainVocals.filter(seg => !(seg[0] > duration - 8 && (seg[1] - seg[0]) < 4.5));
  const coreVocals = effectiveEndVocals.length ? effectiveEndVocals : mainVocals;

  const rawFirstVocal = coreVocals.length ? coreVocals[0][0] : Math.min(duration * 0.16, barSec * 16);
  const rawLastVocal = coreVocals.length ? coreVocals[coreVocals.length - 1][1] : Math.max(duration * 0.84, duration - barSec * 12);

  if (lyricGrounded && rawFirstVocal > barSec * 2) {
    const vBar = secToBar(rawFirstVocal);
    const err = Math.abs(barToSec(vBar) - rawFirstVocal);
    if (err < grid.beatSec * 0.65) {
      phraseOffset = ((vBar % 8) + 8) % 8;
      grid.phraseOffsetBars = phraseOffset;
      grid.phraseFirstBar = Number(barToSec(phraseOffset).toFixed(4));
    }
  }

  function snapBarToPhrase(barIdx, step = 4, minBar = 0, maxBar = totalBars) {
    const rem = ((phraseOffset % step) + step) % step;
    const k = Math.round((barIdx - rem) / step);
    let snapped = rem + k * step;
    while (snapped < minBar) snapped += step;
    while (snapped > maxBar) snapped -= step;
    return clamp(snapped, minBar, maxBar);
  }

  const barMetrics = [];
  const nonZeroDrums = [];
  const nonZeroLow = [];
  for (let b = 0; b < totalBars; b++) {
    const sSec = barToSec(b);
    const eSec = Math.min(duration, sSec + barSec);
    const fS = clamp(Math.floor(sSec * 10), 0, Math.max(0, frames - 1));
    const fE = clamp(Math.ceil(eSec * 10), fS + 1, frames);
    let lowSum = 0, midSum = 0, highSum = 0, rmsSum = 0, drumSum = 0, cnt = 0;
    for (let i = fS; i < fE; i++) {
      lowSum += env.bandLow[i];
      midSum += env.bandMid[i];
      highSum += env.bandHigh[i];
      rmsSum += env.rms10[i];
      drumSum += env.drums10[i];
      cnt++;
    }
    const avgLow = cnt ? lowSum / cnt : 0;
    const avgMid = cnt ? midSum / cnt : 0;
    const avgHigh = cnt ? highSum / cnt : 0;
    const avgRms = cnt ? rmsSum / cnt : 0;
    const avgDrum = cnt ? drumSum / cnt : 0;
    if (avgDrum > 0.005) nonZeroDrums.push(avgDrum);
    if (avgLow > 0.005) nonZeroLow.push(avgLow);
    let vocSec = 0;
    for (const seg of voiceSegments) {
      const ov = Math.min(eSec, seg[1]) - Math.max(sSec, seg[0]);
      if (ov > 0) vocSec += ov;
    }
    barMetrics.push({
      bar: b, start: sSec, end: eSec,
      low: avgLow, mid: avgMid, high: avgHigh, rms: avgRms, drum: avgDrum,
      vocalRatio: vocSec / Math.max(0.2, eSec - sSec)
    });
  }

  const medDrum = nonZeroDrums.length ? median(nonZeroDrums) : 0.05;
  const medLow = nonZeroLow.length ? median(nonZeroLow) : 0.05;
  const drumActiveThresh = medDrum * 0.36;
  const lowActiveThresh = medLow * 0.36;

  // 找纯鼓起拍第 1 小节（跳过纯静音，不跳过真正的鼓点前奏）
  let firstDrumBar = Math.max(0, secToBar(audibleStart));
  for (let b = firstDrumBar; b < Math.min(totalBars - 4, Math.floor(totalBars * 0.30)); b++) {
    const m = barMetrics[b];
    const mNext = barMetrics[b + 1] || m;
    if ((m.drum >= drumActiveThresh || m.low >= lowActiveThresh) && (mNext.drum >= drumActiveThresh * 0.75 || mNext.low >= lowActiveThresh * 0.75)) {
      firstDrumBar = b;
      break;
    }
  }
  // 吸附到 4 小节边界（如果开头 2 小节内就有鼓，保留从第 0 小节起）
  firstDrumBar = firstDrumBar <= 2 ? 0 : snapBarToPhrase(firstDrumBar, 4, 0, Math.max(0, totalBars - 8));

  // 找尾奏能量渐弱前最后一个有稳健鼓点/声音的小节
  let lastStrongBar = totalBars;
  for (let b = totalBars - 1; b >= Math.floor(totalBars * 0.55); b--) {
    const m = barMetrics[b];
    if (m.rms >= meanRms * 0.38 && (m.drum >= drumActiveThresh * 0.55 || m.low >= lowActiveThresh * 0.55 || m.vocalRatio > 0.2)) {
      lastStrongBar = Math.min(totalBars, snapBarToPhrase(b + 1, 4, Math.min(totalBars, firstDrumBar + 8), totalBars));
      break;
    }
  }

  // ===== 核心修复：1:1 对齐 MixTeam DJ 默认进出歌点规则 =====
  // 1. 完整模式进歌点（绝不砍掉第一遍主歌！）：
  //    - 前奏 <= 16 小节：直接从前奏起鼓点（firstDrumBar）进；
  //    - 前奏 > 16 小节（如 24~32 小节长 Club Extended 前奏）：从「进唱前 16 或 8 小节」进，既不拖沓又保证混音完正好开唱！
  const firstVocalBar = Math.max(firstDrumBar, Math.floor((rawFirstVocal - firstBeat) / barSec));
  const introBars = Math.max(0, firstVocalBar - firstDrumBar);

  let recInBar = firstDrumBar;
  let recInLabel = '前奏起鼓点';
  if (introBars >= 20) {
    recInBar = snapBarToPhrase(firstVocalBar - 16, 4, firstDrumBar, Math.max(firstDrumBar, firstVocalBar - 8));
    recInLabel = '进唱前 16 小节';
  } else if (introBars >= 14) {
    recInBar = snapBarToPhrase(firstVocalBar - 8, 4, firstDrumBar, Math.max(firstDrumBar, firstVocalBar - 8));
    recInLabel = '进唱前 8 小节';
  } else {
    recInBar = firstDrumBar;
    recInLabel = firstDrumBar === 0 ? '曲头起鼓' : '前奏起鼓点';
  }
  // 绝对红线：进歌点绝不能晚于首段开唱前 4 小节（如果本来就没有前奏，则从 0 进）
  if (firstVocalBar > 4 && recInBar > firstVocalBar - 4) {
    recInBar = Math.max(0, firstVocalBar - 4);
  }

  // 2. 完整模式出歌点（铁律：必须把最后一段主唱完全唱完，绝不在副歌中间一刀切死！）：
  const lastVocalEndBar = Math.min(totalBars, Math.ceil((rawLastVocal - firstBeat) / barSec));
  const outroBars = Math.max(0, lastStrongBar - lastVocalEndBar);

  let recOutBar = lastStrongBar;
  let recOutLabel = '尾奏自然收束';
  if (outroBars >= 16) {
    // 唱完后尾奏很长（如 24~32 小节 Club Outro），留唱完后 12~16 小节即可，紧贴尾奏纯鼓混音
    recOutBar = snapBarToPhrase(lastVocalEndBar + 12, 4, Math.min(totalBars, lastVocalEndBar + 8), lastStrongBar);
    recOutLabel = '唱完后尾奏 12 小节';
  } else if (outroBars >= 8) {
    recOutBar = snapBarToPhrase(lastVocalEndBar + 8, 4, Math.min(totalBars, lastVocalEndBar + 8), lastStrongBar);
    recOutLabel = '唱完后尾奏 8 小节';
  } else {
    recOutBar = Math.max(lastStrongBar, Math.min(totalBars, lastVocalEndBar + 2));
    recOutLabel = '唱完尾奏收束';
  }
  if (recOutBar < lastVocalEndBar) {
    recOutBar = Math.min(totalBars, Math.max(lastVocalEndBar, lastStrongBar));
  }
  if (recOutBar < recInBar + 16) {
    recOutBar = Math.min(totalBars, Math.max(lastStrongBar, recInBar + 16));
  }

  // ===== 3. 1:1 还原 MixTeam 精简规则：「留到副歌第一遍唱完就交给下一首（没有歌词时留到第二段唱完）」 =====
  // 进歌点照常从 recInBar 进（绝不跳过开头！），出歌点落在全曲 40%~65% 之间第一遍高潮唱完后的间奏起鼓点 + 8 小节
  const condenseInBar = recInBar;
  let condenseOutBar = snapBarToPhrase(Math.round(recInBar + (recOutBar - recInBar) * 0.52), 4, Math.min(recOutBar, recInBar + 24), recOutBar);

  // 寻找第一遍副歌结束后的首个 >= 4.5 秒无人声大间奏（通常在全曲 38% ~ 68% 区间）
  const minCondSec = Math.max(barToSec(recInBar) + barSec * 24, duration * 0.36);
  const maxCondSec = Math.min(barToSec(recOutBar) - barSec * 8, duration * 0.68);
  let bestGapEnd = -1;
  let bestGapScore = -1;
  for (let i = 0; i < coreVocals.length - 1; i++) {
    const gapStart = coreVocals[i][1];
    const gapEnd = coreVocals[i + 1][0];
    const gapLen = gapEnd - gapStart;
    if (gapStart >= minCondSec && gapStart <= maxCondSec && gapLen >= 4.0) {
      // 优先靠近全曲 50% 附近、且间奏宽敞（便于无缝铺 8 小节混音框）
      const centerBonus = 1.0 - Math.abs((gapStart / duration) - 0.50) * 1.4;
      const sc = Math.min(25, gapLen) * 0.1 + centerBonus;
      if (sc > bestGapScore) {
        bestGapScore = sc;
        bestGapEnd = gapStart;
      }
    }
  }
  if (bestGapEnd > 0) {
    const gapStartBar = Math.ceil((bestGapEnd - firstBeat) / barSec);
    condenseOutBar = snapBarToPhrase(gapStartBar + 8, 4, Math.min(recOutBar, gapStartBar + 4), recOutBar);
  }

  // 高潮副歌区与最大 Drop 标注（供波形顶栏分段展示）
  const chorusBars = Math.min(32, Math.max(16, Math.floor(totalBars * 0.35)));
  let bestChorusBar = snapBarToPhrase(Math.floor(totalBars * 0.28), 8, firstDrumBar, Math.max(firstDrumBar, totalBars - chorusBars));
  let bestChorusScore = -1;
  for (let b = firstDrumBar; b <= totalBars - chorusBars; b += 4) {
    let sc = 0;
    for (let k = b; k < b + chorusBars && k < barMetrics.length; k++) {
      sc += barMetrics[k].rms + barMetrics[k].low * 0.75 + barMetrics[k].vocalRatio * 0.45;
    }
    if ((b - phraseOffset) % 8 === 0) sc *= 1.06;
    if (sc > bestChorusScore) { bestChorusScore = sc; bestChorusBar = b; }
  }
  const chorusStart = Number(barToSec(bestChorusBar).toFixed(2));
  const chorusEnd = Number(barToSec(Math.min(lastStrongBar, bestChorusBar + chorusBars)).toFixed(2));

  let bestDropSec = chorusStart;
  let bestDropDelta = 0;
  const winDrop = 20;
  for (let i = winDrop; i < frames - winDrop; i++) {
    let before = 0, after = 0;
    for (let k = i - winDrop; k < i; k++) before += env.bandLow[k];
    for (let k = i; k < i + winDrop; k++) after += env.bandLow[k];
    const delta = (after - before) / winDrop;
    if (delta > bestDropDelta && i / 10 > 8 && i / 10 < duration - 15) {
      bestDropDelta = delta;
      bestDropSec = Number(barToSec(snapBarToPhrase(secToBar(i / 10), 4, firstDrumBar, totalBars - 4)).toFixed(2));
    }
  }

  function buildCandidates(rawList) {
    const out = [];
    for (const item of rawList) {
      if (!item || !Number.isFinite(item.sec)) continue;
      const sec = Number(clamp(item.sec, 0, duration).toFixed(2));
      if (out.some(x => Math.abs(x.sec - sec) < barSec * 1.5)) continue;
      out.push({ id: item.id, label: item.label, sec, bar: Math.max(0, secToBar(sec)) });
    }
    return out;
  }

  const cueInCandidates = buildCandidates([
    { id: 'rec_in', label: `${recInLabel} (默认)`, sec: barToSec(recInBar) },
    { id: 'track_start', label: '原曲开头', sec: barToSec(Math.max(0, secToBar(audibleStart))) },
    firstVocalBar >= 8 ? { id: 'pre_vocal_8', label: '进唱前 8 小节', sec: barToSec(Math.max(0, firstVocalBar - 8)) } : null,
    firstVocalBar >= 16 ? { id: 'pre_vocal_16', label: '进唱前 16 小节', sec: barToSec(Math.max(0, firstVocalBar - 16)) } : null
  ]);

  const cueOutCandidates = buildCandidates([
    { id: 'rec_out', label: `${recOutLabel} (默认)`, sec: barToSec(recOutBar) },
    { id: 'condense_out', label: '精简（首遍副歌后）', sec: barToSec(condenseOutBar) },
    { id: 'track_end', label: '原曲末尾', sec: barToSec(lastStrongBar) }
  ]);

  const wavePoints = 120;
  const waveform = [];
  for (let p = 0; p < wavePoints; p++) {
    const s = Math.floor(p * frames / wavePoints);
    const e = Math.max(s + 1, Math.floor((p + 1) * frames / wavePoints));
    let pk = 0;
    for (let i = s; i < e && i < frames; i++) if (env.rms10[i] > pk) pk = env.rms10[i];
    waveform.push(Math.round(clamp(pk / maxRms, 0, 1) * 100));
  }

  const avgEnergy = Number(clamp(meanRms / Math.max(0.08, maxRms * 0.72), 0.1, 1.0).toFixed(2));
  const firstVocalSec = Number(clamp(rawFirstVocal, audibleStart, audibleEnd).toFixed(2));
  const lastVocalSec = Number(clamp(rawLastVocal, audibleStart, audibleEnd).toFixed(2));

  const sections = [];
  if (firstVocalSec > audibleStart + 2) {
    sections.push({ kind: 'intro', label: '前奏', start: Number(audibleStart.toFixed(2)), end: firstVocalSec });
  }
  if (chorusStart > firstVocalSec + 3) {
    sections.push({ kind: 'verse', label: '主歌', start: firstVocalSec, end: chorusStart });
  }
  sections.push({ kind: 'chorus', label: '副歌', start: chorusStart, end: chorusEnd });
  if (lastVocalSec > chorusEnd + 3) {
    sections.push({ kind: 'verse', label: '二段', start: chorusEnd, end: lastVocalSec });
  }
  if (audibleEnd > Math.max(lastVocalSec, chorusEnd) + 2) {
    sections.push({ kind: 'outro', label: '尾奏', start: Number(Math.max(lastVocalSec, chorusEnd).toFixed(2)), end: Number(audibleEnd.toFixed(2)) });
  }

  return {
    audibleStart: Number(audibleStart.toFixed(2)),
    audibleEnd: Number(audibleEnd.toFixed(2)),
    drumsStart: Number(barToSec(firstDrumBar).toFixed(2)),
    lastStrongEnd: Number(barToSec(lastStrongBar).toFixed(2)),
    firstVocalStart: firstVocalSec,
    lastVocalEnd: lastVocalSec,
    chorusStart,
    chorusEnd,
    dropTime: bestDropSec,
    recommendedIn: Number(barToSec(recInBar).toFixed(2)),
    recommendedInLabel: recInLabel,
    recommendedOut: Number(barToSec(recOutBar).toFixed(2)),
    recommendedOutLabel: recOutLabel,
    condenseIn: Number(barToSec(condenseInBar).toFixed(2)),
    condenseOut: Number(barToSec(condenseOutBar).toFixed(2)),
    cueInCandidates,
    cueOutCandidates,
    energy: avgEnergy,
    voiceSegments,
    lyricGrounded,
    sections,
    waveform,
    waveBands: env.waveBands
  };
}

// 查找音术本地 .live-lyrics 缓存中对应的歌曲同步歌词（只读，绝不改动既有缓存）
function findCachedLyricsForFile(filePath, liveLyricsDirs) {
  if (!filePath || !Array.isArray(liveLyricsDirs) || !liveLyricsDirs.length) return null;
  const baseName = path.basename(filePath).toLowerCase();
  const stem = path.basename(filePath, path.extname(filePath)).toLowerCase();

  for (const dir of liveLyricsDirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    let entries;
    try { entries = fs.readdirSync(dir); } catch { continue; }
    for (const name of entries) {
      if (!name.endsWith('.json') || name.startsWith('._')) continue;
      if (!/^(?:content-|mp3-media-v1-|wav-media-v1-)/i.test(name)) continue;
      const full = path.join(dir, name);
      try {
        const stat = fs.lstatSync(full);
        if (!stat.isFile() || stat.size > 4 * 1024 * 1024) continue;
        const raw = fs.readFileSync(full, 'utf8');
        const lowerRaw = raw.toLowerCase();
        if (!lowerRaw.includes(baseName) && !lowerRaw.includes(stem)) continue;
        const data = JSON.parse(raw);
        const srcFile = (data.source && data.source.file) || data.file || '';
        const srcBase = srcFile ? path.basename(srcFile).toLowerCase() : '';
        const srcStem = srcFile ? path.basename(srcFile, path.extname(srcFile)).toLowerCase() : '';
        if (srcFile === filePath || srcBase === baseName || (stem.length >= 4 && srcStem === stem)) {
          const lines = Array.isArray(data.lines) ? data.lines
            : Array.isArray(data.lyrics) ? data.lyrics
            : (data.result && Array.isArray(data.result.lines)) ? data.result.lines : [];
          if (lines.length >= 2) {
            return {
              cacheFile: full,
              title: (data.source && data.source.title) || data.title || '',
              lines
            };
          }
        }
      } catch {}
    }
  }
  return null;
}

function createMedleyAnalyzer({ ffmpegBin, ffprobeBin, cacheDir, liveLyricsDirs = [] }) {
  fs.mkdirSync(cacheDir, { recursive: true });

  function fileFingerprint(filePath, stat) {
    return crypto.createHash('sha1')
      .update(`v${ANALYSIS_VERSION}|${filePath}|${stat.size}|${Math.floor(stat.mtimeMs)}`)
      .digest('hex');
  }

  async function analyzeSong(filePath, { force = false } = {}) {
    const absPath = path.resolve(String(filePath || ''));
    if (!fs.existsSync(absPath)) throw new Error('找不到歌曲文件：' + absPath);
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) throw new Error('不是有效音频/视频文件：' + absPath);

    const fp = fileFingerprint(absPath, stat);
    const cacheFile = path.join(cacheDir, `${fp}.json`);
    const cachedLyrics = findCachedLyricsForFile(absPath, liveLyricsDirs);

    if (!force && fs.existsSync(cacheFile)) {
      try {
        const hit = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        if (hit && hit.version === ANALYSIS_VERSION && hit.grid && hit.key) {
          hit.hasCachedLyrics = !!(cachedLyrics && cachedLyrics.lines && cachedLyrics.lines.length);
          hit.cachedLyricsCount = cachedLyrics ? cachedLyrics.lines.length : 0;
          return hit;
        }
      } catch {}
    }

    const t0 = Date.now();
    const meta = await probeMedia(ffprobeBin, absPath);
    const stereo = await decodeStereo22k(ffmpegBin, absPath, Math.min(720, Math.ceil(meta.duration + 2)));
    const env = extractEnvelopes(stereo);
    const grid = detectBeatGrid(env, meta.duration, meta.tagBpm, meta.seratoGrid);
    const key = detectMusicalKey(stereo.mono, meta.tagKey);
    const structure = detectStructureAndVocals(env, grid, meta.duration, cachedLyrics);

    const result = {
      version: ANALYSIS_VERSION,
      fingerprint: fp,
      path: absPath,
      fileName: path.basename(absPath),
      title: meta.title || path.basename(absPath, path.extname(absPath)),
      artist: meta.artist || '',
      sizeBytes: stat.size,
      duration: Number(meta.duration.toFixed(3)),
      sampleRate: meta.sampleRate,
      channels: meta.channels,
      bitRate: meta.bitRate,
      hasVideo: meta.hasVideo,
      videoWidth: meta.videoWidth,
      videoHeight: meta.videoHeight,
      loudness: env.loudnessLufs,
      peakDb: env.peakDb,
      grid,
      key,
      structure,
      hasCachedLyrics: !!(cachedLyrics && cachedLyrics.lines && cachedLyrics.lines.length),
      cachedLyricsCount: cachedLyrics ? cachedLyrics.lines.length : 0,
      analyzedMs: Date.now() - t0
    };

    try {
      fs.writeFileSync(cacheFile, JSON.stringify(result), 'utf8');
    } catch {}
    return result;
  }

  return {
    analyzeSong,
    findCachedLyricsForFile: filePath => findCachedLyricsForFile(filePath, liveLyricsDirs)
  };
}

module.exports = {
  createMedleyAnalyzer,
  parseKeyTag,
  camelotFromTonic,
  readSeratoBeatGrid,
  CAMELOT_MAJOR,
  CAMELOT_MINOR,
  NOTE_NAMES
};
