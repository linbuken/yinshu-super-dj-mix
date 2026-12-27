'use strict';

const $ = id => document.getElementById(id);

const el = {
  accName: $('accName'),
  accPlan: $('accPlan'),
  accCredits: $('accCredits'),
  accAvatar: $('accAvatar'),
  accNameLg: $('accNameLg'),
  accIdLg: $('accIdLg'),
  accPlanLg: $('accPlanLg'),
  accCreditsLg: $('accCreditsLg'),
  accAvatarLg: $('accAvatarLg'),
  accountModal: $('accountModal'),
  accLedger: $('accLedger'),
  accPackages: $('accPackages'),
  accStats: $('accStats'),
  envInfo: $('envInfo'),
  costHint: $('costHint'),
  drop: $('drop'),
  file: $('file'),
  reuse: $('reuse'),
  btnRun: $('btnRun'),
  progress: $('progress'),
  bar: $('bar'),
  progressText: $('progressText'),
  resultHead: $('resultHead'),
  resSummary: $('resSummary'),
  resMeta: $('resMeta'),
  btnExport: $('btnExport'),
  btnCopy: $('btnCopy'),
  lines: $('lines'),
  tip: $('tip'),
  // 播放器
  player: $('player'),
  audio: $('audio'),
  btnPlay: $('btnPlay'),
  clock: $('clock'),
  speed: $('speed'),
  follow: $('follow'),
  scrub: $('scrub'),
  scrubFill: $('scrubFill'),
  scrubMarks: $('scrubMarks'),
  scrubHead: $('scrubHead'),
  stage: $('stage'),
  stagePrev: $('stagePrev'),
  stageNow: $('stageNow'),
  stageNext: $('stageNext')
};

let pickedFile = null;
let inputMode = 'local';   // local | url
let lastResult = null;
let accountState = null;
let accountPackages = {};
let timeline = null;       // { durationMs, segments, tokens, startsMs }
let lineEls = [];          // 每行的 DOM
let tokenEls = {};         // tokenId → DOM
let activeSeg = -1;
let seeking = false;

/* 编辑器状态 */
let currentAudioId = null; // 保存编辑时提交到的 audioId
let segModel = [];         // 编辑用模型：[{ startMs, endMs, text, words }]
let undoStack = [];        // 撤销栈（segModel 快照）
let redoStack = [];        // 重做栈
let offsetMs = 0;          // 累计偏移（显示用，可归零）
let editingIdx = -1;       // 正在编辑的行下标
let draggingHandle = null; // { edge: 'start'|'end', idx }

/* ---------- 小工具 ---------- */

function toast(msg, kind = '') {
  const text = String(msg == null ? '' : msg);
  let k = String(kind || '').toLowerCase();
  if (k === 'success') k = 'ok'; else if (k === 'error') k = 'err'; else if (k === 'warning') k = 'warn';
  if (['ok', 'err', 'warn', 'info'].indexOf(k) < 0) {
    if (/失败|错误|异常|无法|不能|不允许|不足|无效|不存在|未找到|未登录|拒绝|超时|请先|请选择|请输入|不支持/.test(text)) k = 'err';
    else if (/注意|警告|尚未|暂未|请稍候|可能|断开/.test(text)) k = 'warn';
    else if (/已保存|成功|完成|已刷新|已开启|已关闭|已恢复|已复制|已提交|已写入|已切换|已删除|已添加|已生成/.test(text)) k = 'ok';
    else k = 'info';
  }
  const t = document.createElement('div');
  t.className = 'toast toast-' + k;
  t.textContent = text;
  t.title = '点击关闭';
  t.onclick = () => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); };
  document.body.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 300);
  }, k === 'err' ? 6000 : k === 'warn' ? 4600 : 3200);
}

const fmtTime = s => {
  const n = Number(s) || 0;
  const m = Math.floor(n / 60);
  const sec = (n % 60).toFixed(2).padStart(5, '0');
  return `${String(m).padStart(2, '0')}:${sec}`;
};

async function api(path, opts) {
  const res = await fetch(path, opts);
  if (res.status === 401 || res.status === 403) {
    let j = null;
    try { j = await res.json(); } catch {}
    if (j && j.code === 'token') {
      // 服务重启后 Token 会换新，旧页面自动刷新一次拿新 Cookie
      const last = Number(sessionStorage.getItem('lyriclab.tokenReload') || 0);
      if (Date.now() - last > 8000) {
        sessionStorage.setItem('lyriclab.tokenReload', String(Date.now()));
        location.reload();
      }
      throw new Error('本地会话已刷新，请稍等…');
    }
    throw new Error((j && j.error) || '请求被拒绝');
  }
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) {
    throw new Error('返回内容异常（HTTP ' + res.status + '），请稍后重试');
  }
  return res.json();
}

/* ---------- 状态 / 账号 ---------- */

function setAccountView(a) {
  if (!a) return;
  accountState = { ...(accountState || {}), ...a };
  const s = accountState;
  const name = s.nickname || '未登录';
  const plan = (s.plan && s.plan.name) || '未登录';
  const credits = Number(s.credits) || 0;
  const avatar = s.avatar || '游';

  el.accName.textContent = name;
  el.accPlan.textContent = plan;
  el.accCredits.textContent = credits.toLocaleString();
  const top = $('accCreditsTop');
  if (top) top.textContent = credits.toLocaleString();
  el.accAvatar.textContent = avatar;
  el.accNameLg.textContent = name;
  el.accIdLg.textContent = 'ID ' + (s.id || '--');
  el.accPlanLg.textContent = `${plan} · 至 ${(s.plan && s.plan.expiresAt) || '--'}`;
  el.accCreditsLg.textContent = credits.toLocaleString();
  el.accAvatarLg.textContent = avatar;

  const xl = $('accAvatarXl'), nm = $('accNameXl'), id = $('accIdXl'), ph = $('accPhoneXl'), cr = $('accCreditsXl');
  if (xl) xl.textContent = avatar;
  if (nm) nm.textContent = name;
  if (id) id.textContent = 'ID ' + (s.id || '--') + (s.cloud ? ' · 已登录' : ' · 未登录');
  if (ph) ph.textContent = (s.phone || '') + ' · ' + `${plan}`;
  if (cr) cr.textContent = credits.toLocaleString();
}

async function loadStatus() {
  try {
    const st = await api('/api/status');
    setAccountView(st.account);
    if (el.envInfo) el.envInfo.textContent =
      'ffmpeg : ' + (st.ffmpeg.ffmpeg || '未找到') + '\n' +
      'ffprobe: ' + (st.ffmpeg.ffprobe || '未找到');
    const enc = st.encoders || {};
    const hint = document.getElementById('exEncoderHint');
    if (hint) {
      const hw = (enc.available || []).filter(x => x !== 'libx264');
      hint.textContent = enc.detecting
        ? '正在检测硬件编码器…（15 秒内自动刷新）'
        : (hw.length
          ? '可用硬件：' + hw.join(' / ')
          : '未检测到可用硬件，将回退 CPU（libx264）');
    }
    updateRunBtn();
  } catch (e) {
    el.envInfo.textContent = '无法连接本地服务：' + e.message;
  }
}

function updateRunBtn() {
  if (inputMode === 'url') {
    const u = document.getElementById('audioUrl').value.trim();
    el.btnRun.disabled = !/^https?:\/\//i.test(u);
  } else {
    el.btnRun.disabled = !pickedFile;
  }
  updateCostHint();
}

function updateCostHint() {
  if (!el.costHint) return;
  if (inputMode === 'url') {
    el.costHint.textContent = '本地识别 · 按 3 分钟估算，预计 3 积分';
    return;
  }
  const cost = pickedFile && pickedFile._durationSec
    ? Math.max(1, Math.ceil(pickedFile._durationSec / 60))
    : null;
  el.costHint.textContent = cost
    ? `本地识别 · 时长 ${Math.round(pickedFile._durationSec)} 秒，预计 ${cost} 积分`
    : '本地识别 · 按 1 积分 / 分钟计费';
}

function renderPackages() {
  if (!el.accPackages) return;
  const list = Object.values(accountPackages || {});
  const isCloud = !!(studioCloudState && studioCloudState.mode === 'cloud');
  el.accPackages.innerHTML = list.map(p => {
    const bonus = Number(p.bonus != null ? p.bonus : (p.bonus_credits || 0)) || 0;
    const hot = Number(p.is_recommend) === 1 || p.is_recommend === true;
    return `<button type="button" class="package" data-package="${p.id}">
      <b>+${p.credits}</b><small>${p.label || p.id}${hot ? ' · 推荐' : ''}${bonus > 0 ? ' · 赠' + bonus : ''} · ${isCloud ? '¥' + p.price + ' 云端下单' : '¥' + p.price}</small>
    </button>`;
  }).join('');
}

