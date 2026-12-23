'use strict';
/**
 * rekordbox 现场联动（Windows / macOS）：
 *  - 进程检测：Windows 用 tasklist，macOS 用 pgrep；多实例返回 multiple_instances 富状态
 *  - Windows 下通过常驻探针 tools/rekordbox-probe.ps1（PowerShell UIAutomation）输出 rbprobe-tree/v1 富采集树
 *  - macOS 下通过 bin/mac-<arch>/rekordbox-ax.node（Accessibility 富采集树，不可用时回退 Swift 探针）
 *  - 两端统一走 src/rekordbox-mac.js 语义多盘解析与桥接：2/4 盘、60 秒保持、进度平滑/seek、状态提示
 *  - 曲目切换做相邻两次一致防抖；探针失败/截断有明确降级
 */
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync, execFile, spawn } = require('node:child_process');
const readline = require('node:readline');
const { Worker } = require('node:worker_threads');
const macExtract = require('./rekordbox-mac');

const PROBE = path.join(__dirname, '..', 'tools', 'rekordbox-probe.ps1');
const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
// 只按进程名精确匹配 rekordbox 主程序；不能用 `-f 'rekordbox.*\.app/Contents/MacOS/'`，
// 该正则会同时命中 `rekordbox Helper.app/Contents/MacOS/rekordbox Helper` 等 Chromium 子进程，
// 导致单个 rekordbox 被误判为多个实例（multiple_instances）而停止读取。
const MAC_PGREP_ARGS = ['-x', 'rekordbox'];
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
  ? '未读到 rekordbox 曲目：请在「系统设置 → 隐私与安全性」中开启本软件的“辅助功能”和“完全磁盘访问权限”，然后完全退出并重启应用。若辅助功能已开启仍无效：选中列表中的旧“音术 Super DJ Mix”点「−」删除，再点「+」重新添加“应用程序”中的本软件'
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
// 富采集统一预算：Windows UIA 与 macOS AX 输出同一份 rbprobe-tree/v1（4 盘/多窗口需要更多节点）
const PROBE_MAX_NODES = 4000;
const PROBE_MAX_MS = 6000;
const MAC_MAX_NODES = PROBE_MAX_NODES;
const MAC_MAX_MS = PROBE_MAX_MS;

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
  const titled = rows.filter(r => r.windowTitle);
  if (titled.length > 1) {
    return { running: true, windowTitle: '', pid: titled[0].pid, multiple: true };
  }
  // 多个进程时优先有窗口标题的（启动器 / 后台进程通常没有标题）
  return titled[0] || rows[0];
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
    out = execFileSync('pgrep', MAC_PGREP_ARGS, { encoding: 'utf8', timeout: 5000 });
  } catch (e) {
    if (e && e.status === 1) return { running: false, windowTitle: '', pid: null, scanOk: true };
    return { running: false, windowTitle: '', pid: null, scanOk: false };
  }
  const pids = String(out || '').split(/\r?\n/).map(x => Number(x)).filter(Boolean);
  if (!pids.length) return { running: false, windowTitle: '', pid: null, scanOk: true };
  if (pids.length > 1) return { running: true, windowTitle: '', pid: pids[0], multiple: true, scanOk: true };
  let title = '';
  // macOS 原生探针可用时，窗口标题由探针的 AX 读取一并返回，不再单独调用 osascript（避免额外授权/延迟）
  if (!macProbeUsable()) {
    title = macWindowTitle(pids[0]) || '';
  }
  return { running: true, windowTitle: title, pid: pids[0], scanOk: true };
}

