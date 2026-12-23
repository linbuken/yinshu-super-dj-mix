'use strict';
/**
 * 现场健康中心：把「现场状态快照」统一成一个纯数据对象，供 /api/live/health、
 * /api/live 的 health 字段和首页健康中心面板复用。
 * 只做整理与告警判定，不修改任何运行状态。
 */

function pct(a, b) { return b > 0 ? Math.min(100, Math.round(a / b * 1000) / 10) : 0; }

function buildHealthSnapshot(input = {}) {
  const live = input.live || {};
  const ser = live.serato || {};
  const rb = live.rekordbox || {};
  const now = Number(input.now) || Date.now();
  const alerts = [];
  const addAlert = (level, code, title, message, action) => alerts.push({ level, code, title, message, action: action || '' });

  const serConnected = !!ser.connected;
  const rbConnected = !!rb.connected;
  const rbRunning = !!rb.running || !!rbConnected;
  const serRunning = !!ser.running || !!ser.processRunning || serConnected;
  const rbMin = !!rb.minimized;
  const rbWinEmpty = !!rb.windowEmpty;
  const rbProbe = String(rb.probeStatus || '');
  const rbReason = String(rb.probeReason || rb.connectionTip || '');
  const rbPermission = !!rb.permissionHint || /permission|accessibility|not_trusted|辅助功能/i.test(rbReason + ' ' + rbProbe);
  const active = String(live.activeSource || '');
  const activeData = active === 'serato' ? ser : active === 'rekordbox' ? rb : null;
  const playing = activeData ? (String(activeData.playState || '').toLowerCase() === 'playing' || !!activeData.playing) : false;
  const title = activeData ? String(activeData.title || '') : '';
  const artist = activeData ? String(activeData.artist || '') : '';

  if (rbMin) addAlert('warn', 'rekordbox-minimized', 'rekordbox 已最小化', '最小化时系统无法读取播放界面，歌词和播放状态可能停在上一刻。', '请还原 rekordbox 窗口');
  if (rbRunning && !rbConnected && !rbMin) addAlert('warn', 'rekordbox-not-connected', 'rekordbox 未连接', rbReason || '已检测到 rekordbox 进程，但还没有读到曲目信息。', '还原窗口并确认播放一首歌');
  if (rbPermission) addAlert('error', 'rekordbox-permission', 'rekordbox 读取权限不足', rbReason || '请在系统隐私设置中为本软件开启辅助功能和完全磁盘访问权限。', '打开系统设置授权后重启应用');
  if (rbWinEmpty && rbConnected) addAlert('warn', 'rekordbox-window-empty', 'rekordbox 窗口无内容', '可能仍在启动、切歌或窗口被遮挡。', '稍等片刻或切回 rekordbox');
  if (rbConnected && (rb.holding || /stale/i.test(String(rb.clockFreshness || '')))) addAlert('warn', 'rekordbox-clock-stale', '播放时钟已停滞', '上游窗口可能卡住或暂停检测异常，已保持上一状态等待恢复。', '切回 rekordbox 查看是否仍在播放');

  if (serRunning && !serConnected) {
    const conn = ser.connection || {};
    addAlert('warn', 'serato-not-connected', 'Serato 未连接', conn.reason || conn.message || 'Serato 正在运行，但 Remote 广播尚未激活。', '在 Serato 中开启 External Control 或重新连接');
  }
  if (serConnected && !title && !rbConnected) addAlert('info', 'serato-idle', 'Serato 已连接，等待装盘', '双盘暂时没有可读曲目。', '把歌曲装入 Deck A/B');

  if (input.cloud && input.cloud.required && !input.cloud.loggedIn) {
    addAlert('warn', 'cloud-login-required', '未登录云端账号', '在线识别和后台预识别需要登录。', '打开账号面板登录');
  }
  const cacheSt = input.cache || null;
  if (cacheSt && cacheSt.limitMb && cacheSt.totalBytes > cacheSt.limitMb * 1024 * 1024) {
    addAlert('info', 'cache-over-limit', '识别缓存超过容量上限', `当前占用 ${pct(cacheSt.totalBytes, cacheSt.limitMb * 1024 * 1024)}%，将自动清理最早缓存。`, '可在健康中心一键清理');
  }
  const mem = input.memory || null;
  if (mem && Number(mem.rssMb) >= 900) {
    addAlert('warn', 'memory-high', '内存占用偏高', `当前进程内存约 ${mem.rssMb} MB，可能影响长时间现场稳定性。`, '可重启软件或关闭闲置页面');

  }
  const pq = input.prepQueue || {};
  const pqFailed = Number(pq.failed) || 0;
  if (pqFailed > 0) addAlert('info', 'prep-failed', '有后台预识别失败', `${pqFailed} 首歌曲未准备成功，切到该盘时仍会尝试识别。`, '查看队列失败原因');

  const checks = [
    {
      id: 'serato', label: 'Serato 联动',
      status: serConnected ? 'ok' : (serRunning ? 'warn' : 'idle'),
      detail: serConnected ? `已连接${title && active === 'serato' ? ' · ' + title : ''}` : (serRunning ? '进程运行中，等待 Remote 连接' : '未运行'),
      action: serConnected ? '' : (serRunning ? '重新连接 / 开启 External Control' : '打开 Serato 后自动检测')
    },
    {
      id: 'rekordbox', label: 'rekordbox 联动',
      status: rbPermission ? 'error' : (rbMin ? 'warn' : (rbConnected ? 'ok' : (rbRunning ? 'warn' : 'idle'))),
      detail: rbPermission ? '权限不足' : rbMin ? '已最小化' : (rbConnected ? `已连接${title && active === 'rekordbox' ? ' · ' + title : ''}` : (rbRunning ? '进程运行中，等待读盘' : '未运行')),
      action: rbPermission ? '检查辅助功能与完全磁盘访问权限' : (rbMin ? '还原窗口' : (rbConnected ? '' : '打开 rekordbox 并播放'))
    },
    {
      id: 'library', label: '本地曲库',
      status: (Number(input.localLibrary && input.localLibrary.total) || 0) > 0 ? 'ok' : 'idle',
      detail: `${Number(input.localLibrary && input.localLibrary.total) || 0} 首`,
      action: Number(input.localLibrary && input.localLibrary.total) ? '' : '在曲库页扫描歌曲'
    },
    {
      id: 'rekordbox-library', label: 'rekordbox 曲库定位',
      status: input.rekordboxLibrary && input.rekordboxLibrary.masterDbAvailable ? 'ok' : (input.rekordboxLibrary && input.rekordboxLibrary.error ? 'warn' : 'idle'),
      detail: input.rekordboxLibrary && input.rekordboxLibrary.masterDbAvailable ? `${input.rekordboxLibrary.total || 0} 条` : (input.rekordboxLibrary && input.rekordboxLibrary.error || '未发现 master.db'),
      action: ''
    },
    {
      id: 'serato-library', label: 'Serato 曲库定位',
      status: input.seratoLibrary && input.seratoLibrary.masterDbAvailable ? 'ok' : (input.seratoLibrary && input.seratoLibrary.error ? 'warn' : 'idle'),
      detail: input.seratoLibrary && input.seratoLibrary.masterDbAvailable ? `${input.seratoLibrary.total || 0} 条` : (input.seratoLibrary && input.seratoLibrary.error || '未发现 master.sqlite'),
      action: ''
    },
    {
      id: 'prep', label: '后台预识别',
      status: (pq.failed || 0) > 0 ? 'warn' : ((pq.queued || 0) + (pq.recognizing || 0) > 0 ? 'warn' : 'ok'),
      detail: `就绪 ${pq.ready || 0} · 排队 ${pq.queued || 0} · 识别中 ${pq.recognizing || 0}` + (pq.failed ? ` · 失败 ${pq.failed}` : ''),
      action: ''
    },
    {
      id: 'cache', label: '识别缓存',
      status: cacheSt && cacheSt.totalBytes > 0 ? 'ok' : 'idle',
      detail: cacheSt ? `${cacheSt.entries || 0} 条 · ${Number(((cacheSt.totalBytes || 0) / 1048576).toFixed(1))} MB` : '暂无统计',
      action: ''
    },
    {
      id: 'recognition', label: '识别通道',
      status: (Number(input.recognition && input.recognition.active) || 0) >= (Number(input.recognition && input.recognition.max) || 2) ? 'warn' : 'ok',
      detail: input.recognition ? `进行中 ${input.recognition.active || 0}/${input.recognition.max || 2}` : '未知',
      action: ''
    },
    {
      id: 'cloud', label: '云端账号',
      status: !input.cloud || !input.cloud.required ? 'ok' : (input.cloud.loggedIn ? 'ok' : 'warn'),
      detail: !input.cloud ? '未知' : (input.cloud.required ? (input.cloud.loggedIn ? '已登录' : '未登录') : '本地模式'),
      action: input.cloud && input.cloud.required && !input.cloud.loggedIn ? '登录账号' : ''
    }
  ];

  return {
    ok: true,
    at: now,
    version: input.version || '',
    uptimeSec: Number(input.uptimeSec) || 0,
    memory: mem,
    active: {
      source: active, title, artist, playing,
      playState: activeData ? (activeData.playState || (playing ? 'playing' : 'paused')) : '',
      clockFreshness: activeData ? (activeData.clockFreshness || '') : '',
      deckIndex: activeData && Number.isInteger(activeData.deckIndex) ? activeData.deckIndex : null,
      minimized: active === 'rekordbox' ? rbMin : false
    },
    sources: {
      serato: {
        running: serRunning, connected: serConnected,
        phase: (ser.connection && ser.connection.phase) || '',
        title: String(ser.title || ''), artist: String(ser.artist || ''),
        playState: ser.playState || '', clockFreshness: ser.clockFreshness || '',
        deckIndex: Number.isInteger(ser.deckIndex) ? ser.deckIndex : null
      },
      rekordbox: {
        running: rbRunning, connected: rbConnected, minimized: rbMin, windowEmpty: rbWinEmpty,
        permissionHint: rbPermission, probeStatus: rbProbe, probeReason: rbReason,
        holding: !!rb.holding, title: String(rb.title || ''), artist: String(rb.artist || ''),
        playState: rb.playState || '', clockFreshness: rb.clockFreshness || '',
        deckIndex: rb.deck && Number.isInteger(rb.deck.deckIndex) ? rb.deck.deckIndex : (Number.isInteger(rb.deckIndex) ? rb.deckIndex : null)
      }
    },
    libraries: {
      local: input.localLibrary || { total: 0 },
      rekordbox: input.rekordboxLibrary || {},
      serato: input.seratoLibrary || {}
    },
    prepQueue: pq,
    recognition: input.recognition || {},
    cache: cacheSt,
    cloud: input.cloud || {},
    checks,
    alerts
  };
}

module.exports = { buildHealthSnapshot };