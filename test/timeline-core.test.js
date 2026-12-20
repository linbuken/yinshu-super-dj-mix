'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../public/timeline-core');

const assets = [{ id: 'v1', kind: 'video', duration: 10 }, { id: 'v2', kind: 'video', duration: 30 }];
const clip = (id, start, end, assetId = 'v1') => ({ id, assetId, start, end });

test('时间轴：校验排序、重叠和歌曲范围', () => {
  const ok = T.validate([clip('a', 0, 5), clip('b', 5, 10)], assets, 10);
  assert.equal(ok.length, 2);
  assert.equal(ok[0].sourceOut, 10);
  assert.throws(() => T.validate([clip('a', 0, 6), clip('b', 5, 8)], assets, 10), /重叠/);
  assert.throws(() => T.validate([clip('a', 0, 11)], assets, 10), /超出/);
  assert.throws(() => T.validate([clip('a', 0, 0.01)], assets, 10), /0.04/);
  assert.throws(() => T.validate([clip('a', 0, 1, 'missing')], assets, 10), /删除/);
});

test('时间轴：分割与左右裁剪', () => {
  const one = [clip('a', 0, 10)];
  const two = T.split(one, 'a', 4, 'b');
  assert.deepEqual(two.map(c => [c.start, c.end]), [[0, 4], [4, 10]]);
  assert.throws(() => T.split(one, 'a', 0.01, 'b'), /播放头/);

  const left = T.resize(one, 'a', 'end', 6, 10);
  assert.equal(left[0].end, 6);
  const right = T.resize(two, 'b', 'start', 7, 10);
  assert.equal(right[1].start, 7);
  // 不能越过相邻片段/歌曲边界
  assert.equal(T.resize(two, 'a', 'end', 99, 10)[0].end, 4);
  assert.equal(T.resize(two, 'b', 'start', 0, 10)[1].start, 4);
});

test('时间轴：放置与铺满', () => {
  let list = T.place([], assets[0], 2, 5, 20, () => 'a');
  assert.deepEqual([list[0].start, list[0].end], [2, 7]);
  assert.deepEqual(T.gaps(list, 20), [{ start: 0, end: 2 }, { start: 7, end: 20 }]);

  list = T.place(list, assets[1], 5, 5, 20, () => 'b');
  assert.deepEqual(list.map(c => [c.start, c.end]), [[2, 5], [5, 10]]);
  assert.equal(list[0].assetId, 'v1');
  assert.equal(list[1].assetId, 'v2');

  const filled = T.fill([], assets[1], 20, () => 'c');
  assert.equal(filled.length, 1);
  assert.deepEqual([filled[0].start, filled[0].end], [0, 20]);
});

test('时间轴：源裁剪偏移在分割和左裁剪后保持', () => {
  const one = T.validate([{ ...clip('a', 0, 10), sourceIn: 0, sourceOut: 10 }], assets, 10);
  const two = T.split(one, 'a', 4, 'b');
  assert.equal(two[1].sourceOffset, 4);
  const trimmed = T.resize(two, 'b', 'start', 6, 10);
  assert.equal(trimmed[1].sourceOffset, 6);
  const reverted = T.resize(trimmed, 'b', 'start', 4, 10);
  assert.equal(reverted[1].sourceOffset, 4);
});

test('时间轴：多素材均分与按秒轮换铺满', () => {
  const list = [{ id: 'a', kind: 'video', duration: 10 }, { id: 'b', kind: 'video', duration: 20 }];
  const equal = T.arrange(list, 30, 'equal', 10, () => 'x');
  assert.deepEqual(equal.map(c => [c.start, c.end, c.assetId]), [[0, 15, 'a'], [15, 30, 'b']]);
  const fixed = T.arrange(list, 25, 'fixed', 10, () => 'x');
  assert.deepEqual(fixed.map(c => [c.start, c.end, c.assetId]), [[0, 10, 'a'], [10, 20, 'b'], [20, 25, 'a']]);
});

test('时间轴：空时间轴和完整覆盖', () => {
  assert.deepEqual(T.gaps([], 10), [{ start: 0, end: 10 }]);
  assert.deepEqual(T.gaps([clip('a', 0, 10)], 10), []);
});