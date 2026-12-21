'use strict';
const assert = require('node:assert');
const { matchProject, scoreProject, normalize } = require('../src/track-match');

let passed = 0, failed = 0;
const test = (name, fn) => {
  try { fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

const projects = [
  { id: '1', name: '夜车 - 曾轶可' },
  { id: '2', name: '风吹过凌晨的街道' },
  { id: '3', name: 'demo-song' }
];

console.log('\n曲目自动匹配 · 单元测试\n');

test('标题包含匹配', () => {
  const r = matchProject(projects, { title: '风吹过凌晨的街道', artist: '' });
  assert.strictEqual(r.project.id, '2');
});

test('艺人+标题匹配', () => {
  const r = matchProject(projects, { title: '夜车', artist: '曾轶可' });
  assert.strictEqual(r.project.id, '1');
});

test('扩展名与分隔符归一化', () => {
  assert.strictEqual(normalize('Demo_Song.MP3'), 'demosong');
  assert.ok(scoreProject('demo-song', { title: 'Demo Song' }) > 0);
});

test('无匹配返回 null', () => {
  assert.strictEqual(matchProject(projects, { title: '完全不存在' }), null);
});

test('歌手明确对不上时不能用相近时长复用工程', () => {
  const list = [{ id: 'hx', name: '于春洋 - 画心(Dj小麒 ProgHouse Remix)', timeline: { durationMs: 375049 } }];
  assert.strictEqual(matchProject(list, { title: '画心', artist: '郑智化', durationMs: 373539 }), null);
  assert.ok(matchProject(list, { title: '画心', artist: '于春洋', durationMs: 375049 }), '歌手匹配时应命中');
});

test('站点 URL 脏歌手不参与否决', () => {
  const list = [{ id: 'hx', name: '于春洋 - 画心(Dj小麒 ProgHouse Remix)', timeline: { durationMs: 375049 } }];
  assert.ok(matchProject(list, { title: '画心', artist: 'www.51mix.com', durationMs: 375049 }));
});

test('时长相差超过 3 秒的版本不复用', () => {
  const list = [{ id: 'hx', name: '于春洋 - 画心(Dj小麒 ProgHouse Remix)', timeline: { durationMs: 375049 } }];
  assert.strictEqual(matchProject(list, { title: '画心', artist: '于春洋', durationMs: 380000 }), null);
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
process.exitCode = failed ? 1 : 0;