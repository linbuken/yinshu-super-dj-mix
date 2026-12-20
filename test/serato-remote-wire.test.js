'use strict';
const assert = require('node:assert');
const net = require('node:net');
const { makeSeratoRemote } = require('../src/serato-remote');
const { frameOsc, FrameReader } = require('../src/serato-remote/remote/framing');
const { osc, arg } = require('../src/serato-remote/remote/osc');

function waitFor(ms) { return new Promise(r => setTimeout(r, ms)); }

(async () => {
  console.log('\nSerato Remote 协议 · 线路联调\n');
  let r = null;
  let sock = null;
  try {
    r = makeSeratoRemote({ label: 'WIRETEST' });
    const st = await r.start();
    assert.ok(st.listening > 0);

    sock = net.connect(st.listening, '127.0.0.1');
    const reader = new FrameReader();
    let authorized = false;
    let paired = false;

    sock.on('data', chunk => {
      for (const msg of reader.push(chunk)) {
        if (msg.address === '/StreamMgmt/Authorize/Response') {
          authorized = true;
          sock.write(frameOsc(osc('/StreamMgmt/Pairing/Pair', arg.s('SDJ @ wiretest'), arg.s('serato-wire'), arg.i(0))));
        }
        if (msg.address === '/StreamMgmt/Pairing/Pair') paired = true;
      }
    });

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连接超时')), 3000);
      sock.on('connect', () => {
        clearTimeout(timer);
        sock.write(frameOsc(osc('/StreamMgmt/Authorize/Request', arg.b(Buffer.alloc(16, 7)))));
        resolve();
      });
      sock.on('error', reject);
    });

    for (let i = 0; i < 30 && !paired; i++) await waitFor(100);
    assert.strictEqual(authorized, true, '应收到 Authorize/Response');
    assert.strictEqual(paired, true, '应完成 Pair');

    sock.write(frameOsc(osc('/Status/Deck/Song/Title', arg.i(0), arg.s('Wire Song'))));
    sock.write(frameOsc(osc('/Status/Deck/Song/Artist', arg.i(0), arg.s('Wire Artist'))));
    sock.write(frameOsc(osc('/Status/Deck/Song/Filepath', arg.i(0), arg.s('C:\\wire.mp3'))));
    sock.write(frameOsc(osc('/Status/Deck/Song/Valid', arg.i(0), arg.i(1))));
    sock.write(frameOsc(osc('/Status/Deck/Playhead', arg.i(0), arg.f(42.5), arg.f(1))));
    await waitFor(200);

    const snap = r.snapshot();
    assert.strictEqual(snap.connected, true);
    assert.strictEqual(snap.decks[0].title, 'Wire Song');
    assert.strictEqual(snap.decks[0].position, 42.5);
    assert.strictEqual(snap.decks[0].ready, true);
    console.log('  ✓ Authorize / Pair / 订阅 / Deck 状态全链路通过');
    console.log('\n结果：1 通过，0 失败\n');
    process.exitCode = 0;
  } catch (e) {
    console.log('  ✗ 线路联调失败\n     ', e.message);
    console.log('\n结果：0 通过，1 失败\n');
    process.exitCode = 1;
  } finally {
    try { sock && sock.destroy(); } catch {}
    try { r && r.stop(); } catch {}
  }
})();