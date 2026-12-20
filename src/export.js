'use strict';
/**
 * MP4 歌词视频导出
 *
 * 思路：把时间轴 + 样式转成 ASS（libass 支持逐字扫色 \kf、描边 \bord、发光 \blur），
 * 再用 ffmpeg 的 ass 滤镜烧录到背景上，与大屏的观感一致。
 *
 * 依赖：本机 ffmpeg（带 libass）+ public/fonts 里的字体（通过 fontsdir 提供）
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { registerFonts } = require('./render-fonts');
const RenderCore = require('../public/render-core');
const StageStyle = require('../public/stage-style');
const encoders = require('./encoders');
const audio = require('./audio');

const ROOT = path.resolve(__dirname, '..');
const FONTS_DIR = path.join(ROOT, 'public', 'fonts');
const OUT_DIR = process.env.LYRICLAB_EXPORT_DIR
  ? path.resolve(process.env.LYRICLAB_EXPORT_DIR)
  : path.join(process.env.LYRICLAB_DATA || path.join(ROOT, 'data'), 'exports');
const PLAY_RES_X = 1920;
const PLAY_RES_Y = 1080;

fs.mkdirSync(OUT_DIR, { recursive: true });

/* ---------- 颜色与文本 ---------- */

/** #rrggbb / #rgb → ASS 的 &HAABBGGRR */
function assColor(hex, alpha = 0x00) {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(hex || '').trim());
  if (!m) return `&H${alpha.toString(16).padStart(2, '0')}FFFFFF`;
  let h = m[1];
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const r = h.slice(0, 2), g = h.slice(2, 4), b = h.slice(4, 6);
  return `&H${alpha.toString(16).padStart(2, '0')}${b}${g}${r}`.toUpperCase();
}

function escapeText(s) {
  return String(s == null ? '' : s)
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\r?\n/g, '\\N');
}