function renderLedger(a) {
  if (!el.accLedger) return;
  const rows = (a && a.ledger) || [];
  el.accStats.innerHTML = `
    <div><b>${(a.credits || 0).toLocaleString()}</b><small>当前积分</small></div>
    <div><b>${a.recognizeCount || 0}</b><small>识别次数</small></div>
    <div><b>${(a.totalSpent || 0).toLocaleString()}</b><small>累计消耗</small></div>`;
  if (!rows.length) {
    el.accLedger.innerHTML = '<div class="projEmpty">还没有流水。</div>';
    return;
  }
  el.accLedger.innerHTML = rows.map(x => {
    const t = new Date(x.at || 0);
    const when = `${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')} ` +
                 `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
    const amt = Number(x.amount) || 0;
    const cls = amt > 0 ? 'plus' : amt < 0 ? 'minus' : 'zero';
    const sign = amt > 0 ? '+' : '';
    return `<div class="ledgerRow">
      <span class="muted">${when}</span>
      <span>${escapeHtml(x.note || x.type)}</span>
      <span class="amt ${cls}">${sign}${amt}</span>
      <span class="muted">余 ${x.balance}</span>
    </div>`;
  }).join('');
}

async function loadAccountDetail() {
  try {
    const r = await api('/api/account');
    if (!r.ok) throw new Error(r.error || '读取账号失败');
    accountPackages = r.packages || {};
    setAccountView(r.account);
    renderPackages();
    renderLedger(r.account);
  } catch (e) {
    toast(e.message, 'err');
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

async function loadDevices() {
  const box = $('deviceList');
  if (!box) return;
  try {
    const r = await api('/api/devices?deviceId=' + encodeURIComponent(getDeviceId()));
    const list = r.devices || [];
    $('deviceMeta').textContent = `${list.length}/${r.max || 3}`;
    box.innerHTML = list.length ? list.map(d => `<div class="deviceRow">
      <b>${d.name || '本机设备'}${d.current ? ' · 当前' : ''}</b>
      <span>${new Date(d.lastSeen || d.boundAt).toLocaleString()}</span>
      <button type="button" data-unbind="${d.id}">解绑</button>
    </div>`).join('') : '<div class="muted">还没有绑定设备</div>';
  } catch (e) {
    box.innerHTML = '<div class="muted">设备读取失败：' + e.message + '</div>';
  }
}

async function bindDevice() {
  try {
    const r = await api('/api/devices/bind', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: getDeviceId(), name: getDeviceName() })
    });
    if (!r.ok) throw new Error(r.error || '绑定失败');
    toast('当前设备已绑定', 'ok');
    await loadDevices();
  } catch (e) { toast(e.message, 'err'); }
}

$('btnBindDevice').addEventListener('click', bindDevice);
$('btnUnbindOthers').addEventListener('click', async () => {
  try {
    const r = await api('/api/devices/unbind-others', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: getDeviceId() })
    });
    if (!r.ok) throw new Error(r.error || '解绑失败');
    toast('已解绑其他设备', 'ok');
    await loadDevices();
  } catch (e) { toast(e.message, 'err'); }
});
$('deviceList').addEventListener('click', async e => {
  const b = e.target.closest('[data-unbind]');
  if (!b) return;
  if (!confirm('解绑这台设备？')) return;
  try {
    const r = await api('/api/devices/unbind', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetId: b.dataset.unbind })
    });
    if (!r.ok) throw new Error(r.error || '解绑失败');
    await loadDevices();
    toast('设备已解绑', 'ok');
  } catch (err) { toast(err.message, 'err'); }
});

async function openAccount() {
  el.accountModal.hidden = false;
  const cloudBox = $('studioCloudBox');
  if (cloudBox && !cloudBox.innerHTML.trim()) cloudBox.innerHTML = '<div class="cloudHint">正在读取云端账号状态…</div>';
  el.accLedger.innerHTML = '<div class="muted">加载中…</div>';
  await refreshStudioCloud(true);
  await Promise.all([loadAccountDetail(), loadDevices()]);
}

let studioCloudState = null;
function renderStudioCloud(st) {
  studioCloudState = st || null;
  const box = $('studioCloudBox');
  if (!box) return;
  if (!st || st.mode !== 'cloud') {
    box.innerHTML = '<div class="cloudHint">当前为本地工作室模式。</div>';
    return;
  }
  if (st.loggedIn) {
    const acc = st.account || {};
    const inviteCode = acc.inviteCode || '';
    const inviteLine = inviteCode
      ? `<div class="cloudInviteCodeLine"><span>我的邀请码：<b>${escapeHtml(inviteCode)}</b></span><span class="cloudInviteActions"><button type="button" id="studioCloudCopyInvite" data-code="${escapeHtml(inviteCode)}">复制</button><button type="button" id="studioCloudInviteBtn" class="cloudInviteBtn">邀请奖励</button></span></div>`
      : '';
    box.innerHTML = `<div class="cloudAccountLine"><div><b>${escapeHtml(acc.nickname || '音术 Super DJ Mix 会员')}</b><span>会员 ID ${escapeHtml(String(st.mid || ''))}</span>${inviteLine}</div><button type="button" id="studioCloudLogout">退出登录</button></div>`;
  } else {
    box.innerHTML = window.YinshuAuth ? window.YinshuAuth.authHtml(st, 'studioCloud') : `<div class="cloudLoginForm">
      <div class="cloudLoginTip">登录或注册账号后，可同步积分、订单与设备授权。</div>
      <input id="studioCloudUser" type="text" autocomplete="username" placeholder="账号">
      <input id="studioCloudPass" type="password" autocomplete="current-password" placeholder="密码">
      <button type="button" id="studioCloudBtn">登录云端账号</button>
      <div class="cloudLoginMsg" id="studioCloudMsg"></div>
    </div>`;
  }
}
async function refreshStudioCloud(refresh) {
  try {
    const r = await api('/api/cloud/status' + (refresh ? '?refresh=1' : ''));
    if (r && r.ok) {
      renderStudioCloud(r.cloud);
      if (r.cloud && r.cloud.account) setAccountView(r.cloud.account);
    }
  } catch (e) {
    const box = $('studioCloudBox');
    if (box) box.innerHTML = `<div class="cloudHint">云端状态读取失败：${escapeHtml(e.message || '网络异常')}</div>`;
  }
}
async function studioCloudLogin() {
  const u = $('studioCloudUser'), p = $('studioCloudPass'), msg = $('studioCloudMsg'), btn = $('studioCloudBtn');
  if (!u || !p) return;
  if (!u.value.trim() || !p.value) { if (msg) msg.textContent = '请输入账号和密码'; return; }
  if (btn) btn.disabled = true;
  if (msg) msg.textContent = '正在登录云端账号…';
  try {
    const r = await api('/api/cloud/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: u.value.trim(), password: p.value })
    });
    if (!r.ok) throw new Error(r.error || '登录失败');
    renderStudioCloud(r.cloud);
    if (r.cloud && r.cloud.account) setAccountView(r.cloud.account);
    await Promise.all([loadAccountDetail(), loadDevices(), loadStatus()]);
    toast('已登录云端账号', 'ok');
  } catch (e) {
    if (msg) msg.textContent = e.message || '登录失败';
    toast(e.message || '登录失败', 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
}
async function studioCloudLogout() {
  try {
    await api('/api/cloud/logout', { method: 'POST' });
    location.replace('/login.html');
  } catch (e) { toast('退出失败：' + (e.message || '网络异常'), 'err'); }
}
async function studioCloudRegister() {
  if (!window.YinshuAuth) return toast('注册组件未加载，请刷新页面重试', 'err');
  const res = await window.YinshuAuth.register('studioCloud');
  if (!res.ok) {
    if (!res.needInvite && res.error) toast(res.error, 'err');
    return;
  }
  renderStudioCloud(res.data.cloud);
  if (res.data.cloud && res.data.cloud.account) setAccountView(res.data.cloud.account);
  await Promise.all([loadAccountDetail(), loadDevices(), loadStatus()]);
  toast('注册成功，已自动登录云端账号', 'ok');
}
function openStudioInvitePage() {
  el.accountModal.hidden = true;
  location.href = '/invite.html';
}
$('studioCloudBox').addEventListener('click', e => {
  if (e.target.closest('#studioCloudBtn')) studioCloudLogin();
  else if (e.target.closest('#studioCloudLogout')) studioCloudLogout();
  else if (e.target.closest('#studioCloudShowReg')) { if (window.YinshuAuth) window.YinshuAuth.toggleAuth('studioCloud', true); }
  else if (e.target.closest('#studioCloudShowLogin')) { if (window.YinshuAuth) window.YinshuAuth.toggleAuth('studioCloud', false); }
  else if (e.target.closest('#studioCloudNeedInvite')) { if (window.YinshuAuth) window.YinshuAuth.showNeedInvite(); }
  else if (e.target.closest('#studioCloudRegBtn')) studioCloudRegister();
  else if (e.target.closest('#studioCloudCopyInvite')) {
    const code = e.target.closest('#studioCloudCopyInvite').dataset.code || '';
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(code).then(() => toast('邀请码已复制：' + code, 'ok')).catch(() => toast('邀请码：' + code, 'ok'));
    else toast('邀请码：' + code, 'ok');
  }
  else if (e.target.closest('#studioCloudInviteBtn')) openStudioInvitePage();
});
$('studioCloudBox').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  if (e.target.id === 'studioCloudUser' || e.target.id === 'studioCloudPass') studioCloudLogin();
  else if (e.target && /^studioCloud(Reg|Show)/.test(e.target.id || '')) studioCloudRegister();
});

async function doRecharge(packageId) {
  try {
    const r = await api('/api/account/recharge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ packageId })
    });
    if (!r.ok) throw new Error(r.error || '充值失败');
    if (r.pendingPayment || r.needPay) {
      const ord = r.order || {};
      toast('充值订单已创建：' + (ord.order_num || '') + '，请在云端完成支付', 'ok');
      await refreshStudioCloud(true);
      await loadAccountDetail();
      return;
    }
    setAccountView(r.account);
    toast('充值成功，积分已更新', 'ok');
    await loadAccountDetail();
  } catch (e) {
    toast(e.message, 'err');
  }
}

$('btnAccount').addEventListener('click', openAccount);
$('btnReview').addEventListener('click', () => {
  const target = $('editBar').hidden ? $('resultHead') : $('editBar');
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
});
$('btnStageTop').addEventListener('click', () => $('btnStage').click());
$('btnExportTop').addEventListener('click', () => {
  const shell = document.querySelector('.fsShell');
  if (shell) shell.classList.add('inspector-open');
  const tg = document.getElementById('btnPropsToggle');
  if (tg) tg.setAttribute('aria-pressed', 'true');
  if ($('exportBox').hidden) return toast('先导入歌曲并识别，再导出', 'err');
  setTimeout(() => $('exportBox').scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
});
$('btnRecharge').addEventListener('click', openAccount);
$('btnRecharge2').addEventListener('click', openAccount);
$('btnAccClose').addEventListener('click', () => { el.accountModal.hidden = true; });
el.accountModal.addEventListener('click', e => {
  if (e.target === el.accountModal) el.accountModal.hidden = true;
});
el.accPackages.addEventListener('click', e => {
  const b = e.target.closest('[data-package]');
  if (b) doRecharge(b.dataset.package);
});

/* ---------- 选文件 ---------- */

el.drop.addEventListener('click', () => el.file.click());

el.drop.addEventListener('dragover', e => {
  e.preventDefault();
  el.drop.classList.add('over');
});
el.drop.addEventListener('dragleave', () => el.drop.classList.remove('over'));
el.drop.addEventListener('drop', e => {
  e.preventDefault();
  el.drop.classList.remove('over');
  const f = e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) setFile(f);
});

el.file.addEventListener('change', () => {
  if (el.file.files[0]) setFile(el.file.files[0]);
});

function setFile(f) {
  pickedFile = f;
  pickedFile._durationSec = 0;
  const mb = (f.size / 1024 / 1024).toFixed(1);
  el.drop.classList.add('hasFile');
  el.drop.querySelector('.dropInner').innerHTML =
    `<b>${escapeHtml(f.name)}</b><small>${mb} MB · 点击可重新选择</small>`;

  // 本地估算积分：读取音频时长
  try {
    const probe = document.createElement('audio');
    const u = URL.createObjectURL(f);
    probe.preload = 'metadata';
    probe.onloadedmetadata = () => {
      if (Number.isFinite(probe.duration)) pickedFile._durationSec = probe.duration;
      URL.revokeObjectURL(u);
      updateCostHint();
    };
    probe.onerror = () => URL.revokeObjectURL(u);
    probe.src = u;
  } catch {}

  updateRunBtn();
  el.resultHead.hidden = true;
  el.lines.innerHTML = '';
}

const escapeHtml = s => String(s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- 执行识别 ---------- */

el.btnRun.addEventListener('click', async () => {
  const isUrl = inputMode === 'url';
  const url = document.getElementById('audioUrl').value.trim();
  if (isUrl && !url) return toast('请填写在线音频链接', 'err');
  if (!isUrl && !pickedFile) return;

  el.btnRun.disabled = true;
  el.progress.hidden = false;
  el.resultHead.hidden = true;
  el.lines.innerHTML = '';
  setProgress(isUrl ? 30 : 15, isUrl ? '生成本地时间轴…' : '读取本地音频…');

  let pct = isUrl ? 30 : 15;
  const timer = setInterval(() => {
    pct = Math.min(pct + Math.random() * 6, 88);
    setProgress(pct, pct < 70 ? '本地识别中…' : '正在解析结果…');
  }, 500);

  try {
    const t0 = performance.now();
    let r;
    let uploadId = '';
    if (!isUrl) {
      const up = new FormData(); up.append('file', pickedFile, pickedFile.name);
      const uploaded = await api('/api/recognition/uploads', { method: 'POST', body: up });
      if (!uploaded.ok) throw new Error(uploaded.error || '上传音频失败');
      uploadId = uploaded.audioId;
    }
    const queued = await api('/api/recognition/tasks', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(isUrl ? { url } : { audioPath: uploadId, name: pickedFile.name, language: 'zh' }) });
    if (!queued.ok) throw new Error(queued.error || '无法开始识别');
    const taskId = queued.task.id;
    let task = queued.task;
    try {
      while (['queued', 'running'].includes(task.status)) {
        await new Promise(resolve => setTimeout(resolve, 800));
        const got = await api('/api/recognition/tasks/' + encodeURIComponent(taskId));
        if (!got.ok) throw new Error(got.error || '无法查询识别状态');
        task = got.task;
        setProgress(Math.min(88, Math.max(pct + 1, 25)), task.status === 'queued' ? '服务端排队中…' : '识别中，可保持页面打开…');
      }
      if (['ready', 'needs_review'].includes(task.status) && task.result) r = { ...task.result, ok: true, cached: !!task.result.cached };
      else r = { ok: false, error: task.error || task.message || '识别未完成', code: task.errorCode || task.error || '' };
    } catch (e) {
      // 任务可能已完成，不能因此拿同一音频重新提交一次；提示用户刷新任务，不计作普通失败。
      throw new Error('暂时查不到识别进度。不要重新上传，稍后重试查询即可；原有歌词未改变。');
    }
    clearInterval(timer);

    if (!r.ok) {
      setProgress(100, '失败');
      if (r.code === 'insufficient-credits') {
        toast(r.error || '积分不足，请充值', 'err');
        openAccount();
      } else {
        toast(r.error || '识别失败', 'err');
      }
      el.progress.hidden = true;
      return;
    }

    if (r.credits) setAccountView({ ...(accountState || {}), credits: r.credits.balance });
    if (r.cached) toast('缓存命中，本次不重复扣费', 'ok');
    else if (r.credits) toast(`识别完成，扣除 ${r.credits.cost} 积分`, 'ok');

    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    setProgress(100, `完成（${secs}s）`);
    render(r);
    setTimeout(() => { el.progress.hidden = true; }, 900);
  } catch (e) {
    clearInterval(timer);
    setProgress(100, '失败');
    toast(e.message, 'err');
    el.progress.hidden = true;
  } finally {
    el.btnRun.disabled = false;
  }
});

/* ---------- 模式切换 ---------- */

document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    inputMode = tab.dataset.mode;
    const isUrl = inputMode === 'url';
    document.getElementById('drop').hidden = isUrl;
    document.getElementById('urlBox').hidden = !isUrl;
    document.getElementById('optReuse').hidden = isUrl;
    updateRunBtn();
  });
});

document.getElementById('audioUrl').addEventListener('input', updateRunBtn);

function setProgress(pct, text) {
  el.bar.style.width = Math.min(pct, 100) + '%';
  el.progressText.textContent = text;
}

/* ---------- 渲染结果 ---------- */

function render(r) {
  lastResult = r;
  timeline = r.timeline || null;
  currentAudioId = r.audioId || null;
  currentProjectId = r.audioId || null;
  undoStack = []; redoStack = []; offsetMs = 0; editingIdx = -1;
  const n = timeline ? timeline.lineCount : 0;
  const durMs = timeline ? timeline.durationMs : 0;

  el.resSummary.textContent = `${n} 行歌词 · ${fmtMsAsClock(durMs)}`;
  el.resMeta.textContent =
    (r.cached ? '命中缓存（未重复扣费）' : '识别完成') +
    (timeline ? ` · ${timeline.tokenCount} 个字词` : '');
  el.resultHead.hidden = false;

  const editBar = document.getElementById('editBar');
  if (!timeline || !timeline.segments.length) {
    el.lines.innerHTML = '<div style="padding:18px;color:#8b93a1">没有识别到歌词内容</div>';
    el.player.hidden = true;
    editBar.hidden = true;
    const eb = document.getElementById('exportBox');
    if (eb) eb.hidden = true;
    return;
  }

  // 播放器：挂音频
  if (r.audioUrl) {
    el.audio.src = r.audioUrl;
    el.player.hidden = false;
    el.stage.hidden = false;
    buildScrubMarks();
  } else {
    el.player.hidden = true;
  }

  syncModelFromTimeline();
  editBar.hidden = false;
  const exportBox = document.getElementById('exportBox');
  if (exportBox) {
    exportBox.hidden = !currentAudioId || !(timeline && timeline.segments.length);
    const ph = $('propsHint');
    if (ph) ph.hidden = true;
    const ps = $('propsStatic');
    if (ps) ps.hidden = false;
    try { if (window.yinshuApplyStudioStyle) window.yinshuApplyStudioStyle(true); } catch (_) {}
    renderStyleSummary();
  }
  const saveEl = document.getElementById('saveState');
  if (saveEl) { saveEl.textContent = ''; saveEl.className = 'saveState'; }
  document.getElementById('searchInput').value = '';
  document.getElementById('searchCount').textContent = '';
  updateHistoryUI();
  renderLines();
  activeSeg = -1;
  tick();
  stageTimeline();
  stageState(true);
  updateTextBtns();
  const pn = document.getElementById('projName');
  if (pn && !pn.value) pn.value = (r.source && r.source.name ? r.source.name.replace(/\.[^.]+$/, '') : '');
  toast(`识别完成：${n} 行，${timeline.tokenCount} 个字词`, 'ok');
  saveProject({ silent: true });
}

/** 从时间轴同步出可编辑模型 */
function syncModelFromTimeline() {
  segModel = timeline.segments.map(s => ({
    startMs: s.startMs,
    endMs: s.endMs,
    text: s.text,
    words: s.tokenIds.map(id => {
      const t = timeline.tokens[id];
      return { text: t.text, startMs: t.startMs, endMs: t.endMs };
    })
  }));
}

/** 渲染歌词列表（每行 + 逐字 + 行内工具） */
function renderLines() {
  if (!timeline) return;
  const keepScroll = el.lines.scrollTop;
  lineEls = [];
  tokenEls = {};
  stageTokenEls = {};
  el.lines.innerHTML = timeline.segments.map((seg, i) => `
    <div class="line" data-seg="${i}">
      <div class="t">${fmtMs(seg.startMs)}</div>
      <div class="x">${
        seg.tokenIds.length
          ? `<div class="words">${seg.tokenIds.map(id => {
              const tk = timeline.tokens[id];
              return `<span class="w" data-token="${id}">${escapeHtml(tk.text)}</span>`;
            }).join('')}</div>`
          : escapeHtml(seg.text)
      }</div>
      <div class="tools">
        <button type="button" data-act="edit" title="编辑文字">✎</button>
        <button type="button" data-act="split" title="拆分（播放头在句内按播放头，否则按中点）">拆</button>
        <button type="button" data-act="merge" title="与下一句合并">合</button>
        <button type="button" data-act="del" title="删除此句">删</button>
      </div>
    </div>
  `).join('');

  lineEls = [...el.lines.querySelectorAll('.line')];
  el.lines.querySelectorAll('[data-token]').forEach(node => {
    tokenEls[Number(node.dataset.token)] = node;
  });
  el.lines.scrollTop = keepScroll;
  applySearchFilter();
  activeSeg = -1; // 让 tick 重新标记当前句
}

/* ---------- 行点击 / 编辑入口（事件委托，绑定一次） ---------- */

el.lines.addEventListener('click', e => {
  if (!timeline) return;
  const row = e.target.closest('.line');
  if (!row) return;
  const idx = Number(row.dataset.seg);
  const btn = e.target.closest('button[data-act]');
  if (btn) { e.stopPropagation(); handleLineAction(btn.dataset.act, idx); return; }
  if (row.classList.contains('editing')) return;   // 编辑中不跳转
  seekToSeg(idx);
});

el.lines.addEventListener('dblclick', e => {
  if (!timeline) return;
  const x = e.target.closest('.x');
  const row = e.target.closest('.line');
  if (!x || !row || row.classList.contains('editing')) return;
  startEdit(Number(row.dataset.seg));
});

function seekToSeg(idx) {
  if (!timeline || !timeline.segments[idx]) return;
  const t = timeline.segments[idx].startMs;
  if (el.audio && el.audio.src) {
    el.audio.currentTime = t / 1000 + 0.01;
    if (el.audio.paused) el.audio.play().catch(() => {});
  }
}

function handleLineAction(act, idx) {
  if (act === 'edit') return startEdit(idx);
  if (act === 'save') return saveEdit();
  if (act === 'cancel') return cancelEdit();
  if (act === 'split') return splitSeg(idx);
  if (act === 'merge') return mergeSeg(idx);
  if (act === 'del') return deleteSeg(idx);
}

/* ---------- 编辑器：基础 ---------- */

const cloneModel = m => JSON.parse(JSON.stringify(m));

function pushUndo() {
  undoStack.push(cloneModel(segModel));
  if (undoStack.length > 60) undoStack.shift();
  redoStack = [];
  updateHistoryUI();
}

function updateHistoryUI() {
  const u = document.getElementById('btnUndo');
  const r = document.getElementById('btnRedo');
  if (u) u.disabled = undoStack.length === 0;
  if (r) r.disabled = redoStack.length === 0;
  const ov = document.getElementById('offsetVal');
  if (ov) ov.textContent = (offsetMs > 0 ? '+' : '') + (offsetMs / 1000).toFixed(1) + 's';
}

/** 提交编辑后的时间轴到本地服务，并用返回的规范结果刷新
 *  串行队列 + 版本号：连续快速撤销/重做时，旧请求的响应不会覆盖新模型 */
let modelRev = 0;
let applyChain = Promise.resolve();

function applyModel() {
  const myRev = ++modelRev;
  const snapshot = cloneModel(segModel);
  applyChain = applyChain.then(() => doApply(myRev, snapshot)).catch(() => {});
  return applyChain;
}

async function doApply(myRev, snapshot) {
  if (!currentAudioId) { toast('没有可保存的时间轴', 'err'); return; }
  const saveEl = document.getElementById('saveState');
  if (saveEl && myRev === modelRev) { saveEl.textContent = '保存中…'; saveEl.className = 'saveState saving'; }
  try {
    const r = await api('/api/subtitles/' + currentAudioId, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ durationMs: timeline.durationMs, segments: snapshot })
    });
    if (!r.ok) throw new Error(r.error || '保存失败');
    timeline = r.timeline;
    stageTimeline();
    scheduleAutoSave();
    // 只有最新一次请求的响应才回写模型；旧响应只更新 timeline
    if (myRev === modelRev) syncModelFromTimeline();
    buildScrubMarks();
    renderLines();
    updateHistoryUI();
    el.resSummary.textContent = `${timeline.lineCount} 行歌词 · ${fmtMsAsClock(timeline.durationMs)}`;
    el.resMeta.textContent = (el.resMeta.textContent || '').replace(/\d+ 个字词/, timeline.tokenCount + ' 个字词');
    if (lastResult) {
      lastResult.timeline = timeline;
      lastResult.lines = timeline.segments.map(s => ({
        start: s.startMs / 1000, end: s.endMs / 1000, text: s.text
      }));
    }
    if (saveEl && myRev === modelRev) { saveEl.textContent = '已保存'; saveEl.className = 'saveState saved'; }
    activeSeg = -1;
    tick();
    applySearchFilter();
  } catch (e) {
    if (saveEl && myRev === modelRev) { saveEl.textContent = '保存失败'; saveEl.className = 'saveState err'; }
    toast(e.message, 'err');
    syncModelFromTimeline();
    renderLines();
    tick();
  }
}

async function undo() {
  if (!undoStack.length) return;
  redoStack.push(cloneModel(segModel));
  segModel = undoStack.pop();
  updateHistoryUI();
  await applyModel();
}

async function redo() {
  if (!redoStack.length) return;
  undoStack.push(cloneModel(segModel));
  segModel = redoStack.pop();
  updateHistoryUI();
  await applyModel();
}

async function partialRecognize() {
  if (!currentProjectId || !timeline) return toast('请先识别或导入一首歌', 'err');
  const idx = activeSeg >= 0 ? activeSeg : 0;
  const seg = timeline.segments[idx];
  if (!seg) return toast('没有可补识别的句子', 'err');
  const btn = document.getElementById('btnPartialRecog');
  if (btn) btn.disabled = true;
  const oldText = btn ? btn.textContent : '';
  if (btn) btn.textContent = '识别中…';
  try {
    const r = await api('/api/recognition/partial', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audioId: currentProjectId, startMs: seg.startMs, endMs: seg.endMs })
    });
    if (!r.ok) throw new Error(r.error || '局部补识别失败');
    timeline = r.timeline;
    syncModelFromTimeline();
    offsetMs = 0;
    undoStack = []; redoStack = [];
    renderLines();
    stageTimeline();
    updateHistoryUI();
    if (r.credits) setAccountView({ ...(accountState || {}), credits: r.credits.balance });
    saveProject({ silent: true });
    toast(`已补识别 ${r.range.startMs / 1000}s–${r.range.endMs / 1000}s，得到 ${r.lineCount} 句`, 'ok');
  } catch (e) {
    toast('局部补识别失败：' + e.message, 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = oldText || '局部补识别'; }
  }
}

/* ---------- 编辑器：文字 ---------- */

function startEdit(idx) {
  if (editingIdx >= 0) saveEdit();
  const row = lineEls[idx];
  if (!row || row.classList.contains('editing')) return;
  const seg = timeline.segments[idx];
  editingIdx = idx;
  row.classList.add('editing');
  const x = row.querySelector('.x');
  const tools = row.querySelector('.tools');
  x.innerHTML = `<input class="lineInput" type="text" value="${escapeHtml(seg.text)}" spellcheck="false" />`;
  tools.innerHTML = `<button type="button" data-act="save" title="保存 (Enter)">✓</button>
                     <button type="button" data-act="cancel" title="取消 (Esc)">✕</button>`;
  const inp = x.querySelector('.lineInput');
  inp.focus();
  inp.select();
  inp.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); saveEdit(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); cancelEdit(); }
  });
  inp.addEventListener('click', ev => ev.stopPropagation());
}

function saveEdit() {
  const idx = editingIdx;
  if (idx < 0) return;
  const row = lineEls[idx];
  const inp = row && row.querySelector('.lineInput');
  if (!inp) return cancelEdit();
  const text = inp.value.trim();
  editingIdx = -1;
  if (!text) { toast('歌词不能为空', 'err'); renderLines(); tick(); return; }
  if (text === timeline.segments[idx].text) { renderLines(); tick(); return; }
  editText(idx, text);
}

function cancelEdit() {
  editingIdx = -1;
  renderLines();
  tick();
}

function editText(idx, text) {
  if (!segModel[idx]) return;
  pushUndo();
  segModel[idx].text = text;
  segModel[idx].words = null;   // 文字改了，词级时间按新文字重新分配
  applyModel();
}

/* ---------- 编辑器：拆分 / 合并 / 删除 ---------- */

/** 字符显示宽度（与后端 distributeByWidth 保持一致） */
function charWidth(c) {
  if (/\s/.test(c)) return 0.2;
  if (/[\u3000-\u303f\uff00-\uffef]/.test(c)) return 0.15;
  if (/[!-/:-@\[-`{-~]/.test(c)) return 0.15;
  return c.codePointAt(0) > 0x2e80 ? 1 : 0.5;
}

function splitSeg(idx) {
  const seg = segModel[idx];
  if (!seg) return;
  if (seg.endMs - seg.startMs < 400) return toast('这一句太短，无法拆分', 'err');
  const chars = Array.from(seg.text);
  if (chars.length < 2) return toast('只有一个字，无法拆分', 'err');

  // 优先按播放头位置切；播放头不在句内就用中点
  let t = null;
  if (el.audio && el.audio.src) {
    const now = el.audio.currentTime * 1000;
    if (now > seg.startMs + 150 && now < seg.endMs - 150) t = now;
  }
  if (t == null) t = (seg.startMs + seg.endMs) / 2;
  t = Math.round(Math.min(Math.max(t, seg.startMs + 150), seg.endMs - 150));

  // 按字符显示宽度找到切分位置
  const weights = chars.map(charWidth);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  const target = ((t - seg.startMs) / (seg.endMs - seg.startMs)) * total;
  let acc = 0, k = 1;
  for (let i = 0; i < chars.length; i++) {
    acc += weights[i];
    if (acc >= target) { k = i + 1; break; }
  }
  k = Math.min(Math.max(k, 1), chars.length - 1);
  const left = chars.slice(0, k).join('').trimEnd();
  const right = chars.slice(k).join('').trim();
  if (!left || !right) return toast('拆分位置不合适', 'err');

  pushUndo();
  const oldEnd = seg.endMs;
  segModel.splice(idx, 1,
    { startMs: seg.startMs, endMs: t, text: left, words: null },
    { startMs: t, endMs: oldEnd, text: right, words: null }
  );
  applyModel();
}

function mergeSeg(idx) {
  const a = segModel[idx], b = segModel[idx + 1];
  if (!a || !b) return toast('已经是最后一句', 'err');
  pushUndo();
  const last = a.text.slice(-1), first = b.text.slice(0, 1);
  const needSpace = /[A-Za-z0-9]/.test(last) && /[A-Za-z0-9]/.test(first);
  segModel.splice(idx, 2, {
    startMs: a.startMs,
    endMs: b.endMs,
    text: a.text + (needSpace ? ' ' : '') + b.text,
    words: null
  });
  applyModel();
}

function deleteSeg(idx) {
  if (segModel.length <= 1) return toast('至少保留一句', 'err');
  pushUndo();
  segModel.splice(idx, 1);
  applyModel();
}

/* ---------- 编辑器：整体偏移 ---------- */

function shiftModel(delta) {
  const dur = timeline.durationMs || 0;
  for (const s of segModel) {
    let st = s.startMs + delta, en = s.endMs + delta;
    if (st < 0) { en -= st; st = 0; }
    if (dur && en > dur) { const over = en - dur; en = dur; st = Math.max(0, st - over); }
    if (en <= st) en = st + 120;
    s.startMs = Math.round(st);
    s.endMs = Math.round(en);
    if (Array.isArray(s.words)) {
      s.words = s.words.map(w => ({
        ...w,
        startMs: Math.max(0, Math.round(w.startMs + delta)),
        endMs: Math.max(0, Math.round(w.endMs + delta))
      }));
    }
  }
}

function shiftAll(delta) {
  if (!delta) return;
  pushUndo();
  shiftModel(delta);
  offsetMs += delta;
  updateHistoryUI();
  applyModel();
}

function offsetZero() {
  if (!offsetMs) return toast('当前没有偏移', 'err');
  pushUndo();
  shiftModel(-offsetMs);
  offsetMs = 0;
  updateHistoryUI();
  applyModel();
}

/* ---------- 编辑器：时间轴手柄拖动 ---------- */

function updateHandles() {
  const hs = document.getElementById('segStart');
  const he = document.getElementById('segEnd');
  if (!hs || !he) return;
  if (!timeline || !timeline.durationMs || activeSeg < 0 || editingIdx >= 0 || !timeline.segments[activeSeg]) {
    hs.hidden = true; he.hidden = true;
    return;
  }
  const seg = timeline.segments[activeSeg];
  const total = timeline.durationMs;
  hs.hidden = false; he.hidden = false;
  hs.style.left = Math.min(100, Math.max(0, (seg.startMs / total) * 100)) + '%';
  he.style.left = Math.min(100, Math.max(0, (seg.endMs / total) * 100)) + '%';
}

function setupHandle(elHandle, edge) {
  if (!elHandle) return;
  elHandle.addEventListener('pointerdown', e => {
    if (!timeline || activeSeg < 0) return;
    e.stopPropagation();
    e.preventDefault();
    draggingHandle = { edge, idx: activeSeg };
    // 拖动时暂停播放，避免拖动过程中当前句跳走
    if (el.audio && !el.audio.paused) el.audio.pause();
    try { elHandle.setPointerCapture(e.pointerId); } catch {}
  });
  elHandle.addEventListener('pointermove', e => {
    if (!draggingHandle || draggingHandle.edge !== edge) return;
    const seg = timeline.segments[draggingHandle.idx];
    if (!seg) return;
    const rect = el.scrub.getBoundingClientRect();
    const x = Math.min(Math.max(e.clientX - rect.left, 0), rect.width);
    let ms = Math.round((x / rect.width) * timeline.durationMs);
    if (edge === 'start') ms = Math.min(Math.max(ms, 0), seg.endMs - 150);
    else ms = Math.max(Math.min(ms, timeline.durationMs), seg.startMs + 150);
    elHandle.style.left = ((ms / timeline.durationMs) * 100) + '%';
    elHandle.dataset.ms = String(ms);
    elHandle.title = (edge === 'start' ? '开始 ' : '结束 ') + fmtMs(ms);
  });
  const finish = e => {
    if (!draggingHandle || draggingHandle.edge !== edge) return;
    const idx = draggingHandle.idx;
    draggingHandle = null;
    const seg = segModel[idx];
    const ms = Number(elHandle.dataset.ms);
    if (!seg || !Number.isFinite(ms)) return;
    if (edge === 'start' && Math.abs(ms - seg.startMs) < 20) return;
    if (edge === 'end' && Math.abs(ms - seg.endMs) < 20) return;
    pushUndo();
    if (edge === 'start') seg.startMs = Math.round(ms);
    else seg.endMs = Math.round(ms);
    applyModel();
  };
  elHandle.addEventListener('pointerup', finish);
  elHandle.addEventListener('pointercancel', finish);
}

/* ---------- 编辑器：搜索 ---------- */

function applySearchFilter() {
  const inp = document.getElementById('searchInput');
  const countEl = document.getElementById('searchCount');
  if (!inp || !countEl || !timeline) return;
  const q = (inp.value || '').trim().toLowerCase();
  if (!q) {
    lineEls.forEach(n => n.classList.remove('dim', 'hit'));
    countEl.textContent = '';
    return;
  }
  let hits = 0;
  lineEls.forEach((n, i) => {
    const txt = ((timeline.segments[i] && timeline.segments[i].text) || '').toLowerCase();
    const hit = txt.includes(q);
    n.classList.toggle('hit', hit);
    n.classList.toggle('dim', !hit);
    if (hit) hits++;
  });
  countEl.textContent = hits ? `${hits} 处` : '无匹配';
}

/* ---------- 编辑器：按钮绑定 ---------- */

document.getElementById('btnUndo').addEventListener('click', undo);
document.getElementById('btnRedo').addEventListener('click', redo);
const btnPartialRecog = document.getElementById('btnPartialRecog');
if (btnPartialRecog) btnPartialRecog.addEventListener('click', partialRecognize);
document.getElementById('btnShiftM5').addEventListener('click', () => shiftAll(-500));
document.getElementById('btnShiftM1').addEventListener('click', () => shiftAll(-100));
document.getElementById('btnShiftP1').addEventListener('click', () => shiftAll(100));
document.getElementById('btnShiftP5').addEventListener('click', () => shiftAll(500));
document.getElementById('btnOffsetZero').addEventListener('click', offsetZero);
document.getElementById('searchInput').addEventListener('input', applySearchFilter);

setupHandle(document.getElementById('segStart'), 'start');
setupHandle(document.getElementById('segEnd'), 'end');

/* 快捷键：Ctrl+Z 撤销，Ctrl+Y / Ctrl+Shift+Z 重做（输入框内不拦截） */
document.addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey)) return;
  const t = e.target;
  const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  if (typing) return;
  const k = e.key.toLowerCase();
  if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
  else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
  else if (k === 's') { e.preventDefault(); saveProject(); }
});

