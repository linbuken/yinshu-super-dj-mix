'use strict';
/**
 * Windows UIA 富采集对齐回归：
 *  - 新版 tools/rekordbox-probe.ps1 输出 rbprobe-tree/v1（platform=uia）
 *  - src/rekordbox-mac.js 同一套语义解析 + src/rekordbox.js 桥接 60 秒保持/多盘快照
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const rb = require('../src/rekordbox');

function node(role, value, x, y, w, h, extra) {
  return Object.assign({
    role, subrole: '', title: '', value, value_present: value !== undefined && value !== null && value !== '',
    min_value: null, max_value: null, description: '', identifier: '',
    frame: { x, y, width: w, height: h }, minimized: false, modal: false, read_errors: [], children: []
  }, extra || {});
}

function mockWindowsCapture() {
  const wx = 100, wy = 100, ww = 1000, wh = 700;
  const root = node('AXWindow', '', wx, wy, ww, wh, {
    subrole: 'AXStandardWindow', title: 'rekordbox',
    children: [
      node('AXPopUpButton', 'PERFORMANCE', 120, 110, 120, 20),
      node('AXPopUpButton', '2Deck Horizontal', 260, 110, 140, 20),
      node('AXStaticText', '1', 130, 240, 14, 14),
      node('AXStaticText', '2', 640, 240, 14, 14),
      node('AXStaticText', '【51Mix独家】周杰伦 - 夜曲', 140, 250, 380, 22),
      node('AXStaticText', '周杰伦', 140, 278, 120, 18),
      node('AXStaticText', '128.00', 350, 278, 60, 18),
      node('AXStaticText', '-03:10', 460, 276, 60, 18),
      node('AXStaticText', '00:45', 530, 276, 60, 18),
      node('AXStaticText', '.5', 590, 276, 20, 18),
      node('AXStaticText', 'Not Loaded.', 660, 250, 380, 22),
      node('AXButton', '1', 140, 340, 70, 30, { title: 'Play/Pause', value_present: true, description: 'Play/Pause' }),
      node('AXButton', '1', 220, 340, 70, 30, { title: 'Master', value_present: true }),
      node('AXSlider', '80', 130, 420, 24, 60, { min_value: 0, max_value: 100, description: 'Channel Fader:\nOutputs audio of channel.' }),
      node('AXSlider', '30', 640, 420, 24, 60, { min_value: 0, max_value: 100, description: 'Channel Fader:\nOutputs audio of channel.' }),
      node('AXSlider', '-2', 420, 500, 96, 24, { min_value: -10, max_value: 10, description: 'CROSSFADER:\nOutputs audio of each channel.' }),
      node('AXSlider', '55', 900, 180, 22, 22, { min_value: 0, max_value: 100, description: 'Master Volume:\nAdjust the final output volume level.' })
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

/* ---------- 1) Windows 富树 → 语义快照：双盘、字段、推子、清理前缀 ---------- */
{
  const cap = mockWindowsCapture();
  const probe = rb.macProbeFromOutput(JSON.stringify(cap), 4321);
  assert.equal(probe.source, 'uia', 'Windows 采集源必须标为 uia');
  assert.equal(probe.captureSchema, 'rbprobe-tree/v1');
  assert.equal(probe.captureStatus, 'ready');
  assert.equal(probe.status, 'ok');
  assert.equal(probe.layoutMode, '2Deck');
  assert.equal(probe.decks.length, 2);
  const left = probe.decks[0], right = probe.decks[1];
  assert.equal(left.state, 'observed');
  assert.equal(left.title, '夜曲', '应清理 06./【Pr】 类前缀并按「歌手 - 歌名」拆分');
  assert.equal(left.artist, '周杰伦');
  assert.equal(left.bpm, 128);
  assert.equal(left.playing, true, 'Windows 按钮 Toggle 值应映射为 playing');
  assert.equal(left.master, true);
  assert.ok(Math.abs(left.position - 45.5) < 0.01, '带小数的时钟应拼接: ' + left.position);
  assert.ok(Math.abs(left.remaining - 190) < 0.01);
  assert.ok(Math.abs(left.duration - 235.5) < 0.01);
  assert.ok(Math.abs(left.upfader - 0.8) < 0.001, '竖向通道推子应归一化: ' + left.upfader);
  assert.equal(right.state, 'empty');
  assert.equal(right.title, '');
}

