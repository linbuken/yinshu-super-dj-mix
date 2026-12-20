'use strict';
/**
 * 导出任务持久化 · 集成测试（独立导出目录，模拟服务重启）
 *   node test/export-jobs.test.js
 */
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { buildTimeline } = require('../src/timeline');
const { locate } = require('../src/audio');

const ff = locate();
const tmp = path.join(__dirname, '..', 'out', 'test-jobs');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });
process.env.LYRICLAB_EXPORT_DIR = tmp;

const exporter = require('../src/export');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

function listFromNewProcess() {
  const code = `const e=require(${JSON.stringify(path.join(__dirname, '..', 'src', 'export'))});console.log(JSON.stringify(e.listJobs()))`;
  const out = execFileSync(process.execPath, ['-e', code], {
    env: { ...process.env, LYRICLAB_EXPORT_DIR: tmp }, encoding: 'utf8'
  });
  return JSON.parse(out);
}

console.log('\n导出任务持久化 · 集成测试\n');

(async () => {
  if (!ff.ffmpeg || !ff.ffprobe) {
    console.log('  ! 找不到 ffmpeg/ffprobe，跳过\n');
    process.exit(0);
  }

  const audio = path.join(tmp, 'tone.mp3');
  execFileSync(ff.ffmpeg, ['-y', '-hide_banner', '-v', 'error', '-f', 'lavfi',
    '-i', 'sine=frequency=440:duration=1', '-c:a', 'libmp3lame', audio]);

  const timeline = buildTimeline({
    lines: [{ start: 0.1, end: 0.9, text: '持久化' }], duration: 1
  }, { durationMs: 1000 });

  let job = null;

  await test('导出完成后写入 jobs.json', async () => {
    job = await exporter.startExport({
      audioPath: audio,
      timeline,
      style: { fontCjk: 'Smiley Sans', fontLatin: 'Anton', glowSize: 0 },
      title: 'persist-test',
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

    exporter.flushJobs();
    const raw = JSON.parse(fs.readFileSync(path.join(tmp, 'jobs.json'), 'utf8'));
    const rec = raw.find(x => x.id === job.id);
    assert.ok(rec, 'jobs.json 里没有任务');
    assert.strictEqual(rec.status, 'done');
    assert.strictEqual(rec.title, 'persist-test');
    assert.ok(!('child' in rec), '不应写入进程句柄');
  });

  await test('新进程能读到已完成任务', async () => {
    const list = listFromNewProcess();
    const rec = list.find(x => x.id === job.id);
    assert.ok(rec, '重启后任务丢失');
    assert.strictEqual(rec.status, 'done');
    assert.ok(rec.size > 1024);
  });

  await test('重启时 running 任务标记 interrupted 并删除半成品', async () => {
    const id = crypto.randomUUID();
    const partial = path.join(tmp, id + '.mp4');
    fs.writeFileSync(partial, 'not-a-video');

    const raw = JSON.parse(fs.readFileSync(path.join(tmp, 'jobs.json'), 'utf8'));
    raw.push({
      id, status: 'running', progress: 30, stage: '渲染 30 / 100 帧',
      createdAt: Date.now(), width: 320, height: 180, durationSec: 1, fps: 10,
      title: 'interrupted-test', totalFrames: 100, frames: 30, encoder: 'libx264'
    });
    fs.writeFileSync(path.join(tmp, 'jobs.json'), JSON.stringify(raw));

    const list = listFromNewProcess();
    const rec = list.find(x => x.id === id);
    assert.ok(rec, '中断任务丢失');
    assert.strictEqual(rec.status, 'interrupted');
    assert.ok(!fs.existsSync(partial), '中断任务的半成品应删除');
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  process.exitCode = failed ? 1 : 0;
})();