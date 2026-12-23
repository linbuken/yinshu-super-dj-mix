'use strict';
/**
 * 曲库 / 现场识别新入口验证：真本机服务 + 本地假云端任务后端。
 * 不访问真实账号/ASR/计费，仅验证：曲库识别走统一任务、结果写回原条目、不重复建歌；批量与现场入口可用。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yinshu-recognition-library-'));
  const DATA = path.join(dir, 'data'); fs.mkdirSync(DATA);
  const music = path.join(dir, 'music'); fs.mkdirSync(music);
  const audioFiles = ['第一首.wav', '第二首.wav', '第三首.wav'].map(name => {
    const p = path.join(music, name);
    // 真实可解码的 PCM WAV（供真实 ffmpeg 切片/识别入口验证用；假云端不会真的做 ASR）
    const n = 8000 * 3 + 2000, wav = Buffer.alloc(44 + n * 2);
    wav.write('RIFF'); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
    wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) wav.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / 8000) * 5000), 44 + i * 2);
    fs.writeFileSync(p, wav);
    return p;
  });

  let seq = 0, posts = 0, recognizeCalls = 0;
  let holdArrived = 0;
  let holdEnabled = false;
  const holdRelease = [];
  const tasks = new Map();
  const timeline = () => ({
    segments: [
      { text: '第一句', startMs: 300, endMs: 1200, words: [{ text: '第一', startMs: 300, endMs: 700 }, { text: '句', startMs: 700, endMs: 1200 }] },
      { text: '第二句', startMs: 1600, endMs: 2800, words: [] }
    ],
    durationMs: 3000
  });
  const partialTimeline = () => ({
    segments: [
      { text: '补识别一句', startMs: 100, endMs: 500, words: [] },
      { text: '补识别二句', startMs: 600, endMs: 1100, words: [] }
    ],
    durationMs: 1200
  });
  function reply(res, code, data) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(code === 200 ? { code: 200, msg: 'ok', data } : { code, msg: data?.error || 'error', data }));
  }
  async function handleFake(req, res) {
    if (req.method === 'POST' && req.url === '/api/yinshu/asr/recognize') {
      posts++; recognizeCalls++;
      const chunks = []; for await (const c of req) chunks.push(c);
      const rawBody = Buffer.concat(chunks).toString('latin1');
      // 测试通过 holdEnabled 打开挂起开关，占满并发槽，验证本地命中不被 busy 拦下
      if (holdEnabled) {
        holdArrived++;
        await new Promise(resolve => holdRelease.push(resolve));
      }
      const partial = recognizeCalls >= 2;
      return reply(res, 200, partial
        ? { lines: [{ text: '补识别一句', start: 0.1, end: 0.5 }, { text: '补识别二句', start: 0.6, end: 1.1 }], duration: 1.2, model: 'fake-asr', task_id: 'fake-partial' }
        : { lines: [{ text: '第一句', start: 0.3, end: 1.2 }, { text: '第二句', start: 1.6, end: 2.8 }], duration: 3, model: 'fake-asr', task_id: 'fake-full' });
    }
    if (req.method === 'POST' && req.url === '/api/yinshu/asr/tasks') {
      posts++;
      const chunks = []; for await (const c of req) chunks.push(c);
      const txt = Buffer.concat(chunks).toString('utf8');
      assert.match(txt, /clientKey/, '上传必须带幂等键');
      const id = 'rec_' + (++seq).toString(16).padStart(24, '0');
      // 局部补识别上传的片段文件名带 #开始-结束，返回该片段的相对时间轴
      tasks.set(id, { polls: 0, result: /#\d/.test(txt) ? partialTimeline() : timeline() });
      return reply(res, 200, { task: { id, status: 'queued', revision: 1 } });
    }
    const m = /^\/api\/yinshu\/asr\/tasks\/(rec_[a-f0-9]{24})$/.exec(req.url);
    if (req.method === 'GET' && m) {
      const t = tasks.get(m[1]);
      if (!t) return reply(res, 404, { error: 'unknown task' });
      t.polls++;
      if (t.polls === 1) return reply(res, 200, { task: { id: m[1], status: 'running', revision: 1 } });
      return reply(res, 200, { task: { id: m[1], status: 'ready', revision: 2, result: t.result, billed_minutes: 1, billing_ref: 'fake' } });
    }
    if (req.url.includes('/api/yinshu/account/index')) return reply(res, 200, { account: { nickname: '隔离测试账号', credits: 50 }, userinfo: { id: 99, aid: 1 } });
    if (req.url.includes('/api/yinshu/config/index')) return reply(res, 200, { config: {}, packages: [] });
    if (req.method === 'POST' && /\/api\/yinshu\/credit\/(freeze|settle|unfreeze)$/.test(req.url)) {
      for await (const _ of req) { /* drain */ }
      return reply(res, 200, { balance: 49, charged: 1 });
    }
    return reply(res, 404, { error: 'unexpected backend request ' + req.url });
  }
  const cloud = http.createServer(handleFake);
  cloud.listen(0, '127.0.0.1'); await once(cloud, 'listening');
  const backend = 'http://127.0.0.1:' + cloud.address().port;
  fs.writeFileSync(path.join(DATA, 'cloud-config.json'), JSON.stringify({ mode: 'cloud', baseUrl: backend, aid: 1 }));
  fs.writeFileSync(path.join(DATA, 'cloud-session.json'), JSON.stringify({ token: 'offline-test-token', mid: 99, aid: 1 }));

  const app = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js'), '--test-pick-port'], {
    env: { ...process.env, LYRICLAB_DATA: DATA, YINSHU_CLOUD_URL: backend, YINSHU_CLOUD_MODE: 'cloud', YINSHU_CLOUD_AID: '1' },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
  });
  let logs = '', api = '', finished = false, exitCode = 1;
  const guard = setTimeout(() => finish(new Error('曲库识别测试超时: ' + logs.slice(-800))), 30000);
  function finish(e) {
    if (finished) return; finished = true; clearTimeout(guard);
    if (e) console.error(e && e.stack || e);
    try { app.kill(); } catch {}
    try { cloud.close(); } catch {}
    setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch {} process.exit(exitCode); }, 200);
  }
  app.stderr.setEncoding('utf8'); app.stderr.on('data', x => { logs += x; });
  app.stdout.setEncoding('utf8'); app.stdout.on('data', async x => {
    logs += x; const mm = /http:\/\/127\.0\.0\.1:(\d+)/.exec(logs); if (!mm || api) return;
    api = 'http://127.0.0.1:' + mm[1];
    const call = async (where, method, body) => {
      const r = await fetch(api + where, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
      return { code: r.status, body: await r.json() };
    };
    try {
      // 扫描得到 3 首未识别歌曲
      let r = await call('/api/library/scan', 'POST', { root: music });
      assert.equal(r.code, 200); assert.equal(r.body.added, 3);
      let lib = (await call('/api/library', 'GET')).body.songs || [];
      assert.equal(lib.length, 3);
      const byName = n => lib.find(s => s.path === path.join(music, n));
      const one = byName('第一首.wav'), two = byName('第二首.wav'), three = byName('第三首.wav');

      // 1) 新入口：POST /api/recognition/tasks { libraryId } → 同步完成并写回原曲库条目
      r = await call('/api/recognition/tasks', 'POST', { libraryId: one.id, name: one.name, language: 'zh' });
      assert.equal(r.body.ok, true, JSON.stringify(r.body));
      const taskId = r.body.task.id;
      assert.equal(r.body.task.libraryId, one.id);
      assert.match(r.body.task.audioId, /^[a-f0-9-]{36}$/);
      assert.equal(r.body.task.status, 'ready', JSON.stringify(r.body));
      assert.equal(r.body.task.result.timeline.segments.length, 2);
      assert.equal(posts, 1, '识别只上传一次');
      lib = (await call('/api/library', 'GET')).body.songs || [];
      assert.equal(lib.length, 3, '曲库识别不能多出一首重复歌曲');
      const oneAfter = lib.find(s => s.id === one.id);
      assert.equal(oneAfter.status, 'recognized');
      assert.ok(oneAfter.projectId);
      r = await call('/api/library/lyrics?id=' + one.id, 'GET');
      assert.equal(r.body.ok, true, JSON.stringify(r.body));
      assert.equal(r.body.timeline.segments[0].text, '第一句');
      const audioId = oneAfter.audioId;
      assert.ok(fs.existsSync(one.path), '原音频文件应保留供播放');
      const audioMap = JSON.parse(fs.readFileSync(path.join(DATA, 'audio-paths.json'), 'utf8'));
      assert.ok(audioMap.entries[audioId] && path.resolve(audioMap.entries[audioId].path) === path.resolve(one.path), '曲库识别应引用原文件并记住路径');
      assert.ok(!fs.existsSync(path.join(DATA, 'audio', audioId + '.wav')), '不再把整首音频复制到 data/audio');
      const audioRes = await fetch(api + '/api/audio/' + audioId, { headers: { Range: 'bytes=0-3' } });
      assert.equal(audioRes.status, 206);

      // 2) 歌曲库批量识别入口（旧页面仍调用此地址，内部必须走统一任务）
      r = await call('/api/library/batch-recognize', 'POST', { ids: [two.id] });
      assert.equal(r.code, 200, JSON.stringify(r.body));
      assert.equal(r.body.ok, true, JSON.stringify(r.body));
      assert.equal(r.body.results[0].ok, true);
      assert.equal(r.body.results[0].cached, true, '同一内容音频应命中识别缓存');
      assert.equal(r.body.results[0].cost, 0, '缓存命中不扣积分');
      lib = (await call('/api/library', 'GET')).body.songs || [];
      assert.equal(lib.length, 3);
      assert.equal(lib.find(s => s.id === two.id).status, 'recognized');

      // 3) 现场识别入口（读盘软件只给文件路径/曲名时）
      r = await call('/api/live/recognize', 'POST', { file: three.path, title: '第三首', artist: '测试歌手' });
      assert.equal(r.code, 200, JSON.stringify(r.body));
      assert.equal(r.body.ok, true, JSON.stringify(r.body));
      assert.equal(r.body.timeline.segments.length, 2);
      assert.equal(r.body.live.file, three.path);
      assert.ok(r.body.binding && r.body.binding.trackKey, '现场识别应写入歌曲绑定');
      lib = (await call('/api/library', 'GET')).body.songs || [];
      assert.equal(lib.find(s => s.id === three.id).status, 'recognized');
      assert.equal(posts, 1, '相同内容命中缓存，不再上传 ASR');

      // 3.1) 已识别歌曲再次请求：直接命中本地绑定，不查远程、不占识别队列
      const makeWav = (file, freq) => {
        const n = 8000 * 3 + 2000, wav = Buffer.alloc(44 + n * 2);
        wav.write('RIFF'); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
        wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
        wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 2, 40);
        for (let i = 0; i < n; i++) wav.writeInt16LE(Math.round(Math.sin(2 * Math.PI * freq * i / 8000) * 5000), 44 + i * 2);
        fs.writeFileSync(file, wav);
        return file;
      };
      const localTrack = makeWav(path.join(music, 'local-first.wav'), 990);
      r = await call('/api/live/recognize', 'POST', { file: localTrack, title: '本地优先测试', artist: '测试歌手' });
      assert.equal(r.code, 200, JSON.stringify(r.body));
      assert.equal(r.body.ok, true, JSON.stringify(r.body));
      assert.ok(r.body.binding && r.body.binding.trackKey, '首次识别应写入本地绑定');
      const postsAfterFirst = posts;
      r = await call('/api/live/recognize', 'POST', { file: localTrack, title: '本地优先测试', artist: '测试歌手' });
      assert.equal(r.code, 200, JSON.stringify(r.body));
      assert.equal(r.body.ok, true, JSON.stringify(r.body));
      assert.equal(r.body.cached, true, JSON.stringify(r.body));
      assert.equal(r.body.local, true, '已绑定歌曲应走本地查询');
      assert.equal(r.body.timeline.segments.length, 2);
      assert.equal(posts, postsAfterFirst, '本地命中不得再次请求远程识别');

      // 3.2) 两个未知曲目占满并发槽时，已识别的歌曲仍应本地秒回，不能返回 busy
      const holdA = makeWav(path.join(music, 'hold-a.wav'), 660);
      const holdB = makeWav(path.join(music, 'hold-b.wav'), 770);
      const postsBeforeHold = posts;
      holdEnabled = true;
      const holdReqs = [
        call('/api/live/recognize', 'POST', { file: holdA, title: 'hold-a', artist: '测试' }),
        call('/api/live/recognize', 'POST', { file: holdB, title: 'hold-b', artist: '测试' })
      ];
      for (let i = 0; i < 80 && holdArrived < 2; i++) await new Promise(resolve => setTimeout(resolve, 50));
      holdEnabled = false;
      assert.equal(holdArrived, 2, '两个未知曲目应已到达远程识别并占满并发槽');
      assert.equal(posts, postsBeforeHold + 2);
      const postsWhileBusy = posts;
      r = await call('/api/live/recognize', 'POST', { file: localTrack, title: '本地优先测试', artist: '测试歌手' });
      assert.equal(r.code, 200, JSON.stringify(r.body));
      assert.equal(r.body.ok, true, JSON.stringify(r.body));
      assert.equal(r.body.local, true, '并发占满时本地命中不能被 busy 拦截');
      assert.equal(r.body.cached, true);
      assert.equal(posts, postsWhileBusy, '并发占满时本地命中也不应触发远程识别');
      holdRelease.splice(0).forEach(fn => fn());
      const holdResults = await Promise.all(holdReqs);
      for (const h of holdResults) assert.equal(h.body.ok, true, JSON.stringify(h.body));
      assert.equal(posts, postsBeforeHold + 2, '只有两个未知曲目走远程识别');

      // 4) 局部补识别：真实 ffmpeg 切片 + 统一任务，合并回原时间轴并保存工程
      r = await call('/api/recognition/partial', 'POST', { audioId: audioId, startMs: 1500, endMs: 2900 });
      assert.equal(r.code, 200, JSON.stringify(r.body));
      assert.equal(r.body.ok, true, JSON.stringify(r.body));
      assert.equal(r.body.lineCount, 2);
      assert.equal(r.body.range.startMs, 1500);
      const texts = r.body.timeline.segments.map(s => s.text);
      assert.deepEqual(texts, ['第一句', '补识别一句', '补识别二句'], JSON.stringify(r.body.timeline.segments));
      assert.equal(r.body.timeline.segments[1].startMs, 1600);
      assert.equal(r.body.timeline.segments[2].endMs, 2600);
      r = await call('/api/library/lyrics?id=' + one.id, 'GET');
      assert.deepEqual(r.body.timeline.segments.map(s => s.text), ['第一句', '补识别一句', '补识别二句'], '补识别结果应写回工程');

      // 5) 旧在线链接识别入口也走统一任务
      r = await call('/api/recognize-url', 'POST', { url: 'https://example.invalid/demo.mp3' });
      assert.equal(r.code, 200, JSON.stringify(r.body));
      assert.equal(r.body.ok, true, JSON.stringify(r.body));
      assert.equal(r.body.remote, true);
      assert.equal(r.body.timeline.segments.length, 2);
      assert.match(r.body.audioId, /^[a-f0-9-]{36}$/);

      // 6) 旧 multipart 上传识别入口也走统一任务
      const fd = new FormData();
      fd.append('file', new Blob([fs.readFileSync(three.path)], { type: 'audio/wav' }), 'legacy.wav');
      let upRes = await fetch(api + '/api/recognize', { method: 'POST', body: fd });
      let upBody = await upRes.json();
      assert.equal(upRes.status, 200, JSON.stringify(upBody));
      assert.equal(upBody.ok, true, JSON.stringify(upBody));
      assert.equal(upBody.timeline.segments.length, 2);
      assert.match(upBody.audioId, /^[a-f0-9-]{36}$/);
      // 旧局部补识别地址同样可用
      r = await call('/api/recognize/partial', 'POST', { audioId: upBody.audioId, startMs: 1500, endMs: 2900 });
      assert.equal(r.code, 200, JSON.stringify(r.body));
      assert.equal(r.body.ok, true, JSON.stringify(r.body));
      assert.equal(r.body.timeline.segments.length, 3);
      assert.ok(posts >= 3, '首次完整识别与两次局部补识别均应走统一识别上传');

      console.log('recognition-library OK');
      exitCode = 0; finish();
    } catch (e) { exitCode = 1; finish(e); }
  });
  app.on('exit', () => { if (!finished) finish(new Error('local server exited early ' + logs.slice(-500))); });
}
main().catch(e => { console.error(e); process.exit(1); });