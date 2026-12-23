'use strict';
/**
 * macOS 富采集解析 + 桥接回归（不依赖真实 rekordbox / macOS 辅助功能）。
 * 覆盖：语义字段、4 盘命名组、几何读盘、曲名/歌手/小数时钟、布局/窗口状态、
 *       60 秒断读保持与本地时钟外推、速率平滑、seek 判定、截断不切歌。
 */
const assert = require('node:assert/strict');
const mac = require('../src/rekordbox-mac');
const rb = require('../src/rekordbox');

function frame(x, y, width, height) { return { x, y, width, height }; }
function txt(value, f, extra) {
  return { role: 'AXStaticText', value: String(value), value_present: true, frame: f, children: [], ...extra };
}
function field(desc, value, f) {
  return { role: 'AXStaticText', description: desc, value: String(value), value_present: true, frame: f, children: [] };
}
function capture(children, extra) {
  const win = {
    role: 'AXWindow', subrole: 'AXStandardWindow', title: 'rekordbox', frame: frame(0, 0, 1600, 1000),
    minimized: false, modal: false, children, value_present: false
  };
  const root = { role: 'AXApplication', children: [win], value_present: false };
  return {
    schema: 'rbprobe-tree/v1', platform: 'ax', status: 'ready', reason: '', reason_code: 'ready',
    instance_id: 'pid:4242', app_version: '7.2.5', captured_at_monotonic: 1234.5, observed_at_ms: 1700000000000,
    permission: true, truncated: false, errors: [], roots: [root],
    displays: [{ x: 0, y: 0, width: 1600, height: 1000 }],
    ...extra
  };
}
function slider(value, min, max, f) {
  return { role: 'AXSlider', value: String(value), value_present: true, min_value: min, max_value: max, frame: f, children: [] };
}

/* ---------- 1) 时间与语义辅助 ---------- */
assert.deepEqual(rb.MAC_PGREP_ARGS, ['-x', 'rekordbox'], 'macOS 只能按主进程名精确匹配，不能匹配 Helper 子进程');
assert.equal(mac.timeMS('−01:02.3'), 62300, 'Unicode 负号 + 1 位小数');
assert.equal(mac.timeMS('00:10.5'), 10500);
assert.equal(mac.timeMS('1:02:03.456'), 3723456, 'h:mm:ss + 3 位小数');
assert.equal(mac.timeMS('00:00:05.500'), 5500);
assert.equal(mac.timeMS('01:60'), null);
assert.equal(mac.timeMS('1:60:00'), null);
assert.equal(mac.timeMS('25:00:00'), null);
assert.equal(mac.timeMS('.4'), null);
assert.deepEqual(mac.parseDisplayedTrack('周杰伦 - 夜曲'), { title: '夜曲', artist: '周杰伦' });
assert.deepEqual(mac.parseDisplayedTrack('七里香'), { title: '七里香', artist: null });
assert.equal(mac.deckID({ role: 'AXGroup', identifier: 'Deck 2' }), 2);
assert.equal(mac.deckID({ role: 'AXGroup', identifier: '播放器 3' }), 3);
assert.equal(mac.deckID({ role: 'AXStaticText', value: '4', frame: frame(0, 0, 10, 10) }), 4);
assert.equal(mac.deckID({ role: 'AXStaticText', value: '4', frame: frame(0, 0, 100, 30) }), null, '大号文本不是 Deck 标记');

