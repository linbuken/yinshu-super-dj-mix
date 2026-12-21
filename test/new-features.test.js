'use strict';
/**
 * 补齐项集成测试：
 * Serato crate 写回 / 参考歌词校准 / 鼓点分离 / 串烧 6 种转场 + 波形 /
 * 曲库风格语言筛选 / .fyv 加密模板 / HEIC 转换 / rekordbox 探针与解析
 */
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { locate } = require('../src/audio');
const { makeMedley, TRANSITIONS } = require('../src/medley');
const { makeStore: makeLibrary } = require('../src/library');
const { waveformOf } = require('../src/waveform');

const root = path.join(__dirname, '..');
const ff = locate();
const tmp = path.join(root, 'out', 'test-new-features');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true });

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

const waitJob = async (getter, id, statusOk = 'done') => {
  for (let i = 0; i < 150; i++) {
    await new Promise(r => setTimeout(r, 100));
    const j = getter(id);
    if (j && j.status !== 'running') return j;
  }
  return null;
};

console.log('\n补齐功能 · 集成测试\n');

(async () => {
  /* ---------- Serato crate ---------- */
  const djExport = require('../src/dj-export');
  await test('crate 写入 / 回读 / 中文路径一致', async () => {
    const home = path.join(tmp, 'crate-home');
    fs.mkdirSync(home, { recursive: true });
    const r = djExport.writeSeratoCrates(['D:\\music\\a b.mp3', 'D:\\music\\周杰伦 - 晴天.mp3'], { home, platform: 'win32', exists: () => false });
    assert.strictEqual(r.written.length, 1);
    assert.ok(r.written[0].file.includes('_Serato_'));
    assert.ok(r.written[0].file.endsWith('音术 Super DJ Mix 已识别歌词.crate'));
    const parsed = djExport.parseCrate(fs.readFileSync(r.written[0].file));
    assert.strictEqual(parsed.consumed, true);
    assert.deepStrictEqual(parsed.tracks, ['music\\a b.mp3', 'music\\周杰伦 - 晴天.mp3']);
    assert.ok(parsed.version.includes('Serato ScratchLive Crate'));
    const listed = djExport.listCrates({ dir: path.dirname(r.written[0].file) });
    assert.strictEqual(listed.crates.length, 1);
    assert.strictEqual(listed.crates[0].count, 2);
  });
  await test('crate 名称清洗 / 空列表拒绝', async () => {
    assert.strictEqual(djExport.safeCrateName('a/b:c*?"<>|'), 'a b c');
    const home = path.join(tmp, 'crate-home2');
    fs.mkdirSync(home, { recursive: true });
    const r = djExport.writeSeratoCrates(['C:\\x\\y.mp3'], { home, platform: 'win32', exists: () => false, crateName: '测试/非法' });
    assert.ok(r.written[0].file.endsWith('测试 非法.crate'));
    assert.throws(() => djExport.writeSeratoCrates([], { home }), /没有可写入/);
  });

  /* ---------- 参考歌词校准 ---------- */
  const lr = require('../src/lyric-reference');
  const makeTl = () => ({
    version: 2, unit: 'ms', durationMs: 10000,
    segments: [
      { id: 0, startMs: 0, endMs: 5000, text: '今夜 灯光 闪耀', tokenIds: [0, 1, 2] },
      { id: 1, startMs: 5000, endMs: 10000, text: '跟我 一起 摇摆', tokenIds: [3, 4, 5] }
    ],
    tokens: [
      { id: 0, text: '今夜', startMs: 0, endMs: 1500 }, { id: 1, text: '灯光', startMs: 1500, endMs: 3000 }, { id: 2, text: '闪耀', startMs: 3000, endMs: 5000 },
      { id: 3, text: '跟我', startMs: 5000, endMs: 6500 }, { id: 4, text: '一起', startMs: 6500, endMs: 8000 }, { id: 5, text: '摇摆', startMs: 8000, endMs: 10000 }
    ]
  });
  await test('参考歌词校字 + 标点格式 + 按词边界拆分', async () => {
    const c = lr.calibrateTimeline(makeTl(), '今夜灯光\n无比闪耀\n跟我一起摇摆');
    assert.strictEqual(c.stats.split, 1);
    assert.strictEqual(c.stats.matched, 2);
    assert.strictEqual(c.stats.unmatched, 0);
    assert.strictEqual(c.timeline.segments.length, 3);
    assert.deepStrictEqual(c.timeline.segments.map(s => s.text), ['今夜灯光', '无比闪耀', '跟我一起摇摆']);
    assert.strictEqual(c.timeline.segments[0].endMs, 3000);
    assert.strictEqual(c.timeline.segments[1].startMs, 3000);
    assert.strictEqual(c.timeline.segments[1].endMs, 5000);
    assert.strictEqual(c.timeline.lineCount, 3);
    assert.strictEqual(c.timeline.tokens.map(t => t.id).join(','), c.timeline.tokens.map((_, i) => i).join(','));
    const c2 = lr.calibrateTimeline(makeTl(), '今夜灯光闪耀\n跟我一起摇摆');
    assert.strictEqual(c2.stats.corrected, 0);
    assert.strictEqual(c2.timeline.segments[0].text, '今夜灯光闪耀');
    const c3 = lr.calibrateTimeline(makeTl(), '今夜灯光闪耀\n和我一起摇摆');
    assert.ok(c3.changes.some(x => x.kind === 'text' && x.before === '跟我 一起 摇摆' && x.after === '和我一起摇摆'));
    assert.strictEqual(c3.timeline.segments[1].text, '和我一起摇摆');
    assert.throws(() => lr.calibrateTimeline(makeTl(), ''), /不能为空/);
  });
  await test('参考歌词绑定音频 SHA-256，未确认不保存，绑定不符查不到', async () => {
    const store = lr.makeReferenceStore(path.join(tmp, 'ref-data'));
    const sha = lr.sha256('audio-a');
    assert.throws(() => store.save(sha, { text: '歌词', confirmed: false }), /确认/);
    assert.strictEqual(store.lookup(sha), null);
    const rec = store.save(sha, { text: '第一句\n第二句', confirmed: true });
    assert.strictEqual(rec.audioSha256, sha);
    assert.strictEqual(store.lookup(sha).text, '第一句\n第二句');
    assert.strictEqual(store.lookup(lr.sha256('audio-b')), null);
    assert.throws(() => store.save('../../etc', { text: 'x', confirmed: true }), /无效/);
  });

  /* ---------- 曲库风格 / 语言筛选 ---------- */
  await test('曲库扫描自动推断风格语言，筛选与批量标记可用', async () => {
    const dataDir = path.join(tmp, 'lib-data');
    const musicDir = path.join(tmp, 'music');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(path.join(musicDir, '电音现场'), { recursive: true });
    fs.mkdirSync(path.join(musicDir, '华语流行'), { recursive: true });
    const files = [
      path.join(musicDir, '电音现场', 'Neon Drop (粤语 Remix).mp3'),
      path.join(musicDir, '电音现场', 'EDM 午夜狂飙.mp3'),
      path.join(musicDir, '华语流行', '晴天 [国语].mp3'),
      path.join(musicDir, '华语流行', 'Hello [English].mp3')
    ];
    for (const f of files) fs.writeFileSync(f, Buffer.alloc(64, 1));
    const lib = makeLibrary(dataDir);
    const scanned = lib.scan(musicDir);
    assert.strictEqual(scanned.added, 4);
    const all = lib.list();
    assert.strictEqual(all.length, 4);
    const yue = lib.list({ language: 'yue' });
    assert.strictEqual(yue.length, 1);
    assert.match(yue[0].name, /Neon Drop/);
    assert.strictEqual(yue[0].style, '电音');
    const en = lib.list({ language: 'en' });
    assert.strictEqual(en.length, 1);
    assert.strictEqual(lib.list({ style: '电音' }).length, 2);
    assert.strictEqual(lib.list({ status: 'new' }).length, 4);
    assert.strictEqual(lib.list({ status: 'recognized' }).length, 0);
    assert.strictEqual(lib.list({ q: '午夜' }).length, 1);
    const updated = lib.updateMany([yue[0].id], { language: 'zh', style: '国潮', status: 'recognized' });
    assert.strictEqual(updated.length, 1);
    assert.strictEqual(lib.list({ style: '国潮' }).length, 1);
    assert.strictEqual(lib.list({ status: 'recognized' }).length, 1);
    const facets = lib.facets();
    assert.ok(facets.styles.some(x => x.name === '国潮' && x.count === 1));
    assert.ok(facets.statuses.some(x => x.status === 'recognized' && x.count === 1));
    assert.strictEqual(lib.list('Hello').length, 1);
  });

  /* ---------- rekordbox 探针 ---------- */
  const rb = require('../src/rekordbox');
  await test('rekordbox 曲名解析与 UIA 文本挑选', async () => {
    assert.deepStrictEqual(rb.parseTrack('rekordbox - 周杰伦 - 晴天'), { artist: '周杰伦', title: '晴天' });
    assert.deepStrictEqual(rb.parseTrack('晴天'), { artist: '', title: '晴天' });
    const picked = rb.pickFromTexts(['rekordbox', 'PERFORMANCE', '00:12', '林俊杰 - 江南', 'Export']);
    assert.deepStrictEqual({ artist: picked.artist, title: picked.title }, { artist: '林俊杰', title: '江南' });
    // rekordbox 7：曲名与歌手是两个独立文本，后跟 BPM + 调性 单元格
    const cell = rb.pickFromTexts(['PERFORMANCE', '七里香', '周杰伦', '142.20', 'Eb', 'BEAT\nSYNC', 'Not Loaded.']);
    assert.ok(cell && cell.title === '七里香' && cell.artist === '周杰伦', 'cell text should parse');
    // UI 控件名不应被当成曲名
    assert.strictEqual(rb.pickFromTexts(['HidePaletteButton', 'ShowHideAutomixBrowseButton', '50', 'Eb']), null);
    // deck 计时（剩余 + 已播）→ position
    const ck = rb.parseDeckClock(['-03:03', '.4', '01:55', '.7']);
    assert.ok(ck && Math.abs(ck.position - 115.7) < 0.01 && Math.abs(ck.duration - 299.1) < 0.01, 'clock parse');
    const ck2 = rb.parseDeckClock(['-00:00', '.0', '03:59', '.4']);
    assert.ok(ck2 && Math.abs(ck2.position - 239.4) < 0.01, 'clock parse at 0 remaining');
    assert.strictEqual(rb.parseDeckClock(['hello', 'world']), null);
    const probe = rb.runProbe(0);
    assert.ok(['not_running', 'ok', 'window_unavailable', 'read_error', 'unsupported'].includes(probe.status));
    assert.strictEqual(probe.source, 'uia');
    if (probe.status === 'not_running') assert.deepStrictEqual(probe.texts, []);
    const snap = rb.createBridge().snapshot();
    assert.ok('probeMode' in snap && 'trackSource' in snap);
  });

  /* ---------- 串烧 6 种转场 + 波形 ---------- */
  if (ff.ffmpeg) {
    const a = path.join(tmp, 'a.wav');
    const b = path.join(tmp, 'b.wav');
    execFileSync(ff.ffmpeg, ['-y', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2', '-ac', '2', '-c:a', 'pcm_s16le', a]);
    execFileSync(ff.ffmpeg, ['-y', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=1.2', '-ac', '2', '-c:a', 'pcm_s16le', b]);
    const med = makeMedley(path.join(tmp, 'medleys'));

    await test('6 种转场全部可生成音频成品', async () => {
      assert.strictEqual(TRANSITIONS.length, 6);
      for (const tr of TRANSITIONS) {
        const job = med.start({ ffmpeg: ff.ffmpeg, files: [a, b], crossfade: 0.4, transition: tr.id });
        assert.strictEqual(job.transition, tr.id);
        const done = await waitJob(id => med.get(id), job.id);
        assert.ok(done, tr.id + ' 超时');
        assert.strictEqual(done.status, 'done', tr.id + '：' + (done.error || '失败'));
        assert.ok(done.size > 1024, tr.id + ' 文件过小');
        assert.ok(fs.existsSync(med.fileOf(job.id)), tr.id + ' 文件不存在');
        assert.strictEqual(med.get(job.id).transition, tr.id);
      }
    });
    await test('串烧双轨波形返回峰值数组', async () => {
      const w = await waveformOf(ff.ffmpeg, a, { buckets: 80 });
      assert.strictEqual(w.peaks.length, 80);
      assert.ok(w.peaks.every(v => v >= 0 && v <= 100));
      assert.ok(Math.max(...w.peaks) === 100);
      assert.ok(w.durationMs > 1000 && w.durationMs < 1400);
      const again = await waveformOf(ff.ffmpeg, a, { buckets: 80 });
      assert.strictEqual(again.cached, true);
    });

    /* ---------- 本地 AI 分离任务管理（用假 worker 避免单测跑真实模型） ---------- */
    const { makeSeparator, pythonCandidates } = require('../src/separate');
    const macArmCandidates = pythonCandidates('darwin', 'arm64', '/app').map(p => p.replace(/\\/g, '/'));
    const macX64Candidates = pythonCandidates('darwin', 'x64', '/app').map(p => p.replace(/\\/g, '/'));
    assert.ok(macArmCandidates[0].endsWith('/runtime/demucs-mac-arm64/bin/python3'));
    assert.ok(macX64Candidates[0].endsWith('/runtime/demucs-mac-x64/bin/python3'));
    assert.ok(pythonCandidates('win32', 'x64', '/app')[0].replace(/\\/g, '/').endsWith('/runtime/demucs/python.exe'));
    await test('AI 分离任务可生成三轨并复用缓存', async () => {
      const fakeWorker = path.join(tmp, 'fake-sep-worker.js');
      fs.writeFileSync(fakeWorker, `
        const fs = require('fs'); const path = require('path');
        const a = process.argv.slice(2); const get = k => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : ''; };
        const outdir = get('--outdir'); const fmt = get('--format') || 'mp3';
        fs.mkdirSync(outdir, { recursive: true });
        console.log('@@EVENT ' + JSON.stringify({ type: 'stage', text: 'AI 分离中', progress: 30 }));
        for (const m of ['vocal', 'instrumental', 'drums']) fs.writeFileSync(path.join(outdir, m + '.' + fmt), Buffer.alloc(4096, 1));
        console.log('@@EVENT ' + JSON.stringify({ type: 'done', files: { vocal: 4096, instrumental: 4096, drums: 4096 }, format: fmt, seconds: 0.1 }));
      `);
      const sep = makeSeparator(path.join(tmp, 'sep'), {
        commandOverride: { command: process.execPath, args: [fakeWorker] }
      });
      const job = sep.start({ ffmpeg: process.execPath, id: '11111111-1111-4111-8111-111111111111', name: '测试分离', file: a, mode: 'drums', format: 'mp3' });
      assert.strictEqual(job.mode, 'drums');
      const done = await waitJob(id => sep.get(id), job.id);
      assert.ok(done && done.status === 'done', (done && done.error) || '超时');
      assert.strictEqual(done.progress, 100);
      for (const m of ['vocal', 'instrumental', 'drums']) assert.ok(fs.existsSync(done.files[m].path));
      assert.ok(done.file.endsWith('drums.mp3'));
      const again = sep.start({ ffmpeg: process.execPath, id: '11111111-1111-4111-8111-111111111111', name: '测试分离', file: a, mode: 'drums', format: 'mp3' });
      assert.strictEqual(again.cached, true);
      assert.ok(again.file.endsWith('drums.mp3'));
      assert.ok(sep.fileFor(again.id, 'vocal').endsWith('vocal.mp3'));
    });
  }

  /* ---------- .fyv 加密模板 ---------- */
  const fyv = require('../src/fyv');
  await test('.fyv 加解密回环与源模板兼容', async () => {
    const plain = Buffer.from('fake-mp4-payload-'.repeat(500));
    const enc = fyv.encryptBuffer(plain);
    assert.strictEqual(enc.subarray(0, 8).toString('ascii'), 'FYV20701');
    assert.ok(fyv.isFyv(enc));
    assert.ok(!enc.subarray(32).includes(Buffer.from('fake-mp4-payload')));
    assert.deepStrictEqual(fyv.decryptBuffer(enc), plain);
    assert.throws(() => fyv.decryptBuffer(Buffer.from('not-fyv')), /不是有效/);
    const src = path.join(root, 'public', 'assets', 'blessing-templates', '01-intro.fyv');
    assert.ok(fs.existsSync(src), '内置加密模板缺失');
    const header = fyv.readHeader(src);
    assert.ok(header && header.plainSize > 1024 * 1024);
    const head = fyv.decryptBuffer(fs.readFileSync(src)).subarray(0, 32);
    assert.strictEqual(head.toString('ascii', 4, 8), 'ftyp', '解密后应为 MP4 容器');
  });

  /* ---------- HEIC ---------- */
  const heic = require('../src/heic');
  await test('HEIC 照片识别并转换为 JPEG', async () => {
    const buf = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample.heic'));
    assert.strictEqual(heic.sniffMime(buf, 'a.heic'), 'image/heic');
    assert.strictEqual(heic.heif(buf), true);
    const r = await heic.convertHeicBuffer(buf);
    assert.strictEqual(r.mime, 'image/jpeg');
    assert.deepStrictEqual([r.width, r.height], [1440, 960]);
    assert.ok(r.buffer[0] === 0xff && r.buffer[1] === 0xd8 && r.buffer[2] === 0xff);
    assert.ok(r.buffer.length > 10000);
    await assert.rejects(() => heic.convertHeicBuffer(Buffer.from('plain text not heic')), /HEIC/);
    assert.strictEqual(heic.sniffMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8, 9])), 'image/jpeg');
  });

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  process.exitCode = failed ? 1 : 0;
})();