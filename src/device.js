'use strict';
/**
 * 设备绑定：账号最多绑定 3 台本机浏览器/设备。
 * 文件：data/devices.json
 */
const fs = require('node:fs');
const path = require('node:path');

const MAX_DEVICES = 3;

function makeDeviceStore(dataDir) {
  const FILE = path.join(path.resolve(dataDir), 'devices.json');
  fs.mkdirSync(path.dirname(FILE), { recursive: true });

  function read() {
    try {
      const s = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      return {
        accountId: s.accountId || null,
        devices: Array.isArray(s.devices) ? s.devices.slice(0, 10) : []
      };
    } catch {
      return { accountId: null, devices: [] };
    }
  }

  function write(s) {
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf8');
    fs.renameSync(tmp, FILE);
    return s;
  }

  function clean(v, max) {
    return String(v == null ? '' : v).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
  }

  function summary(accountId, currentId) {
    const s = read();
    const list = s.devices.map(d => ({
      ...d,
      current: d.id === currentId
    }));
    return { accountId, max: MAX_DEVICES, count: list.length, devices: list };
  }

  function bind(accountId, { id, name } = {}) {
    const deviceId = clean(id, 80);
    if (!deviceId) throw new Error('缺少设备标识');
    const s = read();
    if (s.accountId && s.accountId !== accountId) s.devices = [];
    s.accountId = accountId;
    const now = Date.now();
    const hit = s.devices.find(d => d.id === deviceId);
    if (hit) {
      hit.name = clean(name, 60) || hit.name;
      hit.lastSeen = now;
    } else {
      if (s.devices.length >= MAX_DEVICES) {
        throw new Error(`最多绑定 ${MAX_DEVICES} 台设备，请先解绑旧设备`);
      }
      s.devices.push({
        id: deviceId,
        name: clean(name, 60) || '本机设备',
        boundAt: now,
        lastSeen: now
      });
    }
    write(s);
    return summary(accountId, deviceId);
  }

  function touch(accountId, id) {
    const s = read();
    const hit = s.devices.find(d => d.id === id);
    if (hit && s.accountId === accountId) {
      hit.lastSeen = Date.now();
      write(s);
    }
    return summary(accountId, id);
  }

  function unbind(accountId, id) {
    const s = read();
    const n = s.devices.length;
    s.devices = s.devices.filter(d => d.id !== id);
    if (s.devices.length !== n) write(s);
    return summary(accountId, null);
  }

  function unbindOthers(accountId, keepId) {
    const s = read();
    s.devices = s.devices.filter(d => d.id === keepId);
    write(s);
    return summary(accountId, keepId);
  }

  function has(accountId, id) {
    const s = read();
    return s.accountId === accountId && s.devices.some(d => d.id === id);
  }

  return { FILE, MAX_DEVICES, read, summary, bind, touch, unbind, unbindOthers, has };
}

module.exports = { makeDeviceStore, MAX_DEVICES };