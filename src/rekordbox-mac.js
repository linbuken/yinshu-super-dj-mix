'use strict';
/**
 * rekordbox macOS Accessibility 富采集解析（rbprobe-tree/v1 → rbprobe-snapshot/v1）。
 *
 * 设计对齐 3.3.0 现场版的语义多盘规则，但保持为纯函数，方便在 Windows 上单测：
 *  - 窗口状态：最小化 / 弹窗 / 离屏 / 多窗口选主窗口 / 读取截断
 *  - 布局：PERFORMANCE 下 2Deck / 4Deck；Export / Lighting / Edit 判不支持
 *  - 命名 Deck 组：按 AXIdentifier / Title / Description / Value 识别 Deck 1..4
 *  - 几何兜底：标题列、歌手行左对齐、BPM 行、带小数的时钟拼接、Deck 标记列分配
 *  - 每盘状态：observed / empty / stale；空盘文案与省略号截断识别
 *  - 推子：竖向 AXSlider 归一化，按行分组后靠近窗口中心取对应通道
 */

const os = require('node:os');
const ALL_DECKS = [1, 2, 3, 4];

let _userNames = null;
function userNames() {
  if (_userNames) return _userNames;
  _userNames = [];
  try {
    const info = os.userInfo();
    if (info && info.username) _userNames.push(String(info.username));
  } catch {}
  if (os.homedir()) {
    const parts = String(os.homedir()).split(/[\\/]/).filter(Boolean);
    if (parts.length) _userNames.push(parts[parts.length - 1]);
  }
  _userNames = Array.from(new Set(_userNames.filter(n => n && n.length >= 2)));
  return _userNames;
}

function scrubText(input) {
  let text = String(input === null || input === undefined ? '' : input);
  if (!text) return '';
  for (const name of userNames()) {
    try {
      text = text.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[user]');
    } catch {}
  }
  text = text.replace(/(?:[a-zA-Z]+:\/\/|\/Users\/|\/Volumes\/|\/home\/|[A-Za-z]:\\)[^\s]+/g, '[redacted-path-or-url]');
  text = text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted-email]');
  return text;
}

