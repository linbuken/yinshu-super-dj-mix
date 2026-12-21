'use strict';
// 音术 3.0.4 · DJ 一键自动串烧工坊独立路由模块（挂载于 /api/live/medley/*）
// 严格遵循本机安全边界与 apiToken 鉴权，绝不干扰现场打碟、2.0.6 歌词过滤、双轨切歌与既有缓存。

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { createMedleyAnalyzer } = require('./medley-analyzer304.cjs');
const { buildMedleyPlan, recommendSongOrder } = require('./medley-planner304.cjs');
const { renderAuditionSeam, renderPointPreview, renderTimelineWindow, renderFullMedley, buildMergedMedleyLyrics, buildDecodeAudioFilter, buildMidRampFilterComplex } = require('./medley-dsp304.cjs');

const AUDIO_VIDEO_EXTS = new Set(['.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.aiff', '.aif', '.mp4', '.mov', '.m4v', '.webm']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi']);
const MAX_SONGS = 30;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

const SCENE_PRESETS = [
  {
    id: 'club_bigwave',
    name: '夜店炸场大波形',
    badge: '最推荐',
    desc: '统一锁 BPM · 8 小节低频交换 · 自动补拍 · -7.5 LUFS 夜店大波形母带',
    options: { tempoMode: 'global', condense: false, loudnessMode: 'club', autoLoopExtend: true, addRiserFx: true }
  },
  {
    id: 'ktv_chorus',
    name: '包厢 K 歌高潮串',
    badge: '高潮精华',
    desc: '自动精简每首只留副歌精华 · 死守唱词绝不切句 · 进门秒合唱',
    options: { tempoMode: 'global', condense: true, loudnessMode: 'club', autoLoopExtend: true, addRiserFx: true }
  },
  {
    id: 'car_cruise',
    name: '车载 / 慢摇连播',
    badge: '全曲顺滑',
    desc: '保留完整原曲结构 · 谐波调性排歌 · 自然动态响度 · 久听不累',
    options: { tempoMode: 'global', condense: false, loudnessMode: 'median', autoLoopExtend: true, addRiserFx: false }
  },
  {
    id: 'mashup_free',
    name: '跨曲风自由混搭',
    badge: '原速不失真',
    desc: '每首按原速播放 · 速度差超 8% 自动节拍回声收尾 · 粤语/说唱/电音通吃',
    options: { tempoMode: 'perSong', condense: false, loudnessMode: 'median', autoLoopExtend: true, addRiserFx: false }
  }
];

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let len = 0;
    req.on('data', c => {
      len += c.length;
      if (len > MAX_BODY_BYTES) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('JSON 格式错误')); }
    });
    req.on('error', reject);
  });
}

function scanMediaFolder(folderPath, maxCount = 80) {
  const abs = path.resolve(String(folderPath || ''));
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    throw new Error('文件夹不存在或无权限访问');
  }
  const results = [];
  const entries = fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  for (const entry of entries) {
    if (results.length >= maxCount) break;
    if (entry.name.startsWith('.') || entry.name.startsWith('._')) continue;
    const full = path.join(abs, entry.name);
    if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (AUDIO_VIDEO_EXTS.has(ext)) {
        try {
          const st = fs.statSync(full);
          results.push({ path: full, fileName: entry.name, sizeBytes: st.size, ext });
        } catch {}
      }
    }
  }
  return results;
}

function listCidongCachedSongs(liveLyricsDirs, maxCount = 120) {
  const found = [];
  const seen = new Set();
  for (const dir of liveLyricsDirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    let names;
    try { names = fs.readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (found.length >= maxCount) break;
      if (!name.endsWith('.json') || name.startsWith('._')) continue;
      if (!/^(?:content-|mp3-media-v1-|wav-media-v1-)/i.test(name)) continue;
      const full = path.join(dir, name);
      try {
        const st = fs.lstatSync(full);
        if (!st.isFile() || st.size > 4 * 1024 * 1024) continue;
        const data = JSON.parse(fs.readFileSync(full, 'utf8'));
        const filePath = (data.source && data.source.file) || data.file || '';
        if (!filePath || seen.has(filePath) || !fs.existsSync(filePath)) continue;
        const ext = path.extname(filePath).toLowerCase();
        if (!AUDIO_VIDEO_EXTS.has(ext)) continue;
        const lines = Array.isArray(data.lines) ? data.lines : (Array.isArray(data.lyrics) ? data.lyrics : []);
        if (lines.length < 2) continue;
        seen.add(filePath);
        found.push({
          path: filePath,
          fileName: path.basename(filePath),
          title: (data.source && data.source.title) || data.title || path.basename(filePath, ext),
          lyricsCount: lines.length,
          updatedAt: st.mtimeMs
        });
      } catch {}
    }
  }
  found.sort((a, b) => b.updatedAt - a.updatedAt);
  return found;
}

