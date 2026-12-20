'use strict';
/**
 * rekordbox 现场联动（Windows / macOS）：
 *  - 进程检测：先由常驻探针（单个 powershell 进程）内部用 Get-Process 完成，失败时回退 tasklist
 *  - Windows 下通过常驻探针 tools/rekordbox-probe.ps1 做只读 UI Automation 读取（曲名/歌手/计时 + 节点坐标）
 *  - macOS 下通过 bin/mac-<arch>/rekordbox-probe（Swift Accessibility API）做同样的只读 UI Automation 读取
 *  - 按坐标区分左右盘位：优先采用「计时在变化的那一只盘」的曲名/歌手与进度，避免双盘载歌时选错
 *  - 曲目切换做相邻两次一致防抖；探针失败/截断有明确降级
 *  - macOS 探针不可用/未授权时回退窗口标题读取（无播放进度）
 */
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync, execFile, spawn } = require('node:child_process');
const readline = require('node:readline');
const { Worker } = require('node:worker_threads');

const PROBE = path.join(__dirname, '..', 'tools', 'rekordbox-probe.ps1');
const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const MAC_ARCH = process.arch === 'arm64' ? 'arm64' : 'x64';
const MAC_PROBE = path.join(__dirname, '..', 'bin', `mac-${MAC_ARCH}`, 'rekordbox-probe');
const MAC_AX = (() => {
  const raw = path.join(__dirname, '..', 'bin', `mac-${MAC_ARCH}`, 'rekordbox-ax.node');
  const idx = raw.search(/app\.asar[\\/]/);
  if (idx >= 0) {
    const cand = raw.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
    try { if (fs.existsSync(cand)) return cand; } catch {}
  }
  return raw;
})();
const MAC_AX_WORKER_CODE = `
const { parentPort, workerData } = require('node:worker_threads');
try {
  const mod = require(workerData.addonPath);
  const json = mod.scan(Number(workerData.pid) || 0, Number(workerData.maxNodes) || 900, Number(workerData.maxMs) || 5000);
  parentPort.postMessage({ ok: true, json: String(json || '') });
} catch (e) {
  parentPort.postMessage({ ok: false, error: String((e && e.message) || e) });
}
`;
const PERMISSION_TIP = IS_MAC
  ? '未读到 rekordbox 曲目：请在「系统设置 → 隐私与安全性 → 辅助功能」中允许“音术 Super DJ Mix”，然后重启应用重试'
  : '未读到 rekordbox 曲目：若 rekordbox 以管理员身份运行，请同样以管理员身份启动本软件';

let macAddon = undefined; // undefined=未加载, null=加载失败, 其他=模块

function macAddonUsable() {
  return IS_MAC && fs.existsSync(MAC_AX);
}

function getMacAddon() {
  if (!IS_MAC) return null;
  if (macAddon !== undefined) return macAddon;
  macAddon = null;
  try {
    if (fs.existsSync(MAC_AX)) macAddon = require(MAC_AX);
  } catch (e) {
    macAddon = null;
  }
  return macAddon;
}

function macProbeUsable() {
  return IS_MAC && (macAddonUsable() || fs.existsSync(MAC_PROBE));
}
const SYS_ROOT = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
const PS_CANDIDATE = path.join(SYS_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const PS_EXE = fs.existsSync(PS_CANDIDATE) ? PS_CANDIDATE : 'powershell.exe';
const TASKLIST_CANDIDATE = path.join(SYS_ROOT, 'System32', 'tasklist.exe');
const TASKLIST_EXE = fs.existsSync(TASKLIST_CANDIDATE) ? TASKLIST_CANDIDATE : 'tasklist';
const PROBE_BASE_ARGS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PROBE];
const PROBE_MAX_NODES = 900;
const PROBE_MAX_MS = 5000;

/* ------------------------------------------------------------------ *
 * 基础解析
 * ------------------------------------------------------------------ */

function parseCsvLine(line) {
  const out = [];
  let cur = '', quote = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (quote && line[i + 1] === '"') { cur += '"'; i++; }
      else quote = !quote;
    } else if (c === ',' && !quote) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

function parseTasklist(raw) {
  const rows = [];
  for (const line of String(raw || '').split(/\r?\n/).filter(Boolean)) {
    const cols = parseCsvLine(line);
    const image = (cols[0] || '').replace(/^"|"$/g, '');
    if (/^rekordbox\.exe$/i.test(image)) {
      rows.push({ running: true, pid: Number(cols[1]) || null, windowTitle: (cols[8] || '').replace(/^"|"$/g, '').trim() });
    }
  }
  if (!rows.length) return { running: false, windowTitle: '', pid: null };
  // 多个进程时优先有窗口标题的（启动器 / 后台进程通常没有标题）
  const titled = rows.find(r => r.windowTitle);
  return titled || rows[0];
}

function macWindowTitle(pid) {
  try {
    const script = `tell application "System Events" to get name of first window of (first process whose unix id is ${Number(pid)})`;
    return String(execFileSync('osascript', ['-e', script], { encoding: 'utf8', timeout: 3000 }).trim());
  } catch { return ''; }
}

function macScanSync() {
  let out = '';
  try {
    out = execFileSync('pgrep', ['-f', 'rekordbox.*\\.app/Contents/MacOS/'], { encoding: 'utf8', timeout: 5000 });
  } catch (e) {
    if (e && e.status === 1) return { running: false, windowTitle: '', pid: null, scanOk: true };
    return { running: false, windowTitle: '', pid: null, scanOk: false };
  }
  const pids = String(out || '').split(/\r?\n/).map(x => Number(x)).filter(Boolean);
  if (!pids.length) return { running: false, windowTitle: '', pid: null, scanOk: true };
  let title = '';
  // macOS 原生探针可用时，窗口标题由探针的 AX 读取一并返回，不再单独调用 osascript（避免额外授权/延迟）
  if (!macProbeUsable()) {
    for (const pid of pids.slice(0, 4)) { title = macWindowTitle(pid); if (title) break; }
  }
  return { running: true, windowTitle: title, pid: pids[0], scanOk: true };
}