function finiteNum(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function isValidFrame(f) {
  return !!f && [f.x, f.y, f.width, f.height].every(v => Number.isFinite(v)) && f.width > 0 && f.height > 0;
}

function makeFrame(x, y, width, height) {
  const f = { x: Number(x), y: Number(y), width: Number(width), height: Number(height) };
  if (!isValidFrame(f)) return null;
  f.midX = f.x + f.width / 2;
  f.midY = f.y + f.height / 2;
  return f;
}

function frameContains(outer, inner) {
  if (!isValidFrame(outer) || !isValidFrame(inner)) return false;
  return inner.x >= outer.x - 2 && inner.y >= outer.y - 2 &&
    inner.x + inner.width <= outer.x + outer.width + 2 &&
    inner.y + inner.height <= outer.y + outer.height + 2;
}

function normalizeNode(raw) {
  if (!raw || typeof raw !== 'object') return null;
  let frame = null;
  const rf = raw.frame;
  if (rf && typeof rf === 'object') {
    frame = makeFrame(rf.x, rf.y, rf.width !== undefined ? rf.width : rf.w, rf.height !== undefined ? rf.height : rf.h);
  } else if (raw.x !== undefined || raw.y !== undefined) {
    frame = makeFrame(raw.x, raw.y, raw.width !== undefined ? raw.width : raw.w, raw.height !== undefined ? raw.height : raw.h);
  }
  const valueRaw = raw.value !== undefined ? raw.value : (raw.t !== undefined ? raw.t : '');
  const value = valueRaw === null || valueRaw === undefined ? '' : String(valueRaw);
  const valuePresent = raw.value_present !== undefined ? !!raw.value_present
    : (raw.valuePresent !== undefined ? !!raw.valuePresent : (raw.value !== undefined || raw.t !== undefined));
  const readErrors = raw.read_errors !== undefined ? raw.read_errors : (raw.readErrors !== undefined ? raw.readErrors : []);
  const children = Array.isArray(raw.children) ? raw.children.map(normalizeNode).filter(Boolean) : [];
  return {
    role: String(raw.role || ''),
    subrole: String(raw.subrole || ''),
    title: scrubText(raw.title || ''),
    value: scrubText(value),
    valuePresent,
    minValue: finiteNum(raw.min_value !== undefined ? raw.min_value : raw.minValue),
    maxValue: finiteNum(raw.max_value !== undefined ? raw.max_value : raw.maxValue),
    description: scrubText(raw.description || raw.desc || ''),
    identifier: scrubText(raw.identifier || raw.id || ''),
    frame,
    minimized: !!raw.minimized,
    modal: !!raw.modal,
    readErrors: Array.isArray(readErrors) ? readErrors.map(String) : [],
    children
  };
}

function canonical(s) {
  return String(s || '').toLowerCase().replace(/[\s_\-]+/g, '');
}

const LIBRARY_ROLES = new Set(['AXTable', 'AXOutline', 'AXList', 'AXRow', 'AXCell', 'AXBrowser']);

function isLibrary(n) {
  return !!n && LIBRARY_ROLES.has(n.role);
}

function isAuxiliaryWindow(n) {
  if (!n || n.role !== 'AXWindow') return false;
  return (!!n.subrole && n.subrole !== 'AXStandardWindow') ||
    [n.title, n.description].some(s => String(s || '').toLowerCase().includes('tooltip')) ||
    (!!n.frame && (n.frame.width < 320 || n.frame.height < 180));
}

function nodesIn(n, out) {
  const acc = out || [];
  if (!n || isLibrary(n) || n.role === 'AXMenuBar' || isAuxiliaryWindow(n)) return acc;
  acc.push(n);
  for (const c of n.children || []) nodesIn(c, acc);
  return acc;
}

function isEmptyTrack(value) {
  const text = String(value || '').trim().toLowerCase();
  return ['not loaded.', 'not loaded!', 'not loaded', 'no track loaded', '未装载', '未加载', '未载入'].includes(text);
}

/**
 * rekordbox 自身弹窗/底栏提示（试用到期、订阅/license 提醒等）不是曲名。
 * 历史上试用提示 "Trial expires in 25 days." 位于 AXWindow 底部，一旦被几何/字段规则误选为
 * 唱盘曲名，就会触发“只有标题但没有对应音频 → no-deck-file”。所有层统一过滤。
 */
function isSystemNotice(value) {
  const text = String(value || '').trim();
  if (!text) return false;
  return /^(?:your\s+)?(?:free\s+)?trial\b[^]{0,60}\b(?:expire[sd]?|ends?|over|remaining)\b/i.test(text) ||
    /\btrial\s+(?:period|version)\b[^]{0,50}\b(?:expire[sd]?|ends?|over)\b/i.test(text) ||
    /\b(?:trial|subscription|license|licence|membership|plan)\b[^]{0,40}\b(?:has\s+|will\s+|is\s+about\s+to\s+|going\s+to\s+)?(?:expired?|expires|end(?:s|ed)?|cancel(?:l)?ed)\b/i.test(text) ||
    /\b(?:renew|upgrade|subscribe|activate|purchase)\b[^]{0,40}\b(?:trial|subscription|license|licence|membership|plan)\b/i.test(text) ||
    /^(?:please\s+)?(?:renew|upgrade|subscribe|activate)\b[^]{0,50}(?:now|today|to\s+continue)?\.?$/i.test(text) ||
    /试用(?:期|版)?[^]{0,20}(?:还剩|剩余|将在|即将|已到期|已过期)/.test(text) ||
    /(?:订阅|许可证|会员|授权)[^]{0,20}(?:即将)?(?:到期|过期|失效)/.test(text) ||
    /请[^]{0,12}(?:续订|续费|升级|订阅|激活)/.test(text);
}

function deckID(n, relaxed) {
  if (!n) return null;
  const maxW = relaxed ? 64 : 24;
  const maxH = relaxed ? 48 : 18;
  if (n.role === 'AXStaticText' && n.frame && n.frame.width <= maxW && n.frame.height <= maxH) {
    const t = String(n.value || '').trim();
    if (/^[1-4]$/.test(t)) return Number(t);
  }
  const labels = [n.identifier, n.title, n.description, n.role === 'AXStaticText' ? n.value : ''];
  for (const label of labels) {
    const text = canonical(label);
    const m = /^(?:deck|播放器|播放盘)([1-4])$/.exec(text);
    if (m) return Number(m[1]);
  }
  return null;
}

function isDeck(n) {
  return !!n && ['AXGroup', 'AXSplitGroup', 'AXPane'].includes(n.role) && deckID(n) !== null;
}

const FIELD_NAMES = {
  title: ['tracktitle', 'songtitle', 'title', '曲名', '歌曲名', '歌名', '标题'],
  artist: ['artist', 'trackartist', '歌手', '艺术家'],
  bpm: ['bpm', 'tempo', '速度'],
  playing: ['playing', 'playbackstate', '播放状态', 'play/pause', '播放／暂停'],
  master: ['master', '主唱盘'],
  remaining_ms: ['remaining', 'remainingtime', '剩余时间'],
  duration_ms: ['duration', 'totaltime', '总时长'],
  position_ms: ['elapsed', 'elapsedtime', 'position', '已播时间']
};

function fieldValues(deck, field) {
  const names = FIELD_NAMES[field] || [];
  const out = [];
  for (const node of nodesIn(deck)) {
    const labels = [node.identifier, node.description, node.title];
    const matched = labels.some(label => {
      const c = canonical(label);
      if (!names.includes(c)) return false;
      return node.valuePresent || (!!node.title && !names.includes(canonical(node.title)));
    });
    if (!matched) continue;
    // 标签本身绝不当成值返回
    if (node.value) {
      out.push(node.value.trim());
      continue;
    }
    if (!names.includes(canonical(node.title))) {
      out.push(node.title.trim());
      continue;
    }
    out.push('');
  }
  return out;
}

/** 解析 "m:ss" / "h:mm:ss"，小数 1~3 位，Unicode 负号 − 归一化。返回非负毫秒，失败为 null。 */
function timeMS(input) {
  const value = String(input === null || input === undefined ? '' : input).trim().replace(/−/g, '-');
  const text = value.startsWith('-') ? value.slice(1) : value;
  if (!/^[0-9]{1,4}:[0-9]{2}(:[0-9]{2})?(\.[0-9]{1,3})?$/.test(text)) return null;
  const parts = text.split(':');
  if (parts.length !== 2 && parts.length !== 3) return null;
  if (parts.some(p => !p.length)) return null;
  const seconds = Number(parts[parts.length - 1]);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds >= 60) return null;
  const minutes = parseInt(parts[parts.length - 2], 10);
  if (!Number.isFinite(minutes) || minutes < 0 || (parts.length === 3 && minutes >= 60)) return null;
  const hours = parts.length === 3 ? parseInt(parts[0], 10) : 0;
  if (!Number.isFinite(hours) || hours < 0 || hours > 24 || minutes > 1440) return null;
  return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000);
}

