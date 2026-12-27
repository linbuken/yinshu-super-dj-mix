(function () {
  'use strict';
  if (window.__yinshuControlCenterLoaded) return;
  window.__yinshuControlCenterLoaded = true;

  const $ = (sel, root) => (root || document).querySelector(sel);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let toastTimer = null;
  let keyInfo = null;
  let midi = { access: null, last: '' };
  let state = { config: null, actions: [], capturingId: '', conflicts: [] };

  function toast(msg, kind) {
    if (typeof window.toast === 'function') { try { window.toast(msg, kind); return; } catch {} }
    let el = $('#ccToast');
    if (!el) { el = document.createElement('div'); el.id = 'ccToast'; el.className = 'yh-toast'; document.body.appendChild(el); }
    el.textContent = msg || '';
    el.style.background = kind === 'err' ? 'rgba(127,29,29,.94)' : 'rgba(15,23,42,.92)';
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  async function api(path, body) {
    const r = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    let j = null;
    try { j = await r.json(); } catch {}
    if (!r.ok || (j && j.ok === false)) throw new Error((j && j.error) || ('HTTP ' + r.status));
    return j || {};
  }

  function handleLocalAction(action) {
    if (action === 'toggle_health') { if (window.YinshuHealth && window.YinshuHealth.toggle) window.YinshuHealth.toggle(); else if (window.YinshuHealth) window.YinshuHealth.open(); return true; }
    if (action === 'open_health') { if (window.YinshuHealth) window.YinshuHealth.open(); return true; }
    if (action === 'open_lyrics_review') { if (window.YinshuLyricsReview) window.YinshuLyricsReview.open(); return true; }
    if (action === 'open_control') { open(); return true; }
    return false;
  }

  async function doAction(body) {
    if (!body || !body.action) return;
    if (handleLocalAction(body.action)) return;
    try {
      const j = await api('/api/control/action', body);
      toast(j.message || '已执行', 'ok');
      return j;
    } catch (e) { toast((e && e.message) || '执行失败', 'err'); }
  }
  window.YinshuControl = { doAction };

  function normalizeKey(raw) {
    let s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    const parts = s.split('+').map(x => x.trim()).filter(Boolean);
    if (!parts.length) return '';
    let ctrl = false, alt = false, shift = false, meta = false, key = '';
    for (const p of parts) {
      const l = p.toLowerCase();
      if (l === 'alt' || l === 'option') alt = true;
      else if (l === 'ctrl' || l === 'control' || l === 'cmd' || l === 'command' || l === 'commandorcontrol') ctrl = true;
      else if (l === 'shift') shift = true;
      else if (l === 'meta' || l === 'super' || l === 'win') meta = true;
      else key = p;
    }
    if (!key) return '';
    if (key === ' ' || key.toLowerCase() === 'space') key = 'Space';
    else if (key.length === 1) key = key.toUpperCase();
    else if (key.length > 1) key = key.charAt(0).toUpperCase() + key.slice(1);
    const out = [];
    if (ctrl) out.push('Ctrl');
    if (alt) out.push('Alt');
    if (shift) out.push('Shift');
    if (meta) out.push('Meta');
    out.push(key);
    return out.join('+');
  }

  function eventToAccel(e) {
    const parts = [];
    if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    let key = String(e.key || '');
    if (!key || ['Control', 'Alt', 'Shift', 'Meta', 'OS'].includes(key)) return '';
    if (key === ' ') key = 'Space';
    else if (key.length === 1) key = key.toUpperCase();
    else if (key.length > 1) key = key.charAt(0).toUpperCase() + key.slice(1);
    parts.push(key);
    return normalizeKey(parts.join('+'));
  }

  function bindingsFromActions(actions) {
    const out = {};
    (actions || []).forEach(a => { out[a.id] = { key: a.key, global: !!a.global }; });
    return out;
  }

  function applyElectronShortcuts() {
    try {
      const native = window.yinshuNative && window.yinshuNative.shortcuts;
      if (!native || typeof native.apply !== 'function') return;
      const list = (state.actions || []).filter(a => a.global && a.globalAccelerator).map(a => ({ accelerator: a.globalAccelerator, payload: a.payload }));
      native.apply(list).then(res => { if (res && res.failed && res.failed.length) toast('部分全局热键被占用：' + res.failed.join('、'), 'err'); }).catch(() => {});
    } catch {}
  }

  async function loadHotkeys() {
    try {
      const d = await api('/api/control/hotkeys');
      state.config = d.config;
      state.actions = Array.isArray(d.actions) ? d.actions : [];
      state.conflicts = d.config && d.config.conflicts || [];
      renderHotkeys();
      applyElectronShortcuts();
    } catch (e) { toast('读取热键配置失败：' + (e.message || e), 'err'); }
  }

  function renderHotkeys() {
    const box = $('#ccHotkeyList');
    if (!box) return;
    const preset = state.config && state.config.preset || 'default';
    const presetLabel = preset === 'rekordbox' ? '当前：rekordbox 风格' : preset === 'custom' ? '当前：自定义' : '当前：音术默认';
    box.innerHTML = '<div class="cc-row cc-preset-row"><span class="yh-note" id="ccPresetLabel">' + esc(presetLabel) + '</span>'
      + '<button type="button" class="yh-btn" data-cc-preset="default">音术默认（Alt）</button>'
      + '<button type="button" class="yh-btn" data-cc-preset="rekordbox">rekordbox 风格键位</button>'
      + '<button type="button" class="yh-btn" data-cc-preset="custom" disabled title="切换后逐项点击录制">自定义</button></div>'
      + (state.conflicts && state.conflicts.length ? '<div class="yh-alert warn"><b>热键冲突</b><small>' + esc(state.conflicts.map(c => c.key + '：' + c.action + ' 与 ' + c.with + ' 重复').join('；')) + '</small></div>' : '')
      + (state.actions || []).map(a => {
        const rec = state.capturingId === a.id;
        const hasMod = /\//.test(a.key) || a.key.includes('+');
        return '<div class="cc-keyrow' + (rec ? ' recording' : '') + '" data-cc-keyrow="' + esc(a.id) + '">'
          + '<div class="cc-keymeta"><b>' + esc(a.label) + '</b><span>' + esc(a.id) + '</span></div>'
          + '<kbd class="cc-kbd">' + (rec ? '请按键…' : esc(a.key || '未设置')) + '</kbd>'
          + '<label class="cc-keyglobal"><input type="checkbox" data-cc-global="' + esc(a.id) + '"' + (a.global ? ' checked' : '') + (hasMod ? '' : ' disabled') + '><span>' + (hasMod ? 'Electron 全局' : '仅窗口内') + '</span></label>'
          + '<button type="button" class="yh-btn" data-cc-record="' + esc(a.id) + '">' + (rec ? '取消' : '录制') + '</button>'
          + '</div>';
      }).join('');
    const conflictBox = $('#ccConflictNote');
    if (conflictBox) conflictBox.textContent = state.conflicts && state.conflicts.length ? '存在重复按键，冲突项已自动关闭全局注册。' : '';
  }

  async function saveHotkeys(patch) {
    try {
      const d = await api('/api/control/hotkeys', patch);
      state.config = d.config;
      state.actions = Array.isArray(d.actions) ? d.actions : state.actions;
      state.conflicts = d.conflicts || (d.config && d.config.conflicts) || [];
      renderHotkeys();
      applyElectronShortcuts();
      if (state.conflicts.length) toast('已保存，但存在 ' + state.conflicts.length + ' 个重复按键', 'err');
      else toast('热键已保存并应用', 'ok');
    } catch (e) { toast('保存热键失败：' + (e.message || e), 'err'); }
  }

  async function beginCapture(id) {
    if (state.capturingId === id) { state.capturingId = ''; renderHotkeys(); return; }
    state.capturingId = id;
    renderHotkeys();
  }

  async function finishCapture(e) {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { state.capturingId = ''; renderHotkeys(); return; }
    const accel = eventToAccel(e);
    if (!accel) return;
    const id = state.capturingId;
    state.capturingId = '';
    const bindings = bindingsFromActions(state.actions);
    if (!bindings[id]) return;
    bindings[id].key = accel;
    bindings[id].global = accel.includes('+');
    await saveHotkeys({ preset: 'custom', bindings });
  }

  function buildUi() {
    if ($('#ccModal')) return;
    const top = $('.topBand');
    if (top && !$('#btnControlCenter')) {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.id = 'btnControlCenter'; btn.className = 'lessonBtn';
      btn.title = '全局热键 / MIDI / Stream Deck 中控';
      btn.textContent = '中控 / 热键';
      btn.addEventListener('click', open);
      const anchor = $('#btnHealthCenter') || $('.topBand .lessonBtn');
      if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(btn, anchor.nextSibling); else top.appendChild(btn);
    }
    const modal = document.createElement('div');
    modal.id = 'ccModal'; modal.className = 'yh-modal'; modal.hidden = true;
    modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', '热键与外部中控');
    modal.innerHTML = '<div class="yh-card">'
      + '<div class="yh-head"><div><h3>热键 / MIDI / Stream Deck 中控</h3><div class="yh-sub">支持音术默认、rekordbox 风格与自定义录制。单键快捷键只在音术窗口内生效，不会抢占 rekordbox 的 Z/N 等键；Electron 全局热键仅允许带 Alt/Ctrl 修饰的组合。</div></div>'
      + '<div class="yh-actions"><button type="button" class="yh-btn primary" id="ccClose">关闭</button></div></div>'
      + '<div class="cc-sec"><b>快速控制</b><div class="cc-grid">'
      + '<button type="button" class="yh-btn" data-cc-action="toggle_blackout">黑场开关</button>'
      + '<button type="button" class="yh-btn" data-cc-action="blackout_off">关闭黑场</button>'
      + '<button type="button" class="yh-btn" data-cc-action="deck_auto">恢复自动选盘</button>'
      + '<button type="button" class="yh-btn" data-cc-action="deck_lock" data-cc-index="0">锁定 Deck A</button>'
      + '<button type="button" class="yh-btn" data-cc-action="deck_lock" data-cc-index="1">锁定 Deck B</button>'
      + '<button type="button" class="yh-btn" data-cc-action="deck_lock" data-cc-index="2">锁定 Deck C</button>'
      + '<button type="button" class="yh-btn" data-cc-action="deck_lock" data-cc-index="3">锁定 Deck D</button>'
      + '<button type="button" class="yh-btn" data-cc-action="offset_adjust" data-cc-delta="-100">歌词偏移 -100ms</button>'
      + '<button type="button" class="yh-btn" data-cc-action="offset_adjust" data-cc-delta="100">歌词偏移 +100ms</button>'
      + '<button type="button" class="yh-btn" data-cc-action="offset_reset">重置本曲偏移</button>'
      + '</div><div class="cc-row"><label>大屏亮度 <input type="range" id="ccBrightness" min="20" max="100" value="100"></label><button type="button" class="yh-btn" id="ccBrightnessApply">应用亮度</button></div></div>'
      + '<div class="cc-sec"><b>热键映射（可跟随你的习惯）</b><div id="ccHotkeyList" class="cc-hotkeys"><p class="yh-note">正在读取热键配置…</p></div>'
      + '<div class="yh-note">rekordbox 风格参考 Performance 1 双 Deck 布局：<b>Z / N</b> 锁 Deck A/B，<b>C / M</b> 锁 Deck C/D，<b>Q</b> 恢复自动选盘，<b>W / E</b> 调歌词偏移，<b>A</b> 重置偏移，<b>B</b> 黑场；这些单键仅在音术窗口内生效。需要软件最小化时也生效的动作请使用带 Alt/Ctrl 的组合键。点击「录制」后直接按下你习惯的按键即可，Esc 取消。<span id="ccConflictNote"></span></div></div>'
      + '<div class="cc-sec"><b>MIDI 控制器</b><div class="cc-row"><button type="button" class="yh-btn" id="ccMidiEnable">启用 MIDI 输入</button><span id="ccMidiDevices" class="yh-note"></span></div>'
      + '<div class="cc-list cc-midi-map">' + MIDI_MAP.map(x => '<span>' + esc(x[0]) + ' → ' + esc(x[1]) + '</span>').join('') + '</div><div id="ccMidiLast" class="yh-note">最近 MIDI：尚未收到</div></div>'
      + '<div class="cc-sec"><b>Stream Deck / 快捷脚本</b><div class="cc-row"><button type="button" class="yh-btn" id="ccLoadKey">获取控制 Key</button><button type="button" class="yh-btn" id="ccCopyKey">复制控制说明</button></div>'
      + '<pre id="ccKeyBox" class="cc-pre">点击「获取控制 Key」生成 Stream Deck / 快捷脚本示例。</pre>'
      + '<div class="yh-note">Stream Deck：在按钮的 System → Website 中填入控制地址和 JSON 请求体；或使用「Open URL」型插件发送带 key 的 GET/POST 请求。Key 保存在本机 data/control-key.json。</div></div>'
      + '</div>';
    document.body.appendChild(modal);
    modal.addEventListener('click', e => { if (e.target === modal) close(); });
    $('#ccClose').addEventListener('click', close);
    modal.addEventListener('click', e => {
      const b = e.target.closest && e.target.closest('[data-cc-action]');
      if (b) {
        const action = b.getAttribute('data-cc-action');
        const payload = { action };
        if (b.hasAttribute('data-cc-index')) payload.index = Number(b.getAttribute('data-cc-index'));
        if (b.hasAttribute('data-cc-delta')) payload.deltaMs = Number(b.getAttribute('data-cc-delta'));
        doAction(payload);
        return;
      }
      const rec = e.target.closest && e.target.closest('[data-cc-record]');
      if (rec) { beginCapture(rec.getAttribute('data-cc-record')); return; }
      const pre = e.target.closest && e.target.closest('[data-cc-preset]');
      if (pre) {
        const preset = pre.getAttribute('data-cc-preset');
        if (preset === 'custom') return;
        saveHotkeys({ reset: true, preset });
      }
    });
    modal.addEventListener('change', e => {
      const cb = e.target.closest && e.target.closest('[data-cc-global]');
      if (!cb) return;
      const id = cb.getAttribute('data-cc-global');
      const bindings = bindingsFromActions(state.actions);
      if (!bindings[id]) return;
      bindings[id].global = !!cb.checked && bindings[id].key.includes('+');
      saveHotkeys({ preset: 'custom', bindings });
    });
    $('#ccBrightnessApply').addEventListener('click', () => doAction({ action: 'brightness_set', value: Number($('#ccBrightness').value) }));
    $('#ccMidiEnable').addEventListener('click', enableMidi);
    $('#ccLoadKey').addEventListener('click', loadKey);
    $('#ccCopyKey').addEventListener('click', async () => {
      if (!keyInfo) await loadKey();
      const el = $('#ccKeyBox');
      copyText((el && el.textContent) || '', '已复制控制说明');
    });
  }

  const MIDI_MAP = [
    ['Note 36', '锁定 Deck A'], ['Note 37', '锁定 Deck B'], ['Note 38', '锁定 Deck C'], ['Note 39', '锁定 Deck D'],
    ['Note 40', '恢复自动选盘'], ['Note 41', '黑场开关'], ['Note 42', '歌词偏移 -100ms'],
    ['Note 43', '歌词偏移 +100ms'], ['Note 44', '重置本曲偏移']
  ];
  const NOTE_ACTIONS = {
    36: { action: 'deck_lock', index: 0 }, 37: { action: 'deck_lock', index: 1 },
    38: { action: 'deck_lock', index: 2 }, 39: { action: 'deck_lock', index: 3 },
    40: { action: 'deck_auto' }, 41: { action: 'toggle_blackout' },
    42: { action: 'offset_adjust', deltaMs: -100 }, 43: { action: 'offset_adjust', deltaMs: 100 },
    44: { action: 'offset_reset' }
  };

  function handleMidiMessage(e) {
    const d = e && e.data;
    if (!d || d.length < 3) return;
    const status = d[0] & 0xf0, note = d[1], vel = d[2];
    if (status !== 0x90 || !vel) return;
    const act = NOTE_ACTIONS[note];
    if (!act) return;
    midi.last = 'Note ' + note + ' → ' + act.action + (act.index !== undefined ? ' ' + act.index : act.deltaMs !== undefined ? ' ' + (act.deltaMs > 0 ? '+' : '') + act.deltaMs + 'ms' : '');
    const el = $('#ccMidiLast');
    if (el) el.textContent = '最近 MIDI：' + midi.last;
    doAction(act);
  }

  async function enableMidi() {
    if (!navigator.requestMIDIAccess) { toast('当前浏览器不支持 Web MIDI', 'err'); return; }
    try {
      midi.access = await navigator.requestMIDIAccess({ sysex: false });
      const inputs = [];
      midi.access.inputs.forEach(input => inputs.push(input));
      if (!inputs.length) { toast('未发现 MIDI 输入设备，请接入控制器后重试', 'err'); return; }
      inputs.forEach(input => { input.onmidimessage = handleMidiMessage; });
      toast('已监听 ' + inputs.length + ' 个 MIDI 设备', 'ok');
      const listEl = $('#ccMidiDevices');
      if (listEl) listEl.textContent = '已监听：' + inputs.map(i => i.name || 'MIDI 输入').join('、');
    } catch (e) {
      toast('MIDI 授权失败：' + ((e && e.message) || e), 'err');
    }
  }

  async function loadKey() {
    try { keyInfo = await api('/api/control/key'); renderKey(); return keyInfo; } catch (e) { toast(e.message || '读取控制 Key 失败', 'err'); }
  }

  function copyText(text, msg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => toast(msg || '已复制', 'ok')).catch(() => toast('复制失败，请手动选择复制', 'err'));
    } else toast('当前环境不支持自动复制，请手动选择', 'err');
  }

  function renderKey() {
    const box = $('#ccKeyBox');
    if (!box) return;
    if (!keyInfo) { box.textContent = '点击「获取控制 Key」生成 Stream Deck / 快捷脚本示例。'; return; }
    const base = keyInfo.baseUrl || 'http://127.0.0.1:10850';
    const url = keyInfo.actionUrl || (base + '/api/control/action?key=' + keyInfo.key);
    const actions = (keyInfo.actions || []).map(a => '  ' + a.action + '：' + a.label + (a.index !== undefined ? '（index ' + a.index + '）' : a.deltaMs ? '（deltaMs）' : a.value ? '（value ' + a.value + '）' : '')).join('\n');
    box.textContent = '控制地址（POST JSON）：\n' + url + '\n\n示例（Stream Deck “System → Website” 或 curl）：\n'
      + 'curl -X POST "' + url + '" -H "Content-Type: application/json" -d "{\\"action\\":\\"toggle_blackout\\"}"\n'
      + 'curl -X POST "' + url + '" -H "Content-Type: application/json" -d "{\\"action\\":\\"deck_lock\\",\\"index\\":0}"\n'
      + 'curl -X POST "' + url + '" -H "Content-Type: application/json" -d "{\\"action\\":\\"offset_adjust\\",\\"deltaMs\\":-100}"\n\n可用动作：\n' + actions
      + '\n\n也支持请求头 x-yinshu-control-key 代替 URL 中的 key。该 Key 只能执行中控动作，不能读取曲库或工程。';
  }

  function open() { buildUi(); const m = $('#ccModal'); if (m) m.hidden = false; loadHotkeys(); }
  function close() { const m = $('#ccModal'); if (m) m.hidden = true; }

  function onKeydown(e) {
    if (state.capturingId) { finishCapture(e); return; }
    const t = e.target;
    const tag = (t && t.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
    const accel = eventToAccel(e);
    if (!accel) return;
    if (!accel.includes('+') && document.querySelector('.yh-modal:not([hidden])')) return;
    const hit = (state.actions || []).find(a => a.key === accel);
    if (!hit) return;
    if (!hit.local && handleLocalAction(hit.payload && hit.payload.action)) { e.preventDefault(); return; }
    e.preventDefault();
    doAction(hit.payload);
  }

  function init() {
    buildUi();
    loadHotkeys();
    document.addEventListener('keydown', onKeydown, true);
    try {
      if (window.yinshuNative && window.yinshuNative.shortcuts && typeof window.yinshuNative.shortcuts.onAction === 'function') {
        window.yinshuNative.shortcuts.onAction(payload => {
          if (!payload) return;
          if (!handleLocalAction(payload.action)) doAction(payload);
        });
      }
    } catch {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();