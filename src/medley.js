'use strict';
/**
 * 一键串烧：把多首本地歌曲按顺序拼接成一条音频。
 * 支持 6 种转场：clubBlend 隐形混音 / bassSwap 低音交换 / fade 渐变 /
 * highToLow 高频到低频 / lowToHigh 低频到高频 / echoOut 回声结束。
 * 输出 MP3 320k 或 WAV 16bit；文件：data/medleys/<jobId>.<ext>
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const TRANSITIONS = [
  { id: 'clubBlend', label: '隐形混音', desc: '平滑正弦交叉，像夜店连贯混音一样听不出接缝' },
  { id: 'bassSwap', label: '低音交换', desc: '退场曲淡出时压低低频，进场曲提前抬低频接管' },
  { id: 'fade', label: '渐变', desc: '经典线性音量交叉淡化' },
  { id: 'highToLow', label: '高频到低频', desc: '退场保留高频，进场由暗到亮过渡到低频' },
  { id: 'lowToHigh', label: '低频到高频', desc: '退场保留低频，进场高频切入逐步打开' },
  { id: 'echoOut', label: '回声结束', desc: '退场曲带回声尾音消散，再让下一首进入' }
];
const TRANSITION_IDS = new Set(TRANSITIONS.map(x => x.id));

/** 每条音轨在转场前的预处理（按转场类型），返回 ffmpeg 滤镜字符串 */
function seamTrackFilters(transition, index, count) {
  if (!TRANSITION_IDS.has(transition)) return [];
  const fx = [];
  const outgoing = index < count - 1;
  const incoming = index > 0;
  if (transition === 'bassSwap') {
    if (incoming) fx.push('bass=g=5:f=130');
    if (outgoing) fx.push('bass=g=-4:f=130');
  } else if (transition === 'highToLow') {
    if (outgoing) fx.push('highpass=f=1800');
    if (incoming) fx.push('lowpass=f=2600');
  } else if (transition === 'lowToHigh') {
    if (outgoing) fx.push('lowpass=f=1100');
    if (incoming) fx.push('highpass=f=1500');
  } else if (transition === 'echoOut') {
    if (outgoing) fx.push('aecho=0.8:0.55:70|130:0.35|0.18');
  }
  return fx;
}

