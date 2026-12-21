'use strict';
const assert = require('node:assert');
const rb = require('../src/rekordbox');

// 1) 时钟解析：单个 / 双盘 / 脏数据
{
  const one = rb.parseDeckClocks(['-03:03', '.4', '01:55', '.7']);
  assert.strictEqual(one.length, 1);
  assert.ok(Math.abs(one[0].position - 115.7) < 0.01);
  assert.ok(Math.abs(one[0].duration - 299.1) < 0.01);
  assert.strictEqual(one[0].hasGeo, false);

  const legacy = rb.parseDeckClock(['-00:00', '.0', '03:59', '.4']);
  assert.ok(legacy && Math.abs(legacy.position - 239.4) < 0.01);

  assert.deepStrictEqual(rb.parseDeckClocks(['hello', 'world']), []);
  assert.strictEqual(rb.parseDeckClock(['00:12', '01:00']), null, '没有负计时不误判');
}

// 2) 双盘几何：左盘在播（短歌 4:59），右盘暂停（长歌 5:40）
const nodes = [
  { t: 'rekordbox', x: 10, y: 10, w: 100, h: 20 },
  { t: '七里香', x: 80, y: 200, w: 70, h: 20 },
  { t: '周杰伦', x: 80, y: 226, w: 50, h: 20 },
  { t: '142.20', x: 80, y: 252, w: 50, h: 20 },
  { t: 'Eb', x: 80, y: 278, w: 24, h: 20 },
  { t: '-03:03', x: 260, y: 320, w: 50, h: 20 },
  { t: '.4', x: 314, y: 320, w: 16, h: 20 },
  { t: '01:55', x: 334, y: 320, w: 50, h: 20 },
  { t: '.7', x: 388, y: 320, w: 16, h: 20 },
  { t: '晴天', x: 1120, y: 200, w: 50, h: 20 },
  { t: '周杰伦', x: 1120, y: 226, w: 50, h: 20 },
  { t: '128.00', x: 1120, y: 252, w: 50, h: 20 },
  { t: 'Am', x: 1120, y: 278, w: 28, h: 20 },
  { t: '-00:10', x: 1280, y: 320, w: 50, h: 20 },
  { t: '.0', x: 1334, y: 320, w: 16, h: 20 },
  { t: '05:30', x: 1354, y: 320, w: 50, h: 20 },
  { t: '.0', x: 1408, y: 320, w: 16, h: 20 },
  { t: 'Collection', x: 100, y: 700, w: 80, h: 20 },
  { t: '周杰伦 - 一路向北', x: 100, y: 760, w: 200, h: 20 }
];
{
  const clocks = rb.parseDeckClocks(nodes);
  assert.strictEqual(clocks.length, 2, '应解析出左右两个盘时钟');
  const left = clocks.find(c => Math.abs(c.duration - 299.1) < 0.2);
  const right = clocks.find(c => Math.abs(c.duration - 340) < 0.2);
  assert.ok(left && right, '两个时钟的时长应对得上');
  assert.ok(left.hasGeo && right.hasGeo);
  const pLeft = rb.pickTrackFromNodes(nodes, left);
  assert.ok(pLeft && pLeft.title === '七里香' && pLeft.artist === '周杰伦', '应选中左盘正在播放的歌曲: ' + JSON.stringify(pLeft));
  const pRight = rb.pickTrackFromNodes(nodes, right);
  assert.ok(pRight && pRight.title === '晴天' && pRight.artist === '周杰伦', '应选中右盘的歌曲: ' + JSON.stringify(pRight));
}

// 3) 旧文本接口兼容
{
  assert.deepStrictEqual(rb.parseTrack('rekordbox - 周杰伦 - 晴天'), { artist: '周杰伦', title: '晴天' });
  const p1 = rb.pickFromTexts(['rekordbox', 'PERFORMANCE', '00:12', '林俊杰 - 江南', 'Export']);
  assert.ok(p1 && p1.artist === '林俊杰' && p1.title === '江南');
  const p2 = rb.pickFromTexts(['PERFORMANCE', '七里香', '周杰伦', '142.20', 'Eb', 'BEAT\nSYNC', 'Not Loaded.']);
  assert.ok(p2 && p2.title === '七里香' && p2.artist === '周杰伦');
  assert.strictEqual(rb.pickFromTexts(['HidePaletteButton', 'ShowHideAutomixBrowseButton', '50', 'Eb']), null);
}

