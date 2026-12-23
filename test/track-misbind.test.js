'use strict';
/**
 * 回归：具体曲名不能因为现场时长相近，被错绑到另一首歌的已识别工程。
 * 覆盖《画心》(374900ms) 与《大约在冬季》(376923ms) 相差 2023ms 的真实错配场景。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { keyForPath } = require('../src/track-bindings');
const { makeScreen } = require('../src/screen');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yinshu-track-misbind-'));
const dataDir = path.join(root, 'data');
const homeDir = path.join(root, 'home');
const musicDir = path.join(homeDir, 'Desktop', 'music');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(musicDir, { recursive: true });

const huaxinFile = path.join(musicDir, 'lbk1x5kkaev0cz1o.m4a');
const dgyFile = path.join(musicDir, '【DJ小学生Edit】大头针 - 大约在冬季(福州Dj小张 ProgHouse Rmx 2025).mp3');
fs.writeFileSync(huaxinFile, Buffer.from('fake-huaxin-audio'));
fs.writeFileSync(dgyFile, Buffer.from('fake-dgy-audio'));

const dgyTitle = '【DJ小学生Edit】大头针 - 大约在冬季(福州Dj小张 ProgHouse Rmx 2025)';
const huaxinTitle = '于春洋 - 画心(Dj小麒 ProgHouse Remix)';
const dgyKey = keyForPath(dgyFile);
const dgyBinding = {
  trackKey: dgyKey, path: dgyFile, audioId: 'audio-dgy', projectId: '11111111-1111-4111-8111-111111111111',
  songId: 'dgy1', title: dgyTitle, artist: '', durationMs: 376923, lineCount: 2, recognizedAt: 1, screenBound: true, screenAt: 1
};

fs.writeFileSync(path.join(dataDir, 'library.json'), JSON.stringify({
  roots: [musicDir],
  items: [
    {
      id: 'huaxin1', path: huaxinFile, name: path.basename(huaxinFile), ext: '.m4a', size: 16,
      durationMs: 0, title: huaxinTitle, artist: 'www.51mix.com', album: 'www.51mix.com',
      status: 'new', projectId: '', sha256: '', addedAt: 1
    },
    {
      id: 'dgy1', path: dgyFile, name: path.basename(dgyFile), ext: '.mp3', size: 14,
      durationMs: 376923, title: dgyTitle, artist: '', album: '',
      status: 'recognized', projectId: dgyBinding.projectId, audioId: dgyBinding.audioId, sha256: '', addedAt: 1
    }
  ],
  prefs: {}
}, null, 2), 'utf8');

fs.mkdirSync(path.join(dataDir, 'projects'), { recursive: true });
fs.writeFileSync(path.join(dataDir, 'projects', dgyBinding.projectId + '.json'), JSON.stringify({
  schema: 1, id: dgyBinding.projectId, name: dgyTitle, audioId: dgyBinding.audioId,
  audio: { name: path.basename(dgyFile), durationMs: 376923 },
  timeline: {
    version: 2, unit: 'ms', durationMs: 376923,
    segments: [
      { id: 0, startMs: 0, endMs: 1500, text: '大约在冬季第一句' },
      { id: 1, startMs: 1600, endMs: 3000, text: '大约在冬季第二句' }
    ],
    tokens: []
  },
  createdAt: 1, updatedAt: 1
}, null, 2), 'utf8');

fs.writeFileSync(path.join(dataDir, 'track-bindings.json'), JSON.stringify({
  version: 1,
  current: null,
  items: { [dgyKey]: dgyBinding },
  updatedAt: 1
}, null, 2), 'utf8');

const screen = makeScreen(dataDir);
screen.update({
  track: {
    active: true, trackKey: dgyKey, title: dgyTitle, artist: '',
    audioId: dgyBinding.audioId, projectId: dgyBinding.projectId,
    lineCount: 2, mode: 'deck', startedAt: 1
  }
});

const StageTrackMatch = require('../public/stage-track-match');

let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
}

console.log('\n现场曲目错配 · 单元与接口回归\n');

check('大屏守卫：画心与大约在冬季不能互相应用播放状态', () => {
  const live = { title: '画心(Dj小麒 ProgHouse Remix)', artist: '于春洋' };
  assert.equal(StageTrackMatch.matchesShown(live, { title: dgyTitle, artist: '' }), false);
  assert.equal(StageTrackMatch.matchesShown(live, { title: huaxinTitle, artist: '于春洋' }), true);
});
check('大屏守卫：优先使用当前活跃读盘软件（rekordbox）的曲目', () => {
  const live = StageTrackMatch.liveTrackFromPayload({
    activeSource: 'rekordbox',
    serato: { connected: true, title: '旧歌 - 旧歌手' },
    rekordbox: { connected: true, title: '画心(Dj小麒 ProgHouse Remix)', artist: '于春洋' }
  });
  assert.equal(live.source, 'rekordbox');
  assert.equal(live.title, '画心(Dj小麒 ProgHouse Remix)');
});

let child;
let timeout;
function finish(code) {
  clearTimeout(timeout);
  try { child && child.kill(); } catch {}
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch {}
  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  process.exitCode = failed ? 1 : code;
}

child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js'), '--test-pick-port'], {
  env: { ...process.env, LYRICLAB_DATA: dataDir, YINSHU_CLOUD_MODE: 'local', USERPROFILE: homeDir, HOME: homeDir },
  stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
});
let logs = '';
let checked = false;
timeout = setTimeout(() => { console.error('track-misbind timeout', logs.slice(-1500)); finish(1); }, 15000);
child.stderr.on('data', x => { logs += x; });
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
      const r = await fetch(url + where, {
        method,
        ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
      });
      return { code: r.status, body: await r.json() };
    };

    // 1. 《画心》时长 374900 与《大约在冬季》376923 只差 2023ms，不能复用后者的绑定/工程。
    let r = await call('/api/track/select', 'POST', {
      manual: true, title: huaxinTitle, artist: '于春洋', durationMs: 374900
    });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.equal(r.body.binding, null, '画心不能被错绑到大约在冬季的绑定上');
    assert.equal(path.basename(r.body.track.file), path.basename(huaxinFile), '应按曲名回填画心自己的音频文件');
    assert.ok(String(r.body.track.trackKey || '').startsWith('p:'), '回填文件后 trackKey 应使用路径哈希');
    assert.equal(r.body.track.songId, 'huaxin1');

    // 2. 具体曲名的工程匹配也不允许用时长相近兜底。
    let q = new URLSearchParams({ title: huaxinTitle, artist: '于春洋', durationMs: '374900' });
    r = await call('/api/projects/match?' + q.toString(), 'GET');
    assert.equal(r.code, 200);
    assert.equal(r.body.project, null, '具体曲名不能匹配到同名时长相近的另一个工程');

    // 3. 泛化标签仍保留时长唯一匹配能力。
    q = new URLSearchParams({ title: '音术DJ音乐学院', artist: 'www.51mix.com', durationMs: '376923' });
    r = await call('/api/projects/match?' + q.toString(), 'GET');
    assert.equal(r.code, 200);
    assert.equal(r.body.project && r.body.project.id, dgyBinding.projectId, '泛化标签按时长唯一匹配应继续工作');
    assert.equal(r.body.matchedBy, 'duration');

    // 4. 上屏接口拒绝“画心文件 + 大约在冬季工程”的矛盾组合，不能继续污染大屏。
    r = await call('/api/screen/track', 'POST', {
      file: huaxinFile, title: huaxinTitle, artist: '于春洋',
      projectId: dgyBinding.projectId, audioId: dgyBinding.audioId
    });
    assert.equal(r.code, 409, JSON.stringify(r.body));
    assert.equal(r.body.code, 'inconsistent-track');

    r = await call('/api/screen', 'GET');
    assert.equal(r.code, 200);
    assert.equal(r.body.screen.track.projectId, dgyBinding.projectId, '被拒绝的请求不能改写当前大屏');
    assert.equal(r.body.screen.track.title, dgyTitle);

    // 5. 同一首歌的正确组合仍可正常上屏。
    r = await call('/api/screen/track', 'POST', {
      file: dgyFile, title: dgyTitle, projectId: dgyBinding.projectId, audioId: dgyBinding.audioId
    });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.equal(r.body.ok, true);
    assert.equal(r.body.screenTrack.projectId, dgyBinding.projectId);
    assert.equal(r.body.screenTrack.audioId, dgyBinding.audioId);

    console.log('track-misbind API OK');
    finish(failed ? 1 : 0);
  } catch (e) {
    console.error(e);
    finish(1);
  }
});
child.on('exit', code => {
  if (!checked) { console.error('server exited early:', code, logs.slice(-1500)); finish(1); }
});