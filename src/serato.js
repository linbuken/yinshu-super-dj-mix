'use strict';
/**
 * Serato 现场联动（Windows）
 *
 * 说明：不接管 Serato 音频，也不注入输入；只检测本机 Serato DJ Pro 进程，
 * 读取其主窗口标题里的曲目信息，作为现场歌词匹配的输入。
 * Serato 未提供窗口标题里的曲目时，running 仍为 true，track 为空。
 */
const { execFileSync, execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function historyDir() {
  return process.env.SERATO_HISTORY_DIR || path.join(os.homedir(), 'Music', '_Serato_', 'History');
}

/** 解析单个 Serato History .m3u，返回曲目条目（最近的在后） */
function parseHistoryFile(file, playlistTime = Date.now()) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const lines = text.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  const out = [];
  let pending = '';
  let seq = 0;
  for (const line of lines) {
    if (line.startsWith('#EXTINF')) {
      pending = line.includes(',') ? line.slice(line.indexOf(',') + 1).trim() : '';
      continue;
    }
    if (line.startsWith('#')) continue;
    const rawPath = line.replace(/^file:\/\//i, '');
    let decoded = rawPath;
    try { decoded = decodeURIComponent(rawPath); } catch {}
    const base = path.basename(decoded).replace(/\.[^.]+$/, '');
    const info = parseTrack(pending || base);
    if (info.title) {
      out.push({
        id: `${path.basename(file)}:${seq}`,
        title: info.title,
        artist: info.artist || '',
        file: decoded,
        playedAt: playlistTime + seq * 1000,
        source: 'serato-history'
      });
      seq++;
    }
    pending = '';
  }
  return out;
}

/** 读取最近的历史曲目，最新的排在最前 */
function history(limit = 50) {
  const dir = historyDir();
  let files = [];
  try {
    files = fs.readdirSync(dir)
      .filter(f => /\.(m3u|m3u8)$/i.test(f))
      .map(f => ({ f, p: path.join(dir, f), t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
      .slice(0, 30);
  } catch {
    return { dir, entries: [], available: false };
  }
  const entries = [];
  for (const f of files) entries.push(...parseHistoryFile(f.p, f.t));
  const seen = new Set();
  const unique = entries
    .sort((a, b) => b.playedAt - a.playedAt)
    .filter(x => {
      const k = (x.artist + '|' + x.title + '|' + x.file).toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, Math.max(1, Math.min(100, Number(limit) || 50)));
  return { dir, available: true, entries: unique };
}

/** Serato 历史播放列表兜底：窗口标题没有曲目时读最新 .m3u */
function historyTrack() {
  const h = history(1);
  const e = h.entries[0];
  return e ? { artist: e.artist, title: e.title } : null;
}

function parseCsvLine(line) {
  const out = [];
  let cur = '', quote = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (quote && line[i + 1] === '"') { cur += '"'; i++; }
      else quote = !quote;
    } else if (c === ',' && !quote) {
      out.push(cur); cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

function parseTasklist(raw) {
  for (const line of String(raw || '').split(/\r?\n/).filter(Boolean)) {
    const cols = parseCsvLine(line);
    const image = (cols[0] || '').replace(/^"|"$/g, '');
    if (/^Serato DJ Pro\.exe$/i.test(image) || /^Serato DJ\.exe$/i.test(image)) {
      return {
        running: true,
        pid: Number(cols[1]) || null,
        // 精简 tasklist（不带 /v）没有窗口标题列，Remote 已连接时会直接提供曲名/艺人；
        // 兼容旧版 /v 输出时仍尽量读取第 9 列。
        windowTitle: (cols[8] || '').replace(/^"|"$/g, '')
      };
    }
  }
  return { running: false, windowTitle: '', pid: null };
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
    out = execFileSync('pgrep', ['-f', 'Serato DJ.*\\.app/Contents/MacOS/'], { encoding: 'utf8', timeout: 5000 });
  } catch (e) {
    if (e && e.status === 1) return { running: false, windowTitle: '', pid: null, scanOk: true };
    return { running: false, windowTitle: '', pid: null, scanOk: false };
  }
  const pids = String(out || '').split(/\r?\n/).map(x => Number(x)).filter(Boolean);
  if (!pids.length) return { running: false, windowTitle: '', pid: null, scanOk: true };
  let title = '';
  for (const pid of pids.slice(0, 4)) { title = macWindowTitle(pid); if (title) break; }
  return { running: true, windowTitle: title, pid: pids[0], scanOk: true };
}

function macScanAsync(cb) {
  execFile('pgrep', ['-f', 'Serato DJ.*\\.app/Contents/MacOS/'], { encoding: 'utf8', timeout: 5000 }, (err, stdout) => {
    if (err) {
      if (err.code === 1 || err.status === 1) { cb({ running: false, windowTitle: '', pid: null, scanOk: true }); return; }
      cb({ running: false, windowTitle: '', pid: null, scanOk: false });
      return;
    }
    const pids = String(stdout || '').split(/\r?\n/).map(x => Number(x)).filter(Boolean);
    if (!pids.length) { cb({ running: false, windowTitle: '', pid: null, scanOk: true }); return; }
    const pid = pids[0];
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
    // 注意：Windows 上 `tasklist /v` 在进程较多时会报 "ERROR: Quota violation"，
    // 导致 Serato 明明在运行却被判定为未启动。这里改用精简列表，只取进程名与 PID；
    // 曲名/艺人/进度由 Serato Remote（OSC）提供，不再依赖窗口标题。
    raw = execFileSync('tasklist', ['/fo', 'csv', '/nh'], {
      encoding: 'utf8', timeout: 5000, windowsHide: true, maxBuffer: 8 * 1024 * 1024
    });
  } catch {
    // scanOk=false 表示检测工具本身失败，不等于 Serato 已退出，调用方不应据此判定掉线
    return { running: false, windowTitle: '', pid: null, scanOk: false };
  }
  return { ...parseTasklist(raw), scanOk: true };
}

/** 异步扫描：避免 tasklist 同步调用阻塞 Node 事件循环导致本地接口整体卡顿 */
function scanAsync(cb) {
  if (process.platform === 'darwin') { macScanAsync(cb); return; }
  execFile('tasklist', ['/fo', 'csv', '/nh'], {
    encoding: 'utf8', timeout: 5000, windowsHide: true, maxBuffer: 8 * 1024 * 1024
  }, (err, stdout) => {
    if (err) { cb({ running: false, windowTitle: '', pid: null, scanOk: false }); return; }
    cb({ ...parseTasklist(stdout), scanOk: true });
  });
}

function parseTrack(title) {
  const s = String(title || '').replace(/^Serato DJ Pro\s*[-–—]?\s*/i, '').trim();
  if (!s) return { artist: '', title: '' };
  const parts = s.split(/\s+[-–—]\s+/).map(x => x.trim()).filter(Boolean);
  if (parts.length >= 2) return { artist: parts[0], title: parts.slice(1).join(' - ') };
  return { artist: '', title: s };
}

function createBridge(opts = {}) {
  const stateFile = opts.stateFile || '';
  let connected = false;
  let scanning = false;
  let last = { running: false, windowTitle: '', pid: null, at: 0, scanOk: true };

  let autoConnectDisabled = false;
  let lastConnectedAt = 0;
  let lastDisconnectedAt = 0;
  let missingSince = 0;
  let lastScanAt = 0;
  let lastSavedAt = 0;
  const SCAN_MIN_INTERVAL = 1500;   // tasklist 最少隔 1.5s 才重新起一次（多个页面轮询会重复调 refresh）
  // Serato 关闭/重启时给一段宽限期，避免一次扫描抖动或切歌瞬间就闪成“未连接”
  const LOST_GRACE_MS = 3500;

  function loadState() {
    if (!stateFile) return;
    try {
      const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (!st || typeof st !== 'object') return;
      autoConnectDisabled = !!st.autoConnectDisabled;
      lastConnectedAt = Number(st.lastConnectedAt) || 0;
      lastDisconnectedAt = Number(st.lastDisconnectedAt) || 0;
      // 不恢复上次的 connected / windowTitle：服务重启后必须由实时进程扫描重新确认，
      // 否则旧窗口标题会在读盘软件已退出时被当成“当前播放”。
    } catch {}
  }

  function saveState(force) {
    if (!stateFile) return;
    const now = Date.now();
    if (!force && now - lastSavedAt < 800) return;
    lastSavedAt = now;
    const data = {
      connected: !!(connected && last.running),
      autoConnectDisabled,
      lastConnectedAt,
      lastDisconnectedAt,
      windowTitle: last.windowTitle || '',
      pid: last.pid || null,
      updatedAt: now
    };
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const tmp = stateFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
      fs.renameSync(tmp, stateFile);
    } catch {}
  }

  loadState();

  function refresh() {
    // 轮询走后台异步扫描，立即返回上次快照；避免 tasklist 阻塞事件循环
    if (!scanning && Date.now() - lastScanAt >= SCAN_MIN_INTERVAL) {
      scanning = true;
      lastScanAt = Date.now();
      scanAsync(info => {
        scanning = false;
        const now = Date.now();
        // 检测命令失败（超时/占用）不是“Serato 退出”，保持上次状态，避免误报掉线
        if (info.scanOk === false) return;

        const prevConnected = connected && !!last.running;
        const prevRunning = !!last.running;
        const prevTitle = String(last.windowTitle || '');

        if (info.running) {
          missingSince = 0;
          last = { ...info, at: now };
          if (!connected && !autoConnectDisabled) {
            connected = true;
            lastConnectedAt = now;
          }
          const nowConnected = connected && !!last.running;
          if (nowConnected !== prevConnected || !prevRunning) saveState(true);
          else if ((last.windowTitle || '') !== prevTitle) saveState(false);
          return;
        }

        // 本次扫描正常但没有 Serato：先进入宽限期，连续确认缺失超过宽限期才真正置为未连接
        if (!missingSince) missingSince = now;
        if (now - missingSince < LOST_GRACE_MS) return;
        if (prevRunning || prevConnected) {
          connected = false;
          if (prevConnected) lastDisconnectedAt = now;
          last = { running: false, windowTitle: '', pid: null, at: now, scanOk: true };
          saveState(true);
        } else if (last.running || last.windowTitle) {
          last = { running: false, windowTitle: '', pid: null, at: now, scanOk: true };
          saveState(false);
        }
      });
    }
    return snapshot();
  }

  function connect() {
    const info = scan();
    if (!info.scanOk) {
      const e = new Error('检测 Serato 进程失败，请稍后重试');
      e.code = 'serato-scan-failed';
      throw e;
    }
    const now = Date.now();
    last = { ...info, at: now };
    if (!last.running) {
      const e = new Error('未检测到 Serato DJ Pro，请先打开 Serato 并进入 Performance 模式');
      e.code = 'serato-not-running';
      throw e;
    }
    missingSince = 0;
    connected = true;
    autoConnectDisabled = false;
    lastConnectedAt = now;
    saveState(true);
    return snapshot();
  }

  function disconnect() {
    connected = false;
    autoConnectDisabled = true;   // 用户主动断开：不再自动连接，直到再次 connect
    lastDisconnectedAt = Date.now();
    saveState(true);
    return snapshot();
  }

  function snapshot() {
    // 只报告实时窗口标题中的当前曲目；History 仅供历史列表使用，
    // 绝不能作为“当前播放”兜底，否则 Serato 退出后仍会残留最后一首历史歌。
    const running = !!last.running;
    const info = running ? parseTrack(last.windowTitle) : { artist: '', title: '' };
    return {
      source: 'serato',
      running,
      connected: connected && running,
      autoConnectDisabled,
      pid: last.pid,
      windowTitle: running ? (last.windowTitle || '') : '',
      artist: info.artist,
      title: info.title,
      trackSource: running && info.title ? 'window-title' : 'none',
      updatedAt: last.at || null,
      lastConnectedAt: lastConnectedAt || null,
      lastDisconnectedAt: lastDisconnectedAt || null,
      persisted: !!stateFile,
      mode: running ? 'window-title' : 'detect-only'
    };
  }

  return { refresh, connect, disconnect, snapshot, history: (limit) => history(limit) };
}

module.exports = { createBridge, scan, parseTrack, parseTasklist, history, parseHistoryFile, historyDir };