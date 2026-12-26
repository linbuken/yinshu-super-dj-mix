'use strict';
/**
 * 回归：自动识别完成后必须强制写屏。
 * 覆盖 /api/live/recognize 与 /api/track/recognize 的 source=auto 分支：
 * 即使客户端没有显式传 screen=true，识别成功后也要写入大屏并返回 screen/screenTrack。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { keyForPath } = require('../src/track-bindings');
const { makeScreen } = require('../src/screen');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yinshu-auto-screen-'));
const dataDir = path.join(root, 'data');
const homeDir = path.join(root, 'home');
const musicDir = path.join(homeDir, 'Desktop', 'music');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(musicDir, { recursive: true });

const songFile = path.join(musicDir, 'auto-screen-test.mp3');
fs.writeFileSync(songFile, Buffer.from('fake-audio-for-auto-screen'));
const title = '自动识别强制写屏测试';
const artist = '测试歌手';
const projectId = '22222222-2222-4222-8222-222222222222';
const audioId = 'audio-auto-screen';
const trackKey = keyForPath(songFile);

const timeline = {
  version: 2, unit: 'ms', durationMs: 120000,
  segments: [
    { id: 0, startMs: 0, endMs: 1500, text: '第一句歌词' },
    { id: 1, startMs: 1600, endMs: 3000, text: '第二句歌词' }
  ],
  tokens: []
};

fs.mkdirSync(path.join(dataDir, 'projects'), { recursive: true });
fs.writeFileSync(path.join(dataDir, 'projects', projectId + '.json'), JSON.stringify({
  schema: 1, id: projectId, name: title, audioId,
  audio: { name: path.basename(songFile), durationMs: 120000 },
  timeline, createdAt: 1, updatedAt: 1
}, null, 2), 'utf8');

fs.writeFileSync(path.join(dataDir, 'track-bindings.json'), JSON.stringify({
  version: 1,
  current: null,
  items: {
    [trackKey]: {
      trackKey, path: songFile, audioId, projectId,
      title, artist, durationMs: 120000, lineCount: 2,
      recognizedAt: 1, screenBound: true, screenAt: 1
    }
  },
  updatedAt: 1
}, null, 2), 'utf8');

const screen = makeScreen(dataDir);
screen.update({ track: null });

let child;
let timeout;
let logs = '';
let started = false;
function finish(code) {
  clearTimeout(timeout);
  try { child && child.kill(); } catch {}
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch {}
  process.exitCode = code;
}

child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js'), '--test-pick-port'], {
  env: { ...process.env, LYRICLAB_DATA: dataDir, YINSHU_CLOUD_MODE: 'local', USERPROFILE: homeDir, HOME: homeDir },
  stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
});
child.stderr.on('data', x => { logs += x; });
child.stdout.on('data', async x => {
  logs += x;
  if (started) return;
  const m = /http:\/\/127\.0\.0\.1:(\d+)/.exec(logs);
  if (!m) return;
  started = true;
  child.stdout.resume(); child.stderr.resume();
  clearTimeout(timeout);
  const url = 'http://127.0.0.1:' + m[1];
  timeout = setTimeout(() => { console.error('auto-recognize-screen timeout', logs.slice(-1500)); finish(1); }, 15000);
  try {
    const call = async (where, method, body) => {
      const r = await fetch(url + where, {
        method,
        ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
      });
      return { code: r.status, body: await r.json() };
    };

    // 1. /api/live/recognize：source=auto 未显式传 screen 也要强制写屏
    let r = await call('/api/live/recognize', 'POST', { file: songFile, title, artist, source: 'auto' });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.equal(r.body.ok, true);
    assert.ok(r.body.screen && r.body.screen.screenTrack, 'live recognize auto must return screen info');
    assert.equal(r.body.screen.screenTrack.projectId, projectId);
    let state = await call('/api/screen', 'GET');
    assert.equal(state.code, 200);
    assert.equal(state.body.screen.track && state.body.screen.track.projectId, projectId, 'live auto recognition must write screen');
    assert.equal(state.body.screen.track.title, title);

    // 2. /api/track/recognize：source=auto 未显式传 screen 也要强制写屏
    await call('/api/screen/track', 'POST', { clear: true });
    r = await call('/api/track/recognize', 'POST', { file: songFile, title, artist, source: 'auto' });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.equal(r.body.ok, true);
    assert.ok(r.body.screen && r.body.screenTrack, 'track recognize auto must return screen info');
    assert.equal(r.body.screenTrack.projectId, projectId);
    state = await call('/api/screen', 'GET');
    assert.equal(state.body.screen.track && state.body.screen.track.projectId, projectId, 'track auto recognition must write screen');

    // 3. 显式手动识别（无 screen/source=auto）保持原行为，不强制改写大屏
    await call('/api/screen/track', 'POST', { clear: true });
    r = await call('/api/live/recognize', 'POST', { file: songFile, title, artist, source: 'manual' });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    state = await call('/api/screen', 'GET');
    assert.equal(state.body.screen.track, null, 'manual recognition without screen flag must not force write screen');

    console.log('auto-recognize-screen.test.js passed');
    finish(0);
  } catch (e) {
    console.error(e && e.stack || e);
    finish(1);
  }
});
timeout = setTimeout(() => { console.error('auto-recognize-screen startup timeout', logs.slice(-1500)); finish(1); }, 15000);