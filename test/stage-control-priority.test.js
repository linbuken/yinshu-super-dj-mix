'use strict';
/**
 * 大屏控制优先级回归：
 * 现场 SSE（最新）> 服务端上屏曲目 > 编辑页/首页本地预览 BroadcastChannel。
 * 重点防止编辑页暂停时持续广播的 state 把现场大屏覆盖成“已暂停”，
 * 以及编辑页打开的旧工程 timeline 覆盖现场歌词。
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../public/stage-control-priority.js');

function run() {
  assert.equal(P.isLiveFresh(1000, 2000), true);
  assert.equal(P.isLiveFresh(1000, 4000), false);
  assert.equal(P.isLiveFresh(0, 1000), false);

  const serverTrack = {
    projectId: 'proj-hua-xin',
    audioId: 'audio-hua-xin',
    trackKey: 'p:d237103ab3fc39305be00b4d',
    title: '画心(Dj小麒 ProgHouse Remix)',
    artist: '于春洋'
  };
  const liveCtx = { liveFresh: true, serverActive: true, serverTrack };
  const serverCtx = { liveFresh: false, serverActive: true, serverTrack };
  const emptyCtx = { liveFresh: false, serverActive: false, serverTrack: null };

  // 1) 现场 SSE 新鲜期内：编辑页 paused 状态 / 旧工程时间轴一律不能覆盖
  assert.equal(P.canAcceptPreviewState({ preview: true, playing: false, currentTimeMs: 0 }, liveCtx), false);
  assert.equal(P.canAcceptPreviewTimeline({ preview: true, projectId: 'other' }, liveCtx), false);
  assert.equal(P.canAcceptPreviewState({ preview: true, playing: false, projectId: 'proj-hua-xin' }, liveCtx), false, '即使同一工程，现场播放期间也不接受编辑页暂停广播');

  // 2) 现场不新鲜但有服务端上屏曲目：只允许同一工程/同一首歌的预览兜底
  assert.equal(P.canAcceptPreviewState({ preview: true, projectId: 'other-project', title: '大约在冬季' }, serverCtx), false);
  assert.equal(P.canAcceptPreviewTimeline({ preview: true, projectId: 'other-project', title: '大约在冬季' }, serverCtx), false);
  assert.equal(P.canAcceptPreviewState({ preview: true, projectId: 'proj-hua-xin', playing: false }, serverCtx), true);
  assert.equal(P.canAcceptPreviewTimeline({ preview: true, audioId: 'audio-hua-xin' }, serverCtx), true);
  assert.equal(P.canAcceptPreviewTimeline({ preview: true, title: '于春洋 - 画心(Dj小麒 ProgHouse Remix)' }, serverCtx), true);

  // 3) 首页转发的现场实时状态可作为 SSE 断线兜底
  assert.equal(P.canAcceptPreviewState({ source: 'live', playing: true, currentTimeMs: 12000 }, serverCtx), true);

  // 4) 没有现场、也没有服务端上屏曲目：保留编辑页本地预览能力
  assert.equal(P.canAcceptPreviewState({ preview: true, playing: true }, emptyCtx), true);
  assert.equal(P.canAcceptPreviewTimeline({ preview: true, projectId: 'local-preview' }, emptyCtx), true);

  // 5) 静态回归：编辑页 tick 不得再无条件广播 state，且大屏加载了优先级模块
  const root = path.join(__dirname, '..');
  const appSrc = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  assert.equal(/stageState\(false\)\s*;/.test(appSrc.replace(/\/\/[^\n]*/g, '').replace(/if \(hasAudio && !el\.audio\.paused\)\s*stageState\(false\);/, '')), false, 'app.js tick 不能再无条件调用 stageState(false)');
  assert.match(appSrc, /if \(hasAudio && !el\.audio\.paused\) stageState\(false\);/);
  assert.match(appSrc, /type:\s*'state'[\s\S]{0,300}?preview:\s*true/);

  const stageSrc = fs.readFileSync(path.join(root, 'public', 'stage.js'), 'utf8');
  assert.match(stageSrc, /canAcceptBcTimeline\(m\)/);
  assert.match(stageSrc, /canAcceptBcState\(m\)/);
  assert.match(stageSrc, /liveControlAt = Date\.now\(\)/);
  assert.match(stageSrc, /ensureServerScreenApplied\(\)/);

  const stageHtml = fs.readFileSync(path.join(root, 'public', 'stage.html'), 'utf8');
  assert.match(stageHtml, /stage-control-priority\.js\?v=/);
  assert.ok(stageHtml.indexOf('stage-control-priority.js') < stageHtml.indexOf('/stage.js'));

  const homeSrc = fs.readFileSync(path.join(root, 'public', 'home.js'), 'utf8');
  assert.match(homeSrc, /source:\s*'live'/);
  assert.match(homeSrc, /type:\s*'timeline',\s*preview:\s*true/);

  console.log('stage-control-priority OK');
}

run();