function blankDeck(id) {
  return {
    deck_id: id,
    title: null,
    artist: null,
    position_ms: null,
    bpm: null,
    playing: null,
    remaining_ms: null,
    duration_ms: null,
    raw_title: null,
    display_title: null,
    artist_line: null,
    master: null,
    upfader: null,
    transport: null,
    transportSource: ''
  };
}

function isPlayPauseControl(n) {
  if (!n || n.role !== 'AXButton') return false;
  const title = String(n.title || '').trim();
  const desc = String(n.description || '').trim();
  const id = String(n.identifier || '').trim();
  const hay = [title, desc, id].filter(Boolean).join(' ');
  if (/播放\s*[\/／]?\s*暂停|play\s*[\/／]?\s*pause|playpause|play_pause|playback.?toggle/i.test(hay)) return true;
  return /^(play|pause|播放|暂停)$/i.test(title) || /^(play|pause|播放|暂停)$/i.test(desc);
}

function transportRecord(n) {
  if (!n) return null;
  return {
    name: String(n.title || '').trim(),
    description: String(n.description || '').trim(),
    identifier: String(n.identifier || '').trim(),
    value: String(n.value == null ? '' : n.value).trim(),
    valuePresent: !!n.valuePresent
  };
}

function parseDisplayedTrack(raw) {
  const text = String(raw || '').trim();
  const idx = text.indexOf(' - ');
  if (idx > 0 && idx + 3 < text.length) {
    const artist = text.slice(0, idx).trim();
    const title = text.slice(idx + 3).trim();
    if (artist && title) return { title, artist };
  }
  return { title: text, artist: null };
}

function parseBoolText(value) {
  const v = String(value || '').toLowerCase();
  if (['1', 'true', 'on', 'playing', '播放中'].includes(v)) return true;
  if (['0', 'false', 'off', 'paused', 'stopped', '已暂停', '暂停'].includes(v)) return false;
  return null;
}

function applyNamedFields(deck, out) {
  for (const field of ['artist', 'bpm', 'playing', 'master', 'remaining_ms', 'duration_ms', 'position_ms']) {
    const values = fieldValues(deck, field);
    if (values.length !== 1) continue;
    const value = values[0];
    if (field === 'artist') out.artist = value || null;
    else if (field === 'bpm') {
      const bpm = Number(value);
      if (Number.isFinite(bpm) && bpm >= 20 && bpm <= 400) out.bpm = bpm;
    } else if (field === 'playing' || field === 'master') {
      const b = parseBoolText(value);
      if (b !== null) out[field] = b;
    } else {
      const ms = timeMS(value);
      if (ms !== null) out[field] = ms;
    }
  }
  if (out.duration_ms === null && Number.isFinite(out.position_ms) && Number.isFinite(out.remaining_ms)) {
    out.duration_ms = out.position_ms + out.remaining_ms;
  }
}

function decksFromNamedGroups(ordered) {
  const decks = [];
  const states = [];
  ordered.forEach((deck, index) => {
    const titles = fieldValues(deck, 'title');
    const out = blankDeck(index + 1);
    let state;
    if (nodesIn(deck).some(n => n.readErrors && n.readErrors.length) ||
        titles.length !== 1 || titles[0].includes('…') || titles[0].endsWith('...') || isSystemNotice(titles[0])) {
      state = 'stale';
    } else if (!titles[0] || isEmptyTrack(titles[0])) {
      state = 'empty';
    } else {
      state = 'observed';
      out.title = titles[0];
      out.raw_title = titles[0];
      out.display_title = titles[0];
      applyNamedFields(deck, out);
      out.artist_line = out.artist;
    }
    states.push(state);
    decks.push(out);
  });
  return { decks, states };
}

