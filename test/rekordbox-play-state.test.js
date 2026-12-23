'use strict';
/**
 * rekordbox 播放/暂停状态机回归：
 *  - 位置趋势为主，播放/暂停按钮状态只在短窗口内辅助，不能粘滞
 *  - 暂停后位置不动：即使按钮谎报 playing=true，也必须在约 1 秒后判定暂停
 *  - 按钮字段后续缺失/过期：不能沿用上一轮 true
 *  - 读盘中断超过 2 秒：曲名保留但进度冻结，状态 stale，不允许继续外推
 *  - 播放/暂停按钮识别兼容半角斜杠、AutomationId 等变体
 */
const assert = require('node:assert/strict');
const rb = require('../src/rekordbox');

function richProbe(t, decks, extra) {
  const mapped = decks.map((d, i) => ({
    deck_id: i + 1,
    title: d.title || '',
    artist: d.artist || '',
    artist_line: '',
    raw_title: d.title || '',
    display_title: d.title || '',
    bpm: null,
    playing: d.playing === undefined ? null : d.playing,
    transport: d.transport || null,
    transportSource: d.transport ? 'button' : '',
    master: !!d.master,
    upfader: null,
    position: d.position == null ? null : d.position,
    remaining: null,
    duration: d.duration === undefined ? 200 : d.duration,
    positionMs: null,
    remainingMs: null,
    durationMs: null,
    state: d.state || (d.title ? 'observed' : 'empty')
  }));
  return {
    status: 'ok', source: 'uia', running: true, pid: 9, windowTitle: 'rekordbox', permission: true,
    captureSchema: 'rbprobe-tree/v1', captureStatus: 'ready', deckStatus: 'ready',
    decks: mapped, deckStates: mapped.map(d => d.state),
    observedAt: t, truncated: false, elapsedMs: 5, nodeCount: 10, nodes: [], texts: [],
    ...(extra || {})
  };
}

function node(role, value, x, y, w, h, extra) {
  return Object.assign({
    role, subrole: '', title: '', value, value_present: value !== undefined && value !== null && value !== '',
    min_value: null, max_value: null, description: '', identifier: '',
    frame: { x, y, width: w, height: h }, minimized: false, modal: false, read_errors: [], children: []
  }, extra || {});
}

function captureWithTransportButton(buttonExtra) {
  const wx = 100, wy = 100, ww = 1000, wh = 700;
  const root = node('AXWindow', '', wx, wy, ww, wh, {
    subrole: 'AXStandardWindow', title: 'rekordbox',
    children: [
      node('AXPopUpButton', 'PERFORMANCE', 120, 110, 120, 20),
      node('AXPopUpButton', '2Deck Horizontal', 260, 110, 140, 20),
      node('AXStaticText', '1', 130, 240, 14, 14),
      node('AXStaticText', '2', 640, 240, 14, 14),
      node('AXStaticText', '画心', 140, 250, 380, 22),
      node('AXStaticText', '于春洋', 140, 278, 120, 18),
      node('AXStaticText', '-02:00', 460, 276, 60, 18),
      node('AXStaticText', '00:12', 530, 276, 60, 18),
      node('AXStaticText', '.5', 590, 276, 20, 18),
      node('AXStaticText', 'Not Loaded.', 660, 250, 380, 22),
      node('AXButton', buttonExtra.value == null ? '' : buttonExtra.value, 140, 340, 70, 30, {
        title: buttonExtra.title == null ? '' : buttonExtra.title,
        description: buttonExtra.description == null ? '' : buttonExtra.description,
        identifier: buttonExtra.identifier == null ? '' : buttonExtra.identifier,
        value_present: buttonExtra.value_present !== undefined ? buttonExtra.value_present : true
      })
    ]
  });
  return {
    schema: 'rbprobe-tree/v1', platform: 'uia', status: 'ready', reason: '', reason_code: 'ready',
    instance_id: 'pid:4321', app_version: '7.2.13', captured_at_monotonic: 123.456,
    observed_at_ms: 1700000000000, permission: true, truncated: false, errors: [],
    roots: [root], displays: [{ x: 0, y: 0, width: 1920, height: 1080 }],
    nodesScanned: 20, elapsedMs: 12
  };
}

const realNow = Date.now;
let NOW = 1700000000000;
Date.now = () => NOW;

