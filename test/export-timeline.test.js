'use strict';
/**
 * 多段背景时间轴导出集成测试：视频片段 + 黑场 + 循环。
 *   node test/export-timeline.test.js
 */
const assert = require('node:assert');
const fs = require('node:fs');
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
const tmp = path.join(__dirname, '..', 'out', 'test-timeline');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });
process.env.LYRICLAB_EXPORT_DIR = tmp;
const exporter = require('../src/export');

console.log('\n多段背景时间轴导出 · 集成测试\n');

(async () => {
  if (!ff.ffmpeg || !ff.ffprobe) {
    console.log('  ! 找不到 ffmpeg/ffprobe，跳过\n');
    process.exit(0);
  }
  const audio = path.join(tmp, 'tone.mp3');
  execFileSync(ff.ffmpeg, ['-y', '-hide_banner', '-v', 'error', '-f', 'lavfi',
    '-i', 'sine=frequency=440:duration=1', '-c:a', 'libmp3lame', audio]);

  const source = path.join(tmp, 'bg.mp4');
  execFileSync(ff.ffmpeg, ['-y', '-hide_banner', '-v', 'error', '-f', 'lavfi',
    '-i', 'testsrc=size=160x90:rate=10:duration=0.6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', source]);

  const timeline = buildTimeline({
    lines: [{ start: 0.1, end: 0.9, text: '多段背景' }], duration: 1
  }, { durationMs: 1000 });

  await test('视频片段 + 空白 + 循环片段导出成功', async () => {
    const job = await exporter.startExport({
      audioPath: audio,
      timeline,
      style: { fontSizeVw: 6, fontCjk: 'Smiley Sans', fontLatin: 'Anton', glowSize: 0 },
      title: 'test-timeline',
      opts: {
        width: 320, height: 180, fps: 10, crf: 28, preset: 'ultrafast', encoder: 'cpu',
        backgroundClips: [
          { assetId: 'a', path: source, kind: 'video', start: 0, end: 0.4, sourceIn: 0, sourceOut: 0.6, sourceOffset: 0 },
          { assetId: 'a', path: source, kind: 'video', start: 0.6, end: 1, sourceIn: 0, sourceOut: 0.6, sourceOffset: 0.1 }
        ]
      },
      ffmpeg: ff.ffmpeg,
      ffprobe: ff.ffprobe
    });

    let done = null;
    for (let i = 0; i < 200; i++) {
      await new Promise(r => setTimeout(r, 100));
      const j = exporter.getJob(job.id);
      if (j.status === 'done' || j.status === 'failed') { done = j; break; }
    }
    assert.ok(done, '导出超时');
    assert.strictEqual(done.status, 'done', done.error || '');
    assert.ok(fs.existsSync(done.file));
    assert.ok(fs.statSync(done.file).size > 1024);

    const probe = JSON.parse(execFileSync(ff.ffprobe, ['-v', 'error',
      '-show_entries', 'stream=codec_name,codec_type,width,height',
      '-show_entries', 'format=duration', '-of', 'json', done.file], { encoding: 'utf8' }));
    const v = probe.streams.find(s => s.codec_type === 'video');
    assert.strictEqual(v.codec_name, 'h264');
    assert.strictEqual(v.width, 320);
    assert.strictEqual(v.height, 180);
    assert.ok(Math.abs(Number(probe.format.duration) - 1) < 0.25, '时长应约 1 秒');
    fs.unlinkSync(done.file);
  });

  await test('超出歌曲范围的时间轴被拒绝', async () => {
    await assert.rejects(() => exporter.startExport({
      audioPath: audio,
      timeline,
      style: {},
      title: 'bad',
      opts: {
        width: 320, height: 180, fps: 10, crf: 28, encoder: 'cpu',
        backgroundClips: [{ assetId: 'a', path: source, kind: 'video', start: 0, end: 3 }]
      },
      ffmpeg: ff.ffmpeg,
      ffprobe: ff.ffprobe
    }), /超出歌曲时长/);
  });

  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  process.exitCode = failed ? 1 : 0;
})();