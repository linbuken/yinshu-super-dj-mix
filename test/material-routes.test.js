'use strict';
/**
 * 素材路由回归：上传落盘兼容处理 / 本地 Range 播放 / 缓存头 / 本地 1080p 接口
 *   node test/material-routes.test.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yinshu-material-routes-'));
const dataDir = path.join(root, 'data');
const homeDir = path.join(root, 'home');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(homeDir, { recursive: true });

let child = null;
let timeout = null;
let checked = false;
let uploadedId = '';
let base = '';

function finish(code) {
  clearTimeout(timeout);
  try { child && child.kill(); } catch {}
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch {}
  process.exitCode = code;
}

child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js'), '--test-pick-port'], {
  env: { ...process.env, LYRICLAB_DATA: dataDir, YINSHU_CLOUD_MODE: 'local', USERPROFILE: homeDir, HOME: homeDir },
  stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
});
let logs = '';
timeout = setTimeout(() => { console.error('material-routes timeout', logs); finish(1); }, 30000);

child.stderr.on('data', x => { logs += x; });
child.stdout.on('data', async x => {
  if (checked) return;
  logs += x;
  const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(logs);
  if (!m) return;
  checked = true;
  base = 'http://127.0.0.1:' + m[1];
  child.stdout.resume(); child.stderr.resume();
  try {
    const sample = path.join(__dirname, '..', 'public', 'assets', 'materials', 'bday-01.mp4');
    const buf = fs.readFileSync(sample);
    const fd = new FormData();
    fd.append('file', new Blob([buf], { type: 'video/mp4' }), 'upload-test.mp4');
    const upRes = await fetch(base + '/api/materials/upload', { method: 'POST', body: fd });
    const up = await upRes.json();
    assert.equal(upRes.status, 200, JSON.stringify(up));
    assert.ok(up.ok, up.error);
    uploadedId = up.material.id;
    assert.match(uploadedId, /^up-/);
    assert.equal(up.material.localReady, true);
    assert.match(up.material.file, /\.mp4$/);
    assert.ok(up.material.width > 0 && up.material.height > 0);
    assert.ok(up.material.seconds > 0);

    const listRes = await fetch(base + '/api/materials');
    const list = await listRes.json();
    assert.ok(list.ok);
    const mine = list.materials.find(x => x.id === uploadedId);
    assert.ok(mine && mine.localReady && mine.playUrl);

    const fileRes = await fetch(base + '/api/materials/' + uploadedId + '/file?inline=1');
    assert.equal(fileRes.status, 200);
    assert.match(String(fileRes.headers.get('content-type')), /video\/mp4/i);
    assert.match(String(fileRes.headers.get('cache-control')), /private/i);
    assert.equal(fileRes.headers.get('accept-ranges'), 'bytes');
    const etag = fileRes.headers.get('etag');
    assert.ok(etag);
    const bytes = Buffer.from(await fileRes.arrayBuffer());
    assert.equal(bytes.length, up.material.localReady ? fs.statSync(path.join(__dirname, '..', 'public', 'assets', 'materials', up.material.file)).size : bytes.length);

    const rangeRes = await fetch(base + '/api/materials/' + uploadedId + '/file?inline=1', { headers: { Range: 'bytes=0-99' } });
    assert.equal(rangeRes.status, 206);
    assert.match(String(rangeRes.headers.get('content-range')), /^bytes 0-99\//);
    assert.equal((await rangeRes.arrayBuffer()).byteLength, 100);

    const cacheRes = await fetch(base + '/api/materials/' + uploadedId + '/file?inline=1', { headers: { 'If-None-Match': etag } });
    assert.equal(cacheRes.status, 304);

    const readyRes = await fetch(base + '/api/materials/' + uploadedId + '/download', { method: 'POST' });
    const ready = await readyRes.json();
    assert.equal(ready.status, 'ready');

    const proxyRes = await fetch(base + '/api/materials/' + uploadedId + '/proxy', { method: 'POST' });
    const proxy = await proxyRes.json();
    assert.equal(proxyRes.status, 400);
    assert.equal(proxy.code, 'not-4k');

    const missingRes = await fetch(base + '/api/materials/cloud-missing/file?inline=1');
    const missing = await missingRes.json();
    assert.equal(missingRes.status, 404);
    assert.equal(missing.code, 'not-downloaded');

    const delRes = await fetch(base + '/api/materials/' + uploadedId, { method: 'DELETE' });
    const del = await delRes.json();
    assert.ok(del.ok);
    assert.ok(!fs.existsSync(path.join(__dirname, '..', 'public', 'assets', 'materials', up.material.file)));
    uploadedId = '';

    console.log('material-routes OK');
    finish(0);
  } catch (e) {
    console.error(e);
    try { if (uploadedId && base) await fetch(base + '/api/materials/' + uploadedId, { method: 'DELETE' }); } catch {}
    finish(1);
  }
});
child.on('exit', code => {
  if (!checked) { console.error('server exited early:', code, logs); finish(1); }
});