/* ---------- 2) 4 盘命名组 + upfader + 空盘/截断状态 + 清理前缀 ---------- */
function deckGroup(id, children) {
  return {
    role: 'AXSplitGroup', identifier: 'Deck ' + id,
    frame: frame(20 + (id - 1) * 380, 100, 360, 320), value_present: false, children
  };
}
{
  const children = [
    { role: 'AXPopUpButton', title: 'PERFORMANCE', value: '', value_present: false, frame: frame(10, 10, 120, 20), children: [] },
    { role: 'AXPopUpButton', title: '4Deck', value: '', value_present: false, frame: frame(140, 10, 80, 20), children: [] },
    deckGroup(1, [
      { role: 'AXStaticText', description: 'Title', title: 'Title', value: '', value_present: false, children: [] },
      field('Title', '06.【Pr】 夜曲', frame(30, 120, 300, 24)),
      field('Artist', '周杰伦', frame(30, 150, 200, 20)),
      field('BPM', '128.5', frame(30, 180, 60, 20)),
      field('Playing', '1', frame(30, 210, 20, 20)),
      field('Master', '0', frame(30, 230, 20, 20)),
      field('Remaining Time', '−01:02.3', frame(200, 260, 80, 20)),
      field('Elapsed Time', '00:10.5', frame(300, 260, 80, 20))
    ]),
    deckGroup(2, [field('Title', 'Not Loaded.', frame(400, 120, 300, 24))]),
    deckGroup(3, [field('Title', '夜曲…', frame(780, 120, 300, 24))]),
    deckGroup(4, [
      field('Title', '晴天', frame(1160, 120, 300, 24)),
      field('Artist', '周杰伦', frame(1160, 150, 200, 20)),
      field('Remaining', '00:00:10.000', frame(1300, 160, 100, 20)),
      field('Position', '00:00:05.500', frame(1410, 160, 100, 20))
    ]),
    slider(75, 0, 100, frame(400, 700, 20, 60)),
    slider(50, 0, 100, frame(480, 700, 20, 60)),
    slider(80, 0, 100, frame(560, 700, 20, 60)),
    slider(60, 0, 100, frame(640, 700, 20, 60))
  ];
  const cap = capture(children);
  const snap = mac.extractCapture(cap);
  assert.equal(snap.source, 'ax');
  assert.equal(snap.layoutMode, '4Deck');
  assert.equal(snap.layoutCount, 4);
  assert.deepEqual(snap.meta.deck_1_state, 'observed');
  assert.equal(snap.meta.deck_2_state, 'empty');
  assert.equal(snap.meta.deck_3_state, 'stale');
  assert.equal(snap.meta.deck_4_state, 'observed');
  assert.equal(snap.meta.status, 'fields_unreadable', '有一盘 stale 时整体标 fields_unreadable');
  assert.equal(snap.confidence, 'stale');
  const d1 = snap.decks[0];
  assert.equal(d1.title, '06.【Pr】 夜曲');
  assert.equal(d1.artist, '周杰伦', '标签文本不能当成曲名/歌手值');
  assert.equal(d1.bpm, 128.5);
  assert.equal(d1.playing, true);
  assert.equal(d1.master, false);
  assert.equal(d1.remaining_ms, 62300);
  assert.equal(d1.position_ms, 10500);
  assert.equal(d1.duration_ms, 72800, 'duration 缺失时 = position + remaining');
  assert.equal(d1.upfader, 0.75);
  assert.equal(snap.decks[1].title, null);
  assert.equal(snap.decks[2].title, null);
  const d4 = snap.decks[3];
  assert.equal(d4.title, '晴天');
  assert.equal(d4.position_ms, 5500);
  assert.equal(d4.remaining_ms, 10000);
  assert.equal(d4.duration_ms, 15500);
  assert.equal(d4.upfader, 0.6);

  // 翻译层：清理序号/【Pr】前缀，保留 raw_title；版本 7.x 放行
  const probe = rb.macProbeFromOutput(JSON.stringify(cap), 4242);
  assert.equal(probe.status, 'ok');
  assert.equal(probe.captureStatus, 'fields_unreadable');
  assert.equal(probe.captureSchema, 'rbprobe-tree/v1');
  assert.equal(probe.decks[0].title, '夜曲', '翻译层沿用 06.【Pr】 前缀清理');
  assert.equal(probe.decks[0].raw_title, '06.【Pr】 夜曲');
  assert.equal(probe.decks[0].artist, '周杰伦');
  assert.deepEqual(probe.deckStates, ['observed', 'empty', 'stale', 'observed']);
  assert.equal(probe.layoutMode, '4Deck');

  // 窗口/布局异常
  const minimized = JSON.parse(JSON.stringify(cap));
  minimized.roots[0].children[0].minimized = true;
  assert.equal(mac.extractCapture(minimized).status, 'minimized');

  const modal = JSON.parse(JSON.stringify(cap));
  modal.roots[0].children[0].children.push({ role: 'AXSheet', children: [] });
  assert.equal(mac.extractCapture(modal).status, 'modal');

  const offscreen = JSON.parse(JSON.stringify(cap));
  offscreen.roots[0].children[0].frame = frame(3000, 0, 1600, 1000);
  assert.equal(mac.extractCapture(offscreen).status, 'offscreen');

  const exportMode = capture([
    { role: 'AXPopUpButton', title: 'Export', value: '', value_present: false, frame: frame(10, 10, 120, 20), children: [] }
  ]);
  assert.equal(mac.extractCapture(exportMode).status, 'unsupported_layout');

  // 版本门槛与权限错误
  const oldVer = JSON.parse(JSON.stringify(cap));
  oldVer.app_version = '6.8.2';
  const pOld = rb.macProbeFromOutput(JSON.stringify(oldVer), 4242);
  assert.equal(pOld.captureStatus, 'unsupported_version');
  assert.equal(pOld.status, 'read_error');
  assert.equal(pOld.decks.length, 0);

  const denied = rb.macProbeFromOutput(JSON.stringify({
    schema: 'rbprobe-tree/v1', platform: 'ax', status: 'permission_denied', reason: '拒绝', reason_code: 'accessibility_denied',
    instance_id: 'pid:1', captured_at_monotonic: 1, observed_at_ms: 1700000000000, errors: [], roots: []
  }), 1);
  assert.equal(denied.captureStatus, 'permission_denied');
  assert.equal(denied.permission, false);
  assert.equal(denied.error, 'accessibility_not_trusted');
}