const time = ms => {
  const v = Math.max(0, Math.round(Number(ms) || 0));
  const h = Math.floor(v / 3600000);
  const m = Math.floor((v % 3600000) / 60000);
  const s = Math.floor((v % 60000) / 1000);
  const cs = Math.floor((v % 1000) / 10);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${h}:${p(m)}:${p(s)}.${p(cs)}`;
};

const hasCJK = s => /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u3000-\u303F]/.test(String(s || ''));

/* ---------- 样式 ---------- */

const DEFAULT_STYLE = {
  fontLatin: 'Anton',
  fontCjk: 'Smiley Sans',
  fontSizeVw: 5.2,
  sungColor: '#ffffff',
  unsungColor: '#5b6472',
  strokeColor: '#000000',
  strokeWidth: 0,
  glowColor: '#34d399',
  glowSize: 18,
  letterSpacing: 0.02,
  align: 'middle',        // middle | bottom
  showNeighbors: true,
  fade: true
};

function normalizeStyle(input) {
  const s = input && typeof input === 'object' ? input : {};
  const num = (v, min, max, def) => Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Number(v))) : def;
  return {
    fontLatin: typeof s.fontLatin === 'string' && /^[\w \-.]+$/.test(s.fontLatin) ? s.fontLatin : DEFAULT_STYLE.fontLatin,
    fontCjk: typeof s.fontCjk === 'string' && /^[\w \-.]+$/.test(s.fontCjk) ? s.fontCjk : DEFAULT_STYLE.fontCjk,
    fontSizeVw: num(s.fontSizeVw, 2, 12, DEFAULT_STYLE.fontSizeVw),
    sungColor: s.sungColor || DEFAULT_STYLE.sungColor,
    unsungColor: s.unsungColor || DEFAULT_STYLE.unsungColor,
    strokeColor: s.strokeColor || DEFAULT_STYLE.strokeColor,
    strokeWidth: num(s.strokeWidth, 0, 12, DEFAULT_STYLE.strokeWidth),
    glowColor: s.glowColor || DEFAULT_STYLE.glowColor,
    glowSize: num(s.glowSize, 0, 60, DEFAULT_STYLE.glowSize),
    letterSpacing: num(s.letterSpacing, -0.05, 0.4, DEFAULT_STYLE.letterSpacing),
    align: s.align === 'bottom' ? 'bottom' : 'middle',
    offsetX: num(s.offsetX, -30, 30, 0),
    offsetY: num(s.offsetY, -30, 30, 0),
    showNeighbors: s.showNeighbors !== false,
    fade: s.fade !== false
  };
}

/**
 * 把大屏的 vw 字号换算成输出画布的像素字号。
 * 以 1080p 为基准：1920×1080 与 1080×1920 得到同一像素字号，
 * 竖屏不会再只有横屏一半大，也不会被 libass 非等比拉伸。
 */
function fontPx(style, width = PLAY_RES_X, height = PLAY_RES_Y) {
  const short = Math.min(width, height);
  return Math.max(8, Math.round((style.fontSizeVw / 100) * (16 / 9) * short));
}

/* ---------- 排版估算（libass 负责渲染，行数要自己算） ---------- */

function charEm(c) {
  if (/\s/.test(c)) return 0.32;
  if (/[\u3000-\u303f\uff00-\uffef]/.test(c)) return 1;
  if (c.codePointAt(0) > 0x2e80) return 1;
  if (/[A-Z]/.test(c)) return 0.62;
  return 0.52;
}

function estimateEm(text) {
  let sum = 0;
  for (const c of String(text || '')) sum += charEm(c);
  return sum || 1;
}

/** 一句最多排两行；超过就缩字号，避免竖屏里挤成四五行 */
function layoutFor(text, basePx, width) {
  const maxW = width * 0.88;
  const em = estimateEm(text);
  let px = basePx;
  let lines = Math.max(1, Math.ceil((em * px) / maxW));
  if (lines > 2) {
    px = Math.max(Math.round(basePx * 0.5), Math.floor((maxW * 2) / em));
    lines = Math.max(1, Math.ceil((em * px) / maxW));
  }
  return { px, lines };
}

/** 中英混排时逐段切字体，和大屏的字体回退保持一致 */
function withFonts(text, st) {
  const runs = [];
  for (const ch of String(text == null ? '' : text)) {
    const font = hasCJK(ch) ? st.fontCjk : st.fontLatin;
    const last = runs[runs.length - 1];
    if (last && last.font === font) last.text += ch;
    else runs.push({ font, text: ch });
  }
  return runs.map(r => `{\\fn${r.font}}${escapeText(r.text)}`).join('');
}

/* ---------- ASS 生成 ---------- */

function buildAss({ timeline, style: rawStyle, meta = {}, width = PLAY_RES_X, height = PLAY_RES_Y }) {
  const W = Math.max(320, Math.round(Number(width) || PLAY_RES_X));
  const H = Math.max(320, Math.round(Number(height) || PLAY_RES_Y));
  const st = normalizeStyle(rawStyle);
  const basePx = fontPx(st, W, H);
  const scale = Math.min(W, H) / 1080;           // 描边/发光随分辨率等比缩放
  const outline = st.strokeWidth > 0 ? Math.max(1, Math.round(st.strokeWidth * scale)) : 0;
  const glowSigma = st.glowSize > 0 ? Math.max(1, Math.round(st.glowSize * scale * 0.5)) : 0;
  const marginV = Math.round(H * 0.05);
  const marginX = Math.round(W * 0.06);
  const ghostPx = Math.max(12, Math.round(basePx * 0.42));
  const spacing = (st.letterSpacing * basePx).toFixed(1);
  const ghostSpacing = (st.letterSpacing * ghostPx).toFixed(1);

  const yNowFor = (px, lines) => {
    const blockH = px * 1.22 * lines;
    return st.align === 'bottom' ? H - marginV - blockH / 2 : H / 2;
  };

  const styleLine = (name, font, primary, secondary, size, opt = {}) =>
    `Style: ${name},${font},${size},${primary},${secondary},` +
    `${opt.outlineColor || assColor(st.strokeColor)},${assColor(st.glowColor, 0x00)},0,0,0,0,100,100,` +
    `${opt.spacing || 0},0,1,${opt.outline ?? outline},0,5,${marginX},${marginX},${marginV},1`;

  const styleLines = [
    styleLine('CJK', st.fontCjk, assColor(st.sungColor), assColor(st.unsungColor), basePx, { spacing }),
    styleLine('LATIN', st.fontLatin, assColor(st.sungColor), assColor(st.unsungColor), basePx, { spacing }),
    styleLine('GHOST', st.fontCjk, assColor(st.unsungColor, 0x4A), assColor(st.unsungColor, 0x4A), ghostPx, { outline: 0, spacing: ghostSpacing }),
    styleLine('GHOST_LATIN', st.fontLatin, assColor(st.unsungColor, 0x4A), assColor(st.unsungColor, 0x4A), ghostPx, { outline: 0, spacing: ghostSpacing })
  ];
  // 发光层：同色描边 + 模糊，垫在文字下面；不影响主文字清晰度
  if (glowSigma > 0) {
    styleLines.push(
      styleLine('GLOW_CJK', st.fontCjk, assColor(st.glowColor, 0x20), assColor(st.glowColor, 0x20), basePx, {
        outline: Math.max(2, Math.round(basePx * 0.06)), outlineColor: assColor(st.glowColor, 0x20), spacing
      }),
      styleLine('GLOW_LATIN', st.fontLatin, assColor(st.glowColor, 0x20), assColor(st.glowColor, 0x20), basePx, {
        outline: Math.max(2, Math.round(basePx * 0.06)), outlineColor: assColor(st.glowColor, 0x20), spacing
      })
    );
  }

  const header = [
    '[Script Info]',
    'Title: ' + (meta.title || 'LyricLab'),
    'ScriptType: v4.00+',
    `PlayResX: ${W}`,
    `PlayResY: ${H}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    ...styleLines,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ];

  const segs = (timeline && timeline.segments) || [];
  const tokens = (timeline && timeline.tokens) || [];
  const events = [];

  const wordsOf = seg => (seg.tokenIds && seg.tokenIds.length
    ? seg.tokenIds.map(id => tokens[id]).filter(Boolean)
    : null);

  // 无词级时间时按字符均分
  const splitByChar = seg => {
    const chars = Array.from(seg.text);
    const span = Math.max(1, seg.endMs - seg.startMs);
    const w = span / Math.max(1, chars.length);
    return chars.map((c, i) => ({
      text: c,
      startMs: Math.round(seg.startMs + i * w),
      endMs: Math.round(seg.startMs + (i + 1) * w)
    }));
  };

  const karaoke = seg => {
    const ws = wordsOf(seg) || splitByChar(seg);
    let out = '';
    for (const w of ws) {
      const font = hasCJK(w.text) ? st.fontCjk : st.fontLatin;
      const cs = Math.max(1, Math.round((w.endMs - w.startMs) / 10));
      out += `{\\fn${font}\\kf${cs}}${escapeText(w.text)}`;
    }
    return out;
  };

  const fadeTag = st.fade ? '\\fad(220,220)' : '';
  const glowTag = glowSigma > 0 ? `\\blur${glowSigma}` : '';
  const cx = Math.round(W / 2 + W * st.offsetX / 100);
  const dy = Math.round(H * st.offsetY / 100);

  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const { px, lines } = layoutFor(seg.text, basePx, W);
    const blockH = px * 1.22 * lines;
    const yNow = Math.round(yNowFor(px, lines)) + dy;
    const gap = px * 0.7;
    const yPrev = Math.max(Math.round(ghostPx * 0.8), Math.round(yNow - blockH / 2 - gap - ghostPx * 0.6));
    const yNext = Math.min(Math.round(H - ghostPx * 0.8), Math.round(yNow + blockH / 2 + gap + ghostPx * 0.6));
    const styleName = hasCJK(seg.text) ? 'CJK' : 'LATIN';

    // 发光垫层：整句同色模糊，垫在文字下方
    if (glowSigma > 0) {
      events.push(
        `Dialogue: 0,${time(seg.startMs)},${time(seg.endMs)},` +
        `${hasCJK(seg.text) ? 'GLOW_CJK' : 'GLOW_LATIN'},,0,0,0,,` +
        `{\\an5\\pos(${cx},${yNow})\\fs${px}${glowTag}${fadeTag}}${withFonts(seg.text, st)}`
      );
    }

    events.push(
      `Dialogue: 2,${time(seg.startMs)},${time(seg.endMs)},${styleName},,0,0,0,,` +
      `{\\an5\\pos(${cx},${yNow})\\fs${px}${fadeTag}}${karaoke(seg)}`
    );

    if (st.showNeighbors) {
      const prev = segs[i - 1], next = segs[i + 1];
      if (prev) {
        events.push(
          `Dialogue: 1,${time(seg.startMs)},${time(seg.endMs)},` +
          `${hasCJK(prev.text) ? 'GHOST' : 'GHOST_LATIN'},,0,0,0,,` +
          `{\\an5\\pos(${cx},${yPrev})\\fs${ghostPx}${fadeTag}}${withFonts(prev.text, st)}`
        );
      }
      if (next) {
        events.push(
          `Dialogue: 1,${time(seg.startMs)},${time(seg.endMs)},` +
          `${hasCJK(next.text) ? 'GHOST' : 'GHOST_LATIN'},,0,0,0,,` +
          `{\\an5\\pos(${cx},${yNext})\\fs${ghostPx}${fadeTag}}${withFonts(next.text, st)}`
        );
      }
    }
  }

  return header.concat(events).join('\n') + '\n';
}