const helpModal = document.getElementById('helpModal');
const btnHelp = document.getElementById('btnHelp');
if (btnHelp && helpModal) btnHelp.addEventListener('click', () => helpModal.showModal());
const btnHelpClose = document.getElementById('btnHelpClose');
if (btnHelpClose && helpModal) btnHelpClose.addEventListener('click', () => helpModal.close());
document.addEventListener('keydown', e => {
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === '?') { e.preventDefault(); if (helpModal) helpModal.showModal(); return; }
  if (e.key === ' ' || e.code === 'Space') {
    e.preventDefault();
    if (el.audio && el.audio.src) el.btnPlay.click();
  } else if (e.key === 'ArrowLeft' && el.audio) {
    e.preventDefault(); el.audio.currentTime = Math.max(0, el.audio.currentTime - 5);
  } else if (e.key === 'ArrowRight' && el.audio) {
    e.preventDefault(); el.audio.currentTime = Math.min(el.audio.duration || 0, el.audio.currentTime + 5);
  }
});

/* ---------- 时间轴：刻度与拖动 ---------- */

function buildScrubMarks() {
  if (!timeline || !timeline.durationMs) return;
  const total = timeline.durationMs;
  el.scrubMarks.innerHTML = timeline.segments.map((s, i) =>
    `<i data-mark="${i}" style="left:${(s.startMs / total) * 100}%"></i>`
  ).join('');
}