function makeMedley(dataDir) {
  const DIR = path.join(path.resolve(dataDir), 'medleys');
  fs.mkdirSync(DIR, { recursive: true });
  const jobs = new Map();

  function start({ ffmpeg, files, tracks = [], crossfade = 0, curve = 'tri', transition = '', lufs = 0, format = 'mp3', title = '', songIds = [], projectIds = [] }) {
    if (!ffmpeg) throw new Error('找不到 ffmpeg');
    if (!Array.isArray(files) || files.length < 2) throw new Error('至少选择 2 首歌');
    for (const f of files) {
      if (!path.isAbsolute(f) || !fs.existsSync(f)) throw new Error('文件不存在：' + f);
    }
    const rates = files.map((f, i) => {
      const t = tracks[i] || {};
      const rate = Number(t.rate) || 1;
      return {
        rate: Math.max(0.5, Math.min(2, rate)),
        gain: Math.max(0.1, Math.min(2, Number(t.gain) || 1)),
        pitch: Math.max(-2, Math.min(2, Number(t.pitch) || 0))
      };
    });
    const fmt = format === 'wav' ? 'wav' : 'mp3';
    const tr = TRANSITION_IDS.has(String(transition)) ? String(transition)
      : (String(transition) === 'none' || String(transition) === 'cut' ? 'none'
        : (Number(crossfade) > 0 ? 'fade' : 'none'));
    const id = crypto.randomUUID();
    const out = path.join(DIR, id + '.' + fmt);
    const job = {
      id, status: 'running', progress: 0, files, title: title || '串烧',
      crossfade: Number(crossfade) || 0, curve, lufs: Number(lufs) || 0,
      transition: tr,
      format: fmt,
      tracks: rates, file: out, error: null, createdAt: Date.now(),
      songIds: Array.isArray(songIds) ? songIds : [],
      projectIds: Array.isArray(projectIds) ? projectIds : []
    };
    jobs.set(id, job);

    const useFade = tr !== 'none';
    const d = Math.max(0.2, Math.min(8, Number(crossfade) || (useFade ? 2 : 0)));

    function tempoFallback(rate) {
      let r = Math.max(0.5, Math.min(2, rate));
      const chain = [];
      while (r > 2) { chain.push('atempo=2.0'); r /= 2; }
      while (r < 0.5) { chain.push('atempo=0.5'); r /= 0.5; }
      chain.push('atempo=' + r.toFixed(4));
      return chain.join(',');
    }

    function run(useRubber) {
      const args = ['-y', '-hide_banner', '-v', 'error', '-nostdin'];
      for (const f of files) args.push('-i', f);
      const parts = [];
      rates.forEach((t, i) => {
        const fx = [];
        if (Math.abs(t.rate - 1) > 0.001 || Math.abs(t.pitch) > 0.001) {
          if (useRubber) {
            const factor = Math.pow(2, t.pitch / 12);
            fx.push(`rubberband=tempo=${t.rate.toFixed(4)}:pitch=${factor.toFixed(5)}:formant=preserved:pitchq=quality`);
          } else {
            fx.push(tempoFallback(t.rate));
          }
        }
        if (Math.abs(t.gain - 1) > 0.001) fx.push(`volume=${t.gain.toFixed(3)}`);
        if (useFade) fx.push(...seamTrackFilters(tr, i, files.length));
        parts.push(fx.length ? `[${i}:a]${fx.join(',')}[a${i}]` : `[${i}:a]anull[a${i}]`);
      });
      let mix = 'a0';
      if (useFade) {
        const xCurve = tr === 'clubBlend' ? 'qsin' : (tr === 'bassSwap' ? 'tri' : curve);
        for (let i = 1; i < files.length; i++) {
          const label = i === files.length - 1 ? 'mix' : 'm' + i;
          parts.push(`[${mix}][a${i}]acrossfade=d=${d}:c1=${xCurve}:c2=${xCurve}[${label}]`);
          mix = label;
        }
      } else {
        const inputs = files.map((_, i) => `[a${i}]`).join('');
        parts.push(`${inputs}concat=n=${files.length}:v=0:a=1[mix]`);
        mix = 'mix';
      }
      if (Number(lufs) < 0) {
        parts.push(`[${mix}]loudnorm=I=${Number(lufs)}:TP=-1.5:LRA=11[aout]`);
      } else {
        parts.push(`[${mix}]anull[aout]`);
      }
      args.push('-filter_complex', parts.join(';'), '-map', '[aout]');
      if (fmt === 'wav') args.push('-c:a', 'pcm_s16le', '-ar', '44100');
      else args.push('-c:a', 'libmp3lame', '-b:a', '320k');
      args.push(out);

      const child = spawn(ffmpeg, args, { windowsHide: process.platform === 'win32' });
      job.child = child;
      let err = '';
      child.stderr.on('data', chunk => { err += String(chunk); if (err.length > 4000) err = err.slice(-2000); });
      child.on('close', code => {
        if (job.status === 'cancelled') return;
        if (code === 0 && fs.existsSync(out) && fs.statSync(out).size > 512) {
          job.status = 'done';
          job.progress = 100;
          job.size = fs.statSync(out).size;
          job.finishedAt = Date.now();
          return;
        }
        // macOS 等环境的内置 ffmpeg 可能未编译 rubberband，自动退回 atempo 变速（忽略变调）
        const needsRubber = rates.some(t => Math.abs(t.rate - 1) > 0.001 || Math.abs(t.pitch) > 0.001);
        if (useRubber && needsRubber && /rubberband|no such filter/i.test(err)) {
          try { if (fs.existsSync(out)) fs.unlinkSync(out); } catch {}
          job.warning = '当前 ffmpeg 不支持 rubberband，已使用 atempo 变速（变调效果未应用）';
          run(false);
          return;
        }
        job.status = 'failed';
        job.error = err.split('\n').filter(Boolean).slice(-2).join(' | ') || ('ffmpeg 退出码 ' + code);
        try { if (fs.existsSync(out)) fs.unlinkSync(out); } catch {}
        job.finishedAt = Date.now();
      });
    }

    run(true);
    return job;
  }

  function get(id) {
    const j = jobs.get(id);
    if (!j) return null;
    return {
      id: j.id, status: j.status, progress: j.progress, title: j.title,
      count: j.files.length, crossfade: j.crossfade, error: j.error,
      curve: j.curve, lufs: j.lufs, tracks: j.tracks, format: j.format, transition: j.transition,
      songIds: j.songIds, projectIds: j.projectIds,
      size: j.size || 0, createdAt: j.createdAt, finishedAt: j.finishedAt || null
    };
  }
  function list() {
    return [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt).map(j => get(j.id));
  }
  function cancel(id) {
    const j = jobs.get(id);
    if (!j) return false;
    if (j.status === 'running') {
      j.status = 'cancelled';
      try { j.child.kill(); } catch {}
      try { fs.unlinkSync(j.file); } catch {}
    }
    return true;
  }
  function fileOf(id) {
    const j = jobs.get(id);
    return j && j.status === 'done' ? j.file : null;
  }
  return { DIR, TRANSITIONS, start, get, list, cancel, fileOf };
}

module.exports = { makeMedley, TRANSITIONS, seamTrackFilters };