function applyNeighborFields(texts, titleFrame, out) {
  const titleY = titleFrame.y;
  const neighbors = texts.filter(it => it.frame.y >= titleY - 4 && Math.abs(it.frame.y - titleY) <= 40);
  const bpms = [];
  for (const it of neighbors) {
    const value = String(it.node.value || '').trim();
    if (!/^\d{2,3}(\.\d+)?$/.test(value)) continue;
    const bpm = Number(value);
    if (Number.isFinite(bpm) && bpm >= 20 && bpm <= 400) bpms.push(bpm);
  }
  if (bpms.length === 1) out.bpm = bpms[0];
  // ID3 歌手紧贴标题下方并与标题左对齐，不是标题的前缀；避免把无关更左的文本当成歌手
  const artists = neighbors.filter(it => it.frame.y > titleY + 10 && Math.abs(it.frame.x - titleFrame.x) <= 3);
  if (artists.length === 1) out.artist_line = String(artists[0].node.value || '').trim() || null;
  const rem = [];
  const pos = [];
  for (const item of neighbors) {
    let raw = String(item.node.value || '').trim().replace(/−/g, '-');
    if (timeMS(raw) !== null && !raw.includes('.')) {
      const decimals = neighbors.filter(it =>
        Math.abs(it.frame.y - item.frame.y) <= 2 &&
        Math.abs(it.frame.x - (item.frame.x + item.frame.width)) <= 3 &&
        /^\.[0-9]{1,3}$/.test(String(it.node.value || '').trim()));
      if (decimals.length === 1) raw += String(decimals[0].node.value || '').trim();
    }
    const ms = timeMS(raw);
    if (ms === null) continue;
    if (raw.startsWith('-')) rem.push(ms);
    else pos.push(ms);
  }
  if (rem.length === 1) out.remaining_ms = rem[0];
  if (pos.length === 1) out.position_ms = pos[0];
  if (rem.length === 1 && pos.length === 1) out.duration_ms = rem[0] + pos[0];
}

