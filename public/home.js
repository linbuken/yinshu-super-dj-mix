'use strict';

const $ = id => document.getElementById(id);
function homePerf() {
  const perf = window.yinshuNative && window.yinshuNative.perf;
  if (perf && typeof perf === 'object') return perf;
  return { tier: 'a', dprCap: 2, maxCanvasSide: 0, defaultMaterialQuality: 'original', preloadNextBgVideo: true, bgVideoPreload: 'auto' };
}

let stageBC = null;
try { stageBC = new BroadcastChannel('lyriclab-stage'); } catch {}
// 预览 iframe 状态放在脚本顶部，避免早期渲染函数在声明前被调用
let previewIframeEl = null;
let previewIframeReady = false;
function syncStage(msg) {
  try { stageBC && stageBC.postMessage(msg); } catch {}
}

// 约 1MB 的繁体字库按需加载：默认简体不加载；切到繁體或启动时已是繁體才加载
let __zhConvertPromise = null;
function ensureZhConvertLoaded() {
  if (window.FanyuZhConvert) return Promise.resolve(window.FanyuZhConvert);
  if (__zhConvertPromise) return __zhConvertPromise;
  __zhConvertPromise = new Promise((resolve, reject) => {
    try {
      const s = document.createElement('script');
      s.src = '/zh-trad-convert.js?v=20261226a';
      s.async = true;
      s.onload = () => {
        __zhConvertPromise = null;
        if (window.FanyuZhConvert) resolve(window.FanyuZhConvert);
        else reject(new Error('繁体字库不可用'));
      };
      s.onerror = () => { __zhConvertPromise = null; reject(new Error('繁体字库加载失败')); };
      document.head.appendChild(s);
    } catch (e) { __zhConvertPromise = null; reject(e); }
  });
  return __zhConvertPromise;
}
window.__ensureZhConvertLoaded = ensureZhConvertLoaded;

async function postScreen(patch) {
  try {
    const r = await api('/api/screen', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch)
    });
    return r.screen;
  } catch (e) {
    toast('大屏同步失败：' + e.message);
    return null;
  }
}

function getDeviceId() {
  let id = '';
  try { id = localStorage.getItem('yinshu.device.id') || ''; } catch {}
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : 'dev-' + Date.now().toString(36));
    try { localStorage.setItem('yinshu.device.id', id); } catch {}
  }
  return id;
}

function getDeviceName() {
  const p = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '本机浏览器';
  return String(p).slice(0, 40) + ' · ' + (navigator.userAgent.includes('Edg') ? 'Edge' : '浏览器');
}

let castState = null;
let deviceBound = false;
let screenDetails = null;
let selectedDisplay = null;

async function loadCast() {
  try {
    const [c, d] = await Promise.all([
      api('/api/cast?deviceId=' + encodeURIComponent(getDeviceId())),
      api('/api/devices?deviceId=' + encodeURIComponent(getDeviceId()))
    ]);
    castState = c;
    deviceBound = (d.devices || []).some(x => x.current);
    renderCast();
  } catch {}
  return castState;
}

function renderCast() {
  const s = castState || {};
  const btn = $('btnCast');
  if (btn) btn.textContent = s.active ? '投屏已授权' : '投屏授权';
  if (!$('castModal') || $('castModal').hidden) return;
  const status = $('castStatus');
  if (s.active) {
    status.className = 'castStatus on';
    status.textContent = `已授权：${s.plan || '无线投屏'} · 剩余 ${s.daysLeft} 天`;
  } else if (s.otherDevice) {
    status.className = 'castStatus';
    status.textContent = '授权绑定在另一台设备上，请先解绑或在当前设备购买。';
  } else {
    status.className = 'castStatus';
    status.textContent = '未购买无线投屏授权。购买后可选择副屏/投影仪输出。';
  }
  $('castDevice').textContent = deviceBound
    ? '当前设备已绑定，可以购买或使用投屏授权。'
    : '当前设备未绑定。购买前请先点下方「绑定当前设备」。';
  $('castPackages').innerHTML = (s.packages || []).map(p => `<div class="castPkg">
    <div><b>${p.name}</b><span>${p.desc}</span></div>
    <em>${p.credits} 积分</em>
    <button type="button" data-cast-pkg="${p.id}" ${deviceBound ? '' : 'disabled'}>购买</button>
  </div>`).join('');
}

async function openCast() {
  $('castModal').hidden = false;
  $('castMsg').textContent = '';
  await loadCast();
}

let helpInfoCache = null;
async function loadHelpInfo(force) {
  if (!force && helpInfoCache) return helpInfoCache;
  try { helpInfoCache = await api('/api/help'); } catch { helpInfoCache = helpInfoCache || {}; }
  return helpInfoCache;
}
function escHtml(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
async function refreshSupportUi() {
  const h = await loadHelpInfo();
  const sup = (h && h.support) || {};
  const hint = $('accountHint');
  if (hint) {
    hint.textContent = `联系客服：微信 ${sup.wechat || 'yinshu-dj'} · 邮箱 ${sup.email || 'support@yinshu.local'} · ${sup.hours || '每天 10:00–23:00'}`;
  }
}
async function openCastBuy() {
  const h = await loadHelpInfo(true);
  const cast = (h && h.cast) || {};
  const qr = cast.qr || '';
  const qrUrl = cast.qrUrl || (qr && /^data:image\//.test(qr) ? qr : (qr ? qr : ''));
  const hintText = cast.hint || '微信扫码打开小程序下单购买';
  const html = `<div class="castBuyBox" style="text-align:center">
    <p style="margin:0 0 12px;line-height:1.7;font-size:15px;font-weight:600">${escHtml(hintText)}</p>
    ${qrUrl ? `<div style="display:inline-block;padding:8px;border-radius:12px;background:#fff"><img src="${escHtml(qrUrl)}" alt="购买投屏设备二维码" style="width:220px;height:220px;object-fit:contain;display:block" /></div>` : '<div style="padding:18px;border:1px dashed rgba(255,255,255,.22);border-radius:10px;color:#ffd576">购买二维码暂未配置，请联系在线客服</div>'}
    <p style="margin:14px 0 0;line-height:1.7;font-size:13px;opacity:.82">收到设备后默认使用 HDMI 线连接大屏；如需帮助可前往「在线客服」。</p>
  </div>`;
  openInfoPanel('购买投屏设备', html);
}
async function openSupportPanel() {
  const h = await loadHelpInfo(true);
  const sup = (h && h.support) || {};
  const html = `<div style="line-height:1.9">
    <p>客服微信：<b>${escHtml(sup.wechat || 'yinshu-dj')}</b></p>
    <p>客服邮箱：<b>${escHtml(sup.email || 'support@yinshu.local')}</b></p>
    <p>服务时间：${escHtml(sup.hours || '每天 10:00–23:00')}</p>
    <p style="opacity:.8">${escHtml(sup.note || '请附上诊断包与问题截图，便于快速定位')}</p>
  </div>`;
  openInfoPanel('联系客服', html);
}

async function bindCurrentDevice() {
  try {
    const r = await api('/api/devices/bind', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: getDeviceId(), name: getDeviceName() })
    });
    if (!r.ok) throw new Error(r.error || '绑定失败');
    toast('当前设备已绑定');
    await loadCast();
  } catch (e) { $('castMsg').textContent = e.message; }
}

async function buyCast(packageId) {
  $('castMsg').textContent = '';
  try {
    const r = await api('/api/cast/purchase', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ packageId, deviceId: getDeviceId(), deviceName: getDeviceName() })
    });
    if (!r.ok) throw new Error(r.error || '购买失败');
    toast('投屏授权已开通');
    await Promise.all([loadAccount(), loadCast()]);
  } catch (e) {
    $('castMsg').textContent = e.message;
  }
}

let screensChangeBound = false;
function fillDisplayOptions(keepValue) {
  const sel = $('displaySelect');
  if (!sel || !screenDetails || !screenDetails.screens) return;
  sel.innerHTML = screenDetails.screens.map((d, i) =>
    `<option value="${i}">${d.label || '显示器 ' + (i + 1)}${d.isPrimary ? '（主屏）' : ''} · ${Math.round(d.availWidth || 0)}×${Math.round(d.availHeight || 0)}</option>`
  ).join('');
  if (keepValue) {
    const cur = screenDetails.screens.indexOf(selectedDisplay);
    if (cur >= 0) sel.value = String(cur);
  }
  sel.hidden = screenDetails.screens.length <= 0;
}
async function pickScreen() {
  if (!window.getScreenDetails) {
    toast('当前环境不支持系统级选屏：请点「打开大屏窗口」后把窗口拖到副屏并按 F 全屏');
    return;
  }
  try {
    screenDetails = await window.getScreenDetails();
    fillDisplayOptions(false);
    const sel = $('displaySelect');
    // 默认选中非主屏（副屏 / 投影 / LED），没有副屏时选当前屏
    let idx = screenDetails.screens.findIndex(d => !d.isPrimary);
    if (idx < 0) {
      idx = screenDetails.screens.indexOf(screenDetails.currentScreen);
      if (idx < 0) idx = 0;
    }
    sel.value = String(idx);
    sel.hidden = false;
    selectedDisplay = screenDetails.screens[idx] || screenDetails.currentScreen || null;
    openStage();
    if (stageWin && !stageWin.closed) {
      toast('已在大屏屏幕打开：' + ((selectedDisplay && selectedDisplay.label) || ('显示器 ' + (idx + 1))));
    } else {
      toast('已读取显示器，请在屏幕下拉框中选择后点「打开大屏窗口」');
    }
    if (!screensChangeBound) {
      screensChangeBound = true;
      try {
        screenDetails.addEventListener('screenschange', () => {
          if (!screenDetails) return;
          fillDisplayOptions(true);
        });
      } catch {}
    }
  } catch (e) {
    toast('无法读取显示器：请在弹窗中允许窗口管理权限后重试');
  }
}

function inferToastKind(text) {
  const s = String(text == null ? '' : text);
  if (/失败|错误|异常|无法|不能|不允许|不足|无效|不存在|未找到|未登录|拒绝|超时|请输入|请先|请选择|未授权|收费|不支持/.test(s)) return 'err';
  if (/注意|警告|尚未|暂未|暂不|请稍候|可能|无可用|已过期|限制|仅支持|断开/.test(s)) return 'warn';
  if (/已保存|已成功|成功|完成|已刷新|已开启|已关闭|已恢复|已复制|已提交|已写入|已清屏|已切换|已删除|已上传|已应用|已更新|已同步|已导入|已导出|已添加|已生成|已停止|已读取|到账/.test(s)) return 'ok';
  return 'info';
}
function toast(msg, kind, opts) {
  const text = String(msg == null ? '' : msg);
  let t = $('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
  let k = String(kind || '').toLowerCase();
  if (k === 'success') k = 'ok';
  else if (k === 'error' || k === 'fail') k = 'err';
  else if (k === 'warning') k = 'warn';
  if (['ok', 'err', 'warn', 'info'].indexOf(k) < 0) k = inferToastKind(text);
  const dur = (opts && Number(opts.durationMs)) || (k === 'err' ? 6000 : k === 'warn' ? 4600 : 3200);
  t.className = 'toast toast-' + k;
  t.textContent = text;
  t.title = '点击关闭';
  t.style.setProperty('--toast-dur', dur + 'ms');
  t.onclick = () => { t.classList.remove('show'); clearTimeout(toast._t); };
  void t.offsetWidth;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), dur);
}
window.toast = toast;

async function api(path, opts) {
  const res = await fetch(path, opts);
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) throw new Error('HTTP ' + res.status);
  return res.json();
}
function openInfoPanel(title, htmlContent) {
  let m = document.getElementById('infoModal');
  if (!m) {
    m = document.createElement('div');
    m.id = 'infoModal';
    m.className = 'accountModal';
    m.innerHTML = '<div class="accountBox"><div class="accountHead"><b id="infoModalTitle"></b><button type="button" id="infoModalClose" aria-label="关闭">×</button></div><div class="infoModalBody" id="infoModalBody"></div></div>';
    document.body.appendChild(m);
    m.addEventListener('click', e => { if (e.target === m) m.hidden = true; });
    m.querySelector('#infoModalClose').addEventListener('click', () => { m.hidden = true; });
  }
  m.querySelector('#infoModalTitle').textContent = title || '信息';
  m.querySelector('#infoModalBody').innerHTML = htmlContent || '';
  m.hidden = false;
}
function downloadDiagnosticsBundle() {
  if (window.YinshuLogExport && typeof window.YinshuLogExport.run === 'function') {
    window.YinshuLogExport.run({ toast: (m, isErr) => toast(m, isErr ? 'err' : 'ok') });
    return;
  }
  const a = document.createElement('a');
  a.href = '/api/diagnostics/bundle';
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
  toast('诊断包已开始下载（含配置、日志与工程索引）');
}

function renderRailAccount(acc, loggedIn) {
  const logged = !!(loggedIn && acc);
  const name = logged ? (acc.nickname || '音术 Super DJ Mix 会员') : '未登录';
  const nameEl = $('railAccountName');
  const avEl = $('railAccountAvatar');
  const btn = $('btnAccountRail');
  if (nameEl) nameEl.textContent = name;
  if (avEl) {
    const avatarUrl = logged ? String(acc.avatar || '').trim() : '';
    const avatarText = logged ? String(acc.avatarChar || name.trim().slice(0, 1) || '音') : '游';
    avEl.textContent = avatarUrl ? '' : avatarText;
    avEl.style.backgroundImage = avatarUrl ? `url("${avatarUrl.replace(/"/g, '%22')}")` : '';
  }
  if (btn) btn.title = logged ? `${name} · 账户与帮助` : '未登录 · 点击登录云端账号';
  const creditsEl = $('homeCredits');
  if (creditsEl) {
    const showCredits = logged || (acc && acc.localGuest);
    creditsEl.textContent = showCredits ? (Number(acc.credits) || 0).toLocaleString() : '--';
  }
}

async function loadAccount() {
  if (cloudStatusCache && cloudStatusCache.mode === 'cloud' && !cloudStatusCache.loggedIn) {
    renderRailAccount(null, false);
    ['homeCredits', 'homeCredits2', 'accountCredits'].forEach((id) => { if ($(id)) $(id).textContent = '--'; });
    return;
  }
  try {
    const st = await api('/api/status');
    const a = st.account || {};
    if (a.cloud && a.loggedIn === false) {
      renderRailAccount(null, false);
      ['homeCredits', 'homeCredits2', 'accountCredits'].forEach((id) => { if ($(id)) $(id).textContent = '--'; });
      return;
    }
    const credits = Number(a.credits) || 0;
    const fmt = credits.toLocaleString();
    renderRailAccount(a, a.loggedIn === true);
    $('homeCredits').textContent = fmt;
    $('homeCredits2').textContent = fmt;
    if ($('accountCredits')) $('accountCredits').textContent = fmt;
    if ($('accSync') && a.cloud) $('accSync').textContent = a.cloudOffline ? '云端离线，显示缓存' : '积分已同步';
  } catch (e) {
    renderRailAccount(null, false);
    $('homeCredits').textContent = '--';
    $('homeCredits2').textContent = '--';
    if ($('accountCredits')) $('accountCredits').textContent = '--';
  }
}

/* ---------- 云端账号面板 / 充值 / 订单 / 反馈 / 导出日志 ---------- */
let cloudStatusCache = null;

function fmtCloudTime(ms) {
  const n = Number(ms) || 0;
  if (!n) return '-';
  const d = new Date(n);
  const p = (x) => (x < 10 ? '0' + x : '' + x);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function renderCloudStatus(st) {
  cloudStatusCache = st || null;
  /* 顶部云服务状态徽标跟随账号状态即时刷新（探测结果由 refreshCloudServiceStatus 更新） */
  try { renderCloudServiceBadge(st); } catch (e) {}
  const modeEl = $('accMode'), idEl = $('accIdentity'), syncEl = $('accSync'), box = $('accountCloudBox');
  if (!modeEl || !box) return;
  if (!st || st.mode !== 'cloud') {
    modeEl.textContent = '本地工作室模式';
    idEl.textContent = '本地未登录';
    syncEl.textContent = '余额待核对';
    renderRailAccount(null, false);
    box.innerHTML = '<div class="cloudHint">当前为本地工作室模式。登录账号后，可同步积分、素材、订单与设备授权。</div>';
    return;
  }
  modeEl.textContent = '云端模式';
  if (st.loggedIn) {
    const acc = st.account || {};
    renderRailAccount(acc, true);
    idEl.textContent = (acc.nickname || '云端会员') + ' · #' + (st.mid || '-');
    syncEl.textContent = '已连接';
    const inviteCode = acc.inviteCode || '';
    const inviteLine = inviteCode
      ? `<div class="cloudInviteCodeLine"><span>我的邀请码：<b>${esc(inviteCode)}</b></span><span class="cloudInviteActions"><button type="button" id="cloudCopyInvite" data-code="${esc(inviteCode)}">复制</button><button type="button" id="cloudInviteBtn" class="cloudInviteBtn">邀请奖励</button></span></div>`
      : '';
    box.innerHTML = `<div class="cloudAccountLine"><div><b>${esc(acc.nickname || '音术 Super DJ Mix 会员')}</b><span>会员 ID ${esc(String(st.mid || ''))}</span>${inviteLine}</div><button type="button" id="cloudLogoutBtn">退出登录</button></div>`;
  } else {
    idEl.textContent = '未登录';
    syncEl.textContent = st.configured ? '请登录或注册账号' : '账号未连接不会同步数据';
    renderRailAccount(null, false);
    ['homeCredits', 'homeCredits2', 'accountCredits'].forEach((id) => { if ($(id)) $(id).textContent = '--'; });
    box.innerHTML = window.YinshuAuth ? window.YinshuAuth.authHtml(st, 'cloudLogin') : `<div class="cloudLoginForm">
      <div class="cloudLoginTip">登录或注册账号后，可同步积分、订单与设备授权。</div>
      <input id="cloudLoginUser" type="text" autocomplete="username" placeholder="账号">
      <input id="cloudLoginPass" type="password" autocomplete="current-password" placeholder="密码">
      <button type="button" id="cloudLoginBtn">登录云端账号</button>
      <div class="cloudLoginMsg" id="cloudLoginMsg"></div>
    </div>`;
  }
}

async function refreshCloudStatus(refresh) {
  try {
    const r = await api('/api/cloud/status' + (refresh ? '?refresh=1' : ''));
    if (!r.ok) throw new Error(r.error || '云端状态读取失败');
    renderCloudStatus(r.cloud);
    if (refresh && r.cloud) renderCloudServiceBadge(r.cloud);
    if (r.cloud && r.cloud.account) syncCredits(r.cloud.account);
  } catch (e) {
    const box = $('accountCloudBox');
    if (box) box.innerHTML = `<div class="cloudHint">云端状态读取失败：${esc(e.message || '网络异常')}</div>`;
  }
}

/* ---------- 首页顶部：云服务状态徽标 ---------- */
let cloudServiceProbeTimer = null;
let cloudServiceProbeBusy = false;
function renderCloudServiceBadge(st, errMsg, probed) {
  const el = $('cloudSvcStatus');
  if (!el) return;
  const dot = el.querySelector('.cloudSvcDot');
  const label = el.querySelector('.cloudSvcLabel');
  let state = 'checking';
  let text = '云服务：检测中…';
  let title = '正在检测云服务连接状态';
  const mode = st && st.mode ? String(st.mode) : '';
  const connected = st && typeof st.connected === 'boolean' ? st.connected : null;
  const loggedIn = !!(st && st.loggedIn);
  const acc = (st && st.account) || {};
  const who = loggedIn ? (acc.nickname || acc.username || '云端会员') : '';
  if (errMsg) {
    state = 'offline'; text = '云服务：离线'; title = '云服务状态读取失败：' + errMsg;
  } else if (st && mode && mode !== 'cloud') {
    state = 'local'; text = '云服务：本地模式'; title = '当前为本地工作室模式，未启用云端服务';
  } else if (connected === false) {
    state = 'offline'; text = '云服务：离线';
    title = '云服务暂时无法连接' + (st && st.error ? '：' + st.error : '') + ' · 点击打开账号面板';
  } else if (connected === true) {
    if (loggedIn) {
      state = 'ok'; text = '云服务：在线';
      title = '云服务连接正常' + (who ? ' · 已登录：' + who : '') + ' · 点击查看账号';
    } else {
      state = 'warn'; text = '云服务：在线 · 未登录';
      title = '云服务连接正常，但尚未登录云端账号 · 点击登录';
    }
  } else if (!probed) {
    // 未带探测结果的本地缓存状态：不覆盖已探测到的在线/离线结果，仅在初始或已离线时兜底
    if (el.dataset.state && el.dataset.state !== 'checking' && el.dataset.state !== 'offline') return;
    if (loggedIn) { state = 'ok'; text = '云服务：在线'; title = '云服务已登录：' + (who || '云端会员') + ' · 点击查看账号'; }
    else { state = 'warn'; text = '云服务：在线 · 未登录'; title = '尚未登录云端账号 · 点击登录'; }
  }
  el.dataset.state = state;
  el.title = title;
  el.setAttribute('aria-label', text + '，' + title);
  if (label) label.textContent = text;
  if (dot) dot.style.background = '';
}

async function refreshCloudServiceStatus(probe) {
  const el = $('cloudSvcStatus');
  if (!el) return;
  if (cloudServiceProbeBusy) return;
  cloudServiceProbeBusy = true;
  try {
    const r = await api('/api/cloud/status' + (probe ? '?refresh=1' : ''));
    if (!r || !r.ok) throw new Error((r && r.error) || '云端状态读取失败');
    renderCloudServiceBadge(r.cloud, '', true);
  } catch (e) {
    renderCloudServiceBadge(null, (e && e.message) || '网络异常', true);
  } finally {
    cloudServiceProbeBusy = false;
  }
}

function initCloudServiceStatus() {
  const el = $('cloudSvcStatus');
  if (!el) return;
  const openPanel = () => { try { openAccountModal(); } catch (e) {} };
  el.addEventListener('click', openPanel);
  el.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPanel(); }
  });
  refreshCloudServiceStatus(true);
  if (!cloudServiceProbeTimer) {
    cloudServiceProbeTimer = setInterval(() => {
      if (!document.hidden) refreshCloudServiceStatus(true);
    }, 60000);
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshCloudServiceStatus(true);
  });
}

async function cloudLogin() {
  const u = $('cloudLoginUser'), p = $('cloudLoginPass'), msg = $('cloudLoginMsg'), btn = $('cloudLoginBtn');
  if (!u || !p) return;
  if (!u.value.trim() || !p.value) { if (msg) msg.textContent = '请输入账号和密码'; return; }
  const agree = $('cloudLoginAgree');
  if (agree && !agree.checked) { if (msg) msg.textContent = '请先勾选同意《隐私协议》和《用户政策》'; return; }
  if (btn) btn.disabled = true;
  if (msg) msg.textContent = '正在登录云端账号…';
  try {
    const r = await api('/api/cloud/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: u.value.trim(), password: p.value })
    });
    if (!r.ok) throw new Error(r.error || '登录失败');
    renderCloudStatus(r.cloud);
    await loadAccount();
    if (typeof loadMaterials === 'function') loadMaterials();
    toast('已登录云端账号');
  } catch (e) {
    if (msg) msg.textContent = e.message || '登录失败';
    toast(e.message || '登录失败');
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function cloudLogout() {
  try {
    await api('/api/cloud/logout', { method: 'POST' });
    location.replace('/login.html');
  } catch (e) { toast('退出登录失败：' + (e.message || '网络异常')); }
}

async function cloudRegister() {
  if (!window.YinshuAuth) return toast('注册组件未加载，请刷新页面重试');
  const res = await window.YinshuAuth.register('cloudLogin');
  if (!res.ok) {
    if (!res.needInvite && res.error) toast(res.error);
    return;
  }
  renderCloudStatus(res.data.cloud);
  await loadAccount();
  if (typeof loadMaterials === 'function') loadMaterials();
  toast('注册成功，已自动登录云端账号');
  try { closeAccountModal(); } catch (e) {}
  try { const ip = $('infoModal'); if (ip) ip.hidden = true; } catch (e) {}
  setTimeout(() => {
    if (window.YinshuGuide && window.YinshuGuide.maybeStartOnOnboarding) window.YinshuGuide.maybeStartOnOnboarding();
  }, 260);
}

function openInvitePage() {
  try { closeAccountModal(); } catch (e) {}
  if (typeof window.yinshuOpenView === 'function') window.yinshuOpenView('/invite.html');
  else location.href = '/invite.html';
}

function copyInviteCode(code) {
  const text = String(code || '');
  if (!text) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => toast('邀请码已复制：' + text)).catch(() => toast('邀请码：' + text));
  } else toast('邀请码：' + text);
}

async function openRechargePanel(orderInfo) {
  if (!cloudStatusCache || !cloudStatusCache.account || !Array.isArray(cloudStatusCache.account.packages) || !cloudStatusCache.account.packages.length) {
    try { await refreshCloudStatus(true); } catch (e) {}
  }
  const acc = (cloudStatusCache && cloudStatusCache.account) || {};
  const pkgs = (acc.packages && acc.packages.length) ? acc.packages : [];
  let html = '';
  if (orderInfo && orderInfo.order_num) {
    html += `<div class="cloudOrderNotice">已创建充值订单：<b>${esc(orderInfo.order_num)}</b><br>应付金额：¥${esc(String(orderInfo.amount || ''))} · 状态：待支付<br><span>请使用微信扫码完成支付，到账后积分会自动同步。</span></div>`;
  }
  html += pkgs.length
    ? '<div class="cloudPkgList">' + pkgs.map(p => {
        const bonus = Number(p.bonus != null ? p.bonus : (p.bonus_credits || 0)) || 0;
        const hot = Number(p.is_recommend) === 1 || p.is_recommend === true;
        return `<button type="button" class="cloudPkgBtn" data-cloud-pkg="${esc(p.id)}"><b>${esc(p.label || p.id)}${hot ? ' · 推荐' : ''}</b><span>¥${esc(String(p.price))} · ${esc(String(p.credits || 0))} 积分${bonus > 0 ? '（赠 ' + esc(String(bonus)) + '）' : ''}</span></button>`;
      }).join('') + '</div>'
    : '<p class="cloudHint">暂无可用充值套餐，请稍后再试或联系客服。</p>';
  html += '<div class="cloudLoginMsg" id="rechargeMsg"></div>' +
    '<p class="cloudHint">充值订单创建后使用微信扫码支付，支付成功后由云端自动入账，可在「账号 → 订单管理」查看记录。</p>';
  openInfoPanel('积分充值', html);
  document.querySelectorAll('[data-cloud-pkg]').forEach(btn => btn.addEventListener('click', () => doRecharge(btn.dataset.cloudPkg, true)));
}

function openRechargeEntry() {
  const modal = $('accountModal');
  if (modal) modal.hidden = true;
  location.href = '/recharge.html';
}

async function openOrdersPanel() {
  if (!cloudStatusCache) await refreshCloudStatus(false);
  const st = cloudStatusCache;
  if (!st || st.mode !== 'cloud' || !st.loggedIn) { toast('请先登录云端账号'); return; }
  openInfoPanel('订单管理', '<p>正在加载订单…</p>');
  try {
    const r = await api('/api/orders');
    if (!r.ok) throw new Error(r.error || '订单读取失败');
    const orders = r.orders || [];
    const sum = r.summary || {};
    let html = `<p>当前余额：<b>${esc(String(sum.balance ?? 0))}</b> 积分 · 累计充值 ${esc(String(sum.totalRecharged ?? 0))} · 累计消费 ${esc(String(sum.totalSpent ?? 0))}</p>`;
    if (!orders.length) html += '<p class="cloudHint">暂无订单记录。</p>';
    else html += '<div class="cloudList">' + orders.map(o => {
      const amt = Number(o.amount) || 0;
      return `<div class="cloudListRow"><div><b>${esc(o.category || '订单')} · ${esc(o.note || '')}</b><span>${esc(o.orderNo || o.id || '')} · ${fmtCloudTime(o.at)}</span></div><div class="cloudListRight"><em>${amt > 0 ? '+' : ''}${esc(String(amt))} ${esc(o.unit || '积分')}</em><span>${esc(o.status || '')}</span></div></div>`;
    }).join('') + '</div>';
    html += `<p class="cloudHint">数据来源：${r.source === 'cloud' ? '云端订单系统' : '本地记录'}</p>`;
    openInfoPanel('订单管理', html);
  } catch (e) { openInfoPanel('订单管理', `<p>订单读取失败：${esc(e.message || '网络异常')}</p>`); }
}

async function loadFeedbackHistory() {
  const box = $('fbHistory');
  if (!box) return;
  try {
    const r = await api('/api/feedback');
    const items = (r && r.items) || [];
    if (!items.length) { box.innerHTML = '<div class="cloudHint">暂无反馈记录。</div>'; return; }
    box.innerHTML = '<div class="cloudList">' + items.map(f => `<div class="cloudListRow"><div><b>${esc(f.type || '反馈')} · ${esc(f.status || '')}</b><span>${esc(String(f.content || '').slice(0, 120))}</span>${f.reply ? `<span>官方回复：${esc(f.reply)}</span>` : ''}</div><div class="cloudListRight"><span>${fmtCloudTime(f.createdAt)}</span></div></div>`).join('') + '</div>';
  } catch (e) { box.innerHTML = `<div class="cloudHint">反馈记录读取失败：${esc(e.message || '网络异常')}</div>`; }
}

function openFeedbackPanel() {
  const types = ['功能建议', '问题反馈', '界面体验', '其他'];
  const html = `<div class="cloudForm">
    <div class="cloudFormRow"><label>反馈类型</label><select id="fbType">${types.map(t => `<option value="${t}">${t}</option>`).join('')}</select></div>
    <div class="cloudFormRow"><label>反馈内容</label><textarea id="fbContent" rows="3" maxlength="1800" placeholder="请描述你遇到的问题或建议"></textarea></div>
    <div class="cloudFormRow"><label>联系方式</label><input id="fbContact" type="text" maxlength="60" placeholder="手机号 / 微信号 / 邮箱（选填）"></div>
    <div class="cloudFormActions"><button type="button" id="feedbackSubmit" class="purple">提交反馈</button><span id="fbMsg" class="cloudLoginMsg"></span></div>
  </div>
  <div class="cloudSectionTitle">我的反馈记录</div>
  <div id="fbHistory">正在加载…</div>`;
  openInfoPanel('意见反馈', html);
  const btn = $('feedbackSubmit');
  if (btn) btn.addEventListener('click', async () => {
    const content = ($('fbContent').value || '').trim();
    const msg = $('fbMsg');
    if (!content) { if (msg) msg.textContent = '请填写反馈内容'; return; }
    btn.disabled = true;
    if (msg) msg.textContent = '正在提交…';
    try {
      const r = await api('/api/feedback', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: $('fbType').value, content, contact: ($('fbContact').value || '').trim() })
      });
      if (!r.ok) throw new Error(r.error || '提交失败');
      $('fbContent').value = '';
      if (msg) msg.textContent = '已提交，感谢反馈';
      toast('反馈已提交');
      loadFeedbackHistory();
    } catch (e) { if (msg) msg.textContent = e.message || '提交失败'; toast(e.message || '提交失败'); }
    finally { btn.disabled = false; }
  });
  loadFeedbackHistory();
}

async function openExportLogsPanel() {
  openInfoPanel('导出日志', '<p>正在加载…</p>');
  try {
    const r = await api('/api/export-logs');
    if (!r.ok) throw new Error(r.error || '读取失败');
    const items = r.items || [];
    let html = '';
    if (!items.length) html = '<p class="cloudHint">暂无导出日志。</p>';
    else html = '<div class="cloudList">' + items.slice(0, 30).map(x => `<div class="cloudListRow"><div><b>${esc(x.project_name || '未命名工程')}</b><span>${esc(x.mode || '-')} · ${esc(x.status || '-')}</span></div><div class="cloudListRight"><span>${fmtCloudTime((Number(x.created_at) || 0) * 1000)}</span></div></div>`).join('') + '</div>';
    html += `<p class="cloudHint">共 ${items.length} 条导出记录</p>`;
    openInfoPanel('导出日志', html);
  } catch (e) { openInfoPanel('导出日志', `<p>导出日志读取失败：${esc(e.message || '网络异常')}</p>`); }
}

function syncCredits(account) {
  if (!account) return;
  const fmt = Number(account.credits || 0).toLocaleString();
  renderRailAccount(account, account.loggedIn === true);
  $('homeCredits').textContent = fmt;
  $('homeCredits2').textContent = fmt;
  if ($('accountCredits')) $('accountCredits').textContent = fmt;
}

/* ---------- 素材商城（真实目录 / 购买 / 下载） ---------- */
let materials = [];
let zone = 'free';
let mallTab = 'store';
const MATERIAL_QUALITY_KEY = 'yinshu.material.quality.v1';
function materialZone(m) {
  if (!m) return 'free';
  const price = Number(m.price);
  const hasPrice = Number.isFinite(price);
  if (hasPrice && price <= 0) return 'free';
  const z = String(m.zone || '').trim().toLowerCase();
  if (z === 'low' || z === 'high') return z;
  if (z === 'free') return hasPrice && price > 0 ? (price < 200 ? 'low' : 'high') : 'free';
  return hasPrice && price >= 200 ? 'high' : (hasPrice ? 'low' : 'free');
}
function materialQualityMap() {
  try {
    const v = JSON.parse(localStorage.getItem(MATERIAL_QUALITY_KEY) || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch { return {}; }
}
function materialQualityFor(id) {
  const map = materialQualityMap();
  const explicit = map[String(id || '')];
  if (explicit === '1080') return '1080';
  if (explicit === 'original') return 'original';
  return homePerf().defaultMaterialQuality === '1080' ? '1080' : 'original';
}
function setMaterialQualityPreference(id, mode) {
  const map = materialQualityMap();
  // 显式保存 'original'，否则在默认 1080p 的老 Mac 档位上无法切回原画
  map[String(id)] = mode === '1080' ? '1080' : 'original';
  try { localStorage.setItem(MATERIAL_QUALITY_KEY, JSON.stringify(map)); } catch {}
}
function materialFileUrl(mOrId, inline = true) {
  const id = typeof mOrId === 'object' && mOrId ? mOrId.id : mOrId;
  if (!id) return '';
  const base = `/api/materials/${encodeURIComponent(id)}/file?inline=1`;
  return materialQualityFor(id) === '1080' ? base + '&quality=1080' : base;
}
function materialPlayUrl(mOrId) {
  const obj = typeof mOrId === 'object' && mOrId ? mOrId : null;
  if (obj && obj.localReady === false) return '';
  let url = obj && obj.playUrl ? obj.playUrl : materialFileUrl(mOrId, true);
  if (obj && materialQualityFor(obj.id) === '1080' && !/[?&]quality=/.test(url)) {
    url += (url.includes('?') ? '&' : '?') + 'quality=1080';
  }
  return url;
}
function materialActionState(m) {
  if (!m) return '';
  if (m.localReady) {
    if (m.proxyReady) return materialQualityFor(m.id) === '1080' ? '1080p 流畅版播放中 · 可切回 4K 原画' : '4K 原画已存本地 · 可切换 1080p 流畅版';
    if (m.has4k) return '4K 原画已存本地 · 播放只读本地';
    return '已存本地 · 播放只读本地';
  }
  if (m.downloadStatus === 'downloading' || m.downloadStatus === 'queued') {
    const stage = (m.downloadJob && m.downloadJob.stage) || '下载中';
    return `${stage} ${Number(m.downloadProgress) || 0}%`;
  }
  if (m.downloadStatus === 'error') return '下载失败：' + (m.downloadError || '请重试');
  if (m.owned || Number(m.price) <= 0) return '尚未下载到本地，下载完成后才能上屏';
  return '';
}
function materialMallState(m) {
  if (!m) return '';
  if (m.localReady) return '';
  if (m.downloadStatus === 'downloading' || m.downloadStatus === 'queued') {
    const stage = (m.downloadJob && m.downloadJob.stage) || '下载中';
    return `${stage} ${Number(m.downloadProgress) || 0}%`;
  }
  if (m.downloadStatus === 'error') return '下载失败：' + (m.downloadError || '请重试');
  return '';
}
async function requestMaterialDownload(id) {
  const m = materials.find(x => x.id === id);
  try {
    toast('准备下载《' + ((m && m.title) || id) + '》到本地…');
    const r = await api('/api/materials/' + encodeURIComponent(id) + '/download', { method: 'POST' });
    if (!r.ok) throw new Error(r.error || '下载失败');
    reportMaterialTouch(id, 'download');
    await loadMaterials();
    toast(r.status === 'ready' ? '素材已在本地' : '已开始下载，完成后自动可用');
  } catch (e) {
    if (markMaterialOffline(id, e)) { toast('该素材已下架，已从列表移除'); return; }
    toast('下载失败：' + e.message);
  }
}
async function requestMaterialProxy(id) {
  try {
    const r = await api('/api/materials/' + encodeURIComponent(id) + '/proxy', { method: 'POST' });
    if (!r.ok) throw new Error(r.error || '生成失败');
    await loadMaterials();
    toast(r.status === 'ready' ? '1080p 流畅版已在本地' : '正在生成 1080p 流畅版，请稍候');
  } catch (e) {
    if (markMaterialOffline(id, e)) { toast('该素材已下架，已从列表移除'); return; }
    toast('生成 1080p 失败：' + e.message);
  }
}
function toggleMaterialQuality(id) {
  const next = materialQualityFor(id) === '1080' ? 'original' : '1080';
  setMaterialQualityPreference(id, next);
  const m = materials.find(x => x.id === id);
  if (m && screenQueueCurrentId === id) {
    screenQueueCurrentId = '';
    if (!previewIframeActive() && !isPreviewLeanNow()) setPreviewBackgroundMaterial(m);
  }
  renderMall();
  renderOwned();
  renderLocal();
  renderScreenMaterials();
  if (typeof renderStyleOptions === 'function') { /* 样式选项不涉及素材清晰度 */ }
  toast(next === '1080' ? '已切换为 1080p 流畅版（播放只读本地）' : '已切回 4K 原画（播放只读本地）');
}
function refreshStreamMatSelect() {
  const sel = $('streamMatSelect');
  if (!sel) return;
  const list = (materials || []).filter(m => m && m.id && (m.owned || materialZone(m) === 'free' || m.source === 'upload'));
  const cur = styleState.streamMatId || sel.value || '';
  sel.innerHTML = '<option value="">快捷切换当前背景素材…</option>' + list.map(m => '<option value="' + esc(m.id) + '">' + esc(m.title || m.id) + '</option>').join('');
  if (cur && list.some(m => m.id === cur)) sel.value = cur;
}

async function loadMaterials(opts = {}) {
  try {
    const r = await api('/api/materials');
    if (!r.ok) throw new Error(r.error || '素材读取失败');
    materials = r.materials || [];
    syncCredits(r.account);
    renderStyleOptions();
    renderMall();
    renderLocal();
    if (typeof loadScreenQueueFromStorage === 'function') {
      loadScreenQueueFromStorage();
      if (!window.__screenQueueBootApplied) {
        window.__screenQueueBootApplied = true;
        if (screenQueue.ids.length) applyScreenQueueToStage({ silent: true });
        if (screenQueue.mode === 'music' && typeof handleMusicBoundFromLastTrack === 'function') handleMusicBoundFromLastTrack();
      }
    }
    if (currentSubView === 'owned') renderOwned();
    refreshStreamMatSelect();
    if (typeof fillWelcomeVideoOptions === 'function') fillWelcomeVideoOptions();
  } catch (e) {
    if (!opts.silent) $('mallGrid').innerHTML = `<div class="mallCount">素材商城读取失败：${e.message}</div>`;
  }
}

function isMaterialOfflineError(e) {
  const msg = String((e && e.message) || '');
  return /已下架|素材不存在/.test(msg) || (e && e.code === 'MATERIAL_NOT_FOUND');
}
function markMaterialOffline(id, e) {
  if (!isMaterialOfflineError(e)) return false;
  materials = (materials || []).filter(m => String(m.id) !== String(id));
  try {
    renderStyleOptions();
    renderMall();
    renderLocal();
    if (currentSubView === 'owned') renderOwned();
  } catch {}
  loadMaterials({ silent: true });
  return true;
}

function renderStyleOptions() {
  const sel = $('mallStyle');
  if (!sel) return;
  const current = sel.value || 'all';
  sel.innerHTML = [
    ['all', '全部风格'], ['free', '免费素材'], ['visual', '视觉背景'], ['medley', '串烧画面'],
    ['edm', '电音节现场'], ['shortfilm', '视觉短片'], ['ai', 'AI 素材']
  ].map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
  sel.value = current;
}

function matchesStyle(m, key) {
  const s = (m.style || '') + ' ' + (m.title || '');
  if (!key || key === 'all') return true;
  if (key === 'free') return materialZone(m) === 'free';
  if (key === 'visual') return /城市|自然|国潮|商务|航拍|麦田|灯会/.test(s);
  if (key === 'medley') return /串烧|混剪/.test(s);
  if (key === 'edm') return /舞台|电音|赛博|机甲|脸谱/.test(s);
  if (key === 'shortfilm') return /霓虹|城市|舞台|赛博|机甲/.test(s);
  if (key === 'ai') return /AI|ai/.test(s);
  return true;
}

function materialVideoResolution(m) {
  if (!m) return '';
  const w = Number(m.width) || 0, h = Number(m.height) || 0;
  if (w > 0 && h > 0) {
    const short = Math.min(w, h);
    if (short >= 2000) return `${w}×${h} · 4K`;
    if (short >= 1000) return `${w}×${h} · 1080P`;
    if (short >= 700) return `${w}×${h} · 720P`;
    if (short >= 400) return `${w}×${h} · 480P`;
    return `${w}×${h}`;
  }
  if (m.has4k) return '4K';
  return '';
}
function materialPopularityScore(m) {
  if (!m) return 0;
  return (Number(m.purchase_count) || 0) * 5 + (Number(m.download_count) || 0) * 2 + (Number(m.use_count) || 0) * 3;
}
function materialUsageScore(m) {
  if (!m) return 0;
  return (Number(m.use_count) || 0) * 3 + (Number(m.download_count) || 0) * 2 + (Number(m.purchase_count) || 0);
}
function reportMaterialTouch(id, type) {
  if (!id) return;
  try {
    fetch('/api/materials/touch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: String(id), type: type === 'download' ? 'download' : 'use' })
    }).catch(() => {});
  } catch {}
}
let trialMaterialId = '';
function closeMaterialTrial() {
  const modal = $('materialTrialModal');
  const body = $('materialTrialBody');
  if (body) body.innerHTML = '';
  if (modal) modal.hidden = true;
  trialMaterialId = '';
}
function openMaterialTrial(id) {
  const m = materials.find(x => x.id === id);
  const modal = $('materialTrialModal');
  if (!m || !modal) return;
  trialMaterialId = m.id;
  const title = $('materialTrialTitle');
  const body = $('materialTrialBody');
  const tip = $('materialTrialTip');
  const buyBtn = $('materialTrialBuy');
  const res = materialVideoResolution(m);
  if (title) title.textContent = '试看：' + (m.title || m.id) + (res ? ' · ' + res : '');
  let src = '';
  if (m.file) src = '/assets/materials/' + encodeURIComponent(m.file);
  else if (m.cloudFileUrl) src = m.cloudFileUrl;
  else if (m.playUrl) src = m.playUrl;
  const isVideo = isVideoMaterial(m);
  if (body) {
    if (isVideo && src) {
      body.innerHTML = `<div class="trialVideoWrap" id="materialTrialWrap">
        <video id="materialTrialVideo" src="${esc(src)}" muted playsinline preload="metadata" disablepictureinpicture controlslist="nodownload noremoteplayback noplaybackrate" draggable="false"></video>
        <div class="trialVideoBadge" id="materialTrialBadge">试看 00:00 / 00:15</div>
        <button type="button" class="trialVideoPlayBtn" id="materialTrialPlayBtn">播放</button>
      </div>`;
      const v = $('materialTrialVideo');
      const wrap = $('materialTrialWrap');
      const badge = $('materialTrialBadge');
      const playBtn = $('materialTrialPlayBtn');
      const LIMIT = 15;
      let ended = false;
      const baseTip = (m.price > 0 && !m.owned)
        ? '收费素材支持试看（最多 15 秒）；未购买前不能应用到现场预览或大屏，购买后可完整使用。'
        : '当前素材已拥有，可直接应用到现场预览与大屏。';
      const pad2 = (n) => (n < 10 ? '0' + n : '' + n);
      const fmtSec = (s) => pad2(Math.max(0, Math.min(LIMIT, Math.floor(Number(s) || 0))));
      const setTip = (text) => { if (tip) tip.textContent = text; };
      const syncUi = () => {
        const playing = !!(v && !v.paused && !v.ended);
        if (wrap) wrap.classList.toggle('is-playing', playing);
        if (playBtn) playBtn.textContent = ended ? '重新试看' : (playing ? '暂停' : ((Number(v.currentTime) || 0) > 0 ? '继续播放' : '播放'));
      };
      const syncBadge = () => {
        if (!badge) return;
        badge.textContent = ended ? '试看已结束' : ('试看 ' + fmtSec(v.currentTime) + ' / ' + fmtSec(LIMIT) + ' 秒');
      };
      const finish = () => {
        if (ended) return;
        ended = true;
        try { v.pause(); } catch (e) {}
        try { if (Number(v.currentTime) > LIMIT) v.currentTime = LIMIT; } catch (e) {}
        setTip('试看结束（最多 15 秒）。购买后可将完整素材应用到现场预览与大屏。');
        syncBadge();
        syncUi();
      };
      const clamp = () => {
        if (Number(v.currentTime) > LIMIT) {
          try { v.currentTime = LIMIT; } catch (e) {}
        }
        if (Number(v.currentTime) >= LIMIT - 0.05) finish();
        else syncBadge();
        syncUi();
      };
      const togglePlay = () => {
        if (ended) {
          ended = false;
          try { v.currentTime = 0; } catch (e) {}
          setTip(baseTip);
          syncBadge();
          const p = v.play();
          if (p && p.catch) p.catch(() => {});
          return;
        }
        if (v.paused) {
          const p = v.play();
          if (p && p.catch) p.catch(() => {});
        } else {
          v.pause();
        }
      };
      v.addEventListener('timeupdate', clamp);
      v.addEventListener('seeking', clamp);
      v.addEventListener('seeked', clamp);
      v.addEventListener('play', () => {
        if (ended && Number(v.currentTime) >= LIMIT - 0.05) { v.pause(); return; }
        syncUi();
      });
      v.addEventListener('pause', syncUi);
      v.addEventListener('ended', finish);
      v.addEventListener('error', () => {
        setTip('该素材暂不支持在线试看（云端未提供预览流或网络不可用）。购买后可下载到本地使用。');
      });
      v.addEventListener('click', (e) => { e.preventDefault(); togglePlay(); });
      v.addEventListener('contextmenu', (e) => e.preventDefault());
      if (wrap) wrap.addEventListener('contextmenu', (e) => e.preventDefault());
      if (playBtn) playBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); togglePlay(); });
      syncBadge();
      syncUi();
      const p = v.play();
      if (p && p.catch) p.catch(() => {});
    } else if (m.thumbUrl) {
      body.innerHTML = `<img src="${esc(m.thumbUrl)}" alt="素材预览" style="width:100%;max-height:56vh;object-fit:contain;background:#000;" />`;
    } else {
      body.innerHTML = '<div style="padding:30px;color:#9fb0c9;font-size:13px;">该素材暂无可用试看画面。</div>';
    }
  }
  if (tip) {
    tip.textContent = (m.price > 0 && !m.owned)
      ? '收费素材支持试看（最多 15 秒）；未购买前不能应用到现场预览或大屏，购买后可完整使用。'
      : '当前素材已拥有，可直接应用到现场预览与大屏。';
  }
  if (buyBtn) {
    const needBuy = !m.owned && Number(m.price) > 0;
    buyBtn.style.display = needBuy ? '' : 'none';
    buyBtn.textContent = needBuy ? `立即购买（${m.price} 积分）` : '立即购买';
  }
  modal.hidden = false;
}
async function buyMaterialFromTrial() {
  const id = trialMaterialId;
  const m = materials.find(x => x.id === id);
  if (!id || !m) return;
  const buyBtn = $('materialTrialBuy');
  if (buyBtn) { buyBtn.disabled = true; buyBtn.textContent = '正在购买…'; }
  try {
    const r = await api('/api/materials/' + encodeURIComponent(id) + '/purchase', { method: 'POST' });
    if (!r.ok) throw new Error(r.error || '购买失败');
    syncCredits(r.account);
    closeMaterialTrial();
    await loadMaterials();
    toast(r.already ? '已拥有该素材' : `购买成功${r.cost ? '，扣除 ' + r.cost + ' 积分' : ''}，正在下载到本地`);
  } catch (e) {
    toast(e.message || '购买失败');
    if (buyBtn) { buyBtn.disabled = false; buyBtn.textContent = `立即购买（${m.price} 积分）`; }
  }
}
function resetStreamMatSelect() { if (typeof refreshStreamMatSelect === 'function') refreshStreamMatSelect(); }
function getLocalMaterials() { return materials.filter(m => m.source === 'upload'); }
function getManagedMaterials() { return materials.filter(m => m.source === 'upload' || m.owned); }

function renderUploadPane() {
  const box = $('mallUploadRecent');
  if (!box) return;
  const local = getLocalMaterials();
  if (!local.length) {
    box.innerHTML = '<div class="mallCount">还没有上传素材，拖入文件或点击「选择文件」开始上传。</div>';
    return;
  }
  const names = local.slice(0, 3).map(m => esc(m.title)).join('、');
  box.innerHTML = `<div class="mallCount">已上传 ${local.length} 个本地素材 · 最近：${names}${local.length > 3 ? ' 等' : ''}</div><button type="button" class="miniBtn" id="mallUploadGoLocal">去大屏素材设置</button>`;
}

function renderManagePane() {
  const box = $('mallManageList');
  if (!box) return;
  const list = getManagedMaterials();
  if ($('mallManageMeta')) $('mallManageMeta').textContent = `${list.length} 个素材`;
  if (!list.length) {
    box.innerHTML = '<div class="mallCount">还没有可管理的素材，先去「素材商城」领取/购买或到「上传素材」上传。</div>';
    return;
  }
  box.innerHTML = list.map((m, i) => {
    const kind = m.source === 'upload'
      ? '本地素材'
      : (Number(m.price) > 0 ? '已购买 · ' + m.price + ' 积分' : '已领取 · 免费素材');
    return `<article class="manageRow" draggable="true" data-manage-id="${esc(m.id)}">
      <span class="manageDrag" title="拖动排序">⋮⋮</span>
      <div class="manageThumb"><img src="${m.thumbUrl || '/assets/live-bg.jpg'}" alt="" /></div>
      <div class="manageMain"><b>${esc(m.title)}</b><span>${esc(kind)} · ${Number(m.seconds) || 0} 秒</span></div>
      <div class="manageOrder">
        <button type="button" data-manage-move="-1" title="上移" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" data-manage-move="1" title="下移" ${i === list.length - 1 ? 'disabled' : ''}>↓</button>
      </div>
      <button type="button" class="danger manageDel" data-manage-del="${esc(m.id)}">删除</button>
    </article>`;
  }).join('');
}

async function saveMaterialOrder(ids) {
  try {
    const r = await api('/api/materials/reorder', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) });
    if (!r.ok) throw new Error(r.error || '排序保存失败');
    await loadMaterials();
    toast('素材顺序已保存');
  } catch (e) { toast('排序失败：' + e.message); }
}

function reorderManagedMaterials(newManagedIds) {
  const managedSet = new Set(getManagedMaterials().map(m => m.id));
  let k = 0;
  const fullOrder = materials.map(m => managedSet.has(m.id) ? newManagedIds[k++] : m.id).filter(Boolean);
  return saveMaterialOrder(fullOrder);
}

async function deleteManagedMaterial(id) {
  const m = materials.find(x => x.id === id);
  if (!m) return;
  const title = m.title || id;
  const isPaid = m.source !== 'upload' && Number(m.price) > 0;
  if (!window.confirm('确定删除素材《' + title + '》吗？')) return;
  const second = isPaid
    ? '二次确认：这是已购买的付费素材，删除后购买记录会被清除，需要重新购买（再次扣除积分）才能恢复使用。\n\n仍要删除《' + title + '》吗？'
    : (m.source === 'upload'
      ? '二次确认：将永久删除本地素材《' + title + '》及其文件，无法恢复。\n\n仍要删除吗？'
      : '二次确认：删除后需要重新领取《' + title + '》才能再次使用。\n\n仍要删除吗？');
  if (!window.confirm(second)) { toast('已取消删除'); return; }
  try {
    const r = await api('/api/materials/' + encodeURIComponent(id), { method: 'DELETE' });
    if (!r.ok) throw new Error(r.error || '删除失败');
    if (r.account) syncCredits(r.account);
    await loadMaterials();
    renderMall();
    toast(isPaid || (r.removed && r.removed.requiresRepurchase) ? '已删除，购买记录已清除，请到素材商城重新购买' : '素材已删除');
  } catch (e) { toast('删除失败：' + e.message); }
}

function renderMall() {
  const tabNames = ['store', 'local', 'upload', 'manage'];
  if (!tabNames.includes(mallTab)) mallTab = 'store';
  const paneMap = { store: $('mallStorePane'), local: $('mallLocalPane'), upload: $('mallUploadPane'), manage: $('mallManagePane') };
  tabNames.forEach(name => { if (paneMap[name]) paneMap[name].hidden = name !== mallTab; });
  document.querySelectorAll('.mallMainTabs [data-mall-tab]').forEach(b => {
    const on = b.dataset.mallTab === mallTab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  document.querySelectorAll('.mallPanel .zone').forEach(b => b.classList.toggle('active', b.dataset.zone === zone));

  const uploadN = materials.filter(m => m.source === 'upload').length;
  if ($('freeCount')) $('freeCount').textContent = materials.filter(m => m.source !== 'upload' && materialZone(m) === 'free').length;
  if ($('lowCount')) $('lowCount').textContent = materials.filter(m => materialZone(m) === 'low').length;
  if ($('highCount')) $('highCount').textContent = materials.filter(m => materialZone(m) === 'high').length;
  if ($('uploadCount')) $('uploadCount').textContent = uploadN;
  const screenVideos = getAvailableVideoMaterials();
  if ($('mallScreenCount')) $('mallScreenCount').textContent = screenVideos.length;

  const q = ($('mallSearch').value || '').trim().toLowerCase();
  let list = materials.filter(m => m.source !== 'upload' && materialZone(m) === zone);
  list = list.filter(m => !q || m.title.toLowerCase().includes(q));
  const dur = $('mallDuration').value;
  if (dur === 'short') list = list.filter(m => m.seconds < 600);
  else if (dur === 'medium') list = list.filter(m => m.seconds >= 600 && m.seconds <= 1800);
  else if (dur === 'long') list = list.filter(m => m.seconds > 1800);
  list = list.filter(m => matchesStyle(m, $('mallStyle').value));
  // 最受欢迎（原低价区）：按购买/下载/应用综合热度排序；最多使用（原高价区）：按应用/下载次数排序
  if (zone === 'low') {
    list = list.slice().sort((a, b) =>
      (materialPopularityScore(b) - materialPopularityScore(a))
      || ((Number(b.purchase_count) || 0) - (Number(a.purchase_count) || 0))
      || String(a.id).localeCompare(String(b.id))
    );
  } else if (zone === 'high') {
    list = list.slice().sort((a, b) =>
      (materialUsageScore(b) - materialUsageScore(a))
      || (materialPopularityScore(b) - materialPopularityScore(a))
      || String(a.id).localeCompare(String(b.id))
    );
  }
  $('mallCount').textContent = list.length;

  if (!list.length) {
    $('mallGrid').innerHTML = '<div class="mallCount">没有匹配的素材。</div>';
  } else {
    $('mallGrid').innerHTML = list.map(m => {
      let action = '';
      let proxyBtn = '';
      if (m.owned || Number(m.price) <= 0) {
        const busy = ['queued', 'downloading'].includes(m.downloadStatus);
        const failed = m.downloadStatus === 'error';
        if (!m.localReady) {
          action = `<div class="matActions">
          <button type="button" class="${busy ? 'claim done' : ''}" data-download="${esc(m.id)}" ${busy ? 'disabled' : ''}>${busy ? '下载中 ' + (Number(m.downloadProgress) || 0) + '%' : (failed ? '重试下载' : '下载到本地')}</button>
          <button type="button" disabled title="下载完成后才能应用到现场">应用</button>
        </div>`;
        } else {
          action = `<div class="matActions">
          <button type="button" class="claim done" disabled>已领取</button>
          <button type="button" data-apply="${esc(m.id)}">应用</button>
        </div>`;
          if (m.has4k || m.proxyReady) {
            const pxBusy = ['queued', 'generating'].includes(m.proxyStatus);
            if (pxBusy) proxyBtn = `<button type="button" class="matWideBtn" disabled>1080p 流畅版生成中 ${Number(m.proxyProgress) || 0}%</button>`;
            else if (m.proxyReady) proxyBtn = `<button type="button" class="matWideBtn" data-quality="${esc(m.id)}">${materialQualityFor(m.id) === '1080' ? '切回 4K 原画' : '使用 1080p 流畅版'}</button>`;
            else proxyBtn = `<button type="button" class="matWideBtn" data-proxy="${esc(m.id)}">生成 1080p 流畅版</button>`;
          }
        }
      } else {
        const trialBtn = (m.price > 0 && (isVideoMaterial(m) || m.cloudFileUrl || m.file || m.thumbUrl))
          ? `<button type="button" data-trial="${esc(m.id)}">试看</button>` : '';
        action = `<div class="matActions">${trialBtn}<button type="button" data-buy="${esc(m.id)}">${m.price > 0 ? m.price + ' 积分购买' : '免费领取'}</button></div>`;
      }
      const expTip = m.badge === '体验素材'
        ? '<p class="matExpTip">免费体验素材，画质较低，正式演出建议使用商城高清素材</p>' : '';
      const stateTip = materialMallState(m);
      const resLabel = materialVideoResolution(m);
      const useN = Number(m.use_count) || 0;
      const dlN = Number(m.download_count) || 0;
      const hotText = (useN || dlN) ? ` · 使用 ${useN} · 下载 ${dlN}` : '';
      return `<article class="material" data-id="${esc(m.id)}">
      <div class="thumb">
        <img src="${esc(m.thumbUrl || '/assets/live-bg.jpg')}" alt="" style="object-position:${m.pos || '50% 50%'};filter:saturate(1.15) brightness(.95)" />
        <span class="badge">${esc(m.badge || '素材')}</span>
        ${resLabel ? `<span class="matResTag" title="分辨率">${esc(resLabel)}</span>` : ''}
        <span style="position:absolute;inset:0;background:${m.tint || 'transparent'}"></span>
      </div>
      <h3 title="${esc(m.title)}">${esc(m.title)}</h3>
      <p>${m.seconds} 秒 · ${esc(m.style || '')}${hotText}</p>
      ${stateTip ? `<p class="matState ${m.downloadStatus === 'error' ? 'err' : ''}">${esc(stateTip)}</p>` : ''}
      ${expTip}
      ${action}
      ${proxyBtn}
    </article>`;
    }).join('');
  }
  renderLocal();
  renderScreenMaterials();
  renderUploadPane();
  renderManagePane();
}

/* ---------- 本地素材 / 已购素材 独立子视图 ---------- */
let localSelected = new Set();
let localThumbMode = 'auto';
let localLoop = 'seq';
let currentSubView = null;

function applyMaterialToPreview(id) {
  const m = materials.find(x => x.id === id);
  const video = $('previewVideo');
  if (!video || !m) return;
  if (!m.owned && Number(m.price) > 0) {
    toast('该素材为收费素材，请先购买后再应用（可先试看）');
    return;
  }
  if (m.localReady === false) {
    toast('素材尚未下载到本地，请先下载完成后再应用');
    return;
  }
  reportMaterialTouch(m.id, 'use');
  const isVideo = isVideoMaterial(m);
  // 默认把当前应用的素材设为大屏素材队列（单选），后续可到大屏素材继续多选、排序
  screenQueue.ids = [m.id];
  saveScreenQueue();
  renderScreenMaterials();
  applyScreenQueueToStage({ silent: true, keepPreview: true });
  toast('已同步到现场预览与大屏（可到「大屏素材」继续多选排序）');
}

/* ---------- 大屏素材：本地视频 + 已购视频，多选 / 排序 / 播放模式 ---------- */
const SCREEN_QUEUE_KEY = 'yinshu.screen.materialQueue.v1';
let screenQueue = { ids: [], mode: 'seq', seconds: 10, activeIndex: 0 };
let musicBoundLastKey = '';
let musicBoundMaterialKey = '';
let musicLyricsSeq = 0;
const musicLyricsCache = new Map();
let lastLiveSnapshot = null;
let screenQueueLoaded = false;
let screenQueueBase = 0;
let screenQueueCurrentId = '';
let screenQueueTimer = null;

function isVideoMaterial(m) {
  if (!m) return false;
  const videoExt = /\.(mp4|mov|mkv|webm|m4v)(?:[?#].*)?$/i;
  return m.kind === 'video' || videoExt.test(String(m.file || '')) || videoExt.test(String(m.cloudFileUrl || '')) || /视频|video/i.test(String(m.style || ''));
}
function getAvailableVideoMaterials() {
  return (materials || []).filter(m => m && m.id && (m.source === 'upload' || m.owned || Number(m.price) <= 0) && m.localReady !== false && isVideoMaterial(m));
}
function readScreenQueueStorage() {
  try {
    const v = JSON.parse(localStorage.getItem(SCREEN_QUEUE_KEY) || 'null');
    if (v && typeof v === 'object') return v;
  } catch {}
  return null;
}
function saveScreenQueue() {
  try { localStorage.setItem(SCREEN_QUEUE_KEY, JSON.stringify(screenQueue)); } catch {}
}
function normalizeScreenQueue() {
  const avail = new Set(getAvailableVideoMaterials().map(m => m.id));
  screenQueue.ids = [...new Set((screenQueue.ids || []).filter(id => avail.has(id)))].slice(0, 20);
  screenQueue.mode = ['seq', 'random', 'single', 'music'].includes(screenQueue.mode) ? screenQueue.mode : 'seq';
  screenQueue.seconds = Math.min(60, Math.max(1, Number(screenQueue.seconds) || 10));
  screenQueue.activeIndex = screenQueue.ids.length ? Math.max(0, Math.min(screenQueue.ids.length - 1, Number(screenQueue.activeIndex) || 0)) : 0;
}
function loadScreenQueueFromStorage() {
  if (screenQueueLoaded) { normalizeScreenQueue(); return; }
  screenQueueLoaded = true;
  const saved = readScreenQueueStorage();
  if (saved) {
    screenQueue = { ids: Array.isArray(saved.ids) ? saved.ids : [], mode: saved.mode || 'seq', seconds: Number(saved.seconds) || 10, activeIndex: Number(saved.activeIndex) || 0 };
  } else {
    const raw = readStageRaw();
    const bg = raw.background || {};
    const avail = new Set(getAvailableVideoMaterials().map(m => m.id));
    screenQueue = {
      ids: Array.isArray(bg.items) ? bg.items.map(x => x.materialId).filter(id => avail.has(id)) : [],
      mode: ['seq', 'random', 'single', 'music'].includes(bg.playMode) ? bg.playMode : 'seq',
      seconds: Number(bg.seconds) > 0 ? Math.min(60, Number(bg.seconds)) : 10,
      activeIndex: Number(bg.activeIndex) || 0
    };
  }
  normalizeScreenQueue();
}
function screenQueueSlotIndex(ids, mode, slot) {
  const n = ids.length;
  if (!n) return -1;
  if (mode === 'single') return 0;
  if (mode === 'random') {
    // 与 stage.js 相同的确定性洗牌：同一轮内顺序稳定，每轮重新打乱
    const cycle = Math.floor(slot / n), pos = slot % n;
    let seed = 2166136261 ^ Math.imul(cycle + 1, 2654435761);
    for (const id of ids) { for (let i = 0; i < id.length; i++) { seed ^= id.charCodeAt(i); seed = Math.imul(seed, 16777619); } }
    const arr = ids.map((_, i) => i);
    for (let i = arr.length - 1; i > 0; i--) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const j = seed % (i + 1);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr[pos];
  }
  return slot % n;
}
function screenQueueMaterialAt(elapsedSec) {
  const ids = screenQueue.ids;
  if (!ids.length) return null;
  const slot = Math.floor(Math.max(0, elapsedSec) / Math.max(1, screenQueue.seconds));
  const idx = screenQueueSlotIndex(ids, screenQueue.mode, slot);
  const id = ids[idx];
  return materials.find(m => m.id === id) || null;
}
function setPreviewBackgroundMaterial(m) {
  if (!m) return;
  const video = $('previewVideo');
  const bg = $('livePreview') && $('livePreview').querySelector('.previewBg');
  const url = materialPlayUrl(m);
  if (!url) {
    if (video && !video.paused) { try { video.pause(); } catch {} }
    if (video) video.hidden = true;
    if (bg) { bg.style.display = ''; bg.style.backgroundImage = ''; }
    screenQueueCurrentId = '';
    return;
  }
  // 预览已嵌入大屏同源渲染或进入防卡顿时，旧预览层不再解码视频/图片
  if (previewIframeActive() || isPreviewLeanNow()) {
    if (video && !video.paused) { try { video.pause(); } catch (e) {} }
    if (video) video.hidden = true;
    if (bg) { bg.style.display = ''; bg.style.backgroundImage = ''; }
    screenQueueCurrentId = '';
    return;
  }
  if (isVideoMaterial(m)) {
    if (bg) { bg.style.display = 'none'; bg.style.backgroundImage = ''; }
    if (video) {
      if (screenQueueCurrentId !== m.id) {
        video.src = url;
        video.loop = true;
        if (typeof lagEco !== 'undefined' && lagEco) {
          // 防卡顿：不播放预览小窗视频（只留其他元素）
          video.hidden = true;
          try { video.pause(); } catch {}
        } else {
          video.hidden = false;
          video.play().catch(() => {});
        }
      }
    }
  } else {
    if (video) { video.pause(); video.hidden = true; }
    if (bg) { bg.style.display = ''; bg.style.backgroundImage = `url("${url}")`; }
  }
  screenQueueCurrentId = m.id;
}
function currentMusicBoundMaterial() {
  if (!screenQueue.ids.length) return null;
  const i = Math.max(0, Math.min(screenQueue.ids.length - 1, Number(screenQueue.activeIndex) || 0));
  return materials.find(m => m.id === screenQueue.ids[i]) || null;
}
function startScreenQueuePreview(reset) {
  if (reset || !screenQueueBase) { screenQueueBase = performance.now(); screenQueueCurrentId = ''; }
  const tickQueue = () => {
    if (document.hidden || !screenQueue.ids.length) return;
    if (screenQueue.mode === 'music') {
      const m = currentMusicBoundMaterial();
      if (m) setPreviewBackgroundMaterial(m);
      return;
    }
    const elapsed = Math.max(0, (performance.now() - screenQueueBase) / 1000);
    const m = screenQueueMaterialAt(elapsed);
    if (m) setPreviewBackgroundMaterial(m);
  };
  screenQueueTimer = screenQueueTimer || setInterval(tickQueue, 250);
  tickQueue();
}
function applyScreenQueueToStage(opts = {}) {
  normalizeScreenQueue();
  saveScreenQueue();
  const items = screenQueue.ids.map(id => {
    const m = materials.find(x => x.id === id);
    if (!m) return null;
    return { materialId: m.id, title: m.title || '大屏素材', kind: isVideoMaterial(m) ? 'video' : 'image' };
  }).filter(Boolean);
  const raw = readStageRaw();
  const prevBg = raw.background && typeof raw.background === 'object' ? raw.background : {};
  raw.background = Object.assign({}, prevBg, {
    enabled: items.length > 0,
    items,
    seconds: Math.max(1, Math.min(60, Number(screenQueue.seconds) || 10)),
    playMode: screenQueue.mode || 'seq',
    activeIndex: screenQueue.ids.length ? Math.max(0, Math.min(screenQueue.ids.length - 1, Number(screenQueue.activeIndex) || 0)) : 0,
    dim: Number(prevBg.dim) || 0,
    fit: prevBg.fit === 'contain' ? 'contain' : 'cover'
  });
  try { localStorage.setItem(STAGE_SETTINGS_KEY, JSON.stringify(raw)); } catch {}
  syncStage({ type: 'style', settings: raw });
  startScreenQueuePreview(true);
  if (!opts.silent) toast(items.length ? `已应用 ${items.length} 个上屏素材到大屏` : '已清空大屏素材');
  updateScreenQueueMeta();
}

function updateScreenQueueMeta() {
  const meta = $('mallScreenMeta');
  const qmeta = $('screenMatQueueMeta');
  const labels = { seq: '顺序循环', random: '随机播放', single: '单个循环', music: '随音乐切换' };
  const mode = labels[screenQueue.mode] || '顺序循环';
  const timing = screenQueue.mode === 'music' ? '随歌曲切换' : `每段 ${screenQueue.seconds} 秒`;
  if (meta) meta.textContent = `${getAvailableVideoMaterials().length} 个视频素材 · 已选 ${screenQueue.ids.length} 个 · ${mode} · ${timing}`;
  if (qmeta) qmeta.textContent = screenQueue.ids.length ? `${screenQueue.ids.length} 个素材 · ${mode} · ${timing}` : '未选择 · 选择后默认在大屏播放';
  const isMusic = screenQueue.mode === 'music';
  if ($('screenMatMusicHint')) $('screenMatMusicHint').hidden = !isMusic;
  if ($('screenMatMusicStatus')) {
    $('screenMatMusicStatus').hidden = !isMusic;
    if (isMusic && !musicBoundStatusText) musicBoundStatusText = '等待现场歌曲…';
    if (isMusic && !$('screenMatMusicStatus').textContent) $('screenMatMusicStatus').textContent = musicBoundStatusText;
  }
}
let musicBoundStatusText = '';
function setMusicBoundStatus(text, kind) {
  musicBoundStatusText = text || '';
  const el = $('screenMatMusicStatus');
  if (!el) return;
  el.textContent = musicBoundStatusText;
  el.className = 'screenMatMusicStatus' + (kind ? ' ' + kind : '');
  el.hidden = screenQueue.mode !== 'music';
}
function getLiveTrackFromState(s) {
  // 只有当前软件处于“已连接/运行中”时才把 Deck/标题当作现场曲目；
  // 断线宽限期或旧软件残留数据不再参与自动跟随与同步面板。
  if (!s || !s.connected) return null;
  const deck = s.deck || {};
  const remote = s.remote && s.remote.connected ? s.remote : {};
  const rdeck = (remote.deck && typeof remote.deck === 'object') ? remote.deck : {};
  let title = String(s.title || deck.title || rdeck.title || '').trim();
  let artist = String(s.artist || deck.artist || rdeck.artist || '').trim();
  let file = String(s.file || deck.file || rdeck.file || '').trim();
  let durationMs = Number(s.durationMs) || 0;
  if (!durationMs) {
    const sec = Number(deck.duration) || Number(rdeck.duration) || 0;
    if (sec > 0) durationMs = Math.round(sec * 1000);
  }
  if (!title && !artist && Array.isArray(s.decks)) {
    const d = s.decks.find(x => x && x.valid && x.title) || s.decks.find(x => x && x.title);
    if (d) { title = String(d.title || '').trim(); artist = String(d.artist || '').trim(); file = String(d.file || '').trim(); }
  }
  return (title || artist) ? { title, artist, file, durationMs, trackKey: String(s.trackKey || '') } : null;
}
function tsBeginRecognize(track) {
  try { if (window.TrackSync && TrackSync.beginRecognize) TrackSync.beginRecognize({ track }); } catch {}
}
function tsEndRecognize(track) {
  try { if (window.TrackSync && TrackSync.endRecognize) TrackSync.endRecognize({ track }); } catch {}
}
let previewScreenSig = '';
let previewScreenSyncSeq = 0;
function clearPreviewLyricsLocal() {
  previewLyricsHidden = true;
  previewTimeline = null;
  previewIsDemo = false;
  previewTitle = '';
  previewAudioId = '';
  previewProjectId = '';
  previewBaseMs = 0;
  previewBaseAt = performance.now();
  previewRate = 1;
  previewPlaying = false;
  syncStage({ type: 'timeline', preview: true, timeline: null, title: '', audioId: '', projectId: '' });
  syncStage({ type: 'state', preview: true, source: 'preview', playing: false, currentTimeMs: 0, rate: 1 });
  const dom = $('previewLyric');
  if (dom) dom.style.display = 'none';
  const canvas = $('previewLyricCanvas');
  if (canvas) { try { canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height); } catch {} }
}
function clearPreviewLyricsForMusic(opts) {
  previewScreenSig = '';
  clearPreviewLyricsLocal();
  if (!opts || opts.postClear !== false) {
    try { postTrackToScreen({ clear: true }); } catch {}
  }
}
function scopedPreviewSigFor(tr, title, audioId, projectId) {
  if (!tr) return [projectId || '', audioId || '', title || ''].join('|');
  return [tr.trackKey || '', tr.projectId || projectId || '', tr.audioId || audioId || '', tr.title || title || ''].join('|');
}
function showBoundPreviewTimeline(tl, title, audioId, projectId, liveState, screenSig) {
  previewScreenSig = screenSig || '';
  previewLyricsHidden = false;
  previewIsDemo = false;
  previewTitle = title || '';
  previewAudioId = audioId || '';
  previewProjectId = projectId || '';
  setPreviewTimeline(tl, title, audioId, projectId);
  const dom = $('previewLyric');
  if (dom) dom.style.visibility = '';
  const canvas = $('previewLyricCanvas');
  if (canvas) canvas.hidden = false;
  try { pushRemotePlayhead(lastLiveSnapshot || liveState || lastLivePayload); } catch {}
}
function showMusicBoundLyrics(tl, title, audioId, projectId, track, liveState, screenSig) {
  showBoundPreviewTimeline(tl, title, audioId, projectId, liveState, screenSig || '');
}
async function fetchTimelineForScreenTrack(tr) {
  let tl = (tr && tr._timeline && Array.isArray(tr._timeline.segments) && tr._timeline.segments.length) ? tr._timeline : null;
  if (!tl && tr && tr.audioId) {
    try {
      const r = await fetch('/api/subtitles/' + encodeURIComponent(tr.audioId), { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json();
        if (d && Array.isArray(d.segments) && d.segments.length) tl = d;
      }
    } catch {}
  }
  if (!tl && tr && tr.projectId) {
    try {
      const r = await fetch('/api/projects/' + encodeURIComponent(tr.projectId), { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json();
        const p = d && d.project;
        if (p && p.timeline && Array.isArray(p.timeline.segments) && p.timeline.segments.length) tl = p.timeline;
      }
    } catch {}
  }
  return tl;
}
/* 首页“现场预览”镜像服务端上屏曲目：无论上屏由本页、识别任务还是其他窗口触发，预览都跟随同一条时间轴。 */
async function syncPreviewFromScreenTrack(tr) {
  const active = !!(tr && tr.active !== false && (tr.audioId || tr.projectId));
  if (!active) {
    if (previewScreenSig) {
      previewScreenSig = '';
      previewScreenSyncSeq++;
      clearPreviewLyricsLocal();
    }
    return;
  }
  const title = tr.title || '';
  const audioId = tr.audioId || '';
  const projectId = tr.projectId || '';
  const sig = scopedPreviewSigFor(tr, title, audioId, projectId);
  // 预览已经是同一首歌：不重置播放进度，只补齐标记和标题
  if (previewTimeline && Array.isArray(previewTimeline.segments) && previewTimeline.segments.length &&
      previewAudioId === audioId && previewProjectId === projectId) {
    previewScreenSig = sig;
    if (title && previewTitle !== title) {
      previewTitle = title;
      syncStage({ type: 'timeline', preview: true, timeline: previewTimeline, title: previewTitle, audioId: previewAudioId, projectId: previewProjectId });
    }
    return;
  }
  const seq = ++previewScreenSyncSeq;
  const tl = await fetchTimelineForScreenTrack(tr);
  if (seq !== previewScreenSyncSeq) return;
  if (!tl || !Array.isArray(tl.segments) || !tl.segments.length) return;
  const latest = screenState && screenState.track;
  if (latest && screenTrackPreviewSig(latest) && screenTrackPreviewSig(latest) !== sig) return;
  showBoundPreviewTimeline(tl, title, audioId, projectId, lastLiveSnapshot, sig);
}
function screenTrackPreviewSig(tr) {
  if (!tr || tr.active === false) return '';
  if (!(tr.audioId || tr.projectId)) return '';
  return scopedPreviewSigFor(tr, tr.title || '', tr.audioId || '', tr.projectId || '');
}
function advanceMusicBoundMaterial(trackKey) {
  normalizeScreenQueue();
  if (!screenQueue.ids.length) return;
  if (musicBoundMaterialKey && musicBoundMaterialKey !== trackKey) {
    screenQueue.activeIndex = ((Number(screenQueue.activeIndex) || 0) + 1) % screenQueue.ids.length;
  }
  musicBoundMaterialKey = trackKey;
  applyScreenQueueToStage({ silent: true });
}
function applyPostedTrackPreview(posted, fallback, track, liveState) {
  const fb = fallback || {};
  const st = (posted && posted.screenTrack) || {};
  const tl = (posted && posted.timeline && Array.isArray(posted.timeline.segments) && posted.timeline.segments.length)
    ? posted.timeline
    : ((st._timeline && Array.isArray(st._timeline.segments) && st._timeline.segments.length) ? st._timeline : fb.timeline);
  if (!tl || !Array.isArray(tl.segments) || !tl.segments.length) return false;
  const title = st.title || fb.title || (track && track.title) || '';
  const audioId = st.audioId || (posted && posted.audioId) || fb.audioId || '';
  const projectId = st.projectId || (posted && posted.projectId) || fb.projectId || '';
  const sig = scopedPreviewSigFor(st, title, audioId, projectId);
  // 屏幕 SSE 可能先于 POST 响应到达并已把预览切到同一首歌：此时只校准播放头，不重置歌词进度
  if (previewTimeline && Array.isArray(previewTimeline.segments) && previewTimeline.segments.length &&
      previewAudioId === audioId && previewProjectId === projectId) {
    previewScreenSig = sig;
    previewLyricsHidden = false;
    previewIsDemo = false;
    if (title && previewTitle !== title) previewTitle = title;
    const dom = $('previewLyric');
    if (dom) dom.style.visibility = '';
    const canvas = $('previewLyricCanvas');
    if (canvas) canvas.hidden = false;
    try { pushRemotePlayhead(lastLiveSnapshot || liveState || lastLivePayload); } catch {}
    return true;
  }
  showBoundPreviewTimeline(tl, title, audioId, projectId, liveState, sig);
  return true;
}
function recognizeResumeApi() {
  try { return window.YinshuRecognizeResume || null; } catch { return null; }
}
function hasPaidRecognizeResume() {
  const R = recognizeResumeApi();
  return !!(R && R.peekResume && R.peekResume());
}
function clearRecognizeResumePending() {
  const R = recognizeResumeApi();
  try { if (R && R.finishResume) R.finishResume(); } catch {}
}
function cancelRecognizeResumePaid() {
  const R = recognizeResumeApi();
  try { if (R && R.cancelResume) R.cancelResume(); } catch {}
}
function rememberRecognizePending(flow, track, extra) {
  const R = recognizeResumeApi();
  if (!R || !R.savePending) return null;
  track = track || {};
  extra = extra || {};
  try {
    return R.savePending({
      flow: flow || 'live-auto',
      source: extra.source || (track.source || ''),
      trackKey: extra.trackKey || track.trackKey || '',
      songId: track.songId || '',
      file: track.file || '',
      title: track.title || '',
      artist: track.artist || '',
      durationMs: Number(track.durationMs) || 0,
      autoScreen: extra.autoScreen !== false
    });
  } catch { return null; }
}
async function syncMusicBoundLyrics(track, key, seq, liveState) {
  const display = [track.artist, track.title].filter(Boolean).join(' - ') || track.title || '现场曲目';
  setMusicBoundStatus('正在匹配歌词：' + display, '');
  try {
    const q = new URLSearchParams({ title: track.title || '', artist: track.artist || '' });
    if (track.file) q.set('file', track.file);
    if (track.durationMs) q.set('durationMs', String(Math.round(Number(track.durationMs))));
    const m = await api('/api/projects/match?' + q.toString());
    if (seq !== musicLyricsSeq) return;
    const p = m && m.project;
    if (p && p.timeline && Array.isArray(p.timeline.segments) && p.timeline.segments.length) {
      const title = p.name || track.title || '现场曲目';
      const audioId = p.audioId || p.id || '';
      const projectId = p.id || '';
      // 先等服务端确认上屏成功，再切换首页预览，避免“预览已切新歌、大屏仍是旧歌”
      const posted = await postTrackToScreen({
        trackKey: (m.binding && m.binding.trackKey) || track.trackKey || '',
        file: track.file || '',
        title,
        artist: track.artist || '',
        audioId: p.audioId || '',
        projectId: p.id || '',
        styleName: trackStyleInfoNow().styleName,
        styleKey: trackStyleInfoNow().styleKey,
        materialId: currentTrackMaterialIdNow()
      });
      if (seq !== musicLyricsSeq) return;
      if (!posted || !posted.ok) {
        previewScreenSig = '';
        clearPreviewLyricsLocal();
        setMusicBoundStatus('歌词已匹配，但同步大屏失败：' + ((posted && (posted.error || posted.code)) || '网络错误'), 'err');
        return;
      }
      applyPostedTrackPreview(posted, { timeline: p.timeline, title, audioId, projectId }, track, liveState);
      clearRecognizeResumePending();
      setMusicBoundStatus('已匹配歌词工程并同步显示：' + (p.name || display), 'ok');
      if (window.TrackSync) TrackSync.refresh({ silent: true });
      return;
    }
    const cached = musicLyricsCache.get(key);
    if (cached) {
      // 命中缓存也必须重新写屏：之前这里只更新预览、不更新大屏，是预览/大屏不同步的直接原因之一
      const posted = await postTrackToScreen({
        trackKey: cached.trackKey || track.trackKey || '',
        file: track.file || '',
        title: cached.title || track.title || display,
        artist: track.artist || '',
        audioId: cached.audioId || '',
        projectId: cached.projectId || '',
        styleName: trackStyleInfoNow().styleName,
        styleKey: trackStyleInfoNow().styleKey,
        materialId: currentTrackMaterialIdNow()
      });
      if (seq !== musicLyricsSeq) return;
      if (!posted || !posted.ok) {
        previewScreenSig = '';
        clearPreviewLyricsLocal();
        setMusicBoundStatus('歌词缓存已命中，但同步大屏失败：' + ((posted && (posted.error || posted.code)) || '网络错误'), 'err');
        return;
      }
      applyPostedTrackPreview(posted, cached, track, liveState);
      clearRecognizeResumePending();
      setMusicBoundStatus('已同步本曲歌词缓存：' + cached.title, 'ok');
      if (window.TrackSync) TrackSync.refresh({ silent: true });
      return;
    }
    // 只有用户开启「未识别自动识别」时才自动识别（按分钟扣积分），否则只提示、等用户手动点。
    if (window.TrackSync && TrackSync.wantsAutoRecognize && !TrackSync.wantsAutoRecognize() && !hasPaidRecognizeResume()) {
      setMusicBoundStatus('未找到歌词，未开启自动识别（可在歌曲同步面板勾选后自动识别）：' + display, 'warn');
      return;
    }
    setMusicBoundStatus('未找到现成歌词，正在自动识别：' + display + '…', 'warn');
    tsBeginRecognize(track);
    const body = {
      reuse: true, title: track.title || '', artist: track.artist || '', durationMs: Number(track.durationMs) || 0,
      screen: true, source: 'auto',
      styleName: trackStyleInfoNow().styleName, styleKey: trackStyleInfoNow().styleKey,
      materialId: currentTrackMaterialIdNow()
    };
    if (track.file) body.file = track.file;
    const r = await api('/api/live/recognize', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    if (seq !== musicLyricsSeq) { tsEndRecognize(track); return; }
    if (r && r.ok && r.timeline && Array.isArray(r.timeline.segments) && r.timeline.segments.length) {
      clearNoFileHintIfAny();
      clearRecogErrorIfAny();
      const title = (r.live && r.live.title) || track.title || display;
      const projectId = r.projectId || '';
      const audioId = r.audioId || '';
      const trackKey = (r.binding && r.binding.trackKey) || track.trackKey || '';
      musicLyricsCache.set(key, { timeline: r.timeline, title, audioId, projectId, trackKey });
      // 后端已按 source=auto 强制写屏；若响应里没有写屏结果，再兜底调用一次 /api/screen/track
      let posted = r.screen ? { ok: true, ...r.screen } : null;
      if (!posted) {
        posted = await postTrackToScreen({
          trackKey,
          file: track.file || '',
          title,
          artist: track.artist || '',
          audioId,
          projectId,
          styleName: trackStyleInfoNow().styleName,
          styleKey: trackStyleInfoNow().styleKey,
          materialId: currentTrackMaterialIdNow()
        });
      }
      if (seq !== musicLyricsSeq) { tsEndRecognize(track); return; }
      if (!posted || !posted.ok) {
        previewScreenSig = '';
        clearPreviewLyricsLocal();
        setMusicBoundStatus('歌词已识别，但同步大屏失败：' + ((posted && (posted.error || posted.code)) || '网络错误'), 'err');
        tsEndRecognize(track);
        return;
      }
      applyPostedTrackPreview(posted, { timeline: r.timeline, title, audioId, projectId }, track, liveState);
      clearRecognizeResumePending();
      if (window.TrackSync) TrackSync.refresh({ silent: true });
      if (r.credits && r.credits.balance != null) {
        const fmt = Number(r.credits.balance || 0).toLocaleString();
        if ($('homeCredits')) $('homeCredits').textContent = fmt;
        if ($('homeCredits2')) $('homeCredits2').textContent = fmt;
        if ($('accountCredits')) $('accountCredits').textContent = fmt;
      }
      if (r.cached) {
        setMusicBoundStatus('歌词已自动识别并同步上屏（命中缓存，不扣积分）', 'ok');
      } else {
        const cost = r.credits && r.credits.cost ? Number(r.credits.cost) : 0;
        setMusicBoundStatus('歌词已自动识别并同步上屏' + (cost ? `，扣除 ${cost} 积分` : ''), 'ok');
      }
      loadAccount();
      tsEndRecognize(track);
      return;
    }
    if (r && r.code === 'insufficient-credits') {
      clearPreviewLyricsForMusic();
      rememberRecognizePending('live-music', track, { source: 'auto', trackKey: r.trackKey || track.trackKey || '', autoScreen: true });
      setMusicBoundStatus('积分不足，无法自动识别歌词：已隐藏歌词，素材继续播放', 'warn');
      noteRecogError({ key: r.trackKey || (track && track.trackKey) || '', code: r.code, message: r.error || '积分不足', title: track.title || '', artist: track.artist || '' });
      tsEndRecognize(track);
      return;
    }
    if (r && r.code === 'track-not-ready') {
      clearPreviewLyricsForMusic();
      setMusicBoundStatus((r.error || '当前还没有读取到有效曲目，请先在 rekordbox 加载并播放歌曲') + '（本次未提交识别、未扣积分）', 'warn');
      noteRecogError({ key: r.trackKey || (track && track.trackKey) || '', code: r.code, message: r.error || '当前还没有读取到有效曲目', title: track.title || '', artist: track.artist || '' });
      tsEndRecognize(track);
      return;
    }
    if (r && (r.code === 'no-deck-file' || r.code === 'no-file')) {
      clearPreviewLyricsForMusic();
      cancelRecognizeResumePaid();
      setMusicBoundStatus('没找到这首歌的音频文件 · 点曲目后面的黄色提示看解决方法（把音频加入歌曲库后可识别）', 'warn');
      noteNoFileHint({ key: r.trackKey || '', title: r.title || track.title || '', artist: r.artist || track.artist || '', message: r.error || '' });
      noteRecogError({ key: r.trackKey || '', code: r.code, message: r.error || '', title: r.title || track.title || '', artist: r.artist || track.artist || '' });
      tsEndRecognize(track);
      return;
    }
    clearPreviewLyricsForMusic();
    cancelRecognizeResumePaid();
    setMusicBoundStatus('未能识别歌词（' + ((r && r.error) || '未知原因') + '），已隐藏歌词；素材继续播放', 'err');
    noteRecogError({ key: (r && r.trackKey) || '', code: (r && r.code) || '', message: (r && r.error) || '未知原因', title: track.title || '', artist: track.artist || '' });
    tsEndRecognize(track);
  } catch (e) {
    tsEndRecognize(track);
    if (seq !== musicLyricsSeq) return;
    clearPreviewLyricsForMusic();
    if (e && e.code === 'insufficient-credits') rememberRecognizePending('live-music', track, { source: 'auto', autoScreen: true });
    else cancelRecognizeResumePaid();
    setMusicBoundStatus('歌词匹配/识别失败：' + (e.message || '网络错误') + '，已隐藏歌词；素材继续播放', 'err');
    noteRecogError({ key: track.trackKey || '', code: (e && e.code) || '', message: (e && e.message) || '网络错误', title: track.title || '', artist: track.artist || '' });
  }
}
function handleMusicBoundTrack(s) {
  if (screenQueue.mode !== 'music') return;
  const track = getLiveTrackFromState(s);
  if (!track) {
    musicBoundLastKey = '';
    if (previewScreenSig) { previewScreenSig = ''; previewScreenSyncSeq++; clearPreviewLyricsLocal(); }
    setMusicBoundStatus('等待现场歌曲…', '');
    return;
  }
  const key = track.file ? ('f:' + String(track.file).toLowerCase()) : normTrack((track.artist || '') + ' ' + (track.title || ''));
  if (!key || key === musicBoundLastKey) return;
  musicBoundLastKey = key;
  // 切歌时旧歌词立即从预览隐藏，等待新歌确认上屏后再显示，避免短暂显示上一首
  if (previewScreenSig) { previewScreenSig = ''; previewScreenSyncSeq++; clearPreviewLyricsLocal(); }
  advanceMusicBoundMaterial(key);
  const seq = ++musicLyricsSeq;
  syncMusicBoundLyrics(track, key, seq, s);
}
function handleMusicBoundFromLastTrack() {
  if (screenQueue.mode !== 'music') return;
  if (lastLiveSnapshot) handleMusicBoundTrack(lastLiveSnapshot);
  else refreshLive();
}

async function postTrackToScreen(payload) {
  try {
    return await api('/api/screen/track', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {})
    });
  } catch (e) {
    return { ok: false, code: (e && e.code) || '', error: (e && e.message) || '同步大屏失败' };
  }
}

let trackAutoLastKey = '';
let trackAutoSeq = 0;

// 双盘预准备（Serato / rekordbox 通用）：切盘前拿到每个 Deck 的歌词准备状态，
// 预取已就绪工程的歌词；非当前盘缺歌词且开启自动识别时加入后台预识别队列。
const deckPrepState = { sig: '', at: 0, seq: 0, source: '', decks: [], byDeck: new Map(), inflight: new Map() };
const prepQueueSent = new Map();
function livePrepDeckSlots(s, source) {
  if (!s || !s.connected) return null;
  let raw = null;
  if (source === 'serato') {
    const rem = s.remote;
    if (!(rem && rem.connected && Array.isArray(rem.decks))) return null;
    raw = rem.decks;
  } else if (source === 'rekordbox') {
    if (!Array.isArray(s.decks)) return null;
    raw = s.decks;
  } else return null;
  const slots = [];
  for (let i = 0; i < 4; i++) {
    const d = source === 'serato' ? (raw[i] || null) : (raw.find(x => x && Number(x.deckIndex) === i) || null);
    slots.push(d || null);
  }
  return slots;
}
function liveSelectedDeck(s, source) {
  if (!s) return null;
  if (source === 'serato') return s.remote && Number.isInteger(Number(s.remote.deckIndex)) ? Number(s.remote.deckIndex) : null;
  if (s.deck && Number.isInteger(s.deck.deckIndex)) return s.deck.deckIndex;
  return Number.isInteger(s.deckIndex) ? s.deckIndex : null;
}
function liveDeckPrepSig(s, source) {
  const slots = livePrepDeckSlots(s, source);
  if (!slots) return '';
  const sel = liveSelectedDeck(s, source);
  const parts = slots.map(d => {
    if (!d) return '';
    const valid = source === 'serato' ? !!d.valid : !!(d.title || d.artist);
    if (!valid) return '';
    const dur = d.durationMs || (d.duration ? Math.round(Number(d.duration) * 1000) : 0);
    return [d.file || '', d.title || '', d.artist || '', dur || ''].join('\u0001');
  });
  return source + '|' + (sel == null ? '' : sel) + '|' + parts.join('\u0002');
}
function ensureDeckPreparations(s) {
  const source = liveSource === 'rekordbox' ? 'rekordbox' : 'serato';
  const sig = liveDeckPrepSig(s, source);
  if (!sig) {
    if (deckPrepState.sig) { deckPrepState.sig = ''; deckPrepState.at = 0; deckPrepState.seq++; deckPrepState.byDeck.clear(); }
    return;
  }
  if (sig === deckPrepState.sig && Date.now() - deckPrepState.at < 8000) return;
  deckPrepState.sig = sig;
  deckPrepState.source = source;
  deckPrepState.at = Date.now();
  const seq = ++deckPrepState.seq;
  api('/api/decks/prepare?source=' + encodeURIComponent(source)).then(r => {
    if (seq !== deckPrepState.seq || !r || !r.ok) return;
    deckPrepState.decks = Array.isArray(r.decks) ? r.decks : [];
    for (const d of deckPrepState.decks) {
      const prep = (d && d.preparation) || {};
      if (prep.status !== 'ready' || !prep.projectId) continue;
      preloadDeckTimeline(d, prep, seq, source);
    }
    queueMissingDeckPreparations(r, source);
  }).catch(() => {});
}
function queueMissingDeckPreparations(r, source) {
  if (!(window.TrackSync && TrackSync.wantsAutoRecognize && TrackSync.wantsAutoRecognize())) return;
  if (window.TrackSync && TrackSync.getState && TrackSync.getState().manual) return;
  const missing = (r.decks || []).filter(d => d && d.valid && !d.selected
    && d.preparation && d.preparation.status === 'missing'
    && (d.file || d.title));
  if (!missing.length) return;
  const now = Date.now();
  if (prepQueueSent.size > 80) {
    for (const [k, t] of prepQueueSent) if (now - t > 10 * 60 * 1000) prepQueueSent.delete(k);
  }
  const todo = [];
  for (const d of missing) {
    const key = [source, d.file || '', d.title || '', d.artist || ''].join('|');
    if (now - (prepQueueSent.get(key) || 0) < 5 * 60 * 1000) continue;
    prepQueueSent.set(key, now);
    todo.push({ index: d.index, file: d.file || '', title: d.title || '', artist: d.artist || '', durationMs: Number(d.durationMs) || 0 });
  }
  if (!todo.length) return;
  api('/api/decks/prepare/queue', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ source, decks: todo })
  }).then(res => {
    if (!res || !res.ok) return;
    // 让下一轮现场刷新尽快拿到 queued/recognizing 状态，避免重复入队。
    if ((res.results || []).some(x => x && (x.status === 'queued' || x.status === 'recognizing'))) {
      deckPrepState.at = 0;
    }
  }).catch(() => {});
}
function preloadDeckTimeline(d, prep, seq, source) {
  const pid = prep.projectId;
  let job = deckPrepState.inflight.get(pid);
  if (!job) {
    job = api('/api/projects/' + encodeURIComponent(pid))
      .then(r => (r && r.project) ? r.project : null)
      .catch(() => null)
      .finally(() => { deckPrepState.inflight.delete(pid); });
    deckPrepState.inflight.set(pid, job);
  }
  job.then(proj => {
    if (seq !== deckPrepState.seq || !proj || !proj.timeline || !Array.isArray(proj.timeline.segments) || !proj.timeline.segments.length) return;
    const file = String(d.file || '').trim().toLowerCase();
    const title = String(d.title || '').trim();
    const artist = String(d.artist || '').trim();
    deckPrepState.byDeck.set((source || deckPrepState.source) + ':' + (Number(d.index) || 0), {
      trackKey: prep.trackKey || '',
      file,
      title,
      artist,
      normKey: normTrack((artist || '') + ' ' + (title || '')),
      projectId: proj.id || pid,
      audioId: proj.audioId || prep.audioId || '',
      name: proj.name || prep.name || title,
      project: proj
    });
  });
}
function findPreloadedDeckProject(track) {
  if (!track) return null;
  const file = String(track.file || '').trim().toLowerCase();
  const tk = String(track.trackKey || '');
  const nt = normTrack((track.artist || '') + ' ' + (track.title || ''));
  for (const e of deckPrepState.byDeck.values()) {
    if (file && e.file && file === e.file) return e;
    if (tk && e.trackKey && tk === e.trackKey) return e;
    if (nt && e.normKey && nt === e.normKey) return e;
  }
  return null;
}
function liveTrackKeyFor(track) {
  if (!track) return '';
  return track.file ? ('f:' + String(track.file).toLowerCase()) : normTrack((track.artist || '') + ' ' + (track.title || ''));
}

async function handleTrackAutoFollow(s) {
  if (window.TrackSync && TrackSync.getState && TrackSync.getState().manual) return;
  const track = getLiveTrackFromState(s);
  if (!track) return;
  const key = liveTrackKeyFor(track);
  if (!key || key === trackAutoLastKey) return;
  trackAutoLastKey = key;
  if (previewScreenSig) { previewScreenSig = ''; previewScreenSyncSeq++; clearPreviewLyricsLocal(); }
  const seq = ++trackAutoSeq;
  const display = [track.artist, track.title].filter(Boolean).join(' - ') || track.title || '现场曲目';
  if (window.TrackSync && TrackSync.setStatus) TrackSync.setStatus('正在跟随现场：' + display, '');
  const style = window.YinshuTrackBridge && window.YinshuTrackBridge.styleInfo ? window.YinshuTrackBridge.styleInfo() : {};
  const materialId = window.YinshuTrackBridge && window.YinshuTrackBridge.materialId ? window.YinshuTrackBridge.materialId() : '';
  try {
    const pre = findPreloadedDeckProject(track);
    let r;
    if (pre) {
      r = {
        ok: true,
        project: { id: pre.projectId, name: pre.name, audioId: pre.audioId, timeline: pre.project.timeline },
        binding: { trackKey: pre.trackKey || track.trackKey || '' },
        preloaded: true
      };
    } else {
      const q = new URLSearchParams({ title: track.title || '', artist: track.artist || '' });
      if (track.file) q.set('file', track.file);
      if (track.durationMs) q.set('durationMs', String(Math.round(Number(track.durationMs))));
      r = await api('/api/projects/match?' + q.toString());
    }
    if (seq !== trackAutoSeq) return;
    if (window.TrackSync && TrackSync.getState && TrackSync.getState().manual) return;
    if (r && r.project && r.project.timeline && Array.isArray(r.project.timeline.segments) && r.project.timeline.segments.length) {
      const p = r.project;
      const title = p.name || track.title || display;
      const audioId = p.audioId || '';
      const projectId = p.id || '';
      const posted = await postTrackToScreen({
        trackKey: (r.binding && r.binding.trackKey) || track.trackKey || '',
        file: track.file || '',
        title,
        artist: track.artist || '',
        audioId,
        projectId,
        styleName: style.styleName || '',
        styleKey: style.styleKey || '',
        materialId
      });
      if (seq !== trackAutoSeq) return;
      if (!posted || !posted.ok) {
        previewScreenSig = '';
        clearPreviewLyricsLocal();
        if (window.TrackSync && TrackSync.setStatus) TrackSync.setStatus('歌词已匹配，但同步大屏失败：' + ((posted && (posted.error || posted.code)) || '网络错误'), 'err');
        return;
      }
      applyPostedTrackPreview(posted, { timeline: p.timeline, title, audioId, projectId }, track, s);
      clearRecognizeResumePending();
      if (window.TrackSync && TrackSync.setStatus) TrackSync.setStatus('已跟随大屏：' + (p.name || display), 'ok');
      if (window.TrackSync && TrackSync.refresh) TrackSync.refresh({ silent: true });
      return;
    }
    if (window.TrackSync && TrackSync.wantsAutoRecognize && TrackSync.wantsAutoRecognize()) {
      clearPreviewLyricsForMusic();
      if (window.TrackSync && TrackSync.setStatus) TrackSync.setStatus('未找到歌词，自动识别中：' + display + '…', 'warn');
      tsBeginRecognize(track);
      let rr = null;
      try {
        rr = await api('/api/track/recognize', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            file: track.file || '', title: track.title || '', artist: track.artist || '',
            durationMs: Number(track.durationMs) || 0,
            screen: true, source: 'auto',
            styleName: style.styleName || '', styleKey: style.styleKey || '', materialId
          })
        });
      } catch (err) {
        tsEndRecognize(track);
        if (seq !== trackAutoSeq) return;
        if (err && err.code === 'insufficient-credits') rememberRecognizePending('live-auto', track, { source: 'auto', autoScreen: true });
        else cancelRecognizeResumePaid();
        const msg = err && err.code === 'insufficient-credits'
          ? '积分不足，无法自动识别；已清空歌词'
          : '自动识别失败：' + ((err && err.message) || '网络错误');
        if (window.TrackSync && TrackSync.setStatus) TrackSync.setStatus(msg, err && err.code === 'insufficient-credits' ? 'warn' : 'err');
        clearPreviewLyricsForMusic();
        noteRecogError({ key: (err && err.data && err.data.trackKey) || track.trackKey || '', code: (err && err.code) || '', message: (err && err.message) || '网络错误', title: track.title || '', artist: track.artist || '' });
        return;
      }
      if (seq !== trackAutoSeq) { tsEndRecognize(track); return; }
      if (window.TrackSync && TrackSync.getState && TrackSync.getState().manual) { tsEndRecognize(track); return; }
      if (rr && rr.ok && rr.timeline && Array.isArray(rr.timeline.segments) && rr.timeline.segments.length) {
        clearNoFileHintIfAny();
        clearRecogErrorIfAny();
        clearRecognizeResumePending();
        const rTitle = rr.title || track.title || display;
        const rAudioId = rr.audioId || '';
        const rProjectId = rr.projectId || '';
        // 自动识别完成后强制写屏：后端 source=auto 已写屏；如响应未携带写屏结果则前端兜底写一次
        let screenInfo = rr.screen || null;
        let screenWarning = '';
        if (!screenInfo) {
          const posted = await postTrackToScreen({
            trackKey: rr.trackKey || (rr.binding && rr.binding.trackKey) || track.trackKey || '',
            file: track.file || '',
            title: rTitle,
            artist: track.artist || '',
            audioId: rAudioId,
            projectId: rProjectId,
            styleName: style.styleName || '',
            styleKey: style.styleKey || '',
            materialId
          });
          if (posted && posted.ok) screenInfo = posted;
          else screenWarning = (posted && (posted.error || posted.code)) || '网络错误';
        }
        if (seq !== trackAutoSeq) return;
        const screenTrack = rr.screenTrack || (screenInfo && screenInfo.screenTrack)
          || (screenInfo && screenInfo.screen && screenInfo.screen.track) || null;
        const rSig = scopedPreviewSigFor(screenTrack, rTitle, rAudioId, rProjectId);
        showBoundPreviewTimeline(rr.timeline, rTitle, rAudioId, rProjectId, s, rSig);
        deckPrepState.at = 0;
        if (lastLiveSnapshot) ensureDeckPreparations(lastLiveSnapshot);
        const bal = rr.account && rr.account.credits != null ? rr.account.credits : (rr.credits && rr.credits.balance);
        if (bal != null) {
          const fmt = Number(bal || 0).toLocaleString();
          if ($('homeCredits')) $('homeCredits').textContent = fmt;
          if ($('homeCredits2')) $('homeCredits2').textContent = fmt;
          if ($('accountCredits')) $('accountCredits').textContent = fmt;
        }
        if (typeof loadAccount === 'function') { try { loadAccount(); } catch {} }
        if (window.TrackSync && TrackSync.setStatus) {
          const cost = Number((rr.cost != null ? rr.cost : (rr.credits && rr.credits.cost)) || 0);
          if (screenWarning) {
            TrackSync.setStatus('歌词已自动识别，但同步大屏失败：' + screenWarning, 'err');
          } else {
            TrackSync.setStatus(rr.cached || rr.existing
              ? '歌词已识别并同步上屏（缓存未扣费）'
              : `歌词已自动识别并同步上屏${cost ? `，扣除 ${cost} 积分` : ''}`, 'ok');
          }
          TrackSync.refresh({ silent: true });
        }
      } else if (rr && (rr.code === 'no-file' || rr.code === 'no-deck-file')) {
        // 自动识别：读盘曲目没有文件路径、本地找不到音频 → 在曲目后面给出可点击的提示
        cancelRecognizeResumePaid();
        if (window.TrackSync && TrackSync.setStatus) TrackSync.setStatus('没找到这首歌的音频文件 · 点曲目后面的黄色提示看解决方法（把音频加入歌曲库后可识别）', 'warn');
        clearPreviewLyricsForMusic();
        noteNoFileHint({ key: rr.trackKey || '', title: rr.title || track.title || '', artist: rr.artist || track.artist || '', message: rr.error || '' });
        noteRecogError({ key: rr.trackKey || '', code: rr.code, message: rr.error || '', title: rr.title || track.title || '', artist: rr.artist || track.artist || '' });
      } else {
        if (rr && rr.code === 'insufficient-credits') rememberRecognizePending('live-auto', track, { source: 'auto', trackKey: rr.trackKey || track.trackKey || '', autoScreen: true });
        else cancelRecognizeResumePaid();
        const msg = rr && rr.code === 'insufficient-credits'
          ? '积分不足，无法自动识别；已清空歌词'
          : '自动识别失败：' + ((rr && rr.error) || '未知原因');
        if (window.TrackSync && TrackSync.setStatus) TrackSync.setStatus(msg, rr && rr.code === 'insufficient-credits' ? 'warn' : 'err');
        clearPreviewLyricsForMusic();
        noteRecogError({ key: (rr && rr.trackKey) || track.trackKey || '', code: (rr && rr.code) || '', message: (rr && rr.error) || '未知原因', title: track.title || '', artist: track.artist || '' });
      }
      tsEndRecognize(track);
      return;
    }
    clearPreviewLyricsForMusic();
    if (window.TrackSync && TrackSync.setStatus) {
      TrackSync.setStatus('未找到「' + (track.title || display) + '」歌词：点击「识别当前歌曲」，或开启「未识别自动识别」', '');
    }
  } catch (e) {
    tsEndRecognize(track);
    if (seq !== trackAutoSeq) return;
    if (e && e.code === 'insufficient-credits') rememberRecognizePending('live-auto', track, { source: 'auto', autoScreen: true });
    else cancelRecognizeResumePaid();
    if (window.TrackSync && TrackSync.setStatus) TrackSync.setStatus('自动跟随失败：' + (e.message || '网络错误'), 'err');
  }
}

function renderScreenMaterials() {
  const grid = $('screenMatPickGrid');
  if (!grid) return;
  loadScreenQueueFromStorage();
  normalizeScreenQueue();
  const list = getAvailableVideoMaterials();
  if ($('mallScreenCount')) $('mallScreenCount').textContent = list.length;
  if ($('screenMatMode')) $('screenMatMode').value = screenQueue.mode;
  if ($('screenMatSeconds')) $('screenMatSeconds').value = String(screenQueue.seconds);
  updateScreenQueueMeta();

  // 已选队列
  const queueBox = $('screenMatQueue');
  if (queueBox) {
    const byId = new Map(list.map(m => [m.id, m]));
    const selected = screenQueue.ids.map(id => byId.get(id)).filter(Boolean);
    queueBox.innerHTML = selected.length ? selected.map((m, i) => `<div class="screenQueueItem" draggable="true" data-queue-id="${esc(m.id)}">
      <span class="qOrder">${i + 1}</span>
      <span class="qName" title="${esc(m.title)}">${esc(m.title)}</span>
      <span class="qTag">${m.source === 'upload' ? '本地上传' : '已购'}</span>
      <button type="button" data-queue-move="-1" title="上移" ${i === 0 ? 'disabled' : ''}>↑</button>
      <button type="button" data-queue-move="1" title="下移" ${i === selected.length - 1 ? 'disabled' : ''}>↓</button>
      <button type="button" data-queue-del="${esc(m.id)}" title="移出上屏">×</button>
    </div>`).join('') : '<div class="screenQueueEmpty">还没有选择上屏素材；点击右上角「选择上屏素材」在弹窗中勾选，选中后只在此列表显示并按当前播放模式在大屏播放。</div>';
  }

  // 弹窗内的全部可用视频（不再在下方平铺拥挤列表）
  const kw = String(($('screenMatModalSearch') && $('screenMatModalSearch').value) || '').trim().toLowerCase();
  const filtered = kw ? list.filter(m => String(m.title || '').toLowerCase().includes(kw)) : list;
  if ($('screenMatModalMeta')) $('screenMatModalMeta').textContent = `共 ${list.length} 个可用视频素材 · 已选 ${screenQueue.ids.length} 个`;
  if (!list.length) {
    grid.innerHTML = '<div class="mallCount">还没有可用的视频素材，请先到「素材商城」领取/购买，或到「上传素材」上传视频。</div>';
    if ($('mallScreenEmpty')) $('mallScreenEmpty').hidden = false;
    return;
  }
  if ($('mallScreenEmpty')) $('mallScreenEmpty').hidden = true;
  const orderMap = new Map(screenQueue.ids.map((id, i) => [id, i + 1]));
  grid.innerHTML = filtered.length ? filtered.map(m => {
    const n = orderMap.get(m.id);
    const selected = !!n;
    const tag = m.source === 'upload' ? '本地上传' : (Number(m.price) > 0 ? '已购买' : '已拥有');
    const thumb = m.thumbUrl || ('/api/materials/' + encodeURIComponent(m.id) + '/thumb');
    return `<button type="button" class="screenMatPickCard ${selected ? 'selected' : ''}" data-screen-card="${esc(m.id)}" aria-pressed="${selected}">
      <span class="screenMatPickThumb">
        <video src="${esc(materialPlayUrl(m))}" muted loop preload="metadata" poster="${esc(thumb)}"></video>
        <span>${Number(m.seconds) || 0} 秒</span>
      </span>
      <b title="${esc(m.title)}">${esc(m.title)}</b>
      <small>${tag}</small>
      <span class="pickState">${selected ? '☑ 已选 #' + n : '☐ 点击选择上屏'}</span>
    </button>`;
  }).join('') : '<div class="mallCount">没有匹配的素材，换个关键词试试。</div>';
}

function toggleScreenMaterial(id) {
  loadScreenQueueFromStorage();
  const avail = new Set(getAvailableVideoMaterials().map(m => m.id));
  if (!avail.has(id)) return;
  const i = screenQueue.ids.indexOf(id);
  if (i >= 0) screenQueue.ids.splice(i, 1);
  else {
    if (screenQueue.ids.length >= 20) return toast('最多选择 20 个上屏素材');
    screenQueue.ids.push(id);
  }
  applyScreenQueueToStage({ silent: true });
  renderScreenMaterials();
}
function moveScreenQueue(id, delta) {
  const i = screenQueue.ids.indexOf(id), j = i + delta;
  if (i < 0 || j < 0 || j >= screenQueue.ids.length) return;
  [screenQueue.ids[i], screenQueue.ids[j]] = [screenQueue.ids[j], screenQueue.ids[i]];
  applyScreenQueueToStage({ silent: true });
  renderScreenMaterials();
}

function renderLocal() {
  const local = materials.filter(m => m.source === 'upload');
  localSelected = new Set([...localSelected].filter(id => local.some(m => m.id === id)));
  const loopLabel = { seq: '顺序循环', random: '随机播放', single: '单个循环' }[localLoop] || '顺序循环';
  const metaText = `${local.length} 个素材 · 已选 ${localSelected.size} 个 · ${loopLabel}`;
  if ($('localMeta')) $('localMeta').textContent = metaText;
  ['localGrid'].forEach(id => {
    const grid = $(id);
    if (!grid) return;
    grid.dataset.thumb = localThumbMode;
    if (!local.length) {
      grid.innerHTML = '<div class="mallCount">还没有本地素材，拖入文件或点击上方「上传」添加。</div>';
      return;
    }
    grid.innerHTML = local.map(m => {
      const selected = localSelected.has(m.id);
      const isVideo = /\.(mp4|mov|mkv|webm|m4v)$/i.test(m.file || '') || /视频|upload/i.test(m.style || '');
      return `<article class="localCard ${selected ? 'selected' : ''}" data-local-id="${m.id}">
      <button type="button" class="localSelect" data-local-sel="${m.id}" aria-pressed="${selected}">${selected ? '已选' : '选择'}</button>
      <div class="localThumb" data-local-apply="${m.id}">
        ${isVideo
          ? `<video src="${esc(materialPlayUrl(m))}" muted loop preload="metadata"></video>`
          : `<img src="${esc(m.thumbUrl)}" alt="" />`}
        <span class="localType">${isVideo ? '视频' : '图片'}</span>
      </div>
      <b title="${esc(m.title)}">${esc(m.title)}</b>
      <span>${m.seconds || 0} 秒 · 本地素材</span>
    </article>`;
    }).join('');
  });
}

function renderOwned() {
  const grid = $('ownedGrid');
  if (!grid) return;
  const q = (($('ownedSearch') && $('ownedSearch').value) || '').trim().toLowerCase();
  let list = materials.filter(m => m.owned || Number(m.price) <= 0);
  if (q) list = list.filter(m => (m.title || '').toLowerCase().includes(q));
  if ($('ownedMeta')) $('ownedMeta').textContent = `${list.length} 个已购素材`;
  if (!list.length) {
    grid.innerHTML = '<div class="mallCount">还没有已购或已领取素材，去素材商城领取。</div>';
    return;
  }
  grid.innerHTML = list.map(m => {
    const busy = ['queued', 'downloading'].includes(m.downloadStatus);
    const failed = m.downloadStatus === 'error';
    let actions = '';
    if (!m.localReady) {
      actions = busy
        ? `<button type="button" class="claim done" disabled>下载中 ${Number(m.downloadProgress) || 0}%</button>
           <button type="button" data-apply="${esc(m.id)}" disabled title="下载完成后才能应用">应用</button>`
        : `<button type="button" data-download="${esc(m.id)}">${failed ? '重试下载' : '下载到本地'}</button>
           <button type="button" data-apply="${esc(m.id)}" disabled title="下载完成后才能应用">应用</button>`;
    } else {
      actions = `<a class="claim done" href="${esc(m.downloadUrl)}">导出文件</a>
        <button type="button" data-apply="${esc(m.id)}">应用</button>`;
      if (m.has4k || m.proxyReady) {
        const pxBusy = ['queued', 'generating'].includes(m.proxyStatus);
        if (pxBusy) actions += `<button type="button" disabled>1080p ${Number(m.proxyProgress) || 0}%</button>`;
        else if (m.proxyReady) actions += `<button type="button" data-quality="${esc(m.id)}">${materialQualityFor(m.id) === '1080' ? '用 4K 原画' : '用 1080p 流畅'}</button>`;
        else actions += `<button type="button" data-proxy="${esc(m.id)}">生成 1080p</button>`;
      }
    }
    const stateTip = materialActionState(m);
    return `<article class="ownedCard">
    <div class="ownedThumb"><img src="${esc(m.thumbUrl || '/assets/live-bg.jpg')}" alt="" /></div>
    <div class="ownedMain">
      <b title="${esc(m.title)}">${esc(m.title)}</b>
      <span>${esc(m.badge || '素材')} · ${m.seconds} 秒 · ${esc(m.style || '')}${m.has4k ? ' · 4K' : ''}</span>
      ${stateTip ? `<small class="ownedState ${m.downloadStatus === 'error' ? 'err' : ''}">${esc(stateTip)}</small>` : ''}
    </div>
    <div class="ownedActions">
      ${actions}
    </div>
  </article>`;
  }).join('');
}

/* ---------- actionBar：礼物 / 点歌 / 跑马灯 置反开关 ---------- */
let actionPricing = { enabled: { gift: true, song: true } };

function paintActionToggle(btn, on) {
  if (!btn) return;
  btn.classList.toggle('on', !!on);
  btn.classList.toggle('off', !on);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  const label = btn.dataset.toggleAction === 'gift' ? '开启礼物'
    : btn.dataset.toggleAction === 'song' ? '开启点歌'
    : '顶部跑马灯';
  btn.textContent = label + ' · ' + (on ? '已开' : '已关');
}

function refreshActionToggles() {
  const g = !actionPricing.enabled || actionPricing.enabled.gift !== false;
  const sg = !actionPricing.enabled || actionPricing.enabled.song !== false;
  paintActionToggle($('btnToggleGift'), g);
  paintActionToggle($('btnToggleSong'), sg);
  paintActionToggle($('btnToggleTicker'), !(styleState && styleState.l3Enable === false));
  try { paintHomeStageSwitches(); } catch {}
}

async function loadActionPricing() {
  try {
    const r = await api('/api/interaction/pricing');
    if (r && r.ok && r.pricing) actionPricing = r.pricing;
  } catch {}
  refreshActionToggles();
}

/** 写入礼物/点歌开关（只传 enabled，其余定价字段由后端保留） */
async function saveActionEnabled(patch) {
  const next = {
    gift: patch.gift != null ? !!patch.gift : (actionPricing.enabled ? actionPricing.enabled.gift !== false : true),
    song: patch.song != null ? !!patch.song : (actionPricing.enabled ? actionPricing.enabled.song !== false : true)
  };
  const r = await api('/api/interaction/pricing', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pricing: { enabled: next } })
  });
  if (!r || !r.ok) throw new Error((r && r.error) || '保存失败');
  actionPricing = r.pricing || { enabled: next };
  refreshActionToggles();
  // 通知互动面板同步勾选状态
  try { window.dispatchEvent(new CustomEvent('yinshu:pricing-changed', { detail: actionPricing })); } catch {}
  return actionPricing;
}

let actionToggleBusy = false;

/** 置反：开启礼物 */
async function toggleGiftOn() {
  if (actionToggleBusy) return;
  actionToggleBusy = true;
  try {
    const cur = actionPricing.enabled ? actionPricing.enabled.gift !== false : true;
    const p = await saveActionEnabled({ gift: !cur });
    toast(!cur ? '礼物已开启：观众可在小程序送礼' : '礼物已关闭：观众端不再显示礼物');
    return p;
  } catch (e) { toast('切换礼物失败：' + (e.message || '网络异常')); }
  finally { actionToggleBusy = false; paintHomeStageSwitches(); }
}

/** 置反：开启点歌 */
async function toggleSongOn() {
  if (actionToggleBusy) return;
  actionToggleBusy = true;
  try {
    const cur = actionPricing.enabled ? actionPricing.enabled.song !== false : true;
    const p = await saveActionEnabled({ song: !cur });
    toast(!cur ? '点歌已开启：观众可在小程序点歌' : '点歌已关闭：观众端不能再点歌');
    return p;
  } catch (e) { toast('切换点歌失败：' + (e.message || '网络异常')); }
  finally { actionToggleBusy = false; paintHomeStageSwitches(); }
}

/** 置反：顶部跑马灯 */
function toggleTickerOn() {
  const cur = !(styleState && styleState.l3Enable === false);
  styleState.l3Enable = !cur;
  saveStyleState();
  syncStageSettings();
  refreshActionToggles();
  if (typeof renderTickerPreview === 'function') { try { renderTickerPreview($('previewTicker')); } catch {} }
  toast(!cur ? '顶部跑马灯已开启' : '顶部跑马灯已关闭');
}

document.addEventListener('click', ev => {
  const btn = ev.target && ev.target.closest ? ev.target.closest('[data-toggle-action]') : null;
  if (!btn) return;
  const kind = btn.getAttribute('data-toggle-action');
  if (kind === 'gift') toggleGiftOn();
  else if (kind === 'song') toggleSongOn();
  else if (kind === 'ticker') toggleTickerOn();
});

/* ---------- 首页“大屏开关”快捷栏：与大屏控制面板双向同步 ---------- */
const HOME_STAGE_SWITCH_LABELS = { warm: '暖场', bless: '祝福', album: '相册', gift: '礼物', song: '点歌', ticker: '跑马灯', dj: 'DJ 形象' };
let homeStageBusy = false;
let homeDjProfileCache = null;

function setHomeStageSwitch(kind, on) {
  const btn = document.querySelector('[data-home-stage-switch="' + kind + '"]');
  if (!btn) return;
  const label = HOME_STAGE_SWITCH_LABELS[kind] || kind;
  btn.textContent = label + ' · ' + (on ? '开' : '关');
  btn.classList.toggle('on', !!on);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
}

function paintHomeStageSwitches() {
  const w = screenState && screenState.welcome;
  const b = screenState && screenState.blessing;
  const en = (actionPricing && actionPricing.enabled) || { gift: true, song: true };
  setHomeStageSwitch('warm', !!(w && w.show));
  setHomeStageSwitch('bless', !!(b && b.show && b.mode !== 'album'));
  setHomeStageSwitch('album', !!(b && b.show && b.mode === 'album'));
  setHomeStageSwitch('gift', en.gift !== false);
  setHomeStageSwitch('song', en.song !== false);
  let tickerOn = true;
  try { tickerOn = !(styleState && styleState.l3Enable === false); } catch {}
  setHomeStageSwitch('ticker', tickerOn);
  setHomeStageSwitch('dj', !!(screenState && screenState.djShow));
}
window.paintHomeStageSwitches = paintHomeStageSwitches;

async function refreshHomeStageState() {
  try {
    const r = await api('/api/screen');
    if (r && r.ok && r.screen) applyScreenState(r.screen);
  } catch {}
  return screenState || {};
}

function homeWelcomeSettingsForToggle() {
  const cur = screenState && screenState.welcome;
  if (cur && cur.settings && (cur.settings.text || cur.text)) return Object.assign({}, cur.settings, { text: cur.settings.text || cur.text });
  try {
    const raw = JSON.parse(localStorage.getItem('lyriclab.welcome.settings.v1') || 'null');
    if (raw && typeof raw === 'object' && String(raw.text || '').trim()) return raw;
  } catch {}
  return { text: (cur && cur.text) || '欢迎来到我的现场', font: 'PingFang SC', size: 88, color: '#ffd576', motion: 'still', duration: 0, interval: 30, y: 50, displayMode: 'legacy', segmentSeconds: 10 };
}

async function toggleHomeStageWarm() {
  if (homeStageBusy) return;
  homeStageBusy = true;
  try {
    const s = await refreshHomeStageState();
    const cur = s && s.welcome;
    if (cur && cur.show) {
      const res = await postScreen({ welcome: { show: false } });
      if (res) {
        applyScreenState(res); syncStageWelcome(); updateScreenChips();
        toast('暖场已关闭');
      }
    } else {
      const st = homeWelcomeSettingsForToggle();
      const res = await postScreen({ welcome: { show: true, text: String(st.text || '欢迎来到我的现场'), settings: st, startedAt: Date.now(), repeat: false } });
      if (res) {
        applyScreenState(res); syncStageWelcome(); updateScreenChips();
        toast('暖场已开启');
      }
    }
  } finally { homeStageBusy = false; paintHomeStageSwitches(); }
}

async function toggleHomeStageBless() {
  if (homeStageBusy) return;
  homeStageBusy = true;
  try {
    const s = await refreshHomeStageState();
    const b = s && s.blessing;
    if (b && b.show) {
      const res = await postScreen({ blessing: { action: 'hide' } });
      if (res) {
        applyScreenState(res); syncStageBlessing(); updateScreenChips();
        toast('祝福已关闭');
      }
    } else {
      const customText = String((b && (b.text || (b.settings && b.settings.text))) || '').trim();
      const hasPhotos = !!(b && Array.isArray(b.photos) && b.photos.length);
      let res = null;
      if (customText) {
        res = await postScreen({ blessing: { action: 'show-custom', mode: 'custom', text: customText, settings: (b && b.settings) || undefined, photos: (b && b.photos) || [], photoSettings: (b && b.photoSettings) || undefined, startedAt: Date.now() } });
      } else if (hasPhotos) {
        res = await postScreen({ blessing: { action: 'show-album', mode: 'album', photos: b.photos, photoSettings: (b && b.photoSettings) || undefined, settings: (b && b.settings) || undefined, startedAt: Date.now() } });
      } else {
        toast('请先在「大屏互动 → 大屏与祝福 / 祝福相册」设置祝福内容或照片');
        return;
      }
      if (res) {
        applyScreenState(res); syncStageBlessing(); updateScreenChips();
        toast('祝福已开启');
      }
    }
  } finally { homeStageBusy = false; paintHomeStageSwitches(); }
}

async function toggleHomeStageAlbum() {
  if (homeStageBusy) return;
  homeStageBusy = true;
  try {
    const s = await refreshHomeStageState();
    const b = s && s.blessing;
    let res = null;
    if (b && b.show && b.mode === 'album') {
      res = await postScreen({ blessing: { action: 'hide' } });
      if (res) {
        applyScreenState(res); syncStageBlessing(); updateScreenChips();
        toast('相册已关闭');
      }
    } else if (b && Array.isArray(b.photos) && b.photos.length) {
      res = await postScreen({ blessing: { action: 'show-album', mode: 'album', photos: b.photos, photoSettings: (b && b.photoSettings) || undefined, settings: (b && b.settings) || undefined, startedAt: Date.now() } });
      if (res) {
        applyScreenState(res); syncStageBlessing(); updateScreenChips();
        toast('相册已开启');
      }
    } else {
      toast('请先在「大屏互动 → 祝福相册」添加照片');
    }
  } finally { homeStageBusy = false; paintHomeStageSwitches(); }
}

async function loadHomeDjProfile() {
  if (homeDjProfileCache) return homeDjProfileCache;
  try {
    const r = await fetch('/api/dj-profile', { cache: 'no-store' }).then(x => x.json());
    if (r && r.ok && r.profile && r.profile.name) homeDjProfileCache = r.profile;
  } catch {}
  return homeDjProfileCache;
}

async function toggleHomeStageDj() {
  if (homeStageBusy) return;
  homeStageBusy = true;
  try {
    const s = await refreshHomeStageState();
    const cur = !!(s && s.djShow);
    if (cur) {
      const res = await postScreen({ djShow: false });
      if (res) {
        applyScreenState(res); syncStage({ type: 'dj-show', on: false });
        toast('DJ 形象已关闭');
      }
    } else {
      const prof = await loadHomeDjProfile();
      if (!prof) {
        toast('请先在「DJ 形象」页面保存形象资料，再开启大屏展示');
        return;
      }
      const res = await postScreen({ djShow: true });
      if (res) {
        applyScreenState(res); syncStage({ type: 'dj-show', on: true });
        toast('DJ 形象已开启');
      }
    }
  } finally { homeStageBusy = false; paintHomeStageSwitches(); }
}

document.addEventListener('click', ev => {
  const btn = ev.target && ev.target.closest ? ev.target.closest('[data-home-stage-switch]') : null;
  if (!btn) return;
  const kind = btn.getAttribute('data-home-stage-switch');
  if (kind === 'warm') return toggleHomeStageWarm();
  if (kind === 'bless') return toggleHomeStageBless();
  if (kind === 'album') return toggleHomeStageAlbum();
  if (kind === 'gift') return toggleGiftOn();
  if (kind === 'song') return toggleSongOn();
  if (kind === 'ticker') return toggleTickerOn();
  if (kind === 'dj') return toggleHomeStageDj();
});

function showHomeMain() {
  currentSubView = null;
  if ($('homeLocalView')) $('homeLocalView').hidden = true;
  if ($('homeOwnedView')) $('homeOwnedView').hidden = true;
  document.querySelectorAll('.homeMain > .liveHead, .homeMain > .topBand, .homeMain > .actionBar, .homeMain > .statusStrip, .homeMain > .homeGrid')
    .forEach(el => { el.hidden = false; });
}

function showSubView(which) {
  currentSubView = which;
  document.querySelectorAll('.homeMain > .liveHead, .homeMain > .topBand, .homeMain > .actionBar, .homeMain > .statusStrip, .homeMain > .homeGrid')
    .forEach(el => { el.hidden = true; });
  if ($('homeLocalView')) $('homeLocalView').hidden = which !== 'local';
  if ($('homeOwnedView')) $('homeOwnedView').hidden = which !== 'owned';
  if (which === 'local') renderLocal();
  if (which === 'owned') renderOwned();
  const main = document.querySelector('.homeMain');
  if (main) main.scrollTop = 0;
}

function setMallTab(next) {
  mallTab = ['store', 'local', 'upload', 'manage'].includes(next) ? next : 'store';
  renderMall();
}
function setMallZone(next) {
  zone = ['free', 'low', 'high'].includes(next) ? next : 'free';
  mallTab = 'store';
  renderMall();
}
function openLocalTabInMall() {
  showHomeMain();
  if (typeof window.__openHomeBlind === 'function') window.__openHomeBlind('mall');
  setMallTab('local');
  const target = document.querySelector('.mallPanel');
  if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return true;
}

function openAccountModal() {
  if ($('accountModal')) $('accountModal').hidden = false;
  loadAccount();
  refreshCloudStatus(false);
}
function closeAccountModal() {
  if ($('accountModal')) $('accountModal').hidden = true;
  if (location.search.includes('nav=account')) {
    history.replaceState(null, '', '/live.html');
    window.dispatchEvent(new PopStateEvent('popstate'));
  }
}

window.yinshuHomeAction = function (action) {
  if (action === 'mallLocal' || action === 'local') return openLocalTabInMall();
  if (action === 'upload') {
    showSubView('local');
    return true;
  }
  if (action === 'owned') {
    showSubView('owned');
    return true;
  }
  if (action === 'account') {
    openAccountModal();
    return true;
  }
  if (action === 'mall' || action === 'materials' || action === 'style') {
    showHomeMain();
    if (action !== 'style') { mallTab = 'store'; renderMall(); }
    if (typeof window.__openHomeBlind === 'function') window.__openHomeBlind(action === 'style' ? 'style' : 'mall');
    const target = action === 'style' ? document.querySelector('.stylePanel') : document.querySelector('.mallPanel');
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return true;
  }
  if (action === 'home' || !action) {
    showHomeMain();
    const main = document.querySelector('.homeMain');
    if (main) main.scrollTop = 0;
    return true;
  }
  return false;
};

window.addEventListener('hashchange', () => {
  const nav = new URLSearchParams(location.search).get('nav');
  if (!nav) showHomeMain();
});

document.querySelectorAll('.mallPanel .zone').forEach(b => b.addEventListener('click', () => setMallZone(b.dataset.zone)));
document.querySelectorAll('.mallMainTabs [data-mall-tab]').forEach(b => b.addEventListener('click', () => setMallTab(b.dataset.mallTab)));
{
  const manageListEl = $('mallManageList');
  let manageDragId = '';
  if (manageListEl) {
    manageListEl.addEventListener('click', e => {
      const move = e.target.closest('[data-manage-move]');
      if (move) {
        const row = move.closest('.manageRow');
        if (!row) return;
        const id = row.dataset.manageId;
        const ids = getManagedMaterials().map(m => m.id);
        const i = ids.indexOf(id), j = i + Number(move.dataset.manageMove);
        if (i < 0 || j < 0 || j >= ids.length) return;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        reorderManagedMaterials(ids);
        return;
      }
      const del = e.target.closest('[data-manage-del]');
      if (del) deleteManagedMaterial(del.dataset.manageDel);
    });
    manageListEl.addEventListener('dragstart', e => {
      const row = e.target.closest('.manageRow');
      if (!row) return;
      manageDragId = row.dataset.manageId || '';
      row.classList.add('dragging');
      try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', manageDragId); } catch {}
    });
    manageListEl.addEventListener('dragover', e => {
      const row = e.target.closest('.manageRow');
      if (!row || !manageDragId) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'move'; } catch {}
      manageListEl.querySelectorAll('.manageRow.dropTarget').forEach(x => x.classList.remove('dropTarget'));
      if (row.dataset.manageId !== manageDragId) row.classList.add('dropTarget');
    });
    manageListEl.addEventListener('drop', e => {
      const row = e.target.closest('.manageRow');
      if (!row || !manageDragId) return;
      e.preventDefault();
      const targetId = row.dataset.manageId;
      const ids = getManagedMaterials().map(m => m.id);
      const from = ids.indexOf(manageDragId), to = ids.indexOf(targetId);
      manageDragId = '';
      if (from < 0 || to < 0 || from === to) return;
      const [moved] = ids.splice(from, 1);
      ids.splice(ids.indexOf(targetId), 0, moved);
      reorderManagedMaterials(ids);
    });
    manageListEl.addEventListener('dragend', () => {
      manageDragId = '';
      manageListEl.querySelectorAll('.manageRow').forEach(x => x.classList.remove('dragging', 'dropTarget'));
    });
  }
  const uploadPane = $('mallUploadPane');
  if (uploadPane) uploadPane.addEventListener('click', e => {
    if (e.target.closest('#mallUploadGoLocal')) setMallTab('local');
  });
}
$('mallSearch').addEventListener('input', renderMall);
$('mallDuration').addEventListener('change', renderMall);
$('mallStyle').addEventListener('change', renderMall);

$('mallGrid').addEventListener('click', async e => {
  const trial = e.target.closest('[data-trial]');
  if (trial) {
    openMaterialTrial(trial.dataset.trial);
    return;
  }
  const dl = e.target.closest('[data-download]');
  if (dl) {
    if (dl.disabled) return;
    await requestMaterialDownload(dl.dataset.download);
    return;
  }
  const px = e.target.closest('[data-proxy]');
  if (px) {
    if (px.disabled) return;
    px.disabled = true;
    await requestMaterialProxy(px.dataset.proxy);
    return;
  }
  const ql = e.target.closest('[data-quality]');
  if (ql) {
    toggleMaterialQuality(ql.dataset.quality);
    return;
  }
  const buy = e.target.closest('[data-buy]');
  if (buy) {
    buy.disabled = true;
    try {
      const r = await api('/api/materials/' + buy.dataset.buy + '/purchase', { method: 'POST' });
      if (!r.ok) throw new Error(r.error || '领取失败');
      syncCredits(r.account);
      reportMaterialTouch(buy.dataset.buy, 'download');
      await loadMaterials();
      toast(r.already ? '已拥有该素材' : (r.cost ? `购买成功，扣除 ${r.cost} 积分，正在下载到本地` : '领取成功，正在自动下载到本地'));
    } catch (err) {
      buy.disabled = false;
      if (markMaterialOffline(buy.dataset.buy, err)) { toast('该素材已下架，已从列表移除'); return; }
      toast(err.message);
    }
    return;
  }

  const applyMall = e.target.closest('[data-apply]');
  if (applyMall) {
    applyMaterialToPreview(applyMall.dataset.apply);
    return;
  }

  const del = e.target.closest('[data-del]');
  if (del) {
    if (!confirm('删除这个本地素材？已购记录也会移除。')) return;
    try {
      const r = await api('/api/materials/' + del.dataset.del, { method: 'DELETE' });
      if (!r.ok) throw new Error(r.error || '删除失败');
      await loadMaterials();
      toast('素材已删除');
    } catch (err) { toast(err.message); }
  }
});

/* 大屏素材：多选 / 队列排序 / 播放模式 */
{
  const grid = $('screenMatPickGrid');
  if (grid) {
    grid.addEventListener('click', e => {
      const card = e.target.closest('[data-screen-card]');
      if (card) toggleScreenMaterial(card.dataset.screenCard);
    });
  }
  const openMatModal = () => {
    const modal = $('screenMatModal');
    if (!modal) return;
    modal.hidden = false;
    if ($('screenMatModalSearch')) $('screenMatModalSearch').value = '';
    renderScreenMaterials();
  };
  const closeMatModal = () => { const modal = $('screenMatModal'); if (modal) modal.hidden = true; };
  if ($('screenMatPick')) $('screenMatPick').addEventListener('click', openMatModal);
  if ($('screenMatModalClose')) $('screenMatModalClose').addEventListener('click', closeMatModal);
  if ($('screenMatModalDone')) $('screenMatModalDone').addEventListener('click', closeMatModal);
  if ($('screenMatModal')) $('screenMatModal').addEventListener('click', e => { if (e.target === $('screenMatModal')) closeMatModal(); });
  if ($('screenMatModalSearch')) $('screenMatModalSearch').addEventListener('input', () => renderScreenMaterials());
  const queueEl = $('screenMatQueue');
  if (queueEl) {
    let dragId = '';
    queueEl.addEventListener('click', e => {
      const move = e.target.closest('[data-queue-move]');
      if (move) {
        const item = move.closest('[data-queue-id]');
        if (item) moveScreenQueue(item.dataset.queueId, Number(move.dataset.queueMove));
        return;
      }
      const del = e.target.closest('[data-queue-del]');
      if (del) toggleScreenMaterial(del.dataset.queueDel);
    });
    queueEl.addEventListener('dragstart', e => {
      const item = e.target.closest('[data-queue-id]');
      if (!item) return;
      dragId = item.dataset.queueId || '';
      item.classList.add('dragging');
      try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId); } catch {}
    });
    queueEl.addEventListener('dragover', e => {
      const item = e.target.closest('[data-queue-id]');
      if (!item || !dragId) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'move'; } catch {}
      queueEl.querySelectorAll('.dropTarget').forEach(x => x.classList.remove('dropTarget'));
      if (item.dataset.queueId !== dragId) item.classList.add('dropTarget');
    });
    queueEl.addEventListener('drop', e => {
      const item = e.target.closest('[data-queue-id]');
      if (!item || !dragId) return;
      e.preventDefault();
      const from = screenQueue.ids.indexOf(dragId);
      const to = screenQueue.ids.indexOf(item.dataset.queueId);
      if (from < 0 || to < 0 || from === to) { dragId = ''; return; }
      const [moved] = screenQueue.ids.splice(from, 1);
      const targetNow = screenQueue.ids.indexOf(item.dataset.queueId);
      screenQueue.ids.splice(targetNow + (from < to ? 1 : 0), 0, moved);
      dragId = '';
      applyScreenQueueToStage({ silent: true });
      renderScreenMaterials();
    });
    queueEl.addEventListener('dragend', () => {
      dragId = '';
      queueEl.querySelectorAll('.dragging,.dropTarget').forEach(x => x.classList.remove('dragging', 'dropTarget'));
    });
  }
  if ($('screenMatMode')) $('screenMatMode').addEventListener('change', e => {
    const prev = screenQueue.mode;
    const next = ['seq', 'random', 'single', 'music'].includes(e.target.value) ? e.target.value : 'seq';
    screenQueue.mode = next;
    if (next === 'music' && prev !== 'music') {
      musicBoundLastKey = '';
      musicBoundMaterialKey = '';
      musicLyricsSeq++;
      setMusicBoundStatus('等待现场歌曲…', '');
    } else if (prev === 'music' && next !== 'music') {
      musicBoundLastKey = '';
      musicBoundMaterialKey = '';
      musicLyricsSeq++;
      musicBoundStatusText = '';
    }
    applyScreenQueueToStage({ silent: true });
    renderScreenMaterials();
    if (next === 'music') handleMusicBoundFromLastTrack();
  });
  if ($('screenMatSeconds')) $('screenMatSeconds').addEventListener('change', e => {
    screenQueue.seconds = Math.max(1, Math.min(60, Number(e.target.value) || 10));
    applyScreenQueueToStage({ silent: true });
    renderScreenMaterials();
  });
  if ($('screenMatApply')) $('screenMatApply').addEventListener('click', () => {
    if (!screenQueue.ids.length) return toast('请先选择要上屏的视频素材', 'err');
    applyScreenQueueToStage({ silent: false });
    renderScreenMaterials();
  });
  if ($('screenMatClear')) $('screenMatClear').addEventListener('click', () => {
    if (!screenQueue.ids.length) return;
    screenQueue.ids = [];
    screenQueue.activeIndex = 0;
    musicBoundMaterialKey = '';
    applyScreenQueueToStage({ silent: true });
    renderScreenMaterials();
    toast('已清空大屏素材选择');
  });
}

const MEDIA_EXT_RE = /\.(mp4|mov|mkv|webm|m4v|jpg|jpeg|png|gif|webp|heic)$/i;

function uploadOneMaterial(f) {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append('file', f, f.name);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/materials/upload');
    xhr.upload.onprogress = e => {
      if (e.lengthComputable) {
        toast(`上传中 ${Math.round(e.loaded / e.total * 100)}% · ${(e.loaded / 1024 / 1024).toFixed(1)} MB`);
      }
    };
    xhr.onload = () => {
      try {
        const r = JSON.parse(xhr.responseText);
        if (!r.ok) reject(new Error(r.error || '上传失败'));
        else resolve(r);
      } catch {
        reject(new Error('返回内容异常（HTTP ' + xhr.status + '），请稍后重试'));
      }
    };
    xhr.onerror = () => reject(new Error('网络错误'));
    xhr.send(fd);
  });
}

async function uploadMaterialFiles(fileList) {
  const files = Array.from(fileList || []).filter(f => MEDIA_EXT_RE.test(f.name || ''));
  if (!files.length) { toast('没有可上传的视频或图片（支持 MP4/MOV/MKV/JPG/PNG）'); return; }
  let ok = 0;
  let firstErr = '';
  for (let i = 0; i < files.length; i++) {
    toast(`正在上传 ${i + 1}/${files.length}：${files[i].name}`);
    try {
      await uploadOneMaterial(files[i]);
      ok++;
    } catch (e) {
      if (!firstErr) firstErr = e.message;
    }
  }
  await loadMaterials();
  renderLocal();
  if (ok) toast(`上传成功：${ok} 个素材`);
  else toast('上传失败：' + (firstErr || '未知错误'));
}

/* 素材商城上传改由「上传素材」页签内的文件选择与拖拽区处理。 */

/* ---------- 本地素材视图：上传 / 拖拽 / 选择 / 删除 / 缩略图 / 循环（独立页 + 素材商城本地页签共用） ---------- */
async function deleteSelectedLocal() {
  if (!localSelected.size) return toast('请先点素材右上角「选择」勾选要删除的素材');
  if (!confirm('删除选中的 ' + localSelected.size + ' 个本地素材？')) return;
  for (const id of [...localSelected]) {
    try { await api('/api/materials/' + id, { method: 'DELETE' }); } catch {}
  }
  localSelected.clear();
  await loadMaterials();
  renderLocal();
  toast('已删除选中素材');
}

function bindLocalView() {
  const bindPicker = (btnId, inputId) => {
    const btn = $(btnId), input = $(inputId);
    if (!btn || !input) return;
    btn.addEventListener('click', () => input.click());
    input.addEventListener('change', async () => {
      await uploadMaterialFiles(input.files);
      input.value = '';
    });
  };
  bindPicker('localUploadBtn', 'localFileInput');
  bindPicker('localPickFile', 'localFileInput');
  bindPicker('mallLocalUploadBtn', 'mallLocalFileInput');
  bindPicker('mallLocalPickFile', 'mallLocalFileInput');

  const bindFolder = (btnId, inputId) => {
    const btn = $(btnId), input = $(inputId);
    if (!btn || !input) return;
    btn.addEventListener('click', () => input.click());
    input.addEventListener('change', async () => {
      const files = Array.from(input.files || []).filter(f => MEDIA_EXT_RE.test(f.name || ''));
      await uploadMaterialFiles(files);
      input.value = '';
    });
  };
  bindFolder('localPickFolder', 'localFolderInput');
  bindFolder('mallLocalPickFolder', 'mallLocalFolderInput');

  async function entryFiles(entry, out) {
    if (!entry) return;
    if (entry.isFile) {
      await new Promise(res => entry.file(f => { out.push(f); res(); }, () => res()));
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      let batch;
      do {
        batch = await new Promise(res => reader.readEntries(res, () => res([])));
        for (const e of batch) await entryFiles(e, out);
      } while (batch.length);
    }
  }

  const bindDrop = drop => {
    if (!drop) return;
    ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => {
      e.preventDefault();
      drop.classList.add('dragging');
    }));
    ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => {
      e.preventDefault();
      if (ev === 'dragleave' && drop.contains(e.relatedTarget)) return;
      drop.classList.remove('dragging');
    }));
    drop.addEventListener('drop', async e => {
      const dt = e.dataTransfer;
      if (!dt) return;
      const out = [];
      const items = Array.from(dt.items || []);
      const entries = items.map(it => it.webkitGetAsEntry && it.webkitGetAsEntry()).filter(Boolean);
      if (entries.length) {
        for (const en of entries) await entryFiles(en, out);
      } else {
        out.push(...Array.from(dt.files || []));
      }
      await uploadMaterialFiles(out);
    });
  };
  bindDrop($('localDrop'));
  bindDrop($('mallLocalDrop'));

  const del1 = $('localDeleteSel');
  if (del1) del1.addEventListener('click', deleteSelectedLocal);
  const del2 = $('mallLocalDeleteSel');
  if (del2) del2.addEventListener('click', deleteSelectedLocal);

  const onGridClick = e => {
    const sel = e.target.closest('[data-local-sel]');
    if (sel) {
      const id = sel.dataset.localSel;
      if (localSelected.has(id)) localSelected.delete(id);
      else localSelected.add(id);
      renderLocal();
      return;
    }
    const apply = e.target.closest('[data-local-apply]');
    if (apply) applyMaterialToPreview(apply.dataset.localApply);
  };
  ['localGrid', 'mallLocalGrid'].forEach(id => {
    const grid = $(id);
    if (grid) grid.addEventListener('click', onGridClick);
  });

  document.querySelectorAll('.localControls [data-thumb]').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('.localControls [data-thumb]').forEach(x => x.classList.toggle('active', x === b));
    localThumbMode = b.dataset.thumb;
    renderLocal();
  }));
  document.querySelectorAll('.localControls [data-loop]').forEach(b => b.addEventListener('click', () => {
    document.querySelectorAll('.localControls [data-loop]').forEach(x => x.classList.toggle('active', x === b));
    localLoop = b.dataset.loop;
    renderLocal();
  }));
}
bindLocalView();

$('ownedGrid').addEventListener('click', async e => {
  const dl = e.target.closest('[data-download]');
  if (dl) { if (!dl.disabled) await requestMaterialDownload(dl.dataset.download); return; }
  const px = e.target.closest('[data-proxy]');
  if (px) { if (!px.disabled) { px.disabled = true; await requestMaterialProxy(px.dataset.proxy); } return; }
  const ql = e.target.closest('[data-quality]');
  if (ql) { toggleMaterialQuality(ql.dataset.quality); return; }
  const apply = e.target.closest('[data-apply]');
  if (apply) { if (!apply.disabled) applyMaterialToPreview(apply.dataset.apply); }
});
$('ownedSearch').addEventListener('input', renderOwned);
document.querySelectorAll('[data-subback]').forEach(b => b.addEventListener('click', () => {
  if (location.search.includes('nav=')) {
    history.replaceState(null, '', '/live.html');
    window.dispatchEvent(new PopStateEvent('popstate'));
  } else {
    window.yinshuHomeAction('home');
  }
}));
$('mallHelpBtn').addEventListener('click', () => toast('素材使用说明：领取/购买后自动下载到本地，播放只读本地文件；4K 素材可另生成 1080p 流畅版按需切换。'));
$('localHelpBtn').addEventListener('click', () => toast('本地素材说明：支持 MP4 / MOV / MKV / WEBM / M4V 与常见图片；视频上传后自动转为兼容 MP4（保持原分辨率），可整批拖入。'));
$('btnAccountRail').addEventListener('click', openAccountModal);

/* ---------- 预览 / 交互 ---------- */
function setBrightness(v) {
  const n = Math.max(0, Math.min(100, Number(v)));
  $('brightness').value = n;
  $('brightnessVal').textContent = n + '%';
  $('livePreview').querySelector('.previewBg').style.filter = `brightness(${n / 100})`;
  if (typeof styleState !== 'undefined' && styleState) styleState.brightness = n;
  syncStage({ type: 'control', brightness: n });
  clearTimeout(setBrightness._t);
  setBrightness._t = setTimeout(() => postScreen({ brightness: n }), 180);
  document.querySelectorAll('.mini').forEach(b => b.classList.toggle('selected', Number(b.dataset.bright) === n));
}
$('brightness').addEventListener('input', e => setBrightness(e.target.value));
document.querySelectorAll('[data-bright]').forEach(b => b.addEventListener('click', () => setBrightness(b.dataset.bright)));

let connected = false;
let liveSource = 'serato';
let liveSourceAuto = true;        // true = 跟随当前打开的软件；false = 用户手动选择
let autoConnectedSource = '';     // 已自动连接过的软件，避免重复调用
let lastLivePayload = null;
let lastLiveServerNow = 0;
let liveUiSource = '';            // 上一次刷新时实际使用的软件
let liveWasConnected = false;     // 上一次刷新时是否处于已连接状态
let liveMinimizedNotified = false; // rekordbox 最小化只提示一次，恢复后重置

function clearManualLiveSource() {
  liveSourceAuto = true;
  try { localStorage.removeItem('lyriclab.liveSource.manual'); } catch {}
}

/** 更新两个软件按钮上的状态文案：待连接 / 已连接 / 已断开
 *  已连接 = 运行中且已连上
 *  待连接 = 运行中但还没连上
 *  已断开 = 软件没在运行
 */
function renderSourceLights(payload) {
  const info = {
    serato: (payload && payload.serato) || {},
    rekordbox: (payload && payload.rekordbox) || {}
  };
  document.querySelectorAll('.srcBtn').forEach(btn => {
    const kind = btn.dataset.source;
    const st = info[kind] || {};
    const conn = st.connection || {};
    const running = !!st.running;
    const on = !!st.connected;
    let kindText = '已断开';
    if (on) kindText = '已连接';
    else if (conn.phase === 'stopped') kindText = '已停止';
    else if (running) {
      if (conn.phase === 'waiting-activate') kindText = '等待激活';
      else if (conn.phase === 'connecting') kindText = '连接中';
      else if (conn.phase === 'reconnecting') kindText = '重连中';
      else if (conn.phase === 'failed') kindText = '连接异常';
      else kindText = '待连接';
    }
    const stateClass = on ? 'is-connected' : ((!running || conn.phase === 'stopped' || conn.phase === 'failed') ? 'is-off' : 'is-waiting');
    btn.classList.remove('is-off', 'is-connected', 'is-running', 'is-waiting');
    btn.classList.add(stateClass);
    // 已连接 → 同时作为 tab 选中态（高亮）；未连接则取消高亮
    btn.classList.toggle('selected', on);
    btn.setAttribute('title', sourceLabel(kind) + ' · ' + kindText + (conn.reason ? '：' + conn.reason : '') + (on ? '（点击手动锁定）' : '（点击连接 / 重连）'));
    const label = btn.querySelector('[data-src-state]');
    if (label) label.textContent = kindText;
  });
}

/** 供 track-sync 等模块读取当前生效的读盘软件 */
window.__yinshuLiveSource = () => liveSource;
function sourceLabel(k) { return k === 'rekordbox' ? 'rekordbox' : 'Serato'; }

/** 依据 /api/live 结果挑选当前应使用的软件：
 *  1. 用户手动选择过 → 尊重选择
 *  2. 只有一个在运行/已连接 → 用它
 *  3. 两个都在 → 优先已 connected 的，其次 Serato
 */
function autoDetectSource(payload) {
  if (!payload) return null;
  const ser = payload.serato || {};
  const rb = payload.rekordbox || {};
  const serOn = !!(ser.running || ser.connected);
  const rbOn = !!(rb.running || rb.connected);
  if (!serOn && !rbOn) return null;
  if (serOn && !rbOn) return 'serato';
  if (rbOn && !serOn) return 'rekordbox';
  // 两边都在：优先服务端判定的活跃源（正在播放 / 最近切歌的那个）
  const active = payload.activeSource;
  if (active === 'serato' || active === 'rekordbox') {
    const st = active === 'serato' ? ser : rb;
    if (st && (st.connected || st.running)) return active;
  }
  const serPlaying = !!(ser.playing || (ser.deck && Number(ser.deck.rate) > 0.15));
  const rbPlaying = !!(rb.playing || (rb.deck && Number(rb.deck.rate) > 0.15));
  if (rbPlaying && !serPlaying) return 'rekordbox';
  if (serPlaying && !rbPlaying) return 'serato';
  if (ser.connected && !rb.connected) return 'serato';
  if (rb.connected && !ser.connected) return 'rekordbox';
  return 'serato';
}

/** 切换选中态到某个软件（只改 UI + 变量，不调接口） */
function setLiveSource(kind, fromUser) {
  if (!kind) return;
  liveSource = kind;
  if (fromUser) {
    liveSourceAuto = false;
    try { localStorage.setItem('lyriclab.liveSource.manual', kind); } catch {}
  }
  // 选中高亮由「已连接」驱动（renderSourceLights），这里只标记当前生效的软件
  document.querySelectorAll('.srcBtn').forEach(x => {
    x.classList.toggle('is-active-source', x.dataset.source === kind);
  });
}

/** 自动连接：连接服务未启动时才调一次 connect；等待激活/连接异常不重复 POST，也不提前报“已连接” */
const autoConnectFailAt = { serato: 0, rekordbox: 0 };
const autoConnectNoticeAt = { serato: 0, rekordbox: 0 };
async function autoConnectIfNeeded(kind, payload) {
  if (!kind) return;
  const st = (payload && payload[kind]) || {};
  const conn = st.connection || {};
  if (!st.running) {
    if (autoConnectedSource === kind) autoConnectedSource = '';
    return;
  }
  if (st.connected) { autoConnectedSource = kind; return; }
  if (conn.phase === 'stopped') return;   // 用户主动停止：不自动拉起
  // Remote 广播已经在跑：连接服务已就绪，只需等待用户在 External Control 激活
  if (kind === 'serato' && st.remote && (st.remote.running || st.remote.listening)) {
    if (autoConnectedSource === kind) return;
    autoConnectedSource = kind;
    if (conn.phase === 'waiting-activate' && Date.now() - (autoConnectNoticeAt[kind] || 0) > 30000) {
      autoConnectNoticeAt[kind] = Date.now();
      toast('Serato 已就绪：正在自动连接（旧版未连上时到 External Control 激活 YINSHU）');
    }
    return;
  }
  if (Date.now() - (autoConnectFailAt[kind] || 0) < 6000) return;
  autoConnectFailAt[kind] = Date.now();
  try {
    const r = await api('/api/' + kind + '/connect', { method: 'POST' });
    const sres = (r && r.serato) || {};
    const c = sres.connection || {};
    const isConnected = kind === 'serato' ? !!sres.connected : !!(r && r.ok);
    if (isConnected) {
      autoConnectedSource = kind;
      toast('已自动连接 ' + sourceLabel(kind));
      refreshLive();
      return;
    }
    // 未真正连接：清空状态保留后续重试机会，只提示下一步而不是假成功
    if (autoConnectedSource === kind) autoConnectedSource = '';
    if (c.phase === 'waiting-activate' && Date.now() - (autoConnectNoticeAt[kind] || 0) > 30000) {
      autoConnectNoticeAt[kind] = Date.now();
      toast(c.reason || 'Serato 已就绪，请在 External Control 激活 YINSHU');
    }
    refreshLive();
  } catch (e) {
    autoConnectedSource = '';
    autoConnectFailAt[kind] = Date.now();
  }
}


let lastFollowKey = '';
let followSeq = 0;

function normTrack(v) {
  return String(v || '').toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[\s_\-—.–·/\\()[\]（）【】]+/g, '');
}

async function followTrack(s) {
  const title = s && s.title ? String(s.title).trim() : '';
  if (!title) return;
  const key = normTrack((s.artist || '') + ' ' + title);
  if (key === lastFollowKey) return;
  lastFollowKey = key;
  const seq = ++followSeq;
  $('followState').textContent = '自动跟随：匹配中…';
  try {
    const q = new URLSearchParams({ title, artist: s.artist || '' });
    if (s.file) q.set('file', s.file);
    else if (s.deck && s.deck.file) q.set('file', s.deck.file);
    const durMs = Number(s.durationMs) || (s.deck && s.deck.duration ? Math.round(Number(s.deck.duration) * 1000) : 0);
    if (durMs) q.set('durationMs', String(durMs));
    const pre = findPreloadedDeckProject({ title, artist: s.artist || '', file: s.file || (s.deck && s.deck.file) || '', durationMs: durMs });
    const r = pre
      ? { project: { id: pre.projectId, name: pre.name, audioId: pre.audioId, timeline: pre.project.timeline } }
      : await api('/api/projects/match?' + q.toString());
    if (!r.project || !r.project.timeline) {
      setPreviewTimeline(null, '', '', '');
      $('followState').textContent = '自动跟随：未找到「' + title + '」的歌词工程';
      return;
    }
    if (seq !== followSeq) return;
    setPreviewTimeline(r.project.timeline, r.project.name, r.project.audioId || r.project.id || '', r.project.id || '');
    $('followState').textContent = '自动跟随：' + r.project.name;
    toast('已跟随：' + r.project.name);
  } catch (e) {
    $('followState').textContent = '自动跟随失败：' + e.message;
  }
}

let historyEntries = [];

function historyTime(ms) {
  try {
    return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  } catch { return ''; }
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function renderHistory(available, dir) {
  const box = $('historyList');
  if (!available) {
    box.innerHTML = liveSource === 'serato'
      ? '<div class="mallCount">未检测到 Serato History 目录：' + (dir || 'Music/_Serato_/History') + '</div>'
      : '<div class="mallCount">当前音源暂不支持读取历史；Serato 会读取 _Serato_/History。</div>';
    return;
  }
  if (!historyEntries.length) {
    box.innerHTML = '<div class="mallCount">还没有历史曲目。播放几首后，Serato 会写入 History 目录。</div>';
    return;
  }
  box.innerHTML = historyEntries.map((e, i) => `<div class="historyRow">
    <span class="num">${i + 1}</span>
    <div class="hMain"><b title="${esc(e.title)}">${esc(e.title)}</b><span>${esc(e.artist || '未知艺人')} · ${historyTime(e.playedAt)}</span></div>
    <em class="${e.projectId ? '' : 'no'}">${e.projectId ? '已识别' : '未识别'}</em>
    <button class="go" type="button" data-history-add="${e.projectId || ''}" ${e.projectId ? '' : 'disabled'}>加歌单</button>
    <button class="go" type="button" data-history="${e.projectId || ''}" ${e.projectId ? '' : 'disabled'}>跟唱</button>
  </div>`).join('');
}

async function loadHistory() {
  $('historySource').textContent = liveSource === 'serato' ? 'Serato' : 'rekordbox';
  try {
    const r = await api('/api/history?source=' + encodeURIComponent(liveSource) + '&limit=50');
    historyEntries = r.entries || [];
    renderHistory(!!r.available, r.dir);
  } catch (e) {
    $('historyList').innerHTML = '<div class="mallCount">历史读取失败：' + e.message + '</div>';
  }
}

async function followHistory(projectId) {
  if (!projectId) return toast('这首还没有识别歌词');
  try {
    const r = await api('/api/projects/' + projectId);
    if (!r.project || !r.project.timeline) throw new Error('工程没有时间轴');
    setPreviewTimeline(r.project.timeline, r.project.name, r.project.audioId || r.project.id || '', r.project.id || '');
    $('followState').textContent = '手动跟随：' + r.project.name;
    toast('已上屏：' + r.project.name);
  } catch (e) { toast(e.message); }
}

async function activateSetlistItem(itemId) {
  if (!itemId) return;
  try {
    const r = await api('/api/setlist/current', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: itemId })
    });
    if (!r.ok) throw new Error(r.error || '切换失败');
    const item = (r.setlist.items || []).find(x => x.id === itemId);
    if (!item) throw new Error('歌单条目不存在');
    const p = await api('/api/projects/' + item.projectId);
    if (!p.project || !p.project.timeline) throw new Error('工程没有时间轴');
    setPreviewTimeline(p.project.timeline, p.project.name, p.project.audioId || p.project.id || '', p.project.id || '');
    $('followState').textContent = '歌单跟随：' + p.project.name;
    await loadSetlist();
  } catch (e) { toast(e.message); }
}

function fmtDuration(ms) {
  const s = Math.round((Number(ms) || 0) / 1000);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

function renderSetlist(items, currentId) {
  $('setlistMeta').textContent = items.length + ' 首';
  if (!items.length) {
    $('setlistList').innerHTML = '<div class="mallCount">歌单为空，先加入一个已识别工程。</div>';
    return;
  }
  $('setlistList').innerHTML = items.map((x, i) => `<div class="setRow ${x.id === currentId ? 'current' : ''}">
    <span class="num">${i + 1}</span>
    <div class="sMain"><b title="${esc(x.name)}">${esc(x.name)}</b><span>${x.exists ? fmtDuration(x.durationMs) + ' · ' + x.lineCount + ' 行歌词' : '工程已删除'}</span></div>
    <div class="sbtns">
      <button data-set-play="${x.id}" ${x.exists ? '' : 'disabled'}>唱这首</button>
      <button data-set-up="${x.id}" ${i === 0 ? 'disabled' : ''}>↑</button>
      <button data-set-down="${x.id}" ${i === items.length - 1 ? 'disabled' : ''}>↓</button>
      <button data-set-del="${x.id}">移除</button>
    </div>
  </div>`).join('');
}

async function loadSetlist() {
  try {
    const [r, p] = await Promise.all([api('/api/setlist'), api('/api/projects')]);
    const projects = p.projects || [];
    const sel = $('setlistProject');
    const prev = sel.value;
    sel.innerHTML = projects.length
      ? projects.map(x => `<option value="${x.id}">${esc(x.name)}</option>`).join('')
      : '<option value="">没有已识别工程</option>';
    if (prev && projects.some(x => x.id === prev)) sel.value = prev;
    renderSetlist(r.items || [], r.currentId);
  } catch (e) {
    $('setlistList').innerHTML = '<div class="mallCount">歌单读取失败：' + e.message + '</div>';
  }
}

async function addSetlist(projectId) {
  try {
    const r = await api('/api/setlist/items', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId })
    });
    if (!r.ok) throw new Error(r.error || '加入失败');
    await loadSetlist();
    toast(r.created ? '已加入现场歌单' : '已在歌单里');
  } catch (e) { toast(e.message); }
}

function fmtClock(sec) {
  const n = Math.max(0, Number(sec) || 0);
  const m = Math.floor(n / 60);
  return m + ':' + String(Math.floor(n % 60)).padStart(2, '0');
}

function renderDeck(s) {
  const deck = s && s.connected ? s.deck : null;
  if (!deck) { if ($('deckInfo')) $('deckInfo').textContent = ''; return; }
  const side = 'ABCD'[Number.isInteger(s.deckIndex) ? s.deckIndex : 0] || 'A';
  const rate = Number.isFinite(deck.rate) ? deck.rate.toFixed(2) + 'x' : '—';
  const sel = s.selection || {};
  const modeText = sel.selectionMode === 'manual' ? '手动' : '自动';
  $('deckInfo').textContent = `Deck ${side}（${modeText}） ${fmtClock(deck.position)} · ${rate}`;
  $('deckInfo').title = [sel.selectionMessage || sel.reason || '', sel.mixerMessage || ''].filter(Boolean).join('\n');
}

function pushRemotePlayhead(s) {
  const liveReady = !!(s && s.connected && s.deck && s.deck.ready);
  if (!liveReady) {
    if (typeof previewIsDemo !== 'undefined' && previewIsDemo) {
      const demoStream = !!(styleState.streamOn && styleState.streamDemo);
      const nowP = performance.now();
      syncStage({ type: 'state', preview: true, source: 'preview', playing: true, currentTimeMs: demoStream ? Math.max(0, nowP - previewBaseAt) : currentPreviewMs(nowP), rate: 1 });
    }
    return;
  }
  // 读盘软件在线时始终以现场状态为准，不能被演示预览的 playing:true 覆盖（即使当前只是演示时间轴）
  const nowWall = Date.now();
  const sentAt = (s === lastLiveSnapshot && lastLiveServerNow) ? lastLiveServerNow : nowWall;
  const ph = window.LivePlayhead && LivePlayhead.resolveLivePlayhead
    ? LivePlayhead.resolveLivePlayhead(s, { sentAt, now: nowWall })
    : (() => {
        const rate = Number(s.deck.rate) || 0;
        const playing = Math.abs(rate) > 0.001;
        return { playing, rate: playing ? rate : 1, positionMs: (Number(s.deck.position) || 0) * 1000 };
      })();
  previewBaseMs = Math.max(0, Number(ph.positionMs) || 0);
  previewBaseAt = performance.now();
  previewRate = ph.playing ? (Number(ph.rate) || 1) : 1;
  previewPlaying = !!ph.playing;
  syncStage({
    type: 'state',
    source: 'live',
    playing: previewPlaying,
    currentTimeMs: previewBaseMs,
    rate: previewRate,
    playState: ph.playState || '',
    clockStale: !!ph.clockStale,
    serverNow: sentAt
  });
}

/* ── SSE：服务端推送，替代 /api/live 5s 与 /api/screen 3s 轮询 ── */
function applyScreenFromSse(scr) {
  if (!scr) return;
  try {
    if (!screenState || Number(scr.updatedAt || 0) >= Number(screenState.updatedAt || 0)) {
      applyScreenState(scr);
      syncStageOverlay();
      try { syncPreviewFromScreenTrack(scr.track); } catch {}
    }
  } catch {}
}
let __homeSseReconnectTimer = null;
function __homeSseReconnect(delay) {
  if (__homeSseReconnectTimer) return;
  __homeSseReconnectTimer = setTimeout(() => {
    __homeSseReconnectTimer = null;
    connectHomeEvents();
  }, Math.max(300, Number(delay) || 800));
}
function connectHomeEvents() {
  if (typeof EventSource === 'undefined') return;
  if (__homeSseReconnectTimer) { clearTimeout(__homeSseReconnectTimer); __homeSseReconnectTimer = null; }
  try { if (__sseES) __sseES.close(); } catch {}
  let es;
  try { es = new EventSource('/api/events'); } catch { return; }
  __sseES = es;
  es.addEventListener('open', () => {
    __sseOk = true;
    __sseLastAt = Date.now();
    // 连上/重连后立刻补一次现场状态，避免断线期间漏掉的切歌
    try { refreshLive(); } catch {}
  });
  es.addEventListener('ping', () => { __sseLastAt = Date.now(); });
  es.addEventListener('screen', ev => {
    __sseLastAt = Date.now();
    try { applyScreenFromSse(JSON.parse(ev.data)); } catch {}
  });
  es.addEventListener('live', ev => {
    __sseLastAt = Date.now();
    try {
      __sseLive = JSON.parse(ev.data);
      // 切歌/换曲目时刷新演出历史（替代原来 120s 定时轮询）
      try {
        const p = __sseLive || {};
        const cur = p[liveSource] || p.serato || p.rekordbox || {};
        const hk = String(cur.title || '') + '|' + String(cur.artist || '');
        if (hk !== '|' && hk !== __historyTrackKey) {
          __historyTrackKey = hk;
          loadHistory();
        }
      } catch {}
      refreshLive();
    } catch {}
  });
  es.addEventListener('gifts', () => {
    __sseLastAt = Date.now();
    // 礼物/点歌变化：事件驱动刷新，替代原来 3 秒轮询
    try { if (typeof loadScreen === 'function') loadScreen(); } catch {}
    try { window.YinshuInteractGifts && window.YinshuInteractGifts.reloadState && window.YinshuInteractGifts.reloadState(); } catch {}
  });
  es.addEventListener('interact-notify', ev => {
    __sseLastAt = Date.now();
    try {
      const d = JSON.parse(ev.data || '{}');
      if (Array.isArray(d.items) && d.items.length) enqueueDjNotify(d.items);
    } catch {}
  });
  es.addEventListener('materials-job', ev => {
    __sseLastAt = Date.now();
    try {
      const d = JSON.parse(ev.data || '{}');
      const job = d && d.job;
      const id = String((d && d.id) || (job && job.id) || '');
      if (!id || !job) return;
      const m = (materials || []).find(x => String(x.id) === id);
      if (!m) return;
      if (d.kind === 'proxy') {
        m.proxyStatus = job.status;
        m.proxyProgress = Number(job.progress) || 0;
        m.proxyJob = job;
        m.proxyError = job.error || '';
        if (job.status === 'ready') { m.proxyReady = true; m.proxyProgress = 100; }
      } else {
        m.downloadStatus = job.status;
        m.downloadProgress = Number(job.progress) || 0;
        m.downloadJob = job;
        m.downloadError = job.error || '';
        if (job.status === 'ready') {
          m.owned = true;
          m.localReady = true;
          m.downloadable = true;
          m.downloadProgress = 100;
          m.downloadUrl = `/api/materials/${encodeURIComponent(id)}/file`;
          if (!m.playUrl) m.playUrl = `/api/materials/${encodeURIComponent(id)}/file?inline=1`;
        }
      }
      renderMall();
      if (currentSubView === 'owned') renderOwned();
    } catch {}
  });
  es.addEventListener('error', () => {
    __sseOk = false;
    // 断开期间马上拉一次现场状态，并缩短兜底轮询；若被浏览器置为 CLOSED 则主动重连
    try { refreshLive(); } catch {}
    if (es.readyState === 2) __homeSseReconnect(800);
  });
}
let __sseLive = null;
let __sseOk = false;
let __sseES = null;
let __sseLastAt = 0;
let __historyTrackKey = null;
// 页面级 SSE 健康判定：供 TrackSync 等模块决定是否跳过兜底轮询（服务端云端互动拉取不受影响）
function __yinshuSseHealthy() {
  return !!(__sseOk && __sseLastAt && (Date.now() - __sseLastAt < 12000));
}
window.__yinshuSseHealthy = __yinshuSseHealthy;

/* ---------- 礼物 / 点歌广播：页面顶部悬浮提醒（每条 10 秒） ---------- */
let __djNotifyQueue = [];
let __djNotifyCurrent = null;
let __djNotifyTimer = null;
function enqueueDjNotify(items) {
  try { ingestHomeDynItems(items); } catch {}
  for (const it of items || []) if (it && (it.kind === 'gift' || it.kind === 'song')) __djNotifyQueue.push(it);
  if (!__djNotifyCurrent) nextDjNotify();
}
function nextDjNotify() {
  const bar = $('djNotifyBar');
  if (!bar) return;
  clearTimeout(__djNotifyTimer);
  if (!__djNotifyQueue.length) {
    __djNotifyCurrent = null;
    bar.classList.remove('show');
    __djNotifyTimer = setTimeout(() => { if (!__djNotifyQueue.length) bar.hidden = true; }, 360);
    return;
  }
  const it = __djNotifyQueue.shift();
  __djNotifyCurrent = it;
  const icon = $('djNotifyIcon'), title = $('djNotifyTitle'), sub = $('djNotifySub'), prog = $('djNotifyProgress');
  if (it.kind === 'gift') {
    if (icon) icon.textContent = '🎁';
    if (title) title.textContent = (it.sender || '现场观众') + ' 送出「' + (it.giftName || '礼物') + '」' + (Number(it.count) > 1 ? ' ×' + Number(it.count) : '');
    if (sub) sub.textContent = it.message ? ('留言：' + it.message) : '观众正在送礼物，请留意大屏礼物特效';
  } else {
    if (icon) icon.textContent = '🎵';
    if (title) title.textContent = (it.sender || '现场观众') + ' 点歌《' + (it.title || '未命名歌曲') + '》';
    if (sub) sub.textContent = it.message ? ('留言：' + it.message) : '观众正在点歌，请留意点歌面板';
  }
  bar.hidden = false;
  bar.classList.remove('show');
  if (prog) {
    prog.style.animation = 'none';
    void prog.offsetWidth;
    prog.style.animation = 'djNotifyCountdown 10s linear forwards';
  }
  requestAnimationFrame(() => bar.classList.add('show'));
  __djNotifyTimer = setTimeout(() => {
    bar.classList.remove('show');
    __djNotifyTimer = setTimeout(() => { nextDjNotify(); }, 360);
  }, 10000);
}

/* ---------- 首页顶部现场动态显示窗（仅工作台；大屏/第二屏独立展示） ---------- */
let homeDynFeed = [];
let homeDynIndex = 0;
let homeDynRotateTimer = null;
let homeDynModalBound = false;
const HOME_DYN_MAX = 80;

function homeDynFmtTime(at) {
  const ts = Number(at) || 0;
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return sameDay ? (p(d.getHours()) + ':' + p(d.getMinutes())) : (p(d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()));
}

function normalizeHomeDynItem(kind, raw) {
  if (!raw || (kind !== 'gift' && kind !== 'song')) return null;
  const at = Number(raw.at) || Number(raw.created_at) * 1000 || Date.now();
  const idRaw = raw.id != null ? raw.id : (raw.requestId || raw.request_id || raw.songKey || raw.song_key || '');
  const sender = String(raw.sender || '现场观众').slice(0, 40);
  const message = String(raw.message || '').slice(0, 160);
  if (kind === 'gift') {
    const giftName = String(raw.giftName || raw.name || raw.giftId || '礼物').slice(0, 40);
    const count = Math.max(1, Number(raw.count) || 1);
    const id = String(idRaw !== '' ? idRaw : (sender + '|' + giftName + '|' + at));
    return { key: 'gift:' + id, kind, id, sender, giftName, count, message, at };
  }
  const title = String(raw.title || raw.songName || '未命名歌曲').slice(0, 60);
  const id = String(idRaw !== '' ? idRaw : (sender + '|' + title + '|' + at));
  return { key: 'song:' + id, kind, id, sender, title, message, at };
}

function homeDynMain(it) {
  if (!it) return '';
  if (it.kind === 'gift') return (it.sender || '现场观众') + ' 送出「' + (it.giftName || '礼物') + '」' + (Number(it.count) > 1 ? ' ×' + Number(it.count) : '');
  return (it.sender || '现场观众') + ' 点歌《' + (it.title || '未命名歌曲') + '》';
}

function homeDynLine(it) {
  if (!it) return '';
  const prefix = it.kind === 'gift' ? '🎁 ' : '🎵 ';
  return prefix + homeDynMain(it) + (it.message ? ' · ' + it.message : '');
}

function homeDynSorted() {
  return homeDynFeed.slice().sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
}

function upsertHomeDynItem(item) {
  if (!item) return false;
  const idx = homeDynFeed.findIndex(x => x.key === item.key);
  if (idx >= 0) {
    homeDynFeed[idx] = Object.assign({}, homeDynFeed[idx], item);
    return false;
  }
  homeDynFeed.unshift(item);
  if (homeDynFeed.length > HOME_DYN_MAX) homeDynFeed.length = HOME_DYN_MAX;
  homeDynIndex = 0;
  return true;
}

function renderHomeDynWindow() {
  const text = $('homeDynText'), count = $('homeDynCount');
  if (!text) return;
  const list = homeDynSorted();
  if (count) count.textContent = list.length ? (list.length + ' 条') : '0 条';
  if (!list.length) { text.textContent = '暂无礼物 / 点歌动态'; return; }
  if (homeDynIndex >= list.length) homeDynIndex = 0;
  text.textContent = homeDynLine(list[homeDynIndex]);
}

function renderHomeDynModal() {
  const box = $('homeDynList'), sub = $('homeDynModalSub');
  if (!box) return;
  const list = homeDynSorted();
  if (sub) sub.textContent = list.length ? ('礼物与点歌动态 · 共 ' + list.length + ' 条') : '礼物与点歌动态';
  if (!list.length) {
    box.innerHTML = '<div class="homeDynEmpty">暂无礼物 / 点歌动态</div>';
    return;
  }
  const now = Date.now();
  box.innerHTML = list.map(it => {
    const fresh = now - (Number(it.at) || 0) < 15000;
    const icon = it.kind === 'gift' ? '🎁' : '🎵';
    const meta = it.message ? (it.kind === 'gift' ? ('留言：' + it.message) : ('留言：“' + it.message + '”')) : '';
    return '<div class="homeDynItem' + (fresh ? ' is-fresh' : '') + '">'
      + '<span class="homeDynItemIcon">' + icon + '</span>'
      + '<div class="homeDynItemBody"><div class="homeDynItemMain">' + esc(homeDynMain(it)) + '</div>'
      + (meta ? '<div class="homeDynItemMeta">' + esc(meta) + '</div>' : '')
      + '</div><span class="homeDynItemTime">' + esc(homeDynFmtTime(it.at)) + '</span></div>';
  }).join('');
}

function ingestHomeDynItems(items) {
  let added = false;
  for (const it of Array.isArray(items) ? items : []) {
    const kind = it && (it.kind === 'gift' || it.kind === 'song') ? it.kind : '';
    if (!kind) continue;
    if (upsertHomeDynItem(normalizeHomeDynItem(kind, it))) added = true;
  }
  if (added) renderHomeDynWindow();
  if (!$('homeDynModal')?.hidden) renderHomeDynModal();
}

function syncHomeDynamicsFromScreen(scr) {
  if (!scr) return;
  const gifts = scr.gifts && Array.isArray(scr.gifts.queue) ? scr.gifts.queue : [];
  const requests = [];
  const sr = scr.songRequests || {};
  if (sr.now) requests.push(sr.now);
  if (Array.isArray(sr.queue)) {
    for (const r of sr.queue) {
      if (!r) continue;
      if (sr.now && String(r.id) === String(sr.now.id)) continue;
      requests.push(r);
    }
  }
  if (!gifts.length && !requests.length) return;
  let added = false;
  for (const g of gifts) if (upsertHomeDynItem(normalizeHomeDynItem('gift', g))) added = true;
  for (const r of requests) if (upsertHomeDynItem(normalizeHomeDynItem('song', r))) added = true;
  if (added) renderHomeDynWindow();
  if (!$('homeDynModal')?.hidden) renderHomeDynModal();
}

function openHomeDynModal() {
  const modal = $('homeDynModal');
  if (!modal) return;
  renderHomeDynModal();
  modal.hidden = false;
}

function closeHomeDynModal() {
  const modal = $('homeDynModal');
  if (modal) modal.hidden = true;
}

function initHomeDynamics() {
  const win = $('homeDynWindow');
  if (win && !win.dataset.bound) {
    win.dataset.bound = '1';
    win.addEventListener('click', openHomeDynModal);
    win.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openHomeDynModal(); }
    });
  }
  if (!homeDynModalBound) {
    homeDynModalBound = true;
    const modal = $('homeDynModal');
    if (modal) {
      modal.addEventListener('click', e => { if (e.target === modal) closeHomeDynModal(); });
    }
    const close = $('homeDynClose');
    if (close) close.addEventListener('click', closeHomeDynModal);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') closeHomeDynModal();
    });
  }
  if (!homeDynRotateTimer) {
    homeDynRotateTimer = setInterval(() => {
      if (document.hidden) return;
      const list = homeDynSorted();
      if (list.length <= 1) return;
      homeDynIndex = (homeDynIndex + 1) % list.length;
      renderHomeDynWindow();
    }, 3200);
  }
  renderHomeDynWindow();
}

/* ---------- 首页活动弹窗（后台配置图片 / 按钮文本 / 软件内跳转页面） ---------- */
let activityPopupData = null;
let activityPopupLoaded = false;
let activityPopupBound = false;
const ACTIVITY_POPUP_SEEN_KEY = 'lyriclab.activityPopup.seen.v1';

function activityPopupToday() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function activityPopupFingerprint(a) {
  const raw = [a.title || '', a.image || '', a.buttonText || '', a.link || '', a.frequency || ''].join('|');
  let h = 0;
  for (let i = 0; i < raw.length; i++) h = ((h << 5) - h + raw.charCodeAt(i)) | 0;
  return 'sig_' + (h >>> 0).toString(36) + '_' + raw.length;
}

function readActivityPopupSeen() {
  try {
    const raw = localStorage.getItem(ACTIVITY_POPUP_SEEN_KEY);
    const obj = raw ? JSON.parse(raw) : null;
    return obj && typeof obj === 'object' ? obj : {};
  } catch { return {}; }
}

function shouldShowActivityPopup(a) {
  const freq = ['always', 'daily', 'once'].includes(a && a.frequency) ? a.frequency : 'always';
  if (freq === 'always') return { show: true, freq };
  const sig = activityPopupFingerprint(a || {});
  const today = activityPopupToday();
  const seen = readActivityPopupSeen();
  if (freq === 'once' && seen.onceSig === sig) return { show: false, freq, sig, today };
  if (freq === 'daily' && seen.dailySig === sig && seen.dailyDate === today) return { show: false, freq, sig, today };
  return { show: true, freq, sig, today };
}

function markActivityPopupShown(a, decision) {
  if (!decision || decision.freq === 'always') return;
  const seen = readActivityPopupSeen();
  if (decision.freq === 'once') {
    seen.onceSig = decision.sig;
    seen.onceAt = Date.now();
  } else if (decision.freq === 'daily') {
    seen.dailySig = decision.sig;
    seen.dailyDate = decision.today;
    seen.dailyAt = Date.now();
  }
  try { localStorage.setItem(ACTIVITY_POPUP_SEEN_KEY, JSON.stringify(seen)); } catch {}
}

function closeActivityPopup() {
  const modal = $('activityPopupModal');
  if (modal) modal.hidden = true;
}

function openActivityPopupLink(link) {
  const href = String(link || '').trim();
  if (!href) return;
  closeActivityPopup();
  if (/^https?:\/\//i.test(href)) {
    try { window.open(href, '_blank', 'noopener'); } catch { location.href = href; }
    return;
  }
  if (typeof window.yinshuOpenView === 'function') {
    try { window.yinshuOpenView(href); return; } catch {}
  }
  location.href = href;
}

function initActivityPopup() {
  if (activityPopupBound) return;
  activityPopupBound = true;
  const modal = $('activityPopupModal');
  if (modal) {
    modal.addEventListener('click', e => { if (e.target === modal) closeActivityPopup(); });
  }
  const close = $('activityPopupClose');
  if (close) close.addEventListener('click', closeActivityPopup);
  const btn = $('activityPopupBtn');
  if (btn) btn.addEventListener('click', () => openActivityPopupLink(activityPopupData && activityPopupData.link));
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeActivityPopup();
  });
}

async function loadActivityPopup() {
  if (activityPopupLoaded) return;
  activityPopupLoaded = true;
  try {
    const r = await api('/api/activity/popup');
    const a = r && r.ok && r.activity ? r.activity : null;
    if (!a || !a.enabled) return;
    const title = String(a.title || '').trim() || '限时活动';
    const image = String(a.image || '').trim();
    const buttonText = String(a.buttonText || '').trim() || '立即参与';
    const link = String(a.link || '').trim() || '/invite.html';
    const frequency = ['always', 'daily', 'once'].includes(String(a.frequency || '')) ? String(a.frequency) : 'always';
    // 启用但没有任何活动内容时不打扰用户
    if (!image && !String(a.title || '').trim()) return;
    const popupData = { title, image, buttonText, link, frequency };
    const decision = shouldShowActivityPopup(popupData);
    if (!decision.show) return;
    activityPopupData = popupData;
    const titleEl = $('activityPopupTitle');
    if (titleEl) { titleEl.textContent = title; titleEl.hidden = false; }
    const wrap = $('activityPopupImgWrap');
    const img = $('activityPopupImage');
    if (image) {
      if (img) { img.src = image; img.alt = title; }
      if (wrap) wrap.hidden = false;
    } else {
      if (img) img.removeAttribute('src');
      if (wrap) wrap.hidden = true;
    }
    const desc = $('activityPopupDesc');
    if (desc) {
      desc.textContent = image ? '' : '点击下方按钮立即参与活动';
      desc.hidden = !!image;
    }
    const btn = $('activityPopupBtn');
    if (btn) btn.textContent = buttonText;
    const modal = $('activityPopupModal');
    if (modal) {
      modal.hidden = false;
      markActivityPopupShown(popupData, decision);
    }
  } catch {}
}

/* ---------- 「没找到这首歌的音频文件」提示：顶栏「正在播放」后面那条可点击徽标 ---------- */
function syncNoFileHintTop() {
  const btn = $('noFileHintTop');
  if (!btn) return;
  let h = null;
  try { h = window.TrackSync && TrackSync.getNoFileHint ? TrackSync.getNoFileHint() : null; } catch {}
  btn.hidden = !h;
  if (h) btn.title = (h.message || '当前读盘曲目没有文件路径，且未在本地曲库/桌面/音乐目录找到对应音频') + '（点击查看解决方法）';
}
function noteNoFileHint(info) {
  // 把「读盘曲目没有文件路径、本地也找不到音频」的提示挂到当前曲目后面（歌曲同步面板 + 顶栏）
  try {
    if (window.TrackSync && TrackSync.showNoFileHint) TrackSync.showNoFileHint(info || {});
  } catch {}
  try { syncNoFileHintTop(); } catch {}
  const msg = '没找到这首歌的音频文件 · 点曲目后面的黄色提示看解决方法（把音频加入歌曲库后可识别）';
  try { toast(msg); } catch {}
  try { if (window.TrackSync && TrackSync.setStatus) TrackSync.setStatus(msg, 'warn'); } catch {}
}
function clearNoFileHintIfAny() {
  try { if (window.TrackSync && TrackSync.clearNoFileHint) TrackSync.clearNoFileHint(); } catch {}
  try { syncNoFileHintTop(); } catch {}
}
// 自动识别失败时：记下错误详情，让「未识别」chip 后面的「⚠ 查看错误」按钮显示出来
function noteRecogError(info) {
  try { if (window.TrackSync && TrackSync.showRecogError) TrackSync.showRecogError(info || {}); } catch {}
}
function clearRecogErrorIfAny() {
  try { if (window.TrackSync && TrackSync.clearRecogError) TrackSync.clearRecogError(); } catch {}
}
if (typeof document !== 'undefined') {
  document.addEventListener('click', e => {
    const b = e.target && e.target.closest ? e.target.closest('#noFileHintTop') : null;
    if (!b) return;
    e.preventDefault();
    try { if (window.TrackSync && TrackSync.openNoFileHelp) TrackSync.openNoFileHelp(); } catch {}
  });
}

async function refreshLive() {
  try {
    let r;
    if (__sseLive) { r = Object.assign({ ok: true }, __sseLive); __sseLive = null; }
    else r = await api('/api/live');
    lastLivePayload = r;
    lastLiveServerNow = Number(r.serverNow) || Date.now();

    // 手动锁定但选中的软件已退出/断开 → 解除锁定，按当前运行的软件自动切换
    let selectedState = r[liveSource] || {};
    if (!liveSourceAuto && !(selectedState.running || selectedState.connected)) {
      clearManualLiveSource();
      const alt = autoDetectSource(r);
      if (alt) {
        setLiveSource(alt, false);
        if ($('historySource')) $('historySource').textContent = sourceLabel(alt);
      }
    }
    // 自动识别当前打开的软件
    if (liveSourceAuto) {
      const detected = autoDetectSource(r);
      if (detected && detected !== liveSource) {
        setLiveSource(detected, false);
        if ($('historySource')) $('historySource').textContent = sourceLabel(detected);
      }
    }
    const s = r[liveSource] || {};
    const liveConnected = !!s.connected;
    const sourceChanged = !!liveUiSource && liveUiSource !== liveSource;
    const liveLost = liveWasConnected && !liveConnected;

    // 切换软件或软件退出：清空前端上一次的曲目去重 key、预览歌词与旧绑定展示
    if (sourceChanged || liveLost) {
      trackAutoLastKey = '';
      musicBoundLastKey = '';
      lastFollowKey = '';
      lastLiveSnapshot = null;
      clearPreviewLyricsForMusic();
    }
    liveUiSource = liveSource;
    liveWasConnected = liveConnected;

    if (liveConnected || s.running) autoConnectIfNeeded(liveSource, r);
    else if (autoConnectedSource === liveSource) autoConnectedSource = '';
    connected = liveConnected;
    renderSourceLights(r);

    if (!liveConnected) {
      liveMinimizedNotified = false;
      if ($('statusConn')) $('statusConn').textContent = (s && s.connection && s.connection.text) || '未连接';
      if ($('seratoTrack')) $('seratoTrack').textContent = '';
      syncNoFileHintTop();
      renderDeck({ connected: false });
      liveTrackInfo = { current: null, next: null };
      lastLiveSnapshot = s;
      if (typeof renderTickerPreview === 'function') renderTickerPreview($('previewTicker'));
      if (window.TrackSync && TrackSync.onLiveState) TrackSync.onLiveState(s);
      if (screenQueue.mode === 'music') handleMusicBoundTrack(s);
      return;
    }

    // 无论 liveSource 选的是哪个，只要对方有 deck 位置就用于预览/大屏歌词时钟校准
    if (!(s && s.deck && s.deck.ready) && r.rekordbox && r.rekordbox.connected && r.rekordbox.deck && r.rekordbox.deck.ready) s.deck = r.rekordbox.deck;
    if ($('statusConn')) $('statusConn').textContent = `${sourceLabel(liveSource)} 已连接`;
    const liveTrack = getLiveTrackFromState(s);
    const track = liveTrack ? [liveTrack.artist, liveTrack.title].filter(Boolean).join(' - ') : '';
    $('seratoTrack').textContent = track ? `正在播放：${track}` : '';
    if (liveSource === 'rekordbox' && s.running) {
      let hint = '';
      if (s.minimized) hint = s.windowEmptyTip || 'rekordbox 窗口已最小化，无法实时读取曲目；请恢复窗口，恢复后会自动继续同步';
      else if (s.windowEmpty && !track) hint = s.windowEmptyTip || 'rekordbox 窗口未就绪，暂时无法读取曲目';
      else if (s.permissionHint && !track) hint = s.permissionTip || '未读到曲目：请在系统设置中允许本软件读取读盘软件界面';
      else if (s.scanError) hint = '正在重新检测 rekordbox…';
      else if (!track && s.probeStatus === 'pending') hint = '正在读取曲目…';
      if (hint) {
        $('seratoTrack').textContent = track ? `正在播放：${track} · ⚠ ${hint}` : `⚠ ${hint}`;
        if (s.minimized && !liveMinimizedNotified) {
          liveMinimizedNotified = true;
          toast('⚠ ' + hint);
        }
      } else {
        $('seratoTrack').textContent = track ? `正在播放：${track}` : 'rekordbox 已运行，等待播放歌曲';
      }
      if (!s.minimized) liveMinimizedNotified = false;
    }
    syncNoFileHintTop();
    renderDeck(s);
    ensureDeckPreparations(s);
    const remote = s && s.remote;
    const decks = (remote && remote.connected && Array.isArray(remote.decks) ? remote.decks : []).filter(x => x && x.valid && x.title);
    const cur = decks.find(x => remote.deck && x.title === remote.deck.title && x.artist === remote.deck.artist) || decks[0] || null;
    const next = decks.find(x => x !== cur && x.title !== (cur && cur.title)) || null;
    liveTrackInfo = { current: cur, next };
    lastLiveSnapshot = s;
    if (typeof renderTickerPreview === 'function') renderTickerPreview($('previewTicker'));
    pushRemotePlayhead(s);
    if (window.TrackSync && TrackSync.onLiveState) TrackSync.onLiveState(s);
    if (screenQueue.mode === 'music') handleMusicBoundTrack(s);
    else if (hasPaidRecognizeResume()) {
      // 充值后待恢复：非音乐素材模式统一交给 TrackSync 按当前曲目继续识别，避免重复提交扣费
    } else if (window.TrackSync && TrackSync.wantsAutoFollow) {
      if (TrackSync.wantsAutoFollow() && !(TrackSync.getState && TrackSync.getState().manual)) handleTrackAutoFollow(s);
    } else if ($('autoFollow') && $('autoFollow').checked && track) followTrack(s);
  } catch {}
}

async function seratoConnectAction() {
  const st = (lastLivePayload && lastLivePayload.serato) || {};
  const conn = st.connection || {};
  const useReconnect = conn.phase === 'waiting-activate' || conn.phase === 'reconnecting' || conn.phase === 'failed';
  try {
    const r = await api('/api/serato/' + (useReconnect ? 'reconnect' : 'connect'), { method: 'POST' });
    const c = (r && r.serato && r.serato.connection) || {};
    if (r && r.serato && r.serato.connected) toast('已连接 Serato');
    else if (c.phase === 'waiting-activate') toast(c.reason || '请在 Serato 的 External Control 激活 YINSHU');
    else if (c.phase === 'stopped') toast(c.reason || '已停止 Serato 跟随');
    else if (r && r.ok) toast(c.reason || c.text || '已启动 Serato 连接');
    else toast((r && r.error) || c.reason || '连接失败');
  } catch (e) {
    toast(e.message || '连接 Serato 失败');
  }
  await refreshLive();
}

document.querySelectorAll('.srcBtn').forEach(b => b.addEventListener('click', async () => {
  const kind = b.dataset.source || 'serato';
  const st = (lastLivePayload && lastLivePayload[kind]) || {};
  const conn = st.connection || {};
  // 未连接时，顶部按钮作为「连接 / 重连」入口；已连接时继续用于手动锁定音源
  if (!st.connected && (kind === 'serato' || conn.phase === 'waiting-activate' || conn.phase === 'reconnecting' || conn.phase === 'failed')) {
    await seratoConnectAction();
    return;
  }
  if (!(st.running || st.connected)) {
    const active = autoDetectSource(lastLivePayload);
    if (active && active !== kind) {
      clearManualLiveSource();
      setLiveSource(active, false);
      toast(sourceLabel(kind) + ' 未运行，已自动保持 ' + sourceLabel(active));
      refreshLive();
      loadHistory();
      return;
    }
    toast(sourceLabel(kind) + ' 未运行');
    refreshLive();
    return;
  }
  setLiveSource(kind, true);
  autoConnectedSource = '';
  connected = false;
  refreshLive();
  loadHistory();
}));

async function selectDeck(index) {
  try {
    const r = await api('/api/serato/remote/' + (index == null ? 'auto' : 'select'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: index == null ? '{}' : JSON.stringify({ index })
    });
    if (!r.ok) throw new Error(r.error || '切换失败');
    $('followState').textContent = index == null ? 'Deck：自动选择' : 'Deck：手动锁定 ' + 'AB'[index];
    await refreshLive();
  } catch (e) { toast(e.message); }
}

$('deckA').addEventListener('click', () => selectDeck(0));
$('deckB').addEventListener('click', () => selectDeck(1));
$('deckAuto').addEventListener('click', () => selectDeck(null));



let stageWin = null;
function openStage() {
  const d = selectedDisplay || (screenDetails && screenDetails.currentScreen) || null;
  let features = 'popup=yes,width=1280,height=720';
  if (d) {
    const w = Math.max(640, Math.round(d.availWidth || 1280));
    const h = Math.max(360, Math.round(d.availHeight || 720));
    const left = Math.round(d.availLeft || 0);
    const top = Math.round(d.availTop || 0);
    features = `popup=yes,width=${w},height=${h},left=${left},top=${top}`;
  }
  if (!stageWin || stageWin.closed) {
    stageWin = window.open('/stage', 'yinshu-stage', features);
  } else {
    try {
      if (d) {
        const w = Math.max(640, Math.round(d.availWidth || 1280));
        const h = Math.max(360, Math.round(d.availHeight || 720));
        stageWin.moveTo(Math.round(d.availLeft || 0), Math.round(d.availTop || 0));
        stageWin.resizeTo(w, h);
      }
    } catch {}
  }
  if (stageWin) { try { stageWin.focus(); } catch {} }
  setTimeout(sendStageSnapshot, 350);
  setTimeout(sendStageSnapshot, 1100);
  setTimeout(sendStageSnapshot, 2200);
}
if ($('btnOpenStage')) $('btnOpenStage').addEventListener('click', openStage);
$('autoFollow').addEventListener('change', () => {
  lastFollowKey = '';
  $('followState').textContent = $('autoFollow').checked ? '自动跟随：待命' : '自动跟随：已关闭';
  if ($('autoFollow').checked) refreshLive();
});
if ($('btnOpenStage2')) $('btnOpenStage2').addEventListener('click', openStage);

/* ---------- 大屏互动：欢迎词 / 大屏祝福 / 动感相册（对齐源软件，预览与大屏同源渲染） ---------- */
const WS_KEY = 'lyriclab.welcome.settings.v1';
const WS_MOTIONS = { still: '直接出现', slide: '滑入后停留', fade: '淡入后停留', right: '从左向右滚动', left: '从右向左滚动', down: '从上向下', up: '从下向上' };
const WS_DEFAULTS = { text: '欢迎来到我的现场\n扫码点歌 · 今晚一起嗨', font: 'PingFang SC', size: 88, color: '#ffd576', motion: 'still', duration: 25, interval: 30, y: 50, displayMode: 'legacy', segmentSeconds: 10, video: '' };
const BL_CUSTOM_KEY = 'lyriclab.customBlessingTemplates.v1';
const BL_TEMPLATES = window.FanyuBlessingTemplates || { items: [], fields: () => [], fill: (item) => item.text || '' };
const BL_FIELD_INPUTS = [
  ['姓', 'blFieldXing'], ['称呼', 'blFieldCheng'], ['地点', 'blFieldPlace'], ['年份', 'blFieldYear'], ['年龄', 'blFieldAge']
];
const PHOTO_SIZE_SCALE = { normal: 1, large: 1.25, xlarge: 1.45, full: 1.65 };

let screenState = null;
let draftPhotos = [];
let interactTab = 'welcome';
let photoUploading = false;
let alManageMode = false;
let alSelected = new Set();
let wsPreviewStart = performance.now();
let blDraftStart = performance.now();
let alDraftStart = performance.now();
let lastChipAt = 0;
let wsLiveTimer = 0;
let blLiveTimer = 0;
let alLiveTimer = 0;
let blCustomTemplates = [];
let blDeleteConfirmId = '';
let blDeleteConfirmTimer = 0;
let blPanelQrLoaded = false;

const photoCache = new Map();
const wsAnnOff = document.createElement('canvas');
wsAnnOff.width = 960; wsAnnOff.height = 540;

function clampNum(v, min, max, fb) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fb;
  return Math.max(min, Math.min(max, n));
}
function blankScreen() {
  return {
    welcome: { show: false, text: '', sub: '', startedAt: 0, repeat: false, settings: null },
    blessing: { show: false, mode: 'custom', startedAt: 0, repeat: false, order: 'above', text: '', settings: null, photoSettings: null, photos: [], album: null },
    blackout: false, brightness: 100, blessings: []
  };
}
function normalizeScreenState(raw) {
  const base = blankScreen();
  const s = raw || {};
  const w = Object.assign({}, base.welcome, s.welcome || {});
  if (w.show && !(Number(w.startedAt) > 0)) w.startedAt = Date.now();
  const b = Object.assign({}, base.blessing, s.blessing || {});
  b.photos = Array.isArray(b.photos) ? b.photos.slice(0, 20) : [];
  if (b.show && !(Number(b.startedAt) > 0)) b.startedAt = Date.now();
  return Object.assign({}, s, { welcome: w, blessing: b });
}
function normalizeWelcomeFromScreen(w) {
  const raw = Object.assign({}, WS_DEFAULTS, (w && w.settings) || {});
  if (w && w.text != null && (!w.settings || w.settings.text == null)) raw.text = w.text;
  if (w && w.settings && w.settings.text != null) raw.text = w.settings.text;
  return {
    text: String(raw.text == null ? '' : raw.text).replace(/\r\n?/g, '\n').slice(0, 280),
    font: FONT_STACK[raw.font] ? raw.font : 'PingFang SC',
    size: clampNum(raw.size, 32, 160, 88),
    color: /^#[0-9a-f]{6}$/i.test(String(raw.color || '')) ? raw.color : '#ffd576',
    motion: Object.prototype.hasOwnProperty.call(WS_MOTIONS, raw.motion) ? raw.motion : 'still',
    duration: clampNum(raw.duration, 0, 120, 25),
    interval: clampNum(raw.interval, 10, 600, 30),
    y: clampNum(raw.y, 10, 90, 50),
    displayMode: raw.displayMode === 'segments' ? 'segments' : 'legacy',
    segmentSeconds: clampNum(raw.segmentSeconds, 1, 600, 10),
    video: String(raw.video == null ? '' : raw.video).slice(0, 400)
  };
}
function normalizeBlessingSettings(raw) {
  const base = { text: '', font: 'PingFang SC', size: 88, color: '#ffd576', motion: 'fade', duration: 30, interval: 30, x: 50, y: 30, width: 88 };
  const m = Object.assign({}, base, raw || {});
  m.text = String(m.text == null ? '' : m.text).replace(/\r\n?/g, '\n').slice(0, 280);
  if (!['PingFang SC', 'Microsoft YaHei', 'SimHei', 'sans-serif', 'serif'].includes(m.font)) m.font = 'PingFang SC';
  if (!/^#[0-9a-f]{6}$/i.test(String(m.color || ''))) m.color = '#ffd576';
  if (!window.FanyuBlessing || !FanyuBlessing.motions[m.motion]) m.motion = 'fade';
  m.size = clampNum(m.size, 32, 160, 88);
  m.duration = clampNum(m.duration, 0, 120, 30);
  if (m.duration !== 0 && m.duration < 3) m.duration = 3;
  m.interval = clampNum(m.interval, 10, 600, 30);
  m.x = clampNum(m.x, 0, 100, 50);
  m.y = clampNum(m.y, 10, 90, 30);
  m.width = clampNum(m.width, 10, 96, 88);
  return m;
}
function normalizePhotoSettings(raw) {
  const base = { motion: 'polaroid', interval: 5, transition: 0.85, x: 50, y: 50, width: 52, height: 64, frame: true, rounded: true, shadow: true, fit: 'contain' };
  const m = Object.assign({}, base, raw || {});
  if (!window.FanyuPhotoLayer || !FanyuPhotoLayer.motions[m.motion]) m.motion = 'polaroid';
  m.interval = clampNum(m.interval, 2, 60, 5);
  m.transition = clampNum(m.transition, 0.1, 2, 0.85);
  if (m.transition > m.interval / 2) m.transition = Math.max(0.1, m.interval / 2);
  m.x = clampNum(m.x, 0, 100, 50);
  m.y = clampNum(m.y, 0, 100, 50);
  m.width = clampNum(m.width, 10, 96, 52);
  m.height = clampNum(m.height, 10, 90, 64);
  m.fit = m.fit === 'cover' ? 'cover' : 'contain';
  return m;
}
function photoUrl(id) { return '/api/screen/photos/' + encodeURIComponent(id); }
function getPhotoImage(photo) {
  if (!photo || !photo.id) return null;
  let rec = photoCache.get(photo.id);
  if (rec) return rec;
  const img = new Image();
  rec = { img, ready: false, loading: true };
  img.onload = () => { rec.ready = true; rec.loading = false; };
  img.onerror = () => { rec.loading = false; };
  img.src = photoUrl(photo.id);
  photoCache.set(photo.id, rec);
  return rec;
}
function photoImageList(photos) {
  const out = [];
  (photos || []).forEach(p => {
    const rec = getPhotoImage(p);
    if (rec && rec.ready) out.push({ name: p.name || '', image: rec.img });
  });
  return out;
}
function albumElapsedSec(b, now) {
  const a = (b && b.album) || {};
  const base = Number(a.baseElapsed) || 0;
  const run = a.paused ? 0 : Math.max(0, (Number(now) || Date.now()) - (Number(a.anchor) || (Number(now) || Date.now()))) / 1000;
  const offset = Number(a.offset) || 0;
  const interval = Math.max(2, Number(b && b.photoSettings && b.photoSettings.interval) || 4);
  return base + run + offset * interval;
}
function albumExpired(b, now) {
  if (!b || b.mode !== 'album' || !b.show || b.repeat) return false;
  const dur = Number(b.settings && b.settings.duration);
  if (!(dur > 0)) return false;
  return albumElapsedSec(b, now) >= dur;
}
function welcomePhaseOf(welcome, now) {
  if (!welcome || !welcome.show || !window.FanyuAnnouncement) return { visible: false, remaining: 0 };
  try {
    return FanyuAnnouncement.phase({ active: { settings: normalizeWelcomeFromScreen(welcome), startedAt: Number(welcome.startedAt) || now, repeat: !!welcome.repeat } }, now);
  } catch { return { visible: false, remaining: 0 }; }
}
function isBlessingVisible(b, now) {
  if (!b || !b.show) return false;
  if (b.mode === 'album') return !albumExpired(b, now);
  const settings = normalizeBlessingSettings(Object.assign({}, b.settings || {}, { text: b.text != null && !(b.settings && b.settings.text) ? b.text : (b.settings && b.settings.text) || b.text || '' }));
  if (!settings.text) return true;
  try {
    return FanyuBlessing.phase({ active: { settings, startedAt: Number(b.startedAt) || now, repeat: !!b.repeat } }, now).visible;
  } catch { return true; }
}

/* ---------- 预览画布渲染（与源软件 live-announcement / overlay-compositor 同源） ---------- */
function paintDraftBg(ctx, W, H) {
  ctx.clearRect(0, 0, W, H);
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#081120'); bg.addColorStop(0.52, '#0b0b1b'); bg.addColorStop(1, '#150a25');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
}
function paintWelcomeLive(canvas, welcome, now) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  if (!welcome || !welcome.show || !window.FanyuAnnouncement) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    return;
  }
  try {
    const settings = normalizeWelcomeFromScreen(welcome);
    if (!settings.text) { ctx.clearRect(0, 0, canvas.width, canvas.height); return; }
    FanyuAnnouncement.paint(canvas, { active: { settings, startedAt: Number(welcome.startedAt) || now, repeat: !!welcome.repeat } }, now);
  } catch (e) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
}
function paintBlessingLive(canvas, blessing, now) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!blessing || !blessing.show || !window.FanyuPhotoLayer || !window.FanyuBlessing) return;
  const W = canvas.width, H = canvas.height;
  ctx.save();
  ctx.scale(W / 1920, H / 1080);
  try {
    if (blessing.mode === 'album') {
      if (albumExpired(blessing, now)) { ctx.restore(); return; }
      const imgs = photoImageList(blessing.photos);
      if (imgs.length) {
        const ps = normalizePhotoSettings(blessing.photoSettings);
        FanyuPhotoLayer.paint(ctx, imgs, ps, albumElapsedSec(blessing, now));
      }
    } else {
      const text = (blessing.settings && blessing.settings.text) || blessing.text || '';
      const bs = normalizeBlessingSettings(Object.assign({}, blessing.settings || {}, { text }));
      const startedAt = Number(blessing.startedAt) || now;
      const repeat = !!blessing.repeat;
      let timing = { visible: true, elapsed: 0 };
      if (bs.text) {
        timing = FanyuBlessing.phase({ active: { settings: bs, startedAt, repeat } }, now);
        if (!timing.visible) { ctx.restore(); return; }
      }
      const imgs = photoImageList(blessing.photos);
      if (imgs.length) {
        const ps = normalizePhotoSettings(blessing.photoSettings);
        FanyuPhotoLayer.paint(ctx, imgs, ps, timing.elapsed);
      }
      if (bs.text) FanyuBlessing.paint(ctx, { active: { settings: bs, startedAt, repeat } }, now);
    }
  } catch (e) {}
  ctx.restore();
}
function wsSafeDraftSettings(nowPerf) {
  const raw = wsPreviewValues();
  if (raw.displayMode === 'segments') {
    return { settings: Object.assign({}, raw, { duration: 0 }), startedAt: wsPreviewStart, repeat: true };
  }
  const cyc = Math.max(3, Math.min(120, raw.duration > 0 ? raw.duration : 8));
  const elapsed = Math.max(0, nowPerf - wsPreviewStart) % (cyc * 1000);
  return { settings: Object.assign({}, raw, { duration: cyc, interval: cyc }), startedAt: nowPerf - elapsed, repeat: true };
}
function welcomeVideoSrc(idOrUrl) {
  const v = String(idOrUrl || '').trim();
  if (!v) return '';
  if (/^(https?:|\/)/i.test(v)) return v;
  return materialFileUrl(v, true);
}
function syncWelcomePreviewVideo() {
  const v = $('wsVideoPreview');
  const sel = $('wsVideo');
  if (!v) return;
  const want = welcomeVideoSrc(sel ? sel.value : '');
  v.hidden = true;
  if (!want) {
    try { v.pause(); } catch {}
    if (v.getAttribute('data-src') !== '') { v.removeAttribute('src'); v.setAttribute('data-src', ''); try { v.load(); } catch {} }
    return;
  }
  if (v.getAttribute('data-src') !== want) {
    v.setAttribute('data-src', want);
    v.src = want;
    v.muted = true; v.loop = true; v.playsInline = true;
    try { v.play().catch(() => {}); } catch {}
  } else if (v.paused) {
    try { v.play().catch(() => {}); } catch {}
  }
}
function fillWelcomeVideoOptions() {
  const sel = $('wsVideo');
  if (!sel) return;
  const cur = sel.value || wsSettings.video || '';
  const list = (typeof getAvailableVideoMaterials === 'function') ? getAvailableVideoMaterials() : [];
  sel.innerHTML = '<option value="">不使用视频背景（纯色背景）</option>' + list.map(m => `<option value="${String(m.id).replace(/"/g, '&quot;')}">${String(m.title || m.id).replace(/[<>&]/g, '')}</option>`).join('');
  if (cur && ![...sel.options].some(o => o.value === cur)) {
    const opt = document.createElement('option'); opt.value = cur; opt.textContent = '已保存视频背景'; sel.appendChild(opt);
  }
  sel.value = cur;
  try { syncWelcomePreviewVideo(); } catch {}
}
function paintWelcomeDraft(canvas, nowPerf) {
  if (!canvas || !window.FanyuAnnouncement) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  if (wsAnnOff.width !== canvas.width || wsAnnOff.height !== canvas.height) {
    wsAnnOff.width = canvas.width; wsAnnOff.height = canvas.height;
  }
  const wv = $('wsVideoPreview');
  let paintedVideo = false;
  if (wv && wv.readyState >= 2 && wv.videoWidth > 0) {
    try {
      const W = canvas.width, H = canvas.height;
      const vr = wv.videoWidth / wv.videoHeight, cr = W / H;
      let dw = W, dh = H, dx = 0, dy = 0;
      if (vr > cr) { dw = W * cr / vr; dx = (W - dw) / 2; } else { dh = H * vr / cr; dy = (H - dh) / 2; }
      ctx.save(); ctx.fillStyle = '#05070d'; ctx.fillRect(0, 0, W, H); ctx.drawImage(wv, dx, dy, dw, dh); ctx.restore();
      paintedVideo = true;
    } catch (e) { paintedVideo = false; }
  }
  if (!paintedVideo) paintDraftBg(ctx, canvas.width, canvas.height);
  try {
    const cfg = wsSafeDraftSettings(nowPerf);
    const settings = normalizeWelcomeFromScreen({ settings: cfg.settings });
    settings.text = cfg.settings.text || '请输入播报文字';
    FanyuAnnouncement.paint(wsAnnOff, { active: { settings, startedAt: cfg.startedAt, repeat: cfg.repeat } }, nowPerf);
    ctx.drawImage(wsAnnOff, 0, 0);
  } catch (e) {}
}
function paintBlessingDraft(nowPerf) {
  const cv = $('blPreview');
  if (!cv) return;
  const ctx = cv.getContext('2d');
  paintDraftBg(ctx, cv.width, cv.height);
  const f = blReadForm();
  const imgs = photoImageList(draftPhotos);
  if (!imgs.length && !f.text) {
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,.38)';
    ctx.font = '600 26px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('填写祝福词或选择照片后预览', cv.width / 2, cv.height / 2);
    ctx.restore();
    return;
  }
  if (!window.FanyuBlessing || !window.FanyuPhotoLayer) return;
  const elapsed = Math.max(0, nowPerf - blDraftStart);
  const ctx2 = cv.getContext('2d');
  ctx2.save();
  ctx2.scale(cv.width / 1920, cv.height / 1080);
  try {
    if (imgs.length) FanyuPhotoLayer.paint(ctx2, imgs, normalizePhotoSettings(f.photoSettings), elapsed / 1000);
    if (f.text) {
      const bs = normalizeBlessingSettings(Object.assign({}, f.settings, { text: f.text, duration: 0 }));
      FanyuBlessing.paint(ctx2, { active: { settings: bs, startedAt: nowPerf - (elapsed % 6000), repeat: true } }, nowPerf);
    }
  } catch (e) {}
  ctx2.restore();
}
function paintAlbumDraft(nowPerf) {
  const cv = $('alPreview');
  if (!cv) return;
  const ctx = cv.getContext('2d');
  paintDraftBg(ctx, cv.width, cv.height);
  const imgs = photoImageList(draftPhotos);
  if (!imgs.length) {
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,.38)';
    ctx.font = '600 26px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('选择照片后预览动感相册', cv.width / 2, cv.height / 2);
    ctx.restore();
    return;
  }
  if (!window.FanyuPhotoLayer) return;
  const f = alReadForm();
  const elapsed = Math.max(0, nowPerf - alDraftStart) / 1000;
  const ctx2 = cv.getContext('2d');
  ctx2.save();
  ctx2.scale(cv.width / 1920, cv.height / 1080);
  try { FanyuPhotoLayer.paint(ctx2, imgs, f.photoSettings, elapsed); } catch (e) {}
  ctx2.restore();
}
function clearCanvas(canvas) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
}

/* ---------- 状态同步 / 预览循环 / 页签 ---------- */
function syncStageWelcome() {
  if (!screenState || !screenState.welcome) return;
  const w = screenState.welcome;
  syncStage({ type: 'welcome', show: !!w.show, text: w.text || '', settings: w.settings || null, startedAt: w.startedAt || 0, repeat: !!w.repeat, updatedAt: (screenState && screenState.updatedAt) || 0 });
}
function syncStageBlessing() {
  if (!screenState) return;
  syncStage({ type: 'blessing', blessing: screenState.blessing || null, updatedAt: (screenState && screenState.updatedAt) || 0 });
}
function syncStageOverlay() { syncStageWelcome(); syncStageBlessing(); }

function __setChipText(id, text) {
  const el = $(id);
  if (!el || el.textContent === text) return;
  el.textContent = text;
}
function __setChipOn(el, on) {
  if (!el) return;
  const want = !!on;
  if (el.classList.contains('on') !== want) el.classList.toggle('on', want);
}
function updateScreenChips() {
  if (!screenState) return;
  const now = Date.now();
  const w = screenState.welcome || {};
  let label = '暖场未展示', on = false;
  if (w.show) {
    const ph = welcomePhaseOf(w, now);
    if (ph.visible) { label = '暖场正在展示'; on = true; }
    else if (w.repeat) label = '循环中 · ' + Math.max(0, Math.ceil(ph.remaining || 0)) + '秒后再次展示';
  }
  wsSetStateLabel(label, on);
  const b = screenState.blessing || {};
  const blVisible = isBlessingVisible(b, now);
  const blChip = $('blStateChip');
  if (blChip) {
    const txt = blVisible ? (b.mode === 'album' ? '相册正在上屏' : '祝福正在展示') : (b.album && b.album.paused ? '相册已暂停' : '祝福未展示');
    if (blChip.textContent !== txt) blChip.textContent = txt;
    __setChipOn(blChip, blVisible);
  }
  const alChip = $('alStateChip');
  if (alChip) {
    const alOn = !!(b.show && b.mode === 'album' && !albumExpired(b, now));
    const txt = alOn ? (b.album && b.album.paused ? '相册已暂停' : '相册正在展示') : '相册未展示';
    if (alChip.textContent !== txt) alChip.textContent = txt;
    __setChipOn(alChip, alOn);
  }
  __setChipText('blConnChip', '大屏状态已同步');
  if ($('blConnChip')) __setChipOn($('blConnChip'), true);
  __setChipText('alPause', (b.album && b.album.paused) ? '继续' : '暂停');
  __setChipText('blBlackout', black ? '恢复画面' : '黑场');
}
function setBlStatus(text, isError) {
  const el = $('blStatus');
  if (!el) return;
  if (text != null) el.textContent = text;
  el.style.color = isError ? '#fca5a5' : '';
}
function setAlStatus(text, isError) {
  const el = $('alStatus');
  if (!el) return;
  if (text != null) el.textContent = text;
  el.style.color = isError ? '#fca5a5' : '';
}
function setBlStatusShell(text) { const el = $('blStatus'); if (el && el.dataset.locked !== '1') el.textContent = text; }
function setAlStatusShell(text) { const el = $('alStatus'); if (el && el.dataset.locked !== '1') el.textContent = text; }

function applyScreenState(raw, opts) {
  if (!raw) return;
  const prevPhotosSig = JSON.stringify((screenState && screenState.blessing && screenState.blessing.photos) || []);
  screenState = normalizeScreenState(raw);
  const photosSig = JSON.stringify(screenState.blessing.photos || []);
  if (!photoUploading && photosSig !== prevPhotosSig) {
    draftPhotos = (screenState.blessing.photos || []).slice();
    renderPhotoThumbs();
  } else if (!photoUploading && !draftPhotos.length && (screenState.blessing.photos || []).length) {
    draftPhotos = screenState.blessing.photos.slice();
    renderPhotoThumbs();
  }
  if (opts && opts.syncWelcomeForm) {
    const w = screenState.welcome;
    if ((w.settings || w.show) && typeof w.text === 'string') {
      const form = normalizeWelcomeFromScreen(w);
      wsSyncForm(form);
      wsSettings = form;
    }
  }
  updateScreenChips();
  try { syncHomeDynamicsFromScreen(screenState); } catch {}
  try { paintHomeStageSwitches(); } catch {}
}

function setInteractTab(name) {
  if (!['welcome', 'screen', 'album', 'gift', 'song'].includes(name)) name = 'welcome';
  interactTab = name;
  document.querySelectorAll('.interactTabs [data-interact-tab]').forEach(b => {
    const on = b.dataset.interactTab === name;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  document.querySelectorAll('.interactPane[data-interact-pane]').forEach(p => {
    p.hidden = p.dataset.interactPane !== name;
  });
  if (name === 'screen' && !blPanelQrLoaded) loadPanelQr();
}
window.__openInteractTab = setInteractTab;
document.querySelectorAll('.interactTabs [data-interact-tab]').forEach(b => {
  b.addEventListener('click', () => setInteractTab(b.dataset.interactTab));
});

let overlayPreviewRaf = 0;
let overlayPreviewTimer = 0;
let overlayPreviewLastChipAt = 0;
let overlayPreviewIdleKey = '';
function scheduleOverlayPreview(delayMs) {
  if (overlayPreviewRaf || overlayPreviewTimer || document.hidden) return;
  if (delayMs > 0) {
    overlayPreviewTimer = setTimeout(() => {
      overlayPreviewTimer = 0;
      overlayPreviewRaf = requestAnimationFrame(overlayPreviewLoop);
    }, delayMs);
  } else {
    overlayPreviewRaf = requestAnimationFrame(overlayPreviewLoop);
  }
}
window.__kickOverlayPreview = function () { scheduleOverlayPreview(0); };
function overlayPreviewLoop(nowPerf) {
  overlayPreviewRaf = 0;
  // 页面隐藏时彻底停掉 rAF 与画布预览（回到前台由 visibilitychange 恢复）
  if (document.hidden) return;
  let active = false;
  try {
    const now = Date.now();
    const wcv = $('previewWelcomeCanvas');
    const bcv = $('previewBlessingCanvas');
    const legacyPaint = !previewIframeActive() && !isPreviewLeanNow();
    const welcomeOn = !!(screenState && screenState.welcome && screenState.welcome.show);
    const blessingOn = !!(screenState && screenState.blessing && screenState.blessing.show);
    const panel = document.querySelector('.interactPanel');
    const panelOpen = !!(panel && panel.classList.contains('is-open'));
    // 空闲（无欢迎词/祝福、互动面板未打开）时不跑 60fps rAF：只在状态切换时清一次画布，
    // 随后每 500ms 低频检查；有动画内容/面板打开时保持 60fps 实时绘制，不降低可见流畅度。
    if (black) {
      if (overlayPreviewIdleKey !== 'black') {
        if (wcv) clearCanvas(wcv);
        if (bcv) clearCanvas(bcv);
        overlayPreviewIdleKey = 'black';
      }
    } else if (legacyPaint) {
      if (!welcomeOn && !blessingOn) {
        if (overlayPreviewIdleKey !== 'clear') {
          if (wcv) clearCanvas(wcv);
          if (bcv) clearCanvas(bcv);
          overlayPreviewIdleKey = 'clear';
        }
      } else {
        overlayPreviewIdleKey = 'active';
        active = true;
        try { paintWelcomeLive(wcv, screenState && screenState.welcome, now); } catch (e) { try { document.body.dataset.ovErr = 'welcome:' + e.message; } catch {} }
        try { paintBlessingLive(bcv, screenState && screenState.blessing, now); } catch (e) { try { document.body.dataset.ovErr = 'blessing:' + e.message; } catch {} }
      }
    } else if (overlayPreviewIdleKey !== '') {
      overlayPreviewIdleKey = '';
    }
    if (panelOpen) {
      active = true;
      try {
        if (interactTab === 'welcome' && !$('interactPaneWelcome').hidden) paintWelcomeDraft($('wsPreview'), nowPerf);
        else if (interactTab === 'screen' && !$('interactPaneScreen').hidden) paintBlessingDraft(nowPerf);
        else if (interactTab === 'album' && !$('interactPaneAlbum').hidden) paintAlbumDraft(nowPerf);
      } catch (e) { try { document.body.dataset.ovErr = 'draft:' + e.message; } catch {} }
    }
    if (now - overlayPreviewLastChipAt > (active ? 400 : 1000)) { overlayPreviewLastChipAt = now; updateScreenChips(); }
  } catch (e) { try { document.body.dataset.ovErr = 'loop:' + e.message; } catch {} }
  if (active) scheduleOverlayPreview(0);
  else scheduleOverlayPreview(500);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  scheduleOverlayPreview(0);
});
scheduleOverlayPreview(0);
try {
  if (window.YinshuMemoryGuard) window.YinshuMemoryGuard.onResume(() => scheduleOverlayPreview(0));
} catch {}

/* ---------- 欢迎词（源 live-announcement 面板） ---------- */
function wsValidate(s) {
  if ([...String(s.text || '')].length > 280) throw new Error('欢迎词最多280字');
  if (!FONT_STACK[s.font]) throw new Error('请选择可用字体');
  if (!/^#[0-9a-f]{6}$/i.test(String(s.color || ''))) throw new Error('请选择有效颜色');
  if (!Object.prototype.hasOwnProperty.call(WS_MOTIONS, s.motion)) throw new Error('请选择可用动画');
  if (!['legacy', 'segments'].includes(s.displayMode)) throw new Error('请选择分段居中或原有动画');
  if (!Number.isFinite(s.segmentSeconds) || s.segmentSeconds < 1 || s.segmentSeconds > 600) throw new Error('每段停留时间须为1至600秒');
  if (!Number.isFinite(s.size) || s.size < 32 || s.size > 160) throw new Error('字号须为32至160');
  if (!Number.isFinite(s.duration) || s.duration < 0 || s.duration > 120 || (s.duration !== 0 && s.duration < 3)) throw new Error('展示时长须为3至120秒或一直显示');
  if (!Number.isFinite(s.interval) || s.interval < 10 || s.interval > 600) throw new Error('重复间隔须为10至600秒');
  if (!Number.isFinite(s.y) || s.y < 10 || s.y > 90) throw new Error('上下位置须为10至90%');
  return s;
}
function wsLoadSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(WS_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      const merged = Object.assign({}, WS_DEFAULTS, raw);
      try { return wsValidate(merged); } catch {}
    }
  } catch {}
  return Object.assign({}, WS_DEFAULTS);
}
function wsSaveSettings() {
  try { localStorage.setItem(WS_KEY, JSON.stringify(wsSettings)); } catch {}
}
let wsSettings = wsLoadSettings();
let wsDraftSaved = JSON.stringify(wsSettings);

function wsReadForm() {
  const num = id => Number(($(id) && $(id).value) || 0);
  const raw = {
    text: String(($('wsText') && $('wsText').value) || '').replace(/\r\n?/g, '\n').trim(),
    font: $('wsFont') ? $('wsFont').value : WS_DEFAULTS.font,
    size: num('wsSize'),
    color: $('wsColor') ? $('wsColor').value : WS_DEFAULTS.color,
    motion: $('wsMotion') ? $('wsMotion').value : WS_DEFAULTS.motion,
    duration: num('wsDuration'),
    interval: num('wsInterval'),
    y: num('wsY'),
    displayMode: $('wsDisplayMode') && $('wsDisplayMode').value === 'segments' ? 'segments' : 'legacy',
    segmentSeconds: num('wsSegmentSeconds'),
    video: $('wsVideo') ? String($('wsVideo').value || '').slice(0, 400) : ''
  };
  return wsValidate(raw);
}
function wsPreviewValues() {
  const val = (id, fb) => { const el = $(id); return el && el.value !== '' ? el.value : fb; };
  return {
    text: String(($('wsText') && $('wsText').value) || ''),
    font: val('wsFont', 'PingFang SC'),
    size: Math.max(20, Math.min(180, Number(val('wsSize', 88)) || 88)),
    color: /^#[0-9a-f]{6}$/i.test(String(val('wsColor', '#ffd576'))) ? val('wsColor', '#ffd576') : '#ffd576',
    motion: val('wsMotion', 'still'),
    duration: Math.max(0, Number(val('wsDuration', 25)) || 0),
    interval: Math.max(10, Number(val('wsInterval', 30)) || 30),
    y: Math.max(10, Math.min(90, Number(val('wsY', 50)) || 50)),
    displayMode: val('wsDisplayMode', 'legacy') === 'segments' ? 'segments' : 'legacy',
    segmentSeconds: Math.max(1, Number(val('wsSegmentSeconds', 10)) || 10),
    video: val('wsVideo', '')
  };
}
function wsSyncDisplayMode() {
  const seg = $('wsDisplayMode') && $('wsDisplayMode').value === 'segments';
  if ($('wsSegmentWrap')) $('wsSegmentWrap').hidden = !seg;
  if ($('wsDurationWrap')) $('wsDurationWrap').hidden = seg;
  if ($('wsIntervalWrap')) $('wsIntervalWrap').hidden = seg;
}
function wsSyncForm(s) {
  const map = {
    wsText: s.text, wsFont: s.font, wsColor: s.color, wsMotion: s.motion,
    wsSize: s.size, wsY: s.y, wsDisplayMode: s.displayMode,
    wsDuration: String(s.duration), wsSegmentSeconds: s.segmentSeconds, wsInterval: s.interval, wsVideo: s.video || ''
  };
  Object.keys(map).forEach(id => { const el = $(id); if (el) el.value = map[id]; });
  if ($('wsVideo') && (s.video || '')) {
    let has = [...$('wsVideo').options].some(o => o.value === s.video);
    if (!has) {
      const opt = document.createElement('option');
      opt.value = s.video; opt.textContent = '已保存视频背景';
      $('wsVideo').appendChild(opt);
    }
    $('wsVideo').value = s.video;
  }
  if ($('welcomeInput')) $('welcomeInput').value = s.text;
  wsSyncDisplayMode();
  try { syncWelcomePreviewVideo(); } catch {}
}
function wsSetFeedback(msg) { if ($('wsFeedback')) $('wsFeedback').textContent = msg; }
function wsSetStateLabel(label, active) {
  if ($('welcomeState')) $('welcomeState').textContent = label;
  if ($('wsStateChip')) {
    $('wsStateChip').textContent = label;
    $('wsStateChip').classList.toggle('on', !!active);
  }
}
function wsOnFormChange() {
  wsSyncDisplayMode();
  try { syncWelcomePreviewVideo(); } catch {}
  try {
    const s = wsReadForm();
    wsSettings = s;
    wsSaveSettings();
    wsSetFeedback(JSON.stringify(s) === wsDraftSaved ? '草稿未修改，未发布。' : '草稿已修改，尚未发布。');
    if (screenState && screenState.welcome && screenState.welcome.show && s.text) wsLivePush();
  } catch (e) {
    wsSetFeedback('草稿正在编辑，未发布。' + (e.message ? ' ' + e.message : ''));
  }
}
function wsLivePush() {
  clearTimeout(wsLiveTimer);
  wsLiveTimer = setTimeout(async () => {
    if (!(screenState && screenState.welcome && screenState.welcome.show)) return;
    let s;
    try { s = wsReadForm(); } catch { return; }
    if (!s.text) return;
    const startedAt = Number(screenState.welcome.startedAt) || Date.now();
    const repeat = !!screenState.welcome.repeat;
    const res = await postScreen({ welcome: { show: true, text: s.text, settings: s, startedAt, repeat } });
    if (res) {
      applyScreenState(res);
      syncStageWelcome();
      wsSetFeedback('已上屏；修改已实时同步到预览和大屏。');
    }
  }, 120);
}
async function wsPublish(mode) {
  let s;
  try { s = wsReadForm(); } catch (e) { wsSetFeedback(e.message); toast(e.message); return; }
  if (!s.text) {
    wsSetFeedback('请先填写播报文字');
    toast('请先填写播报文字');
    if ($('wsText')) $('wsText').focus();
    return;
  }
  wsSettings = s;
  wsDraftSaved = JSON.stringify(s);
  wsSaveDraftLocalOnly();
  if ($('welcomeInput')) $('welcomeInput').value = s.text;
  const startedAt = Date.now();
  const repeat = mode === 'loop';
  const res = await postScreen({ welcome: { show: true, text: s.text, settings: s, startedAt, repeat } });
  if (!res) return;
  applyScreenState(res);
  syncStageWelcome();
  updateScreenChips();
  if (repeat) wsSetFeedback('已开始循环展示，点「停止」结束。');
  else if (s.displayMode === 'segments') wsSetFeedback('正在分段展示，每段停留' + s.segmentSeconds + '秒；点「停止」提前结束。');
  else if (s.duration === 0) wsSetFeedback('正在一直显示，点「停止」结束。');
  else wsSetFeedback('正在展示，' + s.duration + '秒后自动下屏。');
}
function wsSaveDraftLocalOnly() {
  wsSettings = wsReadForm();
  wsDraftSaved = JSON.stringify(wsSettings);
  wsSaveSettings();
}
function wsSaveDraft() {
  try {
    wsSaveDraftLocalOnly();
    if ($('welcomeInput')) $('welcomeInput').value = wsSettings.text;
    wsSetFeedback('草稿已保存，未改变大屏正在播放的内容。');
    toast('欢迎语草稿已保存');
  } catch (e) {
    wsSetFeedback('草稿保存失败：' + e.message);
    toast(e.message);
  }
}
async function wsStop() {
  const res = await postScreen({ welcome: { show: false } });
  if (res) applyScreenState(res);
  if (screenState && screenState.welcome) {
    screenState.welcome.show = false;
    syncStageWelcome();
  }
  updateScreenChips();
}
function wsInit() {
  if (!$('wsText')) return;
  fillWelcomeVideoOptions();
  wsSyncForm(wsSettings);
  document.querySelectorAll('#welcomeSettings textarea, #welcomeSettings select, #welcomeSettings input').forEach(el => {
    el.addEventListener('input', wsOnFormChange);
    el.addEventListener('change', wsOnFormChange);
  });
  const bind = (id, fn) => { const b = $(id); if (b) b.addEventListener('click', fn); };
  bind('wsSave', wsSaveDraft);
  bind('wsShowOnce', () => wsPublish('once'));
  bind('wsPreviewPublish', () => wsPublish('once'));
  bind('wsShowLoop', () => wsPublish('loop'));
  bind('wsStop', async () => {
    await wsStop();
    wsSetFeedback('已停止欢迎词；歌词和背景不变。');
  });
  bind('wsPreviewBtn', () => {
    wsPreviewStart = performance.now();
    try { wsOnFormChange(); } catch {}
    wsSetFeedback('草稿预览已刷新。');
  });
  bind('wsCloseBtn', () => {
    const panel = document.querySelector('.interactPanel');
    if (panel && panel.classList.contains('is-open')) {
      const t = panel.querySelector('.blindToggle');
      if (t) t.click();
    }
  });
}
wsInit();

/* ---------- 大屏祝福（源 祝福模板 + 自写祝福 + 照片图层） ---------- */
function blLoadCustomTemplates() {
  try {
    const raw = JSON.parse(localStorage.getItem(BL_CUSTOM_KEY) || '[]');
    blCustomTemplates = Array.isArray(raw) ? raw.filter(x => x && x.id && x.title && x.text) : [];
  } catch { blCustomTemplates = []; }
}
function blSaveCustomTemplates() {
  try { localStorage.setItem(BL_CUSTOM_KEY, JSON.stringify(blCustomTemplates)); } catch {}
}
function blTemplateKind(item) {
  return /生日/.test(item.text) ? '生日' : /欢迎/.test(item.text) ? '欢迎词' : '祝福';
}
function blRebuildTemplateSelect(preferred) {
  const sel = $('blTemplateChoice');
  if (!sel) return;
  const prev = preferred !== undefined ? preferred : sel.value;
  sel.innerHTML = '';
  sel.appendChild(new Option('自己写', 'custom'));
  ['祝福', '生日', '欢迎词'].forEach(group => {
    const og = document.createElement('optgroup');
    og.label = group;
    (BL_TEMPLATES.items || []).filter(it => blTemplateKind(it) === group).forEach(it => og.appendChild(new Option(it.title, String(it.id))));
    sel.appendChild(og);
  });
  if (blCustomTemplates.length) {
    const og = document.createElement('optgroup');
    og.label = '我的模板';
    blCustomTemplates.forEach(tpl => og.appendChild(new Option(tpl.title, 'custom:' + tpl.id)));
    sel.appendChild(og);
  }
  const valid = Array.from(sel.options).some(o => o.value === prev);
  sel.value = valid ? prev : 'custom';
  blSyncCustomButtons();
}
function blSelectedCustom() {
  const sel = $('blTemplateChoice');
  if (!sel || !sel.value.startsWith('custom:')) return null;
  const id = sel.value.slice(7);
  return blCustomTemplates.find(x => x.id === id) || null;
}
function blSelectedTemplate() {
  const sel = $('blTemplateChoice');
  if (!sel || sel.value === 'custom' || sel.value.startsWith('custom:')) return null;
  return (BL_TEMPLATES.items || []).find(it => String(it.id) === sel.value) || null;
}
function blSetTemplateStatus(msg, isError) {
  const el = $('blTemplateStatus');
  if (!el) return;
  el.textContent = msg || '';
  el.dataset.error = isError ? 'true' : 'false';
}
function blSyncCustomButtons() {
  const cur = blSelectedCustom();
  const has = !!cur;
  if ($('blTplUpdate')) $('blTplUpdate').hidden = !has;
  if ($('blTplDelete')) $('blTplDelete').hidden = !has;
  if (cur && cur.id !== blDeleteConfirmId) {
    if (blDeleteConfirmTimer) { clearTimeout(blDeleteConfirmTimer); blDeleteConfirmTimer = 0; }
    blDeleteConfirmId = '';
    if ($('blTplDelete')) { $('blTplDelete').textContent = '删除模板'; $('blTplDelete').classList.remove('is-confirming'); }
  }
}
function blCloseSaveEditor() { if ($('blTplSaveEditor')) $('blTplSaveEditor').hidden = true; }
function blApplyTemplateValues(defaults) {
  if (!defaults) return;
  BL_FIELD_INPUTS.forEach(([key, id]) => {
    if (Object.prototype.hasOwnProperty.call(defaults, key) && $(id)) $(id).value = defaults[key];
  });
}
function blUpdateTemplateFields() {
  const custom = blSelectedCustom();
  const item = custom || blSelectedTemplate();
  const fields = item ? BL_TEMPLATES.fields(item) : [];
  BL_FIELD_INPUTS.forEach(([key]) => {
    const label = document.querySelector('#blTplFields [data-bl-field="' + key + '"]');
    const hidden = fields.indexOf(key) < 0;
    if (label) label.hidden = hidden;
    const input = $(BL_FIELD_INPUTS.find(x => x[0] === key)[1]);
    if (input) input.disabled = hidden;
  });
  if (item && item.defaults) blApplyTemplateValues(item.defaults);
  return item;
}
function blRenderTemplate() {
  const item = blSelectedCustom() || blSelectedTemplate();
  if (!item) { blSetTemplateStatus(''); return; }
  const values = {};
  BL_FIELD_INPUTS.forEach(([key, id]) => { values[key] = $(id) ? $(id).value : ''; });
  try {
    const filled = BL_TEMPLATES.fill(item, values);
    if ($('blText')) {
      $('blText').value = filled;
      $('blText').dispatchEvent(new Event('input', { bubbles: true }));
    }
    blSetTemplateStatus('');
  } catch (err) {
    blSetTemplateStatus(err.message || '模板填充失败', true);
  }
}
function blUpdate(onSelect) {
  blCloseSaveEditor();
  const item = blUpdateTemplateFields();
  blSyncCustomButtons();
  if (onSelect) blRenderTemplate();
  else if (item) blRenderTemplate();
  blDraftStart = performance.now();
}
function blShowSaveEditor() {
  const raw = String(($('blText') && $('blText').value) || '').trim();
  if (!raw) { blSetTemplateStatus('请先在下方输入祝福文字，再保存为模板', true); if ($('blText')) $('blText').focus(); return; }
  const cur = blSelectedCustom();
  let title = cur ? cur.title : raw.replace(/\r\n?/g, '\n').split('\n').find(x => x.trim()) || '我的祝福模板';
  if (title.length > 12) title = Array.from(title).slice(0, 12).join('') + '…';
  if ($('blTplTitle')) $('blTplTitle').value = cur ? cur.title : title;
  if ($('blTplSaveEditor')) $('blTplSaveEditor').hidden = false;
  blSetTemplateStatus('');
  setTimeout(() => { if ($('blTplTitle')) { $('blTplTitle').focus(); $('blTplTitle').select(); } }, 30);
}
function blHandleConfirmSave() {
  const raw = String(($('blText') && $('blText').value) || '').trim();
  if (!raw) { blSetTemplateStatus('请先输入祝福文字，再保存为模板', true); if ($('blText')) $('blText').focus(); return; }
  const title = String(($('blTplTitle') && $('blTplTitle').value) || '').trim() || '我的祝福模板';
  const tpl = { id: 'ct-' + Date.now().toString(36), title, text: raw };
  blCustomTemplates.push(tpl);
  blSaveCustomTemplates();
  blCloseSaveEditor();
  blRebuildTemplateSelect('custom:' + tpl.id);
  blUpdateTemplateFields();
  blSetTemplateStatus('已保存到「我的模板」：' + title, false);
}
function blHandleUpdateCustom() {
  const cur = blSelectedCustom();
  if (!cur) return;
  const raw = String(($('blText') && $('blText').value) || '').trim();
  if (!raw) { blSetTemplateStatus('祝福文字不能为空', true); return; }
  cur.text = raw;
  blSaveCustomTemplates();
  blRebuildTemplateSelect('custom:' + cur.id);
  blSetTemplateStatus('已更新模板「' + cur.title + '」', false);
}
function blHandleDeleteCustom() {
  const cur = blSelectedCustom();
  if (!cur) return;
  if (blDeleteConfirmId !== cur.id) {
    blDeleteConfirmId = cur.id;
    if ($('blTplDelete')) { $('blTplDelete').textContent = '确认删除？'; $('blTplDelete').classList.add('is-confirming'); }
    blSetTemplateStatus('再点一次“确认删除？”即可删除「' + cur.title + '」', false);
    blDeleteConfirmTimer = setTimeout(() => { blDeleteConfirmId = ''; if ($('blTplDelete')) { $('blTplDelete').textContent = '删除模板'; $('blTplDelete').classList.remove('is-confirming'); } }, 4000);
    return;
  }
  const title = cur.title;
  blCustomTemplates = blCustomTemplates.filter(x => x.id !== cur.id);
  blSaveCustomTemplates();
  blDeleteConfirmId = '';
  blRebuildTemplateSelect('custom');
  blUpdateTemplateFields();
  blSetTemplateStatus('已删除模板「' + title + '」', false);
}
function blInitTemplates() {
  blLoadCustomTemplates();
  blRebuildTemplateSelect('custom');
  const sel = $('blTemplateChoice');
  if (sel) sel.addEventListener('change', () => {
    blSetTemplateStatus('');
    blCloseSaveEditor();
    blUpdateTemplateFields();
    blSyncCustomButtons();
    blRenderTemplate();
    blOnFormChange();
  });
  BL_FIELD_INPUTS.forEach(([key, id]) => {
    const input = $(id);
    if (input) input.addEventListener('input', () => { blRenderTemplate(); });
  });
  const bind = (id, fn) => { const b = $(id); if (b) b.addEventListener('click', fn); };
  bind('blTplSave', () => {
    if ($('blTplSaveEditor') && $('blTplSaveEditor').hidden) blShowSaveEditor(); else blCloseSaveEditor();
  });
  bind('blTplConfirmSave', blHandleConfirmSave);
  bind('blTplCancelSave', () => { blCloseSaveEditor(); blSetTemplateStatus(''); });
  bind('blTplUpdate', blHandleUpdateCustom);
  bind('blTplDelete', blHandleDeleteCustom);
  if ($('blTplTitle')) $('blTplTitle').addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); blHandleConfirmSave(); }
    else if (e.key === 'Escape') { blCloseSaveEditor(); blSetTemplateStatus(''); }
  });
  if ($('blPhotoMotion') && window.FanyuPhotoLayer) {
    const sel2 = $('blPhotoMotion');
    sel2.innerHTML = '';
    Object.keys(FanyuPhotoLayer.motions).forEach(k => sel2.appendChild(new Option(FanyuPhotoLayer.motions[k], k)));
    sel2.value = 'polaroid';
  }
}
function blReadForm() {
  const text = String(($('blText') && $('blText').value) || '').replace(/\r\n?/g, '\n').trim();
  const duration = clampNum($('blDuration') && $('blDuration').value, 0, 120, 30);
  const scale = PHOTO_SIZE_SCALE[($('blPhotoSize') && $('blPhotoSize').value) || 'normal'] || 1;
  const motion = ($('blPhotoMotion') && $('blPhotoMotion').value) || 'polaroid';
  return {
    text,
    settings: { text, font: 'PingFang SC', size: 88, color: '#ffd576', motion: 'fade', duration: duration !== 0 && duration < 3 ? 3 : duration, interval: 30, x: 50, y: 30, width: 88 },
    photoSettings: normalizePhotoSettings({ motion, interval: 5, transition: 0.85, x: 50, y: 50, width: Math.min(96, 52 * scale), height: Math.min(90, 64 * scale), frame: true, rounded: true, shadow: true, fit: 'contain' }),
    repeat: !!($('blRepeat') && $('blRepeat').checked),
    order: ($('blOrder') && $('blOrder').value) === 'below' ? 'below' : 'above'
  };
}
function blOnFormChange() {
  blDraftStart = performance.now();
  if (screenState && screenState.blessing && screenState.blessing.show && screenState.blessing.mode === 'custom') blLivePush();
}
function blLivePush() {
  clearTimeout(blLiveTimer);
  blLiveTimer = setTimeout(async () => {
    if (!(screenState && screenState.blessing && screenState.blessing.show && screenState.blessing.mode === 'custom')) return;
    const f = blReadForm();
    if (!f.text && !draftPhotos.length) return;
    const res = await postScreen({ blessing: { mode: 'custom', text: f.text, settings: f.settings, photoSettings: f.photoSettings, photos: draftPhotos, repeat: f.repeat, order: f.order } });
    if (res) { applyScreenState(res); syncStageBlessing(); setBlStatus('已上屏；修改已实时同步到预览和大屏。', false); }
  }, 120);
}
async function blPublish() {
  const f = blReadForm();
  if (!f.text && !draftPhotos.length) {
    setBlStatus('请填写祝福词或选择照片，再点上大屏。', true);
    toast('请填写祝福词或选择照片');
    return;
  }
  const payload = { action: 'show-custom', mode: 'custom', text: f.text, settings: f.settings, photoSettings: f.photoSettings, photos: draftPhotos, repeat: f.repeat, order: f.order, startedAt: Date.now() };
  const res = await postScreen({ blessing: payload });
  if (!res) return;
  applyScreenState(res);
  syncStageBlessing();
  updateScreenChips();
  setBlStatus('已上大屏；关闭窗口不会停止展示。', false);
}
async function blHide() {
  const res = await postScreen({ blessing: { action: 'hide' } });
  if (res) { applyScreenState(res); syncStageBlessing(); }
  setBlStatus('祝福已隐藏，照片仍保留。', false);
}
async function blClear() {
  const res = await postScreen({ blessing: { action: 'stop' } });
  if (res) { applyScreenState(res); syncStageBlessing(); }
  draftPhotos = []; alSelected.clear(); renderPhotoThumbs();
  setBlStatus('祝福已停止，本次照片已清除。', false);
  setAlStatus('相册照片已清除。', false);
}
function loadPanelQr() {
  blPanelQrLoaded = true;
  api('/api/screen/qr').then(r => {
    if (r && r.qr && $('blQr')) {
      $('blQr').src = r.qr;
      if ($('blQrHint')) $('blQrHint').textContent = '二维码已加载 · 手机同 Wi-Fi 可扫码';
    } else if ($('blQrHint')) $('blQrHint').textContent = '二维码读取失败';
  }).catch(() => { if ($('blQrHint')) $('blQrHint').textContent = '二维码读取失败'; });
}
function blInit() {
  if (!$('blessSettings')) return;
  blInitTemplates();
  blUpdateTemplateFields();
  const bind = (id, fn) => { const b = $(id); if (b) b.addEventListener('click', fn); };
  bind('blShow', blPublish);
  bind('blPreviewPublish', blPublish);
  bind('blHide', blHide);
  bind('blClear', blClear);
  bind('blOpenStage', () => { const b = $('btnOpenStage2') || $('btnOpenStage'); if (b) b.click(); });
  bind('blBlackout', () => { const b = $('btnBlackout'); if (b) b.click(); });
  document.querySelectorAll('#blessSettings #blText, #blessSettings #blDuration, #blessSettings #blRepeat, #blessSettings #blOrder, #blessSettings #blPhotoMotion, #blessSettings #blPhotoSize').forEach(el => {
    el.addEventListener('input', blOnFormChange);
    el.addEventListener('change', blOnFormChange);
  });
}

/* ---------- 照片选择 / 压缩上传 / 缩略图管理（祝福与相册共用） ---------- */
function compressPhotoFile(file) {
  return new Promise((resolve, reject) => {
    if (!file || (!/^image\/(jpeg|png|webp)$/i.test(file.type) && !/\.(jpe?g|png|webp)$/i.test(file.name || ''))) {
      reject(new Error('仅接收 JPG、PNG、WEBP 照片')); return;
    }
    if (file.size > 20 * 1024 * 1024) { reject(new Error('单张照片请控制在20MB以内')); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const k = Math.min(1, 1280 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round((img.naturalWidth || 1) * k));
        c.height = Math.max(1, Math.round((img.naturalHeight || 1) * k));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        const data = c.toDataURL('image/jpeg', 0.84);
        URL.revokeObjectURL(url);
        resolve({ name: file.name, data });
      } catch (e) { URL.revokeObjectURL(url); reject(e); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('照片损坏或格式不受支持，请转为 JPG/PNG')); };
    img.src = url;
  });
}
function setPhotoStatus(msg, isError) {
  setAlStatus(msg, isError);
  setBlStatus(msg, isError);
}
function renderPhotoThumbs() {
  const box = $('alThumbs');
  const count = $('alPhotoCount');
  if (count) count.textContent = draftPhotos.length + ' 张照片';
  if ($('alManage')) $('alManage').textContent = alManageMode ? '完成管理' : '删除照片';
  if ($('alSelectAll')) $('alSelectAll').hidden = !alManageMode;
  if ($('alDeleteSel')) { $('alDeleteSel').hidden = !alManageMode; $('alDeleteSel').textContent = '删除所选（' + alSelected.size + '）'; $('alDeleteSel').disabled = !alSelected.size; }
  if ($('alClearAll')) { $('alClearAll').hidden = !alManageMode; $('alClearAll').disabled = !draftPhotos.length; }
  if (!box) return;
  box.innerHTML = '';
  if (!draftPhotos.length) {
    const p = document.createElement('p');
    p.className = 'album-empty';
    p.textContent = '还没有照片，点上方选择照片或拖到照片区域添加。';
    box.appendChild(p);
    return;
  }
  draftPhotos.forEach(photo => {
    const fig = document.createElement('figure');
    fig.className = 'alThumb' + (alManageMode && alSelected.has(photo.id) ? ' is-managing' : '');
    fig.dataset.photoId = photo.id;
    const img = document.createElement('img');
    img.src = photoUrl(photo.id);
    img.alt = photo.name || '照片';
    fig.appendChild(img);
    const pick = document.createElement('span');
    pick.className = 'alPick';
    pick.textContent = alSelected.has(photo.id) ? '✓' : '';
    fig.appendChild(pick);
    if (!alManageMode) {
      const del = document.createElement('button');
      del.type = 'button';
      del.title = '删除这张照片';
      del.textContent = '×';
      del.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); deleteDraftPhotos([photo.id]); });
      fig.appendChild(del);
    }
    fig.addEventListener('click', () => {
      if (!alManageMode) return;
      if (alSelected.has(photo.id)) alSelected.delete(photo.id); else alSelected.add(photo.id);
      renderPhotoThumbs();
    });
    box.appendChild(fig);
  });
}
async function handlePhotoFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  if (draftPhotos.length + files.length > 20) { setPhotoStatus('相册最多20张照片，请先删除部分照片', true); toast('相册最多20张照片'); return; }
  if (photoUploading) return;
  photoUploading = true;
  setPhotoStatus('正在读取本机照片…', false);
  try {
    const items = [], errors = [];
    for (const file of files) {
      try { items.push(await compressPhotoFile(file)); }
      catch (e) { errors.push((file.name || '照片') + '：' + e.message); }
    }
    if (!items.length) throw new Error(errors.join('；') || '照片没有读进来，请重试');
    const r = await api('/api/screen/photos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ photos: items }) });
    if (!r.ok) throw new Error(r.error || '照片保存失败');
    draftPhotos = draftPhotos.concat(r.photos || []).slice(0, 20);
    photoUploading = false;
    renderPhotoThumbs();
    const res = await postScreen({ blessing: { photos: draftPhotos } });
    if (res) { applyScreenState(res); syncStageBlessing(); }
    blDraftStart = performance.now(); alDraftStart = performance.now();
    setPhotoStatus('已选择 ' + draftPhotos.length + ' 张本机照片' + (errors.length ? '；' + errors.join('；') : ''), errors.length > 0);
  } catch (e) {
    photoUploading = false;
    setPhotoStatus(e.message || '照片没有读进来，请重试', true);
    toast(e.message || '照片读取失败');
  }
}
async function deleteDraftPhotos(ids) {
  if (!ids || !ids.length) return;
  const before = draftPhotos.length;
  draftPhotos = draftPhotos.filter(p => !ids.includes(p.id));
  ids.forEach(id => alSelected.delete(id));
  renderPhotoThumbs();
  blDraftStart = performance.now(); alDraftStart = performance.now();
  const activeAlbum = screenState && screenState.blessing && screenState.blessing.show && screenState.blessing.mode === 'album';
  const patch = { blessing: activeAlbum && !draftPhotos.length ? { action: 'hide', photos: [] } : { photos: draftPhotos } };
  const res = await postScreen(patch);
  if (res) { applyScreenState(res); syncStageBlessing(); }
  setPhotoStatus('已删除 ' + (before - draftPhotos.length) + ' 张照片，预览和大屏同步更新。', false);
}

/* ---------- 动感相册（源 祝福相册 / 动感相册 面板） ---------- */
function alReadForm() {
  const motion = ($('alMotion') && $('alMotion').value) || 'polaroid';
  const interval = clampNum($('alSeconds') && $('alSeconds').value, 2, 60, 4);
  const scale = PHOTO_SIZE_SCALE[($('alSize') && $('alSize').value) || 'normal'] || 1;
  const duration = clampNum($('alDuration') && $('alDuration').value, 0, 120, 0);
  return {
    photoSettings: normalizePhotoSettings({ motion, interval, transition: Math.min(0.85, interval / 2), x: 50, y: 50, width: Math.min(96, 52 * scale), height: Math.min(90, 64 * scale), frame: true, rounded: true, shadow: true, fit: 'contain' }),
    settings: { text: '', font: 'PingFang SC', size: 88, color: '#ffd576', motion: 'fade', duration, interval: 30, x: 50, y: 30, width: 88 }
  };
}
async function alStart() {
  if (!draftPhotos.length) { setAlStatus('请先选择照片，再点上大屏。', true); toast('请先选择照片'); return; }
  const f = alReadForm();
  const res = await postScreen({ blessing: { action: 'show-album', mode: 'album', photos: draftPhotos, photoSettings: f.photoSettings, settings: f.settings, startedAt: Date.now() } });
  if (!res) return;
  applyScreenState(res);
  syncStageBlessing();
  updateScreenChips();
  setAlStatus('相册已上大屏；关闭窗口不会停止播放。', false);
}
async function alPauseToggle() {
  const b = screenState && screenState.blessing;
  if (!b || !b.show || b.mode !== 'album') { setAlStatus('相册尚未上大屏。', false); return; }
  const paused = !!(b.album && b.album.paused);
  const res = await postScreen({ blessing: { action: paused ? 'resume-album' : 'pause-album' } });
  if (res) { applyScreenState(res); syncStageBlessing(); }
  setAlStatus(paused ? '相册继续播放。' : '相册已暂停。', false);
}
async function alNext() {
  const b = screenState && screenState.blessing;
  if (!b || !b.show || b.mode !== 'album') { setAlStatus('相册尚未上大屏。', false); return; }
  const res = await postScreen({ blessing: { action: 'next-photo' } });
  if (res) { applyScreenState(res); syncStageBlessing(); }
  setAlStatus('已切换到下一张照片。', false);
}
async function alStop() {
  const res = await postScreen({ blessing: { action: 'stop' } });
  if (res) { applyScreenState(res); syncStageBlessing(); }
  draftPhotos = []; alSelected.clear(); alManageMode = false; renderPhotoThumbs();
  setAlStatus('相册已停止，本次照片已清除。', false);
}
function alOnFormChange() {
  alDraftStart = performance.now();
  if (screenState && screenState.blessing && screenState.blessing.show && screenState.blessing.mode === 'album') alLivePush();
}
function alLivePush() {
  clearTimeout(alLiveTimer);
  alLiveTimer = setTimeout(async () => {
    if (!(screenState && screenState.blessing && screenState.blessing.show && screenState.blessing.mode === 'album')) return;
    const f = alReadForm();
    const res = await postScreen({ blessing: { photoSettings: f.photoSettings, settings: f.settings } });
    if (res) { applyScreenState(res); syncStageBlessing(); setAlStatus('相册正在展示；修改已实时同步。', false); }
  }, 120);
}
function alInit() {
  if (!$('albumSettings')) return;
  renderPhotoThumbs();
  const bind = (id, fn) => { const b = $(id); if (b) b.addEventListener('click', fn); };
  bind('alStart', alStart);
  bind('alPause', alPauseToggle);
  bind('alNext', alNext);
  bind('alStop', alStop);
  bind('alManage', () => {
    alManageMode = !alManageMode;
    if (!alManageMode) alSelected.clear();
    renderPhotoThumbs();
  });
  bind('alSelectAll', () => {
    if (alSelected.size === draftPhotos.length) alSelected.clear();
    else draftPhotos.forEach(p => alSelected.add(p.id));
    renderPhotoThumbs();
  });
  bind('alDeleteSel', () => { if (alSelected.size) deleteDraftPhotos(Array.from(alSelected)); });
  bind('alClearAll', () => {
    if (!draftPhotos.length) return;
    if (!window.confirm('删除全部 ' + draftPhotos.length + ' 张照片？预览和大屏会同步更新，电脑里的原文件保留。')) return;
    deleteDraftPhotos(draftPhotos.map(p => p.id));
  });
  const alFiles = $('alFiles'), blFiles = $('blFiles');
  if (alFiles) alFiles.addEventListener('change', () => { const f = Array.from(alFiles.files || []); alFiles.value = ''; handlePhotoFiles(f); });
  if (blFiles) blFiles.addEventListener('change', () => { const f = Array.from(blFiles.files || []); blFiles.value = ''; handlePhotoFiles(f); });
  const drop = $('alPhotoDrop');
  if (drop) {
    ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); e.stopPropagation(); drop.classList.add('dragover'); }));
    ['dragleave', 'dragend'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('dragover'); }));
    drop.addEventListener('drop', e => {
      e.preventDefault(); e.stopPropagation(); drop.classList.remove('dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) handlePhotoFiles(e.dataTransfer.files);
    });
  }
  const pane = $('interactPaneAlbum');
  if (pane) {
    pane.addEventListener('dragover', e => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault(); });
    pane.addEventListener('drop', e => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        e.preventDefault(); e.stopPropagation(); handlePhotoFiles(e.dataTransfer.files);
      }
    });
  }
  document.querySelectorAll('#albumSettings #alMotion, #albumSettings #alSeconds, #albumSettings #alSize, #albumSettings #alDuration').forEach(el => {
    el.addEventListener('input', alOnFormChange);
    el.addEventListener('change', alOnFormChange);
  });
}
blInit();
alInit();
setInteractTab('welcome');

async function homeSyncScreen(opts) {
  try {
    const r = await api('/api/screen');
    if (r && r.ok && r.screen) {
      applyScreenState(r.screen, opts || {});
      syncStageOverlay();
      const s = r.screen;
      if (typeof s.blackout === 'boolean' && typeof black !== 'undefined' && s.blackout !== black) {
        black = s.blackout;
        const bg = $('livePreview') && $('livePreview').querySelector('.previewBg');
        if (bg) bg.style.opacity = black ? '0' : '1';
        if ($('btnBlackout')) $('btnBlackout').textContent = black ? '取消黑场' : '黑场';
      }
    }
  } catch {}
}
homeSyncScreen({ syncWelcomeForm: true });
loadPanelQr();
setInterval(() => {
  if (document.hidden || __sseOk) return; // SSE 正常时不轮询
  api('/api/screen').then(r => {
    if (!r || !r.ok || !r.screen) return;
    if (!screenState || Number(r.screen.updatedAt || 0) > Number(screenState.updatedAt || 0)) {
      applyScreenState(r.screen);
      syncStageOverlay();
    }
  }).catch(() => {});
}, 30000);
if ($('btnWelcome')) $('btnWelcome').addEventListener('click', () => {
  showHomeMain();
  if (typeof window.__openHomeBlind === 'function') window.__openHomeBlind('interact');
  setInteractTab('welcome');
  const target = $('welcomeSettings');
  if (target) target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  setTimeout(() => { if ($('wsText')) $('wsText').focus({ preventScroll: true }); }, 260);
});
if ($('btnCloseWelcome')) $('btnCloseWelcome').addEventListener('click', async () => {
  await wsStop();
  wsSetFeedback('已停止欢迎词；歌词和背景不变。');
});

let black = false;
$('btnBlackout').addEventListener('click', async () => {
  black = !black;
  $('livePreview').querySelector('.previewBg').style.opacity = black ? '0' : '1';
  $('btnBlackout').textContent = black ? '取消黑场' : '黑场';
  syncStage({ type: 'control', blackout: black });
  await postScreen({ blackout: black });
  toast(black ? '已黑场' : '已恢复画面');
});

$('btnBless').addEventListener('click', async () => {
  const text = ($('blessText').value || '').trim();
  if (!text) return toast('先写一句祝福');
  try {
    const r = await api('/api/screen/blessing', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, from: '现场观众' })
    });
    if (!r.ok) throw new Error(r.error || '发送失败');
    $('blessText').value = '';
    $('blessMsg').textContent = '已上屏';
    toast('祝福已上屏');
  } catch (e) {
    $('blessMsg').textContent = e.message;
    toast(e.message);
  }
});

function openStudioHome() {
  location.href = '/';
}
$('btnReview').addEventListener('click', openStudioHome);

async function doRecharge(pkgId, fromPanel) {
  if (!pkgId || typeof pkgId === 'object') return openRechargeEntry();
  const msgEl = $('rechargeMsg');
  if (msgEl) msgEl.textContent = '正在创建充值订单…';
  try {
    const r = await api('/api/account/recharge', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ packageId: pkgId })
    });
    if (!r.ok) throw new Error(r.error || '充值失败');
    await loadAccount();
    await refreshCloudStatus(true);
    if (r.pendingPayment || r.needPay) {
      const order = r.order || {};
      if (msgEl) msgEl.innerHTML = `订单已创建：<b>${esc(order.order_num || '')}</b>，待支付 ¥${esc(String(order.amount || ''))}`;
      toast('充值订单已创建，请完成云端支付');
      if (fromPanel) openRechargePanel(order);
    } else {
      if (msgEl) msgEl.textContent = '充值成功，积分已更新';
      toast('充值成功，积分已更新');
    }
  } catch (e) {
    if (msgEl) msgEl.textContent = e.message || '充值失败';
    toast(e.message || '充值失败');
  }
}
$('btnRecharge').addEventListener('click', openRechargeEntry);
$('accountRecharge').addEventListener('click', openRechargeEntry);
$('accountOrders').addEventListener('click', openOrdersPanel);
$('accountInvite').addEventListener('click', openInvitePage);
$('accountFeedback').addEventListener('click', openFeedbackPanel);
$('accountExportLogs').addEventListener('click', openExportLogsPanel);
$('accountCloudBox').addEventListener('click', e => {
  if (e.target.closest('#cloudLoginBtn')) cloudLogin();
  else if (e.target.closest('#cloudLogoutBtn')) cloudLogout();
  else if (e.target.closest('#cloudLoginShowReg')) { if (window.YinshuAuth) window.YinshuAuth.toggleAuth('cloudLogin', true); }
  else if (e.target.closest('#cloudLoginShowLogin')) { if (window.YinshuAuth) window.YinshuAuth.toggleAuth('cloudLogin', false); }
  else if (e.target.closest('#cloudLoginNeedInvite')) { if (window.YinshuAuth) window.YinshuAuth.showNeedInvite(); }
  else if (e.target.closest('#cloudLoginRegBtn')) cloudRegister();
  else if (e.target.closest('#cloudCopyInvite')) copyInviteCode(e.target.closest('#cloudCopyInvite').dataset.code || '');
  else if (e.target.closest('#cloudInviteBtn')) openInvitePage();
});
$('accountCloudBox').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  if (e.target.id === 'cloudLoginUser' || e.target.id === 'cloudLoginPass') cloudLogin();
  else if (e.target && /^cloudLogin(Reg|Show)/.test(e.target.id || '')) cloudRegister();
});
$('accountClose').addEventListener('click', closeAccountModal);
$('accountModal').addEventListener('click', e => {
  if (e.target === $('accountModal')) closeAccountModal();
});
$('accountLog').addEventListener('click', downloadDiagnosticsBundle);
$('accountCheckUpdate').addEventListener('click', async () => {
  if (window.YinshuUpdaterUI && window.YinshuUpdaterUI.available) {
    await window.YinshuUpdaterUI.manualCheck();
    return;
  }
  try {
    const d = await api('/api/diagnostics');
    const rt = d.runtime || {};
    const failed = (d.checks || []).filter(c => !c.ok);
    openInfoPanel('版本与更新检查', '<p>当前版本：<b>v' + esc(rt.version || '3.2.1') + '</b> · ' + esc(rt.app || '音术 Super DJ Mix') + '</p>' +
      '<p>运行环境：Node ' + esc(rt.node || '') + ' · ' + esc(rt.platform || '') + ' · 已运行 ' + Math.round((rt.uptimeSec || 0) / 60) + ' 分钟</p>' +
      '<p>' + (failed.length ? '发现 ' + failed.length + ' 项自检异常：' + failed.map(x => esc(x.label)).join('、') : '核心自检全部通过，当前为最新本地版本。') + '</p>');
  } catch (e) { toast('检查更新失败：' + e.message); }
});
$('accountSupport').addEventListener('click', () => openSupportPanel());
$('accountHelpLink').addEventListener('click', () => closeAccountModal());

let screenMode = 'contain';
try { screenMode = localStorage.getItem('lyriclab.stage.screenMode') === 'cover' ? 'cover' : 'contain'; } catch {}
if ($('screenMode')) $('screenMode').value = screenMode;
function applyScreenModeToPreview() {
  const bg = $('livePreview') && $('livePreview').querySelector('.previewBg');
  if (bg) bg.style.backgroundSize = screenMode === 'cover' ? 'cover' : 'contain';
  const v = $('previewVideo');
  if (v) v.style.objectFit = screenMode;
}
applyScreenModeToPreview();
$('screenMode').addEventListener('change', e => {
  screenMode = e.target.value === 'cover' ? 'cover' : 'contain';
  applyScreenModeToPreview();
  try { localStorage.setItem('lyriclab.stage.screenMode', screenMode); } catch {}
  syncStage({ type: 'control', screenMode });
  postScreen({ screenMode });
  toast(screenMode === 'cover' ? '大屏显示：铺满（裁边）' : '大屏显示：适应（保持比例）');
});

const ECO_PREF_KEY = 'yinshu.lagEco.v1';
let lagEco = false;
try { lagEco = localStorage.getItem(ECO_PREF_KEY) === '1'; } catch (e) {}
// 自动防卡顿已关闭：不再根据帧率/内存自动切换，仅保留用户手动开关
function isAutoLean() { return false; }
function currentAutoLeanReason() { return ''; }

function refreshEcoButtonUI() {
  const effective = isPreviewLeanNow();
  const btn = $('btnEco');
  if (btn) {
    btn.classList.toggle('on', effective);
    btn.setAttribute('aria-pressed', String(effective));
    btn.textContent = effective ? '防卡顿 · 开' : '防卡顿 · 关';
    btn.title = effective
      ? '已开启：仅首页预览只保留歌词同步，大屏保持完整画面，点击关闭'
      : '点击开启：仅首页预览只保留歌词，大屏保持完整画面';
  }
  const toggle = $('btnLagToggle');
  if (toggle) {
    toggle.classList.toggle('on', effective);
    toggle.setAttribute('aria-pressed', String(effective));
    toggle.innerHTML = `<i></i> 防卡顿：${effective ? '已开' : '已关'}`;
  }
}

function syncLeanControlToStage(resetAuto) {
  syncStage({
    type: 'control',
    lagEco: !!lagEco,
    autoLean: false,
    leanReason: '',
    resetAuto: !!resetAuto
  });
}

function setManualEco(on, silent) {
  lagEco = !!on;
  try { localStorage.setItem(ECO_PREF_KEY, lagEco ? '1' : '0'); } catch (e) {}
  refreshEcoButtonUI();
  applyEcoPreviewVideo();
  syncLeanControlToStage(!lagEco);
  if (!silent) {
    if (lagEco) toast('防卡顿已开启：仅首页预览只保留歌词，大屏保持完整画面');
    else toast('防卡顿已关闭：预览已恢复完整画面与视频同步');
  }
}

// 兼容旧版嵌入预览可能发来的自动降级上报：自动防卡顿已关闭，直接忽略
function handleStageLeanReport() {}

function handleEcoButtonClick() {
  setManualEco(!lagEco);
}
const btnLagToggleEl = $('btnLagToggle');
if (btnLagToggleEl) btnLagToggleEl.addEventListener('click', handleEcoButtonClick);
if ($('btnEco')) $('btnEco').addEventListener('click', handleEcoButtonClick);
refreshEcoButtonUI();
applyEcoPreviewVideo();
syncLeanControlToStage();

$('btnCast').addEventListener('click', openCast);
$('btnCastClose').addEventListener('click', () => { $('castModal').hidden = true; });
$('castModal').addEventListener('click', e => {
  if (e.target === $('castModal')) $('castModal').hidden = true;
});
$('btnBindCast').addEventListener('click', bindCurrentDevice);
$('btnRefreshCast').addEventListener('click', loadCast);
$('castPackages').addEventListener('click', e => {
  const b = e.target.closest('[data-cast-pkg]');
  if (b) buyCast(b.dataset.castPkg);
});
$('btnPickScreen').addEventListener('click', pickScreen);
$('displaySelect').addEventListener('change', e => {
  if (screenDetails) selectedDisplay = screenDetails.screens[Number(e.target.value) || 0];
  openStage();
});

$('btnSummary').addEventListener('click', openSummary);
if ($('btnActionSummary')) $('btnActionSummary').addEventListener('click', openSummary);
$('btnSummaryClose').addEventListener('click', () => { $('summaryModal').hidden = true; });
$('summaryModal').addEventListener('click', e => {
  if (e.target === $('summaryModal')) $('summaryModal').hidden = true;
});
$('btnSummarySave').addEventListener('click', saveSummaryImage);

function goLibrary(tab) {
  const url = '/library.html?tab=' + encodeURIComponent(tab || 'library');
  if (window.yinshuOpenView) window.yinshuOpenView(url);
  else location.href = url;
}
document.addEventListener('click', e => {
  const link = e.target && e.target.closest ? e.target.closest('[data-interact-link]') : null;
  if (!link) return;
  e.preventDefault();
  const href = link.getAttribute('href');
  if (!href) return;
  if (window.yinshuOpenView) window.yinshuOpenView(href);
  else location.href = href;
});

function pickMp4ForStage() {
  let inp = document.getElementById('mp4StageInput');
  if (!inp) {
    inp = document.createElement('input');
    inp.type = 'file'; inp.id = 'mp4StageInput'; inp.accept = 'video/mp4,video/*'; inp.hidden = true;
    document.body.appendChild(inp);
    inp.addEventListener('change', async () => {
      const f = inp.files && inp.files[0];
      inp.value = '';
      if (!f) return;
      if (!/^video\//.test(f.type) && !/\.(mp4|mov|mkv|webm|m4v)$/i.test(f.name)) return toast('请选择 MP4 视频文件');
      try {
        toast('正在上传 MP4：' + f.name);
        const r = await uploadOneMaterial(f);
        const m = r.material || r;
        if (!m || !m.id) throw new Error('上传未返回素材信息');
        const v = $('previewVideo');
        if (v) {
          v.src = materialPlayUrl(m);
          v.muted = true;
          if (typeof lagEco !== 'undefined' && lagEco) {
            v.hidden = true;   // 防卡顿：不播预览小窗视频
          } else {
            v.hidden = false;
            try { await v.play(); } catch {}
          }
        }
        const bg = $('livePreview') && $('livePreview').querySelector('.previewBg');
        if (bg) bg.style.display = 'none';
        const raw = readStageRaw();
        raw.background = { enabled: true, items: [{ materialId: m.id, title: m.title || f.name, kind: 'video' }], seconds: 30, dim: 0, fit: 'cover' };
        try { localStorage.setItem(STAGE_SETTINGS_KEY, JSON.stringify(raw)); } catch {}
        syncStage({ type: 'style', settings: raw });
        await loadMaterials();
        toast('MP4 已同步到大屏并开始播放');
      } catch (e) { toast('MP4 上屏失败：' + e.message); }
    });
  }
  inp.click();
}
const navigateHome = ['mall', 'local', 'owned', 'account', 'materials', 'upload', 'style', 'home'];
document.querySelectorAll('[data-action]').forEach(el => el.addEventListener('click', e => {
  e.preventDefault();
  const a = el.dataset.action;
  if (navigateHome.includes(a)) {
    if (a === 'upload') window.yinshuHomeAction('local');
    else window.yinshuHomeAction(a);
    return;
  }
  if (a === 'cast') return openCastBuy();
  if (a === 'localMall') return openLocalTabInMall();
  if (a === 'deleteMall') {
    if (currentSubView === 'local') return deleteSelectedLocal();
    return toast('请到「管理素材」页签删除素材');
  }
  if (a === 'medley') return goLibrary('medley');
  if (a === 'convert') return goLibrary('convert');
  if (a === 'batch') return goLibrary('batch');
  if (a === 'library') return goLibrary('library');
  if (a === 'log') return downloadDiagnosticsBundle();
  if (a === 'mp4') return pickMp4ForStage();
  if (a === 'lesson') {
    if (window.YinshuTrackSync && typeof window.YinshuTrackSync.openConnectHelp === 'function') return window.YinshuTrackSync.openConnectHelp();
    return openInfoPanel('连接读盘软件教学', `
    <p><b>1. 打开软件</b>：启动 Serato DJ Pro 或 rekordbox 6/7，把歌曲加载到 Deck 并播放。</p>
    <p><b>2. 连接读取</b>：点击顶部「Serato / rekordbox」按钮重新检测；检测到运行后会自动连接并读取当前曲目。</p>
    <p><b>3. 自动跟随</b>：开启「自动跟随」后，已识别的歌曲会随切歌自动同步歌词并上屏。</p>
    <p><b>4. 等待歌曲时</b>：点击「连接方法」查看两个软件的详细配置步骤，或在「当前歌曲」下拉框手动选择曲库歌曲。</p>`);
  }
  if (a === 'support') return openInfoPanel('联系客服', '<p>客服微信：<b>yinshu-dj</b></p><p>客服邮箱：<b>support@yinshu.local</b></p><p>服务时间：每天 10:00–23:00</p>');
  if (a === 'materials') return window.yinshuHomeAction('mall');
  toast('该入口暂不可用');
}));

/* ---------- 假二维码 ---------- */
async function loadQr() {
  try {
    const r = await api('/api/screen/qr');
    if (!r.ok || !r.qr) return;
    try { localStorage.setItem('yinshu.live.qrDefault', r.qr); } catch {}
    let dismissed = false;
    try { dismissed = localStorage.getItem('yinshu.live.qrDismissed') === '1'; } catch {}
    if (!styleState.qr.imageId && dismissed) {
      try { localStorage.removeItem('yinshu.live.qrDismissed'); } catch {}
    }
  } catch {}
}

async function loadScreen() {
  await homeSyncScreen({ syncWelcomeForm: true });
  try {
    const r = await api('/api/screen');
    const s = r.screen || {};
    if (typeof s.brightness === 'number') { if (typeof styleState !== 'undefined' && styleState) styleState.brightness = s.brightness; setBrightness(s.brightness); }
    if (typeof s.blackout === 'boolean') {
      black = s.blackout;
      const bg = $('livePreview') && $('livePreview').querySelector('.previewBg');
      if (bg) bg.style.opacity = black ? '0' : '1';
      if ($('btnBlackout')) $('btnBlackout').textContent = black ? '取消黑场' : '黑场';
    }
  } catch {}
}

$('btnHistoryRefresh').addEventListener('click', loadHistory);
$('historyList').addEventListener('click', e => {
  const add = e.target.closest('[data-history-add]');
  if (add && !add.disabled) return addSetlist(add.dataset.historyAdd);
  const b = e.target.closest('[data-history]');
  if (b && !b.disabled) followHistory(b.dataset.history);
});

$('btnAddSetlist').addEventListener('click', () => {
  const id = $('setlistProject').value;
  if (id) addSetlist(id); else toast('没有可加入的工程，请先识别歌曲');
});
$('setlistList').addEventListener('click', async e => {
  const play = e.target.closest('[data-set-play]');
  if (play) return activateSetlistItem(play.dataset.setPlay);
  const up = e.target.closest('[data-set-up]');
  if (up) { await api('/api/setlist/move', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: up.dataset.setUp, direction: 'up' }) }); return loadSetlist(); }
  const down = e.target.closest('[data-set-down]');
  if (down) { await api('/api/setlist/move', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: down.dataset.setDown, direction: 'down' }) }); return loadSetlist(); }
  const del = e.target.closest('[data-set-del]');
  if (del) { await api('/api/setlist/items/' + del.dataset.setDel, { method: 'DELETE' }); return loadSetlist(); }
});
$('btnSetlistNext').addEventListener('click', async () => {
  const r = await api('/api/setlist/next', { method: 'POST' });
  if (r.setlist && r.setlist.currentId) return activateSetlistItem(r.setlist.currentId);
  toast('歌单是空的');
});
$('btnSetlistPrev').addEventListener('click', async () => {
  const r = await api('/api/setlist/prev', { method: 'POST' });
  if (r.setlist && r.setlist.currentId) return activateSetlistItem(r.setlist.currentId);
  toast('歌单是空的');
});

/* ---------- 歌词样式面板：本地持久化、Canvas 预览与大屏同步 ---------- */
const STYLE_STORAGE_KEY = 'yinshu.live.style.v1';
const STAGE_SETTINGS_KEY = 'lyriclab.stage.settings';
const STAGE_ASSETS_KEY = 'lyriclab.stage.assets';
const STYLE_DEFAULTS = {
  font: 'PingFang SC', fontSize: 95, outline: 3, shadow: true, sweep: 'uniform',
  enter: 'fade', exit: 'fade', enterMs: 0.3, exitMs: 0.3, tailMs: 0.6, glyph: 'sc',
  staggerMs: 0, charRandom: false, hitMs: 380, windowMs: 350,
  emphasisOn: false, emphasisWords: '', emphasisColor: '#ffe24a', emphasisScale: 1.15, emphasisBox: false,
  unsung: '#ffffff', sung: '#20bfff', outlineColor: '#111111',
  triGrad: true, grad1: '#b000c8', grad2: '#7051d6', grad3: '#20a8ec',
  posX: 0, posY: -170, posDrag: false, position: 'bottom',
  motion: 0, fx: 0, fxStrength: 50, effect: 'standard',
  logoShow: false, logo: '', logoAssetId: '', logoName: '', logoSize: 16, logoX: 90, logoY: 8, logoOpacity: 100, logoAnim: 50,
  l3Enable: true, l3Sources: ['welcome', 'song', 'next', 'contact'], l3Welcome: '欢迎光临，我是今晚驻场DJ',
  l3Contact: '如需点歌或互动，请扫码加好友联系 DJ', l3Filter: '', l3Speed: 90, l3Size: 32, l3Density: 82,
  qr: {
    enabled: false, title: '扫码加好友点歌', sub: '微信扫一扫 · 随时点歌互动', imageId: '', dataUrl: '',
    name: '', size: 16, x: 89, y: 50, opacity: 96, position: 'right-middle'
  },
  runPresets: [], activePresetId: '', brightness: 100,
  streamOn: false, streamFx: 'relay', streamDemo: false, streamX: 50, streamY: 16, streamW: 28, streamSize: 100,
  streamGuide: true, streamBg: 'led', streamStarSplit: true, streamQuotes: true, streamDrag: false, streamMatId: '', offset: 0
};
const QR_POSITIONS = {
  'right-middle': [89, 50], 'top-right': [89, 26], 'bottom-right': [89, 76],
  'top-left': [11, 26], 'bottom-left': [11, 76]
};
const LOGO_POSITIONS = { tl: [8, 10], tc: [50, 10], tr: [90, 10], ml: [8, 50], mc: [50, 50], mr: [90, 50], bl: [8, 88], bc: [50, 88], br: [90, 88] };
const STREAM_FX_EFFECT = { relay: 'standard', star: 'club_fs_starry_dream', clear: 'fxInk?', white: 'club_aurora_glass' };
const STREAM_FX_LAYOUT = { relay: 'standard', star: 'poster', clear: 'solo', white: 'lower' };
const STAGE_ENTER_MAP = {
  none: 'none', fade: 'fade', rise: 'fade-up', fall: 'fade-down', left: 'slide-right', right: 'slide-left',
  zoom: 'zoom-in', settle: 'zoom-out', pop: 'bounce-in', 'tilt-left': 'tilt', 'tilt-right': 'tilt',
  'flip-x': 'flip-in', 'flip-y': 'flip-in', wipe: 'wipe', breathe: 'breathe', swing: 'swing'
};
const STAGE_EXIT_MAP = {
  none: 'none', fade: 'fade-out', rise: 'fade-up-out', fall: 'fade-down-out', left: 'slide-out-left', right: 'slide-out-right',
  zoom: 'zoom-out-soft', settle: 'zoom-in-out', pop: 'pop-out', 'tilt-left': 'swing-out', 'tilt-right': 'swing-out',
  'flip-x': 'flip-out', 'flip-y': 'flip-out', wipe: 'wipe-out', breathe: 'blur-out', swing: 'swing-out'
};
STREAM_FX_EFFECT.clear = 'fxInkBurst';
const STREAM_FX_SRC = { relay: 'dual_stack', star: 'starlight', clear: 'qingxu', white: 'fuguang' };
const STREAM_BG_SRC = { led: 'material', green916: 'green_916', greenFull: 'green_full', black916: 'black_916', none: 'material' };
const STREAM_FX_NAMES = { relay: '上下接力 · 纯净双排', star: '细碎星光', clear: '清叙', white: '浮光映白' };

const FONT_STACK = {
  'Smiley Sans': '"Smiley Sans","Microsoft YaHei",sans-serif',
  'Alibaba PuHuiTi 3 Black': '"Alibaba PuHuiTi 3 Black","Microsoft YaHei",sans-serif',
  'Noto Sans SC Heavy': '"Noto Sans SC Heavy","Microsoft YaHei",sans-serif',
  'HarmonyOS Sans SC Black': '"HarmonyOS Sans SC Black","Microsoft YaHei",sans-serif',
  'MiSans Heavy': '"MiSans Heavy","Microsoft YaHei",sans-serif',
  'ZCOOL KuaiLe': '"ZCOOL KuaiLe","Microsoft YaHei",cursive',
  'ZCOOL QingKe HuangYou': '"ZCOOL QingKe HuangYou","Microsoft YaHei",sans-serif',
  'Anton': '"Anton",Impact,"Arial Black",sans-serif',
  'Bebas Neue': '"Bebas Neue","Arial Narrow",Impact,sans-serif',
  'Audiowide': '"Audiowide","Microsoft YaHei",sans-serif',
  'Black Ops One': '"Black Ops One","Microsoft YaHei",sans-serif',
  'Bungee': '"Bungee","Microsoft YaHei",sans-serif',
  'Chakra Petch': '"Chakra Petch","Microsoft YaHei",sans-serif',
  'Michroma': '"Michroma","Microsoft YaHei",sans-serif',
  'Monoton': '"Monoton","Microsoft YaHei",sans-serif',
  'Orbitron': '"Orbitron","Microsoft YaHei",sans-serif',
  'Press Start 2P': '"Press Start 2P","Microsoft YaHei",monospace',
  'Rubik Glitch': '"Rubik Glitch","Microsoft YaHei",sans-serif',
  'Russo One': '"Russo One","Microsoft YaHei",sans-serif',
  'Saira Stencil One': '"Saira Stencil One","Microsoft YaHei",sans-serif',
  'Space Grotesk': '"Space Grotesk","Microsoft YaHei",sans-serif',
  'Syncopate': '"Syncopate","Microsoft YaHei",sans-serif',
  'Impact': 'Impact,"Arial Black",sans-serif',
  'Arial Black': '"Arial Black",Arial,sans-serif',
  'Microsoft YaHei': '"Microsoft YaHei","PingFang SC",sans-serif',
  'SimHei': 'SimHei,"Microsoft YaHei",sans-serif',
  'SimSun': 'SimSun,"Songti SC",serif',
  'KaiTi': 'KaiTi,"Kaiti SC",serif',
  'PingFang SC': '"PingFang SC","Microsoft YaHei",sans-serif',
  'Hiragino Sans GB': '"Hiragino Sans GB","Microsoft YaHei",sans-serif',
  'Heiti SC': 'SimHei,"Microsoft YaHei",sans-serif',
  'Songti SC': 'SimSun,"Songti SC",serif',
  'Kaiti SC': 'KaiTi,"Kaiti SC",serif',
  'PingFang TC': '"PingFang TC","Microsoft JhengHei",sans-serif',
  'Heiti TC': '"Microsoft JhengHei",sans-serif',
  'Songti TC': '"PMingLiU",serif',
  'Kaiti TC': '"DFKai-SB",KaiTi,serif',
  'Arial': 'Arial,Helvetica,sans-serif',
  'Helvetica Neue': '"Helvetica Neue",Helvetica,Arial,sans-serif',
  'Avenir Next': '"Avenir Next",Avenir,Arial,sans-serif',
  'Georgia': 'Georgia,serif',
  'Times New Roman': '"Times New Roman",serif',
  'Verdana': 'Verdana,sans-serif'
};

const MOTION_TEMPLATES = [
  ['经典默认', '经典', '白字蓝扫，双行居中不抢戏'],
  ['满屏流动词墙', '剪映满屏', '流动极光 · 满屏五句瀑布'],
  ['全屏黑胶唱片', '剪映满屏', '巨幕黑胶 · 频谱环 + 滚动词'],
  ['运镜冲击大字', '剪映满屏', '推拉倾镜 · 巨字水印爆燃'],
  ['双色水波流光', '剪映满屏', '丝绸水波 · 错落拆分星芒'],
  ['国潮水墨满屏', '剪映满屏', '流云远山 · 多列竖排金墨'],
  ['赛博霓虹全屏', '剪映满屏', '透视网格 · 上下频谱电音场'],
  ['港风霓虹满屏', '剪映满屏', '复古灯牌 · 王家卫电影霓虹'],
  ['潮牌气泡卡点', '剪映满屏', '逐词贴纸 · 弹跳色块满屏'],
  ['电影剧照宽屏', '剪映满屏', '丁达尔光 · 2.39:1 宽银幕'],
  ['浪漫星河情书', '剪映满屏', '流星银河 · 樱粉流光星芒'],
  ['赛博霓虹频谱', '电音爆款', '双色频谱 · 电音扫字'],
  ['3D 鎏金舞台', '夜店奢华', '立体鎏金 · 流光金粉'],
  ['剪映爆款冲击大字', '剪映同款', '弹跳色块 · 逐词强调'],
  ['国潮竖排金墨', '国潮氛围', '竖排金墨 · 朱红印章'],
  ['港风复古霓虹灯牌', '复古港风', '双管霓虹 · 呼吸灯牌'],
  ['极光毛玻璃歌词卡', '高级质感', '极光流边 · 透视字卡'],
  ['烈焰燃爆卡点', '高燃蹦迪', '烈焰渐变 · 飞溅火星'],
  ['电音激光故障风', '蹦迪电音', '扫射激光 · 色差故障'],
  ['KTV 炫彩星火扫字', 'K歌必选', '炫彩扫字 · 星火跟随'],
  ['电影史诗宽屏', '抒情大气', '香槟金字 · 宽屏光晕'],
  ['锁屏歌词', '场景歌词卡', '手机锁屏 · 时间通知 · 歌词逐条弹出'],
  ['正在播放', '场景歌词卡', '专辑卡 · 进度条 · 环境光歌词']
];

const FX_TEMPLATES = [
  ['电音脉冲', '歌词特效·样片', '句初砰跳 · 脉冲楔'],
  ['霓虹跑马', '歌词特效·样片', '沿边光带跑（光带跑，非字跑）'],
  ['玻璃碎裂', '歌词特效·样片', '字砸屏 · 碎面外崩'],
  ['粒子拼装', '歌词特效·精修', '500ms 旋涡汇聚 · 落定闪光'],
  ['彩色故障', '歌词特效·样片', 'RGB 错位 · 窗口节拍归位'],
  ['液态水银', '歌词特效·扩容', '金属流光狂扫 · 换句弹一下'],
  ['地铁跑字', '歌词特效·扩容', '线路冲入 · 站点亮点'],
  ['激光刻字', '歌词特效·扩容', '细线扫刻 · 字随进度显'],
  ['爆裂字幕条', '歌词特效·扩容', '粗条砸入 · hit 抖动'],
  ['超新星', '歌词特效·扩容', '中心爆开 · 光环外扩'],
  ['镭射刀光', '歌词特效·精修', '双刀斜切 · 刀锋火花合拢'],
  ['镜面反弹', '歌词特效·扩容', '镜像对撞 · 外弹淡出'],
  ['热浪扭曲', '歌词特效·精修', '升温入场 · 曦流热气扭曲'],
  ['聚光追光', '歌词特效·精修', '追光随扫色 · 光束浮尘'],
  ['全息悬浮', '歌词特效·精修', '投影基座 · 扫描故障悬浮'],
  ['火焰字雨', '歌词特效·精修', '火雨落定 · 落地火星飞溅'],
  ['水墨炸开', '歌词特效·精修', '墨滴坠入 · 墨浪晕开显字'],
  ['星爆弹幕', '歌词特效·精修', '星光飞入 · 聚字持续闪烁'],
  ['雷暴闪字', '歌词特效·精修', '多道闪电 · 频闪落定'],
  ['词级缩放变色', '词级特效', '当前词放大 · 变色 · 其余词退后'],
  ['高亮框', '词级特效', '色块跟随当前词 · 逐词高亮']
];

const MOTION_IDS = [
  'standard', 'club_fs_aurora_wall', 'club_fs_vinyl_stage', 'club_fs_kinetic_cam',
  'club_fs_ripple_flow', 'club_fs_guochao_scroll', 'club_fs_cyber_matrix', 'club_fs_hk_neon_street',
  'club_fs_pop_stickers', 'club_fs_cinema_widescreen', 'club_fs_starry_dream', 'club_cyber_spectrum',
  'club_gold_3d', 'club_jianying_impact', 'club_guochao_ink', 'club_hk_neon',
  'club_aurora_glass', 'club_flame_drop', 'club_laser_glitch', 'club_ktv_spark', 'club_cinema_epic',
  'club_lock_screen', 'club_now_playing'
];
const FX_IDS = [
  'fxPulse', 'fxNeonMarquee', 'fxGlassShatter', 'fxParticleAssemble', 'fxColorGlitch',
  'fxMercury', 'fxMetroRun', 'fxLaserEtch', 'fxBarSlam', 'fxSupernova',
  'fxLaserSlash', 'fxMirrorBounce', 'fxHeatWave', 'fxSpotFollow', 'fxHoloFloat',
  'fxFireRain', 'fxInkBurst', 'fxStarBarrage', 'fxThunderFlash',
  'fxWordScaleColor', 'fxHighlightBox'
];
const PREVIEW_LINES = [];

function makeDemoTimeline() {
  return {
    durationMs: 8000,
    segments: PREVIEW_LINES.map((l, i) => ({ id: i, startMs: l.start * 1000, endMs: l.end * 1000, text: l.text }))
  };
}

let previewTimeline = makeDemoTimeline();
let previewLyricsHidden = false;
let previewTitle = '';
let previewAudioId = '';
let previewProjectId = '';
let previewIsDemo = true;
let previewPlaying = true;
let previewBaseMs = 0;
let previewBaseAt = performance.now();
let previewRate = 1;
let liveTrackInfo = { current: null, next: null };
let stageStyleTick = 0;

function normalizeQrState(q) {
  const base = STYLE_DEFAULTS.qr;
  const v = Object.assign({}, base, q && typeof q === 'object' ? q : {});
  v.enabled = v.enabled === true;
  v.title = String(v.title || base.title).slice(0, 24);
  v.sub = String(v.sub || '').slice(0, 40);
  v.size = Math.max(11, Math.min(24, Number(v.size) || base.size));
  v.x = Math.max(6, Math.min(94, Number(v.x) || base.x));
  v.y = Math.max(10, Math.min(90, Number(v.y) || base.y));
  v.opacity = Math.max(65, Math.min(100, Number(v.opacity) || base.opacity));
  return v;
}
function normalizeStyleState(raw) {
  const merged = Object.assign({}, STYLE_DEFAULTS, raw && typeof raw === 'object' ? raw : {});
  merged.qr = normalizeQrState(merged.qr);
  merged.posX = Math.max(-144, Math.min(144, Number(merged.posX) || 0));
  merged.posY = Math.max(-600, Math.min(60, Number(merged.posY) || 0));
  merged.fontSize = Math.max(32, Math.min(96, Number(merged.fontSize) || 95));
  merged.outline = Math.max(0, Math.min(8, Number(merged.outline) || 0));
  merged.shadow = merged.shadow !== false;
  merged.enterMs = Math.max(0, Math.min(2, Number(merged.enterMs) || 0.3));
  merged.exitMs = Math.max(0, Math.min(2, Number(merged.exitMs) || 0.3));
  merged.tailMs = Math.max(0, Math.min(3, Number(merged.tailMs) || 0.6));
  merged.staggerMs = Math.max(0, Math.min(80, Number(merged.staggerMs) || 0));
  merged.charRandom = merged.charRandom === true;
  merged.hitMs = Math.max(100, Math.min(1000, Number(merged.hitMs) || 380));
  merged.windowMs = Math.max(100, Math.min(1000, Number(merged.windowMs) || 350));
  merged.emphasisOn = merged.emphasisOn === true;
  merged.emphasisWords = typeof merged.emphasisWords === 'string' ? merged.emphasisWords.slice(0, 120) : '';
  merged.emphasisColor = /^#[0-9a-f]{6}$/i.test(merged.emphasisColor || '') ? merged.emphasisColor : '#ffe24a';
  merged.emphasisScale = Math.max(1, Math.min(1.6, Number(merged.emphasisScale) || 1.15));
  merged.emphasisBox = merged.emphasisBox === true;
  merged.sweep = merged.sweep === 'follow' ? 'follow' : 'uniform';
  if (!Array.isArray(merged.l3Sources)) merged.l3Sources = STYLE_DEFAULTS.l3Sources.slice();
  if (!Array.isArray(merged.runPresets)) merged.runPresets = [];
  merged.logoSize = Math.max(5, Math.min(30, Number(merged.logoSize) || 16));
  merged.brightness = Math.max(0, Math.min(100, Number(merged.brightness) || 100));
  merged.position = ['top', 'middle', 'bottom'].includes(merged.position) ? merged.position : 'bottom';
  merged.streamX = Math.max(12, Math.min(88, Math.round(Number(merged.streamX) || 50)));
  merged.streamY = Math.max(6, Math.min(90, Math.round(Number(merged.streamY) || 16)));
  merged.streamW = Math.max(16, Math.min(86, Math.round(Number(merged.streamW) || 28)));
  merged.streamSize = Math.max(50, Math.min(185, Math.round(Number(merged.streamSize) || 100)));
  merged.streamGuide = merged.streamGuide !== false;
  merged.streamDemo = merged.streamDemo === true;
  merged.streamStarSplit = merged.streamStarSplit !== false;
  merged.streamQuotes = merged.streamQuotes !== false;
  merged.streamDrag = merged.streamDrag === true;
  if (!['relay', 'star', 'clear', 'white'].includes(merged.streamFx)) merged.streamFx = 'relay';
  if (!['led', 'green916', 'greenFull', 'black916', 'none'].includes(merged.streamBg)) merged.streamBg = 'led';
  if (!merged.effect) merged.effect = (merged.motion > 0 && MOTION_IDS[merged.motion]) || (merged.fx > 0 && FX_IDS[merged.fx]) || 'standard';
  if (!MOTION_IDS.includes(merged.effect) && !FX_IDS.includes(merged.effect)) {
    merged.effect = 'standard';
    merged.motion = 0;
    merged.fx = 0;
  }
  if (Array.isArray(merged.runPresets)) {
    merged.runPresets = merged.runPresets.filter(p => !(p && p.id === 'derived:derived_tornado_pillar'));
  }
  if (!FONT_STACK[merged.font]) merged.font = 'PingFang SC';
  return merged;
}
function loadStyleState() {
  try {
    const raw = localStorage.getItem(STYLE_STORAGE_KEY);
    if (raw) return normalizeStyleState(JSON.parse(raw));
  } catch {}
  return normalizeStyleState({});
}
let styleState = loadStyleState();
/* ---------- 本曲歌词偏移：按歌曲持久化，切歌自动恢复；与全局偏移叠加生效 ---------- */
let trackOffsetMs = 0;
let trackOffsetCtxSig = '';
let trackOffsetSeq = 0;
function totalLyricOffsetMs() { return (Number(styleState.offset) || 0) + (Number(trackOffsetMs) || 0); }
function updateTrackOffsetView() {
  if ($('trackOffsetVal')) $('trackOffsetVal').textContent = ((Number(trackOffsetMs) || 0) / 1000).toFixed(1) + ' 秒';
}
function currentTrackOffsetCtx() {
  const live = (lastLiveSnapshot && getLiveTrackFromState(lastLiveSnapshot)) || null;
  return {
    projectId: previewProjectId || '',
    trackKey: (live && live.trackKey) || '',
    file: (live && live.file) || '',
    title: previewTitle || (live && live.title) || '',
    artist: (live && live.artist) || ''
  };
}
async function loadTrackOffsetFor(ctx) {
  const c = ctx || {};
  const sig = [c.projectId || '', c.trackKey || '', c.file || '', c.title || ''].join('|');
  if (!sig.replace(/\|/g, '')) { trackOffsetMs = 0; trackOffsetCtxSig = ''; updateTrackOffsetView(); return; }
  if (sig === trackOffsetCtxSig) return;
  trackOffsetCtxSig = sig;
  const seq = ++trackOffsetSeq;
  try {
    const q = new URLSearchParams();
    if (c.projectId) q.set('projectId', c.projectId);
    if (c.trackKey) q.set('trackKey', c.trackKey);
    if (c.file) q.set('file', c.file);
    if (c.title) q.set('title', c.title);
    if (c.artist) q.set('artist', c.artist);
    const r = await api('/api/live/offset?' + q.toString());
    if (seq !== trackOffsetSeq) return;
    trackOffsetMs = Number(r && r.offsetMs) || 0;
    updateTrackOffsetView();
    syncStageSettings(true);
  } catch {
    if (seq !== trackOffsetSeq) return;
    trackOffsetMs = 0;
    updateTrackOffsetView();
  }
}
function resetTrackOffset() {
  trackOffsetCtxSig = '';
  trackOffsetMs = 0;
  updateTrackOffsetView();
}
async function saveTrackOffset(nextMs) {
  const ctx = currentTrackOffsetCtx();
  const c = nextMs == null ? 0 : Math.max(-3000, Math.min(3000, Math.round(Number(nextMs) / 10) * 10));
  try {
    const r = await api('/api/live/offset', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...ctx, offsetMs: c })
    });
    if (!r || !r.ok) throw new Error((r && r.error) || '保存失败');
    trackOffsetMs = Number(r.offsetMs) || 0;
    updateTrackOffsetView();
    syncStageSettings(true);
    toast(`本曲偏移：${(trackOffsetMs / 1000).toFixed(1)} 秒（已保存，下次切到本曲自动生效）`);
  } catch (e) { toast('本曲偏移保存失败：' + (e && e.message ? e.message : '网络错误')); }
}
function saveStyleState() {
  try { localStorage.setItem(STYLE_STORAGE_KEY, JSON.stringify(styleState)); } catch {}
  const st = $('styleSaveStatus');
  if (st) st.textContent = '已自动保存 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

/* ---------- 大屏设置与大屏资源桥接 ---------- */
function readStageRaw() {
  try {
    const raw = JSON.parse(localStorage.getItem(STAGE_SETTINGS_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}
function loadStageAssets() {
  try {
    const raw = JSON.parse(localStorage.getItem(STAGE_ASSETS_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}
function persistStageAsset(id, dataUrl) {
  if (!id || !dataUrl) return;
  const map = loadStageAssets();
  map[id] = dataUrl;
  const keys = Object.keys(map);
  while (keys.length > 14) delete map[keys.shift()];
  try { localStorage.setItem(STAGE_ASSETS_KEY, JSON.stringify(map)); }
  catch {
    const keep = keys.slice(-4);
    const slim = {}; keep.forEach(k => { if (map[k]) slim[k] = map[k]; });
    try { localStorage.setItem(STAGE_ASSETS_KEY, JSON.stringify(slim)); } catch {}
  }
}
function removeStageAsset(id) {
  if (!id) return;
  const map = loadStageAssets();
  if (map[id]) {
    delete map[id];
    try { localStorage.setItem(STAGE_ASSETS_KEY, JSON.stringify(map)); } catch {}
  }
}
function newAssetId(prefix) { return (prefix || 'a') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
function fileToDataUrl(file, maxSide) {
  return new Promise((resolve, reject) => {
    if (!file) return reject(new Error('未选择文件'));
    if (file.size > 8 * 1024 * 1024) return reject(new Error('图片不能超过 8MB'));
    const rd = new FileReader();
    rd.onerror = () => reject(new Error('图片读取失败'));
    rd.onload = () => {
      const raw = String(rd.result || '');
      if (file.type === 'image/gif' || !maxSide) return resolve(raw);
      const img = new Image();
      img.onload = () => {
        let w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
        const max = maxSide;
        if (Math.max(w, h) > max) { const k = max / Math.max(w, h); w = Math.round(w * k); h = Math.round(h * k); }
        try {
          const c = document.createElement('canvas');
          c.width = Math.max(1, w); c.height = Math.max(1, h);
          const ctx = c.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          const png = c.toDataURL('image/png');
          resolve(png.length <= raw.length ? png : raw);
        } catch { resolve(raw); }
      };
      img.onerror = () => resolve(raw);
      img.src = raw;
    };
    rd.readAsDataURL(file);
  });
}
function getStyleAssetUrl(id) {
  if (!id) return '';
  const v = loadStageAssets()[id];
  return typeof v === 'string' ? v : '';
}

function cleanLiveTrack(track) {
  if (!track) return { title: '', artist: '', display: '', valid: false };
  const title = String(track.title || track.name || '').trim();
  const artist = String(track.artist || '').trim();
  if (!title) return { title: '', artist, display: '', valid: false };
  if (window.FanyuTrackCleaner300 && window.FanyuTrackCleaner300.cleanTrackDisplay) {
    try {
      const r = window.FanyuTrackCleaner300.cleanTrackDisplay({ title, artist, blockWords: styleState.l3Filter || '' });
      const outTitle = String((r && r.title) || '').trim();
      const outArtist = String((r && r.artist) || '').trim();
      const display = String((r && r.display) || [outArtist, outTitle].filter(Boolean).join(' - ')).trim();
      const ok = r && r.ok !== false && outTitle && outTitle !== '未知歌曲';
      return { title: ok ? outTitle : '', artist: outArtist, display: ok ? display : '', valid: !!ok };
    } catch {}
  }
  let t = title.replace(/https?:\/\/\S+/gi, ' ').replace(/(?:微信|vx|wx|qq|电话)[:：]?\s*[\w-]{3,}/gi, ' ');
  const words = String(styleState.l3Filter || '').split(/[,，\n\r]+/).map(x => x.trim()).filter(Boolean);
  words.forEach(w => { t = t.split(w).join(' '); });
  t = t.replace(/[\[\]【】]/g, ' ').replace(/\s+/g, ' ').trim();
  return { title: t, artist, display: [artist, t].filter(Boolean).join(' - '), valid: !!t };
}

function mapFontForStage(font, glyph) {
  let f = font || 'PingFang SC';
  if (glyph === 'tc' && window.FanyuZhConvert && window.FanyuZhConvert.fontForTraditional) {
    try { f = window.FanyuZhConvert.fontForTraditional(f, 'traditional'); } catch {}
  }
  return f;
}
function buildStreamConfig() {
  const s = styleState;
  const raw = {
    enabled: !!s.streamOn,
    effect: STREAM_FX_SRC[s.streamFx] || 'dual_stack',
    bgMode: STREAM_BG_SRC[s.streamBg] || 'material',
    showGuide: s.streamGuide !== false,
    demoPreview: !!s.streamDemo,
    boxX: s.streamX,
    boxY: s.streamY,
    boxWidth: s.streamW,
    fontScale: s.streamSize,
    starlightSplit: s.streamStarSplit !== false,
    fuguangQuotes: s.streamQuotes !== false
  };
  if (window.FanyuStreamEngine && window.FanyuStreamEngine.sanitizeState) {
    try { return window.FanyuStreamEngine.sanitizeState(raw); } catch {}
  }
  return raw;
}
function syncStreamPanelControls() {
  const s = styleState;
  if ($('streamDemo')) $('streamDemo').checked = !!s.streamDemo;
  if ($('streamStarSplit')) $('streamStarSplit').checked = s.streamStarSplit !== false;
  if ($('streamQuotes')) $('streamQuotes').checked = s.streamQuotes !== false;
  if ($('streamDragBtn')) {
    $('streamDragBtn').classList.toggle('active', !!s.streamDrag);
    $('streamDragBtn').setAttribute('aria-pressed', String(!!s.streamDrag));
    $('streamDragBtn').textContent = s.streamDrag ? '已开启拖拽：在预览画面上拖位置 / 拉宽窄大小' : '在预览画面上鼠标拖位置 / 拉宽窄大小';
  }
  if ($('btnStreamToggle')) {
    $('btnStreamToggle').classList.toggle('active', !!s.streamOn);
    $('btnStreamToggle').textContent = s.streamOn ? '关闭直播模式' : '开启直播模式';
  }
  if ($('streamState')) $('streamState').textContent = s.streamOn ? ('直播模式运行中 · ' + (STREAM_FX_NAMES[s.streamFx] || '上下接力')) : '直播模式已关闭';
  if ($('btnLiveModeTag')) {
    const liveBtn = $('btnLiveModeTag');
    liveBtn.textContent = s.streamOn ? '直播模式 · 已开' : '直播模式 · 已关';
    liveBtn.classList.toggle('on', !!s.streamOn);
    liveBtn.setAttribute('aria-pressed', s.streamOn ? 'true' : 'false');
  }
  document.querySelectorAll('#streamCards button').forEach(x => x.classList.toggle('active', x.dataset.streamFx === s.streamFx));
  document.querySelectorAll('#streamBg button').forEach(x => x.classList.toggle('active', x.dataset.bg === s.streamBg));
  const ed = $('streamBoxEditor');
  if (ed) {
    const show = !!(s.streamOn && s.streamDrag);
    ed.hidden = !show;
    if (show) {
      const estH = Math.max(14, Math.min(36, 18.5 * (s.streamSize / 100)));
      ed.style.width = s.streamW + '%';
      ed.style.height = estH + '%';
      ed.style.left = (s.streamX - s.streamW / 2) + '%';
      ed.style.top = (s.streamY - estH / 2) + '%';
      if ($('streamBoxSizeTag')) $('streamBoxSizeTag').textContent = '宽 ' + s.streamW + '% · 字 ' + s.streamSize + '%';
    }
  }
}
function buildStageSettingsPatch() {
  const s = styleState;
  const effect = s.effect || 'standard';
  const raw = readStageRaw();
  const prev = raw && typeof raw === 'object' ? raw : {};
  const font = mapFontForStage(s.font, s.glyph);
  const patch = {
    fontSize: Math.max(2, Math.min(12, s.fontSize / 18.4)),
    fontCjk: font,
    fontLatin: font,
    sungColor: s.sung,
    unsungColor: s.unsung,
    strokeColor: s.outlineColor,
    strokeWidth: Math.max(0, Math.min(12, s.outline)),
    shadow: { enabled: !!s.shadow, color: '#000000', blur: 14, x: 0, y: 5, opacity: 55 },
    gradient: { enabled: !!s.triGrad, c0: s.sung, c1: s.grad2, c2: s.grad1, sweep: s.sweep === 'follow' ? 'follow' : 'even' },
    enter: STAGE_ENTER_MAP[s.enter] || 'fade',
    exit: STAGE_EXIT_MAP[s.exit] || 'fade-out',
    variant: s.glyph === 'tc' ? 's2t' : 'off',
    holdTail: s.tailMs > 0,
    fadeInMs: Math.max(100, Math.min(2000, Math.round(s.enterMs * 1000))),
    fadeOutMs: Math.max(100, Math.min(2000, Math.round(s.exitMs * 1000))),
    tailHoldMs: Math.max(0, Math.min(3000, Math.round(s.tailMs * 1000))),
    staggerMs: Math.max(0, Math.min(80, Math.round(Number(s.staggerMs) || 0))),
    charRandom: !!s.charRandom,
    hitMs: Math.max(100, Math.min(1000, Math.round(Number(s.hitMs) || 380))),
    windowMs: Math.max(100, Math.min(1000, Math.round(Number(s.windowMs) || 350))),
    emphasis: {
      enabled: !!s.emphasisOn,
      words: s.emphasisWords || '',
      color: s.emphasisColor || '#ffe24a',
      scale: Math.max(1, Math.min(1.6, Number(s.emphasisScale) || 1.15)),
      box: !!s.emphasisBox
    },
    offsetX: Math.max(-30, Math.min(30, s.posX / 19.2 + (s.position === 'top' ? 0 : 0))),
    offsetY: Math.max(-30, Math.min(30, s.posY / 10.8 + (s.position === 'top' ? -12 : s.position === 'middle' ? -8 : 0))),
    position: ['top', 'middle', 'bottom'].includes(s.position) ? s.position : 'bottom',
    template: effect === 'standard' ? '' : effect,
    intensity: Math.max(0, Math.min(1, Number(s.fxStrength) / 100)),
    layout: prev.layout && window.StageStyle && window.StageStyle.LAYOUT_IDS && window.StageStyle.LAYOUT_IDS.has(prev.layout) ? prev.layout : 'standard',
    ticker: {
      enabled: !!s.l3Enable, text: s.l3Welcome, speed: s.l3Speed, fontSize: s.l3Size, opacity: s.l3Density,
      showWelcome: (s.l3Sources || []).includes('welcome'), welcomeText: s.l3Welcome,
      showCurrent: (s.l3Sources || []).includes('song'), showNext: (s.l3Sources || []).includes('next'),
      showContact: (s.l3Sources || []).includes('contact'), contactText: s.l3Contact, blockWords: s.l3Filter || ''
    },
    qr: {
      enabled: !!s.qr.enabled && !!s.qr.imageId, title: s.qr.title, sub: s.qr.sub, imageId: s.qr.imageId || '',
      size: s.qr.size, x: s.qr.x, y: s.qr.y, opacity: s.qr.opacity
    },
    logo: {
      enabled: !!s.logoShow && !!s.logoAssetId, imageId: s.logoAssetId || '', kind: 'image',
      size: Math.max(5, Math.min(30, s.logoSize)), x: s.logoX, y: s.logoY, opacity: s.logoOpacity, anim: s.logoAnim
    },
    portrait: {
      enabled: false, caption: 'standard',
      safe: true, green: false
    }
  };
  if (effect !== 'standard' && window.StageStyle && window.StageStyle.applyTemplate) {
    const tpl = window.StageStyle.applyTemplate(effect) || {};
    const derivedActive = typeof s.activePresetId === 'string' && s.activePresetId.indexOf('derived:') === 0;
    if (tpl.template) {
      patch.layout = tpl.layout || patch.layout;
      if (derivedActive) {
        /* 派生预设自带配色与入场参数，优先透传，避免被底层模板默认值覆盖 */
        patch.unsungColor = s.unsung || tpl.unsungColor || patch.unsungColor;
        patch.sungColor = s.sung || tpl.sungColor || patch.sungColor;
        patch.glowColor = s.sung || tpl.glowColor || patch.glowColor;
        patch.enter = STAGE_ENTER_MAP[s.enter] || patch.enter || tpl.enter;
        patch.exit = STAGE_EXIT_MAP[s.exit] || patch.exit || tpl.exit;
      } else {
        /* 用户手动选择的字体优先，模板只提供默认字体 */
        patch.unsungColor = tpl.unsungColor || patch.unsungColor;
        patch.sungColor = tpl.sungColor || patch.sungColor;
        patch.glowColor = tpl.glowColor || patch.glowColor;
        patch.enter = STAGE_ENTER_MAP[s.enter] || tpl.enter || patch.enter;
        patch.exit = STAGE_EXIT_MAP[s.exit] || tpl.exit || patch.exit;
      }
      patch.intensity = Math.max(0, Math.min(1, Number(s.fxStrength) / 100));
    }
  }
  return patch;
}

function syncStageSettings(immediate) {
  const run = () => {
    const patch = buildStageSettingsPatch();
    const merged = Object.assign({}, readStageRaw(), patch);
    try { localStorage.setItem(STAGE_SETTINGS_KEY, JSON.stringify(merged)); } catch {}
    try { localStorage.setItem('lyriclab.stage.screenMode', screenMode || 'contain'); } catch {}
    syncStage({ type: 'style', settings: merged });
    syncStage({ type: 'stream', streamMode: buildStreamConfig() });
    syncStage({ type: 'control', screenMode: screenMode || 'contain', offsetMs: totalLyricOffsetMs(), lagEco: !!lagEco, autoLean: isAutoLean(), leanReason: currentAutoLeanReason() });
  };
  if (immediate) { clearTimeout(stageStyleTick); run(); return; }
  clearTimeout(stageStyleTick);
  stageStyleTick = setTimeout(run, 40);
}

function currentPreviewMs(now) {
  const dur = Math.max(1, Number(previewTimeline && previewTimeline.durationMs) || 8000);
  if (previewIsDemo) return (Math.max(0, now - previewBaseAt) * (previewPlaying ? 1 : 0) + previewBaseMs) % dur;
  const raw = previewPlaying ? (previewBaseMs + (now - previewBaseAt) * previewRate) : previewBaseMs;
  const wrapped = ((raw % dur) + dur) % dur;
  return Math.max(0, Math.min(dur - 1, wrapped));
}
function replayPreviewEffectDemo() {
  const now = performance.now();
  if (previewIsDemo) {
    previewBaseAt = now - 60;
    previewBaseMs = 0;
    previewPlaying = true;
    previewRate = 1;
    canvasPreviewLastPaint = 0;
    syncStage({ type: 'state', preview: true, source: 'preview', playing: true, currentTimeMs: 60, rate: 1 });
    return;
  }
  // 真实工程也重播当前句的特效入场：把预览定位到当前句开头 40ms，不换句、不打乱歌词
  const cur = currentPreviewMs(now);
  const segs = (previewTimeline && Array.isArray(previewTimeline.segments)) ? previewTimeline.segments : [];
  let start = 0;
  for (const seg of segs) {
    const s0 = Number(seg.startMs) || 0;
    if (s0 <= cur) start = s0; else break;
  }
  previewBaseMs = Math.max(0, start + 40);
  previewBaseAt = now;
  previewPlaying = true;
  previewRate = 1;
  canvasPreviewLastPaint = 0;
  syncStage({ type: 'state', preview: true, source: 'preview', playing: true, currentTimeMs: previewBaseMs, rate: 1 });
}
function previewLinesForCanvas() {
  if (previewLyricsHidden) return [];
  const lines = previewTimeline && Array.isArray(previewTimeline.segments)
    ? previewTimeline.segments.map(seg => ({ start: (Number(seg.startMs) || 0) / 1000, end: (Number(seg.endMs) || 0) / 1000, text: String(seg.text || '') })).filter(x => x.text && x.end > x.start)
    : [];
  if (!lines.length) return [];
  if (styleState.glyph === 'tc' && window.FanyuZhConvert && window.FanyuZhConvert.convertLines) {
    try { return window.FanyuZhConvert.convertLines(lines, 'traditional'); } catch {}
  }
  return lines;
}
function setPreviewTimeline(tl, title, audioId, projectId) {
  if (tl && Array.isArray(tl.segments) && tl.segments.length) {
    previewLyricsHidden = false;
    previewTimeline = tl;
    previewTitle = title || '';
    previewAudioId = audioId || '';
    previewProjectId = projectId || '';
    previewIsDemo = false;
    previewBaseMs = 0;
    previewBaseAt = performance.now();
    previewRate = 1;
    // 切到本曲时自动恢复上次保存的「本曲偏移」；没有保存过则为 0
    const liveForOffset = (lastLiveSnapshot && getLiveTrackFromState(lastLiveSnapshot)) || null;
    loadTrackOffsetFor({
      projectId: projectId || '',
      trackKey: (liveForOffset && liveForOffset.trackKey) || '',
      file: (liveForOffset && liveForOffset.file) || '',
      title: title || (liveForOffset && liveForOffset.title) || '',
      artist: (liveForOffset && liveForOffset.artist) || ''
    });
  } else {
    previewTimeline = makeDemoTimeline();
    previewTitle = title || '';
    previewAudioId = '';
    previewProjectId = '';
    previewIsDemo = true;
    previewBaseMs = 0;
    previewBaseAt = performance.now();
    previewRate = 1;
    previewPlaying = true;
    resetTrackOffset();
  }
  syncStage({
    type: 'timeline', preview: true, timeline: previewTimeline, title: previewTitle,
    audioId: previewAudioId, projectId: previewProjectId
  });
  sendStageSnapshot();
}
function sendStageSnapshot() {
  let merged = readStageRaw();
  try { merged = JSON.parse(localStorage.getItem(STAGE_SETTINGS_KEY) || '{}'); } catch {}
  syncStage({ type: 'style', settings: merged });
  syncStage({ type: 'stream', streamMode: buildStreamConfig() });
  syncStage({ type: 'control', screenMode: screenMode || 'contain', offsetMs: totalLyricOffsetMs(), brightness: Number(styleState.brightness) || 100, blackout: !!black, lagEco: !!lagEco, autoLean: isAutoLean(), leanReason: currentAutoLeanReason() });
  if (previewTimeline && previewTimeline.segments) {
    syncStage({ type: 'timeline', preview: true, timeline: previewTimeline, title: previewTitle, audioId: previewAudioId, projectId: previewProjectId });
  }
  const now = performance.now();
  syncStage({
    type: 'state', preview: true, source: 'preview', playing: previewPlaying,
    currentTimeMs: currentPreviewMs(now), rate: previewRate || 1,
    title: previewTitle, audioId: previewAudioId, projectId: previewProjectId
  });
  syncStageOverlay();
}
function trackStyleInfoNow() {
  const s = styleState;
  let styleKey = 'standard';
  let styleName = '经典默认';
  if (s.streamOn) {
    const fx = s.streamFx || 'relay';
    styleKey = 'stream:' + fx;
    styleName = '直播模式 · ' + ({ relay: '上下接力', star: '细碎星光', clear: '清叙', white: '浮光映白' }[fx] || '上下接力');
  } else if ((s.effect || 'standard') !== 'standard') {
    styleKey = String(s.effect);
    const mi = MOTION_IDS.indexOf(s.effect);
    const fi = FX_IDS.indexOf(s.effect);
    if (mi > 0) styleName = MOTION_TEMPLATES[mi][0];
    else if (fi >= 0) styleName = '特效 · ' + FX_TEMPLATES[fi][0];
  }
  return { styleKey, styleName };
}
function currentTrackMaterialIdNow() {
  try {
    normalizeScreenQueue();
    return screenQueue.ids[Number(screenQueue.activeIndex) || 0] || screenQueue.ids[0] || '';
  } catch { return ''; }
}
window.YinshuTrackBridge = {
  applyTrack(info) {
    if (!info || !info.timeline || !Array.isArray(info.timeline.segments) || !info.timeline.segments.length) return false;
    previewLyricsHidden = false;
    previewIsDemo = false;
    setPreviewTimeline(info.timeline, info.title || '', info.audioId || '', info.projectId || '');
    previewLyricsHidden = false;
    const lyric = $('previewLyric');
    if (lyric) { lyric.style.display = ''; lyric.style.visibility = ''; }
    const canvas = $('previewLyricCanvas');
    if (canvas) canvas.hidden = false;
    if (info.useLivePlayhead) {
      try { pushRemotePlayhead(info.liveState || lastLiveSnapshot); } catch {}
    } else {
      // 手动预览 / 写入大屏且未连接读盘软件时，直接从首句歌词位置开始，避免前面长间奏导致大屏看起来“没有歌词”
      const segs = info.timeline.segments || [];
      const firstStart = segs.length ? Number(segs[0].startMs) || 0 : 0;
      previewBaseMs = firstStart > 2500 ? Math.max(0, firstStart - 300) : 0;
      previewBaseAt = performance.now();
      previewPlaying = true;
      previewRate = 1;
      syncStage({ type: 'state', preview: true, source: 'preview', playing: true, currentTimeMs: previewBaseMs, rate: 1 });
    }
    return true;
  },
  clearTrack() {
    clearPreviewLyricsForMusic();
  },
  styleInfo: trackStyleInfoNow,
  materialId: currentTrackMaterialIdNow,
  refreshLive() { refreshLive(); }
};
window.YinshuScreenQueueMode = function () { return screenQueue.mode; };
let lastResumePaidEventKey = '';
window.addEventListener('yinshu:recognize-resume-paid', function () {
  try {
    const p = recognizeResumeApi() && recognizeResumeApi().peekResume ? recognizeResumeApi().peekResume() : null;
    if (!p) return;
    const paidKey = String(p.paidAt || '');
    if (paidKey && paidKey === lastResumePaidEventKey) return;
    lastResumePaidEventKey = paidKey;
    if (screenQueue.mode === 'music') {
      musicBoundLastKey = '';
      if (lastLiveSnapshot) handleMusicBoundTrack(lastLiveSnapshot);
      else refreshLive();
    } else {
      refreshLive();
    }
  } catch (e) {}
});

try {
  if (stageBC) stageBC.onmessage = ev => {
    const m = ev.data || {};
    if (m.type === 'hello' || m.type === 'ready') {
      if (typeof previewIsDemo !== 'undefined' && previewIsDemo && typeof replayPreviewEffectDemo === 'function') replayPreviewEffectDemo();
      sendStageSnapshot();
    } else if (m.type === 'interact-toggle' || m.type === 'control-changed') {
      try { window.YinshuInteractGifts && window.YinshuInteractGifts.reloadPricing(); } catch {}
      try { loadActionPricing(); } catch {}
      if (m.type === 'control-changed') { try { loadScreen(); } catch {} }
    } else if (m.type === 'ticker-toggle') {
      if (styleState) styleState.l3Enable = !!m.enabled;
      saveStyleState();
      refreshActionToggles();
      if (typeof renderTickerPreview === 'function') { try { renderTickerPreview($('previewTicker')); } catch {} }
    } else if (m.type === 'brightness') {
      const n = Math.max(20, Math.min(100, Math.round(Number(m.brightness) || 100)));
      if (typeof styleState !== 'undefined' && styleState) styleState.brightness = n;
      const bEl = $('brightness'), bVal = $('brightnessVal');
      if (bEl) bEl.value = n;
      if (bVal) bVal.textContent = n + '%';
      const bg = $('livePreview') && $('livePreview').querySelector('.previewBg');
      if (bg) bg.style.filter = `brightness(${n / 100})`;
      try { saveStyleState(); } catch {}
      syncStage({ type: 'control', brightness: n });
    } else if (m.type === 'lean-state') {
      handleStageLeanReport(m.id, !!m.autoLean, m.reason || 'lag');
    }
  };
} catch {}

/* ---------- 现场预览：与大屏同源渲染（嵌入 stage.html?embed=1） ---------- */
const PREVIEW_STAGE_URL = '/stage.html?embed=1';

function previewIframeActive() {
  const host = $('livePreview');
  return !!(previewIframeEl && host && host.classList.contains('iframePreview'));
}

function ensurePreviewStageFrame() {
  const host = $('livePreview');
  if (!host) return null;
  if (previewIframeEl) return previewIframeEl;
  const frame = document.createElement('iframe');
  frame.id = 'previewStageFrame';
  frame.className = 'previewStageFrame';
  frame.title = '现场预览（与大屏同步）';
  frame.setAttribute('aria-label', '现场预览（与大屏同步）');
  frame.tabIndex = -1;
  frame.addEventListener('load', () => {
    previewIframeReady = true;
    host.classList.add('iframePreview');
    host.dataset.previewMode = 'iframe';
    try { if (typeof applyStylePreview === 'function') applyStylePreview(); } catch (e) {}
    applyEcoPreviewVideo();
    // iframe 的 stage 会自行发 hello；这里补发一次快照，避免首屏竞态
    setTimeout(() => { try { sendStageSnapshot(); } catch (e) {} }, 60);
  });
  frame.addEventListener('error', () => {
    previewIframeReady = false;
    previewIframeEl = null;
    host.classList.remove('iframePreview');
    host.dataset.previewMode = 'legacy';
    // iframe 加载失败时回退到首页 Canvas 歌词预览
    try { startCanvasPreviewLoop(); } catch (e) {}
    try { applyEcoPreviewVideo(); } catch (e) {}
  });
  host.classList.add('iframePreview');
  host.dataset.previewMode = 'iframe';
  previewIframeEl = frame;
  frame.src = PREVIEW_STAGE_URL;
  host.appendChild(frame);
  try { applyEcoPreviewVideo(); } catch (e) {}
  return frame;
}

function isPreviewLeanNow() {
  return !!(lagEco || isAutoLean());
}

function applyEcoPreviewVideo() {
  const v = $('previewVideo');
  const host = $('livePreview');
  const lean = isPreviewLeanNow();
  if (host) host.classList.toggle('lean-preview', lean);
  if (!v) return;
  if (lean || previewIframeActive()) {
    if (!v.paused) { try { v.pause(); } catch (e) {} }
    v.dataset.ecoPaused = '1';
    v.hidden = true;
  } else if (v.dataset.ecoPaused === '1') {
    delete v.dataset.ecoPaused;
    v.hidden = false;
    v.play().catch(() => {});
  }
}

try { ensurePreviewStageFrame(); } catch (e) {}

/* ---------- 样式预览（Canvas + DOM 兜底 + 预览图层） ---------- */
function applyStylePreview() {
  const s = styleState;
  const lyric = $('previewLyric');
  const preview = $('livePreview');
  const canvas = $('previewLyricCanvas');
  const hasEngine = !!(window.FanyuLiveEffects && window.FanyuLiveStyle && window.FanyuLyricPreview && canvas);
  if (preview) {
    const bg = preview.querySelector('.previewBg');
    if (bg) bg.style.filter = `brightness(${Math.max(0, Math.min(1, (Number(s.brightness) || 100) / 100))})`;
    preview.classList.toggle('streamOn', !!s.streamOn);
    preview.classList.toggle('streamDrag', !!s.streamDrag);
    preview.classList.toggle('lyricDraggable', !!s.posDrag);
    preview.dataset.streamBg = s.streamBg || 'led';
  }
  if (canvas) canvas.hidden = !hasEngine;
  if ($('canvasBadge')) $('canvasBadge').hidden = !hasEngine;
  if (lyric) lyric.style.display = previewLyricsHidden ? 'none' : (hasEngine ? 'none' : '');

  // 直播模式背景层与参考线
  const layer = $('streamBgLayer');
  if (layer) {
    layer.hidden = !s.streamOn || s.streamBg === 'led' || s.streamBg === 'none';
    layer.className = 'streamBgLayer bg-' + (s.streamBg || 'led');
  }
  const guide = document.querySelector('.liveGuide');
  if (guide) guide.style.display = s.streamGuide && s.streamOn ? '' : 'none';
  syncStreamPanelControls();
  if ($('styleCurrent')) {
    let label = '';
    if (s.streamOn) {
      const names = { relay: '上下接力', star: '细碎星光', clear: '清叙', white: '浮光映白' };
      label = '直播模式 · ' + (names[s.streamFx] || '上下接力');
    } else if ((s.effect || 'standard') === 'standard') {
      label = '经典默认';
    } else {
      const mi = MOTION_IDS.indexOf(s.effect);
      const fi = FX_IDS.indexOf(s.effect);
      if (mi > 0) label = MOTION_TEMPLATES[mi][0];
      else if (fi >= 0) label = '特效 · ' + FX_TEMPLATES[fi][0];
      else label = '经典默认';
    }
    $('styleCurrent').textContent = '当前版式：' + label + ' · 字体配色可单独调整';
  }

  if (lyric) {
    lyric.style.fontFamily = FONT_STACK[mapFontForStage(s.font, s.glyph)] || FONT_STACK[s.font] || 'sans-serif';
    const baseSize = s.streamOn ? s.fontSize * (s.streamSize / 100) * 0.34 : s.fontSize * 0.36;
    lyric.style.fontSize = Math.max(12, Math.round(baseSize)) + 'px';
    const sung = lyric.querySelector('.plSung');
    const unsung = lyric.querySelector('.plUn');
    const grad = s.triGrad ? `linear-gradient(90deg,${s.sung},${s.grad2},${s.grad1})` : s.sung;
    if (sung) {
      sung.style.background = grad;
      sung.style.webkitBackgroundClip = 'text';
      sung.style.backgroundClip = 'text';
      sung.style.color = 'transparent';
      sung.style.webkitTextStroke = `${s.outline * 0.35}px ${s.outlineColor}`;
    }
    if (unsung) {
      unsung.style.color = s.unsung;
      unsung.style.webkitTextStroke = `${s.outline * 0.35}px ${s.outlineColor}`;
    }
    lyric.style.textShadow = s.shadow ? '0 2px 10px rgba(0,0,0,.55)' : 'none';
    if (s.streamOn) {
      lyric.style.left = s.streamX + '%';
      lyric.style.top = s.streamY + '%';
      lyric.style.maxWidth = s.streamW + '%';
    } else {
      lyric.style.left = '50%';
      lyric.style.top = s.position === 'top' ? '20%' : s.position === 'bottom' ? '76%' : '50%';
      lyric.style.maxWidth = '86%';
    }
    lyric.style.transform = `translate(-50%,-50%) translate(${Math.round(s.posX * 0.12)}px, ${Math.round(s.posY * 0.12)}px)`;
  }

  // 预览 Logo（支持上传资源、位置、透明度、动画强度、拖动缩放）
  const logo = $('logoOverlay');
  if (logo) {
    const logoUrl = s.logoAssetId ? getStyleAssetUrl(s.logoAssetId) : '';
    if (logoUrl) s.logo = logoUrl;
    const show = !!s.logoShow && !!s.logo;
    logo.hidden = !show;
    logo.style.pointerEvents = show ? 'auto' : 'none';
    if (show) {
      logo.src = s.logo;
      logo.style.left = s.logoX + '%';
      logo.style.top = s.logoY + '%';
      logo.style.width = (previewIframeActive()
        ? Math.max(5, Math.min(30, Number(s.logoSize) || 12))
        : Math.max(3, Math.min(45, (Number(s.logoSize) || 12) * 0.85))) + '%';
      logo.style.opacity = String(s.logoOpacity / 100);
      const anim = Math.max(0, Math.min(100, Number(s.logoAnim) || 0));
      logo.classList.toggle('anim-on', anim > 0);
      logo.style.setProperty('--logo-dur', Math.max(0.8, 4.2 - anim * 0.032).toFixed(2) + 's');
      logo.style.setProperty('--logo-scale', (1 + anim * 0.0008).toFixed(3));
    }
  }
  if ($('logoFileName')) $('logoFileName').textContent = s.logo ? ('当前：' + (s.logoName || '已上传 Logo')) : '当前：未上传';

  syncStreamPanelControls();
  renderTickerPreview($('previewTicker'));
  applyQrPreview();
  if ($('offsetVal')) $('offsetVal').textContent = (s.offset / 1000).toFixed(1) + ' 秒';
  updateTrackOffsetView();
  if (typeof renderRunPresets === 'function' && $('l3PresetList')) renderRunPresets();
  syncStageSettings(false);
}

function applyQrPreview() {
  const card = $('previewQrCard');
  if (!card) return;
  const q = styleState.qr;
  const imgUrl = q.imageId ? getStyleAssetUrl(q.imageId) : '';
  const show = !!q.enabled && !!imgUrl;
  card.style.display = show ? '' : 'none';
  if (!show) return;
  const preview = $('livePreview');
  const rect = preview ? preview.getBoundingClientRect() : { width: 720 };
  const img = $('qrImg');
  if (img) img.src = imgUrl;
  const title = $('previewQrTitle');
  if (title) { title.textContent = q.title || '扫码加好友点歌'; title.hidden = !q.title; }
  const sub = $('qrHint');
  if (sub) { sub.textContent = q.sub || ''; sub.hidden = !q.sub; }
  const w = Math.max(76, Math.round(rect.width * (q.size / 100) * 1.12));
  card.style.width = w + 'px';
  card.style.left = q.x + '%';
  card.style.top = q.y + '%';
  card.style.bottom = 'auto';
  card.style.transform = 'translate(-50%, -50%)';
  card.style.opacity = String(q.opacity / 100);
}

function renderTickerPreview(el) {
  const s = styleState;
  if (!el) return;
  el.hidden = !s.l3Enable;
  if (!s.l3Enable) {
    if ($('l3PreviewText')) $('l3PreviewText').textContent = '顶部滚条已关闭';
    return;
  }
  const parts = [];
  const sources = Array.isArray(s.l3Sources) ? s.l3Sources : [];
  const current = cleanLiveTrack(liveTrackInfo.current);
  const next = cleanLiveTrack(liveTrackInfo.next);
  if (sources.includes('welcome') && s.l3Welcome.trim()) parts.push(s.l3Welcome.trim());
  if (sources.includes('song')) {
    if (current.valid) parts.push('当前播放：' + current.display);
    else if (!previewIsDemo && previewTitle) parts.push('当前播放：' + cleanAdWords(previewTitle));
  }
  if (sources.includes('next') && next.valid && next.display !== current.display) parts.push('下一首：' + next.display);
  if (sources.includes('contact') && s.l3Contact.trim()) parts.push(s.l3Contact.trim());
  const text = parts.join('　✦　') || '当前没有可播报的曲目信息';
  el.innerHTML = `<span id="previewTickerText">${esc(text)}</span>`;
  el.style.opacity = String(Math.max(0.4, Math.min(1, s.l3Density / 100)));
  el.style.fontSize = Math.max(10, Math.round(s.l3Size * 0.42)) + 'px';
  el.style.setProperty('--ticker-dur', Math.max(6, 140 / Math.max(40, s.l3Speed)) + 's');
  if ($('l3PreviewText')) $('l3PreviewText').textContent = text;
}
function cleanAdWords(text) {
  const words = (styleState.l3Filter || '').split(/[,，\n]+/).map(x => x.trim()).filter(Boolean);
  let out = String(text || '');
  words.forEach(w => { out = out.split(w).join(''); });
  return out.replace(/\s{2,}/g, ' ').trim();
}

const templateThumbCache = new Map();
let templateThumbCanvas = null, templateThumbSmall = null, templateThumbTimer = 0;
let templateThumbReleaseTimer = 0, templateThumbObserver = null;
const templateThumbQueue = [];
const templateThumbQueued = new Set();
function releaseTemplateThumbCanvases() {
  templateThumbReleaseTimer = 0;
  try { if (templateThumbCanvas) { templateThumbCanvas.width = 0; templateThumbCanvas.height = 0; } } catch (e) {}
  try { if (templateThumbSmall) { templateThumbSmall.width = 0; templateThumbSmall.height = 0; } } catch (e) {}
  templateThumbCanvas = null;
  templateThumbSmall = null;
}
function renderTemplateThumbDataUrl(id, name) {
  if (!window.FanyuLiveEffects || !window.FanyuLyricPreview) return '';
  const key = String(id || '');
  const isDerived = key.indexOf('derived:') === 0;
  const derived = isDerived ? getDerivedPresetList().find(x => 'derived:' + x.id === key) : null;
  if (isDerived && !derived) return '';
  const pool = [...((window.FanyuLiveEffects && window.FanyuLiveEffects.curated) || []), ...((window.FanyuLiveEffects && window.FanyuLiveEffects.presets) || [])];
  let meta = null;
  if (derived) {
    const dp = derived.patch || {};
    meta = { id: dp.effect || 'standard', name: derived.name, font: dp.font || 'PingFang SC', isFullscreenJianying: false };
  } else {
    meta = pool.find(x => x && x.id === id) || null;
    if (!meta) meta = { id, name: id === 'standard' ? '经典默认' : name, font: 'PingFang SC', isFullscreenJianying: /^club_fs_/.test(id) };
    if (id === 'standard') meta = Object.assign({}, meta, { name: '经典默认', font: 'PingFang SC', isFullscreenJianying: false });
  }
  const preset = Object.assign({}, meta, { id: derived ? meta.id : id, name: id === 'standard' ? '经典默认' : (name || meta.name || '歌词') });
  const emphasisSample = derived && derived.patch && derived.patch.emphasisOn
    ? String(derived.patch.emphasisWords || '').split(/[\s,，、]+/).filter(Boolean).slice(0, 2).join('')
    : '';
  const sampleText = emphasisSample || preset.name || '歌词';
  const chars = Array.from(sampleText);
  const mid = Math.max(1, Math.floor(chars.length / 2));
  const w1 = chars.slice(0, mid).join('');
  const w2 = chars.slice(mid).join('') || w1;
  const isFs = Boolean(preset.isFullscreenJianying);
  const demoLine = chars.length > 1
    ? { start: isFs ? 6 : 0, end: isFs ? 9 : 3, text: isFs ? '霓虹点亮今夜舞台' : sampleText, words: isFs
      ? [{ text: '霓虹', start: 6.1, end: 6.8 }, { text: '点亮', start: 6.8, end: 7.5 }, { text: '今夜', start: 7.5, end: 8.2 }, { text: '舞台', start: 8.2, end: 9 }]
      : [{ text: w1, start: 0, end: 1.4 }, { text: w2, start: 1.4, end: 3 }] }
    : { start: isFs ? 6 : 0, end: isFs ? 9 : 3, text: sampleText };
  const thumbLines = isFs
    ? [
      { start: 0, end: 3, text: '城市的灯火照亮每个夜晚' },
      { start: 3, end: 6, text: '让心跳跟着旋律慢慢升腾' },
      demoLine,
      { start: 9, end: 12, text: '跟着节拍把烦恼全部抛开' },
      { start: 12, end: 15, text: '这一刻全场一起摇摆起来' }
    ]
    : [demoLine, { start: 3, end: 6, text: '跟着音乐一起唱' }];
  if (!templateThumbCanvas) {
    templateThumbCanvas = document.createElement('canvas');
    templateThumbCanvas.width = 1920; templateThumbCanvas.height = 1080;
    templateThumbSmall = document.createElement('canvas');
    templateThumbSmall.width = 320; templateThumbSmall.height = 180;
  }
  try {
    if (derived) {
      const patch = derived.patch || {};
      const styleInput = {
        font: preset.font, size: 92,
        base: patch.unsung || '#ffffff', fill: patch.sung || '#ffffff',
        outline: patch.outlineColor || '#000000', outlineWidth: patch.outline != null ? patch.outline : 2,
        staggerMs: patch.staggerMs || 0, charRandom: !!patch.charRandom,
        hitMs: patch.hitMs || 380, windowMs: patch.windowMs || 350,
        fadeIn: patch.enterMs || 0.3,
        emphasis: {
          enabled: !!patch.emphasisOn, words: patch.emphasisWords || '',
          color: patch.emphasisColor || '#ffe24a', scale: patch.emphasisScale || 1.15, box: !!patch.emphasisBox
        }
      };
      const prefs = window.FanyuLiveEffects.settings({
        effect: patch.effect || 'standard',
        intensity: Number.isFinite(Number(patch.fxStrength)) ? Math.max(0, Math.min(1, Number(patch.fxStrength) / 100)) : 0.85,
        style: styleInput
      });
      const baseStyle = { size: 92, offsetY: -170, font: preset.font };
      const st = window.FanyuLiveStyle ? window.FanyuLiveStyle.apply(baseStyle, prefs) : Object.assign({}, baseStyle, styleInput);
      window.FanyuLiveEffects.paint(templateThumbCanvas, thumbLines, st, 1.25, prefs, window.FanyuLyricPreview);
    } else {
      window.FanyuLiveEffects.paint(templateThumbCanvas, thumbLines, { size: 92, offsetY: -170 }, isFs ? 7.65 : 1.25, { effect: id, intensity: 0.85 }, window.FanyuLyricPreview);
    }
    const ctx = templateThumbSmall.getContext('2d');
    ctx.fillStyle = '#080b14';
    ctx.fillRect(0, 0, 320, 180);
    ctx.drawImage(templateThumbCanvas, 0, 0, 320, 180);
    return templateThumbSmall.toDataURL('image/jpeg', 0.84);
  } catch (e) {
    console.warn('template thumb failed', id, e);
    return '';
  }
}
function applyTemplateThumb(id, url) {
  if (!url) return;
  templateThumbCache.set(id, url);
  document.querySelectorAll('img.tplThumb[data-thumb-id="' + id + '"]').forEach(img => {
    if (img.getAttribute('src') !== url) img.src = url;
  });
}
function scheduleTemplateThumbs() {
  if (templateThumbTimer) return;
  if (!templateThumbQueue.length) return;
  templateThumbTimer = setTimeout(() => {
    templateThumbTimer = 0;
    const item = templateThumbQueue.shift();
    if (!item) return;
    templateThumbQueued.delete(item.id);
    try { applyTemplateThumb(item.id, renderTemplateThumbDataUrl(item.id, item.name)); } catch (e) {}
    if (templateThumbQueue.length) scheduleTemplateThumbs();
    else {
      clearTimeout(templateThumbReleaseTimer);
      templateThumbReleaseTimer = setTimeout(releaseTemplateThumbCanvases, 1800);
    }
  }, 24);
}
function queueTemplateThumb(id, name) {
  if (!id || templateThumbCache.has(id) || templateThumbQueued.has(id)) return;
  templateThumbQueued.add(id);
  templateThumbQueue.push({ id, name: name || '' });
  scheduleTemplateThumbs();
}
function observeTemplateThumbs() {
  if (templateThumbObserver) { try { templateThumbObserver.disconnect(); } catch (e) {} templateThumbObserver = null; }
  const imgs = document.querySelectorAll('#templateGrid img.tplThumb[data-thumb-id]');
  if (!imgs.length) return;
  if (typeof IntersectionObserver === 'undefined') {
    imgs.forEach(img => { if (!templateThumbCache.has(img.dataset.thumbId)) queueTemplateThumb(img.dataset.thumbId, img.dataset.thumbName); });
    return;
  }
  templateThumbObserver = new IntersectionObserver(entries => {
    entries.forEach(en => {
      if (!en.isIntersecting) return;
      const img = en.target;
      try { templateThumbObserver.unobserve(img); } catch (e) {}
      queueTemplateThumb(img.dataset.thumbId, img.dataset.thumbName || '');
    });
  }, { rootMargin: '120px', threshold: 0.01 });
  imgs.forEach(img => { if (!templateThumbCache.has(img.dataset.thumbId)) templateThumbObserver.observe(img); });
}
function renderTemplateGrids() {
  const currentEffect = styleState.effect || 'standard';
  const derivedActiveKey = styleState.activePresetId && String(styleState.activePresetId).indexOf('derived:') === 0 ? styleState.activePresetId : '';
  const motionHtml = MOTION_TEMPLATES.map(([name, cat, desc], i) => {
    const id = MOTION_IDS[i];
    const thumb = templateThumbCache.get(id) || '';
    return `<button type="button" class="tplCard ${!derivedActiveKey && currentEffect === id ? 'active' : ''}" data-motion-idx="${i}">
      <img class="tplThumb" data-thumb-id="${id}" data-thumb-name="${name}" alt="" loading="lazy" decoding="async" ${thumb ? 'src="' + thumb + '"' : ''} />
      <em>${cat}</em><b>${name}</b><small>${desc}</small></button>`;
  }).join('');
  const fxHtml = FX_TEMPLATES.map(([name, cat, desc], i) => {
    const id = FX_IDS[i];
    const thumb = templateThumbCache.get(id) || '';
    return `<button type="button" class="tplCard ${!derivedActiveKey && currentEffect === id ? 'active' : ''}" data-fx-idx="${i}">
      <img class="tplThumb" data-thumb-id="${id}" data-thumb-name="${name}" alt="" loading="lazy" decoding="async" ${thumb ? 'src="' + thumb + '"' : ''} />
      <em>${cat}</em><b>${name}</b><small>${desc}</small></button>`;
  }).join('');
  const derivedList = getDerivedPresetList();
  const derivedHtml = derivedList.map(p => {
    const key = 'derived:' + p.id;
    const thumb = templateThumbCache.get(key) || '';
    const active = styleState.activePresetId === key && currentEffect === (p.patch && p.patch.effect);
    return `<button type="button" class="tplCard ${active ? 'active' : ''}" data-derived-id="${esc(p.id)}">
      <img class="tplThumb" data-thumb-id="${esc(key)}" data-thumb-name="${esc(p.name)}" alt="" loading="lazy" decoding="async" ${thumb ? 'src="' + thumb + '"' : ''} />
      <em>歌词特效·派生</em><b>${esc(p.name)}</b><small>${esc(p.desc)}</small></button>`;
  }).join('');
  if ($('templateGrid')) $('templateGrid').innerHTML = motionHtml + fxHtml + derivedHtml;
  const lyricCount = FX_TEMPLATES.length + derivedList.length;
  const total = MOTION_TEMPLATES.length + lyricCount;
  if ($('templateCountTotal')) $('templateCountTotal').textContent = `共 ${total} 款 · 60fps`;
  if ($('templateCountDetail')) $('templateCountDetail').textContent = `${MOTION_TEMPLATES.length} 款动感大模板 + ${lyricCount} 款歌词特效（含 ${derivedList.length} 款派生组合）；点选卡片即刻从头播放特效并同步大屏`;
  observeTemplateThumbs();
}

/* ---------- 源项目 Canvas 歌词引擎（60fps 实时预览） ---------- */
let canvasPreviewRaf = 0;
let canvasPreviewResumeTimer = 0;
let canvasPreviewFrames = 0;
let canvasPreviewLastTick = 0;
let canvasPreviewError = false;
let canvasPreviewLastPaint = 0;

function activeCanvasEffect() {
  const s = styleState;
  return s.streamOn ? (STREAM_FX_EFFECT[s.streamFx] || 'standard') : (s.effect || 'standard');
}
function buildCanvasStyle() {
  const s = styleState;
  const effect = activeCanvasEffect();
  const defaults = (effect !== 'standard' && window.FanyuLiveTemplates && window.FanyuLiveTemplates.defaults)
    ? (window.FanyuLiveTemplates.defaults(effect) || {}) : {};
  const font = mapFontForStage(s.font, s.glyph);
  const streamDx = s.streamOn ? Math.round((s.streamX - 50) * 1.2) : 0;
  const streamDy = s.streamOn ? Math.round((s.streamY - 50) * 5) : 0;
  const size = s.fontSize * (s.streamOn ? s.streamSize / 100 : 1);
  const uiStyle = {
    font, size, base: s.unsung, fill: s.sung,
    outline: s.outlineColor, outlineWidth: s.outline, shadow: !!s.shadow,
    gradient: !!s.triGrad, gradientColors: [s.sung, s.grad2, s.grad1],
    offsetX: Math.round(Math.max(-144, Math.min(144, s.posX + streamDx))),
    offsetY: Math.round(Math.max(-600, Math.min(60, s.posY + streamDy))),
    position: s.position || 'middle',
    sweep: true,
    sweepMode: s.sweep === 'follow' ? 'auto' : 'uniform',
    enterEffect: s.enter || 'fade',
    exitEffect: s.exit || 'fade',
    fadeIn: Number(s.enterMs) || 0.3,
    fadeOut: Number(s.exitMs) || 0.3,
    tailHold: Number(s.tailMs) || 0,
    staggerMs: Math.max(0, Math.min(80, Number(s.staggerMs) || 0)),
    charRandom: s.charRandom === true,
    hitMs: Math.max(100, Math.min(1000, Number(s.hitMs) || 380)),
    windowMs: Math.max(100, Math.min(1000, Number(s.windowMs) || 350)),
    emphasis: {
      enabled: s.emphasisOn === true,
      words: s.emphasisWords || '',
      color: s.emphasisColor || '#ffe24a',
      scale: Math.max(1, Math.min(1.6, Number(s.emphasisScale) || 1.15)),
      box: s.emphasisBox === true
    }
  };
  const mergedStyle = Object.assign({}, uiStyle, defaults, {
    font,
    size,
    outline: s.outlineColor, outlineWidth: s.outline, shadow: !!s.shadow,
    gradient: !!s.triGrad, gradientColors: [s.sung, s.grad2, s.grad1],
    offsetX: uiStyle.offsetX, offsetY: uiStyle.offsetY,
    position: uiStyle.position,
    enterEffect: uiStyle.enterEffect, exitEffect: uiStyle.exitEffect,
    sweep: true, sweepMode: uiStyle.sweepMode,
    fadeIn: uiStyle.fadeIn, fadeOut: uiStyle.fadeOut, tailHold: uiStyle.tailHold,
    staggerMs: uiStyle.staggerMs, charRandom: uiStyle.charRandom,
    hitMs: uiStyle.hitMs, windowMs: uiStyle.windowMs, emphasis: uiStyle.emphasis
  });
  const prefs = window.FanyuLiveEffects.settings({
    effect, intensity: Math.max(0, Math.min(1, (Number(s.fxStrength) || 50) / 100)),
    style: mergedStyle
  });
  const style = window.FanyuLiveStyle.apply({ size, ...defaults }, prefs);
  return { prefs, style, effect };
}

let previewTitleCardCache = { at: 0, tc: null, sig: '', style: null };
function getPreviewTitleCardStyle() {
  const now = performance.now();
  if (!previewTitleCardCache.at || now - previewTitleCardCache.at > 700) {
    let raw = {};
    try { raw = JSON.parse(localStorage.getItem(STAGE_SETTINGS_KEY) || '{}'); } catch {}
    previewTitleCardCache.at = now;
    previewTitleCardCache.tc = raw && raw.titleCard ? raw.titleCard : null;
  }
  const tc = previewTitleCardCache.tc;
  if (!tc || !tc.enabled || !(tc.title || tc.artist || tc.creator)) return null;
  const sig = JSON.stringify(tc) + '|' + styleState.font + '|' + styleState.glyph;
  if (sig !== previewTitleCardCache.sig) {
    previewTitleCardCache.sig = sig;
    try {
      previewTitleCardCache.style = window.RenderCore && window.RenderCore.normalizeStyle
        ? window.RenderCore.normalizeStyle({ fontCjk: mapFontForStage(styleState.font, styleState.glyph), titleCard: tc })
        : null;
    } catch { previewTitleCardCache.style = null; }
  }
  return previewTitleCardCache.style;
}
function drawPreviewTitleCard(canvas, timeMs) {
  if (!window.RenderCore || !window.RenderCore.drawTitleCard) return;
  const tcStyle = getPreviewTitleCardStyle();
  if (!tcStyle || !tcStyle.titleCard || !tcStyle.titleCard.enabled) return;
  try {
    const ctx = canvas.getContext('2d');
    ctx.save();
    window.RenderCore.drawTitleCard(ctx, tcStyle, canvas.width, canvas.height, timeMs);
    ctx.restore();
  } catch (e) { console.warn('title card preview failed', e); }
}

function streamPreviewInput(baseMs) {
  const eng = window.FanyuStreamEngine;
  const off = totalLyricOffsetMs() / 1000;
  if (previewIsDemo) {
    if (!styleState.streamDemo) return { lines: [], time: 0 };
    let lines = eng.DEMO_LINES;
    if (styleState.glyph === 'tc' && window.FanyuZhConvert && window.FanyuZhConvert.convertLines) {
      try { lines = window.FanyuZhConvert.convertLines(lines, 'traditional'); } catch {}
    }
    const cycle = (Number(eng.DEMO_CYCLE_SEC) || 16) * 1000;
    const t = ((baseMs % cycle) + cycle) % cycle / 1000;
    return { lines, time: t - off };
  }
  return { lines: previewLinesForCanvas(), time: Math.max(0, baseMs / 1000 - off) };
}
function paintCanvasPreviewOnce(nowMs) {
  if (previewIframeActive()) return true;
  const canvas = $('previewLyricCanvas');
  if (!canvas || !window.FanyuLiveEffects || !window.FanyuLiveStyle || !window.FanyuLyricPreview) return false;
  if (canvasPreviewError) return false;
  const rawDemoMs = Math.max(0, nowMs - previewBaseAt);
  const baseMs = previewIsDemo ? rawDemoMs % 8000 : currentPreviewMs(nowMs);
  const time = Math.max(0, baseMs / 1000 - totalLyricOffsetMs() / 1000);
  try {
    if (styleState.streamOn && window.FanyuStreamEngine) {
      const input = streamPreviewInput(previewIsDemo ? rawDemoMs : baseMs);
      window.FanyuStreamEngine.paintStreamCanvas(canvas, input.lines, input.time, buildStreamConfig());
      if (!isPreviewLeanNow()) drawPreviewTitleCard(canvas, baseMs);
      return true;
    }
    const { prefs, style } = buildCanvasStyle();
    window.FanyuLiveEffects.paint(canvas, previewLinesForCanvas(), style, time, prefs, window.FanyuLyricPreview);
    if (!isPreviewLeanNow()) drawPreviewTitleCard(canvas, baseMs);
    return true;
  } catch (e) {
    canvasPreviewError = true;
    console.warn('Canvas preview failed:', e);
    const badge = $('canvasBadge');
    if (badge) badge.textContent = 'Canvas 预览异常：' + e.message;
    return false;
  }
}

function startCanvasPreviewLoop() {
  const canvas = $('previewLyricCanvas');
  if (!canvas || !window.FanyuLiveEffects) return;
  if (canvasPreviewRaf) cancelAnimationFrame(canvasPreviewRaf);
  canvasPreviewRaf = 0;
  // 现场预览已由同源 stage iframe 渲染时，首页历史 Canvas 循环不再空转（保留 60fps 给真正可见的预览）
  if (previewIframeActive()) return;
  previewBaseAt = performance.now();
  canvasPreviewLastTick = previewBaseAt;
  canvasPreviewFrames = 0;
  const tick = now => {
    if (document.hidden) {
      canvasPreviewRaf = 0;
      return;
    }
    const minGap = isPreviewLeanNow() ? 32 : 0;
    if (!minGap || now - canvasPreviewLastPaint >= minGap) {
      canvasPreviewLastPaint = now;
      const ok = paintCanvasPreviewOnce(now);
      if (!ok && canvasPreviewError) { canvasPreviewRaf = 0; return; }
      canvasPreviewFrames++;
    }
    if (now - canvasPreviewLastTick >= 600) {
      const fps = Math.round(canvasPreviewFrames * 1000 / (now - canvasPreviewLastTick));
      const badge = $('canvasBadge');
      if (badge) badge.innerHTML = `<i></i> ${fps >= 45 ? (fps + 'fps · ') : ''}Canvas 实时预览${isPreviewLeanNow() ? ' · 极简歌词' : ''}`;
      canvasPreviewFrames = 0;
      canvasPreviewLastTick = now;
    }
    canvasPreviewRaf = requestAnimationFrame(tick);
  };
  canvasPreviewRaf = requestAnimationFrame(tick);
  if (!window.__canvasPreviewVisBound) {
    window.__canvasPreviewVisBound = true;
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !previewIframeActive() && !canvasPreviewRaf) startCanvasPreviewLoop();
    });
  }
}

/* ---------- 3.0 跑场方案快照 ---------- */
const PRESET_KEYS = [
  'font', 'fontSize', 'outline', 'shadow', 'sweep', 'enter', 'exit', 'enterMs', 'exitMs', 'tailMs', 'glyph',
  'staggerMs', 'charRandom', 'hitMs', 'windowMs', 'emphasisOn', 'emphasisWords', 'emphasisColor', 'emphasisScale', 'emphasisBox',
  'unsung', 'sung', 'outlineColor', 'triGrad', 'grad1', 'grad2', 'grad3', 'posX', 'posY', 'position',
  'motion', 'fx', 'fxStrength', 'effect', 'logoShow', 'logo', 'logoAssetId', 'logoName', 'logoSize', 'logoX', 'logoY', 'logoOpacity', 'logoAnim',
  'l3Enable', 'l3Sources', 'l3Welcome', 'l3Contact', 'l3Filter', 'l3Speed', 'l3Size', 'l3Density',
  'qr', 'brightness', 'streamOn', 'streamFx', 'streamDemo', 'streamX', 'streamY', 'streamW', 'streamSize', 'streamGuide', 'streamBg', 'streamStarSplit', 'streamQuotes', 'streamDrag', 'streamMatId'
];
function captureRunPreset(src) {
  const st = src || styleState;
  const snap = {};
  PRESET_KEYS.forEach(k => {
    snap[k] = (k === 'qr' || Array.isArray(st[k])) ? JSON.parse(JSON.stringify(st[k])) : st[k];
  });
  return snap;
}
function renderRunPresets() {
  const list = $('l3PresetList');
  if (!list) return;
  const presets = Array.isArray(styleState.runPresets) ? styleState.runPresets : [];
  if (!presets.length) {
    list.innerHTML = '<div class="mallCount">还没有保存的跑场方案。可直接导入上方派生预设，或调整好滚条、好友码、Logo 和歌词样式后输入名称点「保存当前方案」。</div>';
    return;
  }
  const currentSig = JSON.stringify(captureRunPreset());
  list.innerHTML = presets.map(p => {
    const active = p.id === styleState.activePresetId;
    const modified = active && p.snapshot && JSON.stringify(p.snapshot) !== currentSig;
    const tickerOn = p.snapshot && p.snapshot.l3Enable ? '滚条开' : '滚条关';
    const qrOn = p.snapshot && p.snapshot.qr && p.snapshot.qr.enabled ? '二维码开' : '二维码关';
    const bright = p.snapshot && Number.isFinite(Number(p.snapshot.brightness)) ? Number(p.snapshot.brightness) + '%' : '100%';
    const meta = p.derived ? esc(p.desc || '现有特效组合') : `背景亮度 ${bright} · ${tickerOn} · ${qrOn}`;
    return `<div class="l3PresetItem ${active && !modified ? 'active' : ''}" data-preset-id="${esc(p.id)}">
      <div class="l3PresetMain"><b>${esc(p.name)}${p.derived ? ' · 派生' : ''}${active ? (modified ? '（已改动）' : '（当前）') : ''}</b><span>${meta}</span></div>
      <div class="l3PresetBtns"><button type="button" class="primary" data-preset-apply="${esc(p.id)}">一键切换</button><button type="button" data-preset-del="${esc(p.id)}">删除</button></div>
    </div>`;
  }).join('');
}
function saveRunPreset() {
  const nameEl = $('l3PresetName');
  const name = String((nameEl && nameEl.value) || '').trim().slice(0, 28);
  if (!name) { toast('请先给跑场方案起个名称'); if (nameEl) nameEl.focus(); return; }
  const presets = Array.isArray(styleState.runPresets) ? styleState.runPresets.slice() : [];
  const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  presets.push({ id, name, savedAt: Date.now(), snapshot: captureRunPreset() });
  styleState.runPresets = presets;
  styleState.activePresetId = id;
  saveStyleState();
  if (nameEl) nameEl.value = '';
  renderRunPresets();
  if ($('l3PresetStatus')) $('l3PresetStatus').textContent = '已保存方案「' + name + '」并设为当前。';
  toast('已保存跑场方案：' + name);
}
function applyRunPreset(id) {
  const presets = Array.isArray(styleState.runPresets) ? styleState.runPresets : [];
  const p = presets.find(x => x.id === id);
  if (!p || !p.snapshot) return toast('方案不存在');
  const snap = JSON.parse(JSON.stringify(p.snapshot));
  const keepPresets = styleState.runPresets;
  const keepActive = styleState.activePresetId;
  styleState = normalizeStyleState(Object.assign({}, styleState, snap));
  styleState.runPresets = keepPresets;
  styleState.activePresetId = id;
  saveStyleState();
  if (window.__refreshLiveStylePanel) window.__refreshLiveStylePanel(true);
  setBrightness(styleState.brightness);
  syncStageSettings(true);
  renderRunPresets();
  if ($('l3PresetStatus')) $('l3PresetStatus').textContent = '已切换方案「' + p.name + '」。';
  toast('已一键切换跑场方案：' + p.name);
}
function deleteRunPreset(id) {
  const presets = (styleState.runPresets || []).filter(x => x.id !== id);
  styleState.runPresets = presets;
  if (styleState.activePresetId === id) styleState.activePresetId = '';
  saveStyleState();
  renderRunPresets();
  toast('已删除跑场方案');
}

/* ---------- 派生预设：现有特效组合，可一键应用或导入我的方案 ---------- */
function getDerivedPresetList() {
  const lib = window.FanyuDerivedPresets;
  if (!lib || typeof lib.list !== 'function') return [];
  try { return lib.list() || []; } catch (e) { return []; }
}
function syncDerivedEffectIndexes(st) {
  const mi = MOTION_IDS.indexOf(st.effect), fi = FX_IDS.indexOf(st.effect);
  st.motion = mi >= 0 ? mi : -1;
  st.fx = fi >= 0 ? fi : -1;
  return st;
}
function deriveKeepState() {
  return {
    runPresets: styleState.runPresets, activePresetId: styleState.activePresetId, qr: styleState.qr,
    logo: styleState.logo, logoShow: styleState.logoShow, logoAssetId: styleState.logoAssetId, logoName: styleState.logoName,
    logoSize: styleState.logoSize, logoX: styleState.logoX, logoY: styleState.logoY, logoOpacity: styleState.logoOpacity, logoAnim: styleState.logoAnim,
    l3Enable: styleState.l3Enable, l3Sources: styleState.l3Sources, l3Welcome: styleState.l3Welcome, l3Contact: styleState.l3Contact,
    l3Filter: styleState.l3Filter, l3Speed: styleState.l3Speed, l3Size: styleState.l3Size, l3Density: styleState.l3Density,
    offset: styleState.offset, brightness: styleState.brightness
  };
}
function buildDerivedStyle(patch) {
  const next = Object.assign({}, STYLE_DEFAULTS, deriveKeepState(), patch || {});
  next.streamOn = false;
  syncDerivedEffectIndexes(next);
  return normalizeStyleState(next);
}
function renderDerivedPresets() {
  const presets = getDerivedPresetList();
  const saved = Array.isArray(styleState.runPresets) ? styleState.runPresets : [];
  const imported = presets.filter(p => saved.some(x => x.id === 'derived:' + p.id)).length;
  if ($('derivedPresetStatus')) $('derivedPresetStatus').textContent = imported ? `已导入 ${imported} / ${presets.length} 款派生预设到「我的方案」。` : `共 ${presets.length} 款派生预设，点上方卡片即可按同一预览方式应用，或导入「我的方案」。`;
}
function applyDerivedPreset(id) {
  const p = getDerivedPresetList().find(x => x.id === id);
  if (!p) return toast('派生预设不存在');
  const keepPresets = Array.isArray(styleState.runPresets) ? styleState.runPresets : [];
  const next = buildDerivedStyle(p.patch);
  next.runPresets = keepPresets;
  const imported = keepPresets.find(x => x.id === 'derived:' + p.id);
  next.activePresetId = 'derived:' + p.id;
  styleState = next;
  saveStyleState();
  if (window.__refreshLiveStylePanel) window.__refreshLiveStylePanel(true);
  else { renderTemplateGrids(); renderRunPresets(); renderDerivedPresets(); }
  setBrightness(styleState.brightness);
  syncStageSettings(true);
  if (typeof replayPreviewEffectDemo === 'function') replayPreviewEffectDemo();
  if ($('derivedPresetStatus')) $('derivedPresetStatus').textContent = '已应用派生预设「' + p.name + '」' + (imported ? '（当前方案）' : '（未导入我的方案）') + (p.patch.emphasisOn ? '，示例重点词：' + String(p.patch.emphasisWords || '').replace(/,/g, ' / ') + '（可按歌词替换）' : '');
  toast('已应用派生预设：' + p.name);
}
function importDerivedPresets() {
  const presets = getDerivedPresetList();
  if (!presets.length) return toast('未找到派生预设库');
  const list = Array.isArray(styleState.runPresets) ? styleState.runPresets.slice() : [];
  let added = 0, updated = 0;
  presets.forEach(p => {
    const candidate = buildDerivedStyle(p.patch);
    const item = { id: 'derived:' + p.id, name: p.name, derived: true, desc: p.desc, savedAt: Date.now(), snapshot: captureRunPreset(candidate) };
    const idx = list.findIndex(x => x.id === item.id);
    if (idx >= 0) { item.savedAt = list[idx].savedAt || item.savedAt; list[idx] = Object.assign({}, list[idx], item); updated++; }
    else { list.push(item); added++; }
  });
  const keepActive = styleState.activePresetId;
  styleState.runPresets = list;
  if (keepActive && list.some(x => x.id === keepActive)) styleState.activePresetId = keepActive;
  saveStyleState();
  renderRunPresets();
  renderDerivedPresets();
  const msg = updated ? `已导入派生预设 ${presets.length} 款（新增 ${added}，更新 ${updated}）到「我的方案」` : `已导入派生预设 ${added} 款到「我的方案」`;
  if ($('derivedPresetStatus')) $('derivedPresetStatus').textContent = msg + '，可在下方列表一键切换。';
  toast(msg);
}

/* ---------- 面板初始化与所有配置项绑定 ---------- */
function initLiveStylePanel() {
  const panel = document.querySelector('.stylePanel');
  if (!panel) return;
  const RANGES = [
    ['styleFontSize', 'fontSize', v => String(v), 32, 96],
    ['styleOutline', 'outline', v => String(v), 0, 8],
    ['fxStrength', 'fxStrength', v => v + '%', 0, 100],
    ['logoSize', 'logoSize', v => v + '%', 5, 30],
    ['logoX', 'logoX', v => v + '%', 0, 100],
    ['logoY', 'logoY', v => v + '%', 0, 100],
    ['logoOpacity', 'logoOpacity', v => v + '%', 0, 100],
    ['logoAnim', 'logoAnim', v => v + '%', 0, 100],
    ['l3Speed', 'l3Speed', v => String(v), 40, 160],
    ['l3Size', 'l3Size', v => v + 'px', 24, 48],
    ['l3Density', 'l3Density', v => v + '%', 40, 100],
    ['posX', 'posX', v => String(v), -144, 144],
    ['posY', 'posY', v => String(v), -600, 60],
    ['streamY', 'streamY', v => v + '%', 6, 90],
    ['streamX', 'streamX', v => v + '%', 12, 88],
    ['streamW', 'streamW', v => v + '%', 16, 86],
    ['streamSize', 'streamSize', v => v + '%', 50, 185],
    ['l3QrSize', null, v => v + '%', 11, 24],
    ['l3QrX', null, v => v + '%', 6, 94],
    ['l3QrY', null, v => v + '%', 10, 90],
    ['l3QrOpacity', null, v => v + '%', 65, 100]
  ];
  const getVal = key => {
    if (key === null) return 0;
    return styleState[key];
  };
  RANGES.forEach(([id, key, fmt, min, max]) => {
    const el = $(id);
    const out = $(id + 'Out');
    if (!el) return;
    if (min != null) el.min = min;
    if (max != null) el.max = max;
    if (id.startsWith('l3Qr')) {
      const map = { l3QrSize: 'size', l3QrX: 'x', l3QrY: 'y', l3QrOpacity: 'opacity' };
      const qk = map[id];
      el.value = styleState.qr[qk];
      if (out) out.textContent = fmt(Number(el.value));
      el.addEventListener('input', () => {
        const v = Number(el.value);
        styleState.qr[qk] = v;
        styleState.qr.position = '';
        updateQrPosActive();
        if (out) out.textContent = fmt(v);
        saveStyleState(); applyStylePreview();
      });
      return;
    }
    el.value = getVal(key);
    if (out) out.textContent = fmt(Number(el.value));
    el.addEventListener('input', () => {
      const v = Number(el.value);
      styleState[key] = v;
      if (key === 'posX' || key === 'posY') {
        styleState.position = 'custom';
        panel.querySelectorAll('[data-pos]').forEach(x => x.classList.remove('active'));
      }
      if (key === 'l3Welcome' || key === 'l3Speed') saveStyleState();
      if (out) out.textContent = fmt(v);
      saveStyleState();
      applyStylePreview();
    });
  });

  const bindVal = (id, key, apply) => {
    const el = $(id);
    if (!el) return;
    el.value = styleState[key] == null ? '' : styleState[key];
    const handler = () => {
      styleState[key] = el.value;
      if (apply) apply(el.value);
      saveStyleState(); applyStylePreview();
    };
    el.addEventListener('input', handler);
    el.addEventListener('change', handler);
  };
  bindVal('styleFont', 'font', v => {
    try {
      if (document.fonts && document.fonts.load) {
        Promise.all([
          document.fonts.load('700 80px "' + v + '"'),
          document.fonts.load('400 80px "' + v + '"')
        ]).then(() => {
          try { if (window.RenderCore && RenderCore.clearMeasureCache) RenderCore.clearMeasureCache(); } catch {}
          applyStylePreview();
        }).catch(() => {});
      }
    } catch {}
  });
  bindVal('colorUnsing', 'unsung'); bindVal('colorSung', 'sung'); bindVal('colorOutline', 'outlineColor');
  bindVal('grad1', 'grad1'); bindVal('grad2', 'grad2'); bindVal('grad3', 'grad3');
  bindVal('l3Welcome', 'l3Welcome'); bindVal('l3Contact', 'l3Contact'); bindVal('l3Filter', 'l3Filter');
  bindVal('styleSweep', 'sweep'); bindVal('styleEnter', 'enter'); bindVal('styleExit', 'exit');
  if ($('l3QrTitle')) {
    $('l3QrTitle').addEventListener('input', () => { styleState.qr.title = $('l3QrTitle').value.slice(0, 24); saveStyleState(); applyStylePreview(); });
  }
  if ($('l3QrSub')) {
    $('l3QrSub').addEventListener('input', () => { styleState.qr.sub = $('l3QrSub').value.slice(0, 40); saveStyleState(); applyStylePreview(); });
  }
  ['styleEnterMs', 'styleExitMs', 'styleTailMs'].forEach((id, idx) => {
    const el = $(id);
    const key = ['enterMs', 'exitMs', 'tailMs'][idx];
    if (!el) return;
    el.value = styleState[key];
    el.addEventListener('input', () => {
      const max = idx === 2 ? 3 : 2;
      const v = Math.max(0, Math.min(max, Number(el.value) || 0));
      styleState[key] = v;
      saveStyleState(); applyStylePreview();
    });
  });
  [['styleStaggerMs', 'staggerMs', 0, 80], ['styleHitMs', 'hitMs', 100, 1000], ['styleEmphScale', 'emphasisScale', 1, 1.6]].forEach(([id, key, min, max]) => {
    const el = $(id);
    if (!el) return;
    el.value = styleState[key];
    const handler = () => {
      const raw = Number(el.value);
      const v = Math.max(min, Math.min(max, Number.isFinite(raw) ? raw : (key === 'emphasisScale' ? 1.15 : min)));
      styleState[key] = v;
      saveStyleState(); applyStylePreview();
    };
    el.addEventListener('input', handler);
    el.addEventListener('change', handler);
  });
  bindVal('styleEmphWords', 'emphasisWords');
  bindVal('styleEmphColor', 'emphasisColor');

  const bindCheck = (id, key, after) => {
    const el = $(id);
    if (!el) return;
    el.checked = !!styleState[key];
    el.addEventListener('change', () => {
      styleState[key] = el.checked;
      if (after) after(el.checked);
      saveStyleState();
      applyStylePreview();
    });
  };
  bindCheck('triGrad', 'triGrad'); bindCheck('posDrag', 'posDrag'); bindCheck('styleShadow', 'shadow');
  bindCheck('logoShow', 'logoShow');
  if ($('logoShow')) {
    // 包装校验：未上传禁止直接勾选
    const el = $('logoShow');
    el.addEventListener('click', e => {
      if (el.checked && !styleState.logoAssetId && !styleState.logo) {
        el.checked = false; e.preventDefault(); toast('请先点「上传 Logo」再开启显示'); return;
      }
      if (el.checked && styleState.logoAssetId) {
        const url = getStyleAssetUrl(styleState.logoAssetId);
        if (url && url !== styleState.logo) {
          styleState.logo = url;
          saveStyleState(); applyStylePreview();
        }
      }
    }, true);
  }
  bindCheck('l3Enable', 'l3Enable');
  bindCheck('streamGuide', 'streamGuide');
  bindCheck('styleCharRandom', 'charRandom');
  bindCheck('styleEmphOn', 'emphasisOn');
  bindCheck('styleEmphBox', 'emphasisBox');

  // 字形简繁
  panel.querySelectorAll('.segBtns [data-glyph]').forEach(b => b.addEventListener('click', () => {
    styleState.glyph = b.dataset.glyph === 'tc' ? 'tc' : 'sc';
    panel.querySelectorAll('.segBtns [data-glyph]').forEach(x => x.classList.toggle('active', x === b));
    saveStyleState(); applyStylePreview();
    if (styleState.glyph === 'tc') {
      ensureZhConvertLoaded().then(() => {
        try { applyStylePreview(); syncStageSettings(true); } catch (e) {}
      }).catch(() => toast('繁体字库加载失败，请检查资源文件后重试'));
    }
    toast(styleState.glyph === 'tc' ? '歌词字形：繁體' : '歌词字形：简体');
  }));

  panel.querySelectorAll('.quickColors button').forEach(b => b.addEventListener('click', () => {
    const [c1, c2] = (b.dataset.colors || '').split(',');
    if (c1) { styleState.sung = c1; if ($('colorSung')) $('colorSung').value = c1; }
    if (c2) { styleState.unsung = c2; if ($('colorUnsing')) $('colorUnsing').value = c2; }
    saveStyleState(); applyStylePreview();
    toast('已应用快速配色：' + b.textContent);
  }));
  panel.querySelectorAll('[data-pos]').forEach(b => b.addEventListener('click', () => {
    panel.querySelectorAll('[data-pos]').forEach(x => x.classList.toggle('active', x === b));
    const p = b.dataset.pos === 'top' ? 'top' : b.dataset.pos === 'middle' ? 'middle' : 'bottom';
    styleState.position = p;
    styleState.posX = 0;
    styleState.posY = p === 'top' ? -580 : p === 'middle' ? -300 : 0;
    syncPosInputs();
    saveStyleState(); applyStylePreview();
  }));
  if ($('posReset')) $('posReset').addEventListener('click', () => {
    styleState.posX = 0; styleState.posY = 0; styleState.position = 'bottom';
    panel.querySelectorAll('[data-pos]').forEach(x => x.classList.toggle('active', x.dataset.pos === 'bottom'));
    syncPosInputs();
    saveStyleState(); applyStylePreview(); syncStageSettings(true);
    toast('歌词位置已归零');
  });
  function syncPosInputs() {
    if ($('posX')) $('posX').value = styleState.posX;
    if ($('posY')) $('posY').value = styleState.posY;
    if ($('posXOut')) $('posXOut').textContent = String(styleState.posX);
    if ($('posYOut')) $('posYOut').textContent = String(styleState.posY);
  }
  function resetToStandardPreset() {
    const keep = { runPresets: styleState.runPresets, activePresetId: styleState.activePresetId, qr: styleState.qr, logoAssetId: styleState.logoAssetId, logo: styleState.logo, logoName: styleState.logoName, l3Enable: styleState.l3Enable, l3Sources: styleState.l3Sources, l3Welcome: styleState.l3Welcome, l3Contact: styleState.l3Contact, l3Filter: styleState.l3Filter, l3Speed: styleState.l3Speed, l3Size: styleState.l3Size, l3Density: styleState.l3Density, offset: styleState.offset, streamOn: styleState.streamOn, brightness: styleState.brightness };
    styleState = normalizeStyleState(Object.assign({}, STYLE_DEFAULTS, keep));
    saveStyleState();
    initStylePanelValues(true);
    syncStageSettings(true);
    toast('已应用标准双行 · 日常推荐版式');
  }
  if ($('presetBtn')) $('presetBtn').addEventListener('click', resetToStandardPreset);
  if ($('styleResetBtn')) $('styleResetBtn').addEventListener('click', () => {
    const keep = { runPresets: styleState.runPresets, activePresetId: styleState.activePresetId, qr: styleState.qr, logo: styleState.logo, logoAssetId: styleState.logoAssetId, logoName: styleState.logoName, l3Enable: styleState.l3Enable, l3Sources: styleState.l3Sources, l3Welcome: styleState.l3Welcome, l3Contact: styleState.l3Contact, l3Filter: styleState.l3Filter, l3Speed: styleState.l3Speed, l3Size: styleState.l3Size, l3Density: styleState.l3Density, offset: styleState.offset, streamOn: styleState.streamOn, brightness: styleState.brightness };
    styleState = normalizeStyleState(Object.assign({}, STYLE_DEFAULTS, keep));
    saveStyleState();
    initStylePanelValues(true);
    syncStageSettings(true);
    toast('已重置字体、配色与位置');
  });

  renderTemplateGrids();
  panel.addEventListener('click', e => {
    const m = e.target.closest('[data-motion-idx]');
    if (m) {
      const wasStream = !!styleState.streamOn;
      if (styleState.activePresetId && styleState.activePresetId.indexOf('derived:') === 0) styleState.activePresetId = '';
      styleState.streamOn = false;
      styleState.triGrad = false; if ($('triGrad')) $('triGrad').checked = false;
      styleState.motion = Number(m.dataset.motionIdx);
      styleState.fx = -1;
      styleState.effect = MOTION_IDS[styleState.motion] || 'standard';
      const name = (MOTION_TEMPLATES[styleState.motion] || ['经典默认'])[0];
      saveStyleState(); renderTemplateGrids(); applyStylePreview(); syncStageSettings(true); replayPreviewEffectDemo();
      toast((wasStream ? '已关闭直播模式并应用动感模板：' : '已选动感模板：') + name);
      return;
    }
    const f = e.target.closest('[data-fx-idx]');
    if (f) {
      const wasStream = !!styleState.streamOn;
      if (styleState.activePresetId && styleState.activePresetId.indexOf('derived:') === 0) styleState.activePresetId = '';
      styleState.streamOn = false;
      styleState.triGrad = false; if ($('triGrad')) $('triGrad').checked = false;
      styleState.fx = Number(f.dataset.fxIdx);
      styleState.motion = -1;
      styleState.effect = FX_IDS[styleState.fx] || 'standard';
      const name = (FX_TEMPLATES[styleState.fx] || ['电音脉冲'])[0];
      saveStyleState(); renderTemplateGrids(); applyStylePreview(); syncStageSettings(true); replayPreviewEffectDemo();
      toast((wasStream ? '已关闭直播模式并应用特效模板：' : '已选特效模板：') + name);
      return;
    }
    const d = e.target.closest('[data-derived-id]');
    if (d) {
      applyDerivedPreset(d.dataset.derivedId);
    }
  });

  // Logo 位置、上传、移除、拖动、缩放
  panel.querySelectorAll('[data-logo-pos]').forEach(b => b.addEventListener('click', () => {
    panel.querySelectorAll('[data-logo-pos]').forEach(x => x.classList.toggle('active', x === b));
    const [x, y] = LOGO_POSITIONS[b.dataset.logoPos] || [90, 10];
    styleState.logoX = x; styleState.logoY = y;
    if ($('logoX')) $('logoX').value = x;
    if ($('logoY')) $('logoY').value = y;
    if ($('logoXOut')) $('logoXOut').textContent = x + '%';
    if ($('logoYOut')) $('logoYOut').textContent = y + '%';
    saveStyleState(); applyStylePreview();
  }));
  if ($('logoUploadBtn')) $('logoUploadBtn').addEventListener('click', () => $('logoFile').click());
  if ($('logoFile')) $('logoFile').addEventListener('change', async () => {
    const f = $('logoFile').files && $('logoFile').files[0];
    $('logoFile').value = '';
    if (!f) return;
    if (!/^image\//.test(f.type)) return toast('请选择图片文件作为 Logo');
    if (f.size > 8 * 1024 * 1024) return toast('Logo 图片不能超过 8MB');
    try {
      const dataUrl = await fileToDataUrl(f, 900);
      if (styleState.logoAssetId) removeStageAsset(styleState.logoAssetId);
      const id = newAssetId('lg');
      persistStageAsset(id, dataUrl);
      styleState.logoAssetId = id;
      styleState.logo = dataUrl;
      styleState.logoName = f.name;
      styleState.logoShow = true;
      if ($('logoShow')) $('logoShow').checked = true;
      saveStyleState(); applyStylePreview(); syncStageSettings(true);
      toast('Logo 已上传并同步到大屏');
    } catch (err) { toast('Logo 上传失败：' + err.message); }
  });
  if ($('logoRemoveBtn')) $('logoRemoveBtn').addEventListener('click', () => {
    if (styleState.logoAssetId) removeStageAsset(styleState.logoAssetId);
    styleState.logo = ''; styleState.logoAssetId = ''; styleState.logoName = ''; styleState.logoShow = false;
    if ($('logoShow')) $('logoShow').checked = false;
    saveStyleState(); applyStylePreview(); syncStageSettings(true);
    toast('已移除 Logo');
  });

  // 预览 Logo 拖动 + 右下角等比缩放
  const logoEl = $('logoOverlay');
  if (logoEl) {
    logoEl.addEventListener('pointerdown', e => {
      if (!styleState.logoShow) return;
      e.preventDefault();
      const rect = $('livePreview').getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const r = logoEl.getBoundingClientRect();
      const nearCorner = e.clientX > r.right - 16 && e.clientY > r.bottom - 16;
      logoEl.setPointerCapture?.(e.pointerId);
      const sx = e.clientX, sy = e.clientY;
      const ox = styleState.logoX, oy = styleState.logoY, osize = styleState.logoSize;
      let moved = false;
      const move = ev => {
        moved = true;
        if (nearCorner) {
          const dx = ev.clientX - sx;
          const size = Math.max(5, Math.min(30, Math.round((osize + dx / rect.width * 100) * 10) / 10));
          styleState.logoSize = size;
          if ($('logoSize')) $('logoSize').value = size;
          if ($('logoSizeOut')) $('logoSizeOut').textContent = size + '%';
        } else {
          const x = Math.max(4, Math.min(96, Math.round(ox + (ev.clientX - sx) / rect.width * 100)));
          const y = Math.max(4, Math.min(96, Math.round(oy + (ev.clientY - sy) / rect.height * 100)));
          styleState.logoX = x; styleState.logoY = y;
          if ($('logoX')) $('logoX').value = x;
          if ($('logoY')) $('logoY').value = y;
          if ($('logoXOut')) $('logoXOut').textContent = x + '%';
          if ($('logoYOut')) $('logoYOut').textContent = y + '%';
        }
        applyStylePreview();
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        if (moved) { saveStyleState(); syncStageSettings(true); }
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    logoEl.style.cursor = 'move';
  }

  // 3.0 的三个子页签已提升为主 tab（顶部滚条 / 加好友码 / 跑场方案）
  const setL3Tab = () => {};

  // 顶部滚条
  panel.querySelectorAll('#l3Sources button').forEach(b => {
    const src = b.dataset.l3src;
    b.classList.toggle('active', (styleState.l3Sources || []).includes(src));
    b.addEventListener('click', () => {
      const arr = new Set(styleState.l3Sources || []);
      if (arr.has(src)) arr.delete(src); else arr.add(src);
      styleState.l3Sources = [...arr];
      b.classList.toggle('active', arr.has(src));
      saveStyleState(); applyStylePreview(); syncStageSettings(true);
    });
  });
  if ($('l3Guide')) $('l3Guide').addEventListener('click', () => {
    openInfoPanel('音术 3.0 现场增强', `
      <p><b>顶部滚条</b>：欢迎词 / 当前歌曲 / 下一首 / 点歌提示自由组合，自动清洗歌名中的广告词；黑场、祝福、竖屏直播时自动避让。</p>
      <p><b>加好友二维码</b>：上传自己的微信二维码，自定义上下文案、大小、位置与透明度；预览和大屏实时同步。</p>
    `);
  });

  // 加好友二维码
  const updateQrControls = () => {
    const q = styleState.qr;
    if ($('l3QrEnabled')) $('l3QrEnabled').checked = !!q.enabled;
    ['l3QrSize:size', 'l3QrX:x', 'l3QrY:y', 'l3QrOpacity:opacity'].forEach(pair => {
      const [id, k] = pair.split(':');
      const el = $(id), out = $(id + 'Out');
      if (el) el.value = q[k];
      if (out) out.textContent = q[k] + (k === 'size' || k === 'x' || k === 'y' || k === 'opacity' ? '%' : '');
    });
    if ($('l3QrTitle')) $('l3QrTitle').value = q.title || '';
    if ($('l3QrSub')) $('l3QrSub').value = q.sub || '';
    if ($('l3QrFileInfo')) $('l3QrFileInfo').textContent = q.imageId ? ('当前：' + (q.name || '已上传二维码')) : '当前：未上传';
    updateQrPosActive();
  };
  function updateQrPosActive() {
    const q = styleState.qr;
    panel.querySelectorAll('[data-qr-pos]').forEach(b => {
      const pos = QR_POSITIONS[b.dataset.qrPos];
      b.classList.toggle('active', !!pos && pos[0] === Number(q.x) && pos[1] === Number(q.y));
    });
  }
  updateQrControls();
  if ($('l3QrEnabled')) $('l3QrEnabled').addEventListener('click', e => {
    const el = $('l3QrEnabled');
    if (el.checked && !styleState.qr.imageId) {
      el.checked = false; e.preventDefault();
      toast('请先点「上传二维码图片」，再开启大屏显示');
      return;
    }
    styleState.qr.enabled = el.checked;
    saveStyleState(); applyStylePreview(); syncStageSettings(true);
  });
  if ($('l3QrUploadBtn')) $('l3QrUploadBtn').addEventListener('click', () => $('l3QrFile').click());
  if ($('l3QrFile')) $('l3QrFile').addEventListener('change', async () => {
    const f = $('l3QrFile').files && $('l3QrFile').files[0];
    $('l3QrFile').value = '';
    if (!f) return;
    if (!/^image\/(png|jpeg|webp|gif)$/i.test(f.type)) return toast('仅支持 PNG / JPG / WEBP / GIF 二维码图片');
    if (f.size > 8 * 1024 * 1024) return toast('二维码图片不能超过 8MB');
    try {
      const dataUrl = await fileToDataUrl(f, 900);
      if (styleState.qr.imageId) removeStageAsset(styleState.qr.imageId);
      const id = newAssetId('qr');
      persistStageAsset(id, dataUrl);
      styleState.qr.imageId = id;
      styleState.qr.dataUrl = dataUrl;
      styleState.qr.name = f.name;
      styleState.qr.enabled = true;
      try { localStorage.removeItem('yinshu.live.qrDismissed'); } catch {}
      if ($('l3QrEnabled')) $('l3QrEnabled').checked = true;
      saveStyleState(); updateQrControls(); applyStylePreview(); syncStageSettings(true);
      if ($('l3QrStatus')) $('l3QrStatus').textContent = '已上传并开启：' + f.name;
      toast('加好友二维码已上传并同步到大屏');
    } catch (err) { toast('二维码上传失败：' + err.message); }
  });
  if ($('l3QrRemoveBtn')) $('l3QrRemoveBtn').addEventListener('click', () => {
    if (styleState.qr.imageId) removeStageAsset(styleState.qr.imageId);
    styleState.qr.imageId = ''; styleState.qr.dataUrl = ''; styleState.qr.name = ''; styleState.qr.enabled = false;
    try { localStorage.setItem('yinshu.live.qrDismissed', '1'); } catch {}
    saveStyleState(); updateQrControls(); applyStylePreview(); syncStageSettings(true);
    if ($('l3QrStatus')) $('l3QrStatus').textContent = '二维码已移除，大屏同步隐藏。';
    toast('已移除加好友二维码');
  });
  panel.querySelectorAll('[data-qr-pos]').forEach(b => b.addEventListener('click', () => {
    const pos = QR_POSITIONS[b.dataset.qrPos];
    if (!pos) return;
    styleState.qr.x = pos[0]; styleState.qr.y = pos[1]; styleState.qr.position = b.dataset.qrPos;
    updateQrControls();
    saveStyleState(); applyStylePreview(); syncStageSettings(true);
  }));

  // 跑场方案与派生预设
  if ($('l3PresetSave')) $('l3PresetSave').addEventListener('click', saveRunPreset);
  if ($('l3PresetList')) $('l3PresetList').addEventListener('click', e => {
    const a = e.target.closest('[data-preset-apply]');
    if (a) return applyRunPreset(a.dataset.presetApply);
    const d = e.target.closest('[data-preset-del]');
    if (d) return deleteRunPreset(d.dataset.presetDel);
  });
  if ($('derivedPresetImport')) $('derivedPresetImport').addEventListener('click', importDerivedPresets);
  renderRunPresets();
  renderDerivedPresets();

  // 直播模式（接入源 live-stream-mode304 引擎）
  const syncStreamInputs = () => {
    const pairs = [['streamX', 'streamX'], ['streamY', 'streamY'], ['streamW', 'streamW'], ['streamSize', 'streamSize']];
    pairs.forEach(([id, key]) => {
      if ($(id)) $(id).value = styleState[key];
      if ($(id + 'Out')) $(id + 'Out').textContent = styleState[key] + '%';
    });
  };
  if ($('btnStreamToggle')) $('btnStreamToggle').addEventListener('click', () => {
    styleState.streamOn = !styleState.streamOn;
    saveStyleState(); applyStylePreview(); syncStageSettings(true);
    if (styleState.streamOn && previewIsDemo && !styleState.streamDemo) {
      toast('直播模式已开启；未连接真实歌词，可勾选「示例歌词实时预览」查看效果');
    } else {
      toast(styleState.streamOn ? '直播模式已开启：9:16 安全框锁定' : '直播模式已关闭：恢复原大屏');
    }
  });
  bindCheck('streamDemo', 'streamDemo');
  bindCheck('streamStarSplit', 'streamStarSplit');
  bindCheck('streamQuotes', 'streamQuotes');
  panel.querySelectorAll('#streamCards button').forEach(b => b.addEventListener('click', () => {
    panel.querySelectorAll('#streamCards button').forEach(x => x.classList.toggle('active', x === b));
    styleState.streamFx = b.dataset.streamFx;
    saveStyleState(); applyStylePreview(); syncStageSettings(true);
    toast('直播歌词动效：' + (STREAM_FX_NAMES[styleState.streamFx] || '上下接力 · 纯净双排'));
  }));
  panel.querySelectorAll('[data-stream-pos]').forEach(b => b.addEventListener('click', () => {
    panel.querySelectorAll('[data-stream-pos]').forEach(x => x.classList.toggle('active', x === b));
    const p = b.dataset.streamPos;
    const preset = p === 'top' ? { x: 50, y: 16, w: 28 } : p === 'center' ? { x: 50, y: 50, w: 32 } : p === 'bottom' ? { x: 50, y: 78, w: 28 } : { x: 50, y: 16, w: 28 };
    styleState.streamX = preset.x; styleState.streamY = preset.y; styleState.streamW = preset.w;
    if (p === 'reset') styleState.streamSize = 100;
    syncStreamInputs();
    saveStyleState(); applyStylePreview(); syncStageSettings(true);
  }));
  panel.querySelectorAll('#streamBg button').forEach(b => b.addEventListener('click', () => {
    panel.querySelectorAll('#streamBg button').forEach(x => x.classList.toggle('active', x === b));
    styleState.streamBg = b.dataset.bg;
    saveStyleState(); applyStylePreview(); syncStageSettings(true);
    toast('直播背景：' + b.textContent.trim());
  }));
  if ($('streamDragBtn')) $('streamDragBtn').addEventListener('click', () => {
    styleState.streamDrag = !styleState.streamDrag;
    if (styleState.streamDrag && !styleState.streamOn) toast('已开启拖拽，请先开启直播模式再在预览画面上拖动');
    else toast(styleState.streamDrag ? '拖拽已开启：拖动歌词框移动，拉左右边/右下角改宽度与字号' : '拖拽已关闭');
    saveStyleState(); applyStylePreview();
  });
  if ($('streamMatSelect')) $('streamMatSelect').addEventListener('change', e => {
    const id = e.target.value;
    if (!id) return;
    styleState.streamMatId = id;
    styleState.streamBg = 'led';
    saveStyleState();
    applyMaterialToPreview(id);
    applyStylePreview(); syncStageSettings(true);
  });
  if ($('streamPickMat')) $('streamPickMat').addEventListener('click', () => {
    window.yinshuHomeAction('local');
    toast('已打开本地素材：选择或上传视频后点击「应用到预览」即可作为直播背景');
  });
  // 预览画布拖拽直播歌词框（移动 / 左右拉宽 / 右下角改宽+字号）
  const previewCanvasEl = $('previewLyricCanvas');
  if (previewCanvasEl) {
    const clamp = (v, min, max) => Math.max(min, Math.min(max, Math.round(v)));
    previewCanvasEl.addEventListener('pointerdown', e => {
      if (!styleState.streamOn || !styleState.streamDrag) return;
      const frame = $('livePreview'); if (!frame) return;
      const rect = frame.getBoundingClientRect(); if (!rect.width || !rect.height) return;
      const px = (e.clientX - rect.left) / rect.width * 100;
      const py = (e.clientY - rect.top) / rect.height * 100;
      const estH = Math.max(14, Math.min(36, 18.5 * (styleState.streamSize / 100)));
      const left = styleState.streamX - styleState.streamW / 2;
      const right = styleState.streamX + styleState.streamW / 2;
      const top = styleState.streamY - estH / 2;
      const bottom = styleState.streamY + estH / 2;
      let mode = 'move';
      if (Math.abs(px - right) <= 3.2 && py >= top - 2 && py <= bottom + 2) mode = (py >= bottom - 3 ? 'se' : 'right');
      else if (Math.abs(px - left) <= 3.2 && py >= top - 2 && py <= bottom + 2) mode = 'left';
      else if (!(px >= left && px <= right && py >= top && py <= bottom)) return;
      e.preventDefault();
      previewCanvasEl.setPointerCapture?.(e.pointerId);
      const sx = e.clientX, sy = e.clientY;
      const ox = styleState.streamX, oy = styleState.streamY, ow = styleState.streamW, os = styleState.streamSize;
      const move = ev => {
        const dx = (ev.clientX - sx) / rect.width * 100;
        const dy = (ev.clientY - sy) / rect.height * 100;
        if (mode === 'move') {
          styleState.streamX = clamp(ox + dx, 12, 88);
          styleState.streamY = clamp(oy + dy, 6, 90);
        } else if (mode === 'right') {
          styleState.streamW = clamp(ow + dx * 2, 16, 86);
        } else if (mode === 'left') {
          styleState.streamW = clamp(ow - dx * 2, 16, 86);
        } else if (mode === 'se') {
          styleState.streamW = clamp(ow + dx * 2, 16, 86);
          styleState.streamSize = clamp(os + dy * 3.5, 50, 185);
        }
        syncStreamInputs();
        applyStylePreview();
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        saveStyleState(); applyStylePreview(); syncStageSettings(true);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
  }
  // 4 款动效卡片实时缩略图（仅直播面板可见时满速绘制；不可见/隐藏时低频检查，不再空跑 rAF）
  let streamThumbStarted = false;
  let streamThumbResumeTimer = 0;
  let streamThumbRaf = 0;
  function startStreamThumbs() {
    if (streamThumbStarted || !window.FanyuStreamEngine) return;
    streamThumbStarted = true;
    const tick = now => {
      streamThumbRaf = 0;
      if (document.hidden) return;
      const pane = panel.querySelector('.stylePane[data-pane="stream"]');
      const visible = pane && !pane.hidden;
      if (visible) {
        const canvases = pane.querySelectorAll('canvas.streamThumb');
        const t = ((now || performance.now()) / 1000) % (window.FanyuStreamEngine.DEMO_CYCLE_SEC || 16);
        canvases.forEach(cv => {
          const key = cv.dataset.streamThumb;
          const eff = STREAM_FX_SRC[key] || 'dual_stack';
          window.FanyuStreamEngine.paintStreamCanvas(cv, window.FanyuStreamEngine.DEMO_LINES, t, {
            enabled: true, effect: eff, bgMode: 'material', boxX: 50, boxY: 50, boxWidth: 92,
            fontScale: eff === 'starlight' ? 230 : 250,
            starlightSplit: styleState.streamStarSplit !== false,
            fuguangQuotes: styleState.streamQuotes !== false
          });
        });
        streamThumbRaf = requestAnimationFrame(tick);
      } else {
        streamThumbResumeTimer = setTimeout(() => {
          streamThumbResumeTimer = 0;
          if (!document.hidden && !streamThumbRaf) streamThumbRaf = requestAnimationFrame(tick);
        }, 700);
      }
    };
    streamThumbRaf = requestAnimationFrame(tick);
    if (!window.__streamThumbVisBound) {
      window.__streamThumbVisBound = true;
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && !streamThumbRaf && !streamThumbResumeTimer) streamThumbRaf = requestAnimationFrame(tick);
      });
    }
  }
  const styleTabsEl = panel.querySelector('.styleTabs');
  if (styleTabsEl) styleTabsEl.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (b && /直播模式/.test(b.textContent || '')) startStreamThumbs();
  });

  // 全局偏移
  panel.querySelectorAll('[data-offset]').forEach(b => b.addEventListener('click', () => {
    const off = b.dataset.offset === '0' ? 0 : styleState.offset + Number(b.dataset.offset);
    styleState.offset = Math.max(-3000, Math.min(3000, off));
    saveStyleState(); applyStylePreview(); syncStageSettings(true);
    toast(`全局偏移：${(styleState.offset / 1000).toFixed(1)} 秒`);
  }));
  // 本曲偏移（按歌曲保存到服务端，切歌自动恢复；与全局偏移叠加）
  panel.querySelectorAll('[data-track-offset]').forEach(b => b.addEventListener('click', () => {
    const step = Number(b.dataset.trackOffset) || 0;
    const next = step === 0 ? 0 : (Number(trackOffsetMs) || 0) + step;
    saveTrackOffset(next);
  }));
  panel.querySelectorAll('.preCheck').forEach(b => b.addEventListener('click', async () => {
    try {
      const r = await api('/api/materials');
      const list = (r.materials || []).filter(m => m.owned || materialZone(m) === 'free');
      const local = await api('/api/materials?source=upload').catch(() => ({ materials: [] }));
      const total = list.length + (local.materials || []).filter(x => x.source === 'upload').length;
      openInfoPanel('素材检查结果', `<p>已检查当前可用素材 <b>${total}</b> 份：素材目录可读，文件接口正常。</p><p>商城已上架 ${list.length} 份，本地素材 ${(local.materials || []).filter(x => x.source === 'upload').length} 份。</p>`);
    } catch (err) { toast('素材检查失败：' + err.message); }
  }));

  // 预览内拖动歌词（Canvas 与 DOM 兜底）
  let dragStart = null;
  const bindPreviewDrag = target => {
    if (!target) return;
    target.addEventListener('pointerdown', e => {
      if (!styleState.posDrag) return;
      e.preventDefault();
      target.setPointerCapture?.(e.pointerId);
      const rect = $('livePreview').getBoundingClientRect();
      const scaleX = 1920 / Math.max(1, rect.width);
      const scaleY = 1080 / Math.max(1, rect.height);
      const sx = e.clientX, sy = e.clientY, ox = styleState.posX, oy = styleState.posY;
      dragStart = { ox, oy };
      const move = ev => {
        styleState.posX = Math.max(-144, Math.min(144, Math.round(ox + (ev.clientX - sx) * scaleX)));
        styleState.posY = Math.max(-600, Math.min(60, Math.round(oy + (ev.clientY - sy) * scaleY)));
        styleState.position = 'custom';
        panel.querySelectorAll('[data-pos]').forEach(x => x.classList.remove('active'));
        syncPosInputs();
        applyStylePreview();
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('keydown', escDrag, true);
        dragStart = null;
        saveStyleState(); syncStageSettings(true);
      };
      const escDrag = ev => {
        if (ev.key !== 'Escape' || !dragStart) return;
        styleState.posX = dragStart.ox; styleState.posY = dragStart.oy;
        dragStart = null; syncPosInputs(); applyStylePreview();
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('keydown', escDrag, true);
        toast('已取消本次拖动');
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('keydown', escDrag, true);
    });
  };
  bindPreviewDrag($('previewLyric'));
  bindPreviewDrag($('previewLyricCanvas'));
  window.addEventListener('keydown', e => {
    if (!styleState.posDrag) return;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test((e.target && e.target.tagName) || '')) return;
    const map = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const d = map[e.key];
    if (!d) return;
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    styleState.posX = Math.max(-144, Math.min(144, styleState.posX + d[0] * step));
    styleState.posY = Math.max(-600, Math.min(60, styleState.posY + d[1] * step));
    styleState.position = 'custom';
    panel.querySelectorAll('[data-pos]').forEach(x => x.classList.remove('active'));
    syncPosInputs();
    saveStyleState(); applyStylePreview();
  });

  function initStylePanelValues(fromPreset) {
    RANGES.forEach(([id, key, fmt]) => {
      const el = $(id), out = $(id + 'Out');
      if (!el) return;
      if (id.startsWith('l3Qr')) {
        const map = { l3QrSize: 'size', l3QrX: 'x', l3QrY: 'y', l3QrOpacity: 'opacity' };
        el.value = styleState.qr[map[id]];
      } else if (key) {
        el.value = styleState[key];
      }
      if (out) out.textContent = fmt(Number(el.value));
    });
    const vals = [['styleFont','font'],['colorUnsing','unsung'],['colorSung','sung'],['colorOutline','outlineColor'],
      ['grad1','grad1'],['grad2','grad2'],['grad3','grad3'],['l3Welcome','l3Welcome'],['l3Contact','l3Contact'],
      ['l3Filter','l3Filter'],['styleSweep','sweep'],['styleEnter','enter'],['styleExit','exit'],
      ['styleEnterMs','enterMs'],['styleExitMs','exitMs'],['styleTailMs','tailMs'],
      ['styleStaggerMs','staggerMs'],['styleHitMs','hitMs'],['styleEmphWords','emphasisWords'],['styleEmphColor','emphasisColor'],['styleEmphScale','emphasisScale']];
    vals.forEach(([id, key]) => { if ($(id)) $(id).value = styleState[key]; });
    if ($('l3QrTitle')) $('l3QrTitle').value = styleState.qr.title || '';
    if ($('l3QrSub')) $('l3QrSub').value = styleState.qr.sub || '';
    [['triGrad','triGrad'],['posDrag','posDrag'],['styleShadow','shadow'],['logoShow','logoShow'],['l3Enable','l3Enable'],['streamGuide','streamGuide'],['streamDemo','streamDemo'],['streamStarSplit','streamStarSplit'],['streamQuotes','streamQuotes'],['styleCharRandom','charRandom'],['styleEmphOn','emphasisOn'],['styleEmphBox','emphasisBox']].forEach(([id, key]) => {
      if ($(id)) $(id).checked = !!styleState[key];
    });
    if ($('l3QrEnabled')) $('l3QrEnabled').checked = !!styleState.qr.enabled;
    if ($('l3QrFileInfo')) $('l3QrFileInfo').textContent = styleState.qr.imageId ? ('当前：' + (styleState.qr.name || '已上传二维码')) : '当前：未上传';
    updateQrPosActive();
    panel.querySelectorAll('.segBtns [data-glyph]').forEach(x => x.classList.toggle('active', x.dataset.glyph === styleState.glyph));
    panel.querySelectorAll('[data-pos]').forEach(x => x.classList.toggle('active', x.dataset.pos === styleState.position));
    panel.querySelectorAll('#l3Sources button').forEach(x => x.classList.toggle('active', (styleState.l3Sources || []).includes(x.dataset.l3src)));
    panel.querySelectorAll('#streamCards button').forEach(x => x.classList.toggle('active', x.dataset.streamFx === styleState.streamFx));
    panel.querySelectorAll('#streamBg button').forEach(x => x.classList.toggle('active', x.dataset.bg === styleState.streamBg));
    panel.querySelectorAll('[data-logo-pos]').forEach(x => {
      const pos = LOGO_POSITIONS[x.dataset.logoPos] || [];
      x.classList.toggle('active', pos[0] === Number(styleState.logoX) && pos[1] === Number(styleState.logoY));
    });
    if ($('streamX')) $('streamX').value = styleState.streamX;
    if ($('streamY')) $('streamY').value = styleState.streamY;
    if ($('streamW')) $('streamW').value = styleState.streamW;
    if ($('streamSize')) $('streamSize').value = styleState.streamSize;
    ['streamX','streamY','streamW','streamSize'].forEach(id => { if ($(id) && $(id + 'Out')) $(id + 'Out').textContent = styleState[id] + '%'; });
    syncStreamPanelControls();
    startStreamThumbs();
    renderTemplateGrids();
    renderRunPresets();
    renderDerivedPresets();
    if (!fromPreset) { syncPosInputs(); }
    applyStylePreview();
  }
  window.__refreshLiveStylePanel = initStylePanelValues;
  initStylePanelValues(false);
  startCanvasPreviewLoop();
  const liveTag = $('btnLiveModeTag');
  if (liveTag) liveTag.addEventListener('click', () => {
    const tab = [...panel.querySelectorAll('.styleTabs button')].find(x => /直播模式/.test(x.textContent || ''));
    if (tab) tab.click();
    document.querySelector('.stylePanel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  if ($('tag30Entry')) $('tag30Entry').addEventListener('click', () => {
    const tab = [...panel.querySelectorAll('.styleTabs button')].find(x => /顶部滚条/.test(x.textContent || ''));
    if (tab) tab.click();
    document.querySelector('.stylePanel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}
initLiveStylePanel();
// 仅当已保存字形为繁體时加载繁体字库；默认简体保持按需加载，减少启动解析与内存占用
if (styleState && styleState.glyph === 'tc') {
  ensureZhConvertLoaded().then(() => {
    try { applyStylePreview(); syncStageSettings(true); } catch (e) {}
  }).catch(() => {});
}

loadMaterials();
try { initCloudServiceStatus(); } catch {}
refreshLive();
setTimeout(() => { try { applyEcoPreviewVideo(); } catch {} }, 1500);
loadQr();
loadScreen();
loadCast();
loadHistory();
loadSetlist();
syncStageSettings(true);
try { connectHomeEvents(); } catch {}
try { loadActionPricing(); } catch {}
try {
  const manual = localStorage.getItem('lyriclab.liveSource.manual');
  if (manual === 'serato' || manual === 'rekordbox') { setLiveSource(manual, false); liveSourceAuto = false; }
} catch {}
setTimeout(sendStageSnapshot, 700);
setInterval(() => { if (!document.hidden) loadAccount(); }, 180000);
setInterval(() => { if (!document.hidden && !__sseOk) refreshLive(); }, 1000); // SSE 断线兜底（1 秒，保证切歌仍能及时跟随）
setInterval(() => {
  if (document.hidden) return;
  const now = Date.now();
  if (__sseES && __sseOk && __sseLastAt && now - __sseLastAt > 12000) {
    __sseOk = false;
    try { __sseES.close(); } catch {}
    connectHomeEvents();
    refreshLive();
  } else if (!__sseES || __sseES.readyState === 2) {
    __homeSseReconnect(500);
  }
}, 3000);
let homeHiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    homeHiddenAt = performance.now();
    // 隐藏/最小化时立刻停止所有视频解码与预览轮询
    try { document.querySelectorAll('video').forEach(v => { try { v.pause(); } catch {} }); } catch {}
    if (screenQueueTimer) { clearInterval(screenQueueTimer); screenQueueTimer = null; }
    return;
  }
  if (homeHiddenAt) {
    const pausedMs = Math.max(0, performance.now() - homeHiddenAt);
    if (screenQueueBase) screenQueueBase += pausedMs;
    homeHiddenAt = 0;
  }
  screenQueueCurrentId = '';
  try {
    if (screenQueue && screenQueue.ids && screenQueue.ids.length) startScreenQueuePreview(false);
  } catch {}
  try { syncWelcomePreviewVideo(); } catch {}
  if (!__sseOk || !__sseLastAt || Date.now() - __sseLastAt > 12000) {
    try { if (__sseES) __sseES.close(); } catch {}
    connectHomeEvents();
    refreshLive();
  }
});
try { initSchemeFeature(); } catch (e) { console.warn('scheme init', e); }
try { refreshSupportUi(); } catch {}
try { initHomeDynamics(); } catch (e) { console.warn('home dynamics init', e); }
try { initActivityPopup(); loadActivityPopup(); } catch (e) { console.warn('activity popup init', e); }

/* ---------- 演出总结 ---------- */
let performanceState = null;
let performanceMetrics = null;

function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function fmtTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
async function loadPerformance() {
  const r = await api('/api/performance');
  if (!r.ok) throw new Error(r.error || '演出小结读取失败');
  performanceState = r;
  return r;
}
function fmtMoney(v, cur) {
  const n = Math.round((Number(v) || 0) * 100) / 100;
  return (cur || '¥') + (Number.isInteger(n) ? String(n) : n.toFixed(2));
}
/** 读取本场统计：消费笔数 + 礼物/点歌按分成比例扣除后的 DJ 应得收入 */
async function fetchShowSummaryMetrics(rec) {
  const start = rec ? Number(rec.startedAt) || 0 : 0;
  const end = rec ? (Number(rec.endedAt) || Date.now()) : Date.now();
  const [income, orders] = await Promise.all([
    api('/api/interaction/income').catch(() => null),
    api('/api/orders').catch(() => null)
  ]);
  let giftDjShare = 0, songDjShare = 0, giftRevenueSharePct = 30, songRevenueSharePct = 30, currency = '¥', consumeCount = 0;
  let giftCount = 0, songCount = 0;
  const senders = new Set();
  if (income && income.ok) {
    const totals = income.totals || {};
    currency = (income.pricing && income.pricing.currency) || '¥';
    giftRevenueSharePct = Number.isFinite(Number(totals.giftRevenueSharePct)) ? Number(totals.giftRevenueSharePct) : (Number(totals.revenueSharePct) || 0);
    songRevenueSharePct = Number.isFinite(Number(totals.songRevenueSharePct)) ? Number(totals.songRevenueSharePct) : giftRevenueSharePct;
    const items = Array.isArray(income.items) ? income.items : [];
    const inRange = it => {
      const at = Number(it.at) || 0;
      return at >= start && at <= end;
    };
    if (start) {
      for (const it of items) {
        if (!inRange(it)) continue;
        const kindPct = it.kind === 'song' ? songRevenueSharePct : giftRevenueSharePct;
        const itemPct = Number.isFinite(Number(it.revenueSharePct)) ? Number(it.revenueSharePct) : kindPct;
        const rate = Math.max(0, 1 - itemPct / 100);
        const djRaw = Number(it.djShare);
        const dj = Number.isFinite(djRaw) ? djRaw : Math.round(Math.max(0, Number(it.amount) || 0) * rate * 100) / 100;
        if (it.kind === 'song') { songDjShare += dj; songCount++; } else { giftDjShare += dj; giftCount++; }
        const who = String(it.sender || '').trim();
        if (who) senders.add(who);
      }
    } else {
      giftDjShare = Number(totals.giftDjShare) || 0;
      songDjShare = Number(totals.songDjShare) || 0;
      giftCount = Number(totals.giftCount) || 0;
      songCount = Number(totals.songCount) || 0;
      for (const it of items) {
        const who = String(it.sender || '').trim();
        if (who) senders.add(who);
      }
    }
  }
  if (start && orders && orders.ok) {
    const list = Array.isArray(orders.orders) ? orders.orders : [];
    consumeCount = list.filter(o => {
      const at = Number(o.at) || 0;
      if (at < start || at > end) return false;
      return o.type === 'recognize' || /消费/.test(String(o.category || ''));
    }).length;
  }
  return {
    consumeCount,
    giftCount,
    songCount,
    interactPeople: senders.size,
    giftDjShare: Math.round(giftDjShare * 100) / 100,
    songDjShare: Math.round(songDjShare * 100) / 100,
    giftRevenueSharePct,
    songRevenueSharePct,
    revenueSharePct: giftRevenueSharePct,
    currency
  };
}
function renderPerformance(rec, metrics) {
  const body = $('summaryBody');
  const m = metrics || { consumeCount: 0, giftCount: 0, songCount: 0, interactPeople: 0, giftDjShare: 0, songDjShare: 0, revenueSharePct: 0, currency: '¥' };
  performanceMetrics = m;
  const cur = m.currency || '¥';
  const songsCount = rec ? (rec.songs || []).length : 0;
  const matchedCount = rec ? (rec.recognized || []).length : 0;
  const pct = Number(m.revenueSharePct) || 0;
  const giftPct = Number.isFinite(Number(m.giftRevenueSharePct)) ? Number(m.giftRevenueSharePct) : pct;
  const songPct = Number.isFinite(Number(m.songRevenueSharePct)) ? Number(m.songRevenueSharePct) : pct;
  const cards = [
    { label: '播放歌曲', value: songsCount, unit: '首', sub: `匹配歌词 ${matchedCount} 首`, tone: 'cyan' },
    { label: '消费数量', value: Number(m.consumeCount) || 0, unit: '次', sub: '本场识别 / 消费扣费', tone: 'blue' },
    { label: '互动人数', value: Number(m.interactPeople) || 0, unit: '人', sub: `礼物 ${Number(m.giftCount) || 0} 次 · 点歌 ${Number(m.songCount) || 0} 首`, tone: 'purple' },
    { label: '礼物收入', value: escHtml(fmtMoney(m.giftDjShare, cur)), unit: '', sub: `已扣 ${giftPct}% 平台抽成 · 应结算 DJ`, tone: 'gold' },
    { label: '点歌收入', value: escHtml(fmtMoney(m.songDjShare, cur)), unit: '', sub: `已扣 ${songPct}% 平台抽成 · 应结算 DJ`, tone: 'green' },
    { label: '互动收入合计', value: escHtml(fmtMoney((Number(m.giftDjShare) || 0) + (Number(m.songDjShare) || 0), cur)), unit: '', sub: '扣除平台抽成后 DJ 应得', tone: 'rose' }
  ];
  const cardsHtml = `<div class="summaryCards">${cards.map(c => `<div class="summaryCard ${c.tone || ''}">
      <span class="scLabel">${escHtml(c.label)}</span>
      <b class="scValue">${c.value}${c.unit ? `<small>${c.unit}</small>` : ''}</b>
      <span class="scSub">${escHtml(c.sub)}</span>
    </div>`).join('')}</div>`;
  if (!rec) {
    body.innerHTML = `${cardsHtml}<div class="summaryTimeLine"><span class="summaryEmpty">还没有演出记录</span></div>`;
    if ($('btnSummarySave')) $('btnSummarySave').disabled = true;
    return;
  }
  body.innerHTML = `${cardsHtml}
    <div class="summaryTimeLine"><span>开始：${fmtTime(rec.startedAt)}</span><span>结束：${rec.endedAt ? fmtTime(rec.endedAt) : '<b style="color:#8fe3cf">进行中</b>'}</span></div>`;
  if ($('btnSummarySave')) $('btnSummarySave').disabled = false;
}
async function openSummary() {
  $('summaryModal').hidden = false;
  $('summaryMsg').textContent = '';
  $('summaryBody').textContent = '读取中…';
  try {
    const r = await loadPerformance();
    const rec = r.current || r.last;
    const metrics = await fetchShowSummaryMetrics(rec);
    renderPerformance(rec, metrics);
  } catch (e) {
    $('summaryBody').innerHTML = `<p class="summaryEmpty">${escHtml(e.message)}</p>`;
  }
}
function performanceCanvas(rec) {
  const m = performanceMetrics || { consumeCount: 0, giftCount: 0, songCount: 0, interactPeople: 0, giftDjShare: 0, songDjShare: 0, revenueSharePct: 0, currency: '¥' };
  const cur = m.currency || '¥';
  const pct = Number(m.revenueSharePct) || 0;
  const giftPct = Number.isFinite(Number(m.giftRevenueSharePct)) ? Number(m.giftRevenueSharePct) : pct;
  const songPct = Number.isFinite(Number(m.songRevenueSharePct)) ? Number(m.songRevenueSharePct) : pct;
  const songsCount = (rec.songs || []).length;
  const matchedCount = (rec.recognized || []).length;
  const cards = [
    ['播放歌曲', `${songsCount} 首`, `匹配歌词 ${matchedCount} 首`, '#71e8cb'],
    ['消费数量', `${Number(m.consumeCount) || 0} 次`, '本场识别 / 消费扣费', '#7cc4ff'],
    ['互动人数', `${Number(m.interactPeople) || 0} 人`, `礼物 ${Number(m.giftCount) || 0} 次 · 点歌 ${Number(m.songCount) || 0} 首`, '#c4a1ff'],
    ['礼物收入', fmtMoney(m.giftDjShare, cur), `已扣 ${giftPct}% 平台抽成 · 应结算 DJ`, '#ffd576'],
    ['点歌收入', fmtMoney(m.songDjShare, cur), `已扣 ${songPct}% 平台抽成 · 应结算 DJ`, '#7be3a8'],
    ['互动收入合计', fmtMoney((Number(m.giftDjShare) || 0) + (Number(m.songDjShare) || 0), cur), '扣除平台抽成后 DJ 应得', '#ff9ab5']
  ];
  const c = document.createElement('canvas');
  c.width = 1200;
  c.height = 860;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#101826';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#e7edf5';
  ctx.font = 'bold 56px sans-serif';
  ctx.fillText('演出总结', 64, 54);
  ctx.font = '26px sans-serif';
  ctx.fillStyle = '#a7b9d0';
  ctx.fillText(`开始：${fmtTime(rec.startedAt)} · 结束：${rec.endedAt ? fmtTime(rec.endedAt) : '进行中'}`, 64, 132);
  const cw = 344, ch = 214, gx = 20, gy = 20, x0 = 64, y0 = 204;
  cards.forEach((card, i) => {
    const x = x0 + (i % 3) * (cw + gx);
    const y = y0 + Math.floor(i / 3) * (ch + gy);
    ctx.fillStyle = '#172233';
    ctx.strokeStyle = '#26344b';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, cw, ch, 22);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#9fb0c8';
    ctx.font = '24px sans-serif';
    ctx.fillText(card[0], x + 26, y + 24);
    ctx.fillStyle = card[3];
    ctx.font = 'bold 50px sans-serif';
    ctx.fillText(card[1], x + 26, y + 74);
    ctx.fillStyle = '#8ea1bb';
    ctx.font = '20px sans-serif';
    ctx.fillText(card[2], x + 26, y + 154);
  });
  ctx.fillStyle = '#a7b9d0';
  ctx.font = '22px sans-serif';
  ctx.fillText('音术 Super DJ Mix · 本机演出记录', 64, c.height - 62);
  return c;
}
async function saveSummaryImage() {
  const rec = performanceState && (performanceState.current || performanceState.last);
  if (!rec) return;
  const canvas = performanceCanvas(rec);
  const data = canvas.toDataURL('image/png');
  $('summaryMsg').textContent = '正在保存…';
  try {
    const r = await api('/api/performance/image', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: data })
    });
    if (!r.ok) throw new Error(r.error || '保存失败');
    $('summaryMsg').textContent = '图片已保存：' + r.path;
  } catch (e) {
    const a = document.createElement('a');
    a.href = data;
    a.download = '音术 Super DJ Mix-演出小结.png';
    a.click();
    $('summaryMsg').textContent = '已下载到浏览器默认目录（本机保存失败：' + e.message + '）';
  }
}

/** 大屏互动「点歌」上屏：载入该歌曲歌词工程并同步现场预览/大屏 */
window.yinshuPlayRequestedSong = async function (projectId, fallbackTitle) {
  try {
    const r = await api('/api/projects/' + encodeURIComponent(projectId));
    const proj = r && r.project;
    if (!proj || !proj.timeline || !Array.isArray(proj.timeline.segments) || !proj.timeline.segments.length) {
      return { ok: false, error: '该歌曲缺少歌词时间轴' };
    }
    const title = fallbackTitle || proj.name || '';
    setPreviewTimeline(proj.timeline, title, proj.audioId || '', proj.id || projectId);
    previewBaseMs = 0;
    previewBaseAt = performance.now();
    previewRate = 1;
    previewPlaying = true;
    syncStage({ type: 'state', preview: true, source: 'preview', playing: true, currentTimeMs: 0, rate: 1 });
    sendStageSnapshot();
    return { ok: true, title };
  } catch (e) {
    return { ok: false, error: (e && e.message) || '加载歌词工程失败' };
  }
};

/* ---------- 演出方案：把本场全部配置保存为工程方案，下次打开可选用 ---------- */
const SCHEME_LOCAL_KEYS = [
  'yinshu.live.style.v1',
  'lyriclab.stage.settings',
  'lyriclab.stage.assets',
  'lyriclab.stage.screenMode',
  'lyriclab.stage.presets',
  'lyriclab.liveSource.manual',
  'yinshu.screen.materialQueue.v1',
  'lyriclab.welcome.settings.v1',
  'lyriclab.customBlessingTemplates.v1',
  'lyriclab.trackSync.autoFollow',
  'lyriclab.trackSync.autoRecognize',
  'yinshu.theme.v2'
];
const SCHEME_PROMPT_SESSION_KEY = 'yinshu.scheme.prompted.v1';

function collectLocalSchemeSnapshot() {
  const local = {};
  for (const k of SCHEME_LOCAL_KEYS) {
    try { local[k] = localStorage.getItem(k); } catch { local[k] = null; }
  }
  return local;
}
async function collectServerSchemeSnapshot() {
  const config = {};
  try {
    const r = await api('/api/screen');
    const s = (r && r.screen) || null;
    if (r && r.ok !== false && s) {
      const sc = {};
      if (s.welcome && typeof s.welcome === 'object') {
        sc.welcome = {
          text: s.welcome.text != null ? s.welcome.text : '',
          sub: s.welcome.sub != null ? s.welcome.sub : '',
          settings: s.welcome.settings || null,
          repeat: !!s.welcome.repeat
        };
      }
      if (s.blessing && typeof s.blessing === 'object') {
        sc.blessing = {
          mode: s.blessing.mode || 'custom',
          order: s.blessing.order || 'below',
          repeat: !!s.blessing.repeat,
          settings: s.blessing.settings || null,
          photoSettings: s.blessing.photoSettings || null,
          photos: Array.isArray(s.blessing.photos) ? s.blessing.photos : []
        };
      }
      if (s.brightness != null) sc.brightness = s.brightness;
      if (typeof s.blackout === 'boolean') sc.blackout = s.blackout;
      config.screen = sc;
    }
  } catch (e) { console.warn('scheme capture screen', e); }
  try {
    const r = await api('/api/interaction/pricing');
    if (r && r.ok !== false && r.pricing) config.pricing = r.pricing;
  } catch (e) { console.warn('scheme capture pricing', e); }
  try {
    const r = await api('/api/gifts/catalog');
    if (r && r.ok !== false && Array.isArray(r.selected)) {
      config.gifts = { selected: r.selected, settings: r.settings || {} };
    }
  } catch (e) { /* 未登录云端或网络不可用时忽略礼物配置 */ }
  return config;
}
function restoreLocalSchemeSnapshot(local) {
  if (!local || typeof local !== 'object') return;
  const keys = new Set([...SCHEME_LOCAL_KEYS, ...Object.keys(local)]);
  for (const k of keys) {
    const v = Object.prototype.hasOwnProperty.call(local, k) ? local[k] : null;
    try {
      if (v == null) localStorage.removeItem(k);
      else localStorage.setItem(k, String(v));
    } catch (e) { console.warn('scheme restore local key', k, e); }
  }
}
async function applyServerSchemeSnapshot(snap) {
  const cfg = snap && snap.config;
  if (!cfg || typeof cfg !== 'object') return;
  if (cfg.screen && typeof cfg.screen === 'object') {
    const patch = {};
    if (cfg.screen.welcome) patch.welcome = cfg.screen.welcome;
    if (cfg.screen.blessing) patch.blessing = cfg.screen.blessing;
    if (cfg.screen.brightness != null) patch.brightness = cfg.screen.brightness;
    if (typeof cfg.screen.blackout === 'boolean') patch.blackout = cfg.screen.blackout;
    if (Object.keys(patch).length) {
      try { await postScreen(patch); } catch (e) { console.warn('scheme apply screen', e); }
    }
  }
  if (cfg.pricing) {
    try {
      await api('/api/interaction/pricing', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pricing: cfg.pricing })
      });
    } catch (e) { console.warn('scheme apply pricing', e); }
  }
  if (cfg.gifts && Array.isArray(cfg.gifts.selected)) {
    try {
      await api('/api/gifts/selection', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selected: cfg.gifts.selected, settings: cfg.gifts.settings || {} })
      });
    } catch (e) { /* 云端未登录时忽略 */ }
  }
}
function openSchemeSaveModal() {
  const m = $('schemeSaveModal');
  if (!m) return;
  const now = Date.now();
  const d = new Date(now);
  const p = n => String(n).padStart(2, '0');
  const defaultName = '演出方案 ' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  if ($('schemeNameInput')) $('schemeNameInput').value = defaultName;
  if ($('schemeSaveMsg')) $('schemeSaveMsg').textContent = '';
  m.hidden = false;
  setTimeout(() => { const inp = $('schemeNameInput'); if (inp) { inp.focus(); inp.select(); } }, 30);
}
function closeSchemeSaveModal() {
  const m = $('schemeSaveModal');
  if (m) m.hidden = true;
}
async function saveCurrentScheme() {
  const name = (($('schemeNameInput') && $('schemeNameInput').value) || '').trim();
  if (!name) {
    if ($('schemeSaveMsg')) $('schemeSaveMsg').textContent = '请先填写方案名称';
    if ($('schemeNameInput')) $('schemeNameInput').focus();
    return;
  }
  const btn = $('schemeSaveConfirm');
  const msg = $('schemeSaveMsg');
  if (btn) btn.disabled = true;
  if (msg) msg.textContent = '正在收集本场配置…';
  try {
    const local = collectLocalSchemeSnapshot();
    const config = await collectServerSchemeSnapshot();
    const snapshot = {
      schema: 'yinshu.scheme.v1',
      savedAt: Date.now(),
      url: location.pathname + location.search,
      local,
      config
    };
    if (msg) msg.textContent = '正在写入本机方案…';
    const r = await api('/api/schemes', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, snapshot })
    });
    if (!r || r.ok === false) throw new Error((r && r.error) || '保存失败');
    try {
      if (r.scheme && r.scheme.id) {
        await api('/api/schemes/active', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: r.scheme.id })
        });
      }
    } catch {}
    closeSchemeSaveModal();
    try { await loadTopSchemeSelect(); } catch {}
    const summaryMsg = $('summaryMsg');
    if (summaryMsg && $('summaryModal') && !$('summaryModal').hidden) summaryMsg.textContent = '方案已保存到本机：' + name;
    toast('方案已保存到本机：' + name);
  } catch (e) {
    if (msg) msg.textContent = '保存失败：' + e.message;
    toast('保存方案失败：' + e.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}
async function applySchemeById(id) {
  const r = await api('/api/schemes/' + encodeURIComponent(id));
  if (!r || r.ok === false || !r.scheme) throw new Error((r && r.error) || '方案不存在');
  const snap = r.scheme.snapshot || {};
  restoreLocalSchemeSnapshot(snap.local || {});
  await applyServerSchemeSnapshot(snap);
  try {
    await api('/api/schemes/active', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id })
    });
  } catch {}
  try { sessionStorage.setItem(SCHEME_PROMPT_SESSION_KEY, '1'); } catch {}
  try { stageBC && stageBC.postMessage({ type: 'scheme-applied', id }); } catch {}
  toast('正在应用方案，页面即将刷新…');
  setTimeout(() => { try { location.reload(); } catch {} }, 450);
}
function closeSchemePrompt() {
  const m = $('schemePromptModal');
  if (m) m.hidden = true;
  try { sessionStorage.setItem(SCHEME_PROMPT_SESSION_KEY, '1'); } catch {}
}
function fillSchemePromptModal(r, opts) {
  const modal = $('schemePromptModal');
  const sel = $('schemePromptSelect');
  if (!modal || !sel) return;
  const headTitle = modal.querySelector('.accountHead b');
  if (headTitle) headTitle.textContent = (opts && opts.title) || '发现已保存的演出方案';
  const skipBtn = $('schemePromptSkip');
  if (skipBtn) skipBtn.textContent = (opts && opts.skipText) || '跳过';
  const applyBtn = $('schemePromptApply');
  if (applyBtn) { applyBtn.textContent = (opts && opts.applyText) || '应用方案'; applyBtn.disabled = false; }
  const hint = modal.querySelector('p.cloudHint');
  if (hint && opts && opts.hint) hint.textContent = opts.hint;
  sel.innerHTML = r.schemes.map(s =>
    '<option value="' + escHtml(s.id) + '">' + escHtml(s.name || '未命名方案') + ' · ' + escHtml(fmtTime(s.updatedAt || s.createdAt)) + '</option>'
  ).join('');
  if (r.activeId && r.schemes.some(s => s.id === r.activeId)) sel.value = r.activeId;
  if ($('schemePromptMsg')) {
    $('schemePromptMsg').textContent = '共 ' + r.schemes.length + ' 个方案 · 最近保存：' + (r.schemes[0].name || '未命名方案');
  }
  modal.hidden = false;
}
async function promptSchemeOnStartup() {
  try { if (sessionStorage.getItem(SCHEME_PROMPT_SESSION_KEY) === '1') return; } catch {}
  let r;
  try { r = await api('/api/schemes'); } catch { return; }
  if (!r || r.ok === false || !Array.isArray(r.schemes) || !r.schemes.length) return;
  fillSchemePromptModal(r, { title: '发现已保存的演出方案', skipText: '跳过', applyText: '应用方案' });
}
/** 演出总结左侧「应用方案」：打开方案选择弹窗，可随时切换已保存方案（无需刷新页面重启提示限制） */
async function openSchemeApplyPicker() {
  let r;
  try { r = await api('/api/schemes'); } catch (e) { toast('方案列表读取失败：' + e.message); return; }
  if (!r || r.ok === false || !Array.isArray(r.schemes) || !r.schemes.length) {
    toast('本机还没有保存过演出方案，可先点「保存方案」');
    return;
  }
  fillSchemePromptModal(r, {
    title: '应用演出方案',
    skipText: '取消',
    applyText: '应用方案',
    hint: '选择一个已保存的方案应用到当前演出（将恢复歌词样式、大屏画面、素材队列与互动配置）'
  });
}
let topSchemeBusy = false;

/** 顶栏「开播方案」下拉：读取本机方案并切换当前选中方案 */
async function loadTopSchemeSelect() {
  const sel = $('topSchemeSelect');
  if (!sel) return;
  try {
    const r = await api('/api/schemes');
    const list = r && r.ok !== false && Array.isArray(r.schemes) ? r.schemes : [];
    if (!list.length) {
      sel.innerHTML = '<option value="">暂无方案</option>';
      sel.disabled = true;
      sel.value = '';
      return;
    }
    const prev = sel.value;
    sel.disabled = false;
    sel.innerHTML = '<option value="">选择开播方案…</option>' + list.map(sc =>
      '<option value="' + escHtml(sc.id) + '">' + escHtml(sc.name || '未命名方案') + '</option>'
    ).join('');
    const active = r.activeId && list.some(sc => sc.id === r.activeId) ? r.activeId : '';
    sel.value = (prev && list.some(sc => sc.id === prev)) ? prev : active;
  } catch (e) {
    sel.innerHTML = '<option value="">方案读取失败</option>';
    sel.disabled = true;
  }
}

async function applyTopSchemeFromSelect() {
  const sel = $('topSchemeSelect');
  if (!sel) return;
  const id = sel.value;
  if (!id || topSchemeBusy) return;
  topSchemeBusy = true;
  try {
    await applySchemeById(id);
  } catch (e) {
    topSchemeBusy = false;
    toast('切换开播方案失败：' + (e.message || '网络异常'));
    try { await loadTopSchemeSelect(); } catch {}
  }
}

async function applySchemeFromPrompt() {
  const sel = $('schemePromptSelect');
  const id = sel && sel.value;
  if (!id) return;
  const btn = $('schemePromptApply');
  const msg = $('schemePromptMsg');
  if (btn) btn.disabled = true;
  if (msg) msg.textContent = '正在应用方案…';
  try {
    try { sessionStorage.setItem(SCHEME_PROMPT_SESSION_KEY, '1'); } catch {}
    await applySchemeById(id);
  } catch (e) {
    try { sessionStorage.removeItem(SCHEME_PROMPT_SESSION_KEY); } catch {}
    if (msg) msg.textContent = '应用失败：' + e.message;
    toast('应用方案失败：' + e.message);
    if (btn) btn.disabled = false;
  }
}
function drawInvitePoster(code, rateText) {
  const canvas = $('invitePosterCanvas');
  const img = $('invitePosterImg');
  if (!canvas || !img) return;
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#170a36');
  g.addColorStop(0.52, '#3a1878');
  g.addColorStop(1, '#0a1230');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // 装饰光斑
  const glow = (x, y, r, color) => {
    const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, color);
    rg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = rg;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
  };
  glow(600, 130, 260, 'rgba(137,86,255,.55)');
  glow(90, 820, 300, 'rgba(0,196,255,.32)');
  glow(420, 520, 220, 'rgba(255,94,180,.18)');
  // 顶部标签
  ctx.fillStyle = 'rgba(255,255,255,.16)';
  ctx.beginPath(); ctx.roundRect ? ctx.roundRect(56, 64, 236, 48, 24) : ctx.rect(56, 64, 236, 48); ctx.fill();
  ctx.fillStyle = '#d9c8ff';
  ctx.font = 'bold 26px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText('邀请奖励计划', 80, 89);
  // 标题
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 76px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText('邀请好友', 56, 214);
  ctx.fillStyle = '#c4a6ff';
  ctx.font = 'bold 54px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText('一起用音术 · 赚积分', 56, 292);
  ctx.fillStyle = 'rgba(226,234,255,.86)';
  ctx.font = '30px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText('现场提词 · 互动大屏 · 海量演出素材', 58, 352);
  // 奖励高亮卡
  ctx.fillStyle = 'rgba(255,255,255,.10)';
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(56, 408, W - 112, 168, 28); else ctx.rect(56, 408, W - 112, 168);
  ctx.fill();
  ctx.strokeStyle = 'rgba(196,166,255,.5)'; ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = '#b9a6ff';
  ctx.font = 'bold 30px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText('在线互动，', 88, 452);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 54px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText('收入最高增长200%', 88, 530);
  // 邀请码卡
  ctx.fillStyle = 'rgba(9,13,36,.72)';
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(56, 616, W - 112, 158, 26); else ctx.rect(56, 616, W - 112, 158);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,.2)'; ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = '#93a9d6';
  ctx.font = '26px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText('我的专属邀请码', 88, 656);
  ctx.fillStyle = '#f6f1ff';
  ctx.font = 'bold 62px "Consolas", "Microsoft YaHei", monospace';
  ctx.fillText(code || '------', 88, 720);
  // 步骤
  ctx.fillStyle = 'rgba(230,238,255,.9)';
  ctx.font = '26px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText('① 好友下载音术   ② 注册填邀请码', 58, 824);
  ctx.fillText('③ 开始音术之旅', 58, 866);
  // 底部
  ctx.fillStyle = 'rgba(255,255,255,.45)';
  ctx.font = '24px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText('音术 Super DJ Mix  ·  快和我一起共用音术吧', 58, 916);
  try { img.src = canvas.toDataURL('image/png'); } catch {}
}
function downloadInvitePoster() {
  const img = $('invitePosterImg');
  const src = img && img.getAttribute('src');
  if (!src) { toast('海报正在生成，请稍后再试'); return; }
  const code = String(($('invitePromoCode') && $('invitePromoCode').textContent) || '').trim();
  const a = document.createElement('a');
  a.href = src;
  a.download = '音术邀请海报' + (code && code !== '------' ? '-' + code : '') + '.png';
  document.body.appendChild(a);
  a.click();
  a.remove();
  toast('海报已开始下载');
}
async function openInvitePromo() {
  const modal = $('invitePromoModal');
  if (!modal) return;
  modal.hidden = false;
  const codeEl = $('invitePromoCode');
  const statusEl = $('invitePromoStatus');
  const img = $('invitePosterImg');
  let code = '', rateText = '';
  if (statusEl) statusEl.textContent = '正在生成你的专属海报…';
  if (img) img.removeAttribute('src');
  try {
    const r = await api('/api/invite');
    const inv = (r && r.invite) || {};
    code = String(inv.invite_code || '');
    rateText = String(inv.reward_rate_text || ((Number(inv.reward_rate) || 0) + '%'));
    if (codeEl) codeEl.textContent = code || '------';
    drawInvitePoster(code, rateText);
    if (statusEl) statusEl.textContent = code ? ('在线互动，收入最高增长200% · 已生成专属海报，可直接发给好友') : '未获取到邀请码，请先登录云端账号';
  } catch (e) {
    if (codeEl) codeEl.textContent = '------';
    drawInvitePoster('', '');
    if (statusEl) statusEl.textContent = '登录云端账号后自动生成你的专属海报与邀请码';
  }
}
{
  const promo = $('btnInvitePromo');
  if (promo) promo.addEventListener('click', openInvitePromo);
  if ($('invitePromoClose')) $('invitePromoClose').addEventListener('click', () => { const m = $('invitePromoModal'); if (m) m.hidden = true; });
  if ($('invitePromoModal')) $('invitePromoModal').addEventListener('click', e => { if (e.target === $('invitePromoModal')) $('invitePromoModal').hidden = true; });
  if ($('invitePromoCopy')) $('invitePromoCopy').addEventListener('click', () => copyInviteCode(($('invitePromoCode') && $('invitePromoCode').textContent) || ''));
  if ($('invitePromoRefresh')) $('invitePromoRefresh').addEventListener('click', openInvitePromo);
  if ($('invitePosterDownload')) $('invitePosterDownload').addEventListener('click', downloadInvitePoster);
  if ($('invitePromoGo')) $('invitePromoGo').addEventListener('click', () => { const m = $('invitePromoModal'); if (m) m.hidden = true; openInvitePage(); });
  if ($('materialTrialClose')) $('materialTrialClose').addEventListener('click', closeMaterialTrial);
  if ($('materialTrialClose2')) $('materialTrialClose2').addEventListener('click', closeMaterialTrial);
  if ($('materialTrialModal')) $('materialTrialModal').addEventListener('click', e => { if (e.target === $('materialTrialModal')) closeMaterialTrial(); });
  if ($('materialTrialBuy')) $('materialTrialBuy').addEventListener('click', buyMaterialFromTrial);
}

function initSchemeFeature() {
  if ($('btnSaveScheme')) $('btnSaveScheme').addEventListener('click', openSchemeSaveModal);
  if ($('btnApplyScheme')) $('btnApplyScheme').addEventListener('click', openSchemeApplyPicker);
  if ($('schemeSaveClose')) $('schemeSaveClose').addEventListener('click', closeSchemeSaveModal);
  if ($('schemeSaveCancel')) $('schemeSaveCancel').addEventListener('click', closeSchemeSaveModal);
  if ($('schemeSaveConfirm')) $('schemeSaveConfirm').addEventListener('click', saveCurrentScheme);
  if ($('schemeSaveModal')) $('schemeSaveModal').addEventListener('click', e => { if (e.target === $('schemeSaveModal')) closeSchemeSaveModal(); });
  if ($('schemeNameInput')) $('schemeNameInput').addEventListener('keydown', e => { if (e.key === 'Enter') saveCurrentScheme(); });
  if ($('schemePromptClose')) $('schemePromptClose').addEventListener('click', closeSchemePrompt);
  if ($('schemePromptSkip')) $('schemePromptSkip').addEventListener('click', closeSchemePrompt);
  if ($('schemePromptApply')) $('schemePromptApply').addEventListener('click', applySchemeFromPrompt);
  if ($('schemePromptModal')) $('schemePromptModal').addEventListener('click', e => { if (e.target === $('schemePromptModal')) closeSchemePrompt(); });
  if ($('topSchemeSelect')) $('topSchemeSelect').addEventListener('change', applyTopSchemeFromSelect);
  loadTopSchemeSelect();
  if ($('djNotifyBar')) $('djNotifyBar').addEventListener('click', () => { clearTimeout(__djNotifyTimer); __djNotifyCurrent = null; nextDjNotify(); });
  setTimeout(() => { promptSchemeOnStartup().catch(() => {}); }, 700);
}

