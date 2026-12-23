'use strict';
/**
 * Serato 双盘选择（对齐目标软件 3.2.0 的 createDeckSelection）：
 * - 单盘播放直接跟随；双盘播放按竖推优先、横切次之，接近时保持当前字幕；
 * - 横切/单盘切换需 300ms 确认，竖推切换需 600ms 确认，避免推子经过交接区时字幕来回闪；
 * - 支持 0..3 与 1..4 两种竖推索引、4 盘多路播放、手动锁定 A/B/D 与自动跟随恢复；
 * - 对外输出 selectionMode / selectionMessage / mixerMessage / backgroundOpacity。
 */
const assert = require('node:assert');
const { makeSeratoRemote } = require('../src/serato-remote');

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

function makeClock(start = 100000) {
  let t = start;
  return { now: () => t, advance: ms => { t += ms; } };
}

function loadDeck(r, i, title, rate = 1) {
  r._receive('/Status/Deck/Song/Title', [i, title]);
  r._receive('/Status/Deck/Song/Artist', [i, '艺人' + i]);
  r._receive('/Status/Deck/Song/Filepath', [i, 'C:\\Music\\' + title + '.mp3']);
  r._receive('/Status/Deck/Song/Valid', [i, 1]);
  r._receive('/Status/Deck/Playhead', [i, 30, rate]);
}

