'use strict';
/** 推子/x-fader 跟随回归：依赖探针 helpText 标识解析 Slider 当前值。 */
const assert = require('node:assert/strict');
const rb = require('../src/rekordbox');

function node(t, help, x, y, w, h) {
  return { t, help, x, y, w: w || 24, h: h || 24, off: false };
}

async function test() {
  // 纯函数：解析推子
  const faders = rb.parseFaders([
    node('0.0000000', 'CROSSFADER:\nOutputs audio of each channel according to the curve characteristics set in [Preferences].', 858, 500),
    node('100', 'Channel Fader:\nOutputs audio of channel.', 858, 427),
    node('0', 'Channel Fader:\nOutputs audio of channel.', 910, 427),
    node('50', 'Master Volume:\nAdjust the final output volume level.', 1302, 92),
    node('0.0', 'Trim knob:\nAdjusts audio level of each channel.', 858, 267),
    node('0.0', 'Trim knob:\nAdjusts audio level of each channel.', 910, 267),
    node('0', 'Headphones MIX knob:\nAdjusts volume balance.', 774, 498),
    node('50', 'Headphones Level knob:\nAdjusts audio level for monitoring.', 683, 498),
  ], 1000);
  assert.ok(faders, '应解析出推子');
  assert.equal(faders.crossfader, 0);
  assert.deepEqual(faders.channels, [100, 0], '通道推子按 x 排序');
  assert.equal(faders.master, 50);
  assert.deepEqual(faders.trim, [0, 0]);
  assert.equal(faders.headphonesLevel, 50);

  // 无推子（Mixer 关闭）→ null
  assert.equal(rb.parseFaders([node('Collection', 'Collection', 100, 100)], 1000), null);

  // 桥接：Mixer 打开时快照暴露 fader，实时；关闭后老化、present 变 false
  const realNow = Date.now;
  let NOW = 200000;
  Date.now = () => NOW;
  let scan = null;
  const bridge = rb.createBridge({
    scan: () => ({ status: 'ok', running: true, pid: 1, permission: true, truncated: false, windowTitle: 'rekordbox', nodes: scan })
  });
  bridge.connect();

  scan = [node('0.5', 'CROSSFADER:\nx', 858, 500), node('80', 'Channel Fader:\nx', 858, 427), node('60', 'Master Volume:\nx', 1302, 92)];
  NOW += 1600; bridge.refresh();
  const s1 = bridge.snapshot();
  assert.ok(s1.fader, '快照应含 fader');
  assert.equal(s1.fader.crossfader, 0.5);
  assert.deepEqual(s1.fader.channels, [80]);
  assert.equal(s1.fader.master, 60);
  assert.equal(s1.fader.present, true);
  assert.equal(s1.fader.ageMs, 0, '刚读到推子 age 应为 0');

  // Mixer 关闭：推子节点消失，保持旧值并标记老化
  scan = [node('Collection', 'Collection', 100, 100)];
  NOW += 1600; bridge.refresh();
  const s2 = bridge.snapshot();
  assert.ok(s2.fader, '关闭后应保留上次推子值（跟随窗口）');
  assert.equal(s2.fader.crossfader, 0.5);
  assert.equal(s2.fader.present, false, '未读到推子 present 必须为 false，不谎称实时');
  assert.ok(s2.fader.ageMs > 0);

  bridge.disconnect();
  Date.now = realNow;
  console.log('rekordbox-fader OK');
}
test().catch(e => { console.error(e); process.exit(1); });
