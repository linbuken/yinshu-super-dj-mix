'use strict';
const assert = require('node:assert');
const { buildHealthSnapshot } = require('../src/live-health');

const base = { activeSource: 'serato', serato: { connected: true, title: '画心', playState: 'playing' }, rekordbox: {} };
const okSnap = buildHealthSnapshot({ live: base, localLibrary: { total: 5 }, seratoLibrary: { masterDbAvailable: true, total: 3 }, prepQueue: { ready: 1, queued: 0, recognizing: 0, failed: 0 } });
assert.equal(okSnap.active.title, '画心');
assert.equal(okSnap.alerts.some(a => a.code === 'serato-not-connected'), false);
assert.equal(okSnap.checks.find(c => c.id === 'serato').status, 'ok');

const minSnap = buildHealthSnapshot({ live: { activeSource: 'rekordbox', rekordbox: { connected: true, minimized: true, running: true, playState: 'paused' } }, memory: { rssMb: 1000 }, prepQueue: { failed: 2 } });
assert.ok(minSnap.alerts.some(a => a.code === 'rekordbox-minimized'));
assert.ok(minSnap.alerts.some(a => a.code === 'memory-high'));
assert.ok(minSnap.alerts.some(a => a.code === 'prep-failed'));
assert.equal(minSnap.checks.find(c => c.id === 'rekordbox').status, 'warn');

const permSnap = buildHealthSnapshot({ live: { rekordbox: { running: true, connected: false, permissionHint: true } } });
assert.ok(permSnap.alerts.some(a => a.code === 'rekordbox-permission' && a.level === 'error'));

const cloudSnap = buildHealthSnapshot({ live: {}, cloud: { required: true, loggedIn: false }, cache: { limitMb: 10, totalBytes: 20 * 1024 * 1024 } });
assert.ok(cloudSnap.alerts.some(a => a.code === 'cloud-login-required'));
assert.ok(cloudSnap.alerts.some(a => a.code === 'cache-over-limit'));
console.log('live-health 测试通过');