function macScanAsync(cb) {
  execFile('pgrep', ['-f', 'rekordbox.*\\.app/Contents/MacOS/'], { encoding: 'utf8', timeout: 5000 }, (err, stdout) => {
    if (err) {
      if (err.code === 1 || err.status === 1) { cb({ running: false, windowTitle: '', pid: null, scanOk: true }); return; }
      cb({ running: false, windowTitle: '', pid: null, scanOk: false });
      return;
    }
    const pids = String(stdout || '').split(/\r?\n/).map(x => Number(x)).filter(Boolean);
    if (!pids.length) { cb({ running: false, windowTitle: '', pid: null, scanOk: true }); return; }
    const pid = pids[0];
    if (macProbeUsable()) { cb({ running: true, windowTitle: '', pid, scanOk: true }); return; }
    const script = `tell application "System Events" to get name of first window of (first process whose unix id is ${pid})`;
    execFile('osascript', ['-e', script], { encoding: 'utf8', timeout: 3000 }, (e2, out2) => {
      cb({ running: true, windowTitle: e2 ? '' : String(out2 || '').trim(), pid, scanOk: true });
    });
  });
}

function scan() {
  if (process.platform === 'darwin') return macScanSync();
  let raw = '';
  try {
    raw = execFileSync(TASKLIST_EXE, ['/fi', 'IMAGENAME eq rekordbox.exe', '/v', '/fo', 'csv', '/nh'], {
      encoding: 'utf8', timeout: 5000, windowsHide: true, maxBuffer: 4 * 1024 * 1024
    });
  } catch { return { running: false, windowTitle: '', pid: null, scanOk: false }; }
  return { ...parseTasklist(raw), scanOk: true };
}

function scanAsync(cb) {
  if (process.platform === 'darwin') { macScanAsync(cb); return; }
  execFile(TASKLIST_EXE, ['/fi', 'IMAGENAME eq rekordbox.exe', '/v', '/fo', 'csv', '/nh'], {
    encoding: 'utf8', timeout: 5000, windowsHide: true, maxBuffer: 4 * 1024 * 1024
  }, (err, stdout) => {
    if (err) { cb({ running: false, windowTitle: '', pid: null, scanOk: false }); return; }
    cb({ ...parseTasklist(stdout), scanOk: true });
  });
}

function parseTrack(title) {
  const s = String(title || '').replace(/^rekordbox\s*[-–—]?\s*/i, '').trim();
  if (!s) return { artist: '', title: '' };
  const parts = s.split(/\s+[-–—]\s+/).map(x => x.trim()).filter(Boolean);
  if (parts.length >= 2) return { artist: parts[0], title: parts.slice(1).join(' - ') };
  return { artist: '', title: s };
}

const UI_NOISE = /^(rekordbox|performance|export|browse|collection|playlist|search|settings|preferences|library|deck|master|sync|quantize|beat|fx|sampler|mixer|volume|bpm|key|time|remain|hot cue|loop|pad|menu|file|view|help|ok|cancel|yes|no|close|minimize|maximize|restore|next|prev|play|pause|stop|load|track|artist|title|album|genre|length|tempo)$/i;
const BPM_RE = /^\d+(?:\.\d+)?$/;
const KEY_RE = /^(?:[1-9]|1[0-2])[ABD]|[A-G][#b♯♭]?m?$/;
const FRAC_RE = /^\.\d{1,2}$/;

function normalizeNodes(input) {
  const arr = Array.isArray(input) ? input : [];
  const out = [];
  for (const raw of arr) {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const t = String(raw.t != null ? raw.t : (raw.text || '')).trim();
      if (!t) continue;
      out.push({
        t,
        x: Number(raw.x) || 0,
        y: Number(raw.y) || 0,
        w: Number(raw.w) || 0,
        h: Number(raw.h) || 0,
        off: !!raw.off
      });
    } else {
      const t = String(raw == null ? '' : raw).trim();
      if (t) out.push({ t, x: 0, y: 0, w: 0, h: 0, off: false });
    }
  }
  return out;
}

function nodeBox(nodes) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const n of nodes) {
    if (!n || !n.w || !n.h) continue;
    x1 = Math.min(x1, n.x); y1 = Math.min(y1, n.y);
    x2 = Math.max(x2, n.x + n.w); y2 = Math.max(y2, n.y + n.h);
  }
  if (!Number.isFinite(x1)) return { x: 0, y: 0, w: 0, h: 0, cx: 0, cy: 0, has: false };
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1, cx: (x1 + x2) / 2, cy: (y1 + y2) / 2, has: true };
}

function isNoiseText(s) {
  return !s || UI_NOISE.test(s) || /Button$|Button\b/.test(s);
}

function cleanTrackLine(input) {
  let s = String(input || '').trim();
  // 去掉 rekordbox 列表/曲目名里的序号和标签，例如 "06.【Pr】 周杰伦 - 夜曲" → "周杰伦 - 夜曲"
  for (let i = 0; i < 3; i++) {
    const before = s;
    s = s.replace(/^\d{1,3}\s*[.、:：)）]\s*/, '');
    s = s.replace(/^【[^】]{1,12}】\s*/, '');
    s = s.replace(/^\[[^\]]{1,12}\]\s*/, '');
    if (s === before) break;
  }
  return s.trim();
}

/** 从节点（或文本）中抽取所有曲目候选：连字符格式「歌手 - 歌名」以及 rekordbox 7 的四连单元格 */
function extractTrackCandidates(nodes) {
  const out = [];
  const list = nodes.map(n => n.t);
  for (let i = 0; i < nodes.length; i++) {
    const t = list[i];
    if (t.length < 3 || t.length > 120) continue;
    if (isNoiseText(t)) continue;
    if (!/[-–—]/.test(t)) continue;
    if (/^[\d\s:./-]+$/.test(t)) continue;
    const cleaned = cleanTrackLine(t);
    const parts = cleaned.split(/\s+[-–—]\s+/).map(x => cleanTrackLine(x)).filter(Boolean);
    if (parts.length >= 2 && parts[0].length <= 40 && parts.slice(1).join(' ').length <= 80) {
      const artist = parts[0];
      const title = parts.slice(1).join(' - ');
      const box = nodeBox([nodes[i]]);
      out.push({
        raw: `${artist} - ${title}`, artist, title, score: artist.length + title.length,
        source: 'dash', x: box.x, y: box.y, w: box.w, h: box.h, cx: box.cx, cy: box.cy,
        hasGeo: !!(nodes[i].w > 0 && nodes[i].h > 0), nodeIndex: i
      });
    }
  }
  for (let i = 0; i + 3 < list.length; i++) {
    const title = cleanTrackLine(list[i]), artist = cleanTrackLine(list[i + 1]), bpm = list[i + 2], key = list[i + 3];
    if (!title || !artist) continue;
    if (title.length < 2 || title.length > 80) continue;
    if (artist.length < 1 || artist.length > 60) continue;
    if (UI_NOISE.test(title) || UI_NOISE.test(artist)) continue;
    if (/Button$|Button\b/.test(title) || /Button$|Button\b/.test(artist)) continue;
    if (/^[A-Za-z][A-Za-z0-9]*$/.test(title) && title.length > 20) continue;
    if (BPM_RE.test(title) || BPM_RE.test(artist) || KEY_RE.test(title) || KEY_RE.test(artist)) continue;
    if (/^[-–—\d\s:.]+$/.test(title)) continue;
    if (!BPM_RE.test(bpm) || Number(bpm) < 40 || Number(bpm) > 300) continue;
    if (!KEY_RE.test(key)) continue;
    const box = nodeBox([nodes[i], nodes[i + 1]]);
    out.push({
      raw: `${artist} - ${title}`, artist, title, score: title.length + artist.length,
      source: 'cell', x: box.x, y: box.y, w: box.w, h: box.h, cx: box.cx, cy: box.cy,
      hasGeo: !!(nodes[i].w > 0 && nodes[i].h > 0), nodeIndex: i
    });
  }
  return out;
}

