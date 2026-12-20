'use strict';
/**
 * Serato DJ Pro Remote（只读）适配器。
 *
 * 协议实现来自 MIT 许可的 connectors/serato 模块：
 * - Serato 作为 TCP 客户端连接本机
 * - Bonjour 广播 _SeratoIOSRemote._tcp
 * - OSC 握手/订阅/状态解析
 *
 * 暴露：Deck 曲目、播放位置、速率、双盘与视频横切/竖推。
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { RemoteServer } = require('./serato-remote/remote/server.js');
const { DEFAULT_SUBSCRIPTION_TOPICS } = require('./serato-remote/remote/types.js');

const emptyDeck = () => ({ title: '', artist: '', file: '', valid: false, position: 0, rate: 0, positionAt: 0 });

function findDnsSd() {
  const candidates = [
    'C:\\Windows\\System32\\dns-sd.exe',
    'C:\\Program Files\\Bonjour\\dns-sd.exe',
    'C:\\Program Files (x86)\\Bonjour\\dns-sd.exe',
    '/usr/bin/dns-sd'
  ];
  return candidates.find(p => { try { return fs.existsSync(p); } catch { return false; } }) || 'dns-sd';
}

/** 清理上次服务异常退出遗留的 dns-sd 广播进程（否则新广播会撞名/指向旧端口）。 */
function cleanupStalePublishers(instance) {
  if (process.platform === 'darwin') {
    return new Promise(resolve => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      try {
        const marker = String(instance || 'YINSHU').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const child = spawn('pkill', ['-f', '_SeratoIOSRemote._tcp.*' + marker], { stdio: 'ignore' });
        child.on('error', finish);
        child.on('exit', finish);
        const timer = setTimeout(finish, 2000);
        if (timer.unref) timer.unref();
      } catch { finish(); }
    });
  }
  if (process.platform !== 'win32') return Promise.resolve();
  return new Promise(resolve => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    try {
      const marker = String(instance || 'YINSHU').replace(/'/g, "''");
      const script = "$p = Get-CimInstance Win32_Process -Filter \"Name='dns-sd.exe'\" | Where-Object { $_.CommandLine -like '*_SeratoIOSRemote._tcp*' -and $_.CommandLine -like '*" + marker + "*' }; "
        + "$p | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
      const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: 'ignore', windowsHide: true });
      ps.on('error', finish);
      ps.on('exit', finish);
      const timer = setTimeout(finish, 2500);
      if (timer.unref) timer.unref();
    } catch {
      finish();
    }
  });
}

