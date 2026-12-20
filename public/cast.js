'use strict';
const $ = id => document.getElementById(id);

function log(id, text, kind) {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  el.className = 'log' + (kind ? ' ' + kind : '');
}

async function api(path, opts) {
  const r = await fetch(path, opts);
  const ct = r.headers.get('content-type') || '';
  if (!ct.includes('application/json')) throw new Error('HTTP ' + r.status);
  return r.json();
}

let lanBase = location.origin;
let hlsUrl = '';
let hlsTimer = null;

function getDeviceId() {
  let id = '';
  try { id = localStorage.getItem('yinshu.device.id') || ''; } catch {}
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : 'dev-' + Date.now().toString(36));
    try { localStorage.setItem('yinshu.device.id', id); } catch {}
  }
  return id;
}

async function loadMedia() {
  const sel = $('mediaSelect');
  sel.innerHTML = '<option value="">读取投屏内容…</option>';
  const items = [
    { url: '/assets/materials/stage-28s.mp4', label: '示例素材 · 紫色电音舞台' },
    { url: '/assets/materials/robot-57s.mp4', label: '示例素材 · 机甲暗场' },
    { url: '/assets/materials/skyline-56s.mp4', label: '示例素材 · 粉紫天际线' },
    { url: '/assets/materials/neon-30s.mp4', label: '示例素材 · 赛博脸谱' }
  ];
  try {
    const r = await api('/api/exports');
    for (const j of (r.jobs || [])) {
      if (j.status === 'done' && j.id) {
        items.push({ url: `/api/export/${j.id}/file`, label: `导出视频 · ${j.title || j.id.slice(0, 8)}` });
      }
    }
  } catch {}
  try {
    const q = await api('/api/screen/qr');
    if (q.url) lanBase = q.url.replace(/\/bless\.html.*$/, '');
  } catch {}
  sel.innerHTML = items.map((x, i) => `<option value="${x.url}"${i === 0 ? ' selected' : ''}>${x.label}</option>`).join('');
  $('mediaHint').textContent = items.length - 1 + ' 个导出视频 · 投屏地址 ' + lanBase;
  const v = $('airplayVideo');
  v.src = location.origin + items[0].url;
  updateAirplay();
}

function selectedPath() {
  return $('mediaSelect').value || '/assets/materials/stage-28s.mp4';
}

function localUrl() {
  const u = selectedPath();
  return u.startsWith('http') ? u : location.origin + u;
}

function castUrl() {
  const u = selectedPath();
  return u.startsWith('http') ? u : lanBase + u;
}

/* ---------- Chromecast ---------- */
let castCtx = null;

function loadCastSdk() {
  return new Promise((resolve, reject) => {
    if (window.cast && window.cast.framework) return resolve();
    if (window.__castLoading) { window.__castResolve = resolve; window.__castReject = reject; return; }
    window.__castLoading = true;
    window.__onGCastApiAvailable = ok => {
      window.__castLoading = false;
      if (ok && window.cast && window.cast.framework) {
        (window.__castResolve || resolve)();
      } else {
        (window.__castReject || reject)(new Error('Cast SDK 初始化失败'));
      }
    };
    const s = document.createElement('script');
    s.src = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';
    s.onerror = () => {
      window.__castLoading = false;
      (window.__castReject || reject)(new Error('无法加载 Cast SDK（检查网络/代理）'));
    };
    document.head.appendChild(s);
  });
}

async function initCast() {
  log('castLog', '正在加载 Google Cast SDK…');
  try {
    await loadCastSdk();
    castCtx = cast.framework.CastContext.getInstance();
    castCtx.setOptions({
      receiverApplicationId: chrome.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
      autoJoinPolicy: chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED,
      androidReceiverCompatible: false
    });
    castCtx.addEventListener(
      cast.framework.CastContextEventType.SESSION_STATE_CHANGED,
      e => {
        const s = e.sessionState;
        $('castState').textContent = s;
        if (s === cast.framework.SessionState.SESSION_STARTED) {
          const sess = castCtx.getCurrentSession();
          const dev = sess && sess.getCastDevice();
          $('btnCastConnect').disabled = false;
          $('btnCastPlay').disabled = false;
          log('castLog', '已连接：' + (dev ? dev.friendlyName : 'Cast 设备'), 'ok');
        } else if (s === cast.framework.SessionState.SESSION_ENDED) {
          $('btnCastPlay').disabled = true;
          log('castLog', 'Cast 会话已结束');
        }
      }
    );
    $('btnCastConnect').disabled = false;
    log('castLog', 'Cast SDK 就绪，点击「搜索/连接设备」', 'ok');
  } catch (e) {
    log('castLog', e.message, 'err');
  }
}

