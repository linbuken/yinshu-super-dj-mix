'use strict';
/**
 * rekordbox 最小化实时检测回归：最小化时不能伪装成“正常暂停”，必须给出 minimized 状态与提示；
 * 恢复窗口后自动清除并继续读取曲目。
 */
const assert = require('node:assert/strict');
const rb = require('../src/rekordbox');

const ready = (now) => ({
  captureSchema: 'rbprobe-tree/v1', status: 'ok', running: true, pid: 42,
  permission: true, captureStatus: 'ready', deckStatus: 'ready',
  observedAt: now, elapsedAt: now, elapsedMs: 20, truncated: false, layoutMode: '2Deck',
  decks: [{
    deck_id: 1, title: '画心', artist: '于春洋', playing: true, master: true,
    position: 1000, durationMs: 374900, remainingMs: 373900, bpm: 128,
  }],
  deckStates: ['observed'], nodes: [], appVersion: '7.2.13.0321',
});

const minimized = () => ({
  captureSchema: 'rbprobe-tree/v1', status: 'read_error', running: true, pid: 42,
  permission: true, captureStatus: 'minimized', deckStatus: 'minimized',
  elapsedMs: 2, truncated: false, decks: [], deckStates: [], nodes: [],
});

async function test() {
  let probe;
  const bridge = rb.createBridge({ scan: () => probe, scanIntervalMs: 1 });
  let clock = 100000;
  Date.now = () => clock;
  probe = ready(clock);
  bridge.connect();
  bridge.refresh();
  await new Promise(r => setTimeout(r, 20));
  let s = bridge.snapshot();
  assert.equal(s.minimized, false);
  assert.equal(s.title, '画心');

  clock += 400;
  probe = minimized();
  bridge.refresh();
  await new Promise(r => setTimeout(r, 20));
  s = bridge.snapshot();
  assert.equal(s.minimized, true, '最小化后 snapshot 必须标记 minimized');
  assert.equal(s.holding, true, '60 秒保持期内应保留上一首曲目');
  assert.equal(s.title, '画心');
  assert.match(String(s.windowEmptyTip || s.probeReason || ''), /最小化/);

  // 超过 60 秒仍最小化：旧曲目被清理，但最小化提示仍保留
  clock += 61000;
  probe = minimized();
  bridge.refresh();
  await new Promise(r => setTimeout(r, 20));
  s = bridge.snapshot();
  assert.equal(s.minimized, true);
  assert.match(String(s.windowEmptyTip || s.probeReason || ''), /最小化/);

  // 恢复窗口后自动清除最小化状态并重新读取
  clock += 400;
  probe = ready(clock);
  bridge.refresh();
  await new Promise(r => setTimeout(r, 20));
  s = bridge.snapshot();
  assert.equal(s.minimized, false, '恢复窗口后 minimized 必须清零');
  assert.equal(s.title, '画心');
  assert.notEqual(s.holding, true);
  bridge.disconnect();
  console.log('rekordbox-minimized OK');
}

test().catch(e => { console.error(e); process.exit(1); });