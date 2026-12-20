'use strict';
/**
 * 视频编码器探测与选择
 *
 * ffmpeg 的 -encoders 列表里经常有 h264_nvenc / h264_qsv，
 * 但机器没显卡、驱动不对时一跑就失败。所以这里会真的编码 1 帧来验证。
 *
 * 优先级：NVENC → QSV → AMF → VideoToolbox → libx264
 */
const { execFile, execFileSync } = require('node:child_process');

const CANDIDATES = ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_videotoolbox', 'libx264'];
const listCache = new Map();
const probeCache = new Map();
const detectCache = new Map();
const pending = new Map();

function listAvailable(ffmpeg) {
  if (listCache.has(ffmpeg)) return listCache.get(ffmpeg);
  let out = '';
  try {
    out = execFileSync(ffmpeg, ['-hide_banner', '-encoders'], {
      encoding: 'utf8', timeout: 15000, windowsHide: true
    });
  } catch {
    out = '';
  }
  const list = CANDIDATES.filter(e => out.includes(e));
  listCache.set(ffmpeg, list);
  return list;
}

function videoArgs(encoder, opts = {}) {
  const crf = Math.min(35, Math.max(14, Number(opts.crf) || 20));
  const preset = opts.preset || 'veryfast';
  switch (encoder) {
    case 'h264_nvenc':
      return ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', String(crf), '-b:v', '0'];
    case 'h264_qsv':
      return ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', String(crf)];
    case 'h264_amf':
      return ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'cqp',
        '-qp_i', String(crf), '-qp_p', String(crf)];
    case 'h264_videotoolbox':
      return ['-c:v', 'h264_videotoolbox', '-q:v', String(Math.max(20, Math.min(90, 100 - crf * 2)))];
    case 'libx264':
    default:
      return ['-c:v', 'libx264', '-preset', preset, '-crf', String(crf)];
  }
}

function probeArgs(ffmpeg, encoder, W, H) {
  return [
    '-hide_banner', '-v', 'error', '-nostdin',
    '-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:d=0.1`,
    '-frames:v', '1', '-an',
    ...videoArgs(encoder, { crf: 30, preset: 'ultrafast' }),
    '-pix_fmt', 'yuv420p', '-f', 'null', '-'
  ];
}

function probe(ffmpeg, encoder, W, H) {
  const key = `${ffmpeg}|${encoder}|${W}x${H}`;
  if (probeCache.has(key)) return probeCache.get(key);
  let ok = false;
  try {
    execFileSync(ffmpeg, probeArgs(ffmpeg, encoder, W, H), {
      timeout: 20000, windowsHide: true, stdio: 'ignore'
    });
    ok = true;
  } catch {
    ok = false;
  }
  probeCache.set(key, ok);
  return ok;
}

function probeAsync(ffmpeg, encoder, W, H) {
  const key = `${ffmpeg}|${encoder}|${W}x${H}`;
  if (probeCache.has(key)) return Promise.resolve(probeCache.get(key));
  return new Promise(resolve => {
    execFile(ffmpeg, probeArgs(ffmpeg, encoder, W, H), {
      timeout: 20000, windowsHide: true
    }, err => {
      const ok = !err;
      probeCache.set(key, ok);
      resolve(ok);
    });
  });
}

function listAsync(ffmpeg) {
  return new Promise(resolve => {
    execFile(ffmpeg, ['-hide_banner', '-encoders'], { timeout: 15000, windowsHide: true },
      (err, stdout) => {
        const out = String(stdout || '');
        const list = CANDIDATES.filter(e => out.includes(e));
        listCache.set(ffmpeg, list);
        resolve(list);
      });
  });
}

async function detectAsync(ffmpeg) {
  if (!ffmpeg) return { available: [], recommended: null, hardware: false };
  if (detectCache.has(ffmpeg)) return detectCache.get(ffmpeg);
  if (pending.has(ffmpeg)) return pending.get(ffmpeg);

  const p = (async () => {
    const listed = listCache.get(ffmpeg) || await listAsync(ffmpeg);
    const available = [];
    let best = null;
    for (const enc of listed) {
      if (enc === 'libx264') continue;
      if (await probeAsync(ffmpeg, enc, 320, 180)) { best = enc; available.push(enc); break; }
    }
    if (await probeAsync(ffmpeg, 'libx264', 320, 180)) available.push('libx264');
    const result = {
      available,
      recommended: best || (available.includes('libx264') ? 'libx264' : null),
      hardware: !!best
    };
    detectCache.set(ffmpeg, result);
    return result;
  })();

  pending.set(ffmpeg, p);
  try { return await p; } finally { pending.delete(ffmpeg); }
}

function cached(ffmpeg) { return detectCache.get(ffmpeg) || null; }
function warmup(ffmpeg) {
  if (!ffmpeg || detectCache.has(ffmpeg) || pending.has(ffmpeg)) return;
  detectAsync(ffmpeg).catch(() => {});
}

/** 返回 { available, recommended, hardware }，结果按 ffmpeg 路径缓存 */
function detect(ffmpeg) {
  if (!ffmpeg) return { available: [], recommended: null, hardware: false };
  if (detectCache.has(ffmpeg)) return detectCache.get(ffmpeg);

  const listed = listAvailable(ffmpeg);
  const available = [];
  let best = null;
  // 按优先级找到第一个真正能用的硬件编码器就停，避免为 QSV 之类白等好几秒
  for (const enc of listed) {
    if (enc === 'libx264') continue;
    if (probe(ffmpeg, enc, 320, 180)) { best = enc; available.push(enc); break; }
  }
  if (probe(ffmpeg, 'libx264', 320, 180)) available.push('libx264');
  const result = {
    available,
    recommended: best || (available.includes('libx264') ? 'libx264' : null),
    hardware: !!best
  };
  detectCache.set(ffmpeg, result);
  return result;
}

/**
 * 选择编码器：
 *   pref = auto | hardware | cpu | 具体编码器名
 * 硬件在目标分辨率下探测失败会自动回退。
 */
function pick(ffmpeg, pref, W, H, opts = {}) {
  const info = detect(ffmpeg);
  const available = info.available.slice();
  let target = null;

  if (pref === 'cpu') {
    target = 'libx264';
  } else if (pref && pref !== 'auto' && pref !== 'hardware' && available.includes(pref)) {
    target = pref;
  } else {
    target = info.recommended;
  }

  if (!target) target = 'libx264';

  // 硬件编码器在目标分辨率下再验证一次；失败就按优先级换下一个
  const order = [target, ...available.filter(e => e !== target)];
  for (const enc of order) {
    if (enc !== 'libx264' && !probe(ffmpeg, enc, W, H)) continue;
    return { name: enc, args: videoArgs(enc, opts), hardware: enc !== 'libx264' };
  }
  return { name: 'libx264', args: videoArgs('libx264', opts), hardware: false };
}

module.exports = {
  listAvailable, videoArgs, probe, probeAsync, detect, detectAsync, cached, warmup, pick, CANDIDATES
};