/* ---------- 导出任务 ---------- */

const jobs = new Map();
const JOBS_FILE = path.join(OUT_DIR, 'jobs.json');
let saveTimer = null;
let jobsDirty = false;

// 导出并发上限：每个导出都 spawn「编码 ffmpeg + 背景解码 ffmpeg + 全分辨率 Canvas」，
// 不设上限会互相抢 CPU/磁盘，多开时把机器拖死。
const MAX_RUNNING_EXPORTS = 2;

function countRunningExports() {
  let n = 0;
  for (const j of jobs.values()) if (j.status === 'running') n++;
  return n;
}

/** 终止某个任务的 ffmpeg 子进程（编码器 + 背景解码器） */
function killJobChildren(j) {
  if (!j) return;
  try { if (j.child && !j.child.killed) j.child.kill(); } catch {}
  try { if (j.bgChild && !j.bgChild.killed) j.bgChild.kill(); } catch {}
}

/** 进程退出前回收所有导出子进程，避免 ffmpeg 变孤儿继续写盘 */
function killAllExportChildren() {
  for (const j of jobs.values()) killJobChildren(j);
}

function jobFile(id) { return path.join(OUT_DIR, id + '.mp4'); }

/** 只落盘可序列化的任务元信息，进程句柄/时间轴/背景路径不写 */
function jobRecord(j) {
  return {
    id: j.id, status: j.status, progress: j.progress, stage: j.stage,
    createdAt: j.createdAt, finishedAt: j.finishedAt || null,
    width: j.width, height: j.height, durationSec: j.durationSec, fps: j.fps,
    title: j.title, totalFrames: j.totalFrames, frames: j.frames,
    encoder: j.encoder, hardware: !!j.hardware,
    audioCopy: !!j.audioCopy, audioCodec: j.audioCodec || null,
    size: j.size || 0, error: j.error || null,
    pid: j.child ? j.child.pid : null,
    bgPid: j.bgChild ? j.bgChild.pid : null
  };
}

