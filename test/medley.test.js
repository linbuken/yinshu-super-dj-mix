'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { locate } = require('../src/audio');
const { makeMedley } = require('../src/medley');

const ff = locate();
const tmp = path.join(__dirname, '..', 'out', 'test-medley');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

console.log('\n一键串烧 · 集成测试\n');

(async () => {
  if (!ff.ffmpeg) { console.log('  ! 无 ffmpeg，跳过\n'); process.exit(0); }
  const a = path.join(tmp, 'a.wav');
  const b = path.join(tmp, 'b.wav');
  execFileSync(ff.ffmpeg, ['-y', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'pcm_s16le', a]);
  execFileSync(ff.ffmpeg, ['-y', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=1', '-c:a', 'pcm_s16le', b]);

  const med = makeMedley(tmp);
  await test('两首直接拼接完成', async () => {
    const job = med.start({ ffmpeg: ff.ffmpeg, files: [a, b], crossfade: 0 });
    let done;
    for (let i = 0; i < 100; i++) {
      await new Promise(r => setTimeout(r, 100));
      const j = med.get(job.id);
      if (j.status !== 'running') { done = j; break; }
    }
    assert.ok(done, '超时');
    assert.strictEqual(done.status, 'done', done.error || '');
    assert.ok(done.size > 512);
    assert.ok(fs.existsSync(med.fileOf(job.id)));
  });

  await test('交叉淡化 0.5 秒完成', async () => {
    const job = med.start({ ffmpeg: ff.ffmpeg, files: [a, b], crossfade: 0.5 });
    let done;
    for (let i = 0; i < 100; i++) {
      await new Promise(r => setTimeout(r, 100));
      const j = med.get(job.id);
      if (j.status !== 'running') { done = j; break; }
    }
    assert.ok(done && done.status === 'done', (done && done.error) || '失败');
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  process.exitCode = failed ? 1 : 0;
})();