/* ---------- 3) 几何兜底：双盘标题/歌手行/BPM/小数时钟拼接/播放按钮 ---------- */
{
  const children = [
    { role: 'AXPopUpButton', title: 'PERFORMANCE', value: '', value_present: false, frame: frame(10, 10, 120, 20), children: [] },
    // 左盘
    txt('七里香', frame(80, 180, 400, 24)),
    txt('周杰伦', frame(80, 208, 200, 20)),
    txt('142.20', frame(80, 190, 60, 18)),
    txt('−03:03', frame(520, 196, 60, 18)),
    txt('.4', frame(581, 196, 14, 18)),
    txt('01:55', frame(596, 196, 60, 18)),
    txt('.7', frame(657, 196, 14, 18)),
    { role: 'AXButton', title: 'Play/Pause', value: '1', value_present: true, frame: frame(300, 260, 40, 20), children: [] },
    // 右盘
    txt('晴天', frame(900, 180, 400, 24)),
    txt('周杰伦', frame(900, 208, 200, 20)),
    txt('128.00', frame(900, 190, 60, 18)),
    txt('-00:10', frame(1340, 196, 60, 18)),
    txt('.0', frame(1401, 196, 14, 18)),
    txt('05:30', frame(1416, 196, 60, 18)),
    txt('.0', frame(1477, 196, 14, 18)),
    { role: 'AXButton', title: 'Play/Pause', value: '0', value_present: true, frame: frame(1120, 260, 40, 20), children: [] }
  ];
  const win = { role: 'AXWindow', title: 'rekordbox', subrole: 'AXStandardWindow', frame: frame(0, 0, 1600, 900), minimized: false, modal: false, children, value_present: false };
  const cap = capture(children);
  cap.roots = [{ role: 'AXApplication', children: [win], value_present: false }];
  cap.displays = [{ x: 0, y: 0, width: 1600, height: 900 }];
  const snap = mac.extractCapture(cap);
  assert.equal(snap.status, 'ready', JSON.stringify(snap.meta));
  assert.equal(snap.layoutMode, 'PERFORMANCE');
  assert.equal(snap.layoutCount, 2);
  assert.deepEqual(snap.meta.deck_1_state, 'observed');
  assert.equal(snap.meta.deck_2_state, 'observed');
  const left = snap.decks[0], right = snap.decks[1];
  assert.equal(left.title, '七里香');
  assert.equal(left.artist_line, '周杰伦', '歌手行在标题下方且左对齐');
  assert.equal(left.bpm, 142.2);
  assert.equal(left.remaining_ms, 183400);
  assert.equal(left.position_ms, 115700);
  assert.equal(left.duration_ms, 299100);
  assert.equal(left.playing, true);
  assert.equal(right.title, '晴天');
  assert.equal(right.bpm, 128);
  assert.equal(right.remaining_ms, 10000);
  assert.equal(right.position_ms, 330000);
  assert.equal(right.duration_ms, 340000);
  assert.equal(right.playing, false);
}