function saveJobs() {
  try {
    if (!fs.existsSync(OUT_DIR)) return;
    const list = [...jobs.values()].map(jobRecord);
    const tmp = JOBS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(list, null, 0), 'utf8');
    fs.renameSync(tmp, JOBS_FILE);
    jobsDirty = false;
  } catch (e) {
    console.warn('[export] 任务列表保存失败：', e.message);
  }
}

/** 进度每帧都在变，最多 800ms 落一次盘 */
function scheduleSave() {
  jobsDirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; saveJobs(); }, 800);
}

function loadJobs() {
  let list;
  try { list = JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8')); } catch { return; }
  if (!Array.isArray(list)) return;
  let changed = false;
  for (const rec of list) {
    if (!rec || !/^[a-f0-9-]{36}$/.test(rec.id)) continue;
    const j = {
      ...rec,
      file: jobFile(rec.id),
      child: null,
      bgChild: null,
      hardware: !!rec.hardware,
      audioCopy: !!rec.audioCopy
    };
    if (j.status === 'running') {
      // 上次进程被直接杀掉：产物一定不完整，删掉并标记中断。
      // 顺带按记录的 pid 回收可能残留的孤儿 ffmpeg，避免它们继续写盘。
      try { if (Number.isInteger(rec.pid) && rec.pid > 0) process.kill(rec.pid, 'SIGTERM'); } catch {}
      try { if (Number.isInteger(rec.bgPid) && rec.bgPid > 0) process.kill(rec.bgPid, 'SIGTERM'); } catch {}
      j.status = 'interrupted';
      j.stage = '服务重启，任务中断';
      j.error = '服务重启导致任务中断，请重新导出';
      j.finishedAt = Date.now();
      try { fs.unlinkSync(j.file); } catch {}
      changed = true;
    } else if (j.status === 'done' && !fs.existsSync(j.file)) {
      j.status = 'failed';
      j.error = '导出文件已被删除';
      j.size = 0;
      changed = true;
    }
    jobs.set(j.id, j);
  }
  if (changed) saveJobs();
}

loadJobs();
process.on('exit', () => {
  // 退出前先回收所有导出子进程，再落盘任务列表，避免 ffmpeg 变孤儿继续写盘
  killAllExportChildren();
  if (jobsDirty) { try { saveJobs(); } catch {} }
});
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  try {
    process.on(sig, () => {
      killAllExportChildren();
      if (jobsDirty) { try { saveJobs(); } catch {} }
    });
  } catch {}
}

/**
 * @param {object} p
 *  audioPath   本地音频文件（必须存在）
 *  timeline    时间轴
 *  style       样式
 *  opts        { width, height, fps, crf, preset, background: {type, path|color} }
 */
function freeBytes(dir) {
  try {
    const s = fs.statfsSync(dir);
    return s.bavail * s.bsize;
  } catch {
    return Infinity;
  }
}

const even = n => Math.max(2, Math.round(n / 2) * 2);

function drawCover(ctx, img, W, H) {
  const s = Math.max(W / img.width, H / img.height);
  const w = img.width * s;
  const h = img.height * s;
  ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
}

/** 从 ffmpeg 的 rawvideo 管道按帧读取 RGBA */
class FrameReader {
  constructor(child, frameSize, maxQueue = 3) {
    this.child = child;
    this.size = frameSize;
    this.max = maxQueue;
    this.buf = Buffer.alloc(0);
    this.queue = [];
    this.waiters = [];
    this.ended = false;
    this.error = null;
    this.paused = false;
    child.stdout.on('data', d => this._data(d));
    child.stdout.on('end', () => this._end());
    child.stdout.on('error', e => this._fail(e));
    child.on('error', e => this._fail(e));
  }

