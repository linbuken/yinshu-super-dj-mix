'use strict';

/**
 * 中控热键配置（纯函数）。
 * - default 预设：音术 Alt 组合键，适合 Electron 全局生效。
 * - rekordbox 预设：参考 rekordbox Performance 1 的双 Deck 键位布局
 *   （Deck 1 区左侧、Deck 2 区右侧），单键只在音术窗口内生效，避免抢占 rekordbox 自身的 Z/N。
 * - custom 预设：用户逐项录制，自动做键名规范化与冲突检测。
 */
const PRESET_DEFAULT = 'default';
const PRESET_REKORDBOX = 'rekordbox';
const PRESET_CUSTOM = 'custom';

const ACTIONS = [
  { id: 'toggle_blackout', label: '黑场开关', defaultKey: 'Alt+B', rekordboxKey: 'B', payload: { action: 'toggle_blackout' }, local: true },
  { id: 'deck_lock:0', label: '锁定 Deck A（Deck 1）', defaultKey: 'Alt+1', rekordboxKey: 'Z', payload: { action: 'deck_lock', index: 0 } },
  { id: 'deck_lock:1', label: '锁定 Deck B（Deck 2）', defaultKey: 'Alt+2', rekordboxKey: 'N', payload: { action: 'deck_lock', index: 1 } },
  { id: 'deck_lock:2', label: '锁定 Deck C', defaultKey: 'Alt+3', rekordboxKey: 'C', payload: { action: 'deck_lock', index: 2 } },
  { id: 'deck_lock:3', label: '锁定 Deck D', defaultKey: 'Alt+4', rekordboxKey: 'M', payload: { action: 'deck_lock', index: 3 } },
  { id: 'deck_auto', label: '恢复自动选盘（类似 Beat Sync）', defaultKey: 'Alt+0', rekordboxKey: 'Q', payload: { action: 'deck_auto' } },
  { id: 'offset_adjust:-100', label: '歌词提前 100ms（类似 Pitch Bend -）', defaultKey: 'Alt+,', rekordboxKey: 'W', payload: { action: 'offset_adjust', deltaMs: -100 } },
  { id: 'offset_adjust:100', label: '歌词延后 100ms（类似 Pitch Bend +）', defaultKey: 'Alt+.', rekordboxKey: 'E', payload: { action: 'offset_adjust', deltaMs: 100 } },
  { id: 'offset_reset', label: '重置本曲偏移（类似 Cue/回起点）', defaultKey: 'Alt+/', rekordboxKey: 'A', payload: { action: 'offset_reset' } },
  { id: 'toggle_health', label: '现场健康中心', defaultKey: 'Alt+H', rekordboxKey: 'Alt+H', payload: { action: 'toggle_health' }, local: true },
  { id: 'open_lyrics_review', label: '歌词校对助手', defaultKey: 'Alt+L', rekordboxKey: 'Alt+L', payload: { action: 'open_lyrics_review' }, local: true },
  { id: 'open_control', label: '中控 / 热键面板', defaultKey: 'Alt+C', rekordboxKey: 'Alt+C', payload: { action: 'open_control' }, local: true }
];

function normalizeKey(raw) {
  let s = String(raw == null ? '' : raw).trim();
  if (!s) return '';
  const parts = s.split('+').map(x => x.trim()).filter(x => x !== '');
  if (!parts.length) return '';
  const mods = { alt: false, ctrl: false, shift: false, meta: false };
  let key = '';
  for (const p of parts) {
    const l = p.toLowerCase();
    if (l === 'alt' || l === 'option') mods.alt = true;
    else if (l === 'ctrl' || l === 'control' || l === 'cmd' || l === 'command' || l === 'commandorcontrol' || l === 'cmdorctrl') mods.ctrl = true;
    else if (l === 'shift') mods.shift = true;
    else if (l === 'meta' || l === 'super' || l === 'win') mods.meta = true;
    else key = p;
  }
  if (!key) return '';
  if (key === ' ' || key.toLowerCase() === 'space' || key === 'Spacebar') key = 'Space';
  else if (key.length === 1) key = key.toUpperCase();
  else if (/^(arrow|f\d+$|enter|escape|tab|backspace|delete|home|end|pageup|pagedown|insert)/i.test(key)) {
    key = key.charAt(0).toUpperCase() + key.slice(1);
  }
  const out = [];
  if (mods.ctrl) out.push('Ctrl');
  if (mods.alt) out.push('Alt');
  if (mods.shift) out.push('Shift');
  if (mods.meta) out.push('Meta');
  out.push(key);
  return out.join('+');
}

