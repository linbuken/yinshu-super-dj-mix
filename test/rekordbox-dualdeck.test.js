'use strict';
/**
 * 双盘换歌混叠回归（结构取自 rekordbox 7.2.13 真实 UIA 录制）：
 * 时钟切到新盘的那一次扫描，曲名必须同帧跟上（forceAdopt），
 * 否则宁可输出「切换中」空曲名，绝不输出「旧盘曲名 + 新盘进度」的混叠组合。
 */
const assert = require('node:assert/strict');
const rb = require('../src/rekordbox');

const realNow = Date.now;
let NOW = 100000;
Date.now = () => NOW;

function deckNodes(list) {
  const nodes = [];
  for (const d of list) {
    if (d.title) nodes.push({ t: d.title, x: d.x + 0, y: 310, w: 480, h: 22, off: false });
    if (d.bpm) nodes.push({ t: d.bpm, x: d.x + 140, y: 336, w: 55, h: 18, off: false });
    if (d.rem != null) {
      const neg = d.rem < 0 ? '-' : '';
      const a = Math.abs(d.rem);
      nodes.push({ t: `${neg}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(Math.floor(a % 60)).padStart(2, '0')}`, x: d.x + 340, y: 334, w: 58, h: 20, off: false });
      nodes.push({ t: '.' + (Math.round((a % 1) * 10) % 10), x: d.x + 398, y: 334, w: 15, h: 20, off: false });
      nodes.push({ t: `${String(Math.floor(d.el / 60)).padStart(2, '0')}:${String(Math.floor(d.el % 60)).padStart(2, '0')}`, x: d.x + 413, y: 334, w: 54, h: 20, off: false });
      nodes.push({ t: '.' + (Math.round((d.el % 1) * 10) % 10), x: d.x + 466, y: 334, w: 15, h: 20, off: false });
    }
  }
  return nodes;
}

let current = null;
const bridge = rb.createBridge({ scan: () => ({ status: 'ok', running: true, pid: 42, permission: true, truncated: false, windowTitle: 'rekordbox', nodes: current }) });
bridge.connect();

// A：唱盘1在播，唱盘2空
current = deckNodes([
  { title: '老歌歌手 - 老歌', bpm: '128.00', el: 100, rem: -200, x: 400 },
  { title: 'Not Loaded.', el: 0, rem: 0, x: 1201 },
]);
NOW += 1600; bridge.refresh();
assert.equal(bridge.snapshot().title, '老歌');
assert.equal(bridge.snapshot().artist, '老歌歌手');

// B：唱盘1继续走
current = deckNodes([
  { title: '老歌歌手 - 老歌', bpm: '128.00', el: 101.6, rem: -198.4, x: 400 },
  { title: 'Not Loaded.', el: 0, rem: 0, x: 1201 },
]);
NOW += 1600; bridge.refresh();
assert.equal(bridge.snapshot().title, '老歌');

// C：用户把新歌载入唱盘2并开始播，唱盘1暂停
current = deckNodes([
  { title: '老歌歌手 - 老歌', bpm: '128.00', el: 101.6, rem: -198.4, x: 400 },
  { title: '新歌歌手 - 新歌', bpm: '126.00', el: 2.1, rem: -300.9, x: 1201 },
]);
NOW += 1600; bridge.refresh();

// D：唱盘2时钟出现第二个推进点 → 时钟切到盘2。这一次曲名必须同帧跟上「新歌」
current = deckNodes([
  { title: '老歌歌手 - 老歌', bpm: '128.00', el: 101.6, rem: -198.4, x: 400 },
  { title: '新歌歌手 - 新歌', bpm: '126.00', el: 3.7, rem: -299.3, x: 1201 },
]);
NOW += 1600; bridge.refresh();
const sD = bridge.snapshot();
assert.equal(sD.title, '新歌', '时钟切盘当帧曲名必须跟上，不得混叠: ' + JSON.stringify({ t: sD.title, src: sD.trackSource }));
assert.equal(sD.artist, '新歌歌手');
assert.equal(sD.trackSource, 'uia');

// E：推进确认 rate
current = deckNodes([
  { title: '老歌歌手 - 老歌', bpm: '128.00', el: 101.6, rem: -198.4, x: 400 },
  { title: '新歌歌手 - 新歌', bpm: '126.00', el: 5.3, rem: -297.7, x: 1201 },
]);
NOW += 1600; bridge.refresh();
const sE = bridge.snapshot();
assert.equal(sE.title, '新歌');
assert.equal(sE.playing, true);
assert.equal(sE.clockFreshness, 'live');

// F：时钟切盘但曲名节点还没出现（如列表未刷新）→ 混叠保护必须清空曲名而不是输出旧组合
current = deckNodes([
  { title: '老歌歌手 - 老歌', bpm: '128.00', el: 101.6, rem: -198.4, x: 400 },
  { title: 'Not Loaded.', el: 0, rem: 0, x: 1201 },
]);
NOW += 1600; bridge.refresh();
current = deckNodes([
  { title: '老歌歌手 - 老歌', bpm: '128.00', el: 101.6, rem: -198.4, x: 400 },
  { bpm: '126.00', el: 2.1, rem: -300.9, x: 1201 },
]);
NOW += 1600; bridge.refresh();
current = deckNodes([
  { title: '老歌歌手 - 老歌', bpm: '128.00', el: 101.6, rem: -198.4, x: 400 },
  { bpm: '126.00', el: 3.7, rem: -299.3, x: 1201 },
]);
NOW += 1600; bridge.refresh();
const sF = bridge.snapshot();
assert.ok(sF.trackSource === 'switching' ? sF.title === '' : sF.title !== '老歌',
  '混叠状态禁止输出旧曲名+新盘进度: ' + JSON.stringify({ t: sF.title, src: sF.trackSource, rate: sF.deck && sF.deck.rate }));

bridge.disconnect();
Date.now = realNow;
console.log('rekordbox-dualdeck OK');