function cleanCandidate(c) {
  if (!c) return null;
  const out = { raw: c.raw, artist: c.artist, title: c.title, score: c.score, source: c.source };
  if (c.hasGeo) {
    out.x = c.x; out.y = c.y; out.w = c.w; out.h = c.h;
    out.cx = c.cx; out.cy = c.cy; out.hasGeo = true;
  }
  return out;
}

/** 兼容旧接口：从字符串数组/节点里挑「最像歌手 - 歌名」的一条（无坐标时的兜底）。 */
function pickFromTexts(texts) {
  const nodes = normalizeNodes(texts);
  if (!nodes.length) return null;
  const cands = extractTrackCandidates(nodes);
  if (!cands.length) return null;
  const dash = cands.filter(c => c.source === 'dash').sort((a, b) => b.score - a.score);
  if (dash.length) return cleanCandidate(dash[0]);
  const cell = cands.filter(c => c.source === 'cell').sort((a, b) => b.score - a.score);
  return cell.length ? cleanCandidate(cell[0]) : null;
}

/**
 * 带坐标的曲目挑选：优先与当前活跃 Deck 时钟同一栏位的候选，其次按纵向距离与文本得分。
 * activeClock 为空或无坐标时退回 pickFromTexts。
 */
function pickTrackFromNodes(input, activeClock) {
  const all = normalizeNodes(input);
  if (!all.length) return null;
  const visible = all.filter(n => !n.off && n.w > 0 && n.h > 0);
  const pool = visible.length >= 6 ? visible : all;
  const cands = extractTrackCandidates(pool);
  if (!cands.length) return null;
  const hasGeo = !!(activeClock && activeClock.hasGeo && cands.some(c => c.hasGeo));
  if (!hasGeo) return pickFromTexts(pool.map(n => n.t));
  let screenW = 0, screenH = 0, minX = Infinity, maxX = -Infinity;
  for (const n of pool) {
    if (n.w > 0) { screenW = Math.max(screenW, n.x + n.w); minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x + n.w); }
    if (n.h > 0) screenH = Math.max(screenH, n.y + n.h);
  }
  if (!screenW || !screenH) return pickFromTexts(pool.map(n => n.t));
  const midX = Number.isFinite(minX) ? (minX + maxX) / 2 : screenW / 2;
  const side = cx => (cx < midX ? 0 : 1);
  const clkSide = side(activeClock.cx);
  const geo = cands.filter(c => c.hasGeo);
  const sameSide = geo.filter(c => side(c.cx) === clkSide);
  const use = sameSide.length ? sameSide : (geo.length ? geo : cands);
  let best = null, bestScore = -Infinity;
  for (const c of use) {
    let s = c.score;
    if (c.hasGeo) {
      const dy = Math.abs(c.cy - activeClock.cy) / screenH;
      s += 400 - Math.min(350, dy * 500);
    }
    if (s > bestScore) { best = c; bestScore = s; }
  }
  return cleanCandidate(best);
}

/** 解析形如 "01:55" 的 mm:ss；返回秒数（可带前导负号，表示剩余时间）。无法解析返回 null。 */
function parseClock(text) {
  const m = /^(-)?(\d{1,3}):(\d{2})$/.exec(String(text || '').trim());
  if (!m) return null;
  const sec = Number(m[2]) * 60 + Number(m[3]);
  return m[1] ? -sec : sec;
}

/**
 * 从节点序列中解析所有 Deck 时钟（可能左右两盘各有一组）：
 *   "-03:03" → ".4" → "01:55" → ".7"
 * 第一个带负号的是剩余时间，随后 1~3 个节点内的正数是已播时间。
 */
function parseDeckClocks(input) {
  const nodes = normalizeNodes(input);
  const list = nodes.map(n => n.t);
  const clocks = [];
  for (let i = 0; i < list.length; i++) {
    const neg = parseClock(list[i]);
    if (neg === null || !list[i].startsWith('-')) continue;
    let remaining = Math.abs(neg);
    let j = i + 1;
    if (j < list.length && FRAC_RE.test(list[j])) { remaining += Number('0' + list[j]); j++; }
    for (let k = j; k < Math.min(list.length, j + 3); k++) {
      const posClk = parseClock(list[k]);
      if (posClk === null || posClk < 0 || list[k].startsWith('-')) continue;
      let position = posClk;
      const nextTok = list[k + 1] || '';
      if (FRAC_RE.test(nextTok)) position += Number('0' + nextTok);
      const duration = Math.round((position + remaining) * 1000) / 1000;
      if (duration <= 1) continue;
      const box = nodeBox([nodes[i], nodes[k]]);
      const hasGeo = !!(nodes[i].w > 0 && nodes[k].h > 0);
      clocks.push({
        ok: true, position, duration, remaining,
        x: box.x, y: box.y, w: box.w, h: box.h, cx: box.cx, cy: box.cy,
        hasGeo, nodeIndex: i
      });
      break;
    }
  }
  return clocks;
}

/** 兼容旧接口：返回单个「总时长最长」的时钟（无坐标时的兜底）。 */
function parseDeckClock(texts) {
  const clocks = parseDeckClocks(texts);
  let best = null;
  for (const c of clocks) if (!best || c.duration > best.duration) best = c;
  return best ? { ok: true, position: best.position, duration: best.duration, remaining: best.remaining } : null;
}