async function castConnect() {
  if (!castCtx) return initCast();
  log('castLog', '正在打开 Cast 设备选择器…');
  try {
    await castCtx.requestSession();
    log('castLog', '已发起连接，等待设备确认…');
  } catch (e) {
    log('castLog', '连接失败：' + (e.message || e), 'err');
  }
}

async function castPlay() {
  const session = castCtx && castCtx.getCurrentSession();
  if (!session) { log('castLog', '请先连接 Cast 设备', 'err'); return; }
  try {
    const url = castUrl();
    const mediaInfo = new chrome.cast.media.MediaInfo(url, 'video/mp4');
    mediaInfo.streamType = chrome.cast.media.StreamType.BUFFERED;
    const req = new chrome.cast.media.LoadRequest(mediaInfo);
    await session.loadMedia(req);
    log('castLog', '已发送投屏：' + url, 'ok');
  } catch (e) {
    log('castLog', '投送失败：' + (e.message || e), 'err');
  }
}

/* ---------- 大屏 HLS 实时流 ---------- */
async function hlsStatus() {
  try {
    const r = await api('/api/hls');
    hlsUrl = r.url || '';
    $('hlsUrl').value = hlsUrl;
    $('hlsState').textContent = r.ready ? '实时流就绪' : (r.running ? '启动中…' : '未启动');
    $('btnHlsStop').disabled = !r.running;
    $('btnHlsCast').disabled = !r.ready;
    $('btnHlsAirplay').disabled = !r.ready;
    if (r.running && !r.ready) log('hlsLog', '正在等待 HLS 切片…请确认大屏窗口已打开');
    if (r.ready) {
      log('hlsLog', 'HLS 就绪：' + hlsUrl, 'ok');
      clearInterval(hlsTimer); hlsTimer = null;
    }
    if (r.error) log('hlsLog', '捕获错误：' + r.error, 'err');
    return r;
  } catch (e) {
    log('hlsLog', '状态读取失败：' + e.message, 'err');
    return null;
  }
}

async function hlsStart() {
  log('hlsLog', '正在启动大屏窗口捕获…');
  try {
    const r = await api('/api/hls/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: getDeviceId(), source: 'stage' })
    });
    if (!r.ok) throw new Error(r.error || '启动失败');
    hlsUrl = r.url || hlsUrl;
    $('hlsUrl').value = hlsUrl;
    $('hlsState').textContent = '启动中…';
    $('btnHlsStop').disabled = false;
    if (!hlsTimer) hlsTimer = setInterval(hlsStatus, 1000);
    log('hlsLog', '已启动捕获，等待切片…');
    setTimeout(hlsStatus, 1200);
  } catch (e) {
    log('hlsLog', e.message + '（需先在首页购买投屏授权并绑定设备）', 'err');
  }
}

async function hlsStop() {
  try {
    await api('/api/hls/stop', { method: 'POST' });
    clearInterval(hlsTimer); hlsTimer = null;
    $('hlsState').textContent = '未启动';
    $('btnHlsStop').disabled = true;
    $('btnHlsCast').disabled = true;
    $('btnHlsAirplay').disabled = true;
    log('hlsLog', '已停止大屏捕获');
  } catch (e) {
    log('hlsLog', '停止失败：' + e.message, 'err');
  }
}

async function hlsCast() {
  const session = castCtx && castCtx.getCurrentSession();
  if (!session) { log('hlsLog', '请先连接 Chromecast 设备', 'err'); return; }
  if (!hlsUrl) { log('hlsLog', 'HLS 地址还没准备好', 'err'); return; }
  try {
    const mediaInfo = new chrome.cast.media.MediaInfo(hlsUrl, 'application/x-mpegURL');
    mediaInfo.streamType = chrome.cast.media.StreamType.LIVE;
    const req = new chrome.cast.media.LoadRequest(mediaInfo);
    await session.loadMedia(req);
    log('hlsLog', '已投送 HLS 实时大屏：' + hlsUrl, 'ok');
  } catch (e) {
    log('hlsLog', '实时流投送失败：' + (e.message || e), 'err');
  }
}