  _data(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (this.buf.length >= this.size) {
      this.queue.push(this.buf.subarray(0, this.size));
      this.buf = this.buf.subarray(this.size);
      this._flush();
    }
    if (this.queue.length >= this.max && !this.paused) {
      this.paused = true;
      this.child.stdout.pause();
    }
  }

  _flush() {
    while (this.waiters.length && this.queue.length) {
      this.waiters.shift()(this.queue.shift());
    }
  }

  _end() {
    this.ended = true;
    while (this.waiters.length) this.waiters.shift()(null);
  }

  _fail(e) {
    this.error = e;
    this._end();
  }

  next() {
    if (this.error) return Promise.reject(this.error);
    if (this.queue.length) {
      const f = this.queue.shift();
      if (this.paused && this.queue.length < this.max - 1) {
        this.paused = false;
        this.child.stdout.resume();
      }
      return Promise.resolve(f);
    }
    if (this.ended) return Promise.resolve(null);
    return new Promise(res => this.waiters.push(res));
  }

  close() {
    try { this.child.kill(); } catch {}
    try { this.child.stdout.destroy(); } catch {}
    this._end();
  }
}

function runProcess(bin, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', d => { stderr += String(d); if (stderr.length > 6000) stderr = stderr.slice(-3000); });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(stderr.split('\n').filter(Boolean).slice(-2).join(' | ') || ('ffmpeg 退出码 ' + code)));
    });
  });
}

/**
 * 把背景时间轴逐段裁剪/循环，再拼成一条完整背景视频。
 * 支持的片段：视频（循环）、图片（定格）、空白（黑场）。
 */
async function prepareBackgroundTrack(ffmpeg, clips, W, H, fps, durationSec) {
  const dir = fs.mkdtempSync(path.join(OUT_DIR, 'bg-tmp-'));
  let at = 0;
  const parts = [];
  const canvas = `${W}x${H}`;
  const scale = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${fps},format=yuv420p`;

  const addGap = async length => {
    if (length < 0.02) return;
    const out = path.join(dir, `gap-${parts.length}.mp4`);
    await runProcess(ffmpeg, [
      '-y', '-hide_banner', '-v', 'error', '-nostdin',
      '-f', 'lavfi', '-i', `color=c=black:s=${canvas}:r=${fps}`,
      '-t', String(length), '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22',
      '-pix_fmt', 'yuv420p', out
    ]);
    parts.push(out);
    at += length;
  };

  for (const clip of clips) {
    if (clip.start > at + 0.000001) await addGap(clip.start - at);
    const length = Math.max(0.04, clip.end - clip.start);
    const out = path.join(dir, `clip-${parts.length}.mp4`);
    const input = clip.kind === 'image'
      ? ['-loop', '1', '-i', clip.path]
      : [
          ...(clip.sourceOffset > 0.000001 ? ['-ss', String(clip.sourceOffset)] : []),
          '-stream_loop', '-1', '-i', clip.path
        ];
    await runProcess(ffmpeg, [
      '-y', '-hide_banner', '-v', 'error', '-nostdin',
      ...input, '-t', String(length), '-an',
      '-vf', scale, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20',
      '-pix_fmt', 'yuv420p', out
    ]);
    parts.push(out);
    at = clip.end;
  }
  if (durationSec > at + 0.000001) await addGap(durationSec - at);

  if (!parts.length) {
    fs.rmSync(dir, { recursive: true, force: true });
    return null;
  }
  const list = path.join(dir, 'background.ffconcat');
  fs.writeFileSync(list, parts.map(f => `file '${path.basename(f).replace(/'/g, "'\\''")}'`).join('\n'), 'utf8');
  const merged = path.join(dir, 'background.mp4');
  await runProcess(ffmpeg, [
    '-y', '-hide_banner', '-v', 'error', '-nostdin',
    '-f', 'concat', '-safe', '1', '-i', list, '-an', '-c:v', 'copy', merged
  ]);
  return { dir, file: merged };
}

/**
 * @param {object} p
 *  audioPath   本地音频文件（必须存在）
 *  timeline    时间轴
 *  style       样式
 *  opts        { width, height, fps, crf, preset, background: {type, path|color} }
 */