let scrubDragging = false;
function seekFromEvent(e) {
  if (!timeline || !timeline.durationMs) return;
  const rect = el.scrub.getBoundingClientRect();
  const x = Math.min(Math.max(e.clientX - rect.left, 0), rect.width);
  const ms = (x / rect.width) * timeline.durationMs;
  updateScrub(ms);
  if (el.audio && el.audio.src) el.audio.currentTime = ms / 1000;
}
el.scrub.addEventListener('pointerdown', e => {
  scrubDragging = true;
  el.scrub.setPointerCapture(e.pointerId);
  seekFromEvent(e);
});
el.scrub.addEventListener('pointermove', e => {
  if (scrubDragging) seekFromEvent(e);
});
el.scrub.addEventListener('pointerup', e => {
  scrubDragging = false;
  try { el.scrub.releasePointerCapture(e.pointerId); } catch {}
});

function updateScrub(ms) {
  if (!timeline || !timeline.durationMs) return;
  const pct = Math.min(100, Math.max(0, (ms / timeline.durationMs) * 100));
  el.scrubFill.style.width = pct + '%';
  el.scrubHead.style.left = pct + '%';
}

/* ---------- 播放器控制 ---------- */

el.btnPlay.addEventListener('click', () => {
  if (!el.audio.src) return;
  if (el.audio.paused) el.audio.play().catch(e => toast('播放失败：' + e.message, 'err'));
  else el.audio.pause();
});

el.audio.addEventListener('play', () => { el.btnPlay.textContent = '❚❚ 暂停'; });
el.audio.addEventListener('pause', () => { el.btnPlay.textContent = '▶ 试听'; });
el.audio.addEventListener('ended', () => { el.btnPlay.textContent = '▶ 试听'; });
el.audio.addEventListener('error', () => {
  if (el.audio.src) toast('音频加载失败（可能已被清理）', 'err');
});

el.speed.addEventListener('change', () => {
  el.audio.playbackRate = Number(el.speed.value) || 1;
});

el.audio.addEventListener('loadedmetadata', () => {
  if (timeline && (!timeline.durationMs || Math.abs(timeline.durationMs - el.audio.duration * 1000) > 2000)) {
    // 以真实音频时长为准修正
    timeline.durationMs = Math.round(el.audio.duration * 1000);
    buildScrubMarks();
  }
  updateClock();
});

/* 主循环：用 requestAnimationFrame 跟随，保证字幕与播放位置同步 */
let rafId = null;
function startLoop() {
  if (rafId) return;
  const loop = () => {
    tick();
    rafId = requestAnimationFrame(loop);
  };
  rafId = requestAnimationFrame(loop);
}

function tick() {
  if (!timeline) return;
  const hasAudio = el.audio && el.audio.src && Number.isFinite(el.audio.currentTime);
  const ms = hasAudio ? el.audio.currentTime * 1000 : 0;

  updateClock(ms);
  updateScrub(ms);
  updateHandles();
  // 只在编辑页本地音频真正播放时持续广播进度；暂停/后台常驻广播会把大屏的现场播放覆盖成暂停
  if (hasAudio && !el.audio.paused) stageState(false);

  // 二分查找当前句
  const seg = segAt(ms);
  if (seg !== activeSeg) {
    setActiveSeg(seg, ms);
  } else {
    updateTokens(seg, ms);
  }
}

function updateClock(ms) {
  if (!timeline) return;
  const t = Number.isFinite(ms) ? ms : 0;
  el.clock.textContent = `${fmtMs(t)} / ${fmtMs(timeline.durationMs)}`;
}

/** 二分：返回 ms 时刻的句子下标（句间空隙归到前一句） */
function segAt(ms) {
  const segs = timeline.segments;
  if (!segs.length) return -1;
  let lo = 0, hi = segs.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].startMs <= ms) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return ans;
}

function setActiveSeg(idx, ms) {
  // 清掉旧的词高亮
  if (activeSeg >= 0) {
    const oldSeg = timeline.segments[activeSeg];
    oldSeg.tokenIds.forEach(id => tokenEls[id] && tokenEls[id].classList.remove('on'));
  }
  activeSeg = idx;

  lineEls.forEach((node, i) => {
    node.classList.toggle('active', i === idx);
    node.classList.toggle('past', i < idx);
  });

  // 提词区
  const segs = timeline.segments;
  if (idx >= 0 && segs[idx]) {
    el.stagePrev.textContent = idx > 0 ? segs[idx - 1].text : '';
    el.stageNext.textContent = idx < segs.length - 1 ? segs[idx + 1].text : '';
    el.stageNow.innerHTML = segs[idx].tokenIds.length
      ? segs[idx].tokenIds.map(id =>
          `<span class="w" data-token="${id}">${escapeHtml(timeline.tokens[id].text)}</span>`).join('')
      : escapeHtml(segs[idx].text);
    stageTokens = [...el.stageNow.querySelectorAll('.w')];
    // 同步 stage 里的 token 元素
    el.stageNow.querySelectorAll('[data-token]').forEach(n => {
      stageTokenEls[Number(n.dataset.token)] = n;
    });
  } else {
    el.stagePrev.textContent = '';
    el.stageNow.textContent = '';
    el.stageNext.textContent = '';
    stageTokens = [];
  }

  // 自动滚动到当前行
  if (el.follow.checked && idx >= 0 && lineEls[idx]) {
    const node = lineEls[idx];
    const box = el.lines;
    const top = node.offsetTop - box.offsetTop;
    if (top < box.scrollTop || top > box.scrollTop + box.clientHeight - node.offsetHeight - 20) {
      box.scrollTo({ top: top - box.clientHeight / 2 + node.offsetHeight / 2, behavior: 'smooth' });
    }
  }

  updateTokens(idx, ms);
  updateHandles();
}

let stageTokens = [];
let stageTokenEls = {};

function updateTokens(idx, ms) {
  if (idx < 0 || !timeline.segments[idx]) return;
  const seg = timeline.segments[idx];
  for (const id of seg.tokenIds) {
    const tk = timeline.tokens[id];
    const on = ms >= tk.startMs && ms < tk.endMs + 120;
    const a = tokenEls[id];
    if (a) a.classList.toggle('on', on);
    const b = stageTokenEls[id];
    if (b) b.classList.toggle('on', on);
  }
}

/* 播放时启动循环；暂停时也保留一次渲染 */
el.audio.addEventListener('play', startLoop);
el.audio.addEventListener('seeked', tick);
el.audio.addEventListener('timeupdate', tick);
startLoop();

/* ---------- 导出 ---------- */

