'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { locate } = require('../src/audio');
const { makeConverter } = require('../src/convert');

const ff = locate();
const tmp = path.join(__dirname, '..', 'out', 'test-convert');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\n格式转换 · 集成测试\n');

(async () => {
  if (!ff.ffmpeg) { console.log('  ! 无 ffmpeg，跳过\n'); process.exit(0); }
  const src = path.join(tmp, 'tone.wav');
  execFileSync(ff.ffmpeg, ['-y', '-hide_banner', '-v', 'error', '-f', 'lavfi',
    '-i', 'sine=frequency=440:duration=1', '-c:a', 'pcm_s16le', src]);

  const conv = makeConverter(tmp);

  await test('WAV → MP3 完成且产物有效', async () => {
    const job = conv.start({ ffmpeg: ff.ffmpeg, path: src, format: 'mp3', title: 'tone' });
    let done;
    for (let i = 0; i < 100; i++) {
      await new Promise(r => setTimeout(r, 100));
      const j = conv.get(job.id);
      if (j.status !== 'running') { done = j; break; }
    }
    assert.ok(done, '转换超时');
    assert.strictEqual(done.status, 'done', done.error || '');
    assert.ok(done.size > 512);
    assert.ok(fs.existsSync(conv.fileOf(job.id)));
  });

  await test('未知格式被拒绝', async () => {
    assert.throws(() => conv.start({ ffmpeg: ff.ffmpeg, path: src, format: 'exe' }), /不支持/);
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  process.exitCode = failed ? 1 : 0;
})();