function overlayLogoVideo({ ffmpeg, baseFile, logoFile, W, H, logo, crf }) {
  return new Promise((resolve, reject) => {
    const tmp = baseFile + '.logo.mp4';
    const lw = Math.max(2, Math.round((W * Math.max(2, Math.min(60, Number(logo.size) || 12)) / 100) / 2) * 2);
    const x = Math.round(W * Math.max(0, Math.min(98, Number(logo.x) || 84)) / 100);
    const y = Math.round(H * Math.max(0, Math.min(98, Number(logo.y) || 9)) / 100);
    const alpha = Math.max(0, Math.min(1, (Number(logo.opacity) || 96) / 100));
    const filter = `[1:v]scale=${lw}:-2:flags=lanczos,format=rgba,colorchannelmixer=aa=${alpha}[lg];` +
      `[0:v][lg]overlay=${x}:${y}:shortest=1:format=auto[out]`;
    const args = [
      '-y', '-hide_banner', '-v', 'error', '-nostdin',
      '-i', baseFile,
      '-stream_loop', '-1', '-i', logoFile,
      '-filter_complex', filter,
      '-map', '[out]', '-map', '0:a?',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf),
      '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-shortest',
      '-movflags', '+faststart', tmp
    ];
    const child = spawn(ffmpeg, args, { windowsHide: true });
    let err = '';
    child.stderr.on('data', d => { err += String(d); if (err.length > 8000) err = err.slice(-4000); });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0 || !fs.existsSync(tmp) || fs.statSync(tmp).size < 1024) {
        try { fs.unlinkSync(tmp); } catch {}
        return reject(new Error('视频 Logo 合成失败：' + (err.split('\n').filter(Boolean).slice(-3).join(' | ') || ('ffmpeg ' + code))));
      }
      try {
        fs.rmSync(baseFile, { force: true });
        fs.renameSync(tmp, baseFile);
      } catch (e) {
        try { fs.unlinkSync(tmp); } catch {}
        return reject(new Error('视频 Logo 合成结果写入失败：' + e.message));
      }
      resolve();
    });
  });
}

