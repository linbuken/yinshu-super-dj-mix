'use strict';
const assert = require('node:assert');
const { isLocalPeer, localAddresses, makeInstanceName, normalizeAddress } = require('../src/serato-mdns');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

(async () => {
  console.log('\nSerato mDNS 本机广播 · 单元测试\n');

  const fake = {
    WLAN: [{ address: '192.168.1.6', family: 'IPv4', internal: false }],
    Loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    vEthernet: [{ address: '172.20.0.1', family: 'IPv4', internal: false }]
  };

  await test('IPv4 映射地址标准化', () => {
    assert.strictEqual(normalizeAddress('::ffff:192.168.1.6'), '192.168.1.6');
    assert.strictEqual(normalizeAddress('fe80::1%12'), 'fe80::1');
  });

  await test('收集本机网卡地址并去重', () => {
    const list = localAddresses(fake);
    assert.ok(list.includes('192.168.1.6'));
    assert.ok(list.includes('172.20.0.1'));
    assert.ok(list.includes('127.0.0.1'));
    assert.strictEqual(new Set(list).size, list.length);
  });

  await test('回环与本机网卡地址放行，局域网其他设备拒绝', () => {
    assert.strictEqual(isLocalPeer('127.0.0.1', fake), true);
    assert.strictEqual(isLocalPeer('::1', fake), true);
    assert.strictEqual(isLocalPeer('::ffff:192.168.1.6', fake), true);
    assert.strictEqual(isLocalPeer('192.168.1.6', fake), true);
    assert.strictEqual(isLocalPeer('192.168.1.99', fake), false);
    assert.strictEqual(isLocalPeer('10.0.0.8', fake), false);
    assert.strictEqual(isLocalPeer('', fake), false);
  });

  await test('实例名使用本机主机名而非固定 readonly 主机', () => {
    assert.strictEqual(makeInstanceName('YINSHU', 'DESKTOP-ABC'), 'YINSHU @ DESKTOP-ABC');
    assert.strictEqual(makeInstanceName('YINSHU', 'DESKTOP-ABC', '12ab'), 'YINSHU 12ab @ DESKTOP-ABC');
  });

  await test('默认实例不再写死 yinshu-readonly.local，且每次启动带独立会话号', () => {
    const { makeSeratoRemote } = require('../src/serato-remote');
    const a = makeSeratoRemote({ label: 'YINSHU' });
    const b = makeSeratoRemote({ label: 'YINSHU' });
    assert.ok(!/yinshu-readonly\.local/.test(a.instance));
    assert.ok(/^YINSHU [0-9a-f]{4} @ /.test(a.instance));
    assert.notStrictEqual(a.instance, b.instance);
  });

  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  process.exitCode = failed ? 1 : 0;
})();