/* ---------- 4) 桥接：多盘活跃选择、速率平滑、seek、截断不切歌、60 秒保持 ---------- */
{
  const realNow = Date.now;
  let NOW = 1700000000000;
  Date.now = () => NOW;
  const richProbe = (t, decks, extra = {}) => {
    const mapped = decks.map((d, i) => ({
      deck_id: i + 1, title: d.title || '', artist: d.artist || '', artist_line: '', raw_title: d.title || '',
      display_title: d.title || '', bpm: null, playing: d.playing === undefined ? null : !!d.playing,
      master: !!d.master, upfader: null, position: d.position == null ? null : d.position,
      remaining: null, duration: d.duration === undefined ? 200 : d.duration, positionMs: null, remainingMs: null,
      durationMs: null, state: d.state || (d.title ? 'observed' : 'empty')
    }));
    return {
      status: 'ok', source: 'ax', running: true, pid: 9, windowTitle: 'rekordbox', permission: true,
      captureSchema: 'rbprobe-tree/v1', captureStatus: 'ready', deckStatus: 'ready',
      decks: mapped, deckStates: mapped.map(d => d.state),
      observedAt: t, truncated: false, elapsedMs: 5, nodeCount: 10, nodes: [], texts: [], ...extra
    };
  };
  try {
    let probe = null;
    const bridge = rb.createBridge({ scan: () => probe });
    probe = richProbe(NOW, [{ title: '夜曲', artist: '周杰伦', position: 10, playing: true }, { title: '', state: 'empty' }]);
    bridge.connect();
    let s = bridge.snapshot();
    assert.equal(s.title, '夜曲');
    assert.equal(s.artist, '周杰伦');
    assert.equal(s.playing, true);
    assert.equal(s.holding, false);
    assert.ok(Math.abs(s.deck.position - 10) < 0.01);
    assert.equal(s.decks.length, 1);
    assert.equal(s.decks[0].state, 'observed');

    NOW += 650;
    probe = richProbe(NOW, [{ title: '夜曲', artist: '周杰伦', position: 10.65, playing: true }, { title: '', state: 'empty' }]);
    bridge.refresh();
    s = bridge.snapshot();
    assert.equal(s.clockFreshness, 'live');
    assert.ok(Math.abs(s.deck.rate - 1) < 0.08, '1 秒附近速率应平滑到 1: ' + s.deck.rate);
    assert.ok(Math.abs(s.deck.position - 10.65) < 0.02);

    NOW += 650;
    probe = richProbe(NOW, [{ title: '夜曲', artist: '周杰伦', position: 11.30, playing: true }, { title: '', state: 'empty' }]);
    bridge.refresh();
    s = bridge.snapshot();
    assert.ok(Math.abs(s.deck.rate - 1) < 0.08);

    // 手动 seek：位置前跳，锚点立即跟上，不应把 40 多秒位移当成速率
    NOW += 650;
    probe = richProbe(NOW, [{ title: '夜曲', artist: '周杰伦', position: 55, playing: true }, { title: '', state: 'empty' }]);
    bridge.refresh();
    s = bridge.snapshot();
    assert.ok(Math.abs(s.deck.position - 55) < 0.02);
    assert.ok(s.deck.rate <= 1.1 && s.deck.rate >= 0.9, 'seek 后速率保持正常范围: ' + s.deck.rate);
    NOW += 650;
    probe = richProbe(NOW, [{ title: '夜曲', artist: '周杰伦', position: 55.65, playing: true }, { title: '', state: 'empty' }]);
    bridge.refresh();
    s = bridge.snapshot();
    assert.ok(Math.abs(s.deck.position - 55.65) < 0.02);

    // 截断时禁止切歌：保留旧曲目并进入 holding
    NOW += 650;
    probe = richProbe(NOW, [{ title: '新歌', artist: '别人', position: 56.3, playing: true }, { title: '', state: 'empty' }], { truncated: true });
    bridge.refresh();
    s = bridge.snapshot();
    assert.equal(s.title, '夜曲', '读取截断时不得切歌');
    assert.equal(s.holding, true);
    assert.ok(s.windowEmptyTip.includes('截断'));

    // 连续读不到字段：60 秒内保持曲名并继续走本地时钟，不误报权限
    NOW += 10000;
    probe = richProbe(NOW, [{ title: '', state: 'stale' }, { title: '', state: 'stale' }], {
      captureStatus: 'fields_unreadable', deckStatus: 'fields_unreadable'
    });
    bridge.refresh();
    s = bridge.snapshot();
    assert.equal(s.title, '夜曲');
    assert.equal(s.holding, true);
    assert.equal(s.clockFreshness, 'stale', '超过 2 秒没有新观测必须标记进度 stale');
    assert.equal(s.playing, false, 'stale 期间不能继续显示播放中');
    assert.equal(s.permissionHint, false, '字段暂时不可读不得误报缺权限');
    assert.ok(s.deck.position > 57.4 && s.deck.position < 58.0, '曲名继续保留，但进度最多外推 2 秒后冻结: ' + s.deck.position);
    assert.ok(s.holdRemainingMs > 0);
    assert.ok(s.windowEmptyTip.includes('暂时读不到') || s.windowEmptyTip.includes('保留上一首'));

    // 超过 60 秒：清空旧曲目
    NOW += 56000;
    probe = richProbe(NOW, [{ title: '', state: 'stale' }, { title: '', state: 'stale' }], {
      captureStatus: 'fields_unreadable', deckStatus: 'fields_unreadable'
    });
    bridge.refresh();
    s = bridge.snapshot();
    assert.equal(s.title, '', '超过 60 秒必须停止显示旧曲目');
    assert.equal(s.holding, false);
    assert.ok(s.windowEmptyTip.includes('超过 60 秒'));
    bridge.disconnect();

    // 活跃盘选择：A 盘暂停、B 盘开始走 → 自动切到 B
    NOW = 1700001000000;
    probe = richProbe(NOW, [
      { title: 'A歌', artist: '甲', position: 10, playing: true },
      { title: 'B歌', artist: '乙', position: 20, playing: false }
    ]);
    bridge.connect();
    s = bridge.snapshot();
    assert.equal(s.title, 'A歌');
    NOW += 650;
    probe = richProbe(NOW, [
      { title: 'A歌', artist: '甲', position: 10.65, playing: true },
      { title: 'B歌', artist: '乙', position: 20, playing: false }
    ]);
    bridge.refresh();
    assert.equal(bridge.snapshot().title, 'A歌');
    NOW += 650;
    probe = richProbe(NOW, [
      { title: 'A歌', artist: '甲', position: 10.65, playing: false },
      { title: 'B歌', artist: '乙', position: 20.65, playing: true }
    ]);
    bridge.refresh();
    s = bridge.snapshot();
    assert.equal(s.title, 'B歌', 'A 盘暂停、B 盘走带时应切到 B 盘');
    assert.equal(s.deck.deckIndex, 1);
    assert.ok(s.decks.length === 2);
    bridge.disconnect();
  } finally {
    Date.now = realNow;
  }
}

