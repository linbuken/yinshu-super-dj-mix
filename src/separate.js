'use strict';
/**
 * 本地 AI 人声分离（对齐目标软件）：
 * - 模型：Demucs htdemucs（checkpoint 955717e8-8726e21a.th）
 * - 一次推理生成三轨：vocal（人声）/ instrumental（伴奏 = 四轨总和 - 人声）/ drums（鼓点）
 * - 运行环境：项目内置 Python + PyTorch（runtime/demucs），模型在 assets/models/demucs
 * - 支持进度、取消、结果缓存、MP3/WAV/FLAC 输出；
 * - 也可通过环境变量外挂运行环境：
 *   LYRICLAB_SEPARATION_PYTHON / FANYU_SEPARATION_PYTHON
 *   LYRICLAB_SEPARATION_MODEL  / FANYU_SEPARATION_MODEL
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const MODES = ['vocal', 'instrumental', 'drums'];
const MODE_LABELS = { vocal: '人声', instrumental: '伴奏', drums: '鼓点' };
const FORMATS = ['mp3', 'wav', 'flac'];
const MODEL_FILE = '955717e8-8726e21a.th';
const MODEL_VERSION = 'htdemucs-955717e8';
const MODEL_NAME = 'Demucs htdemucs';
const ENGINE_LABEL = '本地 AI 分轨';
const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'tools', 'separate_demucs.py');
const DEFAULT_MODEL_DIR = path.join(ROOT, 'assets', 'models', 'demucs', 'hub');
const MAX_SECONDS = Math.max(60, Number(process.env.LYRICLAB_SEPARATION_MAX_SECONDS) || 600);

function stripQuotes(s) {
  let v = String(s || '').trim();
  if (v.length >= 2 && ((v[0] === '"' && v[v.length - 1] === '"') || (v[0] === "'" && v[v.length - 1] === "'"))) {
    v = v.slice(1, -1).trim();
  }
  return v;
}

function hasModel(hubDir) {
  return !!hubDir && fs.existsSync(path.join(hubDir, 'checkpoints', MODEL_FILE));
}

function resolveModelDir() {
  const envs = [process.env.LYRICLAB_SEPARATION_MODEL, process.env.FANYU_SEPARATION_MODEL];
  for (const raw of envs) {
    const s = stripQuotes(raw);
    if (!s) continue;
    let p = s;
    try { p = path.resolve(s); } catch { continue; }
    let st = null;
    try { st = fs.statSync(p); } catch {}
    if (!st) continue;
    if (st.isFile()) {
      if (path.basename(p) === MODEL_FILE) {
        const hub = path.dirname(path.dirname(p));
        if (hasModel(hub)) return hub;
      }
    } else if (st.isDirectory()) {
      if (fs.existsSync(path.join(p, MODEL_FILE))) {
        const hub = path.dirname(p);
        if (hasModel(hub)) return hub;
      }
      if (hasModel(p)) return p;
      for (const sub of [path.join(p, 'hub'), path.join(p, 'demucs', 'hub'), path.join(p, 'models', 'demucs', 'hub')]) {
        if (hasModel(sub)) return sub;
      }
    }
  }
  if (hasModel(DEFAULT_MODEL_DIR)) return DEFAULT_MODEL_DIR;
  return '';
}

function pythonCandidates(platform, arch, root) {
  const base = path.join(root, 'runtime');
  if (platform === 'win32') {
    return [
      path.join(base, 'demucs', 'python.exe'),
      path.join(base, 'demucs', 'bin', 'python.exe'),
      path.join(base, 'demucs', 'Scripts', 'python.exe')
    ];
  }
  if (platform === 'darwin') {
    const a = arch === 'arm64' ? 'arm64' : 'x64';
    return [
      path.join(base, `demucs-mac-${a}`, 'bin', 'python3'),
      path.join(base, `demucs-mac-${a}`, 'bin', 'python'),
      path.join(base, 'demucs', 'bin', 'python3'),
      path.join(base, 'demucs', 'bin', 'python')
    ];
  }
  return [
    path.join(base, `demucs-linux-${arch || 'x64'}`, 'bin', 'python3'),
    path.join(base, `demucs-linux-${arch || 'x64'}`, 'bin', 'python'),
    path.join(base, 'demucs', 'bin', 'python3'),
    path.join(base, 'demucs', 'bin', 'python')
  ];
}

function resolvePython() {
  const envs = [process.env.LYRICLAB_SEPARATION_PYTHON, process.env.FANYU_SEPARATION_PYTHON];
  for (const raw of envs) {
    const s = stripQuotes(raw);
    if (!s) continue;
    try { if (fs.statSync(s).isFile()) return s; } catch {}
  }
  const candidates = pythonCandidates(process.platform, process.arch, ROOT);
  for (const p of candidates) {
    try { if (fs.statSync(p).isFile()) return p; } catch {}
  }
  return '';
}

function getEngine() {
  const modelDir = resolveModelDir();
  const python = resolvePython();
  const modelPath = modelDir ? path.join(modelDir, 'checkpoints', MODEL_FILE) : '';
  let error = '';
  if (!python) {
    error = '未找到本地 AI 分轨运行环境（runtime 目录或环境变量 LYRICLAB_SEPARATION_PYTHON）';
  } else if (!modelDir || !fs.existsSync(modelPath)) {
    error = '未找到本地 AI 分轨模型文件';
  } else if (!fs.existsSync(SCRIPT)) {
    error = '缺少 AI 分轨处理脚本';
  }
  return {
    available: !error,
    modelName: MODEL_NAME,
    modelVersion: MODEL_VERSION,
    modelFile: MODEL_FILE,
    modelDir,
    modelPath,
    python,
    script: SCRIPT,
    formats: FORMATS,
    modes: MODES,
    maxSeconds: MAX_SECONDS,
    error
  };
}

// 对外返回的引擎信息只暴露可用状态与能力，不暴露内部模型名称/路径
function publicEngine() {
  const e = getEngine();
  return {
    available: !!e.available,
    label: ENGINE_LABEL,
    formats: e.formats,
    modes: e.modes,
    maxSeconds: e.maxSeconds,
    error: e.error || ''
  };
}

function makeSeparator(dataDir, options = {}) {
  const DIR = path.join(path.resolve(dataDir), 'separated');
  const CACHE_DIR = path.join(DIR, 'cache');
  const JOBS_FILE = path.join(DIR, 'jobs.json');
  fs.mkdirSync(CACHE_DIR, { recursive: true });

  function resolveWorkRoot() {
    const explicit = options.workDir || stripQuotes(process.env.LYRICLAB_SEPARATION_WORKDIR);
    if (explicit) {
      const p = path.resolve(String(explicit));
      fs.mkdirSync(p, { recursive: true });
      return p;
    }
    // 开发环境优先用项目 other/ 下临时目录（避免部分受限环境拦截 Python 写 AppData）；打包后回退系统临时目录
    const devWork = path.join(ROOT, 'other', 'sep-work');
    if (fs.existsSync(path.join(ROOT, 'other'))) {
      try { fs.mkdirSync(devWork, { recursive: true }); return devWork; } catch {}
    }
    const sysWork = path.join(os.tmpdir(), 'yinshu-sep-work');
    fs.mkdirSync(sysWork, { recursive: true });
    return sysWork;
  }
  const WORK_ROOT = resolveWorkRoot();

  const jobs = new Map();
  const runningByKey = new Map(); // cacheKey -> jobId
  const children = new Map(); // jobId -> { child, cacheKey, outdir }
  let persistTimer = null;

  function defaultFile(job) {
    const pref = MODES.includes(job.mode) ? job.mode : 'vocal';
    const order = [pref, 'vocal', 'instrumental', 'drums'];
    for (const m of order) {
      const f = job.files && job.files[m];
      if (f && f.path) return f.path;
    }
    return '';
  }

  function snapshot(job) {
    if (!job) return null;
    const files = {};
    for (const m of MODES) {
      const f = job.files && job.files[m];
      if (f && f.path) files[m] = { path: f.path, name: f.name || path.basename(f.path), size: Number(f.size) || 0 };
    }
    const out = {
      id: job.id,
      sourceId: job.sourceId,
      name: job.name,
      mode: job.mode,
      format: job.format,
      status: job.status,
      progress: Number(job.progress) || 0,
      stage: job.stage || '',
      cached: !!job.cached,
      error: job.error || null,
      createdAt: job.createdAt,
      finishedAt: job.finishedAt || 0,
      files,
      file: defaultFile(job),
      engine: ENGINE_LABEL
    };
    return out;
  }

  function persistNow() {
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    try {
      const list = [...jobs.values()]
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .slice(0, 60)
        .map(j => ({
          id: j.id, sourceId: j.sourceId, name: j.name, mode: j.mode, format: j.format,
          status: j.status, progress: j.progress, stage: j.stage, cached: !!j.cached,
          error: j.error || null, createdAt: j.createdAt, finishedAt: j.finishedAt || 0,
          outdir: j.outdir || '', files: j.files || {}, engine: ENGINE_LABEL
        }));
      const tmp = JOBS_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ jobs: list }, null, 2), 'utf8');
      fs.renameSync(tmp, JOBS_FILE);
    } catch {}
  }

  function schedulePersist() {
    if (persistTimer) return;
    persistTimer = setTimeout(() => { persistTimer = null; persistNow(); }, 500);
    if (persistTimer.unref) persistTimer.unref();
  }

  function loadJobs() {
    try {
      const raw = JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8'));
      const arr = Array.isArray(raw && raw.jobs) ? raw.jobs : [];
      for (const item of arr) {
        if (!item || !item.id) continue;
        const job = { ...item, files: item.files && typeof item.files === 'object' ? item.files : {} };
        if (job.status === 'running' || job.status === 'queued') {
          job.status = 'failed';
          job.error = '服务重启导致任务中断，请重新点击 AI 分离（已完成结果会复用缓存）';
          job.stage = '已中断';
          job.finishedAt = job.finishedAt || Date.now();
        }
        jobs.set(job.id, job);
      }
    } catch {}
  }
  loadJobs();

  function cleanText(s) {
    return String(s || '').replace(/\r/g, '\n').split('\n').map(x => x.trim()).filter(Boolean).filter(x => !/^\d{1,3}%\|/.test(x)).slice(-2).join(' | ');
  }

  function failJob(job, message) {
    job.status = 'failed';
    job.error = String(message || 'AI 分离失败').slice(0, 500);
    job.stage = '失败';
    job.finishedAt = Date.now();
    persistNow();
  }

  function cacheKeyFor(sourceId, file, format) {
    const st = fs.statSync(file);
    const sig = `${path.resolve(file)}|${st.size}|${Math.floor(st.mtimeMs)}|${format}|${MODEL_VERSION}`;
    const hash = crypto.createHash('sha1').update(sig).digest('hex');
    const safeId = String(sourceId || 'song').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'song';
    return {
      key: hash,
      sourceId,
      file: path.resolve(file),
      size: st.size,
      mtimeMs: Math.floor(st.mtimeMs),
      format,
      dir: path.join(CACHE_DIR, `${safeId}-${hash.slice(0, 10)}-${format}`)
    };
  }

  function readCache(meta) {
    try {
      const manifestPath = path.join(meta.dir, 'manifest.json');
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (!m || m.version !== MODEL_VERSION || m.format !== meta.format || m.size !== meta.size || m.mtimeMs !== meta.mtimeMs || m.file !== meta.file) return null;
      const out = {};
      const ext = meta.format;
      for (const mode of MODES) {
        const f = path.join(meta.dir, `${mode}.${ext}`);
        if (!fs.existsSync(f)) return null;
        const sz = fs.statSync(f).size;
        if (sz < 128) return null;
        out[mode] = { path: f, size: sz, name: `${mode}.${ext}` };
      }
      return out;
    } catch { return null; }
  }

  function writeManifest(meta, files) {
    try {
      const manifest = {
        version: MODEL_VERSION,
        sourceId: meta.sourceId,
        file: meta.file,
        size: meta.size,
        mtimeMs: meta.mtimeMs,
        format: meta.format,
        savedAt: Date.now(),
        files: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, { name: v.name, size: v.size }]))
      };
      fs.writeFileSync(path.join(meta.dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
    } catch {}
  }

  function killChildTree(entry) {
    if (!entry || !entry.child) return;
    const child = entry.child;
    if (child.exitCode !== null) return;
    if (process.platform === 'win32') {
      try {
        const tk = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        tk.on('error', () => { try { child.kill(); } catch {} });
      } catch { try { child.kill(); } catch {} }
    } else {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} }
      setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, 2000).unref?.();
    }
  }

  function launch(job, meta, input, ffmpeg, maxSeconds) {
    const engine = getEngine();
    const override = options.commandOverride && options.commandOverride.command ? options.commandOverride : null;
    const command = override ? override.command : engine.python;
    const prefix = override && Array.isArray(override.args) ? override.args : ['-u', engine.script];
    const modelDir = override ? (engine.modelDir || DEFAULT_MODEL_DIR) : engine.modelDir;
    const threads = Math.max(1, Math.min(4, Number(process.env.LYRICLAB_SEPARATION_THREADS) || 4));
    const workdir = path.join(WORK_ROOT, `${String(meta.key).slice(0, 10)}-${String(job.id).slice(0, 8)}`);
    try { fs.rmSync(workdir, { recursive: true, force: true }); } catch {}
    const args = [
      ...prefix,
      '--input', input,
      '--outdir', workdir,
      '--ffmpeg', ffmpeg,
      '--model-dir', modelDir,
      '--format', job.format,
      '--threads', String(threads),
      '--max-seconds', String(maxSeconds || MAX_SECONDS)
    ];
    let child;
    try {
      child = spawn(command, args, {
        cwd: ROOT,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          PYTHONUTF8: '1',
          PYTHONUNBUFFERED: '1',
          TORCH_HOME: modelDir
        }
      });
    } catch (e) {
      failJob(job, '无法启动本地分离进程：' + (e && e.message ? e.message : e));
      runningByKey.delete(meta.key);
      return;
    }
    const entry = { child, cacheKey: meta.key, outdir: workdir };
    children.set(job.id, entry);
    let outBuf = '';
    let errBuf = '';
    let errTail = '';
    let workerError = '';
    let doneEvent = null;
    let lastTqdmUpdate = 0;

    child.stdout.on('data', chunk => {
      outBuf += chunk.toString('utf8');
      let idx;
      while ((idx = outBuf.indexOf('\n')) >= 0) {
        const line = outBuf.slice(0, idx).replace(/\r$/, '');
        outBuf = outBuf.slice(idx + 1);
        if (!line.startsWith('@@EVENT ')) continue;
        let ev;
        try { ev = JSON.parse(line.slice(8)); } catch { continue; }
        if (!ev || typeof ev !== 'object') continue;
        if (ev.type === 'stage') {
          job.stage = String(ev.text || job.stage || '');
          if (Number.isFinite(Number(ev.progress))) job.progress = Math.max(job.progress, Math.min(99, Math.round(Number(ev.progress))));
          schedulePersist();
        } else if (ev.type === 'progress') {
          if (Number.isFinite(Number(ev.progress))) job.progress = Math.max(job.progress, Math.min(99, Math.round(Number(ev.progress))));
          if (ev.text) job.stage = String(ev.text);
          schedulePersist();
        } else if (ev.type === 'done') {
          doneEvent = ev;
          job.progress = Math.max(job.progress, 99);
          job.stage = '正在收尾…';
          schedulePersist();
        } else if (ev.type === 'error') {
          workerError = String(ev.error || 'AI 分离失败');
        }
      }
    });

    child.stderr.on('data', chunk => {
      const s = chunk.toString('utf8');
      errBuf += s;
      errTail = (errTail + s).slice(-4000);
      // tqdm 进度条：\r 45%|████...| 8/16 [00:10<...]
      const re = /(\d{1,3})%\|/g;
      let m;
      while ((m = re.exec(s))) {
        const pct = Math.max(0, Math.min(100, Number(m[1])));
        const mapped = 18 + Math.round(pct * 0.78);
        if (mapped > job.progress) {
          job.progress = Math.min(96, mapped);
          job.stage = `AI 分离中 ${pct}%`;
          const now = Date.now();
          if (now - lastTqdmUpdate > 350) { lastTqdmUpdate = now; schedulePersist(); }
        }
      }
    });

    child.on('error', err => {
      children.delete(job.id);
      if (runningByKey.get(meta.key) === job.id) runningByKey.delete(meta.key);
      try { fs.rmSync(workdir, { recursive: true, force: true }); } catch {}
      if (job.status !== 'cancelled') failJob(job, '启动本地分离进程失败：' + (err && err.message ? err.message : err));
    });

    child.on('close', code => {
      children.delete(job.id);
      if (runningByKey.get(meta.key) === job.id) runningByKey.delete(meta.key);
      if (job.status === 'cancelled') {
        // 取消后清理未完成的半成品
        try { fs.rmSync(workdir, { recursive: true, force: true }); } catch {}
        persistNow();
        return;
      }
      if (job.status === 'failed') { try { fs.rmSync(workdir, { recursive: true, force: true }); } catch {} return; }
      if (code !== 0) {
        let msg = workerError || cleanText(errTail) || cleanText(errBuf) || ('本地分离进程退出码 ' + code);
        if (/No module named ['"]?(torch|demucs|torchaudio|soundfile)/i.test(msg)) {
          msg = '本地分离运行环境缺少依赖：' + msg;
        }
        try { fs.rmSync(workdir, { recursive: true, force: true }); } catch {}
        failJob(job, msg);
        return;
      }
      // 校验并把三轨文件从工作目录移入缓存目录（数据目录可能由 Node 写入，Python 只写工作目录）
      try {
        const files = {};
        const ext = job.format;
        fs.mkdirSync(meta.dir, { recursive: true });
        for (const mode of MODES) {
          const src = path.join(workdir, `${mode}.${ext}`);
          if (!fs.existsSync(src) || fs.statSync(src).size < 128) {
            throw new Error(`分离结果不完整，缺少 ${MODE_LABELS[mode]} 文件`);
          }
          const dst = path.join(meta.dir, `${mode}.${ext}`);
          try {
            fs.renameSync(src, dst);
          } catch (e) {
            if (e && e.code === 'EXDEV') { fs.copyFileSync(src, dst); fs.unlinkSync(src); }
            else throw e;
          }
          const sz = fs.statSync(dst).size;
          if (sz < 128) throw new Error(`分离结果不完整，${MODE_LABELS[mode]} 文件为空`);
          files[mode] = { path: dst, size: sz, name: `${mode}.${ext}` };
        }
        job.files = files;
        job.file = defaultFile(job);
        job.status = 'done';
        job.progress = 100;
        job.cached = false;
        const sec = doneEvent && Number(doneEvent.seconds);
        job.stage = sec ? `完成（耗时 ${sec} 秒）` : '完成';
        job.finishedAt = Date.now();
        writeManifest(meta, files);
        persistNow();
      } catch (e) {
        try { fs.rmSync(meta.dir, { recursive: true, force: true }); } catch {}
        failJob(job, (e && e.message) || '保存分离结果失败');
      } finally {
        try { fs.rmSync(workdir, { recursive: true, force: true }); } catch {}
      }
    });
  }

  function start(input = {}) {
    const songId = String(input.id || '');
    const name = String(input.name || (input.file ? path.basename(input.file) : '未命名'));
    const file = input.file ? path.resolve(String(input.file)) : '';
    const mode = MODES.includes(input.mode) ? input.mode : 'instrumental';
    const format = FORMATS.includes(input.format) ? input.format : 'mp3';
    const ffmpeg = input.ffmpeg ? String(input.ffmpeg) : '';
    if (!file || !fs.existsSync(file)) throw new Error('音频文件不存在');
    if (!ffmpeg || !fs.existsSync(ffmpeg)) throw new Error('找不到 ffmpeg');
    const override = options.commandOverride && options.commandOverride.command;
    if (!override) {
      const engine = getEngine();
      if (!engine.available) throw new Error(engine.error || '本地 AI 分离环境不可用');
    }
    let meta;
    try { meta = cacheKeyFor(songId, file, format); } catch (e) { throw new Error('无法读取音频文件：' + (e && e.message ? e.message : e)); }

    const existingId = runningByKey.get(meta.key);
    if (existingId) {
      const existing = jobs.get(existingId);
      if (existing && (existing.status === 'running' || existing.status === 'queued')) return snapshot(existing);
      throw new Error('上一分离任务正在取消，请稍后再试');
    }

    const cachedFiles = readCache(meta);
    if (cachedFiles) {
      const now = Date.now();
      const job = {
        id: crypto.randomUUID(), sourceId: songId, name, mode, format,
        status: 'done', progress: 100, stage: '已复用本机缓存', cached: true,
        error: null, createdAt: now, finishedAt: now, outdir: meta.dir, files: cachedFiles,
        engine: ENGINE_LABEL
      };
      job.file = defaultFile(job);
      jobs.set(job.id, job);
      persistNow();
      return snapshot(job);
    }

    const job = {
      id: crypto.randomUUID(), sourceId: songId, name, mode, format,
      status: 'running', progress: 0, stage: '准备中…', cached: false,
      error: null, createdAt: Date.now(), finishedAt: 0, outdir: meta.dir, files: {},
      engine: ENGINE_LABEL
    };
    jobs.set(job.id, job);
    runningByKey.set(meta.key, job.id);
    persistNow();
    launch(job, meta, file, ffmpeg, Number(input.maxSeconds) || MAX_SECONDS);
    return snapshot(job);
  }

  function get(id) {
    return snapshot(jobs.get(String(id || '')));
  }

  function list() {
    return [...jobs.values()]
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .slice(0, 60)
      .map(snapshot);
  }

  function fileFor(id, mode) {
    const job = jobs.get(String(id || ''));
    if (!job) return '';
    const pref = MODES.includes(mode) ? mode : (MODES.includes(job.mode) ? job.mode : 'vocal');
    const order = [pref, 'vocal', 'instrumental', 'drums'];
    for (const m of order) {
      const f = job.files && job.files[m];
      if (f && f.path) return f.path;
    }
    return '';
  }

  function cancel(id) {
    const job = jobs.get(String(id || ''));
    if (!job) return null;
    if (job.status !== 'running' && job.status !== 'queued') return snapshot(job);
    job.status = 'cancelled';
    job.stage = '已取消';
    job.finishedAt = Date.now();
    job.error = null;
    schedulePersist();
    const entry = children.get(job.id);
    if (entry) killChildTree(entry);
    return snapshot(job);
  }

  function closeAll() {
    for (const [, entry] of children) killChildTree(entry);
  }

  return {
    DIR, CACHE_DIR, MODES, MODE_LABELS, FORMATS, MODEL_NAME, MODEL_VERSION,
    start, get, list, fileFor, cancel, engine: publicEngine, closeAll
  };
}

module.exports = { makeSeparator, getEngine, pythonCandidates, MODES, MODE_LABELS, FORMATS, MODEL_NAME, MODEL_VERSION, MODEL_FILE };