/* ------------------------------------------------------------------ *
 * 探针调用：常驻进程（Watch）+ 单次兜底
 * ------------------------------------------------------------------ */

function emptyProbe(status, extra) {
  return Object.assign({
    status: status || 'read_error', source: 'uia', running: false, pid: null, windowTitle: '',
    nodes: [], texts: [], nodesScanned: 0, totalNodes: 0, truncated: false, elapsedMs: 0
  }, extra || {});
}

function normalizeProbeResult(obj) {
  if (!obj || typeof obj !== 'object') return emptyProbe('read_error', { running: false, error: '探针输出无法解析' });
  const out = Object.assign({}, obj);
  out.status = String(out.status || 'read_error');
  out.source = 'uia';
  out.nodes = Array.isArray(out.nodes) ? out.nodes : [];
  out.texts = Array.isArray(out.texts) ? out.texts : (out.nodes.length ? out.nodes.map(n => n && n.t).filter(Boolean) : []);
  out.truncated = !!out.truncated;
  if (out.running === undefined) out.running = out.status !== 'not_running';
  else out.running = !!out.running;
  return out;
}

function probeResultFromStdout(stdout) {
  const line = String(stdout || '').split(/\r?\n/).map(x => x.trim()).filter(x => x.startsWith('{')).pop();
  if (!line) return emptyProbe('read_error', { running: true, error: '探针没有输出' });
  try { return normalizeProbeResult(JSON.parse(line)); } catch (e) {
    return emptyProbe('read_error', { running: true, error: e.message });
  }
}

/* ---- 常驻探针进程 ---- */
let worker = null;
let workerPending = null;
let workerPidHint = 0;
let workerDisabled = false;
let workerFailCount = 0;
let workerLastErr = '';
let workerStderr = '';

function probeInfo() {
  const winOk = IS_WIN && fs.existsSync(PROBE);
  const macOk = macProbeUsable();
  const macPath = macAddonUsable() ? MAC_AX : MAC_PROBE;
  return {
    supported: winOk || macOk,
    path: IS_MAC ? macPath : PROBE,
    exists: IS_MAC ? macOk : (IS_WIN && fs.existsSync(PROBE)),
    powershell: IS_WIN ? PS_EXE : '',
    workerRunning: !!(worker && !worker.killed),
    workerDisabled,
    lastError: workerLastErr || ''
  };
}

function workerUsable() {
  return IS_WIN && !workerDisabled && fs.existsSync(PROBE);
}

function finishWorkerPending(result) {
  const p = workerPending;
  workerPending = null;
  if (p) { try { p.cb(result); } catch {} }
}

function dropWorker(reason) {
  const w = worker;
  worker = null;
  try { if (w) { try { w.stdin.write('quit\n'); } catch {} try { w.kill(); } catch {} } } catch {}
  if (workerPending) finishWorkerPending(emptyProbe('read_error', { running: false, scanFail: true, error: reason || '探针进程已退出', nodes: [], texts: [] }));
}

function ensureWorker() {
  if (worker && !worker.killed) return worker;
  if (!workerUsable()) return null;
  let child;
  try {
    child = spawn(PS_EXE, [...PROBE_BASE_ARGS, '-Watch', '-MaxNodes', String(PROBE_MAX_NODES), '-MaxMs', String(PROBE_MAX_MS)], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
    });
  } catch (e) {
    workerDisabled = true;
    workerLastErr = (e && e.message) || 'spawn error';
    return null;
  }
  worker = child;
  workerStderr = '';
  try {
    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', line => {
      const s = String(line || '').trim();
      if (!s.startsWith('{')) return;
      let obj;
      try { obj = normalizeProbeResult(JSON.parse(s)); } catch { return; }
      const p = workerPending;
      if (!p) return;
      finishWorkerPending(obj);
    });
  } catch {}
  try { child.stderr.on('data', d => { workerStderr = (workerStderr + String(d || '')).slice(-600); }); } catch {}
  child.on('error', e => {
    workerLastErr = (e && e.message) || 'spawn error';
    workerFailCount++;
    if (workerFailCount >= 2) workerDisabled = true;
    if (worker === child) dropWorker('探针启动失败：' + workerLastErr);
  });
  child.on('exit', (code, signal) => {
    if (worker !== child) return;
    worker = null;
    const pend = workerPending;
    workerPending = null;
    if (code && code !== 0) {
      workerFailCount++;
      workerLastErr = (workerStderr || '').trim() || ('探针退出 code=' + code);
      if (workerFailCount >= 3) workerDisabled = true;
    } else {
      workerFailCount = 0;
    }
    if (pend) {
      try {
        pend.cb(emptyProbe('read_error', {
          running: false, scanFail: true,
          error: (workerStderr || '').trim() || ('探针进程退出' + (code ? ' code=' + code : '') + (signal ? ' signal=' + signal : '')),
          nodes: [], texts: []
        }));
      } catch {}
    }
  });
  return child;
}

function scanOnceWorker(kind, cb) {
  const child = ensureWorker();
  if (!child) { cb(null); return; }
  if (workerPending) {
    cb(emptyProbe('read_error', { running: true, error: '探针忙', nodes: [], texts: [] }));
    return;
  }
  const isDetect = kind === 'detect';
  const timeoutMs = isDetect ? 5000 : 14000;
  let done = false;
  let timer = null;
  const finish = res => {
    if (done) return;
    done = true;
    if (timer) clearTimeout(timer);
    cb(res);
  };
  workerPending = {
    cb: res => {
      workerFailCount = 0;
      if (res && res.pid) workerPidHint = Number(res.pid) || 0;
      else if (res && res.status === 'not_running') workerPidHint = 0;
      finish(res);
    }
  };
  timer = setTimeout(() => {
    workerFailCount++;
    workerLastErr = '探针响应超时';
    if (workerFailCount >= 3) workerDisabled = true;
    try { if (worker === child) worker = null; child.kill(); } catch {}
    const p = workerPending;
    workerPending = null;
    const res = emptyProbe('read_error', { running: false, scanFail: true, error: '探针响应超时（' + timeoutMs + 'ms）', nodes: [], texts: [] });
    if (p) { try { p.cb(res); } catch {} } else finish(res);
  }, timeoutMs);
  if (timer.unref) timer.unref();
  try {
    child.stdin.write((isDetect ? 'detect' : 'scan') + (workerPidHint ? ' ' + workerPidHint : '') + '\n');
  } catch (e) {
    const p = workerPending;
    workerPending = null;
    const res = emptyProbe('read_error', { running: false, scanFail: true, error: '探针写入失败', nodes: [], texts: [] });
    if (p) { try { p.cb(res); } catch {} } else finish(res);
  }
}

