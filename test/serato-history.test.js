'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const tmp = path.join(__dirname, '..', 'out', 'test-serato-history');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });
process.env.SERATO_HISTORY_DIR = tmp;

const serato = require('../src/serato');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

const oldFile = path.join(tmp, '2026-12-14.m3u');
const newFile = path.join(tmp, '2026-12-15.m3u');
fs.writeFileSync(oldFile, '#EXTM3U\n#EXTINF:180,老歌 - 第一首\nC:\\Music\\老歌 - 第一首.mp3\n', 'utf8');
fs.writeFileSync(newFile, '#EXTM3U\n#EXTINF:200,曾轶可 - 夜车\nC:\\Music\\曾轶可 - 夜车.mp3\n#EXTINF:180,风吹过凌晨的街道\nC:\\Music\\风吹过凌晨的街道.mp3\n', 'utf8');
const now = Date.now();
fs.utimesSync(oldFile, new Date(now - 86400000), new Date(now - 86400000));
fs.utimesSync(newFile, new Date(now), new Date(now));

console.log('\nSerato 历史曲目 · 单元测试\n');

test('读取两个历史文件的曲目', () => {
  const h = serato.history(50);
  assert.strictEqual(h.available, true);
  assert.strictEqual(h.entries.length, 3);
});

test('最新文件排在最前', () => {
  const h = serato.history(50);
  assert.ok(h.entries[0].playedAt >= h.entries[1].playedAt);
});

test('解析艺人/标题与扩展名', () => {
  const h = serato.history(50);
  const hit = h.entries.find(x => x.title === '夜车');
  assert.ok(hit);
  assert.strictEqual(hit.artist, '曾轶可');
});

test('限制条数', () => {
  assert.strictEqual(serato.history(2).entries.length, 2);
});

delete process.env.SERATO_HISTORY_DIR;
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;
