'use strict';
/** 不访问真实账号或云端：隔离数据目录启动本机服务，只检查拒绝与参数边界。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yinshu-recognition-api-'));
const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js'), '--test-pick-port'], {
  env: { ...process.env, LYRICLAB_DATA: dir, YINSHU_CLOUD_MODE: 'cloud',
    YINSHU_CLOUD_URL: 'http://127.0.0.1:9', YINSHU_CLOUD_AID: '1' },
  stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
});
let logs = '';
let url = '';
function fail(e) { console.error(e); child.kill(); process.exitCode = 1; }
const timeout = setTimeout(() => fail(Error('隔离识别接口测试超时')), 12000);
let checked = false;
child.stdout.on('data', async x => {
  if (checked) return;
  logs += x; const match = /http:\/\/127\.0\.0\.1:(\d+)/.exec(logs); if (!match) return; checked = true;
  url = 'http://127.0.0.1:' + match[1];
  child.stdout.resume();
  child.stderr.resume();
  try {
    const call = async (where, method, body) => {
      const r = await fetch(url + where, { method, ...(body ? {
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
      return { code: r.status, body: await r.json() };
    };
    let r = await call('/api/asr', 'GET');
    assert.equal(r.code, 200); assert.equal(r.body.managed, true); assert.equal(r.body.selectable, false);
    assert.ok(!Object.hasOwn(r.body, 'provider')); assert.ok(!Object.hasOwn(r.body, 'model'));
    r = await call('/api/asr', 'POST', { provider: 'cloud', apiKey: 'NOT-A-REAL-KEY' });
    assert.equal(r.code, 403); assert.equal(r.body.code, 'managed-asr');
    r = await call('/api/asr/test', 'POST', {}); assert.equal(r.code, 403);
    r = await call('/api/recognition/tasks', 'POST', { provider: 'tencent', url: 'https://example.invalid/a.mp3' });
    assert.equal(r.code, 400); assert.equal(r.body.code, 'invalid-recognition-request');
    r = await call('/api/recognition/tasks', 'POST', { url: 'file:///etc/passwd' }); assert.equal(r.code, 400);
    r = await call('/api/recognize-url', 'POST', { url: 'https://example.invalid/a.mp3' });
    assert.equal(r.code, 401); assert.equal(r.body.code, 'login-required');
    r = await call('/api/recognize/partial', 'POST', {}); assert.equal(r.code, 401); assert.equal(r.body.code, 'login-required');
    const fd = new FormData(); fd.append('file', new Blob([Buffer.from('ID3')], { type: 'audio/mpeg' }), 'demo.mp3');
    let up = await fetch(url + '/api/recognition/uploads', { method: 'POST', body: fd });
    assert.equal(up.status, 200); const audio = await up.json();
    assert.match(audio.audioId, /^[a-f0-9-]{36}$/);
    r = await call('/api/recognition/tasks', 'POST', { audioPath: audio.audioId, language: 'zh', name: 'demo.mp3' });
    assert.equal(r.code, 401); assert.equal(r.body.code, 'cloud-login-required');
    assert.equal(r.body.task && r.body.task.status, 'failed');
    r = await call('/api/recognition/tasks', 'POST', { audioPath: 'C:\\Windows\\win.ini' }); assert.equal(r.code, 400);
    assert.equal(r.body.code, 'unknown-audio');
    r = await call('/api/recognition/tasks', 'POST', { url: 'https://example.invalid/a.mp3', provider: 'tencent' }); assert.equal(r.code, 400);
    r = await call('/api/live/recognize', 'POST', {}); assert.equal(r.code, 401); assert.equal(r.body.code, 'cloud-login-required');
    r = await call('/api/library/batch-recognize', 'POST', { ids: [] }); assert.equal(r.code, 401); assert.equal(r.body.code, 'cloud-login-required');
    assert.deepEqual(r.body.results, []);
    r = await call('/api/recognition/partial', 'POST', {}); assert.equal(r.code, 401); assert.equal(r.body.code, 'login-required');
    r = await call('/api/recognize', 'POST', {}); assert.equal(r.code, 401); assert.equal(r.body.code, 'login-required');
  console.log('recognition-api OK');
  } catch (e) { fail(e); }
  clearTimeout(timeout);
  child.kill();
});
child.on('exit', () => { clearTimeout(timeout); try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch {} });