// 本机原生文件夹/音频文件选择器（macOS 用 osascript，Windows 用 PowerShell，零第三方依赖）
function pickNativePath(mode = 'files') {
  return new Promise((resolve, reject) => {
    if (process.platform === 'darwin') {
      const script = mode === 'folder'
        ? 'activate\nPOSIX path of (choose folder with prompt "选择包含舞曲的文件夹")'
        : mode === 'video_single'
          ? 'activate\nPOSIX path of (choose file with prompt "选择串烧视频画面素材" of type {"public.movie"})'
          : mode === 'audio_single'
            ? 'activate\nPOSIX path of (choose file with prompt "选择 DJ 语音报幕/水印音频" of type {"public.audio", "public.movie"})'
            : 'activate\nset fs to (choose file with prompt "选择要串烧的舞曲（可按 Command 多选）" of type {"public.audio", "public.movie"} with multiple selections allowed)\nset out to ""\nrepeat with f in fs\nset out to out & (POSIX path of f) & linefeed\nend repeat\nreturn out';
      const child = spawn('osascript', ['-e', script], { windowsHide: true });
      const out = [];
      const err = [];
      child.stdout.on('data', c => out.push(c));
      child.stderr.on('data', c => err.push(c));
      child.on('error', reject);
      child.on('close', code => {
        if (code !== 0) {
          const msg = Buffer.concat(err).toString('utf8').trim();
          if (/cancel|-128/i.test(msg)) return resolve({ cancelled: true, paths: [] });
          return reject(new Error(msg ? `无法打开系统选择窗口：${msg.slice(0, 120)}` : '无法打开系统选择窗口'));
        }
        const paths = Buffer.concat(out).toString('utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        resolve({ cancelled: false, paths });
      });
      return;
    }
    if (process.platform === 'win32') {
      const utf8Head = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $top = New-Object System.Windows.Forms.Form; $top.TopMost = $true; `;
      const ps = mode === 'folder'
        ? `${utf8Head}$d = New-Object System.Windows.Forms.FolderBrowserDialog; if($d.ShowDialog($top) -eq "OK"){ Write-Output $d.SelectedPath }; $top.Dispose()`
        : mode === 'video_single'
          ? `${utf8Head}$d = New-Object System.Windows.Forms.OpenFileDialog; $d.Multiselect = $false; $d.Filter = "Video|*.mp4;*.mov;*.m4v;*.webm;*.mkv;*.avi|All|*.*"; if($d.ShowDialog($top) -eq "OK"){ Write-Output $d.FileName }; $top.Dispose()`
          : `${utf8Head}$d = New-Object System.Windows.Forms.OpenFileDialog; $d.Multiselect = $${mode === 'files' ? 'true' : 'false'}; $d.Filter = "Audio/Video|*.mp3;*.wav;*.flac;*.m4a;*.aac;*.ogg;*.mp4;*.mov|All|*.*"; if($d.ShowDialog($top) -eq "OK"){ $d.FileNames | ForEach-Object { Write-Output $_ } }; $top.Dispose()`;
      const child = spawn('powershell', ['-NoProfile', '-STA', '-Command', ps], { windowsHide: true });
      const out = [];
      child.stdout.on('data', c => out.push(c));
      child.on('error', reject);
      child.on('close', () => {
        const paths = Buffer.concat(out).toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        resolve({ cancelled: paths.length === 0, paths });
      });
      return;
    }
    resolve({ cancelled: true, paths: [] });
  });
}

function revealInFileManager(targetPath) {
  const abs = path.resolve(String(targetPath || ''));
  if (!fs.existsSync(abs)) return false;
  if (process.platform === 'darwin') {
    const isDir = fs.statSync(abs).isDirectory();
    spawn('open', isDir ? [abs] : ['-R', abs], { detached: true, stdio: 'ignore' }).unref();
    return true;
  }
  if (process.platform === 'win32') {
    const isDir = fs.statSync(abs).isDirectory();
    spawn('explorer.exe', isDir ? ['"' + abs + '"'] : ['/select,"' + abs + '"'], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
    return true;
  }
  return false;
}

function createMedleyStudio304({ outputDir, ffmpegBin, ffprobeBin, liveLyricsDirs = [], apiToken, reply, resolveAsset, getSearchRoots, getLibrarySongs = null, getVideoMaterials = null, medleyAi = null, diagnosticsLog = null, trackChild = null }) {
  const aiJobs = new Map();
  const baseCacheDir = path.join(outputDir, '.medley-cache');
  const analysisCacheDir = path.join(baseCacheDir, 'analysis');
  const auditionDir = path.join(baseCacheDir, 'audition');
  const projectsDir = path.join(baseCacheDir, 'projects');
  const defaultExportDir = path.join(outputDir, '自动串烧成品');
  const diagLogFile = path.join(outputDir, '.diagnostics', 'medley-errors.jsonl');

  function recordMedleyError(stage, filePath, err) {
    try {
      fs.mkdirSync(path.dirname(diagLogFile), { recursive: true });
      const rawMsg = err && err.message ? String(err.message) : String(err || '未知错误');
      const entry = {
        at: new Date().toISOString(),
        stage: String(stage || 'analyze'),
        fileName: filePath ? path.basename(String(filePath)) : '',
        ext: filePath ? path.extname(String(filePath)).toLowerCase() : '',
        code: err && (err.code !== undefined ? err.code : err.exitCode) !== undefined ? String(err.code !== undefined ? err.code : err.exitCode) : '',
        error: rawMsg.replace(/\/Users\/[^/\s]+/g, '/Users/<user>').replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, 'C:\\Users\\<user>').slice(0, 320)
      };
      fs.appendFileSync(diagLogFile, JSON.stringify(entry) + '\n', 'utf8');
      if (typeof diagnosticsLog === 'function') diagnosticsLog('medley-error', entry);
    } catch {}
  }

  for (const d of [analysisCacheDir, auditionDir, projectsDir, defaultExportDir]) {
    fs.mkdirSync(d, { recursive: true });
  }

  const primaryLyricsDir = liveLyricsDirs[0] || path.join(outputDir, '.live-lyrics');
  const analyzer = createMedleyAnalyzer({
    ffmpegBin,
    ffprobeBin,
    cacheDir: analysisCacheDir,
    liveLyricsDirs
  });

  // 内存中的试听音频缓存与导出任务表
  const auditions = new Map();
  const exportJobs = new Map();
  const analyzedPaths = new Set();
  const rawAudioCacheDir = path.join(baseCacheDir, 'raw-web');
  const inFlightRawAudio = new Map();
  const activeRawAudioReads = new Map();
  fs.mkdirSync(rawAudioCacheDir, { recursive: true });

  function retainRawAudioRead(filePath) {
    if (!filePath) return;
    activeRawAudioReads.set(filePath, (activeRawAudioReads.get(filePath) || 0) + 1);
  }

  function releaseRawAudioRead(filePath) {
    if (!filePath) return;
    const next = (activeRawAudioReads.get(filePath) || 0) - 1;
    if (next > 0) activeRawAudioReads.set(filePath, next);
    else activeRawAudioReads.delete(filePath);
  }

  function pruneRawAudioCache(maxFiles = 12) {
    try {
      const entries = fs.readdirSync(rawAudioCacheDir)
        .filter(n => !n.startsWith('._') && !n.includes('.tmp.'))
        .map(n => {
          const full = path.join(rawAudioCacheDir, n);
          try {
            const st = fs.statSync(full);
            return { full, mtimeMs: st.mtimeMs };
          } catch { return null; }
        })
        .filter(Boolean)
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (let i = maxFiles; i < entries.length; i++) {
        if ((activeRawAudioReads.get(entries[i].full) || 0) > 0) continue;
        try { fs.unlinkSync(entries[i].full); } catch {}
      }
    } catch {}
  }

  function cleanOldAuditions() {
    if (auditions.size <= 24) return;
    const keys = Array.from(auditions.keys());
    for (let i = 0; i < keys.length - 18; i++) {
      const rec = auditions.get(keys[i]);
      auditions.delete(keys[i]);
      if (rec && rec.file && fs.existsSync(rec.file)) {
        try { fs.unlinkSync(rec.file); } catch {}
      }
    }
  }

  function checkToken(req, res) {
    if (!apiToken) return true;
    const hdr = req.headers['x-fanyu-token'] || '';
    if (hdr !== apiToken) {
      reply(res, 403, { error: '本机接口令牌无效，请刷新页面重试' });
      return false;
    }
    return true;
  }

  function listSavedProjects() {
    const items = [];
    try {
      for (const name of fs.readdirSync(projectsDir)) {
        if (!name.endsWith('.json') || name.startsWith('._')) continue;
        const full = path.join(projectsDir, name);
        const st = fs.statSync(full);
        const data = JSON.parse(fs.readFileSync(full, 'utf8'));
        items.push({
          id: name.replace(/\.json$/, ''),
          name: data.name || name.replace(/\.json$/, ''),
          songCount: Array.isArray(data.songs) ? data.songs.length : 0,
          updatedAt: data.updatedAt || st.mtimeMs
        });
      }
    } catch {}
    items.sort((a, b) => b.updatedAt - a.updatedAt);
    return items.slice(0, 30);
  }

  return {
    analyzer,
    async handle(req, res, urlObj) {
      const pathname = typeof urlObj === 'string' ? urlObj : urlObj.pathname;
      const searchParams = typeof urlObj === 'string' ? new URLSearchParams() : urlObj.searchParams;

      // 1. GET /api/live/medley/state — 返回场景预设、默认目录、已存工程与快捷搜索目录
      if (req.method === 'GET' && pathname === '/api/live/medley/state') {
        let searchRoots = [];
        try { searchRoots = typeof getSearchRoots === 'function' ? (getSearchRoots() || []) : []; } catch {}
        reply(res, 200, {
          ok: true,
          version: '3.0.4',
          maxSongs: MAX_SONGS,
          presets: SCENE_PRESETS,
          defaultExportDir,
          searchRoots,
          savedProjects: listSavedProjects()
        });
        return true;
      }

      // 2. GET /api/live/medley/library-songs — 列出曲库歌曲（本机桥接本软件曲库；无桥接时回退读取音术缓存）
      if (req.method === 'GET' && pathname === '/api/live/medley/library-songs') {
        if (typeof getLibrarySongs === 'function') {
          let songs = [];
          try { songs = getLibrarySongs() || []; } catch {}
          reply(res, 200, { ok: true, songs });
          return true;
        }
        const songs = listCidongCachedSongs(liveLyricsDirs, 150);
        reply(res, 200, { ok: true, songs });
        return true;
      }

      // 2b. GET /api/live/medley/video-materials — 返回可用于串烧视频导出的本地视频素材（含本机路径，免费/已购）
      if (req.method === 'GET' && pathname === '/api/live/medley/video-materials') {
        let items = [];
        try { items = typeof getVideoMaterials === 'function' ? (getVideoMaterials() || []) : []; } catch {}
        reply(res, 200, { ok: true, materials: items });
        return true;
      }

      // 2c. 本地 AI 辅助状态 / 分析任务
      if (req.method === 'GET' && pathname === '/api/live/medley/ai-status') {
        if (!medleyAi || typeof medleyAi.status !== 'function') {
          reply(res, 200, { ok: true, available: false, ready: false, label: '本地 AI 辅助', error: '未启用本地 AI 辅助', capabilities: {}, features: [] });
        } else {
          reply(res, 200, { ok: true, ...medleyAi.status() });
        }
        return true;
      }
      if (req.method === 'POST' && pathname === '/api/live/medley/ai/enhance') {
        if (!medleyAi || typeof medleyAi.analyzeSong !== 'function') {
          reply(res, 503, { error: '本地 AI 辅助未就绪' });
          return true;
        }
        const body = await readJsonBody(req);
        const list = Array.isArray(body.songs) ? body.songs : [];
        const paths = [];
        for (const item of list) {
          const p = String(item && item.path ? item.path : item || '').trim();
          if (p && fs.existsSync(p) && !paths.some(x => x.toLowerCase() === p.toLowerCase())) paths.push(p);
        }
        if (!paths.length) {
          reply(res, 400, { error: '请先加载歌曲并选择存在的音频文件' });
          return true;
        }
        // 清理过期任务
        const now = Date.now();
        for (const [k, v] of aiJobs) {
          if (v.finishedAt && now - v.finishedAt > 30 * 60 * 1000) aiJobs.delete(k);
        }
        const jobId = crypto.randomBytes(8).toString('hex');
        const job = {
          id: jobId, status: 'running', total: paths.length, current: 0, index: 0,
          stage: '准备 AI 分析…', progress: 0, percent: 0, error: '', results: [],
          startedAt: now, finishedAt: 0, currentPath: ''
        };
        aiJobs.set(jobId, job);
        reply(res, 200, { ok: true, jobId, total: paths.length });
        (async () => {
          try {
            for (let i = 0; i < paths.length; i++) {
              const p = paths[i];
              job.index = i; job.current = i + 1; job.currentPath = p;
              job.stage = `第 ${i + 1}/${paths.length} 首：准备 AI 分析…`;
              job.percent = Math.round((i / paths.length) * 100);
              job.progress = 0;
              const r = await medleyAi.analyzeSong(p, {
                onProgress: ev => {
                  if (!ev) return;
                  if (ev.type === 'stage') {
                    job.stage = `第 ${i + 1}/${paths.length} 首：${ev.text || 'AI 分析中…'}`;
                    job.progress = Number(ev.progress) || 0;
                  } else if (ev.type === 'done') {
                    job.stage = `第 ${i + 1}/${paths.length} 首：分析完成`;
                    job.progress = 100;
                  }
                  job.percent = Math.max(job.percent, Math.min(99, Math.round(((i + job.progress / 100) / paths.length) * 100)));
                }
              }).catch(err => {
                // 单首失败不阻断整批，返回带 error 的占位结果
                return { ok: false, input: p, error: err && err.message ? err.message : String(err), warnings: [] };
              });
              job.results.push(r);
              job.percent = Math.round(((i + 1) / paths.length) * 100);
            }
            job.status = 'done';
            job.stage = 'AI 分析完成';
            job.percent = 100;
            job.finishedAt = Date.now();
          } catch (err) {
            job.status = 'error';
            job.error = err && err.message ? err.message : String(err);
            job.finishedAt = Date.now();
          }
        })();
        return true;
      }
      if (req.method === 'GET' && pathname === '/api/live/medley/ai/job') {
        const id = String(searchParams.get('id') || '');
        const job = aiJobs.get(id);
        if (!job) {
          reply(res, 404, { error: 'AI 分析任务不存在或已过期' });
          return true;
        }
        const payload = {
          ok: true, jobId: job.id, status: job.status, total: job.total, current: job.current,
          stage: job.stage, progress: job.progress, percent: job.percent, error: job.error,
          currentPath: job.currentPath || ''
        };
        if (job.status === 'done') payload.results = job.results;
        reply(res, 200, payload);
        return true;
      }

      // 3b. GET /api/live/medley/raw-audio — 供前端 WebAudio 零延迟实时连播混音引擎直接加载单曲音频
      // 支持可选 tempoRatio + pitchSemitones 参数：开启保调变速/移调时由 FFmpeg 0.5 秒极速生成保调 WAV 缓存，确保试听与导出 100% 一致！
      if (req.method === 'GET' && pathname === '/api/live/medley/raw-audio') {
        if (!checkToken(req, res)) return true;
        try {
          const reqPath = String(searchParams.get('path') || '');
          const abs = reqPath ? path.resolve(reqPath) : '';
          const ext = path.extname(abs).toLowerCase();
          let absStat = null;
          try { if (abs) absStat = fs.statSync(abs); } catch {}
          if (!abs || !AUDIO_VIDEO_EXTS.has(ext) || !absStat || !absStat.isFile()) {
            reply(res, 404, { error: '找不到音频文件' });
            return true;
          }
          const rawRatio = Number(searchParams.get('tempoRatio'));
          const tempoRatio = (Number.isFinite(rawRatio) && rawRatio >= 0.5 && rawRatio <= 2.0) ? rawRatio : 1.0;
          const rawPitch = Math.round(Number(searchParams.get('pitchSemitones')) || 0);
          const pitchSemitones = Math.max(-2, Math.min(2, rawPitch));
          const preservePitch = searchParams.get('preservePitch') !== '0';
          const midRampParam = String(searchParams.get('midRamp') || '').trim();
          let midRampCfg = null;
          if (midRampParam) {
            const mp = midRampParam.split(',').map(Number);
            if (mp.length === 4 && mp.every(Number.isFinite) && mp[1] > mp[0] + 0.4 && mp[2] >= 0.5 && mp[2] <= 2.0 && mp[3] >= 0.5 && mp[3] <= 2.0) {
              midRampCfg = { startSrcSec: mp[0], endSrcSec: mp[1], inRatio: mp[2], outRatio: mp[3] };
            }
          }
          const needKeyLockRender = !!midRampCfg || Math.abs(tempoRatio - 1.0) >= 0.0005 || pitchSemitones !== 0;
          const needWavNormalize = needKeyLockRender || ext !== '.wav';

          let servePath = abs;
          let mime = 'audio/wav';
          let retainedPath = '';
          let readReleased = false;
          const releaseReadOnce = () => {
            if (!readReleased && retainedPath) {
              readReleased = true;
              releaseRawAudioRead(retainedPath);
            }
          };
          if (needWavNormalize) {
            const mrSig = midRampCfg ? `|mr=${midRampCfg.startSrcSec.toFixed(2)},${midRampCfg.endSrcSec.toFixed(2)},${midRampCfg.inRatio.toFixed(4)},${midRampCfg.outRatio.toFixed(4)}` : '';
            const key = crypto.createHash('sha1').update(`${abs}|${absStat.size}|${Math.floor(absStat.mtimeMs)}|r=${tempoRatio.toFixed(4)}|p=${pitchSemitones}|pp=${preservePitch ? 1 : 0}${mrSig}`).digest('hex');
            const cachedWav = path.join(rawAudioCacheDir, `pcm_${key}.wav`);
            retainRawAudioRead(cachedWav);
            retainedPath = cachedWav;
            if (!fs.existsSync(cachedWav)) {
              let job = inFlightRawAudio.get(key);
              if (!job) {
                const tmpWav = `${cachedWav}.tmp.${process.pid}.${Date.now()}.wav`;
                const ffArgs = ['-y', '-v', 'error', '-nostdin', '-i', abs, '-vn', '-sn', '-dn'];
                if (midRampCfg) {
                  const fc = buildMidRampFilterComplex({
                    startSrcSec: midRampCfg.startSrcSec,
                    endSrcSec: midRampCfg.endSrcSec,
                    inRatio: midRampCfg.inRatio,
                    outRatio: midRampCfg.outRatio,
                    pitchSemitones,
                    preservePitch,
                    gainDb: 0,
                    offsetSrcSec: 0
                  });
                  ffArgs.push('-filter_complex', fc, '-map', '[out]');
                } else {
                  const af = needKeyLockRender ? buildDecodeAudioFilter(tempoRatio, pitchSemitones, preservePitch) : '';
                  if (af) ffArgs.push('-af', af);
                }
                ffArgs.push('-ac', '2', '-ar', '44100', '-c:a', 'pcm_s16le', tmpWav);
                job = new Promise((resolve, reject) => {
                  const cp = spawn(ffmpegBin, ffArgs, { windowsHide: true });
                  if (typeof trackChild === 'function') { try { trackChild(cp); } catch {} }
                  cp.on('error', reject);
                  cp.on('close', code => {
                    if (code === 0 && fs.existsSync(tmpWav)) {
                      try { fs.renameSync(tmpWav, cachedWav); } catch {}
                      pruneRawAudioCache(16);
                      resolve();
                    } else {
                      try { if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav); } catch {}
                      reject(new Error('音频标准化解码失败'));
                    }
                  });
                }).finally(() => { inFlightRawAudio.delete(key); });
                inFlightRawAudio.set(key, job);
              }
              try {
                await job;
              } catch (decErr) {
                releaseReadOnce();
                reply(res, 500, { error: decErr?.message || '音频解码失败' });
                return true;
              }
            } else {
              try { fs.utimesSync(cachedWav, new Date(), new Date()); } catch {}
            }
            servePath = cachedWav;
            mime = 'audio/wav';
          }
          let st;
          try {
            st = fs.statSync(servePath);
          } catch (statErr) {
            releaseReadOnce();
            throw statErr;
          }
          res.writeHead(200, {
            'Content-Type': mime,
            'Content-Length': st.size,
            'Cache-Control': 'private, max-age=3600'
          });
          const stream = fs.createReadStream(servePath);
          stream.on('error', () => { releaseReadOnce(); try { res.destroy(); } catch {} });
          stream.on('close', releaseReadOnce);
          res.on('close', () => { releaseReadOnce(); try { stream.destroy(); } catch {} });
          stream.pipe(res);
          return true;
        } catch (err) {
          reply(res, 500, { error: err?.message || '读取音频失败' });
          return true;
        }
      }

      // 3. GET /api/live/medley/audition/<id>.wav — 流式播放单缝试听 WAV（支持 Range 拖动）
      if (req.method === 'GET' && pathname.startsWith('/api/live/medley/audition/')) {
        const id = path.basename(pathname).replace(/\.wav$/i, '');
        const rec = auditions.get(id);
        if (!rec || !fs.existsSync(rec.file)) {
          reply(res, 404, { error: '试听片段已过期，请重新点击试听' });
          return true;
        }
        const stat = fs.statSync(rec.file);
        const range = req.headers.range;
        const pipeSafe = (stream) => {
          stream.on('error', () => { if (!res.destroyed) res.destroy(); });
          res.on('close', () => { if (!stream.destroyed) stream.destroy(); });
          stream.pipe(res);
        };
        if (range) {
          const m = /bytes=(\d+)-(\d*)/.exec(range);
          const start = m ? Number(m[1]) : 0;
          const end = m && m[2] ? Math.min(stat.size - 1, Number(m[2])) : stat.size - 1;
          if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= stat.size || start > end) {
            res.writeHead(416, { 'Content-Range': `bytes */${stat.size}`, 'Cache-Control': 'no-store' });
            res.end();
            return true;
          }
          res.writeHead(206, {
            'Content-Type': 'audio/wav',
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': Math.max(0, end - start + 1),
            'Cache-Control': 'no-store'
          });
          pipeSafe(fs.createReadStream(rec.file, { start, end }));
        } else {
          res.writeHead(200, {
            'Content-Type': 'audio/wav',
            'Content-Length': stat.size,
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'no-store'
          });
          pipeSafe(fs.createReadStream(rec.file));
        }
        return true;
      }

      // 4. GET /api/live/medley/export-status — 查询导出进度
      if (req.method === 'GET' && pathname === '/api/live/medley/export-status') {
        const jobId = searchParams.get('jobId') || '';
        const job = exportJobs.get(jobId);
        if (!job) { reply(res, 404, { error: '未找到导出任务' }); return true; }
        reply(res, 200, {
          ok: true,
          jobId,
          status: job.status,
          percent: job.percent,
          stage: job.stage,
          error: job.error || '',
          result: job.result || null
        });
        return true;
      }

      // 以下写/执行操作均需要本机令牌鉴权
      if (req.method !== 'POST') return false;
      if (!checkToken(req, res)) return true;

      // 5. POST /api/live/medley/pick — 拉起系统原生选文件/选文件夹窗
      if (pathname === '/api/live/medley/pick') {
        try {
          const body = await readJsonBody(req);
          const mode = body.mode === 'folder' ? 'folder' : (body.mode === 'video_single' ? 'video_single' : (body.mode === 'audio_single' ? 'audio_single' : 'files'));
          const picked = await pickNativePath(mode);
          if (picked.cancelled) {
            reply(res, 200, { ok: true, cancelled: true, files: [], folder: '' });
            return true;
          }
          if (mode === 'folder' && picked.paths[0]) {
            const files = scanMediaFolder(picked.paths[0], MAX_SONGS);
            reply(res, 200, { ok: true, cancelled: false, folder: picked.paths[0], files });
            return true;
          }
          const allowedExts = mode === 'video_single' ? VIDEO_EXTS : AUDIO_VIDEO_EXTS;
          const files = picked.paths
            .filter(p => fs.existsSync(p) && fs.statSync(p).isFile())
            .filter(p => allowedExts.has(path.extname(p).toLowerCase()))
            .map(p => ({ path: p, fileName: path.basename(p), sizeBytes: fs.statSync(p).size }));
          reply(res, 200, { ok: true, cancelled: false, files });
          return true;
        } catch (err) {
          reply(res, 400, { error: err && err.message ? err.message : '打开系统窗口失败' });
          return true;
        }
      }

      // 6. POST /api/live/medley/scan-folder — 扫描指定目录内所有舞曲
      if (pathname === '/api/live/medley/scan-folder') {
        try {
          const body = await readJsonBody(req);
          const files = scanMediaFolder(body.folderPath, Number(body.limit) || MAX_SONGS);
          reply(res, 200, { ok: true, folder: path.resolve(String(body.folderPath || '')), files });
          return true;
        } catch (err) {
          reply(res, 400, { error: err && err.message ? err.message : '扫描目录失败' });
          return true;
        }
      }

      // 7. POST /api/live/medley/analyze — 批量声学体检（支持直接 paths 或拖拽/原生选择传来的 assetIds）
      if (pathname === '/api/live/medley/analyze') {
        try {
          const body = await readJsonBody(req);
          const collected = [];
          const seenPaths = new Set();
          const pushPath = p => {
            if (!p || typeof p !== 'string') return;
            const ext = path.extname(p).toLowerCase();
            if (!AUDIO_VIDEO_EXTS.has(ext)) return;
            if (!seenPaths.has(p) && collected.length < MAX_SONGS) {
              seenPaths.add(p);
              collected.push(p);
            }
          };
          if (Array.isArray(body.paths)) {
            for (const p of body.paths) pushPath(p);
          }
          if (Array.isArray(body.assetIds) && typeof resolveAsset === 'function') {
            for (const id of body.assetIds) {
              const info = resolveAsset(id);
              if (info && info.path) pushPath(info.path);
            }
          }
          const rawPaths = collected;
          if (!rawPaths.length) { reply(res, 400, { error: '请拖入或选择支持的舞曲文件（MP3 / WAV / FLAC / M4A / MP4）' }); return true; }
          const songs = [];
          const errors = [];
          for (const p of rawPaths) {
            try {
              const analysis = await analyzer.analyzeSong(p, { force: body.force === true });
              analyzedPaths.add(analysis.path);
              songs.push({
                id: crypto.createHash('sha1').update(`${analysis.path}|${Date.now()}|${Math.random()}`).digest('hex').slice(0, 12),
                path: analysis.path,
                fileName: analysis.fileName,
                title: analysis.title,
                artist: analysis.artist,
                bpmMultiplier: 1,
                gridOffsetMs: 0,
                pitchSemitones: 0,
                gainDb: 0,
                loopIntroBars: 0,
                loopOutroBars: 0,
                analysis
              });
            } catch (e) {
              const errMsg = e && e.message ? e.message : '分析失败';
              recordMedleyError('analyze', p, e);
              errors.push({ path: p, fileName: path.basename(String(p || '')), error: errMsg });
            }
          }
          reply(res, 200, { ok: true, songs, errors });
          return true;
        } catch (err) {
          reply(res, 400, { error: err && err.message ? err.message : '歌曲分析失败' });
          return true;
        }
      }

      // 8. POST /api/live/medley/plan — 智能排歌（可选）+ 编排全接缝方案 + 排雷体检摘要
      if (pathname === '/api/live/medley/plan') {
        try {
          const body = await readJsonBody(req);
          let songs = Array.isArray(body.songs) ? body.songs.slice(0, MAX_SONGS) : [];
          if (body.recommendOrder === true && songs.length >= 3) {
            songs = recommendSongOrder(songs);
          }
          const plan = buildMedleyPlan(songs, body.options || {}, Array.isArray(body.transitions) ? body.transitions : []);
          // 生成一键排雷体检灯数据
          const unstableSongs = plan.songs.filter(s => !s.stable).map(s => s.title);
          const clashTransitions = plan.transitions
            .filter(t => t.camelot && t.camelot.level === 'clash')
            .map(t => ({ index: t.index, leftTitle: t.leftTitle, rightTitle: t.rightTitle, suggestedRightShift: t.suggestedRightShift }));
          const vocalWarnings = plan.transitions.filter(t => t.vocalCollision).map(t => t.index + 1);
          const cachedLyricsSongs = plan.songs.filter(s => s.hasCachedLyrics).length;

          reply(res, 200, {
            ok: true,
            orderedSongIds: songs.map(s => s.id),
            plan,
            health: {
              unstableSongs,
              clashTransitions,
              vocalWarnings,
              cachedLyricsSongs,
              totalSongs: plan.songs.length
            }
          });
          return true;
        } catch (err) {
          reply(res, 400, { error: err && err.message ? err.message : '编排串烧方案失败' });
          return true;
        }
      }

      // 9. POST /api/live/medley/audition — 1 秒单缝试听
      if (pathname === '/api/live/medley/audition') {
        try {
          const body = await readJsonBody(req);
          const songs = Array.isArray(body.songs) ? body.songs : [];
          const idx = Number(body.transitionIndex);
          if (!songs.length || !Number.isInteger(idx) || idx < 0 || idx >= songs.length - 1) {
            reply(res, 400, { error: '无效的接缝索引' });
            return true;
          }
          const plan = buildMedleyPlan(songs, body.options || {}, Array.isArray(body.transitions) ? body.transitions : []);
          const rendered = await renderAuditionSeam(ffmpegBin, plan, idx, {
            preSec: Number(body.preSec) || 4.0,
            postSec: Number(body.postSec) || 4.0,
            addRiserFx: !!(body.options && body.options.addRiserFx)
          });
          const id = crypto.randomBytes(8).toString('hex');
          const file = path.join(auditionDir, `${id}.wav`);
          fs.writeFileSync(file, rendered.wavBuffer);
          auditions.set(id, { file, createdAt: Date.now() });
          cleanOldAuditions();

          reply(res, 200, {
            ok: true,
            id,
            url: `/api/live/medley/audition/${id}.wav`,
            durationSec: rendered.durationSec,
            preSec: rendered.preSec,
            mixSec: rendered.mixSec,
            postSec: rendered.postSec,
            transition: plan.transitions[idx]
          });
          return true;
        } catch (err) {
          reply(res, 400, { error: err && err.message ? err.message : '接缝试听生成失败' });
          return true;
        }
      }

      // 9b. POST /api/live/medley/preview-point — 波形点击/进出点极速试听
      if (pathname === '/api/live/medley/preview-point') {
        try {
          const body = await readJsonBody(req);
          const filePath = String(body.path || '');
          const rendered = await renderPointPreview(ffmpegBin, filePath, {
            startSec: Number(body.startSec) || 0,
            durationSec: Number(body.durationSec) || 8.0,
            tempoRatio: Number(body.tempoRatio) || 1.0,
            pitchSemitones: Number(body.pitchSemitones) || 0,
            gainDb: Number(body.gainDb) || 0
          });
          const id = crypto.randomBytes(8).toString('hex');
          const file = path.join(auditionDir, `${id}.wav`);
          fs.writeFileSync(file, rendered.wavBuffer);
          auditions.set(id, { file, createdAt: Date.now() });
          cleanOldAuditions();
          reply(res, 200, {
            ok: true,
            id,
            url: `/api/live/medley/audition/${id}.wav`,
            durationSec: rendered.durationSec,
            startSec: Math.max(0, Number(body.startSec) || 0)
          });
          return true;
        } catch (err) {
          reply(res, 400, { error: err && err.message ? err.message : '波形点位试听失败' });
          return true;
        }
      }

      // 9c. POST /api/live/medley/timeline-play — 双轨时间轴任意位置实时试听（点哪播哪 / 空格播停 / ±5秒）
      if (pathname === '/api/live/medley/timeline-play') {
        try {
          const body = await readJsonBody(req);
          const songs = Array.isArray(body.songs) ? body.songs : [];
          if (!songs.length) { reply(res, 400, { error: '歌单为空，请先添加歌曲' }); return true; }
          const plan = buildMedleyPlan(songs, body.options || {}, Array.isArray(body.transitions) ? body.transitions : []);
          const rendered = await renderTimelineWindow(ffmpegBin, plan, Number(body.timelineSec) || 0, {
            durationSec: Number(body.durationSec) || 24.0,
            addRiserFx: !!(body.options && body.options.addRiserFx)
          });
          const id = crypto.randomBytes(8).toString('hex');
          const file = path.join(auditionDir, `${id}.wav`);
          fs.writeFileSync(file, rendered.wavBuffer);
          auditions.set(id, { file, createdAt: Date.now() });
          cleanOldAuditions();
          reply(res, 200, {
            ok: true,
            id,
            url: `/api/live/medley/audition/${id}.wav`,
            timelineStart: rendered.timelineStart,
            durationSec: rendered.durationSec,
            totalDuration: plan.totalDuration
          });
          return true;
        } catch (err) {
          reply(res, 400, { error: err && err.message ? err.message : '时间轴试听生成失败' });
          return true;
        }
      }

      // 9d. POST /api/live/medley/export-lyrics — 1:1 导出弹窗「仅歌词」(LRC / SRT) 极速一键导出
      if (pathname === '/api/live/medley/export-lyrics') {
        try {
          const body = await readJsonBody(req);
          const songs = Array.isArray(body.songs) ? body.songs.slice(0, MAX_SONGS) : [];
          if (!songs.length) { reply(res, 400, { error: '请先添加音乐，再导出。' }); return true; }
          const plan = buildMedleyPlan(songs, body.options || {}, Array.isArray(body.transitions) ? body.transitions : []);
          const merged = buildMergedMedleyLyrics(plan, analyzer.findCachedLyricsForFile);
          if (!merged || !merged.lines || !merged.lines.length) {
            reply(res, 400, { error: '当前歌单里暂无已识别的音术歌词缓存，请先在音术里识别歌词后再导出仅歌词。' });
            return true;
          }
          const targetOutDir = body.outputDir && fs.existsSync(body.outputDir) ? body.outputDir : defaultExportDir;
          fs.mkdirSync(targetOutDir, { recursive: true });
          fs.accessSync(targetOutDir, fs.constants.W_OK);
          const safeName = String(body.medleyName || '音术串烧').replace(/[\\/:*?"<>|]/g, '_').trim() || '音术串烧';
          const ext = String(body.format || 'lrc').toLowerCase() === 'srt' ? 'srt' : 'lrc';
          const outPath = path.join(targetOutDir, `${safeName}.${ext}`);
          fs.writeFileSync(outPath, ext === 'srt' ? merged.srtText : merged.lrcText, 'utf8');
          reply(res, 200, {
            ok: true,
            outPath,
            outDir: targetOutDir,
            format: ext,
            lineCount: merged.lines.length,
            matchedSongs: merged.matchedSongs
          });
          return true;
        } catch (err) {
          reply(res, 400, { error: err && err.message ? err.message : '导出歌词失败' });
          return true;
        }
      }

      // 10. POST /api/live/medley/export — 启动整张串烧异步流式导出
      if (pathname === '/api/live/medley/export') {
        try {
          const body = await readJsonBody(req);
          const songs = Array.isArray(body.songs) ? body.songs.slice(0, MAX_SONGS) : [];
          if (!songs.length) { reply(res, 400, { error: '歌单为空，请先添加歌曲' }); return true; }
          if (songs.some(s => !s || typeof s.path !== 'string' || !s.path.trim())) {
            reply(res, 400, { error: '歌单中有无效歌曲路径，请重新添加后再导出' });
            return true;
          }
          const missingSong = songs.find(s => !fs.existsSync(s.path));
          if (missingSong) {
            reply(res, 400, { error: `歌曲文件不存在或已移动：${path.basename(missingSong.path)}` });
            return true;
          }
          const plan = buildMedleyPlan(songs, body.options || {}, Array.isArray(body.transitions) ? body.transitions : []);
          if (!plan || !Array.isArray(plan.songs) || !plan.songs.length) {
            reply(res, 400, { error: '串烧编排为空，请先添加歌曲后再导出' });
            return true;
          }
          const targetOutDir = body.outputDir && fs.existsSync(body.outputDir) ? body.outputDir : defaultExportDir;
          fs.mkdirSync(targetOutDir, { recursive: true });
          fs.accessSync(targetOutDir, fs.constants.W_OK);
          const bgVideoPath = String(body.backgroundVideoPath || '').trim();
          if (bgVideoPath && (!fs.existsSync(bgVideoPath) || !VIDEO_EXTS.has(path.extname(bgVideoPath).toLowerCase()))) {
            reply(res, 400, { error: '所选视频素材不存在或格式不支持，请重新选择视频素材后再导出' });
            return true;
          }
          const jobId = crypto.randomBytes(8).toString('hex');
          const ac = new AbortController();
          const job = {
            jobId,
            status: 'running',
            percent: 1,
            stage: '正在准备流式混音引擎…',
            error: '',
            result: null,
            controller: ac
          };
          exportJobs.set(jobId, job);

          renderFullMedley({
            ffmpegBin,
            plan,
            outputDir: targetOutDir,
            medleyName: body.medleyName || '音术自动串烧',
            format: body.format || 'mp3',
            addRiserFx: !!(body.options && body.options.addRiserFx),
            watermarkPath: body.watermarkPath || '',
            watermarkEverySongs: Number(body.watermarkEverySongs) || 3,
            backgroundVideoPath: bgVideoPath,
            exportLyrics: body.exportLyrics !== false,
            findCachedLyricsForFile: analyzer.findCachedLyricsForFile,
            liveLyricsTargetDir: primaryLyricsDir,
            signal: ac.signal,
            trackChild,
            onProgress: p => {
              job.percent = p.percent;
              job.stage = p.stage;
            }
          }).then(result => {
            job.status = 'done';
            job.percent = 100;
            job.stage = '全部成品已导出完毕！';
            job.result = result;
          }).catch(err => {
            job.status = ac.signal.aborted ? 'cancelled' : 'error';
            job.error = err && err.message ? err.message : '导出失败';
            job.stage = job.status === 'cancelled' ? '已取消导出' : '导出失败';
          });

          reply(res, 200, { ok: true, jobId });
          return true;
        } catch (err) {
          reply(res, 400, { error: err && err.message ? err.message : '启动导出失败' });
          return true;
        }
      }

      // 11. POST /api/live/medley/export-cancel — 取消导出
      if (pathname === '/api/live/medley/export-cancel') {
        const body = await readJsonBody(req).catch(() => ({}));
        const job = exportJobs.get(body.jobId || '');
        if (job && job.controller) {
          job.controller.abort();
          job.status = 'cancelled';
        }
        reply(res, 200, { ok: true });
        return true;
      }

      // 12. POST /api/live/medley/reveal — 在访达/资源管理器打开成品目录
      if (pathname === '/api/live/medley/reveal') {
        const body = await readJsonBody(req).catch(() => ({}));
        const ok = revealInFileManager(body.path || defaultExportDir);
        reply(res, 200, { ok });
        return true;
      }

      // 13. POST /api/live/medley/project/save — 保存串烧工程快照（可随时二次修改）
      if (pathname === '/api/live/medley/project/save') {
        try {
          const body = await readJsonBody(req);
          const name = String(body.name || '未命名串烧').trim().slice(0, 60);
          const id = String(body.id || '').replace(/[^a-zA-Z0-9_-]/g, '') || crypto.randomBytes(6).toString('hex');
          const record = {
            id,
            name,
            updatedAt: Date.now(),
            options: body.options || {},
            songs: Array.isArray(body.songs) ? body.songs : [],
            transitionOverrides: body.transitionOverrides && typeof body.transitionOverrides === 'object' ? body.transitionOverrides : {},
            transitions: Array.isArray(body.transitions) ? body.transitions : [],
            watermarkPath: body.watermarkPath || '',
            watermarkEverySongs: Number(body.watermarkEverySongs) || 3
          };
          fs.writeFileSync(path.join(projectsDir, `${id}.json`), JSON.stringify(record, null, 2), 'utf8');
          reply(res, 200, { ok: true, id, savedProjects: listSavedProjects() });
          return true;
        } catch (err) {
          reply(res, 400, { error: err && err.message ? err.message : '保存工程失败' });
          return true;
        }
      }

      // 14. POST /api/live/medley/project/load — 载入已保存的串烧工程
      if (pathname === '/api/live/medley/project/load') {
        try {
          const body = await readJsonBody(req);
          const id = String(body.id || '').replace(/[^a-zA-Z0-9_-]/g, '');
          const file = path.join(projectsDir, `${id}.json`);
          if (!id || !fs.existsSync(file)) { reply(res, 404, { error: '工程不存在' }); return true; }
          const data = JSON.parse(fs.readFileSync(file, 'utf8'));
          const allSongs = Array.isArray(data.songs) ? data.songs : [];
          const existingSongs = allSongs.filter(s => s && s.path && fs.existsSync(s.path));
          const missingCount = allSongs.length - existingSongs.length;
          data.songs = existingSongs;
          reply(res, 200, { ok: true, project: data, missingCount });
          return true;
        } catch (err) {
          reply(res, 400, { error: err && err.message ? err.message : '载入工程失败' });
          return true;
        }
      }

      return false;
    }
  };
}

module.exports = { createMedleyStudio304, SCENE_PRESETS };