/* ---------- 5) 隐私脱敏 + 弹窗/权限状态提示 ---------- */
{
  const scrubbed = mac.scrubText('联系 alice@example.com 文件 /Users/alice/Music/song.mp3');
  assert.ok(scrubbed.includes('[redacted-email]'), scrubbed);
  assert.ok(scrubbed.includes('[redacted-path-or-url]'), scrubbed);
  assert.ok(!scrubbed.includes('/Users/alice'), scrubbed);

  const realNow = Date.now;
  let NOW = 1700002000000;
  Date.now = () => NOW;
  try {
    let probe = {
      status: 'ok', source: 'ax', running: true, pid: 2, windowTitle: 'rekordbox', permission: true,
      captureSchema: 'rbprobe-tree/v1', captureStatus: 'ready', deckStatus: 'ready', observedAt: NOW,
      decks: [{ deck_id: 1, title: '晴天', artist: '周杰伦', position: 9, duration: 269, remaining: 260, state: 'observed', playing: true, master: false, upfader: 0.8 }],
      deckStates: ['observed'], nodes: [], texts: []
    };
    const bridge = rb.createBridge({ scan: () => probe });
    bridge.connect();
    assert.equal(bridge.snapshot().title, '晴天');

    NOW += 1000;
    probe = {
      status: 'read_error', source: 'ax', running: true, pid: 2, windowTitle: 'rekordbox', permission: true,
      captureSchema: 'rbprobe-tree/v1', captureStatus: 'modal', deckStatus: 'modal', observedAt: NOW,
      reason: '有对话框，暂停读取', code: 'modal', decks: [], deckStates: [], nodes: [], texts: []
    };
    bridge.refresh();
    let s = bridge.snapshot();
    assert.equal(s.title, '晴天', '弹窗期间 60 秒内保留曲目');
    assert.equal(s.holding, true);
    assert.equal(s.permissionHint, false, '弹窗不得误报缺权限');
    assert.equal(s.probeCaptureStatus, 'modal');
    assert.ok(s.windowEmptyTip.includes('对话框'), s.windowEmptyTip);

    NOW += 1000;
    probe = {
      status: 'read_error', source: 'ax', running: true, pid: 2, windowTitle: 'rekordbox', permission: false,
      captureSchema: 'rbprobe-tree/v1', captureStatus: 'permission_denied', deckStatus: 'permission_denied', observedAt: NOW,
      reason: '未获辅助功能权限', code: 'accessibility_denied', error: 'accessibility_not_trusted', decks: [], deckStates: [], nodes: [], texts: []
    };
    bridge.refresh();
    s = bridge.snapshot();
    assert.equal(s.permissionHint, true, '权限被拒绝必须提示授权');
    assert.ok(s.permissionTip.length > 0);
    bridge.disconnect();
  } finally {
    Date.now = realNow;
  }
}