function keyToElectronAccelerator(key) {
  const norm = normalizeKey(key);
  if (!norm) return '';
  const parts = norm.split('+');
  const last = parts.pop();
  const mods = parts.map(m => m === 'Ctrl' ? 'CommandOrControl' : m);
  return mods.concat(last === 'Space' ? 'Space' : last).join('+');
}

function keyToPayload(key) {
  const norm = normalizeKey(key);
  if (!norm) return null;
  const parts = norm.split('+');
  const k = parts[parts.length - 1];
  const ctrl = parts.includes('Ctrl');
  const alt = parts.includes('Alt');
  const shift = parts.includes('Shift');
  const meta = parts.includes('Meta');
  return { key: k, ctrl, alt, shift, meta };
}

function isGlobalSafe(key) {
  const n = normalizeKey(key);
  return n.includes('+');
}

function presetBindings(preset) {
  const name = preset === PRESET_REKORDBOX ? PRESET_REKORDBOX : PRESET_DEFAULT;
  const out = {};
  for (const a of ACTIONS) {
    const key = name === PRESET_REKORDBOX ? a.rekordboxKey : a.defaultKey;
    out[a.id] = { key, global: isGlobalSafe(key) };
  }
  return out;
}

function resolveConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  let preset = [PRESET_DEFAULT, PRESET_REKORDBOX, PRESET_CUSTOM].includes(src.preset) ? src.preset : PRESET_DEFAULT;
  const base = presetBindings(preset === PRESET_CUSTOM ? PRESET_DEFAULT : preset);
  const provided = src.bindings && typeof src.bindings === 'object' && !Array.isArray(src.bindings) ? src.bindings : {};
  const bindings = {};
  for (const a of ACTIONS) {
    const b = provided[a.id] && typeof provided[a.id] === 'object' ? provided[a.id] : null;
    const rawKey = b && b.key != null ? b.key : base[a.id].key;
    const key = normalizeKey(rawKey) || normalizeKey(base[a.id].key);
    const wantGlobal = b && b.global !== undefined ? !!b.global : base[a.id].global;
    bindings[a.id] = { key, global: wantGlobal && isGlobalSafe(key) };
  }
  // 冲突检测：同一按键只保留第一个动作，后续标记冲突
  const seen = new Map();
  const conflicts = [];
  for (const a of ACTIONS) {
    const k = bindings[a.id].key;
    if (!k) continue;
    if (seen.has(k)) {
      conflicts.push({ key: k, action: a.id, with: seen.get(k) });
    } else seen.set(k, a.id);
  }
  // 有冲突时把后面冲突项的 global 关闭，避免 Electron 注册相互覆盖
  for (const c of conflicts) if (bindings[c.action]) bindings[c.action].global = false;
  return {
    version: 1,
    preset,
    bindings,
    conflicts,
    updatedAt: Number(src.updatedAt) || Date.now()
  };
}

function buildActionList(config) {
  const cfg = resolveConfig(config);
  return ACTIONS.map(a => ({
    id: a.id,
    label: a.label,
    key: cfg.bindings[a.id].key,
    global: cfg.bindings[a.id].global,
    local: !!a.local,
    payload: { ...a.payload },
    globalAccelerator: cfg.bindings[a.id].global ? keyToElectronAccelerator(cfg.bindings[a.id].key) : ''
  }));
}

function globalRegistrations(config) {
  return buildActionList(config).filter(x => x.global && x.globalAccelerator).map(x => ({
    accelerator: x.globalAccelerator,
    payload: x.payload,
    id: x.id
  }));
}

function eventToAccel(ev) {
  if (!ev) return '';
  const parts = [];
  if (ev.ctrlKey || ev.metaKey) parts.push('Ctrl');
  if (ev.altKey) parts.push('Alt');
  if (ev.shiftKey) parts.push('Shift');
  let key = String(ev.key || '');
  if (!key || key === 'Control' || key === 'Alt' || key === 'Shift' || key === 'Meta' || key === 'OS') return '';
  if (key === ' ') key = 'Space';
  else if (key.length === 1) key = key.toUpperCase();
  else if (key.length > 1) key = key.charAt(0).toUpperCase() + key.slice(1);
  parts.push(key);
  return normalizeKey(parts.join('+'));
}

module.exports = {
  PRESET_DEFAULT, PRESET_REKORDBOX, PRESET_CUSTOM, ACTIONS,
  normalizeKey, keyToElectronAccelerator, keyToPayload, isGlobalSafe,
  presetBindings, resolveConfig, buildActionList, globalRegistrations, eventToAccel
};