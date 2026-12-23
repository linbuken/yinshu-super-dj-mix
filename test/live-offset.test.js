'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makeLiveOffsets, clampOffset, primaryKey } = require('../src/live-offsets');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

(async () => {
  console.log('\n现场本曲歌词偏移 · 单元测试\n');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yinshu-live-offset-'));

  await test('未保存过的歌曲返回 0 且 found=false', async () => {
    const s = makeLiveOffsets(path.join(tmp, 'a'));
    const r = s.get({ projectId: 'p1', title: '画心' });
    assert.strictEqual(r.offsetMs, 0);
    assert.strictEqual(r.found, false);
    assert.strictEqual(r.key, 'p:p1');
  });

  await test('按 projectId 保存并读取，重新加载进程仍存在', async () => {
    const dir = path.join(tmp, 'b');
    const s = makeLiveOffsets(dir);
    const saved = s.set({ projectId: 'proj-1', title: '画心', artist: '于春洋' }, 300);
    assert.strictEqual(saved.offsetMs, 300);
    assert.strictEqual(s.get({ projectId: 'proj-1' }).offsetMs, 300);
    const s2 = makeLiveOffsets(dir);
    assert.strictEqual(s2.get({ projectId: 'proj-1' }).offsetMs, 300);
    assert.ok(fs.existsSync(path.join(dir, 'live-offsets.json')));
  });

  await test('先按文件保存，识别后补出 projectId 仍能命中并迁移到 projectId 键', async () => {
    const s = makeLiveOffsets(path.join(tmp, 'c'));
    const file = path.join(tmp, 'music', 'track.mp3');
    s.set({ file, title: '大约在冬季', artist: '齐秦' }, -200);
    assert.strictEqual(s.get({ file: file.toUpperCase() }).offsetMs, -200);
    assert.strictEqual(s.get({ trackKey: 'p:abc', title: '大约在冬季', artist: '齐秦' }).offsetMs, -200);
    s.set({ projectId: 'proj-2', file, trackKey: 'p:abc', title: '大约在冬季', artist: '齐秦' }, -250);
    assert.strictEqual(s.get({ projectId: 'proj-2' }).offsetMs, -250);
    const all = JSON.parse(fs.readFileSync(s.file, 'utf8'));
    assert.deepStrictEqual(Object.keys(all.items), ['p:proj-2']);
  });

  await test('有强标识且不一致时不按同名歌曲串偏移', async () => {
    const s = makeLiveOffsets(path.join(tmp, 'd'));
    s.set({ projectId: 'pA', title: '水手', artist: '郑智化' }, 500);
    assert.strictEqual(s.get({ projectId: 'pB', title: '水手', artist: '郑智化' }).offsetMs, 0, '不同 projectId 不能串用');
    assert.strictEqual(s.get({ file: 'C:/a/other.mp3', title: '水手', artist: '郑智化' }).offsetMs, 0, '不同文件路径不能串用');
    assert.strictEqual(s.get({ projectId: 'pA', title: '别的歌' }).offsetMs, 500, '同 projectId 即使标题不同也沿用');
  });

  await test('偏移限制在 ±3 秒并按 10ms 取整', async () => {
    assert.strictEqual(clampOffset(9999), 3000);
    assert.strictEqual(clampOffset(-9999), -3000);
    assert.strictEqual(clampOffset(123.6), 120);
    assert.throws(() => clampOffset('abc'), /offsetMs/);
    const s = makeLiveOffsets(path.join(tmp, 'e'));
    const saved = s.set({ projectId: 'x' }, 8888);
    assert.strictEqual(saved.offsetMs, 3000);
    assert.strictEqual(s.set({ projectId: 'x', offsetMs: 0 }, 0).offsetMs, 0);
    assert.throws(() => s.set({}, 100), /缺少歌曲标识/);
  });

  await test('primaryKey 优先级：projectId > trackKey > file > title/artist', async () => {
    assert.strictEqual(primaryKey({ projectId: 'p', trackKey: 'k', file: 'c:/a.mp3', title: 't' }), 'p:p');
    assert.strictEqual(primaryKey({ trackKey: 'k', file: 'c:/a.mp3', title: 't' }), 'k:k');
    assert.ok(primaryKey({ file: 'C:\\Music\\A.mp3' }).startsWith('f:'));
    assert.strictEqual(primaryKey({ title: '水手', artist: '郑智化' }), 't:水手|郑智化');
  });

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  process.exitCode = failed ? 1 : 0;
})();