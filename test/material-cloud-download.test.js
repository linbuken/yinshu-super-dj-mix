'use strict';
/**
 * 云端素材落盘回归：
 * - 已购云端素材自动下载到本地并做兼容处理
 * - 播放接口只读本地，不再回源云端
 * - 删除时清理本地文件
 *   node test/material-cloud-download.test.js
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const samplePath = path.join(__dirname, '..', 'public', 'assets', 'materials', 'bday-01.mp4');
const sample = fs.readFileSync(samplePath);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yinshu-material-cloud-'));
const dataDir = path.join(root, 'data');
const homeDir = path.join(root, 'home');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(homeDir, { recursive: true });

let child = null;
let mock = null;
let timeout = null;
let checked = false;
let fileHits = 0;
let base = '';
const materialFile = path.join(__dirname, '..', 'public', 'assets', 'materials', 'cloud-4k-test.mp4');
const materialThumb = path.join(__dirname, '..', 'public', 'assets', 'materials', 'cloud-4k-test.jpg');

function cleanupFiles() {
  for (const f of [materialFile, materialThumb]) { try { fs.unlinkSync(f); } catch {} }
}
function finish(code) {
  clearTimeout(timeout);
  try { child && child.kill(); } catch {}
  try { mock && mock.close(); } catch {}
  cleanupFiles();
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch {}
  process.exitCode = code;
}

function sendJson(res, obj) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length });
  res.end(body);
}

mock = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (url.pathname === '/api/yinshu/material/index') {
    return sendJson(res, {
      code: 200,
      data: {
        list: [{
          code: 'cloud-4k-test', title: '云端 4K 测试素材', price: 0, seconds: 1,
          file_url: 'http://127.0.0.1:' + mock.address().port + '/files/cloud-4k-test.mp4',
          thumb_url: '', category: 'free', style: '测试', owned: true
        }]
      }
    });
  }
  if (url.pathname === '/api/yinshu/material/owned') {
    return sendJson(res, { code: 200, data: { list: [{ code: 'cloud-4k-test' }] } });
  }
  if (url.pathname === '/api/yinshu/material/revoke' || url.pathname === '/api/yinshu/material/purchase') {
    return sendJson(res, { code: 200, data: {} });
  }
  if (url.pathname === '/files/cloud-4k-test.mp4') {
    fileHits++;
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': sample.length, 'Accept-Ranges': 'bytes' });
    return res.end(sample);
  }
  return sendJson(res, { code: 200, data: { account: {}, userinfo: {}, config: {}, list: [] } });
});

mock.listen(0, '127.0.0.1', () => {
  const mockPort = mock.address().port;
  const mockBase = 'http://127.0.0.1:' + mockPort;
  fs.writeFileSync(path.join(dataDir, 'cloud-config.json'), JSON.stringify({
    mode: 'cloud', baseUrl: mockBase, aid: 1, deviceUuid: 'test-device', deviceName: 'test'
  }));
  fs.writeFileSync(path.join(dataDir, 'cloud-session.json'), JSON.stringify({ token: 'test-token', mid: 1 }));
  child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js'), '--test-pick-port'], {
    env: { ...process.env, LYRICLAB_DATA: dataDir, YINSHU_CLOUD_MODE: 'cloud', YINSHU_CLOUD_URL: mockBase, USERPROFILE: homeDir, HOME: homeDir },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let logs = '';
  timeout = setTimeout(() => { console.error('material-cloud-download timeout', logs); finish(1); }, 30000);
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
      let item = null;
      for (let i = 0; i < 20; i++) {
        const r = await fetch(base + '/api/materials');
        const d = await r.json();
        assert.ok(d.ok, d.error || 'materials api failed');
        item = (d.materials || []).find(x => x.id === 'cloud-4k-test');
        if (item && item.localReady) break;
        await new Promise(ok => setTimeout(ok, 250));
      }
      assert.ok(item, 'cloud material should be listed');
      assert.equal(item.localReady, true, 'owned cloud material should auto-download to local');
      assert.equal(item.downloadStatus, 'ready');
      assert.ok(fs.existsSync(materialFile), 'local mp4 should exist');
      assert.ok(fs.existsSync(materialThumb), 'local thumbnail should exist');

      const hitsAfterDownload = fileHits;
      const local1 = await fetch(base + '/api/materials/cloud-4k-test/file?inline=1');
      assert.equal(local1.status, 200);
      assert.match(String(local1.headers.get('content-type')), /video\/mp4/i);
      await local1.arrayBuffer();
      const local2 = await fetch(base + '/api/materials/cloud-4k-test/file?inline=1');
      assert.equal(local2.status, 200);
      await local2.arrayBuffer();
      assert.equal(fileHits, hitsAfterDownload, 'playback must not hit cloud file again');

      const del = await (await fetch(base + '/api/materials/cloud-4k-test', { method: 'DELETE' })).json();
      assert.ok(del.ok, del.error || 'delete failed');
      assert.equal(fs.existsSync(materialFile), false, 'local file should be deleted');
      console.log('material-cloud-download OK');
      finish(0);
    } catch (e) {
      console.error(e);
      finish(1);
    }
  });
  child.on('exit', code => { if (!checked) { console.error('server exited early:', code, logs); finish(1); } });
});