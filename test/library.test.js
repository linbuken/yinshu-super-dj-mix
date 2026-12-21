'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { makeStore } = require('../src/library');

const tmp = path.join(__dirname, '..', 'out', 'test-library');
const music = path.join(tmp, 'music');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(path.join(music, 'sub'), { recursive: true });
fs.writeFileSync(path.join(music, 'a.mp3'), 'x');
fs.writeFileSync(path.join(music, 'sub', 'b.flac'), 'x');
fs.writeFileSync(path.join(music, 'note.txt'), 'x');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};
const testAsync = async (name, fn) => {
  try { await fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\n歌曲库 · 单元测试\n');
const lib = makeStore(tmp);

test('扫描目录只收音频', () => {
  const r = lib.scan(music);
  assert.strictEqual(r.scanned, 2);
  assert.strictEqual(r.added, 2);
});

test('搜索与读取', () => {
  assert.strictEqual(lib.list('a.mp3').length, 1);
  const s = lib.list()[0];
  assert.ok(lib.get(s.id));
});

test('重复扫描不重复添加', () => {
  const r = lib.scan(music);
  assert.strictEqual(r.added, 0);
  assert.strictEqual(lib.list().length, 2);
});

test('曲库文件夹位置持久化并去重', () => {
  const r1 = lib.rememberRoot(music);
  const r2 = lib.rememberRoot(music + path.sep);
  const r3 = lib.rememberRoot('"' + music + '"');
  assert.strictEqual(r1.length, 1);
  assert.strictEqual(r2.length, 1, '同一目录带尾斜杠不应重复保存');
  assert.strictEqual(r3.length, 1, '同一目录带引号不应重复保存');
  assert.strictEqual(r2[0], path.resolve(music));
  // 重新创建 store（模拟应用重启）仍能读出已保存目录
  const reopened = makeStore(tmp);
  assert.deepStrictEqual(reopened.getRoots(), [path.resolve(music)]);
});

test('扫描后根目录不重复保存', () => {
  const before = lib.getRoots().length;
  const r = lib.scan(music + path.sep);
  assert.strictEqual(r.roots.length, before);
});

test('删除索引', () => {
  const s = lib.list()[0];
  assert.strictEqual(lib.remove(s.id), true);
  assert.strictEqual(lib.list().length, 1);
});

(async () => {
  await testAsync('异步扫描与同步扫描结果一致', async () => {
    const r0 = await lib.scanAsync(music + path.sep);
    assert.strictEqual(r0.scanned, 2);
    assert.strictEqual(r0.added, 1);
    fs.writeFileSync(path.join(music, 'sub', 'c.ogg'), 'x');
    const r1 = await lib.scanAsync(music);
    assert.strictEqual(r1.scanned, 3);
    assert.strictEqual(r1.added, 1);
  });
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  process.exitCode = failed ? 1 : 0;
})();