/* ---------- 6) rekordbox 系统提示（试用/订阅到期）不得当成曲名 ---------- */
{
  assert.equal(mac.isSystemNotice('Trial expires in 25 days.'), true);
  assert.equal(mac.isSystemNotice('Your trial has expired'), true);
  assert.equal(mac.isSystemNotice('Subscription will expire in 3 days.'), true);
  assert.equal(mac.isSystemNotice('试用期还剩 25 天'), true);
  assert.equal(mac.isSystemNotice('半壶纱(DjZR ProgHouse Remix)'), false);
  assert.equal(mac.isSystemNotice('让我哭的人是你(Dj练仔 ProgHouse Remix)国会鼓'), false);

  const wf = mac.normalizeNode(capture([]).roots[0].children[0]).frame;
  // 即便试用提示出现在标题候选区（宽且位于窗口上半部），也不能作为唱盘曲名
  const all = [mac.normalizeNode(txt('Trial expires in 25 days.', frame(100, 200, 600, 22)))];
  assert.equal(mac.decksFromGeometry(all, wf, 2), null, '试用提示不能进入几何标题候选');
  // 底部状态栏的试用提示同样被忽略
  const allBottom = [mac.normalizeNode(txt('Trial expires in 25 days.', frame(100, 960, 1080, 16)))];
  assert.equal(mac.decksFromGeometry(allBottom, wf, 2), null, '底部系统提示不能成为曲名');
}

console.log('rekordbox macOS 富采集与桥接测试：全部通过');