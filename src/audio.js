'use strict';
/**
 * ffmpeg / ffprobe 封装
 * - 查找顺序：配置 → 环境变量 → 自带 bin/ → tools/ffmpeg/bin → PATH
 * - 不再依赖任何第三方软件的安装目录，换机器也能跑
 * - 用于：探测时长、压缩到 ASR 友好的格式、导出 MP4
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');

const BIN_DIR = path.join(__dirname, '..', 'bin');
const TOOLS_BIN = path.join(__dirname, '..', 'tools', 'ffmpeg', 'bin');

function exeNames(name) {
  return process.platform === 'win32' ? [name + '.exe', name] : [name];
}

function locateOne(name, explicit, envName) {
  const cands = [];
  if (explicit) cands.push({ file: explicit, src: 'config' });
  if (process.env[envName]) cands.push({ file: process.env[envName], src: 'env' });
  const dirs = [];
  if (process.platform === 'darwin') {
    dirs.push(path.join(BIN_DIR, 'mac-' + (process.arch === 'arm64' ? 'arm64' : 'x64')));
  } else if (process.platform === 'win32') {
    dirs.push(path.join(BIN_DIR, 'win'));
  }
  dirs.push(BIN_DIR, TOOLS_BIN);
  for (const dir of dirs) {
    for (const n of exeNames(name)) cands.push({ file: path.join(dir, n), src: 'bundled' });
  }
  for (const c of cands) {
    if (c.file && fs.existsSync(c.file)) return c;
  }
  const fromPath = which(name);
  return fromPath ? { file: fromPath, src: 'PATH' } : { file: null, src: null };
}

function locate(cfg = {}) {
  const ffmpeg = locateOne('ffmpeg', cfg.ffmpeg, 'LYRICLAB_FFMPEG');
  const ffprobe = locateOne('ffprobe', cfg.ffprobe, 'LYRICLAB_FFPROBE');
  return {
    ffmpeg: ffmpeg.file,
    ffprobe: ffprobe.file,
    ffmpegSource: ffmpeg.src,
    ffprobeSource: ffprobe.src
  };
}

function which(name) {
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', [name],
      { encoding: 'utf8', windowsHide: true });
    const first = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean)[0];
    return first || null;
  } catch {
    return null;
  }
}

function probeDuration(ffprobePath, file) {
  return new Promise((resolve, reject) => {
    execFile(ffprobePath, [
      '-v', 'error',
      '-show_entries', 'format=duration,bit_rate,format_name',
      '-show_entries', 'stream=codec_name,codec_type,sample_rate,channels,width,height',
      '-of', 'json',
      file
    ], { windowsHide: true, timeout: 60000 }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || err.message || '').slice(-800);
        return reject(new Error('ffprobe 读取失败：' + msg));
      }
      try {
        const info = JSON.parse(stdout);
        const dur = Number(info.format && info.format.duration);
        if (!Number.isFinite(dur) || dur <= 0) throw new Error('无法读取有效时长');
        const audio = (info.streams || []).find(s => s.codec_type === 'audio');
        const video = (info.streams || []).find(s => s.codec_type === 'video');
        if (!audio && !video) throw new Error('文件里没有音频/视频流');
        return resolve({
          duration: dur,
          format: info.format.format_name,
          bitrate: Number(info.format.bit_rate) || null,
          codec: (audio || video).codec_name,
          sampleRate: audio ? Number(audio.sample_rate) || null : null,
          channels: audio ? Number(audio.channels) || null : null,
          width: Number(video && video.width) || null,
          height: Number(video && video.height) || null
        });
      } catch (e) {
        reject(e);
      }
    });
  });
}

/**
 * 压成 ASR 友好的单声道 16k PCM WAV（缩小体积、加快上传）
 * 原软件也是先压缩再上传；压缩失败则回退原文件。
 */
function toAsrWav(ffmpegPath, src, dst, onProgress) {
  return new Promise((resolve, reject) => {
    const args = [
      '-y', '-hide_banner', '-nostdin', '-v', 'error',
      '-i', src,
      '-map', '0:a:0',
      '-ac', '1', '-ar', '16000',
      '-c:a', 'pcm_s16le',
      dst
    ];
    const p = execFile(ffmpegPath, args, { windowsHide: true, timeout: 10 * 60 * 1000 },
      (err, _o, stderr) => {
        if (err) return reject(new Error('ffmpeg 音频转换失败：' + String(stderr || err.message).slice(-800)));
        resolve(dst);
      });
    if (onProgress && p.stderr) {
      p.stderr.on('data', d => onProgress(String(d).trim()));
    }
  });
}

function toAsrMp3(ffmpegPath, src, dst) {
  return new Promise((resolve, reject) => {
    const args = [
      '-y', '-hide_banner', '-nostdin', '-v', 'error',
      '-i', src,
      '-map', '0:a:0',
      '-vn', '-ac', '1', '-ar', '16000',
      '-c:a', 'libmp3lame', '-b:a', '64k',
      dst
    ];
    execFile(ffmpegPath, args, { windowsHide: true, timeout: 10 * 60 * 1000 },
      (err, _o, stderr) => {
        if (err) return reject(new Error('ffmpeg 识别副本压缩失败：' + String(stderr || err.message).slice(-800)));
        resolve(dst);
      });
  });
}

module.exports = { locate, probeDuration, toAsrWav, toAsrMp3, which };