// 3.5) macOS AX 探针真实输出样本（窗口坐标含负值、曲名带 "06.【Pr】" 前缀）
{
  const macNodes = [
    { t: 'rekordbox', x: -195, y: 224, w: 1680, h: 862, off: false },
    { t: '06.【Pr】 周杰伦 - 夜曲', x: -131, y: 432, w: 589, h: 18, off: false },
    { t: '-07:24', x: 341, y: 451, w: 46, h: 16, off: false },
    { t: '.4', x: 387, y: 451, w: 12, h: 16, off: false },
    { t: '00:00', x: 399, y: 451, w: 43, h: 16, off: false },
    { t: '.0', x: 442, y: 451, w: 12, h: 16, off: false },
    { t: '07.【Pr】 周杰伦 - 爱在西元前', x: 710, y: 432, w: 589, h: 18, off: false },
    { t: '-01:10', x: 1182, y: 451, w: 46, h: 16, off: false },
    { t: '.6', x: 1228, y: 451, w: 12, h: 16, off: false },
    { t: '05:23', x: 1240, y: 451, w: 43, h: 16, off: false },
    { t: '.2', x: 1283, y: 451, w: 12, h: 16, off: false },
    { t: '03:36', x: -29, y: 555, w: 117, h: 11, off: false },
    { t: '06:11', x: 96, y: 555, w: 117, h: 11, off: false },
    { t: 'HOT CUE', x: -157, y: 619, w: 68, h: 20, off: false }
  ];
  const clocks = rb.parseDeckClocks(macNodes);
  assert.strictEqual(clocks.length, 2);
  const left = clocks.find(c => Math.abs(c.duration - 444.4) < 0.2);
  const right = clocks.find(c => Math.abs(c.duration - 393.8) < 0.2);
  assert.ok(left && right, '应解析出 macOS 双盘时钟');
  const pLeft = rb.pickTrackFromNodes(macNodes, left);
  assert.ok(pLeft && pLeft.artist === '周杰伦' && pLeft.title === '夜曲', '应选中左盘夜曲: ' + JSON.stringify(pLeft));
  const pRight = rb.pickTrackFromNodes(macNodes, right);
  assert.ok(pRight && pRight.artist === '周杰伦' && pRight.title === '爱在西元前', '应选中右盘爱在西元前: ' + JSON.stringify(pRight));
}


/* ---------- 真实录制：rekordbox 7.2.13 Windows UIA（播放中，坐标已归一化到窗口原点） ---------- */
{
  const fs = require('fs');
  const path = require('path');
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'rekordbox-win7213-playing.json'), 'utf8'));
  const nodes = rb.normalizeNodes(data.nodes);
  const clocks = rb.parseDeckClocks(nodes);
  assert.ok(clocks.length >= 1, '真实树应解析出至少一个唱盘时钟');
  const c = clocks[0];
  assert.ok(Math.abs(c.duration - 313.1) < 0.2, '总时长应为 05:13.1: ' + c.duration);
  assert.ok(c.position >= 220 && c.position <= 240, '已播秒数应在采样区间: ' + c.position);
  // 空盘（Not Loaded. 且 00:00/00:00）不应被当成在播的时钟
  assert.ok(clocks.every(x => x.duration > 1), '空盘不应产生时钟候选');
  const pick = rb.pickTrackFromNodes(nodes, c);
  assert.ok(pick, '应选中真实曲目候选');
  assert.strictEqual(pick.source, 'dash', '脏 artist（站点URL）必须让位给标题里的「歌手 - 歌名」拆分');
  assert.strictEqual(pick.artist, '大欢');
  assert.strictEqual(pick.title, '让我哭的人是你(Dj练仔 ProgHouse Remix)国会鼓');
}

console.log('rekordbox 解析测试：全部通过');