function hlsAirplay() {
  const v = $('airplayVideo');
  if (!hlsUrl) return log('hlsLog', 'HLS 地址还没准备好', 'err');
  v.src = hlsUrl;
  if (typeof v.webkitShowPlaybackTargetPicker === 'function') {
    v.webkitShowPlaybackTargetPicker();
    log('hlsLog', '已打开 AirPlay 设备选择器（HLS）', 'ok');
  } else if (v.remote && v.remote.prompt) {
    v.remote.prompt().then(() => log('hlsLog', '已打开系统远程播放选择器（HLS）', 'ok'))
      .catch(e => log('hlsLog', e.message, 'err'));
  } else {
    log('hlsLog', '当前浏览器不支持 AirPlay / Remote Playback', 'err');
  }
}

/* ---------- AirPlay / Remote Playback ---------- */
function updateAirplay() {
  const v = $('airplayVideo');
  const hasWebkit = typeof v.webkitShowPlaybackTargetPicker === 'function';
  const hasRemote = !!v.remote;
  $('airplayState').textContent = hasWebkit ? 'Safari 原生可用' : (hasRemote ? 'Remote Playback 可用' : '当前浏览器不支持');
  $('btnRemotePlayback').disabled = !hasRemote;
  $('btnAirplay').disabled = !hasWebkit && !hasRemote;
}

async function airplay() {
  const v = $('airplayVideo');
  v.src = castUrl();
  try {
    if (typeof v.webkitShowPlaybackTargetPicker === 'function') {
      v.webkitShowPlaybackTargetPicker();
      log('airplayLog', '已打开 AirPlay 设备选择器', 'ok');
      return;
    }
    if (v.remote && v.remote.prompt) {
      await v.remote.prompt();
      log('airplayLog', '已打开系统远程播放选择器', 'ok');
      return;
    }
    throw new Error('当前浏览器不支持 AirPlay / Remote Playback');
  } catch (e) {
    log('airplayLog', e.message, 'err');
  }
}

async function remotePlayback() {
  const v = $('airplayVideo');
  v.src = castUrl();
  try {
    if (!v.remote) throw new Error('Remote Playback 不可用');
    await v.remote.prompt();
    log('airplayLog', '已打开远程播放选择器', 'ok');
  } catch (e) {
    log('airplayLog', e.message, 'err');
  }
}

/* ---------- Presentation API ---------- */
async function present() {
  if (!navigator.presentation || !window.PresentationRequest) {
    log('presentLog', '当前浏览器不支持 Presentation API，请使用 Chrome 原生「投射」菜单。', 'err');
    return;
  }
  try {
    const req = new PresentationRequest([location.origin + '/stage?cast=1']);
    const conn = await req.start();
    $('presentState').textContent = '已发起';
    log('presentLog', '投屏连接已建立：' + (conn.id || 'presentation'), 'ok');
  } catch (e) {
    log('presentLog', '启动失败：' + (e.message || e), 'err');
  }
}

/* ---------- init ---------- */
$('btnRefreshMedia').addEventListener('click', loadMedia);
$('btnCastInit').addEventListener('click', initCast);
$('btnCastConnect').addEventListener('click', castConnect);
$('btnCastPlay').addEventListener('click', castPlay);
$('btnHlsStart').addEventListener('click', hlsStart);
$('btnHlsStop').addEventListener('click', hlsStop);
$('btnHlsCast').addEventListener('click', hlsCast);
$('btnHlsAirplay').addEventListener('click', hlsAirplay);
$('btnAirplay').addEventListener('click', airplay);
$('btnRemotePlayback').addEventListener('click', remotePlayback);
$('btnPresent').addEventListener('click', present);
$('mediaSelect').addEventListener('change', () => {
  $('airplayVideo').src = localUrl();
});

const canPresent = !!(navigator.presentation && window.PresentationRequest);
$('presentState').textContent = canPresent ? '可用' : '不支持';
$('btnPresent').disabled = !canPresent;
loadMedia();
hlsStatus();
