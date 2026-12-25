'use strict';
/**
 * 云端服务客户端（bendi.com / 音术 Super DJ Mix 端侧 API）
 *
 * 职责：
 *  - 读取 data/cloud-config.json（云端地址、租户 aid、模式）
 *  - 代理登录并把云端 Token 保存到 data/cloud-session.json（不暴露给本地页面）
 *  - 通过 Authorization: Bearer <token> 调用 /api/yinshu/*
 *  - 解析云端统一信封 {code,msg,data}
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_BASE_URL = 'https://admin.superdjmix.com';
const DEFAULT_AID = 48;

let APP_VERSION = '0.0.0';
try { APP_VERSION = String(require('../package.json').version || APP_VERSION); } catch (e) { /* 保持默认值 */ }

class CloudError extends Error {
  constructor(message, code, data, httpStatus) {
    super(message || '云端请求失败');
    this.name = 'CloudError';
    this.code = code || 500;
    this.data = data == null ? null : data;
    this.httpStatus = httpStatus || 0;
  }
}

function normalizeBaseUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  s = s.replace(/\/+$/, '');
  s = s.replace(/\/api$/i, '');
  return s;
}

function makeCloud(dataDir, opts = {}) {
  const dir = path.resolve(dataDir || path.join(__dirname, '..', 'data'));
  const CONFIG_FILE = path.join(dir, 'cloud-config.json');
  const SESSION_FILE = path.join(dir, 'cloud-session.json');
  const fetchFn = opts.fetch || global.fetch;
  let accountCache = { at: 0, key: '', data: null };
  let accountInflight = null;
  function sessionCacheKey(s) {
    if (!s || !s.token) return '';
    return `${Number(s.mid) || 0}:${String(s.token).slice(-16)}`;
  }
  function invalidateAccountCache() {
    accountCache = { at: 0, key: '', data: null };
    accountInflight = null;
  }

  function ensureDir() {
    fs.mkdirSync(dir, { recursive: true });
  }

  function defaults() {
    return {
      mode: 'cloud',
      baseUrl: DEFAULT_BASE_URL,
      aid: DEFAULT_AID,
      deviceUuid: crypto.randomUUID(),
      deviceName: '音术 Super DJ Mix 现场主机',
      autoSync: true
    };
  }

  function readConfig() {
    const d = defaults();
    try {
      const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      if (raw && typeof raw === 'object') {
        Object.assign(d, raw);
      }
    } catch (e) { /* 无配置文件时使用默认值 */ }
    if (process.env.YINSHU_CLOUD_URL) d.baseUrl = process.env.YINSHU_CLOUD_URL;
    if (process.env.YINSHU_CLOUD_AID) d.aid = Number(process.env.YINSHU_CLOUD_AID) || d.aid;
    if (process.env.YINSHU_CLOUD_MODE) d.mode = process.env.YINSHU_CLOUD_MODE;
    d.baseUrl = normalizeBaseUrl(d.baseUrl) || DEFAULT_BASE_URL;
    d.aid = Number(d.aid) > 0 ? Math.floor(Number(d.aid)) : DEFAULT_AID;
    if (!['local', 'cloud'].includes(d.mode)) d.mode = 'cloud';
    if (!d.deviceUuid) d.deviceUuid = crypto.randomUUID();
    d.deviceName = String(d.deviceName || '音术 Super DJ Mix 现场主机').slice(0, 80);
    d.autoSync = d.autoSync !== false;
    return d;
  }

  function writeConfig(patch = {}) {
    ensureDir();
    const cur = readConfig();
    const next = { ...cur };
    if (patch.mode !== undefined) {
      if (!['local', 'cloud'].includes(patch.mode)) throw new Error('不支持的模式，仅支持 local / cloud');
      next.mode = patch.mode;
    }
    if (patch.baseUrl !== undefined) next.baseUrl = normalizeBaseUrl(patch.baseUrl);
    if (patch.aid !== undefined) {
      const aid = Number(patch.aid);
      if (!Number.isFinite(aid) || aid < 0) throw new Error('aid 必须是非负整数');
      next.aid = Math.floor(aid);
    }
    if (patch.deviceName !== undefined) next.deviceName = String(patch.deviceName || '').slice(0, 80);
    if (patch.autoSync !== undefined) next.autoSync = !!patch.autoSync;
    if (!next.deviceUuid) next.deviceUuid = crypto.randomUUID();
    const tmp = CONFIG_FILE + '.' + crypto.randomUUID().slice(0, 8) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, CONFIG_FILE);
    return next;
  }

  function readSession() {
    try {
      const s = JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
      if (s && s.token) return s;
    } catch (e) { /* 未登录 */ }
    return null;
  }

  function writeSession(session) {
    ensureDir();
    const tmp = SESSION_FILE + '.' + crypto.randomUUID().slice(0, 8) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(session, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, SESSION_FILE);
    invalidateAccountCache();
    return session;
  }

  function clearSession() {
    try { fs.unlinkSync(SESSION_FILE); } catch (e) { /* ignore */ }
    invalidateAccountCache();
  }

  function baseApiUrl(cfg) {
    if (!cfg.baseUrl) throw new CloudError('尚未配置云端服务地址', 'cloud-not-configured', null, 0);
    return cfg.baseUrl;
  }

  async function request(method, apiPath, options = {}) {
    const cfg = readConfig();
    const base = baseApiUrl(cfg);
    const s = readSession();
    const token = options.token !== undefined ? options.token : (s && s.token);
    const qs = new URLSearchParams();
    if (options.query && typeof options.query === 'object') {
      for (const [k, v] of Object.entries(options.query)) {
        if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
      }
    }
    if (options.needAid !== false && !token && cfg.aid > 0 && !qs.has('aid')) qs.set('aid', String(cfg.aid));
    const q = qs.toString();
    const url = `${base}/api/${String(apiPath || '').replace(/^\/+/, '')}${q ? '?' + q : ''}`;
    const headers = {
      Accept: 'application/json',
      'X-Yinshu-Device': cfg.deviceUuid,
      'X-Yinshu-App-Version': APP_VERSION
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    let body;
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    const ctrl = new AbortController();
    const timeoutMs = Number(options.timeoutMs) || 12000;
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let resp;
    try {
      if (typeof fetchFn !== 'function') throw new CloudError('当前 Node 环境不支持 fetch', 'fetch-unavailable');
      resp = await fetchFn(url, { method: method || 'GET', headers, body, signal: ctrl.signal });
    } catch (e) {
      if (e && e.name === 'AbortError') throw new CloudError('云端请求超时', 'cloud-timeout', null, 0);
      if (e instanceof CloudError) throw e;
      throw new CloudError('无法连接云端服务：' + (e && e.message ? e.message : '网络错误'), 'cloud-network', null, 0);
    } finally {
      clearTimeout(timer);
    }
    let payload;
    try { payload = await resp.json(); } catch (e) { payload = null; }
    if (!payload || typeof payload !== 'object') {
      throw new CloudError('云端返回格式异常', 'cloud-bad-response', null, resp.status);
    }
    if (!resp.ok || Number(payload.code) !== 200) {
      const code = Number(payload.code) || resp.status || 500;
      const err = new CloudError(payload.msg || payload.error || '云端请求失败', code, payload.data, resp.status);
      if (code === 401 || resp.status === 401) {
        // 仅令牌失效（401）时清理会话；402 积分不足不是登录失效，不能把用户踢下线
        const cur = readSession();
        if (cur && cur.token === token) clearSession();
      }
      throw err;
    }
    return payload.data == null ? {} : payload.data;
  }

  function mapAccount(data) {
    const a = (data && data.account) || {};
    const u = (data && data.userinfo) || {};
    const cfg = (data && data.config) || {};
    const ledger = Array.isArray(a.ledger) ? a.ledger.map(x => ({
      id: String(x.id || ''),
      at: Number(x.at) || 0,
      type: String(x.type || ''),
      amount: Number(x.amount) || 0,
      balance: Number(x.balance) || 0,
      note: String(x.note || '')
    })) : [];
    const packages = Array.isArray(a.packages) ? a.packages : [];
    return {
      loggedIn: true,
      mock: false,
      cloud: true,
      id: String(a.id || u.id || ''),
      nickname: String(a.nickname || u.nickname || '音术 Super DJ Mix用户'),
      avatar: String(a.avatar || u.avatar || ''),
      avatarChar: String(a.avatar_char || (a.nickname || u.nickname || '音').slice(0, 1)),
      phone: String(a.phone || u.phone || ''),
      plan: a.plan || { name: '普通用户', expiresAt: '' },
      credits: Number(a.credits) || 0,
      frozen: Number(a.frozen) || 0,
      totalRecharged: Number(a.totalRecharged) || 0,
      totalSpent: Number(a.totalSpent) || 0,
      recognizeCount: Number(a.recognizeCount) || 0,
      costPerMinute: Number(a.costPerMinute || cfg.credit_per_minute) || 1,
      createdAt: Number(a.createdAt) || 0,
      ledger,
      packages,
      config: cfg,
      inviteCode: String(a.inviteCode || a.invite_code || ''),
      invitedCount: Number(a.invitedCount || a.invited_count) || 0,
      inviteRewardTotal: Number(a.inviteRewardTotal || a.invite_reward_total) || 0,
      inviteRewardRate: Number(a.inviteRewardRate || a.invite_reward_rate) || 0,
      mid: Number(u.mid || a.mid || 0) || 0,
      aid: Number(u.aid || 0) || 0
    };
  }

  async function fetchAccount(options = {}) {
    const force = !!options.force;
    const maxAgeMs = Math.max(0, Number(options.maxAgeMs) || 0);
    const session = readSession();
    const key = sessionCacheKey(session);
    if (!force && maxAgeMs > 0 && accountCache.data && accountCache.key === key && Date.now() - accountCache.at <= maxAgeMs) {
      return accountCache.data;
    }
    if (!force && accountInflight && accountInflight.key === key) {
      return accountInflight.promise;
    }
    const p = (async () => {
      const data = await request('GET', 'yinshu/account/index');
      const acc = mapAccount(data);
      const s = readSession();
      if (s) {
        s.account = acc;
        s.userinfo = data.userinfo || s.userinfo || null;
        s.syncedAt = Date.now();
        s.aid = acc.aid || s.aid;
        writeSession(s);
      }
      const result = { account: acc, config: data.config || {}, userinfo: data.userinfo || {} };
      accountCache = { at: Date.now(), key: sessionCacheKey(readSession()) || key, data: result };
      return result;
    })();
    if (force) return p;
    accountInflight = { key, promise: p };
    try {
      return await p;
    } finally {
      if (accountInflight && accountInflight.promise === p) accountInflight = null;
    }
  }

  async function login(username, password) {
    const cfg = readConfig();
    if (!cfg.baseUrl) throw new CloudError('尚未配置云端服务地址', 'cloud-not-configured');
    const uname = String(username || '').trim();
    const pwd = String(password || '');
    if (!uname || !pwd) throw new CloudError('请输入账号和密码', 400);
    const data = await request('POST', 'common/Login/pwdLogin', {
      token: null,
      body: { username: uname, password: pwd, aid: cfg.aid || undefined },
      query: { aid: cfg.aid || undefined }
    });
    const token = data && data.token;
    const userinfo = (data && data.userinfo) || {};
    if (!token) throw new CloudError('云端未返回登录令牌', 'bad-login-response');
    const session = writeSession({
      token,
      mid: Number(userinfo.id) || 0,
      aid: Number(userinfo.aid) || cfg.aid || 0,
      userinfo,
      savedAt: Date.now()
    });
    let account = null;
    try {
      const r = await fetchAccount();
      account = r.account;
    } catch (e) {
      // 登录已成功，账号详情拉取失败不回滚会话
      session.account = null;
      writeSession(session);
    }
    return { account, session };
  }

  async function register(payload) {
    const cfg = readConfig();
    if (!cfg.baseUrl) throw new CloudError('尚未配置云端服务地址', 'cloud-not-configured');
    const body = {
      username: String((payload && payload.username) || '').trim(),
      password: String((payload && payload.password) || ''),
      passwordConfirm: String((payload && payload.passwordConfirm != null ? payload.passwordConfirm : (payload && payload.password)) || ''),
      nickname: String((payload && payload.nickname) || '').trim(),
      invite_code: String((payload && payload.invite_code) || '').trim().toUpperCase(),
      aid: cfg.aid || undefined
    };
    if (!body.username || !body.password) throw new CloudError('请输入用户名和密码', 400);
    const data = await request('POST', 'yinshu/account/register', {
      token: null,
      body,
      query: { aid: cfg.aid || undefined }
    });
    const token = data && data.token;
    const userinfo = (data && data.userinfo) || {};
    if (!token) throw new CloudError('云端未返回登录令牌', 'bad-register-response');
    const session = writeSession({
      token,
      mid: Number(userinfo.id) || 0,
      aid: Number(userinfo.aid) || cfg.aid || 0,
      userinfo,
      savedAt: Date.now()
    });
    let account = null;
    try {
      const r = await fetchAccount();
      account = r.account;
    } catch (e) {
      session.account = null;
      writeSession(session);
    }
    return { account, session, invite_code: data.invite_code || '', register_type: data.register_type || '' };
  }

  /**
   * multipart 上传本地文件到云端（当前用于 ASR 公网 URL 中转）
   * 返回云端响应 data（如 { url, name, size }）
   */
  async function uploadFile(apiPath, filePath, options = {}) {
    const cfg = readConfig();
    const base = baseApiUrl(cfg);
    const s = readSession();
    const token = options.token !== undefined ? options.token : (s && s.token);
    if (!token) throw new CloudError('请先登录云端账号', 401);
    let buf;
    try { buf = await fs.promises.readFile(filePath); } catch (e) {
      throw new CloudError('读取待上传文件失败：' + (e && e.message ? e.message : '未知错误'), 'upload-read-failed');
    }
    const ext = path.extname(filePath || '').toLowerCase();
    const mime = options.mime || ({ '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.aac': 'audio/aac' }[ext] || 'application/octet-stream');
    const form = new FormData();
    form.append(options.field || 'file', new Blob([buf], { type: mime }), options.filename || path.basename(filePath));
    if (options.fields && typeof options.fields === 'object') {
      // 允许附带业务字段（如 device_uuid / app_version / platform / note），避免服务端登记时缺上下文
      const blocked = new Set(['token', 'authorization']);
      for (const [key, value] of Object.entries(options.fields)) {
        if (blocked.has(key) || value === undefined || value === null) continue;
        form.append(key, String(value).slice(0, 2000));
      }
    }
    const url = `${base}/api/${String(apiPath || '').replace(/^\/+/, '')}`;
    const headers = {
      Accept: 'application/json',
      'X-Yinshu-Device': cfg.deviceUuid,
      'X-Yinshu-App-Version': APP_VERSION,
      Authorization: `Bearer ${token}`
    };
    const timeoutMs = Number(options.timeoutMs) || 180000;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let resp;
    try {
      resp = await fetchFn(url, { method: 'POST', headers, body: form, signal: ctrl.signal });
    } catch (e) {
      if (e && e.name === 'AbortError') throw new CloudError('上传云端超时', 'cloud-timeout', null, 0);
      throw new CloudError('上传云端失败：' + (e && e.message ? e.message : '网络错误'), 'cloud-network', null, 0);
    } finally {
      clearTimeout(timer);
    }
    let payload = null;
    try { payload = await resp.json(); } catch (e) { payload = null; }
    if (!payload || typeof payload !== 'object') throw new CloudError('云端返回格式异常', 'cloud-bad-response', null, resp.status);
    if (!resp.ok || Number(payload.code) !== 200) {
      const code = Number(payload.code) || resp.status || 500;
      const err = new CloudError(payload.msg || payload.error || '上传失败', code, payload.data, resp.status);
      if (code === 401 || resp.status === 401) {
        const cur = readSession();
        if (cur && cur.token === token) clearSession();
      }
      throw err;
    }
    return payload.data == null ? {} : payload.data;
  }

  let publicPackagesCache = [];

  async function fetchPublicPackages(force) {
    if (!force && publicPackagesCache.length) return publicPackagesCache;
    const cfg = readConfig();
    if (!cfg.baseUrl) return publicPackagesCache;
    try {
      const data = await request('GET', 'yinshu/config/index', {
        token: null, needAid: false, query: { aid: cfg.aid || undefined }, timeoutMs: 5000
      });
      const list = data && Array.isArray(data.packages) ? data.packages : [];
      if (list.length) publicPackagesCache = list;
    } catch (e) {
      // 云端暂时不可达时沿用最近一次套餐缓存
    }
    return publicPackagesCache;
  }

  async function probe() {
    const cfg = readConfig();
    if (!cfg.baseUrl) return { connected: false, error: '尚未配置云端服务地址', code: 'cloud-not-configured' };
    try {
      const data = await request('GET', 'yinshu/config/index', { token: null, needAid: false, query: { aid: cfg.aid || undefined }, timeoutMs: 5000 });
      const list = data && Array.isArray(data.packages) ? data.packages : [];
      if (list.length) publicPackagesCache = list;
      const pubCfg = data && data.config ? data.config : {};
      publicConfigCache = { value: pubCfg, at: Date.now(), aid: cfg.aid || 0 };
      return {
        connected: true,
        config: pubCfg,
        packages: list,
        serverTime: Number(data && data.server_time) || 0
      };
    } catch (e) {
      return { connected: false, error: e.message || '无法连接云端', code: e.code || 'cloud-network' };
    }
  }

  let publicConfigCache = { value: null, at: 0, aid: -1 };
  /** 读取云端公开配置（客服信息 / 投屏购买二维码 / 客户端开关），60 秒缓存 */
  async function fetchPublicConfig(force) {
    const cfg = readConfig();
    if (!cfg.baseUrl) return {};
    const aid = Number(cfg.aid) || 0;
    if (!force && publicConfigCache.value && publicConfigCache.aid === aid && Date.now() - publicConfigCache.at < 60000) {
      return publicConfigCache.value;
    }
    try {
      const data = await request('GET', 'yinshu/config/index', { token: null, needAid: false, query: { aid: aid || undefined }, timeoutMs: 4000 });
      const value = data && data.config ? data.config : {};
      publicConfigCache = { value, at: Date.now(), aid };
      return value;
    } catch (e) {
      return publicConfigCache.value || {};
    }
  }

  function status() {
    const cfg = readConfig();
    const s = readSession();
    return {
      mode: cfg.mode,
      configured: !!cfg.baseUrl,
      baseUrl: cfg.baseUrl,
      aid: cfg.aid,
      deviceUuid: cfg.deviceUuid,
      deviceName: cfg.deviceName,
      autoSync: cfg.autoSync,
      loggedIn: !!(s && s.token),
      mid: s ? Number(s.mid) || 0 : 0,
      account: s && s.account ? s.account : null,
      userinfo: s && s.userinfo ? s.userinfo : null,
      syncedAt: s ? Number(s.syncedAt || s.savedAt || 0) : 0
    };
  }

  async function getStatus(refresh) {
    let st = status();
    let probeResult = null;
    if (refresh) {
      const accountPromise = st.loggedIn
        ? fetchAccount({ maxAgeMs: 5000 }).then(r => ({ ok: true, account: r.account })).catch(e => ({ ok: false, error: e }))
        : Promise.resolve(null);
      probeResult = await probe();
      const accResult = await accountPromise;
      // 刷新后重新读取会话状态：令牌 401 时 request() 会清理会话，避免仍返回 loggedIn:true
      st = { ...status() };
      if (accResult && accResult.ok) {
        st = { ...st, account: accResult.account };
      } else if (accResult && !accResult.ok) {
        probeResult.accountError = (accResult.error && accResult.error.message) || '账号同步失败';
      }
    }
    return { ...st, connected: probeResult ? probeResult.connected : (st.configured ? null : false), error: probeResult ? probeResult.error || '' : '' };
  }

  return {
    CONFIG_FILE,
    SESSION_FILE,
    readConfig,
    writeConfig,
    status,
    getStatus,
    probe,
    fetchPublicPackages,
    fetchPublicConfig,
    request,
    uploadFile,
    login,
    register,
    logout: clearSession,
    fetchAccount,
    invalidateAccount: invalidateAccountCache,
    readSession,
    clearSession,
    mapAccount,
    CloudError
  };
}

module.exports = { makeCloud, CloudError, normalizeBaseUrl, DEFAULT_BASE_URL, DEFAULT_AID };