el.btnExport.addEventListener('click', () => {
  if (!lastResult) return;
  const blob = new Blob([JSON.stringify({
    model: lastResult.model,
    taskId: lastResult.taskId,
    durationMs: timeline ? timeline.durationMs : 0,
    timeline
  }, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'lyric-subtitles-' + Date.now() + '.json';
  a.click();
  URL.revokeObjectURL(a.href);
});

el.btnCopy.addEventListener('click', async () => {
  if (!timeline) return;
  try {
    await navigator.clipboard.writeText(toLrc(timeline));
    toast('LRC 已复制到剪贴板', 'ok');
  } catch (e) {
    toast('复制失败：' + e.message, 'err');
  }
});

/** 生成标准 LRC（mm:ss.xx） */
function toLrc(tl) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const timeTag = ms => {
    const m = Math.floor(ms / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    const cs = Math.floor((ms % 1000) / 10);
    return `[${pad(m)}:${pad(s)}.${pad(cs)}]`;
  };
  const head = lastResult && lastResult.source && lastResult.source.name
    ? [`[ti:${lastResult.source.name.replace(/\.[^.]+$/, '')}]`, '']
    : [];
  return head.concat(tl.segments.map(s => timeTag(s.startMs) + s.text)).join('\n');
}

/* ---------- 时间格式化 ---------- */

const fmtMs = ms => {
  const n = Math.max(0, Number(ms) || 0);
  const m = Math.floor(n / 60000);
  const s = Math.floor((n % 60000) / 1000);
  const cs = Math.floor((n % 1000) / 10);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
};

const fmtMsAsClock = ms => {
  const n = Math.max(0, Number(ms) || 0);
  const m = Math.floor(n / 60000);
  const s = Math.floor((n % 60000) / 1000);
  return `${m}:${String(s).padStart(2, '0')}`;
};

/* ---------- 现场大屏同步 ---------- */

let stageBC = null;
try { stageBC = new BroadcastChannel('lyriclab-stage'); } catch {}
let stageLastPush = 0;

function stagePreviewTitle() {
  return (lastResult && lastResult.source && lastResult.source.name) || '';
}

function stageTimeline(forceForEdit) {
  if (!stageBC || !timeline) return;
  const title = stagePreviewTitle();
  const msg = { type: 'timeline', preview: true, timeline, title, audioId: currentAudioId, projectId: currentProjectId };
  if (forceForEdit) msg.source = 'lyric-edit';
  stageBC.postMessage(msg);
}

function stageState(force) {
  if (!stageBC || !timeline) return;
  const now = performance.now();
  if (!force && now - stageLastPush < 200) return;
  stageLastPush = now;
  const hasAudio = el.audio && el.audio.src;
  stageBC.postMessage({
    type: 'state',
    source: 'preview',
    preview: true,
    playing: !!(hasAudio && !el.audio.paused),
    currentTimeMs: hasAudio ? el.audio.currentTime * 1000 : 0,
    rate: (el.audio && el.audio.playbackRate) || 1,
    title: stagePreviewTitle(),
    audioId: currentAudioId,
    projectId: currentProjectId
  });
}

if (stageBC) {
  stageBC.onmessage = e => {
    if (e.data && e.data.type === 'hello') {
      stageTimeline();
      stageState(true);
    } else if (e.data && e.data.type === 'lyric-edit' && e.data.timeline) {
      // 大屏现场改词后回写编辑页，避免两边歌词不一致
      timeline = e.data.timeline;
      renderLines();
      stageTimeline(true);
      tick();
    }
  };
}

['play', 'pause', 'seeked', 'ended', 'ratechange', 'loadedmetadata'].forEach(ev => {
  el.audio.addEventListener(ev, () => stageState(true));
});

document.getElementById('btnStage').addEventListener('click', () => {
  if (!timeline) return toast('先识别一首歌', 'err');
  const w = window.open('/stage', 'lyriclab-stage', 'width=1280,height=720');
  if (!w) return toast('弹窗被拦截，请允许本站弹窗后重试', 'err');
  toast('已打开大屏窗口（可拖到副屏按 F 全屏）', 'ok');
  stageTimeline();
  stageState(true);
});

/* ---------- 导出 MP4 ---------- */

let bgUpload = null;      // { bgId, type }
let bgMaterial = null;    // { id, title }
let exportJob = null;
let exportTimer = null;

function currentStageStyle() {
  // 与大屏共用同一份 localStorage 设置
  let raw = {};
  try { raw = JSON.parse(localStorage.getItem('lyriclab.stage.settings') || '{}'); } catch {}
  const d = { fontSizeVw: 5.2, fontLatin: 'Anton', fontCjk: 'Smiley Sans', sungColor: '#ffffff', unsungColor: '#5b6472', strokeColor: '#000000', strokeWidth: 0, glowColor: '#34d399', glowSize: 18, letterSpacing: 0.02, layout: 'standard', template: '', intensity: 0.8, enter: 'fade-up', exit: 'fade-out' };
  return {
    ...d, ...raw,
    fontSizeVw: Number(raw.fontSize) || d.fontSizeVw,
    layout: raw.layout || d.layout,
    template: raw.template || '',
    intensity: Number.isFinite(Number(raw.intensity)) ? Number(raw.intensity) : d.intensity,
    shadow: raw.shadow || undefined,
    gradient: raw.gradient || undefined,
    fadeInMs: Number(raw.fadeInMs) || 450,
    fadeOutMs: Number(raw.fadeOutMs) || 450,
    tailHoldMs: Number.isFinite(Number(raw.tailHoldMs)) ? Number(raw.tailHoldMs) : 350,
    offsetX: Number(raw.offsetX) || 0,
    offsetY: Number(raw.offsetY) || 0,
    titleCard: raw.titleCard || undefined,
    showNeighbors: true,
    fade: true
  };
}

function renderStyleSummary() {
  const s = currentStageStyle();
  const el = document.getElementById('exStyle');
  if (!el) return;
  const layoutName = {
    standard: '标准双行', lower: '底部大字', solo: '单行聚焦', spotlight: '聚光舞台',
    vertical: '竖排双列', split: '左对齐字卡', poster: '海报冲击', minimal: '极简留白'
  }[s.layout] || '标准双行';
  el.innerHTML =
    `样式取自大屏设置：<b>${layoutName}</b> · <b>${s.fontCjk}</b>（中文） + <b>${s.fontLatin}</b>（英文） · ` +
    `字号 <b>${(Number(s.fontSizeVw) || 5.2).toFixed(1)}vw</b> · ` +
    `已唱 <span class="sw" style="background:${s.sungColor}"></span>` +
    `未唱 <span class="sw" style="background:${s.unsungColor}"></span>` +
    `描边 <span class="sw" style="background:${s.strokeColor}"></span>` +
    `${Number(s.strokeWidth) || 0}px · 发光 ${Math.round(Number(s.glowSize) || 0)}px` +
    `<br><small style="color:#6b7280">改样式：打开大屏按 S，或点「🖥 打开大屏」后调整</small>`;
}

document.getElementById('exBgType').addEventListener('change', async e => {
  const t = e.target.value;
  const pick = document.getElementById('exBgPick');
  const mat = document.getElementById('exBgMaterial');
  document.getElementById('exBgColor').style.display = t === 'color' ? '' : 'none';
  pick.style.display = t === 'image' || t === 'video' ? '' : 'none';
  mat.hidden = t !== 'material';

  if (t === 'color') {
    bgUpload = null; bgMaterial = null;
    document.getElementById('exBgName').textContent = '纯色背景';
  } else if (t === 'material') {
    bgUpload = null;
    mat.innerHTML = '<option value="">加载中…</option>';
    try {
      const r = await api('/api/materials?owned=1');
      const list = r.materials || [];
      mat.innerHTML = list.length
        ? '<option value="">选择已购素材</option>' + list.map(m =>
          `<option value="${m.id}">${escapeHtml(m.title)}（${m.seconds} 秒）</option>`).join('')
        : '<option value="">还没有已购素材</option>';
      document.getElementById('exBgName').textContent = list.length ? '选择已购素材作为背景' : '请先在首页素材商城领取素材';
    } catch (err) {
      mat.innerHTML = '<option value="">读取失败</option>';
    }
  } else if (!bgUpload) {
    document.getElementById('exBgName').textContent = '未选择文件，将回落到纯色';
  }
});

document.getElementById('exBgMaterial').addEventListener('change', e => {
  const id = e.target.value;
  const opt = e.target.selectedOptions[0];
  bgMaterial = id ? { id, title: opt ? opt.textContent : '素材' } : null;
  document.getElementById('exBgName').textContent = bgMaterial ? '已选素材：' + bgMaterial.title : '未选择素材';
});

document.getElementById('exBgPick').addEventListener('click', () => {
  document.getElementById('exBgFile').click();
});

document.getElementById('exBgFile').addEventListener('change', async () => {
  const f = document.getElementById('exBgFile').files[0];
  if (!f) return;
  const nameEl = document.getElementById('exBgName');
  nameEl.textContent = `上传中：${f.name}…`;
  const fd = new FormData();
  fd.append('file', f, f.name);
  try {
    const r = await api('/api/export/bg', { method: 'POST', body: fd });
    if (!r.ok) throw new Error(r.error || '上传失败');
    bgUpload = { bgId: r.bgId, type: r.type };
    bgMaterial = null;
    nameEl.textContent = `已上传：${f.name}（${(f.size / 1024 / 1024).toFixed(1)} MB）`;
    document.getElementById('exBgType').value = r.type;
    document.getElementById('exBgType').dispatchEvent(new Event('change'));
  } catch (e) {
    bgUpload = null;
    nameEl.textContent = '上传失败：' + e.message;
  }
});

document.getElementById('btnExportMp4').addEventListener('click', async () => {
  if (!currentAudioId || !timeline) return toast('先识别一首歌', 'err');
  const [w, h] = document.getElementById('exRes').value.split('x').map(Number);
  const bgType = document.getElementById('exBgType').value;
  const style = currentStageStyle();
  style.align = document.getElementById('exAlign').value;

  const quality = Number(document.getElementById('exQuality')?.value) || 20;
  const body = {
    audioId: currentAudioId,
    style,
    opts: {
      width: w, height: h, fps: 30, crf: quality, preset: 'veryfast',
      encoder: document.getElementById('exEncoder').value,
      background: bgType === 'color'
        ? { type: 'color', color: document.getElementById('exBgColor').value }
        : bgType === 'material'
          ? (bgMaterial ? { type: 'video', materialId: bgMaterial.id } : { type: 'color', color: document.getElementById('exBgColor').value })
          : (bgUpload ? { type: bgUpload.type, bgId: bgUpload.bgId } : { type: 'color', color: document.getElementById('exBgColor').value })
    }
  };
  if (tlClips.length) {
    body.opts.backgroundClips = tlClips.map(c => ({
      assetId: c.assetId, start: c.start, end: c.end,
      sourceIn: c.sourceIn, sourceOut: c.sourceOut, sourceOffset: c.sourceOffset
    }));
    delete body.opts.background;
  }

  // 图片 Logo 直接内联；视频 Logo 先上传，导出时由 ffmpeg 循环叠加
  const lg = (style.logo && style.logo.enabled) ? style.logo : null;
  if (lg && lg.imageId) {
    try {
      const assets = JSON.parse(localStorage.getItem('lyriclab.stage.assets') || '{}');
      const value = assets[lg.imageId];
      if (typeof value === 'string' && value.startsWith('data:image/')) {
        body.logo = { src: value, x: lg.x, y: lg.y, size: lg.size, opacity: lg.opacity };
      } else if (value === 'idb:video') {
        const blob = await new Promise((resolve, reject) => {
          const req = indexedDB.open('lyriclab.assets', 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains('files')) db.createObjectStore('files');
          };
          req.onerror = () => reject(req.error || new Error('无法读取视频 Logo'));
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction('files', 'readonly');
            const get = tx.objectStore('files').get(lg.imageId);
            get.onsuccess = () => resolve(get.result || null);
            get.onerror = () => reject(get.error || new Error('视频 Logo 读取失败'));
          };
        });
        if (!blob) throw new Error('视频 Logo 文件已丢失，请重新上传');
        const ext = /mp4/.test(blob.type || '') ? 'mp4'
          : /quicktime/.test(blob.type || '') ? 'mov'
          : /webm/.test(blob.type || '') ? 'webm' : 'mp4';
        const fd = new FormData();
        fd.append('file', blob, 'logo.' + ext);
        const up = await api('/api/export/logo-video', { method: 'POST', body: fd });
        if (!up.ok) throw new Error(up.error || '视频 Logo 上传失败');
        body.logo = { videoId: up.logoId, x: lg.x, y: lg.y, size: lg.size, opacity: lg.opacity };
      }
    } catch (e) {
      toast('无法准备 Logo：' + e.message, 'err');
      return;
    }
  }

  try {
    const pre = await api('/api/export/preflight', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    if (!pre.ok) throw new Error(pre.error || '导出预检失败');
    if (pre.blocking) {
      toast(pre.warnings.join('；'), 'err');
      document.getElementById('exText').textContent = '预检未通过：' + pre.warnings.join('；');
      return;
    }
    if (pre.warnings && pre.warnings.length) toast(pre.warnings[0], 'ok');
  } catch (e) {
    toast('导出预检失败：' + e.message, 'err');
    return;
  }

  document.getElementById('btnExportMp4').disabled = true;
  document.getElementById('btnDownload').hidden = true;
  document.getElementById('exProgress').hidden = false;
  document.getElementById('exBar').style.width = '2%';
  document.getElementById('exText').textContent = '提交导出任务…';

  try {
    const r = await api('/api/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!r.ok) throw new Error(r.error || '导出启动失败');
    exportJob = r.jobId;
    loadExportHistory();
    document.getElementById('btnExportCancel').hidden = false;
    pollExport();
  } catch (e) {
    toast(e.message, 'err');
    document.getElementById('exText').textContent = '失败：' + e.message;
    resetExportBtn();
  }
});

function pollExport() {
  clearInterval(exportTimer);
  exportTimer = setInterval(async () => {
    if (!exportJob) return;
    try {
      const r = await api('/api/export/' + exportJob);
      if (!r.ok) throw new Error(r.error || '查询失败');
      document.getElementById('exBar').style.width = Math.max(2, r.progress) + '%';
      document.getElementById('exText').textContent = `${r.stage}（${r.progress}%）· ${r.width}×${r.height}`;
      if (r.status === 'done') {
        clearInterval(exportTimer);
        const mb = (r.size / 1024 / 1024).toFixed(1);
        document.getElementById('exText').textContent = `完成 · ${mb} MB`;
        const a = document.getElementById('btnDownload');
        a.href = `/api/export/${exportJob}/file`;
        a.hidden = false;
        document.getElementById('btnExportCancel').hidden = true;
        resetExportBtn();
        loadExportHistory();
        toast(`导出完成：${mb} MB`, 'ok');
      } else if (r.status === 'failed' || r.status === 'cancelled') {
        clearInterval(exportTimer);
        document.getElementById('exText').textContent = (r.status === 'failed' ? '失败：' : '') + (r.error || '已取消');
        document.getElementById('btnExportCancel').hidden = true;
        resetExportBtn();
        loadExportHistory();
        if (r.status === 'failed') toast(r.error || '导出失败', 'err');
      }
    } catch (e) {
      clearInterval(exportTimer);
      document.getElementById('exText').textContent = '状态查询失败：' + e.message;
      resetExportBtn();
    }
  }, 1000);
}

function resetExportBtn() {
  const btn = document.getElementById('btnExportMp4');
  if (btn) btn.disabled = false;
}

const EXP_STATUS = { running: '渲染中', done: '完成', failed: '失败', cancelled: '已取消', interrupted: '已中断' };

async function loadExportHistory() {
  const box = document.getElementById('exHistory');
  if (!box) return;
  try {
    const r = await api('/api/exports');
    const list = (r.jobs || []).slice(0, 8);
    if (!list.length) {
      box.innerHTML = '<div class="projEmpty">还没有导出记录。</div>';
      return;
    }
    box.innerHTML = list.map(j => {
      const t = new Date(j.createdAt || 0);
      const when = `${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')} ` +
                   `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
      const size = j.size ? ` · ${(j.size / 1024 / 1024).toFixed(1)} MB` : '';
      const dl = j.status === 'done'
        ? `<a class="projDl" href="/api/export/${j.id}/file">下载</a>` : '';
      return `<div class="projItem">
        <span class="nm" title="${escapeHtml(j.title || j.id)}">${escapeHtml(j.title || j.id.slice(0, 8))}</span>
        <span class="mt">${EXP_STATUS[j.status] || j.status} · ${j.width}×${j.height}${size} · ${when}</span>
        ${dl}
      </div>`;
    }).join('');
  } catch (e) {
    box.innerHTML = `<div class="projEmpty">读取失败：${escapeHtml(e.message)}</div>`;
  }
}

document.getElementById('btnExportCancel').addEventListener('click', async () => {
  if (!exportJob) return;
  await api('/api/export/' + exportJob + '/cancel', { method: 'POST' });
  clearInterval(exportTimer);
  document.getElementById('btnExportCancel').hidden = true;
  document.getElementById('exText').textContent = '已取消';
  resetExportBtn();
  loadExportHistory();
});

/* ---------- 工程：保存 / 列表 / 打开 / 删除 ---------- */

let currentProjectId = null;
let autoSaveTimer = null;

function scheduleAutoSave() {
  if (!document.getElementById('autoSave').checked) return;
  clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(() => saveProject({ silent: true }), 1200);
}

async function saveProject({ name, silent } = {}) {
  if (!currentAudioId || !timeline) { if (!silent) toast('先识别或导入一首歌', 'err'); return; }
  const body = {
    id: currentProjectId || currentAudioId,
    audioId: currentAudioId,
    name: name || document.getElementById('projName').value.trim() ||
          (lastResult && lastResult.source && lastResult.source.name) || '未命名工程',
    audio: {
      name: (lastResult && lastResult.source && lastResult.source.name) || '',
      durationMs: timeline.durationMs
    },
    timeline,
    backgroundClips: tlClips.map(c => ({
      id: c.id, assetId: c.assetId, start: c.start, end: c.end,
      sourceIn: c.sourceIn, sourceOut: c.sourceOut, sourceOffset: c.sourceOffset
    })),
    style: currentStageStyle(),
    source: (lastResult && lastResult.demo) ? 'demo' : (lastResult && lastResult.remote ? 'url' : 'asr'),
    meta: {
      model: lastResult && lastResult.model,
      taskId: lastResult && lastResult.taskId,
      card: typeof window.yinshuGetSongCard === 'function' ? window.yinshuGetSongCard() : undefined
    }
  };
  try {
    const r = await api('/api/projects', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!r.ok) throw new Error(r.error || '保存失败');
    currentProjectId = r.id;
    if (!silent) { toast('工程已保存', 'ok'); document.getElementById('projName').value = body.name; }
    loadProjects();
  } catch (e) {
    if (!silent) toast(e.message, 'err');
  }
}

let projectsCache = [];

async function loadProjects() {
  const box = document.getElementById('projList');
  try {
    const r = await api('/api/projects');
    projectsCache = r.projects || [];
    renderProjects();
  } catch (e) {
    box.innerHTML = `<div class="projEmpty">读取失败：${escapeHtml(e.message)}</div>`;
  }
}

function renderProjects() {
  const box = document.getElementById('projList');
  const q = (document.getElementById('projSearch').value || '').trim().toLowerCase();
  const all = q
    ? projectsCache.filter(p => (p.name || '').toLowerCase().includes(q) ||
        (p.audioName || '').toLowerCase().includes(q))
    : projectsCache;
  const list = all.slice(0, 12);
  if (!list.length) {
    box.innerHTML = q
      ? `<div class="projEmpty">没有匹配「${escapeHtml(q)}」的工程。</div>`
      : '<div class="projEmpty">还没有工程。识别或导入歌词后点「保存工程」。</div>';
    return;
  }
  box.innerHTML = list.map(p => {
    const t = new Date(p.updatedAt || 0);
    const when = `${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')} ` +
                 `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
    return `<div class="projItem" data-id="${p.id}">
        <span class="nm" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</span>
        <span class="mt">${p.lineCount} 行 · ${fmtMsAsClock(p.durationMs)} · ${when}${p.hasAudio ? '' : ' · 音频已清理'}</span>
        <button type="button" data-act="open"${p.id === currentProjectId ? ' class="cur"' : ''}>打开</button>
        <button type="button" data-act="del">删</button>
      </div>`;
  }).join('') + (all.length > 12 ? `<div class="projEmpty">还有 ${all.length - 12} 个，输入关键词缩小范围。</div>` : '');
}

document.getElementById('projSearch').addEventListener('input', () => renderProjects());

async function openProjectById(id, opts = {}) {
  try {
    const r = await api('/api/projects/' + id);
    if (!r.ok) throw new Error(r.error || '打开失败');
    const p = r.project;
    currentProjectId = p.id;
    currentAudioId = p.audioId;
    timeline = p.timeline;
    tlClips = Array.isArray(p.backgroundClips) ? p.backgroundClips.map(c => ({
      id: String(c.id || tlUuid()),
      assetId: String(c.assetId || ''),
      start: Math.max(0, Number(c.start) || 0),
      end: Math.max(0, Number(c.end) || 0),
      sourceIn: Math.max(0, Number(c.sourceIn) || 0),
      sourceOut: Number.isFinite(Number(c.sourceOut)) ? Number(c.sourceOut) : null,
      sourceOffset: Math.max(0, Number(c.sourceOffset) || 0),
      speed: 1
    })).filter(c => c.assetId && c.end - c.start >= 0.04) : [];
    tlSelected = null;
    tlHistory = [];
    tlFuture = [];
    renderTl();
    lastResult = {
      model: p.meta && p.meta.model, taskId: p.meta && p.meta.taskId,
      source: { name: (p.audio && p.audio.name) || p.name },
      timeline: p.timeline, lines: p.timeline.segments.map(s => ({ start: s.startMs / 1000, end: s.endMs / 1000, text: s.text }))
    };
    document.getElementById('projName').value = p.name;
    if (typeof window.yinshuLoadSongCard === 'function') window.yinshuLoadSongCard(p.meta && p.meta.card, p.name);
    el.resultHead.hidden = false;
    document.getElementById('editBar').hidden = false;
    document.getElementById('exportBox').hidden = !r.audioAvailable;
    syncModelFromTimeline();
    updateHistoryUI();
    if (r.audioAvailable) {
      el.audio.src = r.audioUrl;
      el.player.hidden = false;
      el.stage.hidden = false;
      buildScrubMarks();
    } else {
      el.player.hidden = true;
    }
    renderLines();
    stageTimeline();
    activeSeg = -1; tick();
    if (!opts.silent) toast(`已打开工程：${p.name}`, 'ok');
    loadProjects();
    return { ok: true, project: p };
  } catch (err) {
    if (!opts.silent) toast(err.message, 'err');
    return { ok: false, error: err.message };
  }
}

document.getElementById('projList').addEventListener('click', async e => {
  const btn = e.target.closest('button[data-act]');
  const item = e.target.closest('.projItem');
  if (!btn || !item) return;
  const id = item.dataset.id;
  if (btn.dataset.act === 'open') {
    await openProjectById(id);
  } else if (btn.dataset.act === 'del') {
    if (!confirm('删除这个工程？（不会删除音频文件）')) return;
    await api('/api/projects/' + id, { method: 'DELETE' });
    if (id === currentProjectId) currentProjectId = null;
    toast('已删除', 'ok');
    loadProjects();
  }
});

document.getElementById('btnProjSave').addEventListener('click', () => saveProject({ name: document.getElementById('projName').value.trim() }));

/* ---------- 导入歌词文件 ---------- */

function updateImportBtn() {
  const a = document.getElementById('impAudio').files[0];
  const l = document.getElementById('impLyrics').files[0];
  document.getElementById('btnImport').disabled = !(a && l);
}
document.getElementById('impAudio').addEventListener('change', updateImportBtn);
document.getElementById('impLyrics').addEventListener('change', updateImportBtn);

document.getElementById('btnImport').addEventListener('click', async () => {
  const a = document.getElementById('impAudio').files[0];
  const l = document.getElementById('impLyrics').files[0];
  if (!a || !l) return;
  const msg = document.getElementById('impMsg');
  const btn = document.getElementById('btnImport');
  btn.disabled = true;
  msg.textContent = `正在解析 ${l.name}…`;
  const fd = new FormData();
  fd.append('audio', a, a.name);
  fd.append('lyrics', l, l.name);
  try {
    const r = await api('/api/lyrics/import', { method: 'POST', body: fd });
    if (!r.ok) throw new Error(r.error || '导入失败');
    currentProjectId = r.projectId;
    currentAudioId = r.audioId;
    timeline = r.timeline;
    lastResult = {
      model: '导入 ' + r.format.toUpperCase(), source: { name: a.name },
      timeline: r.timeline, lines: r.timeline.segments.map(s => ({ start: s.startMs / 1000, end: s.endMs / 1000, text: s.text }))
    };
    el.resultHead.hidden = false;
    document.getElementById('editBar').hidden = false;
    document.getElementById('exportBox').hidden = false;
    el.audio.src = r.audioUrl;
    el.player.hidden = false;
    el.stage.hidden = false;
    buildScrubMarks();
    syncModelFromTimeline();
    undoStack = []; redoStack = []; offsetMs = 0;
    updateHistoryUI();
    renderLines();
    stageTimeline();
    activeSeg = -1; tick();
    document.getElementById('projName').value = a.name.replace(/\.[^.]+$/, '');
    msg.textContent = '';
    document.getElementById('impAudio').value = '';
    document.getElementById('impLyrics').value = '';
    toast(`导入成功：${r.lineCount} 行（${r.format.toUpperCase()}），不扣除积分`, 'ok');
    loadProjects();
    updateTextBtns();
  } catch (e) {
    msg.textContent = e.message;
    toast(e.message, 'err');
  } finally {
    btn.disabled = false;
    updateImportBtn();
  }
});

/* ---------- 导出文本字幕 ---------- */

function srtTime(ms) {
  const v = Math.max(0, Math.round(ms));
  const h = Math.floor(v / 3600000), m = Math.floor((v % 3600000) / 60000);
  const s = Math.floor((v % 60000) / 1000), x = v % 1000;
  const p = (n, w) => String(n).padStart(w, '0');
  return `${p(h, 2)}:${p(m, 2)}:${p(s, 2)},${p(x, 3)}`;
}

function toSrt(tl) {
  return tl.segments.map((s, i) =>
    `${i + 1}\n${srtTime(s.startMs)} --> ${srtTime(s.endMs)}\n${s.text}\n`).join('\n');
}

function toAssFile(tl) {
  const st = currentStageStyle();
  const px = Math.round((Number(st.fontSizeVw) || 5.2) / 100 * 1920);
  const hex = c => {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(c || '').trim());
    if (!m) return '&H00FFFFFF';
    const h = m[1];
    return `&H00${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`.toUpperCase();
  };
  const head = [
    '[Script Info]', 'ScriptType: v4.00+', 'PlayResX: 1920', 'PlayResY: 1080',
    'WrapStyle: 0', 'ScaledBorderAndShadow: yes', '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${st.fontCjk},${px},${hex(st.sungColor)},${hex(st.unsungColor)},${hex(st.strokeColor)},&H00000000,0,0,0,0,100,100,0,0,1,${Math.max(1, Math.round(st.strokeWidth * px / 100))},0,2,60,60,80,1`,
    '', '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ];
  const t = ms => {
    const v = Math.max(0, Math.round(ms));
    const p = n => String(n).padStart(2, '0');
    return `${Math.floor(v / 3600000)}:${p(Math.floor((v % 3600000) / 60000))}:${p(Math.floor((v % 60000) / 1000))}.${p(Math.floor((v % 1000) / 10))}`;
  };
  const lines = tl.segments.map(s => {
    const ws = (s.tokenIds || []).map(id => tl.tokens[id]).filter(Boolean);
    const body = ws.length
      ? ws.map(w => `{\\kf${Math.max(1, Math.round((w.endMs - w.startMs) / 10))}}${w.text}`).join('')
      : s.text;
    return `Dialogue: 0,${t(s.startMs)},${t(s.endMs)},Default,,0,0,0,,${body}`;
  });
  return head.concat(lines).join('\n') + '\n';
}

function downloadText(name, text, mime) {
  const blob = new Blob([text], { type: mime + ';charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function updateTextBtns() {
  const on = !!timeline && !!(timeline.segments && timeline.segments.length);
  for (const id of ['btnLrc', 'btnSrt', 'btnAss']) document.getElementById(id).disabled = !on;
}

function baseName() {
  const src = lastResult && lastResult.source && lastResult.source.name;
  return (src ? src.replace(/\.[^.]+$/, '') : 'lyric').replace(/[\\/:*?"<>|]/g, '_');
}

document.getElementById('btnLrc').addEventListener('click', () => timeline && downloadText(baseName() + '.lrc', toLrc(timeline), 'text/plain'));
document.getElementById('btnSrt').addEventListener('click', () => timeline && downloadText(baseName() + '.srt', toSrt(timeline), 'application/x-subrip'));
document.getElementById('btnAss').addEventListener('click', () => timeline && downloadText(baseName() + '.ass', toAssFile(timeline), 'text/x-ssa'));

/* ---------- 启动 ---------- */
loadStatus();
setInterval(() => { if (!document.hidden) loadStatus(); }, 15000);
loadProjects();
loadExportHistory();
updateTextBtns();

/* ---------- 背景时间轴 ---------- */
const TL = window.YinshuTimeline;
const tlPanelEl = document.querySelector('.tlPanel');
const fsTimelineEl = document.getElementById('fsTimeline');
if (tlPanelEl && fsTimelineEl) {
  fsTimelineEl.replaceChildren(tlPanelEl);
  fsTimelineEl.classList.add('hasTl');
}
let tlAssets = [];
let tlClips = [];
let tlSelected = null;
let tlHistory = [];
let tlFuture = [];

function tlAssetList() {
  return tlAssets.map(a => ({ id: a.id, kind: a.kind || 'video', duration: Math.max(0.04, Number(a.duration) || 5) }));
}
function tlDuration() {
  if (el.audio && el.audio.src && Number.isFinite(el.audio.duration) && el.audio.duration > 0) return el.audio.duration;
  if (timeline && Number.isFinite(timeline.durationMs)) return timeline.durationMs / 1000;
  return 0;
}
function tlClock(sec) {
  const v = Math.max(0, Number(sec) || 0);
  const m = Math.floor(v / 60), s = Math.floor(v % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
function tlUuid() {
  return (crypto.randomUUID ? crypto.randomUUID() : 'clip-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7));
}
function tlParseTime(text) {
  const raw = String(text || '').trim().replace('：', ':');
  if (!raw) return NaN;
  if (raw.includes(':')) {
    const parts = raw.split(':').map(Number);
    if (!parts.every(Number.isFinite)) return NaN;
    return parts.reduce((sum, n) => sum * 60 + n, 0);
  }
  return Number(raw);
}
async function loadTlAssets() {
  const sel = document.getElementById('tlAsset');
  try {
    const r = await api('/api/materials?owned=1');
    const list = (r.materials || []).filter(m => /\.(mp4|mov|webm|mkv|m4v|avi|jpe?g|png|webp|bmp)$/i.test(m.file || '') || m.seconds);
    tlAssets = list.map(m => ({
      id: m.id, title: m.title, duration: Number(m.seconds) || 5,
      kind: /\.(jpe?g|png|webp|bmp)$/i.test(m.file || '') ? 'image' : 'video'
    }));
    sel.innerHTML = tlAssets.length
      ? tlAssets.map(a => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.title)}（${a.duration} 秒）</option>`).join('')
      : '<option value="">还没有已购素材，先去首页领取</option>';
  } catch (e) {
    sel.innerHTML = '<option value="">素材读取失败</option>';
  }
  renderTl();
}
async function tlUploadFiles(files, { addToTimeline = false } = {}) {
  const hint = document.getElementById('tlImportHint');
  const uploaded = [];
  for (const file of files) {
    hint.textContent = `上传 ${uploaded.length + 1}/${files.length}：${file.name}`;
    const fd = new FormData();
    fd.append('file', file, file.name);
    try {
      const r = await api('/api/materials/upload', { method: 'POST', body: fd });
      if (!r.ok) throw new Error(r.error || '上传失败');
      if (r.material) uploaded.push(r.material);
    } catch (err) {
      toast(`${file.name}：${err.message}`, 'err');
    }
  }
  await loadTlAssets();
  if (!uploaded.length) {
    hint.textContent = '没有导入成功';
    return uploaded;
  }
  if (addToTimeline) {
    const duration = tlDuration();
    if (!duration) {
      hint.textContent = `已导入 ${uploaded.length} 个素材；先导入歌曲再拖入时间轴`;
      return uploaded;
    }
    let next = tlClips.slice();
    let added = 0;
    for (const material of uploaded) {
      const asset = tlAssetList().find(a => a.id === material.id);
      if (!asset) continue;
      const at = next.length ? next[next.length - 1].end : 0;
      if (at >= duration - 0.04) break;
      try {
        next = TL.place(next, asset, at, Math.min(asset.duration, duration - at), duration, tlUuid);
        added++;
      } catch { break; }
    }
    if (added) tlCommit(next, `已把 ${added} 个本地素材加到时间轴末尾，可继续排列`);
    hint.textContent = `已导入 ${uploaded.length} 个素材${added ? `，${added} 个已加入时间轴` : ''}`;
  } else {
    hint.textContent = `已导入 ${uploaded.length} 个素材，可「加到末尾」或「均匀排列」`;
  }
  return uploaded;
}
function tlCommit(next, label) {
  try {
    const valid = TL.validate(next, tlAssetList(), tlDuration());
    tlHistory.push(JSON.parse(JSON.stringify(tlClips)));
    if (tlHistory.length > 50) tlHistory.shift();
    tlFuture = [];
    tlClips = valid;
    if (tlSelected && !tlClips.some(c => c.id === tlSelected)) tlSelected = null;
    renderTl();
    if (label) document.getElementById('tlHint').textContent = label;
    scheduleAutoSave();
  } catch (e) {
    toast(e.message, 'err');
  }
}
function tlHidePreview() {
  const video = document.getElementById('tlPreviewVideo');
  const image = document.getElementById('tlPreviewImage');
  if (video) { video.pause(); video.hidden = true; video.removeAttribute('src'); video.load(); }
  if (image) { image.hidden = true; image.removeAttribute('src'); }
}
function tlShowPreview(clip) {
  const asset = tlAssets.find(a => a.id === clip.assetId);
  const video = document.getElementById('tlPreviewVideo');
  const image = document.getElementById('tlPreviewImage');
  if (!asset || !video || !image) return tlHidePreview();
  const url = `/api/materials/${encodeURIComponent(asset.id)}/file?inline=1`;
  const at = Math.max(0, Number(clip.sourceIn || 0) + Number(clip.sourceOffset || 0));
  if (asset.kind === 'image') {
    video.pause(); video.hidden = true;
    image.src = url; image.hidden = false;
  } else {
    image.hidden = true;
    video.hidden = false;
    if (!video.src.endsWith(url)) {
      video.src = url;
      video.addEventListener('loadedmetadata', () => {
        video.currentTime = Math.min(at, Math.max(0, (video.duration || 0) - 0.05));
      }, { once: true });
    } else {
      video.currentTime = Math.min(at, Math.max(0, (video.duration || 0) - 0.05));
    }
    video.pause();
  }
}
function tlSelect(id) {
  tlSelected = id;
  const clip = tlClips.find(c => c.id === id);
  if (clip) {
    if (el.audio && el.audio.src) el.audio.currentTime = clip.start;
    tlShowPreview(clip);
  }
  renderTl();
}
function tlAddSelectedAsset() {
  const id = document.getElementById('tlAsset').value;
  const asset = tlAssetList().find(a => a.id === id);
  const duration = tlDuration();
  if (!asset) return toast('请选择素材', 'err');
  if (!duration) return toast('先导入歌曲并识别', 'err');
  const at = tlClips.length ? tlClips[tlClips.length - 1].end : 0;
  if (at >= duration - 0.04) return toast('已经到了歌曲末尾，可先调整或清空时间轴', 'err');
  const next = TL.place(tlClips, asset, at, Math.min(asset.duration, duration - at), duration, tlUuid);
  tlCommit(next, `已加入「${asset.name || tlAssets.find(a => a.id === id).title}」，音乐和歌词不移动`);
}
function renderTl() {
  const track = document.getElementById('tlTrack');
  if (!track) return;
  const duration = tlDuration();
  const zoom = Number(document.getElementById('tlZoom').value) || 18;
  const valid = tlClips.filter(c => c.start < duration - 0.001 && c.end <= duration + 0.05);
  if (valid.length !== tlClips.length) {
    tlClips = valid;
    if (tlSelected && !valid.some(c => c.id === tlSelected)) tlSelected = null;
  }
  track.style.width = Math.max(600, Math.round(duration * zoom)) + 'px';
  track.replaceChildren();
  if (!duration) {
    const empty = document.createElement('span');
    empty.className = 'tlEmpty';
    empty.textContent = '先导入歌曲，识别后再排列背景';
    track.append(empty);
    document.getElementById('tlStatus').textContent = '未导入歌曲';
    return;
  }
  for (let t = 0; t <= duration; t += Math.max(2, Math.ceil(70 / zoom))) {
    const tick = document.createElement('span');
    tick.className = 'tlTick';
    tick.style.left = t * zoom + 'px';
    tick.textContent = tlClock(t);
    track.append(tick);
  }
  for (const clip of tlClips) {
    const asset = tlAssets.find(a => a.id === clip.assetId);
    const block = document.createElement('div');
    block.className = 'tlClip' + (clip.id === tlSelected ? ' selected' : '');
    block.style.left = clip.start * zoom + 'px';
    block.style.width = Math.max(8, (clip.end - clip.start) * zoom) + 'px';
    const cap = document.createElement('span');
    cap.className = 'cap';
    cap.textContent = asset ? asset.title : '素材缺失';
    const sub = document.createElement('small');
    sub.textContent = `${tlClock(clip.start)}–${tlClock(clip.end)}`;
    cap.append(sub);
    block.append(cap);
    block.addEventListener('click', e => { e.stopPropagation(); tlSelect(clip.id); });
    for (const edge of ['start', 'end']) {
      const handle = document.createElement('i');
      handle.className = 'tlHandle ' + edge;
      handle.title = edge === 'start' ? '拖动左边缘裁剪' : '拖动右边缘裁剪';
      handle.addEventListener('pointerdown', e => {
        e.preventDefault();
        e.stopPropagation();
        tlSelected = clip.id;
        const before = JSON.parse(JSON.stringify(tlClips));
        const origin = e.clientX;
        let moved = false;
        handle.setPointerCapture(e.pointerId);
        const move = ev => {
          const time = clip[edge] + (ev.clientX - origin) / zoom;
          try {
            const next = TL.resize(before, clip.id, edge, time, duration);
            const cur = next.find(c => c.id === clip.id);
            block.style.left = cur.start * zoom + 'px';
            block.style.width = Math.max(8, (cur.end - cur.start) * zoom) + 'px';
            document.getElementById('tlHint').textContent = `${asset ? asset.title : ''} ${tlClock(cur.start)}–${tlClock(cur.end)}；松开应用`;
            moved = true;
            handle.dataset.pending = JSON.stringify(cur);
          } catch (err) {}
        };
        const finish = () => {
          handle.onpointermove = null;
          handle.onpointerup = null;
          handle.onpointercancel = null;
          if (!moved) return;
          try {
            const cur = JSON.parse(handle.dataset.pending);
            const next = before.map(c => c.id === cur.id ? { ...c, start: cur.start, end: cur.end } : c);
            tlCommit(next, '片段已裁剪，可撤销');
          } catch {}
        };
        handle.onpointermove = move;
        handle.onpointerup = finish;
        handle.onpointercancel = finish;
      });
      block.append(handle);
    }
    track.append(block);
  }
  const playhead = document.createElement('i');
  playhead.className = 'tlPlayhead';
  playhead.style.left = (el.audio ? el.audio.currentTime : 0) * zoom + 'px';
  track.append(playhead);
  const gaps = TL.gaps(tlClips, duration);
  const selected = tlClips.find(c => c.id === tlSelected);
  const inspector = document.getElementById('tlInspector');
  if (inspector) {
    inspector.hidden = !selected;
    if (selected) {
      const asset = tlAssets.find(a => a.id === selected.assetId);
      document.getElementById('tlSelectedName').textContent = asset ? asset.title : '素材缺失';
      document.getElementById('tlSourceIn').value = selected.kind === 'image' || asset && asset.kind === 'image'
        ? '—'
        : Number(selected.sourceIn || 0).toFixed(2);
      document.getElementById('tlSourceOut').value = selected.kind === 'image' || asset && asset.kind === 'image'
        ? '—'
        : Number(selected.sourceOut || 0).toFixed(2);
      document.getElementById('tlSourceIn').disabled = !!(asset && asset.kind === 'image');
      document.getElementById('tlSourceOut').disabled = !!(asset && asset.kind === 'image');
    } else {
      tlHidePreview();
    }
  }
  document.getElementById('tlStatus').textContent = tlClips.length
    ? `${tlClips.length} 个片段${gaps.length ? ` · ${gaps.length} 处空白（黑场）` : ' · 已铺满'}`
    : '未启用，导出使用上面的单一背景';
  document.getElementById('btnTlUndo').disabled = !tlHistory.length;
  document.getElementById('btnTlRedo').disabled = !tlFuture.length;
  document.getElementById('btnTlSplit').disabled = !tlSelected;
  document.getElementById('btnTlDelete').disabled = !tlSelected;
}
function tlUpdatePlayhead() {
  const ph = document.querySelector('#tlTrack .tlPlayhead');
  if (!ph || !el.audio) return;
  const zoom = Number(document.getElementById('tlZoom').value) || 18;
  ph.style.left = el.audio.currentTime * zoom + 'px';
  const scroll = document.getElementById('tlScroll');
  const x = el.audio.currentTime * zoom;
  if (x < scroll.scrollLeft || x > scroll.scrollLeft + scroll.clientWidth - 30) scroll.scrollLeft = Math.max(0, x - 80);
}

document.getElementById('btnTlAdd').addEventListener('click', tlAddSelectedAsset);
document.getElementById('btnTlImport').addEventListener('click', () => document.getElementById('tlImportFile').click());
document.getElementById('tlImportFile').addEventListener('change', async e => {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;
  await tlUploadFiles(files);
  e.target.value = '';
});
if (fsTimelineEl) {
  const stop = e => { e.preventDefault(); e.stopPropagation(); };
  fsTimelineEl.addEventListener('dragenter', e => {
    if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
    stop(e); fsTimelineEl.classList.add('dragover');
  });
  fsTimelineEl.addEventListener('dragover', e => {
    if (!Array.from(e.dataTransfer.types || []).includes('Files')) return;
    stop(e); e.dataTransfer.dropEffect = 'copy';
  });
  fsTimelineEl.addEventListener('dragleave', e => {
    if (e.relatedTarget && fsTimelineEl.contains(e.relatedTarget)) return;
    fsTimelineEl.classList.remove('dragover');
  });
  fsTimelineEl.addEventListener('drop', async e => {
    stop(e);
    fsTimelineEl.classList.remove('dragover');
    const files = Array.from(e.dataTransfer.files || []).filter(f =>
      /^(video|image)\//.test(f.type) || /\.(mp4|mov|webm|mkv|m4v|jpe?g|png|webp|bmp)$/i.test(f.name));
    if (!files.length) return toast('请拖入视频或图片文件', 'err');
    await tlUploadFiles(files, { addToTimeline: true });
  });
}
document.getElementById('btnTlArrange').addEventListener('click', () => {
  const duration = tlDuration();
  if (!duration) return toast('先导入歌曲并识别', 'err');
  const assets = tlAssetList();
  if (!assets.length) return toast('先导入或领取素材', 'err');
  const mode = document.getElementById('tlArrangeMode').value;
  const interval = Number(document.getElementById('tlInterval').value) || 10;
  const next = TL.arrange(assets, duration, mode, interval, tlUuid);
  if (!next.length) return toast('素材太短或歌曲太短，无法排列', 'err');
  tlCommit(next, mode === 'equal'
    ? `已把 ${assets.length} 个素材均分到整首（每段约 ${(duration / assets.length).toFixed(1)} 秒）`
    : `已按每段 ${interval} 秒循环铺满，素材顺序轮换`);
});
document.getElementById('btnTlTile').addEventListener('click', () => {
  const duration = tlDuration();
  if (!duration) return toast('先导入歌曲并识别', 'err');
  const assets = tlAssetList();
  if (!assets.length) return toast('先导入或领取素材', 'err');
  const interval = Number(document.getElementById('tlInterval').value) || 10;
  const next = TL.arrange(assets, duration, 'fixed', interval, tlUuid);
  if (!next.length) return toast('无法铺满，请检查素材和歌曲时长', 'err');
  tlCommit(next, `已按每段 ${interval} 秒循环铺满，素材顺序轮换`);
});
document.getElementById('btnTlApplySource').addEventListener('click', () => {
  const clip = tlClips.find(c => c.id === tlSelected);
  if (!clip) return toast('先选中片段', 'err');
  const asset = tlAssets.find(a => a.id === clip.assetId);
  if (!asset) return toast('素材缺失，无法修改源范围', 'err');
  if (asset.kind === 'image') return toast('图片片段没有源视频入出点', 'err');
  const sourceIn = tlParseTime(document.getElementById('tlSourceIn').value);
  const sourceOut = tlParseTime(document.getElementById('tlSourceOut').value);
  if (!Number.isFinite(sourceIn) || !Number.isFinite(sourceOut)) return toast('请输入秒数或 0:12.5 格式', 'err');
  const next = tlClips.map(c => c.id === clip.id ? { ...c, sourceIn, sourceOut, sourceOffset: 0 } : c);
  tlCommit(next, `源视频范围已改为 ${sourceIn.toFixed(2)}–${sourceOut.toFixed(2)} 秒`);
});
document.getElementById('btnTlFill').addEventListener('click', () => {
  const asset = tlAssetList().find(a => a.id === document.getElementById('tlAsset').value);
  if (!asset) return toast('请选择素材', 'err');
  const duration = tlDuration();
  if (!duration) return toast('先导入歌曲并识别', 'err');
  const next = TL.fill(tlClips, asset, duration, tlUuid);
  tlCommit(next, `已用「${tlAssets.find(a => a.id === asset.id).title}」铺满全曲`);
});
document.getElementById('btnTlClear').addEventListener('click', () => { if (tlClips.length) tlCommit([], '时间轴已清空，导出恢复单一背景'); });
document.getElementById('btnTlSplit').addEventListener('click', () => {
  if (!tlSelected) return toast('先选中片段', 'err');
  const at = el.audio ? el.audio.currentTime : 0;
  try { tlCommit(TL.split(tlClips, tlSelected, at, tlUuid()), '已在播放头分割，可撤销'); }
  catch (e) { toast(e.message, 'err'); }
});
document.getElementById('btnTlDelete').addEventListener('click', () => {
  if (!tlSelected) return;
  tlCommit(tlClips.filter(c => c.id !== tlSelected), '片段已删除，可撤销');
  tlSelected = null;
});
document.getElementById('btnTlUndo').addEventListener('click', () => {
  if (!tlHistory.length) return;
  tlFuture.push(JSON.parse(JSON.stringify(tlClips)));
  tlClips = tlHistory.pop();
  tlSelected = null;
  renderTl();
  scheduleAutoSave();
});
document.getElementById('btnTlRedo').addEventListener('click', () => {
  if (!tlFuture.length) return;
  tlHistory.push(JSON.parse(JSON.stringify(tlClips)));
  tlClips = tlFuture.pop();
  tlSelected = null;
  renderTl();
  scheduleAutoSave();
});
document.getElementById('tlZoom').addEventListener('input', renderTl);
document.getElementById('btnTlFit').addEventListener('click', () => {
  const duration = tlDuration();
  const scroll = document.getElementById('tlScroll');
  if (!duration || !scroll) return toast('先导入歌曲并识别', 'err');
  const width = Math.max(300, scroll.clientWidth - 16);
  const zoom = Math.max(4, Math.min(80, width / duration));
  document.getElementById('tlZoom').value = String(Math.round(zoom * 10) / 10);
  renderTl();
  document.getElementById('tlHint').textContent = `已适配宽度：${zoom.toFixed(1)} px/秒`;
});
document.getElementById('tlScroll').addEventListener('scroll', () => {});
document.getElementById('tlTrack').addEventListener('click', e => {
  if (e.target.closest('.tlClip')) return;
  const track = e.currentTarget;
  const zoom = Number(document.getElementById('tlZoom').value) || 18;
  const x = e.clientX - track.getBoundingClientRect().left;
  if (el.audio && el.audio.src) el.audio.currentTime = Math.max(0, Math.min(tlDuration(), x / zoom));
});
if (el.audio) {
  el.audio.addEventListener('timeupdate', tlUpdatePlayhead);
  el.audio.addEventListener('loadedmetadata', renderTl);
  el.audio.addEventListener('durationchange', renderTl);
}
let tlLastDuration = -1;
setInterval(() => {
  if (document.hidden) return;
  const d = tlDuration();
  if (d !== tlLastDuration) { tlLastDuration = d; renderTl(); }
}, 500);
setTimeout(loadTlAssets, 300);

/* ---------- 现场跟随：Serato / Remote 当前曲目 → 匹配工程 / 补歌词 ---------- */
let liveFollowKey = '';
let liveFollowDismissed = '';
let liveFollowProjectId = null;
const liveRecognizeDone = new Set();

async function recognizeLiveTrack(key, opts = {}) {
  const meta = document.getElementById('liveFollowMeta');
  const fixBtn = document.getElementById('liveFollowFix');
  const loadBtn = document.getElementById('liveFollowLoad');
  const noFileBtn = document.getElementById('liveFollowNoFile');
  if (!key) return;
  fixBtn.disabled = true;
  fixBtn.textContent = '识别中…';
  fixBtn.hidden = false;
  if (meta && !opts.manual) meta.textContent = '缺歌词，正在读取唱盘文件识别…';
  try {
    const r = await api('/api/live/recognize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reuse: true, screen: !opts.manual, source: opts.manual ? 'manual' : 'auto' })
    });
    if (!r.ok) {
      if (r.code === 'insufficient-credits') {
        toast(r.error || '积分不足，请充值', 'err');
        openAccount();
      } else if (r.code === 'no-deck-file') {
        // 读盘曲目没有文件路径、本地也找不到音频 → 在「现场曲目」后面挂可点击的提示
        liveFollowNoFileKey = key;
        if (noFileBtn) noFileBtn.hidden = false;
        if (meta) meta.textContent = '没找到这首歌的音频文件 · 点「查看解决方法」';
        toast('没找到这首歌的音频文件：点曲名后面的黄色提示看解决方法', 'warn');
        fixBtn.textContent = '重试识别';
        loadBtn.hidden = true;
        return;
      } else if (r.code === 'track-not-ready') {
        toast(r.error || '还没有读取到有效曲目，请先加载并播放歌曲后重试', 'warn');
        if (meta) meta.textContent = '未读取到有效曲目 · 请先在 rekordbox 加载并播放歌曲';
        fixBtn.textContent = '重试识别';
        loadBtn.hidden = true;
        return;
      } else if (r.code === 'file-missing') {
        const input = document.getElementById('file');
        if (input) input.click();
        toast('没有读到唱盘文件，已打开文件选择；选中当前歌曲即可识别', 'info');
      } else {
        toast(r.error || '现场识别失败', 'err');
      }
      if (meta) meta.textContent = '缺歌词 · ' + (r.error || '识别失败，可重试');
      fixBtn.textContent = '重试识别';
      loadBtn.hidden = true;
      return;
    }
    if (noFileBtn) noFileBtn.hidden = true;
    liveFollowNoFileKey = '';
    if (r.credits) setAccountView({ ...(accountState || {}), credits: r.credits.balance });
    render(r);
    if (r.cached) toast('现场曲目命中缓存，本次不扣积分', 'ok');
    else toast(`现场识别完成${r.credits ? `，扣除 ${r.credits.cost} 积分` : ''}`, 'ok');
    if (meta) meta.textContent = `现场已出词${r.live && r.live.title ? '：' + r.live.title : ''}`;
    fixBtn.hidden = true;
    loadBtn.hidden = true;
  } catch (e) {
    if (meta) meta.textContent = '缺歌词 · ' + (e.message || '识别失败，可重试');
    fixBtn.textContent = '重试识别';
    toast(e.message || '现场识别失败', 'err');
  } finally {
    fixBtn.disabled = false;
    if (key !== liveFollowKey) fixBtn.textContent = '补歌词';
  }
}

/* ---------- 「没找到这首歌的音频文件」：制作台 liveFollow 条的可点击提示 + 解决方法弹窗 ---------- */
let liveFollowNoFileKey = '';
function openLiveNoFileHelp() {
  let m = document.getElementById('liveNoFileModal');
  if (!m) {
    m = document.createElement('div');
    m.id = 'liveNoFileModal';
    m.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55);padding:16px;';
    m.innerHTML = '<div role="dialog" aria-modal="true" style="max-width:640px;width:100%;max-height:88vh;overflow:auto;background:#131c2c;color:#e8eefc;border:1px solid #2c3d57;border-radius:12px;padding:18px 20px;font-size:13px;line-height:1.7;">'
      + '<div style="display:flex;justify-content:space-between;gap:8px;"><b style="font-size:16px;">没找到这首歌的音频文件</b><button type="button" data-nofile="close" style="border:0;background:none;color:#8b9ab8;font-size:20px;cursor:pointer;">×</button></div>'
      + '<p>读盘软件（Serato / rekordbox）只提供了<b>曲名和歌手</b>，没有提供<b>文件路径</b>；音术在 <b>歌曲库 / 桌面 / 下载 / 音乐</b> 目录里也没找到能对上的音频，所以暂时无法识别歌词。<b>不是识别功能坏了，是缺这首歌的音频文件。</b></p>'
      + '<p><b>解决方法 1：把音频加入歌曲库（推荐）</b></p><ol style="padding-left:18px;margin:4px 0;"><li>打开「歌曲库」→「歌曲库」页；</li><li>在「扫描目录」选音乐文件夹（如 D:\\Music），点「扫描目录」——文件夹位置会自动保存在本地，下次无需重复填写；</li><li>回到这里点「补歌词 / 重试识别」。</li></ol>'
      + '<p><b>解决方法 2：把音频放到常用目录</b></p><ol style="padding-left:18px;margin:4px 0;"><li>把音频文件（mp3 / wav / flac / m4a…）复制到 桌面 / 下载 / 音乐 文件夹；</li><li>回到这里点「补歌词 / 重试识别」；音术会按曲名/歌手 + 时长自动匹配。</li></ol>'
      + '<p style="color:#8b9ab8;">也可以在「歌曲库」里对这首歌手动点「识别」，或在当前歌曲下拉框里选择歌曲库中的同名歌曲。</p>'
      + '<div style="display:flex;justify-content:flex-end;gap:8px;"><button type="button" data-nofile="close" style="border:1px solid #2c3d57;background:#1b2940;color:#e8eefc;border-radius:8px;padding:6px 14px;cursor:pointer;">我知道了</button></div>'
      + '</div>';
    document.body.appendChild(m);
    m.addEventListener('click', e => {
      if (e.target === m || e.target.closest('[data-nofile="close"]')) m.style.display = 'none';
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && m && m.style.display !== 'none') m.style.display = 'none'; });
  }
  m.style.display = 'flex';
}
(function bindLiveNoFile() {
  const btn = document.getElementById('liveFollowNoFile');
  if (btn) btn.addEventListener('click', () => openLiveNoFileHelp());
})();

async function pollLiveFollow() {
  try {
    const r = await api('/api/live');
    const bar = document.getElementById('liveFollow');
    if (!bar) return;
    const s = (r && (r.serato || r)) || {};
    const remote = s.remote || {};
    if (!r || !r.ok || !(s.connected || remote.connected)) {
      bar.hidden = true;
      liveFollowKey = '';
      return;
    }
    const activeDeck = (s.deck && (s.deck.title || s.deck.artist)) ? s.deck : (remote.deck || {});
    const title = String(s.title || activeDeck.title || '').trim();
    const artist = String(s.artist || activeDeck.artist || '').trim();
    if (!title && !artist) { bar.hidden = true; return; }
    const key = `${title}|${artist}`;
    if (key === liveFollowDismissed) return;
    bar.hidden = false;
    document.getElementById('liveFollowTitle').textContent = title || '未命名曲目';
    if (key === liveFollowKey) return;
    liveFollowKey = key;
    // 换歌：上一首的「没找到音频文件」提示清掉
    liveFollowNoFileKey = '';
    { const nb = document.getElementById('liveFollowNoFile'); if (nb) nb.hidden = true; }
    const meta = document.getElementById('liveFollowMeta');
    const loadBtn = document.getElementById('liveFollowLoad');
    const fixBtn = document.getElementById('liveFollowFix');
    meta.textContent = `${artist || '未知歌手'} · 正在匹配歌词…`;
    loadBtn.hidden = true;
    fixBtn.hidden = true;
    try {
      const m = await api('/api/projects/match?title=' + encodeURIComponent(title) + '&artist=' + encodeURIComponent(artist));
      const p = m && m.project;
      if (p && p.id) {
        liveFollowProjectId = p.id;
        meta.textContent = `${artist || '未知歌手'} · 已匹配工程「${p.name}」`;
        loadBtn.hidden = false;
        loadBtn.textContent = (p.id === currentProjectId) ? '已在编辑' : '载入工程';
        loadBtn.disabled = p.id === currentProjectId;
        fixBtn.hidden = true;
      } else {
        liveFollowProjectId = null;
        loadBtn.hidden = true;
        fixBtn.hidden = false;
        fixBtn.textContent = '补歌词';
        fixBtn.disabled = false;
        const canAuto = !timeline || !currentAudioId;
        if (canAuto && !liveRecognizeDone.has(key)) {
          liveRecognizeDone.add(key);
          recognizeLiveTrack(key).catch(() => {});
        } else {
          meta.textContent = `${artist || '未知歌手'} · 缺歌词，点“补歌词”用当前唱盘识别`;
        }
      }
    } catch {
      meta.textContent = `${artist || '未知歌手'} · 匹配失败`;
    }
  } catch {
    // 服务短暂不可用时保持上一状态，不打断编辑
  }
}

document.getElementById('liveFollowLoad').addEventListener('click', async () => {
  if (!liveFollowProjectId) return;
  const id = liveFollowProjectId;
  const r = await openProjectById(id, { silent: true });
  if (r.ok) {
    toast(`已跟随现场曲目打开工程：${r.project.name}`, 'ok');
    const btn = document.getElementById('liveFollowLoad');
    btn.textContent = '已在编辑';
    btn.disabled = true;
  } else {
    toast(r.error || '打开工程失败', 'err');
  }
});
document.getElementById('liveFollowFix').addEventListener('click', () => {
  if (!liveFollowKey) return;
  recognizeLiveTrack(liveFollowKey, { manual: true });
});
document.getElementById('liveFollowClose').addEventListener('click', () => {
  liveFollowDismissed = liveFollowKey;
  document.getElementById('liveFollow').hidden = true;
});
setInterval(() => { if (!document.hidden) pollLiveFollow(); }, 4000);
setTimeout(pollLiveFollow, 1200);

// 识别历史 / 工程链接：/studio.html?project=<id> 直接打开
const startProjectId = new URLSearchParams(location.search).get('project');
if (startProjectId) setTimeout(() => openProjectById(startProjectId), 300);


/* ---------- 参考歌词校准 ---------- */
(function initReferenceCalibration() {
  const btn = document.getElementById('btnRefCalib');
  const dlg = document.getElementById('refModal');
  if (!btn || !dlg) return;
  const $r = id => document.getElementById(id);
  const setMsg = (text, isErr) => { const m = $r('refMsg'); if (m) { m.textContent = text; m.style.color = isErr ? '#fb7185' : ''; } };

  btn.addEventListener('click', async () => {
    if (!currentProjectId || !timeline) return toast('请先识别或导入一首歌', 'err');
    $r('refText').value = '';
    $r('refConfirm').checked = false;
    $r('refChanges').innerHTML = '';
    setMsg('');
    $r('refMeta').textContent = '正在读取当前工程的参考歌词记录…';
    try {
      const r = await api('/api/lyrics/reference?projectId=' + encodeURIComponent(currentProjectId));
      if (r.ok) {
        if (r.reference) {
          $r('refText').value = r.reference.text || '';
          $r('refConfirm').checked = true;
          $r('refMeta').textContent = '已绑定参考歌词（确认于 ' + new Date(r.reference.savedAt).toLocaleString() + '，' +
            (r.reference.text || '').split(/\r?\n/).filter(x => x.trim()).length + ' 行）。可修改后重新校准。';
          if (r.calibration) setMsg('上次校准：' + (r.calibration.stats ? `校字 ${r.calibration.stats.corrected} 处 · 拆分 ${r.calibration.stats.split} 处` : ''));
        } else {
          $r('refMeta').textContent = '当前歌曲还没有参考歌词。粘贴或输入参考歌词后，勾选确认即可校准。';
        }
      } else {
        $r('refMeta').textContent = r.error || '读取参考歌词记录失败';
      }
    } catch (e) {
      $r('refMeta').textContent = '读取参考歌词记录失败：' + e.message;
    }
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  });

  $r('btnRefClose').addEventListener('click', () => { if (dlg.open) dlg.close(); else dlg.removeAttribute('open'); });

  $r('btnRefApply').addEventListener('click', async () => {
    const text = $r('refText').value.trim();
    if (!text) return setMsg('请先粘贴参考歌词', true);
    if (!$r('refConfirm').checked) return setMsg('请勾选“确认这是当前歌曲的参考歌词”', true);
    const applyBtn = $r('btnRefApply');
    applyBtn.disabled = true;
    setMsg('正在校准…');
    $r('refChanges').innerHTML = '';
    try {
      const r = await api('/api/lyrics/reference/calibrate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: currentProjectId, text, confirmed: true, apply: true })
      });
      if (!r.ok) throw new Error(r.error || '校准失败');
      timeline = r.timeline;
      syncModelFromTimeline();
      offsetMs = 0;
      undoStack = []; redoStack = [];
      renderLines();
      stageTimeline();
      buildScrubMarks();
      updateHistoryUI();
      el.resSummary.textContent = `${timeline.lineCount} 行歌词 · ${fmtMsAsClock(timeline.durationMs)}`;
      el.resMeta.textContent = (el.resMeta.textContent || '').replace(/\d+ 个字词/, timeline.tokenCount + ' 个字词');
      if (lastResult) lastResult.timeline = timeline;
      setMsg(r.message || '校准完成');
      const rows = (r.changes || []).slice(0, 60).map(c => {
        if (c.kind === 'split') return `<div style="padding:4px 0;border-bottom:1px solid rgba(255,255,255,.06)">✂ 拆分：${escapeHtml(c.before)} → <b>${escapeHtml((c.after || []).join(' / '))}</b></div>`;
        return `<div style="padding:4px 0;border-bottom:1px solid rgba(255,255,255,.06)">${c.kind === 'format' ? '标点' : '校字'}：${escapeHtml(c.before)} → <b>${escapeHtml(c.after)}</b></div>`;
      }).join('');
      const stat = r.stats ? `<div class="muted" style="margin-bottom:6px">匹配 ${r.stats.matched} 句 · 校字 ${r.stats.corrected} 处 · 拆分 ${r.stats.split} 处 · 未匹配参考 ${r.stats.unmatched} 句 · 当前共 ${r.stats.totalSegments} 句</div>` : '';
      $r('refChanges').innerHTML = stat + (rows || '<div class="muted">识别文本与参考歌词一致，无需修改。</div>');
      scheduleAutoSave();
    } catch (e) {
      setMsg('校准失败：' + e.message, true);
    } finally { applyBtn.disabled = false; }
  });
})();