(async () => {
  console.log('\nSerato 双盘选择 · 单元测试\n');

  await test('双盘播放：横切首次发现先保持原盘，300ms 后确认切盘', async () => {
    const c = makeClock();
    const r = makeSeratoRemote({ label: 'TEST', now: c.now });
    loadDeck(r, 0, 'A');
    loadDeck(r, 1, 'B');
    r._receive('/Status/Video/Mixer/Crossfader', [0.8]);
    const first = r.snapshot();
    assert.strictEqual(first.deckIndex, 0, '刚越过交接区不能立刻切，防止交接瞬间闪字');
    assert.strictEqual(first.selection.pendingDeck, 1);
    c.advance(299);
    assert.strictEqual(r.snapshot().deckIndex, 0);
    c.advance(1);
    const done = r.snapshot();
    assert.strictEqual(done.deckIndex, 1);
    assert.strictEqual(done.deck.title, 'B');
    assert.strictEqual(done.selection.selectionMode, 'auto');
    assert.ok(done.selection.reason.includes('横切'));
    assert.ok(done.selection.selectionMessage.includes('输出 B'));
  });

  await test('横切在交接区抖动时取消候选，不切走当前字幕', async () => {
    const c = makeClock();
    const r = makeSeratoRemote({ label: 'TEST', now: c.now });
    loadDeck(r, 0, 'A');
    loadDeck(r, 1, 'B');
    r._receive('/Status/Video/Mixer/Crossfader', [0.8]);
    r.snapshot();
    c.advance(150);
    r._receive('/Status/Video/Mixer/Crossfader', [0.5]);
    const back = r.snapshot();
    assert.strictEqual(back.deckIndex, 0);
    assert.strictEqual(back.selection.pendingDeck, null);
    c.advance(150);
    r._receive('/Status/Video/Mixer/Crossfader', [0.8]);
    r.snapshot();
    assert.strictEqual(r.snapshot().deckIndex, 0);
    c.advance(320);
    assert.strictEqual(r.snapshot().deckIndex, 1);
  });

  await test('竖推明显更高时优先于横切，且需要 600ms 确认', async () => {
    const c = makeClock();
    const r = makeSeratoRemote({ label: 'TEST', now: c.now });
    loadDeck(r, 0, 'A');
    loadDeck(r, 1, 'B');
    r._receive('/Status/Video/Mixer/Crossfader', [0.1]);
    r._receive('/Status/Video/Deck/Mixer/Upfader', [0, 0.25]);
    r._receive('/Status/Video/Deck/Mixer/Upfader', [1, 0.85]);
    r.snapshot();
    c.advance(320);
    assert.strictEqual(r.snapshot().deckIndex, 0, '竖推切换确认时间应长于横切（600ms）');
    c.advance(280);
    const done = r.snapshot();
    assert.strictEqual(done.deckIndex, 1);
    assert.ok(done.selection.reason.includes('竖推较高'));
    assert.ok(done.selection.mixerMessage.includes('A 竖推 25%'));
    assert.ok(done.selection.mixerMessage.includes('B 竖推 85%'));
    assert.strictEqual(done.selection.backgroundOpacity, 1);
  });

  await test('两路竖推接近且横切在交接区时保持当前字幕', async () => {
    const c = makeClock();
    const r = makeSeratoRemote({ label: 'TEST', now: c.now });
    loadDeck(r, 0, 'A');
    loadDeck(r, 1, 'B');
    r._receive('/Status/Video/Mixer/Crossfader', [0.5]);
    r._receive('/Status/Video/Deck/Mixer/Upfader', [0, 0.5]);
    r._receive('/Status/Video/Deck/Mixer/Upfader', [1, 0.55]);
    assert.strictEqual(r.snapshot().deckIndex, 0);
    c.advance(800);
    const s = r.snapshot();
    assert.strictEqual(s.deckIndex, 0);
    assert.ok(s.selection.reason.includes('竖推接近') || s.selection.reason.includes('交接区'));
  });

  await test('followSource=playback 时不看推子，多盘在播保持当前并提示手动选 A/B', async () => {
    const c = makeClock();
    const r = makeSeratoRemote({ label: 'TEST', now: c.now });
    loadDeck(r, 0, 'A');
    loadDeck(r, 1, 'B');
    r._receive('/Status/Video/Mixer/Crossfader', [0.95]);
    r._receive('/Status/Video/Deck/Mixer/Upfader', [0, 0.2]);
    r._receive('/Status/Video/Deck/Mixer/Upfader', [1, 0.95]);
    const s = r.setFollowSource('playback');
    assert.strictEqual(s.selection.followSource, 'playback');
    assert.strictEqual(s.deckIndex, 0);
    c.advance(1000);
    const later = r.snapshot();
    assert.strictEqual(later.deckIndex, 0, '仅按播放状态无法区分主输出时不能猜盘');
    assert.ok(later.selection.reason.includes('手动选 A/B'));
    assert.throws(() => r.setFollowSource('mixer'), /video 或 playback/);
  });

  await test('4 盘多路播放支持 1..4 竖推索引，按最高竖推切盘', async () => {
    const c = makeClock();
    const r = makeSeratoRemote({ label: 'TEST', now: c.now });
    loadDeck(r, 0, 'A');
    loadDeck(r, 1, 'B');
    loadDeck(r, 2, 'C');
    // 1..4 索引：1=A 2=B 3=C 4=D
    r._receive('/Status/Video/Deck/Mixer/Upfader', [1, 0.2]);
    r._receive('/Status/Video/Deck/Mixer/Upfader', [2, 0.9]);
    r._receive('/Status/Video/Deck/Mixer/Upfader', [3, 0.6]);
    r._receive('/Status/Video/Mixer/Crossfader', [0.5]);
    r.snapshot();
    c.advance(599);
    assert.strictEqual(r.snapshot().deckIndex, 0);
    c.advance(1);
    const s = r.snapshot();
    assert.strictEqual(s.deckIndex, 1);
    assert.ok(s.selection.reason.includes('多路播放'));
    assert.ok(s.selection.mixerMessage.includes('C 60%'));
  });

  await test('手动锁定 Deck D 后保持锁定，点自动立即恢复推子选盘', async () => {
    const c = makeClock();
    const r = makeSeratoRemote({ label: 'TEST', now: c.now });
    loadDeck(r, 0, 'A');
    loadDeck(r, 1, 'B');
    loadDeck(r, 3, 'D', 0); // D 暂停也能被手动锁定
    r._receive('/Status/Video/Mixer/Crossfader', [0.9]);
    const manual = r.select(3);
    assert.strictEqual(manual.deckIndex, 3);
    assert.strictEqual(manual.deck.title, 'D');
    assert.strictEqual(manual.selection.selectionMode, 'manual');
    assert.ok(manual.selection.selectionMessage.includes('输出 D'));
    c.advance(1000);
    assert.strictEqual(r.snapshot().deckIndex, 3);
    const restored = r.auto();
    assert.strictEqual(restored.selection.selectionMode, 'auto');
    assert.strictEqual(restored.deckIndex, 0, '从多盘/手动锁定恢复自动应回到当前在播唱盘，不再停在暂停的 D 盘');
    assert.notStrictEqual(restored.selection.reason, '手动锁定唱盘；点自动跟随恢复接歌切换');
    assert.throws(() => r.select(9), /0–3/);
  });

  await test('在播唱盘短暂未就绪 3 秒内不把字幕让给另一盘的暂停歌曲', async () => {
    const c = makeClock();
    const r = makeSeratoRemote({ label: 'TEST', now: c.now });
    loadDeck(r, 0, 'A', 1);
    loadDeck(r, 1, 'Paused', 0);
    assert.strictEqual(r.snapshot().deckIndex, 0);
    c.advance(2000); // A 超过 1.5s 没收到播放头，ready=false
    const held = r.snapshot();
    assert.strictEqual(held.decks[0].ready, false);
    assert.strictEqual(held.deckIndex, 0, '3 秒宽限内仍应保持 A 盘字幕');
    loadDeck(r, 0, 'A', 1); // 播放头恢复后继续跟随
    const resumed = r.snapshot();
    assert.strictEqual(resumed.deckIndex, 0);
    assert.strictEqual(resumed.decks[0].ready, true);
  });

  await test('未播放时保留已装盘当前 Deck，reason 明确为等待播放', async () => {
    const c = makeClock();
    const r = makeSeratoRemote({ label: 'TEST', now: c.now });
    loadDeck(r, 0, 'A', 0);
    const s = r.snapshot();
    assert.strictEqual(s.deckIndex, 0);
    assert.strictEqual(s.deck.ready, true);
    assert.ok(s.selection.reason.includes('等待播放'));
  });

  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  process.exitCode = failed ? 1 : 0;
})();