async function startExport(p) {
  const id = crypto.randomUUID();
  const audioPath = p.audioPath;
  if (!audioPath || !fs.existsSync(audioPath)) throw new Error('找不到音频文件，请重新识别或选择文件');

  if (countRunningExports() >= MAX_RUNNING_EXPORTS) {
    throw new Error(`当前导出任务已满（最多 ${MAX_RUNNING_EXPORTS} 个），请等待其他导出完成后再试`);
  }

  const opts = p.opts || {};
  const W = even(Number(opts.width) || 1920);
  const H = even(Number(opts.height) || 1080);
  const fps = Math.min(60, Math.max(10, Number(opts.fps) || 30));
  const crf = Math.min(35, Math.max(14, Number(opts.crf) || 20));
  const preset = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium'].includes(opts.preset)
    ? opts.preset : 'veryfast';

  const durationMs = Math.max(1000, Number(p.timeline && p.timeline.durationMs) || 60000);
  const durationSec = durationMs / 1000;
  const totalFrames = Math.max(1, Math.ceil(durationSec * fps));

  // 磁盘预检：1080P 按 20Mbps、4K 按 60Mbps 粗估，留 1.4 倍与 200MB 余量
  const mbps = W >= 3000 ? 60 : (W >= 1800 ? 20 : 10);
  const estBytes = durationSec * mbps * 1024 * 1024 / 8 * 1.4 + 200 * 1024 * 1024;
  if (freeBytes(OUT_DIR) < estBytes) {
    throw new Error(`磁盘空间不足：预计需要 ${(estBytes / 1024 / 1024 / 1024).toFixed(1)} GB`);
  }

  registerFonts(path.join(ROOT, 'public'));
  RenderCore.clearMeasureCache();

  // 简繁转换
  let convert = x => x;
  const variant = p.style && p.style.variant;
  if (variant === 's2t' || variant === 't2s') {
    try {
      const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'data', variant + '.json'), 'utf8'));
      convert = StageStyle.createConverter(map);
    } catch (e) {
      console.warn('[export] 简繁词表加载失败：', e.message);
    }
  }

  let bg = opts.background || { type: 'color', color: '#000000' };
  let bgCanvas = null;
  let reader = null;
  let bgChild = null;
  let bgTempDir = null;
  let logoImg = null;
  if (p.logo && typeof p.logo.src === 'string' && p.logo.src.startsWith('data:image/')) {
    try { logoImg = await loadImage(p.logo.src); } catch (e) { console.warn('[export] Logo 加载失败：', e.message); }
  }

  if (Array.isArray(opts.backgroundClips) && opts.backgroundClips.length) {
    let end = 0;
    for (const clip of opts.backgroundClips) {
      if (!clip || !fs.existsSync(clip.path)) throw new Error('背景时间轴素材文件缺失');
      if (!Number.isFinite(clip.start) || !Number.isFinite(clip.end) || clip.end <= clip.start || clip.start < end - 0.000001) {
        throw new Error('背景时间轴片段无效');
      }
      end = clip.end;
    }
    if (end > durationSec + 0.05) throw new Error('背景时间轴超出歌曲时长');
    const prepared = await prepareBackgroundTrack(p.ffmpeg, opts.backgroundClips, W, H, fps, durationSec);
    if (prepared) {
      bgTempDir = prepared.dir;
      bg = { type: 'video', path: prepared.file };
    }
  }

  if (bg.type === 'image' && bg.path && fs.existsSync(bg.path)) {
    const img = await loadImage(bg.path);
    bgCanvas = createCanvas(W, H);
    drawCover(bgCanvas.getContext('2d'), img, W, H);
  } else if (bg.type === 'video' && bg.path && fs.existsSync(bg.path)) {
    bgChild = spawn(p.ffmpeg, [
      '-hide_banner', '-v', 'error', '-nostdin',
      '-stream_loop', '-1', '-i', bg.path,
      '-an',
      '-vf', `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=${fps}`,
      '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'
    ], { windowsHide: true });
    reader = new FrameReader(bgChild, W * H * 4);
  }

  const outFile = jobFile(id);
  const encPick = encoders.pick(p.ffmpeg, opts.encoder, W, H, { crf, preset });

  // 源音频是 AAC 时直接 copy，避免二次转码
  let audioCodec = null, audioFormat = '';
  if (p.ffprobe) {
    try {
      const info = await audio.probeDuration(p.ffprobe, audioPath);
      audioCodec = info.codec;
      audioFormat = info.format || '';
    } catch (e) {
      console.warn('[export] 音频探测失败，按转码处理：', e.message);
    }
  }
  const copyAudio = audioCodec === 'aac';
  const audioArgs = copyAudio
    ? ['-c:a', 'copy', ...(audioFormat === 'aac' ? ['-bsf:a', 'aac_adtstoasc'] : [])]
    : ['-c:a', 'aac', '-b:a', '192k'];

  const job = {
    id, status: 'running', progress: 0, stage: '启动', createdAt: Date.now(),
    file: outFile, width: W, height: H, durationSec, fps, error: null,
    title: (p.title || 'lyric').replace(/\.[^.]+$/, ''),
    totalFrames, frames: 0, encoder: encPick.name, hardware: encPick.hardware,
    audioCopy: copyAudio, audioCodec
  };
  jobs.set(id, job);
  scheduleSave();

  const encArgs = [
    '-y', '-hide_banner', '-v', 'error', '-nostdin',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', String(fps), '-i', 'pipe:0',
    '-i', audioPath,
    '-map', '0:v', '-map', '1:a',
    ...encPick.args,
    '-pix_fmt', 'yuv420p',
    ...audioArgs,
    '-shortest', '-movflags', '+faststart',
    outFile
  ];
  if (process.env.LYRICLAB_DEBUG_EXPORT === '1') console.log('[export]', W, H, encArgs.join(' '));
  const enc = spawn(p.ffmpeg, encArgs, { windowsHide: true });

  job.child = enc;
  job.bgChild = bgChild;

  let stderr = '';
  enc.stderr.on('data', d => { stderr += String(d); if (stderr.length > 8000) stderr = stderr.slice(-4000); });

  const closed = new Promise((resolve, reject) => {
    enc.on('close', code => {
      if (job.status === 'cancelled') {
        try { fs.unlinkSync(outFile); } catch {}
        return resolve();
      }
      if (code === 0 && fs.existsSync(outFile) && fs.statSync(outFile).size > 1024) {
        if (p.logo && p.logo.videoPath) {
          job.stage = '合成视频 Logo';
          job.progress = 99;
          scheduleSave();
          return resolve();
        }
        job.status = 'done';
        job.progress = 100;
        job.stage = '完成';
        job.size = fs.statSync(outFile).size;
        job.finishedAt = Date.now();
        scheduleSave();
        return resolve();
      }
      const msg = stderr.split('\n').filter(Boolean).slice(-3).join(' | ') || ('ffmpeg 退出码 ' + code);
      job.status = 'failed';
      job.stage = '失败';
      job.error = msg;
      job.finishedAt = Date.now();
      scheduleSave();
      try { fs.unlinkSync(outFile); } catch {}
      reject(new Error(msg));
    });
    enc.on('error', e => {
      job.status = 'failed';
      job.stage = '失败';
      job.error = e.message;
      job.finishedAt = Date.now();
      scheduleSave();
      reject(e);
    });
  });

  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d', { alpha: false });
  const videoFrame = reader ? ctx.createImageData(W, H) : null;

  const writeFrame = buf => new Promise((resolve, reject) => {
    if (job.status === 'cancelled') return reject(new Error('已取消'));
    const ok = enc.stdin.write(buf);
    if (ok) return resolve();
    const onDrain = () => { cleanup(); resolve(); };
    const onError = e => { cleanup(); reject(e); };
    const cleanup = () => {
      enc.stdin.removeListener('drain', onDrain);
      enc.stdin.removeListener('error', onError);
    };
    enc.stdin.once('drain', onDrain);
    enc.stdin.once('error', onError);
  });

  (async () => {
    try {
      for (let i = 0; i < totalFrames; i++) {
        if (job.status === 'cancelled') throw new Error('已取消');
        const t = Math.min(durationMs - 1, Math.round(i * 1000 / fps));

        ctx.setTransform(1, 0, 0, 1, 0, 0);
        if (reader) {
          const frame = await reader.next();
          if (!frame) throw new Error('背景视频解码提前结束');
          videoFrame.data.set(frame);
          ctx.putImageData(videoFrame, 0, 0);
        } else if (bgCanvas) {
          ctx.drawImage(bgCanvas, 0, 0);
        } else {
          ctx.fillStyle = /^#[0-9a-f]{6}$/i.test(bg.color || '') ? bg.color : '#000000';
          ctx.fillRect(0, 0, W, H);
        }

        RenderCore.renderFrame(ctx, {
          timeline: p.timeline,
          style: p.style || {},
          width: W,
          height: H,
          background: { type: 'none' },
          convert
        }, t);

        if (logoImg) {
          const lw = Math.max(8, W * Math.max(2, Math.min(60, Number(p.logo.size) || 12)) / 100);
          const lh = lw * (logoImg.height / logoImg.width);
          const lx = W * Math.max(0, Math.min(98, Number(p.logo.x) || 84)) / 100;
          const ly = H * Math.max(0, Math.min(98, Number(p.logo.y) || 9)) / 100;
          ctx.save();
          ctx.globalAlpha = Math.max(0, Math.min(1, (Number(p.logo.opacity) || 96) / 100));
          ctx.drawImage(logoImg, lx, ly, lw, lh);
          ctx.restore();
        }

        // canvas.data() 直接返回 RGBA Buffer，比 getImageData 少一次整帧拷贝
        await writeFrame(canvas.data());

        job.frames = i + 1;
        job.progress = Math.min(99, Math.round(((i + 1) / totalFrames) * 100));
        job.stage = `渲染 ${job.frames} / ${totalFrames} 帧`;
        if ((i + 1) % 15 === 0) scheduleSave();
      }

      enc.stdin.end();
      await closed;

      if (job.status === 'running' && p.logo && p.logo.videoPath) {
        await overlayLogoVideo({
          ffmpeg: p.ffmpeg, baseFile: outFile, logoFile: p.logo.videoPath,
          W, H, logo: p.logo, crf
        });
        job.status = 'done';
        job.progress = 100;
        job.stage = '完成';
        job.size = fs.statSync(outFile).size;
        job.finishedAt = Date.now();
        job.logoVideo = true;
        scheduleSave();
      }
    } catch (e) {
      if (job.status !== 'cancelled') {
        job.status = 'failed';
        job.stage = '失败';
        job.error = e.message;
        job.finishedAt = Date.now();
        scheduleSave();
        try { fs.unlinkSync(outFile); } catch {}
      }
      try { enc.kill(); } catch {}
      try { enc.stdin.destroy(); } catch {}
    } finally {
      if (reader) reader.close();
      killJobChildren(job);
      if (bgTempDir) { try { fs.rmSync(bgTempDir, { recursive: true, force: true }); } catch {} }
    }
  })();

  return job;
}

