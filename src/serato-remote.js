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
const { isLocalPeer, makeInstanceName, publishSeratoMdns } = require('./serato-mdns.js');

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
  // Serato 5.x 会把“服务名”当成设备缓存键：进程重启后若仍用完全相同实例名，它不会主动重连。
  // 每次启动带一个短会话编号，Serato 就会把它当新设备立即自动连接；显示名仍由 peerUuid=YINSHU 决定。
  const sessionTag = opts.sessionTag || Math.floor(Math.random() * 0xffff).toString(16).padStart(4, '0');
  const instance = opts.instance || makeInstanceName(label, undefined, sessionTag);
  // Windows / Linux 用纯 JS Bonjour 广播真实网卡地址，Serato 5.x 才会发现并自动连接；
  // 监听 0.0.0.0 仅为接收本机经局域网网卡回环进来的连接，shouldAccept 会拒绝所有非本机来源。
  const bindHost = process.platform === 'darwin' ? '127.0.0.1' : '0.0.0.0';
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
  // 双盘选择状态：与目标软件一致，切盘前需要短暂确认（横切/单盘 300ms，竖推 600ms），
  // 避免横推经过交接区或竖推抖动时字幕在两首歌之间来回闪。
  let followSource = 'video';
  let candidateDeck = null;
  let candidateAt = 0;
  let playingSeen = [];
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const FADER_SWITCH_DELTA = 0.15;
  const FADER_MIN_LEVEL = 0.20;
  const FADER_HOLD_MS = 600;
  const CROSS_HOLD_MS = 300;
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
    followSource = 'video';
    candidateDeck = null;
    candidateAt = 0;
    playingSeen = [];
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
      deck.positionAt = now();
    }
  }

  /** 计算自动选盘结果（不直接改 selectedDeck，由 snapshot 统一处理防抖确认） */
  function computeSelection(at, immediate) {
    const valid = value => Number.isFinite(value) && value >= 0 && value <= 1;
    const ready = decks.map((d, i) => ({ d, i })).filter(x => x.d.ready);
    // 短暂掉帧/未就绪（例如切歌瞬间、播放头延迟）不立即判定为停播，沿用 3 秒内记录的在播状态，
    // 避免另一盘暂停中的曲目抢走字幕。
    const livePlaying = ready
      .filter(x => Number.isFinite(x.d.rate) && Math.abs(x.d.rate) > 0.001)
      .map(x => x.i);
    livePlaying.forEach(i => { playingSeen[i] = at; });
    const playing = [];
    for (let i = 0; i < decks.length; i++) {
      if (livePlaying.includes(i)) { playing.push(i); continue; }
      if (!decks[i].ready && Number.isFinite(playingSeen[i]) && at - playingSeen[i] < 3000) playing.push(i);
    }

    const raw = videoMixer.upfaders || {};
    const has = k => Object.prototype.hasOwnProperty.call(raw, k);
    let base = null;
    if (has(0) && has(1)) base = 0;
    else if (!has(0) && has(1) && has(2)) base = 1; // 部分 Serato 版本竖推索引为 1..4
    const upFor = index => (base !== null && valid(raw[base + index])) ? raw[base + index] : null;
    const up = base !== null && valid(raw[base]) && valid(raw[base + 1]) ? [raw[base], raw[base + 1]] : null;
    const cross = valid(videoMixer.crossfader) ? videoMixer.crossfader : null;
    const hasMultiDeck = decks.slice(2).some(d => d && d.valid) || playing.some(i => i >= 2) || selectedDeck >= 2;
    const useCrossfader = followSource === 'video' && cross !== null;

    let next = selectedDeck;
    let viaFader = false;
    let reason = '等待播放；保留当前唱盘';
    if (!playing.length) {
      if (ready.some(x => x.i === selectedDeck)) next = selectedDeck;
      else next = ready[0] ? ready[0].i : selectedDeck;
    } else if (playing.length === 1) {
      next = playing[0];
      reason = '跟随唯一播放唱盘';
    } else if (!hasMultiDeck) {
      reason = useCrossfader
        ? '双盘播放：横切在交接区，保持当前字幕'
        : (followSource === 'playback' ? '双盘播放：仅播放状态无法区分主输出，请手动选 A/B' : '双盘播放：未收到有效横切，请检查联动或手动选 A/B');
      const crossOutside = useCrossfader && (cross < 0.45 || cross > 0.55);
      if (crossOutside) {
        next = cross < 0.45 ? 0 : 1;
        reason = '双盘播放：跟随视频横切';
      }
      if (up && followSource === 'video') {
        const cur = selectedDeck <= 1 ? selectedDeck : 0;
        const other = 1 - cur;
        const lead = up[other] - up[cur];
        if (lead >= FADER_SWITCH_DELTA && up[other] >= FADER_MIN_LEVEL) {
          next = other; viaFader = true; reason = '双盘播放：跟随竖推较高的在播唱盘';
        } else if (lead <= -FADER_SWITCH_DELTA) {
          next = cur; viaFader = false; reason = '双盘播放：当前唱盘竖推较高，保持当前字幕';
        } else if (!crossOutside) {
          next = cur; viaFader = false; reason = '双盘播放：两路竖推接近，保持当前字幕';
        }
      }
    } else {
      reason = '多路播放：保持当前在播唱盘';
      const levels = playing.map(idx => ({ idx, level: upFor(idx) }));
      const allHaveFaders = followSource === 'video' && levels.every(item => item.level !== null);
      if (!playing.includes(selectedDeck)) {
        if (allHaveFaders) {
          next = levels.slice().sort((a, b) => b.level - a.level)[0].idx;
          viaFader = true; reason = '多路播放：跟随竖推较高的在播唱盘';
        } else {
          next = playing[0]; reason = '多路播放：切到当前在播唱盘';
        }
      } else if (allHaveFaders) {
        const curLevel = upFor(selectedDeck);
        const best = levels.filter(item => item.idx !== selectedDeck).sort((a, b) => b.level - a.level)[0];
        const lead = best.level - curLevel;
        if (lead >= FADER_SWITCH_DELTA && best.level >= FADER_MIN_LEVEL) {
          next = best.idx; viaFader = true; reason = '多路播放：跟随竖推较高的在播唱盘';
        } else if (lead <= -FADER_SWITCH_DELTA) {
          next = selectedDeck; viaFader = false; reason = '多路播放：当前唱盘竖推较高，保持当前字幕';
        } else {
          next = selectedDeck; viaFader = false; reason = '多路播放：各在播路竖推接近，保持当前字幕';
        }
      }
    }

    if (manualDeck != null) {
      next = manualDeck; viaFader = false;
      reason = '手动锁定唱盘；点自动跟随恢复接歌切换';
    }

    if (next === selectedDeck || immediate || manualDeck != null) {
      selectedDeck = next;
      candidateDeck = null;
    } else if (candidateDeck !== next) {
      candidateDeck = next;
      candidateAt = at;
    } else if (at - candidateAt >= (viaFader ? FADER_HOLD_MS : CROSS_HOLD_MS)) {
      selectedDeck = next;
      candidateDeck = null;
    }

    const pendingDeck = candidateDeck;
    const side = 'ABCD'[selectedDeck] || 'A';
    const percent = value => value === null ? '未收到' : Math.round(value * 100) + '%';
    const mixerSummary = hasMultiDeck
      ? `视频横切 ${percent(cross)} · A ${percent(upFor(0))} / B ${percent(upFor(1))} / C ${percent(upFor(2))}${decks.length > 3 ? ` / D ${percent(upFor(3))}` : ''}；竖推仅用于接歌切换字幕，不压暗大屏，不改音乐音量`
      : `视频横切 ${percent(cross)} · A 竖推 ${percent(up ? up[0] : null)} / B 竖推 ${percent(up ? up[1] : null)}；竖推仅用于接歌切换字幕，不压暗大屏，不改音乐音量`;
    return {
      index: selectedDeck,
      reason,
      selectionMode: manualDeck != null ? 'manual' : 'auto',
      followSource,
      backgroundOpacity: 1,
      pendingDeck: pendingDeck == null ? null : pendingDeck,
      selectionMessage: `${reason} · 输出 ${side}`,
      mixerMessage: mixerSummary
    };
  }

  function snapshot(overrides) {
    const at = now();
    const immediate = !!(overrides && overrides.immediate);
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
        selection: {
          index: 0, reason: '等待连接', selectionMode: manualDeck != null ? 'manual' : 'auto',
          followSource, backgroundOpacity: 1, pendingDeck: null,
          selectionMessage: '等待连接', mixerMessage: '等待连接'
        },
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
      d.ageMs = d.positionAt ? Math.max(0, at - d.positionAt) : 0;
      // 已装盘但尚未开始播放时 Serato 可能只下发 Title/Valid，不下发 Playhead；
      // 这种情况仍应视为当前曲目（暂停在 0 秒），不能因为缺少 positionAt 就丢掉整首歌。
      const fresh = d.rate === 0 || (d.positionAt && at - d.positionAt < 1500);
      d.ready = !!(d.valid && (d.file || d.title) && fresh);
    }
    const picked = computeSelection(at, immediate);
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
      host: bindHost,
      port: 0,
      peerName: instance,
      peerUuid: label,
      subscribeTopics: DEFAULT_SUBSCRIPTION_TOPICS,
      maxFrameBytes: 1 << 20,
      shouldAccept: address => isLocalPeer(address)
    });
    server.on('session', session => {
      sessions.add(session);
      session._paired = false;
      session._createdAt = Date.now();
      session._lastActivityAt = session._createdAt;
      session._pings = 0;
      const touch = () => { session._lastActivityAt = Date.now(); };
      session.on('ping', () => { touch(); session._pings++; });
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
      // 超过 60 秒完全无活动的半开连接才清理；Serato 的#1心跳连接只收发心跳、永远不会配对，
      // 且新版 Serato 心跳间隔可达 30 秒以上，曾因按 15/30 秒清理而周期性误杀导致整条连接反复重置。
      const now = Date.now();
      for (const s of sessions) {
        const lastSeen = s._lastActivityAt || s._createdAt || now;
        if (!s._paired && !s._pings && now - lastSeen > 60000) {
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
      let proc;
      if (process.platform === 'darwin') {
        // macOS 沿用系统 dns-sd 本地回环广播（Serato 4.x/5.x 均可见）。
        const dnsSd = findDnsSd();
        publisherStderr = '';
        proc = spawn(dnsSd, [
          '-lo', '-P', instance,
          '_SeratoIOSRemote._tcp', 'local.',
          String(listenPort), 'yinshu-readonly.local.', '127.0.0.1'
        ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      } else {
        // Windows/Linux：Serato 5.x 会忽略代理到 127.0.0.1 的 dns-sd 广播；
        // 用系统主机名 + 真实网卡地址发布，Serato 发现后会自动连接，无需手工激活。
        proc = publishSeratoMdns({ name: instance, port: listenPort });
        publisherStderr = '';
      }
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
        try { proc.kill(); } catch {}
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
    candidateDeck = null;
    return snapshot({ immediate: true });
  }

  function auto() {
    manualDeck = null;
    candidateDeck = null;
    // 点「自动」立即按当前在播/推子状态落位，不再等待防抖计时
    return snapshot({ immediate: true });
  }

  function setFollowSource(value) {
    const v = String(value || '').toLowerCase();
    if (v !== 'video' && v !== 'playback') throw new Error('followSource 只能是 video 或 playback');
    followSource = v;
    candidateDeck = null;
    return snapshot({ immediate: true });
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

  return { start, stop, select, auto, setFollowSource, snapshot, label, instance, _receive: (address, args) => { testBypassPaired = true; connected = true; receive(address, args); }, _reset: reset };
}

module.exports = { makeSeratoRemote, findDnsSd };