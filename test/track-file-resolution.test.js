'use strict';
/**
 * 回归：现场曲名与歌手混叠时，不能因为“只对上歌手 + 时长接近”把水手文件解析成画心。
 * 隔离数据目录 + 假音频文件，不启动 rekordbox，不访问云端。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yinshu-track-resolution-'));
const dataDir = path.join(root, 'data');
const homeDir = path.join(root, 'home');
const musicDir = path.join(homeDir, 'Desktop', 'music');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(musicDir, { recursive: true });
const waterFile = path.join(musicDir, 'r88brvg6e4smcwv0.m4a');
const huaxinFile = path.join(musicDir, 'lbk1x5kkaev0cz1o.m4a');
fs.writeFileSync(waterFile, Buffer.from('fake-water'));
fs.writeFileSync(huaxinFile, Buffer.from('fake-huaxin'));
fs.writeFileSync(path.join(dataDir, 'library.json'), JSON.stringify({
  roots: [musicDir],
  items: [
    {
      id: 'water1', path: waterFile, name: 'r88brvg6e4smcwv0.m4a', ext: '.m4a', size: 10,
      durationMs: 373539, title: '郑智化 - 水手(Dj阿驴 ProgHouse Remix)', artist: 'www.51mix.com',
      album: 'www.51mix.com', status: 'pending', projectId: '', sha256: '', addedAt: 1
    },
    {
      id: 'huaxin1', path: huaxinFile, name: 'lbk1x5kkaev0cz1o.m4a', ext: '.m4a', size: 11,
      durationMs: 375049, title: '于春洋 - 画心(Dj小麒 ProgHouse Remix)', artist: 'www.51mix.com',
      album: 'www.51mix.com', status: 'recognized', projectId: 'proj-huaxin', sha256: '', addedAt: 1
    }
  ],
  prefs: {}
}, null, 2), 'utf8');
fs.mkdirSync(path.join(dataDir, 'projects'), { recursive: true });
fs.writeFileSync(path.join(dataDir, 'projects', 'proj-huaxin.json'), JSON.stringify({
  schema: 1, id: 'proj-huaxin', name: '于春洋 - 画心(Dj小麒 ProgHouse Remix)', audioId: 'audio-huaxin',
  audio: { name: 'lbk1x5kkaev0cz1o.m4a', durationMs: 375049 },
  timeline: { version: 2, unit: 'ms', durationMs: 375049, segments: [{ id: 0, startMs: 0, endMs: 1000, text: '画心' }], tokens: [] },
  createdAt: 1, updatedAt: 1
}, null, 2), 'utf8');

let child;
let timeout;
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
let checked = false;
timeout = setTimeout(() => { console.error('track-file-resolution timeout'); finish(1); }, 12000);
child.stdout.on('data', async x => {
  if (checked) return;
  logs += x;
  const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(logs);
  if (!m) return;
  checked = true;
  const url = 'http://127.0.0.1:' + m[1];
  child.stdout.resume(); child.stderr.resume();
  try {
    const call = async (where, method, body) => {
      const r = await fetch(url + where, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
      return { code: r.status, body: await r.json() };
    };
    // 模拟切歌瞬间：曲名是画心，歌手/时长已经靠近水手；只能命中曲名对应的画心文件，不能按“时长更近”选水手
    await call('/api/track/select', 'POST', { manual: true, title: '于春洋 - 画心(Dj小麒 ProgHouse Remix)', artist: '郑智化' });
    let r = await call('/api/track/recognize', 'POST', { dryRun: true, durationMs: 373539 });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.equal(r.body.ok, true);
    assert.equal(path.basename(r.body.file), 'lbk1x5kkaev0cz1o.m4a', '标题命中优先于仅歌手命中');

    // 曲名完全对不上时，即使歌手+时长都很像，也不能猜成水手文件
    await call('/api/track/select', 'POST', { manual: true, title: '于春洋 - 完全对不上的歌(Dj小麒 ProgHouse Remix)', artist: '郑智化' });
    r = await call('/api/track/recognize', 'POST', { dryRun: true, durationMs: 373539 });
    assert.equal(r.code, 400, '不能只凭歌手和时长猜歌曲文件: ' + JSON.stringify(r.body));
    assert.equal(r.body.code, 'no-file');

    // 正常匹配：画心 + 于春洋 + 375.049s 仍能找到正确的画心文件
    await call('/api/track/select', 'POST', { manual: true, title: '于春洋 - 画心(Dj小麒 ProgHouse Remix)', artist: '于春洋' });
    r = await call('/api/track/recognize', 'POST', { dryRun: true, durationMs: 375049 });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.equal(r.body.ok, true);
    assert.equal(path.basename(r.body.file), 'lbk1x5kkaev0cz1o.m4a');

    console.log('track-file-resolution OK');
    finish(0);
  } catch (e) {
    console.error(e);
    finish(1);
  }
});
child.on('exit', code => {
  if (!checked) { console.error('server exited early:', code, logs); finish(1); }
});