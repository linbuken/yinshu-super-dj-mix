'use strict';
/**
 * ffmpeg 定位 · 单元测试
 *   node test/audio-locate.test.js
 */
const assert = require('node:assert');
const path = require('node:path');
const A = require('../src/audio');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\nffmpeg 定位 · 单元测试\n');

const OLD = process.env.LYRICLAB_FFMPEG;
const OLD_P = process.env.LYRICLAB_FFPROBE;

test('配置里的路径优先，并标记来源 config', () => {
  process.env.LYRICLAB_FFMPEG = process.execPath;
  const ff = A.locate({ ffmpeg: process.execPath });
  assert.strictEqual(ff.ffmpeg, process.execPath);
  assert.strictEqual(ff.ffmpegSource, 'config');
});

test('没有配置时读环境变量，并标记来源 env', () => {
  process.env.LYRICLAB_FFMPEG = process.execPath;
  const ff = A.locate({});
  assert.strictEqual(ff.ffmpeg, process.execPath);
  assert.strictEqual(ff.ffmpegSource, 'env');
});

test('配置指向不存在的文件时继续往后找，不会返回坏路径', () => {
  process.env.LYRICLAB_FFMPEG = process.execPath;
  const ff = A.locate({ ffmpeg: 'Z:\\nope\\ffmpeg.exe' });
  assert.notStrictEqual(ff.ffmpeg, 'Z:\\nope\\ffmpeg.exe');
  assert.ok(ff.ffmpeg, '应回落到 bin/ 或 PATH');
});

test('找到的 ffmpeg/ffprobe 都有来源标记', () => {
  delete process.env.LYRICLAB_FFMPEG;
  delete process.env.LYRICLAB_FFPROBE;
  const ff = A.locate({});
  assert.ok(ff.ffmpeg);
  assert.ok(ff.ffprobe);
  assert.ok(['bundled', 'PATH'].includes(ff.ffmpegSource));
  assert.ok(['bundled', 'PATH'].includes(ff.ffprobeSource));
});

if (OLD === undefined) delete process.env.LYRICLAB_FFMPEG; else process.env.LYRICLAB_FFMPEG = OLD;
if (OLD_P === undefined) delete process.env.LYRICLAB_FFPROBE; else process.env.LYRICLAB_FFPROBE = OLD_P;

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;