function decksFromGeometry(all, wf, count) {
  const texts = [];
  for (const n of all) {
    if (n.role !== 'AXStaticText' || !isValidFrame(n.frame)) continue;
    if (!String(n.value || '').trim()) continue;
    texts.push({ node: n, frame: n.frame });
  }
  const minTitleWidth = Math.min(200, wf.width / 6);
  const candidates = texts.filter(it => {
    const text = String(it.node.value || '').trim();
    const f = it.frame;
    const numeric = text !== '' && Number.isFinite(Number(text));
    if (!(frameContains(wf, f) &&
      f.width >= minTitleWidth && f.height >= 16 && f.height <= 32 &&
      f.y >= wf.y + 60 && f.y <= wf.y + wf.height * 0.65 &&
      text.length >= 2 && timeMS(text) === null && !numeric && deckID(it.node) === null && !isSystemNotice(text))) return false;
    // Windows UIA 的曲库列表头可能作为独立文本泄漏出来（如 Preview / Track Title 一排）：
    // 同一行出现 >=5 个窄而矮的文本时判为表头，避免把列标题当唱盘曲名。
    let headerPeers = 0;
    for (const other of texts) {
      const of = other.frame;
      if (Math.abs(of.y - f.y) > 2 || of.height < 10 || of.height > 16 || of.width < 80) continue;
      const ot = String(other.node.value || '').trim();
      if (ot.length < 2 || ot.length > 24 || timeMS(ot) !== null || deckID(other.node) !== null) continue;
      headerPeers++;
    }
    return headerPeers < 5;
  });
  // 标题下方紧邻的歌手行不是第二个标题
  const titles = candidates.filter(item => !candidates.some(other =>
    other.frame.y < item.frame.y && item.frame.y - other.frame.y <= 32 &&
    Math.abs(other.frame.x - item.frame.x) < 6 && other.frame.width >= item.frame.width))
    .sort((a, b) => Math.abs(a.frame.y - b.frame.y) <= 8 ? a.frame.x - b.frame.x : a.frame.y - b.frame.y);
  if (!titles.length || titles.length > count) return null;

  const allStrictMarkers = [];
  for (const n of all) {
    const id = deckID(n, false);
    if (id !== null && n.frame && frameContains(wf, n.frame)) allStrictMarkers.push({ id, frame: n.frame });
  }
  const headerStrict = allStrictMarkers.filter(m => titles.some(t => Math.abs(t.frame.y - m.frame.y) <= 44));
  const setComplete = arr => arr.length === count && new Set(arr.map(m => m.id)).size === count && arr.every(m => m.id >= 1 && m.id <= count);
  let markers = setComplete(headerStrict) ? headerStrict : allStrictMarkers;
  const strictOk = setComplete(markers);
  let allRelaxedMarkers = markers;
  let headerRelaxed = markers;
  if (!strictOk) {
    allRelaxedMarkers = [];
    for (const n of all) {
      const id = deckID(n, true);
      if (id !== null && n.frame && frameContains(wf, n.frame)) allRelaxedMarkers.push({ id, frame: n.frame });
    }
    headerRelaxed = allRelaxedMarkers.filter(m => titles.some(t => Math.abs(t.frame.y - m.frame.y) <= 44));
    markers = setComplete(headerRelaxed) ? headerRelaxed : allRelaxedMarkers;
  }
  const completeMarkers = setComplete(markers);
  if (count === 4 && titles.length < count && !completeMarkers) return null;

  function markerSlot(f) {
    if (!completeMarkers) return null;
    let row = markers[0];
    for (const m of markers) if (Math.abs(m.frame.y - f.y) < Math.abs(row.frame.y - f.y)) row = m;
    const peers = markers.filter(m => Math.abs(m.frame.y - row.frame.y) <= 8).sort((a, b) => a.frame.x - b.frame.x);
    let chosen = peers[0];
    for (const p of peers) if (p.frame.x <= f.midX + 8) chosen = p;
    return chosen.id - 1;
  }
  function nearest(f) {
    let row = 0;
    for (let i = 1; i < titles.length; i++) {
      if (Math.abs(titles[i].frame.y - f.y) < Math.abs(titles[row].frame.y - f.y)) row = i;
    }
    const peers = titles.map((t, i) => i).filter(i => Math.abs(titles[i].frame.y - titles[row].frame.y) <= 8);
    let chosen = peers[0];
    for (const i of peers) if (titles[i].frame.x <= f.midX + 8) chosen = i;
    return chosen;
  }
  const decks = ALL_DECKS.slice(0, count).map(id => blankDeck(id));
  const states = new Array(count).fill('empty');
  const used = new Set();
  for (let index = 0; index < titles.length; index++) {
    const item = titles[index];
    const sideOf = f => f.midX < wf.midX ? 0 : 1;
    const slot = markerSlot(item.frame) ?? ((count === 2 && titles.length === 1) ? sideOf(item.frame) : index);
    if (slot < 0 || slot >= count || used.has(slot)) return null;
    used.add(slot);
    const raw = String(item.node.value || '').trim();
    if (isEmptyTrack(raw)) continue;
    if (raw.includes('…') || raw.endsWith('...')) { states[slot] = 'stale'; continue; }
    const parsed = parseDisplayedTrack(raw);
    const out = blankDeck(slot + 1);
    out.title = parsed.title;
    out.display_title = raw;
    out.raw_title = raw;
    if (parsed.artist) out.artist = parsed.artist;
    const sameDeck = f => {
      const m = markerSlot(f);
      if (m !== null) return m === slot;
      if (count === 2) return sideOf(f) === slot;
      return nearest(f) === index;
    };
    const neighbors = texts.filter(it => sameDeck(it.frame) && it.node.value !== item.node.value);
    applyNeighborFields(neighbors, item.frame, out);
    const controls = all.filter(n => n.role === 'AXButton' && n.frame && sameDeck(n.frame));
    const masterValues = controls
      .filter(n => String(n.title || '').trim().toLowerCase() === 'master' && n.valuePresent)
      .map(n => String(n.value || '').toLowerCase());
    if (masterValues.length === 1) {
      if (['1', 'true', 'on'].includes(masterValues[0])) out.master = true;
      else if (['0', 'false', 'off'].includes(masterValues[0])) out.master = false;
    }
    // 播放/暂停按钮：兼容不同语言、半角斜杠、AutomationId 与 HelpText；
    // 同时保留原始控制信息，供桥接层做失效判定与诊断。
    const transportControls = controls.filter(isPlayPauseControl);
    const chosenTransport = transportControls.find(n => n.valuePresent)
      || transportControls[0]
      || null;
    if (chosenTransport) {
      out.transport = transportRecord(chosenTransport);
      out.transportSource = 'button';
      if (chosenTransport.valuePresent) {
        const v = String(chosenTransport.value || '').toLowerCase();
        if (['1', 'true', 'on'].includes(v)) out.playing = true;
        else if (['0', 'false', 'off'].includes(v)) out.playing = false;
      }
    }
    decks[slot] = out;
    states[slot] = 'observed';
  }
  // 几何布局没有命名 Deck 组，只把落在唱盘标题区附近的读取错误标成该盘 stale
  for (const n of all) {
    if (!n.readErrors || !n.readErrors.length) continue;
    if (!isValidFrame(n.frame) || !frameContains(wf, n.frame)) continue;
    const sideOf = f => f.midX < wf.midX ? 0 : 1;
    const slot = markerSlot(n.frame) ?? (count === 2 ? sideOf(n.frame) : null);
    if (slot === null || slot < 0 || slot >= count) continue;
    const title = titles.find(t => (markerSlot(t.frame) ?? (count === 2 ? sideOf(t.frame) : -1)) === slot);
    const marker = markers.find(m => m.id === slot + 1);
    let peer = titles[0];
    for (const t of titles) if (Math.abs(t.frame.y - n.frame.y) < Math.abs(peer.frame.y - n.frame.y)) peer = t;
    const headerY = title ? title.frame.y : (marker ? marker.frame.y : (peer ? peer.frame.y : null));
    if (headerY !== null && Math.abs(n.frame.y - headerY) <= 40) {
      states[slot] = 'stale';
      decks[slot] = blankDeck(slot + 1);
    }
  }
  return { decks, states };
}

