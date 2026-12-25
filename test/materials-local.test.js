'use strict';
/**
 * 本地素材缓存 / 4K 兼容规则 / 1080p 流畅版记录
 *   node test/materials-local.test.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeStore: makeMaterials } = require('../src/materials');
const { planNormalize } = require('../src/material-media');

const tmp = path.join(__dirname, '..', 'out', 'test-materials-local');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });
const publicDir = path.join(tmp, 'public');
const dir = path.join(publicDir, 'assets', 'materials');
fs.mkdirSync(dir, { recursive: true });

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\n素材本地缓存 / 4K 兼容 · 单元测试\n');
const store = makeMaterials(path.join(tmp, 'data'), publicDir);

test('planNormalize: 已兼容 H.264/AAC/faststart MP4 直接复用', () => {
  const p = planNormalize({ videoCodec: 'h264', audioCodec: 'aac', videoPixFmt: 'yuv420p', faststart: true }, '.mp4');
  assert.equal(p.action, 'copy');
});

test('planNormalize: MP4 未 faststart 仅 remux', () => {
  const p = planNormalize({ videoCodec: 'h264', audioCodec: 'aac', videoPixFmt: 'yuv420p', faststart: false }, '.mp4');
  assert.equal(p.action, 'remux');
});

test('planNormalize: 非 MP4 封装仅换封装', () => {
  const p = planNormalize({ videoCodec: 'h264', audioCodec: 'aac', videoPixFmt: 'yuv420p', faststart: true }, '.mov');
  assert.equal(p.action, 'remux');
});

test('planNormalize: VP9/Opus 转码；HEVC/10bit 转码；无音轨也可直通', () => {
  assert.equal(planNormalize({ videoCodec: 'vp9', audioCodec: 'opus', videoPixFmt: 'yuv420p', faststart: true }, '.webm').action, 'transcode');
  assert.equal(planNormalize({ videoCodec: 'hevc', audioCodec: 'aac', videoPixFmt: 'yuv420p10le', faststart: true }, '.mp4').action, 'transcode');
  assert.equal(planNormalize({ videoCodec: 'h264', audioCodec: '', videoPixFmt: 'yuv420p', faststart: true }, '.mp4').action, 'copy');
});

test('云端独有素材落盘后 source=cloud、owned=true、localReady=true', () => {
  fs.writeFileSync(path.join(dir, 'cloud-1.mp4'), 'fake');
  fs.writeFileSync(path.join(dir, 'cloud-1.jpg'), 'fake');
  const item = store.addCloudLocal({
    id: 'cloud-1', title: '云端 4K 素材', file: 'cloud-1.mp4', thumb: 'cloud-1.jpg',
    seconds: 12, width: 3840, height: 2160, price: 600, zone: 'high'
  });
  assert.equal(item.source, 'cloud');
  assert.equal(item.owned, true);
  assert.equal(item.localReady, true);
  assert.equal(item.has4k, true);
  assert.ok(item.playUrl.includes('/api/materials/cloud-1/file?inline=1'));
  assert.ok(store.fileOf('cloud-1'));
});

test('1080p 流畅版单独记录，原画仍可访问', () => {
  fs.writeFileSync(path.join(dir, 'cloud-1-1080.mp4'), 'proxy');
  const item = store.setLocalVariant('cloud-1', '1080p', { file: 'cloud-1-1080.mp4', width: 1920, height: 1080 });
  assert.equal(item.proxyReady, true);
  assert.ok(store.fileOf('cloud-1', { quality: '1080p' }));
  assert.ok(store.fileOf('cloud-1'));
  assert.ok(store.fileStamp('cloud-1', '1080p'));
});

test('删除云端本地副本会清理原画/缩略图/流畅版，付费素材标记需重新购买', () => {
  const removed = store.remove('cloud-1');
  assert.equal(removed.kind, 'cloud');
  assert.equal(removed.requiresRepurchase, true);
  assert.equal(fs.existsSync(path.join(dir, 'cloud-1.mp4')), false);
  assert.equal(fs.existsSync(path.join(dir, 'cloud-1-1080.mp4')), false);
  assert.equal(store.list().some(x => x.id === 'cloud-1'), false);
});

test('默认目录已有同 id 时不生成重复条目，只补记拥有状态', () => {
  const before = store.list().filter(x => x.id === 'free-30').length;
  const item = store.addCloudLocal({ id: 'free-30', file: 'neon-30s.mp4' });
  assert.equal(item.owned, true);
  assert.equal(store.list().filter(x => x.id === 'free-30').length, before);
});

test('云端下架后内置素材隐藏、重新上架恢复，本地自建素材保留', () => {
  fs.writeFileSync(path.join(dir, 'up-test.mp4'), 'fake');
  store.addUploaded({ id: 'up-test', title: '本地自建', file: 'up-test.mp4' });
  assert.ok(store.list().some(x => x.id === 'up-test'));

  const off = store.syncCloud([]);
  assert.ok(off.hidden.includes('free-30'));
  assert.equal(store.isOffline('free-30'), true);
  assert.equal(store.list().some(x => x.id === 'free-30'), false);
  assert.equal(store.list().some(x => x.id === 'up-test'), true, '本地上传素材不能被云端下架逻辑隐藏');
  assert.equal(store.list({ ignoreOffline: true }).some(x => x.id === 'free-30'), true);

  const on = store.syncCloud([{ code: 'free-30', title: '赛博 30 秒', category: 'free', price_credits: 0, seconds: 30 }]);
  assert.equal(store.isOffline('free-30'), false);
  assert.equal(on.hidden.includes('free-30'), false);
  assert.ok(store.list().some(x => x.id === 'free-30'));
  assert.equal(store.list().some(x => x.id === 'low-1'), false, '云端未返回的内置素材仍应隐藏');
  assert.equal(store.list().some(x => x.id === 'up-test'), true);

  store.syncCloud([]);
  assert.equal(store.list().some(x => x.id === 'up-test'), true);
});

test('0 积分素材即使云端分类为 high 也归入免费分区', () => {
  fs.writeFileSync(path.join(dir, 'free-zero.mp4'), 'fake');
  fs.writeFileSync(path.join(dir, 'free-zero.jpg'), 'fake');
  const item = store.addCloudLocal({
    id: 'free-zero', title: '0 积分云素材', file: 'free-zero.mp4', thumb: 'free-zero.jpg',
    seconds: 8, width: 1280, height: 720, price: 0, zone: 'high'
  });
  assert.equal(item.zone, 'free');
  assert.equal(item.owned, true);
  assert.equal(store.list({ zone: 'free' }).some(x => x.id === 'free-zero'), true);
  assert.equal(store.list({ zone: 'high' }).some(x => x.id === 'free-zero'), false);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;