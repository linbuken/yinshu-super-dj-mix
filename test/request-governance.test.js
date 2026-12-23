'use strict';
const assert = require('node:assert');
const { reviewRequests, normalizeSettings } = require('../src/request-governance');

const now = 1700000000000;
const items = [
  { id: '1', songKey: 's1', title: '画心', sender: '小明', message: '', status: 'pending', at: now - 1000, position: 1 },
  { id: '2', songKey: 's1', title: '画心', sender: '小明', message: '', status: 'pending', at: now, position: 2 },
  { id: '3', songKey: 's2', title: '水手', sender: '小李', message: '加我微信 abc123', status: 'pending', at: now, position: 3 },
  { id: '4', songKey: 's3', title: '测试', sender: '小王', message: '联系13800138000', status: 'pending', at: now, position: 4 },
  { id: '5', songKey: 'blocked', title: '屏蔽歌', sender: '观众', message: '含敏感词', status: 'pending', at: now, position: 5 },
  { id: '6', songKey: 's4', title: '已结束', sender: '小明', message: '', status: 'done', at: now - 5000, position: 0 }
];
const reviewed = reviewRequests(items, { maxActive: 3, blockedWords: ['敏感词'], blockedSongKeys: ['blocked'] }, { now, localSongKeys: new Set(['s1', 's4']) });
const get = id => reviewed.items.find(x => x.id === id);
assert.ok(get('1').governance.flags.length === 0 || get('1').governance.level !== 'high');
assert.ok(get('2').governance.flags.some(f => f.includes('重复')));
assert.ok(get('2').governance.score >= 60);
assert.ok(get('3').governance.flags.some(f => f.includes('广告')));
assert.ok(get('4').governance.flags.some(f => f.includes('手机号')));
assert.ok(get('5').governance.flags.some(f => f.includes('屏蔽词')));
assert.ok(get('5').governance.flags.some(f => f.includes('屏蔽名单')));
assert.ok(get('3').governance.flags.some(f => f.includes('曲库未收录')));
assert.equal(get('6').governance.active, false);
assert.equal(reviewed.summary.active, 5);
assert.ok(reviewed.summary.overLimit >= 2);
assert.ok(reviewed.summary.high >= 3);

const norm = normalizeSettings({ maxActive: 999, blockLinks: false, blockedWords: [' a ', '', 'b'] });
assert.equal(norm.maxActive, 200);
assert.equal(norm.blockLinks, false);
assert.deepEqual(norm.blockedWords, ['a', 'b']);
console.log('request-governance 测试通过');