try {
  /* 1) 播放中，暂停后按钮卡在 playing=true，位置连续不动 -> 1 秒左右必须暂停 */
  {
    let probe = richProbe(NOW, [{ title: '画心', artist: '于春洋', position: 10, playing: true, transport: { name: 'Play/Pause', identifier: '', value: '1', valuePresent: true } }]);
    const bridge = rb.createBridge({ scan: () => probe });
    bridge.connect();
    let s = bridge.snapshot();
    assert.equal(s.playState, 'playing');
    assert.equal(s.playing, true);

    NOW += 650;
    probe = richProbe(NOW, [{ title: '画心', artist: '于春洋', position: 10.65, playing: true }]);
    bridge.refresh();
    s = bridge.snapshot();
    assert.equal(s.playState, 'playing');
    assert.ok(Math.abs(s.deck.rate - 1) < 0.08);

    // 第一次暂停采样：允许一个采样周期的防抖
    NOW += 650;
    probe = richProbe(NOW, [{ title: '画心', artist: '于春洋', position: 10.65, playing: true }]);
    bridge.refresh();
    s = bridge.snapshot();
    assert.equal(s.playState, 'playing', '单次位置不变先防抖，不因时钟量化误暂停');

    // 第二次暂停采样：持续静止约 1.3 秒，按钮状态再也不能覆盖位置趋势
    NOW += 650;
    probe = richProbe(NOW, [{ title: '画心', artist: '于春洋', position: 10.65, playing: true }]);
    bridge.refresh();
    s = bridge.snapshot();
    assert.equal(s.playState, 'paused', '位置持续不动必须覆盖卡住的 playing=true');
    assert.equal(s.playing, false);
    assert.equal(s.deck.rate, 0);
    assert.equal(s.deck.playState, 'paused');
    assert.ok(Math.abs(s.deck.position - 10.65) < 0.02);

    // 再过一个采样周期仍然暂停，位置不漂移
    NOW += 650;
    probe = richProbe(NOW, [{ title: '画心', artist: '于春洋', position: 10.65, playing: true }]);
    bridge.refresh();
    s = bridge.snapshot();
    assert.equal(s.playing, false);
    assert.ok(Math.abs(s.deck.position - 10.65) < 0.02);

    // 恢复播放：位置继续前进后自动恢复 playing
    NOW += 650;
    probe = richProbe(NOW, [{ title: '画心', artist: '于春洋', position: 11.30, playing: true }]);
    bridge.refresh();
    s = bridge.snapshot();
    assert.equal(s.playState, 'playing', '位置重新前进后应恢复播放');
    assert.equal(s.playing, true);
    bridge.disconnect();
  }

  /* 2) 播放中按钮返回 playing=false -> 立即暂停 */
  {
    NOW += 10000;
    let probe = richProbe(NOW, [{ title: '夜曲', position: 20, playing: true }]);
    const bridge = rb.createBridge({ scan: () => probe });
    bridge.connect();
    NOW += 650;
    probe = richProbe(NOW, [{ title: '夜曲', position: 20.65, playing: true }]);
    bridge.refresh();
    assert.equal(bridge.snapshot().playing, true);
    NOW += 650;
    probe = richProbe(NOW, [{ title: '夜曲', position: 21.30, playing: false }]);
    bridge.refresh();
    let s = bridge.snapshot();
    assert.equal(s.playState, 'paused', '按钮明确暂停时立即暂停');
    assert.equal(s.playing, false);
    assert.equal(s.deck.rate, 0);
    bridge.disconnect();
  }

  /* 3) 上一轮 playing=true 后续变为 null，且位置不动 -> 不能沿用旧 true */
  {
    NOW += 10000;
    let probe = richProbe(NOW, [{ title: '晴天', position: 30, playing: true }]);
    const bridge = rb.createBridge({ scan: () => probe });
    bridge.connect();
    assert.equal(bridge.snapshot().playing, true);
    NOW += 2000; // 超过 TRANSPORT_FRESH_MS，旧按钮状态早已过期
    probe = richProbe(NOW, [{ title: '晴天', position: 30, playing: null }]);
    bridge.refresh();
    let s = bridge.snapshot();
    assert.equal(s.playState, 'paused', 'playing=null 且位置不动必须暂停');
    assert.equal(s.playing, false);
    assert.equal(s.deck.transportPlaying, true, '仍保留最后一次原始按钮值用于诊断，但不得参与判定');
    bridge.disconnect();
  }

  /* 4) 读取中断超过 2 秒：曲名保持，进度冻结，状态 stale */
  {
    NOW += 10000;
    let probe = richProbe(NOW, [{ title: '七里香', position: 40, playing: true }]);
    const bridge = rb.createBridge({ scan: () => probe });
    bridge.connect();
    NOW += 650;
    probe = richProbe(NOW, [{ title: '七里香', position: 40.65, playing: true }]);
    bridge.refresh();
    NOW += 3000; // 3 秒没有新观测
    probe = richProbe(NOW, [{ title: '', state: 'stale' }], { captureStatus: 'fields_unreadable', deckStatus: 'fields_unreadable' });
    bridge.refresh();
    let s = bridge.snapshot();
    assert.equal(s.title, '七里香', '60 秒保持期内曲名仍保留');
    assert.equal(s.holding, true);
    assert.equal(s.clockFreshness, 'stale');
    assert.equal(s.playState, 'stale');
    assert.equal(s.playing, false);
    assert.equal(s.deck.rate, 0, 'stale 时不能再输出旧速率');
    assert.ok(s.deck.position > 42.4 && s.deck.position < 42.9, '最多外推 2 秒后冻结: ' + s.deck.position);
    bridge.disconnect();
  }

  /* 5) 按钮识别变体：半角斜杠 / AutomationId / HelpText */
  {
    const half = rb.macProbeFromOutput(JSON.stringify(captureWithTransportButton({
      title: '播放/暂停', value: '0'
    })), 4321);
    assert.equal(half.decks[0].playing, false, '半角斜杠中文按钮应识别为暂停');
    assert.equal(half.decks[0].transport.name, '播放/暂停');

    const byId = rb.macProbeFromOutput(JSON.stringify(captureWithTransportButton({
      title: '', description: '', identifier: 'PlayPauseButton', value: '1'
    })), 4321);
    assert.equal(byId.decks[0].playing, true, '纯图标按钮可按 AutomationId 识别');
    assert.equal(byId.decks[0].transport.identifier, 'PlayPauseButton');

    const byDesc = rb.macProbeFromOutput(JSON.stringify(captureWithTransportButton({
      title: '', description: 'Play / Pause', value: '0'
    })), 4321);
    assert.equal(byDesc.decks[0].playing, false, '按钮可按 HelpText/Description 识别');
  }

  console.log('rekordbox-play-state OK');
} finally {
  Date.now = realNow;
}