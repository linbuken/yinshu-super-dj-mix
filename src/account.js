'use strict';
/**
 * 本地访客账号：未登录空态 + 可选本地积分账本
 * 不再预置任何演示昵称、账号 ID 或赠送积分。
 *
 * 文件：<DATA_DIR>/mock-account.json
 * 规则与源软件对齐：1 积分 = 1 分钟；识别成功才扣；缓存命中 / 失败不扣。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PACKAGES = {
  p500: { id: 'p500', code: 'p500', credits: 500, base_credits: 500, bonus: 0, bonus_credits: 0, price: 50, label: '500 积分', is_recommend: 0, sort: 1 },
  p1200: { id: 'p1200', code: 'p1200', credits: 1200, base_credits: 1200, bonus: 0, bonus_credits: 0, price: 108, label: '1200 积分', is_recommend: 1, sort: 2 },
  p3000: { id: 'p3000', code: 'p3000', credits: 3000, base_credits: 3000, bonus: 0, bonus_credits: 0, price: 248, label: '3000 积分', is_recommend: 0, sort: 3 }
};

function normalizePackage(p) {
  const code = String((p && (p.code || p.id)) || '').trim();
  if (!code) return null;
  const hasBase = p.base_credits !== undefined && p.base_credits !== null && p.base_credits !== '';
  const base = Math.max(0, hasBase ? (parseInt(p.base_credits, 10) || 0) : (parseInt(p.credits, 10) || 0));
  const bonus = Math.max(0, parseInt(p.bonus != null ? p.bonus : (p.bonus_credits || 0), 10) || 0);
  const total = Math.max(base + bonus, parseInt(p.credits, 10) || 0);
  const label = String(p.label || p.title || code);
  return {
    id: code,
    code,
    label,
    title: String(p.title || label),
    price: Number(p.price) || 0,
    credits: total,
    base_credits: base,
    bonus,
    bonus_credits: bonus,
    is_recommend: Number(p.is_recommend) === 1 ? 1 : 0,
    sort: Number(p.sort) || 0
  };
}

const ACCOUNT_SCHEMA = 2;

function defaultAccount() {
  return {
    schema: ACCOUNT_SCHEMA,
    id: '',
    nickname: '',
    avatar: '',
    phone: '',
    plan: { name: '未登录', expiresAt: '' },
    credits: 0,
    totalRecharged: 0,
    totalSpent: 0,
    recognizeCount: 0,
    createdAt: Date.now(),
    ledger: []
  };
}

function makeStore(dataDir) {
  const FILE = path.join(path.resolve(dataDir), 'mock-account.json');
  let catalog = {};
  function resetCatalog() {
    catalog = {};
    Object.values(PACKAGES).forEach(p => { catalog[p.id] = { ...p }; });
  }
  resetCatalog();

  function setPackages(list) {
    const arr = Array.isArray(list) ? list : [];
    if (!arr.length) return getPackages();
    const next = {};
    arr.forEach((p, idx) => {
      const n = normalizePackage(p);
      if (n) next[n.id] = n;
    });
    if (Object.keys(next).length) catalog = next;
    return getPackages();
  }

  function getPackages() {
    return Object.values(catalog).sort((a, b) => (a.sort || 0) - (b.sort || 0));
  }

  function read() {
    try {
      const a = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      if (a && a.schema === ACCOUNT_SCHEMA && Number.isFinite(a.credits)) {
        if (!Array.isArray(a.ledger)) a.ledger = [];
        if (!a.plan || typeof a.plan !== 'object') a.plan = { name: '未登录', expiresAt: '' };
        return a;
      }
    } catch {}
    const a = defaultAccount();
    write(a);
    return a;
  }

  function write(a) {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(a, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
  }

  function summary() {
    const a = read();
    const loggedIn = !!(a.id && a.nickname);
    return {
      loggedIn,
      mock: true,
      localGuest: !loggedIn,
      id: a.id || '',
      nickname: a.nickname || '未登录',
      avatar: a.avatar || '游',
      phone: a.phone || '',
      plan: a.plan || { name: '未登录', expiresAt: '' },
      credits: a.credits,
      totalRecharged: a.totalRecharged || 0,
      totalSpent: a.totalSpent || 0,
      recognizeCount: a.recognizeCount || 0,
      costPerMinute: 1,
      createdAt: a.createdAt
    };
  }

  function detail() {
    const a = read();
    return { ...summary(), ledger: a.ledger.slice(0, 20) };
  }

  function push(a, entry) {
    a.ledger.unshift({ id: crypto.randomUUID(), at: Date.now(), ...entry });
    a.ledger = a.ledger.slice(0, 100);
  }

  function canAfford(cost) {
    return read().credits >= Math.max(0, Number(cost) || 0);
  }

  /** 扣积分；余额不足抛出 code=insufficient-credits */
  function charge(cost, meta = {}) {
    const n = Math.max(0, Math.ceil(Number(cost) || 0));
    const a = read();
    if (n > a.credits) {
      const err = new Error(`积分不足：本次需要 ${n}，当前余额 ${a.credits}`);
      err.code = 'insufficient-credits';
      err.required = n;
      err.balance = a.credits;
      throw err;
    }
    a.credits -= n;
    a.totalSpent = (a.totalSpent || 0) + n;
    a.recognizeCount = (a.recognizeCount || 0) + 1;
    push(a, {
      type: 'recognize', amount: -n, balance: a.credits,
      note: meta.name ? `识别《${String(meta.name).slice(0, 40)}》` : '歌曲识别'
    });
    write(a);
    return { cost: n, balance: a.credits, credits: a.credits };
  }

  /** 缓存命中：不扣费，只累计次数 */
  function recordCached(meta = {}) {
    const a = read();
    a.recognizeCount = (a.recognizeCount || 0) + 1;
    push(a, {
      type: 'cached', amount: 0, balance: a.credits,
      note: meta.name ? `缓存复用《${String(meta.name).slice(0, 40)}》` : '缓存复用'
    });
    write(a);
    return { cost: 0, balance: a.credits, credits: a.credits };
  }

  function recharge(packageId) {
    const id = String(packageId || '').trim();
    const pkg = catalog[id] || Object.values(catalog).find(p => p.code === id);
    if (!pkg) {
      const err = new Error('充值套餐不存在');
      err.code = 'bad-package';
      throw err;
    }
    const a = read();
    a.credits += pkg.credits;
    a.totalRecharged = (a.totalRecharged || 0) + pkg.credits;
    push(a, {
      type: 'recharge', amount: pkg.credits, balance: a.credits,
      note: `模拟充值 · ${pkg.label}（¥${pkg.price}）` + (pkg.bonus > 0 ? ` · 含赠送 ${pkg.bonus} 积分` : '')
    });
    write(a);
    return { ...summary(), package: pkg };
  }

  /** 通用消费（素材购买等），不累计识别次数 */
  function spend(cost, note = '消费') {
    const n = Math.max(0, Math.ceil(Number(cost) || 0));
    const a = read();
    if (n > a.credits) {
      const err = new Error(`积分不足：本次需要 ${n}，当前余额 ${a.credits}`);
      err.code = 'insufficient-credits';
      err.required = n;
      err.balance = a.credits;
      throw err;
    }
    a.credits -= n;
    a.totalSpent = (a.totalSpent || 0) + n;
    push(a, { type: 'purchase', amount: -n, balance: a.credits, note });
    write(a);
    return { cost: n, balance: a.credits, credits: a.credits };
  }

  function reset() {
    const a = defaultAccount();
    write(a);
    return summary();
  }

  return { FILE, read, summary, detail, canAfford, charge, spend, recordCached, recharge, reset, PACKAGES, setPackages, getPackages };
}

module.exports = { makeStore, defaultAccount, PACKAGES, normalizePackage };