process.once('exit', () => {
  try {
    if (worker) { try { worker.stdin.write('quit\n'); } catch {} try { worker.kill(); } catch {} }
  } catch {}
});

/* ---- 单次探针（同步 / 异步，用于兜底与测试） ---- */
let probeCache = { key: '', at: 0, result: null };
const PROBE_TTL = 1000;

function macProbeArgs(pid) {
  return [String(Number(pid) || 0), String(PROBE_MAX_NODES), String(PROBE_MAX_MS)];
}

function macProbeResult(out, pid) {
  const result = probeResultFromStdout(out);
  if (!result.pid && pid) result.pid = Number(pid) || null;
  if (result.status !== 'not_running') result.running = true;
  return result;
}

function runProbe(pid) {
  if (macAddonUsable()) {
    const addon = getMacAddon();
    if (addon && typeof addon.scan === 'function') {
      const now = Date.now();
      const key = 'ax:' + String(pid || '') + ':' + fs.statSync(MAC_AX).mtimeMs;
      if (probeCache.result && probeCache.key === key && now - probeCache.at < PROBE_TTL) return probeCache.result;
      let result;
      try {
        const out = addon.scan(Number(pid) || 0, PROBE_MAX_NODES, PROBE_MAX_MS);
        result = macProbeResult(out, pid);
      } catch (e) {
        result = emptyProbe('read_error', { running: true, error: e.message });
      }
      probeCache = { key, at: Date.now(), result };
      return result;
    }
  }
  if (macProbeUsable()) {
    const now = Date.now();
    const key = 'mac:' + String(pid || '') + ':' + fs.statSync(MAC_PROBE).mtimeMs;
    if (probeCache.result && probeCache.key === key && now - probeCache.at < PROBE_TTL) return probeCache.result;
    let result;
    try {
      const out = execFileSync(MAC_PROBE, macProbeArgs(pid), {
        encoding: 'utf8', timeout: 14000, maxBuffer: 8 * 1024 * 1024
      });
      result = macProbeResult(out, pid);
    } catch (e) {
      result = emptyProbe('read_error', { running: true, error: e.message });
    }
    probeCache = { key, at: Date.now(), result };
    return result;
  }
  if (!IS_WIN || !fs.existsSync(PROBE)) {
    return { status: 'unsupported', source: 'uia', texts: [] };
  }
  const now = Date.now();
  const key = String(pid || '') + ':' + fs.statSync(PROBE).mtimeMs;
  if (probeCache.result && probeCache.key === key && now - probeCache.at < PROBE_TTL) return probeCache.result;
  let result;
  try {
    const out = execFileSync(PS_EXE, [
      ...PROBE_BASE_ARGS,
      '-TargetPid', String(Number(pid) || 0),
      '-MaxNodes', String(PROBE_MAX_NODES), '-MaxMs', String(PROBE_MAX_MS)
    ], { encoding: 'utf8', timeout: 14000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    result = probeResultFromStdout(out);
  } catch (e) {
    result = emptyProbe('read_error', { running: true, error: e.message });
  }
  probeCache = { key, at: Date.now(), result };
  return result;
}

function runProbeAsync(pid, cb) {
  // 优先：进程内 N-API 原生模块（在 worker 线程调用，不阻塞服务主线程，辅助功能权限归属主应用）
  if (macAddonUsable()) {
    const now = Date.now();
    const key = 'ax:' + String(pid || '') + ':' + fs.statSync(MAC_AX).mtimeMs;
    if (probeCache.result && probeCache.key === key && now - probeCache.at < PROBE_TTL) {
      cb(probeCache.result);
      return;
    }
    let done = false;
    let worker = null;
    const finish = result => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      probeCache = { key, at: Date.now(), result };
      cb(result);
    };
    const timer = setTimeout(() => {
      try { if (worker) worker.terminate(); } catch {}
      finish(emptyProbe('read_error', { running: true, error: 'macOS 读取超时（14000ms）' }));
    }, 14000);
    if (timer.unref) timer.unref();
    try {
      worker = new Worker(MAC_AX_WORKER_CODE, {
        eval: true,
        workerData: {
          addonPath: MAC_AX,
          pid: Number(pid) || 0,
          maxNodes: PROBE_MAX_NODES,
          maxMs: PROBE_MAX_MS
        }
      });
      worker.on('message', msg => {
        if (done) return;
        if (msg && msg.ok) {
          finish(macProbeResult(msg.json, pid));
        } else {
          finish(emptyProbe('read_error', { running: true, error: (msg && msg.error) || 'macOS AX 模块调用失败' }));
        }
      });
      worker.on('error', e => {
        finish(emptyProbe('read_error', { running: true, error: (e && e.message) || 'macOS AX worker 错误' }));
      });
      worker.on('exit', code => {
        if (!done) finish(emptyProbe('read_error', { running: true, error: 'macOS AX worker 退出 code=' + code }));
      });
    } catch (e) {
      finish(emptyProbe('read_error', { running: true, error: (e && e.message) || 'macOS AX worker 启动失败' }));
    }
    return;
  }
  if (macProbeUsable()) {
    const now = Date.now();
    const key = 'mac:' + String(pid || '') + ':' + fs.statSync(MAC_PROBE).mtimeMs;
    if (probeCache.result && probeCache.key === key && now - probeCache.at < PROBE_TTL) {
      cb(probeCache.result);
      return;
    }
    execFile(MAC_PROBE, macProbeArgs(pid), { encoding: 'utf8', timeout: 14000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      let result;
      if (err) {
        const msg = (err.code === 'EACCES' || err.code === 'ENOENT')
          ? 'macOS 读取组件无法执行：' + err.message
          : err.message;
        result = emptyProbe('read_error', { running: true, error: msg });
      } else {
        result = macProbeResult(stdout, pid);
      }
      probeCache = { key, at: Date.now(), result };
      cb(result);
    });
    return;
  }
  if (!IS_WIN || !fs.existsSync(PROBE)) {
    cb({ status: 'unsupported', source: 'uia', texts: [] });
    return;
  }
  const now = Date.now();
  const key = String(pid || '') + ':' + fs.statSync(PROBE).mtimeMs;
  if (probeCache.result && probeCache.key === key && now - probeCache.at < PROBE_TTL) {
    cb(probeCache.result);
    return;
  }
  execFile(PS_EXE, [
    ...PROBE_BASE_ARGS,
    '-TargetPid', String(Number(pid) || 0),
    '-MaxNodes', String(PROBE_MAX_NODES), '-MaxMs', String(PROBE_MAX_MS)
  ], { encoding: 'utf8', timeout: 14000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
    let result;
    if (err) result = emptyProbe('read_error', { running: true, error: err.message });
    else result = probeResultFromStdout(stdout);
    probeCache = { key, at: Date.now(), result };
    cb(result);
  });
}

/* ------------------------------------------------------------------ *
 * 桥接：状态快照 / 活跃源 / 活跃 Deck 识别
 * ------------------------------------------------------------------ */

function normKey(s) {
  return String(s || '').toLowerCase().replace(/[\s_\-—.–·'’"“”()（）[\]【】]+/g, '');
}

function createBridge() {
  let connected = false;
  let autoConnectDisabled = false;
  let scanning = false;
  let lastScanAt = 0;
  let lastDemandAt = 0;
  let pumpTimer = null;

  let last = { running: false, windowTitle: '', pid: null, at: 0, uia: null };
  let lastProbeMeta = null;
  let lastProbeError = '';
  let consecFail = 0;
  let scanError = false;
  let lastOkAt = 0;

  // 时钟跟踪
  let lastClk = null;
  let clkHistory = [];
  let prevClocks = [];
  let activeSide = null;
  let noClockStreak = 0;

  // 曲目防抖
  let stableTrack = null;
  let pendingTrack = null;

  // 权限/读不到文本的提示
  let permissionStreak = 0;
  let permissionHint = false;

  const SCAN_ACTIVE_MS = 650;
  const SCAN_DETECT_MS = 1400;
  const DEMAND_TTL_MS = 15000;
  const FAIL_CLEAR_MS = 10000;

  function resetLiveState() {
    lastClk = null; clkHistory = []; prevClocks = []; activeSide = null; noClockStreak = 0;
    stableTrack = null; pendingTrack = null;
    permissionStreak = 0; permissionHint = false;
    lastProbeMeta = null;
  }

  function sideOfX(x, midX) {
    if (!midX) return 0;
    return x < midX ? 0 : 1;
  }

  function noteClk(clk, at) {
    if (!clk) { clkHistory = []; lastClk = null; return null; }
    const prev = clkHistory[clkHistory.length - 1];
    if (prev && (Math.abs(clk.duration - prev.duration) > 1.5 || clk.position < prev.position - 1)) clkHistory = [];
    clkHistory.push({ position: clk.position, duration: clk.duration, at });
    const cutoff = at - 6000;
    while (clkHistory.length > 6 || (clkHistory.length > 2 && clkHistory[0].at < cutoff)) clkHistory.shift();
    const n = clkHistory.length;
    let rate = 0;
    let positionAt = at;
    if (n >= 2) {
      const first = clkHistory[0];
      const dt = (at - first.at) / 1000;
      const dp = clk.position - first.position;
      if (dt >= 0.25 && dt <= 8 && dp >= 0) {
        let r = dp / dt;
        if (r >= 0.85 && r <= 1.15) r = 1;
        else if (r < 0.2) r = 0;
        else r = Math.min(2, Math.max(0.5, r));
        rate = r;
        if (r > 0) positionAt = at;
      }
      // 最近两次位置不动：视为暂停
      if (Math.abs(clk.position - clkHistory[n - 2].position) < 0.001) rate = 0;
    }
    lastClk = Object.assign({}, clk, { rate, positionAt });
    return lastClk;
  }

  /**
   * 选出「正在播放」的时钟：位置在走的优先；都在走沿用上次栏位；都停则沿用上次栏位。
   * 返回带 hasGeo 的时钟对象（无坐标时可能只返回最佳猜测）。
   */
  function chooseActiveClock(clocks, at, midX) {
    if (!clocks.length) { prevClocks = []; return null; }
    const used = new Set();
    const withDelta = clocks.map(c => {
      let prevIdx = -1, bestD = Infinity;
      for (let i = 0; i < prevClocks.length; i++) {
        if (used.has(i)) continue;
        const p = prevClocks[i];
        let d;
        if (c.hasGeo && p.hasGeo) d = Math.abs(c.cx - p.cx) + Math.abs(c.cy - p.cy) * 0.5;
        else d = Math.abs(c.duration - p.duration) * 0.01;
        const sameDur = Math.abs(c.duration - p.duration) < 1.2;
        if (d < bestD && (d < 260 || sameDur)) { bestD = d; prevIdx = i; }
      }
      let delta = null;
      if (prevIdx >= 0) {
        used.add(prevIdx);
        const p = prevClocks[prevIdx];
        const dt = (at - p.at) / 1000;
        if (dt > 0.15 && dt < 12) delta = { dp: c.position - p.position, dt, speed: (c.position - p.position) / dt };
      }
      return Object.assign({}, c, { delta });
    });
    const moving = withDelta.filter(c => c.delta && c.delta.dt > 0.2 && c.delta.dp > 0.05 && c.delta.dp < c.delta.dt * 2.5);
    let chosen = null;
    if (moving.length === 1) chosen = moving[0];
    else if (moving.length > 1) {
      chosen = (activeSide != null && moving.find(c => c.hasGeo && sideOfX(c.cx, midX) === activeSide)) || moving[0];
    } else if (activeSide != null) {
      chosen = withDelta.find(c => c.hasGeo && sideOfX(c.cx, midX) === activeSide) || null;
    }
    if (!chosen && withDelta.length === 1) chosen = withDelta[0];
    prevClocks = clocks.map(c => ({ position: c.position, duration: c.duration, at, cx: c.cx, cy: c.cy, hasGeo: c.hasGeo }));
    if (chosen && chosen.hasGeo) activeSide = sideOfX(chosen.cx, midX);
    return chosen;
  }

  function updateTrackCandidate(cand, probeOk, res, at) {
    if (!probeOk) {
      if (stableTrack && at - stableTrack.at > 8000) { stableTrack = null; pendingTrack = null; }
      return;
    }
    const truncated = !!(res && res.truncated);
    if (cand && cand.title) {
      const key = normKey((cand.artist || '') + '|' + cand.title);
      const info = {
        raw: cand.raw || ((cand.artist ? cand.artist + ' - ' : '') + cand.title),
        artist: cand.artist || '',
        title: cand.title,
        key
      };
      if (stableTrack && stableTrack.key === key) {
        stableTrack = Object.assign({}, info, { at, firstAt: stableTrack.firstAt });
        pendingTrack = null;
        return;
      }
      // 首次识别直接采用，避免连接后等待过久
      if (!stableTrack && !truncated) {
        stableTrack = Object.assign({}, info, { at, firstAt: at });
        pendingTrack = null;
        return;
      }
      if (truncated) return; // 截断时降级：不切换曲目
      if (pendingTrack && pendingTrack.key === key) {
        stableTrack = Object.assign({}, info, { at, firstAt: at });
        pendingTrack = null;
      } else {
        pendingTrack = { key, info, at };
      }
      return;
    }
    // 探针读成功但没找到曲目候选
    if (truncated) {
      if (stableTrack) stableTrack = Object.assign({}, stableTrack, { at });
      return;
    }
    if (stableTrack && at - stableTrack.at <= 6000) return;
    stableTrack = null;
    pendingTrack = null;
  }

  function processProbe(res, at) {
    const nodes = normalizeNodes(res.nodes && res.nodes.length ? res.nodes : res.texts);
    const ok = res.status === 'ok';
    const permissionBlocked = res.permission === false || /accessibility_not_trusted|not authorized|assistive/i.test(String(res.error || ''));
    lastProbeMeta = {
      status: res.status,
      elapsedMs: Number(res.elapsedMs) || 0,
      truncated: !!res.truncated,
      textCount: nodes.length,
      error: res.error || ''
    };
    if (!ok) {
      updateTrackCandidate(null, false, res, at);
      if (stableTrack) stableTrack = Object.assign({}, stableTrack, { at });
      if (res.status === 'read_error' || res.status === 'window_unavailable') {
        if (IS_MAC && permissionBlocked) {
          permissionStreak = 3;
          permissionHint = true;
        } else {
          permissionStreak++;
          if (permissionStreak >= 3) permissionHint = true;
        }
      }
      return;
    }
    const visible = nodes.filter(n => !n.off && n.w > 0 && n.h > 0);
    const pool = visible.length >= 6 ? visible : nodes;
    let screenW = 0, screenH = 0, minX = Infinity, maxX = -Infinity;
    for (const n of pool) {
      if (n.w > 0) { screenW = Math.max(screenW, n.x + n.w); minX = Math.min(minX, n.x); maxX = Math.max(maxX, n.x + n.w); }
      if (n.h > 0) screenH = Math.max(screenH, n.y + n.h);
    }
    const midX = Number.isFinite(minX) && minX !== maxX ? (minX + maxX) / 2 : screenW / 2;
    const clocks = parseDeckClocks(pool);
    let active = chooseActiveClock(clocks, at, midX);
    const picked = pickTrackFromNodes(pool, active);
    if (!active && clocks.length) {
      // 多个盘都停着且没有历史：按曲目候选所在栏位配对时钟
      let match = null;
      if (picked && picked.cx != null && midX && picked.hasGeo) {
        const cs = sideOfX(picked.cx, midX);
        match = clocks.find(c => c.hasGeo && sideOfX(c.cx, midX) === cs) || null;
        if (match) activeSide = cs;
      }
      active = match || clocks[0];
    }
    updateTrackCandidate(picked, true, res, at);
    if (active) { noClockStreak = 0; noteClk(active, at); }
    else if (++noClockStreak >= 2) { lastClk = null; clkHistory = []; }

    const textCount = nodes.length;
    if (picked) {
      permissionStreak = 0;
      permissionHint = false;
    } else if (textCount < 4) {
      // macOS 探针已确认有辅助功能权限但界面元素过少时，不再误报“需要授权”
      if (IS_MAC && res.permission === true) {
        permissionStreak = 0;
        permissionHint = false;
      } else {
        permissionStreak++;
        if (permissionStreak >= 3) permissionHint = true;
      }
    } else {
      permissionStreak = 0;
      permissionHint = false;
    }
  }

  function handleResult(res, at) {
    if (!res || res.scanFail) {
      consecFail++;
      lastProbeError = (res && res.error) || '探针失败';
      if (consecFail >= 3) scanError = true;
      if (lastOkAt && at - lastOkAt > FAIL_CLEAR_MS) {
        // 超过 10 秒拿不到探针/进程状态：清空旧曲目，避免界面继续显示过期内容
        if (last.running || stableTrack || connected) {
          last = { running: false, windowTitle: '', pid: null, at, uia: null };
          connected = false;
          resetLiveState();
        }
      }
      return;
    }
    consecFail = 0;
    scanError = false;
    lastOkAt = at;
    lastProbeError = '';
    const running = res.running !== false && res.status !== 'not_running';
    if (!running) {
      last = { running: false, windowTitle: '', pid: null, at, uia: null };
      connected = false;
      resetLiveState();
      lastProbeMeta = { status: 'not_running', elapsedMs: 0, truncated: false, textCount: 0, error: '' };
      return;
    }
    if (res.status === 'detect_only') {
      last = { running: true, windowTitle: res.windowTitle || '', pid: res.pid || null, at, uia: null };
      lastProbeMeta = { status: 'detect_only', elapsedMs: Number(res.elapsedMs) || 0, truncated: false, textCount: 0, error: '' };
      return;
    }
    if (res.status === 'window_title_only') {
      last = { running: true, windowTitle: res.windowTitle || '', pid: res.pid || null, at, uia: null };
      lastProbeMeta = { status: 'window_title_only', elapsedMs: 0, truncated: false, textCount: 0, error: '' };
      if (!connected && !autoConnectDisabled) connected = true;
      return;
    }
    last = { running: true, windowTitle: res.windowTitle || '', pid: res.pid || null, at, uia: res };
    // 自动连接：检测到 rekordbox 在运行且用户没主动断开 → 自动连上
    if (!connected && !autoConnectDisabled) connected = true;
    processProbe(res, at);
  }

  function legacyScan(kind, cb) {
    scanAsync(base => {
      if (!base || base.scanOk === false) {
        cb(emptyProbe('read_error', { running: false, scanFail: true, error: '进程检测失败', nodes: [], texts: [] }));
        return;
      }
      if (!base.running) {
        cb(emptyProbe('not_running', { running: false, pid: null, windowTitle: '' }));
        return;
      }
      if (kind === 'detect') {
        cb(normalizeProbeResult({ status: 'detect_only', running: true, pid: base.pid, windowTitle: base.windowTitle }));
        return;
      }
      runProbeAsync(base.pid, uia => {
        if (!uia || uia.status === 'unsupported') {
          cb(normalizeProbeResult({ status: 'window_title_only', running: true, pid: base.pid, windowTitle: base.windowTitle }));
          return;
        }
        cb(normalizeProbeResult(Object.assign({}, uia, {
          running: true,
          pid: base.pid || uia.pid || null,
          windowTitle: base.windowTitle || uia.windowTitle || ''
        })));
      });
    });
  }

  function scanOnce(kind, cb) {
    if (workerUsable()) {
      scanOnceWorker(kind, res => {
        if (res) { cb(res); return; }
        legacyScan(kind, cb);
      });
      return;
    }
    legacyScan(kind, cb);
  }

  function wantUia() { return !autoConnectDisabled; }
  function scanInterval() { return wantUia() ? SCAN_ACTIVE_MS : SCAN_DETECT_MS; }

  function maybeScan(force) {
    if (scanning) return;
    const now = Date.now();
    if (!force && now - lastScanAt < scanInterval()) return;
    scanning = true;
    lastScanAt = now;
    scanOnce(wantUia() ? 'scan' : 'detect', res => {
      scanning = false;
      handleResult(res, Date.now());
    });
  }

  function ensurePump() {
    if (pumpTimer) return;
    pumpTimer = setInterval(() => {
      const now = Date.now();
      if (now - lastDemandAt > DEMAND_TTL_MS) {
        if (now - lastDemandAt > DEMAND_TTL_MS + 45000) {
          clearInterval(pumpTimer);
          pumpTimer = null;
        }
        return;
      }
      maybeScan(false);
    }, 150);
    if (pumpTimer.unref) pumpTimer.unref();
  }

  function refresh() {
    lastDemandAt = Date.now();
    ensurePump();
    maybeScan(false);
    return snapshot();
  }

  function connect() {
    const now = Date.now();
    // 仅在刚刚扫过且确认未运行时才报错；未扫过时先乐观连接，由后台异步扫描补齐
    if (!last.running && last.at > 0 && now - last.at < 6000) {
      const e = new Error('未检测到 rekordbox，请先打开 rekordbox 并切到 PERFORMANCE 模式');
      e.code = 'rekordbox-not-running';
      throw e;
    }
    connected = true;
    autoConnectDisabled = false;
    lastScanAt = 0;
    lastDemandAt = now;
    ensurePump();
    maybeScan(true);
    return snapshot();
  }

  function disconnect() {
    connected = false;
    autoConnectDisabled = true;
    resetLiveState();
    return snapshot();
  }

  function snapshot() {
    const now = Date.now();
    const running = !!last.running;
    if (!running) {
      return {
        source: 'rekordbox', running: false, connected: false,
        pid: last.pid || null, windowTitle: '',
        artist: '', title: '',
        trackSource: 'none',
        probeMode: 'detect-only',
        probeStatus: lastProbeMeta && lastProbeMeta.status ? lastProbeMeta.status : 'not_running',
        probeTextCount: 0,
        probeTruncated: false,
        probeElapsedMs: null,
        updatedAt: last.at || null,
        mode: 'detect-only',
        deck: null,
        scanError: !!scanError,
        consecutiveFailures: consecFail,
        lastOkAt: lastOkAt || null,
        probeError: lastProbeError || '',
        permissionHint: false,
        permissionTip: '',
        playing: false
      };
    }
    const info = parseTrack(last.windowTitle);
    const uia = last.uia || null;
    const liveOn = !!(connected && running);
    if (!liveOn) {
      return {
        source: 'rekordbox', running: true, connected: false,
        pid: last.pid || null, windowTitle: last.windowTitle || '',
        artist: '', title: '',
        trackSource: 'none',
        probeMode: 'detect-only',
        probeStatus: (lastProbeMeta && lastProbeMeta.status) || 'detect_only',
        probeTextCount: 0,
        probeTruncated: false,
        probeElapsedMs: null,
        updatedAt: last.at || null,
        mode: 'detect-only',
        deck: null,
        scanError: !!scanError,
        consecutiveFailures: consecFail,
        lastOkAt: lastOkAt || null,
        probeError: lastProbeError || '',
        permissionHint: false,
        permissionTip: '',
        playing: false
      };
    }
    const probeOk = !!(uia && uia.status === 'ok');
    const useUia = !!(stableTrack && stableTrack.title);
    const finalInfo = useUia ? { artist: stableTrack.artist || '', title: stableTrack.title || '' } : info;
    const pos = lastClk;
    const meta = lastProbeMeta || {};
    const pending = !uia && !lastProbeMeta;
    return {
      source: 'rekordbox', running: true, connected: connected && running,
      pid: last.pid, windowTitle: last.windowTitle || '',
      artist: finalInfo.artist, title: finalInfo.title,
      trackSource: useUia ? 'uia' : 'window-title',
      probeMode: probeOk ? 'uia' : 'window-title',
      probeStatus: meta.status || (uia ? uia.status : (pending ? 'pending' : 'window-title')),
      probeTextCount: meta.textCount || 0,
      probeTruncated: !!meta.truncated,
      probeElapsedMs: meta.elapsedMs != null ? meta.elapsedMs : null,
      probePending: pending,
      updatedAt: last.at || null,
      mode: useUia ? 'uia' : 'window-title',
      scanError: !!scanError,
      consecutiveFailures: consecFail,
      lastOkAt: lastOkAt || null,
      probeError: meta.error || lastProbeError || '',
      permissionHint: !!permissionHint && !useUia,
      permissionTip: (permissionHint && !useUia) ? PERMISSION_TIP : '',
      playing: !!(pos && (Number(pos.rate) || 0) > 0.15),
      deck: pos ? {
        title: finalInfo.title, artist: finalInfo.artist,
        position: pos.position, duration: pos.duration, remaining: pos.remaining,
        rate: Number(pos.rate) || 0, positionAt: Number(pos.positionAt) || (last.at || now),
        ready: useUia
      } : null
    };
  }

  return { refresh, connect, disconnect, snapshot };
}

module.exports = {
  createBridge, scan, parseTrack, pickFromTexts, runProbe, parseClock, parseDeckClock,
  parseDeckClocks, pickTrackFromNodes, normalizeNodes, probeInfo
};