/* ---------- 1b) 真实 7.2.13 UIA：ComboBox HelpText 同时提到 2/4 盘、曲库 Collection 标题泄漏 ---------- */
{
  const root = node('AXWindow', '', 100, 100, 1000, 700, {
    subrole: 'AXStandardWindow', title: 'rekordbox',
    children: [
      node('AXComboBox', 'PERFORMANCE', 120, 110, 110, 16, {
        title: 'PERFORMANCE',
        description: 'Change EXPORT/PERFORMANCE/EDIT mode\nPERFORMANCE mode: You can perform using up to 4 decks'
      }),
      node('AXComboBox', '2Deck Horizontal', 240, 110, 140, 20, {
        title: '2Deck Horizontal',
        description: 'Change layout:\nSelect the screen layout from 2-Deck, 4-Deck, etc.'
      }),
      node('AXStaticText', '于春洋 - 画心(Dj小麒 ProgHouse Remix)', 140, 300, 380, 18),
      node('AXStaticText', 'www.51mix.com', 140, 318, 100, 14),
      node('AXStaticText', '128.00', 250, 318, 44, 14),
      node('AXStaticText', '-04:54', 400, 316, 46, 16),
      node('AXStaticText', '.4', 446, 316, 12, 16),
      node('AXStaticText', '01:20', 458, 316, 43, 16),
      node('AXStaticText', '.6', 501, 316, 12, 16),
      node('AXStaticText', 'Not Loaded.', 640, 300, 380, 18),
      node('AXStaticText', 'Collection', 140, 506, 220, 12)
    ]
  });
  const cap = {
    schema: 'rbprobe-tree/v1', platform: 'uia', status: 'ready', reason: '', reason_code: 'ready',
    instance_id: 'pid:3352', app_version: '7.2.13.0321', captured_at_monotonic: 123.456,
    observed_at_ms: 1700000000000, permission: true, truncated: false, errors: [],
    roots: [root], displays: [{ x: 0, y: 0, width: 1920, height: 1080 }],
    nodesScanned: 30, elapsedMs: 3150
  };
  const probe = rb.macProbeFromOutput(JSON.stringify(cap), 3352);
  assert.equal(probe.captureStatus, 'ready');
  assert.equal(probe.layoutMode, '2Deck', 'HelpText 里的 4-Deck 说明不能覆盖实际选中的 2Deck');
  assert.equal(probe.decks.length, 2);
  assert.equal(probe.decks[0].state, 'observed');
  assert.equal(probe.decks[0].title, '画心(Dj小麒 ProgHouse Remix)');
  assert.equal(probe.decks[0].artist, '于春洋');
  assert.equal(probe.decks[0].bpm, 128);
  assert.ok(Math.abs(probe.decks[0].position - 80.6) < 0.01);
  assert.ok(Math.abs(probe.decks[0].remaining - 294.4) < 0.01);
  assert.equal(probe.decks[1].state, 'empty', 'Not Loaded. 仍是空盘');
}

/* ---------- 2) 桥接快照：Windows 与 macOS 同一套 decks/保持/状态提示 ---------- */
{
  const realNow = Date.now;
  let NOW = 1700000000000;
  Date.now = () => NOW;
  try {
    const cap = mockWindowsCapture();
    cap.observed_at_ms = NOW;
    cap.captured_at_monotonic = 10;
    let probe = rb.macProbeFromOutput(JSON.stringify(cap), 4321);
    const bridge = rb.createBridge({ scan: () => probe });
    bridge.connect();
    let s = bridge.snapshot();
    assert.equal(s.probeMode, 'uia');
    assert.equal(s.probeCaptureStatus, 'ready');
    assert.equal(s.layoutMode, '2Deck');
    assert.equal(s.title, '夜曲');
    assert.equal(s.artist, '周杰伦');
    assert.equal(s.holding, false);
    assert.equal(s.decks.length, 1, '空盘不进入活跃快照（与 macOS 一致）');
    assert.equal(s.decks[0].title, '夜曲');
    assert.equal(s.decks[0].state, 'observed');
    assert.equal(s.decks[0].upfader, 0.8);
    assert.equal(s.deck.deckIndex, 0);
    assert.equal(s.deck.bpm, 128);
    assert.equal(s.deck.master, true);
    assert.ok(Math.abs(s.deck.position - 45.5) < 0.05);
    assert.ok(s.fader, '富采集快照必须包含混音推子');
    assert.equal(s.fader.present, true);
    assert.deepEqual(s.fader.channels, [80, 30], '通道推子按 x 排序');
    assert.equal(s.fader.crossfader, -2);
    assert.equal(s.fader.master, 55);

    // 弹窗状态：保留曲目，提示弹窗而不是误报权限
    NOW += 650;
    probe = rb.macProbeFromOutput(JSON.stringify(Object.assign({}, cap, {
      status: 'modal', reason: '有对话框，暂停读取', reason_code: 'modal', observed_at_ms: NOW,
      roots: [node('AXDialog', '', 100, 100, 500, 300, { subrole: 'AXDialog', title: 'Preferences', modal: true })]
    })), 4321);
    bridge.refresh();
    s = bridge.snapshot();
    assert.equal(s.title, '夜曲');
    assert.equal(s.holding, true);
    assert.equal(s.clockFreshness, 'holding');
    assert.equal(s.permissionHint, false, '弹窗不得误报缺少权限');
    assert.ok(s.windowEmptyTip.includes('对话框'), s.windowEmptyTip);
    assert.ok(s.fader, '弹窗期间保留上次推子值');
    assert.equal(s.fader.present, false, '未读到推子时 present 必须为 false');
    bridge.disconnect();
  } finally {
    Date.now = realNow;
  }
}

