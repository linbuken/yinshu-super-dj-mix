'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makePerformance } = require('../src/performance');

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'yinshu-performance-'));
}

// 1x1 透明 PNG
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('演出小结：开始、记录播放曲目、去重、结束', () => {
  const p = makePerformance(tmpdir());
  const s = p.start(1000);
  assert.equal(s.current.startedAt, 1000);
  assert.equal(p.observe({ connected: true, decks: [] }).last, null);

  p.observe({ connected: true, decks: [
    { valid: true, rate: 1, title: '夜曲', artist: '周杰伦' },
    { valid: true, rate: 0, title: '不播放', artist: 'X' }
  ] });
  p.observe({ connected: true, decks: [
    { valid: true, rate: 1.02, title: '夜曲', artist: '周杰伦' },
    { valid: true, rate: 1, title: '晴天', artist: '周杰伦' }
  ] });
  const cur = p.snapshot().current;
  assert.equal(cur.songs.length, 2);
  assert.deepEqual(cur.songs.map(x => x.name), ['周杰伦 · 夜曲', '周杰伦 · 晴天']);

  const ended = p.end(5000);
  assert.equal(ended.current, null);
  assert.equal(ended.last.endedAt, 5000);
  assert.equal(ended.last.songs.length, 2);
});

test('演出小结：断开连接自动结束，重新连接开启新场次', () => {
  const p = makePerformance(tmpdir());
  p.observe({ connected: true, decks: [{ valid: true, rate: 1, title: 'A', artist: '' }] });
  assert.ok(p.snapshot().current);
  p.observe({ connected: false, decks: [] });
  assert.equal(p.snapshot().current, null);
  assert.equal(p.snapshot().last.songs.length, 1);
  p.observe({ connected: true, decks: [{ valid: true, rate: 1, title: 'B', artist: '' }] });
  assert.equal(p.snapshot().current.songs.length, 1);
  assert.equal(p.snapshot().current.songs[0].name, 'B');
});

test('演出小结：匹配工程计入歌词匹配', () => {
  const p = makePerformance(tmpdir());
  p.observe({ connected: true, decks: [{ valid: true, rate: 1, title: '夜曲', artist: '周杰伦' }] }, [
    { id: 'p1', name: '夜曲-周杰伦' }
  ]);
  assert.deepEqual(p.snapshot().current.recognized, [{ key: 'p1', name: '夜曲-周杰伦' }]);
});

test('演出小结：PNG 图片写入 performance 目录，非法数据拒绝', () => {
  const dir = tmpdir();
  const p = makePerformance(dir);
  const file = p.saveImage(PNG);
  assert.ok(fs.existsSync(file));
  assert.equal(path.basename(path.dirname(file)), 'performance');
  assert.ok(fs.statSync(file).size > 50);
  assert.throws(() => p.saveImage('data:image/png;base64,AAAA'), /不是有效 PNG/);
  assert.throws(() => p.saveImage('data:image/jpeg;base64,AAAA'), /格式不正确/);
});

test('演出小结：记录文件损坏时回退为空', () => {
  const dir = tmpdir();
  fs.mkdirSync(path.join(dir, 'performance'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'performance', 'performance.json'), '{bad');
  const p = makePerformance(dir);
  const s = p.snapshot();
  assert.equal(s.current, null);
  assert.equal(s.last, null);
});