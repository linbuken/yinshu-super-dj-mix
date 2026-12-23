'use strict';

const assert = require('assert');
const path = require('path');
const LivePlayhead = require(path.join(__dirname, '..', 'public', 'live-playhead.js'));
const StageClock = require(path.join(__dirname, '..', 'public', 'stage-clock.js'));

function deck(over) {
  return Object.assign({ ready: true, position: 10, duration: 100, rate: 1 }, over || {});
}
function playingState(over) {
  return Object.assign({
    connected: true,
    playState: 'playing',
    clockFreshness: 'live',
    clockStale: false,
    deck: deck()
  }, over || {});
}

// 1. 播放中：用服务端 serverNow 锚点补偿快照到本地的延迟
{
  const s = playingState({ deck: deck({ position: 10, rate: 1.5 }) });
  const ph = LivePlayhead.resolveLivePlayhead(s, { sentAt: 100000, now: 100400 });
  assert.strictEqual(ph.playing, true, 'playing state should extrapolate');
  assert.ok(Math.abs(ph.positionMs - (10000 + 400 * 1.5)) < 0.01, 'lag should be added with play rate');
  assert.strictEqual(ph.rate, 1.5);
}

// 2. 暂停：即使旧 rate 残留也不外推，不向前推进歌词
{
  const s = playingState({ playState: 'paused', deck: deck({ position: 33, rate: 1.2 }) });
  const ph = LivePlayhead.resolveLivePlayhead(s, { sentAt: 100000, now: 100900 });
  assert.strictEqual(ph.playing, false);
  assert.strictEqual(ph.positionMs, 33000);
  assert.strictEqual(ph.timeRate, 0);
}

// 3. stale：同步冻结并明确标记，不伪装成播放
{
  const s = playingState({ playState: 'playing', clockFreshness: 'stale', deck: deck({ position: 25, rate: 1 }) });
  const ph = LivePlayhead.resolveLivePlayhead(s, { sentAt: 100000, now: 100900 });
  assert.strictEqual(ph.clockStale, true);
  assert.strictEqual(ph.playState, 'stale');
  assert.strictEqual(ph.playing, false);
  assert.strictEqual(ph.positionMs, 25000);
}

// 4. 无显式 playState 时仍要尊重 clockStale 与 deck.rate 的兼容逻辑
{
  const stale = playingState({ playState: '', clockFreshness: 'stale' });
  assert.strictEqual(LivePlayhead.resolveLivePlayhead(stale, { sentAt: 1000, now: 2000 }).playing, false);
  const legacy = { connected: true, deck: deck({ rate: 0 }) };
  assert.strictEqual(LivePlayhead.resolveLivePlayhead(legacy, { sentAt: 1000, now: 2000 }).playing, false);
  const legacyPlay = { connected: true, deck: deck({ rate: 1 }) };
  assert.strictEqual(LivePlayhead.resolveLivePlayhead(legacyPlay, { sentAt: 1000, now: 2000 }).playing, true);
}

// 5. 时长封顶，避免外推到曲尾之后
{
  const s = playingState({ deck: deck({ position: 99, duration: 100, rate: 1 }) });
  const ph = LivePlayhead.resolveLivePlayhead(s, { sentAt: 1000, now: 3000 });
  assert.strictEqual(ph.positionMs, 100000);
}

// 6. 双源同时在线：严格按 activeSource 选源，不能总是 serato 优先
{
  const serato = { connected: true, deck: deck({ position: 5, rate: 1 }) };
  const rekordbox = { connected: true, deck: deck({ position: 60, rate: 0 }) };
  const p1 = LivePlayhead.pickActiveState({ activeSource: 'rekordbox', serato, rekordbox });
  assert.strictEqual(p1.source, 'rekordbox');
  assert.strictEqual(p1.state.deck.position, 60);
  const p2 = LivePlayhead.pickActiveState({ activeSource: 'serato', serato, rekordbox });
  assert.strictEqual(p2.source, 'serato');
  // activeSource 指向的源不可用时回退到可用源
  const p3 = LivePlayhead.pickActiveState({ activeSource: 'rekordbox', serato, rekordbox: { connected: false } });
  assert.strictEqual(p3.source, 'serato');
}

// 7. StageClock 每次更新可覆盖硬对齐阈值：现场流 80ms 内直接对齐，保证与大屏同一句
{
  const c = StageClock.create({ hardSeekMs: 500 });
  c.update({ playing: true, currentTimeMs: 1000, rate: 1 }, 0);
  // 偏差 200ms：默认阈值 500ms 只做速率平滑，不硬跳
  c.update({ playing: true, currentTimeMs: 1200, rate: 1 }, 100);
  assert.ok(Math.abs(c.now(100) - 1100) < 1, 'default hardSeekMs should smooth, not jump');
  // 同一偏差在硬对齐阈值 80ms 下应立即对齐
  const r = c.update({ playing: true, currentTimeMs: 1420, rate: 1 }, 200, { hardSeekMs: 80 });
  assert.strictEqual(c.now(200), 1420, 'override hardSeekMs should snap to target');
  assert.ok(r === undefined);
}

console.log('live-playhead.test.js OK');