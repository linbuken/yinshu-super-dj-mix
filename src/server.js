'use strict';
/**
 * 本地 HTTP 服务：只监听 127.0.0.1，校验 Host 头（防 DNS rebinding）
 * 提供：
 *   GET  /              前端页面
 *   GET  /api/status    运行状态（账号、模型、ffmpeg、编码器）
 *   GET  /api/account   调试账号与积分
 *   POST /api/account/recharge 云端充值下单（微信 Native 支付）
 *   POST /api/account/reset    重置调试账号
 *   POST /api/config    保存模型/语言
 *   POST /api/recognize 识别（multipart 上传音频，本地 Mock）→ 返回 JSON
 */
// 必须在其它模块 require 之前加载：macOS 下降级探针/ffmpeg/ASR 等子进程优先级
require('./child-priority');

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const QRCode = require('qrcode');
const { execFile } = require('node:child_process');
const { URL } = require('node:url');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const config = require('./config');
const audio = require('./audio');
const audioAnalysis = require('./audio-analysis');
const asr = require('./asr');
const { buildTimeline, normalizeEdited } = require('./timeline');
const exporter = require('./export');
const lyricsParse = require('./lyrics-parse');
const { makeStore } = require('./project');
const { makeStore: makeAccountStore } = require('./account');
const { makeStore: makeMaterialStore } = require('./materials');
const materialMedia = require('./material-media');
const { createBridge: createSeratoBridge } = require('./serato');
const { describeSeratoConnection: describeSeratoConnectionBase } = require('./serato-connection');
const { createBridge: createRekordboxBridge, probeInfo: rekordboxProbeInfo } = require('./rekordbox');
const { isSystemNotice } = require('./rekordbox-mac');
const { makeStore: makeLibraryStore } = require('./library');
const externalDrives = require('./external-drives');
const { readAudioTags } = require('./audio-tags');
const { makeConverter } = require('./convert');
const { makeMedley } = require('./medley');
const { makeSeparator } = require('./separate');
const { mergeTimelines, toLrc } = require('./medley-lyrics');
const { syncLiveLyrics } = require('./live-lyrics-bridge');
const { makeScreen } = require('./screen');
const { makeTrackBindings, keyForPath: trackKeyForPath, keyForTrack: trackKeyForTrack } = require('./track-bindings');
const { makeLiveOffsets } = require('./live-offsets');
const { createRekordboxLibrary } = require('./rekordbox-library');
const { createSeratoLibrary } = require('./serato-library');
const prepQueueStore = require('./prep-queue-store');
const { makeFeedbackStore } = require('./feedback');
const { makeDeviceStore } = require('./device');
const { makeCastStore } = require('./cast');
const { makeHls } = require('./hls');
const { matchProject, normalize: normTrackText, durationsCompatible, projectDurationMs } = require('./track-match');
const { makeSetlist } = require('./setlist');
const { makeSeratoRemote } = require('./serato-remote');
const { makePerformance } = require('./performance');
const { makeSongbook } = require('./songbook');
const { makeCloud, DEFAULT_BASE_URL } = require('./cloud');
const { pickNative } = require('./native-picker');
const asrAdapter = require('./asr-adapter');
const { createRecognitionService, normalizeServerTimeline } = require('./recognition-service');
const { zipStore } = require('./zip');
const { makeCache } = require('./cache');
const { createRecognitionMetrics } = require('./recognition-metrics');
const { buildHealthSnapshot } = require('./live-health');
const { analyzeTimeline, applyEdits: applyLyricReviewEdits } = require('./lyrics-review');
const { normalizeSettings: normalizeRequestGovernance, reviewRequests } = require('./request-governance');
const hotkeys = require('./hotkeys');
const { makeHistory } = require('./recognition-history');
const auth = require('./auth');
const encoders = require('./encoders');
const djExport = require('./dj-export');
const lyricReference = require('./lyric-reference');
const waveform = require('./waveform');
const fyv = require('./fyv');
const heic = require('./heic');
const { parseMultipart: parseMultipartStream } = require('./multipart');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const TMP = path.join(config.DATA_DIR, 'tmp');
fs.mkdirSync(TMP, { recursive: true });

/* ── 客服信息（微信 / 邮箱 / 二维码），可在「在线客服」页面自行设置 ── */
const SUPPORT_FILE = path.join(config.DATA_DIR, 'support-info.json');
const SUPPORT_QR_FILE = path.join(config.DATA_DIR, 'support-qr.png');
const DEFAULT_SUPPORT = {
  name: '音术 Super DJ Mix 客服', wechat: 'yinshu-dj', email: 'support@yinshu.local',
  phone: '', hours: '每天 10:00–23:00', note: '请附上诊断包与问题截图，便于快速定位', qr: ''
};
function readSupportInfo() {
  try {
    const j = JSON.parse(fs.readFileSync(SUPPORT_FILE, 'utf8'));
    const out = { ...DEFAULT_SUPPORT };
    for (const k of ['name', 'wechat', 'email', 'phone', 'hours', 'note']) {
      if (typeof j[k] === 'string') out[k] = j[k].slice(0, 160);
    }
    // qr 存的是 dataURL（体积小，前端直接用）
    if (typeof j.qr === 'string' && /^data:image\//.test(j.qr) && j.qr.length < 900 * 1024) out.qr = j.qr;
    return out;
  } catch { return { ...DEFAULT_SUPPORT }; }
}
function writeSupportInfo(patch) {  const cur = readSupportInfo();
  const next = { ...cur };
  for (const k of ['name', 'wechat', 'email', 'phone', 'hours', 'note']) {
    if (patch && typeof patch[k] === 'string') next[k] = patch[k].trim().slice(0, 160);
  }
  if (patch && typeof patch.qr === 'string') {
    if (!patch.qr) next.qr = '';
    else if (/^data:image\/(png|jpe?g|webp);base64,/i.test(patch.qr) && patch.qr.length < 900 * 1024) next.qr = patch.qr;
    else throw new Error('二维码图片格式不支持（请用 PNG/JPG，且小于 600KB）');
  }
  const tmp = SUPPORT_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, SUPPORT_FILE);
  return next;
}

/* ── 中控热键配置（本地持久化，支持默认 / rekordbox 风格 / 自定义） ── */
const HOTKEYS_FILE = path.join(config.DATA_DIR, 'control-hotkeys.json');
function readHotkeysConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(HOTKEYS_FILE, 'utf8'));
    return hotkeys.resolveConfig(raw);
  } catch { return hotkeys.resolveConfig({ preset: 'rekordbox' }); }
}
function saveHotkeysConfig(patch) {
  let next;
  if (patch && patch.reset) {
    next = hotkeys.resolveConfig({ preset: patch.preset || 'rekordbox' });
  } else {
    next = hotkeys.resolveConfig({ ...(patch || {}), updatedAt: Date.now() });
  }
  try {
    fs.mkdirSync(path.dirname(HOTKEYS_FILE), { recursive: true });
    const tmp = HOTKEYS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
    fs.renameSync(tmp, HOTKEYS_FILE);
  } catch (e) { console.warn('[hotkeys] 保存失败:', e && e.message); }
  return next;
}

/* ── 点歌审核与互动队列治理配置（本地持久化） ── */
const REQUEST_GOVERNANCE_FILE = path.join(config.DATA_DIR, 'request-governance.json');
function readRequestGovernance() {
  try {
    const raw = JSON.parse(fs.readFileSync(REQUEST_GOVERNANCE_FILE, 'utf8'));
    return normalizeRequestGovernance(raw);
  } catch { return normalizeRequestGovernance({}); }
}
function saveRequestGovernance(patch) {
  const next = normalizeRequestGovernance({ ...readRequestGovernance(), ...(patch && typeof patch === 'object' ? patch : {}) });
  try {
    fs.mkdirSync(path.dirname(REQUEST_GOVERNANCE_FILE), { recursive: true });
    const tmp = REQUEST_GOVERNANCE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
    fs.renameSync(tmp, REQUEST_GOVERNANCE_FILE);
  } catch (e) { console.warn('[governance] 保存失败:', e && e.message); }
  return next;
}

/* ── 礼物 / 点歌 定价（本地保存；平台分成比例由云端后台配置下发） ── */
const PRICING_FILE = path.join(config.DATA_DIR, 'interaction-pricing.json');
const MIN_INTERACTION_PRICE = 1;
const DEFAULT_PRICING = {
  currency: '¥',
  minPrice: MIN_INTERACTION_PRICE,
  songPrice: MIN_INTERACTION_PRICE, // 单首点歌价格，最低 1 元
  giftPrices: {},        // { giftId: price }，每款礼物最低 1 元
  giftRevenueShare: 30,  // 礼物平台抽成百分比（0-100），其余结算给 DJ
  songRevenueShare: 30,  // 点歌平台抽成百分比（0-100），其余结算给 DJ
  revenueShare: 30,      // 兼容旧字段：等同 giftRevenueShare
  enabled: { gift: true, song: true }
};
function sanitizeCurrency(v) {
  const s = typeof v === 'string' ? v.trim().slice(0, 4) : '';
  return /^[^\d\s]{1,4}$/.test(s) ? s : DEFAULT_PRICING.currency;
}
function sanitizeShare(v, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(100, Math.max(0, Math.round(n * 100) / 100));
}
function persistPricing(next) {
  const tmp = PRICING_FILE + '.tmp';
  fs.mkdirSync(path.dirname(PRICING_FILE), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, PRICING_FILE);
  return next;
}
function readPricing() {
  try {
    const j = JSON.parse(fs.readFileSync(PRICING_FILE, 'utf8'));
    const giftShare = sanitizeShare(j.giftRevenueShare != null ? j.giftRevenueShare : j.revenueShare, DEFAULT_PRICING.giftRevenueShare);
    const songShare = sanitizeShare(j.songRevenueShare != null ? j.songRevenueShare : j.revenueShare, giftShare);
    const out = {
      ...DEFAULT_PRICING,
      giftPrices: {},
      enabled: { ...DEFAULT_PRICING.enabled, ...(j.enabled || {}) },
      giftRevenueShare: giftShare,
      songRevenueShare: songShare,
      revenueShare: giftShare
    };
    out.songPrice = Math.max(MIN_INTERACTION_PRICE, Number(j.songPrice) || 0);
    if (typeof j.currency === 'string') out.currency = sanitizeCurrency(j.currency);
    const gp = {};
    for (const [k, v] of Object.entries(j.giftPrices || {})) {
      const n = Number(v);
      if (String(k) && Number.isFinite(n) && n > 0) gp[String(k).slice(0, 60)] = Math.max(MIN_INTERACTION_PRICE, Math.round(n * 100) / 100);
    }
    out.giftPrices = gp;
    return out;
  } catch {
    return {
      ...DEFAULT_PRICING,
      giftPrices: {},
      enabled: { ...DEFAULT_PRICING.enabled }
    };
  }
}
function writePricing(patch) {
  const cur = readPricing();
  const next = { ...cur, giftPrices: { ...cur.giftPrices }, enabled: { ...cur.enabled } };
  // 平台抽成与币种由后台配置下发，DJ 端保存定价时一律原样保留，不接受修改
  if (patch && patch.songPrice != null) {
    const n = Number(patch.songPrice);
    if (!Number.isFinite(n) || n < MIN_INTERACTION_PRICE) throw new Error(`点歌价格不得低于 ${MIN_INTERACTION_PRICE} 元`);
    next.songPrice = Math.round(n * 100) / 100;
  }
  if (patch && patch.giftPrices && typeof patch.giftPrices === 'object') {
    next.giftPrices = {};
    for (const [k, v] of Object.entries(patch.giftPrices)) {
      const n = Number(v);
      if (!String(k)) continue;
      if (!Number.isFinite(n) || n < MIN_INTERACTION_PRICE) throw new Error(`礼物价格不得低于 ${MIN_INTERACTION_PRICE} 元`);
      next.giftPrices[String(k).slice(0, 60)] = Math.round(n * 100) / 100;
    }
  }
  if (patch && patch.enabled && typeof patch.enabled === 'object') {
    if (typeof patch.enabled.gift === 'boolean') next.enabled.gift = patch.enabled.gift;
    if (typeof patch.enabled.song === 'boolean') next.enabled.song = patch.enabled.song;
  }
  return persistPricing(next);
}

/* ── 礼物 / 点歌 收入流水（本地记账：观众送礼/点歌 → 按抽成比例结算给 DJ） ── */
const INCOME_FILE = path.join(config.DATA_DIR, 'interaction-income.json');
const INCOME_MAX = 5000;
function readInteractionIncome() {
  try {
    const j = JSON.parse(fs.readFileSync(INCOME_FILE, 'utf8'));
    return Array.isArray(j.items) ? j.items : [];
  } catch { return []; }
}
function appendInteractionIncome(entry) {
  const items = readInteractionIncome();
  items.push(entry);
  while (items.length > INCOME_MAX) items.shift();
  const tmp = INCOME_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, items }, null, 0), { mode: 0o600 });
  fs.renameSync(tmp, INCOME_FILE);
  return entry;
}
function summarizeIncome(items, pricing) {
  const giftShare = sanitizeShare(pricing && pricing.giftRevenueShare != null ? pricing.giftRevenueShare : pricing && pricing.revenueShare, DEFAULT_PRICING.giftRevenueShare);
  const songShare = sanitizeShare(pricing && pricing.songRevenueShare != null ? pricing.songRevenueShare : giftShare, giftShare);
  const giftRate = Math.min(1, Math.max(0, 1 - giftShare / 100));
  const songRate = Math.min(1, Math.max(0, 1 - songShare / 100));
  const rateFor = kind => (kind === 'song' ? songRate : giftRate);
  let gross = 0, giftGross = 0, songGross = 0, inviteReward = 0, djTotal = 0, platformTotal = 0;
  let giftDj = 0, songDj = 0;
  let giftCount = 0, songCount = 0, inviteCount = 0;
  for (const it of Array.isArray(items) ? items : []) {
    const amt = Math.max(0, Number(it.amount) || 0);
    gross += amt;
    if (it.kind === 'invite_reward') {
      const dj = it.hostAmount != null ? Math.round(Math.max(0, Number(it.hostAmount) || 0) * 100) / 100 : Math.round(amt * 100) / 100;
      inviteReward += dj;
      inviteCount++;
      djTotal += dj;
      continue;
    }
    const rate = rateFor(it.kind);
    const dj = it.hostAmount != null ? Math.round(Math.max(0, Number(it.hostAmount) || 0) * 100) / 100 : Math.round(amt * rate * 100) / 100;
    if (it.kind === 'song') { songGross += amt; songCount++; songDj += dj; } else { giftGross += amt; giftCount++; giftDj += dj; }
    djTotal += dj;
    platformTotal += it.platformShare != null ? Math.max(0, Number(it.platformShare) || 0) : Math.round((amt - dj) * 100) / 100;
  }
  return {
    items: (Array.isArray(items) ? items : []).slice(-200).reverse().map(it => {
      const amt = Math.max(0, Number(it.amount) || 0);
      if (it.kind === 'invite_reward') {
        const dj = it.hostAmount != null ? Math.round(Math.max(0, Number(it.hostAmount) || 0) * 100) / 100 : Math.round(amt * 100) / 100;
        return { ...it, djShare: dj, hostAmount: dj, platformShare: 0, revenueSharePct: 0 };
      }
      const rate = rateFor(it.kind);
      const dj = it.hostAmount != null ? Math.round(Math.max(0, Number(it.hostAmount) || 0) * 100) / 100 : Math.round(amt * rate * 100) / 100;
      return {
        ...it,
        djShare: dj,
        hostAmount: dj,
        platformShare: it.platformShare != null ? Math.round((Number(it.platformShare) || 0) * 100) / 100 : Math.round((amt - dj) * 100) / 100,
        revenueSharePct: it.revenueSharePct != null ? Number(it.revenueSharePct) : (it.kind === 'song' ? songShare : giftShare)
      };
    }),
    totals: {
      gross: Math.round(gross * 100) / 100,
      giftGross: Math.round(giftGross * 100) / 100,
      songGross: Math.round(songGross * 100) / 100,
      inviteRewardAmount: Math.round(inviteReward * 100) / 100,
      giftCount, songCount, inviteRewardCount: inviteCount,
      giftDjShare: Math.round(giftDj * 100) / 100,
      songDjShare: Math.round(songDj * 100) / 100,
      djShare: Math.round(djTotal * 100) / 100,
      platformShare: Math.round(platformTotal * 100) / 100,
      giftRevenueSharePct: giftShare,
      songRevenueSharePct: songShare,
      revenueSharePct: giftShare
    }
  };
}

/* ── SSE：把状态变化推给页面，替代高频轮询（断线后前端自动回退轮询） ── */
const sseClients = new Set();
let sseLiveTimer = null;
let sseHeartbeat = null;
let sseLastLiveKey = '';
let sseLastLiveSentAt = 0;
let sseInteractTimer = null;
// 云端辅助函数定义在 handle() 内部；由 handle 初始化时注入，避免顶层 SSE 轮询拿不到闭包而静默失效
let cloudInteractBridge = { ready: () => false, hostState: null, hostPayload: null };
let sseInteractBusy = false;
let sseInteractInit = false;
let sseInteractSig = '';
const sseSeenGiftIds = new Set();
const sseSeenReqIds = new Set();
function resetInteractNotifyState() {
  sseInteractInit = false;
  sseInteractSig = '';
  sseInteractBusy = false;
  sseSeenGiftIds.clear();
  sseSeenReqIds.clear();
}
function pruneSeenSet(set, max) {
  if (set.size <= max) return;
  let drop = set.size - max;
  for (const v of set) { if (drop-- <= 0) break; set.delete(v); }
}
/** 服务端统一低频拉取云端互动状态：发现新礼物/新点歌 → SSE 广播 screen 更新 + interact-notify 提醒 DJ
 *  注意：此云端拉取是手机送礼/点歌进入本地的唯一入口，必须独立于 SSE 连接数持续运行，不能删。 */
async function pollInteractBroadcast(forceBroadcast) {
  if (sseInteractBusy) return;
  if (!cloudInteractBridge.ready || !cloudInteractBridge.ready()) return;
  sseInteractBusy = true;
  try {
    const st = await cloudInteractBridge.hostState(false, false);
    const host = cloudInteractBridge.hostPayload(st);
    const queue = Array.isArray(host.queue) ? host.queue : [];
    const requests = Array.isArray(host.requests) ? host.requests : [];
    const reqAll = requests.slice();
    if (host.screen && host.screen.now && !reqAll.some(r => String(r.id) === String(host.screen.now.id))) reqAll.push(host.screen.now);
    const items = [];
    if (!sseInteractInit) {
      for (const g of queue) { const id = g && g.id != null ? String(g.id) : ''; if (id) sseSeenGiftIds.add(id); }
      for (const r of reqAll) { const id = r && r.id != null ? String(r.id) : ''; if (id) sseSeenReqIds.add(id); }
      sseInteractInit = true;
    } else {
      for (const g of queue) {
        const id = g && g.id != null ? String(g.id) : '';
        if (!id || sseSeenGiftIds.has(id)) continue;
        sseSeenGiftIds.add(id);
        const status = String(g.status || 'queued');
        if (status === 'queued' || status === 'pending') {
          items.push({
            kind: 'gift', id,
            sender: String(g.sender || '现场观众').slice(0, 40),
            giftName: String(g.giftName || g.name || g.giftId || '礼物').slice(0, 60),
            count: Math.max(1, Number(g.count) || 1),
            message: String(g.message || '').slice(0, 120),
            at: Number(g.at) || Date.now()
          });
        }
      }
      for (const r of reqAll) {
        const id = r && r.id != null ? String(r.id) : '';
        if (!id || sseSeenReqIds.has(id)) continue;
        sseSeenReqIds.add(id);
        items.push({
          kind: 'song', id,
          sender: String(r.sender || '现场观众').slice(0, 40),
          title: String(r.title || '未命名歌曲').slice(0, 100),
          message: String(r.message || '').slice(0, 120),
          status: String(r.status || 'pending'),
          at: Number(r.at) || Number(r.updatedAt) || Date.now()
        });
      }
      pruneSeenSet(sseSeenGiftIds, 500);
      pruneSeenSet(sseSeenReqIds, 500);
    }
    const sig = JSON.stringify({
      s: host.selected || [],
      st: host.settings || {},
      q: queue.map(g => [String(g.id != null ? g.id : ''), String(g.status || ''), Number(g.count) || 0]),
      r: requests.map(r => [String(r.id != null ? r.id : ''), String(r.status || ''), Number(r.position) || 0]),
      sn: host.screen && host.screen.now ? [String(host.screen.now.id || ''), String(host.screen.now.status || '')] : null,
      sq: (host.screen && Array.isArray(host.screen.queue) ? host.screen.queue : []).map(r => [String(r.id || ''), String(r.status || '')]),
      pc: host.screen ? Number(host.screen.pendingCount) || 0 : 0,
      ev: Number((host.event && host.event.updatedAt) || 0)
    });
    const changed = sig !== sseInteractSig;
    sseInteractSig = sig;
    // 首次轮询/SSE 新连接也广播当前云端互动状态：避免「大屏刚连上 SSE、首次基线轮询前送出的礼物」被当成旧数据吞掉
    if (changed || forceBroadcast) {
      const base = screen.read();
      const giftState = {
        selected: host.selected, settings: host.settings, queue,
        updatedAt: Number((host.event && host.event.updatedAt) || 0)
      };
      const reqState = host.screen || { now: null, queue: [], pendingCount: 0, updatedAt: 0 };
      sseBroadcast('screen', {
        ...base, gifts: giftState, songRequests: reqState,
        updatedAt: Math.max(Number(base.updatedAt) || 0, Number(giftState.updatedAt) || 0, Number(reqState.updatedAt) || 0, Date.now())
      });
    }
    if (items.length) sseBroadcast('interact-notify', { items, at: Date.now() });
  } catch { /* 云端暂时不可达时静默，下一次轮询重试 */ } finally {
    sseInteractBusy = false;
  }
}

function sseWrite(res, event, data) {
  try {
    res.write('event: ' + event + '\n');
    res.write('data: ' + JSON.stringify(data == null ? null : data) + '\n\n');
  } catch { /* 客户端已断开，由 close 事件清理 */ }
}
function sseBroadcast(event, data) {
  if (!sseClients.size) return;
  for (const res of sseClients) sseWrite(res, event, data);
}

let livePresence = { initialized: false, source: '', key: '', title: '', artist: '' };

function liveTrackKeyForPresence(t) {
  if (!t) return '';
  return trackKeyForTrack({ file: t.file || '', title: t.title || '', artist: t.artist || '' });
}

/**
 * 现场软件活跃度跟踪：用来在两个读盘软件同时开着时，优先采用「正在播放」的那一个，
 * 而不是仅看谁连着（避免 Serato 停在旧歌上时把 rekordbox 的播放遮住）。
 */
const liveActivity = {
  serato: { key: '', pos: null, at: 0, movingAt: 0, changedAt: 0 },
  rekordbox: { key: '', pos: null, at: 0, movingAt: 0, changedAt: 0 }
};
function noteLiveActivity(source, obj) {
  const st = liveActivity[source];
  if (!st) return false;
  const now = Date.now();
  const title = String((obj && obj.title) || '').trim();
  const artist = String((obj && obj.artist) || '').trim();
  const active = !!(obj && (obj.running || obj.connected) && (title || artist));
  if (!active) {
    st.key = ''; st.pos = null; st.at = 0; st.movingAt = 0; st.changedAt = 0;
    return false;
  }
  const key = title + '|' + artist;
  if (key !== st.key) {
    st.key = key; st.pos = null; st.at = 0;
    st.movingAt = now; st.changedAt = now;
  }
  const deck = obj && obj.deck && typeof obj.deck === 'object' ? obj.deck : null;
  const rate = deck && Number.isFinite(Number(deck.rate)) ? Number(deck.rate) : 0;
  if (obj.playing === true || rate > 0.15) st.movingAt = now;
  const pos = deck && deck.position != null && Number.isFinite(Number(deck.position)) ? Number(deck.position) : null;
  if (pos != null) {
    if (st.pos != null && st.at) {
      const dt = (now - st.at) / 1000;
      const dp = pos - st.pos;
      if (dt > 0.15 && dt < 8 && dp > 0.04 && dp < dt * 2.5) st.movingAt = now;
      if (Math.abs(dp) > 0.03 || dt > 1.2) { st.pos = pos; st.at = now; }
    } else { st.pos = pos; st.at = now; }
  }
  return true;
}
function liveActivityScore(source) {
  const st = liveActivity[source];
  if (!st) return 0;
  const moving = st.movingAt && (Date.now() - st.movingAt < 6000);
  return moving ? 2 : 1;
}
function chooseLiveSource(serHas, rbHas) {
  if (serHas && !rbHas) return 'serato';
  if (rbHas && !serHas) return 'rekordbox';
  if (!serHas && !rbHas) return '';
  const ss = liveActivityScore('serato'), rs = liveActivityScore('rekordbox');
  if (rs !== ss) return rs > ss ? 'rekordbox' : 'serato';
  const sc = Number(liveActivity.serato.changedAt) || 0;
  const rc = Number(liveActivity.rekordbox.changedAt) || 0;
  if (rc !== sc) return rc > sc ? 'rekordbox' : 'serato';
  return 'serato';
}
function pickActiveLive(payload) {
  const ser = (payload && payload.serato) || {};
  const rb = (payload && payload.rekordbox) || {};
  const serHas = !!(ser.connected && (ser.title || ser.artist));
  const rbHas = !!(rb.running && rb.connected && (rb.title || rb.artist));
  noteLiveActivity('serato', ser);
  noteLiveActivity('rekordbox', rb);
  const src = chooseLiveSource(serHas, rbHas);
  if (src === 'serato') return { source: 'serato', data: ser };
  if (src === 'rekordbox') return { source: 'rekordbox', data: rb };
  return null;
}

/** 从现场状态中取真正处于“运行 + 已连接 + 最近活跃”的读盘软件曲目 */
function resolveActiveLivePayload(payload) {
  const hit = pickActiveLive(payload);
  if (!hit) return null;
  if (hit.source === 'serato') {
    const ser = hit.data || {};
    const cleaned = cleanLiveArtist(ser.title, ser.artist);
    return {
      source: 'serato',
      file: String((ser.deck && ser.deck.file) || ser.file || '').trim(),
      title: cleaned.title,
      artist: cleaned.artist
    };
  }
  const rb = hit.data || {};
  return {
    source: 'rekordbox',
    file: '',
    title: String(rb.title || '').trim(),
    artist: String(rb.artist || '').trim()
  };
}

/** 软件退出或来源切换时，清掉仍挂在大屏上的上一场现场曲目 */
function clearStaleLiveScreen(prev) {
  if (!prev || !prev.key) return;
  let tr = null;
  try { tr = screen.read().track; } catch { tr = null; }
  if (!tr || tr.active === false) return;
  const norm = s => String(s || '').toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[\s_\-—.–·/\\()[\]（）【】]+/g, '');
  const titleLike = (a, b) => {
    const x = norm(a), y = norm(b);
    return !!(x && y && (x === y || (x.length >= 4 && y.length >= 4 && (x.includes(y) || y.includes(x)))));
  };
  let binding = null;
  if (tr.trackKey) { try { binding = trackBindings.get(String(tr.trackKey)); } catch {} }
  const sameKey = !!(tr.trackKey && tr.trackKey === prev.key);
  const titleMatch = titleLike(prev.title, tr.title) || !!(binding && titleLike(prev.title, binding.title));
  const artistMatch = !prev.artist || !tr.artist || titleLike(prev.artist, tr.artist)
    || !!(binding && (!binding.artist || titleLike(prev.artist, binding.artist)));
  if (!sameKey && !(titleMatch && artistMatch)) return;
  try {
    const saved = screen.update({ track: null });
    sseBroadcast('screen', saved);
  } catch {}
}

/** 首次读到有效现场曲目时，清掉上次会话遗留在屏幕上的另一首歌，避免旧歌词配当前播放状态。 */
function clearMismatchedScreenForLive(live) {
  if (!live || !live.title || isGenericTrackTitle(live.title)) return;
  let tr = null;
  try { tr = screen.read().track; } catch { tr = null; }
  if (!tr || tr.active === false) return;
  if (tr.mode && tr.mode !== 'deck') return;
  if (trackTitlesCompatible(live.title, tr.title)) return;
  try {
    const saved = screen.update({ track: null });
    sseBroadcast('screen', saved);
  } catch {}
}

/** 跟踪现场来源/曲目变化：退出或切换软件时清理旧上屏缓存与前端去重缓存 */
function noteLivePresence(payload) {
  const active = resolveActiveLivePayload(payload);
  const next = active ? { ...active, key: liveTrackKeyForPresence(active) } : null;
  if (livePresence.initialized) {
    const prev = livePresence;
    const lost = !!prev.source && !next;
    const switched = !!prev.source && !!next && next.source !== prev.source;
    const switchedTrack = !!(prev.source && next && prev.source === next.source && prev.key && next.key && prev.key !== next.key);
    if (lost || switched || switchedTrack) clearStaleLiveScreen(prev);
    // 服务刚启动时先读到空态、随后才连上软件：首个有效现场曲目同样要清掉上次会话遗留的旧屏曲目
    if (next && (!prev.source || switched || switchedTrack)) clearMismatchedScreenForLive(next);
  } else if (next) {
    clearMismatchedScreenForLive(next);
  }
  livePresence = {
    initialized: true,
    source: next ? next.source : '',
    key: next ? next.key : '',
    title: next ? next.title : '',
    artist: next ? next.artist : ''
  };
}

/**
 * 清理现场曲库脏数据：Serato/rekordbox 的 ID3 artist 字段常是站点 URL（如 www.51mix.com），
 * 而曲名里其实带「歌手 - 歌名」。artist 像网址时改用曲名拆分，避免按脏歌手匹配不到歌词。
 * 与 rekordbox 的 isUrlLikeArtist 同一判据，保持两个读盘软件一致。
 */
function cleanLiveArtist(title, artist) {
  const t = String(title || '').trim();
  const a = String(artist || '').trim();
  const urlLike = /^(?:https?:\/\/|www\.)/i.test(a) || /\.(?:com|cn|net|org|top|vip|xyz|me|cc)\b/i.test(a);
  // 用 new RegExp 构建，避免源码里直接写 en/em 破折号字符带来的解析歧义
  const dashRe = new RegExp('\\s+[' + '-\\u2013\\u2014' + ']\\s+');
  if (urlLike && dashRe.test(t)) {
    const parts = t.split(dashRe).map(x => x.trim()).filter(Boolean);
    if (parts.length >= 2 && parts[0].length <= 40) {
      // 去掉 DJ 曲库常见的前缀标签（【51Mix独家】、[xxx]、序号），与 rekordbox 清洗一致
      let artist = parts[0].replace(/^[\[【][^\]】]{1,12}[\]】]\s*/, '').replace(/^\d{1,3}\s*[.、:：)）]\s*/, '').trim();
      return { artist: artist || parts[0], title: parts.slice(1).join(' - ') };
    }
  }
  return { artist: a, title: t };
}

function describeSeratoConnection(s, rem) {
  return describeSeratoConnectionBase(s, rem, { autoDisabled: Date.now() < remoteAutoDisabledUntil });
}

/** 组装「现场状态」（serato + rekordbox），供 SSE 与 /api/live 共用 */
function buildLivePayload() {
  const s = serato.refresh();
  // 始终确保 Remote 广播在跑（内部有失败冷却与用户压制判断）：
  // Serato 可能在服务启动后才打开，也可能中途重开，广播必须一直挂在那里等它连。
  // ensureSeratoRemote 是 async，必须用 .catch 捕获 rejection，同步 try/catch 无效。
  ensureSeratoRemote().catch(() => {});
  const rem = seratoRemote.snapshot();
  const merged = { ...s, remote: rem };
  // Remote 配对成功才算真正连接；旧窗口标题/进程检测只用于判断“软件是否运行”。
  merged.connected = !!rem.connected;
  if (rem.connected) {
    // Remote 已连上时，曲名/进度/双盘状态全部以 Remote 为准，不能再沿用窗口标题的旧来源标记。
    merged.decks = rem.decks || [];
    merged.selection = rem.selection || null;
    merged.videoMixer = rem.videoMixer || null;
    const active = rem.deck && (rem.deck.ready || rem.deck.title || rem.deck.artist || rem.deck.file) ? rem.deck : null;
    if (active) {
      const cleaned = cleanLiveArtist(active.title, active.artist);
      Object.assign(merged, {
        title: cleaned.title, artist: cleaned.artist, file: active.file || '', deck: active,
        deckIndex: rem.deckIndex, trackSource: 'serato-remote', mode: 'serato-remote'
      });
    } else {
      // 已连接但双盘都没有装歌：清空曲目，避免残留窗口标题或上一场的旧歌。
      Object.assign(merged, {
        title: '', artist: '', file: '', deck: null, deckIndex: 0,
        trackSource: 'serato-remote', mode: 'serato-remote'
      });
    }
  }
  if (!merged.connected) {
    // 断线后不返回旧曲名/旧 Deck，避免切换软件时旧数据被当成当前播放
    Object.assign(merged, { title: '', artist: '', file: '', windowTitle: '', deck: null, decks: [], deckIndex: 0, trackSource: 'none', mode: 'detect-only', selection: null, videoMixer: null });
  }
  merged.running = !!(s.running || rem.connected);
  merged.processRunning = !!s.running;
  merged.connection = describeSeratoConnection(s, rem);
  const rbState = rekordbox.refresh();
  // rekordbox 试用/订阅提醒等系统提示不能当曲目透出（否则前端会拿它去匹配本地音频报 no-deck-file）
  if (rbState && (isSystemNotice(rbState.title) || isSystemNotice(rbState.artist))) {
    try { Object.assign(rbState, { title: '', artist: '', deck: null, decks: [], deckIndex: 0, trackSource: 'none' }); } catch {}
  }
  // 与前端 LivePlayhead / 目标软件统一口径：任何非零播放速率（含轻微负向/低速）都算在播。
  merged.playing = !!(merged.connected && merged.deck && Math.abs(Number(merged.deck.rate) || 0) > 0.001);
  if (merged.connected) {
    merged.playState = merged.playing ? 'playing' : 'paused';
    merged.clockFreshness = 'fresh';
    merged.clockStale = false;
  }
  rbState.playing = rbState.playState
    ? rbState.playState === 'playing'
    : !!(rbState.playing && rbState.clockFreshness !== 'stale');
  const payload = { serato: merged, rekordbox: rbState };
  const activeHit = pickActiveLive(payload);
  payload.activeSource = activeHit ? activeHit.source : '';
  noteLivePresence(payload);
  payload.serverNow = Date.now();
  return payload;
}

const APP_VERSION = (() => { try { return require('../package.json').version || ''; } catch { return ''; } })();

/** 统一现场健康快照：现场状态 + 曲库 + 队列 + 缓存 + 云端 + 内存/运行时长 */
function collectHealthSnapshot(existingPayload) {
  const live = existingPayload || buildLivePayload();
  const m = process.memoryUsage();
  const mem = { rssMb: Math.round(m.rss / 1048576), heapUsedMb: Math.round(m.heapUsed / 1048576), heapTotalMb: Math.round(m.heapTotal / 1048576) };
  const recs = [...prepQueue.records.values()];
  const prep = {
    pending: prepQueue.items.length, running: !!prepQueue.running, total: recs.length,
    queued: recs.filter(r => r.status === 'queued').length,
    recognizing: recs.filter(r => r.status === 'recognizing').length,
    ready: recs.filter(r => r.status === 'ready').length,
    failed: recs.filter(r => r.status === 'failed').length
  };
  let localTotal = 0;
  try { localTotal = library.list().length; } catch {}
  let cacheStats = null;
  try { cacheStats = recognitionCache.stats(); } catch {}
  let rbLib = {}; try { rbLib = rekordboxLibrary.status(); } catch {}
  let srLib = {}; try { srLib = seratoLibrary.status(); } catch {}
  let cloudInfo = {};
  try {
    const mode = cloud.readConfig().mode;
    cloudInfo = { mode, required: mode === 'cloud', loggedIn: !!cloud.readSession() };
  } catch { cloudInfo = {}; }
  return buildHealthSnapshot({
    live,
    version: APP_VERSION,
    uptimeSec: Math.round(process.uptime()),
    memory: mem,
    localLibrary: { total: localTotal },
    rekordboxLibrary: rbLib,
    seratoLibrary: srLib,
    prepQueue: prep,
    recognition: { active: recognizeActive, max: MAX_RECOGNIZE, metrics: recognitionMetrics.stats() },
    cache: cacheStats,
    cloud: cloudInfo,
    now: Date.now()
  });
}

function ensureInteractLoop() {
  if (sseInteractTimer) return;
  // 互动广播：每 4 秒集中拉一次云端，发现新礼物 / 新点歌即推送给现场页与大屏
  // 独立于 SSE 连接数常驻（unref 不阻止进程退出），SSE 短暂断开也不会停止接收手机送礼/点歌
  sseInteractTimer = setInterval(() => { pollInteractBroadcast(false).catch(() => {}); }, 4000);
  if (sseInteractTimer.unref) sseInteractTimer.unref();
}
function startSseLoops() {
  if (!sseHeartbeat) {
    // 心跳：防浏览器/代理把长连接判超时，同时给大屏做 SSE 半开连接看门狗（带事件名，页面可感知）
    sseHeartbeat = setInterval(() => {
      const line = 'event: ping\ndata: ' + Date.now() + '\n\n';
      for (const res of sseClients) { try { res.write(line); } catch {} }
    }, 3000);
    if (sseHeartbeat.unref) sseHeartbeat.unref();
  }
  if (!sseLiveTimer) {
    // 现场状态：高频检测，变化时立即推（更低的切歌发现延迟）；空闲时每 2.5s 发一次 live 心跳，
    // 让大屏知道 SSE 仍健康、无需每 1s 回退请求 /api/live。
    sseLiveTimer = setInterval(() => {
      if (!sseClients.size) return;
      try {
        const payload = buildLivePayload();
        const sd = payload.serato && payload.serato.deck;
        const rd = payload.rekordbox && payload.rekordbox.deck;
        const key = JSON.stringify({
          sc: payload.serato && payload.serato.connected,
          srun: payload.serato && payload.serato.running,
          srem: !!(payload.serato && payload.serato.remote && payload.serato.remote.connected),
          sphase: (payload.serato && payload.serato.connection && payload.serato.connection.phase) || '',
          sreason: (payload.serato && payload.serato.connection && payload.serato.connection.reason) || '',
          st: payload.serato && payload.serato.title,
          sa: payload.serato && payload.serato.artist,
          sp: sd ? sd.position : null,
          sr: sd ? sd.rate : null,
          sdr: sd ? !!sd.ready : false,
          sdk: payload.serato && Number.isInteger(payload.serato.deckIndex) ? payload.serato.deckIndex : null,
          ssm: (payload.serato && payload.serato.selection && payload.serato.selection.selectionMode) || '',
          ssr: (payload.serato && payload.serato.selection && payload.serato.selection.reason) || '',
          rc: payload.rekordbox && payload.rekordbox.connected,
          rt: payload.rekordbox && payload.rekordbox.title,
          ra: payload.rekordbox && payload.rekordbox.artist,
          rp: rd ? rd.position : null,
          rm: !!(payload.rekordbox && payload.rekordbox.minimized),
          rwe: !!(payload.rekordbox && payload.rekordbox.windowEmpty),
          rpr: (payload.rekordbox && payload.rekordbox.probeReason) || '',
          rps: (payload.rekordbox && payload.rekordbox.probeStatus) || '',
          rh: !!(payload.rekordbox && payload.rekordbox.holding),
          rpst: (payload.rekordbox && payload.rekordbox.playState) || '',
          rcf: (payload.rekordbox && payload.rekordbox.clockFreshness) || '',
          rtp: payload.rekordbox && payload.rekordbox.deck ? payload.rekordbox.deck.transportPlaying : null,
          as: payload.activeSource || ''
        });
        const now = Date.now();
        if (key !== sseLastLiveKey || now - sseLastLiveSentAt >= 2500) {
          sseLastLiveKey = key;
          sseLastLiveSentAt = now;
          sseBroadcast('live', payload);
        }
      } catch {}
    }, 300);
    if (sseLiveTimer.unref) sseLiveTimer.unref();
  }
  ensureInteractLoop();
}
function stopSseLoopsIfIdle() {
  if (sseClients.size) return;
  if (sseHeartbeat) { clearInterval(sseHeartbeat); sseHeartbeat = null; }
  if (sseLiveTimer) { clearInterval(sseLiveTimer); sseLiveTimer = null; }
  sseLastLiveKey = '';
  sseLastLiveSentAt = 0;
  // 注意：sseInteractTimer 不随 SSE 连接数停止，保证手机送礼/点歌在页面重连/断线期间仍持续进入本地
}

const MAX_UPLOAD = 300 * 1024 * 1024; // 300MB
const MAX_RECOGNIZE = 2;              // 同时最多两个识别任务，避免打爆内存/带宽
let recognizeActive = 0;
// 同一首现场曲目正在识别时，后续请求直接复用同一个结果，避免重复提交远程任务触发 busy
const liveRecognizeInflight = new Map();

/** 服务端任务是 task id 的唯一真源；本地只持久化幂等键映射。 */
let recognitionService = null;
const managedRecognition = () => recognitionService ||
  (recognitionService = createRecognitionService({ client: cloud,
    jobMapFile: path.join(config.DATA_DIR, 'recognition-job-keys.json') }));
/** 识别并发闸门：与 recognizeSource 共用，批量识别必须走同一道闸 */
function acquireRecognitionSlot() {
  if (recognizeActive >= MAX_RECOGNIZE) return false;
  recognizeActive++;
  return true;
}
function releaseRecognitionSlot() {
  recognizeActive = Math.max(0, recognizeActive - 1);
}
const audioStore = new Map(); // audioId → { path, mime, name, duration }  供播放器取音频
const songs = new Map(); // audioId → 对齐后的时间轴
const SUB_DIR = path.join(config.DATA_DIR, 'subtitles');
fs.mkdirSync(SUB_DIR, { recursive: true });
const subtitleFile = id => path.join(SUB_DIR, id + '.json');
const SCHEME_DIR = path.join(config.DATA_DIR, 'schemes');
fs.mkdirSync(SCHEME_DIR, { recursive: true });
const schemeFile = id => (typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id) ? path.join(SCHEME_DIR, id + '.json') : '');
function schemeSummary(s) {
  return { id: s.id, name: s.name, createdAt: Number(s.createdAt) || 0, updatedAt: Number(s.updatedAt) || 0 };
}
function listSchemes() {
  let files = [];
  try { files = fs.readdirSync(SCHEME_DIR).filter(f => /^[a-f0-9-]{36}\.json$/.test(f)); } catch { return []; }
  const out = [];
  for (const f of files) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(SCHEME_DIR, f), 'utf8'));
      if (s && s.schema === 1 && s.id) out.push(schemeSummary(s));
    } catch {}
  }
  return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}
function readActiveSchemeId() {
  try { const v = JSON.parse(fs.readFileSync(path.join(SCHEME_DIR, 'active.json'), 'utf8')); return String(v.id || ''); } catch { return ''; }
}

const projects = makeStore(config.DATA_DIR);
const account = makeAccountStore(config.DATA_DIR);
const materials = makeMaterialStore(config.DATA_DIR, PUBLIC);
const serato = createSeratoBridge({ stateFile: path.join(config.DATA_DIR, 'serato-bridge-state.json') });
const seratoRemote = makeSeratoRemote({ label: 'YINSHU' });

// Serato Remote（mDNS 广播 / OSC 只读）自动拉起
// 用户主动 stop 后压制自动拉起，但只压制 10 分钟（避免忘了手动开就一直发现不了服务）
// 压制截止时间写入磁盘，服务重启后不会把用户的手动断开/停止给“忘掉”
const REMOTE_STATE_FILE = path.join(config.DATA_DIR, 'serato-remote-state.json');
const REMOTE_USER_OFF_MS = 10 * 60 * 1000;
function loadRemoteAutoState() {
  try {
    const st = JSON.parse(fs.readFileSync(REMOTE_STATE_FILE, 'utf8'));
    const until = Number(st.autoDisabledUntil) || 0;
    return until > Date.now() ? until : 0;
  } catch { return 0; }
}
function saveRemoteAutoState() {
  try {
    fs.mkdirSync(path.dirname(REMOTE_STATE_FILE), { recursive: true });
    const tmp = REMOTE_STATE_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ autoDisabledUntil: remoteAutoDisabledUntil, updatedAt: Date.now() }, null, 2));
    fs.renameSync(tmp, REMOTE_STATE_FILE);
  } catch {}
}
let remoteAutoDisabledUntil = loadRemoteAutoState();
let remoteStarting = false;
let remoteFailAt = 0;
let lastSeratoReconnectAt = 0;
const REMOTE_RETRY_MS = 15000;    // 启动失败冷却，避免频繁重试

/** 检测到 Serato 在运行时，确保 RemoteServer + mDNS 广播已启动 */
async function ensureSeratoRemote() {
  if (remoteStarting) return;
  if (Date.now() < remoteAutoDisabledUntil) return;   // 用户在压制期内手动关过
  let snap;
  try { snap = seratoRemote.snapshot(); } catch { return; }
  if (snap && snap.running) return;
  if (Date.now() - remoteFailAt < REMOTE_RETRY_MS) return;
  remoteStarting = true;
  try {
    await seratoRemote.start();
    console.log('[serato] Remote 广播已自动启动');
  } catch (e) {
    remoteFailAt = Date.now();
    console.warn('[serato] Remote 自动启动失败：', e && e.message);
  } finally {
    remoteStarting = false;
  }
}
const performance = makePerformance(config.DATA_DIR);
const rekordbox = createRekordboxBridge();
const library = makeLibraryStore(config.DATA_DIR);
const converter = makeConverter(config.DATA_DIR);
const medley = makeMedley(config.DATA_DIR);
const separator = makeSeparator(config.DATA_DIR);
/* 目标同款「一键自动串烧工坊」（音术 3.0.4 引擎）：分析 / 编排 / 试听 / 流式 DSP 导出 */
const MEDLEY_STUDIO_DIR = process.env.LYRICLAB_MEDLEY_DIR
  ? path.resolve(process.env.LYRICLAB_MEDLEY_DIR)
  : path.join(config.DATA_DIR, 'medley-studio');
const medleyStudioFF = audio.locate(config.readConfig().app);
const MEDLEY_LIVE_LYRICS_DIR = path.join(MEDLEY_STUDIO_DIR, '.live-lyrics');
let medleyLyricsIndex = new Map();
function refreshMedleyLyricsBridge() {
  try {
    const r = syncLiveLyrics(config.DATA_DIR, MEDLEY_LIVE_LYRICS_DIR);
    if (r && r.index) medleyLyricsIndex = r.index;
  } catch (e) { /* 桥接失败不影响串烧主流程 */ }
  return medleyLyricsIndex;
}
refreshMedleyLyricsBridge();
const medleyStudio304 = require('./medley-studio304.cjs').createMedleyStudio304({
  outputDir: MEDLEY_STUDIO_DIR,
  ffmpegBin: medleyStudioFF.ffmpeg,
  ffprobeBin: medleyStudioFF.ffprobe,
  liveLyricsDirs: [MEDLEY_LIVE_LYRICS_DIR, path.join(config.DATA_DIR, '.live-lyrics')],
  apiToken: null,
  reply: json,
  resolveAsset: id => { try { const s = library.get(String(id || '')); return s && s.path ? { path: s.path } : null; } catch { return null; } },
  getSearchRoots: () => { try { return library.getRoots(); } catch { return []; } },
  getLibrarySongs: () => {
    try {
      const idx = refreshMedleyLyricsBridge();
      return library.list().filter(s => s && s.path).slice(0, 150).map(s => {
        const hit = idx.get(String(s.path).toLowerCase()) || {};
        return {
          path: s.path,
          fileName: path.basename(s.path),
          title: hit.title || s.name || path.basename(s.path, path.extname(s.path)),
          artist: hit.artist || s.artist || '',
          lyricsCount: Number(hit.lyricsCount || s.lyricsCount || s.lineCount || 0),
          updatedAt: Number(hit.updatedAt || s.updatedAt || s.mtimeMs || 0)
        };
      });
    } catch { return []; }
  },
  getVideoMaterials: () => {
    try {
      return materials.list({ ignoreOffline: !cloudReady() }).map(m => {
        const f = materials.fileOf(m.id);
        if (!f || !/\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(f)) return null;
        return {
          id: m.id,
          title: m.title || m.id,
          seconds: Number(m.seconds) || 0,
          style: m.style || '',
          badge: m.badge || '',
          owned: !!m.owned,
          price: Number(m.price) || 0,
          thumbUrl: m.thumbUrl || '',
          path: f
        };
      }).filter(Boolean);
    } catch { return []; }
  }
});
const screen = makeScreen(config.DATA_DIR);
const trackBindings = makeTrackBindings(config.DATA_DIR);
const liveOffsets = makeLiveOffsets(config.DATA_DIR);
const rekordboxLibrary = createRekordboxLibrary();
const seratoLibrary = createSeratoLibrary();
const songbook = makeSongbook(config.DATA_DIR, projects, { library });
const cloud = makeCloud(config.DATA_DIR);
let pricingCloudSyncAt = 0;
let pricingCloudSyncPromise = null;
/** 从云端公开配置同步礼物 / 点歌平台分成比例（后台可配置，客户端只读缓存） */
async function syncPricingFromCloud(force = false) {
  try {
    const cfg = cloud.readConfig();
    if (!cfg.baseUrl) return readPricing();
    if (!force && Date.now() - pricingCloudSyncAt < 15000) return readPricing();
    if (pricingCloudSyncPromise) return pricingCloudSyncPromise;
    pricingCloudSyncPromise = (async () => {
      try {
        const d = await cloud.request('GET', 'yinshu/config/index', {
          token: null, needAid: false, query: { aid: cfg.aid || undefined }, timeoutMs: 5000
        });
        const c = (d && d.config) || {};
        const cur = readPricing();
        const gs = sanitizeShare(c.gift_revenue_share, cur.giftRevenueShare);
        const ss = sanitizeShare(c.song_revenue_share, cur.songRevenueShare);
        if (gs !== cur.giftRevenueShare || ss !== cur.songRevenueShare) {
          const next = {
            ...cur,
            giftPrices: { ...cur.giftPrices },
            enabled: { ...cur.enabled },
            giftRevenueShare: gs,
            songRevenueShare: ss,
            revenueShare: gs
          };
          persistPricing(next);
        }
      } catch (e) {
        // 云端不可达时继续使用本地缓存的比例
      } finally {
        pricingCloudSyncAt = Date.now();
        pricingCloudSyncPromise = null;
      }
    })();
    await pricingCloudSyncPromise;
  } catch (e) { /* 保持本地定价 */ }
  return readPricing();
}
let hostStateCache = { at: 0, key: '', data: null };
let hostStateInflight = null;
let pricingCloudPushSig = '';
let pricingCloudPushAt = 0;
let pricingCloudPushPromise = null;
function pricingCloudPayload(p) {
  const pr = p || readPricing();
  return {
    currency: pr.currency,
    minPrice: pr.minPrice,
    songPrice: pr.songPrice,
    giftPrices: { ...(pr.giftPrices || {}) },
    enabled: { gift: !pr.enabled || pr.enabled.gift !== false, song: !pr.enabled || pr.enabled.song !== false }
  };
}
/** 把主播端定价同步到云端当前活动（观众端小程序从活动公开信息读取） */
async function pushPricingToCloud(force = false) {
  try {
    const cfg = cloud.readConfig();
    if (cfg.mode !== 'cloud' || !cloud.readSession()) {
      return { ok: false, skipped: true, error: '请先登录云端账号后再同步定价' };
    }
    const p = readPricing();
    const payload = pricingCloudPayload(p);
    const sig = JSON.stringify(payload);
    if (!force && sig === pricingCloudPushSig && Date.now() - pricingCloudPushAt < 60000) {
      return { ok: true, pricing: p, unchanged: true };
    }
    if (pricingCloudPushPromise) return pricingCloudPushPromise;
    pricingCloudPushPromise = (async () => {
      try {
        const d = await cloud.request('POST', 'yinshu/event/host/pricing', {
          body: { pricing: payload },
          timeoutMs: 5000
        });
        pricingCloudPushSig = sig;
        pricingCloudPushAt = Date.now();
        hostStateCache = { at: 0, key: '', data: null };
        hostStateInflight = null;
        return { ok: true, pricing: p, remote: (d && d.pricing) || payload };
      } catch (e) {
        return { ok: false, error: (e && e.message) || '同步定价到云端失败' };
      } finally {
        pricingCloudPushPromise = null;
      }
    })();
    return pricingCloudPushPromise;
  } catch (e) {
    return { ok: false, error: (e && e.message) || '同步定价到云端失败' };
  }
}
const rechargeStatusCache = new Map();
async function localPackages() {
  let list = [];
  try { list = await cloud.fetchPublicPackages(); } catch (e) { list = []; }
  if (Array.isArray(list) && list.length) {
    account.setPackages(list);
    return account.getPackages();
  }
  account.setPackages(Object.values(account.PACKAGES));
  return account.getPackages();
}
const feedbackStore = makeFeedbackStore(config.DATA_DIR);
const devices = makeDeviceStore(config.DATA_DIR);
const castStore = makeCastStore(config.DATA_DIR);
const hls = makeHls(config.DATA_DIR, { ffmpeg: audio.locate(config.readConfig().app).ffmpeg });
const setlist = makeSetlist(config.DATA_DIR);
const referenceStore = lyricReference.makeReferenceStore(config.DATA_DIR);

/* ── 云端素材下载到本地（P0：播放只读本地；P1：4K 兼容处理 + 可选 1080p）── */
const MATERIAL_PART_DIR = path.join(config.DATA_DIR, 'material-parts');
fs.mkdirSync(MATERIAL_PART_DIR, { recursive: true });
const materialDownloadJobs = new Map();
const materialDownloadQueue = [];
let materialDownloadActive = 0;
const MATERIAL_DOWNLOAD_CONCURRENCY = 2;
const materialProxyJobs = new Map();
const materialProxyQueue = [];
let materialProxyActive = 0;

function materialCloudReady() {
  return cloud.readConfig().mode === 'cloud' && !!cloud.readSession();
}
function resolveCloudAssetUrl(u) {
  const urlStr = String(u || '').trim();
  if (!urlStr) return '';
  if (/^https?:\/\//i.test(urlStr)) return urlStr;
  const cfg = cloud.readConfig();
  const base = String(cfg.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  return urlStr.startsWith('/') ? base + urlStr : base + '/' + urlStr;
}
function cloudRowPrice(row) {
  const p = row && row.price_credits != null ? row.price_credits : (row && row.price);
  return Math.max(0, Number(p) || 0);
}
function cloudRowOwned(row) {
  return !!(row && (row.owned || cloudRowPrice(row) <= 0));
}
function cloudRowZone(row) {
  const price = cloudRowPrice(row);
  if (price <= 0) return 'free';
  const raw = String((row && (row.category || row.zone)) || '').trim().toLowerCase();
  if (raw === 'low' || raw === 'high') return raw;
  return price < 200 ? 'low' : 'high';
}
function materialJobInfo(job) {
  if (!job) return null;
  return {
    status: job.status,
    progress: Number(job.progress) || 0,
    received: Number(job.received) || 0,
    total: Number(job.total) || 0,
    stage: job.stage || '',
    error: job.error || '',
    startedAt: Number(job.startedAt) || 0,
    finishedAt: Number(job.finishedAt) || 0
  };
}
const materialJobNotifyAt = new Map();
function notifyMaterialJob(kind, id, job, force = false) {
  if (!job) return;
  const key = kind + ':' + String(id);
  const now = Date.now();
  const terminal = ['ready', 'error', 'cancelled'].includes(job.status);
  if (!force && !terminal && now - (materialJobNotifyAt.get(key) || 0) < 1200) return;
  materialJobNotifyAt.set(key, now);
  if (materialJobNotifyAt.size > 400) {
    for (const k of materialJobNotifyAt.keys()) {
      if (materialJobNotifyAt.size <= 200) break;
      materialJobNotifyAt.delete(k);
    }
  }
  try {
    sseBroadcast('materials-job', { kind, id: String(id), job: materialJobInfo(job), at: now });
  } catch {}
}
function materialJobFor(id) {
  return materialDownloadJobs.get(id) || null;
}
function proxyJobFor(id) {
  return materialProxyJobs.get(id) || null;
}
function dropMaterialJob(id) {
  const dl = materialDownloadJobs.get(id);
  if (dl) {
    dl.cancelled = true;
    try { dl.controller && dl.controller.abort(); } catch {}
    materialDownloadJobs.delete(id);
  }
  const px = materialProxyJobs.get(id);
  if (px) {
    px.cancelled = true;
    materialProxyJobs.delete(id);
  }
}
function safeMaterialId(id) {
  return String(id || '').replace(/[^a-z0-9._-]/gi, '_');
}
function materialPartPath(id) {
  return path.join(MATERIAL_PART_DIR, safeMaterialId(id) + '.part');
}
function cloudAssetExt(row) {
  const raw = String((row && (row.file_url || row.fileUrl || row.download_url || row.url)) || '').trim();
  if (!raw) return '';
  let p = raw.split('?')[0].split('#')[0];
  try { p = new URL(raw, 'http://local').pathname; } catch {}
  const ext = path.extname(p).toLowerCase();
  return /^\.[a-z0-9]{2,5}$/.test(ext) ? ext : '';
}
function materialImageExt(row) {
  const ext = cloudAssetExt(row);
  return ['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif'].includes(ext) ? ext : '';
}

function enqueueMaterialDownload(id, row, opts = {}) {
  const key = String(id || '').trim();
  if (!key || !row) return null;
  if (!opts.force && materials.fileOf(key)) {
    const done = {
      id: key, status: 'ready', progress: 100, received: 0, total: 0,
      stage: '已在本地', error: '', startedAt: Date.now(), finishedAt: Date.now()
    };
    materialDownloadJobs.set(key, done);
    return done;
  }
  const existing = materialDownloadJobs.get(key);
  if (existing && (existing.status === 'downloading' || existing.status === 'queued')) return existing;
  const job = {
    id: key, status: 'queued', progress: 0, received: 0, total: 0,
    stage: '排队下载', error: '', startedAt: Date.now(), finishedAt: 0,
    controller: new AbortController(),
    row: { ...row }, opts: { ...opts }
  };
  materialDownloadJobs.set(key, job);
  materialDownloadQueue.push(key);
  pumpMaterialDownloads();
  notifyMaterialJob('download', key, job, true);
  return job;
}

function pumpMaterialDownloads() {
  while (materialDownloadActive < MATERIAL_DOWNLOAD_CONCURRENCY && materialDownloadQueue.length) {
    const id = materialDownloadQueue.shift();
    const job = materialDownloadJobs.get(id);
    if (!job || job.status !== 'queued') continue;
    materialDownloadActive++;
    job.status = 'downloading';
    job.stage = '连接云端素材';
    job.startedAt = Date.now();
    notifyMaterialJob('download', id, job, true);
    runMaterialDownload(job)
      .catch(e => {
        job.status = 'error';
        job.error = (e && e.message) || '下载失败';
        job.stage = '下载失败';
        job.finishedAt = Date.now();
      })
      .finally(() => {
        notifyMaterialJob('download', job.id, job, true);
        materialDownloadActive = Math.max(0, materialDownloadActive - 1);
        pumpMaterialDownloads();
      });
  }
}

async function downloadCloudFileToPart(url, partPath, job) {
  let existing = 0;
  try { existing = fs.statSync(partPath).size; } catch {}
  const headers = {};
  if (existing > 0) headers.Range = `bytes=${existing}-`;
  const signal = job.controller && job.controller.signal;
  let resp = await fetch(url, { headers, signal });
  if (resp.status === 416 && existing > 0) {
    // 本地断点文件已经失效或比云端文件更长，删掉重下
    try { fs.unlinkSync(partPath); } catch {}
    existing = 0;
    resp = await fetch(url, { signal });
  }
  if (!resp.ok && resp.status !== 206) {
    throw new Error('云端素材下载失败（HTTP ' + resp.status + '）');
  }
  if (!resp.body) throw new Error('云端未返回文件内容');
  const append = resp.status === 206 && existing > 0;
  if (!append) existing = 0;
  let total = 0;
  if (resp.status === 206) {
    const m = /bytes\s+\d+-\d+\/(\d+)/i.exec(resp.headers.get('content-range') || '');
    if (m) total = Number(m[1]) || 0;
  }
  if (!total) total = Number(resp.headers.get('content-length')) || 0;
  job.received = existing;
  job.total = total || Number(job.total) || 0;
  job.progress = job.total ? Math.min(99, Math.floor(job.received / job.total * 100)) : 0;
  job.stage = append ? '断点续传中' : '下载中';
  notifyMaterialJob('download', job.id, job, true);
  const progress = new Transform({
    transform(chunk, enc, cb) {
      job.received += chunk.length;
      if (job.total) job.progress = Math.min(99, Math.floor(job.received / job.total * 100));
      notifyMaterialJob('download', job.id, job);
      cb(null, chunk);
    }
  });
  await pipeline(Readable.fromWeb(resp.body), progress, fs.createWriteStream(partPath, { flags: append ? 'a' : 'w' }));
  const got = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
  if (job.total && got < job.total) {
    throw new Error('下载不完整，已保留断点（' + got + '/' + job.total + ' 字节）');
  }
  job.received = got;
  job.total = got;
  job.progress = 99;
  return got;
}

async function runMaterialDownload(job) {
  const id = job.id;
  const row = job.row || {};
  const safe = safeMaterialId(id);
  const partPath = materialPartPath(id);
  let tmpOut = '';
  let createdFinal = '';
  let createdThumb = '';
  try {
    const target = resolveCloudAssetUrl(row.file_url || row.fileUrl || row.download_url || row.url || '');
    if (!target) throw new Error('云端素材缺少下载地址');
    await downloadCloudFileToPart(target, partPath, job);
    if (job.cancelled) throw new Error('下载已取消');
    job.stage = '检查视频兼容性';

    const ext = materialImageExt(row);
    const old = materials.find(id);
    const oldFile = old && old.custom ? old.file : '';
    const oldThumb = old && old.custom ? old.thumb : '';

    if (ext) {
      // 图片素材无需转码
      const outExt = ext === '.jpeg' ? '.jpg' : ext;
      const finalName = safe + outExt;
      const finalPath = path.join(materials.DIR, finalName);
      fs.copyFileSync(partPath, finalPath);
      try { fs.unlinkSync(partPath); } catch {}
      if (oldFile && oldFile !== finalName) { try { fs.unlinkSync(path.join(materials.DIR, oldFile)); } catch {} }
      materials.clearLocalVariant(id);
      const item = materials.addCloudLocal({
        id, title: row.title || id, seconds: Number(row.seconds) || 5,
        width: Number(row.width) || 0, height: Number(row.height) || 0,
        badge: '云端素材', zone: cloudRowZone(row),
        price: cloudRowPrice(row), style: row.style || '',
        file: finalName, thumb: finalName
      });
      job.material = item;
      job.status = 'ready';
      job.progress = 100;
      job.stage = '已下载到本地';
      job.finishedAt = Date.now();
      return;
    }

    const ff = audio.locate(config.readConfig().app);
    if (!ff.ffmpeg || !ff.ffprobe) throw new Error('缺少 ffmpeg/ffprobe，无法完成素材兼容处理');
    const assetExt = cloudAssetExt(row) || '.mp4';
    tmpOut = path.join(materials.DIR, safe + '.out-' + Date.now() + '.mp4');
    // 直接以断点文件作为输入，失败时保留 .part 供续传；成功后删除
    const out = await materialMedia.normalizeToMp4(ff.ffmpeg, ff.ffprobe, partPath, tmpOut, {
      ext: assetExt
    });
    if (job.cancelled) throw new Error('下载已取消');
    const finalName = safe + '.mp4';
    const finalPath = path.join(materials.DIR, finalName);
    try { if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath); } catch {}
    fs.renameSync(tmpOut, finalPath);
    tmpOut = '';
    createdFinal = finalPath;
    try { fs.unlinkSync(partPath); } catch {}

    job.stage = '生成缩略图';
    const thumbName = safe + '.jpg';
    const thumbPath = path.join(materials.DIR, thumbName);
    let hasThumb = false;
    try {
      hasThumb = await materialMedia.makeThumb(ff.ffmpeg, finalPath, thumbPath);
      if (hasThumb) createdThumb = thumbPath;
    } catch { hasThumb = false; }

    if (oldFile && oldFile !== finalName) { try { fs.unlinkSync(path.join(materials.DIR, oldFile)); } catch {} }
    if (oldThumb && oldThumb !== thumbName && oldThumb !== (hasThumb ? thumbName : '')) {
      try { fs.unlinkSync(path.join(materials.DIR, oldThumb)); } catch {}
    }
    if (job.cancelled) throw new Error('下载已取消');
    materials.clearLocalVariant(id);
    const item = materials.addCloudLocal({
      id,
      title: row.title || id,
      seconds: out.duration || Number(row.seconds) || 1,
      width: out.width || 0,
      height: out.height || 0,
      codec: 'h264',
      fps: out.info && out.info.videoFps,
      badge: '云端素材',
      zone: cloudRowZone(row),
      price: cloudRowPrice(row),
      style: row.style || '',
      file: finalName,
      thumb: hasThumb ? thumbName : '',
      proxyFile: ''
    });
    job.material = item;
    job.action = out.action;
    job.reason = out.reason;
    job.status = 'ready';
    job.progress = 100;
    job.stage = '已下载到本地';
    job.finishedAt = Date.now();
  } catch (e) {
    job.status = 'error';
    job.error = (e && e.message) || '下载失败';
    job.stage = '下载失败';
    job.finishedAt = Date.now();
    if (tmpOut) { try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {} }
    if (job.cancelled) {
      job.status = 'cancelled';
      job.error = '已取消';
      job.stage = '已取消';
      if (createdFinal) { try { fs.unlinkSync(createdFinal); } catch {} }
      if (createdThumb) { try { fs.unlinkSync(createdThumb); } catch {} }
      try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch {}
      return;
    }
    // .part 保留用于断点续传，不在这里删除
  }
}

function enqueueMaterialProxy(id) {
  const key = String(id || '').trim();
  const existing = materialProxyJobs.get(key);
  if (existing && (existing.status === 'generating' || existing.status === 'queued')) return existing;
  const m = materials.find(key);
  const src = materials.fileOf(key);
  if (!m || !src) {
    const e = new Error('请先把素材下载到本地');
    e.code = 'not-local';
    throw e;
  }
  const h = Number(m.height) || 0;
  const w = Number(m.width) || 0;
  if ((h > 0 && h <= 1080) && (w <= 1920)) {
    const e = new Error('该素材已是 1080p 及以下，无需生成流畅版');
    e.code = 'not-4k';
    throw e;
  }
  if (materials.fileOf(key, { quality: '1080p' })) {
    const done = { id: key, status: 'ready', progress: 100, stage: '已生成', error: '', startedAt: Date.now(), finishedAt: Date.now() };
    materialProxyJobs.set(key, done);
    return done;
  }
  const job = { id: key, status: 'queued', progress: 0, stage: '排队生成 1080p', error: '', startedAt: Date.now(), finishedAt: 0 };
  materialProxyJobs.set(key, job);
  materialProxyQueue.push(key);
  pumpMaterialProxies();
  notifyMaterialJob('proxy', key, job, true);
  return job;
}

function pumpMaterialProxies() {
  if (materialProxyActive > 0) return;
  while (materialProxyQueue.length) {
    const id = materialProxyQueue.shift();
    const job = materialProxyJobs.get(id);
    if (!job || job.status !== 'queued') continue;
    materialProxyActive++;
    job.status = 'generating';
    job.stage = '生成 1080p 流畅版';
    job.startedAt = Date.now();
    notifyMaterialJob('proxy', id, job, true);
    runMaterialProxy(job)
      .catch(e => {
        job.status = 'error';
        job.error = (e && e.message) || '生成失败';
        job.stage = '生成失败';
        job.finishedAt = Date.now();
      })
      .finally(() => {
        notifyMaterialJob('proxy', job.id, job, true);
        materialProxyActive = Math.max(0, materialProxyActive - 1);
        pumpMaterialProxies();
      });
    break;
  }
}

async function runMaterialProxy(job) {
  const id = job.id;
  const src = materials.fileOf(id);
  if (!src) throw new Error('原素材文件缺失，无法生成流畅版');
  const ff = audio.locate(config.readConfig().app);
  if (!ff.ffmpeg || !ff.ffprobe) throw new Error('缺少 ffmpeg/ffprobe，无法生成 1080p');
  const safe = safeMaterialId(id);
  const finalName = safe + '-1080.mp4';
  const finalPath = path.join(materials.DIR, finalName);
  const tmpOut = path.join(materials.DIR, safe + '-1080.out-' + Date.now() + '.mp4');
  try {
    const out = await materialMedia.make1080Proxy(ff.ffmpeg, ff.ffprobe, src, tmpOut);
    if (job.cancelled) throw new Error('已取消');
    try { if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath); } catch {}
    fs.renameSync(tmpOut, finalPath);
    materials.setLocalVariant(id, '1080p', { file: finalName, width: out.width, height: out.height });
    job.material = materials.list().find(x => x.id === id) || null;
    job.status = 'ready';
    job.progress = 100;
    job.stage = '1080p 已就绪';
    job.finishedAt = Date.now();
  } finally {
    try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
  }
}

/* ---------- 外接 U 盘 / 移动硬盘：默认自动检测 + 自动扫描进曲库 ---------- */
const externalScanState = {
  watcherStarted: false,
  checking: false,
  pending: false,
  drives: [],
  at: 0,
  autoScanned: new Map(),
  lastScan: null,
  quickRoots: new Set()
};
function externalDriveKey(d) {
  return [String((d && d.path) || '').toLowerCase(), String((d && d.serial) || '').toLowerCase(), String((d && d.size) || '0')].join('|');
}
function externalDriveLabel(d) {
  return String((d && (d.label || d.name || d.model)) || (d && d.path) || '外接设备');
}
async function externalScanDrive(d, opts = {}) {
  let r;
  try { r = await library.scanAsync(d.path); } catch (e) { r = { error: (e && e.message) || '扫描失败' }; }
  const ok = !!(r && !r.error);
  const entry = {
    at: Date.now(), path: d.path || '', label: externalDriveLabel(d), auto: !!opts.auto, ok,
    scanned: Number(r && r.scanned) || 0, added: Number(r && r.added) || 0,
    total: Number(r && r.total) || 0, error: (r && r.error) || ''
  };
  externalScanState.lastScan = entry;
  if (ok) externalScanState.autoScanned.set(externalDriveKey(d), entry.at);
  try { sseBroadcast('library', { type: 'external-scanned', ...entry }); } catch {}
  return entry;
}
function enrichExternalDrives(drives) {
  const roots = library.getRoots();
  const rootKeys = new Set(roots.map(r => library.rootKey(r)));
  let items = [];
  try { items = library.list(); } catch {}
  return (Array.isArray(drives) ? drives : []).map(d => {
    const base = String(d.path || '');
    const normBase = process.platform === 'win32' ? base.toLowerCase() : base;
    const prefix = normBase.endsWith('\\') || normBase.endsWith('/') ? normBase : normBase + (process.platform === 'win32' ? '\\' : '/');
    let count = 0;
    for (const x of items) {
      if (!x || !x.path) continue;
      let p = String(x.path);
      if (process.platform === 'win32') p = p.toLowerCase();
      if (p === normBase.replace(/\\$/, '') || p.startsWith(prefix)) count++;
    }
    return {
      ...d,
      label: externalDriveLabel(d),
      sizeText: externalDrives.formatBytes(d.size),
      freeText: externalDrives.formatBytes(d.free),
      count,
      inRoots: rootKeys.has(library.rootKey(d.path)),
      lastScannedAt: externalScanState.autoScanned.get(externalDriveKey(d)) || 0
    };
  });
}
async function getExternalDrivesPayload(opts = {}) {
  let res;
  try {
    res = opts.force
      ? await externalDrives.listExternalDrives({ force: true })
      : await externalDrives.listExternalDrives({ maxAgeMs: Number(opts.maxAgeMs) || 15000 });
  } catch (e) {
    res = { ok: false, platform: process.platform, drives: [], error: (e && e.message) || String(e), at: Date.now() };
  }
  externalScanState.drives = Array.isArray(res.drives) ? res.drives : [];
  externalScanState.at = Number(res.at) || Date.now();
  return {
    ok: true,
    platform: res.platform || process.platform,
    drives: enrichExternalDrives(externalScanState.drives),
    prefs: library.getPrefs(),
    lastScan: externalScanState.lastScan,
    error: res.error || ''
  };
}
async function refreshExternalDrivesAndAutoScan(reason = 'manual') {
  if (externalScanState.checking) { externalScanState.pending = true; return null; }
  externalScanState.checking = true;
  try {
    const res = await externalDrives.listExternalDrives({ force: true });
    const drives = Array.isArray(res.drives) ? res.drives : [];
    externalScanState.drives = drives;
    externalScanState.at = Number(res.at) || Date.now();
    const presentKeys = new Set(drives.map(externalDriveKey));
    const presentPaths = new Set(drives.map(d => String(d.path || '').toLowerCase().replace(/[\\/]+$/, '')));
    for (const k of [...externalScanState.autoScanned.keys()]) {
      const p = String(k.split('|')[0] || '').replace(/[\\/]+$/, '');
      if (!presentKeys.has(k) && !presentPaths.has(p)) externalScanState.autoScanned.delete(k);
    }
    const prefs = library.getPrefs();
    if (prefs.autoDetectExternal !== false) {
      for (const d of drives) {
        const k = externalDriveKey(d);
        if (externalScanState.autoScanned.has(k)) continue;
        externalScanState.autoScanned.set(k, Date.now());
        await new Promise(r => setImmediate(r));
        try {
          const entry = await externalScanDrive(d, { auto: true });
          if (entry.error) externalScanState.autoScanned.delete(k);
          if (reason === 'startup' || entry.error || entry.added || entry.scanned) {
            console.log(`[library] ${reason === 'startup' ? '检测到外接设备' : '外接设备有变化'} ${d.path}（${externalDriveLabel(d)}）：发现 ${entry.scanned} 个音频，新增 ${entry.added} 首${entry.error ? '，' + entry.error : ''}`);
          }
        } catch (e) {
          externalScanState.autoScanned.delete(k);
          console.warn('[library] 外接设备扫描失败', d.path, (e && e.message) || e);
        }
      }
    }
    return { res, drives: enrichExternalDrives(drives) };
  } catch (e) {
    return null;
  } finally {
    externalScanState.checking = false;
    if (externalScanState.pending) {
      externalScanState.pending = false;
      setTimeout(() => { refreshExternalDrivesAndAutoScan('deferred').catch(() => {}); }, 400).unref?.();
    }
  }
}
function startExternalDriveWatcher() {
  if (externalScanState.watcherStarted) return;
  externalScanState.watcherStarted = true;
  externalScanState.quickRoots = new Set(externalDrives.quickMountRoots());
  // 启动后先完整检测一次（已插着的 U 盘 / 移动硬盘直接识别并索引）
  setTimeout(() => { refreshExternalDrivesAndAutoScan('startup').catch(() => {}); }, 1800).unref?.();
  let triggerTimer = null;
  const triggerRefresh = (reason) => {
    if (triggerTimer) return;
    triggerTimer = setTimeout(() => {
      triggerTimer = null;
      refreshExternalDrivesAndAutoScan(reason).catch(() => {});
    }, 900);
    if (triggerTimer.unref) triggerTimer.unref();
  };
  // 只读盘符 / /Volumes 的轻量探测：插入或拔出后 1.5 秒内发现，再触发完整识别
  const quick = setInterval(() => {
    const next = new Set(externalDrives.quickMountRoots());
    let added = false; let removed = false;
    for (const p of next) { if (!externalScanState.quickRoots.has(p)) { added = true; break; } }
    for (const p of externalScanState.quickRoots) { if (!next.has(p)) { removed = true; break; } }
    externalScanState.quickRoots = next;
    if (added || removed) triggerRefresh(added ? 'mount-change' : 'unmount');
  }, 1500);
  if (quick.unref) quick.unref();
  // 低频兜底刷新（已挂载但非新盘符的移动硬盘、驱动状态变化等）
  const full = setInterval(() => {
    try { if (library.getPrefs().autoDetectExternal !== false) refreshExternalDrivesAndAutoScan('periodic').catch(() => {}); } catch {}
  }, 60000);
  if (full.unref) full.unref();
}

/* 祝福视频模板（.fyv 加密保险库），模板名沿用源项目 10 套预设 */
const BLESSING_TEMPLATES = [
  { id: '01', name: '苍穹金龙破云', tag: '免费大片' },
  { id: '02', name: '金殿神龙降临', tag: '免费大片' },
  { id: '03', name: '粉红花海超跑', tag: '免费大片' },
  { id: '04', name: '鎏金劳斯莱斯', tag: '免费大片' },
  { id: '05', name: '碧海豪华游艇', tag: '免费大片' },
  { id: '06', name: '熔岩烈焰麒麟', tag: '免费大片' },
  { id: '07', name: '云海破晓金光', tag: '免费动效' },
  { id: '08', name: '黄金盛典殿堂', tag: '免费动效' },
  { id: '09', name: '赛博激光矩阵', tag: '免费动效' },
  { id: '10', name: '鎏金星河流星', tag: '免费动效' }
];
const BLESSING_DIR = path.join(PUBLIC, 'assets', 'blessing-templates');

// 识别缓存：按「原始音频哈希 + 模型 + 语言」跨重启复用，避免重复扣费
const recognitionCache = makeCache(config.DATA_DIR, {
  audioExists: id => !!(projects.findAudio(id) || audioStore.has(id))
});
const recognitionHistory = makeHistory(config.DATA_DIR);
const recognitionMetrics = createRecognitionMetrics();

// 每次启动生成一次会话 Token：页面拿到 HttpOnly Cookie，重启后旧页面会 401 并自动刷新
const SESSION_TOKEN = auth.newToken();
// 手机祝福页专用 token：只允许看大屏状态/发祝福，不能调用主应用接口
const GUEST_TOKEN = auth.newToken();

// 外部控制桥（Stream Deck / 快捷脚本）专用 Key：只允许调用 /api/control/action，不能读取曲库或工程
const CONTROL_KEY_FILE = path.join(config.DATA_DIR, 'control-key.json');
let CONTROL_KEY = '';
function loadControlKey() {
  try {
    const raw = JSON.parse(fs.readFileSync(CONTROL_KEY_FILE, 'utf8'));
    if (raw && typeof raw.key === 'string' && raw.key.length >= 16) return raw.key;
  } catch {}
  const key = crypto.randomBytes(18).toString('hex');
  try {
    fs.mkdirSync(path.dirname(CONTROL_KEY_FILE), { recursive: true });
    fs.writeFileSync(CONTROL_KEY_FILE, JSON.stringify({ key, createdAt: Date.now() }, null, 2));
  } catch (e) { console.warn('[control] 写入控制 Key 失败:', e && e.message); }
  return key;
}
CONTROL_KEY = loadControlKey();
function checkControlKey(req, url) {
  const provided = String(req.headers['x-yinshu-control-key'] || url.searchParams.get('key') || '');
  if (!provided || !CONTROL_KEY || provided.length !== CONTROL_KEY.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(CONTROL_KEY)); } catch { return false; }
}

/** 把工程里的音频重新登记到内存（服务重启后仍可播放/导出） */
function dirBytes(dir) {
  let total = 0;
  try {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const st = fs.lstatSync(full);
      total += st.isDirectory() ? dirBytes(full) : st.size;
    }
  } catch {}
  return total;
}

const ANALYSIS_CACHE_FILE = path.join(config.DATA_DIR, 'audio-analysis.json');
let analysisCache = null;
function loadAnalysisCache() {
  if (analysisCache) return analysisCache;
  try { analysisCache = JSON.parse(fs.readFileSync(ANALYSIS_CACHE_FILE, 'utf8')) || {}; }
  catch { analysisCache = {}; }
  return analysisCache;
}
function saveAnalysisCache() {
  try {
    fs.mkdirSync(path.dirname(ANALYSIS_CACHE_FILE), { recursive: true });
    fs.writeFileSync(ANALYSIS_CACHE_FILE, JSON.stringify(analysisCache || {}, null, 2));
  } catch {}
}
async function analyzeSong(song, ffmpeg) {
  if (!song || !fs.existsSync(song.path)) throw new Error('歌曲文件不存在');
  const st = fs.statSync(song.path);
  const key = `${song.id}:${st.size}:${Math.round(st.mtimeMs)}`;
  const cache = loadAnalysisCache();
  if (cache[key]) return { ...cache[key], cached: true };
  const result = await audioAnalysis.analyze(ffmpeg, song.path, { seconds: 90 });
  cache[key] = result;
  saveAnalysisCache();
  return { ...result, cached: false };
}

function registerAudio(audioId, info) {
  if (!audioId || audioStore.has(audioId)) return;
  if (info && info.remoteUrl) {
    audioStore.set(audioId, {
      path: null, remoteUrl: info.remoteUrl, mime: info.mime || 'audio/mpeg',
      name: info.name || 'remote', durationMs: Number(info.durationMs) || 0
    });
    return;
  }
  const file = projects.findAudio(audioId);
  if (!file) return;
  const ext = path.extname(file).toLowerCase();
  audioStore.set(audioId, {
    path: file,
    mime: AUDIO_MIME[ext] || 'application/octet-stream',
    name: (info && info.name) || path.basename(file),
    durationMs: Number(info && info.durationMs) || 0
  });
}

function saveSubtitle(id, tl) {
  try {
    fs.writeFileSync(subtitleFile(id), JSON.stringify(tl), 'utf8');
  } catch (e) {
    console.warn('[subtitle] 保存失败：', e.message);
  }
}

function loadSubtitle(id) {
  try {
    return JSON.parse(fs.readFileSync(subtitleFile(id), 'utf8'));
  } catch {
    return null;
  }
}

/* ── 现场歌曲绑定：读盘软件 ↔ 歌词工程 ↔ 大屏 ───────────────────── */

function sameTrackPath(a, b) {
  const na = trackBindingsKeyPath(a);
  const nb = trackBindingsKeyPath(b);
  return !!na && na === nb;
}
function trackBindingsKeyPath(file) {
  let s = String(file == null ? '' : file).trim();
  if (!s) return '';
  try { s = path.resolve(s); } catch {}
  return process.platform === 'win32' ? s.toLowerCase() : s;
}
function findLibraryByPath(file) {
  const target = trackBindingsKeyPath(file);
  if (!target) return null;
  return library.list().find(x => trackBindingsKeyPath(x.path) === target) || null;
}
/**
 * 读盘软件（rekordbox 的 UIA 探针）给不出文件路径时，按曲名/歌手去曲库目录里找对应音频文件。
 * 文件名常与界面标题不完全一致（如缺少 remix 后缀、带不同括号说明），因此按「完整标题 / 去括号核心标题 / 主标题」
 * 分层匹配，并用时长排除同名不同版本；找不到返回 null。
 */
function stripTrackTitleDecor(s) {
  return String(s || '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[\(（\[【\{<][^\)）\]】\}>]*[\)）\]】\}>]/g, ' ')
    .replace(/\b(?:feat\.?|ft\.?|featuring)\b.*$/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function trackTitleProfile(title) {
  const raw = String(title || '').trim().replace(/\.[a-z0-9]{2,5}$/i, '').trim();
  const leadRaw = raw.split(/[\(（\[【\{<]/)[0].trim();
  const full = normTrackText(raw);
  const core = normTrackText(stripTrackTitleDecor(raw)) || full;
  const lead = normTrackText(leadRaw) || core || full;
  return { raw, full, core, lead };
}
function scoreTrackFileName(fileName, title, artist, wantDurMs, itemDurMs) {
  const prof = trackTitleProfile(title);
  const candRaw = String(fileName || '').trim().replace(/\.[a-z0-9]{2,5}$/i, '').trim();
  const candFull = normTrackText(candRaw);
  const candCore = normTrackText(stripTrackTitleDecor(candRaw)) || candFull;
  const artistN = normTrackText(artist || '');
  if (!candFull) return { score: -1, titleMatch: false, artistMatch: false };
  const wd = Number(wantDurMs) || 0;
  const id = Number(itemDurMs) || 0;
  if (wd > 0 && id > 0 && Math.abs(wd - id) > 5000) return { score: -1, titleMatch: false, artistMatch: false };
  const tiers = [
    { v: prof.full, exact: 240, inc: 170 },
    { v: prof.core, exact: 220, inc: 150 },
    { v: prof.lead, exact: 190, inc: 120 }
  ];
  let score = 0;
  let titleMatch = false;
  const seenVals = new Set();
  for (const tier of tiers) {
    const t = tier.v;
    if (!t || t.length < 2 || seenVals.has(t)) continue;
    seenVals.add(t);
    if (candFull === t || candCore === t) {
      score = Math.max(score, tier.exact);
      titleMatch = true;
    } else if (candFull.includes(t)) {
      score = Math.max(score, tier.inc + Math.min(30, Math.round((t.length / Math.max(1, candFull.length)) * 30)));
      titleMatch = true;
    } else if (candCore.includes(t)) {
      score = Math.max(score, tier.inc - 10 + Math.min(25, Math.round((t.length / Math.max(1, candCore.length)) * 25)));
      titleMatch = true;
    } else if (t.includes(candFull) && candFull.length >= 2) {
      score = Math.max(score, 95 + Math.min(25, candFull.length * 3));
      titleMatch = true;
    }
  }
  const artistMatch = artistN.length >= 2 && (candFull.includes(artistN) || candCore.includes(artistN));
  if (artistMatch) score += titleMatch ? 25 : 45;
  if (titleMatch && wd > 0 && id > 0) score += Math.max(0, 20 - Math.round(Math.abs(wd - id) / 500));
  return { score, titleMatch, artistMatch, exact: titleMatch && (candFull === prof.full || candCore === prof.core) };
}
function scoreAudioCandidate(info, title, artist, wantDurMs) {
  // info: { path, name, title, artist, durationMs }
  const srcPath = String((info && (info.path || info.name)) || '');
  const base = path.basename(srcPath, path.extname(srcPath));
  let tagTitle = String((info && info.title) || '').trim();
  let tagArtist = String((info && info.artist) || '').trim();
  if (!tagTitle && !tagArtist && info && info.path) {
    // 老索引可能没有标签字段：匹配时补读一次（带缓存），随机文件名歌曲才能命中
    try { const tags = readAudioTags(info.path); tagTitle = tags.title || ''; tagArtist = tags.artist || ''; } catch {}
  }
  const usableArtist = tagArtist && !/^(?:https?:\/\/|www\.)|\.(?:com|cn|net|org|top|vip|xyz|me|cc)\b/i.test(tagArtist) ? tagArtist : '';
  const labels = [];
  if (tagTitle) labels.push(tagTitle);
  if (usableArtist && !(tagTitle && tagTitle.includes(usableArtist))) labels.push(usableArtist + ' - ' + (tagTitle || base));
  if (base) labels.push(base);
  const seen = new Set();
  let best = { score: -1, titleMatch: false, artistMatch: false, exact: false };
  for (const label of labels) {
    const k = label.toLowerCase();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    const sc = scoreTrackFileName(label, title, artist, wantDurMs, (info && info.durationMs) || 0);
    if (sc.score > best.score) best = sc;
  }
  return best;
}
const _librarySongMatchCache = new Map();
function findLibrarySongByTitle(title, durationMs, artist) {
  const prof = trackTitleProfile(title);
  if (!prof.full || prof.full.length < 2) return null;
  const genericTitle = !prof.lead || prof.lead.length < 2 || /音术dj音乐学院|dj音乐学院|未知艺术家|unknownartist|unknown/.test(prof.lead);
  const dur = Number(durationMs) || 0;
  const stamp = (() => {
    try { const s = fs.statSync(library.FILE); return s.mtimeMs + ':' + s.size; } catch { return '0'; }
  })();
  const cacheKey = [prof.full, dur, normTrackText(artist || '')].join('|');
  const cached = _librarySongMatchCache.get(cacheKey);
  if (cached && cached.stamp === stamp) {
    if (!cached.item) return null;
    try { if (fs.statSync(cached.item.path).isFile()) return cached.item; } catch {}
    _librarySongMatchCache.delete(cacheKey);
  }
  const hits = library.list().filter(x => x && x.path);
  let best = null, bestScore = 0, bestDiff = Infinity;
  for (const x of hits) {
    try { if (!fs.statSync(x.path).isFile()) continue; } catch { continue; }
    const sc = scoreAudioCandidate(x, title, artist, dur);
    if (sc.score <= 0) continue;
    // 具体曲名必须标题命中；只有泛化标签才允许退到歌手匹配，避免仅凭歌手把别的歌文件回填到当前曲目
    if (!sc.titleMatch && (!genericTitle || !sc.artistMatch)) continue;
    const diff = dur > 0 && Number(x.durationMs) > 0 ? Math.abs(dur - Number(x.durationMs)) : Infinity;
    if (diff !== Infinity && diff > 5000) continue;
    if (sc.score > bestScore || (sc.score === bestScore && diff < bestDiff)) {
      best = x; bestScore = sc.score; bestDiff = diff;
    }
  }
  if (_librarySongMatchCache.size > 200) _librarySongMatchCache.clear();
  _librarySongMatchCache.set(cacheKey, { stamp, item: best });
  return best || null;
}
function isGenericTrackTitle(title) {
  const prof = trackTitleProfile(title);
  return !prof.full || prof.full.length < 2 || !prof.lead || prof.lead.length < 2
    || /音术dj音乐学院|dj音乐学院|未知艺术家|unknownartist|unknown/.test(prof.lead);
}
function trackTitlesCompatible(a, b) {
  const pa = trackTitleProfile(a);
  const pb = trackTitleProfile(b);
  const xs = [pa.full, pa.core, pa.lead].filter(x => x && x.length >= 2);
  const ys = [pb.full, pb.core, pb.lead].filter(x => x && x.length >= 2);
  for (const x of xs) {
    for (const y of ys) {
      if (x === y) return true;
      if (Math.min(x.length, y.length) >= 4 && (x.includes(y) || y.includes(x))) return true;
    }
  }
  return false;
}
/** 绑定必须真的属于当前曲目；对不上就丢弃，不能再拿当前 trackKey 强行包装。 */
function bindingMatchesTarget(target, binding) {
  if (!target || !binding) return false;
  const targetFile = target.file || '';
  const bindingPath = binding.path || '';
  if (targetFile && bindingPath && !sameTrackPath(targetFile, bindingPath)) return false;
  if (target.songId && binding.songId && target.songId !== binding.songId) {
    if (!targetFile || !bindingPath || !sameTrackPath(targetFile, bindingPath)) return false;
  }
  if (targetFile) {
    const song = findLibraryByPath(targetFile);
    if (song && song.projectId && binding.projectId && song.projectId !== binding.projectId) return false;
    if (binding.projectId) {
      const p = projects.load(binding.projectId);
      if (p && projectOwnedByOtherFile(p, targetFile)) return false;
    }
    if (!bindingPath) {
      const comparableSong = song || (target.songId ? library.get(target.songId) : null);
      if (comparableSong && comparableSong.projectId && binding.projectId && comparableSong.projectId !== binding.projectId) return false;
      if (!comparableSong && target.title && binding.title && !trackTitlesCompatible(target.title, binding.title)) return false;
    }
  } else if (target.songId) {
    const song = library.get(target.songId);
    if (song && song.projectId && binding.projectId && song.projectId !== binding.projectId) return false;
  }
  return true;
}
function findBindingForProject(projectId) {
  if (!projectId) return null;
  return trackBindings.list().find(b => b && b.projectId === projectId) || null;
}
const _probeDurationCache = new Map();
async function probeAudioDurationMs(file) {
  const abs = path.resolve(file);
  let st = null;
  try { st = fs.statSync(abs); } catch { return 0; }
  const key = abs + '|' + st.size + '|' + Math.round(st.mtimeMs);
  if (_probeDurationCache.has(key)) return _probeDurationCache.get(key);
  let ms = 0;
  try {
    const ff = audio.locate(config.readConfig().app);
    if (ff.ffprobe) {
      const info = await audio.probeDuration(ff.ffprobe, abs);
      ms = Math.round((Number(info.duration) || 0) * 1000);
    }
  } catch {}
  _probeDurationCache.set(key, ms);
  return ms;
}

const _localAudioListCache = { at: 0, rootsKey: '', files: [] };
function collectLocalAudioFiles(extraRoots = []) {
  const roots = new Set();
  const addRoot = r => {
    const s = String(r || '').trim();
    if (!s) return;
    try { const abs = path.resolve(s); if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) roots.add(abs); } catch {}
  };
  const home = os.homedir();
  // 用户常用目录优先，数据缓存目录其次（避免纯时长匹配时先扫一堆缓存音频）
  for (const r of [path.join(home, 'Desktop'), path.join(home, 'Desktop', 'music'), path.join(home, 'Downloads'), path.join(home, 'Music')]) addRoot(r);
  try {
    const lib = JSON.parse(fs.readFileSync(path.join(config.DATA_DIR, 'library.json'), 'utf8'));
    for (const r of (Array.isArray(lib.roots) ? lib.roots : [])) addRoot(r);
  } catch {}
  for (const r of extraRoots) addRoot(r);
  const rootsKey = [...roots].sort().join('|');
  if (_localAudioListCache.files.length && _localAudioListCache.rootsKey === rootsKey && Date.now() - _localAudioListCache.at < 15000) {
    return _localAudioListCache.files.map(f => ({ ...f }));
  }
  const audioExt = new Set(['.mp3', '.wav', '.m4a', '.flac', '.aac', '.ogg', '.wma', '.aiff', '.ape']);
  const skipDirs = new Set(['node_modules', '.git', '$recycle.bin', 'system volume information', 'appdata', 'windows', 'program files', 'program files (x86)']);
  const out = [];
  const seen = new Set();
  const walk = (dir, depth) => {
    if (depth > 3 || out.length >= 4000) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= 4000) return;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name.startsWith('.') || skipDirs.has(e.name.toLowerCase())) continue;
        // 数据缓存目录里的音频不是用户曲库文件，跳过
        if (path.resolve(p).toLowerCase() === path.resolve(TMP).toLowerCase()) continue;
        walk(p, depth + 1);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (!audioExt.has(ext)) continue;
        const k = process.platform === 'win32' ? p.toLowerCase() : p;
        if (seen.has(k)) continue;
        let st;
        try { st = fs.statSync(p); } catch { continue; }
        if (!st.isFile() || st.size <= 0 || st.size > MAX_UPLOAD) continue;
        seen.add(k);
        out.push({ path: p, name: e.name, base: path.basename(e.name, ext), size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  };
  for (const r of roots) walk(r, 0);
  if (out.length) {
    _localAudioListCache.at = Date.now();
    _localAudioListCache.rootsKey = rootsKey;
    _localAudioListCache.files = out.map(f => ({ ...f }));
  }
  return out;
}

/**
 * 读盘软件只给出曲名/艺人/时长、没有文件路径时，自动定位本地真实音频：
 * 1) 优先按文件名/曲名包含 + 艺人匹配；
 * 2) 再用现场时长（±5 秒）校验，避免同名/共享标签错配；
 * 3) 标签是泛化值（如 superdj 共用标签）时，按时长在本地候选音频中唯一匹配。
 */
async function findLocalAudioByTrack({ title, artist, durationMs, extraFile } = {}) {
  if (isSystemNotice(title) || isSystemNotice(artist)) return null;
  if (extraFile) {
    try { if (fs.statSync(extraFile).isFile()) return { file: path.resolve(extraFile), durationMs: Number(durationMs) || 0, reason: 'given' }; } catch {}
  }
  // 优先查 rekordbox master.db / OneLibrary / XML：直接按原路径与 U 盘换盘符后的相对路径解析，
  // 比扫描桌面/音乐目录更准，也避免“只识别到标题”就报 no-deck-file。
  try {
    const rbHit = rekordboxLibrary.lookup({ title, artist, durationMs });
    if (rbHit && rbHit.exists && rbHit.resolvedFile) {
      try {
        const st = fs.statSync(rbHit.resolvedFile);
        if (st.isFile() && st.size > 0 && st.size <= MAX_UPLOAD) {
          return {
            file: path.resolve(rbHit.resolvedFile),
            durationMs: Number(rbHit.durationMs) || Number(durationMs) || 0,
            reason: 'rekordbox-library',
            libraryTitle: rbHit.title || '',
            libraryArtist: rbHit.artist || '',
            librarySource: rbHit.source || ''
          };
        }
      } catch {}
    }
  } catch {}
  // Serato 4/5 曲库：只读 master.sqlite，按 portable_id 相对路径在当前卷重定位；U 盘换盘符同样适用。
  try {
    const srHit = seratoLibrary.lookup({ title, artist, durationMs, file: extraFile });
    if (srHit && srHit.exists && srHit.resolvedFile) {
      try {
        const st = fs.statSync(srHit.resolvedFile);
        if (st.isFile() && st.size > 0 && st.size <= MAX_UPLOAD) {
          return {
            file: path.resolve(srHit.resolvedFile),
            durationMs: Number(srHit.durationMs) || Number(durationMs) || 0,
            reason: 'serato-library',
            libraryTitle: srHit.title || '',
            libraryArtist: srHit.artist || '',
            librarySource: srHit.source || ''
          };
        }
      } catch {}
    }
  } catch {}
  const dur = Math.max(0, Number(durationMs) || 0);
  const titleN = normTrackText(title || '');
  const artistN = normTrackText(artist || '');
  const genericTitle = !titleN || titleN.length < 2 || /音术dj音乐学院|dj音乐学院|未知艺术家|unknownartist|unknown/.test(titleN);
  const knownDur = new Map();
  const files = collectLocalAudioFiles().map(f => ({ ...f }));
  // 曲库已扫描条目补齐音频标签（很多文件名是随机串，曲名/歌手只在 ID3 / M4A 标签里）
  const libByPath = new Map();
  try {
    for (const x of library.list()) {
      if (!x || !x.path) continue;
      const abs = path.resolve(x.path);
      const k = trackBindingsKeyPath(abs);
      if (!k) continue;
      let title = String(x.title || '').trim();
      let artist = String(x.artist || '').trim();
      if (!title && !artist) {
        try { const tags = readAudioTags(abs); title = tags.title || ''; artist = tags.artist || ''; } catch {}
      }
      libByPath.set(k, { id: x.id, title, artist, durationMs: Number(x.durationMs) || 0 });
      if (Number(x.durationMs) > 0) knownDur.set(abs, Number(x.durationMs));
    }
  } catch {}
  for (const f of files) {
    const lib = libByPath.get(trackBindingsKeyPath(f.path));
    if (lib) {
      f.title = lib.title; f.artist = lib.artist; f.libraryId = lib.id;
      f.itemDuration = lib.durationMs || Number(f.itemDuration) || 0;
      if (lib.durationMs) knownDur.set(path.resolve(f.path), lib.durationMs);
    }
  }
  // 曲库里已经扫过、但不在常见目录扫描结果里的条目（支持更深目录，且不受深度/数量上限影响）
  const seenPaths = new Set(files.map(f => trackBindingsKeyPath(f.path)));
  try {
    for (const x of library.list()) {
      if (!x || !x.path) continue;
      const abs = path.resolve(x.path);
      const k = trackBindingsKeyPath(abs);
      if (!k || seenPaths.has(k)) continue;
      let st;
      try { st = fs.statSync(abs); } catch { continue; }
      if (!st.isFile() || st.size <= 0 || st.size > MAX_UPLOAD) continue;
      seenPaths.add(k);
      const base = path.basename(abs, path.extname(abs));
      const lib = libByPath.get(k) || {};
      files.push({
        path: abs, name: path.basename(abs), base, size: st.size, mtimeMs: st.mtimeMs,
        title: lib.title || '', artist: lib.artist || '', libraryId: lib.id || '',
        itemDuration: Number(lib.durationMs) || 0
      });
    }
  } catch {}
  if (!files.length) return null;

  const evalFile = f => {
    const n = normTrackText(f.base);
    const itemDur = Number(f.itemDuration) || knownDur.get(path.resolve(f.path)) || 0;
    let sc;
    if (genericTitle) {
      const label = normTrackText(`${f.title || ''} ${f.artist || ''} ${f.base || ''}`);
      sc = { score: 0, titleMatch: false, artistMatch: artistN.length >= 2 && label.includes(artistN) };
    } else {
      sc = scoreAudioCandidate({ path: f.path, name: f.name, title: f.title, artist: f.artist, durationMs: itemDur }, title, artist, dur);
    }
    const nameScore = Math.max(0, sc.score || 0);
    return { ...f, n, titleMatch: !!sc.titleMatch, artistMatch: !!sc.artistMatch, nameScore };
  };
  const evaluated = files.map(evalFile);

  // 具体曲名必须命中曲名；歌手相同不能单独作为候选（不同歌曲常共用歌手且时长接近，会把歌错配成别人）
  let pool = evaluated.filter(c => c.titleMatch);
  let durationOnly = false;
  if (!pool.length && genericTitle) pool = evaluated.filter(c => c.artistMatch);
  // 泛化标签且没有歌手命中：按时长在全量候选里找，且必须唯一、时长误差很小
  if (!pool.length) {
    // 具体曲名完全对不上：宁可找不到，也不靠歌手或时长猜一首别的歌
    if (!genericTitle) return null;
    if (!dur) return null;
    // 已知时长的曲库条目优先探测，避免在大目录里被前 120 个无关文件挡住
    const knownFirst = evaluated.filter(c => knownDur.get(path.resolve(c.path)) > 0);
    const rest = evaluated.filter(c => !knownDur.get(path.resolve(c.path)));
    pool = [...knownFirst, ...rest].slice(0, 120);
    durationOnly = true;
  }

  const withDur = [];
  const maxDiff = durationOnly ? 1000 : 5000;
  for (const c of pool) {
    let d = knownDur.get(path.resolve(c.path)) || 0;
    if (!d) d = await probeAudioDurationMs(c.path);
    if (!d) { if (!dur && c.nameScore >= 100) withDur.push({ ...c, d: 0 }); continue; }
    const diff = dur ? Math.abs(d - dur) : 0;
    if (dur && diff > maxDiff) continue; // 时长不符，排除同名不同曲
    withDur.push({ ...c, d, diff });
  }
  if (!withDur.length) return null;
  if (durationOnly) {
    // 纯时长匹配必须唯一，避免又错配到别的歌
    if (withDur.length !== 1) return null;
    const hit = withDur[0];
    if (hit.libraryId && hit.d > 0) { try { library.update(hit.libraryId, { durationMs: hit.d }); } catch {} }
    return { file: path.resolve(hit.path), durationMs: hit.d, reason: 'duration-unique' };
  }
  withDur.sort((a, b) => {
    if (b.titleMatch !== a.titleMatch) return (b.titleMatch ? 1 : 0) - (a.titleMatch ? 1 : 0);
    if (dur && a.diff !== b.diff) return a.diff - b.diff;
    if (b.nameScore !== a.nameScore) return b.nameScore - a.nameScore;
    return a.n.length - b.n.length;
  });
  const best = withDur[0];
  if (best.libraryId && best.d > 0 && !best.itemDuration) { try { library.update(best.libraryId, { durationMs: best.d }); } catch {} }
  return { file: path.resolve(best.path), durationMs: best.d || dur, reason: best.titleMatch ? 'title' : best.artistMatch ? 'artist' : 'duration' };
}

function findProjectForAudio(audioId) {
  if (!audioId) return null;
  const hit = projects.list().find(p => p.audioId === audioId);
  return hit ? projects.load(hit.id) : null;
}
/** 判断工程是否明确属于另一首曲目（曲库拥有者路径不同，或工程记录的音频文件名不同），防止把别人歌词接到当前文件上。 */
function projectOwnedByOtherFile(project, file) {
  if (!project) return false;
  const targetKey = trackBindingsKeyPath(file);
  if (!targetKey) return false;
  try {
    const owner = library.list().find(x => x && x.projectId === project.id && x.path);
    if (owner) return trackBindingsKeyPath(owner.path) !== targetKey;
  } catch {}
  const pName = project.audio && project.audio.name ? path.basename(String(project.audio.name)) : '';
  const fName = path.basename(String(file || ''));
  if (pName && fName && pName.toLowerCase() !== fName.toLowerCase()) {
    const pExt = path.extname(pName).toLowerCase();
    const fExt = path.extname(fName).toLowerCase();
    if (pExt && pExt === fExt) return true;
  }
  return false;
}
function trackFileName(file) {
  return path.basename(file || '').replace(/\.[^.]+$/, '');
}
function timelineFromProjectOrStore(projectId, audioId) {
  const proj = projectId ? projects.load(projectId) : null;
  let timeline = proj && proj.timeline && Array.isArray(proj.timeline.segments) && proj.timeline.segments.length ? proj.timeline : null;
  if (!timeline && audioId) timeline = songs.get(audioId) || loadSubtitle(audioId);
  if (!timeline || !Array.isArray(timeline.segments) || !timeline.segments.length) return { project: proj, timeline: null };
  return { project: proj, timeline };
}
function getLiveTrackInfo(preferredSource) {
  const readRekordbox = () => {
    let rb = {};
    try { rb = rekordbox.refresh() || {}; } catch { rb = {}; }
    const active = !!(rb.running && rb.connected);
    const playState = String(rb.playState || (rb.playing ? 'playing' : (rb.connected ? 'paused' : 'unknown')));
    const state = Object.assign({}, rb, { playState, playing: playState === 'playing' });
    noteLiveActivity('rekordbox', state);
    if (!active || !(rb.title || rb.artist)) return { active, info: null, state };
    if (isSystemNotice(rb.title) || isSystemNotice(rb.artist)) {
      const clean = Object.assign({}, rb, { title: '', artist: '', deck: null, decks: [] });
      return { active, info: null, state: clean };
    }
    return {
      active: true,
      state,
      info: {
        source: 'live', remote: false, connected: true, sourceApp: 'rekordbox', running: !!rb.running,
        title: String(rb.title || '').trim(),
        artist: String(rb.artist || '').trim(),
        file: '',
        deckIndex: 0,
        position: Number(rb.deck && rb.deck.position) || 0,
        rate: Number(rb.deck && rb.deck.rate) || 0,
        playState,
        clockFreshness: rb.clockFreshness || '',
        clockAgeMs: rb.clockAgeMs == null ? null : Number(rb.clockAgeMs),
        positionObservedAt: Number(rb.clockObservedAt) || 0,
        transportObservedAt: Number(rb.deck && rb.deck.transportAt) || 0,
        positionAt: Number(rb.deck && rb.deck.positionAt) || 0,
        durationMs: rb.deck && rb.deck.duration ? Math.round(Number(rb.deck.duration) * 1000) : 0,
        ready: true,
        minimized: !!rb.minimized,
        holding: !!rb.holding,
        windowEmpty: !!rb.windowEmpty,
        windowEmptyTip: rb.windowEmptyTip || '',
        permissionHint: !!rb.permissionHint,
        permissionTip: rb.permissionTip || '',
        probeStatus: rb.probeStatus || '',
        probeReason: rb.probeReason || '',
        scanError: !!rb.scanError
      }
    };
  };
  const readSerato = () => {
    let rem = {};
    try { rem = seratoRemote.snapshot() || {}; } catch { rem = {}; }
    let s = {};
    try { s = serato.refresh() || {}; } catch { s = {}; }
    const active = !!(rem.connected || s.running || s.connected);
    if (rem.connected) {
      const deck = rem.deck && (rem.deck.ready || rem.deck.title || rem.deck.artist || rem.deck.file) ? rem.deck : null;
      if (deck) {
        // 与 /api/live 使用同一套清洗规则：Serato 的 Title 常是「歌手 - 歌名」或带站点标签，
        // 识别/匹配歌词前必须先拆出干净的 title/artist，否则 /api/track/current 会拿脏标题匹配不到工程。
        const cleaned = cleanLiveArtist(deck.title, deck.artist);
        const rate = Number(deck.rate) || 0;
        const playing = Math.abs(rate) > 0.001;
        const state = {
          running: true, connected: true, title: cleaned.title, artist: cleaned.artist,
          deck: { ...deck, title: cleaned.title, artist: cleaned.artist }, playing,
          playState: playing ? 'playing' : 'paused', trackSource: 'serato-remote'
        };
        noteLiveActivity('serato', state);
        if (cleaned.title || cleaned.artist || deck.file) {
          return {
            active: true,
            state,
            info: {
              source: 'live', remote: true, connected: true, sourceApp: 'serato',
              trackSource: 'serato-remote',
              title: cleaned.title || '',
              artist: cleaned.artist || '',
              file: String(deck.file || '').trim(),
              deckIndex: Number.isInteger(rem.deckIndex) ? rem.deckIndex : 0,
              position: Number(deck.position) || 0,
              rate,
              playing,
              playState: playing ? 'playing' : 'paused',
              positionAt: Number(deck.positionAt) || 0,
              ready: !!deck.ready
            }
          };
        }
        return { active, info: null, state };
      }
      // 已连接但双盘都没有装歌：不返回任何窗口标题旧数据
      return { active, info: null, state: { running: true, connected: true, title: '', artist: '', deck: null, playing: false, playState: 'paused', trackSource: 'serato-remote' } };
    }
    const deck = s.deck && typeof s.deck === 'object' ? s.deck : {};
    // 只有进程仍在运行且已连接时才返回窗口标题曲目；退出后 history 兜底已取消
    if (s.running && s.connected) {
      const rawTitle = String(s.title || deck.title || '').trim();
      const rawArtist = String(s.artist || deck.artist || '').trim();
      const cleaned = cleanLiveArtist(rawTitle, rawArtist);
      const title = cleaned.title;
      const artist = cleaned.artist;
      const file = String(deck.file || s.file || '').trim();
      const state = Object.assign({}, s, {
        title, artist,
        deck: Object.assign({}, deck, { title, artist, file })
      });
      noteLiveActivity('serato', state);
      if (title || artist || file) {
        return {
          active: true,
          state,
          info: {
            source: 'live', remote: false, connected: true, sourceApp: 'serato',
            title, artist, file,
            deckIndex: Number.isInteger(s.deckIndex) ? s.deckIndex : 0,
            position: Number(deck.position) || 0,
            rate: Number(deck.rate) || 0,
            positionAt: Number(deck.positionAt) || 0,
            ready: true
          }
        };
      }
      return { active: true, info: null, state };
    }
    const idleState = { running: !!s.running, connected: !!(s.connected || rem.connected), title: '', artist: '', deck: null };
    noteLiveActivity('serato', idleState);
    return { active, info: null, state: idleState };
  };
  if (preferredSource === 'rekordbox') {
    const rb = readRekordbox();
    if (rb.active) return rb.info || null;
    return readSerato().info || null;
  }
  if (preferredSource === 'serato') {
    const ser = readSerato();
    if (ser.active) return ser.info || null;
    return readRekordbox().info || null;
  }
  // 自动：两个源都有曲目时，优先「正在播放 / 最近活跃」的那一个
  const ser = readSerato();
  const rb = readRekordbox();
  const src = chooseLiveSource(!!ser.info, !!rb.info);
  if (src === 'rekordbox') return rb.info || ser.info || null;
  if (src === 'serato') return ser.info || rb.info || null;
  return null;
}
function bindingWithReady(binding, key) {
  if (!binding) return null;
  const proj = binding.projectId ? projects.load(binding.projectId) : null;
  const audioId = (proj && proj.audioId) || binding.audioId || '';
  const timeline = (proj && proj.timeline && Array.isArray(proj.timeline.segments) && proj.timeline.segments.length)
    ? proj.timeline
    : (audioId ? (songs.get(audioId) || loadSubtitle(audioId)) : null);
  const lineCount = timeline && Array.isArray(timeline.segments) ? timeline.segments.length : 0;
  return {
    ...binding,
    trackKey: key || binding.trackKey || '',
    audioId,
    projectId: (proj && proj.id) || binding.projectId || '',
    title: (proj && proj.name) || binding.title || '',
    timelineReady: !!(timeline && lineCount),
    lineCount
  };
}
// 双盘预准备：只做本地曲库/已识别工程匹配，供切盘前预取歌词；不直接发起远程识别。
function matchDeckPreparation(d, source = 'serato') {
  const rawTitle = String((d && d.title) || '').trim();
  const rawArtist = String((d && d.artist) || '').trim();
  const cleaned = cleanLiveArtist(rawTitle, rawArtist);
  let title = String(cleaned.title || rawTitle || '').trim();
  let artist = String(cleaned.artist || '').trim();
  let file = String((d && d.file) || '').trim();
  let durationMs = Number(d && d.durationMs) || Math.round((Number(d && d.duration) || 0) * 1000);
  let libraryNote = '';
  let libraryMatched = null;
  // 读盘软件只读到标题/歌手或文件路径失效：先查 rekordbox 曲库，再查 Serato master.sqlite 定位真实音频。
  if (!file && (title || artist)) {
    const lookupChain = source === 'rekordbox'
      ? [{ kind: 'rekordbox', fn: () => rekordboxLibrary.lookup({ title, artist, durationMs }) }, { kind: 'serato', fn: () => seratoLibrary.lookup({ title, artist, durationMs }) }]
      : [{ kind: 'serato', fn: () => seratoLibrary.lookup({ title, artist, durationMs }) }, { kind: 'rekordbox', fn: () => rekordboxLibrary.lookup({ title, artist, durationMs }) }];
    for (const item of lookupChain) {
      try {
        const hit = item.fn();
        if (!hit) continue;
        libraryMatched = hit;
        if (!title && hit.title) title = hit.title;
        if (!artist && hit.artist) artist = hit.artist;
        if (hit.durationMs && !durationMs) durationMs = hit.durationMs;
        if (hit.exists && hit.resolvedFile) { file = path.resolve(hit.resolvedFile); libraryNote = ''; break; }
        libraryNote = `${item.kind} 曲库有记录但音频文件不在线（${hit.fileName || path.basename(hit.path || '')}）`;
      } catch {}
    }
  }
  // 有路径但文件已经不在原位置（U 盘换盘符等）：同样交给曲库重定位
  if (file) {
    let fileOk = false;
    try { fileOk = fs.statSync(file).isFile(); } catch {}
    if (!fileOk) {
      let recovered = '';
      try { const h = seratoLibrary.lookup({ file, title, artist, durationMs }); if (h && h.exists && h.resolvedFile) recovered = h.resolvedFile; } catch {}
      if (!recovered) { try { const h = rekordboxLibrary.lookup({ file, title, artist, durationMs }); if (h && h.exists && h.resolvedFile) recovered = h.resolvedFile; } catch {} }
      if (recovered) { file = path.resolve(recovered); libraryNote = ''; }
      // 未恢复时保留原路径，后续预识别仍会通过本地库/目录扫描重新定位，避免直接卡死在 missing-file
    }
  }
  const base = { title, artist, file, durationMs };
  if (!d || !d.valid || (!title && !file)) {
    return { ...base, preparation: { status: 'empty', message: '空盘' } };
  }
  const trackKey = trackKeyForTrack({ file, title, artist });
  const queueRec = prepQueueRecord(trackKey);
  if (queueRec && queueRec.status === 'ready' && queueRec.projectId) {
    const qp = projects.load(queueRec.projectId);
    if (qp && qp.timeline && Array.isArray(qp.timeline.segments) && qp.timeline.segments.length) {
      return {
        ...base,
        preparation: {
          status: 'ready', trackKey,
          projectId: qp.id, audioId: qp.audioId || queueRec.audioId || '',
          name: qp.name || title, lineCount: qp.timeline.segments.length,
          message: `歌词已就绪 · ${qp.timeline.segments.length} 句`
        }
      };
    }
  }
  let binding = null;
  if (file) {
    const raw = (trackKey && trackBindings.get(trackKey)) || trackBindings.findByPath(file) || null;
    if (raw) {
      const bound = bindingWithReady(raw, raw.trackKey || trackKey);
      const bp = bound && bound.projectId ? projects.load(bound.projectId) : null;
      if (bound && (!bp || !projectOwnedByOtherFile(bp, file))) binding = bound;
    }
    if (!binding || !binding.timelineReady) {
      const song = findLibraryByPath(file);
      const sp = song && song.projectId ? projects.load(song.projectId) : null;
      if (sp && sp.timeline && Array.isArray(sp.timeline.segments) && sp.timeline.segments.length && !projectOwnedByOtherFile(sp, file)) {
        binding = {
          trackKey, file, projectId: sp.id, audioId: sp.audioId || '',
          title: sp.name || title, artist,
          timelineReady: true, lineCount: sp.timeline.segments.length
        };
      }
    }
  }
  if (!binding || !binding.timelineReady) {
    const hit = matchProject(projects.list(), { title, artist, durationMs });
    const hp = hit && hit.project ? (projects.load(hit.project.id) || hit.project) : null;
    if (hp && hp.timeline && Array.isArray(hp.timeline.segments) && hp.timeline.segments.length) {
      binding = {
        trackKey, file, projectId: hp.id, audioId: hp.audioId || '',
        title: hp.name || title, artist,
        timelineReady: true, lineCount: hp.timeline.segments.length
      };
    }
  }
  if (binding && binding.timelineReady) {
    return {
      ...base,
      preparation: {
        status: 'ready',
        trackKey,
        projectId: binding.projectId || '',
        audioId: binding.audioId || '',
        name: binding.title || title,
        lineCount: Number(binding.lineCount) || 0,
        message: `歌词已就绪 · ${Number(binding.lineCount) || 0} 句`
      }
    };
  }
  if (!file) {
    return {
      ...base,
      preparation: {
        status: libraryNote ? 'missing-file' : 'no-file',
        trackKey,
        libraryMatched: !!libraryMatched,
        message: libraryNote || '缺少音频文件路径，暂时无法准备歌词。请确认歌曲不是在线流媒体/试听，并检查 U 盘或外接盘已插入；可在曲库页重新扫描歌曲所在文件夹后重试'
      }
    };
  }
  if (queueRec && queueRec.status === 'failed' && Date.now() - queueRec.at < PREP_FAIL_COOLDOWN_MS) {
    return {
      ...base,
      preparation: {
        status: 'failed', trackKey,
        error: queueRec.error || '预识别失败',
        message: '后台预识别失败：' + (queueRec.error || '未知错误')
      }
    };
  }
  if (queueRec && (queueRec.status === 'queued' || queueRec.status === 'recognizing')) {
    return {
      ...base,
      preparation: {
        status: queueRec.status === 'recognizing' ? 'recognizing' : 'queued',
        trackKey,
        message: queueRec.status === 'recognizing' ? '后台预识别中…' : '已加入后台预识别队列…'
      }
    };
  }
  return {
    ...base,
    preparation: {
      status: 'missing', trackKey,
      projectId: (binding && binding.projectId) || '',
      message: '尚未识别歌词；切到此盘播放后可自动识别，或开启后台预识别提前准备'
    }
  };
}

function listDecksForPrepare(source = 'serato') {
  const src = source === 'rekordbox' ? 'rekordbox' : 'serato';
  const out = [];
  if (src === 'rekordbox') {
    let rb = {};
    try { rb = rekordbox.refresh() || {}; } catch {}
    const connected = !!rb.connected;
    const map = new Map();
    if (connected && Array.isArray(rb.decks)) {
      for (const d of rb.decks) {
        if (!d) continue;
        const i = Number.isInteger(d.deckIndex) ? d.deckIndex : Number(d.index);
        if (!Number.isInteger(i) || i < 0 || i > 3) continue;
        map.set(i, d);
      }
    }
    if (!map.size && connected && rb.deck && (rb.title || rb.artist || rb.deck.title || rb.deck.artist)) {
      const i = Number.isInteger(rb.deck.deckIndex) ? rb.deck.deckIndex : 0;
      map.set(i, {
        deckIndex: i, title: rb.title || rb.deck.title || '', artist: rb.artist || rb.deck.artist || '',
        duration: rb.deck.duration, playing: !!rb.playing
      });
    }
    const selected = connected && Number.isInteger(rb.deck && rb.deck.deckIndex) ? rb.deck.deckIndex
      : (connected && Number.isInteger(rb.deckIndex) ? rb.deckIndex : (connected && map.size === 1 ? Number(map.keys().next().value) : 0));
    for (let i = 0; i < 4; i++) {
      const raw = map.get(i) || null;
      const prep = matchDeckPreparation(raw ? {
        valid: !!(raw.title || raw.artist), title: raw.title || '', artist: raw.artist || '',
        durationMs: raw.durationMs || (raw.duration ? Math.round(Number(raw.duration) * 1000) : 0),
        playing: !!raw.playing
      } : null, 'rekordbox');
      out.push({
        index: i, label: 'ABCD'[i] || String(i + 1),
        selected: connected && selected === i,
        playing: !!(raw && raw.playing),
        valid: !!(raw && (raw.title || raw.artist)),
        title: prep.title, artist: prep.artist, file: prep.file, durationMs: prep.durationMs || 0,
        preparation: prep.preparation
      });
    }
    return { source: src, connected, selectedDeck: connected ? selected : null, decks: out };
  }
  const rem = seratoRemote.snapshot();
  const connected = !!rem.connected;
  const rawDecks = connected && Array.isArray(rem.decks) ? rem.decks : [];
  for (let i = 0; i < 4; i++) {
    const d = rawDecks[i] || null;
    const prep = matchDeckPreparation(d ? {
      valid: !!(d.valid || d.title || d.file), title: d.title || '', artist: d.artist || '',
      file: d.file || '', durationMs: d.durationMs || (d.duration ? Math.round(Number(d.duration) * 1000) : 0)
    } : null, 'serato');
    out.push({
      index: i, label: 'ABCD'[i] || String(i + 1),
      selected: connected && Number(rem.deckIndex) === i,
      playing: !!(connected && d && Math.abs(Number(d.rate) || 0) > 0.001),
      valid: !!(d && (d.valid || d.title || d.file)),
      title: prep.title, artist: prep.artist, file: prep.file, durationMs: prep.durationMs || 0,
      preparation: prep.preparation
    });
  }
  return { source: src, connected, selectedDeck: connected ? (Number(rem.deckIndex) || 0) : null, decks: out };
}

// 后台预识别队列：B 盘已装歌但尚无歌词时，在空闲识别槽位提前准备；与现场识别共用并发限制和本地缓存。
// 队列与记录持久化到 data/prep-queue.json：服务重启后自动恢复 queued 任务，避免重新装盘。
const PREP_QUEUE_MAX = 4;
const PREP_FAIL_COOLDOWN_MS = 5 * 60 * 1000;
const PREP_QUEUE_FILE = path.join(config.DATA_DIR, 'prep-queue.json');
const prepQueue = { items: [], records: new Map(), running: false, wakeTimer: null };
let prepSaveTimer = null;
function persistPrepQueueNow() {
  if (prepSaveTimer) { clearTimeout(prepSaveTimer); prepSaveTimer = null; }
  prepQueueStore.saveState(PREP_QUEUE_FILE, prepQueue.records, prepQueue.items);
}
function persistPrepQueue() {
  if (prepSaveTimer) return;
  prepSaveTimer = setTimeout(() => { prepSaveTimer = null; persistPrepQueueNow(); }, 80);
  if (prepSaveTimer.unref) prepSaveTimer.unref();
}
function restorePrepQueue() {
  try {
    const saved = prepQueueStore.loadState(PREP_QUEUE_FILE, { maxItems: PREP_QUEUE_MAX });
    for (const [k, r] of saved.records) prepQueue.records.set(k, r);
    for (const it of saved.items) {
      const rec = prepQueue.records.get(it.trackKey);
      if (!rec) continue;
      rec.status = 'queued'; rec.at = Date.now(); rec.error = '';
      prepQueue.items.push({ ...it, record: rec, at: Date.now() });
    }
    if (prepQueue.items.length) {
      console.log(`[prep] 已恢复 ${prepQueue.items.length} 个后台预识别任务`);
      persistPrepQueueNow();
      kickPrepQueue(1200);
    }
  } catch (e) { console.warn('[prep] 队列恢复失败：', e.message); }
}
function prunePrepQueueRecords() {
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [k, r] of prepQueue.records) {
    if (r && r.at && r.at < cutoff && r.status !== 'queued' && r.status !== 'recognizing') prepQueue.records.delete(k);
  }
}
function prepQueueRecord(key) {
  if (!key) return null;
  prunePrepQueueRecords();
  return prepQueue.records.get(key) || null;
}
function enqueueDeckPreparation(input = {}) {
  const source = input.source === 'rekordbox' ? 'rekordbox' : 'serato';
  let file = String(input.file || '').trim();
  let title = String(input.title || '').trim();
  let artist = String(input.artist || '').trim();
  let durationMs = Number(input.durationMs) || 0;
  if (isSystemNotice(title) || isSystemNotice(artist) || (!title && !file)) {
    return { status: 'invalid', error: '当前曲目信息无效' };
  }
  let fileMissing = false;
  if (file) { try { fileMissing = !fs.statSync(file).isFile(); } catch { fileMissing = true; } }
  if ((!file || fileMissing) && (title || artist)) {
    for (const fn of [() => seratoLibrary.lookup({ title, artist, durationMs, file }), () => rekordboxLibrary.lookup({ title, artist, durationMs, file })]) {
      try {
        const hit = fn();
        if (hit && hit.exists && hit.resolvedFile) {
          file = path.resolve(hit.resolvedFile);
          if (hit.durationMs && !durationMs) durationMs = hit.durationMs;
          break;
        }
      } catch {}
    }
  }
  const trackKey = trackKeyForTrack({ file, title, artist });
  if (!trackKey) return { status: 'invalid', error: '无法生成歌曲标识' };
  if (isCloudMode() && !cloud.readSession()) return { status: 'failed', trackKey, error: '请先登录云端账号后再使用后台预识别' };
  // 已就绪或已有的队列任务不重复提交
  const raw = (file ? trackBindings.findByPath(file) : null) || trackBindings.get(trackKey) || null;
  const bound = bindingWithReady(raw, trackKey);
  if (bound && bound.timelineReady) return { status: 'ready', trackKey, projectId: bound.projectId || '' };
  const prev = prepQueue.records.get(trackKey);
  if (prev && (prev.status === 'queued' || prev.status === 'recognizing' || prev.status === 'ready')) return prev;
  if (prev && prev.status === 'failed' && Date.now() - prev.at < PREP_FAIL_COOLDOWN_MS) return prev;
  if (prepQueue.items.length >= PREP_QUEUE_MAX) return { status: 'failed', trackKey, error: '后台预识别队列已满', at: Date.now() };
  const rec = { trackKey, source, index: Number.isInteger(input.index) ? input.index : null, status: 'queued', error: '', projectId: '', audioId: '', at: Date.now() };
  prepQueue.records.set(trackKey, rec);
  prepQueue.items.push({ trackKey, source, index: rec.index, file, title, artist, durationMs, at: Date.now(), record: rec });
  persistPrepQueueNow();
  kickPrepQueue(30);
  return { ...rec };
}
function kickPrepQueue(delay = 50) {
  if (prepQueue.running || prepQueue.wakeTimer) return;
  prepQueue.wakeTimer = setTimeout(() => {
    prepQueue.wakeTimer = null;
    runPrepQueue().catch(() => {});
  }, delay);
  if (prepQueue.wakeTimer.unref) prepQueue.wakeTimer.unref();
}
async function runPrepQueue() {
  if (prepQueue.running) return;
  prepQueue.running = true;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  try {
    while (prepQueue.items.length) {
      if (recognizeActive >= MAX_RECOGNIZE) { await sleep(1500); continue; }
      if (isCloudMode() && !cloud.readSession()) {
        for (const j of prepQueue.items.splice(0)) {
          if (j.record) { j.record.status = 'failed'; j.record.error = '请先登录云端账号'; j.record.at = Date.now(); }
        }
        persistPrepQueueNow();
        break;
      }
      const job = prepQueue.items.shift();
      const rec = job.record || prepQueue.records.get(job.trackKey);
      if (!rec) continue;
      if (rec.status === 'failed' && Date.now() - rec.at < PREP_FAIL_COOLDOWN_MS) continue;
      rec.status = 'recognizing'; rec.at = Date.now(); rec.error = '';
      persistPrepQueue();
      try {
        let file = job.file;
        if (!file || !fs.existsSync(file)) {
          const resolved = await findLocalAudioByTrack({ title: job.title, artist: job.artist, durationMs: job.durationMs });
          if (resolved && resolved.file) file = path.resolve(resolved.file);
        }
        if (!file) {
          const e = new Error(job.source === 'rekordbox'
            ? 'rekordbox 曲库有这首歌，但对应音频文件不在线；请确认 U 盘/外接盘已插入，或在曲库页重新扫描歌曲目录'
            : 'Serato/本地曲库都没有找到这首歌的音频文件；请确认 U 盘已插入、歌曲不是在线流媒体，或把歌曲所在文件夹加入曲库后重试');
          e.code = 'no-deck-file';
          throw e;
        }
        let st;
        try { st = fs.statSync(file); } catch { throw Object.assign(new Error('唱盘文件不存在：' + file), { code: 'file-missing' }); }
        if (!st.isFile()) throw Object.assign(new Error('唱盘路径不是文件'), { code: 'not-file' });
        if (st.size > MAX_UPLOAD) throw Object.assign(new Error('当前曲目文件超过 300MB 上限'), { code: 'too-large' });
        const ext = (path.extname(file) || '.bin').toLowerCase();
        const allowed = new Set([...Object.keys(AUDIO_MIME), '.mp4', '.mov', '.mkv', '.m4v', '.webm']);
        if (!allowed.has(ext)) throw Object.assign(new Error('不支持的音频/视频格式：' + ext), { code: 'bad-type' });
        const liveTrackKey = trackKeyForTrack({ file, title: job.title, artist: job.artist });
        const localHit = findLocalLiveRecognition({ file, title: job.title, artist: job.artist, trackKey: liveTrackKey, durationMs: job.durationMs });
        if (localHit) {
          rec.status = 'ready'; rec.projectId = localHit.projectId || ''; rec.audioId = localHit.audioId || ''; rec.at = Date.now();
          persistPrepQueue();
          continue;
        }
        let pending = liveRecognizeInflight.get(liveTrackKey);
        if (!pending) {
          pending = (async () => {
            const out = await recognizeSource({ srcPath: file, origName: path.basename(file), ext, reuse: true, source: 'prep' });
            if (out.status === 200 && out.body && out.body.ok && out.body.timeline && out.body.audioId) {
              try {
                const persisted = persistTrackRecognition({
                  file,
                  title: job.title || out.body.title || trackFileName(file),
                  artist: job.artist || '',
                  audioId: out.body.audioId,
                  timeline: out.body.timeline,
                  durationMs: Number(out.body.timeline.durationMs) || Math.round((Number(out.body.duration) || 0) * 1000),
                  cost: Number(out.body.credits && out.body.credits.cost) || 0,
                  cached: !!out.body.cached,
                  source: 'prep',
                  sha256: out.body.sha256 || ''
                });
                out.body.projectId = (persisted.project && persisted.project.id) || '';
                out.body.binding = persisted.binding;
              } catch (e) { console.error('[prep] 歌曲绑定保存失败：', e.message); }
            }
            return out;
          })();
          liveRecognizeInflight.set(liveTrackKey, pending);
          pending.finally(() => { if (liveRecognizeInflight.get(liveTrackKey) === pending) liveRecognizeInflight.delete(liveTrackKey); }).catch(() => {});
        }
        const out = await pending;
        if (out.status === 200 && out.body && out.body.ok && out.body.timeline) {
          rec.status = 'ready';
          rec.projectId = out.body.projectId || (out.body.binding && out.body.binding.projectId) || '';
          rec.audioId = out.body.audioId || '';
          rec.at = Date.now();
          persistPrepQueue();
        } else if (out.status === 429 || (out.body && out.body.code === 'busy')) {
          rec.status = 'queued'; rec.at = Date.now();
          prepQueue.items.push(job);
          persistPrepQueue();
          await sleep(3000);
        } else {
          rec.status = 'failed';
          rec.error = String((out.body && (out.body.error || out.body.code)) || ('HTTP ' + out.status)).slice(0, 160);
          rec.at = Date.now();
          persistPrepQueue();
        }
      } catch (e) {
        rec.status = 'failed';
        rec.error = String(e.message || e).slice(0, 160);
        rec.at = Date.now();
        persistPrepQueue();
      }
    }
  } finally {
    prepQueue.running = false;
    persistPrepQueueNow();
    if (prepQueue.items.length) kickPrepQueue(300);
  }
}
// 启动时恢复上次未完成的后台预识别任务（延迟拉起，等待服务主要状态初始化完成）
setTimeout(() => { try { restorePrepQueue(); } catch {} }, 800).unref?.();
function buildTrackState(preferredSource) {
  let live = getLiveTrackInfo(preferredSource);
  if (live) live = { ...live, trackKey: trackKeyForTrack({ file: live.file, title: live.title, artist: live.artist }) };
  const current = trackBindings.getCurrent();
  const manual = current && current.manual ? { ...current, source: 'manual' } : null;
  let active = null;
  if (manual) {
    let file = manual.file || '';
    let title = manual.title || '';
    let artist = manual.artist || '';
    let song = manual.songId ? library.get(manual.songId) : (file ? findLibraryByPath(file) : null);
    if (song) {
      if (!file) file = song.path;
      if (!title) title = trackFileName(song.name);
      if (!artist) artist = '';
    }
    active = {
      source: 'manual', manual: true,
      songId: manual.songId || (song && song.id) || '',
      file, title, artist,
      durationMs: Number(manual.durationMs) || 0,
      trackKey: manual.trackKey || trackKeyForTrack({ file, title, artist })
    };
  } else if (live) {
    active = { ...live };
  }
  // 读盘软件没有文件路径、或绑定里的旧路径已失效时，直接复用已保存曲库目录的索引找回音频，
  // 避免面板/现场跟随误报「没找到这首歌的音频文件」。
  if (active && active.title) {
    let fileOk = false;
    if (active.file) { try { fileOk = fs.statSync(active.file).isFile(); } catch {} }
    if (!fileOk) {
      // 先按读盘软件曲库（rekordbox master.db / Serato master.sqlite）找回被换盘符或只读到标题的音频
      let libRecovered = '';
      if (active.source === 'serato') {
        try { const h = seratoLibrary.lookup({ file: active.file, title: active.title, artist: active.artist, durationMs: active.durationMs }); if (h && h.exists && h.resolvedFile) libRecovered = h.resolvedFile; } catch {}
        if (!libRecovered) { try { const h = rekordboxLibrary.lookup({ file: active.file, title: active.title, artist: active.artist, durationMs: active.durationMs }); if (h && h.exists && h.resolvedFile) libRecovered = h.resolvedFile; } catch {} }
      } else {
        try { const h = rekordboxLibrary.lookup({ file: active.file, title: active.title, artist: active.artist, durationMs: active.durationMs }); if (h && h.exists && h.resolvedFile) libRecovered = h.resolvedFile; } catch {}
        if (!libRecovered) { try { const h = seratoLibrary.lookup({ file: active.file, title: active.title, artist: active.artist, durationMs: active.durationMs }); if (h && h.exists && h.resolvedFile) libRecovered = h.resolvedFile; } catch {} }
      }
      if (libRecovered) active.file = path.resolve(libRecovered);
    }
    if (!fileOk) {
      const hit = findLibrarySongByTitle(active.title, active.durationMs, active.artist);
      if (hit && hit.path) {
        let hitOk = false;
        try { hitOk = fs.statSync(hit.path).isFile(); } catch {}
        if (hitOk) {
          active.file = path.resolve(hit.path);
          active.songId = active.songId || hit.id;
        }
      }
    }
  }
  let binding = null;
  if (active) {
    // 回填真实音频路径后必须重算 trackKey：有文件时用路径哈希（p:），不能继续沿用空文件时的文本 key（t:）。
    active.trackKey = trackKeyForTrack({ file: active.file, title: active.title, artist: active.artist });
    const key = active.trackKey;
    let raw = null;
    if (key) {
      raw = trackBindings.get(key) || null;
      if (raw && !bindingMatchesTarget(active, raw)) raw = null;
    }
    if (!raw && active.file) {
      const byPath = trackBindings.findByPath(active.file);
      if (byPath && bindingMatchesTarget(active, byPath)) raw = byPath;
    }
    if (!raw && active.title) {
      const byTitle = trackBindings.findByTitleArtist(active.title, active.artist, active.durationMs);
      if (byTitle && bindingMatchesTarget(active, byTitle)) raw = byTitle;
    }
    if (raw && active.durationMs && raw.durationMs && !durationsCompatible(active.durationMs, raw.durationMs)) raw = null;
    if (!raw && active.songId) {
      const song = library.get(active.songId);
      if (song && song.projectId) {
        const p = projects.load(song.projectId);
        if (p && (!active.file || !projectOwnedByOtherFile(p, active.file))) {
          raw = { trackKey: key, path: song.path || active.file || '', audioId: p.audioId || '', projectId: p.id, songId: song.id, title: p.name || trackFileName(song.name), artist: '', durationMs: Number(song.durationMs) || 0, recognizedAt: song.recognizedAt || p.updatedAt || Date.now() };
        }
      }
    }
    if (!raw && active.file) {
      const song = findLibraryByPath(active.file);
      if (song && song.projectId) {
        const p = projects.load(song.projectId);
        if (p && !projectOwnedByOtherFile(p, active.file)) {
          raw = { trackKey: key, path: song.path || active.file, audioId: p.audioId || '', projectId: p.id, songId: song.id, title: p.name || trackFileName(song.name), artist: '', durationMs: Number(song.durationMs) || 0, recognizedAt: song.recognizedAt || p.updatedAt || Date.now() };
        }
      }
    }
    // 读盘软件给出泛化标签（如 superdj 共用「音术 Super DJ Mix音乐学院」）且无文件路径时，
    // 才允许按现场时长在已有绑定中做唯一匹配；具体曲名禁止仅凭 ±3 秒时长接到别的歌上。
    if (!raw && active.durationMs && isGenericTrackTitle(active.title)) {
      const seenPaths = new Set();
      const cands = [];
      for (const b of trackBindings.list()) {
        if (!b || !b.path || !b.projectId || !b.durationMs) continue;
        if (!durationsCompatible(active.durationMs, b.durationMs)) continue;
        const pk = trackBindingsKeyPath(b.path);
        if (pk && seenPaths.has(pk)) continue;
        if (pk) seenPaths.add(pk);
        if (!bindingMatchesTarget(active, b)) continue;
        cands.push(b);
      }
      if (cands.length === 1) raw = cands[0];
    }
    if (raw) {
      // 只有已经通过归属校验的绑定才允许回填路径/曲名，且沿用绑定里实际使用的 trackKey。
      if (!active.file && raw.path) {
        active.file = raw.path;
        if (!active.songId) {
          const song = findLibraryByPath(raw.path);
          if (song) active.songId = song.id;
        }
      }
      if (!active.title || isGenericTrackTitle(active.title)) {
        if (raw.title) active.title = raw.title;
        else if (raw.path) active.title = trackFileName(raw.path);
      }
      if (raw.trackKey && (!active.file || !raw.path || sameTrackPath(raw.path, active.file))) {
        active.trackKey = raw.trackKey;
      }
    }
    active.trackKey = active.trackKey || trackKeyForTrack({ file: active.file, title: active.title, artist: active.artist });
    binding = raw ? bindingWithReady(raw, active.trackKey) : null;
  }
  // 读盘软件（rekordbox UIA）给的 track.file 常为空；若绑定里有 path，回填给 track.file
  // （面板「缺少文件路径」的提示与后续路径相关逻辑都看 track.file）。
  if (active && !active.file && binding && binding.path) active.file = binding.path;
  // 即使最小化超过 60 秒后曲目已被清空，也要把运行/最小化/权限提示传给同步面板，
  // 让用户明确知道为什么没有继续同步，而不是只看到“暂无歌曲”。
  let liveStatus = null;
  try {
    const rb = rekordbox.refresh() || {};
    if (rb.running && !(live && live.sourceApp === 'serato')) {
      liveStatus = {
        source: 'rekordbox', running: true, connected: !!rb.connected,
        minimized: !!rb.minimized, holding: !!rb.holding,
        windowEmpty: !!rb.windowEmpty, windowEmptyTip: rb.windowEmptyTip || '',
        permissionHint: !!rb.permissionHint, permissionTip: rb.permissionTip || '',
        probeStatus: rb.probeStatus || '', probeReason: rb.probeReason || '',
        scanError: !!rb.scanError
      };
    }
  } catch {}
  return {
    ok: true,
    live,
    liveStatus,
    manual,
    track: active,
    binding,
    screenTrack: screen.read().track || null
  };
}
function resolveTrackTarget(input = {}) {
  if (input.songId) {
    const song = library.get(String(input.songId));
    if (!song) return { error: '歌曲不存在', status: 404, code: 'song-missing' };
    const file = song.path || '';
    const title = String(input.title || trackFileName(song.name) || song.name || '');
    const artist = String(input.artist || '');
    return {
      file, title, artist, songId: song.id, source: 'library',
      trackKey: trackKeyForTrack({ file, title, artist })
    };
  }
  if (input.file) {
    const file = String(input.file).trim();
    let abs = file;
    try { abs = path.resolve(file); } catch {}
    const song = findLibraryByPath(abs);
    const title = String(input.title || trackFileName(abs) || (song && trackFileName(song.name)) || '');
    const artist = String(input.artist || '');
    return {
      file: abs, title, artist, songId: (song && song.id) || String(input.songId || ''), source: 'manual',
      trackKey: trackKeyForTrack({ file: abs, title, artist })
    };
  }
  const state = buildTrackState();
  const active = state.track;
  if (!active) return { error: '没有拿到当前歌曲；请先在读盘软件播放，或在下方选择歌曲', status: 400, code: 'no-track' };
  return {
    file: active.file || '', title: active.title || '', artist: active.artist || '',
    songId: active.songId || '',
    durationMs: Number(active.durationMs) || 0,
    source: active.source || 'track',
    trackKey: active.trackKey || trackKeyForTrack(active)
  };
}
function persistTrackRecognition(input = {}) {
  const file = input.file ? path.resolve(input.file) : '';
  const title = String(input.title || (file ? trackFileName(file) : '') || '现场曲目').slice(0, 120);
  const artist = String(input.artist || '').slice(0, 120);
  const trackKey = input.trackKey || trackKeyForTrack({ file, title, artist });
  if (!trackKey) throw new Error('无法生成歌曲标识');
  let project = input.projectId ? projects.load(input.projectId) : null;
  if (!project && input.audioId) project = findProjectForAudio(input.audioId);
  if (!project && input.timeline && input.audioId) {
    project = projects.save({
      name: title,
      audioId: input.audioId,
      timeline: input.timeline,
      audio: { name: file ? path.basename(file) : title, durationMs: Number(input.durationMs) || 0 },
      source: input.source || 'track'
    });
  }
  let song = input.songId ? library.get(input.songId) : findLibraryByPath(file);
  const songFile = (song && song.path) || file;
  if (song && project && !projectOwnedByOtherFile(project, songFile)) {
    try {
      library.update(song.id, {
        projectId: project.id,
        status: 'recognized',
        durationMs: Number(input.durationMs) || Number(song.durationMs) || 0,
        sha256: input.sha256 || song.sha256 || '',
        recognizedAt: Date.now(),
        lastError: ''
      });
    } catch {}
  } else if (song && project) {
    console.warn('[recognition] 拒绝把其他曲目的工程绑定到当前歌曲：', song.title || song.name || song.id, '←', project.name || project.id);
  }
  const prev = trackBindings.get(trackKey) || {};
  const saved = trackBindings.upsert(trackKey, {
    trackKey,
    path: file || prev.path || '',
    sha256: input.sha256 || prev.sha256 || '',
    audioId: input.audioId || (project && project.audioId) || prev.audioId || '',
    projectId: (project && project.id) || prev.projectId || '',
    songId: (song && song.id) || input.songId || prev.songId || '',
    title: title || prev.title || '',
    artist: artist || prev.artist || '',
    durationMs: Number(input.durationMs) || (project && project.timeline && project.timeline.durationMs) || prev.durationMs || 0,
    lineCount: input.timeline && Array.isArray(input.timeline.segments) ? input.timeline.segments.length : (prev.lineCount || 0),
    recognizedAt: Date.now(),
    lastCost: Number(input.cost) || 0,
    cached: !!input.cached,
    source: input.source || prev.source || 'track'
  });
  return { project, song, binding: bindingWithReady(saved, trackKey) };
}

/** 本地已有识别结果时返回不扣费的额度快照（只读，不写流水） */
function localCachedCreditsSnapshot() {
  try {
    if (isCloudMode()) {
      const acc = cloud.status().account;
      if (!acc || acc.credits == null) return null;
      const n = Number(acc.credits) || 0;
      return { cost: 0, balance: n, credits: n };
    }
    const sum = account.summary();
    const n = Number(sum && sum.credits) || 0;
    return { cost: 0, balance: n, credits: n };
  } catch { return null; }
}

/** 本地命中已识别工程/绑定时，顺手把结果回填到识别缓存，后续彻底不走远程 */
async function backfillRecognitionCacheFromLocal(input = {}) {
  try {
    const audioId = String(input.audioId || '');
    const timeline = input.timeline;
    if (!audioId || !timeline || !Array.isArray(timeline.segments) || !timeline.segments.length) return;
    const file = input.file ? path.resolve(input.file) : '';
    const cfg = config.readConfig();
    const modelKey = currentAsrModelKey(cfg);
    const language = (cfg.dashscope && cfg.dashscope.language) || 'zh';
    let sha = String(input.sha256 || '');
    if (!/^[a-f0-9]{64}$/i.test(sha) && file) {
      try {
        const st = fs.statSync(file);
        sha = recognitionCache.lookupPath(file, st) || '';
        if (!sha) {
          sha = await asr.sha256File(file);
          recognitionCache.rememberPath(file, st, sha);
        }
      } catch {}
    }
    if (!/^[a-f0-9]{64}$/i.test(sha)) return;
    const cacheKey = recognitionCache.key(sha, modelKey, language);
    if (recognitionCache.get(cacheKey)) return;
    recognitionCache.set(cacheKey, {
      audioId,
      sha256: sha,
      model: modelKey,
      language,
      durationMs: Number(input.durationMs) || Number(timeline.durationMs) || 0,
      taskId: null
    }, timeline);
  } catch {}
}

/**
 * 现场识别前的本地查询：已识别的曲库工程 / 歌曲绑定直接返回，
 * 不进入远程识别队列，也不受「识别任务已满」限制。
 */
function findLocalLiveRecognition({ file, title, artist, trackKey, durationMs } = {}) {
  const target = { file, title, artist, durationMs };
  let raw = null;
  if (file) {
    const byPath = trackBindings.findByPath(file);
    if (byPath && bindingMatchesTarget(target, byPath)) raw = byPath;
  }
  if (!raw && trackKey) {
    const byKey = trackBindings.get(trackKey);
    if (byKey && bindingMatchesTarget(target, byKey)) raw = byKey;
  }
  if (!raw && title && !isGenericTrackTitle(title)) {
    const byTitle = trackBindings.findByTitleArtist(title, artist, durationMs);
    if (byTitle && bindingMatchesTarget(target, byTitle)) raw = byTitle;
  }
  let fromLibrary = false;
  if (!raw) {
    // 兼容只有曲库 projectId、尚未写 track-bindings 的历史数据
    let song = file ? findLibraryByPath(file) : null;
    if (!song && title && !isGenericTrackTitle(title)) song = findLibrarySongByTitle(title, durationMs, artist);
    if (song && song.projectId) {
      const p = projects.load(song.projectId);
      if (p && (!file || !projectOwnedByOtherFile(p, file))) {
        const key = trackKey || trackKeyForTrack({ file: file || song.path || '', title: song.title || song.name || title || '', artist: song.artist || artist || '' });
        if (key) {
          const timeline = p.timeline && Array.isArray(p.timeline.segments) && p.timeline.segments.length ? p.timeline : null;
          const audioId = p.audioId || song.audioId || '';
          if (timeline && timeline.segments.length && audioId) {
            try {
              raw = trackBindings.upsert(key, {
                trackKey: key,
                path: file || song.path || '',
                sha256: song.sha256 || '',
                audioId,
                projectId: p.id,
                songId: song.id,
                title: song.title || p.name || title || trackFileName(file || song.path || ''),
                artist: song.artist || artist || '',
                durationMs: Number(timeline.durationMs) || Number(song.durationMs) || Number(durationMs) || 0,
                lineCount: timeline.segments.length,
                recognizedAt: Date.now(),
                source: 'local',
                cached: true
              });
              fromLibrary = true;
            } catch {}
          }
        }
      }
    }
  }
  if (!raw) return null;
  const useKey = raw.trackKey || trackKey || '';
  const binding = bindingWithReady(raw, useKey);
  if (!binding || !binding.timelineReady) return null;
  const proj = binding.projectId ? projects.load(binding.projectId) : null;
  const audioId = binding.audioId || (proj && proj.audioId) || '';
  let timeline = proj && proj.timeline && Array.isArray(proj.timeline.segments) && proj.timeline.segments.length ? proj.timeline : null;
  if (!timeline && audioId) timeline = songs.get(audioId) || loadSubtitle(audioId);
  if (!timeline || !Array.isArray(timeline.segments) || !timeline.segments.length) return null;
  if (audioId) {
    try { if (file && !projects.findAudio(audioId)) projects.rememberAudio(audioId, file); } catch {}
    registerAudio(audioId, {
      name: file ? path.basename(file) : (binding.title || title || 'live'),
      durationMs: Number(timeline.durationMs) || Number(durationMs) || 0
    });
    songs.set(audioId, timeline);
    try { saveSubtitle(audioId, timeline); } catch {}
  }
  // 旧绑定缺路径时补全，后续按路径直接命中
  if (file && raw.path !== file) {
    try {
      raw = trackBindings.upsert(useKey, {
        ...raw,
        path: file,
        audioId: audioId || raw.audioId || '',
        projectId: binding.projectId || raw.projectId || '',
        title: raw.title || title || trackFileName(file),
        artist: raw.artist || artist || '',
        durationMs: Number(timeline.durationMs) || Number(durationMs) || Number(raw.durationMs) || 0,
        lineCount: timeline.segments.length,
        source: raw.source || 'local',
        cached: true
      });
      binding.path = raw.path;
      binding.title = raw.title || binding.title;
      binding.artist = raw.artist || binding.artist;
    } catch {}
  }
  const durationSec = Number(timeline.durationMs) ? Number(timeline.durationMs) / 1000 : (Number(durationMs) || 0) / 1000;
  const fileName = file ? path.basename(file) : (binding.title || title || 'live');
  return {
    ok: true,
    cached: true,
    local: true,
    fromLibrary: fromLibrary || undefined,
    model: 'local-cache',
    sha256: raw.sha256 || binding.sha256 || '',
    audioId,
    audioUrl: audioId ? `/api/audio/${audioId}` : '',
    subtitlesUrl: audioId ? `/api/subtitles/${audioId}` : '',
    timeline,
    duration: durationSec,
    projectId: binding.projectId || '',
    binding,
    credits: localCachedCreditsSnapshot(),
    source: { name: fileName, duration: durationSec }
  };
}
/** 上传识别成功后自动生成工程并保存到曲库，无需用户再次确认。 */
function saveUploadRecognitionToLibrary(input = {}) {
  const audioId = String(input.audioId || '');
  const origName = String(input.origName || '未命名歌曲');
  const keepPath = input.keepPath ? path.resolve(input.keepPath) : '';
  const timeline = input.timeline;
  let project = audioId ? findProjectForAudio(audioId) : null;
  if (!project && audioId && timeline && Array.isArray(timeline.segments)) {
    project = projects.save({
      name: origName.replace(/\.[^.]+$/, '') || '未命名歌曲',
      audioId,
      timeline,
      audio: { name: origName, durationMs: Number(input.durationMs) || Number(timeline.durationMs) || 0 },
      source: 'upload'
    });
  }
  let song = null;
  if (keepPath && fs.existsSync(keepPath)) {
    song = library.ensureUploadedSong({
      path: keepPath,
      name: origName,
      durationMs: Number(input.durationMs) || 0,
      sha256: input.sha256 || '',
      projectId: (project && project.id) || '',
      audioId,
      language: input.language || ''
    });
  }
  return { project, song };
}
/**
 * 统一识别任务完成后的本地落盘：
 *  - 曲库歌曲（task.libraryId）：把歌词写回原曲库条目，不额外复制出一首重复歌曲
 *  - 上传音频：沿用原逻辑自动保存到曲库
 *  - 返回的时间轴始终优先本地已有人工校对版本
 */
async function finalizeRecognitionTask(task) {
  if (!task || !['ready', 'needs_review'].includes(task.status) || !task.result) return task;
  let timeline;
  try { timeline = normalizeServerTimeline(task.result); } catch (e) {
    return { ...task, status: 'failed', errorCode: e.code || 'recognition-not-normalized',
      error: '识别结果已返回但时间轴校验未通过，原歌词未修改，重新识别前请先联系支持', result: undefined };
  }
  const audioId = task.audioId || timeline.audioId || task.result.audioId || '';
  if (audioId && !audioStore.has(audioId)) {
    registerAudio(audioId, { name: task.name || '', durationMs: Number(timeline.durationMs) || 0 });
    if (!audioStore.has(audioId)) {
      try {
        const reg = path.join(config.DATA_DIR, 'audio');
        const knownExts = ['.mp3','.wav','.flac','.m4a','.aac','.mp4','.ogg','.aif','.aiff'];
        for (const ext of knownExts) {
          const candidate = path.join(reg, audioId + ext);
          if (/^[a-f0-9-]{36}$/.test(audioId) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            audioStore.set(audioId, { path: candidate, mime: AUDIO_MIME[ext] || 'application/octet-stream', name: task.name || '', durationMs: Number(timeline.durationMs) || 0 }); break;
          }
        }
      } catch {}
    }
  }
  const item = audioId ? audioStore.get(audioId) : null;
  if (!item) return { ...task, status: 'failed', errorCode: 'audio-link-missing',
    error: '未能把识别结果关联到原音频，原歌词未修改', result: undefined };

  const durationMs = Number(timeline.durationMs) || Number(item.durationMs) || 0;
  const libId = String(task.libraryId || '');
  const libSong = libId ? library.get(libId) : null;
  let project = audioId ? findProjectForAudio(audioId) : null;
  let mergedTimeline = project && project.timeline && project.timeline.segments && project.timeline.segments.length ? project.timeline : null;
  let song = null;

  if (libSong) {
    if (!project) {
      project = projects.save({
        name: String(libSong.title || libSong.name || '未命名歌曲').replace(/\.[^.]+$/, '') || '未命名歌曲',
        audioId, timeline,
        audio: { name: libSong.name || path.basename(item.path || ''), durationMs },
        source: 'library'
      });
      mergedTimeline = timeline;
    } else if (!mergedTimeline) {
      mergedTimeline = timeline;
      project = projects.save({ ...project, timeline });
    }
    songs.set(audioId, mergedTimeline);
    saveSubtitle(audioId, mergedTimeline);
    let sha256 = '';
    try { if (item.path) sha256 = await asr.sha256File(item.path); } catch {}
    if (sha256) {
      try {
        recognitionHistory.add({
          sha256, cacheKey: '', name: libSong.name || task.name || '歌曲', source: 'library',
          durationMs, lineCount: mergedTimeline.segments.length, audioId, projectId: project.id,
          cached: !!task.cached, language: task.language || 'zh', model: ''
        });
      } catch {}
    }
    library.update(libSong.id, {
      projectId: project.id,
      status: 'recognized',
      durationMs,
      sha256,
      audioId,
      recognizedAt: Date.now(),
      lastError: ''
    });
    song = library.get(libSong.id) || libSong;
    try { registerVerifiedProject(project); registerVerifiedTimeline(song, mergedTimeline); } catch {}
  } else {
    // 只在没有当前编辑版本时首次写入：重查不能覆盖人工校对过的工程时间轴。
    const existingProject = libSong ? null : (audioId ? findProjectForAudio(audioId) : null);
    if (!existingProject || !existingProject.timeline || !existingProject.timeline.segments?.length) {
      songs.set(audioId, timeline); saveSubtitle(audioId, timeline);
      try {
        const savedUp = saveUploadRecognitionToLibrary({
          audioId, origName: item.name || task.name || '识别音频',
          keepPath: item.path || '', durationMs, timeline, language: task.language || 'zh'
        });
        project = savedUp.project;
        song = savedUp.song;
        mergedTimeline = (savedUp.project && savedUp.project.timeline) || timeline;
        try { registerVerifiedProject(savedUp.project); registerVerifiedTimeline(savedUp.song, mergedTimeline); } catch {}
      } catch { mergedTimeline = timeline; }
    } else {
      project = existingProject;
      mergedTimeline = existingProject.timeline;
    }
  }
  return {
    ...task,
    libraryId: libId || undefined,
    result: {
      ...task.result, audioId,
      timeline: mergedTimeline || timeline,
      audioUrl: `/api/audio/${audioId}`, subtitlesUrl: `/api/subtitles/${audioId}`,
      ...(project ? { projectId: project.id, projectUrl: `/?project=${encodeURIComponent(project.id)}` } : {}),
      ...(song ? { savedToLibrary: true, songId: song.id, librarySong: song } : {})
    }
  };
}
/** 兼容旧同步入口：内部仍走统一识别任务，拿到终态后返回最终任务。 */
async function waitForRawRecognitionTask(taskId, timeoutMs = 15 * 60 * 1000) {
  const started = Date.now();
  let task = await managedRecognition().get(taskId);
  while (task && ['queued', 'running'].includes(task.status)) {
    if (Date.now() - started > timeoutMs) {
      throw Object.assign(new Error('识别任务仍在进行，请稍后重试'), { code: 'recognition-timeout', status: 504 });
    }
    await new Promise(resolve => setTimeout(resolve, 250));
    task = await managedRecognition().get(taskId);
  }
  return task;
}
async function waitForRecognitionTask(taskId, timeoutMs = 15 * 60 * 1000) {
  return finalizeRecognitionTask(await waitForRawRecognitionTask(taskId, timeoutMs));
}
function isPathInside(dir, file) {
  try {
    const rel = path.relative(path.resolve(dir), path.resolve(String(file || '')));
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch { return false; }
}
/** 把本地音频登记为统一任务可引用的 audioId：用户原文件直接引用并记住路径，临时上传文件才复制到 data/audio。 */
function stageLocalAudioForTask(srcPath, name) {
  const ext = (path.extname(srcPath) || '.mp3').toLowerCase();
  const audioId = crypto.randomUUID();
  const abs = path.resolve(srcPath);
  const keepDir = path.join(config.DATA_DIR, 'audio');
  let keepPath = abs;
  if (isPathInside(TMP, abs)) {
    fs.mkdirSync(keepDir, { recursive: true });
    keepPath = path.join(keepDir, audioId + ext);
    fs.copyFileSync(abs, keepPath);
  } else {
    projects.rememberAudio(audioId, abs);
  }
  audioStore.set(audioId, {
    path: keepPath,
    mime: AUDIO_MIME[ext] || 'application/octet-stream',
    name: name || path.basename(abs),
    durationMs: 0
  });
  return { audioId, keepPath, ext };
}
function explainRecognitionFailure(done) {
  const raw = String((done && (done.error_code || done.errorCode)) || '').toUpperCase();
  const map = {
    TEMPORARY: ['recognition-busy', '识别服务繁忙或超时，请稍后重试'],
    RATE_LIMITED: ['recognition-busy', '识别请求过于频繁，请稍后重试'],
    UPSTREAM_TIMEOUT: ['recognition-timeout', '识别服务响应超时，请稍后重试'],
    INSUFFICIENT: ['insufficient-credits', '积分不足，无法完成识别'],
    AUTH_REQUIRED: ['cloud-login-required', '云端识别授权失效，请重新登录后再试'],
    INVALID_AUDIO: ['invalid-audio', '音频文件无法识别（格式异常或没有人声），请换一首歌重试']
  };
  if (map[raw]) return { code: map[raw][0], message: map[raw][1] };
  return {
    code: raw ? raw.toLowerCase() : 'recognition-failed',
    message: (done && (done.error || done.message)) || '识别未完成，可重试'
  };
}
/**
 * 现场识别前把音频压成 16k 单声道 AAC 24k（m4a）：
 * 体积约为原始 m4a 的 1/3，上传云端和云端再送 ASR 都更快；
 * 压缩失败或压完反而更大时回退原文件，不阻塞识别。
 */
async function prepareAsrUploadAudio(srcPath) {
  let out = '';
  try {
    const st = fs.statSync(srcPath);
    if (!st.isFile() || st.size <= 0) return '';
    const cfg = config.readConfig();
    const ff = audio.locate(cfg.app);
    if (!ff.ffmpeg) return '';
    fs.mkdirSync(TMP, { recursive: true });
    out = path.join(TMP, 'asr-up-' + crypto.randomUUID() + '.m4a');
    await new Promise((resolve, reject) => {
      execFile(ff.ffmpeg, [
        '-y', '-hide_banner', '-nostdin', '-v', 'error',
        '-i', srcPath,
        '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000',
        '-c:a', 'aac', '-b:a', '24k', '-aac_coder', 'fast',
        '-f', 'mp4', out
      ], { windowsHide: true, timeout: 120000 }, (err, _stdout, stderr) => {
        if (err) reject(new Error(String(stderr || err.message).slice(-400)));
        else resolve();
      });
    });
    const ost = fs.statSync(out);
    // 小音频或已高压缩的源文件，压缩后可能没变小；此时直接用原文件
    if (!ost.isFile() || ost.size <= 0 || ost.size >= st.size * 0.92) {
      try { fs.unlinkSync(out); } catch {}
      return '';
    }
    return out;
  } catch {
    if (out) { try { fs.unlinkSync(out); } catch {} }
    return '';
  }
}
function cleanupAsrUploadAudio(p) {
  if (!p) return;
  try { fs.unlinkSync(p); } catch {}
}
function setScreenTrackRecord(input = {}) {
  const inputFile = input.file ? String(input.file).trim() : '';
  const inconsistent = () => Object.assign(new Error('歌词工程与当前歌曲不一致，请重新识别后再上屏'), { status: 409, code: 'inconsistent-track' });
  let binding = input.binding && input.binding.trackKey ? input.binding : null;
  if (binding && inputFile && binding.path && !sameTrackPath(inputFile, binding.path)) throw inconsistent();
  if (!binding && input.trackKey) {
    const byKey = trackBindings.get(input.trackKey);
    if (byKey) {
      if (inputFile && byKey.path && !sameTrackPath(inputFile, byKey.path)) throw inconsistent();
      binding = byKey;
    }
  }
  if (!binding && inputFile) binding = trackBindings.findByPath(inputFile);
  if (binding && inputFile && binding.path && !sameTrackPath(inputFile, binding.path)) throw inconsistent();
  if (binding && inputFile && binding.projectId) {
    const bp = projects.load(binding.projectId);
    if (bp && projectOwnedByOtherFile(bp, inputFile)) throw inconsistent();
  }
  let trackKey = (binding && binding.trackKey) || input.trackKey || trackKeyForTrack({ file: inputFile, title: input.title, artist: input.artist });
  if (binding) binding = bindingWithReady(binding, trackKey || binding.trackKey);
  if (!trackKey && binding) trackKey = binding.trackKey;
  let project = input.projectId ? projects.load(input.projectId) : null;
  if (project && inputFile && projectOwnedByOtherFile(project, inputFile)) throw inconsistent();
  if (!project && binding && binding.projectId) project = projects.load(binding.projectId);
  if (project && inputFile && projectOwnedByOtherFile(project, inputFile)) throw inconsistent();
  if (project && binding && binding.projectId && binding.projectId !== project.id) throw inconsistent();
  if (project && input.audioId && project.audioId && input.audioId !== project.audioId) throw inconsistent();
  let audioId = input.audioId || (binding && binding.audioId) || (project && project.audioId) || '';
  if (input.audioId && inputFile) {
    const byAudio = findProjectForAudio(input.audioId);
    if (byAudio && projectOwnedByOtherFile(byAudio, inputFile)) throw inconsistent();
  }
  if (!project && audioId) {
    const byAudio = findProjectForAudio(audioId);
    if (byAudio && inputFile && projectOwnedByOtherFile(byAudio, inputFile)) throw inconsistent();
    project = byAudio;
  }
  let timeline = null;
  if (project && project.timeline && Array.isArray(project.timeline.segments) && project.timeline.segments.length) timeline = project.timeline;
  if (!timeline && audioId) timeline = songs.get(audioId) || loadSubtitle(audioId);
  if (!timeline || !Array.isArray(timeline.segments) || !timeline.segments.length) {
    throw Object.assign(new Error('当前歌曲还没有歌词时间轴，请先识别'), { status: 400, code: 'no-timeline' });
  }
  if (!project) {
    const title = String(input.title || (binding && binding.title) || (input.file ? trackFileName(input.file) : '现场曲目')).slice(0, 120);
    project = projects.save({
      name: title, audioId, timeline,
      audio: { name: input.file ? path.basename(input.file) : title, durationMs: Number(timeline.durationMs) || 0 },
      source: 'track'
    });
  }
  audioId = project.audioId || audioId;
  if (!trackKey) trackKey = trackKeyForTrack({ file: input.file || (binding && binding.path), title: input.title || project.name, artist: input.artist || (binding && binding.artist) });
  if (!trackKey) throw Object.assign(new Error('无法生成歌曲标识'), { status: 400, code: 'no-track-key' });
  const prev = trackBindings.get(trackKey) || binding || {};
  const savedBinding = trackBindings.upsert(trackKey, {
    ...prev,
    trackKey,
    path: input.file || prev.path || '',
    audioId,
    projectId: project.id,
    songId: input.songId || prev.songId || '',
    title: input.title || prev.title || project.name || '',
    artist: input.artist || prev.artist || '',
    styleName: input.styleName || prev.styleName || '',
    styleKey: input.styleKey || prev.styleKey || '',
    materialId: input.materialId || prev.materialId || '',
    screenBound: true,
    screenAt: Date.now(),
    lineCount: timeline.segments.length
  });
  const saved = screen.update({ track: {
    active: true,
    trackKey,
    title: input.title || project.name || savedBinding.title || '',
    artist: input.artist || savedBinding.artist || '',
    file: input.file || (binding && binding.path) || savedBinding.path || '',
    songId: input.songId || savedBinding.songId || '',
    audioId,
    projectId: project.id,
    styleName: input.styleName || savedBinding.styleName || '',
    styleKey: input.styleKey || savedBinding.styleKey || '',
    materialId: input.materialId || savedBinding.materialId || '',
    lineCount: timeline.segments.length,
    mode: input.mode || 'deck'
  } });
  try {
    // 随 SSE 一次性附带歌词时间轴（仅内存广播用，不写入 screen.json），大屏收到即可直接渲染，省去再请求一次字幕接口
    const wire = { ...saved, track: { ...(saved.track || {}), _timeline: timeline } };
    sseBroadcast('screen', wire);
  } catch {}
  return {
    screen: saved,
    screenTrack: saved.track,
    binding: bindingWithReady(savedBinding, trackKey),
    project,
    timeline,
    audioId,
    trackKey
  };
}
/**
 * 曲库条目的「识别结果是否仍然有效」判定：
 *  - 必须有歌词工程，且工程时间轴至少 2 句（1 句是占位/测试结果，不算已识别）
 *  - 工程必须能对同一份音频给出结果：音频文件存在，按文件摘要（sha256）或大小能对上
 *    （识别成功时生成的工程，其 audioId 对应的音频就是这份文件；对不上说明结果来自别的音频）
 */
function lyricSignature(timeline) {
  if (!timeline || !Array.isArray(timeline.segments)) return '';
  const parts = timeline.segments.map(s => (s && (s.text != null ? s.text : '')) + '|' + (s && s.startMs != null ? s.startMs : ''));
  return crypto.createHash('sha1').update(parts.join('\n')).digest('hex');
}
const FILE_DIGESTS = new Map(); // 路径 -> {sha256,size}（仅本次启动缓存，文件变化自动失效）
function fileDigest(file) {
  if (!file) return null;
  const cacheKey = String(file).toLowerCase();
  try {
    const st = fs.statSync(file);
    const hit = FILE_DIGESTS.get(cacheKey);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.digest;
    const buf = fs.readFileSync(file);
    const digest = { sha256: crypto.createHash('sha256').update(buf).digest('hex'), size: buf.length };
    FILE_DIGESTS.set(cacheKey, { mtimeMs: st.mtimeMs, size: st.size, digest });
    return digest;
  } catch { return null; }
}
const VERIFIED_PROJECTS = new Map(); // sha256|size -> Set<signature>
function registerVerifiedProject(p) {
  if (!p) return;
  const tl = p.timeline;
  if (!tl || !Array.isArray(tl.segments) || tl.segments.length < 2) return;
  const sig = lyricSignature(tl);
  const file = projects.findAudio(p.audioId || p.id);
  const d = file ? fileDigest(file) : null;
  if (!d) return;
  for (const key of ['sha256:' + d.sha256, 'size:' + d.size]) {
    if (!VERIFIED_PROJECTS.has(key)) VERIFIED_PROJECTS.set(key, new Set());
    VERIFIED_PROJECTS.get(key).add(sig);
  }
}
function registerVerifiedTimeline(song, timeline) {
  if (!song || !song.path || !timeline || !Array.isArray(timeline.segments) || timeline.segments.length < 2) return;
  const d = fileDigest(song.path);
  if (!d) return;
  const sig = lyricSignature(timeline);
  for (const key of ['sha256:' + d.sha256, 'size:' + d.size]) {
    if (!VERIFIED_PROJECTS.has(key)) VERIFIED_PROJECTS.set(key, new Set());
    VERIFIED_PROJECTS.get(key).add(sig);
  }
}
function buildVerifiedProjects() {
  VERIFIED_PROJECTS.clear();
  for (const p of projects.list()) registerVerifiedProject(projects.load(p.id));
}
buildVerifiedProjects();
function recognizedSongOk(item) {
  if (!item || !item.path) return { ok: false, reason: 'no-path' };
  if (!item.projectId) return { ok: false, reason: 'no-project' };
  const project = projects.load(item.projectId);
  if (!project || !project.timeline || !Array.isArray(project.timeline.segments)) return { ok: false, reason: 'no-project' };
  const lineCount = project.timeline.segments.length;
  if (lineCount < 2) return { ok: false, reason: 'sparse' };
  const sig = lyricSignature(project.timeline);
  const projectFile = projects.findAudio(project.audioId);
  const pfileDigest = projectFile ? fileDigest(projectFile) : null;
  // 凭证来源一：工程对应的原始音频还在（data/audio/<audioId>）→ 按工程音频比对。
  if (pfileDigest) {
    const signs = VERIFIED_PROJECTS.get('sha256:' + pfileDigest.sha256) || VERIFIED_PROJECTS.get('size:' + pfileDigest.size);
    if (signs && signs.has(sig)) return { ok: true, lineCount, anchor: 'project-audio' };
  }
  // 凭证来源二：曲库条目记了识别时的 sha256，且能匹配这份工程结果的签名 → 认。
  // 典型场景：识别后 Serato 把 BPM/拍网格写回了文件，桌面的文件字节变了，但工程结果仍对应它。
  if (item.sha256) {
    const signs = VERIFIED_PROJECTS.get('sha256:' + item.sha256);
    if (signs && signs.has(sig)) return { ok: true, lineCount, anchor: 'library-sha' };
  }
  return { ok: false, reason: 'unverified' };
}
function collectWritebackTracks(extra) {
  const map = new Map();
  const add = (file, data = {}) => {
    if (!file) return;
    let abs;
    try { abs = path.resolve(file); } catch { return; }
    try { if (!fs.statSync(abs).isFile()) return; } catch { return; }
    const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (map.has(key)) return;
    map.set(key, {
      path: abs,
      name: String(data.name || trackFileName(abs) || '未命名').slice(0, 160),
      artist: String(data.artist || '').slice(0, 160),
      durationMs: Math.max(0, Number(data.durationMs) || 0),
      addedAt: Number(data.addedAt) || Date.now()
    });
  };
  for (const x of library.list()) {
    if (!x.path) continue;
    if (!x.projectId && x.status !== 'recognized') continue;
    if (!recognizedSongOk(x).ok) continue;
    add(x.path, { name: trackFileName(x.name || x.path), artist: '', durationMs: x.durationMs, addedAt: x.addedAt });
  }
  for (const b of trackBindings.list()) {
    if (!b.path || !b.projectId) continue;
    const p = projects.load(b.projectId);
    if (!p) continue;
    const lineCount = p.timeline && Array.isArray(p.timeline.segments) ? p.timeline.segments.length : 0;
    if (lineCount < 2) continue;
    add(b.path, { name: b.title || trackFileName(b.path), artist: b.artist || '', durationMs: b.durationMs, addedAt: b.recognizedAt });
  }
  if (extra && extra.path) add(extra.path, extra);
  return [...map.values()];
}


const AUDIO_MIME = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wma': 'audio/x-ms-wma',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff'
};

/**
 * 识别一个本地文件（上传临时文件 / Serato 当前曲目共用）
 * 返回 { status, body }，不直接写 response，方便 /api/recognize 与 /api/live/recognize 复用。
 */
/** 云端识别只上传 64k 单声道副本，原文件保留用于导出；Mock 不压缩 */
async function prepareAsrInput(filePath, ffmpegPath) {
  // 腾讯云 SourceType=1 直传上限 5MB → 同样走 64k 单声道（4分钟≈1.9MB）
  const prov = asrAdapter.provider();
  if (prov !== 'proxy' && prov !== 'cloud' && prov !== 'tencent') return { path: filePath, cleanup: () => {} };
  const dir = path.join(TMP, 'asr-' + crypto.randomUUID());
  fs.mkdirSync(dir, { recursive: true });
  const dst = path.join(dir, 'asr.mp3');
  await audio.toAsrMp3(ffmpegPath, filePath, dst);
  return {
    path: dst,
    cleanup: () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
  };
}

/** 当前 ASR 引擎标识（缓存键用）：阿里=模型名，腾讯=引擎名，mock='mock' */
function currentAsrModelKey(cfg) {
  const p = asrAdapter.provider();
  if (p === 'proxy') return 'cloud-proxy';
  if (p === 'tencent') return String((cfg && cfg.tencent && cfg.tencent.engine) || '16k_zh_en_2.0');
  if (p === 'cloud') return String((cfg && cfg.dashscope && cfg.dashscope.model) || '');
  return 'mock';
}

async function recognizeSource({ srcPath, origName, ext, reuse = true, source = 'asr', audioId: presetAudioId = '', keepAudio = true }) {
  if (isCloudMode() && !cloud.readSession()) return cloudLoginRequiredPayload();
  let slotHeld = false;
  const recT0 = Date.now();
  const timing = {};
  try {
    const cfg = config.readConfig();
    const ff = audio.locate(cfg.app);
    if (!ff.ffmpeg || !ff.ffprobe) {
      throw new Error('找不到可用的 ffmpeg/ffprobe，请检查应用内置工具或配置 ffmpeg/ffprobe 路径');
    }
    // 探测时长与算哈希互不依赖：并行执行；优先用「路径 + 大小 + mtime」快查已知哈希，U 盘大文件无需重读整首
    let srcStat = null;
    try { srcStat = fs.statSync(srcPath); } catch {}
    const quickSha = srcStat ? recognitionCache.lookupPath(srcPath, srcStat) : '';
    const probeStart = Date.now();
    const [info, originalSha] = await Promise.all([
      audio.probeDuration(ff.ffprobe, srcPath),
      quickSha ? Promise.resolve(quickSha) : asr.sha256File(srcPath)
    ]);
    timing.probeMs = Date.now() - probeStart;
    timing.hashMs = quickSha ? 1 : (Date.now() - probeStart);
    if (srcStat && !quickSha) recognitionCache.rememberPath(srcPath, srcStat, originalSha);
    if (info.duration > 90 * 60 + 1) {
      return {
        status: 400,
        body: {
          ok: false, code: 'too-long',
          error: `单曲超过 90 分钟上限（当前约 ${Math.round(info.duration / 60)} 分钟），请裁剪后再识别`
        }
      };
    }
    const durationMs = Math.round(info.duration * 1000);
    const cfgDs = cfg.dashscope;

    // 缓存键用「原始文件内容」，改名/移动/换容器都不影响
    const asrModelKey = currentAsrModelKey(cfg);
    const cacheKey = recognitionCache.key(originalSha, asrModelKey, cfgDs.language);

    const cacheStart = Date.now();
    if (reuse) {
      const hit = recognitionCache.get(cacheKey);
      timing.cacheMs = Date.now() - cacheStart;
      if (hit) {
        const audioId = hit.entry.audioId;
        registerAudio(audioId, { name: origName, durationMs: hit.entry.durationMs || durationMs });
        const item = audioStore.get(audioId);
        if (item) {
          const timeline = hit.timeline;
          songs.set(audioId, timeline);
          saveSubtitle(audioId, timeline);
          let free;
          let cachedAccount = null;
          if (isCloudMode()) {
            // 缓存命中直接返回：先用本地已缓存的账户快照，云端余额后台刷新，不再让识别等满 5 秒
            cachedAccount = cloud.status().account || cloudLoggedOutAccount();
            free = cloudCacheFreeCredits(cachedAccount);
            try { cloud.fetchAccount({ maxAgeMs: 5000 }).catch(() => {}); } catch {}
          } else {
            free = account.recordCached({ name: origName });
          }
          recognitionHistory.add({
            sha256: originalSha, cacheKey, name: origName, source,
            durationMs: hit.entry.durationMs || durationMs,
            lineCount: timeline.segments.length, audioId, cached: true,
            language: cfgDs.language, model: asrModelKey
          });
          console.log('[recognize] 命中缓存，未扣积分：', origName, `total=${Date.now() - recT0}ms`);
          timing.totalMs = Date.now() - recT0;
          recognitionMetrics.record({ name: origName, source, ok: true, cached: true, durationMs, totalMs: timing.totalMs, error: '', ...timing });
          return {
            status: 200,
            body: {
              ok: true, cached: true,
              model: hit.entry.model,
              taskId: hit.entry.taskId || null,
              sha256: originalSha,
              audioId,
              audioUrl: `/api/audio/${audioId}`,
              subtitlesUrl: `/api/subtitles/${audioId}`,
              timeline,
              duration: info.duration,
              credits: free,
              ...(cachedAccount ? { account: cachedAccount } : {}),
              source: { name: origName, ...info },
              timing: { ...timing },
              cache: { hit: true, createdAt: hit.entry.createdAt }
            }
          };
        }
      }
    } else {
      timing.cacheMs = Date.now() - cacheStart;
    }

    // 本地缓存命中必须在 busy 闸门前返回：已识别过的歌曲不应因为其他识别任务占满队列而失败
    if (recognizeActive >= MAX_RECOGNIZE) {
      recognitionMetrics.record({ name: origName, source, ok: false, busy: true, durationMs, totalMs: Date.now() - recT0, error: 'busy', ...timing });
      return { status: 429, body: { ok: false, error: '当前识别任务已满，请稍后再试', code: 'busy', timing: { ...timing, totalMs: Date.now() - recT0 } } };
    }
    recognizeActive++;
    slotHeld = true;

    // 计费：1 积分 = 1 分钟，识别成功才扣；云端模式走云端冻结/结算
    const cost = Math.max(1, Math.ceil(durationMs / 60000));
    const billingRemark = `识别《${String(origName).slice(0, 30)}》`;
    let ticket = { mode: 'local' };
    if (isCloudMode()) {
      ticket = await beginCloudCreditCharge(cost, billingRemark);
      if (!ticket.ok) return { status: ticket.status, body: ticket.body };
    } else if (!account.canAfford(cost)) {
      return {
        status: 402,
        body: {
          ok: false, code: 'insufficient-credits',
          error: `积分不足：本次需要 ${cost}，当前余额 ${account.summary().credits}`,
          required: cost, balance: account.summary().credits
        }
      };
    }

    let result;
    try {
      const prepStart = Date.now();
      const asrInput = await prepareAsrInput(srcPath, ff.ffmpeg);
      timing.prepareMs = Date.now() - prepStart;
      try {
        const asrStart = Date.now();
        result = await asrAdapter.recognize({
          name: origName,
          filePath: asrInput.path,
          durationMs,
          language: cfgDs.language
        });
        timing.asrMs = Date.now() - asrStart;
      } finally {
        asrInput.cleanup();
      }
    } catch (e) {
      if (ticket.mode === 'cloud') await releaseCloudCreditCharge(ticket, `识别失败释放《${String(origName).slice(0, 30)}》`);
      throw e;
    }
    let charged;
    if (ticket.mode === 'cloud') {
      charged = await settleCloudCreditCharge(ticket, `识别成功《${String(origName).slice(0, 30)}》`);
    } else {
      charged = account.charge(cost, { name: origName, durationMs });
    }

    // 音频落盘策略：用户本地文件直接引用原路径并持久化映射；上传/临时文件才复制到 data/audio
    const audioId = (presetAudioId && /^[a-f0-9-]{36}$/.test(presetAudioId)) ? presetAudioId : crypto.randomUUID();
    const keepDir = path.join(config.DATA_DIR, 'audio');
    if (keepAudio) {
      const existing = presetAudioId ? audioStore.get(presetAudioId) : null;
      if (existing && existing.path && path.resolve(existing.path) === path.resolve(srcPath)) {
        audioStore.set(audioId, { ...existing, mime: existing.mime || AUDIO_MIME[ext] || 'application/octet-stream', name: origName || existing.name, durationMs: durationMs || existing.durationMs });
      } else if (isPathInside(keepDir, srcPath) || isPathInside(TMP, srcPath)) {
        fs.mkdirSync(keepDir, { recursive: true });
        const keepPath = path.join(keepDir, audioId + ext);
        if (path.resolve(keepPath) !== path.resolve(srcPath)) {
          try { if (!fs.existsSync(keepPath)) fs.copyFileSync(srcPath, keepPath); } catch {}
        }
        audioStore.set(audioId, {
          path: fs.existsSync(keepPath) ? keepPath : path.resolve(srcPath),
          mime: AUDIO_MIME[ext] || 'application/octet-stream',
          name: origName,
          durationMs
        });
      } else {
        const abs = path.resolve(srcPath);
        audioStore.set(audioId, {
          path: abs,
          mime: AUDIO_MIME[ext] || 'application/octet-stream',
          name: origName,
          durationMs
        });
        projects.rememberAudio(audioId, abs);
      }
    }

    const timelineStart = Date.now();
    const timeline = buildTimeline(
      { lines: result.lines, duration: result.duration || info.duration },
      { durationMs }
    );
    timing.timelineMs = Date.now() - timelineStart;
    songs.set(audioId, timeline);
    saveSubtitle(audioId, timeline);
    timing.totalMs = Date.now() - recT0;
    console.log('[recognize] 完成：', origName, `total=${timing.totalMs}ms probe=${timing.probeMs || 0}ms cache=${timing.cacheMs || 0}ms prepare=${timing.prepareMs || 0}ms asr=${timing.asrMs || 0}ms timeline=${timing.timelineMs || 0}ms`);
    recognitionMetrics.record({ name: origName, source, ok: true, cached: false, durationMs, error: '', ...timing });

    const payload = {
      ok: true,
      cached: false,
      mock: asrAdapter.isMock(),
      ...result,
      audioId,
      audioUrl: `/api/audio/${audioId}`,
      subtitlesUrl: `/api/subtitles/${audioId}`,
      timeline,
      credits: charged,
      ...(isCloudMode() ? { account: cloudAccountSnapshot(charged) } : {}),
      source: { name: origName, ...info },
      timing: { ...timing }
    };

    if (keepAudio) {
      recognitionCache.set(cacheKey, {
        audioId,
        sha256: originalSha,
        model: asrModelKey,
        language: cfgDs.language,
        durationMs,
        taskId: result.taskId
      }, timeline);
      recognitionHistory.add({
        sha256: originalSha, cacheKey, name: origName, source,
        durationMs, lineCount: timeline.segments.length, audioId, cached: false,
        language: cfgDs.language, model: asrModelKey
      });
    }
    return { status: 200, body: payload };
  } catch (e) {
    timing.totalMs = Date.now() - recT0;
    recognitionMetrics.record({ name: origName, source, ok: false, cached: false, durationMs: 0, error: e.message, ...timing });
    return { status: 200, body: { ok: false, error: e.message, code: e.code || null, timing: { ...timing } } };
  } finally {
    if (slotHeld) recognizeActive--;
  }
}

/**
 * 同步识别兜底：云端后台 worker 未启动时，不再把任务丢进队列干等；
 * 直接用本机已上传/已定位的音频调用云端同步识别（内部完成冻结、结算、缓存与落盘）。
 */
async function runSyncRecognitionTask({ srcPath, name, language, libraryId, source, audioId }) {
  const ext = (path.extname(srcPath) || '.mp3').toLowerCase();
  const out = await recognizeSource({
    srcPath, origName: name || path.basename(srcPath), ext, reuse: true, source: source || 'sync',
    audioId: audioId || ''
  });
  if (!out || out.status !== 200 || !out.body || !out.body.ok) {
    const body = (out && out.body) || { ok: false, error: '识别未完成', code: 'recognition-failed' };
    return { ok: false, status: (out && out.status) || 400, error: body.error || '识别未完成', code: body.code || 'recognition-failed', body };
  }
  const body = out.body;
  const task = {
    id: 'rec_' + crypto.randomBytes(12).toString('hex'),
    status: 'ready',
    audioId: body.audioId || '',
    libraryId: libraryId || '',
    name: name || path.basename(srcPath),
    language: language || 'zh',
    result: { ...(body.timeline || {}), audioId: body.audioId || '', cached: !!body.cached, credits: body.credits },
    credits: body.credits,
    account: body.account,
    cached: !!body.cached,
    billed_minutes: Number(body.credits && body.credits.cost) || 0
  };
  const done = await finalizeRecognitionTask(task);
  return { ok: true, task: done, body };
}

function cloudLoggedOutAccount() {
  const cfg = cloud.readConfig();
  return {
    loggedIn: false, mock: false, cloud: true, id: '--', nickname: '未登录云端账号', avatar: '云', phone: '',
    plan: { name: '未登录', expiresAt: '' }, credits: 0, totalRecharged: 0, totalSpent: 0,
    recognizeCount: 0, costPerMinute: 1, aid: Number(cfg.aid) || 0, ledger: []
  };
}

/* ── 识别计费：云端模式统一走云端账户 + 冻结/结算/释放 ───────────── */
function isCloudMode() {
  return cloud.readConfig().mode === 'cloud';
}

function cloudLoginRequiredPayload() {
  return {
    status: 401,
    body: {
      ok: false, code: 'cloud-login-required',
      error: '请先登录云端账号后再识别',
      account: cloudLoggedOutAccount()
    }
  };
}

async function cloudAccountSummary(maxAgeMs = 0) {
  if (!cloud.readSession()) return cloudLoggedOutAccount();
  try {
    const options = maxAgeMs > 0 ? { maxAgeMs } : { force: true };
    return (await cloud.fetchAccount(options)).account;
  } catch (e) {
    return cloud.status().account || cloudLoggedOutAccount();
  }
}
/** 缓存命中/已有歌词等无需等待云端的场景：立即返回本地账户快照，并在后台刷新余额。 */
function cloudAccountCached() {
  const acc = cloud.status().account || cloudLoggedOutAccount();
  try {
    if (cloud.readSession()) cloud.fetchAccount({ maxAgeMs: 5000 }).catch(() => {});
  } catch {}
  return acc;
}

async function beginCloudCreditCharge(cost, remark) {
  if (!cloud.readSession()) return { ok: false, ...cloudLoginRequiredPayload() };

  let acc;
  try {
    acc = (await cloud.fetchAccount({ force: true })).account;
  } catch (e) {
    if (Number(e && e.code) === 401) return { ok: false, ...cloudLoginRequiredPayload() };
    return {
      ok: false, status: 502,
      body: {
        ok: false, code: 'cloud-account-unavailable',
        error: '无法读取云端账户：' + ((e && e.message) || '网络异常'),
        account: cloud.status().account || cloudLoggedOutAccount()
      }
    };
  }

  const balance = Number(acc.credits) || 0;
  if (balance < cost) {
    return {
      ok: false, status: 402,
      body: {
        ok: false, code: 'insufficient-credits',
        error: `积分不足：本次需要 ${cost}，当前余额 ${balance}`,
        required: cost, balance, account: acc
      }
    };
  }

  const refNo = 'rec_' + Date.now().toString(36) + '_' + crypto.randomBytes(6).toString('hex');
  try {
    const fr = await cloud.request('POST', 'yinshu/credit/freeze', {
      body: {
        amount: cost,
        ref_no: refNo,
        remark: String(remark || '歌曲识别').slice(0, 120)
      }
    });
    cloud.invalidateAccount();
    const after = Number(fr && fr.balance);
    return {
      ok: true, mode: 'cloud', refNo, cost,
      balance: Number.isFinite(after) ? after : Math.max(0, balance - cost)
    };
  } catch (e) {
    if (Number(e && e.code) === 401) return { ok: false, ...cloudLoginRequiredPayload() };
    if (Number(e && e.code) === 402) {
      return {
        ok: false, status: 402,
        body: {
          ok: false, code: 'insufficient-credits',
          error: `积分不足：本次需要 ${cost}，当前余额 ${balance}`,
          required: cost, balance, account: acc
        }
      };
    }
    return {
      ok: false, status: 502,
      body: {
        ok: false, code: 'cloud-billing-failed',
        error: '云端积分冻结失败：' + ((e && e.message) || '请稍后重试'),
        account: cloud.status().account || acc
      }
    };
  }
}

async function settleCloudCreditCharge(ticket, remark) {
  if (!ticket || ticket.mode !== 'cloud') return null;
  let lastErr = null;
  const waits = [0, 300, 900];
  for (const wait of waits) {
    if (wait) await new Promise(r => setTimeout(r, wait));
    try {
      const st = await cloud.request('POST', 'yinshu/credit/settle', {
        body: {
          ref_no: ticket.refNo,
          remark: String(remark || '识别成功结算').slice(0, 120)
        }
      });
      cloud.invalidateAccount();
      const bal = Number(st && st.balance);
      const balance = Number.isFinite(bal) ? bal : Math.max(0, ticket.balance - ticket.cost);
      return {
        cost: ticket.cost, balance, credits: balance,
        charged: Number((st && st.charged) || ticket.cost),
        refNo: ticket.refNo
      };
    } catch (e) {
      lastErr = e;
      if (Number(e && e.code) === 401) break;
    }
  }
  console.error('[billing] 云端结算失败，保留冻结记录待核对：', ticket.refNo, (lastErr && lastErr.message) || '');
  cloud.invalidateAccount();
  return {
    cost: ticket.cost, balance: ticket.balance, credits: ticket.balance,
    charged: ticket.cost, refNo: ticket.refNo, pending: true
  };
}

async function releaseCloudCreditCharge(ticket, remark) {
  if (!ticket || ticket.mode !== 'cloud') return;
  try {
    await cloud.request('POST', 'yinshu/credit/unfreeze', {
      body: {
        ref_no: ticket.refNo,
        remark: String(remark || '识别失败释放').slice(0, 120)
      }
    });
  } catch (e) {
    console.error('[billing] 云端积分释放失败：', ticket.refNo, (e && e.message) || '');
  }
  cloud.invalidateAccount();
}

function cloudCacheFreeCredits(acc) {
  const balance = Number(acc && acc.credits) || 0;
  return { cost: 0, balance, credits: balance };
}

/** 云端结算后给响应补一份最新账户快照（避免再发一次 account/index） */
function cloudAccountSnapshot(charge) {
  const base = cloud.status().account || cloudLoggedOutAccount();
  if (!charge) return { ...base, cloud: true, loggedIn: true };
  const balance = Number(charge.balance);
  const cost = Number(charge.cost) || 0;
  return {
    ...base,
    cloud: true,
    loggedIn: true,
    credits: Number.isFinite(balance) ? balance : (Number(base.credits) || 0),
    totalSpent: (Number(base.totalSpent) || 0) + cost,
    recognizeCount: (Number(base.recognizeCount) || 0) + (cost > 0 ? 1 : 0)
  };
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', c => {
      total += c.length;
      if (total > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function serveStatic(res, file, type) {
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(data);
  });
}

function serveMedia(req, res, file, type, extraHeaders) {
  if (!file || !fs.existsSync(file)) return json(res, 404, { ok: false, error: '文件不存在' });
  const stat = fs.statSync(file);
  const extra = extraHeaders && typeof extraHeaders === 'object' ? extraHeaders : {};
  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? Number(m[1]) : 0;
    let end = m && m[2] ? Number(m[2]) : stat.size - 1;
    if (!Number.isFinite(end) || end >= stat.size) end = stat.size - 1;
    res.writeHead(206, Object.assign({
      'Content-Type': type,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store'
    }, extra));
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, Object.assign({
    'Content-Type': type,
    'Content-Length': stat.size,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store'
  }, extra));
  return fs.createReadStream(file).pipe(res);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff'
};

function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const it of list || []) {
      if (!it.internal && /^IPv4$/i.test(it.family) && !/^169\.254\./.test(it.address)) return it.address;
    }
  }
  return '';
}

async function handle(req, res, settings) {
  const port = req.socket.localPort;
  // 防 DNS rebinding：Host 必须是本机回环
  const host = req.headers.host || '';
  const isLocalHost = /^(127\.0\.0\.1|localhost):\d+$/.test(host);
  const isLanHost = !isLocalHost && /^(?:\d{1,3}\.){3}\d{1,3}:\d+$/.test(host);
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  const p = url.pathname;
  const guestPage = p === '/bless.html' || p === '/bless' || p === '/bless.css' || p === '/bless.js';
  const guestApi = p === '/api/screen/blessing' || (p === '/api/screen' && req.method === 'GET');
  const controlBridge = p === '/api/control/action' && req.method === 'POST' && checkControlKey(req, url);
  const publicMedia = p.startsWith('/assets/') || p.startsWith('/hls/') || p.startsWith('/gifts/');
  // 注意：已导出的 MP4（/api/export/{uuid}/file）是用户作品，不属于可公开的媒体，
  // 必须走会话鉴权，否则在 host=0.0.0.0 的局域网模式下同网段任意主机可免 Token 下载。
  if (!isLocalHost && !(isLanHost && (guestPage || guestApi || publicMedia))) {
    return json(res, 403, { error: '仅允许本机访问；手机请使用扫码祝福页' });
  }
  const extraOrigins = isLanHost ? [`http://${host}`] : [];

  // 浏览器跨站请求守卫：只放行本页面自己的 /api/*
  // 大屏状态 GET：本机大屏/首页（会话 Cookie）与扫码访客（访客 Token）都允许读取
  const guestOrHost = p === '/api/screen' && req.method === 'GET';
  if (p.startsWith('/api/') && !publicMedia) {
    let gate;
    if (controlBridge) {
      gate = { ok: true };
    } else if (guestOrHost) {
      const gt = auth.checkGuest({ headers: req.headers, port, token: GUEST_TOKEN, extraOrigins });
      gate = gt.ok ? gt : auth.check({ headers: req.headers, port, token: SESSION_TOKEN, extraOrigins });
    } else {
      gate = guestApi
        ? auth.checkGuest({ headers: req.headers, port, token: GUEST_TOKEN, extraOrigins })
        : auth.check({ headers: req.headers, port, token: SESSION_TOKEN, extraOrigins });
    }
    if (!gate.ok) {
      return json(res, gate.status, { ok: false, error: gate.error, code: gate.code });
    }
  }

  const servePage = file => {
    res.setHeader('Set-Cookie', auth.cookie(SESSION_TOKEN));
    return serveStatic(res, file, MIME['.html']);
  };

  const serveGuestPage = file => {
    res.setHeader('Set-Cookie', auth.guestCookie(GUEST_TOKEN));
    return serveStatic(res, file, MIME['.html']);
  };

  /* ── 云端辅助（必须在任何路由前初始化）────────────────────────── */
  function cloudError(res, e) {
    const code = e && e.code ? e.code : 500;
    const http = typeof code === 'number' && code >= 400 && code < 600 ? code : (code === 'cloud-not-configured' ? 400 : 502);
    return json(res, http, { ok: false, error: (e && e.message) || '云端服务异常', code });
  }
  const cloudReady = () => cloud.readConfig().mode === 'cloud' && !!cloud.readSession();
  async function cloudOwnedCodes() {
    try {
      const d = await cloud.request('GET', 'yinshu/material/owned');
      return (Array.isArray(d.list) ? d.list : []).map(x => String(x.code || x.id || ''));
    } catch (e) {
      return [];
    }
  }
  /** 从云端同步素材库（登录/注册/刷新后调用一次）：剔除已下架的云端自定义素材并回写拥有权益 */
  async function syncMaterialsFromCloud() {
    if (!cloudReady()) return { synced: false, removed: [] };
    const d = await cloud.request('GET', 'yinshu/material/index');
    const rows = Array.isArray(d.list) ? d.list : [];
    const r = materials.syncCloud(rows);
    for (const x of r.removed || []) dropMaterialJob(String(x.id));
    for (const id of r.hidden || []) dropMaterialJob(String(id));
    return { synced: true, removed: r.removed || [], hidden: r.hidden || [], total: rows.length };
  }
  async function cloudDevicesSummary(currentId) {
    const d = await cloud.request('GET', 'yinshu/device/index');
    const rows = Array.isArray(d.list) ? d.list : [];
    const list = rows.map(x => ({
      id: String(x.device_uuid || x.id || ''),
      name: String(x.name || '现场主机'),
      platform: String(x.platform || ''),
      appVersion: String(x.app_version || ''),
      boundAt: (Number(x.created_at) || 0) * 1000,
      lastSeen: (Number(x.last_seen) || 0) * 1000,
      current: String(x.device_uuid || x.id || '') === String(currentId || '')
    }));
    const acc = cloud.status().account || {};
    return { accountId: acc.id || '', max: 3, count: list.length, devices: list };
  }
  async function cloudCastSummary(deviceId) {
    const d = await cloud.request('GET', 'yinshu/device/cast');
    const rows = Array.isArray(d.list) ? d.list : [];
    const now = Date.now();
    const hit = rows.find(x => x.status === 'active' && (!x.expires_at || x.expires_at * 1000 > now)) || rows[0] || null;
    const active = !!(hit && hit.status === 'active' && (!hit.expires_at || hit.expires_at * 1000 > now));
    const otherDevice = !!(active && hit && deviceId && hit.device_no && deviceId !== hit.device_no);
    return {
      active, otherDevice, plan: hit ? '投屏授权' : null,
      deviceId: hit ? String(hit.device_no || '') : '',
      expiresAt: hit && hit.expires_at ? hit.expires_at * 1000 : 0,
      daysLeft: active && hit && hit.expires_at ? Math.max(0, Math.ceil((hit.expires_at * 1000 - now) / 86400000)) : 0,
      devices: rows, packages: castStore.PACKAGES, source: 'cloud'
    };
  }

  /* ── 云端现场互动辅助（活动房间 / 礼物 / 点歌歌单 / 点歌请求）──────── */
  function cloudAssetUrl(u) {
    const urlStr = String(u || '').trim();
    if (!urlStr) return '';
    if (/^https?:\/\//i.test(urlStr)) return urlStr;
    const cfg = cloud.readConfig();
    const base = String(cfg.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
    return urlStr.startsWith('/') ? base + urlStr : base + '/' + urlStr;
  }

  /** 给素材补齐本地就绪/下载/流畅版状态（播放只读本地文件） */
  function decorateMaterial(m) {
    if (!m || !m.id) return m;
    const id = String(m.id);
    const localReady = !!materials.fileOf(id) && m.downloadable !== false;
    const has4k = Number(m.height) >= 2000 || Number(m.width) >= 3500;
    const proxyReady = !!materials.fileOf(id, { quality: '1080p' });
    const dl = materialJobInfo(materialJobFor(id));
    const px = materialJobInfo(proxyJobFor(id));
    const stamp = materials.fileStamp(id) || (proxyReady ? materials.fileStamp(id, { quality: '1080p' }) : '');
    const encId = encodeURIComponent(id);
    return {
      ...m,
      localReady,
      has4k,
      proxyReady,
      playUrl: localReady ? `/api/materials/${encId}/file?inline=1${stamp ? '&v=' + stamp : ''}` : '',
      downloadUrl: localReady ? `/api/materials/${encId}/file` : (m.source === 'cloud' || m.cloud ? `/api/materials/${encId}/download` : m.downloadUrl),
      downloadStatus: m.owned === false ? 'locked' : (localReady ? 'ready' : (dl ? dl.status : 'idle')),
      downloadProgress: localReady ? 100 : (dl ? dl.progress : 0),
      downloadJob: dl,
      downloadError: dl ? dl.error : '',
      proxyStatus: proxyReady ? 'ready' : (px ? px.status : 'none'),
      proxyProgress: proxyReady ? 100 : (px ? px.progress : 0),
      proxyJob: px,
      proxyError: px ? px.error : ''
    };
  }
  function cloudRowSize(c) {
    let meta = c && c.meta;
    if (typeof meta === 'string') { try { meta = JSON.parse(meta); } catch { meta = {}; } }
    if (!meta || typeof meta !== 'object') meta = {};
    const width = Number(c && (c.width || c.w)) || Number(meta.width || meta.w) || 0;
    const height = Number(c && (c.height || c.h)) || Number(meta.height || meta.h) || 0;
    return { width, height };
  }
  function cloudRowCounts(c) {
    return {
      use_count: Number(c && c.use_count) || 0,
      download_count: Number(c && c.download_count) || 0,
      purchase_count: Number(c && c.purchase_count) || 0
    };
  }
  function makeCloudOnlyMaterial(c) {
    const code = String(c.code || c.id || '');
    const cloudThumb = cloudAssetUrl(c.thumb_url || '');
    const cloudFile = cloudAssetUrl(c.file_url || '');
    const price = cloudRowPrice(c);
    const owned = cloudRowOwned(c);
    const size = cloudRowSize(c);
    return decorateMaterial({
      id: code, title: c.title || code, seconds: Number(c.seconds) || 0,
      kind: c.kind || '', badge: '云端素材', zone: cloudRowZone(c), price,
      style: c.style || '', file: '', thumb: '',
      width: size.width, height: size.height,
      ...cloudRowCounts(c),
      owned, downloadable: owned || price <= 0,
      thumbUrl: cloudThumb || '/assets/live-bg.jpg',
      downloadUrl: `/api/materials/${encodeURIComponent(code)}/download`,
      cloudThumbUrl: cloudThumb, cloudFileUrl: cloudFile,
      source: 'cloud', cloud: true
    });
  }
  function cloudSessionCacheKey() {
    const s = cloud.readSession();
    return s && s.token ? `${Number(s.mid) || 0}:${String(s.token).slice(-16)}` : '';
  }
  function invalidateHostStateCache() {
    hostStateCache = { at: 0, key: '', data: null };
    hostStateInflight = null;
  }
  async function cloudEventHostState(force, staleOk) {
    if (!cloudReady()) {
      const err = new Error('请先登录云端账号');
      err.code = 401;
      throw err;
    }
    const key = cloudSessionCacheKey();
    const now = Date.now();
    if (!force && hostStateCache.data && hostStateCache.key === key) {
      const age = now - hostStateCache.at;
      if (age < 2000) return hostStateCache.data;
      // 大屏轮询走 stale-while-revalidate：先返回缓存，后台刷新，避免云端抖动拖慢本地大屏
      if (staleOk) {
        if (!hostStateInflight || hostStateInflight.key !== key) {
          const p = cloud.request('GET', 'yinshu/event/host/state').then(data => {
            hostStateCache = { at: Date.now(), key, data };
            if (hostStateInflight && hostStateInflight.promise === p) hostStateInflight = null;
            return data;
          }).catch(e => {
            if (hostStateInflight && hostStateInflight.promise === p) hostStateInflight = null;
            throw e;
          });
          p.catch(() => {});
          hostStateInflight = { key, promise: p };
        }
        return hostStateCache.data;
      }
    }
    if (!force && hostStateInflight && hostStateInflight.key === key) {
      return hostStateInflight.promise;
    }
    const p = cloud.request('GET', 'yinshu/event/host/state').then(data => {
      hostStateCache = { at: Date.now(), key, data };
      return data;
    });
    if (force) return p;
    hostStateInflight = { key, promise: p };
    try {
      return await p;
    } finally {
      if (hostStateInflight && hostStateInflight.promise === p) hostStateInflight = null;
    }
  }
  function giftKeyOf(g) {
    return String((g && (g.giftId || g.gift_key || g.giftKey || g.id)) || '');
  }
  function localGiftUrls(key) {
    const svgaPath = path.join(PUBLIC, 'gifts', key + '.svga');
    const pngPath = path.join(PUBLIC, 'gifts', key + '.png');
    return {
      svgaUrl: fs.existsSync(svgaPath) ? ('/gifts/' + key + '.svga') : '',
      thumbUrl: fs.existsSync(pngPath) ? ('/gifts/' + key + '.png') : ''
    };
  }
  function adaptCloudGift(g) {
    const key = giftKeyOf(g);
    const local = localGiftUrls(key);
    const at = Number(g.at) || ((Number(g.created_at) || 0) * 1000) || Date.now();
    return {
      ...g,
      id: String(g.id != null ? g.id : key),
      giftId: key,
      giftName: g.giftName || g.name || key,
      name: g.name || g.giftName || key,
      sender: g.sender || '现场观众',
      count: Number(g.count) || 1,
      message: g.message || '',
      at,
      status: g.status || 'queued',
      svgaUrl: local.svgaUrl || cloudAssetUrl(g.svgaUrl || g.svga_url || ''),
      thumbUrl: local.thumbUrl || cloudAssetUrl(g.thumbUrl || g.thumb_url || ''),
      durationSec: Number(g.durationSec || g.duration_sec) || 5
    };
  }
  function adaptCloudCatalog(catalog, selected) {
    const sel = Array.isArray(selected) ? selected.map(String) : [];
    return (Array.isArray(catalog) ? catalog : []).filter(g => g && typeof g === 'object').map(g => {
      const key = giftKeyOf(g);
      const adapted = adaptCloudGift(g);
      return { ...adapted, id: key, selected: sel.includes(key), order: sel.indexOf(key) };
    }).sort((a, b) => {
      if (a.selected && b.selected) return a.order - b.order;
      if (a.selected !== b.selected) return a.selected ? -1 : 1;
      return 0;
    });
  }
  function adaptCloudRequest(r, localMap) {
    const key = String(r.songKey || r.song_key || r.songId || '');
    const local = localMap && localMap.get(key);
    return {
      ...r,
      id: String(r.id),
      songId: key,
      songKey: key,
      projectId: (local && local.projectId) || key,
      title: r.title || (local && local.title) || key,
      sender: r.sender || '现场观众',
      message: r.message || '',
      status: r.status || 'pending',
      position: Number(r.position) || 0,
      at: Number(r.at) || ((Number(r.created_at) || 0) * 1000) || Date.now(),
      updatedAt: Number(r.updatedAt) || ((Number(r.updated_at) || 0) * 1000) || 0
    };
  }
  function localSongMap() {
    const map = new Map();
    try { for (const s of songbook.list()) map.set(String(s.id), s); } catch {}
    return map;
  }
  function mergedSongbookFromCloud(cloudSongs) {
    const locals = songbook.list();
    const localMap = new Map(locals.map(s => [String(s.id), s]));
    const enabled = (Array.isArray(cloudSongs) ? cloudSongs : []).map(s => {
      const key = String(s.song_key || s.songKey || s.id || '');
      const l = localMap.get(key);
      if (!l) return null;
      return {
        _local: true,
        ...l,
        id: key,
        projectId: l.projectId || key,
        title: s.title || l.title || key,
        durationMs: Number(l.durationMs) || 0,
        lineCount: Number(s.lineCount != null ? s.lineCount : (s.line_count != null ? s.line_count : l.lineCount)) || 0,
        enabled: true
      };
    }).filter(x => x && x.id && x._local);
    const enabledSet = new Set(enabled.map(x => String(x.id)));
    const rest = locals.filter(x => !enabledSet.has(String(x.id))).map(x => ({ ...x, enabled: !!x.enabled }));
    return enabled.concat(rest);
  }
  async function cloudSongbookSynced() {
    const st = await cloudEventHostState();
    let cloudSongs = Array.isArray(st.songbook) ? st.songbook.slice() : [];
    const locals = songbook.list();
    const cloudKeys = new Set(cloudSongs.map(s => String(s.song_key || s.songKey || s.id || '')));
    const version = Number((st.event && (st.event.songbookVersion != null ? st.event.songbookVersion : st.event.songbook_version)) || 0);
    let append = [];
    if (!cloudSongs.length && version === 0) {
      append = locals.filter(x => x.enabled !== false);
    } else {
      append = locals.filter(x => x.enabled && !cloudKeys.has(String(x.id)));
    }
    if (append.length) {
      const songs = cloudSongs.map(s => ({
        song_key: String(s.song_key || s.songKey || s.id || ''),
        title: s.title || '',
        line_count: Number(s.lineCount != null ? s.lineCount : s.line_count) || 0
      })).concat(append.map(x => ({
        song_key: String(x.id),
        title: x.title || String(x.id),
        line_count: Number(x.lineCount) || 0
      })));
      const upd = await cloud.request('POST', 'yinshu/event/host/songbook', { body: { songs } });
      st.songbook = Array.isArray(upd.songs) ? upd.songs : [];
      cloudSongs = st.songbook;
    }
    return { state: st, items: mergedSongbookFromCloud(cloudSongs), cloudSongs };
  }
  function adaptCloudRequests(list) {
    const localMap = localSongMap();
    return (Array.isArray(list) ? list : []).filter(r => r && typeof r === 'object').map(r => adaptCloudRequest(r, localMap));
  }
  function cloudHostPayload(st) {
    const catalog = adaptCloudCatalog(st.catalog, st.selected);
    const selected = (Array.isArray(st.selected) ? st.selected : []).map(String);
    const queue = (Array.isArray(st.queue) ? st.queue : []).filter(Boolean).map(adaptCloudGift);
    const requests = adaptCloudRequests(st.requests);
    const songs = mergedSongbookFromCloud(st.songbook);
    const settings = st.settings || {};
    const screen = st.screen || {};
    const adaptedScreen = {
      now: screen.now ? adaptCloudRequests([screen.now])[0] : null,
      queue: adaptCloudRequests(screen.queue || []),
      pendingCount: Number(screen.pendingCount) || 0,
      updatedAt: Number(screen.updatedAt) || 0
    };
    return { event: st.event || {}, catalog, selected, queue, requests, songs, settings, screen: adaptedScreen };
  }
  cloudInteractBridge = { ready: cloudReady, hostState: cloudEventHostState, hostPayload: cloudHostPayload };
  async function proxyCloudAsset(req, res, targetUrl, inline, filename) {
    try {
      const headers = {};
      if (req.headers.range) headers.Range = String(req.headers.range);
      const upstream = await fetch(targetUrl, { headers });
      if (!upstream.ok && upstream.status !== 206) {
        return json(res, 502, { ok: false, error: '云端素材读取失败（HTTP ' + upstream.status + '）' });
      }
      const out = {};
      for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag']) {
        const v = upstream.headers.get(h);
        if (v) out[h.replace(/(^|-)\w/g, m => m.toUpperCase())] = v;
      }
      out['Cache-Control'] = 'no-store';
      if (!inline && filename) out['Content-Disposition'] = "attachment; filename*=UTF-8''" + filename;
      res.writeHead(upstream.status, out);
      if (!upstream.body) return res.end();
      const reader = upstream.body.getReader();
      const onClose = () => { try { reader.cancel(); } catch {} };
      res.once('close', onClose);
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const ok = res.write(Buffer.from(value));
          if (!ok) {
            // res.write 返回 false 只表示需要等待 drain，不能直接中断，否则大文件（如视频素材）会被截断
            await new Promise(resolve => {
              const finish = () => { res.off('drain', finish); res.off('close', finish); resolve(); };
              res.once('drain', finish);
              res.once('close', finish);
            });
          }
          if (res.destroyed || res.writableEnded) {
            try { await reader.cancel(); } catch {}
            break;
          }
        }
      } finally {
        res.off('close', onClose);
      }
      if (!res.writableEnded) res.end();
      return;
    } catch (e) {
      if (res.headersSent) { try { res.destroy(); } catch {} return; }
      return json(res, 502, { ok: false, error: '云端素材读取失败：' + (e.message || '网络异常') });
    }
  }

  if (req.method === 'GET' && (p === '/login.html' || p === '/login')) {
    return servePage(path.join(PUBLIC, 'login.html'));
  }
  // 强制登录：除登录页与访客扫码页外，软件页面在未登录时统一跳转登录页
  {
    const isPublicPage = p === '/login.html' || p === '/login' || p === '/bless.html' || p === '/bless';
    const isAppPage = p === '/' || p === '/console' || p === '/studio' || p === '/studio/' ||
      /\.html$/i.test(p) ||
      ['/live', '/library', '/stage', '/cast', '/cast-shop', '/recognize', '/dj-image', '/orders', '/invite', '/logs', '/recharge', '/support', '/system', '/feedback', '/album', '/help', '/screen-bless', '/fonts-preview'].includes(p);
    if (req.method === 'GET' && !isPublicPage && isAppPage && !cloud.readSession()) {
      const rawNext = req.url && req.url.startsWith('/') ? req.url : '/live.html';
      res.writeHead(302, { Location: '/login.html?next=' + encodeURIComponent(rawNext), 'Cache-Control': 'no-store' });
      return res.end();
    }
  }
  if (req.method === 'GET' && (p === '/' || p === '/index.html' || p === '/console.html' || p === '/console')) {
    // 制作台入口已下线：根路径直接进现场首页（保留原查询参数）
    res.writeHead(302, { Location: '/live.html' + (url.search || '') });
    return res.end();
  }
  // 制作台页面本身不再对外开放；调试可临时访问 /studio-internal.html
  if (req.method === 'GET' && p === '/studio-internal.html') {
    return servePage(path.join(PUBLIC, 'index.html'));
  }
  if (req.method === 'GET' && (p === '/live.html' || p === '/live')) {
    return servePage(path.join(PUBLIC, 'live.html'));
  }
  if (req.method === 'GET' && (p === '/studio.html' || p === '/studio' || p === '/studio/')) {
    // 兼容旧制作台地址：源软件制作台为 index.html，这里统一跳回根路径并保留工程/面板参数
    res.writeHead(302, { Location: '/' + (url.search || '') });
    return res.end();
  }
  if (req.method === 'GET' && p === '/studio-ui.js') {
    return serveStatic(res, path.join(PUBLIC, 'studio-ui.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/timeline-core.js') {
    return serveStatic(res, path.join(PUBLIC, 'timeline-core.js'), MIME['.js']);
  }
  if (req.method === 'GET' && ['/welcome-render.js','/photo-layer.js','/blessing.js','/overlay-compositor.js','/blessing-templates-data.js'].includes(p)) {
    return serveStatic(res, path.join(PUBLIC, p.slice(1)), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/home.css') {
    return serveStatic(res, path.join(PUBLIC, 'home.css'), MIME['.css']);
  }
  if (req.method === 'GET' && p === '/home.js') {
    return serveStatic(res, path.join(PUBLIC, 'home.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/fx-derived-presets.js') {
    return serveStatic(res, path.join(PUBLIC, 'fx-derived-presets.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/track-sync.js') {
    return serveStatic(res, path.join(PUBLIC, 'track-sync.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/track-sync.css') {
    return serveStatic(res, path.join(PUBLIC, 'track-sync.css'), MIME['.css']);
  }
  if (req.method === 'GET' && p === '/guide-tour.js') {
    return serveStatic(res, path.join(PUBLIC, 'guide-tour.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/guide-tour.css') {
    return serveStatic(res, path.join(PUBLIC, 'guide-tour.css'), MIME['.css']);
  }
  if (req.method === 'GET' && p === '/brand.js') {
    return serveStatic(res, path.join(PUBLIC, 'brand.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p.startsWith('/brand/')) {
    // 品牌图片资源：只允许 /brand/ 下的单层文件名，避免路径穿越
    const name = path.basename(p);
    if (!/\.(png|jpe?g|svg|webp|ico)$/i.test(name)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('not found');
    }
    const type = /\.png$/i.test(name) ? 'image/png'
      : /\.jpe?g$/i.test(name) ? 'image/jpeg'
      : /\.svg$/i.test(name) ? 'image/svg+xml'
      : /\.webp$/i.test(name) ? 'image/webp'
      : 'image/x-icon';
    return serveStatic(res, path.join(PUBLIC, 'brand', name), type);
  }
  if (req.method === 'GET' && p === '/cloud-auth.js') {
    return serveStatic(res, path.join(PUBLIC, 'cloud-auth.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/theme.css') {
    return serveStatic(res, path.join(PUBLIC, 'theme.css'), MIME['.css']);
  }
  if (req.method === 'GET' && p === '/ui-refresh.css') {
    return serveStatic(res, path.join(PUBLIC, 'ui-refresh.css'), MIME['.css']);
  }
  if (req.method === 'GET' && p === '/ui.js') {
    return serveStatic(res, path.join(PUBLIC, 'ui.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/file-picker.js') {
    return serveStatic(res, path.join(PUBLIC, 'file-picker.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/live-engine.js') {
    return serveStatic(res, path.join(PUBLIC, 'live-engine.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/zh-trad-convert.js') {
    return serveStatic(res, path.join(PUBLIC, 'zh-trad-convert.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/track-title-cleaner300.js') {
    return serveStatic(res, path.join(PUBLIC, 'track-title-cleaner300.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/stream-mode-engine.js') {
    return serveStatic(res, path.join(PUBLIC, 'stream-mode-engine.js'), MIME['.js']);
  }
  if (req.method === 'GET' && (p === '/library.html' || p === '/library')) {
    return servePage(path.join(PUBLIC, 'library.html'));
  }
  if (req.method === 'GET' && p === '/library.css') {
    return serveStatic(res, path.join(PUBLIC, 'library.css'), MIME['.css']);
  }
  if (req.method === 'GET' && p === '/library.js') {
    return serveStatic(res, path.join(PUBLIC, 'library.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/medley-studio304.js') {
    return serveStatic(res, path.join(PUBLIC, 'medley-studio304.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/medley-studio304.css') {
    return serveStatic(res, path.join(PUBLIC, 'medley-studio304.css'), MIME['.css']);
  }
  if (req.method === 'GET' && p === '/medley-studio304-ys.css') {
    return serveStatic(res, path.join(PUBLIC, 'medley-studio304-ys.css'), MIME['.css']);
  }
  if (req.method === 'GET' && (p === '/bless.html' || p === '/bless')) {
    if (isLanHost && url.searchParams.get('k') !== GUEST_TOKEN) {
      return json(res, 403, { ok: false, error: '祝福链接已失效，请重新扫码' });
    }
    return serveGuestPage(path.join(PUBLIC, 'bless.html'));
  }
  if (req.method === 'GET' && p === '/bless.css') {
    return serveStatic(res, path.join(PUBLIC, 'bless.css'), MIME['.css']);
  }
  if (req.method === 'GET' && p === '/bless.js') {
    return serveStatic(res, path.join(PUBLIC, 'bless.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/gift-overlay.js') {
    return serveStatic(res, path.join(PUBLIC, 'gift-overlay.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/updater-ui.js') {
    return serveStatic(res, path.join(PUBLIC, 'updater-ui.js'), MIME['.js']);
  }
  // 现场/曲库新增工具脚本与样式（明确白名单，避免任意静态文件暴露）
  if (req.method === 'GET' && ['/live-health-center.js', '/lyrics-review.js', '/control-center.js', '/library-tools.js'].includes(p)) {
    return serveStatic(res, path.join(PUBLIC, p.slice(1)), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/live-tools.css') {
    return serveStatic(res, path.join(PUBLIC, 'live-tools.css'), MIME['.css']);
  }
  if (req.method === 'GET' && p === '/perf-tier.css') {
    return serveStatic(res, path.join(PUBLIC, 'perf-tier.css'), MIME['.css']);
  }
  if (req.method === 'GET' && p === '/interact-gifts.js') {
    return serveStatic(res, path.join(PUBLIC, 'interact-gifts.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/vendor/svga.min.js') {
    return serveStatic(res, path.join(PUBLIC, 'vendor', 'svga.min.js'), MIME['.js']);
  }
  if (req.method === 'GET' && /^\/gifts\/[a-z0-9-]+\.(?:svga|png)$/.test(p)) {
    const name = p.slice('/gifts/'.length);
    const file = path.join(PUBLIC, 'gifts', name);
    if (!fs.existsSync(file)) return json(res, 404, { ok: false, error: '礼物素材不存在' });
    return serveStatic(res, file, path.extname(name) === '.png' ? 'image/png' : 'application/octet-stream');
  }
  const subPages = {
    '/recognize': 'recognize.html', '/recognize.html': 'recognize.html',
    '/dj-image': 'dj-image.html', '/dj-image.html': 'dj-image.html',
    '/orders': 'orders.html', '/orders.html': 'orders.html',
    '/invite': 'invite.html', '/invite.html': 'invite.html',
    '/logs': 'logs.html', '/logs.html': 'logs.html',
    '/recharge': 'recharge.html', '/recharge.html': 'recharge.html',
    '/support': 'support.html', '/support.html': 'support.html',
    '/system': 'system.html', '/system.html': 'system.html',
    '/feedback': 'feedback.html', '/feedback.html': 'feedback.html'
  };
  if (req.method === 'GET' && subPages[p]) {
    return servePage(path.join(PUBLIC, subPages[p]));
  }
  if (req.method === 'GET' && (p === '/subpage.css' || p === '/subpage.js' || p === '/recognize.js' || p === '/studio-style.js')) {
    return serveStatic(res, path.join(PUBLIC, p.slice(1)), p.endsWith('.css') ? MIME['.css'] : MIME['.js']);
  }
  if (req.method === 'GET' && (p === '/help.html' || p === '/help')) {
    return servePage(path.join(PUBLIC, 'help.html'));
  }
  if (req.method === 'GET' && (p === '/album.html' || p === '/album')) {
    return servePage(path.join(PUBLIC, 'album.html'));
  }
  if (req.method === 'GET' && (p === '/cast.html' || p === '/cast')) {
    return servePage(path.join(PUBLIC, 'cast.html'));
  }
  if (req.method === 'GET' && p === '/cast.css') {
    return serveStatic(res, path.join(PUBLIC, 'cast.css'), MIME['.css']);
  }
  if (req.method === 'GET' && p === '/cast.js') {
    return serveStatic(res, path.join(PUBLIC, 'cast.js'), MIME['.js']);
  }
  if (req.method === 'GET' && (p === '/cast-shop.html' || p === '/cast-shop')) {
    return servePage(path.join(PUBLIC, 'cast-shop.html'));
  }
  if (req.method === 'GET' && p === '/cast-shop.css') {
    return serveStatic(res, path.join(PUBLIC, 'cast-shop.css'), MIME['.css']);
  }
  if (req.method === 'GET' && p === '/cast-shop.js') {
    return serveStatic(res, path.join(PUBLIC, 'cast-shop.js'), MIME['.js']);
  }
  if (req.method === 'GET' && (p === '/screen-bless.html' || p === '/screen-bless')) {
    return servePage(path.join(PUBLIC, 'screen-bless.html'));
  }
  if (req.method === 'GET' && p === '/screen-bless.js') {
    return serveStatic(res, path.join(PUBLIC, 'screen-bless.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p.startsWith('/hls/')) {
    const name = p.slice('/hls/'.length);
    const file = hls.fileOf(name);
    if (!file) return json(res, 404, { ok: false, error: 'HLS 文件不存在' });
    const ext = path.extname(name).toLowerCase();
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store');
    return serveMedia(req, res, file, MIME[ext] || 'application/octet-stream');
  }
  if (req.method === 'GET' && p.startsWith('/assets/')) {
    let name = '';
    try { name = decodeURIComponent(p.slice('/assets/'.length)); } catch {}
    if (!name || name.includes('..') || !/^[A-Za-z0-9._\/-]+$/.test(name)) {
      return json(res, 400, { error: '文件名无效' });
    }
    const root = path.join(PUBLIC, 'assets');
    const file = path.resolve(root, name);
    if (!file.startsWith(root + path.sep)) return json(res, 400, { error: '文件名无效' });
    const ext = path.extname(file).toLowerCase();
    return serveMedia(req, res, file, MIME[ext] || 'application/octet-stream');
  }
  if (req.method === 'GET' && p === '/app.js') {
    return serveStatic(res, path.join(PUBLIC, 'app.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/style.css') {
    return serveStatic(res, path.join(PUBLIC, 'style.css'), MIME['.css']);
  }
  // 现场大屏（独立输出窗口）
  if (req.method === 'GET' && (p === '/stage' || p === '/stage.html')) {
    return servePage(path.join(PUBLIC, 'stage.html'));
  }
  if (req.method === 'GET' && p === '/stage.js') {
    return serveStatic(res, path.join(PUBLIC, 'stage.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/stage-style.js') {
    return serveStatic(res, path.join(PUBLIC, 'stage-style.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/render-core.js') {
    return serveStatic(res, path.join(PUBLIC, 'render-core.js'), MIME['.js']);
  }
  if (req.method === 'GET' && p === '/stage-clock.js') {
    return serveStatic(res, path.join(PUBLIC, 'stage-clock.js'), MIME['.js']);
  }
  // 大屏与首页共用的播放头/曲目匹配/控制优先级/防卡顿脚本
  if (req.method === 'GET' && (
    p === '/stage-track-match.js' ||
    p === '/stage-control-priority.js' ||
    p === '/live-playhead.js' ||
    p === '/perf-guard.js' ||
    p === '/log-export.js'
  )) {
    return serveStatic(res, path.join(PUBLIC, p.slice(1)), MIME['.js']);
  }
  // 简繁词表等数据文件
  if (req.method === 'GET' && /^\/data\/[a-z0-9_-]+\.json$/.test(p)) {
    return serveStatic(res, path.join(PUBLIC, p), MIME['.json']);
  }
  if (req.method === 'GET' && p === '/stage.css') {
    return serveStatic(res, path.join(PUBLIC, 'stage.css'), MIME['.css']);
  }
  // 字体资源（本地打包，离线可用）
  if (req.method === 'GET' && p.startsWith('/fonts/')) {
    const name = p.slice('/fonts/'.length);
    if (!/^[A-Za-z0-9._-]+$/.test(name)) return json(res, 400, { error: '文件名无效' });
    const type = name.endsWith('.css') ? 'text/css; charset=utf-8'
      : name.endsWith('.json') ? 'application/json; charset=utf-8'
      : name.endsWith('.woff2') ? 'font/woff2'
      : name.endsWith('.txt') ? 'text/plain; charset=utf-8'
      : 'application/octet-stream';
    return serveStatic(res, path.join(PUBLIC, 'fonts', name), type);
  }
  // 字体预览页
  if (req.method === 'GET' && (p === '/fonts-preview' || p === '/fonts-preview.html')) {
    return serveStatic(res, path.join(PUBLIC, 'fonts-preview.html'), MIME['.html']);
  }

  /* ── SSE 事件流：替代前端高频轮询（大屏/首页订阅；断线由前端回退轮询） ── */
  if (req.method === 'GET' && p === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    try { req.socket.setTimeout(0); } catch {}
    try { req.socket.setNoDelay(true); } catch {}
    sseClients.add(res);
    res.write('retry: 3000\n\n');
    // 连接即刻推一次全量，前端无需再单独拉取
    try {
      sseWrite(res, 'screen', screen.read());
      sseWrite(res, 'live', buildLivePayload());
      for (const [id, job] of materialDownloadJobs) {
        try { sseWrite(res, 'materials-job', { kind: 'download', id: String(id), job: materialJobInfo(job), at: Date.now() }); } catch {}
      }
      for (const [id, job] of materialProxyJobs) {
        try { sseWrite(res, 'materials-job', { kind: 'proxy', id: String(id), job: materialJobInfo(job), at: Date.now() }); } catch {}
      }
    } catch {}
    startSseLoops();
    // 新连接补发一次云端互动快照（礼物/点歌队列），避免重连/刚打开大屏时漏掉上一次轮询之后的手机送礼与点歌
    pollInteractBroadcast(true).catch(() => {});
    const cleanup = () => { sseClients.delete(res); stopSseLoopsIfIdle(); };
    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
    return; // 长连接：不结束响应
  }

  // 目标串烧工坊前端启动时会请求 /api/health 获取可选 token；本服务同源鉴权、不启用串烧 token 校验
  if (req.method === 'GET' && p === '/api/health') {
    let mem = null;
    try { const m = process.memoryUsage(); mem = { rssMb: Math.round(m.rss / 1048576), heapUsedMb: Math.round(m.heapUsed / 1048576), heapTotalMb: Math.round(m.heapTotal / 1048576) }; } catch {}
    return json(res, 200, { ok: true, name: '音术 Super DJ Mix', version: APP_VERSION || '0.0.0', token: '', uptimeSec: Math.round(process.uptime()), memory: mem });
  }

  if (req.method === 'GET' && p === '/api/status') {
    const cfg = config.readConfig();
    const ff = audio.locate(cfg.app);
    const encInfo = encoders.cached(ff.ffmpeg);
    if (!encInfo) encoders.warmup(ff.ffmpeg);
    let statusAccount = account.summary();
    if (cloud.readConfig().mode === 'cloud') {
      if (cloud.readSession()) {
        try {
          const r = await cloud.fetchAccount({ maxAgeMs: 30000 });
          statusAccount = r.account;
        } catch (e) {
          const cached = cloud.status().account;
          statusAccount = cached || { ...cloudLoggedOutAccount(), cloudOffline: true, nickname: '云端离线（未登录）' };
        }
      } else {
        statusAccount = cloudLoggedOutAccount();
      }
    }
    return json(res, 200, {
      account: statusAccount,
      mock: true,
      ffmpeg: ff,
      encoders: encInfo || { detecting: true, available: [], recommended: null, hardware: false }
    });
  }

  /**
   * 读取最近的主进程日志（默认最后 2MB，按行裁剪避免截断半行），
   * 供诊断包附带，便于用户「打完包就能看到最近的日志」。
   * 已按规则脱敏：屏蔽 api key / token / 密码 / 绝对用户路径。
   */
  function readRecentLogs(maxBytes = 2 * 1024 * 1024) {
    const logsDir = path.join(config.DATA_DIR, 'logs');
    const mainLog = path.join(logsDir, 'main.log');
    const out = [];
    let info = { found: false, path: mainLog, bytes: 0, truncated: false };
    try {
      const st = fs.statSync(mainLog);
      const size = st.size;
      const start = Math.max(0, size - maxBytes);
      info.found = true;
      info.bytes = size;
      info.truncated = start > 0;
      const fd = fs.openSync(mainLog, 'r');
      try {
        const len = size - start;
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, start);
        let text = buf.toString('utf8');
        if (start > 0) text = text.slice(text.indexOf('\n') + 1); // 丢掉可能被截断的半行
        text = redactLogText(text);
        out.push({ name: 'logs/main.log', data: text });
        // 最近一份切分日志（如 main.log.1）一并带上，方便对照上一轮启动
        const rotated = path.join(logsDir, 'main.log.1');
        try {
          const rst = fs.statSync(rotated);
          if (rst.size > 0) {
            const rlen = Math.min(rst.size, 1024 * 1024);
            const rfd = fs.openSync(rotated, 'r');
            const rbuf = Buffer.alloc(rlen);
            try { fs.readSync(rfd, rbuf, 0, rlen, Math.max(0, rst.size - rlen)); } finally { fs.closeSync(rfd); }
            let rtext = rbuf.toString('utf8');
            if (rst.size > rlen) rtext = rtext.slice(rtext.indexOf('\n') + 1);
            out.push({ name: 'logs/main.log.1', data: redactLogText(rtext) });
          }
        } catch {}
      } finally {
        try { fs.closeSync(fd); } catch {}
      }
    } catch (e) {
      info.error = e && e.code === 'ENOENT' ? '日志文件不存在（打包应用可能未写入日志）' : (e && e.message) || String(e);
    }
    out.push({ name: 'logs/README.txt', data: '最近主进程日志（main.log 末尾最多 2MB）\n路径：' + mainLog + '\n原文件大小：' + info.bytes + ' 字节' + (info.truncated ? '（已截取末尾部分）' : '') + '\n' + (info.error ? '读取问题：' + info.error + '\n' : '') });
    return { info, files: out };
  }

  /** 日志脱敏：去掉密钥、token、密码与绝对用户路径 */
  function redactLogText(text) {
    return String(text || '')
      .replace(/\b(sk-[A-Za-z0-9]{8,})\b/g, 'sk-***')
      .replace(/((?:api[_-]?key|token|password|secret|authorization)["'\s:=]+)([^\s"',;]{6,})/gi, '$1***')
      .replace(/\bBearer\s+[A-Za-z0-9._\-]{8,}/g, 'Bearer ***')
      .replace(/\/Users\/[A-Za-z0-9._\-]+/g, '/Users/[user]')
      .replace(/[A-Za-z]:\\\\Users\\\\[^\\\\\s]+/g, 'C:\\\\Users\\\\[user]');
  }

  async function buildDiagnostics() {
    const cfg = config.readConfig();
    const ff = audio.locate(cfg.app);
    const checks = [];
    const add = (id, label, ok, detail) => checks.push({ id, label, ok: !!ok, detail: String(detail || '') });
    add('node', 'Node.js 运行时', Number(process.versions.node.split('.')[0]) >= 18, process.versions.node);
    add('ffmpeg', 'ffmpeg', !!ff.ffmpeg, ff.ffmpeg || '未找到');
    add('ffprobe', 'ffprobe', !!ff.ffprobe, ff.ffprobe || '未找到');
    let writable = false;
    try {
      const probe = path.join(TMP, 'selfcheck-' + crypto.randomUUID() + '.txt');
      fs.writeFileSync(probe, 'ok');
      fs.unlinkSync(probe);
      writable = true;
    } catch (e) { writable = false; }
    add('data', '数据目录可写', writable, config.DATA_DIR);
    let free = null;
    try {
      const st = fs.statfsSync(config.DATA_DIR);
      free = Number(st.bavail) * Number(st.bsize);
      add('disk', '磁盘可用空间', free > 500 * 1024 * 1024, `${(free / 1024 / 1024 / 1024).toFixed(1)} GB`);
    } catch {
      add('disk', '磁盘可用空间', true, '当前平台不支持 statfs，跳过');
    }
    const projectList = projects.list();
    add('projects', '工程索引', true, `${projectList.length} 个工程`);
    // 读盘软件联动：探针脚本可用性 + 当前 rekordbox / Serato 状态（写入自检与诊断包）
    let probe = { supported: false, exists: false, path: '', powershell: '', workerRunning: false, workerDisabled: false, lastError: '' };
    try { probe = rekordboxProbeInfo(); } catch {}
    let rbLink = {};
    try { rbLink = rekordbox.snapshot(); } catch {}
    let serLink = {};
    try { serLink = serato.snapshot() || {}; } catch {}
    let linkOk = true, linkDetail = '';
    if (process.platform === 'win32') {
      linkOk = !!probe.exists;
      if (!probe.exists) linkDetail = '读取组件缺失，无法读取 rekordbox 曲目';
      else if (probe.workerDisabled) linkDetail = `组件加载异常${probe.lastError ? '：' + probe.lastError : ''}（已回退兼容读取）`;
      else linkDetail = '读取组件就绪';
    } else if (process.platform === 'darwin') {
      linkOk = !!probe.exists;
      if (!probe.exists) linkDetail = '读取组件缺失，无法通过 UI Automation 读取 rekordbox 曲目';
      else linkDetail = 'UI Automation 读取组件就绪（macOS）';
      // 签名诊断：ad-hoc 或不同证书会导致 TCC 辅助功能授权失效
      const sg = probe.signing || {};
      if (sg.checked) {
        linkDetail += sg.adHoc
          ? '；签名=ad-hoc（不稳定，会丢辅助功能授权）'
          : `；签名=${sg.authority || '未知'}`;
      }
    } else {
      linkDetail = '窗口标题读取（' + process.platform + '）';
    }
    let rbReadFailed = false;
    if (linkOk && rbLink && rbLink.permissionHint) {
      linkDetail += '；' + (rbLink.permissionTip || '检测到 rekordbox 在运行但读不到曲目，请检查系统权限设置');
      rbReadFailed = true;
    } else if (linkOk && rbLink && rbLink.running && rbLink.probeStatus === 'read_error') {
      const why = rbLink.probeReason || rbLink.windowEmptyTip || rbLink.probeError || '请查看读盘软件状态';
      linkDetail += '；rekordbox 读取失败：' + why;
      rbReadFailed = true;
    } else if (linkOk && rbLink && rbLink.running) {
      linkDetail += rbLink.connected ? '；rekordbox 已连接' : '；rekordbox 运行中（未连接）';
    } else if (linkOk && serLink && (serLink.running || serLink.connected)) {
      linkDetail += '；Serato 运行中';
    } else if (linkOk) {
      linkDetail += '；等待读盘软件启动';
    }
    if (rbReadFailed) linkOk = false;
    add('readlink', '读盘软件联动', linkOk, linkDetail);
    let sepEngine = {};
    try { sepEngine = separator.engine(); } catch {}
    add('separation', '本地 AI 分轨', !!sepEngine.available, sepEngine.available ? '运行环境与模型就绪' : (sepEngine.error || '本地 AI 分轨不可用'));
    let accountSummary = account.summary();
    if (cloud.readConfig().mode === 'cloud') {
      accountSummary = await cloudAccountSummary(30000);
    }
    add('account', '本机账户', accountSummary.loggedIn !== false, `${accountSummary.nickname || '--'} / ${Number(accountSummary.credits) || 0} 积分`);
    return {
      ok: checks.every(c => c.ok),
      generatedAt: new Date().toISOString(),
      checks,
      runtime: {
        app: '音术 Super DJ Mix', version: require('../package.json').version,
        node: process.versions.node, platform: process.platform, arch: process.arch,
        uptimeSec: Math.round(process.uptime()), pid: process.pid,
        memoryMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
        freeDiskBytes: free
      },
      config: { mode: 'server-managed' },
      liveLink: {
        probe: {
          supported: !!probe.supported, exists: !!probe.exists, workerRunning: !!probe.workerRunning,
          workerDisabled: !!probe.workerDisabled, lastError: probe.lastError || '',
          signing: probe.signing || null
        },
        rekordbox: rbLink && typeof rbLink === 'object' ? rbLink : {},
        serato: {
          running: !!serLink.running, connected: !!serLink.connected,
          pid: serLink.pid || null, title: serLink.title || '', artist: serLink.artist || ''
        }
      },
      counts: {
        projects: projectList.length,
        library: (() => { try { return library.list().length; } catch { return 0; } })(),
        exports: exporter.listJobs().length
      }
    };
  }

  /** 打包脱敏诊断包（ZIP 缓冲区）：导出下载与上传云端共用同一份内容 */
  async function buildDiagnosticsBundle() {
    const d = await buildDiagnostics();
    let libraryList = [];
    try { libraryList = library.list(); } catch {}
    const logTail = readRecentLogs(2 * 1024 * 1024);
    let pkg = {};
    try { pkg = require('../package.json'); } catch {}
    let cfg = {};
    try { cfg = cloud.readConfig(); } catch {}
    let loggedIn = false;
    try { loggedIn = !!cloud.readSession(); } catch {}
    const os = require('node:os');
    let osVersion = '';
    try { osVersion = os.version(); } catch {}
    let cpuCount = 0;
    try { cpuCount = os.cpus().length; } catch {}
    const environment = {
      app: '音术 Super DJ Mix',
      version: pkg.version || '',
      platform: process.platform,
      arch: process.arch,
      osType: os.type(),
      osRelease: os.release(),
      osVersion,
      node: process.versions.node,
      electron: process.versions.electron || '',
      chrome: process.versions.chrome || '',
      timezone: (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } })(),
      locale: (() => { try { return Intl.DateTimeFormat().resolvedOptions().locale || ''; } catch { return ''; } })(),
      cpuCount,
      totalMemMB: Math.round(os.totalmem() / 1048576),
      freeMemMB: Math.round(os.freemem() / 1048576),
      rssMB: Math.round(process.memoryUsage().rss / 1048576),
      uptimeSec: Math.round(process.uptime()),
      cloud: { mode: cfg.mode || 'local', baseConfigured: !!cfg.baseUrl, loggedIn },
      dataDirName: path.basename(config.DATA_DIR || ''),
      log: {
        found: !!(logTail.info && logTail.info.found),
        bytes: Number(logTail.info && logTail.info.bytes) || 0,
        truncated: !!(logTail.info && logTail.info.truncated)
      },
      generatedAt: d.generatedAt
    };
    let exportLogItems = [];
    try {
      if (loggedIn) {
        const r = await cloud.request('GET', 'yinshu/log/index', { timeoutMs: 6000 });
        exportLogItems = Array.isArray(r.list) ? r.list.slice(0, 100) : [];
      }
    } catch {}
    const readme = [
      '音术 Super DJ Mix 脱敏诊断包',
      '生成时间：' + d.generatedAt + ' · 版本：v' + environment.version + ' · 平台：' + environment.platform + '/' + environment.arch,
      '不含 API Key、音频文件或歌词正文；日志已按规则裁剪/脱敏。',
      '',
      '包含文件：',
      '- README.txt：本说明',
      '- environment.json：应用版本、操作系统、Node/Electron、内存、云端登录状态摘要',
      '- diagnostics.json：自检结果、运行摘要、读盘软件联动状态',
      '- projects.json：工程索引（名称、时间、状态）',
      '- library-summary.json：曲库摘要（名称、识别状态、时长）',
      '- config.redacted.json：脱敏配置摘要（不含密钥与隐私信息）',
      '- export-logs.json：最近导出/上传日志记录（如已登录云端）',
      '- logs/main.log：最近主进程日志（最多 2MB，已脱敏）',
      '- logs/README.txt：日志文件信息',
      '',
      '排查建议：先看 environment.json 确认版本与系统，再看 diagnostics.json 中 ok=false 的自检项与 logs/main.log 末尾报错。'
    ].join('\n');
    const files = [
      { name: 'README.txt', data: readme },
      { name: 'environment.json', data: JSON.stringify(environment, null, 2) },
      { name: 'diagnostics.json', data: JSON.stringify(d, null, 2) },
      { name: 'projects.json', data: JSON.stringify(projects.list(), null, 2) },
      { name: 'library-summary.json', data: JSON.stringify(libraryList.map(x => ({ id: x.id, name: x.name, status: x.status, durationMs: x.durationMs })), null, 2) },
      { name: 'config.redacted.json', data: JSON.stringify({ model: d.config.model, language: d.config.language, provider: d.config.provider, region: d.config.region, key: { configured: !!(d.config.key && d.config.key.configured), source: d.config.key && d.config.key.source } }, null, 2) },
      { name: 'export-logs.json', data: JSON.stringify(exportLogItems, null, 2) },
      ...logTail.files
    ];
    const buf = zipStore(files);
    return { buf, files, diagnostics: d, environment, logTail };
  }

  if (req.method === 'POST' && p === '/api/maintenance/clean') {
    let removed = 0, bytes = 0, kept = 0;
    const cutoff = Date.now() - 2 * 60 * 60 * 1000;
    try {
      for (const name of fs.readdirSync(TMP)) {
        const full = path.join(TMP, name);
        let st;
        try { st = fs.statSync(full); } catch { continue; }
        if (st.mtimeMs > cutoff) { kept++; continue; }
        if (st.isDirectory()) {
          const before = dirBytes(full);
          fs.rmSync(full, { recursive: true, force: true });
          removed++; bytes += before;
        } else {
          fs.unlinkSync(full); removed++; bytes += st.size;
        }
      }
      return json(res, 200, { ok: true, removed, kept, bytes });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  if (req.method === 'GET' && p === '/api/dj-profile') {
    const file = path.join(config.DATA_DIR, 'dj-profile.json');
    let profile = {};
    try { profile = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch {}
    return json(res, 200, { ok: true, profile });
  }
  if (req.method === 'POST' && p === '/api/dj-profile') {
    try {
      const body = JSON.parse((await readBody(req, 3 * 1024 * 1024)).toString('utf8') || '{}');
      const cleanStr = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
      const profile = {
        name: cleanStr(body.name, 40) || 'DJ 阿夜',
        tag: cleanStr(body.tag, 60),
        bio: cleanStr(body.bio, 160),
        contact: cleanStr(body.contact, 80),
        accent: /^#[0-9a-f]{6}$/i.test(String(body.accent || '')) ? String(body.accent) : '#8552ee',
        avatar: (typeof body.avatar === 'string' && /^data:image\/(png|jpe?g|webp|gif);base64,/i.test(body.avatar) && body.avatar.length < 2.6 * 1024 * 1024) ? body.avatar : ''
      };
      const file = path.join(config.DATA_DIR, 'dj-profile.json');
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(profile, null, 2), 'utf8');
      fs.renameSync(tmp, file);
      return json(res, 200, { ok: true, profile });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  if (req.method === 'GET' && p === '/api/brand') {
    // 品牌资源：管理端配置 brand_logo 后自动下发，未配置时回落到内置 LOGO
    let cloudCfg = {};
    try { cloudCfg = await cloud.fetchPublicConfig(); } catch { cloudCfg = {}; }
    const logo = cloudCfg && cloudCfg.brand_logo != null ? String(cloudCfg.brand_logo).trim() : '';
    const name = cloudCfg && cloudCfg.brand_name != null ? String(cloudCfg.brand_name).trim() : '';
    return json(res, 200, {
      ok: true,
      logo: logo || '/brand/logo-64.png',
      logoFull: logo || '/brand/logo.png',
      fromCloud: !!logo,
      name: name || '音术 Super DJ Mix'
    });
  }

  if (req.method === 'GET' && p === '/api/activity/popup') {
    // 首页活动弹窗：读取管理端配置的活动图片、按钮文本与软件内跳转页面
    let cloudCfg = {};
    try { cloudCfg = await cloud.fetchPublicConfig(); } catch { cloudCfg = {}; }
    const pick = (key) => (cloudCfg && cloudCfg[key] != null ? String(cloudCfg[key]).trim() : '');
    const enabledRaw = cloudCfg ? cloudCfg.activity_popup_enabled : 0;
    const enabled = enabledRaw === true || Number(enabledRaw) === 1 || String(enabledRaw) === '1';
    const imageRaw = pick('activity_popup_image');
    const image = imageRaw ? (/^data:/i.test(imageRaw) ? imageRaw : cloudAssetUrl(imageRaw)) : '';
    const freqRaw = pick('activity_popup_frequency');
    const frequency = ['always', 'daily', 'once'].includes(freqRaw) ? freqRaw : 'always';
    return json(res, 200, {
      ok: true,
      activity: {
        enabled,
        title: pick('activity_popup_title'),
        image,
        buttonText: pick('activity_popup_button_text') || '立即参与',
        frequency,
        link: pick('activity_popup_link') || '/invite.html'
      }
    });
  }

  if (req.method === 'GET' && p === '/api/help') {
    const sup = readSupportInfo();
    let cloudCfg = {};
    try { cloudCfg = await cloud.fetchPublicConfig(); } catch { cloudCfg = {}; }
    const pick = (key, fallback) => {
      const v = cloudCfg && cloudCfg[key] != null ? String(cloudCfg[key]).trim() : '';
      return v || fallback;
    };
    const castQr = pick('cast_purchase_qr', '');
    // 在线客服二维码：优先云端「客服二维码」（support_qrcode / 注册弹窗同款 invite_customer_qrcode），本地自传的 support-info.qr 作为兜底
    const rawCloudSupportQr = pick('support_qrcode', '') || pick('invite_customer_qrcode', '');
    const cloudSupportQr = rawCloudSupportQr
      ? (/^data:/i.test(rawCloudSupportQr) ? rawCloudSupportQr : cloudAssetUrl(rawCloudSupportQr))
      : '';
    const supportQr = cloudSupportQr || sup.qr || '';
    const supportInfo = {
      name: sup.name || '音术 Super DJ Mix 客服',
      wechat: pick('support_wechat', sup.wechat || ''),
      email: pick('support_email', sup.email || ''),
      phone: sup.phone || '',
      hours: pick('support_hours', sup.hours || ''),
      note: pick('support_note', sup.note || '请附上诊断包与问题截图，便于快速定位'),
      qr: supportQr,
      qrUrl: cloudSupportQr || (sup.qr ? '/api/support/qr' : ''),
      qrSource: cloudSupportQr ? 'cloud' : (sup.qr ? 'local' : '')
    };
    const castHintRaw = pick('cast_purchase_hint', '');
    const castHintLegacy = !castHintRaw || castHintRaw === '扫码购买投屏设备，支付后联系客服开通投屏授权';
    const cast = {
      qr: castQr || sup.qr || '',
      qrUrl: castQr || (sup.qr ? '/api/support/qr' : ''),
      hint: castHintLegacy ? '微信扫码打开小程序下单购买' : castHintRaw
    };
    return json(res, 200, {
      ok: true,
      support: supportInfo,
      cast,
      terms: [
        '音术 Super DJ Mix 为本地歌词制作与现场提词工具，歌词识别与导出由本机及云端服务协同完成。',
        '请确保你拥有所导入音频、歌词、图片和视频的使用权；因素材版权产生的责任由使用者承担。',
        '积分仅用于站内素材与功能兑换，请以页面内充值说明为准。',
        '请勿将本软件用于侵犯他人著作权、隐私或其他违法用途。'
      ],
      privacy: [
        '歌词识别由服务端统一调度识别模型完成，仅上传用于识别的音频副本，不上传原始音频。',
        '识别服务与模型配置均由服务端管理，客户端不保存、不展示第三方接口地址或密钥。',
        '工程、歌词与导出文件默认保存在本机数据目录，不会自动上传。',
        '诊断包仅包含版本、环境、配置摘要和工程索引，不包含音频、歌词正文和密钥。'
      ],
      refund: '积分仅用于站内素材与功能兑换，请以页面内充值说明为准。'
    });
  }

  if (req.method === 'GET' && p === '/api/diagnostics') {
    return json(res, 200, await buildDiagnostics());
  }

  /* ── 纯浏览器访问本地服务时的系统文件/文件夹选择器（仅本机 loopback 可用） ── */
  if (req.method === 'POST' && p === '/api/native/pick') {
    const remote = String((req.socket && req.socket.remoteAddress) || '');
    const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    if (!loopback) {
      return json(res, 403, { ok: false, canceled: true, paths: [], error: '系统文件选择器仅允许本机访问' });
    }
    try {
      const body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
      const out = await pickNative({
        mode: body.mode === 'folder' ? 'folder' : 'file',
        title: body.title,
        accept: body.accept,
        multiple: !!body.multiple
      });
      return json(res, 200, out);
    } catch (e) {
      return json(res, 500, { ok: false, canceled: true, paths: [], error: (e && e.message) || '打开系统选择器失败' });
    }
  }

  /* ── 系统信息页：当前版本与云端最新版本比对 ── */
  if (req.method === 'GET' && p === '/api/system/update-info') {
    const currentVersion = String(require('../package.json').version || '0.0.0');
    let cfg = {};
    try { cfg = cloud.readConfig(); } catch {}
    const baseUrl = String((cfg && cfg.baseUrl) || '').replace(/\/+$/, '');
    const aid = Number(cfg && cfg.aid) || 48;
    const platKey = process.platform === 'darwin' ? 'mac' : (process.platform === 'linux' ? 'linux' : 'win');
    const out = {
      ok: true,
      currentVersion,
      latestVersion: '',
      hasUpdate: false,
      force: false,
      minVersion: '',
      notes: '',
      releaseDate: '',
      manualUpdateUrl: '',
      downloadUrl: '',
      feedUrl: '',
      platform: platKey,
      error: ''
    };
    if (!baseUrl) {
      out.error = '未配置云端服务地址';
      return json(res, 200, out);
    }
    try {
      const qs = new URLSearchParams({ platform: platKey, version: currentVersion, aid: String(aid) });
      const r = await fetch(baseUrl + '/api/yinshu/update/check?' + qs.toString(), {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8000)
      });
      let d = null;
      try { d = await r.json(); } catch {}
      if (!r.ok || !d || d.ok === false) {
        throw new Error((d && (d.error || d.msg)) || ('HTTP ' + r.status));
      }
      const latest = d.latest || {};
      out.currentVersion = String(d.currentVersion || currentVersion);
      out.latestVersion = String(latest.version || '');
      out.hasUpdate = !!d.hasUpdate;
      out.force = !!d.force;
      out.minVersion = String(d.minVersion || latest.minVersion || '');
      out.notes = String(latest.notes || '');
      out.releaseDate = String(latest.releaseDate || '');
      out.manualUpdateUrl = String(d.manualUpdateUrl || latest.manualUpdateUrl || '');
      out.downloadUrl = String(latest.downloadUrl || '');
      out.feedUrl = String(d.feedUrl || '');
    } catch (e) {
      out.error = '检查更新失败：' + (e && e.message || e);
    }
    return json(res, 200, out);
  }

  /* ── 大屏上的小程序互动码：仅当开启礼物或点歌时显示 ── */
  if (req.method === 'GET' && p === '/api/interact/qr') {
    const pricing = readPricing();
    const on = { gift: pricing.enabled ? pricing.enabled.gift !== false : true, song: pricing.enabled ? pricing.enabled.song !== false : true };
    const show = on.gift || on.song;
    if (!show) return json(res, 200, { ok: true, show: false, why: 'disabled', enabled: on });
    if (!cloudReady()) return json(res, 200, { ok: true, show: false, why: 'no-cloud', enabled: on });
    try {
      const d = await cloud.request('GET', 'yinshu/event/host/qrcode');
      const code = String(d.code || '').trim().toUpperCase();
      const page = d.page || 'subPage/yinshu/event/index';
      // 小程序码必须把活动码写进 scene（c=活动码）；这里补齐兼容字段，供大屏与主播端核对/兜底。
      const scene = d.scene || (code ? ('c=' + code) : '');
      const cloudPath = d.path || (page && code ? ('/' + page + '?code=' + code) : '');
      const qr = d.qr || '';
      if (!qr) return json(res, 200, { ok: true, show: false, why: 'no-qr', enabled: on, code, scene, path: cloudPath, error: d.error || '' });
      return json(res, 200, {
        ok: true, show: true, enabled: on,
        code, qr, page, scene, path: cloudPath,
        gift: on.gift, song: on.song
      });
    } catch (e) {
      return json(res, 200, { ok: true, show: false, why: 'cloud-error', enabled: on, error: e.message });
    }
  }

  if (req.method === 'POST' && p === '/api/support') {
    try {
      const body = JSON.parse((await readBody(req, 2 * 1024 * 1024)).toString('utf8') || '{}');
      const next = writeSupportInfo(body);
      return json(res, 200, { ok: true, support: next });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  /* ── 礼物 / 点歌定价 ── */
  if (req.method === 'GET' && p === '/api/interaction/pricing') {
    const pr = await syncPricingFromCloud(url.searchParams.get('refresh') === '1');
    // 打开定价面板时把本地定价补推一次云端，避免旧活动/新活动缺少主播定价
    const pushed = await pushPricingToCloud(false);
    return json(res, 200, {
      ok: true,
      pricing: pr,
      synced: !!pushed.ok,
      syncWarning: pushed.ok ? '' : (pushed.error || '')
    });
  }
  if (req.method === 'POST' && p === '/api/interaction/pricing') {
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      await syncPricingFromCloud();
      const next = writePricing(body.pricing || body);
      const pushed = await pushPricingToCloud(true);
      // 立即通知大屏重新拉取互动码：礼物/点歌都关闭时马上隐藏，开启时马上显示。
      try { sseBroadcast('interact-qr', { enabled: next.enabled }); } catch {}
      return json(res, 200, {
        ok: true,
        pricing: next,
        synced: !!pushed.ok,
        syncWarning: pushed.ok ? '' : (pushed.error || '')
      });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }
  /* ── 礼物/点歌收入流水（本地记账，用于订单页统计与 DJ 结算） ── */
  if (req.method === 'GET' && p === '/api/interaction/income') {
    const pr = await syncPricingFromCloud(url.searchParams.get('refresh') === '1');
    const local = readInteractionIncome();
    let items = local;
    if (cloudReady()) {
      try {
        const cloudRes = await cloud.request('GET', 'yinshu/event/host/income', { query: { limit: 200 } });
        const cloudItems = Array.isArray(cloudRes && cloudRes.items) ? cloudRes.items : null;
        if (cloudItems) {
          // 云端为权威数据源：登录云端后收入明细与云端/管理端保持一致，不混入本地旧记录
          items = cloudItems.map(it => {
            const key = String(it.key || ((it.kind || 'gift') + ':' + (it.id || '')));
            return {
              ...it,
              key,
              refId: String(it.id != null ? it.id : (it.refId || '')),
              amount: Number(it.payAmount != null ? it.payAmount : it.amount) || 0,
              hostAmount: Number(it.hostAmount != null ? it.hostAmount : it.djShare) || 0,
              platformShare: Number(it.platformShare != null ? it.platformShare : it.platformAmount) || 0,
              revenueSharePct: Number(it.platformPct != null ? it.platformPct : it.revenueSharePct) || 0,
              at: Number(it.at) || Date.now(),
              currency: it.currency || pr.currency || '¥'
            };
          }).sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
        }
      } catch (e) {
        console.warn('[income] 云端订单读取失败，使用本地记账：', e.message);
      }
    }
    return json(res, 200, { ok: true, pricing: pr, ...summarizeIncome(items, pr) });
  }

  /* ---------- 主播收入提现 / 收款二维码 ---------- */
  if (req.method === 'GET' && p === '/api/host/withdraw') {
    if (!cloudReady()) return json(res, 401, { ok: false, error: '请先登录云端账号后再查看提现信息', code: 'cloud-login-required' });
    try {
      const data = await cloud.request('GET', 'yinshu/withdraw/index');
      return json(res, 200, { ok: true, ...(data || {}) });
    } catch (e) {
      return cloudError(res, e);
    }
  }
  if (req.method === 'POST' && p === '/api/host/withdraw/qrcode') {
    if (!cloudReady()) return json(res, 401, { ok: false, error: '请先登录云端账号后再上传收款二维码', code: 'cloud-login-required' });
    try {
      const raw = await readBody(req, 8 * 1024 * 1024);
      let body = {};
      try { body = JSON.parse(raw.toString('utf8') || '{}'); } catch (e) { return json(res, 400, { ok: false, error: '请求格式错误' }); }
      const image = String(body.image || '').trim();
      if (!image) return json(res, 400, { ok: false, error: '请选择收款二维码图片' });
      const data = await cloud.request('POST', 'yinshu/withdraw/qrcode', { body: { image }, timeoutMs: 30000 });
      return json(res, 200, { ok: true, ...(data || {}) });
    } catch (e) {
      return cloudError(res, e);
    }
  }
  if (req.method === 'POST' && p === '/api/host/withdraw/apply') {
    if (!cloudReady()) return json(res, 401, { ok: false, error: '请先登录云端账号后再申请提现', code: 'cloud-login-required' });
    try {
      const raw = await readBody(req, 256 * 1024);
      let body = {};
      try { body = JSON.parse(raw.toString('utf8') || '{}'); } catch (e) { return json(res, 400, { ok: false, error: '请求格式错误' }); }
      const amount = Number(body.amount);
      if (!Number.isFinite(amount) || amount <= 0) return json(res, 400, { ok: false, error: '请输入正确的提现金额' });
      const data = await cloud.request('POST', 'yinshu/withdraw/apply', { body: { amount: Math.round(amount * 100) / 100 }, timeoutMs: 20000 });
      return json(res, 200, { ok: true, ...(data || {}) });
    } catch (e) {
      return cloudError(res, e);
    }
  }

  if (req.method === 'GET' && p === '/api/diagnostics/bundle') {
    const { buf } = await buildDiagnosticsBundle();
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Length': buf.length,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('yinshu-diagnostics-' + Date.now() + '.zip')}`
    });
    return res.end(buf);
  }

  /* 用户允许后，把同一份脱敏诊断包上传到云端（管理端「导出日志」可下载） */
  if (req.method === 'POST' && p === '/api/diagnostics/upload') {
    if (!cloudReady()) {
      return json(res, 401, { ok: false, error: '请先登录云端账号后再上传日志', code: 'cloud-login-required' });
    }
    const tmpZip = path.join(TMP, 'diag-upload-' + crypto.randomUUID() + '.zip');
    try {
      const { buf, environment, diagnostics } = await buildDiagnosticsBundle();
      try { fs.mkdirSync(TMP, { recursive: true }); } catch {}
      fs.writeFileSync(tmpZip, buf);
      const cfg = (() => { try { return cloud.readConfig(); } catch { return {}; } })();
      const d = await cloud.uploadFile('yinshu/log/upload', tmpZip, {
        field: 'file',
        filename: 'yinshu-diagnostics-' + Date.now() + '.zip',
        mime: 'application/zip',
        timeoutMs: 90000,
        fields: {
          device_uuid: cfg.deviceUuid || '',
          app_version: environment.version || '',
          platform: environment.platform || '',
          arch: environment.arch || '',
          note: '客户端一键导出日志：' + (diagnostics && diagnostics.ok ? '自检通过' : '存在自检异常')
        }
      });
      return json(res, 200, {
        ok: true,
        uploaded: true,
        size: buf.length,
        file_url: (d && d.file_url) || '',
        item: (d && d.item) || null,
        message: '日志已上传到云端'
      });
    } catch (e) {
      return cloudError(res, e);
    } finally {
      try { if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip); } catch {}
    }
  }

  // ---- 开发模式：演示数据（只有 LYRICLAB_DEMO=1 时才存在）----
  if (process.env.LYRICLAB_DEMO === '1' && req.method === 'POST' && p === '/api/demo') {
    const cfg = config.readConfig();
    const ff = audio.locate(cfg.app);
    const demoFile = path.join(config.DATA_DIR, 'demo.mp3');
    if (!fs.existsSync(demoFile) || !ff.ffmpeg) {
      return json(res, 400, { ok: false, error: '缺少 data/demo.mp3 或 ffmpeg' });
    }
    const info = await audio.probeDuration(ff.ffprobe, demoFile);
    const demoLines = [
      { start: 0.4, end: 2.8, text: '夜色慢慢降临这座城市' },
      { start: 2.9, end: 5.2, text: '我们跟随节拍一起律动', words: [
        { start: 2.9, end: 3.7, text: '我们' },
        { start: 3.7, end: 4.4, text: '跟随' },
        { start: 4.4, end: 5.2, text: '节拍' }
      ] },
      { start: 5.4, end: 7.8, text: '音乐不会停下来' }
    ];
    const audioId = crypto.randomUUID();
    const ext = path.extname(demoFile).toLowerCase();
    audioStore.set(audioId, {
      path: demoFile,
      mime: AUDIO_MIME[ext] || 'audio/mpeg',
      name: 'demo' + ext,
      durationMs: Math.round(info.duration * 1000)
    });
    const timeline = buildTimeline({ lines: demoLines, duration: info.duration });
    songs.set(audioId, timeline);    saveSubtitle(audioId, timeline);
    return json(res, 200, {
      ok: true, demo: true, audioId,
      audioUrl: `/api/audio/${audioId}`,
      subtitlesUrl: `/api/subtitles/${audioId}`,
      timeline,
      duration: info.duration,
      model: 'demo-fixture'
    });
  }

  // 取音频（支持 Range，播放器才能拖动进度）
  const audioMatch = /^\/api\/audio\/([a-f0-9-]{36})$/.exec(p);
  if (req.method === 'GET' && audioMatch) {
    registerAudio(audioMatch[1]);
    const item = audioStore.get(audioMatch[1]);
    if (!item) return json(res, 404, { error: '音频已过期' });

    // 在线链接模式：代理远端音频，避免跨域/防盗链导致播放器加载失败
    if (item.remoteUrl) {
      try {
        const upstream = await fetch(item.remoteUrl, {
          headers: req.headers.range ? { Range: req.headers.range } : {},
          redirect: 'follow'
        });
        const headers = {
          'Content-Type': upstream.headers.get('content-type') || 'audio/mpeg',
          'Accept-Ranges': upstream.headers.get('accept-ranges') || 'bytes',
          'Cache-Control': 'no-store'
        };
        const cr = upstream.headers.get('content-range');
        if (cr) headers['Content-Range'] = cr;
        const cl = upstream.headers.get('content-length');
        if (cl) headers['Content-Length'] = cl;
        res.writeHead(upstream.status === 206 ? 206 : 200, headers);
        const buf = Buffer.from(await upstream.arrayBuffer());
        return res.end(buf);
      } catch (e) {
        return json(res, 502, { error: '远端音频拉取失败：' + e.message });
      }
    }

    if (!fs.existsSync(item.path)) return json(res, 404, { error: '音频已过期' });
    const stat = fs.statSync(item.path);
    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      let start = m && m[1] ? Number(m[1]) : 0;
      let end = m && m[2] ? Number(m[2]) : stat.size - 1;
      if (!Number.isFinite(start) || start < 0) start = 0;
      if (!Number.isFinite(end) || end >= stat.size) end = stat.size - 1;
      if (start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        return res.end();
      }
      res.writeHead(206, {
        'Content-Type': item.mime,
        'Content-Length': end - start + 1,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store'
      });
      return fs.createReadStream(item.path, { start, end }).pipe(res);
    }
    res.writeHead(200, {
      'Content-Type': item.mime,
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store'
    });
    return fs.createReadStream(item.path).pipe(res);
  }

  // 取对齐后的字幕时间轴
  const subMatch = /^\/api\/subtitles\/([a-f0-9-]{36})$/.exec(p);
  if (req.method === 'GET' && subMatch) {
    registerAudio(subMatch[1]);
    let song = songs.get(subMatch[1]);
    if (!song) {
      song = loadSubtitle(subMatch[1]);
      if (song) songs.set(subMatch[1], song);
    }
    if (!song) return json(res, 404, { error: '找不到该时间轴' });
    return json(res, 200, song);
  }

  // 保存编辑后的字幕时间轴（歌词编辑 / 微调后调用）
  if (req.method === 'POST' && subMatch) {
    const id = subMatch[1];
    if (!songs.has(id) && !fs.existsSync(subtitleFile(id))) {
      return json(res, 404, { ok: false, error: '找不到该时间轴' });
    }
    let body;
    try {
      body = JSON.parse((await readBody(req, 2 * 1024 * 1024)).toString('utf8') || '{}');
    } catch {
      return json(res, 400, { ok: false, error: 'JSON 无效' });
    }
    try {
      const tl = normalizeEdited(body);
      songs.set(id, tl);
      saveSubtitle(id, tl);
      return json(res, 200, { ok: true, timeline: tl });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  /* ---------- 导出 MP4 ---------- */

  // 上传背景素材（图片/视频）
  if (req.method === 'POST' && p === '/api/export/bg') {
    const bgDir = path.join(config.DATA_DIR, 'bg');
    fs.mkdirSync(bgDir, { recursive: true });
    let parsed;
    try {
      parsed = await parseMultipartStream(req, {
        uploadDir: bgDir,
        maxTotalBytes: 200 * 1024 * 1024,
        maxFileBytes: 200 * 1024 * 1024,
        maxFieldBytes: 16 * 1024
      });
    } catch (e) {
      return json(res, e.status || 400, { ok: false, error: e.message });
    }
    const file = parsed.files.find(f => f.field === 'file');
    if (!file) return json(res, 400, { ok: false, error: '没有收到文件' });
    const ext = (path.extname(file.filename || '') || '').toLowerCase();
    const isImage = ['.jpg', '.jpeg', '.png', '.webp', '.bmp'].includes(ext);
    const isVideo = ['.mp4', '.mov', '.webm', '.mkv', '.m4v', '.avi'].includes(ext);
    if (!isImage && !isVideo) {
      try { fs.unlinkSync(file.path); } catch {}
      return json(res, 400, { ok: false, error: '背景只支持图片或视频文件' });
    }
    const bgId = path.basename(file.path, path.extname(file.path));
    return json(res, 200, { ok: true, bgId, type: isImage ? 'image' : 'video' });
  }

  // 上传视频 Logo（导出时由 ffmpeg 合成，支持透明 WebM）
  if (req.method === 'POST' && p === '/api/export/logo-video') {
    const dir = path.join(config.DATA_DIR, 'logo-videos');
    fs.mkdirSync(dir, { recursive: true });
    let parsed;
    try {
      parsed = await parseMultipartStream(req, {
        uploadDir: dir,
        maxTotalBytes: 120 * 1024 * 1024,
        maxFileBytes: 120 * 1024 * 1024,
        maxFieldBytes: 16 * 1024
      });
    } catch (e) {
      return json(res, e.status || 400, { ok: false, error: e.message });
    }
    const file = parsed.files.find(f => f.field === 'file');
    if (!file) return json(res, 400, { ok: false, error: '没有收到文件' });
    const ext = (path.extname(file.filename || '') || '.mp4').toLowerCase();
    if (!['.mp4', '.mov', '.webm', '.mkv', '.m4v'].includes(ext)) {
      try { fs.unlinkSync(file.path); } catch {}
      return json(res, 400, { ok: false, error: '视频 Logo 只支持 MP4 / MOV / WebM / MKV' });
    }
    return json(res, 200, { ok: true, logoId: path.basename(file.path) });
  }

  if (req.method === 'POST' && p === '/api/export/preflight') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    registerAudio(body.audioId);
    const item = audioStore.get(body.audioId);
    const tl = songs.get(body.audioId) || loadSubtitle(body.audioId);
    if (!item || !fs.existsSync(item.path)) return json(res, 400, { ok: false, error: '找不到音频文件' });
    if (!tl || !tl.segments || !tl.segments.length) return json(res, 400, { ok: false, error: '还没有歌词时间轴' });
    const width = Math.max(16, Number(body.opts && body.opts.width) || 1920);
    const height = Math.max(16, Number(body.opts && body.opts.height) || 1080);
    const fps = Math.max(1, Number(body.opts && body.opts.fps) || 30);
    const durationMs = Number(tl.durationMs) || Number(item.durationMs) || 0;
    const lyricsEnd = tl.segments.reduce((m, s) => Math.max(m, Number(s.endMs) || 0), 0);
    const warnings = [];
    let blocking = false;
    if (lyricsEnd > durationMs + 250) {
      warnings.push(`最后一句结束在 ${(lyricsEnd / 1000).toFixed(1)}s，超出音频 ${(durationMs / 1000).toFixed(1)}s，导出会被截断`);
    }
    let freeBytes = null;
    try {
      const st = fs.statfsSync(config.DATA_DIR);
      freeBytes = Number(st.bavail) * Number(st.bsize);
    } catch {}
    const estimatedBytes = Math.round((durationMs / 1000) * (width * height * fps * 0.045) / 8);
    if (freeBytes != null && freeBytes < estimatedBytes * 1.5) {
      blocking = true;
      warnings.push(`磁盘可用 ${(freeBytes / 1024 / 1024 / 1024).toFixed(1)} GB，预计需要 ${(estimatedBytes / 1024 / 1024 / 1024).toFixed(1)} GB`);
    }
    const running = exporter.listJobs().filter(j => j.status === 'running' || j.status === 'queued').length;
    if (running >= 2) warnings.push(`当前已有 ${running} 个导出任务，新的任务会排队`);
    const ff = audio.locate(config.readConfig().app);
    if (!ff.ffmpeg) { blocking = true; warnings.push('找不到 ffmpeg，无法导出'); }
    return json(res, 200, {
      ok: true, blocking, warnings, durationMs, lyricsEnd,
      width, height, fps, freeBytes, estimatedBytes, running
    });
  }

  if (req.method === 'POST' && p === '/api/export') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    registerAudio(body.audioId);
    const item = audioStore.get(body.audioId);
    const tl = songs.get(body.audioId) || loadSubtitle(body.audioId);
    if (item && item.remoteUrl) {
      return json(res, 400, { ok: false, error: '在线链接模式请先用「本地文件」识别，或下载后再导出' });
    }
    if (!item || !fs.existsSync(item.path)) {
      return json(res, 400, { ok: false, error: '找不到该歌曲的音频文件，请重新识别' });
    }
    if (!tl || !tl.segments || !tl.segments.length) {
      return json(res, 400, { ok: false, error: '还没有歌词时间轴' });
    }
    const ff = audio.locate(config.readConfig().app);
    if (!ff.ffmpeg) return json(res, 400, { ok: false, error: '找不到 ffmpeg' });

    // 背景文件路径校验（只允许 bg 目录内的文件）
    const opts = { ...(body.opts || {}) };
    // 背景时间轴：按片段解析已购素材，导出时逐段裁剪/循环后拼接
    if (Array.isArray(opts.backgroundClips) && opts.backgroundClips.length) {
      if (opts.backgroundClips.length > 2000) return json(res, 400, { ok: false, error: '背景时间轴片段过多' });
      const list = materials.list();
      const resolved = [];
      let previousEnd = 0;
      for (const clip of opts.backgroundClips) {
        const mat = list.find(x => x.id === clip.assetId);
        if (!mat) return json(res, 400, { ok: false, error: '时间轴里的素材不存在' });
        if (!mat.owned) return json(res, 400, { ok: false, error: `请先领取/购买素材《${mat.title}》` });
        const file = materials.fileOf(mat.id);
        if (!file) return json(res, 400, { ok: false, error: `素材文件缺失：${mat.title}` });
        const start = Number(clip.start), end = Number(clip.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < previousEnd - 0.000001 || end - start < 0.04) {
          return json(res, 400, { ok: false, error: '背景时间轴片段顺序或长度无效' });
        }
        const image = /\.(jpe?g|png|webp|bmp)$/i.test(path.extname(file));
        const assetDuration = Math.max(0.04, Number(mat.seconds) || 0.04);
        const sourceIn = image ? 0 : Math.max(0, Number(clip.sourceIn) || 0);
        const sourceOut = image ? null : Math.min(assetDuration, Number(clip.sourceOut) || assetDuration);
        const sourceOffset = image ? 0 : Math.max(0, Number(clip.sourceOffset) || 0);
        if (!image && (sourceOut - sourceIn < 0.04 || sourceOffset >= sourceOut - sourceIn - 0.000001)) {
          return json(res, 400, { ok: false, error: `时间轴片段源范围无效：${mat.title}` });
        }
        resolved.push({
          assetId: mat.id, title: mat.title, path: file,
          kind: image ? 'image' : 'video',
          duration: assetDuration,
          start, end, sourceIn, sourceOut, sourceOffset
        });
        previousEnd = end;
      }
      opts.backgroundClips = resolved;
      delete opts.background;
    }
    if (opts.background && opts.background.materialId) {
      const mat = materials.list().find(x => x.id === opts.background.materialId);
      if (!mat) return json(res, 400, { ok: false, error: '素材不存在' });
      if (!mat.owned) return json(res, 400, { ok: false, error: '请先领取/购买该素材' });
      const file = materials.fileOf(mat.id);
      if (!file) return json(res, 400, { ok: false, error: '素材文件缺失' });
      opts.background = { type: 'video', path: file };
    }
    if (opts.background && opts.background.bgId) {
      const bgDir = path.resolve(config.DATA_DIR, 'bg');
      const found = fs.readdirSync(bgDir, { recursive: false }).find(f => f.startsWith(opts.background.bgId));
      const resolved = found ? path.resolve(bgDir, found) : null;
      if (!resolved || !resolved.startsWith(bgDir) || !fs.existsSync(resolved)) {
        return json(res, 400, { ok: false, error: '背景文件不存在，请重新上传' });
      }
      opts.background = { type: opts.background.type, path: resolved };
    }

    let logo = body.logo || null;
    if (logo && logo.videoId) {
      const dir = path.resolve(config.DATA_DIR, 'logo-videos');
      const file = path.resolve(dir, path.basename(String(logo.videoId)));
      if (!file.startsWith(dir) || !fs.existsSync(file)) {
        return json(res, 400, { ok: false, error: '视频 Logo 文件不存在，请重新上传' });
      }
      logo = { ...logo, videoPath: file };
    }

    try {
      const job = await exporter.startExport({
        audioPath: item.path,
        timeline: tl,
        style: body.style || {},
        logo,
        opts,
        title: item.name,
        ffmpeg: ff.ffmpeg,
        ffprobe: ff.ffprobe
      });
      return json(res, 200, { ok: true, jobId: job.id });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  const jobMatch = /^\/api\/export\/([a-f0-9-]{36})(\/file|\/cancel)?$/.exec(p);
  if (jobMatch) {
    const job = exporter.getJob(jobMatch[1]);
    if (!job) return json(res, 404, { ok: false, error: '找不到导出任务' });
    if (jobMatch[2] === '/cancel') {
      if (req.method !== 'POST') return json(res, 405, { ok: false, error: '请用 POST' });
      exporter.cancelJob(job.id);
      return json(res, 200, { ok: true });
    }
    if (jobMatch[2]) {
      if (job.status !== 'done' || !fs.existsSync(job.file)) {
        return json(res, 404, { ok: false, error: '文件尚未生成完成' });
      }
      const stat = fs.statSync(job.file);
      const range = req.headers.range;
      const name = (job.title || 'lyric') .replace(/[^\w.\-一-龥]+/g, '_') + '.mp4';
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        let start = m && m[1] ? Number(m[1]) : 0;
        let end = m && m[2] ? Number(m[2]) : stat.size - 1;
        if (!Number.isFinite(end) || end >= stat.size) end = stat.size - 1;
        res.writeHead(206, {
          'Content-Type': 'video/mp4',
          'Content-Length': end - start + 1,
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes'
        });
        return fs.createReadStream(job.file, { start, end }).pipe(res);
      }
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': stat.size,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        'Accept-Ranges': 'bytes'
      });
      return fs.createReadStream(job.file).pipe(res);
    }
    if (req.method === 'POST') {
      return json(res, 405, { ok: false, error: '此接口只支持 GET' });
    }
    return json(res, 200, {
      ok: true, id: job.id, status: job.status, progress: job.progress,
      stage: job.stage, error: job.error, size: job.size || 0,
      width: job.width, height: job.height, durationSec: job.durationSec
    });
  }

  if (req.method === 'GET' && p === '/api/exports') {
    return json(res, 200, { ok: true, jobs: exporter.listJobs() });
  }

  /* ---------- 演出方案（本场全部配置快照，保存到本机 data/schemes） ---------- */

  if (req.method === 'GET' && p === '/api/schemes') {
    return json(res, 200, { ok: true, schemes: listSchemes(), activeId: readActiveSchemeId() });
  }

  if (req.method === 'POST' && p === '/api/schemes') {
    try {
      const body = JSON.parse((await readBody(req, 32 * 1024 * 1024)).toString('utf8') || '{}');
      const snapshot = body.snapshot && typeof body.snapshot === 'object' && !Array.isArray(body.snapshot) ? body.snapshot : null;
      if (!snapshot) throw new Error('方案内容为空');
      const inputId = String(body.id || '');
      const id = schemeFile(inputId) ? inputId : crypto.randomUUID();
      let prev = null;
      try { prev = JSON.parse(fs.readFileSync(schemeFile(id), 'utf8')); } catch {}
      const now = Date.now();
      const name = String(body.name || (prev && prev.name) || ('演出方案 ' + new Date().toLocaleString('zh-CN', { hour12: false }))).trim().slice(0, 80) || '演出方案';
      const scheme = { schema: 1, id, name, createdAt: (prev && prev.createdAt) || now, updatedAt: now, snapshot };
      const tmp = schemeFile(id) + '.' + crypto.randomUUID().slice(0, 8) + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(scheme), 'utf8');
      fs.renameSync(tmp, schemeFile(id));
      return json(res, 200, { ok: true, scheme: schemeSummary(scheme) });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message || '方案保存失败' });
    }
  }

  if (req.method === 'POST' && p === '/api/schemes/active') {
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const id = String(body.id || '');
      if (id && !schemeFile(id)) throw new Error('方案编号无效');
      if (id && !fs.existsSync(schemeFile(id))) return json(res, 404, { ok: false, error: '方案不存在' });
      const tmp = path.join(SCHEME_DIR, 'active.json.tmp');
      fs.writeFileSync(tmp, JSON.stringify({ id, updatedAt: Date.now() }), 'utf8');
      fs.renameSync(tmp, path.join(SCHEME_DIR, 'active.json'));
      return json(res, 200, { ok: true, activeId: id });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message || '记录方案失败' });
    }
  }

  const schemeMatch = /^\/api\/schemes\/([a-f0-9-]{36})$/.exec(p);
  if (schemeMatch) {
    const id = schemeMatch[1];
    const file = schemeFile(id);
    if (req.method === 'GET') {
      try {
        const scheme = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!scheme || scheme.schema !== 1) throw new Error('bad scheme');
        return json(res, 200, { ok: true, scheme });
      } catch { return json(res, 404, { ok: false, error: '方案不存在' }); }
    }
    if (req.method === 'DELETE') {
      try { fs.unlinkSync(file); } catch {}
      if (readActiveSchemeId() === id) {
        try { fs.writeFileSync(path.join(SCHEME_DIR, 'active.json'), JSON.stringify({ id: '', updatedAt: Date.now() }), 'utf8'); } catch {}
      }
      return json(res, 200, { ok: true });
    }
    return json(res, 405, { ok: false, error: '方法不允许' });
  }

  /* ---------- 工程保存 / 打开 ---------- */

  if (req.method === 'GET' && p === '/api/projects') {
    return json(res, 200, { ok: true, projects: projects.list() });
  }

  if (req.method === 'POST' && p === '/api/projects') {
    const body = JSON.parse((await readBody(req, 4 * 1024 * 1024)).toString('utf8') || '{}');
    try {
      const p2 = projects.save(body);
      registerAudio(p2.audioId, p2.audio);
      songs.set(p2.audioId, p2.timeline);
      saveSubtitle(p2.audioId, p2.timeline);
      return json(res, 200, { ok: true, id: p2.id, updatedAt: p2.updatedAt });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  if (req.method === 'GET' && p === '/api/setlist') {
    const s = setlist.read();
    const items = s.items.map(x => {
      const proj = projects.load(x.projectId);
      return {
        ...x,
        exists: !!proj,
        name: proj ? proj.name : x.name,
        durationMs: proj && proj.timeline ? proj.timeline.durationMs : x.durationMs,
        lineCount: proj && proj.timeline ? proj.timeline.segments.length : 0
      };
    });
    return json(res, 200, { ok: true, items, currentId: s.currentId, updatedAt: s.updatedAt });
  }

  if (req.method === 'POST' && p === '/api/setlist/items') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const proj = projects.load(String(body.projectId || ''));
    if (!proj) return json(res, 400, { ok: false, error: '工程不存在' });
    try {
      const r = setlist.add(proj, { name: body.name });
      return json(res, 200, { ok: true, created: r.created, setlist: r.setlist });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  const setItemMatch = /^\/api\/setlist\/items\/([a-f0-9-]{36})$/.exec(p);
  if (setItemMatch && req.method === 'DELETE') {
    return json(res, 200, { ok: true, setlist: setlist.remove(setItemMatch[1]) });
  }

  if (req.method === 'POST' && p === '/api/setlist/move') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    return json(res, 200, { ok: true, setlist: setlist.move(String(body.id || ''), body.direction === 'up' ? 'up' : 'down') });
  }

  if (req.method === 'POST' && p === '/api/setlist/current') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    try { return json(res, 200, { ok: true, setlist: setlist.setCurrent(body.id || Number(body.index)) }); }
    catch (e) { return json(res, 400, { ok: false, error: e.message }); }
  }

  if (req.method === 'POST' && p === '/api/setlist/next') {
    return json(res, 200, { ok: true, setlist: setlist.next() });
  }
  if (req.method === 'POST' && p === '/api/setlist/prev') {
    return json(res, 200, { ok: true, setlist: setlist.prev() });
  }
  if (req.method === 'POST' && p === '/api/setlist/clear') {
    return json(res, 200, { ok: true, setlist: setlist.clear() });
  }

  if (req.method === 'GET' && p === '/api/projects/match') {
    const file = String(url.searchParams.get('file') || '').trim();
    const queryDurationMs = Number(url.searchParams.get('durationMs')) || 0;
    if (file) {
      const key = trackKeyForTrack({ file });
      const bound = (key && trackBindings.get(key)) || trackBindings.findByPath(file);
      let proj = bound && bound.projectId ? projects.load(bound.projectId) : null;
      if (proj && projectOwnedByOtherFile(proj, file)) proj = null;
      if (!proj) {
        const song = findLibraryByPath(file);
        if (song && song.projectId) {
          const sp = projects.load(song.projectId);
          if (sp && !projectOwnedByOtherFile(sp, file)) proj = sp;
        }
      }
      if (proj && proj.timeline && Array.isArray(proj.timeline.segments) && proj.timeline.segments.length) {
        return json(res, 200, { ok: true, project: proj, score: 1, matchedBy: 'file', binding: bindingWithReady(bound, key) });
      }
      const hit = matchProject(projects.list(), {
        title: url.searchParams.get('title') || '',
        artist: url.searchParams.get('artist') || '',
        durationMs: queryDurationMs
      });
      if (!hit) return json(res, 200, { ok: true, project: null, score: 0, matchedBy: 'none' });
      const full = projects.load(hit.project.id);
      return json(res, 200, { ok: true, project: full, score: hit.score, matchedBy: 'title' });
    }
    const title = url.searchParams.get('title') || '';
    const artist = url.searchParams.get('artist') || '';
    const hit = matchProject(projects.list(), { title, artist, durationMs: queryDurationMs });
    if (!hit) {
      // 只有泛化标签（如 superdj 共用标题）才允许按现场时长做唯一绑定匹配；
      // 具体曲名必须由标题/艺人对上，禁止把《画心》按相近时长接到《大约在冬季》等别的工程。
      if (queryDurationMs > 0 && isGenericTrackTitle(title)) {
        const seen = new Set();
        const cands = [];
        for (const b of trackBindings.list()) {
          if (!b || !b.projectId || !b.durationMs || !durationsCompatible(queryDurationMs, b.durationMs)) continue;
          if (seen.has(b.projectId)) continue;
          const pj = projects.load(b.projectId);
          if (!pj || !pj.timeline || !Array.isArray(pj.timeline.segments) || !pj.timeline.segments.length) continue;
          seen.add(b.projectId);
          cands.push({ b, pj });
        }
        if (cands.length === 1) {
          const key = cands[0].b.trackKey || trackKeyForTrack(cands[0].b);
          return json(res, 200, { ok: true, project: cands[0].pj, score: 1, matchedBy: 'duration', binding: bindingWithReady(cands[0].b, key) });
        }
      }
      return json(res, 200, { ok: true, project: null, score: 0 });
    }
    const full = projects.load(hit.project.id);
    return json(res, 200, { ok: true, project: full, score: hit.score, matchedBy: 'title' });
  }

  const projMatch = /^\/api\/projects\/([a-f0-9-]{36})$/.exec(p);
  if (projMatch) {
    const id = projMatch[1];
    const proj = projects.load(id);
    if (!proj) return json(res, 404, { ok: false, error: '工程不存在' });
    if (req.method === 'GET') {
      registerAudio(proj.audioId, proj.audio);
      if (proj.audioId && proj.timeline) songs.set(proj.audioId, proj.timeline);
      const item = audioStore.get(proj.audioId);
      return json(res, 200, {
        ok: true, project: proj,
        audioUrl: item && item.remoteUrl ? item.remoteUrl : (proj.audioId ? `/api/audio/${proj.audioId}` : null),
        audioAvailable: !!item
      });
    }
    if (req.method === 'DELETE') {
      const purge = url.searchParams.get('audio') === '1';
      if (purge && proj && proj.audioId) recognitionCache.removeAudio(proj.audioId);
      projects.remove(id, purge);
      return json(res, 200, { ok: true });
    }
    return json(res, 405, { ok: false, error: '方法不允许' });
  }

  /* ---------- 现场快速改词：重建 token 后返回时间轴 ---------- */

  if (req.method === 'POST' && p === '/api/lyrics/edit') {
    try {
      const body = JSON.parse((await readBody(req, 4 * 1024 * 1024)).toString('utf8') || '{}');
      const timelineIn = body.timeline;
      const index = Number(body.index);
      const text = String(body.text == null ? '' : body.text).trim();
      if (!timelineIn || !Array.isArray(timelineIn.segments)) throw new Error('缺少时间轴');
      if (!Number.isInteger(index) || index < 0 || index >= timelineIn.segments.length) throw new Error('歌词行号无效');
      if (!text) throw new Error('歌词不能为空');
      const next = JSON.parse(JSON.stringify(timelineIn));
      next.segments[index].text = text.slice(0, 2000);
      const timeline = normalizeEdited(next);
      return json(res, 200, { ok: true, timeline });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  /* ---------- 参考歌词校准（参考歌词绑定音频 SHA-256，确认后落盘） ---------- */

  function audioShaOfProject(proj) {
    const audioId = proj.audioId;
    if (!audioId) return { error: '工程没有绑定音频，无法记录参考歌词' };
    const item = audioStore.get(audioId);
    const file = (item && item.path && fs.existsSync(item.path)) ? item.path : projects.findAudio(audioId);
    if (!file || !fs.existsSync(file)) return { error: '工程音频文件不存在，无法记录参考歌词' };
    const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    return { sha, audioId, file };
  }

  if (req.method === 'GET' && p === '/api/lyrics/reference') {
    const proj = projects.load(String(url.searchParams.get('projectId') || ''));
    if (!proj) return json(res, 404, { ok: false, error: '工程不存在' });
    const info = audioShaOfProject(proj);
    if (info.error) return json(res, 400, { ok: false, error: info.error });
    const reference = referenceStore.lookup(info.sha);
    const calibrated = !!(proj.meta && proj.meta.referenceCalibration);
    return json(res, 200, { ok: true, audioSha256: info.sha, reference, calibrated, calibration: proj.meta && proj.meta.referenceCalibration || null });
  }

  if (req.method === 'POST' && p === '/api/lyrics/reference/preview') {
    try {
      const body = JSON.parse((await readBody(req, 4 * 1024 * 1024)).toString('utf8') || '{}');
      const result = lyricReference.calibrateTimeline(body.timeline, String(body.text || ''), { threshold: body.threshold });
      return json(res, 200, { ok: true, ...result });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  if (req.method === 'POST' && p === '/api/lyrics/reference/calibrate') {
    try {
      const body = JSON.parse((await readBody(req, 4 * 1024 * 1024)).toString('utf8') || '{}');
      const proj = projects.load(String(body.projectId || ''));
      if (!proj) return json(res, 404, { ok: false, error: '工程不存在' });
      const info = audioShaOfProject(proj);
      if (info.error) return json(res, 400, { ok: false, error: info.error });
      let reference = referenceStore.lookup(info.sha);
      const text = typeof body.text === 'string' ? body.text : '';
      if (text.trim()) {
        if (body.confirmed !== true) {
          return json(res, 400, { ok: false, error: '请先确认这段参考歌词确实是当前这首歌的歌词（confirmed: true）' });
        }
        reference = referenceStore.save(info.sha, {
          text, confirmed: true, sourceIdentifier: body.sourceIdentifier || ('project:' + proj.name)
        });
      }
      if (!reference) return json(res, 404, { ok: false, error: '当前歌曲还没有已确认的参考歌词' });
      const result = lyricReference.calibrateTimeline(proj.timeline, reference.text, { threshold: body.threshold });
      const apply = body.apply !== false;
      if (apply) {
        const saved = projects.save({
          ...proj,
          timeline: result.timeline,
          meta: {
            ...(proj.meta || {}),
            referenceCalibration: {
              audioSha256: info.sha,
              referenceSha256: reference.referenceSha256,
              calibratedAt: Date.now(),
              stats: result.stats
            }
          }
        });
        if (proj.audioId) {
          songs.set(proj.audioId, saved.timeline);
          saveSubtitle(proj.audioId, saved.timeline);
        }
      }
      return json(res, 200, {
        ok: true, applied: apply, ...result, timeline: result.timeline,
        reference: { audioSha256: info.sha, referenceSha256: reference.referenceSha256, savedAt: reference.savedAt, lineCount: reference.text.split(/\r?\n/).filter(x => x.trim()).length }
      });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  /* ---------- 导入歌词文件（不花识别费） ---------- */

  if (req.method === 'POST' && p === '/api/lyrics/import') {
    const tmpDir = path.join(TMP, 'import-' + crypto.randomUUID());
    try {
      let parsed;
      try {
        parsed = await parseMultipartStream(req, {
          uploadDir: tmpDir,
          maxTotalBytes: 305 * 1024 * 1024,
          maxFileBytes: 300 * 1024 * 1024,
          maxFieldBytes: 16 * 1024
        });
      } catch (e) {
        return json(res, e.status || 400, { ok: false, error: e.message });
      }

      const a = parsed.files.find(x => x.field === 'audio');
      const l = parsed.files.find(x => x.field === 'lyrics');
      if (!a) return json(res, 400, { ok: false, error: '缺少音频文件' });
      if (!l) return json(res, 400, { ok: false, error: '缺少歌词文件（LRC / SRT / ASS / VTT / JSON）' });
      if (l.size > 5 * 1024 * 1024) {
        return json(res, 400, { ok: false, error: '歌词文件过大（上限 5MB）' });
      }

      const ff = audio.locate(config.readConfig().app);
      if (!ff.ffprobe) return json(res, 400, { ok: false, error: '找不到 ffprobe' });

      const ext = (path.extname(a.filename || '') || '.mp3').toLowerCase();
      const audioId = crypto.randomUUID();
      const audioPath = path.join(projects.AUDIO_DIR, audioId + ext);
      fs.copyFileSync(a.path, audioPath);

      let info;
      try { info = await audio.probeDuration(ff.ffprobe, audioPath); }
      catch (e) {
        fs.unlink(audioPath, () => {});
        return json(res, 400, { ok: false, error: '音频无法读取：' + e.message });
      }
      if (info.duration > 90 * 60 + 1) {
        fs.unlink(audioPath, () => {});
        return json(res, 400, {
          ok: false,
          error: `单曲超过 90 分钟上限（当前约 ${Math.round(info.duration / 60)} 分钟）`
        });
      }

      const lyricsText = fs.readFileSync(l.path, 'utf8').replace(/^\uFEFF/, '');
      const r = lyricsParse.parse(lyricsText, path.extname(l.filename || '').replace('.', ''));
      if (!r.segments.length) {
        fs.unlink(audioPath, () => {});
        return json(res, 400, {
          ok: false,
          error: `没有从 ${path.extname(l.filename || '') || '文件'} 里解析出歌词（支持 LRC / SRT / ASS / VTT / JSON）`
        });
      }

      const timeline = buildTimeline(
        { lines: r.segments.map(s => ({
          start: s.startMs / 1000, end: s.endMs / 1000, text: s.text,
          ...(Array.isArray(s.words) && s.words.length ? { words: s.words } : {})
        })) },
        { durationMs: Math.round(info.duration * 1000) }
      );
      audioStore.set(audioId, {
        path: audioPath,
        mime: AUDIO_MIME[ext] || 'application/octet-stream',
        name: a.filename,
        durationMs: timeline.durationMs
      });
      songs.set(audioId, timeline);
      saveSubtitle(audioId, timeline);

      const proj = projects.save({
        audioId,
        name: (r.meta && r.meta.title) || String(a.filename || '未命名').replace(/\.[^.]+$/, ''),
        audio: { name: a.filename, mime: AUDIO_MIME[ext], durationMs: timeline.durationMs },
        timeline,
        source: 'import'
      });

      return json(res, 200, {
        ok: true, audioId, projectId: proj.id,
        format: r.format,
        lineCount: timeline.lineCount,
        tokenCount: timeline.tokenCount,
        durationMs: timeline.durationMs,
        audioUrl: `/api/audio/${audioId}`,
        subtitlesUrl: `/api/subtitles/${audioId}`,
        meta: r.meta,
        timeline
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  if (req.method === 'GET' && p === '/api/asr') {
    return json(res, 200, {
      ok: true, managed: true, selectable: false,
      service: '识别服务由服务端统一提供',
      languages: ['zh', 'en', 'yue', 'mixed']
    });
  }

  if (req.method === 'POST' && p === '/api/asr') {
    return json(res, 403, { ok: false, code: 'managed-asr',
      error: '识别服务由服务端统一提供，不能在这里更换识别服务或填写密钥' });
  }

  if (req.method === 'POST' && p === '/api/asr/test') {
    return json(res, 403, { ok: false, code: 'managed-asr',
      error: '识别服务由服务端统一检测，客户端不能直连或配置供应商' });
  }

  // 用户只能选择任务（文件 / 链接 / 补识别），不能选择服务商、模型或填密钥。
  if (req.method === 'GET' && p === '/api/recognition/service') {
    return json(res, 200, { ok: true, managed: true, selectable: false,
      service: '识别服务由服务端统一提供' });
  }
  if (req.method === 'POST' && p === '/api/recognition/tasks') {
    try {
      const b = JSON.parse((await readBody(req, 1024 * 1024)).toString('utf8') || '{}');
      const keys = Object.keys(b || {});
      if (keys.some(k => !['audioPath', 'libraryId', 'name', 'language', 'url', 'clientKey'].includes(k))) {
        return json(res, 400, { ok:false, code:'invalid-recognition-request', error:'该识别参数不受支持' });
      }
      if (b.language !== undefined && !['zh','en','yue','mixed'].includes(b.language)) {
        return json(res, 400, { ok:false, code:'invalid-recognition-request', error:'识别语言无效' });
      }
      const sourceCount = [b.audioPath, b.url, b.libraryId].filter(Boolean).length;
      if (sourceCount !== 1) return json(res, 400, { ok:false, code:'invalid-recognition-request', error:'请提供上传的音频id、曲库歌曲或一个在线链接' });
      if (b.url && (typeof b.url !== 'string' || b.url.length > 4096 || !/^https?:\/\//i.test(b.url))) {
        return json(res, 400, { ok:false, code:'bad-url', error:'在线音频链接必须是 http(s) 地址' });
      }
      if (b.clientKey !== undefined && !/^[a-zA-Z0-9._:-]{12,96}$/.test(String(b.clientKey))) return json(res, 400, { ok:false, code:'invalid-client-key', error:'提交编号无效' });
      // 本机仅接受已上传换来的不透明 audioId，不接受客户端传任意路径；曲库歌曲只接受曲库 id。
      let audioPath = '';
      let audioId = '';
      let libraryId = '';
      let name = b.name || '';
      if (b.libraryId) {
        const song = library.get(String(b.libraryId));
        if (!song || !song.path) return json(res, 400, { ok:false, code:'unknown-song', error:'歌曲不存在，请刷新曲库后重试' });
        let okFile = false;
        try { okFile = fs.statSync(song.path).isFile(); } catch {}
        if (!okFile) return json(res, 400, { ok:false, code:'song-file-missing', error:'找不到这首歌的音频文件：' + song.path });
        const ext = path.extname(song.path).toLowerCase();
        if (!AUDIO_MIME[ext]) return json(res, 400, { ok:false, code:'bad-type', error:'不支持该音频格式' });
        // 未登录时先拒绝，避免把音频复制进缓存目录
        if (!cloud.readSession()) return json(res, 401, { ok:false, code:'login-required', error:'请先登录云端账号后再识别' });
        const staged = stageLocalAudioForTask(song.path, song.name);
        audioPath = staged.keepPath;
        audioId = staged.audioId;
        libraryId = song.id;
        name = song.name || name || '歌曲';
      } else if (b.audioPath) {
        if (!/^[a-f0-9-]{36}$/.test(String(b.audioPath))) return json(res, 400, { ok:false, code:'unknown-audio', error:'请先选择歌曲，再开始识别' });
        const item = audioStore.get(b.audioPath);
        if (!item || !item.path || !fs.existsSync(item.path)) return json(res, 400, { ok:false, code:'unknown-audio', error:'请先选择歌曲，再开始识别' });
        audioPath = item.path;
        audioId = b.audioPath;
        name = name || item.name;
      }
      if (audioPath) {
        const run = await runSyncRecognitionTask({
          srcPath: audioPath, name: name || '音频', language: b.language || 'zh',
          libraryId, source: libraryId ? 'library' : 'upload', audioId
        });
        if (!run.ok) {
          return json(res, run.status || 400, {
            ok: false, code: run.code || 'recognition-failed', error: run.error || '识别未完成',
            task: { id: 'rec_' + crypto.randomBytes(12).toString('hex'), status: 'failed',
              error: run.error || '识别未完成', errorCode: run.code || 'recognition-failed', error_code: run.code || 'recognition-failed' }
          });
        }
        return json(res, 200, { ok: true, task: run.task });
      }
      const task = await managedRecognition().enqueue({ url: b.url, language: b.language, name: name || '在线音频', clientKey: b.clientKey });
      return json(res, 200, { ok:true, task });
    } catch (e) {
      return json(res, e.status || 400, { ok:false, code:e.code || null, error:e.message });
    }
  }
  const recognitionTask = /^\/api\/recognition\/tasks\/(rec_[a-f0-9]{24})$/.exec(p);
  if (req.method === 'GET' && recognitionTask) {
    try {
      let task = await managedRecognition().get(recognitionTask[1]);
      if (task && task.status === 'failed' && task.libraryId) {
        const song = library.get(task.libraryId);
        if (song && song.status !== 'recognized') {
          try { library.update(song.id, { status: 'error', lastError: String(task.error || task.message || '识别失败').slice(0, 300) }); } catch {}
        }
      }
      // 完成后的本地落盘统一由 finalizeRecognitionTask 负责（上传音频 / 曲库歌曲 / 重启后重查）。
      task = await finalizeRecognitionTask(task);
      return json(res, 200, { ok:true, task });
    } catch (e) { return json(res, e.status || 400, { ok:false, code:e.code || null, error:e.message }); }
  }
  if (req.method === 'POST' && p === '/api/recognition/uploads') {
    const tmpPrompt = path.join(TMP, 'audio-upload-' + crypto.randomUUID());
    fs.mkdirSync(tmpPrompt, { recursive: true });
    try {
      let parsed;
      try { parsed = await parseMultipartStream(req, { uploadDir: tmpPrompt, maxTotalBytes: 300 * 1024 * 1024 + 1024 * 1024,
        maxFileBytes: 300 * 1024 * 1024, maxFieldBytes: 16 * 1024 }); }
      catch (e) { return json(res, e.status || 400, { ok:false, code:'invalid-upload', error:e.message }); }
      const f = parsed.files.length === 1 ? parsed.files[0] : null;
      if (!f || f.field !== 'file' || !f.path || !f.size) return json(res, 400, { ok:false, code:'invalid-upload', error:'请选择一个音频文件' });
      const name = path.basename(String(f.filename || 'audio')).slice(0,160);
      const ext = path.extname(name).toLowerCase();
      if (!AUDIO_MIME[ext]) return json(res, 400, { ok:false, code:'bad-type', error:'不支持该音频格式' });
      const audioId = crypto.randomUUID();
      const keepPath = path.join(config.DATA_DIR, 'audio', audioId + ext);
      fs.mkdirSync(path.dirname(keepPath), { recursive: true });
      fs.copyFileSync(f.path, keepPath);
      audioStore.set(audioId, { path:keepPath, mime:AUDIO_MIME[ext], name, durationMs:0 });
      return json(res, 200, { ok:true, audioId, name });
    } finally { try { fs.rmSync(tmpPrompt, { recursive:true, force:true }); } catch {} }
  }
  /* ---------- 兼容旧同步识别入口：内部全部走统一识别任务，不再直连任何供应商 ---------- */
  if (req.method === 'POST' && p === '/api/recognize-url') {
    try {
      if (!cloud.readSession()) return json(res, 401, { ok: false, code: 'login-required', error: '请先登录云端账号后再识别' });
      let body = {};
      try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch {}
      const targetUrl = String(body.url || '').trim();
      if (!targetUrl) return json(res, 400, { ok: false, error: '请填写在线音频链接' });
      if (targetUrl.length > 4096 || !/^https?:\/\//i.test(targetUrl)) return json(res, 400, { ok: false, code: 'bad-url', error: '在线音频链接必须是 http(s) 地址' });
      const name = targetUrl.split('/').pop().split('?')[0] || '在线音频';
      const audioId = crypto.randomUUID();
      audioStore.set(audioId, { path: null, remoteUrl: targetUrl, mime: 'audio/mpeg', name, durationMs: 0 });
      const task = await managedRecognition().enqueue({ url: targetUrl, audioId, name, language: 'zh' });
      const done = await waitForRecognitionTask(task.id);
      const timeline = done && done.result && done.result.timeline;
      if (!timeline || !Array.isArray(timeline.segments) || !timeline.segments.length) {
        const msg = (done && (done.error || done.message)) || '识别未完成，可重试';
        return json(res, 400, { ok: false, code: (done && done.errorCode) || 'recognition-failed', error: msg });
      }
      const cost = Number(done.billed_minutes) || Number(done.result.credits && done.result.credits.cost) || 0;
      let acct = null; try { acct = await cloudAccountSummary(0); } catch {}
      return json(res, 200, {
        ok: true, ...done.result, timeline, audioId, audioUrl: targetUrl,
        subtitlesUrl: `/api/subtitles/${audioId}`, remote: true,
        cached: !!(done.cached || done.result.cached),
        ...(cost ? { credits: { cost, ...(acct && acct.credits != null ? { balance: Number(acct.credits) || 0 } : {}) } } : {}),
        ...(acct ? { account: acct } : {}),
        source: { name: targetUrl, remote: true }
      });
    } catch (e) {
      return json(res, e.status || 400, { ok: false, code: e.code || null, error: e.message });
    }
  }
  if (req.method === 'POST' && p === '/api/recognize') {
    const tmpDir = path.join(TMP, 'legacy-recognize-' + crypto.randomUUID());
    fs.mkdirSync(tmpDir, { recursive: true });
    try {
      if (!cloud.readSession()) return json(res, 401, { ok: false, code: 'login-required', error: '请先登录云端账号后再识别' });
      let parsed;
      try {
        parsed = await parseMultipartStream(req, { uploadDir: tmpDir, maxTotalBytes: MAX_UPLOAD + 2 * 1024 * 1024,
          maxFileBytes: MAX_UPLOAD, maxFieldBytes: 16 * 1024 });
      } catch (e) { return json(res, e.status || 400, { ok: false, code: 'invalid-upload', error: e.message }); }
      const f = parsed.files.find(x => x.field === 'file') || parsed.files[0];
      if (!f || !f.path || !f.size) return json(res, 400, { ok: false, code: 'invalid-upload', error: '请选择一个音频文件' });
      const name = path.basename(String(f.filename || 'audio')).slice(0, 160);
      const ext = path.extname(name).toLowerCase();
      if (!AUDIO_MIME[ext]) return json(res, 400, { ok: false, code: 'bad-type', error: '不支持该音频格式' });
      const staged = stageLocalAudioForTask(f.path, name);
      const task = await managedRecognition().enqueue({ audioPath: staged.keepPath, audioId: staged.audioId, name, language: 'zh' });
      const done = await waitForRecognitionTask(task.id);
      const timeline = done && done.result && done.result.timeline;
      if (!timeline || !Array.isArray(timeline.segments) || !timeline.segments.length) {
        const msg = (done && (done.error || done.message)) || '识别未完成，可重试';
        return json(res, 400, { ok: false, code: (done && done.errorCode) || 'recognition-failed', error: msg });
      }
      const audioId = done.result.audioId || staged.audioId;
      const cost = Number(done.billed_minutes) || Number(done.result.credits && done.result.credits.cost) || 0;
      let acct = null; try { acct = await cloudAccountSummary(0); } catch {}
      return json(res, 200, {
        ok: true, ...done.result, timeline, audioId,
        audioUrl: `/api/audio/${audioId}`, subtitlesUrl: `/api/subtitles/${audioId}`,
        cached: !!(done.cached || done.result.cached),
        ...(cost ? { credits: { cost, ...(acct && acct.credits != null ? { balance: Number(acct.credits) || 0 } : {}) } } : {}),
        ...(acct ? { account: acct } : {}),
        source: { name, size: f.size }
      });
    } catch (e) {
      return json(res, e.status || 400, { ok: false, code: e.code || null, error: e.message });
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
  }
  /* ---------- 局部补识别：切出选中片段走统一识别任务，再把结果合并回原时间轴 ---------- */
  if (req.method === 'POST' && (p === '/api/recognition/partial' || p === '/api/recognize/partial')) {
    let tmpDir = '';
    try {
      if (!cloud.readSession()) return json(res, 401, { ok: false, code: 'login-required', error: '请先登录云端账号后再识别' });
      let body = {};
      try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch {}
      const rawId = String(body.audioId || body.projectId || body.id || '');
      let proj = null;
      if (/^[a-f0-9-]{36}$/.test(rawId)) proj = projects.load(rawId) || findProjectForAudio(rawId);
      if (!proj && body.projectId && /^[a-f0-9-]{36}$/.test(String(body.projectId))) proj = projects.load(String(body.projectId));
      const audioId = (proj && proj.audioId) || rawId;
      if (!/^[a-f0-9-]{36}$/.test(audioId)) return json(res, 400, { ok: false, error: '请先识别或打开一首歌曲' });
      registerAudio(audioId);
      const item = audioStore.get(audioId);
      const baseTimeline = (proj && proj.timeline) || songs.get(audioId) || loadSubtitle(audioId);
      if (!item || !item.path || !fs.existsSync(item.path)) {
        return json(res, 400, { ok: false, code: 'no-audio', error: '找不到歌曲音频，请重新识别整首' });
      }
      if (!baseTimeline || !Array.isArray(baseTimeline.segments) || !baseTimeline.segments.length) {
        return json(res, 400, { ok: false, code: 'no-timeline', error: '还没有歌词时间轴' });
      }
      const totalMs = Math.max(1, Number(baseTimeline.durationMs) || Number(item.durationMs) || 0);
      const startMs = Math.max(0, Math.round(Number(body.startMs)));
      const endMs = Math.min(totalMs, Math.round(Number(body.endMs)));
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs - startMs < 800) {
        return json(res, 400, { ok: false, error: '补识别范围太短（至少 0.8 秒）' });
      }
      const cfg = config.readConfig();
      const ff = audio.locate(cfg.app);
      if (!ff.ffmpeg) return json(res, 400, { ok: false, error: '找不到 ffmpeg，无法截取补识别片段' });
      tmpDir = path.join(TMP, 'partial-' + crypto.randomUUID());
      fs.mkdirSync(tmpDir, { recursive: true });
      const slice = path.join(tmpDir, 'slice.mp3');
      // 由 ffmpeg 输出到管道、Node 写盘：避免部分 Windows 环境下 ffmpeg 直接写 AppData 临时目录被拒
      await new Promise((resolve, reject) => {
        execFile(ff.ffmpeg, [
          '-y', '-hide_banner', '-nostdin', '-v', 'error',
          '-i', item.path,
          '-ss', String(startMs / 1000), '-t', String((endMs - startMs) / 1000),
          '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '64k',
          '-f', 'mp3', 'pipe:1'
        ], { windowsHide: true, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024, timeout: 10 * 60 * 1000 }, (err, stdout, stderr) => {
          if (err) reject(new Error('截取音频失败：' + String(stderr || err.message).slice(-500)));
          else if (!stdout || !stdout.length) reject(new Error('截取音频失败：没有输出音频数据'));
          else { fs.writeFileSync(slice, stdout); resolve(); }
        });
      });
      if (!fs.existsSync(slice) || !fs.statSync(slice).size) return json(res, 400, { ok: false, error: '截取音频失败，原歌词已保留' });
      const label = `${item.name || audioId}#${Math.round(startMs / 1000)}-${Math.round(endMs / 1000)}`;
      const out = await recognizeSource({ srcPath: slice, origName: label, ext: 'mp3', reuse: false, source: 'partial', keepAudio: false });
      if (!out || out.status !== 200 || !out.body || !out.body.ok) {
        const body = (out && out.body) || {};
        return json(res, out && out.status !== 200 ? out.status : 400, {
          ok: false, code: body.code || 'recognition-failed', error: body.error || '这一段补识别未完成，原歌词已保留'
        });
      }
      const rel = out.body.timeline;
      if (!rel || !Array.isArray(rel.segments) || !rel.segments.length) {
        return json(res, 400, { ok: false, error: '这一段没有识别出歌词，原歌词已保留' });
      }
      const raw = {
        cached: !!out.body.cached,
        billed_minutes: Number(out.body.credits && out.body.credits.cost) || 0
      };
      const wordsOf = (seg, tokens, offsetMs = 0) => (Array.isArray(seg.tokenIds) ? seg.tokenIds : [])
        .map(id => tokens[id]).filter(Boolean)
        .map(t => ({ text: t.text, start: (Number(t.startMs) + offsetMs) / 1000, end: (Number(t.endMs) + offsetMs) / 1000 }));
      const wordsAny = (seg, tokens, offsetMs = 0) => {
        const w = wordsOf(seg, tokens, offsetMs);
        if (w.length) return w;
        if (!Array.isArray(seg.words)) return [];
        return seg.words.map(x => Number.isFinite(Number(x.start))
          ? { text: x.text, start: Number(x.start), end: Number(x.end) }
          : { text: x.text, start: (Number(x.startMs) || 0) / 1000, end: (Number(x.endMs) || 0) / 1000 });
      };
      const lines = baseTimeline.segments
        .filter(s => Number(s.endMs) <= startMs || Number(s.startMs) >= endMs)
        .map(s => ({
          start: Number(s.startMs) / 1000, end: Number(s.endMs) / 1000, text: s.text,
          ...(wordsAny(s, baseTimeline.tokens || []).length ? { words: wordsAny(s, baseTimeline.tokens || []) } : {})
        }));
      for (const s of rel.segments) {
        lines.push({
          start: (Number(s.startMs) + startMs) / 1000,
          end: (Number(s.endMs) + startMs) / 1000,
          text: s.text,
          ...(wordsAny(s, rel.tokens || [], startMs).length ? { words: wordsAny(s, rel.tokens || [], startMs) } : {})
        });
      }
      const merged = buildTimeline({ lines }, { durationMs: totalMs });
      songs.set(audioId, merged);
      saveSubtitle(audioId, merged);
      let savedProject = null;
      if (proj) {
        try {
          savedProject = projects.save({
            id: proj.id,
            name: proj.name,
            audioId: proj.audioId || audioId,
            audio: proj.audio || {},
            timeline: merged,
            backgroundClips: Array.isArray(proj.backgroundClips) ? proj.backgroundClips : [],
            style: proj.style || null,
            source: proj.source || 'asr',
            meta: proj.meta || {}
          });
          registerVerifiedProject(savedProject);
          if (savedProject.audioId) songs.set(savedProject.audioId, merged);
        } catch (e) { console.warn('[partial] 工程保存失败：', e.message); }
      }
      const cost = Number(raw.billed_minutes) || Number(raw.result.credits && raw.result.credits.cost) || 0;
      let acct = null; try { acct = await cloudAccountSummary(0); } catch {}
      return json(res, 200, {
        ok: true, timeline: merged, cost, projectId: (savedProject && savedProject.id) || (proj && proj.id) || '',
        ...(cost ? { credits: { cost, ...(acct && acct.credits != null ? { balance: Number(acct.credits) || 0 } : {}) } } : {}),
        ...(acct ? { account: acct } : {}),
        range: { startMs, endMs }, lineCount: rel.segments.length,
        cached: !!raw.cached
      });
    } catch (e) {
      return json(res, e.status || 400, { ok: false, code: e.code || null, error: e.message });
    } finally {
      if (tmpDir) { try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {} }
    }
  }

  if (req.method === 'GET' && p === '/api/orders') {
    // 礼物 / 点歌支付单不在 ys_order_ext 中，需把主播收入明细同步映射为订单，避免订单页只显示收入卡片却无对应订单
    const interactionToOrder = (it, fromCloud) => {
      const kind = String(it && it.kind || '');
      if (kind !== 'gift' && kind !== 'song') return null;
      const isSong = kind === 'song';
      const payAmount = Number(it.payAmount != null ? it.payAmount : it.amount) || 0;
      const hostAmount = Number(it.hostAmount != null ? it.hostAmount : it.djShare) || 0;
      const platformShare = Number(it.platformShare != null ? it.platformShare : it.platformAmount) || 0;
      const rawId = String(it.id != null ? it.id : (it.refId || it.key || ''));
      const refId = rawId.replace(/^(gift|song):/i, '') || rawId;
      const count = Math.max(1, Number(it.count) || 1);
      const title = String(it.name || (isSong ? '点歌' : '礼物'));
      const sender = String(it.sender || '现场观众');
      const orderNo = String(it.orderNum || it.order_no || it.orderNo || '');
      return {
        id: (isSong ? '点歌 #' : '礼物 #') + refId,
        orderNo,
        category: isSong ? '点歌' : '礼物',
        type: isSong ? 'event_song' : 'event_gift',
        note: (isSong ? '点歌 · ' : '礼物 · ') + title + (!isSong && count > 1 ? ' ×' + count : '') + ' · ' + sender,
        amount: payAmount,
        unit: '元',
        payAmount,
        payAmountText: '支付金额 ¥' + payAmount.toFixed(2),
        receivedText: '实际到账 ¥' + hostAmount.toFixed(2) + (platformShare > 0 ? '（平台抽成 ¥' + platformShare.toFixed(2) + '）' : ''),
        balance: 0,
        at: Number(it.at) || 0,
        status: '已支付',
        cloud: !!fromCloud
      };
    };
    if (cloudReady()) {
      try {
        const [orderRes, logRes, incomeRes] = await Promise.all([
          cloud.request('GET', 'yinshu/order/index'),
          cloud.request('GET', 'yinshu/credit/log', { query: { limit: 100 } }).catch(() => null),
          cloud.request('GET', 'yinshu/event/host/income', { query: { limit: 200 } }).catch(() => null)
        ]);
        const list = Array.isArray(orderRes && orderRes.list) ? orderRes.list : [];
        const items = list.map(o => {
          const meta = o.meta && typeof o.meta === 'object' ? o.meta : {};
          const isRecharge = o.biz_type === 'credit' || o.biz_type === 'recharge';
          const category = isRecharge ? '充值' : o.biz_type === 'cast' ? '投屏设备' : o.biz_type === 'material' ? '素材' : '其他';
          const stMap = { pending: '待支付', paid: '已支付', fulfilled: '已完成', cancelled: '已取消' };
          const credits = Number(meta.credits) || ((Number(meta.base_credits) || 0) + (Number(meta.bonus_credits) || 0));
          let receivedText = '';
          if (isRecharge) {
            receivedText = credits > 0 ? (credits + ' 积分') : '';
          } else if (o.biz_type === 'cast') {
            const days = Number(meta.days) || 0;
            const parts = [];
            if (days > 0) parts.push(days + ' 天投屏授权');
            if (credits > 0) parts.push('积分抵扣 ' + credits);
            receivedText = parts.join(' · ');
          } else if (o.biz_type === 'material') {
            receivedText = '素材使用权益';
          }
          const payAmount = Number(o.amount) || 0;
          const payAmountText = payAmount > 0 ? ('支付金额 ¥' + payAmount.toFixed(2)) : (credits > 0 ? ('积分抵扣 ' + credits) : '');
          return {
            id: o.order_num || String(o.id || ''),
            orderNo: o.order_num || '',
            category,
            type: o.biz_type || '',
            note: meta.title || (isRecharge ? '积分充值' : (o.biz_id || '')),
            amount: isRecharge ? (Number(o.amount) || 0) : -(credits || (Number(o.amount) || 0)),
            unit: isRecharge ? '元' : '积分',
            payAmount,
            payAmountText,
            receivedText,
            balance: 0,
            at: (Number(o.created_at) || 0) * 1000,
            status: stMap[o.status] || o.status || '已完成',
            cloud: true
          };
        });
        // 合并云端积分流水：识别结算 / 消费 / 退款等，解决订单管理只有充值、看不到识别消费的问题
        const rawLogs = Array.isArray(logRes && logRes.list) ? logRes.list : [];
        const freezeByRef = new Map();
        for (const l of rawLogs) {
          if (l && l.type === 'freeze' && l.ref_no) freezeByRef.set(String(l.ref_no), l);
        }
        const creditItems = [];
        for (const l of rawLogs) {
          if (!l) continue;
          const t = String(l.type || '');
          const ref = String(l.ref_no || '');
          const amt = Number(l.amount) || 0;
          const bal = Number(l.balance) || 0;
          const at = Number(l.at) || 0;
          const rawNote = String(l.note || '').trim();
          let category = '消费';
          let note = rawNote || '积分消费';
          let shown = amt;
          let type = t;
          if (t === 'settle') {
            // 结算流水本身只写“识别成功结算”，优先用同单号冻结记录里的歌曲名
            const fr = freezeByRef.get(ref);
            const frNote = fr ? String(fr.note || '').trim() : '';
            if (frNote) note = frNote.replace(/^批量识别/, '识别');
            else if (/^识别成功(结算)?$/.test(note)) note = '歌曲识别';
            const cost = Math.abs(amt) || Math.abs(Number(fr && fr.amount) || 0);
            category = '识别消费';
            type = 'recognize';
            shown = cost > 0 ? -cost : 0;
          } else if (t === 'consume') {
            category = /识别|缓存/.test(note) ? '识别消费' : '消费';
            shown = -Math.abs(amt);
          } else if (t === 'refund') {
            category = '消费';
            shown = Math.abs(amt);
          } else if (t === 'adjust') {
            category = amt >= 0 ? '赠送' : '消费';
            shown = amt;
          } else {
            // freeze / unfreeze 是识别计费的中间状态，与 settle/release 重复，不单独列为订单
            continue;
          }
          creditItems.push({
            id: 'credit-' + String(l.id || (ref + ':' + at)),
            orderNo: ref || ('CL' + String(l.id || '')),
            category, type, note,
            amount: shown, balance: bal, at,
            unit: '积分', status: '已完成', cloud: true
          });
        }
        const interactionItems = (Array.isArray(incomeRes && incomeRes.items) ? incomeRes.items : [])
          .map(it => interactionToOrder(it, true)).filter(Boolean);
        const merged = items.concat(creditItems, interactionItems).sort((a, b) => (b.at || 0) - (a.at || 0));
        const acc = cloud.status().account || {};
        return json(res, 200, {
          ok: true, orders: merged, source: 'cloud',
          summary: { balance: Number(acc.credits) || 0, totalRecharged: Number(acc.totalRecharged) || 0, totalSpent: Number(acc.totalSpent) || 0, count: merged.length, recognizeCount: Number(acc.recognizeCount) || 0 }
        });
      } catch (e) {
        if (e.code === 401 || e.code === 402) return cloudError(res, e);
        // 云端临时不可达时回退本地只读记录
      }
    }
    const a = account.read();
    const items = (a.ledger || []).map((x, idx) => {
      const note = x.note || '';
      let category = '其他';
      if (x.type === 'recharge') category = '充值';
      else if (x.type === 'purchase' || /无线投屏|素材|购买/.test(note)) category = '消费';
      else if (/识别|缓存/.test(note) || ['recognize', 'cached'].includes(x.type)) category = '识别消费';
      else if (x.type === 'welcome') category = '赠送';
      return {
        id: x.id, orderNo: 'YS' + String(x.at || 0).toString(36).toUpperCase().slice(-8) + String(idx + 1).padStart(2, '0'),
        category, type: x.type, note, amount: Number(x.amount) || 0,
        balance: Number(x.balance) || 0, at: x.at, status: '已完成'
      };
    });
    const localInteractionItems = readInteractionIncome().map(it => interactionToOrder(it, false)).filter(Boolean);
    const allItems = items.concat(localInteractionItems).sort((a, b) => (b.at || 0) - (a.at || 0));
    return json(res, 200, { ok: true, orders: allItems, summary: { balance: a.credits, totalRecharged: a.totalRecharged || 0, totalSpent: a.totalSpent || 0, count: allItems.length } });
  }

  if (req.method === 'GET' && p === '/api/feedback') {
    if (cloudReady()) {
      try {
        const d = await cloud.request('GET', 'yinshu/feedback/index');
        const items = (Array.isArray(d.list) ? d.list : []).map(f => ({
          id: String(f.id), type: '功能建议', title: '', content: f.content || '', contact: f.contact || '',
          reply: f.reply || '', status: f.status === 1 ? '已回复' : f.status === 2 ? '已关闭' : '已收到',
          createdAt: (Number(f.created_at) || 0) * 1000, cloud: true
        }));
        return json(res, 200, { ok: true, items, types: feedbackStore.TYPES, source: 'cloud' });
      } catch (e) {
        if (e.code === 401 || e.code === 402) return cloudError(res, e);
      }
    }
    return json(res, 200, { ok: true, items: feedbackStore.list(), types: feedbackStore.TYPES });
  }

  if (req.method === 'POST' && p === '/api/feedback') {
    if (cloudReady()) {
      try {
        const body = JSON.parse((await readBody(req, 512 * 1024)).toString('utf8') || '{}');
        const title = String(body.title || '').slice(0, 80);
        const content = (title ? '【' + title + '】\n' : '') + String(body.content || '').slice(0, 1800);
        const d = await cloud.request('POST', 'yinshu/feedback/save', { body: { content, contact: body.contact || '' } });
        const f = d.item || {};
        const item = { id: String(f.id || ''), type: body.type || '功能建议', title, content: String(body.content || ''), contact: body.contact || '', status: '已收到', createdAt: (Number(f.created_at) || Date.now() / 1000) * 1000, cloud: true };
        return json(res, 200, { ok: true, item, items: [item], source: 'cloud' });
      } catch (e) {
        return cloudError(res, e);
      }
    }
    try {
      const body = JSON.parse((await readBody(req, 512 * 1024)).toString('utf8') || '{}');
      const item = feedbackStore.add(body);
      return json(res, 200, { ok: true, item, items: feedbackStore.list() });
    } catch (e) { return json(res, 400, { ok: false, error: e.message }); }
  }

    /* ── 导出日志云端代理 ── */
    if (req.method === 'GET' && p === '/api/export-logs') {
      if (!cloudReady()) return json(res, 200, { ok: true, items: [], source: 'local' });
      try {
        const d = await cloud.request('GET', 'yinshu/log/index');
        return json(res, 200, { ok: true, source: 'cloud', items: Array.isArray(d.list) ? d.list : [] });
      } catch (e) { return cloudError(res, e); }
    }
    if (req.method === 'POST' && p === '/api/export-logs') {
      if (!cloudReady()) return json(res, 200, { ok: true, saved: false, source: 'local' });
      try {
        const body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
        const d = await cloud.request('POST', 'yinshu/log/save', { body: {
          device_uuid: body.deviceUuid || body.deviceId || cloud.readConfig().deviceUuid,
          project_name: body.projectName || body.project_name || '',
          mode: body.mode || 'mp4', status: body.status || 'done', meta: body.meta || {}
        } });
        return json(res, 200, { ok: true, source: 'cloud', item: d.item || null });
      } catch (e) { return cloudError(res, e); }
    }

    /* ── 云端服务接入（bendi.com）──────────────────────────────────── */
    // 页面不需要知道服务地址 / 租户编号 / 设备标识：统一在响应层剥离，避免任何页面暴露后台信息
    const publicCloudStatus = (st) => {
      const c = Object.assign({}, st || {});
      delete c.baseUrl; delete c.aid; delete c.deviceUuid; delete c.deviceName;
      return c;
    };
    const publicCloudConfig = (cfg) => {
      const c = Object.assign({}, cfg || {});
      delete c.baseUrl; delete c.aid; delete c.deviceUuid; delete c.deviceName;
      return c;
    };
    if (req.method === 'GET' && p === '/api/cloud/status') {
      try {
        const refresh = url.searchParams.get('refresh') === '1';
        const st = await cloud.getStatus(refresh);
        return json(res, 200, { ok: true, cloud: publicCloudStatus(st) });
      } catch (e) { return cloudError(res, e); }
    }

    if (req.method === 'GET' && p === '/api/cloud/config') {
      return json(res, 200, { ok: true, config: publicCloudConfig(cloud.readConfig()) });
    }

    if (req.method === 'POST' && p === '/api/cloud/config') {
      try {
        const body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
        const cfg = cloud.writeConfig(body);
        return json(res, 200, { ok: true, config: publicCloudConfig(cfg) });
      } catch (e) { return json(res, 400, { ok: false, error: e.message }); }
    }

    if (req.method === 'POST' && p === '/api/cloud/login') {
      try {
        const body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
        const r = await cloud.login(body.username, body.password);
        const st = await cloud.getStatus(true);
        let materialsSync = null;
        try { materialsSync = await syncMaterialsFromCloud(); } catch (e) { /* 素材同步失败不阻塞登录 */ }
        return json(res, 200, { ok: true, cloud: publicCloudStatus(st), account: r.account, materialsSync });
      } catch (e) { return cloudError(res, e); }
    }

    if (req.method === 'GET' && p === '/api/invite/public') {
      try {
        const cfg = cloud.readConfig();
        const d = await cloud.request('GET', 'yinshu/config/index', {
          token: null, needAid: false, query: { aid: cfg.aid || undefined }, timeoutMs: 8000
        });
        const c = (d && d.config) || {};
        return json(res, 200, {
          ok: true,
          customer_qrcode: String(c.invite_customer_qrcode || ''),
          customer_hint: String(c.invite_customer_hint || '没有邀请码？请扫码添加音术 Super DJ Mix 客服获取邀请码'),
          reward_rate: Number(c.invite_reward_rate) || 0
        });
      } catch (e) {
        return json(res, 200, {
          ok: true, customer_qrcode: '', reward_rate: 0,
          customer_hint: '没有邀请码？请联系音术 Super DJ Mix 客服获取邀请码',
          warning: (e && e.message) || '客服二维码读取失败'
        });
      }
    }

    if (req.method === 'POST' && p === '/api/cloud/register') {
      try {
        const body = JSON.parse((await readBody(req, 64 * 1024)).toString('utf8') || '{}');
        const r = await cloud.register(body);
        const st = await cloud.getStatus(true);
        let materialsSync = null;
        try { materialsSync = await syncMaterialsFromCloud(); } catch (e) { /* 素材同步失败不阻塞注册 */ }
        return json(res, 200, {
          ok: true, cloud: publicCloudStatus(st), account: r.account,
          invite_code: r.invite_code || '', register_type: r.register_type || '', materialsSync
        });
      } catch (e) {
        const data = e && e.data && typeof e.data === 'object' ? e.data : {};
        const code = e && e.code ? e.code : 500;
        const http = typeof code === 'number' && code >= 400 && code < 600 ? code : 502;
        return json(res, http, {
          ok: false,
          error: (e && e.message) || '注册失败',
          code,
          need_invite: !!(data.need_invite || code === 'INVITE_REQUIRED' || code === 'INVITE_INVALID'),
          customer_qrcode: String(data.customer_qrcode || ''),
          customer_hint: String(data.customer_hint || '')
        });
      }
    }

    if (req.method === 'GET' && p === '/api/invite') {
      if (!cloudReady()) return json(res, 401, { ok: false, error: '请先登录云端账号', code: 401 });
      try {
        const d = await cloud.request('GET', 'yinshu/invite/index');
        return json(res, 200, { ok: true, invite: d, source: 'cloud' });
      } catch (e) { return cloudError(res, e); }
    }

    if (req.method === 'POST' && p === '/api/cloud/logout') {
      cloud.logout();
      return json(res, 200, { ok: true, cloud: publicCloudStatus(await cloud.getStatus(false)) });
    }

    if (req.method === 'POST' && p === '/api/cloud/refresh') {
      try {
        if (!cloud.readSession()) return json(res, 401, { ok: false, error: '尚未登录云端账号', code: 401 });
        const st = await cloud.getStatus(true);
        let materialsSync = null;
        try { materialsSync = await syncMaterialsFromCloud(); } catch (e) { /* 素材同步失败不阻塞刷新 */ }
        return json(res, 200, { ok: true, cloud: publicCloudStatus(st), materialsSync });
      } catch (e) { return cloudError(res, e); }
    }

    if (req.method === 'GET' && p === '/api/account') {
      const fallbackPackages = async () => await localPackages();
    if (cloud.readConfig().mode === 'cloud' && cloud.readSession()) {
      try {
        const r = await cloud.fetchAccount();
        return json(res, 200, {
          ok: true,
          account: r.account,
          packages: (r.account.packages && r.account.packages.length) ? r.account.packages : await fallbackPackages(),
          source: 'cloud'
        });
      } catch (e) {
        const st = cloud.status();
        if (st.account) {
          return json(res, 200, {
            ok: true,
            account: { ...st.account, cloudOffline: true },
            packages: (st.account.packages && st.account.packages.length) ? st.account.packages : await fallbackPackages(),
            source: 'cloud-cache',
            warning: e.message || '云端连接失败'
          });
        }
        return json(res, 200, {
          ok: true,
          account: cloudLoggedOutAccount(),
          packages: await fallbackPackages(),
          source: 'cloud-logged-out'
        });
      }
    }
    if (cloud.readConfig().mode === 'cloud') {
      return json(res, 200, {
        ok: true,
        account: cloudLoggedOutAccount(),
        packages: await fallbackPackages(),
        source: 'cloud-logged-out'
      });
    }
    return json(res, 200, { ok: true, account: account.detail(), packages: await fallbackPackages(), source: 'local' });
  }

  if (req.method === 'POST' && p === '/api/account/redeem') {
    if (!cloudReady()) {
      return json(res, 401, { ok: false, error: '请先登录云端账号后再兑换卡密', code: 'cloud-login-required' });
    }
    try {
      const body = JSON.parse((await readBody(req, 16 * 1024)).toString('utf8') || '{}');
      const code = String(body.code || body.card || '').trim();
      if (!code) return json(res, 400, { ok: false, error: '请输入卡密', code: 'card-required' });
      const d = await cloud.request('POST', 'yinshu/card/redeem', { body: { code } });
      let acc = cloud.status().account || null;
      try { acc = (await cloud.fetchAccount({ force: true })).account; } catch (e) {}
      return json(res, 200, {
        ok: true,
        source: 'cloud',
        code: d && d.code ? d.code : code,
        credits: Number(d && d.credits) || 0,
        balance: Number(d && d.balance) || Number((acc && acc.credits) || 0),
        message: '兑换成功，已到账 ' + (Number(d && d.credits) || 0) + ' 积分',
        account: acc || cloudLoggedOutAccount()
      });
    } catch (e) { return cloudError(res, e); }
  }

  if (req.method === 'POST' && p === '/api/account/recharge') {
    if (!cloudReady()) {
      return json(res, 401, { ok: false, error: '请先登录云端账号后再充值', code: 'cloud-login-required' });
    }
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const pkgCode = String(body.packageId || body.package || body.code || '').trim();
      if (!pkgCode) return json(res, 400, { ok: false, error: '缺少充值套餐', code: 'package-required' });
      const d = await cloud.request('POST', 'yinshu/order/recharge', { body: { package: pkgCode } });
      const order = d && d.order ? d.order : null;
      const needPay = !!(d && d.need_pay && order && order.order_num);
      let pay = null;
      let payError = '';
      if (needPay) {
        try {
          const pd = await cloud.request('POST', 'yinshu/order/native-pay', { body: { order_num: order.order_num } });
          if (pd && pd.paid) {
            let acc = cloud.status().account || account.detail();
            try { acc = (await cloud.fetchAccount()).account; } catch (e) {}
            return json(res, 200, {
              ok: true, source: 'cloud', pendingPayment: false, needPay: true, paid: true,
              order: pd.order || order, pay: null, payError: '',
              message: '订单已支付，积分已到账', account: acc
            });
          }
          if (pd && pd.code_url) {
            const qrDataUrl = await QRCode.toDataURL(String(pd.code_url), { errorCorrectionLevel: 'M', margin: 1, width: 280 });
            pay = {
              mode: pd.mode || 'weixin_native',
              order_num: String(pd.order_num || order.order_num),
              amount: Number(pd.amount != null ? pd.amount : order.amount) || 0,
              code_url: String(pd.code_url),
              qr_data_url: qrDataUrl
            };
          } else {
            payError = '微信支付未返回二维码链接';
          }
        } catch (e) {
          payError = (e && e.message) || '发起微信支付失败';
        }
      }
      return json(res, 200, {
        ok: true, source: 'cloud', pendingPayment: true,
        needPay, paid: needPay ? false : true,
        order, pay, payError,
        message: pay ? '请使用微信扫码完成支付' : (payError || '充值订单已创建'),
        account: cloud.status().account || account.detail()
      });
    } catch (e) { return cloudError(res, e); }
  }

  if (req.method === 'GET' && p === '/api/account/recharge/status') {
    if (!cloudReady()) return json(res, 401, { ok: false, error: '请先登录云端账号后再充值', code: 'cloud-login-required' });
    const orderNum = String(url.searchParams.get('order_num') || '').trim();
    if (!orderNum) return json(res, 400, { ok: false, error: '缺少订单号', code: 'order-required' });
    const cachedStatus = rechargeStatusCache.get(orderNum);
    if (cachedStatus && Date.now() - cachedStatus.at < 2500) return json(res, 200, cachedStatus.data);
    try {
      const d = await cloud.request('GET', 'yinshu/order/pay-status', { query: { order_num: orderNum } });
      let acc = cloud.status().account || null;
      const paid = !!(d && (d.paid || d.status === 'fulfilled' || d.status === 'paid'));
      if (paid) {
        try { acc = (await cloud.fetchAccount()).account; } catch (e) {}
      }
      const statusData = {
        ok: true,
        paid,
        status: (d && d.status) || 'pending',
        pay_status: (d && d.pay_status) || '',
        message: (d && d.message) || '',
        query_error: (d && d.query_error) || '',
        order: (d && d.order) || null,
        account: acc
      };
      if (!paid) {
        rechargeStatusCache.set(orderNum, { at: Date.now(), data: statusData });
        if (rechargeStatusCache.size > 50) {
          const oldest = rechargeStatusCache.keys().next().value;
          rechargeStatusCache.delete(oldest);
        }
      } else {
        rechargeStatusCache.delete(orderNum);
      }
      return json(res, 200, statusData);
    } catch (e) { return cloudError(res, e); }
  }

  if (req.method === 'POST' && p === '/api/account/reset') {
    if (cloud.readConfig().mode === 'cloud' && cloud.readSession()) {
      return json(res, 400, { ok: false, error: '云端账号不允许重置本地调试积分', code: 'cloud-account-protected' });
    }
    const a = account.reset();
    return json(res, 200, { ok: true, account: a });
  }

  if (req.method === 'GET' && p === '/api/serato') {
    const snap = serato.refresh();
    const rem = seratoRemote.snapshot();
    const connection = describeSeratoConnection(snap, rem);
    return json(res, 200, {
      ok: true,
      serato: { ...snap, running: !!(snap.running || rem.connected), connected: !!rem.connected, remote: rem, connection }
    });
  }
  if (req.method === 'GET' && p === '/api/serato/remote') {
    const snap = serato.refresh();
    const rem = seratoRemote.snapshot();
    return json(res, 200, { ok: true, remote: rem, connection: describeSeratoConnection(snap, rem) });
  }
  if (req.method === 'GET' && (p === '/api/serato/decks' || p === '/api/decks/prepare')) {
    const qs = String(url.searchParams.get('source') || '').toLowerCase();
    const source = qs === 'rekordbox' ? 'rekordbox' : 'serato';
    const data = listDecksForPrepare(source);
    return json(res, 200, {
      ok: true,
      ...data,
      library: source === 'rekordbox' ? rekordboxLibrary.status() : seratoLibrary.status()
    });
  }
  if (req.method === 'POST' && p === '/api/decks/prepare/queue') {
    let body = {};
    try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch {}
    const source = body.source === 'rekordbox' ? 'rekordbox' : 'serato';
    const list = Array.isArray(body.decks) ? body.decks : [body];
    const results = [];
    for (const d of list.slice(0, 8)) {
      if (!d) continue;
      const r = enqueueDeckPreparation({
        source, index: d.index != null ? Number(d.index) : (d.deckIndex != null ? Number(d.deckIndex) : null),
        file: d.file || '', title: d.title || '', artist: d.artist || '', durationMs: Number(d.durationMs) || 0
      });
      results.push({ index: d.index != null ? Number(d.index) : null, ...r });
    }
    return json(res, 200, { ok: true, source, results });
  }
  if (req.method === 'GET' && p === '/api/decks/prepare/queue') {
    prunePrepQueueRecords();
    return json(res, 200, {
      ok: true,
      running: prepQueue.running,
      pending: prepQueue.items.map(j => ({ trackKey: j.trackKey, source: j.source, index: j.index, title: j.title, artist: j.artist })),
      records: [...prepQueue.records.values()].map(r => ({ ...r }))
    });
  }
  if (req.method === 'GET' && p === '/api/rekordbox/library') {
    return json(res, 200, { ok: true, library: rekordboxLibrary.status() });
  }
  if (req.method === 'GET' && p === '/api/serato/library') {
    return json(res, 200, { ok: true, library: seratoLibrary.status() });
  }
  if (req.method === 'POST' && p === '/api/serato/remote/start') {
    remoteAutoDisabledUntil = 0;
    saveRemoteAutoState();
    try { return json(res, 200, { ok: true, remote: await seratoRemote.start() }); }
    catch (e) { return json(res, 500, { ok: false, error: e.message, remote: seratoRemote.snapshot() }); }
  }
  if (req.method === 'POST' && p === '/api/serato/remote/stop') {
    let body = {};
    try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch {}
    // internal=true 表示服务端自测/切换用，不代表用户意图，不压制自动拉起
    if (!body.internal) { remoteAutoDisabledUntil = Date.now() + REMOTE_USER_OFF_MS; saveRemoteAutoState(); }
    return json(res, 200, { ok: true, remote: seratoRemote.stop() });
  }
  if (req.method === 'POST' && p === '/api/serato/remote/select') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    try { return json(res, 200, { ok: true, remote: seratoRemote.select(body.index) }); }
    catch (e) { return json(res, 400, { ok: false, error: e.message }); }
  }
  if (req.method === 'POST' && p === '/api/serato/remote/auto') {
    return json(res, 200, { ok: true, remote: seratoRemote.auto() });
  }
  if (req.method === 'POST' && p === '/api/serato/remote/follow-source') {
    let body = {};
    try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch {}
    try { return json(res, 200, { ok: true, remote: seratoRemote.setFollowSource(body.source) }); }
    catch (e) { return json(res, 400, { ok: false, error: e.message }); }
  }
  if (req.method === 'POST' && p === '/api/serato/connect') {
    try {
      const snap = serato.connect();
      remoteAutoDisabledUntil = 0;
      saveRemoteAutoState();
      let remote = seratoRemote.snapshot();
      // 已有健康监听时不要重启（否则等待激活期间会反复丢失广播）；只在未启动/异常时拉起
      if (!remote.running || !remote.listening) {
        try { remote = await seratoRemote.start(); }
        catch (e) { remote = { ...seratoRemote.snapshot(), error: e.message }; }
      }
      const connection = describeSeratoConnection(snap, remote);
      return json(res, 200, {
        ok: true,
        serato: {
          ...snap, remote, connection,
          running: !!(snap.running || remote.connected),
          connected: !!remote.connected
        }
      });
    } catch (e) {
      const snap = serato.snapshot();
      const remote = seratoRemote.snapshot();
      const connection = describeSeratoConnection(snap, remote);
      return json(res, 400, { ok: false, error: e.message, code: e.code || null, serato: { ...snap, remote, connection, connected: false } });
    }
  }
  if (req.method === 'POST' && (p === '/api/serato/reconnect' || p === '/api/live/reconnect')) {
    const now = Date.now();
    if (now - lastSeratoReconnectAt < 2500) {
      const snap = serato.refresh();
      const remote = seratoRemote.snapshot();
      const connection = describeSeratoConnection(snap, remote);
      return json(res, 200, { ok: true, cooling: true, serato: { ...snap, remote, connection, running: !!(snap.running || remote.connected), connected: !!remote.connected } });
    }
    lastSeratoReconnectAt = now;
    let snap;
    try { snap = serato.connect(); }
    catch (e) {
      const cur = serato.snapshot();
      const remote = seratoRemote.snapshot();
      return json(res, 400, { ok: false, error: e.message, code: e.code || null, serato: { ...cur, remote, connection: describeSeratoConnection(cur, remote), connected: false } });
    }
    remoteAutoDisabledUntil = 0;
    saveRemoteAutoState();
    try { seratoRemote.stop(); } catch {}
    await new Promise(r => setTimeout(r, 120));
    let remote;
    try { remote = await seratoRemote.start(); }
    catch (e) { remote = { ...seratoRemote.snapshot(), error: e.message }; }
    const connection = describeSeratoConnection(snap, remote);
    return json(res, 200, {
      ok: true,
      serato: { ...snap, remote, connection, running: !!(snap.running || remote.connected), connected: !!remote.connected }
    });
  }
  if (req.method === 'POST' && p === '/api/serato/disconnect') {
    remoteAutoDisabledUntil = Date.now() + REMOTE_USER_OFF_MS;
    saveRemoteAutoState();
    seratoRemote.stop();
    const snap = serato.disconnect();
    const remote = seratoRemote.snapshot();
    return json(res, 200, { ok: true, serato: { ...snap, remote, connection: describeSeratoConnection(snap, remote), running: !!(snap.running || remote.connected), connected: false } });
  }
  if (req.method === 'GET' && p === '/api/devices') {
    const currentId = url.searchParams.get('deviceId') || '';
    if (cloudReady()) {
      try { return json(res, 200, { ok: true, source: 'cloud', ...(await cloudDevicesSummary(currentId)) }); }
      catch (e) { if (e.code === 401 || e.code === 402) return cloudError(res, e); }
    }
    const id = account.detail().id;
    return json(res, 200, { ok: true, ...devices.summary(id, currentId) });
  }

  if (req.method === 'POST' && p === '/api/devices/bind') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    if (cloudReady()) {
      try {
        await cloud.request('POST', 'yinshu/device/bind', { body: { device_uuid: String(body.deviceId || ''), name: String(body.name || '现场主机'), platform: process.platform || '', app_version: (require('../package.json').version || '0.1.0') } });
        return json(res, 200, { ok: true, source: 'cloud', ...(await cloudDevicesSummary(body.deviceId)) });
      } catch (e) { return cloudError(res, e); }
    }
    try {
      const id = account.detail().id;
      const result = devices.bind(id, { id: body.deviceId, name: body.name });
      return json(res, 200, { ok: true, ...result });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  if (req.method === 'POST' && p === '/api/devices/unbind') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const target = String(body.targetId || body.deviceId || '');
    if (!target) return json(res, 400, { ok: false, error: '缺少要解绑的设备' });
    if (cloudReady()) {
      try {
        await cloud.request('POST', 'yinshu/device/unbind', { body: { device_uuid: target } });
        return json(res, 200, { ok: true, source: 'cloud', ...(await cloudDevicesSummary('')) });
      } catch (e) { return cloudError(res, e); }
    }
    const id = account.detail().id;
    return json(res, 200, { ok: true, ...devices.unbind(id, target) });
  }

  if (req.method === 'POST' && p === '/api/devices/unbind-others') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const keep = String(body.deviceId || '');
    if (!keep) return json(res, 400, { ok: false, error: '缺少当前设备' });
    if (cloudReady()) {
      try {
        await cloud.request('POST', 'yinshu/device/unbindOthers', { body: { device_uuid: keep } });
        return json(res, 200, { ok: true, source: 'cloud', ...(await cloudDevicesSummary(keep)) });
      } catch (e) { return cloudError(res, e); }
    }
    const id = account.detail().id;
    return json(res, 200, { ok: true, ...devices.unbindOthers(id, keep) });
  }

  if (req.method === 'POST' && p === '/api/devices/heartbeat') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    if (cloudReady()) {
      try {
        await cloud.request('POST', 'yinshu/device/heartbeat', { body: { device_uuid: String(body.deviceId || ''), app_version: (require('../package.json').version || '0.1.0'), platform: process.platform || '' } });
        return json(res, 200, { ok: true, source: 'cloud', ...(await cloudDevicesSummary(body.deviceId)) });
      } catch (e) { return cloudError(res, e); }
    }
    const id = account.detail().id;
    return json(res, 200, { ok: true, ...devices.touch(id, String(body.deviceId || '')) });
  }

  if (req.method === 'GET' && p === '/api/cast') {
    const deviceId = url.searchParams.get('deviceId') || '';
    if (cloudReady()) {
      try { return json(res, 200, { ok: true, ...(await cloudCastSummary(deviceId)) }); }
      catch (e) { if (e.code === 401 || e.code === 402) return cloudError(res, e); }
    }
    return json(res, 200, { ok: true, ...castStore.summary(deviceId) });
  }

  if (req.method === 'POST' && p === '/api/cast/purchase') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    if (cloudReady()) {
      try {
        const pkg = (castStore.PACKAGES || []).find(x => x.id === String(body.packageId || '')) || null;
        // 金额 / 积分 / 天数由云端套餐定价，这里只传套餐编号与设备名
        const orderRes = await cloud.request('POST', 'yinshu/order/cast', { body: {
          code: String(body.packageId || 'cast-30'),
          name: String(body.packageName || (pkg && pkg.name) || body.packageId || '投屏授权')
        } });
        try { await cloud.fetchAccount(); } catch (e2) {}
        return json(res, 200, { ok: true, source: 'cloud', license: null, charged: { cost: pkg ? pkg.credits : 0, balance: (cloud.status().account || {}).credits || 0 }, order: orderRes.order, ...(await cloudCastSummary(String(body.deviceId || ''))) });
      } catch (e) { return cloudError(res, e); }
    }
    const accountId = account.detail().id;
    const deviceId = String(body.deviceId || '');
    if (!devices.has(accountId, deviceId)) {
      return json(res, 400, { ok: false, error: '请先绑定当前设备，再购买投屏授权' });
    }
    try {
      const r = castStore.purchase(body.packageId, {
        account,
        deviceId,
        deviceName: body.deviceName || ''
      });
      return json(res, 200, {
        ok: true,
        ...r.summary,
        license: r.license,
        charged: r.charged,
        account: account.summary(),
        devices: devices.summary(accountId, deviceId)
      });
    } catch (e) {
      return json(res, e.code === 'insufficient-credits' ? 402 : 400, {
        ok: false, error: e.message, code: e.code || null,
        required: e.required, balance: e.balance
      });
    }
  }

  if (req.method === 'GET' && p === '/api/hls') {
    const st = hls.status();
    const lan = lanAddress();
    return json(res, 200, {
      ok: true, ...st,
      url: lan ? `http://${lan}:${port}/hls/index.m3u8` : `http://127.0.0.1:${port}/hls/index.m3u8`,
      lan: !!lan
    });
  }

  if (req.method === 'POST' && p === '/api/hls/start') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const deviceId = String(body.deviceId || '');
    if (deviceId) {
      try { castStore.requireActive(deviceId); }
      catch (e) {
        return json(res, e.code === 'other-device' ? 409 : 402, { ok: false, error: e.message, code: e.code || null });
      }
    }
    try {
      const st = hls.start({ source: body.source === 'desktop' ? 'desktop' : 'stage' });
      const lan = lanAddress();
      return json(res, 200, {
        ok: true, ...st,
        url: lan ? `http://${lan}:${port}/hls/index.m3u8` : `http://127.0.0.1:${port}/hls/index.m3u8`
      });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  if (req.method === 'POST' && p === '/api/hls/stop') {
    return json(res, 200, { ok: true, ...hls.stop() });
  }

  if (req.method === 'POST' && p === '/api/screen/photos') {
    try {
      const body = JSON.parse((await readBody(req, 24 * 1024 * 1024)).toString('utf8') || '{}');
      const photos = screen.savePhotos(body.photos);
      return json(res, 200, { ok: true, photos });
    } catch (e) { return json(res, 400, { ok: false, error: e.message }); }
  }
  const screenPhotoMatch = p.match(/^\/api\/screen\/photos\/([a-f0-9-]{6,64})$/i);
  if (req.method === 'GET' && screenPhotoMatch) {
    const rec = screen.photoFile(screenPhotoMatch[1]);
    if (!rec) return json(res, 404, { ok: false, error: '照片不存在' });
    try {
      const buf = fs.readFileSync(rec.path);
      res.writeHead(200, { 'Content-Type': rec.mime || 'image/jpeg', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
      return res.end(buf);
    } catch (e) { return json(res, 404, { ok: false, error: '照片读取失败' }); }
  }

  if (req.method === 'GET' && p === '/api/screen') {
    const base = screen.read();
    let giftState = { selected: [], settings: { position: 'center', scale: 80, opacity: 100, aboveLyrics: true, duration: 0, showBanner: true }, queue: [], updatedAt: 0 };
    let reqState = { now: null, queue: [], pendingCount: 0, updatedAt: 0 };
    if (cloudReady()) {
      try {
        const host = cloudHostPayload(await cloudEventHostState(false, true));
        giftState = { selected: host.selected, settings: host.settings, queue: host.queue, updatedAt: Number(host.event.updatedAt) || 0 };
        reqState = host.screen;
      } catch (e) { /* 云端暂不可达时仅返回本地大屏基础状态 */ }
    }
    const merged = {
      ...base,
      gifts: giftState,
      songRequests: reqState,
      updatedAt: Math.max(Number(base.updatedAt) || 0, Number(giftState.updatedAt) || 0, Number(reqState.updatedAt) || 0)
    };
    return json(res, 200, { ok: true, screen: merged });
  }

  if (req.method === 'POST' && p === '/api/screen') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    try {
      const saved = screen.update(body);
      try { sseBroadcast('screen', saved); } catch {}
      return json(res, 200, { ok: true, screen: saved });
    }
    catch (e) { return json(res, 400, { ok: false, error: e.message }); }
  }

  if (req.method === 'GET' && p === '/api/screen/qr') {
    const cpu = os.networkInterfaces();
    let lan = '';
    for (const list of Object.values(cpu)) {
      for (const it of list || []) {
        if (!it.internal && /^IPv4$/i.test(it.family) && !/^169\.254\./.test(it.address)) {
          lan = it.address;
          break;
        }
      }
      if (lan) break;
    }
    const targetRaw = url.searchParams.get('target') || '';
    const interact = targetRaw === 'interact' || targetRaw === 'gift' || targetRaw === 'song';
    if (interact) {
      const pr = readPricing();
      const on = { gift: pr.enabled ? pr.enabled.gift !== false : true, song: pr.enabled ? pr.enabled.song !== false : true };
      const wantGift = targetRaw !== 'song';
      const wantSong = targetRaw !== 'gift';
      const show = (wantGift && on.gift) || (wantSong && on.song);
      if (!show) {
        return json(res, 200, {
          ok: true, show: false, why: 'disabled', enabled: on, target: targetRaw,
          miniProgram: true, lan: false, code: '', page: '', scene: '', url: '', qr: '', error: ''
        });
      }
      if (!cloudReady()) return json(res, 401, { ok: false, error: '请先登录云端账号后再开启现场互动', code: 401 });
      try {
        const d = await cloud.request('GET', 'yinshu/event/host/qrcode');
        const code = String(d.code || '').trim().toUpperCase();
        const page = d.page || 'subPage/yinshu/event/index';
        return json(res, 200, {
          ok: true, show: !!d.qr, miniProgram: true, lan: false, enabled: on, target: targetRaw,
          code, page, scene: d.scene || (code ? ('c=' + code) : ''),
          url: d.path || (page && code ? ('/' + page + '?code=' + code) : ''),
          qr: d.qr || '', error: d.error || ''
        });
      } catch (e) { return cloudError(res, e); }
    }
    const targetHost = (settings.app.host === '0.0.0.0' && lan) ? lan : '127.0.0.1';
    const shareUrl = `http://${targetHost}:${port}/bless.html?k=${GUEST_TOKEN}`;
    const qr = await QRCode.toDataURL(shareUrl, { margin: 1, width: 240, errorCorrectionLevel: 'M' });
    return json(res, 200, { ok: true, url: shareUrl, qr, lan: targetHost !== '127.0.0.1' });
  }

  if (req.method === 'POST' && p === '/api/screen/blessing') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    try {
      const item = screen.bless({ text: body.text, from: body.from });
      return json(res, 200, { ok: true, blessing: item, screen: screen.read() });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  if (req.method === 'POST' && p === '/api/screen/blessings/clear') {
    return json(res, 200, { ok: true, screen: screen.clearBlessings() });
  }

/* ── 大屏互动（云端活动房间）：主播端经 BFF，观众端由微信小程序直连云端 ── */
  const interactNeedCloud = res => json(res, 401, { ok: false, error: '请先登录云端账号后再使用现场互动', code: 401 });

  if (req.method === 'GET' && p === '/api/gifts/catalog') {
    if (!cloudReady()) return interactNeedCloud(res);
    try {
      const payload = cloudHostPayload(await cloudEventHostState());
      return json(res, 200, { ok: true, catalog: payload.catalog, selected: payload.selected, settings: payload.settings, event: payload.event, updatedAt: Number(payload.event.updatedAt) || 0 });
    } catch (e) { return cloudError(res, e); }
  }

  if (req.method === 'POST' && p === '/api/gifts/selection') {
    if (!cloudReady()) return interactNeedCloud(res);
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const d = await cloud.request('POST', 'yinshu/event/host/save', {
        body: { selected: Array.isArray(body.selected) ? body.selected : [], settings: body.settings || {} }
      });
      invalidateHostStateCache();
      const payload = cloudHostPayload(d);
      return json(res, 200, {
        ok: true, selected: payload.selected, settings: payload.settings, catalog: payload.catalog,
        event: payload.event, updatedAt: Number(payload.event.updatedAt) || 0
      });
    } catch (e) { return cloudError(res, e); }
  }

  if (req.method === 'GET' && p === '/api/gifts/state') {
    if (!cloudReady()) return interactNeedCloud(res);
    try {
      const synced = await cloudSongbookSynced();
      const payload = cloudHostPayload(synced.state);
      const updatedAt = Number(payload.event.updatedAt) || 0;
      return json(res, 200, {
        ok: true,
        event: payload.event,
        gifts: { selected: payload.selected, settings: payload.settings, catalog: payload.catalog, queue: payload.queue, updatedAt },
        songbook: synced.items,
        requests: payload.requests,
        screen: payload.screen,
        updatedAt
      });
    } catch (e) { return cloudError(res, e); }
  }

  if (req.method === 'POST' && p === '/api/gifts/ack') {
    if (!cloudReady()) return interactNeedCloud(res);
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const giftId = String(body.id || '');
      const d = await cloud.request('POST', 'yinshu/event/host/gift/ack', { body: { id: giftId } });
      try { sseBroadcast('gifts', { updatedAt: Date.now() }); } catch {}
      invalidateHostStateCache();
      const payload = cloudHostPayload(d);
      // 记录礼物收入（优先使用云端下单时快照：支付金额 / 平台扣点 / 实际到账；同一队列条目只记一次）
      try {
        const pricing = await syncPricingFromCloud();
        const settled = d && d.settledGift ? d.settledGift : null;
        const item = settled || (payload.catalog || []).find(g => String(g.id) === giftId || giftKeyOf(g) === giftId);
        const gkey = item ? giftKeyOf(item) : giftId;
        const amount = Number(settled && settled.payAmount) || Number(pricing.giftPrices[gkey]) || 0;
        const hostAmount = settled && settled.hostAmount != null ? Number(settled.hostAmount) : null;
        const platformShare = settled && settled.platformAmount != null ? Number(settled.platformAmount) : null;
        const platformPct = settled && settled.platformPct != null ? Number(settled.platformPct) : null;
        const key = 'gift:' + giftId;
        const exists = readInteractionIncome().some(x => x.key === key);
        if (amount > 0 && !exists) {
          appendInteractionIncome({
            key, kind: 'gift', refId: giftId, giftId: gkey,
            name: (item && (item.giftName || item.name)) || gkey,
            sender: (item && item.sender) || '现场观众',
            amount, hostAmount, platformShare, revenueSharePct: platformPct,
            count: Number(settled && settled.count) || 1,
            at: Date.now(), currency: pricing.currency
          });
        }
      } catch (e) { console.warn('[income] 礼物记账失败：', e.message); }
      const updatedAt = Number(payload.event.updatedAt) || 0;
      return json(res, 200, { ok: true, gifts: { selected: payload.selected, settings: payload.settings, catalog: payload.catalog, queue: payload.queue, updatedAt }, updatedAt });
    } catch (e) { return cloudError(res, e); }
  }

  if (req.method === 'POST' && p === '/api/gifts/remove') {
    if (!cloudReady()) return interactNeedCloud(res);
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const d = await cloud.request('POST', 'yinshu/event/host/gift/remove', { body: { id: String(body.id || '') } });
      try { sseBroadcast('gifts', { updatedAt: Date.now() }); } catch {}
      invalidateHostStateCache();
      const payload = cloudHostPayload(d);
      const updatedAt = Number(payload.event.updatedAt) || 0;
      return json(res, 200, { ok: true, gifts: { selected: payload.selected, settings: payload.settings, catalog: payload.catalog, queue: payload.queue, updatedAt }, updatedAt });
    } catch (e) { return cloudError(res, e); }
  }

  if (req.method === 'POST' && p === '/api/gifts/clear') {
    if (!cloudReady()) return interactNeedCloud(res);
    try {
      const d = await cloud.request('POST', 'yinshu/event/host/gift/clear', { body: {} });
      invalidateHostStateCache();
      const payload = cloudHostPayload(d);
      const updatedAt = Number(payload.event.updatedAt) || 0;
      return json(res, 200, { ok: true, gifts: { selected: payload.selected, settings: payload.settings, catalog: payload.catalog, queue: payload.queue, updatedAt }, updatedAt });
    } catch (e) { return cloudError(res, e); }
  }

  if (req.method === 'GET' && p === '/api/songbook') {
    if (!cloudReady()) {
      return json(res, 200, { ok: true, items: songbook.list(), event: null, localOnly: true });
    }
    try {
      const synced = await cloudSongbookSynced();
      return json(res, 200, { ok: true, items: synced.items, event: synced.state.event });
    } catch (e) {
      return json(res, 200, { ok: true, items: songbook.list(), event: null, localOnly: true, warning: e.message || '云端暂不可用，已返回本地曲库' });
    }
  }

  if (req.method === 'POST' && p === '/api/songbook/selection') {
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const ids = Array.isArray(body.ids) ? Array.from(new Set(body.ids.map(x => String(x)))) : [];
      try { songbook.selection({ ids }); } catch (e2) {}
      if (!cloudReady()) {
        return json(res, 200, { ok: true, items: songbook.list(), songs: songbook.publicList(), version: 0, localOnly: true });
      }
      const localMap = localSongMap();
      const songs = ids.map(id => localMap.get(id)).filter(Boolean).map(x => ({
        song_key: String(x.id),
        title: x.title || String(x.id),
        line_count: Number(x.lineCount) || 0
      }));
      try {
        const d = await cloud.request('POST', 'yinshu/event/host/songbook', { body: { songs } });
        invalidateHostStateCache();
        return json(res, 200, { ok: true, items: mergedSongbookFromCloud(d.songs), songs: d.songs || [], version: Number(d.version) || 0 });
      } catch (e) {
        return json(res, 200, { ok: true, items: songbook.list(), songs, version: 0, localOnly: true, warning: e.message || '云端同步失败，已保存到本地' });
      }
    } catch (e) { return json(res, 400, { ok: false, error: e.message }); }
  }

  if (req.method === 'GET' && p === '/api/song-requests') {
    if (!cloudReady()) return interactNeedCloud(res);
    try {
      const payload = cloudHostPayload(await cloudEventHostState());
      return json(res, 200, { ok: true, items: payload.requests, screen: payload.screen, event: payload.event });
    } catch (e) { return cloudError(res, e); }
  }

  if (req.method === 'POST' && p === '/api/song-requests/action') {
    if (!cloudReady()) return interactNeedCloud(res);
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const d = await cloud.request('POST', 'yinshu/event/host/request/action', { body });
      try { sseBroadcast('gifts', { updatedAt: Date.now() }); } catch {}
      invalidateHostStateCache();
      const localMap = localSongMap();
      const items = adaptCloudRequests(d.items);
      // 记录点歌收入（主播「接受」时计一次；同一申请只记一次）
      try {
        if (String(body.action || '') === 'accept' && body.id) {
          const pricing = await syncPricingFromCloud();
          const key = 'song:' + String(body.id);
          const exists = readInteractionIncome().some(x => x.key === key);
          const rawItem = d && d.item ? d.item : null;
          const req = (rawItem ? adaptCloudRequest(rawItem, localMap) : null) || items.find(x => String(x.id) === String(body.id));
          const amount = Number(rawItem && rawItem.payAmount) || Number(pricing.songPrice) || 0;
          const hostAmount = rawItem && rawItem.hostAmount != null ? Number(rawItem.hostAmount) : null;
          const platformShare = rawItem && rawItem.platformAmount != null ? Number(rawItem.platformAmount) : null;
          const platformPct = rawItem && rawItem.platformPct != null ? Number(rawItem.platformPct) : null;
          if (amount > 0 && !exists && req) {
            appendInteractionIncome({
              key, kind: 'song', refId: String(body.id),
              songKey: req.songKey || req.songId || '',
              name: req.title || '点歌',
              sender: req.sender || '现场观众',
              amount, hostAmount, platformShare, revenueSharePct: platformPct,
              at: Date.now(), currency: pricing.currency
            });
          }
        }
      } catch (e) { console.warn('[income] 点歌记账失败：', e.message); }
      let screen;
      if (d.screen) {
        screen = {
          now: d.screen.now ? adaptCloudRequest(d.screen.now, localMap) : null,
          queue: adaptCloudRequests(d.screen.queue || []),
          pendingCount: Number(d.screen.pendingCount) || 0,
          updatedAt: Number(d.screen.updatedAt) || 0
        };
      }
      return json(res, 200, {
        ok: true,
        item: d.item ? adaptCloudRequest(d.item, localMap) : null,
        items, screen, updatedAt: Number(d.updatedAt) || 0
      });
    } catch (e) { return cloudError(res, e); }
  }

  if (req.method === 'GET' && p === '/api/song-requests/governance') {
    return json(res, 200, { ok: true, settings: readRequestGovernance() });
  }
  if (req.method === 'POST' && p === '/api/song-requests/governance') {
    let body = {};
    try { body = JSON.parse((await readBody(req, 256 * 1024)).toString('utf8') || '{}'); } catch {
      return json(res, 400, { ok: false, error: '请求内容不是合法 JSON' });
    }
    const settings = saveRequestGovernance(body && body.settings ? body.settings : body);
    return json(res, 200, { ok: true, settings });
  }
  if (req.method === 'GET' && p === '/api/song-requests/review') {
    if (!cloudReady()) return interactNeedCloud(res);
    try {
      const payload = cloudHostPayload(await cloudEventHostState());
      let localSongKeys = null;
      try { localSongKeys = new Set(songbook.list().map(s => String(s.id))); } catch {}
      const reviewed = reviewRequests(payload.requests, readRequestGovernance(), { localSongKeys });
      return json(res, 200, {
        ok: true, items: reviewed.items, summary: reviewed.summary, settings: reviewed.settings,
        screen: payload.screen, event: payload.event
      });
    } catch (e) { return cloudError(res, e); }
  }
  if (req.method === 'POST' && p === '/api/song-requests/batch') {
    if (!cloudReady()) return interactNeedCloud(res);
    let body = {};
    try { body = JSON.parse((await readBody(req, 256 * 1024)).toString('utf8') || '{}'); } catch {
      return json(res, 400, { ok: false, error: '请求内容不是合法 JSON' });
    }
    const action = String(body.action || '').trim();
    if (!['accept', 'ignore', 'done'].includes(action)) return json(res, 400, { ok: false, error: '批量操作仅支持 accept / ignore / done' });
    const ids = Array.from(new Set((Array.isArray(body.ids) ? body.ids : []).map(String).filter(Boolean))).slice(0, 20);
    if (!ids.length) return json(res, 400, { ok: false, error: '没有选择点歌申请' });
    const results = [];
    const errors = [];
    let last = null;
    for (const id of ids) {
      try {
        const d = await cloud.request('POST', 'yinshu/event/host/request/action', { body: { id, action } });
        last = d || last;
        results.push({ id, ok: true });
      } catch (e) {
        errors.push({ id, error: (e && e.message) || '操作失败' });
        results.push({ id, ok: false });
      }
    }
    try { sseBroadcast('gifts', { updatedAt: Date.now() }); } catch {}
    invalidateHostStateCache();
    const localMap = localSongMap();
    let items = last && Array.isArray(last.items) ? adaptCloudRequests(last.items) : null;
    if (!items) {
      try {
        const payload = cloudHostPayload(await cloudEventHostState());
        items = payload.requests;
      } catch { items = []; }
    }
    return json(res, 200, { ok: errors.length === 0, action, processed: results.filter(x => x.ok).length, failed: errors.length, results, errors, items });
  }

  if (req.method === 'POST' && p === '/api/song-requests/clear') {
    if (!cloudReady()) return interactNeedCloud(res);
    try {
      const d = await cloud.request('POST', 'yinshu/event/host/request/action', { body: { action: 'clearActive' } });
      invalidateHostStateCache();
      return json(res, 200, { ok: true, items: adaptCloudRequests(d.items) });
    } catch (e) { return cloudError(res, e); }
  }

  if (req.method === 'GET' && p === '/api/performance') {
    return json(res, 200, { ok: true, ...performance.snapshot() });
  }
  if (req.method === 'POST' && p === '/api/performance/start') {
    return json(res, 200, { ok: true, ...performance.start() });
  }
  if (req.method === 'POST' && p === '/api/performance/end') {
    return json(res, 200, { ok: true, ...performance.end() });
  }
  if (req.method === 'POST' && p === '/api/performance/image') {
    try {
      const body = JSON.parse((await readBody(req, 12 * 1024 * 1024)).toString('utf8') || '{}');
      const file = performance.saveImage(body.image);
      return json(res, 200, { ok: true, saved: true, path: file });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  if (req.method === 'GET' && p === '/api/history') {
    const source = url.searchParams.get('source') || 'serato';
    if (source !== 'serato') {
      return json(res, 200, { ok: true, source, available: false, entries: [] });
    }
    const h = serato.history(Number(url.searchParams.get('limit')) || 50);
    const projectList = projects.list();
    const entries = h.entries.map(e => {
      const hit = matchProject(projectList, { title: e.title, artist: e.artist });
      return {
        ...e,
        projectId: hit ? hit.project.id : null,
        projectName: hit ? hit.project.name : null,
        score: hit ? hit.score : 0
      };
    });
    return json(res, 200, { ok: true, source, available: h.available, dir: h.dir, entries });
  }

  /* ---------- 全局热键 / MIDI / Stream Deck 控制桥 ---------- */
  const CONTROL_ACTIONS = [
    { action: 'toggle_blackout', label: '黑场开关', hotkey: 'Alt+B' },
    { action: 'blackout_on', label: '黑场开' },
    { action: 'blackout_off', label: '黑场关' },
    { action: 'brightness_set', label: '设置亮度', value: '20-100' },
    { action: 'deck_lock', label: '锁定 Deck', index: '0-3', hotkey: 'Alt+1/2/3/4' },
    { action: 'deck_auto', label: '恢复自动选盘', hotkey: 'Alt+0' },
    { action: 'offset_adjust', label: '歌词偏移微调', deltaMs: '例如 -100 / 100', hotkey: 'Alt+, / Alt+.' },
    { action: 'offset_reset', label: '重置本曲偏移', hotkey: 'Alt+/' }
  ];
  if (req.method === 'GET' && p === '/api/control/hotkeys') {
    const config = readHotkeysConfig();
    return json(res, 200, {
      ok: true, config, actions: hotkeys.buildActionList(config),
      presets: [
        { id: 'default', label: '音术默认（Alt 组合键，可全局）' },
        { id: 'rekordbox', label: 'rekordbox 风格（单键仅在音术窗口内，避免抢占 rekordbox）' },
        { id: 'custom', label: '自定义（逐项录制）' }
      ]
    });
  }
  if (req.method === 'POST' && p === '/api/control/hotkeys') {
    let body = {};
    try { body = JSON.parse((await readBody(req, 256 * 1024)).toString('utf8') || '{}'); } catch {
      return json(res, 400, { ok: false, error: '请求内容不是合法 JSON' });
    }
    const config = saveHotkeysConfig(body || {});
    return json(res, 200, { ok: true, config, actions: hotkeys.buildActionList(config), conflicts: config.conflicts || [] });
  }
  if (req.method === 'GET' && p === '/api/control/actions') {
    return json(res, 200, {
      ok: true,
      baseUrl: `http://127.0.0.1:${port}`,
      actions: CONTROL_ACTIONS,
      shortcuts: (typeof nativeShortcuts !== 'undefined' && nativeShortcuts) ? nativeShortcuts : [
        'Alt+B', 'Alt+1/2/3/4', 'Alt+0', 'Alt+,', 'Alt+.', 'Alt+/'
      ]
    });
  }
  if (req.method === 'GET' && p === '/api/control/key') {
    return json(res, 200, {
      ok: true,
      key: CONTROL_KEY,
      baseUrl: `http://127.0.0.1:${port}`,
      actionUrl: `http://127.0.0.1:${port}/api/control/action?key=${CONTROL_KEY}`,
      actions: CONTROL_ACTIONS
    });
  }
  if (req.method === 'POST' && p === '/api/control/action') {
    let body = {};
    try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch {
      return json(res, 400, { ok: false, error: '请求内容不是合法 JSON' });
    }
    const action = String(body.action || '').trim().toLowerCase();
    try {
      if (action === 'toggle_blackout' || action === 'blackout_on' || action === 'blackout_off') {
        const cur = screen.read();
        const want = action === 'blackout_on' ? true : action === 'blackout_off' ? false : !cur.blackout;
        const saved = screen.update({ blackout: want });
        sseBroadcast('screen', saved);
        return json(res, 200, { ok: true, action, blackout: !!want, message: want ? '已开启黑场' : '已关闭黑场' });
      }
      if (action === 'brightness_set') {
        const v = Math.max(20, Math.min(100, Math.round(Number(body.value != null ? body.value : body.brightness))));
        if (!Number.isFinite(v)) return json(res, 400, { ok: false, error: '亮度需为 20–100 的数字' });
        const saved = screen.update({ brightness: v });
        sseBroadcast('screen', saved);
        return json(res, 200, { ok: true, action, brightness: v, message: `亮度已设为 ${v}%` });
      }
      if (action === 'deck_lock' || action === 'select_deck') {
        const idx = Number(body.index != null ? body.index : body.value);
        const snap = seratoRemote.select(idx);
        return json(res, 200, { ok: true, action, selectedDeck: idx, serato: snap, message: `已锁定 Deck ${['A', 'B', 'C', 'D'][idx] || idx}` });
      }
      if (action === 'deck_auto') {
        const snap = seratoRemote.auto();
        return json(res, 200, { ok: true, action, serato: snap, message: '已恢复自动选盘' });
      }
      if (action === 'offset_adjust' || action === 'offset_reset') {
        const state = buildTrackState();
        const active = state && state.active ? state.active : {};
        const input = {
          projectId: active.projectId || (state && state.binding && state.binding.projectId) || '',
          trackKey: active.trackKey || (state && state.binding && state.binding.trackKey) || '',
          file: active.file || '',
          title: active.title || '',
          artist: active.artist || ''
        };
        if (!input.trackKey && !input.file && !input.title) return json(res, 400, { ok: false, error: '当前没有识别到歌曲，无法调整歌词偏移' });
        const cur = liveOffsets.get(input);
        const delta = Number(body.deltaMs != null ? body.deltaMs : body.value) || 0;
        const next = action === 'offset_reset' ? 0 : Number(cur.offsetMs || 0) + delta;
        const saved = liveOffsets.set(input, next);
        return json(res, 200, { ok: true, action, offsetMs: Number(saved.offsetMs) || 0, saved, message: action === 'offset_reset' ? '已重置本曲歌词偏移' : `歌词偏移已调整至 ${Number(saved.offsetMs) || 0} ms` });
      }
      return json(res, 400, { ok: false, error: `不支持的控制动作：${action || '(空)'}` });
    } catch (e) {
      return json(res, 400, { ok: false, error: (e && e.message) || '控制动作执行失败' });
    }
  }

  /* ---------- 低置信度歌词校对助手 ---------- */
  if (req.method === 'GET' && p === '/api/lyrics/review') {
    let projectId = String(url.searchParams.get('projectId') || url.searchParams.get('project') || '').trim();
    if (!projectId) {
      try {
        const st = buildTrackState();
        projectId = (st && st.binding && st.binding.projectId) || (st && st.active && st.active.projectId) || '';
      } catch {}
    }
    const project = projectId ? projects.load(projectId) : null;
    if (!project) return json(res, 404, { ok: false, error: '请选择已识别的歌曲工程，或先让现场同步到当前歌曲' });
    const timeline = project.timeline || {};
    const review = analyzeTimeline(timeline, { threshold: Number(url.searchParams.get('threshold')) || undefined });
    return json(res, 200, {
      ok: true, projectId: project.id, name: project.name || '', audioId: project.audioId || '',
      durationMs: Number(timeline.durationMs) || 0, review,
      segments: (timeline.segments || []).map(s => ({ id: s.id, startMs: s.startMs, endMs: s.endMs, text: s.text }))
    });
  }
  if (req.method === 'POST' && p === '/api/lyrics/review/apply') {
    let body = {};
    try { body = JSON.parse((await readBody(req, 2 * 1024 * 1024)).toString('utf8') || '{}'); } catch {
      return json(res, 400, { ok: false, error: '请求内容不是合法 JSON' });
    }
    const projectId = String(body.projectId || '').trim();
    const project = projectId ? projects.load(projectId) : null;
    if (!project) return json(res, 404, { ok: false, error: '工程不存在' });
    try {
      const nextTimeline = applyLyricReviewEdits(project.timeline || {}, body.edits, { durationMs: project.timeline && project.timeline.durationMs });
      const saved = projects.save({ ...project, timeline: nextTimeline });
      if (saved.audioId) {
        songs.set(saved.audioId, nextTimeline);
        try { saveSubtitle(saved.audioId, nextTimeline); } catch {}
      }
      try { registerVerifiedProject(saved); } catch {}
      return json(res, 200, {
        ok: true, projectId: saved.id, timeline: saved.timeline,
        review: analyzeTimeline(saved.timeline, { threshold: 30 })
      });
    } catch (e) {
      return json(res, 400, { ok: false, error: (e && e.message) || '保存歌词校对失败', code: e && e.code || 'apply-failed' });
    }
  }

  if (req.method === 'GET' && p === '/api/live/health') {
    const payload = buildLivePayload();
    return json(res, 200, { ok: true, health: collectHealthSnapshot(payload), serverNow: payload.serverNow });
  }

  if (req.method === 'GET' && p === '/api/cache/stats') {
    return json(res, 200, { ok: true, cache: recognitionCache.stats(), recognition: recognitionMetrics.stats() });
  }
  if (req.method === 'POST' && p === '/api/cache/clear') {
    let body = {};
    try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch {}
    const keep = Math.max(0, Math.min(100000, Number(body.keep) || 0));
    try {
      const out = recognitionCache.clear(keep);
      return json(res, 200, { ok: true, ...out, cache: recognitionCache.stats() });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message || '清理缓存失败' });
    }
  }

  if (req.method === 'GET' && p === '/api/live') {
    const payload = buildLivePayload();
    performance.observe(payload.serato, projects.list());
    let health = null;
    try { health = collectHealthSnapshot(payload); } catch {}
    return json(res, 200, { ok: true, serato: payload.serato, rekordbox: payload.rekordbox, activeSource: payload.activeSource || '', serverNow: payload.serverNow, health });
  }

  /* ---------- 现场本曲歌词偏移：按歌曲持久化，切歌自动恢复 ---------- */
  function liveOffsetInputFromQuery(q) {
    return {
      projectId: q.get('projectId') || '',
      trackKey: q.get('trackKey') || '',
      file: q.get('file') || '',
      title: q.get('title') || '',
      artist: q.get('artist') || ''
    };
  }
  if (req.method === 'GET' && p === '/api/live/offset') {
    const out = liveOffsets.get(liveOffsetInputFromQuery(url.searchParams));
    return json(res, 200, { ok: true, ...out, globalOffsetMs: null });
  }
  if (req.method === 'POST' && p === '/api/live/offset') {
    let body = {};
    try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch {
      return json(res, 400, { ok: false, error: '请求内容不是合法 JSON' });
    }
    try {
      const saved = liveOffsets.set(body || {}, body && body.offsetMs);
      return json(res, 200, { ok: true, ...saved });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message || '保存本曲偏移失败' });
    }
  }

  /* ---------- 现场歌曲同步：读盘软件 ↔ 歌词 ↔ 大屏 ---------- */

  if (req.method === 'GET' && p === '/api/track/current') {
    const preferred = String(url.searchParams.get('source') || '').toLowerCase();
    return json(res, 200, buildTrackState(preferred === 'rekordbox' || preferred === 'serato' ? preferred : ''));
  }

  if (req.method === 'POST' && p === '/api/track/select') {
    let body = {};
    try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch {}
    try {
      if (body.clearManual === true || body.useLive === true || body.live === true) {
        trackBindings.setCurrent(null);
        return json(res, 200, buildTrackState());
      }
      if (body.songId) {
        const song = library.get(String(body.songId));
        if (!song) return json(res, 404, { ok: false, error: '歌曲不存在' });
        const title = String(body.title || trackFileName(song.name) || song.name || '');
        const artist = String(body.artist || '');
        trackBindings.setCurrent({
          manual: true, songId: song.id, file: song.path, title, artist,
          durationMs: Number(body.durationMs) || Number(song.durationMs) || 0,
          trackKey: trackKeyForTrack({ file: song.path, title, artist })
        });
        return json(res, 200, buildTrackState());
      }
      if (body.file) {
        const file = path.resolve(String(body.file).trim());
        let st;
        try { st = fs.statSync(file); } catch {
          return json(res, 404, { ok: false, error: '音频文件不存在：' + file });
        }
        if (!st.isFile()) return json(res, 400, { ok: false, error: '歌曲路径不是文件' });
        const title = String(body.title || trackFileName(file) || '');
        const artist = String(body.artist || '');
        trackBindings.setCurrent({
          manual: true, file, title, artist,
          durationMs: Number(body.durationMs) || 0,
          trackKey: trackKeyForTrack({ file, title, artist })
        });
        return json(res, 200, buildTrackState());
      }
      if (body.title || body.artist) {
        trackBindings.setCurrent({
          manual: true, title: String(body.title || ''), artist: String(body.artist || ''),
          durationMs: Number(body.durationMs) || 0,
          trackKey: trackKeyForTrack({ title: body.title, artist: body.artist })
        });
        return json(res, 200, buildTrackState());
      }
      return json(res, 400, { ok: false, error: '请选择歌曲或传入 clearManual/useLive' });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  if (req.method === 'POST' && p === '/api/track/recognize') {
    if (isCloudMode() && !cloud.readSession()) {
      const authErr = cloudLoginRequiredPayload();
      return json(res, authErr.status, authErr.body);
    }
    let body = {};
    try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch {}
    let target;
    if (body.songId) target = resolveTrackTarget({ songId: body.songId, title: body.title, artist: body.artist });
    else if (body.file) target = resolveTrackTarget({ file: body.file, title: body.title, artist: body.artist });
    else {
      const state = buildTrackState();
      if (state.track) {
        target = {
          file: state.track.file || '', title: state.track.title || '', artist: state.track.artist || '',
          songId: state.track.songId || '', source: state.track.source || 'track',
          durationMs: Number(state.track.durationMs) || 0,
          trackKey: state.track.trackKey || trackKeyForTrack(state.track)
        };
      } else if (state.binding) {
        target = { file: state.binding.path || '', title: state.binding.title || '', artist: state.binding.artist || '', trackKey: state.binding.trackKey, source: 'binding' };
      } else {
        return json(res, 400, { ok: false, code: 'no-track', error: '没有拿到当前歌曲；请先在读盘软件播放，或在下方选择歌曲' });
      }
    }
    if (!target || target.error) {
      return json(res, (target && target.status) || 400, { ok: false, code: (target && target.code) || 'no-track', error: (target && target.error) || '没有拿到当前歌曲' });
    }
    let file = String(target.file || '').trim();
    let title = String(body.title || target.title || (file ? trackFileName(file) : '') || '现场曲目');
    let artist = String(body.artist || target.artist || '');
    const durationMs = Number(body.durationMs) || Number(target.durationMs) || 0;
    let trackKey = target.trackKey || trackKeyForTrack({ file, title, artist });
    // 自动识别完成后强制写屏：source=auto 或显式 screen=true 都必须写入大屏
    const wantScreen = body.screen === true || body.screen === 1 || body.screen === '1' || body.screen === 'true' || body.source === 'auto';
    // 先尝试定位真实音频：拿到文件后只信任按路径/歌曲归属建立的绑定，
    // 不能先按标题/时长匹配工程，否则切歌瞬间“旧曲名 + 新时长”会把别的歌工程接到当前文件上。
    if (!file && (title || artist || durationMs)) {
      const resolved = await findLocalAudioByTrack({ title, artist, durationMs });
      if (resolved && resolved.file) {
        try {
          const _st = fs.statSync(resolved.file);
          if (_st.isFile() && _st.size > 0 && _st.size <= MAX_UPLOAD) {
            file = path.resolve(resolved.file);
            target = { ...target, file };
            trackKey = ''; // 找到文件后由后续逻辑重新计算
          }
        } catch {}
      }
    }
    if (file && (!title || /音术dj音乐学院/i.test(normTrackText(title)))) title = trackFileName(file);
    if (!file) {
      // 找不到本地音频时才按已绑定工程/曲名匹配展示已有歌词；不再退回到“按歌手/时长猜文件”
      const state = buildTrackState();
      const bound = state.binding && state.binding.timelineReady ? state.binding : null;
      const matched = bound ? null : matchProject(projects.list(), { title, artist, durationMs });
      const projectId = (bound && bound.projectId) || (matched && matched.project.id) || '';
      const audioId = (bound && bound.audioId) || '';
      const found = timelineFromProjectOrStore(projectId, audioId);
      if (found.timeline) {
        let persisted;
        try {
          persisted = persistTrackRecognition({
            file: '', title: title || (found.project && found.project.name) || '', artist,
            audioId: found.project && found.project.audioId || audioId,
            timeline: found.timeline,
            durationMs: Number(found.timeline.durationMs) || 0,
            projectId: found.project && found.project.id || projectId,
            songId: target.songId || '', cached: true, cost: 0, source: 'track'
          });
        } catch (e) {
          return json(res, 400, { ok: false, error: e.message });
        }
        const finalTitle = title || persisted.project && persisted.project.name || '';
        let screenInfo = null;
        if (wantScreen) {
          try {
            screenInfo = setScreenTrackRecord({
              trackKey: persisted.binding.trackKey, title: finalTitle, artist,
              audioId: persisted.binding.audioId, projectId: persisted.binding.projectId,
              timeline: found.timeline, binding: persisted.binding,
              styleName: body.styleName || '', styleKey: body.styleKey || '', materialId: body.materialId || ''
            });
          } catch (e) { return json(res, e.status || 400, { ok: false, code: e.code || null, error: e.message }); }
        }
        return json(res, 200, {
          ok: true, existing: true, cached: true, cost: 0,
          timeline: found.timeline, audioId: persisted.binding.audioId, projectId: persisted.binding.projectId,
          title: finalTitle, artist, trackKey: persisted.binding.trackKey, binding: persisted.binding,
          ...(screenInfo ? { screen: screenInfo, screenTrack: screenInfo.screenTrack } : {}),
          account: isCloudMode() ? cloudAccountCached() : account.summary()
        });
      }
      return json(res, 400, {
        ok: false, code: 'no-file',
        error: '当前歌曲没有可用的音频文件路径：请确认歌曲已加载且不是在线流媒体；若使用 U 盘请检查是否插入；打开「现场健康」查看曲库定位状态，或在曲库页重新扫描歌曲目录后重试',
        trackKey: trackKey || trackKeyForTrack({ file: '', title, artist }),
        title, artist
      });
    }
    try { file = path.resolve(file); } catch {}
    let st = null;
    try { st = fs.statSync(file); } catch {}
    if (!st || !st.isFile()) {
      // 旧路径失效（目录移动/盘符变化）时，用已保存曲库目录重新定位同一首歌
      const resolved = await findLocalAudioByTrack({ title, artist, durationMs });
      if (resolved && resolved.file) {
        try {
          const abs = path.resolve(resolved.file);
          const st2 = fs.statSync(abs);
          if (st2.isFile()) {
            file = abs; st = st2;
            trackKey = trackKeyForTrack({ file, title, artist });
            target = { ...target, file };
          }
        } catch {}
      }
    }
    if (!st) return json(res, 404, { ok: false, code: 'file-missing', error: '歌曲文件不存在：' + file });
    if (!st.isFile()) return json(res, 400, { ok: false, code: 'not-file', error: '歌曲路径不是文件' });
    if (st.size > MAX_UPLOAD) return json(res, 413, { ok: false, code: 'too-large', error: '当前曲目文件超过 300MB 上限' });
    const ext = (path.extname(file) || '.bin').toLowerCase();
    const allowed = new Set([...Object.keys(AUDIO_MIME), '.mp4', '.mov', '.mkv', '.m4v', '.webm']);
    if (!allowed.has(ext)) return json(res, 400, { ok: false, code: 'bad-type', error: '不支持的音频/视频格式：' + ext });
    if (body.dryRun) return json(res, 200, { ok: true, dryRun: true, file, title, artist, durationMs, trackKey });
    if (!trackKey) trackKey = trackKeyForTrack({ file, title, artist });
    if (!trackKey) return json(res, 400, { ok: false, code: 'no-track-key', error: '无法生成歌曲标识' });

    // 已有绑定 / 歌词工程：只复用确实属于当前音频文件的工程，避免脏绑定把别的歌歌词带进来
    const bindPrev = trackBindings.get(trackKey) || trackBindings.findByPath(file);
    const songByPath = findLibraryByPath(file);
    let existing = bindPrev ? timelineFromProjectOrStore(bindPrev.projectId, bindPrev.audioId) : { project: null, timeline: null };
    if (existing.project && projectOwnedByOtherFile(existing.project, file)) {
      existing = { project: null, timeline: null };
    }
    // 曲库里当前文件已有更准确工程时优先用曲库归属（可自愈旧的错误路径绑定）
    if (songByPath && songByPath.projectId && (!existing.project || existing.project.id !== songByPath.projectId)) {
      const cand = timelineFromProjectOrStore(songByPath.projectId, '');
      if (cand.timeline && (!cand.project || !projectOwnedByOtherFile(cand.project, file))) existing = cand;
    }
    if (!existing.timeline && target.songId) {
      const song = library.get(target.songId);
      if (song && song.projectId) {
        const cand = timelineFromProjectOrStore(song.projectId, '');
        if (cand.timeline && (!cand.project || !projectOwnedByOtherFile(cand.project, file))) existing = cand;
      }
    }
    if (existing.timeline) {
      const finalTitle = title || (existing.project && existing.project.name) || trackFileName(file);
      let persisted;
      try {
        persisted = persistTrackRecognition({
          file, title: finalTitle, artist,
          audioId: (existing.project && existing.project.audioId) || (bindPrev && bindPrev.audioId) || '',
          timeline: existing.timeline,
          durationMs: Number(existing.timeline.durationMs) || 0,
          projectId: existing.project && existing.project.id || '',
          songId: target.songId || '', trackKey,
          cached: true, cost: 0, source: body.source || 'track',
          sha256: (bindPrev && bindPrev.sha256) || (songByPath && songByPath.sha256) || ''
        });
      } catch (e) {
        return json(res, 400, { ok: false, error: e.message });
      }
      let screenInfo = null;
      if (wantScreen) {
        try {
          screenInfo = setScreenTrackRecord({
            trackKey: persisted.binding.trackKey, title: finalTitle, artist, file,
            audioId: persisted.binding.audioId, projectId: persisted.binding.projectId,
            timeline: existing.timeline, binding: persisted.binding,
            styleName: body.styleName || '', styleKey: body.styleKey || '', materialId: body.materialId || ''
          });
        } catch (e) { return json(res, e.status || 400, { ok: false, code: e.code || null, error: e.message }); }
      }
      return json(res, 200, {
        ok: true, existing: true, cached: true, cost: 0,
        timeline: existing.timeline, audioId: persisted.binding.audioId, projectId: persisted.binding.projectId,
        title: finalTitle, artist, trackKey: persisted.binding.trackKey, binding: persisted.binding,
        ...(screenInfo ? { screen: screenInfo, screenTrack: screenInfo.screenTrack } : {}),
        account: isCloudMode() ? cloudAccountCached() : account.summary()
      });
    }

    // 统一走本地同步识别入口：云端模式下它会调用云端同步识别并冻结/结算/缓存，
    // 不再等待云端后台队列，避免服务端 worker 未启动时一直卡在识别中。
    const out = await recognizeSource({
      srcPath: file,
      origName: path.basename(file),
      ext,
      reuse: body.reuse !== false,
      source: body.source === 'auto' ? 'auto' : (target.source || 'track')
    });
    if (out.status !== 200) return json(res, out.status, { ...(out.body || {}), trackKey });
    if (!out.body || !out.body.ok) return json(res, 200, { ...(out.body || { ok: false, error: '识别失败' }), trackKey });
    const result = out.body;
    const finalTitle = title || result.title || trackFileName(file);
    let persisted;
    try {
      persisted = persistTrackRecognition({
        file, title: finalTitle, artist, trackKey,
        audioId: result.audioId, timeline: result.timeline,
        durationMs: Number(result.timeline && result.timeline.durationMs) || Math.round((Number(result.duration) || 0) * 1000),
        songId: target.songId || '',
        cost: Number(result.credits && result.credits.cost) || 0,
        cached: !!result.cached,
        source: body.source === 'auto' ? 'auto' : (target.source || 'track'),
        sha256: result.sha256 || ''
      });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
    let screenInfo = null;
    if (wantScreen) {
      try {
        screenInfo = setScreenTrackRecord({
          trackKey: persisted.binding.trackKey, title: finalTitle, artist, file,
          audioId: persisted.binding.audioId, projectId: persisted.binding.projectId,
          timeline: result.timeline, binding: persisted.binding,
          styleName: body.styleName || '', styleKey: body.styleKey || '', materialId: body.materialId || ''
        });
      } catch (e) { return json(res, e.status || 400, { ok: false, code: e.code || null, error: e.message }); }
    }
    return json(res, 200, {
      ...result,
      ok: true,
      existing: false,
      trackKey: persisted.binding.trackKey,
      projectId: persisted.binding.projectId,
      title: finalTitle,
      artist,
      binding: persisted.binding,
      ...(screenInfo ? { screen: screenInfo, screenTrack: screenInfo.screenTrack } : {})
    });
  }

  if (req.method === 'POST' && p === '/api/screen/track') {
    let body = {};
    try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch {}
    const rejectInconsistent = (msg) => json(res, 409, {
      ok: false, code: 'inconsistent-track',
      error: msg || '歌词工程与当前歌曲不一致，请重新识别后再上屏'
    });
    try {
      if (body.clear === true || body.active === false) {
        const saved = screen.update({ track: null });
        try { sseBroadcast('screen', saved); } catch {}
        return json(res, 200, { ok: true, cleared: true, screen: saved, screenTrack: null });
      }
      let chosen = null;
      let chosenBinding = null;
      // 文件/曲库 ID 是最可靠的曲目身份，优先于前端缓存的 trackKey。
      if (body.songId || body.file) {
        chosen = resolveTrackTarget({ songId: body.songId, file: body.file, title: body.title, artist: body.artist });
        if (chosen && chosen.error) return json(res, chosen.status || 400, { ok: false, code: chosen.code || null, error: chosen.error });
      }
      if (!chosen && body.trackKey) {
        const b = trackBindings.get(String(body.trackKey));
        if (b) {
          chosen = { file: b.path || '', title: b.title || '', artist: b.artist || '', songId: b.songId || '', trackKey: b.trackKey };
          chosenBinding = b;
        }
      }
      if (!chosen) {
        const state = buildTrackState();
        if (state.track) chosen = state.track;
        if (!chosenBinding && state.binding) chosenBinding = state.binding;
      }
      let targetFile = chosen && chosen.file ? path.resolve(String(chosen.file)) : '';
      let targetSong = chosen && chosen.songId ? library.get(String(chosen.songId)) : (targetFile ? findLibraryByPath(targetFile) : null);
      if (!targetFile && targetSong && targetSong.path) targetFile = path.resolve(targetSong.path);
      if (!targetSong && targetFile) targetSong = findLibraryByPath(targetFile);
      if (body.songId && body.file && targetSong && targetSong.path && !sameTrackPath(String(body.file), targetSong.path)) {
        return rejectInconsistent('曲库歌曲与提交的文件路径不是同一首歌，请重新选择后再上屏');
      }
      if (body.trackKey && targetFile) {
        const byBodyKey = trackBindings.get(String(body.trackKey));
        if (byBodyKey && byBodyKey.path && !sameTrackPath(byBodyKey.path, targetFile)) return rejectInconsistent();
        if (byBodyKey && byBodyKey.projectId) {
          const bp = projects.load(byBodyKey.projectId);
          if (bp && projectOwnedByOtherFile(bp, targetFile)) return rejectInconsistent();
        }
      }
      if (!chosenBinding && targetFile) chosenBinding = trackBindings.findByPath(targetFile);
      if (!chosenBinding && chosen && chosen.trackKey) {
        const byKey = trackBindings.get(chosen.trackKey);
        if (byKey && bindingMatchesTarget({ ...chosen, file: targetFile }, byKey)) chosenBinding = byKey;
      }
      if (chosenBinding && !bindingMatchesTarget({ ...(chosen || {}), file: targetFile }, chosenBinding)) chosenBinding = null;

      let targetProjectId = (targetSong && targetSong.projectId) || (chosenBinding && chosenBinding.projectId) || '';
      let targetProject = targetProjectId ? projects.load(targetProjectId) : null;
      if (targetProject && targetFile && projectOwnedByOtherFile(targetProject, targetFile)) targetProject = null;
      if (targetProject && chosenBinding && chosenBinding.projectId && targetProject.id !== chosenBinding.projectId) targetProject = null;
      const expectedProjectId = targetProject ? targetProject.id : '';
      const expectedAudioId = (targetProject && targetProject.audioId) || (chosenBinding && chosenBinding.audioId) || '';

      if (body.projectId) {
        const requestedProject = projects.load(String(body.projectId));
        if (!requestedProject) return rejectInconsistent('指定的歌词工程不存在，请重新识别后再上屏');
        if (targetFile && projectOwnedByOtherFile(requestedProject, targetFile)) return rejectInconsistent();
        if (expectedProjectId && requestedProject.id !== expectedProjectId) return rejectInconsistent();
        const cmpTitle = String(body.title || (chosen && chosen.title) || '').trim();
        if (!targetFile && cmpTitle && !trackTitlesCompatible(requestedProject.name, cmpTitle)
          && !(chosen && trackTitlesCompatible(requestedProject.name, chosen.title))) {
          return rejectInconsistent();
        }
        if (chosenBinding && chosenBinding.projectId && chosenBinding.projectId !== requestedProject.id) return rejectInconsistent();
        targetProject = requestedProject;
      }
      if (body.audioId) {
        const requestedAudioId = String(body.audioId);
        if (expectedAudioId && requestedAudioId !== expectedAudioId) return rejectInconsistent();
        if (targetFile) {
          const byAudio = findProjectForAudio(requestedAudioId);
          if (byAudio && projectOwnedByOtherFile(byAudio, targetFile)) return rejectInconsistent();
        }
        if (!targetProject) {
          const byAudio = findProjectForAudio(requestedAudioId);
          if (byAudio) {
            const cmpTitle = String(body.title || (chosen && chosen.title) || '').trim();
            if (!targetFile && cmpTitle && !trackTitlesCompatible(byAudio.name, cmpTitle)) return rejectInconsistent();
            targetProject = byAudio;
          }
        }
      }
      if (chosenBinding && targetProject && chosenBinding.projectId && chosenBinding.projectId !== targetProject.id) return rejectInconsistent();

      const chosenTitle = String((chosen && chosen.title) || '').trim();
      const baseTitle = (!isGenericTrackTitle(chosenTitle) ? chosenTitle : '')
        || (targetSong && (targetSong.title || trackFileName(targetSong.name)))
        || (chosenBinding && chosenBinding.title)
        || (targetProject && targetProject.name)
        || (targetFile ? trackFileName(targetFile) : '现场曲目');
      const bodyTitle = String(body.title || '').trim();
      const projectName = targetProject && targetProject.name ? String(targetProject.name) : '';
      let displayTitle = baseTitle;
      if (bodyTitle && (trackTitlesCompatible(bodyTitle, baseTitle) || (projectName && trackTitlesCompatible(bodyTitle, projectName)))) {
        displayTitle = bodyTitle;
      } else if (projectName && trackTitlesCompatible(projectName, baseTitle)) {
        displayTitle = projectName;
      }
      const displayArtist = String(body.artist || (chosen && chosen.artist) || (chosenBinding && chosenBinding.artist) || '').trim();
      const info = setScreenTrackRecord({
        file: targetFile || (chosenBinding && chosenBinding.path) || '',
        title: displayTitle,
        artist: displayArtist,
        trackKey: (chosenBinding && chosenBinding.trackKey) || (chosen && chosen.trackKey) || '',
        songId: (targetSong && targetSong.id) || (chosen && chosen.songId) || '',
        audioId: targetProject ? (targetProject.audioId || expectedAudioId) : (chosenBinding && chosenBinding.audioId) || '',
        projectId: targetProject ? targetProject.id : '',
        binding: chosenBinding,
        styleName: body.styleName || '',
        styleKey: body.styleKey || '',
        materialId: body.materialId || ''
      });
      return json(res, 200, { ok: true, ...info });
    } catch (e) {
      return json(res, e.status || 400, { ok: false, code: e.code || null, error: e.message });
    }
  }

  if (req.method === 'POST' && p === '/api/track/writeback') {
    let body = {};
    try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch {}
    const target = String(body.target || 'serato').toLowerCase();
    if (!['serato', 'rekordbox', 'm3u8'].includes(target)) {
      return json(res, 400, { ok: false, error: '写回目标仅支持 serato / rekordbox / m3u8' });
    }
    let currentTarget = null;
    if (body.songId) currentTarget = resolveTrackTarget({ songId: body.songId, title: body.title, artist: body.artist });
    else if (body.file) currentTarget = resolveTrackTarget({ file: body.file, title: body.title, artist: body.artist });
    else if (body.trackKey) {
      const b = trackBindings.get(String(body.trackKey));
      currentTarget = b ? { file: b.path || '', title: b.title || '', artist: b.artist || '', trackKey: b.trackKey, source: 'binding' } : { error: '绑定不存在', status: 404 };
    } else {
      const state = buildTrackState();
      currentTarget = state.track || (state.binding ? { file: state.binding.path || '', title: state.binding.title || '', artist: state.binding.artist || '', trackKey: state.binding.trackKey, source: 'binding' } : null);
    }
    if (currentTarget && currentTarget.error) return json(res, currentTarget.status || 400, { ok: false, error: currentTarget.error });
    let binding = null;
    if (currentTarget) {
      const key = currentTarget.trackKey || trackKeyForTrack(currentTarget);
      binding = (key && trackBindings.get(key)) || (currentTarget.file ? trackBindings.findByPath(currentTarget.file) : null);
      if (binding) binding = bindingWithReady(binding, key || binding.trackKey);
    }
    let extra = null;
    if (currentTarget && currentTarget.file && binding && binding.timelineReady) {
      extra = {
        path: currentTarget.file,
        name: currentTarget.title || binding.title || trackFileName(currentTarget.file),
        artist: currentTarget.artist || binding.artist || '',
        durationMs: binding.durationMs || 0,
        addedAt: Date.now()
      };
    }
    const tracks = collectWritebackTracks(extra);
    if (!tracks.length) {
      return json(res, 400, { ok: false, code: 'no-recognized', error: '还没有已识别歌词的歌曲，请先识别后再写回读盘软件' });
    }
    try {
      let result;
      let note = '';
      if (target === 'serato') {
        const home = process.env.USERPROFILE || os.homedir();
        result = djExport.writeSeratoCrates(tracks.map(t => t.path), {
          home,
          crateName: body.crateName || djExport.DEFAULT_CRATE_NAME,
          createDir: true
        });
        note = djExport.SERATO_NOTE;
      } else if (target === 'rekordbox') {
        result = djExport.writeRekordboxXml(tracks, {
          dir: path.join(config.DATA_DIR, 'writeback'),
          playlistName: body.playlistName || djExport.DEFAULT_WRITEBACK_NAME
        });
        note = result.note;
      } else {
        result = djExport.writeM3u8(tracks, {
          dir: path.join(config.DATA_DIR, 'writeback'),
          name: body.playlistName || djExport.DEFAULT_WRITEBACK_NAME
        });
        note = result.note;
      }
      const info = {
        at: Date.now(),
        count: tracks.length,
        note,
        verified: result.verified !== false,
        file: target === 'serato'
          ? (result.written || []).map(x => x.file).join('; ')
          : result.file
      };
      if (binding && binding.trackKey) {
        const cur = trackBindings.get(binding.trackKey) || binding;
        trackBindings.upsert(binding.trackKey, {
          writeback: { ...(cur.writeback || {}), [target]: info }
        });
      }
      return json(res, 200, { ok: true, target, count: tracks.length, ...result, note, writeback: info, ...(target === 'serato' ? { mode: 'export-file', sqliteWrite: false } : {}) });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  if (req.method === 'POST' && p === '/api/rekordbox/connect') {
    try { return json(res, 200, { ok: true, rekordbox: rekordbox.connect() }); }
    catch (e) {
      return json(res, 400, { ok: false, error: e.message, code: e.code || null, rekordbox: rekordbox.snapshot() });
    }
  }
  if (req.method === 'POST' && p === '/api/rekordbox/disconnect') {
    return json(res, 200, { ok: true, rekordbox: rekordbox.disconnect() });
  }

  if (req.method === 'GET' && p === '/api/materials') {
    const owned = url.searchParams.get('owned') === '1';
    const zone = url.searchParams.get('zone') || '';
    if (cloudReady()) {
      try {
        const d = await cloud.request('GET', 'yinshu/material/index');
        const cloudRows = Array.isArray(d.list) ? d.list : [];
        const cloudMap = new Map(cloudRows.map(x => [String(x.code || x.id), x]));
        // 云端列表是素材库的唯一真源：已下架的云端素材从本地缓存/已购中剔除，避免下架后仍显示
        const syncRes = materials.syncCloud(cloudRows);
        for (const x of syncRes.removed || []) dropMaterialJob(String(x.id));
        for (const hid of syncRes.hidden || []) dropMaterialJob(String(hid));
        // 云端列表里不存在内置默认素材时，syncCloud 已记入 cloudOffline，list() 会直接过滤，避免下架后仍显示
        const local = materials.list({ owned: false });
        const seen = new Set();
        let merged = local.map(m => {
          const c = cloudMap.get(m.id);
          if (!c) return decorateMaterial(m);
          seen.add(m.id);
          const isOwned = cloudRowOwned(c) || !!m.owned;
          const price = cloudRowPrice(c);
          const cloudZone = cloudRowZone(c);
          const cloudThumb = cloudAssetUrl(c.thumb_url || '');
          const cloudFile = cloudAssetUrl(c.file_url || '');
          const localThumb = m.thumbUrl && m.thumbUrl !== '/assets/live-bg.jpg' ? m.thumbUrl : '';
          const cloudSize = cloudRowSize(c);
          return decorateMaterial({
            ...m,
            title: c.title || m.title,
            kind: c.kind || m.kind || '',
            zone: cloudZone,
            price,
            style: c.style || m.style,
            seconds: Number(c.seconds) || m.seconds,
            width: cloudSize.width || Number(m.width) || 0,
            height: cloudSize.height || Number(m.height) || 0,
            ...cloudRowCounts(c),
            owned: isOwned,
            downloadable: isOwned || price <= 0,
            thumbUrl: localThumb || cloudThumb || m.thumbUrl,
            cloudThumbUrl: cloudThumb,
            cloudFileUrl: cloudFile,
            cloud: true
          });
        });
        for (const c of cloudRows) {
          const code = String(c.code || c.id || '');
          if (!code || seen.has(code)) continue;
          if (zone && cloudRowZone(c) !== zone) continue;
          seen.add(code);
          // 已购/已领取/免费（0 积分）但本地还没有文件：自动补下载到本地（失败保留断点，供手动重试）
          if (cloudRowOwned(c) && !materials.fileOf(code)) {
            const j = materialJobFor(code);
            if (!j || j.status === 'ready') enqueueMaterialDownload(code, c);
          }
          merged.push(makeCloudOnlyMaterial(c));
        }
        if (zone) merged = merged.filter(m => (m.zone || 'free') === zone);
        if (owned) merged = merged.filter(m => m.owned);
        return json(res, 200, {
          ok: true, materials: merged,
          account: cloud.status().account || account.summary(),
          source: 'cloud'
        });
      } catch (e) {
        if (e.code === 401 || e.code === 402) return cloudError(res, e);
        return json(res, 200, {
          ok: true,
          materials: materials.list({ owned, zone }).map(decorateMaterial),
          account: cloud.status().account || account.summary(),
          source: 'local-cache', warning: e.message || '云端素材暂不可用'
        });
      }
    }
    return json(res, 200, { ok: true, materials: materials.list({ owned, zone, ignoreOffline: true }).map(decorateMaterial), account: account.summary() });
  }

  if (req.method === 'POST' && p === '/api/materials/upload') {
    const tmpDir = path.join(TMP, 'mat-' + crypto.randomUUID());
    try {
      let parsed;
      try {
        parsed = await parseMultipartStream(req, {
          uploadDir: tmpDir,
          maxTotalBytes: 2 * 1024 * 1024 * 1024,
          maxFileBytes: 2 * 1024 * 1024 * 1024,
          maxFieldBytes: 64 * 1024
        });
      } catch (e) {
        return json(res, e.status || 400, { ok: false, error: e.message });
      }
      const file = parsed.files.find(f => f.field === 'file');
      if (!file || !file.size) return json(res, 400, { ok: false, error: '没有收到视频文件' });
      const ext = (path.extname(file.filename || '') || '.mp4').toLowerCase();
      const isImage = ['.jpg', '.jpeg', '.png', '.webp', '.bmp'].includes(ext);
      if (!isImage && !['.mp4', '.mov', '.webm', '.mkv', '.m4v'].includes(ext)) {
        return json(res, 400, { ok: false, error: '只支持 mp4 / mov / webm / mkv / m4v / jpg / png / webp / bmp' });
      }

      const cfg = config.readConfig();
      const ff = audio.locate(cfg.app);
      const id = 'up-' + crypto.randomUUID().slice(0, 8);

      if (isImage) {
        const destName = id + ext;
        fs.copyFileSync(file.path, path.join(materials.DIR, destName));
        const item = materials.addUploaded({
          id, title: path.basename(file.filename || '本地图片', ext),
          seconds: 5, width: 0, height: 0,
          file: destName, thumb: destName
        });
        return json(res, 200, { ok: true, material: decorateMaterial(item), account: account.summary() });
      }

      if (!ff.ffmpeg || !ff.ffprobe) return json(res, 400, { ok: false, error: '缺少 ffmpeg/ffprobe，无法处理视频' });

      // 上传即做兼容处理：H.264/AAC + faststart，保持 4K 原分辨率（不默认降分辨率）
      const destName = id + '.mp4';
      const tmpOut = path.join(materials.DIR, id + '.out-' + Date.now() + '.mp4');
      let out;
      try {
        out = await materialMedia.normalizeToMp4(ff.ffmpeg, ff.ffprobe, file.path, tmpOut, { ext });
        const finalPath = path.join(materials.DIR, destName);
        try { if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath); } catch {}
        fs.renameSync(tmpOut, finalPath);
      } finally {
        try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
      }

      const thumbName = id + '.jpg';
      const thumbPath = path.join(materials.DIR, thumbName);
      let hasThumb = false;
      try { hasThumb = await materialMedia.makeThumb(ff.ffmpeg, path.join(materials.DIR, destName), thumbPath); } catch {}

      const item = materials.addUploaded({
        id,
        title: path.basename(file.filename || '本地素材', ext),
        seconds: out.duration,
        width: out.width || 0,
        height: out.height || 0,
        codec: 'h264',
        fps: out.info && out.info.videoFps,
        file: destName,
        thumb: hasThumb ? thumbName : ''
      });
      return json(res, 200, { ok: true, material: decorateMaterial(item), action: out.action, reason: out.reason, account: account.summary() });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  if (req.method === 'GET' && p === '/api/library') {
    const savedRoots = library.getRoots();
    const filter = {
      q: url.searchParams.get('q') || '',
      status: url.searchParams.get('status') || '',
      language: url.searchParams.get('language') || '',
      style: url.searchParams.get('style') || '',
      minBpm: Number(url.searchParams.get('minBpm')) || 0,
      maxBpm: Number(url.searchParams.get('maxBpm')) || 0,
      minDurationSec: Number(url.searchParams.get('minDurationSec')) || 0,
      maxDurationSec: Number(url.searchParams.get('maxDurationSec')) || 0
    };
    const songs = library.list(filter).map(x => {
      // 只有「识别结果仍然有效」的条目才算 recognized；有 projectId 但歌词不足/校验不过的降级为 new。
      const ok = x.status === 'recognized' ? recognizedSongOk(x).ok : false;
      return { ...x, status: ok ? 'recognized' : (x.status === 'recognized' ? 'new' : (x.status || 'new')) };
    }).filter(x => {
      const st = String(filter.status || '').trim();
      return !st || st === 'all' || x.status === st;
    });
    // 同步进来的歌曲（读盘软件自动/手动识别产生的绑定）也要出现在曲库列表中；
    // 已存在于扫描曲库的按路径或工程合并识别状态，未扫描到的作为「同步入库」条目补充。
    const syncedKeys = new Set();
    for (const b of trackBindings.list()) {
      if (!b || !b.projectId) continue;
      const pj = projects.load(b.projectId);
      const projOk = !!(pj && pj.timeline && Array.isArray(pj.timeline.segments) && pj.timeline.segments.length >= 1);
      if (!projOk) continue;
      const normB = trackBindingsKeyPath(b.path || '');
      let hit = normB ? songs.find(s => s.path && trackBindingsKeyPath(s.path) === normB) : null;
      if (!hit && b.projectId) hit = songs.find(s => s.projectId === b.projectId);
      if (hit) {
        if (hit.status !== 'recognized') {
          hit.status = 'recognized';
          hit.projectId = hit.projectId || b.projectId;
          hit.audioId = hit.audioId || b.audioId || '';
          hit.durationMs = hit.durationMs || Number(b.durationMs) || 0;
        }
        hit.synced = true;
        if (!hit.trackKey) hit.trackKey = b.trackKey || '';
        continue;
      }
      const name = String(b.title || (b.path ? trackFileName(b.path) : '') || '同步曲目').trim();
      const q = String(filter.q || '').trim().toLowerCase();
      if (q && !name.toLowerCase().includes(q) && !String(b.path || '').toLowerCase().includes(q)) continue;
      if (filter.status && filter.status !== 'all' && filter.status !== 'recognized') continue;
      const synthId = 'sync:' + (b.trackKey || b.projectId);
      if (syncedKeys.has(synthId)) continue;
      syncedKeys.add(synthId);
      songs.push({
        id: synthId,
        name,
        path: b.path || '',
        status: 'recognized',
        durationMs: Number(b.durationMs) || 0,
        projectId: b.projectId || '',
        audioId: b.audioId || '',
        sha256: b.sha256 || '',
        trackKey: b.trackKey || '',
        synced: true,
        source: 'sync',
        recognizedAt: b.recognizedAt || 0
      });
    }
    // facets 按接口返回的有效状态统计，避免界面筛「已识别」数量对不上。
    const statuses = new Map();
    for (const x of songs) statuses.set(x.status, (statuses.get(x.status) || 0) + 1);
    const facets = { ...library.facets(), statuses: [...statuses].map(([status, count]) => ({ status, count })) };
    const totalSongs = songs.length;
    // 可选服务端分页：不传 page 时保持全量返回（批量识别 / 串烧等需要完整曲库）
    const pageSizeRaw = Number(url.searchParams.get('pageSize')) || 0;
    const pageRaw = Number(url.searchParams.get('page')) || 0;
    if (pageRaw > 0 && pageSizeRaw > 0) {
      const pageSize = Math.max(1, Math.min(200, pageSizeRaw));
      const pageCount = Math.max(1, Math.ceil(totalSongs / pageSize));
      const page = Math.min(pageCount, Math.max(1, pageRaw));
      const start = (page - 1) * pageSize;
      return json(res, 200, {
        ok: true, roots: savedRoots, scanPrefs: library.getPrefs(), songs: songs.slice(start, start + pageSize), facets, filter,
        total: totalSongs, page, pageSize, pageCount
      });
    }
    return json(res, 200, { ok: true, roots: savedRoots, scanPrefs: library.getPrefs(), songs, facets, filter, total: totalSongs });
  }

  /* ---------- 我的曲库：DJ 自定义歌单（可建多个，从全部曲库选歌组成） ---------- */
  const CUSTOM_LIB_FILE = path.join(config.DATA_DIR, 'my-libraries.json');
  const readCustomLibs = () => {
    try {
      const j = JSON.parse(fs.readFileSync(CUSTOM_LIB_FILE, 'utf8'));
      return Array.isArray(j.libraries) ? j.libraries : [];
    } catch { return []; }
  };
  const writeCustomLibs = (list) => {
    if (!fs.existsSync(config.DATA_DIR)) fs.mkdirSync(config.DATA_DIR, { recursive: true });
    const tmp = CUSTOM_LIB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, libraries: list }, null, 2), 'utf8');
    fs.renameSync(tmp, CUSTOM_LIB_FILE);
    return list;
  };
  if (req.method === 'GET' && p === '/api/library/custom') {
    return json(res, 200, { ok: true, libraries: readCustomLibs() });
  }
  if (req.method === 'POST' && p === '/api/library/custom') {
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const name = String(body.name || '').trim().slice(0, 60);
      if (!name) return json(res, 400, { ok: false, error: '请填写曲库名称' });
      const songIds = Array.isArray(body.songIds)
        ? Array.from(new Set(body.songIds.map(x => String(x || '').trim()).filter(Boolean))).slice(0, 2000)
        : [];
      const list = readCustomLibs();
      const now = Date.now();
      let item = body.id ? list.find(x => x.id === String(body.id)) : null;
      if (item) {
        item.name = name; item.songIds = songIds; item.updatedAt = now;
      } else {
        item = { id: crypto.randomUUID(), name, songIds, createdAt: now, updatedAt: now };
        list.unshift(item);
      }
      writeCustomLibs(list);
      return json(res, 200, { ok: true, library: item, libraries: list });
    } catch (e) { return json(res, 400, { ok: false, error: e.message || '保存失败' }); }
  }
  if (req.method === 'POST' && p === '/api/library/custom/delete') {
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const id = String(body.id || '');
      const list = readCustomLibs().filter(x => x.id !== id);
      writeCustomLibs(list);
      return json(res, 200, { ok: true, libraries: list });
    } catch (e) { return json(res, 400, { ok: false, error: e.message || '删除失败' }); }
  }

  if (req.method === 'POST' && p === '/api/library/meta') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 2000) : [];
    if (!ids.length) return json(res, 400, { ok: false, error: '请选择歌曲' });
    const patch = {};
    if (typeof body.style === 'string') patch.style = body.style.slice(0, 40);
    if (typeof body.language === 'string' && ['zh', 'en', 'yue', 'mixed', 'none', ''].includes(body.language)) patch.language = body.language;
    if (typeof body.status === 'string') patch.status = body.status;
    for (const key of ['title', 'artist', 'album', 'musicalKey']) {
      if (typeof body[key] === 'string') patch[key] = body[key];
    }
    for (const key of ['bpm', 'durationMs']) {
      if (body[key] !== undefined && body[key] !== null && body[key] !== '' && Number.isFinite(Number(body[key]))) patch[key] = Number(body[key]);
    }
    if (!Object.keys(patch).length) return json(res, 400, { ok: false, error: '没有要更新的曲目字段' });
    const updated = library.updateMany(ids, patch);
    return json(res, 200, { ok: true, updated: updated.length, facets: library.facets() });
  }

  /* ---------- 曲库管理：重复检测 / 清理索引（不删磁盘文件）/ 智能歌单 ---------- */
  if (req.method === 'GET' && p === '/api/library/duplicates') {
    return json(res, 200, { ok: true, ...library.duplicates() });
  }
  if (req.method === 'POST' && p === '/api/library/dedupe') {
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      if (body.dryRun) return json(res, 200, { ok: true, dryRun: true, ...library.duplicates() });
      const out = library.dedupe({ ids: Array.isArray(body.ids) ? body.ids : [] });
      return json(res, 200, { ok: true, ...out, note: '只从曲库索引移除重复条目，不会删除磁盘上的音频文件' });
    } catch (e) { return json(res, 400, { ok: false, error: e.message || '去重失败' }); }
  }
  if (req.method === 'GET' && p === '/api/library/playlists') {
    return json(res, 200, { ok: true, playlists: library.listPlaylists() });
  }
  if (req.method === 'POST' && p === '/api/library/playlists') {
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      if (body.action === 'delete' || req.method === 'DELETE') {
        const ok = library.deletePlaylist(String(body.id || ''));
        return json(res, 200, { ok: true, deleted: ok, playlists: library.listPlaylists() });
      }
      const pl = library.savePlaylist(body);
      return json(res, 200, { ok: true, playlist: pl, playlists: library.listPlaylists() });
    } catch (e) { return json(res, 400, { ok: false, error: e.message || '保存智能歌单失败' }); }
  }
  if (req.method === 'GET' && p.startsWith('/api/library/playlists/') && p.length > '/api/library/playlists/'.length) {
    const id = decodeURIComponent(p.slice('/api/library/playlists/'.length));
    const out = library.applyPlaylist(id);
    if (!out) return json(res, 404, { ok: false, error: '智能歌单不存在' });
    return json(res, 200, { ok: true, ...out, total: out.items.length });
  }

  /* ---------- 导出 Serato crate 文件（.crate，仅文件导出，不直接写 Serato SQLite 曲库） ---------- */
  if (req.method === 'GET' && p === '/api/library/serato-crates') {
    const home = process.env.USERPROFILE || os.homedir();
    const crates = djExport.listCrates({ home });
    return json(res, 200, { ok: true, ...crates });
  }

  if (req.method === 'POST' && p === '/api/library/serato-crate') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const ids = Array.isArray(body.ids) ? body.ids : [];
    const all = library.list();
    // 选曲顺序：用户显式勾选的优先；否则只要「识别结果仍然有效」的歌曲。
    let picked = ids.length ? ids.map(id => library.get(id)).filter(Boolean) : [];
    if (!ids.length) {
      picked = all.filter(x => recognizedSongOk(x).ok);
      if (!picked.length) {
        return json(res, 400, {
          ok: false, code: 'no-recognized',
          error: '歌曲库里没有识别结果有效的歌曲（至少 2 句歌词且结果可校验）',
          rejected: all.map(s => { const c = recognizedSongOk(s); return { id: s.id, name: s.name, reason: c.reason }; }).filter(x => x.reason !== 'no-path' && x.reason !== 'no-project')
        });
      }
    }
    if (!picked.length) return json(res, 400, { ok: false, error: '歌曲库为空，请先扫描目录' });
    // 只写「识别结果仍然有效」的歌曲；把被过滤掉的条目和原因带回去，界面/接口不再假装全都已识别。
    const rejected = [];
    const files = [];
    const skipped = [];
    for (const s of picked) {
      const check = recognizedSongOk(s);
      if (!check.ok) { rejected.push({ id: s.id, name: s.name, reason: check.reason }); continue; }
      if (s.path && fs.existsSync(s.path)) files.push(s.path);
      else skipped.push(s.name);
    }
    if (!files.length) {
      return json(res, 400, {
        ok: false, code: 'no-recognized',
        error: '没有识别结果有效的歌曲可导出（至少需要 2 句歌词且结果可校验）',
        rejected, skipped
      });
    }
    try {
      const home = process.env.USERPROFILE || os.homedir();
      const r = djExport.writeSeratoCrates(files, {
        home,
        crateName: body.crateName || djExport.DEFAULT_CRATE_NAME,
        createDir: body.createDir !== false
      });
      return json(res, 200, {
        ok: true, ...r, count: files.length, rejected, skipped,
        mode: 'export-file', sqliteWrite: false,
        note: djExport.SERATO_NOTE
      });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  if (req.method === 'GET' && p === '/api/library/serato-crate.crate') {
    const ids = new Set(String(url.searchParams.get('ids') || '').split(',').filter(Boolean));
    const list = library.list().filter(x => !ids.size || ids.has(x.id)).filter(x => x.path && fs.existsSync(x.path) && recognizedSongOk(x).ok);
    if (!list.length) return json(res, 404, { ok: false, error: '没有可导出的歌曲' });
    const home = process.env.USERPROFILE || os.homedir();
    const { groups } = djExport.seratoTargets(list.map(x => x.path), { home });
    const rels = [...groups.values()].flat();
    const buffer = djExport.crateBuffer(rels);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': buffer.length,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(djExport.DEFAULT_CRATE_NAME + '.crate')}`
    });
    return res.end(buffer);
  }

  if (req.method === 'GET' && p === '/api/library/rekordbox.xml') {
    const ids = new Set(String(url.searchParams.get('ids') || '').split(',').filter(Boolean));
    const list = library.list().filter(x => !ids.size || ids.has(x.id));
    const xml = djExport.rekordboxXml(list.map(x => ({
      path: x.path, name: x.name, artist: '', durationMs: x.durationMs, addedAt: x.addedAt
    })), { playlistName: '音术 Super DJ Mix 歌曲库' });
    res.writeHead(200, {
      'Content-Type': 'application/xml; charset=utf-8',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('yinshu-rekordbox-' + Date.now() + '.xml')}`
    });
    return res.end(xml);
  }

  if (req.method === 'POST' && p === '/api/library/roots') {
    let body = {};
    try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch {}
    const inputs = Array.isArray(body.roots) ? body.roots : (body.root ? [body.root] : []);
    let roots = library.getRoots();
    try {
      for (const r of inputs) {
        const s = String(r || '').trim();
        if (!s) continue;
        roots = library.rememberRoot(s);
      }
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message, roots: library.getRoots() });
    }
    return json(res, 200, { ok: true, roots });
  }

  if (req.method === 'POST' && p === '/api/library/scan') {
    let body = {};
    try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch {}
    try {
      const r = await library.scanAsync(body.root);
      return json(res, 200, { ok: true, ...r });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message, roots: library.getRoots() });
    }
  }

  /* ---------- 外接 U 盘 / 移动硬盘检测与扫描 ---------- */
  if (req.method === 'GET' && p === '/api/library/drives') {
    try {
      const payload = await getExternalDrivesPayload({ force: url.searchParams.get('refresh') === '1' });
      return json(res, 200, payload);
    } catch (e) {
      return json(res, 200, { ok: false, platform: process.platform, drives: [], prefs: library.getPrefs(), error: e.message, lastScan: externalScanState.lastScan });
    }
  }
  if (req.method === 'POST' && p === '/api/library/drives/scan') {
    let body = {};
    try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch {}
    try {
      let targets = [];
      if (body.all === true || (!body.path && !(Array.isArray(body.paths) && body.paths.length))) {
        const info = await getExternalDrivesPayload({ force: true });
        targets = (info.drives || []).slice();
      } else {
        const rawList = Array.isArray(body.paths) ? body.paths : [body.path];
        const detected = new Map((externalScanState.drives || []).map(d => [String(d.path || '').toLowerCase().replace(/[\\/]+$/, ''), d]));
        for (const raw of rawList) {
          const s = String(raw || '').trim();
          if (!s) continue;
          if (!path.isAbsolute(s)) throw new Error('请填写绝对路径');
          let abs;
          try { abs = path.resolve(s); } catch { throw new Error('目录路径无效'); }
          let st = null;
          try { st = fs.statSync(abs); } catch {}
          if (!st || !st.isDirectory()) throw new Error('外接设备目录不存在或已拔出：' + abs);
          const hit = detected.get(abs.toLowerCase().replace(/[\\/]+$/, ''));
          targets.push(hit || { path: abs, label: path.basename(abs) || abs, name: path.basename(abs) || abs, serial: '', size: 0, platform: process.platform });
        }
      }
      if (!targets.length) {
        return json(res, 200, { ok: true, scanned: 0, added: 0, results: [], roots: library.getRoots(), prefs: library.getPrefs(), lastScan: externalScanState.lastScan, message: '未检测到外接 U 盘 / 移动硬盘' });
      }
      const results = [];
      let scanned = 0; let added = 0; let total = 0;
      for (const d of targets) {
        await new Promise(r => setImmediate(r));
        // 手动扫描前先占位，避免看门狗/poll 同时自动再扫一次
        externalScanState.autoScanned.set(externalDriveKey(d), Date.now());
        const entry = await externalScanDrive(d, { auto: false });
        if (entry.error) externalScanState.autoScanned.delete(externalDriveKey(d));
        results.push(entry);
        scanned += entry.scanned; added += entry.added; total = Math.max(total, entry.total);
      }
      return json(res, 200, {
        ok: true, scanned, added, total, results,
        roots: library.getRoots(), prefs: library.getPrefs(), lastScan: externalScanState.lastScan
      });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message, roots: library.getRoots() });
    }
  }
  if (req.method === 'POST' && p === '/api/library/scan-prefs') {
    let body = {};
    try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch {}
    try {
      const prefs = library.setPrefs({ autoDetectExternal: body.autoDetectExternal !== false });
      if (prefs.autoDetectExternal) {
        setTimeout(() => { refreshExternalDrivesAndAutoScan('prefs-on').catch(() => {}); }, 50);
      }
      return json(res, 200, { ok: true, prefs });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message, prefs: library.getPrefs() });
    }
  }

/* ---------- 曲库识别：走统一识别任务（上传 → 服务端排队/计费 → 写回原曲库条目） ---------- */
  if (req.method === 'POST' && p === '/api/library/batch-recognize') {
    const results = [];
    try {
      if (!cloud.readSession()) {
        const authErr = cloudLoginRequiredPayload();
        return json(res, authErr.status, { ...authErr.body, results: [] });
      }
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const ids = Array.isArray(body.ids) ? body.ids.slice(0, 20) : [];
      if (!ids.length) return json(res, 400, { ok: false, error: '请选择歌曲', results: [] });
      let totalCost = 0;
      for (const id of ids) {
        const song = library.get(String(id));
        if (!song) { results.push({ id, ok: false, error: '歌曲不存在' }); continue; }
        let okFile = false;
        try { okFile = fs.statSync(song.path).isFile(); } catch {}
        if (!okFile) {
          const msg = '找不到这首歌的音频文件：' + (song.path || '');
          try { library.update(song.id, { status: 'error', lastError: msg }); } catch {}
          results.push({ id, ok: false, error: msg });
          continue;
        }
        try {
          const run = await runSyncRecognitionTask({
            srcPath: song.path, name: song.name, language: 'zh', libraryId: song.id, source: 'library'
          });
          const done = run.ok ? run.task : null;
          const timeline = done && done.result && done.result.timeline;
          if (!timeline || !Array.isArray(timeline.segments) || !timeline.segments.length) {
            const msg = run.error || (done && (done.error || done.message)) || '识别未完成';
            try { library.update(song.id, { status: 'error', lastError: msg }); } catch {}
            results.push({ id, ok: false, error: msg, code: run.code || (done && done.errorCode) || 'recognition-failed' });
            continue;
          }
          const cost = Number(done.billed_minutes) || Number(done.result.credits && done.result.credits.cost) || 0;
          totalCost += cost;
          results.push({
            id, ok: true,
            audioId: done.result.audioId || done.audioId,
            projectId: done.result.projectId || '',
            cost,
            cached: !!(done.cached || done.result.cached),
            durationMs: Number(timeline.durationMs) || 0,
            lines: timeline.segments.length
          });
        } catch (e) {
          const msg = (e && e.message) || '识别失败';
          try { library.update(song.id, { status: 'error', lastError: msg }); } catch {}
          results.push({ id, ok: false, error: msg, code: (e && e.code) || null });
          if (e && ['login-required', 'cloud-login-required'].includes(e.code)) break;
        }
      }
      let finalAccount = null;
      try { finalAccount = await cloudAccountSummary(0); } catch {}
      return json(res, 200, {
        ok: results.some(x => x.ok),
        results,
        cost: totalCost,
        ...(finalAccount ? { account: finalAccount } : {}),
        source: 'cloud'
      });
    } catch (e) {
      return json(res, e.status || 400, { ok: false, error: e.message, results });
    }
  }

  /* ---------- 曲库已识别歌词：读取 / 弹窗编辑保存 ---------- */

  if (req.method === 'GET' && p === '/api/library/lyrics') {
    const id = String(url.searchParams.get('id') || '');
    const song = library.get(id);
    if (!song) return json(res, 404, { ok: false, error: '歌曲不存在' });
    let proj = song.projectId ? projects.load(song.projectId) : null;
    if (!proj && song.audioId) proj = findProjectForAudio(song.audioId);
    if (!proj || !proj.timeline || !Array.isArray(proj.timeline.segments) || !proj.timeline.segments.length) {
      return json(res, 404, { ok: false, error: '这首歌还没有可编辑的歌词工程，请先识别' });
    }
    return json(res, 200, {
      ok: true,
      song: { id: song.id, name: song.name, path: song.path, status: song.status },
      projectId: proj.id,
      audioId: proj.audioId || '',
      durationMs: Number(proj.timeline.durationMs) || Number(song.durationMs) || 0,
      timeline: proj.timeline
    });
  }

  if (req.method === 'POST' && p === '/api/library/lyrics') {
    try {
      const body = JSON.parse((await readBody(req, 8 * 1024 * 1024)).toString('utf8') || '{}');
      const id = String(body.id || '');
      const song = library.get(id);
      if (!song) return json(res, 404, { ok: false, error: '歌曲不存在' });
      let proj = song.projectId ? projects.load(song.projectId) : null;
      if (!proj && song.audioId) proj = findProjectForAudio(song.audioId);
      if (!proj) return json(res, 400, { ok: false, error: '这首歌还没有可编辑的歌词工程，请先识别' });
      const durationMs = Number(body.durationMs) || Number(proj.timeline && proj.timeline.durationMs) || Number(song.durationMs) || 0;
      const rawSegments = body.timeline && Array.isArray(body.timeline.segments)
        ? body.timeline.segments
        : (Array.isArray(body.segments) ? body.segments : []);
      const segments = rawSegments.map(s => {
        const seg = {
          startMs: Math.max(0, Math.round(Number(s && s.startMs) || 0)),
          endMs: Math.max(0, Math.round(Number(s && s.endMs) || 0)),
          text: String(s && s.text != null ? s.text : '')
        };
        if (s && Array.isArray(s.words) && s.words.length) seg.words = s.words;
        return seg;
      });
      const timeline = normalizeEdited({ durationMs, segments });
      const saved = projects.save({
        id: proj.id,
        name: proj.name,
        audioId: proj.audioId,
        audio: proj.audio || {},
        timeline,
        backgroundClips: Array.isArray(proj.backgroundClips) ? proj.backgroundClips : [],
        style: proj.style || null,
        source: proj.source || 'asr',
        meta: proj.meta || {}
      });
      registerVerifiedProject(saved);
      registerVerifiedTimeline(song, timeline);
      if (saved.audioId) {
        songs.set(saved.audioId, timeline);
        saveSubtitle(saved.audioId, timeline);
      }
      if (song.projectId !== saved.id || song.status !== 'recognized') {
        library.update(id, { projectId: saved.id, status: 'recognized', lastError: '' });
      }
      const updated = library.get(id);
      return json(res, 200, {
        ok: true,
        projectId: saved.id,
        lineCount: timeline.segments.length,
        durationMs: Number(timeline.durationMs) || durationMs,
        timeline,
        song: updated ? { ...updated, status: 'recognized' } : null,
        updatedAt: saved.updatedAt
      });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message || '歌词保存失败' });
    }
  }

  const libMatch = /^\/api\/library\/([a-f0-9]{16})(\/file)?$/.exec(p);
  if (libMatch) {
    const song = library.get(libMatch[1]);
    if (!song) return json(res, 404, { ok: false, error: '歌曲不存在' });
    if (libMatch[2] === '/file') {
      const type = MIME[path.extname(song.path).toLowerCase()] || 'application/octet-stream';
      return serveMedia(req, res, song.path, type);
    }
    if (req.method === 'DELETE') {
      const proj = song.projectId ? projects.load(song.projectId) : null;
      const audioId = (proj && proj.audioId) || '';
      let purgedCache = 0;
      if (audioId) {
        try { purgedCache += recognitionCache.removeAudio(audioId); } catch {}
        try { songs.delete(audioId); } catch {}
      }
      if (song.sha256) {
        try { purgedCache += recognitionCache.removeSha(song.sha256); } catch {}
      }
      if (song.projectId) {
        try { projects.remove(song.projectId, true); } catch {}
      }
      library.remove(song.id);
      // 同步清理「我的曲库」里的引用，避免留下失效歌曲 ID
      try {
        const libs = readCustomLibs();
        let changed = false;
        for (const lib of libs) {
          if (!Array.isArray(lib.songIds)) continue;
          const next = lib.songIds.filter(x => String(x) !== song.id);
          if (next.length !== lib.songIds.length) { lib.songIds = next; changed = true; }
        }
        if (changed) writeCustomLibs(libs);
      } catch {}
      return json(res, 200, { ok: true, removed: song.name, purgedCache, purgedProject: !!song.projectId });
    }
    return json(res, 200, { ok: true, song });
  }

  if (req.method === 'GET' && p === '/api/recognition-history') {
    return json(res, 200, { ok: true, items: recognitionHistory.list(url.searchParams.get('q') || '') });
  }

  if (req.method === 'POST' && p === '/api/recognition-history/reuse') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const item = recognitionHistory.get(body.id);
    if (!item) return json(res, 404, { ok: false, error: '识别记录不存在' });
    const hit = item.cacheKey ? recognitionCache.get(item.cacheKey) : null;
    const audioId = (hit && hit.entry.audioId) || item.audioId;
    const timeline = (hit && hit.timeline) || loadSubtitle(audioId);
    if (!audioId || !timeline || !Array.isArray(timeline.segments)) {
      return json(res, 404, { ok: false, code: 'cache-missing', error: '缓存或音频已失效，请重新识别' });
    }
    registerAudio(audioId, { name: item.name, durationMs: item.durationMs });
    if (!audioStore.get(audioId)) {
      return json(res, 404, { ok: false, code: 'audio-missing', error: '音频文件已丢失，请重新识别' });
    }
    let project = item.projectId ? projects.load(item.projectId) : null;
    if (!project) {
      project = projects.save({
        name: item.name.replace(/\.[^.]+$/, ''),
        audioId,
        timeline,
        audio: { name: item.name, durationMs: item.durationMs },
        source: 'history'
      });
      recognitionHistory.update(item.id, { projectId: project.id });
    }
    songs.set(audioId, timeline);
    return json(res, 200, {
      ok: true, projectId: project.id, audioId,
      projectUrl: `/?project=${encodeURIComponent(project.id)}`
    });
  }

  if (req.method === 'GET' && p === '/api/convert') {
    return json(res, 200, { ok: true, jobs: converter.list(), formats: Object.keys(converter.FORMATS) });
  }

  // 上传网易云 .ncm 并直接发起格式转换（用户本地文件，解密为原始音频后交由 ffmpeg 转目标格式）
  if (req.method === 'POST' && p === '/api/convert/upload') {
    const fmt = url.searchParams.get('format') || 'mp3';
    if (!converter.FORMATS[fmt]) return json(res, 400, { ok: false, error: '不支持的目标格式' });
    const tmpDir = path.join(TMP, 'conv-' + crypto.randomUUID());
    try {
      let parsed;
      try {
        parsed = await parseMultipartStream(req, {
          uploadDir: tmpDir,
          maxTotalBytes: 300 * 1024 * 1024,
          maxFileBytes: 300 * 1024 * 1024,
          maxFieldBytes: 64 * 1024
        });
      } catch (e) {
        return json(res, e.status || 400, { ok: false, error: e.message });
      }
      const file = parsed.files.find(f => f.field === 'file');
      if (!file || !file.size) return json(res, 400, { ok: false, error: '没有收到 .ncm 文件' });
      const ext = path.extname(file.filename || '').toLowerCase();
      if (ext !== '.ncm') return json(res, 400, { ok: false, error: '只支持网易云音乐 .ncm 文件' });
      const cfg = config.readConfig();
      const ff = audio.locate(cfg.app);
      if (!ff.ffmpeg) return json(res, 400, { ok: false, error: '缺少 ffmpeg' });
      const upDir = path.join(converter.DIR, 'uploads');
      fs.mkdirSync(upDir, { recursive: true });
      const dest = path.join(upDir, 'src-' + crypto.randomUUID().slice(0, 8) + '.ncm');
      fs.copyFileSync(file.path, dest);
      const title = path.basename(file.filename || '网易云音乐.ncm').replace(/\.ncm$/i, '');
      try {
        const job = converter.start({ ffmpeg: ff.ffmpeg, path: dest, format: fmt, title });
        return json(res, 200, { ok: true, job: converter.get(job.id) });
      } catch (e) {
        try { fs.unlinkSync(dest); } catch {}
        return json(res, 400, { ok: false, error: e.message });
      }
    } catch (e) {
      return json(res, 500, { ok: false, error: e.message });
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
  }

  if (req.method === 'POST' && p === '/api/convert') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const cfg = config.readConfig();
    const ff = audio.locate(cfg.app);
    let src = body.path;
    let title = body.title || '';
    if (body.id) {
      const song = library.get(body.id);
      if (!song) return json(res, 404, { ok: false, error: '歌曲不存在' });
      src = song.path;
      title = song.name;
    }
    try {
      const job = converter.start({ ffmpeg: ff.ffmpeg, path: src, format: body.format || 'mp3', title });
      return json(res, 200, { ok: true, job: converter.get(job.id) });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  const convMatch = /^\/api\/convert\/([a-f0-9-]{36})(\/file|\/cancel)?$/.exec(p);
  if (convMatch) {
    const job = converter.get(convMatch[1]);
    if (!job) return json(res, 404, { ok: false, error: '转换任务不存在' });
    if (convMatch[2] === '/cancel') {
      converter.cancel(job.id);
      return json(res, 200, { ok: true });
    }
    if (convMatch[2] === '/file') {
      if (job.status !== 'done') return json(res, 404, { ok: false, error: '文件尚未生成' });
      const file = converter.fileOf(job.id);
      const ext = path.extname(file || '').toLowerCase();
      return serveMedia(req, res, file, MIME[ext] || 'application/octet-stream');
    }
    return json(res, 200, { ok: true, job });
  }
  if (p === '/api/live/medley' || p.startsWith('/api/live/medley/')) {
    refreshMedleyLyricsBridge(); // 新识别歌曲可被目标分析器读到 .live-lyrics 歌词真值
    const handled = await medleyStudio304.handle(req, res, url);
    if (handled) return;
    return json(res, 404, { ok: false, error: '串烧接口不存在' });
  }

  if (req.method === 'POST' && p === '/api/medley/analyze') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 20) : [];
    if (!ids.length) return json(res, 400, { ok: false, error: '请选择歌曲' });
    const cfg = config.readConfig();
    const ff = audio.locate(cfg.app);
    if (!ff.ffmpeg) return json(res, 400, { ok: false, error: '找不到 ffmpeg' });
    const tracks = [];
    for (const id of ids) {
      const song = library.get(id);
      if (!song) { tracks.push({ id, ok: false, error: '歌曲不存在' }); continue; }
      try {
        const a = await analyzeSong(song, ff.ffmpeg);
        tracks.push({ id, name: song.name, ok: true, ...a });
      } catch (e) {
        tracks.push({ id, name: song.name, ok: false, error: e.message });
      }
    }
    return json(res, 200, { ok: true, tracks });
  }

  if (req.method === 'GET' && (p === '/api/separate' || p === '/api/separate/engine')) {
    const engine = separator.engine();
    if (p === '/api/separate/engine') return json(res, 200, { ok: true, engine });
    return json(res, 200, { ok: true, jobs: separator.list(), engine });
  }

  if (req.method === 'POST' && p === '/api/separate') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const song = library.get(String(body.id || ''));
    if (!song) return json(res, 400, { ok: false, error: '歌曲不存在' });
    const cfg = config.readConfig();
    const ff = audio.locate(cfg.app);
    try {
      const job = separator.start({
        ffmpeg: ff.ffmpeg, id: song.id, name: song.name, file: song.path,
        mode: ['vocal', 'drums', 'instrumental'].includes(body.mode) ? body.mode : 'instrumental',
        format: ['mp3', 'wav', 'flac'].includes(body.format) ? body.format : 'mp3'
      });
      return json(res, 200, { ok: true, job, engine: separator.engine() });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message, engine: separator.engine() });
    }
  }

  const sepMatch = /^\/api\/separate\/([a-f0-9-]{36})(\/file|\/cancel)?$/.exec(p);
  if (sepMatch) {
    const job = separator.get(sepMatch[1]);
    if (!job) return json(res, 404, { ok: false, error: '分离任务不存在' });
    if (sepMatch[2] === '/cancel') {
      const cancelled = separator.cancel(job.id);
      return json(res, 200, { ok: true, job: cancelled || job });
    }
    if (sepMatch[2] === '/file') {
      const mode = String(url.searchParams.get('mode') || '').trim();
      const filePath = separator.fileFor(job.id, mode) || job.file || '';
      if (job.status !== 'done' || !filePath || !fs.existsSync(filePath)) return json(res, 404, { ok: false, error: '文件还没生成' });
      const ext = path.extname(filePath).toLowerCase();
      const dlFlag = String(url.searchParams.get('download') || '').toLowerCase();
      const extra = {};
      if (dlFlag === '1' || dlFlag === 'true' || dlFlag === 'yes') {
        const rawName = String(job.name || 'audio');
        const baseName = (path.basename(rawName, path.extname(rawName)) || 'audio').replace(/[\\/:*?"<>|\r\n]+/g, '_');
        const label = { vocal: '人声', instrumental: '伴奏', drums: '鼓点' }[mode] || ({ vocal: '人声', instrumental: '伴奏', drums: '鼓点' }[job.mode] || '音频');
        const dlName = baseName + '_' + label + ext;
        extra['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(dlName)}`;
      }
      return serveMedia(req, res, filePath, MIME[ext] || AUDIO_MIME[ext] || 'application/octet-stream', extra);
    }
    return json(res, 200, { ok: true, job });
  }

  if (req.method === 'GET' && p === '/api/medley') {
    return json(res, 200, { ok: true, jobs: medley.list() });
  }

  if (req.method === 'GET' && p === '/api/medley/transitions') {
    return json(res, 200, { ok: true, transitions: medley.TRANSITIONS });
  }

  /* 串烧双轨波形：一次返回多首歌的峰值数组 */
  if (req.method === 'POST' && p === '/api/medley/waveforms') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const ids = Array.isArray(body.ids) ? body.ids.slice(0, 12) : [];
    const buckets = Math.max(40, Math.min(240, Number(body.buckets) || 120));
    const cfg = config.readConfig();
    const ff = audio.locate(cfg.app);
    if (!ff.ffmpeg) return json(res, 400, { ok: false, error: '找不到 ffmpeg' });
    const tracks = [];
    for (const id of ids) {
      const song = library.get(id);
      if (!song) { tracks.push({ id, error: '歌曲不存在' }); continue; }
      try {
        const w = await waveform.waveformOf(ff.ffmpeg, song.path, { buckets, seconds: 180 });
        let durationMs = song.durationMs || 0;
        if (!durationMs && ff.ffprobe) {
          try { durationMs = Math.round((await audio.probeDuration(ff.ffprobe, song.path)).duration * 1000); } catch {}
        }
        tracks.push({ id: song.id, name: song.name, durationMs, ...w });
      } catch (e) {
        tracks.push({ id, name: song.name, error: e.message });
      }
    }
    return json(res, 200, { ok: true, tracks });
  }

  if (req.method === 'POST' && p === '/api/medley') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const ids = Array.isArray(body.ids) ? body.ids : [];
    let picked = ids.map(id => library.get(id)).filter(Boolean);
    if (picked.length < 2) return json(res, 400, { ok: false, error: '至少选择 2 首歌曲' });
    const cfg = config.readConfig();
    const ff = audio.locate(cfg.app);
    let tracks = [];
    let proInfo = null;
    try {
      if (body.pro && ff.ffmpeg) {
        const analyzed = [];
        for (const song of picked) {
          try { analyzed.push({ song, ...(await analyzeSong(song, ff.ffmpeg)) }); }
          catch (e) { analyzed.push({ song, error: e.message, bpm: 0, energy: 0, camelot: '' }); }
        }
        const order = String(body.sort || '');
        if (order === 'bpm') analyzed.sort((a, b) => (a.bpm || 999) - (b.bpm || 999));
        if (order === 'camelot') analyzed.sort((a, b) => {
          const ca = String(a.camelot || ''), cb = String(b.camelot || '');
          const na = parseInt(ca, 10) || 99, nb = parseInt(cb, 10) || 99;
          return na - nb || ca.slice(-1).localeCompare(cb.slice(-1));
        });
        const bpms = analyzed.map(x => x.bpm).filter(x => x > 0);
        const target = bpms.length ? bpms.slice().sort((a, b) => a - b)[Math.floor(bpms.length / 2)] : 0;
        const energies = analyzed.map(x => x.energy).filter(x => x > 0);
        const avgEnergy = energies.length ? energies.reduce((a, b) => a + b, 0) / energies.length : 50;
        tracks = analyzed.map(x => ({
          rate: target && x.bpm ? Math.max(0.92, Math.min(1.08, target / x.bpm)) : 1,
          gain: Math.max(0.7, Math.min(1.35, Math.pow(10, (avgEnergy - (x.energy || avgEnergy)) / 60)))
        }));
        picked = analyzed.map(x => x.song);
        proInfo = analyzed.map(x => ({ id: x.song.id, name: x.song.name, bpm: x.bpm, key: x.key, camelot: x.camelot, energy: x.energy }));
      }
      const files = picked.map(x => x.path);
      const curves = ['tri', 'qsin', 'hs', 'exp', 'log', 'par'];
      const curve = curves.includes(String(body.curve)) ? String(body.curve) : 'tri';
      const lufs = body.lufs === false ? 0 : (Number(body.lufs) || -14);
      const format = body.format === 'wav' ? 'wav' : 'mp3';
      if (Array.isArray(body.tracks)) {
        tracks = picked.map((_, i) => ({ ...(tracks[i] || {}), ...(body.tracks[i] || {}) }));
      }
      const transition = String(body.transition || '');
      const job = medley.start({
        ffmpeg: ff.ffmpeg, files, tracks, crossfade: body.crossfade || 0, curve, lufs, format, transition,
        title: files.map(f => path.basename(f, path.extname(f))).join(' + ').slice(0, 80),
        songIds: picked.map(x => x.id),
        projectIds: picked.map(x => x.projectId || null)
      });
      return json(res, 200, { ok: true, job: medley.get(job.id), analysis: proInfo });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  const medMatch = /^\/api\/medley\/([a-f0-9-]{36})(\/file|\/cancel)?$/.exec(p);
  if (medMatch) {
    const job = medley.get(medMatch[1]);
    if (!job) return json(res, 404, { ok: false, error: '串烧任务不存在' });
    if (medMatch[2] === '/cancel') {
      medley.cancel(job.id);
      return json(res, 200, { ok: true });
    }
    if (medMatch[2] === '/file') {
      const file = medley.fileOf(job.id);
      if (!file) return json(res, 404, { ok: false, error: '文件尚未生成' });
      return serveMedia(req, res, file, AUDIO_MIME[path.extname(file).toLowerCase()] || 'audio/mpeg');
    }
    return json(res, 200, { ok: true, job });
  }

  const medExtra = /^\/api\/medley\/([a-f0-9-]{36})\/(lyrics|video)$/.exec(p);
  if (medExtra) {
    const job = medley.get(medExtra[1]);
    if (!job) return json(res, 404, { ok: false, error: '串烧任务不存在' });
    if (job.status !== 'done') return json(res, 400, { ok: false, error: '串烧音频还没生成完成' });

    const items = [];
    const missing = [];
    for (const songId of job.songIds || []) {
      const song = library.get(songId);
      const proj = song && song.projectId ? projects.load(song.projectId) : null;
      if (!proj) { missing.push(song ? song.name : songId); continue; }
      items.push({ timeline: proj.timeline, style: proj.style });
    }
    if (missing.length) {
      return json(res, 400, {
        ok: false,
        error: '这些歌曲还没有识别歌词，请先批量识别：' + missing.slice(0, 3).join('、')
      });
    }

    let merged;
    try {
      merged = mergeTimelines(items, { crossfadeMs: (job.crossfade || 0) * 1000 });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }

    if (medExtra[2] === 'lyrics') {
      const text = toLrc(merged.timeline, { title: job.title });
      const name = encodeURIComponent((job.title || '串烧').replace(/[\\/:*?"<>|]/g, '_') + '.lrc');
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${name}`,
        'Cache-Control': 'no-store'
      });
      return res.end(text);
    }

    const cfg = config.readConfig();
    const ff = audio.locate(cfg.app);
    if (!ff.ffmpeg) return json(res, 400, { ok: false, error: '找不到 ffmpeg' });
    const bg = path.resolve(__dirname, '..', 'public', 'assets', 'live-bg.jpg');
    try {
      const video = await exporter.startExport({
        audioPath: medley.fileOf(job.id),
        timeline: merged.timeline,
        style: merged.style || {},
        opts: {
          width: 1280, height: 720, fps: 30,
          background: fs.existsSync(bg) ? { type: 'image', path: bg } : { type: 'color', color: '#07070b' }
        },
        title: job.title,
        ffmpeg: ff.ffmpeg,
        ffprobe: ff.ffprobe
      });
      return json(res, 200, { ok: true, exportId: video.id });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  if (req.method === 'POST' && p === '/api/materials/reorder') {
    try {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const order = materials.reorder(body.ids);
      return json(res, 200, { ok: true, order, materials: materials.list() });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message, code: e.code || null });
    }
  }

  // 素材热度上报：应用(use)/下载(download) 次数，云端累加用于「最受欢迎 / 最多使用」排序
  if (req.method === 'POST' && p === '/api/materials/touch') {
    try {
      const body = JSON.parse((await readBody(req, 16 * 1024)).toString('utf8') || '{}');
      const code = String(body.code || body.id || '').trim();
      const type = body.type === 'download' ? 'download' : 'use';
      if (!code) return json(res, 400, { ok: false, error: '缺少素材编码' });
      if (!cloudReady()) return json(res, 200, { ok: true, local: true });
      await cloud.request('POST', 'yinshu/material/touch', { body: { code, type } });
      return json(res, 200, { ok: true, source: 'cloud', code, type });
    } catch (e) {
      // 统计失败不影响用户使用素材
      return json(res, 200, { ok: false, error: (e && e.message) || '统计失败' });
    }
  }

  const materialMatch = /^\/api\/materials\/([a-zA-Z0-9_-]+)(\/purchase|\/file|\/download|\/proxy)?$/.exec(p);
  if (materialMatch) {
    const id = materialMatch[1];
    if (materialMatch[2] === '/purchase') {
      if (req.method !== 'POST') return json(res, 405, { ok: false, error: '请用 POST' });
      if (cloudReady()) {
        try {
          const r = await cloud.request('POST', 'yinshu/material/purchase', { body: { code: id } });
          const owned = await cloudOwnedCodes();
          materials.applyCloudOwned(owned);
          try { await cloud.fetchAccount(); } catch (e2) { /* 保持已购结果 */ }
          let row = null;
          try {
            const d = await cloud.request('GET', 'yinshu/material/index');
            row = (Array.isArray(d.list) ? d.list : []).find(x => String(x.code || x.id) === id) || null;
          } catch {}
          let job = null;
          if (row && !materials.fileOf(id)) job = enqueueMaterialDownload(id, row);
          let mat = materials.list().find(x => x.id === id);
          if (mat) mat = decorateMaterial(mat);
          else if (row) mat = makeCloudOnlyMaterial({ ...row, owned: true });
          else mat = r.material || null;
          if (mat) {
            mat = {
              ...mat,
              owned: true,
              downloadStatus: job ? job.status : mat.downloadStatus,
              downloadJob: materialJobInfo(job) || mat.downloadJob,
              downloadUrl: mat.localReady ? mat.downloadUrl : `/api/materials/${encodeURIComponent(id)}/download`
            };
          }
          return json(res, 200, {
            ok: true, source: 'cloud',
            material: mat,
            download: materialJobInfo(job),
            cost: Math.max(0, Number(r.balance) >= 0 ? 0 : 0),
            balance: Number(r.balance) || 0,
            already: !!r.idempotent,
            account: cloud.status().account || account.summary(),
            cloudResult: r
          });
        } catch (e) { return cloudError(res, e); }
      }
      try {
        const r = materials.purchase(id, account);
        return json(res, 200, {
          ok: true, ...r,
          material: decorateMaterial(r.material || materials.list().find(x => x.id === id)),
          account: account.summary()
        });
      } catch (e) {
        return json(res, e.code === 'insufficient-credits' ? 402 : 400, {
          ok: false, error: e.message, code: e.code || null,
          required: e.required, balance: e.balance
        });
      }
    }
    if (materialMatch[2] === '/file') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { ok: false, error: '不支持的方法' });
      if (cloudReady() && materials.isOffline(id)) return json(res, 404, { ok: false, error: '素材不存在或已下架', code: 'MATERIAL_NOT_FOUND' });
      const inline = url.searchParams.get('inline') === '1';
      const quality = String(url.searchParams.get('quality') || '').toLowerCase();
      const m = materials.list().find(x => x.id === id);
      if (m && !m.downloadable) return json(res, 403, { ok: false, error: '请先领取/购买该素材' });
      const originalFile = materials.fileOf(id);
      const proxyFile = materials.fileOf(id, { quality: '1080p' });
      const wantProxy = quality === '1080' || quality === '1080p';
      const file = wantProxy && proxyFile ? proxyFile : (originalFile || proxyFile);
      if (!file) {
        // 播放接口不再代理云端视频：云端只负责下载任务，这里只读本地已下载文件
        if (cloudReady()) {
          try {
            const d = await cloud.request('GET', 'yinshu/material/index');
            const row = (Array.isArray(d.list) ? d.list : []).find(x => String(x.code || x.id) === id);
            if (row) {
              if (!cloudRowOwned(row)) return json(res, 403, { ok: false, error: '请先领取/购买该素材' });
              return json(res, 409, { ok: false, error: '素材尚未下载到本地，请先下载完成后再使用', code: 'not-downloaded' });
            }
          } catch { /* 云端不可达时按本地文件缺失处理 */ }
        }
        return json(res, 404, { ok: false, error: '素材尚未下载到本地或文件缺失', code: 'not-downloaded' });
      }
      const stat = fs.statSync(file);
      const ext = path.extname(file).toLowerCase();
      const mime = ['.jpg', '.jpeg'].includes(ext) ? 'image/jpeg'
        : ext === '.png' ? 'image/png'
        : ext === '.webp' ? 'image/webp'
        : ext === '.bmp' ? 'image/bmp'
        : ext === '.gif' ? 'image/gif'
        : ext === '.webm' ? 'video/webm'
        : ext === '.mov' ? 'video/quicktime'
        : ext === '.mkv' ? 'video/x-matroska'
        : 'video/mp4';
      const title = (m && m.title) || id;
      const name = encodeURIComponent(String(title).replace(/[\\/:*?"<>|]/g, '_') + ext);
      const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
      const servingProxy = !!(wantProxy && proxyFile && file === proxyFile);
      const headers = {
        'Content-Type': mime,
        'Content-Length': stat.size,
        'Cache-Control': 'private, max-age=86400',
        'Accept-Ranges': 'bytes',
        'ETag': etag,
        'Last-Modified': stat.mtime.toUTCString(),
        'X-Content-Type-Options': 'nosniff',
        'X-Material-Quality': servingProxy ? '1080p' : 'original'
      };
      if (!inline) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${name}`;
      if (req.headers['if-none-match'] === etag && !req.headers.range) {
        res.writeHead(304, headers);
        return res.end();
      }
      if (req.method === 'HEAD') {
        res.writeHead(200, headers);
        return res.end();
      }
      const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
      if (range) {
        let start = range[1] ? Number(range[1]) : 0;
        let end = range[2] ? Number(range[2]) : stat.size - 1;
        if (!range[1] && range[2]) {
          // suffix range: bytes=-500
          const suffix = Number(range[2]);
          start = Math.max(0, stat.size - suffix);
          end = stat.size - 1;
        }
        end = Math.min(stat.size - 1, end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
          res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
          return res.end();
        }
        res.writeHead(206, {
          ...headers,
          'Content-Length': end - start + 1,
          'Content-Range': `bytes ${start}-${end}/${stat.size}`
        });
        const stream = fs.createReadStream(file, { start, end });
        stream.on('error', () => { try { res.destroy(); } catch {} });
        return stream.pipe(res);
      }
      res.writeHead(200, headers);
      const stream = fs.createReadStream(file);
      stream.on('error', () => { try { res.destroy(); } catch {} });
      return stream.pipe(res);
    }
    if (materialMatch[2] === '/download') {
      if (req.method !== 'POST' && req.method !== 'GET') return json(res, 405, { ok: false, error: '请用 POST' });
      if (cloudReady() && materials.isOffline(id)) return json(res, 404, { ok: false, error: '素材不存在或已下架', code: 'MATERIAL_NOT_FOUND' });
      const local = materials.list().find(x => x.id === id);
      if (materials.fileOf(id)) {
        return json(res, 200, {
          ok: true, status: 'ready', download: null,
          material: decorateMaterial(local || { id, title: id, owned: true })
        });
      }
      if (!cloudReady()) return json(res, 400, { ok: false, error: '当前为本地模式，无需下载云端素材' });
      try {
        const d = await cloud.request('GET', 'yinshu/material/index');
        const row = (Array.isArray(d.list) ? d.list : []).find(x => String(x.code || x.id) === id);
        if (!row) return json(res, 404, { ok: false, error: '素材不存在' });
        if (!cloudRowOwned(row)) return json(res, 403, { ok: false, error: '请先领取/购买该素材' });
        const job = enqueueMaterialDownload(id, row, { force: true });
        return json(res, 200, {
          ok: true, status: job ? job.status : 'queued',
          download: materialJobInfo(job),
          material: makeCloudOnlyMaterial({ ...row, owned: true })
        });
      } catch (e) {
        return cloudError(res, e);
      }
    }
    if (materialMatch[2] === '/proxy') {
      if (req.method !== 'POST') return json(res, 405, { ok: false, error: '请用 POST' });
      try {
        const job = enqueueMaterialProxy(id);
        const mat = materials.list().find(x => x.id === id);
        return json(res, 200, {
          ok: true, status: job ? job.status : 'queued',
          proxy: materialJobInfo(job),
          material: mat ? decorateMaterial(mat) : null
        });
      } catch (e) {
        return json(res, e.code === 'not-4k' ? 400 : 409, {
          ok: false, error: e.message, code: e.code || null
        });
      }
    }
    if (req.method === 'DELETE' && !materialMatch[2]) {
      if (cloudReady()) {
        const cur = materials.list().find(x => x.id === id);
        if (cur && cur.source !== 'upload') {
          try {
            await cloud.request('POST', 'yinshu/material/revoke', { body: { code: id } });
            let removed;
            try { removed = materials.remove(id); }
            catch (e3) { removed = { kind: 'catalog', id, title: cur ? cur.title : '', requiresRepurchase: true }; }
            const owned = await cloudOwnedCodes();
            materials.applyCloudOwned(owned);
            dropMaterialJob(id);
            return json(res, 200, { ok: true, removed, source: 'cloud', materials: materials.list().map(decorateMaterial), account: cloud.status().account || account.summary() });
          } catch (e) { return cloudError(res, e); }
        }
        try {
          const removed = materials.remove(id);
          dropMaterialJob(id);
          return json(res, 200, { ok: true, removed, source: 'cloud', materials: materials.list().map(decorateMaterial), account: cloud.status().account || account.summary() });
        } catch (e) {
          return json(res, 400, { ok: false, error: e.message, code: e.code || null });
        }
      }
      try {
        const removed = materials.remove(id);
        dropMaterialJob(id);
        return json(res, 200, { ok: true, removed, materials: materials.list().map(decorateMaterial), account: account.summary() });
      } catch (e) {
        return json(res, 400, { ok: false, error: e.message, code: e.code || null });
      }
    }
    return json(res, 405, { ok: false, error: '不支持的方法' });
  }

  if (req.method === 'POST' && p === '/api/config') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    try {
      const next = config.writeConfig({ dashscope: body.dashscope || {}, app: body.app || {} });
      return json(res, 200, { ok: true, config: next.dashscope });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    }
  }

  // ---- 本地 Mock 识别：不再调用任何云端 ASR ----

  if (req.method === 'POST' && p === '/api/recognize-url') {
    if (isCloudMode() && !cloud.readSession()) {
      const authErr = cloudLoginRequiredPayload();
      return json(res, authErr.status, authErr.body);
    }
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const url = String(body.url || '').trim();
    if (!url) return json(res, 400, { ok: false, error: '请填写在线音频链接' });

    const cfg = config.readConfig();
    const durationSec = 180;
    const cost = Math.max(1, Math.ceil(durationSec / 60));
    let ticket = { mode: 'local' };
    if (isCloudMode()) {
      ticket = await beginCloudCreditCharge(cost, `在线识别 ${url.split('/').pop().slice(0, 30)}`);
      if (!ticket.ok) return json(res, ticket.status, ticket.body);
    } else if (!account.canAfford(cost)) {
      return json(res, 402, {
        ok: false, code: 'insufficient-credits',
        error: `积分不足：本次需要 ${cost}，当前余额 ${account.summary().credits}`,
        required: cost, balance: account.summary().credits
      });
    }

    let settled = false;
    try {
      const result = await asrAdapter.recognize({
        name: url, url, durationMs: durationSec * 1000, language: cfg.dashscope.language
      });
      const timeline = buildTimeline(
        { lines: result.lines, duration: result.duration },
        { durationMs: Math.round((result.duration || 0) * 1000) }
      );
      let charged;
      if (ticket.mode === 'cloud') {
        charged = await settleCloudCreditCharge(ticket, `在线识别成功 ${url.split('/').pop().slice(0, 30)}`);
        settled = true;
      } else {
        charged = account.charge(cost, { name: url.split('/').pop() });
      }
      const audioId = crypto.randomUUID();
      // 在线链接：直接把远端 URL 交给播放器（浏览器自己拉流）
      audioStore.set(audioId, {
        path: null, remoteUrl: url,
        mime: 'audio/mpeg', name: url.split('/').pop().split('?')[0] || 'remote',
        durationMs: timeline.durationMs
      });
      songs.set(audioId, timeline);      saveSubtitle(audioId, timeline);

      return json(res, 200, {
        ok: true, cached: false, remote: true, mock: asrAdapter.isMock(),
        ...result,
        audioId, audioUrl: url, subtitlesUrl: `/api/subtitles/${audioId}`,
        timeline,
        credits: charged,
        ...(ticket.mode === 'cloud' ? { account: cloudAccountSnapshot(charged) } : {}),
        source: { name: url, duration: result.duration, remote: true }
      });
    } catch (e) {
      if (ticket.mode === 'cloud' && !settled) {
        await releaseCloudCreditCharge(ticket, `在线识别失败释放 ${url.split('/').pop().slice(0, 30)}`);
      }
      return json(res, e.code === 'insufficient-credits' ? 402 : 200, {
        ok: false, error: e.message, code: e.code || null,
        required: e.required, balance: e.balance
      });
    }
  }

  /* ---------- 局部补识别：只重跑选中时间范围，范围外歌词保留 ---------- */
  if (req.method === 'POST' && p === '/api/recognize/partial') {
    if (isCloudMode() && !cloud.readSession()) {
      const authErr = cloudLoginRequiredPayload();
      return json(res, authErr.status, authErr.body);
    }
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const audioId = String(body.audioId || '');
    registerAudio(audioId);
    const item = audioStore.get(audioId);
    const tl = songs.get(audioId) || loadSubtitle(audioId);
    if (!item || !fs.existsSync(item.path)) {
      return json(res, 400, { ok: false, error: '找不到歌曲音频，请重新识别整首' });
    }
    if (!tl || !Array.isArray(tl.segments) || !tl.segments.length) {
      return json(res, 400, { ok: false, error: '还没有歌词时间轴' });
    }
    const totalMs = Math.max(1, Number(tl.durationMs) || Number(item.durationMs) || 0);
    const startMs = Math.max(0, Math.round(Number(body.startMs)));
    const endMs = Math.min(totalMs, Math.round(Number(body.endMs)));
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs - startMs < 800) {
      return json(res, 400, { ok: false, error: '补识别范围太短（至少 0.8 秒）' });
    }
    const cfg = config.readConfig();
    const ff = audio.locate(cfg.app);
    if (!ff.ffmpeg || !ff.ffprobe) return json(res, 400, { ok: false, error: '找不到 ffmpeg/ffprobe' });
    const cost = Math.max(1, Math.ceil((endMs - startMs) / 60000));
    const partialLabel = String(item.name || audioId).slice(0, 30);
    let ticket = { mode: 'local' };
    if (isCloudMode()) {
      ticket = await beginCloudCreditCharge(cost, `局部补识别 ${partialLabel}`);
      if (!ticket.ok) return json(res, ticket.status, ticket.body);
    } else if (!account.canAfford(cost)) {
      return json(res, 402, {
        ok: false, code: 'insufficient-credits',
        error: `积分不足：局部补识别需要 ${cost}，当前余额 ${account.summary().credits}`,
        required: cost, balance: account.summary().credits
      });
    }

    const tmpDir = path.join(TMP, 'partial-' + crypto.randomUUID());
    fs.mkdirSync(tmpDir, { recursive: true });
    const slice = path.join(tmpDir, 'slice.mp3');
    let settled = false;
    try {
      // 由 ffmpeg 输出到管道、Node 写盘：避免部分 Windows 环境下 ffmpeg 直接写 AppData 临时目录被拒
      await new Promise((resolve, reject) => {
        execFile(ff.ffmpeg, [
          '-y', '-hide_banner', '-nostdin', '-v', 'error',
          '-i', item.path,
          '-ss', String(startMs / 1000), '-t', String((endMs - startMs) / 1000),
          '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '64k',
          '-f', 'mp3', 'pipe:1'
        ], { windowsHide: true, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024, timeout: 10 * 60 * 1000 }, (err, stdout, stderr) => {
          if (err) reject(new Error('截取音频失败：' + String(stderr || err.message).slice(-500)));
          else if (!stdout || !stdout.length) reject(new Error('截取音频失败：没有输出音频数据'));
          else { fs.writeFileSync(slice, stdout); resolve(); }
        });
      });
      const result = await asrAdapter.recognize({
        name: `${item.name || audioId}#${Math.round(startMs / 1000)}-${Math.round(endMs / 1000)}`,
        filePath: slice,
        durationMs: endMs - startMs,
        language: cfg.dashscope.language
      });
      const rel = buildTimeline(
        { lines: result.lines, duration: (endMs - startMs) / 1000 },
        { durationMs: endMs - startMs }
      );
      if (!rel.segments.length) {
        if (ticket.mode === 'cloud' && !settled) {
          settled = true;
          await releaseCloudCreditCharge(ticket, `局部补识别无结果释放 ${partialLabel}`);
        }
        return json(res, 400, { ok: false, error: '这一段没有识别出歌词，原歌词已保留' });
      }

      const wordsOf = (seg, tokens, offsetMs = 0) => (seg.tokenIds || [])
        .map(id => tokens[id]).filter(Boolean)
        .map(t => ({ text: t.text, start: (t.startMs + offsetMs) / 1000, end: (t.endMs + offsetMs) / 1000 }));
      const lines = tl.segments
        .filter(s => s.endMs <= startMs || s.startMs >= endMs)
        .map(s => ({
          start: s.startMs / 1000, end: s.endMs / 1000, text: s.text,
          words: wordsOf(s, tl.tokens || [])
        }));
      for (const s of rel.segments) {
        lines.push({
          start: (s.startMs + startMs) / 1000,
          end: (s.endMs + startMs) / 1000,
          text: s.text,
          words: wordsOf(s, rel.tokens, startMs)
        });
      }
      const merged = buildTimeline({ lines }, { durationMs: totalMs });
      songs.set(audioId, merged);
      saveSubtitle(audioId, merged);
      let charged;
      if (ticket.mode === 'cloud') {
        charged = await settleCloudCreditCharge(ticket, `局部补识别成功 ${partialLabel}`);
        settled = true;
      } else {
        charged = account.charge(cost, { name: '局部补识别 ' + (item.name || audioId) });
      }
      return json(res, 200, {
        ok: true, timeline: merged, cost, credits: charged,
        ...(ticket.mode === 'cloud' ? { account: cloudAccountSnapshot(charged) } : {}),
        range: { startMs, endMs }, lineCount: rel.segments.length,
        mock: asrAdapter.isMock()
      });
    } catch (e) {
      if (ticket.mode === 'cloud' && !settled) {
        settled = true;
        await releaseCloudCreditCharge(ticket, `局部补识别失败释放 ${partialLabel}`);
      }
      return json(res, 400, { ok: false, error: e.message });
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
  }

  if (req.method === 'POST' && p === '/api/recognize') {
    if (isCloudMode() && !cloud.readSession()) {
      const authErr = cloudLoginRequiredPayload();
      return json(res, authErr.status, authErr.body);
    }
    if (recognizeActive >= MAX_RECOGNIZE) {
      return json(res, 429, { ok: false, error: '当前识别任务已满，请稍后再试', code: 'busy' });
    }
    const declared = Number(req.headers['content-length'] || 0);
    if (declared && declared > MAX_UPLOAD + 2 * 1024 * 1024) {
      return json(res, 413, { ok: false, error: '上传文件过大（上限 300MB）', code: 'too-large' });
    }

    recognizeActive++;
    const tmpDir = path.join(TMP, 'req-' + crypto.randomUUID());
    try {
      let parsed;
      try {
        parsed = await parseMultipartStream(req, {
          uploadDir: tmpDir,
          maxTotalBytes: MAX_UPLOAD + 2 * 1024 * 1024,
          maxFileBytes: MAX_UPLOAD,
          maxFieldBytes: 64 * 1024
        });
      } catch (e) {
        return json(res, e.status || 400, { ok: false, error: e.message });
      }

      const file = parsed.files.find(f => f.field === 'file');
      if (!file || !file.size) {
        return json(res, 400, { ok: false, error: '没有收到音频文件（字段名应为 file）' });
      }

      const origName = file.filename || 'input.bin';
      const ext = (path.extname(origName) || '.bin').toLowerCase();
      const srcPath = file.path;
      const id = path.basename(srcPath, path.extname(srcPath));
      const wavPath = path.join(tmpDir, id + '.wav');

      const cfg = config.readConfig();
    const ff = audio.locate(cfg.app);
    let activeTicket = { mode: 'local' };
    let creditSettled = false;

    try {
      if (!ff.ffmpeg || !ff.ffprobe) {
        throw new Error('找不到可用的 ffmpeg/ffprobe，请检查应用内置工具或配置 ffmpeg/ffprobe 路径');
      }
      const info = await audio.probeDuration(ff.ffprobe, srcPath);
      if (info.duration > 90 * 60 + 1) {
        return json(res, 400, {
          ok: false, code: 'too-long',
          error: `单曲超过 90 分钟上限（当前约 ${Math.round(info.duration / 60)} 分钟），请裁剪后再识别`
        });
      }
      const durationMs = Math.round(info.duration * 1000);
      const allowReuse = parsed.fields.reuse !== '0';
      const cfgDs = cfg.dashscope;

      // 缓存键用「原始文件内容」，改名/移动/换容器都不影响；不再用压缩后的 WAV 哈希
      const originalSha = await asr.sha256File(srcPath);
      const cacheKey = recognitionCache.key(originalSha, currentAsrModelKey(cfg), cfgDs.language);

      if (allowReuse) {
        const hit = recognitionCache.get(cacheKey);
        if (hit) {
          const audioId = hit.entry.audioId;
          registerAudio(audioId, { name: origName, durationMs: hit.entry.durationMs || durationMs });
          const item = audioStore.get(audioId);
          if (item) {
            const timeline = hit.timeline;
            songs.set(audioId, timeline);
            saveSubtitle(audioId, timeline);
            let free;
            let cachedAccount = null;
            if (isCloudMode()) {
              cachedAccount = cloudAccountCached();
              free = cloudCacheFreeCredits(cachedAccount);
            } else {
              free = account.recordCached({ name: origName });
            }
            let savedUpload = { project: null, song: null };
            try {
              savedUpload = saveUploadRecognitionToLibrary({
                audioId, origName, keepPath: item.path,
                durationMs: hit.entry.durationMs || durationMs,
                sha256: originalSha, timeline, language: cfgDs.language
              });
            } catch (e) {
              console.warn('[recognize] 自动保存到曲库失败：', e.message);
            }
            recognitionHistory.add({
              sha256: originalSha, cacheKey, name: origName, source: 'upload',
              durationMs: hit.entry.durationMs || durationMs,
              lineCount: timeline.segments.length, audioId, cached: true,
              projectId: (savedUpload.project && savedUpload.project.id) || '',
              language: cfgDs.language, model: cfgDs.model
            });
            console.log('[recognize] 命中缓存，未扣积分：', origName);
            return json(res, 200, {
              ok: true, cached: true,
              model: hit.entry.model,
              taskId: hit.entry.taskId || null,
              sha256: originalSha,
              audioId,
              audioUrl: `/api/audio/${audioId}`,
              subtitlesUrl: `/api/subtitles/${audioId}`,
              timeline,
              duration: info.duration,
              credits: free,
              ...(cachedAccount ? { account: cachedAccount } : {}),
              source: { name: origName, ...info },
              cache: { hit: true, createdAt: hit.entry.createdAt },
              ...(savedUpload.project ? {
                projectId: savedUpload.project.id,
                projectUrl: `/?project=${encodeURIComponent(savedUpload.project.id)}`
              } : {}),
              ...(savedUpload.song ? {
                savedToLibrary: true,
                songId: savedUpload.song.id,
                librarySong: savedUpload.song
              } : { savedToLibrary: false })
            });
          }
        }
      }

      // 计费：1 积分 = 1 分钟，识别成功才扣；云端模式走云端冻结/结算
      const cost = Math.max(1, Math.ceil(durationMs / 60000));
      const billingRemark = `识别《${String(origName).slice(0, 30)}》`;
      if (isCloudMode()) {
        activeTicket = await beginCloudCreditCharge(cost, billingRemark);
        if (!activeTicket.ok) return json(res, activeTicket.status, activeTicket.body);
      } else if (!account.canAfford(cost)) {
        return json(res, 402, {
          ok: false, code: 'insufficient-credits',
          error: `积分不足：本次需要 ${cost}，当前余额 ${account.summary().credits}`,
          required: cost, balance: account.summary().credits
        });
      }

      // 本地 Mock / 云端适配器；云端只上传 64k 单声道副本
      const asrInput = await prepareAsrInput(srcPath, ff.ffmpeg);
      let result;
      try {
        result = await asrAdapter.recognize({
          name: origName,
          filePath: asrInput.path,
          durationMs,
          language: cfgDs.language
        });
      } finally {
        asrInput.cleanup();
      }
      let charged;
      if (activeTicket.mode === 'cloud') {
        charged = await settleCloudCreditCharge(activeTicket, `识别成功《${String(origName).slice(0, 30)}》`);
        creditSettled = true;
      } else {
        charged = account.charge(cost, { name: origName, durationMs });
      }

      // 把音频留在本地，供播放器使用（不要删）
      const audioId = crypto.randomUUID();
      const keepDir = path.join(config.DATA_DIR, 'audio');
      fs.mkdirSync(keepDir, { recursive: true });
      const keepPath = path.join(keepDir, audioId + ext);
      fs.copyFileSync(srcPath, keepPath);
      audioStore.set(audioId, {
        path: keepPath,
        mime: AUDIO_MIME[ext] || 'application/octet-stream',
        name: origName,
        durationMs
      });

      // 构建对齐时间轴（毫秒整数 + 索引）
      const timeline = buildTimeline(
        { lines: result.lines, duration: result.duration || info.duration },
        { durationMs }
      );
      songs.set(audioId, timeline);      saveSubtitle(audioId, timeline);

      const payload = {
        ok: true,
        cached: false,
        mock: asrAdapter.isMock(),
        ...result,
        audioId,
        audioUrl: `/api/audio/${audioId}`,
        subtitlesUrl: `/api/subtitles/${audioId}`,
        timeline,
        credits: charged,
        ...(activeTicket.mode === 'cloud' ? { account: cloudAccountSnapshot(charged) } : {}),
        source: { name: origName, ...info }
      };

      // 落盘缓存：服务重启后同一首歌再识别不会重复扣费
      recognitionCache.set(cacheKey, {
        audioId,
        sha256: originalSha,
        model: cfgDs.model,
        language: cfgDs.language,
        durationMs,
        taskId: result.taskId
      }, timeline);
      let savedUpload = { project: null, song: null };
      try {
        savedUpload = saveUploadRecognitionToLibrary({
          audioId, origName, keepPath,
          durationMs, sha256: originalSha, timeline, language: cfgDs.language
        });
      } catch (e) {
        console.warn('[recognize] 自动保存到曲库失败：', e.message);
      }
      if (savedUpload.project) {
        payload.projectId = savedUpload.project.id;
        payload.projectUrl = `/?project=${encodeURIComponent(savedUpload.project.id)}`;
      }
      if (savedUpload.song) {
        payload.savedToLibrary = true;
        payload.songId = savedUpload.song.id;
        payload.librarySong = savedUpload.song;
      } else {
        payload.savedToLibrary = false;
      }
      recognitionHistory.add({
        sha256: originalSha, cacheKey, name: origName, source: 'upload',
        durationMs, lineCount: timeline.segments.length, audioId, cached: false,
        projectId: (savedUpload.project && savedUpload.project.id) || '',
        language: cfgDs.language, model: cfgDs.model
      });
      return json(res, 200, payload);
    } catch (e) {
      if (activeTicket.mode === 'cloud' && !creditSettled) {
        creditSettled = true;
        await releaseCloudCreditCharge(activeTicket, `识别失败释放《${String(origName || '').slice(0, 30)}》`);
      }
      return json(res, 200, { ok: false, error: e.message, code: e.code || null });
    } finally {
      for (const f of [srcPath, wavPath]) {
        fs.unlink(f, () => {});
      }
    }
    } finally {
      recognizeActive--;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // ---- 现场缺歌词：直接读取 Serato / Remote 当前曲目文件，复用识别/缓存/积分 ----
  if (req.method === 'POST' && p === '/api/live/recognize') {
    if (isCloudMode() && !cloud.readSession()) {
      const authErr = cloudLoginRequiredPayload();
      return json(res, authErr.status, authErr.body);
    }
    let body = {};
    try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); } catch {}
    const rem = seratoRemote.snapshot();
    const readyDeck = rem.connected ? (rem.decks || []).find(d => d && d.ready && d.file) : null;
    const deck = rem.connected && rem.deck && rem.deck.file ? rem.deck : readyDeck;
    let file = String(body.file || (deck && deck.file) || '').trim();
    // rekordbox 走 UIA 探针时没有文件路径：用 body.title/artist/durationMs（或当前 live 状态里的曲名）
    // 在本地曲库/桌面/音乐目录实时定位真实音频（曲名/艺人 + 时长校验），找到就照常识别（并写缓存）。
    let liveTitle = String(body.title || '').trim();
    let liveArtist = String(body.artist || '').trim();
    let liveDurationMs = Number(body.durationMs) || 0;
    if (!liveTitle && !liveArtist) {
      try { const rb = rekordbox.refresh() || {}; if (rb.title) { liveTitle = rb.title; liveArtist = rb.artist || ''; liveDurationMs = rb.deck && rb.deck.duration ? Math.round(Number(rb.deck.duration) * 1000) : 0; } } catch {}
    }
    if (isSystemNotice(liveTitle) || isSystemNotice(liveArtist)) {
      // 读到的是 rekordbox 试用/订阅提示而不是真实曲目：不进入本地找文件流程，更不要拿提示文本当曲名报 no-deck-file
      return json(res, 400, {
        ok: false, code: 'track-not-ready',
        error: '当前还没有读取到有效曲目（只读到 rekordbox 的系统提示），请先在 rekordbox 加载并播放歌曲后重试',
        trackKey: '', title: '', artist: ''
      });
    }
    const fileUsable = f => { try { return !!f && fs.statSync(f).isFile(); } catch { return false; } };
    if (!fileUsable(file)) file = '';
    if (!file && (liveTitle || liveArtist || liveDurationMs)) {
      const resolved = await findLocalAudioByTrack({ title: liveTitle, artist: liveArtist, durationMs: liveDurationMs });
      if (resolved && resolved.file) {
        file = path.resolve(resolved.file);
        if (!liveTitle || /音术dj音乐学院/i.test(normTrackText(liveTitle))) liveTitle = trackFileName(file);
      }
    }
    if (!file) {
      return json(res, 400, {
        ok: false, code: 'no-deck-file',
        error: '当前歌曲没有可用的音频文件路径：请确认歌曲已加载且不是在线流媒体；若使用 U 盘请检查是否插入；打开「现场健康」查看曲库定位状态，或在曲库页重新扫描歌曲目录后重试',
        trackKey: trackKeyForTrack({ file: '', title: liveTitle, artist: liveArtist }),
        title: liveTitle, artist: liveArtist
      });
    }
    let st;
    try { st = fs.statSync(file); } catch {
      return json(res, 404, { ok: false, code: 'file-missing', error: '唱盘文件不存在：' + file });
    }
    if (!st.isFile()) return json(res, 400, { ok: false, code: 'not-file', error: '唱盘路径不是文件' });
    if (st.size > MAX_UPLOAD) {
      return json(res, 413, { ok: false, code: 'too-large', error: '当前曲目文件超过 300MB 上限' });
    }
    const ext = (path.extname(file) || '.bin').toLowerCase();
    const allowed = new Set([...Object.keys(AUDIO_MIME), '.mp4', '.mov', '.mkv', '.m4v', '.webm']);
    if (!allowed.has(ext)) {
      return json(res, 400, { ok: false, code: 'bad-type', error: '不支持的音频/视频格式：' + ext });
    }
    const liveInfo = {
      file,
      title: (deck && deck.title) || liveTitle || '',
      artist: (deck && deck.artist) || liveArtist || '',
      deckIndex: rem.deckIndex
    };
    const liveTrackKey = trackKeyForTrack({ file, title: liveInfo.title || liveTitle, artist: liveInfo.artist || liveArtist });
    // 自动识别完成后强制写屏：source=auto 或显式 screen=true；写屏失败不阻断识别返回，前端会再兜底一次
    const wantScreen = body.screen === true || body.screen === 1 || body.screen === '1' || body.screen === 'true' || body.source === 'auto';
    const finishLiveResponse = (out) => {
      const payload = { ...((out && out.body) || {}), live: liveInfo };
      if (wantScreen && out && out.status === 200 && payload.ok && payload.timeline
          && Array.isArray(payload.timeline.segments) && payload.timeline.segments.length) {
        try {
          const b = (payload.binding && payload.binding.trackKey)
            ? payload.binding
            : ((payload.trackKey ? trackBindings.get(payload.trackKey) : null) || trackBindings.findByPath(file));
          const screenInfo = setScreenTrackRecord({
            file,
            title: liveInfo.title || (b && b.title) || payload.title || trackFileName(file),
            artist: liveInfo.artist || (b && b.artist) || payload.artist || '',
            trackKey: (b && b.trackKey) || liveTrackKey,
            audioId: payload.audioId || (b && b.audioId) || '',
            projectId: payload.projectId || (b && b.projectId) || '',
            timeline: payload.timeline,
            binding: b,
            styleName: body.styleName || '',
            styleKey: body.styleKey || '',
            materialId: body.materialId || ''
          });
          payload.screen = screenInfo;
          payload.screenTrack = screenInfo.screenTrack;
          payload.trackKey = screenInfo.trackKey || payload.trackKey || liveTrackKey;
        } catch (e) {
          payload.screenError = e.message || '同步大屏失败';
          console.warn('[live] 自动写屏失败：', payload.screenError);
        }
      }
      return payload;
    };
    // 1) 本地优先：曲库工程 / 歌曲绑定已有识别结果时直接返回，不查远程、不占用识别队列
    const localHit = findLocalLiveRecognition({
      file,
      title: liveInfo.title || liveTitle,
      artist: liveInfo.artist || liveArtist,
      trackKey: liveTrackKey,
      durationMs: liveDurationMs
    });
    if (localHit) {
      // 回填内容缓存（后台执行，不阻塞本次响应）
      backfillRecognitionCacheFromLocal({
        file,
        audioId: localHit.audioId,
        timeline: localHit.timeline,
        sha256: localHit.sha256,
        durationMs: Number(localHit.timeline && localHit.timeline.durationMs) || liveDurationMs
      }).catch(() => {});
      return json(res, 200, finishLiveResponse({ status: 200, body: localHit }));
    }
    // 2) 同一首曲目正在识别中：复用同一个任务结果，避免重复提交触发 busy
    let pending = liveRecognizeInflight.get(liveTrackKey);
    if (!pending) {
      pending = (async () => {
        const out = await recognizeSource({
          srcPath: file,
          origName: path.basename(file),
          ext,
          reuse: body.reuse !== false,
          source: 'live'
        });
        if (out.status === 200 && out.body && out.body.ok && out.body.timeline && out.body.audioId) {
          try {
            const persisted = persistTrackRecognition({
              file,
              title: liveInfo.title || out.body.title || trackFileName(file),
              artist: liveInfo.artist || '',
              audioId: out.body.audioId,
              timeline: out.body.timeline,
              durationMs: Number(out.body.timeline.durationMs) || Math.round((Number(out.body.duration) || 0) * 1000),
              cost: Number(out.body.credits && out.body.credits.cost) || 0,
              cached: !!out.body.cached,
              source: 'live',
              sha256: out.body.sha256 || ''
            });
            out.body.projectId = (persisted.project && persisted.project.id) || '';
            out.body.binding = persisted.binding;
          } catch (e) {
            console.error('[live] 歌曲绑定保存失败：', e.message);
          }
        }
        return out;
      })();
      liveRecognizeInflight.set(liveTrackKey, pending);
      try {
        const out = await pending;
        return json(res, out.status, finishLiveResponse(out));
      } finally {
        if (liveRecognizeInflight.get(liveTrackKey) === pending) liveRecognizeInflight.delete(liveTrackKey);
      }
    }
    const out = await pending;
    return json(res, out.status, finishLiveResponse(out));
  }

  /* ---------- 加密祝福视频模板（.fyv，兼容源项目 FYV20701 格式） ---------- */

  function findBlessingFile(id) {
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/i.test(id)) return null;
    for (const dir of [BLESSING_DIR, path.join(config.DATA_DIR, 'blessing-templates')]) {
      const f = path.join(dir, id + '.fyv');
      if (fs.existsSync(f)) return f;
    }
    return null;
  }

  if (req.method === 'GET' && p === '/api/blessing-templates') {
    const customDir = path.join(config.DATA_DIR, 'blessing-templates');
    const custom = [];
    if (fs.existsSync(customDir)) {
      for (const f of fs.readdirSync(customDir)) {
        if (!f.endsWith('.fyv')) continue;
        const id = f.replace(/\.fyv$/i, '');
        const meta = fyv.readHeader(path.join(customDir, f));
        custom.push({ id, name: '自定义加密模板 ' + id.slice(-6), tag: '自定义', custom: true, encrypted: true, size: fs.statSync(path.join(customDir, f)).size, plainSize: meta ? meta.plainSize : 0, videoUrl: `/api/blessing-templates/${id}/video` });
      }
    }
    const items = BLESSING_TEMPLATES.map(t => {
      const intro = findBlessingFile(t.id + '-intro');
      const loop = findBlessingFile(t.id + '-loop');
      const thumb = path.join(BLESSING_DIR, 'thumbs', t.id + '.jpg');
      return {
        ...t, encrypted: !!(intro || loop),
        hasIntroLoop: !!(intro && loop),
        introUrl: intro ? `/api/blessing-templates/${t.id}-intro/video` : '',
        loopUrl: loop ? `/api/blessing-templates/${t.id}-loop/video` : '',
        videoUrl: loop ? `/api/blessing-templates/${t.id}-loop/video` : (intro ? `/api/blessing-templates/${t.id}-intro/video` : ''),
        thumbUrl: fs.existsSync(thumb) ? `/assets/blessing-templates/thumbs/${t.id}.jpg` : ''
      };
    }).filter(t => t.videoUrl);
    return json(res, 200, { ok: true, format: 'FYV20701', items: [...items, ...custom] });
  }

  const blessVideoMatch = /^\/api\/blessing-templates\/([a-z0-9][a-z0-9-]{0,47})\/video$/.exec(p);
  if (blessVideoMatch) {
    const file = findBlessingFile(blessVideoMatch[1]);
    if (!file) return json(res, 404, { ok: false, error: '模板不存在' });
    return fyv.serveEncryptedVideo(req, res, file, 'video/mp4');
  }

  if (req.method === 'POST' && p === '/api/blessing-templates/encrypt') {
    const tmpDir = path.join(TMP, 'fyv-' + crypto.randomUUID());
    try {
      let parsed;
      try {
        parsed = await parseMultipartStream(req, {
          uploadDir: tmpDir, maxTotalBytes: 220 * 1024 * 1024,
          maxFileBytes: 200 * 1024 * 1024, maxFieldBytes: 16 * 1024
        });
      } catch (e) { return json(res, e.status || 400, { ok: false, error: e.message }); }
      const f = parsed.files.find(x => x.field === 'file');
      if (!f) return json(res, 400, { ok: false, error: '缺少视频文件' });
      const bytes = fs.readFileSync(f.path);
      let out;
      let plainSize;
      if (fyv.isFyv(bytes)) {
        plainSize = (fyv.readHeader(f.path) || {}).plainSize || 0;
        if (!plainSize) return json(res, 400, { ok: false, error: '.fyv 文件头损坏' });
        out = bytes;
      } else {
        if (!/\.(mp4|webm|mov)$/i.test(f.filename || '') && !(bytes.length > 12 && bytes.toString('ascii', 4, 8) === 'ftyp')) {
          return json(res, 400, { ok: false, error: '只支持 MP4 / WebM / MOV 或 .fyv 文件' });
        }
        plainSize = bytes.length;
        out = fyv.encryptBuffer(bytes);
      }
      const id = 'custom-' + Date.now().toString(36);
      const dir = path.join(config.DATA_DIR, 'blessing-templates');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, id + '.fyv'), out);
      const name = String((parsed.fields && parsed.fields.name) || f.filename || '自定义模板').slice(0, 60);
      return json(res, 200, { ok: true, id, name, encrypted: true, plainSize, size: out.length, videoUrl: `/api/blessing-templates/${id}/video` });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
  }

  /* ---------- HEIC / HEIF 照片转 JPEG ---------- */

  if (req.method === 'POST' && p === '/api/photos/heic') {
    const tmpDir = path.join(TMP, 'heic-' + crypto.randomUUID());
    try {
      let parsed;
      try {
        parsed = await parseMultipartStream(req, {
          uploadDir: tmpDir, maxTotalBytes: 42 * 1024 * 1024,
          maxFileBytes: 40 * 1024 * 1024, maxFieldBytes: 16 * 1024
        });
      } catch (e) { return json(res, e.status || 400, { ok: false, error: e.message }); }
      const f = parsed.files.find(x => x.field === 'file');
      if (!f) return json(res, 400, { ok: false, error: '缺少照片文件' });
      const bytes = fs.readFileSync(f.path);
      const r = await heic.convertHeicBuffer(bytes);
      return json(res, 200, {
        ok: true, mime: r.mime, width: r.width, height: r.height, bytes: r.buffer.length,
        name: path.basename(f.filename || 'photo.heic').replace(/\.(heic|heif)$/i, '.jpg'),
        dataUrl: 'data:image/jpeg;base64,' + r.buffer.toString('base64')
      });
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message });
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
  }

  return json(res, 404, { error: 'not found' });
}

function start({ port } = {}) {
  const cfg = config.readConfig();
  const testPickPort = process.argv.includes('--test-pick-port');
  const listenPort = port ?? (testPickPort ? 0 : cfg.app.port ?? 0);

  // 演出总结场次：以软件（服务进程）启动/关闭为起止时间
  try { performance.open(); } catch (e) { console.warn('[performance] 开场记录失败：', e.message); }
  let perfClosed = false;
  const closePerformance = () => {
    if (perfClosed) return;
    perfClosed = true;
    try { performance.end(); } catch {}
  };
  process.once('exit', closePerformance);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    try { process.once(sig, () => { closePerformance(); process.exit(0); }); } catch {}
  }

  // 启动后台探测硬件编码器，避免第一次打开页面等好几秒
  try { encoders.warmup(audio.locate(cfg.app).ffmpeg); } catch {}

  const server = http.createServer((req, res) => {
    handle(req, res, cfg).catch(e => {
      console.error('[server]', e);
      try { json(res, 500, { ok: false, error: e.message }); } catch {}
    });
  });

  server.on('error', e => {
    console.error('启动失败：', e.message);
    process.exit(1);
  });

  const listenHost = cfg.app.host || '127.0.0.1';
  server.listen(listenPort, listenHost, () => {
    const real = server.address().port;
    console.log('');
    console.log('  音术 Super DJ Mix 已启动');
    console.log('  →  http://127.0.0.1:' + real);
    if (listenHost === '0.0.0.0') console.log('  →  局域网祝福页见首页二维码');
    console.log('');
    console.log('  （主应用仅本机；手机扫码只开放祝福页，按 Ctrl+C 停止）');
    console.log('');
    // 已保存的曲库文件夹位置会在启动后自动增量刷新索引（不重复保存、不要求用户再次扫描）
    const savedLibraryRoots = library.getRoots();
    savedLibraryRoots.forEach((root, idx) => {
      const timer = setTimeout(async () => {
        try {
          const r = await library.scanAsync(root);
          if (r && r.added) console.log(`[library] 已自动更新曲库目录 ${root}：新增 ${r.added} 首`);
        } catch {}
      }, 2500 + idx * 150);
      if (timer.unref) timer.unref();
    });
    // 外接 U 盘 / 移动硬盘默认自动检测：启动后识别已插着的设备，插入新设备 1.5 秒内发现并自动索引进曲库
    try { startExternalDriveWatcher(); } catch {}
    // 启动后预拉起并常驻巡检 Serato Remote / Serato 进程检测：
    // 不依赖前端页面或 SSE 是否打开，广播进程掉线、服务启动时 Bonjour 未就绪都能自动恢复。
    setTimeout(() => { try { serato.refresh(); } catch {} ensureSeratoRemote().catch(() => {}); }, 1200);
    const seratoKeepAlive = setInterval(() => {
      try { serato.refresh(); } catch {}
      ensureSeratoRemote().catch(() => {});
    }, 5000);
    if (seratoKeepAlive.unref) seratoKeepAlive.unref();
    // 云端互动轮询常驻：不依赖页面/SSE 是否连接，手机送礼/点歌在断线重连期间也不会丢
    ensureInteractLoop();
  });

  return server;
}

module.exports = { start };

if (require.main === module) {
  start();
}
