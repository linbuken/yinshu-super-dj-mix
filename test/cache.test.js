'use strict';
/**
 * 识别缓存 · 单元测试
 *   node test/cache.test.js
 */
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { makeCache } = require('../src/cache');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

const TL = {
  version: 2,
  durationMs: 3000,
  segments: [{ id: 0, startMs: 0, endMs: 3000, text: '测试', tokenIds: [] }],
  tokens: []
};

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lyriclab-cache-'));
const sha = 'a'.repeat(64);

console.log('\n识别缓存 · 单元测试\n');

test('写入后能读回（同一实例）', () => {
  const dir = tmp();
  const c = makeCache(dir, { audioExists: () => true });
  const k = c.key(sha, 'qwen3-asr-flash-filetrans', 'zh');
  c.set(k, { audioId: '11111111-1111-1111-1111-111111111111', sha256: sha, model: 'qwen3-asr-flash-filetrans', language: 'zh', durationMs: 3000 }, TL);
  const hit = c.get(k);
  assert.ok(hit);
  assert.strictEqual(hit.timeline.segments.length, 1);
  assert.strictEqual(hit.entry.lineCount, 1);
});

test('跨实例（模拟服务重启）仍能命中', () => {
  const dir = tmp();
  const c1 = makeCache(dir, { audioExists: () => true });
  const k = c1.key(sha, 'm1', 'zh');
  c1.set(k, { audioId: '22222222-2222-2222-2222-222222222222', sha256: sha, model: 'm1', language: 'zh', durationMs: 3000 }, TL);
  const c2 = makeCache(dir, { audioExists: () => true });
  const hit = c2.get(k);
  assert.ok(hit, '重启后应命中');
  assert.strictEqual(hit.entry.model, 'm1');
});

test('模型或语言不同则 miss', () => {
  const dir = tmp();
  const c = makeCache(dir, { audioExists: () => true });
  const k = c.key(sha, 'm1', 'zh');
  c.set(k, { audioId: '33333333-3333-3333-3333-333333333333', sha256: sha, model: 'm1', language: 'zh', durationMs: 3000 }, TL);
  assert.strictEqual(c.get(c.key(sha, 'm2', 'zh')), null);
  assert.strictEqual(c.get(c.key(sha, 'm1', 'en')), null);
});

test('音频被删后自动失效', () => {
  const dir = tmp();
  let exists = true;
  const c = makeCache(dir, { audioExists: () => exists });
  const k = c.key(sha, 'm1', 'zh');
  c.set(k, { audioId: '44444444-4444-4444-4444-444444444444', sha256: sha, model: 'm1', language: 'zh', durationMs: 3000 }, TL);
  exists = false;
  assert.strictEqual(c.get(k), null);
  exists = true;
  assert.strictEqual(c.get(k), null, '失效项应被删除，而不是等音频回来又命中');
});

test('同一音频换模型：旧条目与旧时间轴文件被清理', () => {
  const dir = tmp();
  const c = makeCache(dir, { audioExists: () => true });
  const audioId = '55555555-5555-5555-5555-555555555555';
  const k1 = c.key(sha, 'm1', 'zh');
  const k2 = c.key(sha, 'm2', 'zh');
  const e1 = c.set(k1, { audioId, sha256: sha, model: 'm1', language: 'zh', durationMs: 3000 }, TL);
  const oldFile = path.join(c.DIR, e1.id + '.json');
  c.set(k2, { audioId, sha256: sha, model: 'm2', language: 'zh', durationMs: 3000 }, TL);
  assert.strictEqual(c.get(k1), null, '旧模型条目应失效');
  assert.ok(!fs.existsSync(oldFile), '旧时间轴文件应删除');
  assert.ok(c.get(k2), '新模型应命中');
});

test('removeAudio 清掉该音频的所有条目', () => {
  const dir = tmp();
  const c = makeCache(dir, { audioExists: () => true });
  const audioId = '66666666-6666-6666-6666-666666666666';
  const other = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  c.set(c.key(sha, 'm1', 'zh'), { audioId, sha256: sha, model: 'm1', language: 'zh', durationMs: 3000 }, TL);
  c.set(c.key('b'.repeat(64), 'm1', 'zh'), { audioId: other, sha256: 'b'.repeat(64), model: 'm1', language: 'zh', durationMs: 3000 }, TL);
  assert.strictEqual(c.list().length, 2);
  assert.strictEqual(c.removeAudio(audioId), 1);
  assert.strictEqual(c.list().length, 1);
});

test('索引损坏时按空索引处理，不抛错', () => {
  const dir = tmp();
  const c1 = makeCache(dir, { audioExists: () => true });
  c1.set(c1.key(sha, 'm1', 'zh'), { audioId: '77777777-7777-7777-7777-777777777777', sha256: sha, model: 'm1', language: 'zh', durationMs: 3000 }, TL);
  fs.writeFileSync(path.join(dir, 'recognition-cache', 'index.json'), '{坏掉的 json', 'utf8');
  const c2 = makeCache(dir, { audioExists: () => true });
  assert.strictEqual(c2.list().length, 0);
  const k = c2.key(sha, 'm1', 'zh');
  c2.set(k, { audioId: '77777777-7777-7777-7777-777777777777', sha256: sha, model: 'm1', language: 'zh', durationMs: 3000 }, TL);
  assert.ok(c2.get(k), '重建后应能继续写入');
});

test('空时间轴拒绝写入', () => {
  const dir = tmp();
  const c = makeCache(dir, { audioExists: () => true });
  assert.throws(() => c.set('k', { audioId: 'x' }, { segments: [] }), /缓存内容为空/);
});

test('list 按创建时间倒序', () => {
  const dir = tmp();
  const c = makeCache(dir, { audioExists: () => true });
  const a = '88888888-8888-8888-8888-888888888888';
  c.set(c.key(sha, 'm1', 'zh'), { audioId: a, sha256: sha, model: 'm1', language: 'zh', durationMs: 3000 }, TL);
  c.set(c.key('c'.repeat(64), 'm1', 'zh'), { audioId: '99999999-9999-9999-9999-999999999999', sha256: 'c'.repeat(64), model: 'm1', language: 'zh', durationMs: 3000 }, TL);
  const list = c.list();
  assert.strictEqual(list.length, 2);
  assert.ok(list[0].createdAt >= list[1].createdAt);
});

test('路径快查哈希：命中、重启后仍有效、文件变化后失效', () => {
  const dir = tmp();
  const f = path.join(dir, 'song.wav');
  fs.writeFileSync(f, 'original-audio');
  const c = makeCache(dir, { audioExists: () => true });
  const st = fs.statSync(f);
  assert.strictEqual(c.lookupPath(f, st), '');
  c.rememberPath(f, st, sha);
  assert.strictEqual(c.lookupPath(f, st), sha);
  const c2 = makeCache(dir, { audioExists: () => true });
  assert.strictEqual(c2.lookupPath(f, fs.statSync(f)), sha, '重启后仍能按路径+大小+mtime 快查');
  fs.writeFileSync(f, 'original-audio-changed');
  const st2 = fs.statSync(f);
  assert.notStrictEqual(st2.size + '|' + Math.round(st2.mtimeMs), st.size + '|' + Math.round(st.mtimeMs));
  assert.strictEqual(c2.lookupPath(f, st2), '', '文件修改后快查失效');
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;