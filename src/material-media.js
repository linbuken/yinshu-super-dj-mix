'use strict';
/**
 * 素材视频兼容处理：
 * - 探测真实编码/分辨率/是否 faststart
 * - 尽量不转码：H.264 + AAC + faststart 的 MP4 直接复用
 * - 需要时 remux（仅移动 moov）或转码为 H.264/AAC/8-bit SDR MP4
 * - 保持原始分辨率（支持 4K 原画），不做默认降分辨率
 * - 可另生成 1080p 流畅版（用户主动选择时使用）
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

function checkFaststart(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 8 * 1024 * 1024);
    if (len <= 0) return false;
    const buf = Buffer.allocUnsafe(len);
    const n = fs.readSync(fd, buf, 0, len, 0);
    const head = buf.subarray(0, n);
    const moov = head.indexOf('moov');
    const mdat = head.indexOf('mdat');
    return moov >= 0 && (mdat < 0 || moov < mdat);
  } catch {
    return false;
  } finally {
    if (fd != null) { try { fs.closeSync(fd); } catch {} }
  }
}

function parseFps(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const m = /^(\d+)(?:\/(\d+))?$/.exec(s);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]) || 1;
  if (!b) return null;
  return Math.round((a / b) * 1000) / 1000 || null;
}

function probe(ffprobe, file) {
  return new Promise((resolve, reject) => {
    execFile(ffprobe, [
      '-v', 'error',
      '-show_entries', 'format=duration,bit_rate,format_name',
      '-show_entries', 'stream=codec_name,codec_type,pix_fmt,width,height,avg_frame_rate,r_frame_rate,sample_rate,channels',
      '-of', 'json',
      file
    ], { windowsHide: true, timeout: 60000 }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || err.message || '').slice(-800);
        return reject(new Error('ffprobe 读取失败：' + msg));
      }
      try {
        const info = JSON.parse(stdout);
        const streams = info.streams || [];
        const video = streams.find(s => s.codec_type === 'video');
        const audio = streams.find(s => s.codec_type === 'audio');
        const duration = Number(info.format && info.format.duration);
        if (!Number.isFinite(duration) || duration <= 0) throw new Error('无法读取有效时长');
        if (!video && !audio) throw new Error('文件里没有音频/视频流');
        resolve({
          duration,
          format: String((info.format && info.format.format_name) || ''),
          bitrate: Number(info.format && info.format.bit_rate) || null,
          width: Number(video && video.width) || 0,
          height: Number(video && video.height) || 0,
          videoCodec: String((video && video.codec_name) || '').toLowerCase(),
          videoPixFmt: String((video && video.pix_fmt) || '').toLowerCase(),
          videoFps: parseFps(video && (video.avg_frame_rate || video.r_frame_rate)),
          audioCodec: String((audio && audio.codec_name) || '').toLowerCase(),
          sampleRate: audio ? Number(audio.sample_rate) || null : null,
          channels: audio ? Number(audio.channels) || null : null,
          faststart: checkFaststart(file)
        });
      } catch (e) {
        reject(e);
      }
    });
  });
}

/** 纯函数：根据探测结果决定 copy / remux / transcode */
function planNormalize(info, ext) {
  const e = String(ext || '').toLowerCase();
  const vc = String(info && info.videoCodec || '').toLowerCase();
  const ac = String(info && info.audioCodec || '').toLowerCase();
  const pix = String(info && info.videoPixFmt || '').toLowerCase();
  const videoOk = vc === 'h264';
  const audioOk = !ac || ac === 'aac';
  const pixOk = !pix || pix === 'yuv420p' || pix === 'yuvj420p';
  if (videoOk && audioOk && pixOk) {
    if (e === '.mp4' && info && info.faststart) return { action: 'copy', reason: 'H.264/AAC/MP4 已兼容且已 faststart' };
    return {
      action: 'remux',
      reason: e !== '.mp4' ? '仅换封装为 MP4（不重编码）' : '仅把 moov 原子移到文件头（不重编码）'
    };
  }
  const reasons = [];
  if (!videoOk) reasons.push(`视频编码 ${vc || '未知'} → H.264`);
  if (!pixOk) reasons.push(`像素格式 ${pix} → yuv420p`);
  if (!audioOk) reasons.push(`音频编码 ${ac} → AAC`);
  return { action: 'transcode', reason: reasons.join('，') || '转为兼容 MP4' };
}