/* ---------- 4) 真实 7.2.13 Windows UIA 几何样本（转为富树）回归 ---------- */
{
  const fx = path.join(__dirname, 'fixtures', 'rekordbox-win7213-playing.json');
  if (fs.existsSync(fx)) {
    const f = JSON.parse(fs.readFileSync(fx, 'utf8'));
    const children = f.nodes.filter(n => n.t && n.t !== 'rekordbox').map(n => node(
      'AXStaticText', n.t, n.x, n.y, n.w, n.h
    ));
    const cap = {
      schema: 'rbprobe-tree/v1', platform: 'uia', status: 'ready', instance_id: 'pid:1', app_version: '7.2.13',
      captured_at_monotonic: 1, observed_at_ms: 1700000000000, permission: true, truncated: false, errors: [],
      roots: [node('AXWindow', '', -160, 0, 1280, 768, { subrole: 'AXStandardWindow', title: 'rekordbox', children })],
      displays: [{ x: 0, y: 0, width: 1920, height: 1080 }], nodesScanned: 86, elapsedMs: 10
    };
    const p = rb.macProbeFromOutput(JSON.stringify(cap), 1);
    assert.equal(p.captureStatus, 'ready');
    assert.equal(p.layoutMode, '2Deck');
    assert.equal(p.decks.length, 2);
    const left = p.decks[0], right = p.decks[1];
    assert.equal(left.state, 'observed');
    assert.equal(left.artist, '大欢', '脏 artist（站点 URL）应让位给标题里的「歌手 - 歌名」拆分');
    assert.equal(left.title, '让我哭的人是你(Dj练仔 ProgHouse Remix)国会鼓');
    assert.equal(left.bpm, 128);
    assert.ok(Math.abs(left.position - 230) < 0.2);
    assert.ok(Math.abs(left.remaining - 83.1) < 0.2);
    assert.ok(Math.abs(left.duration - 313.1) < 0.2);
    assert.equal(right.state, 'empty', '空盘 Not Loaded. 不得被当成在播曲目');
  }
}

/* ---------- 3) 探针脚本：输出 schema/platform 冒烟 ---------- */
{
  const probePath = path.join(__dirname, '..', 'tools', 'rekordbox-probe.ps1');
  const sysRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  const ps = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  if (process.platform === 'win32' && fs.existsSync(ps)) {
    const out = execFileSync(ps, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', probePath,
      '-ProcessName', '__yinshu_no_such_process__', '-MaxNodes', '200', '-MaxMs', '1000'
    ], { encoding: 'utf8', timeout: 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
    const line = String(out || '').split(/\r?\n/).map(x => x.trim()).filter(x => x.startsWith('{')).pop();
    assert.ok(line, '探针应输出 JSON');
    const obj = JSON.parse(line);
    assert.equal(obj.schema, 'rbprobe-tree/v1');
    assert.equal(obj.platform, 'uia');
    assert.equal(obj.status, 'not_running');
    assert.ok(Array.isArray(obj.roots));
    assert.ok(Array.isArray(obj.displays));
    assert.ok(Array.isArray(obj.errors));
  }
}

console.log('rekordbox Windows 富采集对齐测试：全部通过');