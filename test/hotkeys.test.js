'use strict';
const assert = require('node:assert');
const hk = require('../src/hotkeys');

assert.equal(hk.normalizeKey('alt+b'), 'Alt+B');
assert.equal(hk.normalizeKey('ctrl + shift + z'), 'Ctrl+Shift+Z');
assert.equal(hk.normalizeKey('alt+,'), 'Alt+,');
assert.equal(hk.normalizeKey('z'), 'Z');
assert.equal(hk.keyToElectronAccelerator('Alt+B'), 'Alt+B');
assert.equal(hk.keyToElectronAccelerator('Ctrl+Shift+Z'), 'CommandOrControl+Shift+Z');

const def = hk.resolveConfig({ preset: 'default' });
assert.equal(def.bindings['deck_lock:0'].key, 'Alt+1');
assert.equal(def.bindings['deck_lock:0'].global, true);
assert.equal(def.conflicts.length, 0);

const rb = hk.resolveConfig({ preset: 'rekordbox' });
assert.equal(rb.bindings['deck_lock:0'].key, 'Z');
assert.equal(rb.bindings['deck_lock:1'].key, 'N');
assert.equal(rb.bindings['deck_lock:0'].global, false, '单键不能注册为全局，避免抢占 rekordbox');
assert.equal(rb.bindings['deck_auto'].key, 'Q');
assert.equal(rb.bindings['offset_adjust:-100'].key, 'W');
assert.equal(rb.bindings['offset_adjust:100'].key, 'E');
assert.equal(rb.bindings['offset_reset'].key, 'A');
assert.equal(rb.bindings['toggle_health'].key, 'Alt+H');
assert.equal(rb.bindings['toggle_health'].global, true);

const conflict = hk.resolveConfig({ preset: 'custom', bindings: { 'deck_lock:0': { key: 'Alt+1', global: true }, 'deck_lock:1': { key: 'Alt+1', global: true } } });
assert.equal(conflict.conflicts.length, 1);
assert.equal(conflict.bindings['deck_lock:1'].global, false);

const list = hk.buildActionList(rb);
assert.equal(list.find(x => x.id === 'deck_lock:0').key, 'Z');
assert.equal(list.find(x => x.id === 'deck_lock:0').global, false);
assert.equal(list.find(x => x.id === 'deck_lock:0').globalAccelerator, '');
assert.ok(hk.globalRegistrations(rb).every(x => x.accelerator.includes('+')));

assert.equal(hk.eventToAccel({ altKey: true, key: 'b' }), 'Alt+B');
assert.equal(hk.eventToAccel({ key: 'z' }), 'Z');
assert.equal(hk.eventToAccel({ altKey: true, key: ',' }), 'Alt+,');
assert.equal(hk.eventToAccel({ key: 'Shift' }), '');
console.log('hotkeys 测试通过');