function findUpfaders(all, wf, count) {
  const cands = [];
  for (const n of all) {
    if (n.role !== 'AXSlider' || !isValidFrame(n.frame) || !frameContains(wf, n.frame)) continue;
    const f = n.frame;
    // 竖向通道推子高于宽（约 24x56）；排除旋钮（约 24x24）与横向交叉推子
    if (!(f.height > f.width * 1.3)) continue;
    if (!n.valuePresent) continue;
    const rawVal = Number(String(n.value || '').trim());
    if (!Number.isFinite(rawVal)) continue;
    let norm;
    if (n.minValue !== null && n.maxValue !== null) {
      const lo = n.minValue, hi = n.maxValue;
      if (Math.abs(lo) <= 0.001 && Math.abs(hi - 100) <= 0.001 && rawVal >= -0.001 && rawVal <= 100.001) {
        norm = Math.min(1, Math.max(0, rawVal / 100));
      } else if (Math.abs(lo) <= 0.001 && Math.abs(hi - 1) <= 0.001 && rawVal >= -0.001 && rawVal <= 1.001) {
        norm = Math.min(1, Math.max(0, rawVal));
      } else {
        // 排除双极 tempo/pitch（-6..+6、-10..+10）和 EQ（-50..+50）
        continue;
      }
    } else {
      if (rawVal < 0 || rawVal > 100) continue;
      norm = rawVal > 1 ? Math.min(1, Math.max(0, rawVal / 100)) : rawVal;
    }
    const desc = String(n.description || '');
    cands.push({ frame: f, norm: Math.round(norm * 10000) / 10000, isChannelFader: /^Channel Fader:/i.test(desc) });
  }
  const empty = new Array(count).fill(null);
  if (cands.length < 2) return empty;
  // 真实 rekordbox 7 的通道推子 description 以 Channel Fader: 开头；优先用它们，避免误选其它竖向 Slider
  const described = cands.filter(c => c.isChannelFader);
  const pool = described.length >= 2 ? described : cands;
  // 同 y、同高度的竖向推子归为一组（通道推子排）
  const groups = [];
  for (const c of pool) {
    const g = groups.find(gp => Math.abs(gp[0].frame.y - c.frame.y) <= 12 && Math.abs(gp[0].frame.height - c.frame.height) <= 8);
    if (g) g.push(c); else groups.push([c]);
  }
  const validGroups = groups.filter(g => g.length >= 2 && g.length <= Math.max(4, count));
  if (!validGroups.length) return empty;
  const avgMid = g => g.reduce((s, c) => s + c.frame.midX, 0) / g.length;
  let chosen = null;
  for (const g of validGroups) {
    if (!chosen) { chosen = g; continue; }
    const gExact = g.length === count ? 0 : 1;
    const cExact = chosen.length === count ? 0 : 1;
    if (gExact !== cExact) { if (gExact < cExact) chosen = g; continue; }
    if (Math.abs(avgMid(g) - wf.midX) < Math.abs(avgMid(chosen) - wf.midX)) chosen = g;
  }
  const sorted = chosen.sort((a, b) => a.frame.x - b.frame.x);
  const out = new Array(count).fill(null);
  for (let i = 0; i < Math.min(count, sorted.length); i++) out[i] = sorted[i].norm;
  return out;
}

function detectLayout(all) {
  const controlRoles = new Set(['AXWindow', 'AXPopUpButton', 'AXMenuButton', 'AXComboBox', 'AXButton', 'AXStaticText']);
  const tokens = [];
  for (const n of all) {
    const role = controlRoles.has(n.role) || ['mode', 'layout'].includes(canonical(n.identifier));
    if (!role) continue;
    // 只读可见文本/选中值；Windows UIA 的 HelpText 常带整段说明（同时提到 2-Deck、4-Deck），
    // 会把实际选中的 2Deck 误判成 4Deck。
    tokens.push(canonical(n.title), canonical(n.value));
  }
  const hasPerf = tokens.some(t => t.includes('performance') || t.includes('演奏') || t.includes('表演'));
  const popupRoles = new Set(['AXPopUpButton', 'AXMenuButton', 'AXComboBox']);
  const popupModes = [];
  for (const n of all) {
    if (!popupRoles.has(n.role)) continue;
    popupModes.push(canonical(n.title), canonical(n.value));
  }
  let blockedMode = '';
  for (const m of ['export', 'lighting', 'edit']) {
    if (popupModes.includes(m)) { blockedMode = m; break; }
  }
  let mode = 'unknown';
  if (tokens.some(t => t.includes('4deck') || t.includes('四盘') || t.includes('4唱盘'))) mode = '4Deck';
  else if (tokens.some(t => t.includes('2deck') || t.includes('双盘') || t.includes('2唱盘'))) mode = '2Deck';
  else if (hasPerf) mode = 'PERFORMANCE';
  else if (blockedMode) mode = blockedMode.toUpperCase();
  const blocked = !!blockedMode && !hasPerf;
  let count = null;
  if (!blocked) {
    if (mode === '4Deck') count = 4;
    else if (mode === '2Deck' || mode === 'PERFORMANCE') count = 2;
  }
  return { mode, blocked, count };
}

