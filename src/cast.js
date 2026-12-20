'use strict';
/**
 * 无线投屏授权：按设备绑定，积分购买 7/30/365 天。
 * 文件：data/cast.json
 */
const fs = require('node:fs');
const path = require('node:path');

const PACKAGES = [
  { id: 'cast-7', name: '7 天体验', days: 7, credits: 99, desc: '适合单场活动 / 临时试播' },
  { id: 'cast-30', name: '30 天标准', days: 30, credits: 299, desc: '适合酒吧 / 驻场 DJ' },
  { id: 'cast-365', name: '365 天专业', days: 365, credits: 1999, desc: '全年演出，折合每天约 5 积分' }
];

function makeCastStore(dataDir) {
  const FILE = path.join(path.resolve(dataDir), 'cast.json');
  fs.mkdirSync(path.dirname(FILE), { recursive: true });

  function read() {
    try {
      const s = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      return { license: s.license || null };
    } catch {
      return { license: null };
    }
  }

  function write(s) {
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
    return s;
  }

  function summary(deviceId) {
    const s = read();
    const l = s.license;
    const now = Date.now();
    const active = !!(l && l.expiresAt > now && (!deviceId || l.deviceId === deviceId));
    const otherDevice = !!(l && l.expiresAt > now && deviceId && l.deviceId !== deviceId);
    const daysLeft = active ? Math.ceil((l.expiresAt - now) / 86400000) : 0;
    return {
      active,
      otherDevice,
      plan: l ? l.packageName : null,
      deviceId: l ? l.deviceId : null,
      activatedAt: l ? l.activatedAt : null,
      expiresAt: l ? l.expiresAt : null,
      daysLeft,
      packages: PACKAGES
    };
  }

  function purchase(packageId, { account, deviceId, deviceName }) {
    const pkg = PACKAGES.find(p => p.id === packageId);
    if (!pkg) throw new Error('投屏套餐不存在');
    if (!deviceId) throw new Error('请先绑定当前设备');
    const cur = read();
    const now = Date.now();
    let base = now;
    if (cur.license && cur.license.deviceId === deviceId && cur.license.expiresAt > now) {
      base = cur.license.expiresAt;
    }
    const charged = account.charge(pkg.credits, { name: '无线投屏 · ' + pkg.name });
    const license = {
      packageId: pkg.id,
      packageName: pkg.name,
      deviceId,
      deviceName: deviceName || '',
      activatedAt: now,
      expiresAt: base + pkg.days * 86400000,
      orderId: 'cast-' + now.toString(36)
    };
    write({ license });
    return { license, charged, summary: summary(deviceId) };
  }

  function requireActive(deviceId) {
    const s = summary(deviceId);
    if (!s.active) {
      const err = new Error(s.otherDevice ? '投屏授权绑定在另一台设备上' : '还没有有效的无线投屏授权');
      err.code = s.otherDevice ? 'other-device' : 'no-license';
      throw err;
    }
    return s;
  }

  return { FILE, PACKAGES, read, summary, purchase, requireActive };
}

module.exports = { makeCastStore, PACKAGES };