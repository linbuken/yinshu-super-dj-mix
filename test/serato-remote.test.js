'use strict';
const assert = require('node:assert');
const { makeSeratoRemote, findDnsSd } = require('../src/serato-remote');

let passed = 0, failed = 0;
const wait = ms => new Promise(r => setTimeout(r, ms));
const test = async (name, fn) => {
  try { await fn(); console.log('  ✓', name); passed++; }
  catch (e) { console.log('  ✗', name, '\n     ', e.message); failed++; }
};

(async () => {
  console.log('\nSerato Remote 协议 · 单元测试\n');

  await test('初始状态未连接', async () => {
    const r = makeSeratoRemote({ label: 'TEST' });
    const s = r.snapshot();
    assert.strictEqual(s.running, false);
    assert.strictEqual(s.connected, false);
    assert.strictEqual(s.decks.length, 4);
  });

  await test('Deck 标题/艺人/文件/播放头', async () => {
    const r = makeSeratoRemote({ label: 'TEST' });
    r._receive('/Status/Deck/Song/Title', [0, '夜车']);
    r._receive('/Status/Deck/Song/Artist', [0, '曾轶可']);
    r._receive('/Status/Deck/Song/Filepath', [0, 'C:\\Music\\夜车.mp3']);
    r._receive('/Status/Deck/Song/Valid', [0, 1]);
    r._receive('/Status/Deck/Playhead', [0, 83.5, 1]);
    const d = r.snapshot().decks[0];
    assert.strictEqual(d.title, '夜车');
    assert.strictEqual(d.artist, '曾轶可');
    assert.strictEqual(d.position, 83.5);
    assert.strictEqual(d.rate, 1);
    assert.strictEqual(d.ready, true);
  });

  await test('换歌清空旧 Deck 状态', async () => {
    const r = makeSeratoRemote({ label: 'TEST' });
    r._receive('/Status/Deck/Song/Title', [0, 'A']);
    r._receive('/Status/Deck/Song/Valid', [0, 1]);
    r._receive('/Status/Deck/Playhead', [0, 10, 1]);
    r._receive('/Status/Deck/Song/Title', [0, 'B']);
    const d = r.snapshot().decks[0];
    assert.strictEqual(d.title, 'B');
    assert.strictEqual(d.valid, false);
    assert.strictEqual(d.position, 0);
  });

  await test('交叉推子与竖推范围校验', async () => {
    const r = makeSeratoRemote({ label: 'TEST' });
    r._receive('/Status/Video/Mixer/Crossfader', [0.65]);
    r._receive('/Status/Video/Deck/Mixer/Upfader', [0, 0.4]);
    r._receive('/Status/Video/Deck/Mixer/Upfader', [1, 1.4]);
    const m = r.snapshot().videoMixer;
    assert.strictEqual(m.crossfader, 0.65);
    assert.strictEqual(m.upfaders[0], 0.4);
    assert.strictEqual(m.upfaders[1], null);
  });

  await test('交叉推子选择 A/B 唱盘', async () => {
    const r = makeSeratoRemote({ label: 'TEST' });
    const deck = (i, title) => {
      r._receive('/Status/Deck/Song/Title', [i, title]);
      r._receive('/Status/Deck/Song/Artist', [i, '艺人']);
      r._receive('/Status/Deck/Song/Filepath', [i, 'C:\\' + title + '.mp3']);
      r._receive('/Status/Deck/Song/Valid', [i, 1]);
      r._receive('/Status/Deck/Playhead', [i, 30, 1]);
    };
    deck(0, 'A');
    deck(1, 'B');
    r._receive('/Status/Video/Mixer/Crossfader', [0.8]);
    r.snapshot(); // 第一次发现横切变化，进入 300ms 确认窗口，避免交接区抖动
    assert.strictEqual(r.snapshot().deckIndex, 0);
    await wait(320);
    assert.strictEqual(r.snapshot().deckIndex, 1);
    r._receive('/Status/Video/Mixer/Crossfader', [0.2]);
    r.snapshot();
    await wait(320);
    assert.strictEqual(r.snapshot().deckIndex, 0);
  });

  await test('竖推优先于交叉推子', async () => {
    const r = makeSeratoRemote({ label: 'TEST' });
    for (const i of [0, 1]) {
      r._receive('/Status/Deck/Song/Title', [i, 'D' + i]);
      r._receive('/Status/Deck/Song/Filepath', [i, 'C:\\d' + i + '.mp3']);
      r._receive('/Status/Deck/Song/Valid', [i, 1]);
      r._receive('/Status/Deck/Playhead', [i, 10, 1]);
    }
    r._receive('/Status/Video/Mixer/Crossfader', [0.9]);
    r._receive('/Status/Video/Deck/Mixer/Upfader', [0, 0.9]);
    r._receive('/Status/Video/Deck/Mixer/Upfader', [1, 0.2]);
    assert.strictEqual(r.snapshot().deckIndex, 0);

    const r2 = makeSeratoRemote({ label: 'TEST2' });
    for (const i of [0, 1]) {
      r2._receive('/Status/Deck/Song/Title', [i, 'E' + i]);
      r2._receive('/Status/Deck/Song/Filepath', [i, 'C:\\e' + i + '.mp3']);
      r2._receive('/Status/Deck/Song/Valid', [i, 1]);
      r2._receive('/Status/Deck/Playhead', [i, 10, 1]);
    }
    r2._receive('/Status/Video/Mixer/Crossfader', [0.9]);
    r2._receive('/Status/Video/Deck/Mixer/Upfader', [1, 0.9]);
    r2._receive('/Status/Video/Deck/Mixer/Upfader', [2, 0.2]);
    assert.strictEqual(r2.snapshot().deckIndex, 0);
  });

  await test('手动锁定 A/B 后可恢复自动', async () => {
    const r = makeSeratoRemote({ label: 'TEST' });
    for (const i of [0, 1]) {
      r._receive('/Status/Deck/Song/Title', [i, 'M' + i]);
      r._receive('/Status/Deck/Song/Filepath', [i, 'C:\\m' + i + '.mp3']);
      r._receive('/Status/Deck/Song/Valid', [i, 1]);
      r._receive('/Status/Deck/Playhead', [i, 10, 1]);
    }
    r._receive('/Status/Video/Mixer/Crossfader', [0.9]);
    r.snapshot();
    await wait(320);
    assert.strictEqual(r.snapshot().deckIndex, 1);
    assert.strictEqual(r.select(0).deckIndex, 0);
    r._receive('/Status/Video/Mixer/Crossfader', [0.9]);
    assert.strictEqual(r.snapshot().deckIndex, 0);
    assert.strictEqual(r.auto().deckIndex, 1);
  });

  await test('启动/停止本地监听', async () => {
    const r = makeSeratoRemote({ label: 'TEST' });
    const s = await r.start();
    assert.ok(s.listening > 0);
    assert.strictEqual(s.running, true);
    r._receive('/Status/Deck/Song/Title', [0, '停止前的旧歌']);
    r._receive('/Status/Deck/Song/Filepath', [0, 'C:\\old.mp3']);
    r._receive('/Status/Deck/Song/Valid', [0, 1]);
    r._receive('/Status/Deck/Playhead', [0, 10, 1]);
    const after = r.stop();
    assert.strictEqual(after.running, false);
    assert.strictEqual(after.connected, false);
    assert.strictEqual(after.deck.title, '');
    assert.strictEqual(after.decks.length, 4);
    assert.ok(after.decks.every(d => !d.title && !d.valid));
  });

  await test('本机 dns-sd 路径可定位', async () => {
    assert.ok(findDnsSd());
  });

  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  process.exitCode = failed ? 1 : 0;
})();