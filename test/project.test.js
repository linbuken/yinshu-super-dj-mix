'use strict';
/**
 * 工程存储单元测试（保存 / 列表 / 打开 / 删除 / 坏数据防护）
 *   node test/project.test.js
 */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { makeStore } = require('../src/project');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lyriclab-proj-'));
const store = makeStore(TMP);

const TL = {
  version: 2, unit: 'ms', durationMs: 12000, lineCount: 2, tokenCount: 8,
  segments: [
    { id: 0, startMs: 400, endMs: 2800, text: '第一句', tokenIds: [0, 1, 2, 3], charCount: 4 },
    { id: 1, startMs: 2900, endMs: 5200, text: '第二句', tokenIds: [4, 5, 6, 7], charCount: 4 }
  ],
  tokens: Array.from({ length: 8 }, (_, i) => ({ id: i, seg: i < 4 ? 0 : 1, text: '字', startMs: i * 100, endMs: i * 100 + 90 })),
  startsMs: [400, 2900]
};

console.log('\n工程存储 · 单元测试\n');

test('保存并读回完整工程', () => {
  const p = store.save({
    name: '测试工程', audioId: '11111111-1111-1111-1111-111111111111',
    audio: { name: 'demo.mp3', mime: 'audio/mpeg', durationMs: 12000 },
    timeline: TL, style: { fontCjk: 'Smiley Sans' }, source: 'asr',
    backgroundClips: [
      { id: 'c1', assetId: 'free-30', start: 0, end: 6, sourceIn: 0, sourceOut: 30, sourceOffset: 2 },
      { id: 'c2', assetId: 'up-1', start: 6, end: 12, sourceIn: 1, sourceOut: 9, sourceOffset: 0 }
    ]
  });
  assert.ok(p.id, '应返回 id');
  const back = store.load(p.id);
  assert.strictEqual(back.name, '测试工程');
  assert.strictEqual(back.timeline.lineCount, 2);
  assert.strictEqual(back.style.fontCjk, 'Smiley Sans');
  assert.strictEqual(back.backgroundClips.length, 2);
  assert.strictEqual(back.backgroundClips[0].sourceOffset, 2);
  assert.strictEqual(back.schema, 1);
});

test('缺少时间轴时拒绝保存', () => {
  let threw = false;
  try { store.save({ name: 'x' }); } catch { threw = true; }
  assert.ok(threw);
});

test('列表按更新时间倒序，并带摘要字段', () => {
  store.save({ name: 'A', audioId: '22222222-2222-2222-2222-222222222222', timeline: TL });
  const list = store.list();
  assert.ok(list.length >= 2);
  assert.ok(list[0].updatedAt >= list[1].updatedAt, '应按更新时间倒序');
  const first = list[0];
  for (const k of ['id', 'name', 'lineCount', 'durationMs', 'hasAudio', 'source']) {
    assert.ok(k in first, '列表项缺少 ' + k);
  }
  assert.strictEqual(first.lineCount, 2);
  assert.strictEqual(first.durationMs, 12000);
});

test('同 id 再保存为更新，createdAt 不变', () => {
  const p1 = store.save({ name: '原名', audioId: '33333333-3333-3333-3333-333333333333', timeline: TL });
  const p2 = store.save({ id: p1.id, name: '改名', audioId: p1.audioId, timeline: TL });
  assert.strictEqual(p2.id, p1.id);
  assert.strictEqual(p2.name, '改名');
  assert.strictEqual(p2.createdAt, p1.createdAt);
  assert.ok(p2.updatedAt >= p1.updatedAt);
  // 不应产生重复条目
  assert.strictEqual(store.list().filter(x => x.id === p1.id).length, 1);
});

test('未提供 style 时沿用上一次', () => {
  const p1 = store.save({ name: 'S', audioId: '44444444-4444-4444-4444-444444444444', timeline: TL, style: { fontCjk: 'Anton' } });
  const p2 = store.save({ id: p1.id, audioId: p1.audioId, timeline: TL });
  assert.strictEqual(p2.style.fontCjk, 'Anton');
});

test('删除工程', () => {
  const p = store.save({ name: '待删', audioId: '55555555-5555-5555-5555-555555555555', timeline: TL });
  assert.ok(store.load(p.id));
  store.remove(p.id);
  assert.strictEqual(store.load(p.id), null);
});

test('不存在的 id 返回 null 而不是抛错', () => {
  assert.strictEqual(store.load('99999999-9999-9999-9999-999999999999'), null);
});

test('非法 id 被拒绝（防目录穿越）', () => {
  assert.strictEqual(store.load('../../etc/passwd'), null);
  assert.strictEqual(store.safeId('../x'), false);
  assert.strictEqual(store.remove('../x'), false);
});

test('坏 JSON 文件不影响列表', () => {
  const bad = path.join(store.DIR, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.json');
  fs.writeFileSync(bad, '{ 这不是 JSON');
  const list = store.list();
  assert.ok(Array.isArray(list));
  assert.ok(!list.some(x => x.id === 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'));
  fs.unlinkSync(bad);
});

test('工程名被截断到 120 字符', () => {
  const p = store.save({ name: 'x'.repeat(300), audioId: '66666666-6666-6666-6666-666666666666', timeline: TL });
  assert.strictEqual(p.name.length, 120);
});

test('音频文件定位：存在时可找到', () => {
  const id = '77777777-7777-7777-7777-777777777777';
  fs.writeFileSync(path.join(store.AUDIO_DIR, id + '.mp3'), 'fake');
  const f = store.findAudio(id);
  assert.ok(f && f.endsWith(id + '.mp3'));
  store.save({ id, audioId: id, name: '带音频', timeline: TL, audio: { name: 'a.mp3' } });
  const item = store.list().find(x => x.id === id);
  assert.strictEqual(item.hasAudio, true);
});

test('音频缺失时 hasAudio 为 false', () => {
  const p = store.save({ audioId: '88888888-8888-8888-8888-888888888888', name: '无音频', timeline: TL });
  const item = store.list().find(x => x.id === p.id);
  assert.strictEqual(item.hasAudio, false);
});

test('remoteUrl 会被保留（在线链接工程）', () => {
  const p = store.save({
    audioId: 'aaaaaaaa-1111-1111-1111-111111111111', name: '在线', timeline: TL,
    audio: { remoteUrl: 'https://example.com/a.mp3', name: 'a.mp3' }
  });
  assert.strictEqual(store.load(p.id).audio.remoteUrl, 'https://example.com/a.mp3');
});

test('引用原音频：findAudio 指向原文件，删除工程绝不删除用户原文件', () => {
  const extDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyriclab-ext-'));
  const ext = path.join(extDir, 'song.wav');
  fs.writeFileSync(ext, 'original-audio');
  const id = 'bbbbbbbb-1111-1111-1111-111111111111';
  store.rememberAudio(id, ext);
  const reopened = makeStore(TMP);
  assert.strictEqual(reopened.findAudio(id), ext, '路径映射应持久化');
  const p = store.save({ id, audioId: id, name: '外部音频', timeline: TL });
  assert.ok(store.list().some(x => x.id === p.id && x.hasAudio));
  store.remove(id, true);
  assert.ok(fs.existsSync(ext), '删除工程不能删除用户原文件');
  assert.strictEqual(store.findAudio(id), null);
  try { fs.rmSync(extDir, { recursive: true, force: true }); } catch {}
});

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;
