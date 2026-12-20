'use strict';
/**
 * 编码器探测与选择 · 单元测试
 *   node test/encoders.test.js
 */
const assert = require('node:assert');
const E = require('../src/encoders');
const { locate } = require('../src/audio');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\n编码器探测与选择 · 单元测试\n');

test('libx264 参数包含 preset / crf', () => {
  const a = E.videoArgs('libx264', { crf: 22, preset: 'fast' });
  assert.deepStrictEqual(a.slice(0, 2), ['-c:v', 'libx264']);
  assert.ok(a.includes('-preset') && a.includes('fast'));
  assert.ok(a.includes('-crf') && a.includes('22'));
});

test('NVENC 参数使用 cq / b:v 0', () => {
  const a = E.videoArgs('h264_nvenc', { crf: 24 });
  assert.ok(a.includes('h264_nvenc'));
  assert.ok(a.includes('-cq') && a.includes('24'));
  assert.ok(a.includes('-b:v') && a.includes('0'));
});

test('QSV / AMF / VideoToolbox 参数不混用 crf', () => {
  assert.ok(E.videoArgs('h264_qsv', { crf: 24 }).includes('-global_quality'));
  assert.ok(E.videoArgs('h264_amf', { crf: 24 }).includes('-qp_i'));
  assert.ok(E.videoArgs('h264_videotoolbox', { crf: 24 }).includes('-q:v'));
});

test('未知编码器回落到 libx264', () => {
  assert.strictEqual(E.videoArgs('nope', {})[1], 'libx264');
});

const ff = locate().ffmpeg;

test('真实探测：libx264 可用', () => {
  assert.ok(ff, '找不到 ffmpeg');
  assert.strictEqual(E.probe(ff, 'libx264', 320, 180), true);
});

test('detect 返回结构完整，recommended 在 available 内', () => {
  const d = E.detect(ff);
  assert.ok(Array.isArray(d.available));
  assert.ok(d.available.includes('libx264'));
  assert.ok(d.recommended);
  assert.ok(d.available.includes(d.recommended));
  assert.strictEqual(typeof d.hardware, 'boolean');
});

test('选择 CPU 一定返回 libx264', () => {
  const p = E.pick(ff, 'cpu', 320, 180, { crf: 20 });
  assert.strictEqual(p.name, 'libx264');
  assert.strictEqual(p.hardware, false);
});

test('选择 auto 返回 recommended 且参数非空', () => {
  const d = E.detect(ff);
  const p = E.pick(ff, 'auto', 320, 180, { crf: 20 });
  assert.strictEqual(p.name, d.recommended);
  assert.ok(p.args.length > 2);
});

test('指定的未知编码器回落到可用编码器', () => {
  const p = E.pick(ff, 'not-a-real-encoder', 320, 180, { crf: 20 });
  assert.ok(p.name);
  assert.ok(p.args.includes(p.name));
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;