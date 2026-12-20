'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { makeSetlist } = require('../src/setlist');

const tmp = path.join(__dirname, '..', 'out', 'test-setlist');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

const p = (id, name, ms) => ({ id, name, timeline: { durationMs: ms, segments: [{ id: 0 }] } });
const set = makeSetlist(tmp);

console.log('\n现场歌单 · 单元测试\n');

test('加入三首并按顺序排列', () => {
  set.add(p('a', '第一首', 180000));
  set.add(p('b', '第二首', 200000));
  const r = set.add(p('c', '第三首', 160000));
  assert.strictEqual(r.setlist.items.length, 3);
  assert.strictEqual(r.setlist.items[0].name, '第一首');
});

test('重复加入不产生重复项', () => {
  const r = set.add(p('a', '第一首', 180000));
  assert.strictEqual(r.created, false);
  assert.strictEqual(r.setlist.items.length, 3);
});

test('上移/下移', () => {
  const id = set.read().items[2].id;
  set.move(id, 'up');
  assert.strictEqual(set.read().items[1].id, id);
  set.move(id, 'down');
  assert.strictEqual(set.read().items[2].id, id);
});

test('当前曲与下一首', () => {
  const first = set.read().items[0].id;
  set.setCurrent(first);
  assert.strictEqual(set.read().currentId, first);
  const r = set.next();
  assert.notStrictEqual(r.currentId, first);
});

test('移除并清空', () => {
  const id = set.read().items[1].id;
  set.remove(id);
  assert.strictEqual(set.read().items.length, 2);
  set.clear();
  assert.strictEqual(set.read().items.length, 0);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;