function macScanAsync(cb) {
  execFile('pgrep', MAC_PGREP_ARGS, { encoding: 'utf8', timeout: 5000 }, (err, stdout) => {
    if (err) {
      if (err.code === 1 || err.status === 1) { cb({ running: false, windowTitle: '', pid: null, scanOk: true }); return; }
      cb({ running: false, windowTitle: '', pid: null, scanOk: false });
      return;
    }
    const pids = String(stdout || '').split(/\r?\n/).map(x => Number(x)).filter(Boolean);
    if (!pids.length) { cb({ running: false, windowTitle: '', pid: null, scanOk: true }); return; }
    const pid = pids[0];
    if (pids.length > 1) { cb({ running: true, windowTitle: '', pid, multiple: true, scanOk: true }); return; }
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
        off: !!raw.off,
        help: String(raw.help || '')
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
  return !s || UI_NOISE.test(s) || /Button$|Button\b/.test(s) || macExtract.isSystemNotice(s);
}

/** DJ 曲库常见脏数据：ID3 artist 字段填的是站点 URL（如 www.51mix.com），不能当歌手用 */
function isUrlLikeArtist(s) {
  const v = String(s || '').trim().toLowerCase();
  return /^(?:https?:\/\/|www\.)/.test(v) || /\.(?:com|cn|net|org|top|vip|xyz|me|cc)\b/.test(v);
}

function cleanTrackLine(input) {
  let s = String(input || '').trim();
  if (macExtract.isSystemNotice(s)) return '';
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
    // 真实测量（rekordbox 7.2.13）：title 里塞「歌手 - 歌名」、artist 节点是站点 URL 时，
    // 丢弃 cell 候选，交给上面的 dash 拆分（title 含连字符时 dash 候选已生成）。
    if (isUrlLikeArtist(artist)) continue;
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
 * 从节点序列中解析推子/旋钮当前值（依赖探针输出的 helpText 标识）。
 * rekordbox 7 Mixer 面板：Slider 的 Name 即当前值，helpText 标识控件类型。
 * 返回 { crossfader, channels[], master, trim[], headphonesMix, headphonesLevel }，无推子时返回 null。
 */
function parseFaders(input, at) {
  const nodes = normalizeNodes(input);
  const num = v => { const n = parseFloat(String(v).replace(/[,\s]/g, '')); return Number.isFinite(n) ? n : null; };
  const channels = [], trim = [];
  let crossfader = null, master = null, headphonesMix = null, headphonesLevel = null;
  let found = 0;
  for (const n of nodes) {
    const help = String(n.help || '');
    const v = num(n.t);
    if (help.startsWith('CROSSFADER:')) { crossfader = v; found++; }
    else if (help.startsWith('Channel Fader:')) channels.push({ v, x: n.x, y: n.y });
    else if (help.startsWith('Master Volume:')) master = v;
    else if (help.startsWith('Trim knob:')) trim.push({ v, x: n.x, y: n.y });
    else if (help.startsWith('Headphones MIX')) headphonesMix = v;
    else if (help.startsWith('Headphones Level')) headphonesLevel = v;
  }
  if (!found && !channels.length && master == null && !trim.length && headphonesMix == null && headphonesLevel == null) return null;
  channels.sort((a, b) => a.x - b.x);
  trim.sort((a, b) => a.x - b.x);
  return {
    crossfader, channels: channels.map(c => c.v), master,
    trim: trim.map(c => c.v), headphonesMix, headphonesLevel, at
  };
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
  out.source = out.source || 'uia';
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

/**
 * macOS 签名诊断：读主应用代码签名信息（谁签的、是不是 ad-hoc）。
 * 仅用于诊断包/自检，说明「辅助功能授权失效是否因为签名身份变化」。
 */
function macSigningInfo() {
  if (!IS_MAC) return null;
  const info = { checked: false, authority: '', adHoc: null, identifier: '', requirement: '', error: '' };
  try {
    const { execFileSync } = require('node:child_process');
    const paths = [process.execPath, path.join(__dirname, '..', '..', '..')];
    let d = '';
    for (const p of paths) {
      try {
        d = String(execFileSync('/usr/bin/codesign', ['-dv', '--verbose=4', p], { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'pipe'] }));
        if (d) break;
      } catch (e) {
        // codesign -dv 把信息写到 stderr；execFileSync 抛错时 e.stderr 可能带输出
        const se = e && (e.stderr || e.stdout);
        if (se) { d = String(se); break; }
      }
    }
    if (d) {
      const a = /Authority=([^\r\n]+)/.exec(d);
      const id = /Identifier=([^\r\n]+)/.exec(d);
      info.checked = true;
      info.authority = a ? a[1].trim() : '';
      info.identifier = id ? id[1].trim() : '';
      // ad-hoc 签名：Authority 为空或 codesign 输出含 Signature=adhoc
      info.adHoc = /Signature=adhoc/i.test(d) || !info.authority;
    }
    try {
      const req = String(execFileSync('/usr/bin/codesign', ['-d', '-r-', paths[0]], { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'pipe'] }));
      const rm = /designated\s*=>\s*([^\r\n]+)/.exec(req);
      if (rm) info.requirement = rm[1].trim();
    } catch (e) {
      const se = e && (e.stderr || e.stdout);
      const rm = se && /designated\s*=>\s*([^\r\n]+)/.exec(String(se));
      if (rm) info.requirement = rm[1].trim();
    }
  } catch (e) { info.error = (e && e.message) || String(e); }
  return info;
}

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
    lastError: workerLastErr || '',
    signing: macSigningInfo()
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
      try {
        const raw = JSON.parse(s);
        obj = raw && raw.schema === 'rbprobe-tree/v1' ? macProbeResult(raw, 0) : normalizeProbeResult(raw);
      } catch { return; }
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
const PROBE_TTL = 250;
// 富采集采样间隔 650ms：缓存 TTL 必须明显小于采样间隔，避免拿上一帧重复计算速率
const MAC_PROBE_TTL = PROBE_TTL;

function macProbeArgs(pid) {
  return [String(Number(pid) || 0), String(MAC_MAX_NODES), String(MAC_MAX_MS)];
}

function flattenCaptureForLegacy(capture) {
  const roots = Array.isArray(capture && capture.roots) ? capture.roots : [];
  const nodes = [];
  const texts = [];
  const seenText = new Set();
  let windowTitle = '';
  let bestScore = -Infinity;
  function scan(raw) {
    const n = macExtract.normalizeNode(raw);
    if (!n) return;
    if (macExtract.isLibrary(n) || n.role === 'AXMenuBar' || macExtract.isAuxiliaryWindow(n)) return;
    if (n.role === 'AXWindow' && !n.minimized && n.frame) {
      const titled = String(n.title || '').toLowerCase().includes('rekordbox') ? 1e9 : 0;
      const score = titled + n.frame.width * n.frame.height;
      if (score > bestScore) { bestScore = score; windowTitle = n.title || ''; }
    }
    const t = String(n.value || n.title || '').trim();
    if (t && n.frame && nodes.length < 700) {
      const item = {
        t: t.slice(0, 240), x: Math.round(n.frame.x), y: Math.round(n.frame.y),
        w: Math.round(n.frame.width), h: Math.round(n.frame.height), off: false,
        // 推子/旋钮识别依赖控件的辅助说明文本（Channel Fader: / CROSSFADER: / Master Volume: 等）
        help: String(n.description || n.help || ''),
        role: n.role, value: n.value, title: n.title, id: n.identifier, desc: n.description
      };
      nodes.push(item);
      if (!seenText.has(item.t) && texts.length < 300) { seenText.add(item.t); texts.push(item.t); }
    }
    for (const c of n.children || []) scan(c);
  }
  for (const r of roots) scan(r);
  return { nodes, texts, windowTitle };
}

function translateMacCapture(capture, pid) {
  const started = Date.now();
  let snap = macExtract.extractCapture(capture);
  const flat = flattenCaptureForLegacy(capture);
  const appVersion = String(capture.app_version || (snap.meta && snap.meta.app_version) || '').replace(/^unknown$/i, '');
  const versionMatch = /^(\d{1,4})(?:\.|$)/.exec(appVersion.trim());
  let captureStatus = String(snap.status || 'read_error');
  let reason = snap.reason || '';
  let code = snap.code || captureStatus;
  let deckStatus = captureStatus;
  let decks = Array.isArray(snap.decks) ? snap.decks : [];
  if (versionMatch) {
    const major = Number(versionMatch[1]);
    if (major > 0 && major < 7) {
      captureStatus = 'unsupported_version';
      deckStatus = 'unsupported_version';
      reason = '仅支持 rekordbox 7 及以上版本';
      code = 'unsupported_version';
      decks = [];
    }
  }
  const readyish = captureStatus === 'ready' || captureStatus === 'fields_unreadable';
  const resStatus = readyish ? 'ok' : (captureStatus === 'not_running' ? 'not_running' : 'read_error');
  const mappedDecks = decks.map(d => {
    const state = d.state || (snap.meta && snap.meta['deck_' + d.deck_id + '_state']) || 'stale';
    const rawTitle = String(d.title || '');
    const rawArtist = String(d.artist || '');
    const rawArtistLine = String(d.artist_line || '');
    return {
      deck_id: d.deck_id,
      title: cleanTrackLine(rawTitle),
      artist: cleanTrackLine(rawArtist),
      artist_line: cleanTrackLine(rawArtistLine),
      raw_title: d.raw_title || rawTitle,
      display_title: d.display_title || rawTitle,
      bpm: d.bpm == null ? null : Number(d.bpm),
      playing: d.playing == null ? null : !!d.playing,
      transport: d.transport || null,
      transportSource: d.transportSource || (d.transport ? 'button' : ''),
      master: d.master == null ? null : !!d.master,
      upfader: d.upfader == null ? null : Number(d.upfader),
      position: d.position_ms == null ? null : Number(d.position_ms) / 1000,
      remaining: d.remaining_ms == null ? null : Number(d.remaining_ms) / 1000,
      duration: d.duration_ms == null ? null : Number(d.duration_ms) / 1000,
      positionMs: d.position_ms == null ? null : Number(d.position_ms),
      remainingMs: d.remaining_ms == null ? null : Number(d.remaining_ms),
      durationMs: d.duration_ms == null ? null : Number(d.duration_ms),
      state
    };
  });
  const deckStates = mappedDecks.map(d => d.state);
  const windowTitle = snap.windowTitle || (snap.meta && snap.meta.window_title) || flat.windowTitle || '';
  return normalizeProbeResult({
    status: resStatus,
    source: capture.platform === 'uia' ? 'uia' : 'ax',
    running: captureStatus !== 'not_running',
    pid: Number(String(capture.instance_id || '').replace(/^pid:/, '')) || Number(pid) || null,
    windowTitle,
    permission: captureStatus === 'permission_denied' ? false : capture.permission !== false,
    error: captureStatus === 'permission_denied' ? 'accessibility_not_trusted' : (readyish ? '' : (code || captureStatus)),
    reason,
    code,
    captureSchema: 'rbprobe-tree/v1',
    captureStatus,
    deckStatus,
    confidence: snap.confidence || 'stale',
    decks: mappedDecks,
    deckStates,
    layoutMode: snap.layoutMode || (snap.meta && snap.meta.layout_mode) || null,
    layoutCount: snap.layoutCount || 0,
    appVersion: appVersion || 'unknown',
    instanceId: capture.instance_id || null,
    observedAt: Number.isFinite(Number(snap.observed_at_ms)) ? Number(snap.observed_at_ms) : (Number(capture.observed_at_ms) || Date.now()),
    capturedAtMonotonic: Number(capture.captured_at_monotonic) || 0,
    truncated: !!capture.truncated,
    warnings: (snap.meta && snap.meta.warning) || '',
    elapsedMs: Number.isFinite(Number(capture.elapsedMs)) ? Number(capture.elapsedMs) : Math.max(0, Date.now() - started),
    nodesScanned: Number(capture.nodesScanned) || 0,
    nodes: flat.nodes,
    texts: flat.texts,
    nodeCount: flat.nodes.length
  });
}

function macProbeResult(out, pid) {
  let obj = null;
  if (typeof out === 'string') {
    try { obj = JSON.parse(String(out || '').trim() || '{}'); } catch (e) {
      return normalizeProbeResult(emptyProbe('read_error', { running: true, pid: Number(pid) || null, error: e.message }));
    }
  } else if (out && typeof out === 'object') {
    obj = out;
  }
  if (obj && obj.schema === 'rbprobe-tree/v1') {
    const result = translateMacCapture(obj, pid);
    if (pid && !result.pid) result.pid = Number(pid) || null;
    return result;
  }
  const result = probeResultFromStdout(typeof out === 'string' ? out : JSON.stringify(obj || {}));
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
      if (probeCache.result && probeCache.key === key && now - probeCache.at < MAC_PROBE_TTL) return probeCache.result;
      let result;
      try {
        const out = addon.scan(Number(pid) || 0, MAC_MAX_NODES, MAC_MAX_MS);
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
    if (probeCache.result && probeCache.key === key && now - probeCache.at < MAC_PROBE_TTL) return probeCache.result;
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
    ], { encoding: 'utf8', timeout: 14000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    result = macProbeResult(out, pid);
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
    if (probeCache.result && probeCache.key === key && now - probeCache.at < MAC_PROBE_TTL) {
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
          maxNodes: MAC_MAX_NODES,
          maxMs: MAC_MAX_MS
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
    if (probeCache.result && probeCache.key === key && now - probeCache.at < MAC_PROBE_TTL) {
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
  ], { encoding: 'utf8', timeout: 14000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
    let result;
    if (err) result = emptyProbe('read_error', { running: true, error: err.message });
    else result = macProbeResult(stdout, pid);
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

function createBridge(options = {}) {
  const deps = { probe: runProbeAsync, ...options };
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
  let lastClkAt = 0;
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
  // 窗口可读但零文本节点（JUCE 初始化/视图未就绪）：单独提示，不误导成缺权限
  let windowEmptyStreak = 0;
  // 最近一次时钟所属盘侧（双盘混叠保护用）
  let lastClkSide = null;
  // 推子/x-fader 跟随：由探针 helpText 标识，实时读取 Slider 当前值
  let lastFaders = null;
  let faderStreak = 0;

  // 富采集多盘跟踪（macOS）：每盘独立保存曲名、锚点位置、速率与最后有效读取时间
  let richDecks = new Array(4).fill(null);
  let richActiveId = null;
  let richHolding = false;
  let richHoldReason = '';
  let richStateTip = '';
  let richMinimized = false;
  let richLayoutMode = '';
  let richAppVersion = '';

  const SCAN_ACTIVE_MS = 150;
  const SCAN_DETECT_MS = 1400;
  const DEMAND_TTL_MS = 15000;
  // Windows / macOS 统一 60 秒保持期，与 RICH_HOLD_MS 对齐
  const FAIL_CLEAR_MS = 60000;
  const RICH_HOLD_MS = 60000;
  // 曲名/时长可以保持 60 秒，但播放进度最多外推 2 秒；超过后冻结并标记 stale
  const CLOCK_HOLD_MS = 2000;
  // 播放/暂停按钮原始状态只在短窗口内有效，过期后不再参与判定，避免旧 true 粘滞
  const TRANSPORT_FRESH_MS = 1500;

  function resetLiveState() {
    lastClk = null; clkHistory = []; prevClocks = []; activeSide = null; noClockStreak = 0;
    lastClkAt = 0; lastClkSide = null;
    lastFaders = null; faderStreak = 0;
    stableTrack = null; pendingTrack = null;
    permissionStreak = 0; permissionHint = false;
    windowEmptyStreak = 0;
    lastProbeMeta = null;
    richDecks = new Array(4).fill(null);
    richActiveId = null; richHolding = false; richHoldReason = '';
    richStateTip = ''; richMinimized = false; richLayoutMode = ''; richAppVersion = '';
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
    lastClkAt = at;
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

  function updateTrackCandidate(cand, probeOk, res, at, opts) {
    if (!probeOk) {
      if (stableTrack && at - stableTrack.at > 8000) { stableTrack = null; pendingTrack = null; }
      return;
    }
    const truncated = !!(res && res.truncated);
    if (cand && cand.title) {
      const key = normKey((cand.artist || '') + '|' + cand.title);
      const clockDur = lastClk && Number(lastClk.duration) > 0 ? Number(lastClk.duration) : 0;
      const info = {
        raw: cand.raw || ((cand.artist ? cand.artist + ' - ' : '') + cand.title),
        artist: cand.artist || '',
        title: cand.title,
        key,
        side: (opts && opts.pickedSide != null) ? opts.pickedSide : null
      };
      if (stableTrack && stableTrack.key === key) {
        // 同一曲名保持期间：若活跃时钟时长突然变成另一首（切歌瞬间旧曲名还没刷新），先保留原时长，
        // 让 refresh 输出“切换中”，等新曲名到达后再一起切换；持续超过 1.8 秒才认为是同一首的真实时长更新。
        const prevDur = Number(stableTrack.duration) || 0;
        const mismatch = !!(prevDur > 0 && clockDur > 0 && Math.abs(prevDur - clockDur) > 1.0);
        let nextDur = clockDur || prevDur || null;
        let mismatchSince = 0;
        if (mismatch) {
          const since = Number(stableTrack.durMismatchSince) || 0;
          if (since && at - since > 1800) {
            nextDur = clockDur;
            mismatchSince = 0;
          } else {
            nextDur = prevDur;
            mismatchSince = since || at;
          }
        }
        stableTrack = Object.assign({}, info, {
          at, firstAt: stableTrack.firstAt,
          side: info.side != null ? info.side : (stableTrack.side != null ? stableTrack.side : null),
          duration: nextDur, durMismatchSince: mismatchSince
        });
        pendingTrack = null;
        return;
      }
      // 首次识别直接采用，避免连接后等待过久
      if (!stableTrack && !truncated) {
        stableTrack = Object.assign({}, info, { at, firstAt: at, duration: clockDur || null, durMismatchSince: 0 });
        pendingTrack = null;
        return;
      }
      if (truncated) return; // 截断时降级：不切换曲目
      // 时钟在走且候选与时钟同侧：这是「正在播这首歌」的强证据，跳过两次一致防抖
      if (opts && opts.forceAdopt && !truncated) {
        stableTrack = Object.assign({}, info, { at, firstAt: at, duration: clockDur || null, durMismatchSince: 0 });
        pendingTrack = null;
        return;
      }
      if (pendingTrack && pendingTrack.key === key) {
        stableTrack = Object.assign({}, info, { at, firstAt: at, duration: clockDur || null, durMismatchSince: 0 });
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

  /* ---------- 富采集（macOS 语义多盘）处理 ---------- */

  function richStateTipFor(status, res) {
    switch (status) {
      case 'minimized': return 'rekordbox 窗口已最小化，当前无法实时读取曲目；请恢复窗口，恢复后会自动继续同步';
      case 'modal': return 'rekordbox 有对话框打开，关闭后会自动继续读取';
      case 'offscreen': return 'rekordbox 窗口不在可见屏幕内，请移回可见屏幕';
      case 'unsupported_layout':
      case 'layout_unreadable':
      case 'incomplete_tree': return '请在 rekordbox 中切到 PERFORMANCE 模式（支持双盘 / 四盘），并保持主窗口展开';
      case 'multiple_instances': return '检测到多个 rekordbox 实例，请只保留一个';
      case 'fields_unreadable': return '已连接 rekordbox，但暂时读不到唱盘曲目，正在保留上一首信息';
      // 切歌/切视图时会短暂读不到主窗口：这是可恢复的瞬时态，60 秒保持期内应继续显示上一首，
      // 不能提示用户「请展开主窗口」（实测日志里用户窗口明明是开着的）。
      case 'window_unavailable': return '正在等待 rekordbox 窗口恢复（切歌/切视图期间会短暂读不到），会自动重试';
      case 'unsupported_version': return '仅支持 rekordbox 7 及以上版本';
      case 'permission_denied': return '';
      case 'invalid_capture': return 'rekordbox 读取组件输出异常，正在重试';
      case 'read_error': return '读取 rekordbox 界面失败，正在重试';
      case 'not_running': return '';
      default: return (res && res.reason) ? String(res.reason) : '正在等待 rekordbox 唱盘信息…';
    }
  }

  function expireRichDecks(at) {
    let expiredAny = false;
    for (let i = 0; i < richDecks.length; i++) {
      const d = richDecks[i];
      if (!d) continue;
      // 只在从未有效读过（lastObservedAt=0）或超过 60 秒没有新观测时清空
      if (!d.lastObservedAt || at - d.lastObservedAt > RICH_HOLD_MS) {
        richDecks[i] = null;
        expiredAny = true;
      }
    }
    return expiredAny;
  }

  /**
   * 时钟状态机：位置趋势为主证据，播放/暂停按钮状态只做短窗口辅助。
   * - 连续采样位置不动：即使按钮仍返回 playing=true，也必须在约 1 秒后判定暂停
   * - 按钮返回 playing=false/null 时，位置已明显前进仍可判定播放（按钮状态可能滞后/不暴露）
   * - 按钮状态超过 TRANSPORT_FRESH_MS 未更新即失效，绝不沿用旧 true
   * - seek/跳播只重置锚点，不把位移差当成走带速度
   */
  function pushRichSample(st, pos, t) {
    if (!Array.isArray(st.samples)) st.samples = [];
    const arr = st.samples;
    const last = arr[arr.length - 1];
    if (last && Math.abs(last.at - t) < 5) last.pos = pos;
    else if (!last || t > last.at) arr.push({ at: t, pos });
    while (arr.length > 8) arr.shift();
    while (arr.length > 2 && t - arr[0].at > 2600) arr.shift();
  }

  function assessRichTrend(st, t) {
    const arr = Array.isArray(st.samples) ? st.samples.filter(s => s && s.at <= t + 1 && t - s.at <= 2600) : [];
    if (arr.length < 2) return { state: 'unknown', spanMs: 0, dp: 0, speed: 0, spread: 0 };
    const first = arr[0];
    const last = arr[arr.length - 1];
    const spanMs = Math.max(0, last.at - first.at);
    const dp = last.pos - first.pos;
    let min = last.pos, max = last.pos;
    for (const s of arr) { if (s.pos < min) min = s.pos; if (s.pos > max) max = s.pos; }
    const spread = max - min;
    if (spanMs < 150) return { state: 'unknown', spanMs, dp, speed: 0, spread };
    const speed = dp / (spanMs / 1000);
    // 先看最近一段是否几乎不动（只取末尾连续静止的后缀，避免暂停后仍被暂停前的位移带偏）
    let suffixStart = arr.length - 1;
    while (suffixStart > 0 && Math.abs(arr[suffixStart - 1].pos - last.pos) <= 0.06) suffixStart--;
    let sMin = arr[suffixStart].pos, sMax = arr[suffixStart].pos;
    for (let i = suffixStart; i < arr.length; i++) { if (arr[i].pos < sMin) sMin = arr[i].pos; if (arr[i].pos > sMax) sMax = arr[i].pos; }
    const suffixSpan = Math.max(0, last.at - arr[suffixStart].at);
    const suffixSpread = sMax - sMin;
    if (suffixSpan >= 450 && suffixSpread <= 0.08) {
      return { state: 'stationary', spanMs: suffixSpan, dp: last.pos - arr[suffixStart].pos, speed: 0, spread: suffixSpread };
    }
    if (spanMs >= 300 && dp >= 0.12 && speed >= 0.3 && speed <= 2.6) {
      return { state: 'moving', spanMs, dp, speed, spread };
    }
    if (spanMs >= 1000 && spread <= 0.12) {
      return { state: 'stationary', spanMs, dp, speed: 0, spread };
    }
    return { state: 'unknown', spanMs, dp, speed, spread };
  }

  function applyRichState(st, state, rate) {
    st.playState = state;
    st.playStateAt = Date.now();
    st.rate = Math.max(0, Number(rate) || 0);
    st.playing = state === 'playing';
  }

  function updateRichClock(st, pos, sampleAt, transportHint) {
    const t = Number.isFinite(sampleAt) ? sampleAt : Date.now();
    if (transportHint === false) st.buttonOffStreak = (Number(st.buttonOffStreak) || 0) + 1;
    else st.buttonOffStreak = 0;
    if (st.lastRawPos == null || !st.lastRawAt) {
      st.position = pos;
      st.anchorPos = pos; st.anchorAt = t;
      st.baseRate = st.baseRate > 0.1 ? st.baseRate : 1;
      st.samples = [{ at: t, pos }];
      st.lastRawPos = pos; st.lastRawAt = t; st.recoveringUntil = 0;
      if (transportHint === false) applyRichState(st, 'paused', 0);
      else if (transportHint === true) applyRichState(st, 'playing', 1);
      else applyRichState(st, 'unknown', 0);
      return;
    }
    const elapsed = (t - st.lastRawAt) / 1000;
    const delta = pos - st.lastRawPos;
    if (!(elapsed > 0.05 && elapsed < 10)) {
      // 采样间隔异常（休眠唤醒/重复时间戳）：重置锚点，不把间隔差当成走带速度
      st.position = pos;
      st.anchorPos = pos; st.anchorAt = t;
      st.samples = [{ at: t, pos }];
      st.lastRawPos = pos; st.lastRawAt = t;
      if (transportHint === false) applyRichState(st, 'paused', 0);
      else if (transportHint === true) applyRichState(st, 'playing', 1);
      else if (elapsed >= 10) applyRichState(st, st.playState === 'playing' ? 'playing' : 'unknown', st.playState === 'playing' ? 1 : 0);
      return;
    }
    pushRichSample(st, pos, t);
    const base = st.baseRate > 0.1 ? st.baseRate : 1;
    const recovering = t < (st.recoveringUntil || 0);
    const expected = base * elapsed;
    const deviation = Math.abs(delta - expected);
    const tolerance = recovering ? Math.max(1.5, elapsed * base * 0.25) : 1.5;
    // 只有足够大的位置跳变才算 seek；长时间位置不动（暂停/卡住）不能因为“期望位移变大”被误判成 seek
    const seeking = delta < -1.5
      || (Math.abs(delta) > 1.5 && deviation > tolerance)
      || (Math.abs(delta) > 0.15 && deviation > Math.max(4, expected * 0.75));
    st.position = pos;
    st.lastRawPos = pos; st.lastRawAt = t;
    if (seeking) {
      st.anchorPos = pos; st.anchorAt = t;
      st.recoveringUntil = t + 1500;
      st.seekCount = (st.seekCount || 0) + 1;
      st.samples = [{ at: t, pos }];
      if (transportHint === false) {
        applyRichState(st, 'paused', 0);
      } else {
        const wasPlaying = st.playState === 'playing' || transportHint === true || (transportHint == null && st.rate > 0.15);
        applyRichState(st, wasPlaying ? 'playing' : 'seeking', wasPlaying ? base : 0);
      }
      return;
    }
    const trend = assessRichTrend(st, t);
    const longFlat = Math.abs(delta) < 0.05;
    const stationary = (trend.state === 'stationary' && trend.spanMs >= 400) || (longFlat && elapsed >= 0.45);
    const strongStationary = (trend.state === 'stationary' && trend.spanMs >= 1000) || (longFlat && elapsed >= 1.0);
    const buttonOff = transportHint === false;
    // 按钮明确暂停：先立即暂停；若连续两轮按钮都为 false 但位置仍持续前进，才判定按钮状态卡住，以位置为准恢复播放
    const buttonOffOverridden = buttonOff && (st.buttonOffStreak || 0) >= 2 && trend.state === 'moving';
    let state = st.playState || 'unknown';
    let rate = st.rate || 0;
    if (strongStationary) {
      // 位置整秒不动：按钮即使卡在 playing 也必须暂停，避免歌词继续走
      state = 'paused'; rate = 0;
    } else if (stationary && transportHint !== true) {
      state = 'paused'; rate = 0;
    } else if ((trend.state === 'moving' && !buttonOff) || buttonOffOverridden) {
      let r = Math.min(3, Math.max(0.05, trend.speed));
      if (r >= 0.85 && r <= 1.15) r = 1;
      st.baseRate = 0.8 * base + 0.2 * r;
      state = 'playing'; rate = st.baseRate;
    } else if (buttonOff) {
      state = 'paused'; rate = 0;
    } else if (transportHint === true) {
      if (Math.abs(delta) >= 0.02) {
        let r = Math.min(3, Math.max(0.05, delta / elapsed));
        if (r >= 0.85 && r <= 1.15) r = 1;
        st.baseRate = 0.8 * base + 0.2 * r;
        rate = st.baseRate;
      } else {
        rate = rate > 0.15 ? rate : base;
      }
      state = 'playing';
    } else if (stationary) {
      state = 'paused'; rate = 0;
    } else if (Math.abs(delta) < 0.02) {
      if (state === 'playing') rate = rate > 0.15 ? rate : base;
      else if (state === 'unknown') { /* 等待更多采样，不凭空播放 */ rate = 0; }
      else { state = 'paused'; rate = 0; }
    } else if (delta > 0.02) {
      let r = Math.min(3, Math.max(0.05, delta / elapsed));
      if (r >= 0.85 && r <= 1.15) r = 1;
      st.baseRate = 0.8 * base + 0.2 * r;
      state = 'playing'; rate = st.baseRate;
    } else {
      state = 'paused'; rate = 0;
    }
    st.anchorPos = pos; st.anchorAt = t;
    applyRichState(st, state, rate);
  }

  function updateRichDeck(index, d, res, sampleAt, at, truncated) {
    const title = String(d.title || '').trim();
    if (!title || macExtract.isSystemNotice(title)) return null;
    const artist = String(d.artist || d.artist_line || '').trim();
    const key = normKey(artist + '|' + title);
    const prev = richDecks[index];
    // 读取截断时禁止切歌，沿用上一首并进入 holding
    if (prev && prev.key !== key && truncated) return null;
    const isNewTrack = !prev || prev.key !== key;
    const st = isNewTrack ? {
      id: Number(d.deck_id) || index + 1,
      title, artist, raw: d.raw_title || (artist ? artist + ' - ' + title : title), key,
      position: null, anchorPos: null, anchorAt: 0, rate: 0, baseRate: 1,
      duration: null, remaining: null, bpm: null, playing: null, master: null, upfader: null,
      transportPlaying: null, transportAt: 0, transportSource: '', transportRaw: null,
      playState: 'unknown', playStateAt: 0, samples: [], stationarySince: 0, buttonOffStreak: 0,
      lastRawPos: null, lastRawAt: 0, recoveringUntil: 0, seekCount: 0,
      state: 'observed', observedAt: sampleAt, lastObservedAt: at,
      firstAt: at, updatedAt: at
    } : prev;
    st.id = Number(d.deck_id) || st.id || index + 1;
    st.title = title;
    st.artist = artist;
    st.raw = d.raw_title || (artist ? artist + ' - ' + title : title);
    st.key = key;
    if (d.bpm != null && Number.isFinite(Number(d.bpm))) st.bpm = Number(d.bpm);
    if (d.master !== null && d.master !== undefined) st.master = !!d.master;
    if (d.upfader != null && Number.isFinite(Number(d.upfader))) st.upfader = Math.min(1, Math.max(0, Number(d.upfader)));
    // 只有本轮探针明确返回 playing 才更新传输状态；绝不把上一轮的 true 一直沿用
    const hasTransport = d.playing !== null && d.playing !== undefined;
    if (hasTransport) {
      st.transportPlaying = !!d.playing;
      st.transportAt = sampleAt;
      st.transportSource = d.transportSource || 'button';
      st.transportRaw = d.transport || null;
    }
    const transportFresh = !!(st.transportAt && Math.abs(sampleAt - st.transportAt) <= TRANSPORT_FRESH_MS);
    const transportHint = transportFresh ? st.transportPlaying : null;
    const pos = d.position != null && Number.isFinite(Number(d.position)) ? Number(d.position)
      : (d.positionMs != null && Number.isFinite(Number(d.positionMs)) ? Number(d.positionMs) / 1000 : null);
    const dur = d.duration != null && Number.isFinite(Number(d.duration)) ? Number(d.duration)
      : (d.durationMs != null && Number.isFinite(Number(d.durationMs)) ? Number(d.durationMs) / 1000 : null);
    const rem = d.remaining != null && Number.isFinite(Number(d.remaining)) ? Number(d.remaining)
      : (d.remainingMs != null && Number.isFinite(Number(d.remainingMs)) ? Number(d.remainingMs) / 1000 : null);
    st.lastObservedAt = at;
    st.observedAt = sampleAt;
    st.updatedAt = at;
    st.state = 'observed';
    if (pos != null) updateRichClock(st, pos, sampleAt, transportHint);
    else if (transportHint === false) applyRichState(st, 'paused', 0);
    if (dur != null) st.duration = dur;
    else if (pos != null && rem != null) st.duration = pos + rem;
    if (rem != null) st.remaining = rem;
    else if (st.duration != null && pos != null) st.remaining = Math.max(0, st.duration - pos);
    return st;
  }

  function pickRichActive() {
    const list = [];
    for (let i = 0; i < richDecks.length; i++) {
      const d = richDecks[i];
      if (d && d.title) list.push({ i, d });
    }
    if (!list.length) { richActiveId = null; return null; }
    const moving = list.filter(x => (Number(x.d.rate) || 0) > 0.15);
    const observedMoving = moving.filter(x => x.d.state === 'observed');
    const activeStill = list.find(x => x.i === richActiveId) || null;
    let chosen = null;
    if (activeStill && moving.includes(activeStill) && (activeStill.d.state === 'observed' || !observedMoving.length)) {
      chosen = activeStill;
    } else if (moving.length === 1) {
      chosen = moving[0];
    } else if (moving.length > 1) {
      const pool = observedMoving.length ? observedMoving : moving;
      chosen = pool.find(x => x.d.master === true) || pool.find(x => x.d.playing === true) || pool[0];
    } else if (activeStill) {
      chosen = activeStill;
    } else {
      chosen = list.find(x => x.d.master === true) || list.find(x => x.d.playing === true) || list[0];
    }
    richActiveId = chosen ? chosen.i : null;
    return chosen ? chosen.d : null;
  }

  function syncRichActive(at) {
    const active = pickRichActive();
    if (!active) {
      richActiveId = null;
      stableTrack = null; pendingTrack = null;
      lastClk = null; lastClkAt = 0; lastClkSide = null;
      clkHistory = []; prevClocks = []; noClockStreak = 0;
      return;
    }
    stableTrack = {
      raw: active.raw || ((active.artist ? active.artist + ' - ' : '') + active.title),
      artist: active.artist || '',
      title: active.title,
      key: active.key,
      side: richActiveId,
      at: active.updatedAt || at,
      firstAt: active.firstAt || active.updatedAt || at
    };
    if (active.anchorPos != null) {
      lastClk = {
        position: active.anchorPos,
        duration: active.duration,
        remaining: active.remaining != null ? active.remaining : (active.duration != null ? Math.max(0, active.duration - active.anchorPos) : null),
        rate: Number(active.rate) || 0,
        positionAt: active.anchorAt || active.lastObservedAt || at,
        deckId: active.id,
        playState: active.playState || 'unknown',
        lastObservedAt: active.lastObservedAt || at,
        hasGeo: false
      };
      lastClkAt = active.lastObservedAt || at;
    } else {
      lastClk = null; lastClkAt = 0;
    }
    lastClkSide = null; clkHistory = []; prevClocks = []; noClockStreak = 0;
  }

  /** 推子跟随：Mixer 面板打开时从 help/description 标识的 Slider 读取当前值；面板关闭则保持旧值并累计老化 */
  function applyFadersFromNodes(nodes, at) {
    const faders = parseFaders(nodes, at);
    if (faders) { lastFaders = faders; faderStreak = 0; }
    else if (lastFaders) { lastFaders = Object.assign({}, lastFaders, { at: lastFaders.at, stale: true }); faderStreak++; }
    else { faderStreak = 0; }
  }

  function processRichProbeResult(res, at) {
    const captureStatus = String(res.captureStatus || '');
    const okCapture = captureStatus === 'ready' || captureStatus === 'fields_unreadable';
    const metaBase = {
      status: res.status,
      captureStatus,
      deckStatus: res.deckStatus || captureStatus,
      elapsedMs: Number(res.elapsedMs) || 0,
      truncated: !!res.truncated,
      textCount: 0,
      error: res.error || '',
      reason: res.reason || '',
      code: res.code || '',
      layoutMode: res.layoutMode || '',
      appVersion: res.appVersion || '',
      deckStates: Array.isArray(res.deckStates) ? res.deckStates.slice() : [],
      stateTip: ''
    };
    const sampledRaw = Number(res.observedAt);
    const sampledAt = Number.isFinite(sampledRaw) && Math.abs(sampledRaw - at) < 60000 ? sampledRaw : at;
    if (res.layoutMode) richLayoutMode = res.layoutMode;
    if (res.appVersion) richAppVersion = res.appVersion;
    // 富采集同样要更新混音面板推子，否则 Windows/macOS 快照里的 fader 恒为 null
    applyFadersFromNodes(res.nodes, at);

    if (!okCapture) {
      const st = captureStatus || 'read_error';
      richMinimized = st === 'minimized';
      if (st === 'permission_denied' || res.permission === false) {
        permissionStreak = 3; permissionHint = true;
      } else {
        permissionStreak = 0; permissionHint = false;
      }
      windowEmptyStreak = 0;
      richHolding = true;
      richHoldReason = st;
      let tip = richStateTipFor(st, res);
      const expired = expireRichDecks(at);
      if (expired && !richDecks.some(Boolean)) {
        richHolding = false;
        tip = st === 'minimized'
          ? 'rekordbox 窗口已最小化，超过 60 秒未读取到唱盘信息；请恢复窗口后继续同步'
          : '超过 60 秒未读到 rekordbox 唱盘信息，已停止显示旧曲目';
      }
      richStateTip = tip;
      metaBase.stateTip = tip;
      metaBase.deckStates = richDecks.map(d => d ? (d.state || 'observed') : 'empty');
      lastProbeMeta = metaBase;
      syncRichActive(at);
      return;
    }

    richMinimized = false;
    permissionStreak = 0; permissionHint = false; windowEmptyStreak = 0;
    const decks = Array.isArray(res.decks) ? res.decks : [];
    const truncated = !!res.truncated;
    const observedNow = new Set();
    for (let i = 0; i < decks.length && i < 4; i++) {
      const d = decks[i];
      if (!d) continue;
      const state = d.state || (Array.isArray(res.deckStates) && res.deckStates[i]) || 'stale';
      if (state === 'empty') { richDecks[i] = null; continue; }
      if (state === 'observed' && d.title) {
        const updated = updateRichDeck(i, d, res, sampledAt, at, truncated);
        if (updated) { richDecks[i] = updated; observedNow.add(i); }
      }
    }
    for (let i = decks.length; i < richDecks.length; i++) richDecks[i] = null;
    // 本轮 stale 或未返回的盘：60 秒内保留旧曲名与速度，由本地时钟继续外推
    for (let i = 0; i < richDecks.length; i++) {
      const d = richDecks[i];
      if (d && !observedNow.has(i)) d.state = 'stale';
    }
    const expired = expireRichDecks(at);
    const anyHeld = richDecks.some(d => d && d.state !== 'observed');
    const anyDecks = richDecks.some(Boolean);
    richHolding = anyDecks && (anyHeld || captureStatus === 'fields_unreadable');
    richHoldReason = anyHeld ? 'fields_unreadable' : '';
    const hasObservedTitle = richDecks.some(d => d && d.state === 'observed' && d.title);
    let tip = '';
    if (expired && !anyDecks) tip = '超过 60 秒未读到 rekordbox 唱盘信息，已停止显示旧曲目';
    else if (captureStatus === 'fields_unreadable' && !hasObservedTitle) tip = richStateTipFor('fields_unreadable', res);
    else if (truncated && !hasObservedTitle) tip = 'rekordbox 界面读取被截断，正在重试';
    else if (truncated && richHolding) tip = 'rekordbox 界面读取被截断，已保留上一首曲目与进度';
    richStateTip = tip;
    metaBase.stateTip = tip;
    metaBase.textCount = Array.isArray(res.nodes) ? res.nodes.length : (Number(res.nodeCount) || 0);
    metaBase.deckStates = richDecks.map(d => d ? d.state : 'empty');
    lastProbeMeta = metaBase;
    syncRichActive(at);
  }

  function processProbe(res, at) {
    if (res && res.captureSchema === 'rbprobe-tree/v1' && Array.isArray(res.decks)) {
      processRichProbeResult(res, at);
      return;
    }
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
    // 推子跟随：Mixer 面板打开时从 helpText 标识的 Slider 读取当前值；面板关闭则保持旧值并累计老化
    applyFadersFromNodes(pool, at);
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
    // 实测（rekordbox 7.2.13 双盘换歌）：时钟先切到新盘、曲名防抖滞后，
    // 中间态会把旧盘曲名配上新盘进度一起输出（实测约 1 个扫描周期的混叠）。
    // 若曲名候选与活跃时钟同侧，且「时钟在推进」或「时钟侧已不同于当前曲名侧」，
    // 立即采用该曲名——同侧证据优先于两次一致防抖。
    if (active) { noClockStreak = 0; noteClk(active, at); }
    else if (++noClockStreak >= 2) { lastClk = null; lastClkAt = 0; lastClkSide = null; clkHistory = []; }
    // 盘侧概念只在双盘（两个时钟）时成立；单盘下标题与时钟的 x 分布不同侧是常态，不能当换盘混叠
    if (lastClk && active && active.hasGeo && midX && clocks.length >= 2) lastClkSide = sideOfX(active.cx, midX);
    else if (!lastClk || clocks.length < 2) lastClkSide = null;
    const clockMoving = !!(lastClk && (Number(lastClk.rate) || 0) > 0.15);
    const pickedSide = picked && picked.hasGeo && midX ? sideOfX(picked.cx, midX) : null;
    const activeSideNow = active && active.hasGeo && midX ? sideOfX(active.cx, midX) : null;
    const sideMismatch = !!(stableTrack && stableTrack.side != null && activeSideNow != null && stableTrack.side !== activeSideNow);
    updateTrackCandidate(picked, true, res, at, {
      pickedSide,
      forceAdopt: !!(picked && pickedSide != null && activeSideNow != null && pickedSide === activeSideNow
        && (clockMoving || sideMismatch)),
    });

    const textCount = nodes.length;
    if (picked) {
      permissionStreak = 0;
      permissionHint = false;
      windowEmptyStreak = 0;
    } else if (textCount < 4) {
      if (textCount === 0 && res.status === 'ok') {
        // 实测：JUCE 窗口初始化期 UIA 能连上但一个文本都没有，这不是缺权限，别催用户开辅助功能。
        windowEmptyStreak++;
        permissionStreak = 0;
        permissionHint = false;
      } else if (IS_MAC && res.permission === true) {
        // macOS 探针已确认有辅助功能权限但界面元素过少时，不再误报“需要授权”
        windowEmptyStreak = 0;
        permissionStreak = 0;
        permissionHint = false;
      } else {
        windowEmptyStreak = 0;
        permissionStreak++;
        if (permissionStreak >= 3) permissionHint = true;
      }
    } else {
      permissionStreak = 0;
      permissionHint = false;
      windowEmptyStreak = 0;
    }
  }

  function handleResult(res, at) {
    if (!res || res.scanFail) {
      consecFail++;
      lastProbeError = (res && res.error) || '探针失败';
      if (consecFail >= 3) scanError = true;
      if (lastOkAt && at - lastOkAt > FAIL_CLEAR_MS) {
        // 超过保持期（macOS 60 秒 / Windows 10 秒）拿不到探针状态：清空旧曲目，避免显示过期内容
        if (last.running || stableTrack || connected) {
          last = { running: false, windowTitle: '', pid: null, at, uia: null };
          connected = false;
          resetLiveState();
        }
      } else if (richDecks.some(Boolean)) {
        // 探针超时/崩溃：60 秒内保留曲名并让进度按上一速率继续外推
        richHolding = true;
        richHoldReason = 'probe_error';
        const expired = expireRichDecks(at);
        const anyLeft = richDecks.some(Boolean);
        if (!anyLeft) richHolding = false;
        richStateTip = !anyLeft
          ? '超过 60 秒未读到 rekordbox 唱盘信息，已停止显示旧曲目'
          : '读取 rekordbox 超时或失败，正在保留上一首信息';
        syncRichActive(at);
        if (!lastProbeMeta) lastProbeMeta = { status: 'read_error', elapsedMs: 0, truncated: false, textCount: 0, error: '' };
        lastProbeMeta.stateTip = richStateTip;
        lastProbeMeta.captureStatus = 'probe_error';
        lastProbeMeta.error = lastProbeError;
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
      if (base.multiple && kind !== 'detect') {
        cb(normalizeProbeResult({
          status: 'read_error', running: true, pid: base.pid || null, windowTitle: '',
          source: IS_MAC ? 'ax' : 'uia', captureSchema: 'rbprobe-tree/v1', captureStatus: 'multiple_instances',
          deckStatus: 'multiple_instances', reason: '发现多个 rekordbox 实例，已暂停读取', code: 'multiple_instances',
          decks: [], deckStates: [], nodes: [], texts: [], permission: true
        }));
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
    if (options.scan) return cb(options.scan(kind));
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

  function advanceClock(clk, now) {
    const base = Number(clk.position) || 0;
    const duration = clk.duration != null && Number.isFinite(Number(clk.duration)) ? Number(clk.duration) : null;
    const rate = Number(clk.rate) || 0;
    const at = Number(clk.positionAt) || now;
    let p = base;
    if (rate > 0.001) p += Math.max(0, now - at) / 1000 * rate;
    p = Math.max(0, p);
    if (duration != null && duration > 0) p = Math.min(duration, p);
    let remaining = clk.remaining != null && Number.isFinite(Number(clk.remaining)) ? Number(clk.remaining) : null;
    if (duration != null && duration > 0) remaining = Math.max(0, duration - p);
    return { position: p, duration, remaining };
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
        probeCaptureStatus: '',
        probeReason: '',
        probeTextCount: 0,
        probeTruncated: false,
        probeElapsedMs: null,
        updatedAt: last.at || null,
        mode: 'detect-only',
        deck: null,
        decks: [],
        layoutMode: null,
        appVersion: '',
        holding: false,
        holdRemainingMs: 0,
        scanError: !!scanError,
        consecutiveFailures: consecFail,
        lastOkAt: lastOkAt || null,
        probeError: lastProbeError || '',
        permissionHint: false,
        permissionTip: '',
        windowEmpty: false,
        windowEmptyTip: '',
        minimized: false,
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
        probeCaptureStatus: '',
        probeReason: '',
        probeTextCount: 0,
        probeTruncated: false,
        probeElapsedMs: null,
        updatedAt: last.at || null,
        mode: 'detect-only',
        deck: null,
        decks: [],
        layoutMode: null,
        appVersion: '',
        holding: false,
        holdRemainingMs: 0,
        scanError: !!scanError,
        consecutiveFailures: consecFail,
        lastOkAt: lastOkAt || null,
        probeError: lastProbeError || '',
        permissionHint: false,
        permissionTip: '',
        windowEmpty: false,
        windowEmptyTip: '',
        minimized: false,
        playing: false
      };
    }
    const probeOk = !!(uia && uia.status === 'ok');
    const pos0 = lastClk;
    // 混叠保护（实测双盘/单盘换歌）：时钟已切到另一盘或总时长明显变成另一首、曲名还停在旧曲时，
    // 不输出「旧曲名+新歌进度/时长」的错误组合，宁可显示切换中等待曲名追上。
    const clkSideMismatch = !!(pos0 && lastClkSide != null
      && stableTrack && stableTrack.side != null && lastClkSide !== stableTrack.side);
    const clkDurMismatch = !!(pos0 && stableTrack
      && Number(stableTrack.duration) > 0 && Number(pos0.duration) > 0
      && Math.abs(Number(stableTrack.duration) - Number(pos0.duration)) > 1.0);
    const clkDeckMismatch = !!(clkSideMismatch || clkDurMismatch);
    const useUia = !!(stableTrack && stableTrack.title && !macExtract.isSystemNotice(stableTrack.title)) && !clkDeckMismatch;
    let finalInfo = clkDeckMismatch ? { artist: '', title: '' } : (useUia ? { artist: stableTrack.artist || '', title: stableTrack.title || '' } : info);
    if (macExtract.isSystemNotice(finalInfo.title) || macExtract.isSystemNotice(finalInfo.artist)) {
      finalInfo = { artist: '', title: '' };
    }
    const pos = lastClk;
    const meta = lastProbeMeta || {};
    const pending = !uia && !lastProbeMeta;
    const activeRich = richActiveId != null ? richDecks[richActiveId] : null;
    const holding = !!(pos && (richHolding || (activeRich && activeRich.state && activeRich.state !== 'observed')));
    const clockAgeMs = lastClkAt ? Math.max(0, now - lastClkAt) : null;
    // 60 秒保持只用于曲名/时长；进度时钟超过 CLOCK_HOLD_MS 没有新观测就冻结，不能再按旧速率外推
    const clockStale = !!(pos && clockAgeMs !== null && clockAgeMs > CLOCK_HOLD_MS);
    const readClockFresh = !!(probeOk && !holding && clockAgeMs !== null && clockAgeMs < CLOCK_HOLD_MS
      && pos && Number.isFinite(Number(pos.position)) && Number.isFinite(Number(pos.rate)));
    const liveAt = clockStale && pos ? Math.min(now, (Number(pos.positionAt) || now) + CLOCK_HOLD_MS) : now;
    const live = pos ? advanceClock(pos, liveAt) : null;
    const effectiveRate = !pos || clockStale ? 0 : Math.max(0, Number(pos.rate) || 0);
    const playState = !pos ? 'unknown' : (clockStale ? 'stale' : (pos.playState || (effectiveRate > 0.15 ? 'playing' : 'paused')));
    const playing = !!(pos && !clockStale && playState === 'playing');
    const clockFreshness = !pos ? 'unavailable'
      : (clockStale ? 'stale'
        : (holding && live ? 'holding' : (readClockFresh ? 'live' : 'stale')));
    const stateTip = meta.stateTip || richStateTip || '';
    const richDeckList = [];
    for (let i = 0; i < richDecks.length; i++) {
      const d = richDecks[i];
      if (!d) continue;
      const lastObs = Number(d.lastObservedAt) || 0;
      const deckAgeMs = lastObs ? Math.max(0, now - lastObs) : null;
      const deckStale = !lastObs || now - lastObs > CLOCK_HOLD_MS;
      const deckRate = deckStale ? 0 : Math.max(0, Number(d.rate) || 0);
      const deckState = deckStale ? 'stale' : (d.playState || 'unknown');
      const anchorAt = Number(d.anchorAt) || lastObs || now;
      const dl = d.anchorPos != null ? advanceClock({
        position: d.anchorPos, duration: d.duration, remaining: d.remaining,
        rate: d.rate, positionAt: anchorAt
      }, deckStale ? Math.min(now, anchorAt + CLOCK_HOLD_MS) : now) : null;
      richDeckList.push({
        deckIndex: i, id: d.id, title: d.title, artist: d.artist,
        state: d.state, holding: d.state !== 'observed',
        clockFreshness: deckStale ? 'stale' : (d.state === 'observed' ? 'live' : 'holding'),
        clockAgeMs: deckAgeMs,
        playState: deckState,
        playing: !deckStale && deckState === 'playing',
        transportPlaying: d.transportPlaying,
        transportAt: d.transportAt || null,
        master: d.master, upfader: d.upfader, bpm: d.bpm,
        position: dl ? dl.position : null,
        duration: dl ? dl.duration : (d.duration != null ? d.duration : null),
        remaining: dl ? dl.remaining : d.remaining,
        rate: deckRate,
        positionAt: deckStale ? anchorAt : now,
        ready: !!(d.anchorPos != null && d.title)
      });
    }
    return {
      source: 'rekordbox', running: true, connected: connected && running,
      pid: last.pid, windowTitle: last.windowTitle || '',
      artist: finalInfo.artist, title: finalInfo.title,
      trackSource: clkDeckMismatch ? 'switching' : (useUia ? 'uia' : 'window-title'),
      probeMode: (probeOk || (uia && uia.captureSchema === 'rbprobe-tree/v1')) ? 'uia' : 'window-title',
      probeStatus: meta.status || (uia ? uia.status : (pending ? 'pending' : 'window-title')),
      probeCaptureStatus: meta.captureStatus || '',
      probeReason: stateTip || meta.reason || '',
      probeTextCount: meta.textCount || 0,
      probeTruncated: !!meta.truncated,
      probeElapsedMs: meta.elapsedMs != null ? meta.elapsedMs : null,
      probePending: pending,
      layoutMode: meta.layoutMode || richLayoutMode || null,
      appVersion: meta.appVersion || richAppVersion || '',
      updatedAt: last.at || null,
      mode: useUia ? 'uia' : 'window-title',
      scanError: !!scanError,
      consecutiveFailures: consecFail,
      lastOkAt: lastOkAt || null,
      probeError: meta.error || lastProbeError || '',
      permissionHint: !!permissionHint,
      permissionTip: permissionHint ? PERMISSION_TIP : '',
      windowEmpty: !!(stateTip || windowEmptyStreak >= 2),
      windowEmptyTip: stateTip || (windowEmptyStreak >= 2
        ? 'rekordbox 窗口还没加载完成（刚启动或刚切视图）：等它显示曲目列表后会自动读到；若长时间如此，请切到 PERFORMANCE 视图。'
        : ''),
      minimized: !!richMinimized,
      holding,
      holdRemainingMs: holding && lastClkAt ? Math.max(0, RICH_HOLD_MS - (now - lastClkAt)) : 0,
      clockFreshness,
      clockStale,
      clockAgeMs,
      clockObservedAt: lastClkAt || null,
      playState,
      playing,
      // 推子/x-fader 跟随：Mixer 面板打开时实时读值；面板关闭或未读到时按时间老化，不谎称实时
      fader: lastFaders ? {
        crossfader: lastFaders.crossfader,
        channels: lastFaders.channels,
        master: lastFaders.master,
        trim: lastFaders.trim,
        headphonesMix: lastFaders.headphonesMix,
        headphonesLevel: lastFaders.headphonesLevel,
        observedAt: lastFaders.at,
        ageMs: Math.max(0, now - (lastFaders.at || now)),
        present: faderStreak === 0 && !lastFaders.stale
      } : null,
      decks: richDeckList,
      deck: pos && live ? {
        title: finalInfo.title, artist: finalInfo.artist,
        position: live.position, duration: live.duration, remaining: live.remaining,
        rate: effectiveRate, playState,
        clockFreshness, clockAgeMs,
        playing,
        positionAt: now, ready: useUia,
        deckIndex: richActiveId != null ? richActiveId : null,
        deckId: pos.deckId != null ? pos.deckId : null,
        bpm: activeRich ? activeRich.bpm : null,
        master: activeRich ? activeRich.master : null,
        upfader: activeRich ? activeRich.upfader : null,
        transportPlaying: activeRich ? activeRich.transportPlaying : null,
        transportAt: activeRich ? activeRich.transportAt : null,
        holding
      } : null
    };
  }

  return { refresh, connect, disconnect, snapshot };
}

module.exports = {
  createBridge, scan, parseTrack, pickFromTexts, runProbe, parseClock, parseDeckClock,
  parseDeckClocks, parseFaders, pickTrackFromNodes, normalizeNodes, probeInfo,
  MAC_PGREP_ARGS, macTranslate: translateMacCapture, macProbeFromOutput: macProbeResult, cleanTrackLine
};