function makeSeratoRemote(opts = {}) {
  const label = opts.label || 'YINSHU';
  const instance = opts.instance || `${label} @ yinshu-readonly.local`;
  let server = null;
  let publisher = null;
  let error = '';
  let port = null;
  let connected = false;
  let advertiseTimer = null;
  let advertiseWatchdog = null;
  let advertiseRestarts = 0;
  let lastAdvertiseAt = 0;
  let publishedAt = 0;
  let lastConnectedAt = 0;
  let lastSessionClosedAt = 0;
  let lastDisconnectedAt = 0;
  let disconnectTimer = null;
  let publisherStderr = '';
  let decks = [emptyDeck(), emptyDeck(), emptyDeck(), emptyDeck()];
  let videoMixer = { crossfader: null, upfaders: {} };
  let selectedDeck = 0;
  let manualDeck = null;
  const sessions = new Set();

  const killPublisherOnExit = () => {
    try { if (publisher) publisher.kill(); } catch {}
  };
  if (typeof process !== 'undefined' && typeof process.once === 'function') {
    process.once('exit', killPublisherOnExit);
  }

  function clearAdvertiseTimers() {
    if (advertiseTimer) { clearTimeout(advertiseTimer); advertiseTimer = null; }
    if (advertiseWatchdog) { clearInterval(advertiseWatchdog); advertiseWatchdog = null; }
  }

  function publisherAlive() {
    return !!(publisher && publisher.exitCode === null && !publisher.killed);
  }

  function scheduleAdvertise(delay, reason) {
    if (!server || !port) return;
    if (advertiseTimer) clearTimeout(advertiseTimer);
    advertiseTimer = setTimeout(() => {
      advertiseTimer = null;
      if (server && port) advertise(port, reason || 'retry');
    }, Math.max(0, Number(delay) || 0));
    if (advertiseTimer.unref) advertiseTimer.unref();
  }

  /** 广播进程健康时绝不重启；只有真正缺失时才补发，避免切换瞬间广播闪烁 */
  function ensurePublisherAlive(reason) {
    if (!server || !port) return;
    if (publisherAlive()) return;
    scheduleAdvertise(300, reason || 'ensure');
  }

  function resetDeckState() {
    decks = [emptyDeck(), emptyDeck(), emptyDeck(), emptyDeck()];
    videoMixer = { crossfader: null, upfaders: {} };
    selectedDeck = 0;
    manualDeck = null;
  }

  let testBypassPaired = false;

  /** 只有真正完成配对的会话才算在线；未配对/重连中的半开连接不能维持 connected */
  function pairedSessionCount() {
    let n = 0;
    for (const s of sessions) if (s && s._paired) n++;
    return n;
  }

  function reset() {
    connected = false;
    testBypassPaired = false;
    resetDeckState();
  }

  function receive(address, args) {
    if (!connected) return;
    const normalized = v => Number.isFinite(v) && v >= 0 && v <= 1 ? v : null;
    if (address === '/Status/Video/Mixer/Crossfader') {
      videoMixer.crossfader = normalized(args[0]);
      return;
    }
    if (address === '/Status/Video/Deck/Mixer/Upfader') {
      if (Number.isInteger(args[0]) && args[0] >= 0 && args[0] <= 3) {
        videoMixer.upfaders[args[0]] = normalized(args[1]);
      }
      return;
    }
    const idx = args[0];
    if (!Number.isInteger(idx) || idx < 0 || idx > 3) return;
    const deck = decks[idx];
    if (address === '/Status/Deck/Song/Title' && typeof args[1] === 'string') {
      if (deck.title !== args[1]) {
        Object.assign(deck, emptyDeck());
        deck.title = args[1];
      }
    } else if (address === '/Status/Deck/Song/Artist' && typeof args[1] === 'string') {
      deck.artist = args[1];
    } else if (address === '/Status/Deck/Song/Filepath' && typeof args[1] === 'string') {
      if (deck.file !== args[1]) Object.assign(deck, { file: args[1], valid: false, positionAt: 0, position: 0, rate: 0 });
    } else if (address === '/Status/Deck/Song/Valid') {
      deck.valid = args[1] === 1;
      if (!deck.valid) { deck.positionAt = 0; deck.rate = 0; }
    } else if (address === '/Status/Deck/Playhead' && args.length >= 3 && Number.isFinite(args[1]) && Number.isFinite(args[2])) {
      deck.position = args[1];
      deck.rate = args[2];
      deck.positionAt = Date.now();
    }
  }

  function chooseDeck() {
    if (manualDeck != null) return { index: manualDeck, reason: '手动锁定 ' + 'ABCD'[manualDeck] };
    const ready = decks.map((d, i) => ({ d, i })).filter(x => x.d.ready);
    const playing = ready.filter(x => Number.isFinite(x.d.rate) && Math.abs(x.d.rate) > 0.001);
    if (!playing.length) {
      if (ready.some(x => x.i === selectedDeck)) return { index: selectedDeck, reason: '保留当前唱盘' };
      return { index: ready[0] ? ready[0].i : selectedDeck, reason: '等待播放' };
    }
    if (playing.length === 1) return { index: playing[0].i, reason: '单盘播放' };

    const up = videoMixer.upfaders || {};
    const a = playing.find(x => x.i === 0);
    const b = playing.find(x => x.i === 1);
    let upA = up[0];
    let upB = up[1];
    // 部分 Serato 版本竖推索引是 1/2，而不是 0/1。
    if ((!Number.isFinite(upA) || !Number.isFinite(upB)) && Number.isFinite(up[1]) && Number.isFinite(up[2])) {
      upA = up[1];
      upB = up[2];
    }
    if (a && b && Number.isFinite(upA) && Number.isFinite(upB)) {
      const lead = upB - upA;
      if (lead >= 0.15 && upB >= 0.2) return { index: 1, reason: '竖推 B 更高' };
      if (lead <= -0.15) return { index: 0, reason: '竖推 A 更高' };
    }
    const cross = videoMixer.crossfader;
    if (Number.isFinite(cross)) {
      if (cross < 0.45) return { index: 0, reason: '交叉推子偏 A' };
      if (cross > 0.55) return { index: 1, reason: '交叉推子偏 B' };
      if (playing.some(x => x.i === selectedDeck)) return { index: selectedDeck, reason: '交叉推子在交接区，保持当前字幕' };
    }
    return { index: playing[0].i, reason: '多盘播放，跟随第一个在播唱盘' };
  }

  function snapshot() {
    const now = Date.now();
    // 配对会话断开后立即对外表现为未连接（内部保留 4 秒宽限期用于状态缓冲）；
    // 这样半开连接/ECONNRESET 重连不会把上一场 Serato 的旧 Deck 一直挂在“已连接”上。
    const liveConnected = !!connected && (pairedSessionCount() > 0 || testBypassPaired);
    if (!liveConnected) {
      // 断线后不把上一场会话的 Deck 当作当前曲目返回；内部状态在宽限期结束时也会清空。
      return {
        running: !!server,
        listening: port,
        connected: false,
        error,
        label,
        instance,
        deckIndex: 0,
        deck: emptyDeck(),
        selection: { index: 0, reason: '等待连接' },
        decks: [emptyDeck(), emptyDeck(), emptyDeck(), emptyDeck()],
        videoMixer: { crossfader: null, upfaders: {} },
        lastConnectedAt,
        lastSessionClosedAt: lastSessionClosedAt || null,
        lastDisconnectedAt: lastDisconnectedAt || null,
        advertise: {
          pid: (publisher && publisher.pid) || 0,
          alive: publisherAlive(),
          publishedAt,
          lastAdvertiseAt,
          restarts: advertiseRestarts
        }
      };
    }
    for (const d of decks) {
      d.ageMs = d.positionAt ? Math.max(0, now - d.positionAt) : 0;
      // 已装盘但尚未开始播放时 Serato 可能只下发 Title/Valid，不下发 Playhead；
      // 这种情况仍应视为当前曲目（暂停在 0 秒），不能因为缺少 positionAt 就丢掉整首歌。
      const fresh = d.rate === 0 || (d.positionAt && now - d.positionAt < 1500);
      d.ready = !!(d.valid && (d.file || d.title) && fresh);
    }
    const picked = chooseDeck();
    selectedDeck = picked.index;
    const deck = decks[selectedDeck] || decks[0];
    return {
      running: !!server,
      listening: port,
      connected: true,
      error,
      label,
      instance,
      deckIndex: selectedDeck,
      deck,
      selection: picked,
      decks: decks.map(d => ({ ...d })),
      videoMixer: { crossfader: videoMixer.crossfader, upfaders: { ...videoMixer.upfaders } },
      lastConnectedAt,
      lastSessionClosedAt: lastSessionClosedAt || null,
      lastDisconnectedAt: lastDisconnectedAt || null,
      advertise: {
        pid: (publisher && publisher.pid) || 0,
        alive: publisherAlive(),
        publishedAt,
        lastAdvertiseAt,
        restarts: advertiseRestarts
      }
    };
  }

  async function start() {
    if (server) return snapshot();
    error = '';
    reset();
    port = null;
    publisherStderr = '';
    advertiseRestarts = 0;
    lastAdvertiseAt = 0;
    publishedAt = 0;
    lastConnectedAt = 0;
    lastSessionClosedAt = 0;
    lastDisconnectedAt = 0;
    server = new RemoteServer({
      host: '127.0.0.1',
      port: 0,
      peerName: instance,
      peerUuid: label,
      subscribeTopics: DEFAULT_SUBSCRIPTION_TOPICS,
      maxFrameBytes: 1 << 20
    });
    server.on('session', session => {
      sessions.add(session);
      session._paired = false;
      session._createdAt = Date.now();
      session._lastActivityAt = session._createdAt;
      const touch = () => { session._lastActivityAt = Date.now(); };
      session.on('ping', touch);
      session.on('paired', () => {
        touch();
        const wasPaired = !!session._paired;
        const hadOtherPaired = [...sessions].some(x => x !== session && x._paired);
        session._paired = true;
        // 新的配对会话到来时清掉上一场会话遗留的 Deck，避免旧歌在新连接上继续显示。
        if (!wasPaired && !hadOtherPaired) resetDeckState();
        if (disconnectTimer) { clearTimeout(disconnectTimer); disconnectTimer = null; }
        connected = true;
        lastConnectedAt = Date.now();
        error = '';
      });
      session.on('status', msg => {
        touch();
        if (!session._paired) return;
        receive(msg.address, (msg.args || []).map(a => a.value));
      });
      session.on('closed', () => {
        const wasPaired = !!session._paired;
        session._paired = false;
        sessions.delete(session);
        if (!server || !wasPaired) return;
        lastSessionClosedAt = Date.now();
        if (!pairedSessionCount()) {
          // 只有已配对会话都断开才进入宽限期；未配对连接的反复建连/断开不能重置计时器或维持旧状态
          if (disconnectTimer) clearTimeout(disconnectTimer);
          const closedAt = lastSessionClosedAt;
          if (connected || decks.some(d => d && (d.title || d.file || d.valid))) {
            disconnectTimer = setTimeout(() => {
              disconnectTimer = null;
              if (pairedSessionCount()) return;
              if (lastSessionClosedAt !== closedAt) return;
              connected = false;
              resetDeckState();
              lastDisconnectedAt = Date.now();
            }, 4000);
            if (disconnectTimer.unref) disconnectTimer.unref();
          } else {
            connected = false;
          }
          // 只有广播进程真的不在了才补发；健康广播保持常驻，不因会话关闭而重启
          ensurePublisherAlive('session-closed');
        }
      });
      session.on('error', e => {
        touch();
        error = e && e.message ? e.message : String(e);
      });
    });
    server.on('error', e => { error = e && e.message ? e.message : String(e); });
    port = await server.start();
    await cleanupStalePublishers(instance);
    advertise(port, 'start');
    startWatchdog();
    return snapshot();
  }

  function startWatchdog() {
    if (advertiseWatchdog) clearInterval(advertiseWatchdog);
    advertiseWatchdog = setInterval(() => {
      if (!server || !port) return;
      if (!publisherAlive()) {
        scheduleAdvertise(400, 'watchdog');
      }
      // 长期未配对的半开握手连接及时清理；已配对会话交给 TCP keepalive，避免暂停播放时误判断开
      const now = Date.now();
      for (const s of sessions) {
        if (!s._paired && now - (s._createdAt || now) > 15000) {
          try { s.close(); } catch {}
        }
      }
      // 健康广播进程保持常驻，不做周期性 kill/重启，避免每分钟出现一次广播空窗
    }, 5000);
    if (advertiseWatchdog.unref) advertiseWatchdog.unref();
  }

  function advertise(listenPort, reason) {
    try {
      if (advertiseTimer) { clearTimeout(advertiseTimer); advertiseTimer = null; }
      // 已有健康广播且同一端口/实例：直接复用，不重启进程
      if (publisherAlive() && port === listenPort) {
        lastAdvertiseAt = Date.now();
        return;
      }
      if (publisher) {
        const old = publisher;
        publisher = null;
        try { old.kill(); } catch {}
      }
      const dnsSd = findDnsSd();
      publisherStderr = '';
      // 注意：Windows 的 dns-sd 加 -lo 会走 LocalOnly 模式（只在本进程可见），
      // Serato 的 External Control 就发现不了我们。必须用普通 -P 代理注册。
      // 目标 IP 仍固定为 127.0.0.1，外部设备即使收到广播也连不上本机服务。
      const proc = spawn(dnsSd, [
        '-P', instance,
        '_SeratoIOSRemote._tcp', 'local.',
        String(listenPort), 'yinshu-readonly.local.', '127.0.0.1'
      ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      publisher = proc;
      lastAdvertiseAt = Date.now();
      publishedAt = 0;
      if (reason && reason !== 'start') advertiseRestarts++;
      proc.on('spawn', () => {
        if (publisher !== proc) return;
        publishedAt = Date.now();
        if (/^mDNS 广播/.test(error)) error = '';
      });
      if (proc.stderr) {
        proc.stderr.on('data', chunk => {
          publisherStderr = (publisherStderr + String(chunk || '')).replace(/\s+/g, ' ').trim().slice(-300);
        });
      }
      proc.on('error', e => {
        if (publisher !== proc) return;
        error = 'mDNS 广播失败：' + (e.message || e);
        publisher = null;
        publishedAt = 0;
        if (server && port) scheduleAdvertise(1500, 'spawn-error');
      });
      proc.on('exit', code => {
        if (publisher !== proc) return;
        publisher = null;
        publishedAt = 0;
        if (server && port) {
          const tail = publisherStderr ? '：' + publisherStderr : '';
          error = 'mDNS 广播已退出（' + (code == null ? 'unknown' : code) + '）' + tail + '；正在自动重连';
          scheduleAdvertise(Math.min(5000, 1000 + advertiseRestarts * 400), 'exit');
        }
      });
    } catch (e) {
      error = 'mDNS 广播失败：' + (e && e.message ? e.message : e);
      if (server && port) scheduleAdvertise(2000, 'catch');
    }
  }

  function select(index) {
    const i = Number(index);
    if (!Number.isInteger(i) || i < 0 || i > 3) throw new Error('Deck 编号必须是 0–3');
    manualDeck = i;
    selectedDeck = i;
    return snapshot();
  }

  function auto() {
    manualDeck = null;
    return snapshot();
  }

  function stop() {
    clearAdvertiseTimers();
    if (disconnectTimer) { clearTimeout(disconnectTimer); disconnectTimer = null; }
    if (publisher) { try { publisher.kill(); } catch {} }
    publisher = null;
    publishedAt = 0;
    for (const s of sessions) { try { s.close(); } catch {} }
    sessions.clear();
    if (server) { try { server.stop(); } catch {} }
    server = null;
    port = null;
    reset();
    return snapshot();
  }

  return { start, stop, select, auto, snapshot, label, instance, _receive: (address, args) => { testBypassPaired = true; connected = true; receive(address, args); }, _reset: reset };
}

module.exports = { makeSeratoRemote, findDnsSd };