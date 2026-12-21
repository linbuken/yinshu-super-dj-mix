'use strict';
/**
 * 本地 AI 串烧辅助：
 *  - 节拍/强拍校正（Beat This!）
 *  - 歌曲结构分析（All-In-One）
 *  - 复用本地 AI 分轨结果分析人声/鼓点能量与 Drop 点
 * 结果按歌曲缓存到 <outputDir>/.medley-cache/ai/，同一首歌再次分析直接复用。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'tools', 'medley_ai.py');
const CACHE_VERSION = 'v2';
const MAX_ANALYZE_SECONDS = 15 * 60 * 1000;

function stripQuotes(s) {
  let v = String(s || '').trim();
  if (v.length >= 2 && ((v[0] === '"' && v[v.length - 1] === '"') || (v[0] === "'" && v[v.length - 1] === "'"))) v = v.slice(1, -1).trim();
  return v;
}

function resolvePython() {
  for (const raw of [process.env.LYRICLAB_AI_PYTHON, process.env.FANYU_AI_PYTHON]) {
    const s = stripQuotes(raw);
    if (!s) continue;
    try { if (fs.statSync(s).isFile()) return s; } catch {}
  }
  const candidates = process.platform === 'win32'
    ? [
        path.join(ROOT, 'runtime', 'demucs', 'python.exe'),
        path.join(ROOT, 'runtime', 'demucs', 'bin', 'python.exe'),
        path.join(ROOT, 'runtime', 'demucs', 'Scripts', 'python.exe')
      ]
    : [
        path.join(ROOT, 'runtime', 'demucs', 'bin', 'python3'),
        path.join(ROOT, 'runtime', 'demucs', 'bin', 'python')
      ];
  for (const p of candidates) {
    try { if (fs.statSync(p).isFile()) return p; } catch {}
  }
  return '';
}

function resolveModelPaths() {
  const dir = stripQuotes(process.env.LYRICLAB_AI_MODEL_DIR || process.env.FANYU_AI_MODEL_DIR || path.join(ROOT, 'assets', 'models'));
  const beat = stripQuotes(process.env.LYRICLAB_AI_BEAT_MODEL) || path.join(dir, 'beat_this', 'final0.ckpt');
  const aio = stripQuotes(process.env.LYRICLAB_AI_STRUCTURE_MODEL) || path.join(dir, 'allin1', 'harmonix-fold0.pth');
  return { dir, beat, aio };
}

function resolveDemucsModelDir() {
  const candidates = [
    stripQuotes(process.env.LYRICLAB_SEPARATION_MODEL),
    stripQuotes(process.env.LYRICLAB_AI_DEMUCS_DIR),
    path.join(ROOT, 'assets', 'models', 'demucs', 'hub'),
    path.join(ROOT, 'assets', 'models', 'demucs')
  ].filter(Boolean);
  for (const c of candidates) {
    for (const p of [c, path.join(c, 'hub')]) {
      try {
        if (fs.existsSync(path.join(p, 'checkpoints', '955717e8-8726e21a.th'))) return p;
      } catch {}
    }
  }
  return '';
}

function resolveFfmpeg(ffmpegBin) {
  const candidates = [
    ffmpegBin,
    path.join(ROOT, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'),
    path.join(ROOT, 'bin', 'ffmpeg.exe')
  ].filter(Boolean);
  for (const c of candidates) {
    try { if (fs.statSync(c).isFile()) return c; } catch {}
  }
  return '';
}

function makeMedleyAi({ outputDir, dataDir, ffmpegBin, trackChild = null }) {
  const cacheDir = path.join(outputDir, '.medley-cache', 'ai');
  fs.mkdirSync(cacheDir, { recursive: true });

  function capability() {
    const python = resolvePython();
    const models = resolveModelPaths();
    const demucsDir = resolveDemucsModelDir();
    const ffmpeg = resolveFfmpeg(ffmpegBin);
    const caps = {
      beat: !!(python && fs.existsSync(models.beat)),
      structure: !!(python && fs.existsSync(models.aio)),
      stems: !!(python && demucsDir)
    };
    let error = '';
    if (!python) error = '未找到本地 AI 运行环境';
    else if (!ffmpeg) error = '未找到 ffmpeg';
    else if (!fs.existsSync(SCRIPT)) error = '缺少 AI 分析脚本';
    else if (!caps.beat && !caps.structure) error = '本地 AI 模型文件未就绪';
    return {
      available: !error,
      ready: !error && caps.beat && caps.structure,
      label: '本地 AI 辅助',
      capabilities: caps,
      error,
      _internal: { python, ffmpeg, models, demucsDir }
    };
  }

  function publicStatus() {
    const c = capability();
    return {
      available: c.available,
      ready: c.ready,
      label: c.label,
      capabilities: c.capabilities,
      error: c.error,
      features: ['结构分析', '节拍校正', '人声/鼓点特征'],
      description: '本地离线分析歌曲结构、校正节拍与落点，并复用现有分轨识别人声、鼓点与推荐的 Drop 接歌点'
    };
  }

  function findSepCacheDir(audioPath) {
    try {
      if (!dataDir) return '';
      const root = path.join(path.resolve(dataDir), 'separated', 'cache');
      if (!fs.existsSync(root)) return '';
      const target = path.resolve(audioPath).toLowerCase();
      let best = '';
      for (const name of fs.readdirSync(root)) {
        const d = path.join(root, name);
        let st;
        try { st = fs.statSync(d); } catch { continue; }
        if (!st.isDirectory()) continue;
        const mf = path.join(d, 'manifest.json');
        if (!fs.existsSync(mf)) continue;
        try {
          const meta = JSON.parse(fs.readFileSync(mf, 'utf8'));
          if (!meta || !meta.file) continue;
          if (path.resolve(meta.file).toLowerCase() !== target) continue;
          const hasAll = ['vocal.mp3', 'drums.mp3', 'instrumental.mp3'].every(n => fs.existsSync(path.join(d, n)));
          if (hasAll) { best = d; break; }
        } catch {}
      }
      return best;
    } catch { return ''; }
  }

  function cacheKeyFor(audioPath) {
    const st = fs.statSync(audioPath);
    const sig = [CACHE_VERSION, path.resolve(audioPath).toLowerCase(), st.size, Math.round(st.mtimeMs || 0)].join('|');
    return crypto.createHash('sha1').update(sig).digest('hex');
  }

  function readCache(key) {
    try {
      const p = path.join(cacheDir, `${key}.json`);
      if (!fs.existsSync(p)) return null;
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (!data || data.cacheVersion !== CACHE_VERSION) return null;
      return data;
    } catch { return null; }
  }

  function writeCache(key, data) {
    try {
      const p = path.join(cacheDir, `${key}.json`);
      const tmp = p + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
      fs.renameSync(tmp, p);
    } catch {}
  }

  function analyzeSong(audioPath, { onProgress = null } = {}) {
    return new Promise((resolve, reject) => {
      const cap = capability();
      if (!cap.available) return reject(new Error(cap.error || '本地 AI 辅助不可用'));
      const src = path.resolve(String(audioPath || ''));
      if (!fs.existsSync(src)) return reject(new Error('音频文件不存在：' + path.basename(src)));
      let key = '';
      try { key = cacheKeyFor(src); } catch (e) { return reject(e); }
      const cached = readCache(key);
      if (cached) {
        if (typeof onProgress === 'function') onProgress({ type: 'stage', text: '已复用 AI 分析缓存', progress: 100 });
        return resolve({ ...cached, cached: true });
      }
      const int = cap._internal;
      const sepDir = findSepCacheDir(src);
      const tmpOut = path.join(cacheDir, `${key}.out.json`);
      const args = [
        SCRIPT,
        '--input', src,
        '--out', tmpOut,
        '--ffmpeg', int.ffmpeg,
        '--beat-model', int.models.beat,
        '--aio-model', int.models.aio,
        '--demucs-model-dir', int.demucsDir || '',
        '--sep-cache-dir', sepDir || '',
        '--cache-version', CACHE_VERSION,
        '--threads', String(Math.max(1, Math.min(4, require('node:os').cpus().length || 2)))
      ];
      const child = spawn(int.python, args, { cwd: ROOT, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } });
      if (typeof trackChild === 'function') { try { trackChild(child); } catch {} }
      let buf = '';
      let stderr = '';
      let finished = false;
      const timer = setTimeout(() => {
        if (finished) return;
        try { child.kill(); } catch {}
        finished = true;
        reject(new Error('本地 AI 分析超时（超过 15 分钟），请缩小曲目范围后重试'));
      }, MAX_ANALYZE_SECONDS);
      function handleLine(line) {
        const s = String(line || '').trim();
        if (!s) return;
        if (s.startsWith('@@EVENT ')) {
          try {
            const ev = JSON.parse(s.slice(8));
            if (ev.type === 'error') { if (typeof onProgress === 'function') onProgress({ type: 'error', text: ev.error || 'AI 分析失败' }); }
            else if (typeof onProgress === 'function') onProgress(ev);
          } catch {}
        }
      }
      child.stdout.on('data', chunk => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          handleLine(buf.slice(0, idx));
          buf = buf.slice(idx + 1);
        }
      });
      child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); if (stderr.length > 8000) stderr = stderr.slice(-8000); });
      child.on('error', err => {
        if (finished) return;
        finished = true; clearTimeout(timer);
        reject(new Error('无法启动本地 AI 进程：' + (err && err.message ? err.message : err)));
      });
      child.on('close', code => {
        if (finished) return;
        finished = true; clearTimeout(timer);
        if (buf.trim()) handleLine(buf);
        if (code !== 0) {
          let msg = '';
          try {
            if (fs.existsSync(tmpOut)) {
              // worker 只会在成功时写结果；失败时看 stderr 或最后事件
            }
          } catch {}
          const m = stderr.match(/^(.+)$/m);
          return reject(new Error('本地 AI 分析失败' + (m ? '：' + m[1].trim().slice(0, 160) : '（退出码 ' + code + '）')));
        }
        try {
          const data = JSON.parse(fs.readFileSync(tmpOut, 'utf8'));
          try { fs.unlinkSync(tmpOut); } catch {}
          if (!data.ok) return reject(new Error('本地 AI 分析结果无效'));
          data.cacheVersion = CACHE_VERSION;
          data.usedSeparationCache = !!(data.engines && data.engines.usedSeparationCache);
          writeCache(key, data);
          resolve({ ...data, cached: false });
        } catch (e) {
          reject(new Error('读取 AI 分析结果失败：' + (e && e.message ? e.message : e)));
        }
      });
    });
  }

  return { status: publicStatus, capability, analyzeSong, findSepCacheDir, get cacheDir() { return cacheDir; } };
}

module.exports = { makeMedleyAi, CACHE_VERSION };