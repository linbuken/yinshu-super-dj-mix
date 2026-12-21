'use strict';
/**
 * 切歌混叠保护：旧曲名还没刷新、活跃时钟已切到新歌（总时长变化）时，
 * 不输出「旧曲名 + 新歌时长/进度」；等新曲名稳定后再切换。
 */
const assert = require('node:assert/strict');
const rb = require('../src/rekordbox');

async function tick(ms) {
  await new Promise(r => setTimeout(r, ms));
}

async function test() {
  let probe;
  const bridge = rb.createBridge({ scan: () => probe });
  const realNow = Date.now;
  let sharedClock = 100000;
  Date.now = () => sharedClock;
  const payload = (title, position, remain) => ({
    status: 'ok', running: true, pid: 42, permission: true, truncated: false,
    nodes: [
      { t: `${title}`, x: 150, y: 100, w: 240, h: 20, off: false },
      { t: remain, x: 100, y: 200, w: 50, h: 20, off: false },
      { t: position, x: 160, y: 200, w: 50, h: 20, off: false },
    ],
  });
  try {
    // 第一首：于春洋 - 画心（约 375s）
    probe = payload('于春洋 - 画心(Dj小麒 ProgHouse Remix)', '00:10', '-06:15');
    bridge.connect();
    await tick(30);
    let s = bridge.snapshot();
    assert.equal(s.title, '画心(Dj小麒 ProgHouse Remix)');
    assert.equal(s.trackSource, 'uia');

    // 切到第二首（水手 约 373.5s）：时钟时长先变、曲名还停在旧歌
    sharedClock += 500;
    probe = payload('于春洋 - 画心(Dj小麒 ProgHouse Remix)', '00:10', '-06:03');
    bridge.refresh();
    await tick(30);
    s = bridge.snapshot();
    assert.equal(s.title, '', '旧曲名不能配新歌时长输出');
    assert.equal(s.trackSource, 'switching');
    assert.equal(s.deck.ready, false);

    // 新曲名到达：第一次进入防抖，第二次一致后切换成功
    sharedClock += 500;
    probe = payload('郑智化 - 水手(Dj阿驴 ProgHouse Remix)', '00:11', '-06:03');
    bridge.refresh();
    await tick(30);
    sharedClock += 500;
    bridge.refresh();
    await tick(30);
    s = bridge.snapshot();
    assert.equal(s.title, '水手(Dj阿驴 ProgHouse Remix)', '新曲名稳定后应恢复正常输出');
    assert.equal(s.trackSource, 'uia');
    assert.equal(s.deck.ready, true);
    assert.ok(Math.abs(s.deck.duration - 373.5) < 1, '时长应使用新歌时钟: ' + s.deck.duration);
  } finally {
    bridge.disconnect();
    Date.now = realNow;
  }
  console.log('rekordbox-switch-mix OK');
}

test().catch(e => { console.error(e); process.exit(1); });