function runFfmpeg(ffmpeg, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const opts = { windowsHide: true, maxBuffer: 8 * 1024 * 1024 };
    if (timeoutMs > 0) opts.timeout = timeoutMs;
    execFile(ffmpeg, args, opts, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || err.message || '').trim().slice(-1200);
        return reject(new Error('ffmpeg 处理失败：' + (msg || err.message)));
      }
      resolve();
    });
  });
}

/**
 * 把输入视频处理为浏览器兼容的 MP4，输出始终写到 output（.mp4）。
 * 保持原始分辨率；不主动缩放（仅把奇数宽高修正为偶数）。
 */
async function normalizeToMp4(ffmpeg, ffprobe, input, output, opts = {}) {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const inputInfo = await probe(ffprobe, input);
  const plan = planNormalize(inputInfo, opts.ext || path.extname(input));
  const tmp = output + '.tmp-' + process.pid + '-' + Date.now() + '.mp4';
  try {
    if (plan.action === 'copy') {
      fs.copyFileSync(input, tmp);
      fs.renameSync(tmp, output);
      return {
        action: 'copy', reason: plan.reason,
        width: inputInfo.width, height: inputInfo.height, duration: inputInfo.duration,
        info: inputInfo
      };
    }
    const args = ['-nostdin', '-y', '-hide_banner', '-loglevel', 'error', '-i', input];
    if (plan.action === 'remux') {
      args.push('-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-movflags', '+faststart');
    } else {
      args.push(
        '-map', '0:v:0', '-map', '0:a:0?',
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
        '-profile:v', 'high', '-pix_fmt', 'yuv420p',
        '-max_muxing_queue_size', '4096',
        '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
        '-movflags', '+faststart'
      );
    }
    args.push('-f', 'mp4', tmp);
    await runFfmpeg(ffmpeg, args);
    fs.renameSync(tmp, output);
    let outInfo = inputInfo;
    try { outInfo = await probe(ffprobe, output); } catch {}
    return {
      action: plan.action, reason: plan.reason,
      width: outInfo.width || inputInfo.width,
      height: outInfo.height || inputInfo.height,
      duration: outInfo.duration || inputInfo.duration,
      info: { ...inputInfo, ...outInfo, duration: outInfo.duration || inputInfo.duration }
    };
  } finally {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
  }
}

/** 生成 1080p 流畅版（调用方确认原片高于 1080p 且用户主动选择） */
async function make1080Proxy(ffmpeg, ffprobe, input, output) {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const tmp = output + '.tmp-' + process.pid + '-' + Date.now() + '.mp4';
  try {
    await runFfmpeg(ffmpeg, [
      '-nostdin', '-y', '-hide_banner', '-loglevel', 'error', '-i', input,
      '-map', '0:v:0', '-map', '0:a:0?',
      '-vf', 'scale=-2:1080',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
      '-maxrate', '8M', '-bufsize', '16M', '-pix_fmt', 'yuv420p',
      '-max_muxing_queue_size', '4096',
      '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2',
      '-movflags', '+faststart', '-f', 'mp4', tmp
    ]);
    fs.renameSync(tmp, output);
    const info = await probe(ffprobe, output);
    return { width: info.width, height: info.height, duration: info.duration, info };
  } finally {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
  }
}

async function makeThumb(ffmpeg, input, output) {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const tmp = output + '.tmp-' + process.pid + '-' + Date.now() + '.jpg';
  try {
    await runFfmpeg(ffmpeg, [
      '-nostdin', '-y', '-hide_banner', '-loglevel', 'error', '-ss', '0.3', '-i', input,
      '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', tmp
    ], 30000);
    fs.renameSync(tmp, output);
    return true;
  } finally {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
  }
}

module.exports = { probe, planNormalize, checkFaststart, normalizeToMp4, make1080Proxy, makeThumb };