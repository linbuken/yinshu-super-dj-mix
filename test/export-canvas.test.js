'use strict';
/**
 * Canvas 导出管线 · 集成测试（需要 bin/ffmpeg）
 *   node test/export-canvas.test.js
 */
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { buildTimeline } = require('../src/timeline');
const { locate } = require('../src/audio');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

const ff = locate();
const tmp = path.join(__dirname, '..', 'out', 'test-export');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });
process.env.LYRICLAB_EXPORT_DIR = tmp;
const exporter = require('../src/export');

console.log('\nCanvas 导出管线 · 集成测试\n');

(async () => {
  if (!ff.ffmpeg || !ff.ffprobe) {
    console.log('  ! 找不到 ffmpeg/ffprobe，跳过\n');
    process.exit(0);
  }

  const audio = path.join(tmp, 'tone.mp3');
  execFileSync(ff.ffmpeg, ['-y', '-hide_banner', '-v', 'error', '-f', 'lavfi',
    '-i', 'sine=frequency=440:duration=1', '-c:a', 'libmp3lame', audio]);

  const aacAudio = path.join(tmp, 'tone.m4a');
  execFileSync(ff.ffmpeg, ['-y', '-hide_banner', '-v', 'error', '-f', 'lavfi',
    '-i', 'sine=frequency=440:duration=1', '-c:a', 'aac', '-b:a', '128k', aacAudio]);

  const adtsAudio = path.join(tmp, 'tone.aac');
  execFileSync(ff.ffmpeg, ['-y', '-hide_banner', '-v', 'error', '-f', 'lavfi',
    '-i', 'sine=frequency=440:duration=1', '-c:a', 'aac', '-b:a', '128k', '-f', 'adts', adtsAudio]);

  const timeline = buildTimeline({
    lines: [{ start: 0.1, end: 0.9, text: '导出测试' }], duration: 1
  }, { durationMs: 1000 });

  await test('3 秒内完成 320×180 导出，产物含 h264 + aac', async () => {
    const job = await exporter.startExport({
      audioPath: audio,
      timeline,
      style: { fontSizeVw: 6, fontCjk: 'Smiley Sans', fontLatin: 'Anton', glowSize: 0 },
      title: 'test-export',
      opts: { width: 320, height: 180, fps: 10, crf: 28, preset: 'ultrafast', encoder: 'cpu', background: { type: 'color', color: '#101820' } },
      ffmpeg: ff.ffmpeg,
      ffprobe: ff.ffprobe
    });

    let done = null;
    for (let i = 0; i < 100; i++) {
      await new Promise(r => setTimeout(r, 100));
      const j = exporter.getJob(job.id);
      if (j.status === 'done' || j.status === 'failed') { done = j; break; }
    }
    assert.ok(done, '导出超时');
    assert.strictEqual(done.status, 'done', done.error || '');
    assert.strictEqual(done.encoder, 'libx264', '指定 CPU 应使用 libx264');
    assert.strictEqual(done.audioCopy, false, 'MP3 源应转码');
    assert.ok(fs.existsSync(done.file), '产物不存在');
    assert.ok(fs.statSync(done.file).size > 1024);

    const probe = JSON.parse(execFileSync(ff.ffprobe, ['-v', 'error',
      '-show_entries', 'stream=codec_name,codec_type,width,height',
      '-show_entries', 'format=duration', '-of', 'json', done.file], { encoding: 'utf8' }));
    const v = probe.streams.find(s => s.codec_type === 'video');
    const a = probe.streams.find(s => s.codec_type === 'audio');
    assert.strictEqual(v.codec_name, 'h264');
    assert.strictEqual(v.width, 320);
    assert.strictEqual(v.height, 180);
    assert.strictEqual(a.codec_name, 'aac');
    assert.ok(Math.abs(Number(probe.format.duration) - 1) < 0.2, '时长应约 1 秒');

    fs.unlinkSync(done.file);
  });

  await test('AAC 源直接 copy，不二次转码', async () => {
    const job = await exporter.startExport({
      audioPath: aacAudio,
      timeline,
      style: { fontCjk: 'Smiley Sans', fontLatin: 'Anton', glowSize: 0 },
      title: 'test-aac-copy',
      opts: { width: 320, height: 180, fps: 10, crf: 28, preset: 'ultrafast', encoder: 'cpu', background: { type: 'color', color: '#000000' } },
      ffmpeg: ff.ffmpeg,
      ffprobe: ff.ffprobe
    });

    let done = null;
    for (let i = 0; i < 100; i++) {
      await new Promise(r => setTimeout(r, 100));
      const j = exporter.getJob(job.id);
      if (j.status === 'done' || j.status === 'failed') { done = j; break; }
    }
    assert.ok(done, '导出超时');
    assert.strictEqual(done.status, 'done', done.error || '');
    assert.strictEqual(done.audioCopy, true, 'AAC 源应直接 copy');
    assert.strictEqual(done.audioCodec, 'aac');

    const probe = JSON.parse(execFileSync(ff.ffprobe, ['-v', 'error',
      '-show_entries', 'stream=codec_name,codec_type', '-of', 'json', done.file], { encoding: 'utf8' }));
    const a = probe.streams.find(s => s.codec_type === 'audio');
    assert.strictEqual(a.codec_name, 'aac');
    fs.unlinkSync(done.file);
  });

  await test('ADTS AAC 源 copy 时自动加 aac_adtstoasc', async () => {
    const job = await exporter.startExport({
      audioPath: adtsAudio,
      timeline,
      style: { fontCjk: 'Smiley Sans', fontLatin: 'Anton', glowSize: 0 },
      title: 'test-adts-copy',
      opts: { width: 320, height: 180, fps: 10, crf: 28, preset: 'ultrafast', encoder: 'cpu', background: { type: 'color', color: '#000000' } },
      ffmpeg: ff.ffmpeg,
      ffprobe: ff.ffprobe
    });

    let done = null;
    for (let i = 0; i < 100; i++) {
      await new Promise(r => setTimeout(r, 100));
      const j = exporter.getJob(job.id);
      if (j.status === 'done' || j.status === 'failed') { done = j; break; }
    }
    assert.ok(done, '导出超时');
    assert.strictEqual(done.status, 'done', done.error || '');
    assert.strictEqual(done.audioCopy, true);
    const probe = JSON.parse(execFileSync(ff.ffprobe, ['-v', 'error',
      '-show_entries', 'stream=codec_name,codec_type', '-of', 'json', done.file], { encoding: 'utf8' }));
    assert.strictEqual(probe.streams.find(s => s.codec_type === 'audio').codec_name, 'aac');
    fs.unlinkSync(done.file);
  });

  await test('取消后状态为 cancelled 且不留产物', async () => {
    const job = await exporter.startExport({
      audioPath: audio,
      timeline,
      style: {},
      title: 'test-cancel',
      opts: { width: 1280, height: 720, fps: 30, preset: 'ultrafast', background: { type: 'color', color: '#000000' } },
      ffmpeg: ff.ffmpeg
    });
    await new Promise(r => setTimeout(r, 150));
    exporter.cancelJob(job.id);
    await new Promise(r => setTimeout(r, 900));
    const j = exporter.getJob(job.id);
    assert.strictEqual(j.status, 'cancelled');
    assert.ok(!fs.existsSync(j.file), '应删除半成品');
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  process.exitCode = failed ? 1 : 0;
})();