function selectedDeckCount(all) {
  return detectLayout(all).count;
}

function isWindowOffscreen(frame, displays) {
  if (!isValidFrame(frame) || !Array.isArray(displays) || !displays.length) return false;
  return !displays.some(d => {
    if (!d) return false;
    const df = { x: Number(d.x), y: Number(d.y), width: Number(d.width !== undefined ? d.width : d.w), height: Number(d.height !== undefined ? d.height : d.h) };
    if (!isValidFrame(df)) return false;
    const overlapW = Math.min(frame.x + frame.width, df.x + df.width) - Math.max(frame.x, df.x);
    const overlapH = Math.min(frame.y + frame.height, df.y + df.height) - Math.max(frame.x, df.y);
    return overlapW > 2 && overlapH > 2;
  });
}

function extractCapture(capture) {
  const input = capture && typeof capture === 'object' ? capture : {};
  const roots = Array.isArray(input.roots) ? input.roots.map(normalizeNode).filter(Boolean) : [];
  const errors = Array.isArray(input.errors) ? input.errors.map(String) : [];
  const meta = {
    schema: 'rbprobe-snapshot/v1',
    rules: 'semantic-multideck-330',
    status: String(input.status || 'read_error'),
    app_version: input.app_version || 'unknown',
    deck_1_state: 'stale',
    deck_2_state: 'stale'
  };
  function result(decks, confidence, notes, extra) {
    return Object.assign({
      source: input.platform || 'ax',
      instance_id: input.instance_id || null,
      observed_at_monotonic: finiteNum(input.captured_at_monotonic) || 0,
      observed_at_ms: finiteNum(input.observed_at_ms),
      confidence,
      notes: notes || '',
      meta,
      decks
    }, extra || {});
  }
  function failure(status, reason, code, empty) {
    meta.status = status;
    meta.failure_reason = code || status;
    meta.deck_1_state = empty ? 'empty' : 'stale';
    meta.deck_2_state = empty ? 'empty' : 'stale';
    const decks = [blankDeck(1), blankDeck(2)].map(d => Object.assign(d, { state: empty ? 'empty' : 'stale' }));
    return result(decks, empty ? 'empty' : 'stale', reason, {
      status,
      reason,
      code: code || status,
      layoutMode: null,
      layoutCount: 0
    });
  }
  if (input.schema !== 'rbprobe-tree/v1' || !['ax', 'uia'].includes(input.platform || 'ax') ||
      !Number.isFinite(Number(input.captured_at_monotonic)) || Number(input.captured_at_monotonic) < 0) {
    return failure('invalid_capture', '不支持的采集格式', 'invalid_capture');
  }
  if (input.status !== 'ready') {
    const st = String(input.status);
    return failure(st, input.reason || st, input.reason_code || st, st === 'not_running');
  }
  if (errors.includes('ax_read_-25211')) return failure('permission_denied', '辅助功能访问被系统拒绝', 'accessibility_denied');
  if (input.truncated) meta.warning = errors.concat(['tree_truncated']).join(',');
  else if (errors.length) meta.warning = errors.join(',');
  if (input.truncated) meta.truncated = true;

  const tree = [];
  for (const r of roots) nodesIn(r, tree);
  // nodesIn 会先剔除辅助窗(AXWindow 且 subrole≠AXStandardWindow/尺寸过小)，所以这里不能按
  // role==='AXWindow' 再筛一遍 size——否则主窗口被过滤后就再也找不到。
  // 先取所有非最小化窗口；为空时才退回「窗口虽小但仍是标准窗口」的瞬时态。
  let visible = tree.filter(n => n.role === 'AXWindow' && !n.minimized && isValidFrame(n.frame));
  if (!visible.length) {
    visible = [];
    const collectWindows = n => {
      if (!n) return;
      if (n.role === 'AXWindow' && !n.minimized) visible.push(n);
      for (const c of n.children || []) collectWindows(c);
    };
    for (const r of roots) collectWindows(normalizeNode(r));
  }
  if (!visible.length && tree.some(n => n.minimized)) return failure('minimized', 'rekordbox 窗口已最小化', 'minimized');
  if (tree.some(n => n.modal || n.role === 'AXSheet' || n.role === 'AXDialog')) {
    return failure('modal', '有对话框，暂停读取', 'modal');
  }
  // 多窗口（视频窗/副窗）时：优先标题含 rekordbox 且面积最大的可见主窗口
  let window = null;
  let bestScore = -Infinity;
  for (const w of visible) {
    const titled = String(w.title || '').toLowerCase().includes('rekordbox') ? 1 : 0;
    const area = w.frame.width * w.frame.height;
    const score = titled * 1e9 + area;
    if (score > bestScore) { window = w; bestScore = score; }
  }
  if (!window || !isValidFrame(window.frame)) {
    if (input.truncated) return failure('incomplete_tree', '读取超限或中断，已清空', 'tree_truncated');
    return failure('window_unavailable', '需要唯一可读主窗口', 'no_main_window');
  }
  if (isWindowOffscreen(window.frame, input.displays || input.screens)) {
    return failure('offscreen', 'rekordbox 窗口不在可见屏幕内', 'window_offscreen');
  }
  const wf = window.frame;
  const all = nodesIn(window);
  const layout = detectLayout(all);
  let layoutMode = layout.mode;
  let count;
  if (layout.count) {
    count = layout.count;
  } else {
    if (layout.blocked || ['EXPORT', 'LIGHTING'].includes(layout.mode)) {
      return failure('unsupported_layout', '请切到 PERFORMANCE 模式，支持横排、竖排及双盘、四盘', 'mode_unsupported');
    }
    // rekordbox 6 / 旧版 Intel 不暴露模式文本时，先尝试直接读双盘再失败
    if (decksFromGeometry(all, wf, 2) !== null || all.some(isDeck)) {
      count = 2;
      layoutMode = layoutMode === 'unknown' ? '2Deck' : layoutMode;
    } else if (input.truncated) {
      return failure('incomplete_tree', '读取超限或中断，已清空', 'tree_truncated');
    } else {
      return failure('layout_unreadable', '读不到布局选择信息，请保持主窗口展开并重新检测权限', 'layout_selector_unreadable');
    }
  }
  const candidates = all.filter(isDeck);
  let filled;
  if (candidates.length) {
    const ordered = candidates.slice().sort((a, b) => (deckID(a) || 9) - (deckID(b) || 9));
    const ids = ordered.map(n => deckID(n));
    let validNamed = ids.length === count && ids.every((id, i) => id === i + 1) &&
      ordered.every(n => n.frame && frameContains(wf, n.frame));
    if (validNamed) {
      for (let i = 0; i < ordered.length; i++) {
        for (let j = i + 1; j < ordered.length; j++) {
          const a = ordered[i].frame, b = ordered[j].frame;
          const overlapW = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
          const overlapH = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
          if (overlapW > 2 && overlapH > 2) validNamed = false;
        }
      }
    }
    if (validNamed) {
      filled = decksFromNamedGroups(ordered);
      // Windows UIA 的 Deck 容器可能只有标题、没有 Title/Artist 字段标识：
      // 命名分组读不到可播曲目时回退几何解析，避免整窗误判 stale。
      if (!filled.states.includes('observed')) {
        const geo = decksFromGeometry(all, wf, count);
        if (geo && geo.states.includes('observed')) filled = geo;
      }
    } else {
      filled = decksFromGeometry(all, wf, count);
      if (!filled) return failure('unsupported_layout', '唱盘区域缺失、重复或超出窗口', 'deck_regions_invalid');
    }
  } else {
    filled = decksFromGeometry(all, wf, count);
  }
  if (!filled) return failure('fields_unreadable', '已读取布局，暂时读不到唱盘标题', 'deck_fields_unreadable');
  const decks = filled.decks;
  const states = filled.states;
  // 最后一道防线：任何路径（命名分组/几何/历史兼容）带出的系统提示都不允许成为曲名
  for (let i = 0; i < decks.length; i++) {
    if (decks[i] && (isSystemNotice(decks[i].title) || isSystemNotice(decks[i].display_title) || isSystemNotice(decks[i].raw_title))) {
      decks[i] = blankDeck(i + 1);
      states[i] = 'empty';
    }
  }
  const upfaders = findUpfaders(all, wf, decks.length);
  for (let i = 0; i < decks.length && i < upfaders.length; i++) {
    if (upfaders[i] !== null) decks[i].upfader = upfaders[i];
  }
  states.forEach((st, i) => {
    meta['deck_' + (i + 1) + '_state'] = st;
    decks[i].state = st;
  });
  meta.layout_mode = layoutMode;
  meta.deck_count = count;
  meta.window_title = window.title || '';
  meta.window_frame = { x: wf.x, y: wf.y, width: wf.width, height: wf.height };
  const confidence = states.includes('stale') ? 'stale' : (states.includes('observed') ? 'observed' : 'empty');
  meta.status = confidence === 'stale' ? 'fields_unreadable' : 'ready';
  const outStatus = meta.status;
  return result(decks, confidence, '仅为装载信息；空值表示不可读，不代表音频出声或已同步位置', {
    status: outStatus,
    reason: outStatus === 'fields_unreadable' ? (states.includes('stale') ? '部分唱盘读取失败或截断' : '未读到可用曲目') : '',
    code: outStatus === 'fields_unreadable' ? 'fields_unreadable' : '',
    layoutMode,
    layoutCount: count,
    windowTitle: window.title || '',
    windowFrame: meta.window_frame,
    truncated: !!input.truncated
  });
}

module.exports = {
  extractCapture,
  normalizeNode,
  scrubText,
  nodesIn,
  isLibrary,
  isAuxiliaryWindow,
  canonical,
  isEmptyTrack,
  isSystemNotice,
  deckID,
  isDeck,
  fieldValues,
  timeMS,
  parseDisplayedTrack,
  blankDeck,
  applyNamedFields,
  decksFromNamedGroups,
  applyNeighborFields,
  decksFromGeometry,
  findUpfaders,
  detectLayout,
  selectedDeckCount,
  frameContains
};