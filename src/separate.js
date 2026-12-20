'use strict';
/**
 * 快速分轨（无需模型）：
 * - instrumental：中置消除伴奏，适合立体声且人声居中的歌曲
 * - vocal：中置增强人声，保留人声频段，弱化两侧乐器
 * - drums：鼓点独立提取，保留中置低频（底鼓）与中心瞬态，压制人声旋律段与两侧乐器
 * 不是 Demucs 级 AI 分轨，结果用于现场应急和快速试听。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

function makeSeparator(dataDir) {
  const DIR = path.join(path.resolve(dataDir), 'separated');
  fs.mkdirSync(DIR, { recursive: true });
  const jobs = new Map();

  function fileOf(id, mode) {
    return path.join(DIR, `${id}-${mode}.mp3`);
  }

  const MODES = ['instrumental', 'vocal', 'drums'];
  const FILTERS = {
    instrumental: 'pan=stereo|c0=c0-c1|c1=c1-c0,volume=1.25,alimiter=limit=0.95',
    vocal: 'pan=mono|c0=0.5*c0+0.5*c1,highpass=f=110,lowpass=f=9000,volume=1.1,alimiter=limit=0.95',
    // 鼓点：中置通道 + 底鼓/军鼓/踩镲三段 EQ 提升 + 抑制人声主频段（1.2k–3.5k）
    drums: 'pan=mono|c0=0.5*c0+0.5*c1,highpass=f=35,lowpass=f=16000,' +
      'equalizer=f=65:t=q:w=1.4:g=7,equalizer=f=180:t=q:w=1.6:g=3.5,equalizer=f=3500:t=q:w=1.8:g=2.5,' +
      'equalizer=f=1600:t=q:w=1.2:g=-4,volume=1.35,alimiter=limit=0.95:level=disabled'
  };

  function start({ ffmpeg, id, name, file, mode = 'instrumental', channels = 2 }) {
    if (!ffmpeg) throw new Error('找不到 ffmpeg');
    if (!fs.existsSync(file)) throw new Error('音频文件不存在');
    const m = MODES.includes(mode) ? mode : 'instrumental';
    if (m === 'instrumental' && Number(channels) < 2) {
      throw new Error('这首歌是单声道，无法做中置消除；请换立体声版本，或改用“提取人声”');
    }
    const out = fileOf(id, m);
    const jobId = crypto.randomUUID();
    const job = { id: jobId, sourceId: id, name, mode: m, status: 'running', file: out, error: null, createdAt: Date.now() };
    jobs.set(jobId, job);
    if (fs.existsSync(out) && fs.statSync(out).size > 512) {
      job.status = 'done'; job.size = fs.statSync(out).size; job.cached = true; job.finishedAt = Date.now();
      return job;
    }
    const base = m === 'vocal' && Number(channels) < 2 ? 'highpass=f=110,lowpass=f=9000,volume=1.1,alimiter=limit=0.95' : FILTERS[m];
    const filter = base;
    const args = ['-y', '-hide_banner', '-v', 'error', '-nostdin', '-i', file,
      '-af', filter, '-c:a', 'libmp3lame', '-b:a', '320k', out];
    const child = spawn(ffmpeg, args, { windowsHide: true });
    let err = '';
    child.stderr.on('data', d => { err += String(d); if (err.length > 3000) err = err.slice(-1500); });
    child.on('close', code => {
      if (job.status === 'cancelled') return;
      if (code === 0 && fs.existsSync(out) && fs.statSync(out).size > 512) {
        job.status = 'done'; job.size = fs.statSync(out).size;
      } else {
        job.status = 'failed';
        job.error = err.trim().split('\n').slice(-2).join(' | ') || ('ffmpeg 退出码 ' + code);
        try { fs.unlinkSync(out); } catch {}
      }
      job.finishedAt = Date.now();
    });
    return job;
  }

  function get(id) {
    const j = jobs.get(id);
    return j ? { ...j } : null;
  }
  function list() {
    return [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 30).map(j => ({ ...j }));
  }
  function cancel(id) {
    const j = jobs.get(id);
    if (!j) return false;
    if (j.status === 'running') { j.status = 'cancelled'; try { fs.unlinkSync(j.file); } catch {} }
    return true;
  }
  return { DIR, MODES, start, get, list, cancel };
}

module.exports = { makeSeparator };