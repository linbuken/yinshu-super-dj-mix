'use strict';
/**
 * Serato External Control 的本地 mDNS 广播。
 *
 * Serato 5.x 只接受带「本机真实主机名 + 真实网卡地址」的 _SeratoIOSRemote._tcp 服务，
 * 过去用 dns-sd 代理到 127.0.0.1 / yinshu-readonly.local 的广播在 5.2 里不会被发现。
 * 这里改用纯 JS 的 bonjour-service，按系统主机名和真实网卡地址发布（等同于开源
 * serato-connect 的做法），不依赖客户机安装 Apple Bonjour；TCP 监听仍由
 * serato-remote.js 只放行本机来源，外部设备即使发现也连不上。
 */
const os = require('node:os');
const { EventEmitter } = require('node:events');

function normalizeAddress(address) {
  return String(address || '').replace(/^::ffff:/i, '').split('%')[0];
}

function localAddresses(networks = os.networkInterfaces()) {
  const list = [];
  for (const entries of Object.values(networks || {})) {
    for (const it of entries || []) {
      if (!it || !it.address) continue;
      const v4 = it.family === 'IPv4' || it.family === 4;
      const v6 = it.family === 'IPv6' || it.family === 6;
      if (v4 || v6 || it.internal) list.push(it.address);
    }
  }
  return [...new Set(list.map(normalizeAddress).filter(Boolean))];
}

/** 判断连入的 TCP 来源是否属于本机（回环地址，或本机任一网卡地址）。 */
function isLocalPeer(address, networks = os.networkInterfaces()) {
  const addr = normalizeAddress(address);
  if (!addr) return false;
  if (addr === '::1' || addr === '127.0.0.1' || addr.startsWith('127.')) return true;
  return localAddresses(networks).includes(addr);
}

/** 根据本机主机名生成 Serato 服务实例名（与 serato-connect 一致：`显示名 @ 主机名`）。 */
function makeInstanceName(label, hostname = os.hostname(), sessionTag = '') {
  return `${sessionTag ? `${label} ${sessionTag}` : label} @ ${hostname}`;
}

/**
 * 发布 _SeratoIOSRemote._tcp。返回与 child_process 类似的最小接口（pid/alive/kill/exit），
 * 方便 serato-remote.js 复用现有看门狗和重连逻辑。
 */
function publishSeratoMdns({ name, port, serviceType = 'SeratoIOSRemote', probe = true } = {}) {
  if (!name || !Number.isInteger(port) || port <= 0) throw new Error('mDNS 广播参数不完整');
  const { Bonjour } = require('bonjour-service');
  const bonjour = new Bonjour();
  const emitter = new EventEmitter();
  emitter.pid = process.pid;
  emitter.exitCode = null;
  emitter.killed = false;
  emitter.mode = 'bonjour-service';
  let service = null;
  let stopped = false;
  let announced = false;
  let announceTimer = null;
  let finishTimer = null;

  const finish = (code = 0) => {
    if (emitter.exitCode !== null) return;
    if (finishTimer) { clearTimeout(finishTimer); finishTimer = null; }
    try { bonjour.destroy(); } catch {}
    emitter.exitCode = code;
    emitter.emit('exit', code, null);
  };

  emitter.kill = () => {
    if (stopped) return true;
    stopped = true;
    emitter.killed = true;
    if (announceTimer) { clearTimeout(announceTimer); announceTimer = null; }
    let called = false;
    const done = () => { if (called) return; called = true; finish(0); };
    try {
      if (service && typeof service.stop === 'function') service.stop(done);
      else done();
    } catch { done(); }
    finishTimer = setTimeout(done, 1200);
    if (finishTimer.unref) finishTimer.unref();
    return true;
  };

  try {
    service = bonjour.publish({ name, type: serviceType, protocol: 'tcp', port, txt: {}, probe });
  } catch (e) {
    try { bonjour.destroy(); } catch {}
    throw e;
  }
  service.on('up', () => {
    if (stopped) return;
    announced = true;
    if (announceTimer) { clearTimeout(announceTimer); announceTimer = null; }
    emitter.emit('spawn');
  });
  service.on('error', err => { if (!stopped) emitter.emit('error', err); });
  // 同名实例在网络上残留时 bonjour-service 的探测会静默失败且不抛 error，这里兜底上报。
  announceTimer = setTimeout(() => {
    announceTimer = null;
    if (!stopped && !announced) emitter.emit('error', new Error('mDNS 广播未生效（可能同名服务被占用）'));
  }, 2500);
  if (announceTimer.unref) announceTimer.unref();
  return emitter;
}

module.exports = { normalizeAddress, localAddresses, isLocalPeer, makeInstanceName, publishSeratoMdns };