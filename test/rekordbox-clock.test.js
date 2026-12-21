'use strict';
/**
 * 注入式回归：没拿到本轮时钟时，已有的曲名/旧位置不能标记为当前实时位置。
 * 不启动 rekordbox，也不依赖 Windows/macOS 的辅助功能。
 */
const assert = require('node:assert/strict');
const rb = require('../src/rekordbox');

async function test() {
  let probe;
  const bridge = rb.createBridge({ scan: () => probe });
  let sharedClock = 100000;
  Date.now = () => sharedClock;
  const payload = (position, extra = {}) => ({
    status: 'ok', running: true, pid: 42, permission: true, truncated: false,
    nodes: [
      { t: '-02:00', x: 100, y: 200, w: 50, h: 20, off: false },
      { t: '00:10', x: 160, y: 200, w: 50, h: 20, off: false },
      { t: '测试歌手 - 测试歌曲', x: 150, y: 100, w: 160, h: 20, off: false },
    ], ...extra,
  });
  probe = payload(10); bridge.connect();
  await new Promise(r => setTimeout(r, 80));
  assert.equal(bridge.snapshot().clockFreshness, 'live');
  sharedClock += 1000; probe = payload(10); bridge.refresh();
  await new Promise(r => setTimeout(r, 80));
  assert.equal(bridge.snapshot().clockFreshness, 'live');
  sharedClock += 5000; await new Promise(r => setTimeout(r, 80));
  assert.equal(bridge.snapshot().clockFreshness, 'stale');
  // 探针暂时读不到字段，不应把旧时钟写成新一轮 live；仍保留已读到的曲名。
  probe = { status: 'read_error', running: true, pid: 42, permission: true, nodes: [], error: 'probe-timeout' };
  const s = bridge.snapshot();
  assert.notEqual(s.clockFreshness, 'live');
  assert.equal(s.title, '测试歌曲');
  bridge.disconnect();
  console.log('rekordbox-clock OK');
}
test().catch(e => { console.error(e); process.exit(1); });
