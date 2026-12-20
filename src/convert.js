'use strict';
/**
 * 本地格式转换：音频 -> MP3 / WAV / FLAC / M4A
 * 输出：data/converts/<jobId>.<ext>
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const ncm = require('./ncm');

const FORMATS = {
  mp3: { ext: '.mp3', kind: 'audio', args: ['-vn', '-c:a', 'libmp3lame', '-b:a', '320k'] },
  wav16: { ext: '.wav', kind: 'audio', args: ['-vn', '-c:a', 'pcm_s16le'] },
  wav24: { ext: '.wav', kind: 'audio', args: ['-vn', '-c:a', 'pcm_s24le'] },
  flac: { ext: '.flac', kind: 'audio', args: ['-vn', '-c:a', 'flac'] },
  m4a: { ext: '.m4a', kind: 'audio', args: ['-vn', '-c:a', 'aac', '-b:a', '256k'] },
  // 视频转码：固定 16:9 画幅，等比缩放后补黑边，避免竖屏/超宽被拉伸
  mp4_1080p: {
    ext: '.mp4', kind: 'video',
    args: [
      '-vf', 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=black',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'
    ]
  },
  mp4_1080p60: {
    ext: '.mp4', kind: 'video',
    args: [
      '-vf', 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=black',
      '-r', '60', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'
    ]
  },
  mp4_720p: {
    ext: '.mp4', kind: 'video',
    args: [
      '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=black',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart'
    ]
  },
  mov_1080p: {
    ext: '.mov', kind: 'video',
    args: [
      '-vf', 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=black',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k'
    ]
  }
};

function makeConverter(dataDir) {
  const DIR = path.join(path.resolve(dataDir), 'converts');
  fs.mkdirSync(DIR, { recursive: true });
  const jobs = new Map();

  function fileOf(id) {
    const j = jobs.get(id);
    return j && j.file ? j.file : null;
  }

  function start({ ffmpeg, path: src, format = 'mp3', title = '' }) {
    if (!ffmpeg) throw new Error('找不到 ffmpeg');
    const f = FORMATS[format];
    if (!f) throw new Error('不支持的格式');
    if (typeof src !== 'string' || !path.isAbsolute(src) || !fs.existsSync(src)) throw new Error('源文件不存在');
    let inputPath = src;
    let decodedTemp = '';
    let ncmInfo = null;
    if (/\.ncm$/i.test(src) || ncm.isNcmFile(src)) {
      ncmInfo = ncm.decryptNcm(src, path.join(DIR, 'decoded'));
      inputPath = ncmInfo.file;
      decodedTemp = ncmInfo.file;
      if (!title) title = ncmInfo.title;
    }
    const id = crypto.randomUUID();
    const out = path.join(DIR, id + f.ext);
    const job = {
      id, status: 'running', progress: 0, source: src, format,
      title: title || path.basename(src), file: out, error: null,
      decodedTemp, ncm: ncmInfo ? { format: ncmInfo.format, audioBytes: ncmInfo.audioBytes, title: ncmInfo.title, meta: ncmInfo.meta } : undefined,
      createdAt: Date.now()
    };
    jobs.set(id, job);

    const child = spawn(ffmpeg, [
      '-y', '-hide_banner', '-v', 'error', '-nostdin',
      '-i', inputPath, ...f.args, out
    ], { windowsHide: true });
    job.child = child;
    const cleanupDecoded = () => {
      if (decodedTemp) { try { fs.unlinkSync(decodedTemp); } catch {} decodedTemp = ''; }
    };
    let err = '';
    child.stderr.on('data', d => { err += String(d); if (err.length > 4000) err = err.slice(-2000); });
    child.on('close', code => {
      cleanupDecoded();
      if (job.status === 'cancelled') return;
      if (code === 0 && fs.existsSync(out) && fs.statSync(out).size > 512) {
        job.status = 'done';
        job.progress = 100;
        job.size = fs.statSync(out).size;
      } else {
        job.status = 'failed';
        job.error = err.split('\n').filter(Boolean).slice(-2).join(' | ') || ('ffmpeg 退出码 ' + code);
        try { fs.unlinkSync(out); } catch {}
      }
      job.finishedAt = Date.now();
    });
    return job;
  }

  function get(id) {
    const j = jobs.get(id);
    if (!j) return null;
    return {
      id: j.id, status: j.status, progress: j.progress, source: j.source,
      format: j.format, title: j.title, error: j.error, size: j.size || 0,
      decodedFrom: j.ncm ? 'ncm' : undefined,
      createdAt: j.createdAt, finishedAt: j.finishedAt || null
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
      if (j.decodedTemp) { try { fs.unlinkSync(j.decodedTemp); } catch {} }
    }
    return true;
  }

  return { DIR, FORMATS, start, get, list, cancel, fileOf };
}

module.exports = { makeConverter, FORMATS };