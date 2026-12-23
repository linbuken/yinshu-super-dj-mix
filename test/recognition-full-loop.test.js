'use strict';
/**
 * E2E = 真本机服务进程 + 真HTTP本地入口 + 只监听127.0.0.1的假云端后端。
 * 假后端没有阿里云/腾讯云调用，无真实用户或真实计费；只用本地合成短WAV做HTTP传输。
 * 仅验证契约和本地保存—重读；不能证明外部 ASR 的识别质量。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yinshu-full-loop-'));
  const DATA = path.join(dir, 'data'); fs.mkdirSync(DATA);
  const server = http.createServer(handleFake);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const backend = 'http://127.0.0.1:' + server.address().port;
  let posts = 0, freezes = 0, settles = 0, recognizeCalls = 0;

  function reply(res, code, data) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(code === 200 ? { code: 200, msg: 'ok', data } : { code, msg: data?.error || 'error', data }));
  }
  async function handleFake(req, res) {
    if (req.method === 'POST' && req.url === '/api/yinshu/asr/recognize') {
      recognizeCalls++;
      const chunks = []; for await (const c of req) chunks.push(c);
      const txt = Buffer.concat(chunks).toString('utf8');
      if (!/name="language"/.test(txt)) return reply(res, 400, { error: 'missing language' });
      return reply(res, 200, {
        lines: [
          { text: '第一句原文', start: 0.4, end: 1.3 },
          { text: '第二句原文', start: 1.6, end: 2.9 }
        ],
        duration: 4,
        model: 'fake-asr',
        task_id: 'fake-task'
      });
    }
    if (req.method === 'POST' && /\/api\/yinshu\/credit\/(freeze|settle|unfreeze)$/.test(req.url)) {
      for await (const _ of req) { /* drain */ }
      if (/freeze$/.test(req.url)) freezes++;
      if (/settle$/.test(req.url)) settles++;
      return reply(res, 200, { balance: 49, charged: 1 });
    }
    if (req.url.includes('/api/yinshu/account/index')) return reply(res, 200, { account: { nickname: '隔离测试账号', credits: 50 }, userinfo: { id: 99, aid: 1 } });
    if (req.url.includes('/api/yinshu/config/index')) return reply(res, 200, { config: {}, packages: [] });
    return reply(res, 404, { error: 'unexpected backend request ' + req.url });
  }
  fs.writeFileSync(path.join(DATA, 'cloud-config.json'), JSON.stringify({ mode: 'cloud', baseUrl: backend, aid: 1 }));
  fs.writeFileSync(path.join(DATA, 'cloud-session.json'), JSON.stringify({ token: 'offline-test-token', mid: 99, aid: 1 }));

  const app = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js'), '--test-pick-port'], {
    env: { ...process.env, LYRICLAB_DATA: DATA, YINSHU_CLOUD_URL: backend, YINSHU_CLOUD_MODE: 'cloud', YINSHU_CLOUD_AID: '1' },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let logs = '', api = '', finished = false, exitCode = 1, againRef = null;
  const guard = setTimeout(() => finish(Error('E2E timeout')), 30000); guard.ref();
  function finish(e) {
    if (finished) return; finished = true; clearTimeout(guard);
    console.error(e && e.stack || e || '');
    try { app.kill(); } catch {}
    try { againRef && againRef.kill(); } catch {}
    try { server.close(); } catch {}
    setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch {} process.exit(exitCode); }, 200);
  }
  app.stderr.setEncoding('utf8'); app.stderr.on('data', x => { logs += x; });
  app.stdout.setEncoding('utf8');
  app.stdout.on('data', async x => {
    logs += x; const mm = /http:\/\/127\.0\.0\.1:(\d+)/.exec(logs); if (!mm || api) return; api = 'http://127.0.0.1:' + mm[1];
    try {
      // 生成真实可解码的 4 秒 PCM WAV，仅本地合成，不发给云 ASR。
      const n = 8000 * 4, wav = Buffer.alloc(44 + n * 2);
      wav.write('RIFF'); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
      wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28);
      wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 2, 40);
      for (let i = 0; i < n; i++) wav.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / 8000) * 5000), 44 + i * 2);
      const fd = new FormData(); fd.append('file', new Blob([wav], { type: 'audio/wav' }), '隔离测试曲.wav');
      const up = await (await fetch(api + '/api/recognition/uploads', { method: 'POST', body: fd })).json(); assert.equal(up.ok, true);
      const audioId = up.audioId; assert.match(audioId, /^[a-f0-9-]{36}$/);
      assert.equal(fs.existsSync(path.join(DATA, 'audio', audioId + '.wav')), true, '上传音频需落盘供播放');
      const req = { audioPath: audioId, name: '隔离测试曲.wav', language: 'zh' };
      let got = await (await fetch(api + '/api/recognition/tasks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) })).json();
      assert.equal(got.ok, true, JSON.stringify(got));
      const t = got.task;
      assert.equal(t.status, 'ready');
      assert.match(t.id, /^rec_[a-f0-9]{24}$/);
      assert.equal(posts, 0);
      assert.equal(recognizeCalls, 1, '首次识别上传云端 ASR 一次');
      assert.equal(freezes, 1, '识别前冻结 1 积分');
      assert.equal(settles, 1, '识别成功后结算 1 积分');
      const tl = t.result.timeline;
      assert.equal(tl.segments.length, 2);
      assert.equal(tl.segments[0].text, '第一句原文');
      assert.equal(tl.segments[0].startMs, 400);
      assert.equal(t.result.audioId, audioId);

      // 原 editor 的 lyric 保存入口：验证跨进程重开仍是人工修正。
      const proj = (await (await fetch(api + '/api/projects')).json()).projects[0]; assert.ok(proj);
      const p = await (await fetch(api + '/api/projects/' + proj.id)).json(); assert.ok(p.project || p.timeline);
      const p0 = p.project || p;
      const edited = { ...p0.timeline, segments: p0.timeline.segments.map(s => ({ ...s, text: s.text.replace('原文', '人工校对') })) };
      const saved = await (await fetch(api + '/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...p0, timeline: edited }) })).json();
      assert.equal(saved.ok, true); assert.equal(saved.id, p0.id);
      const savedSub = await (await fetch(api + '/api/subtitles/' + audioId)).json(); assert.match(JSON.stringify(savedSub), /人工校对/);
      assert.equal(recognizeCalls, 1, 'whole sequence uploads only once');

      // 重复提交相同 audioId：命中本地识别缓存，不再上传 ASR、不再扣费。
      const dup = await (await fetch(api + '/api/recognition/tasks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) })).json();
      assert.equal(dup.ok, true); assert.equal(dup.task.cached, true); assert.equal(recognizeCalls, 1, '缓存命中不再上传 ASR');
      assert.equal(freezes, 1, '缓存命中不再冻结积分');

      const again = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js'), '--test-pick-port'], {
        env: { ...process.env, LYRICLAB_DATA: DATA, YINSHU_CLOUD_URL: backend, YINSHU_CLOUD_MODE: 'cloud', YINSHU_CLOUD_AID: '1' },
        stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
      });
      againRef = again; again.stderr.setEncoding('utf8'); again.stderr.on('data', x => logs += x); again.stdout.setEncoding('utf8');
      let againLogs = '', mm2 = null;
      while (!mm2) { const [buf] = await once(again.stdout, 'data'); againLogs += buf; mm2 = /http:\/\/127\.0\.0\.1:(\d+)/.exec(againLogs); }
      assert.ok(mm2);
      const againUrl = 'http://127.0.0.1:' + mm2[1];
      const projectsAgain = (await (await fetch(againUrl + '/api/projects')).json()).projects;
      assert.ok(projectsAgain.some(x => x.id === p0.id), 'project survives process restart');
      const pAgain = await (await fetch(againUrl + '/api/projects/' + p0.id)).json();
      assert.match(JSON.stringify(pAgain), /人工校对/);
      const subAgain = await (await fetch(againUrl + '/api/subtitles/' + audioId)).json();
      assert.match(JSON.stringify(subAgain), /人工校对/);
      const audioCheck = await fetch(againUrl + '/api/audio/' + audioId, { headers: { Range: 'bytes=0-43' } }); assert.equal(audioCheck.status, 206);
      const cab = new Uint8Array(await audioCheck.arrayBuffer()); assert.equal(cab.length, 44); assert.equal(new TextDecoder().decode(cab.slice(0, 4)), 'RIFF');
      const wholeAudio = await fetch(againUrl + '/api/audio/' + audioId); assert.equal(wholeAudio.status, 200); assert.equal((await wholeAudio.arrayBuffer()).byteLength, wav.length);
      console.log('recognition-full-loop OK (Fake ASR; real local HTTP + save + re-read)');
    } catch (e) { exitCode = 1; finish(e); return; }
    exitCode = 0; finish();
  });
  app.on('exit', () => { if (!finished) finish(Error('local server exited early ' + logs.slice(-500))); });
}
main().catch(e => { console.error(e); process.exit(1); });