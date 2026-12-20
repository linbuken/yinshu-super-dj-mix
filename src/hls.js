'use strict';
/**
 * 大屏 HLS 实时流：
 * - 用 ffmpeg gdigrab 按窗口标题捕获独立大屏窗口
 * - 输出 HLS（m3u8 + ts）到 data/hls
 * - 供 Chromecast / AirPlay 播放
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const STAGE_TITLE = '现场大屏 · 音术 Super DJ Mix';

function findStageWindowTitle() {
  if (process.platform !== 'win32') return '';
  for (const name of ['msedge', 'chrome']) {
    try {
      const script = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Process ${name} -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | Select-Object -ExpandProperty MainWindowTitle`;
      const out = execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', ['-NoProfile', '-Command', script], {
        encoding: 'utf8', windowsHide: true, timeout: 5000
      });
      const hit = String(out || '').split(/\r?\n/).map(x => x.trim()).find(x => x.includes(STAGE_TITLE));
      if (hit) return hit;
    } catch {}
  }
  return '';
}

function makeHls(dataDir, { ffmpeg } = {}) {
  const DIR = path.join(path.resolve(dataDir), 'hls');
  fs.mkdirSync(DIR, { recursive: true });
  let child = null;
  let state = { running: false, ready: false, startedAt: null, error: null, source: null };

  function clean() {
    for (const f of fs.readdirSync(DIR)) {
      if (/^(index\.m3u8|seg-\d+\.ts)$/.test(f)) {
        try { fs.unlinkSync(path.join(DIR, f)); } catch {}
      }
    }
  }

  function existsReady() {
    const m3u8 = path.join(DIR, 'index.m3u8');
    if (!fs.existsSync(m3u8)) return false;
    try {
      const txt = fs.readFileSync(m3u8, 'utf8');
      return txt.includes('#EXTM3U') && txt.includes('.ts');
    } catch { return false; }
  }

  function start({ source = 'stage' } = {}) {
    if (child) return status();
    if (!ffmpeg || !fs.existsSync(ffmpeg)) throw new Error('找不到 ffmpeg');
    clean();
    const isMac = process.platform === 'darwin';
    const winTitle = source === 'desktop' ? '' : (isMac ? '整个屏幕' : (findStageWindowTitle() || STAGE_TITLE));
    state = { running: true, ready: false, startedAt: Date.now(), error: null, source, windowTitle: winTitle };

    // Windows 用 gdigrab 按窗口标题抓屏；macOS 用 avfoundation 抓主屏（首次会请求「屏幕录制」权限）
    const input = isMac
      ? ['-f', 'avfoundation', '-framerate', '15', '-capture_cursor', '0', '-i', 'Capture screen 0:none']
      : (source === 'desktop'
        ? ['-f', 'gdigrab', '-framerate', '15', '-i', 'desktop']
        : ['-f', 'gdigrab', '-framerate', '15', '-i', `title=${winTitle}`]);

    const args = [
      '-y', '-hide_banner', '-loglevel', 'warning', '-nostdin',
      ...input,
      '-vf', 'scale=1280:-2:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency',
      '-pix_fmt', 'yuv420p', '-g', '30', '-keyint_min', '30', '-sc_threshold', '0',
      '-an',
      '-f', 'hls',
      '-hls_time', '2',
      '-hls_list_size', '6',
      '-hls_flags', 'delete_segments+independent_segments',
      '-hls_segment_filename', path.join(DIR, 'seg-%05d.ts'),
      path.join(DIR, 'index.m3u8')
    ];

    child = spawn(ffmpeg, args, { windowsHide: process.platform === 'win32' });
    let err = '';
    child.stderr.on('data', d => { err += String(d); if (err.length > 4000) err = err.slice(-2000); });
    child.on('error', e => {
      state.error = e.message;
      state.running = false;
      child = null;
    });
    child.on('close', code => {
      if (state.running && code !== 0) state.error = err.trim().split('\n').slice(-3).join(' | ') || ('ffmpeg 退出码 ' + code);
      state.running = false;
      state.ready = false;
      child = null;
    });
    return status();
  }

  function stop() {
    if (child) {
      try { child.kill('SIGKILL'); } catch {}
      child = null;
    }
    state.running = false;
    state.ready = false;
    return status();
  }

  function status() {
    state.ready = state.running && existsReady();
    return {
      running: state.running,
      ready: state.ready,
      startedAt: state.startedAt,
      error: state.error,
      source: state.source,
      windowTitle: state.windowTitle || '',
      title: STAGE_TITLE
    };
  }

  function fileOf(name) {
    if (!/^(index\.m3u8|seg-\d+\.ts)$/.test(name)) return null;
    const file = path.join(DIR, name);
    return fs.existsSync(file) ? file : null;
  }

  return { DIR, start, stop, status, fileOf, STAGE_TITLE };
}

module.exports = { makeHls, STAGE_TITLE, findStageWindowTitle };