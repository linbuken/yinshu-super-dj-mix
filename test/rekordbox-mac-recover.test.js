'use strict';
/**
 * macOS 采集瞬时态回归：切歌期间只剩浮窗/小窗时，不能整条判成 window_unavailable
 * 把两盘清空（实测日志 probeCaptureStatus=window_unavailable + decks 全空）。
 */
const assert = require('node:assert/strict');
const mac = require('../src/rekordbox-mac');

function mkPopup(){ return { role: 'AXPopUpButton', title: 'PERFORMANCE', value: 'PERFORMANCE', frame: { x: 300, y: 20, width: 120, height: 24 }, children: [] }; }

function deckNodes(id, title, artist, bpm, pos, remain, x0, y0) {
  const X = x0 === undefined ? (id === 1 ? 10 : 520) : x0;
  const Y = y0 === undefined ? 100 : y0;
  const t = (dx, dy, w) => ({ x: X + dx, y: Y + dy, width: w, height: 16 });
  return {
    role: 'AXGroup', identifier: 'Deck ' + id, title: 'Deck ' + id,
    value: '', valuePresent: false, frame: { x: X, y: Y, width: 480, height: 200 }, minimized: false, modal: false, children: [
      { role: 'AXStaticText', identifier: 'Title', title: '', value: title, valuePresent: true, frame: t(0, 0, 300), children: [] },
      { role: 'AXStaticText', identifier: 'Artist', title: '', value: artist, valuePresent: true, frame: t(0, 22, 200), children: [] },
      { role: 'AXStaticText', identifier: 'BPM', title: '', value: String(bpm), valuePresent: true, frame: t(320, 22, 50), children: [] },
      { role: 'AXStaticText', identifier: 'Position', title: '', value: pos, valuePresent: true, frame: t(0, 60, 60), children: [] },
      { role: 'AXStaticText', identifier: 'Remaining', title: '', value: remain, valuePresent: true, frame: t(70, 60, 60), children: [] },
    ]
  };
}

const base = {
  schema: 'rbprobe-tree/v1', platform: 'ax', status: 'ready', reason: '', reason_code: 'ready',
  instance_id: 'pid:5020', app_version: '7.3.0.0379', captured_at_monotonic: 10, observed_at_ms: 1000,
  permission: true, truncated: false, errors: [],
  displays: [{ x: 0, y: 0, width: 1920, height: 1080 }],
};

function capture(windows) {
  return Object.assign({}, base, { roots: [{ role: 'AXApplication', title: 'rekordbox', frame: null, children: windows }] });
}

// 1) 正常主窗口 → 读到双盘
const mainWin = {
  role: 'AXWindow', subrole: 'AXStandardWindow', title: 'rekordbox',
  frame: { x: 0, y: 0, width: 1440, height: 900 }, minimized: false, modal: false,
  children: [
    mkPopup(),
    deckNodes(1, '歌A', '歌手A', 132, '0:00', '7:56'), deckNodes(2, '歌B', '歌手B', 140, '0:27.4', '3:17.3')]
};
const ok = mac.extractCapture(capture([mainWin]));
assert.equal(ok.status, 'ready', 'ok: ' + JSON.stringify(ok.status));
assert.equal(ok.decks.length, 2);
assert.equal(ok.decks[0].title, '歌A');
assert.equal(ok.decks[1].title, '歌B');

// 2) 切歌瞬间：主窗口缺席，只剩 200x120 的小浮窗（旧逻辑会判 window_unavailable）
const tinyWin = {
  role: 'AXWindow', subrole: 'AXStandardWindow', title: 'rekordbox',
  frame: { x: 20, y: 20, width: 200, height: 120 }, minimized: false, modal: false,
  children: [
    mkPopup(),
    deckNodes(1, '歌A', '歌手A', 132, '1:10', '6:46', 24, 40), deckNodes(2, '歌B', '歌手B', 140, '1:37', '2:07.3', 24, 140)]
};
const recovered = mac.extractCapture(capture([tinyWin]));
assert.notEqual(recovered.status, 'window_unavailable',
  '瞬时小窗不应判成 window_unavailable（应为 layout/unreadable 让 60 秒保持期接管）');
assert.ok(Array.isArray(recovered.decks) && recovered.decks.length === 2, '仍应产出两盘（供保持期延续）');

// 3) 真的什么都没有 → 才报 window_unavailable
const empty = mac.extractCapture(capture([]));
assert.equal(empty.status, 'window_unavailable');

console.log('rekordbox-mac-recover OK');