function getJob(id) { return jobs.get(id) || null; }

function cancelJob(id) {
  const job = jobs.get(id);
  if (!job) return false;
  if (job.status === 'running') {
    job.status = 'cancelled';
    job.stage = '已取消';
    job.finishedAt = Date.now();
    scheduleSave();
    killJobChildren(job);
    const rm = () => { try { fs.unlinkSync(job.file); } catch {} };
    rm();
    setTimeout(rm, 500);   // ffmpeg 退出时可能还会碰一下文件，延迟再清一次
  }
  return true;
}

function listJobs() {
  return [...jobs.values()]
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .map(j => ({
      id: j.id, status: j.status, progress: j.progress, stage: j.stage,
      width: j.width, height: j.height, size: j.size || 0, error: j.error,
      title: j.title, createdAt: j.createdAt, finishedAt: j.finishedAt || null,
      durationSec: j.durationSec, encoder: j.encoder, hardware: !!j.hardware,
      audioCopy: !!j.audioCopy
    }));
}

module.exports = {
  buildAss, normalizeStyle, assColor, escapeText, time, hasCJK, fontPx,
  startExport, getJob, cancelJob, listJobs, jobFile, flushJobs: saveJobs,
  DEFAULT_STYLE, OUT_DIR, FONTS_DIR, PLAY_RES_X, PLAY_RES_Y
};
