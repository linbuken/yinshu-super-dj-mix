/* 歌曲同步面板：歌词样式 / 素材商城 / 大屏互动 共用 */
(function () {
  'use strict';
  const STORAGE_FOLLOW = 'lyriclab.trackSync.autoFollow';
  const STORAGE_RECOGNIZE = 'lyriclab.trackSync.autoRecognize';

  function readBool(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (raw === '1') return true;
      if (raw === '0') return false;
    } catch {}
    return fallback;
  }
  function writeBool(key, val) {
    try { localStorage.setItem(key, val ? '1' : '0'); } catch {}
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }
  function fmtMs(ms) {
    const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
  }
  function lyricSparseNote(tl, lineCount) {
    const segs = (tl && Array.isArray(tl.segments)) ? tl.segments : [];
    const count = Number(lineCount != null ? lineCount : segs.length) || 0;
    const firstStart = segs.length ? Number(segs[0].startMs) || 0 : 0;
    if (count <= 1) {
      return '；注意：仅识别到 ' + count + ' 句歌词' + (firstStart > 2000 ? '（位于 ' + fmtMs(firstStart) + '）' : '') + '，前段可能没有演唱内容或识别不完整';
    }
    if (firstStart > 30000) return '；注意：第一句歌词从 ' + fmtMs(firstStart) + ' 开始，前段可能无歌词';
    return '';
  }

  const state = {
    live: null,
    manual: null,
    track: null,
    binding: null,
    screenTrack: null,
    library: [],
    libraryLoaded: false,
    autoFollow: readBool(STORAGE_FOLLOW, true),
    autoRecognize: readBool(STORAGE_RECOGNIZE, true),
    busy: '',
    msg: '',
    msgKind: '',
    noFileHint: null,
    recogError: null,
    recognizingKey: '',
    recognizingAt: 0
  };

  // 「读盘曲目没有文件路径、本地也找不到音频」提示：按曲目 key 记住，换歌自动失效。
  function trackKeyOf(track) {
    if (!track) return '';
    if (track.trackKey) return String(track.trackKey);
    return (track.file ? ('f:' + String(track.file).toLowerCase()) : ((track.artist || '') + '|' + (track.title || '')));
  }
  function noFileHintKey() {
    const track = state.track;
    if (!track) return '';
    return trackKeyOf(track);
  }
  function currentNoFileHint() {
    const h = state.noFileHint;
    if (!h) return null;
    const k = noFileHintKey();
    // 能算出现曲目 key 且不一致 → 已换歌，旧提示不再显示；算不出（还未拿到 state.track）时先按旧提示展示
    if (h.key && k && h.key !== k) return null;
    return h;
  }
  function showNoFileHint(info) {
    const key = (info && info.key) || noFileHintKey();
    state.noFileHint = {
      key: key || '',
      title: (info && info.title) || (state.track && state.track.title) || '',
      artist: (info && info.artist) || (state.track && state.track.artist) || '',
      message: (info && info.message) || '',
      at: Date.now()
    };
    updateView();
    return state.noFileHint;
  }
  function clearNoFileHint() { state.noFileHint = null; updateView(); }
  function noFileHintForTrackKey(trackKey) { return !!(state.noFileHint && state.noFileHint.key === trackKey); }
  function isNoFileCode(code) { return code === 'no-file' || code === 'no-deck-file'; }

  // 「未识别」后面那个「查看错误」按钮用的最近一次识别失败详情（自动/手动都会记下来）
  function currentRecogError() {
    const e = state.recogError;
    if (!e) return null;
    const k = noFileHintKey();
    if (e.key && k && e.key !== k) return null;
    return e;
  }
  function showRecogError(info) {
    const key = (info && info.key) || noFileHintKey();
    state.recogError = {
      key: key || '',
      code: (info && info.code) || '',
      message: (info && info.message) || '',
      title: (info && info.title) || (state.track && state.track.title) || '',
      artist: (info && info.artist) || (state.track && state.track.artist) || '',
      at: Date.now()
    };
    updateView();
    return state.recogError;
  }
  function clearRecogError() { state.recogError = null; updateView(); }

  function activeTrackKeys() {
    const t = state.track || state.manual;
    const keys = [];
    if (t) {
      const k = trackKeyOf(t);
      if (k) keys.push(k);
      if (t.file) keys.push('f:' + String(t.file).toLowerCase());
      if (t.title || t.artist) keys.push((t.artist || '') + '|' + (t.title || ''));
    }
    const lv = state.live;
    if (lv) {
      if (lv.file) keys.push('f:' + String(lv.file).toLowerCase());
      if (lv.title || lv.artist) keys.push((lv.artist || '') + '|' + (lv.title || ''));
    }
    return keys.filter((x, i, a) => x && a.indexOf(x) === i);
  }
  function isRecognizingCurrent() {
    if (state.busy === 'recognize') return true;
    if (!state.recognizingKey) return false;
    const keys = activeTrackKeys();
    return !keys.length || keys.indexOf(state.recognizingKey) >= 0;
  }
  /** 自动识别流程（首页自动跟随 / 随音乐切换）开始时调用，驱动「识别中…」状态。 */
  function beginRecognize(info) {
    const t = (info && info.track) || state.track || state.manual;
    const key = (info && info.key) || (t ? trackKeyOf(t) : '');
    state.recognizingKey = key || '';
    state.recognizingAt = Date.now();
    state.recogError = null;
    updateView();
  }
  /** 识别结束（成功/失败）时调用；传 track/key 时只清对应曲目，避免旧请求盖掉新曲目的识别中状态。 */
  function endRecognize(info) {
    if (info && (info.track || info.key)) {
      const key = info.key || (info.track ? trackKeyOf(info.track) : '');
      if (key && state.recognizingKey && state.recognizingKey !== key) return;
    }
    state.recognizingKey = '';
    state.recognizingAt = 0;
    updateView();
  }

  let lastActiveSrc = '';
  let lastLiveKey = '';
  let refreshing = false;
  let refreshQueued = false;

  async function tsApi(path, opts) {
    const r = await fetch(path, {
      cache: 'no-store',
      ...(opts || {}),
      headers: { ...(opts && opts.headers ? opts.headers : {}) }
    });
    let data = {};
    try { data = await r.json(); } catch {}
    if (!r.ok || data.ok === false) {
      const err = new Error(data.error || ('请求失败（' + r.status + '）'));
      err.code = data.code || '';
      err.status = r.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function mountPanels() {
    document.querySelectorAll('[data-track-sync-mount]').forEach(mount => {
      mount.innerHTML = `
      <div class="trackSyncPanel" data-track-sync-panel>
        <div class="tsHead">
          <div class="tsNow">
            <span class="tsPill">歌曲同步</span>
            <div class="tsTitles">
              <div class="tsTitleRow">
                <b data-ts="title">等待现场歌曲…</b>
                <button type="button" class="tsNoFileHint" data-ts="nofilehint" hidden title="点击查看解决方法">⚠ 没找到这首歌的音频文件 · 查看解决方法</button>
                <button type="button" class="tsHowBtn" data-ts="howto" hidden title="查看 Serato / rekordbox 连接与配置方法">连接方法</button>
                <span class="tsLiveWarn" data-ts="livewarn" hidden></span>
              </div>
            </div>
          </div>
          <div class="tsChips">
            <button type="button" class="tsChip tsChipBtn" data-ts="chip-recognize" title="尚未识别歌词">待识别</button>
            <span class="tsChip" data-ts="chip-screen">未上屏</span>
            <span class="tsChip" data-ts="chip-writeback">未写回</span>
          </div>
        </div>
        <div class="tsControls">
          <label class="tsField"><span>当前歌曲</span>
            <select data-ts="pick" aria-label="选择要同步的歌曲"><option value="">现场读盘曲目</option></select>
          </label>
          <div class="tsActions tsActionsInline">
            <button type="button" class="tsBtn primary" data-ts="recognize">识别当前歌曲</button>
            <button type="button" class="tsBtn" data-ts="preview">大屏预览</button>
            <button type="button" class="tsBtn" data-ts="screen">写入大屏</button>
            <button type="button" class="tsBtn" data-ts="clear">清屏</button>
          </div>
          <span class="tsSpacer"></span>
          <label class="tsField tsWrite"><span>写回</span>
            <select data-ts="writeTarget" aria-label="写回读盘软件目标"></select>
          </label>
          <button type="button" class="tsBtn" data-ts="writeback">写回读盘软件</button>
        </div>
      </div>`;
    });
  }

  function panelEls() {
    return Array.from(document.querySelectorAll('[data-track-sync-panel]'));
  }
  function setAll(attr, fn) {
    panelEls().forEach(panel => {
      panel.querySelectorAll('[data-ts="' + attr + '"]').forEach(el => fn(el, panel));
    });
  }

  function renderPickOptions() {
    const opts = ['<option value="">现场读盘曲目</option>'];
    const manualKey = state.manual && state.manual.songId ? '' : '__manual__';
    if (state.manual && !state.manual.songId) {
      const label = [state.manual.artist, state.manual.title].filter(Boolean).join(' - ') || '手动选择';
      opts.push(`<option value="__manual__">手动选择：${esc(label)}</option>`);
    }
    const list = state.library || [];
    if (list.length) {
      opts.push('<option value="__divider__" disabled>── 歌曲库 ──</option>');
      list.slice(0, 500).forEach(song => {
        const title = String(song.name || '').replace(/\.[^.]+$/, '');
        // 服务端返回的 status 是权威的；旧逻辑只看 projectId/status，会把「有工程但歌词不可用」的也标成已识别。
        const status = song.status === 'recognized' ? '已识别' : '未识别';
        opts.push(`<option value="${esc(song.id)}">${esc(title)} · ${status}</option>`);
      });
    } else if (state.libraryLoaded) {
      opts.push('<option value="__empty__" disabled>歌曲库为空，请先到「歌曲库」扫描目录</option>');
    }
    const html = opts.join('');
    setAll('pick', el => {
      const cur = el.value;
      if (el.dataset.libSig !== String(list.length) + '|' + String(!!manualKey) + '|' + (state.manual ? state.manual.trackKey || '' : '')) {
        el.innerHTML = html;
        el.dataset.libSig = String(list.length) + '|' + String(!!manualKey) + '|' + (state.manual ? state.manual.trackKey || '' : '');
      }
      el.value = cur;
    });
  }

  function liveWarningText(s) {
    if (!s || !s.running) return '';
    if (s.minimized) return s.windowEmptyTip || s.probeReason || 'rekordbox 窗口已最小化，无法实时读取曲目；请恢复窗口，恢复后会自动继续同步';
    if (s.windowEmpty) return s.windowEmptyTip || 'rekordbox 窗口未就绪，暂时无法读取曲目';
    if (s.permissionHint) return s.permissionTip || '未读到 rekordbox 曲目：请在系统设置中允许本软件读取读盘软件界面';
    return '';
  }

  function updateView() {
    const track = state.track;
    const binding = state.binding;
    const screenTrack = state.screenTrack;
    const live = state.live;
    const liveStatus = state.liveStatus || live || null;
    const liveWarn = liveWarningText(liveStatus);
    const manual = state.manual;
    const recognized = !!(binding && binding.timelineReady);
    const screenKeyMatch = !!(screenTrack && screenTrack.active && track && (
      (screenTrack.trackKey && track.trackKey && screenTrack.trackKey === track.trackKey) ||
      (screenTrack.projectId && binding && screenTrack.projectId === binding.projectId)
    ));
    const wb = binding && binding.writeback && typeof binding.writeback === 'object' ? binding.writeback : {};
    const wbTargets = Object.keys(wb).filter(k => wb[k]);
    const wbLabels = { serato: 'Serato', rekordbox: 'Rekordbox', m3u8: 'M3U8' };
    const lyricLines = recognized ? Number(binding.lineCount || 0) : 0;
    const sparseLyric = recognized && lyricLines > 0 && lyricLines <= 1;

    let title = '等待现场歌曲…';
    let meta = '连接读盘软件后自动跟随；也可从歌曲库选择';
    if (track) {
      title = [track.artist, track.title].filter(Boolean).join(' - ') || track.title || '现场曲目';
      if (manual) {
        meta = '手动选择 · ' + (track.file ? '已有本地文件' : '无文件路径');
        if (live && (live.title || live.artist)) meta += ' · 现场正在播放：' + ([live.artist, live.title].filter(Boolean).join(' - ') || '—');
      } else {
        // 读盘软件（rekordbox UIA）不给文件路径时，若已有绑定/工程带 path 就按已取到路径显示
        const fileKnown = !!(track.file || (binding && binding.path));
        meta = (live && live.connected ? '读盘软件已连接' : '现场曲目') + (fileKnown ? ' · 已取到文件路径' : ' · 缺少文件路径');
      }
      if (!recognized) meta += ' · 尚未识别歌词';
      else if (sparseLyric) meta += ' · 仅识别到 ' + lyricLines + ' 句，可能为纯音乐或识别不完整';
      else meta += ' · 已绑定歌词工程';
    } else if (live) {
      title = [live.artist, live.title].filter(Boolean).join(' - ') || live.title || '现场曲目';
      meta = live.file ? '已取到文件路径' : '读盘软件暂未提供文件路径';
    }
    if (liveWarn) meta = track ? (liveWarn + ' · ' + meta) : liveWarn;
    else if (!track && live && live.running) {
      if (live.windowEmpty) meta = live.windowEmptyTip;
      else if (live.permissionHint) meta = live.permissionTip || '未读到读盘软件曲目：请在系统设置中允许本软件读取读盘软件界面';
      else if (live.scanError) meta = '正在重新检测读盘软件，请稍候…';
      else if (live.probeStatus === 'pending') meta = '正在读取 rekordbox 曲目…';
    }

    const msgDefault = !track
      ? '在读盘软件播放歌曲，或在下方选择歌曲库曲目。'
      : recognized
        ? '可直接「大屏预览 / 写入大屏 / 写回读盘软件」；切歌时已识别歌曲会自动跟随。'
        : '点击「识别当前歌曲」生成歌词并自动预览；未识别时不会跟随大屏。';

    const liveHasTrack = !!(live && (live.title || live.artist || live.file));
    const waitingSong = !track && !manual && !liveHasTrack;

    panelEls().forEach(panel => {
      const q = sel => panel.querySelector('[data-ts="' + sel + '"]');
      const setText = (sel, val) => { const el = q(sel); if (el) el.textContent = val; };
      setText('title', title);
      setText('meta', meta);
      // 「读盘曲目没有文件路径、本地找不到音频」：在曲目名后面显示可点击的提示，点击看解决方法
      const nfBtn = q('nofilehint');
      if (nfBtn) {
        const nf = currentNoFileHint();
        nfBtn.hidden = !nf;
        if (nf) {
          nfBtn.textContent = '⚠ 没找到这首歌的音频文件 · 查看解决方法';
          nfBtn.title = (nf.message || '当前读盘曲目没有文件路径，且未在本地曲库/桌面/音乐目录找到对应音频') + '（点击查看解决方法）';
        }
      }
      // 「等待现场歌曲」时在标题后展示「连接方法」；读取到歌曲或连接成功后自动隐藏
      const howBtn = q('howto');
      if (howBtn) howBtn.hidden = !waitingSong;

      // rekordbox 最小化 / 窗口为空 / 权限不足：即使保留了上一首曲名，也必须明确提示无法实时同步
      const warnEl = q('livewarn');
      if (warnEl) {
        warnEl.hidden = !liveWarn;
        if (liveWarn) {
          warnEl.textContent = '⚠ ' + liveWarn;
          warnEl.title = liveWarn;
        } else {
          warnEl.textContent = '';
          warnEl.removeAttribute('title');
        }
      }

      const recogErr = currentRecogError();
      const recognizing = isRecognizingCurrent();
      const c1 = q('chip-recognize');
      if (c1) {
        let chipText = '待识别';
        let chipClass = 'warn';
        let chipTip = '尚未识别歌词';
        let clickable = false;
        if (recognizing) {
          chipText = '识别中…';
          chipClass = 'recognizing';
          chipTip = '正在识别当前歌曲歌词，请稍候';
        } else if (recognized) {
          chipText = sparseLyric ? ('识别成功 · 仅 ' + lyricLines + ' 句') : ('识别成功' + (lyricLines ? ' · ' + lyricLines + ' 句' : ''));
          chipClass = 'ok';
          clickable = true;
          chipTip = (sparseLyric ? '识别成功，但歌词句数偏少，可能为纯音乐或识别不完整' : '歌词识别成功') + '（点击编辑已识别歌词）';
        } else if (recogErr) {
          chipText = '识别失败 · 查看原因';
          chipClass = 'err';
          clickable = true;
          chipTip = (recogErr.message || recogErr.code || '识别失败') + '（点击查看失败原因）';
        }
        c1.textContent = chipText;
        c1.className = 'tsChip tsChipBtn ' + chipClass + (clickable ? ' clickable' : '');
        c1.title = chipTip;
        c1.dataset.clickable = clickable ? '1' : '0';
      }
      const c2 = q('chip-screen');
      if (c2) {
        c2.textContent = screenKeyMatch ? '已写入大屏' : (screenTrack && screenTrack.active ? '大屏当前：' + (screenTrack.title || '其他曲目') : '未上屏');
        c2.className = 'tsChip ' + (screenKeyMatch ? 'ok' : 'warn');
      }
      const c3 = q('chip-writeback');
      if (c3) {
        c3.textContent = wbTargets.length ? '已写回 ' + wbTargets.map(k => wbLabels[k] || k).join('/') : '未写回';
        c3.className = 'tsChip ' + (wbTargets.length ? 'ok' : 'warn');
      }

      const busy = !!state.busy;
      const setDisabled = (sel, dis) => { const el = q(sel); if (el) el.disabled = !!dis; };
      setDisabled('recognize', busy || recognizing || !track);
      const recBtn = q('recognize');
      if (recBtn) recBtn.textContent = recognizing ? '识别中…' : '识别当前歌曲';
      setDisabled('preview', busy || !recognized);
      setDisabled('screen', busy || !recognized);
      setDisabled('clear', busy || !screenTrack);
      setDisabled('writeback', busy || !recognized);

      // 两个自动选项已移到 actionBar
      const afBox = document.getElementById('actionAutoFollow');
      if (afBox) afBox.checked = state.autoFollow;
      const arBox = document.getElementById('actionAutoRecognize');
      if (arBox) { arBox.checked = state.autoRecognize; arBox.disabled = !state.autoFollow; }
      const aiBadge = document.getElementById('aiStateBadge');
      if (aiBadge) {
        const on = !!state.autoRecognize;
        aiBadge.dataset.state = on ? 'on' : 'off';
        const lab = aiBadge.querySelector('.aiStateLabel');
        if (lab) lab.textContent = on ? 'AI 识别：已开启' : 'AI 识别：已关闭';
        aiBadge.title = on ? 'AI 自动识别已开启（切歌后自动识别并上屏）' : 'AI 自动识别已关闭';
      }
      try { renderWriteTargets(); } catch {}

      // tsFoot 已移除：msg / useLive 元素不再存在，无需更新
      const pick = q('pick');
      if (pick) {
        if (manual && manual.songId) pick.value = manual.songId;
        else if (manual) pick.value = '__manual__';
        else pick.value = '';
      }
    });
    renderPickOptions();
    // 顶栏「正在播放：…」后面那条同款提示也一起同步（live.html 里的 #noFileHintTop）
    try {
      const topBtn = document.getElementById('noFileHintTop');
      if (topBtn) {
        const nf = currentNoFileHint();
        topBtn.hidden = !nf;
        if (nf) topBtn.title = (nf.message || '当前读盘曲目没有文件路径，且未在本地曲库/桌面/音乐目录找到对应音频') + '（点击查看解决方法）';
      }
    } catch {}
  }

  function setMsg(text, kind) {
    const msg = String(text || '');
    state.msg = msg;
    state.msgKind = kind || '';
    // tsFoot 已移除：提示改用全局 toast，保证操作结果仍然可见
    if (msg) {
      try {
        if (typeof window.toast === 'function') window.toast(msg, kind === 'err' ? 'err' : (kind === 'warn' ? 'warn' : 'ok'));
        else if (kind === 'err' || kind === 'warn') console.warn('[trackSync] ' + msg);
      } catch {}
    }
    updateView();
  }

  function applyState(data) {
    state.live = data.live || null;
    state.liveStatus = data.liveStatus || null;
    state.manual = data.manual || null;
    state.track = data.track || null;
    state.binding = data.binding || null;
    state.screenTrack = data.screenTrack || null;
    if (!state.busy && state.msg && state.msgKind === '') state.msg = '';
    updateView();
  }

  async function refresh(opts = {}) {
    if (refreshing) { refreshQueued = true; return; }
    refreshing = true;
    try {
      const src = (window.__yinshuLiveSource && window.__yinshuLiveSource()) || '';
      const q = (src === 'serato' || src === 'rekordbox') ? ('?source=' + encodeURIComponent(src)) : '';
      const data = await tsApi('/api/track/current' + q);
      applyState(data);
      tryResumeAfterRecharge();
      if (!state.libraryLoaded) loadLibrary();
    } catch (e) {
      if (!opts.silent) setMsg('歌曲同步状态读取失败：' + (e.message || '网络错误'), 'err');
    } finally {
      refreshing = false;
      if (refreshQueued) {
        refreshQueued = false;
        setTimeout(() => refresh({ silent: true }), 80);
      }
    }
  }

  async function loadLibrary(force) {
    if (state.libraryLoaded && !force) return;
    try {
      const r = await tsApi('/api/library');
      state.library = Array.isArray(r.songs) ? r.songs : [];
      state.libraryLoaded = true;
      renderPickOptions();
      updateView();
    } catch {}
  }

  function activeRef() {
    if (state.manual) {
      return {
        songId: state.manual.songId || '',
        file: state.manual.file || '',
        title: state.manual.title || '',
        artist: state.manual.artist || '',
        trackKey: state.manual.trackKey || ''
      };
    }
    if (state.track) {
      return {
        songId: state.track.songId || '',
        file: state.track.file || '',
        title: state.track.title || '',
        artist: state.track.artist || '',
        trackKey: state.track.trackKey || ''
      };
    }
    return null;
  }

  function bridgeStyle() {
    try {
      if (window.YinshuTrackBridge && window.YinshuTrackBridge.styleInfo) return window.YinshuTrackBridge.styleInfo() || {};
    } catch {}
    return {};
  }
  function bridgeMaterialId() {
    try {
      if (window.YinshuTrackBridge && window.YinshuTrackBridge.materialId) return window.YinshuTrackBridge.materialId() || '';
    } catch {}
    return '';
  }

  async function fetchBindingTimeline() {
    const b = state.binding;
    if (!b) throw new Error('当前歌曲还没有歌词绑定');
    if (b.projectId) {
      const r = await tsApi('/api/projects/' + encodeURIComponent(b.projectId));
      const p = r.project || {};
      if (p.timeline && Array.isArray(p.timeline.segments) && p.timeline.segments.length) {
        return {
          timeline: p.timeline, title: p.name || b.title || state.track && state.track.title || '现场曲目',
          audioId: p.audioId || b.audioId || '', projectId: p.id || b.projectId
        };
      }
    }
    if (b.audioId) {
      const tl = await tsApi('/api/subtitles/' + encodeURIComponent(b.audioId));
      if (tl && Array.isArray(tl.segments) && tl.segments.length) {
        return {
          timeline: tl, title: b.title || state.track && state.track.title || '现场曲目',
          audioId: b.audioId, projectId: b.projectId || ''
        };
      }
    }
    throw new Error('没有找到歌词时间轴');
  }

  function liveMatchesBinding() {
    // 只有现场活跃曲目与当前歌词绑定确实是同一首时，才用读盘软件播放头驱动歌词；
    // 否则从首句开始本地预览，避免旧曲目进度/旧绑定错位。
    return !!(state.live && state.live.connected && state.binding && state.live.trackKey && state.live.trackKey === state.binding.trackKey);
  }

  function applyTimelineToBridge(tl, useLivePlayhead) {
    if (!window.YinshuTrackBridge || !window.YinshuTrackBridge.applyTrack) throw new Error('预览桥接未就绪，请刷新页面');
    window.YinshuTrackBridge.applyTrack({
      timeline: tl.timeline,
      title: tl.title,
      audioId: tl.audioId,
      projectId: tl.projectId,
      useLivePlayhead: useLivePlayhead !== undefined ? useLivePlayhead : liveMatchesBinding()
    });
  }

  async function withBusy(action, fn) {
    if (state.busy) return;
    state.busy = action;
    updateView();
    try { await fn(); }
    catch (e) {
      const code = e && e.code ? e.code : '';
      const isNoFile = isNoFileCode(code);
      const msg = e && e.message ? e.message : '操作失败';
      if (code === 'insufficient-credits') {
        try {
          const R = window.YinshuRecognizeResume;
          const ref = activeRef() || {};
          if (R && R.savePending) R.savePending({
            flow: 'track-sync',
            source: (window.__yinshuLiveSource && window.__yinshuLiveSource()) || (state.live && state.live.source) || '',
            trackKey: ref.trackKey || (state.track && state.track.trackKey) || '',
            songId: ref.songId || '',
            file: ref.file || '',
            title: ref.title || '',
            artist: ref.artist || '',
            durationMs: Number((state.track && state.track.durationMs) || (state.manual && state.manual.durationMs) || 0),
            autoScreen: !!(state.autoFollow && state.autoRecognize)
          });
        } catch {}
      }
      // 任意识别失败都记下来：未识别 chip 后面会多出「⚠ 查看错误」按钮，点了看详细错误
      showRecogError({
        key: noFileHintKey(),
        code,
        message: msg,
        title: state.track && state.track.title || '',
        artist: state.track && state.track.artist || ''
      });
      if (isNoFile) {
        // 读盘曲目没有文件路径、本地也找不到音频：在「当前曲目」后面挂一条可点击的提示，
        // 手动点识别时直接把解决方法弹出来（自动识别走 home.js）。
        showNoFileHint({
          key: noFileHintKey(),
          title: state.track && state.track.title || '',
          artist: state.track && state.track.artist || '',
          message: msg
        });
        setMsg('没找到这首歌的音频文件：请点曲目名后的「查看解决方法」，或把音频加入曲库后重试', 'warn');
        openNoFileHelp();
      } else {
        setMsg(msg, e && (code === 'insufficient-credits' || code === 'cloud-login-required') ? 'warn' : 'err');
      }
      if (e && e.data && e.data.account) updateCreditsFromAccount(e.data.account);
    } finally {
      state.busy = '';
      if (action === 'recognize') state.recognizingKey = '';
      updateView();
    }
  }

  function updateCreditsFromAccount(acc) {
    if (!acc || acc.credits == null) return;
    const fmt = Number(acc.credits || 0).toLocaleString();
    ['homeCredits', 'homeCredits2', 'accountCredits'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.textContent = fmt;
    });
  }

  async function actionRecognize(opts) {
    opts = opts || {};
    const ref = activeRef();
    if (!ref) { setMsg('请先播放现场歌曲，或在下方选择歌曲库中的歌曲', 'warn'); return; }
    await withBusy('recognize', async () => {
      state.recognizingKey = trackKeyOf(state.track || state.manual);
      state.recognizingAt = Date.now();
      state.recogError = null;
      updateView();
      const autoScreen = typeof opts.forceScreen === 'boolean' ? opts.forceScreen : !!(state.autoFollow && state.autoRecognize);
      setMsg(autoScreen ? '正在识别歌曲，完成后会自动上屏…' : '正在识别并绑定歌曲…', '');
      const style = bridgeStyle();
      const payload = {
        ...ref,
        styleName: style.styleName || '',
        styleKey: style.styleKey || '',
        materialId: bridgeMaterialId(),
        screen: autoScreen
      };
      const data = await tsApi('/api/track/recognize', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (data.account) updateCreditsFromAccount(data.account);
      if (data.timeline && Array.isArray(data.timeline.segments) && data.timeline.segments.length) {
        applyTimelineToBridge({
          timeline: data.timeline,
          title: data.title || (data.binding && data.binding.title) || ref.title || '现场曲目',
          audioId: data.audioId || '',
          projectId: data.projectId || ''
        }, !state.manual && !!(state.live && data.trackKey && state.live.trackKey === data.trackKey));
        const cost = Number(data.cost || (data.credits && data.credits.cost) || 0);
        const screened = !!(autoScreen && data.screen);
        const text = (data.cached || data.existing)
          ? ('已识别，直接同步预览' + (screened ? '并上屏' : '') + '（未重复扣费）')
          : ((cost ? `识别完成，扣除 ${cost} 积分` : '识别完成') + (screened ? '，已自动上屏' : '并已预览'));
        setMsg(text, 'ok');
        try { if (window.YinshuRecognizeResume && window.YinshuRecognizeResume.finishResume) window.YinshuRecognizeResume.finishResume(); } catch {}
        if (state.noFileHint) clearNoFileHint();
        if (state.recogError) clearRecogError();
        if (typeof loadAccount === 'function') { try { loadAccount(); } catch {} }
        await loadLibrary(true);
      } else {
        const e = new Error('识别完成，但没有返回歌词时间轴');
        e.code = 'empty-timeline';
        throw e;
      }
      await refresh({ silent: true });
    });
  }

  /* ---------- 充值到账后继续当前歌曲识别 ---------- */
  let resumeBusyKey = '';
  function musicModeActive() {
    try { return typeof window.YinshuScreenQueueMode === 'function' && window.YinshuScreenQueueMode() === 'music'; } catch { return false; }
  }
  async function tryResumeAfterRecharge() {
    const R = window.YinshuRecognizeResume;
    if (!R || !R.peekResume) return;
    const p = R.peekResume();
    if (!p) return;
    // 音乐素材模式由首页 handleMusicBoundTrack 走 /api/live/recognize 恢复，这里不重复提交
    if (musicModeActive()) return;
    if (state.busy || resumeBusyKey) return;
    const ref = activeRef();
    if (!ref) return; // 现场曲目尚未就绪，等下一次 refresh 再试
    const key = String(p.paidAt || 0) + '|' + String(p.trackKey || p.file || p.songId || p.title || '');
    if (state.binding && state.binding.timelineReady) {
      R.finishResume();
      setMsg('充值到账，当前歌词已就绪，无需重复识别', 'ok');
      if (p.autoScreen) { try { await actionScreen(); } catch {} }
      else { try { await actionPreview(); } catch {} }
      return;
    }
    resumeBusyKey = key;
    try {
      await actionRecognize({ forceScreen: !!p.autoScreen, fromResume: true });
      if (state.binding && state.binding.timelineReady) {
        R.finishResume();
      } else if (!(state.recogError && state.recogError.code === 'insufficient-credits')) {
        if (R.cancelResume) R.cancelResume();
      }
    } finally {
      resumeBusyKey = '';
    }
  }

  async function actionPreview() {
    if (!state.binding || !state.binding.timelineReady) { setMsg('当前歌曲还没有识别歌词，请先点击「识别当前歌曲」', 'warn'); return; }
    await withBusy('preview', async () => {
      const tl = await fetchBindingTimeline();
      applyTimelineToBridge(tl);
      const note = lyricSparseNote(tl.timeline, (tl.timeline && tl.timeline.segments || []).length);
      setMsg('已在大屏预览：' + (tl.title || '当前歌曲') + note, note ? 'warn' : 'ok');
    });
  }

  async function actionScreen() {
    const b = state.binding;
    const t = state.track || {};
    if (!b || !b.timelineReady) { setMsg('当前歌曲还没有识别歌词，请先点击「识别当前歌曲」', 'warn'); return; }
    await withBusy('screen', async () => {
      const style = bridgeStyle();
      // 只提交当前曲目身份（文件/曲库 ID/trackKey），由服务端重新解析同源的歌词工程与音频；
      // 不再直接信任旧 binding 里的 audioId/projectId，避免把上一首歌的歌词写到大屏。
      const data = await tsApi('/api/screen/track', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trackKey: t.trackKey || b.trackKey || '',
          songId: t.songId || '',
          file: t.file || b.path || '',
          title: t.title || b.title || '',
          artist: t.artist || b.artist || '',
          styleName: style.styleName || b.styleName || '',
          styleKey: style.styleKey || b.styleKey || '',
          materialId: bridgeMaterialId() || b.materialId || ''
        })
      });
      const timeline = data.timeline || (await fetchBindingTimeline());
      const tlBody = timeline.timeline || timeline;
      applyTimelineToBridge({
        timeline: tlBody,
        title: data.screenTrack && data.screenTrack.title || b.title || '现场曲目',
        audioId: data.audioId || b.audioId || '',
        projectId: data.project && data.project.id || b.projectId || ''
      });
      const note = lyricSparseNote(tlBody, (tlBody && tlBody.segments || []).length);
      setMsg('已写入大屏并同步歌词；远端大屏会自动加载该曲目' + note, note ? 'warn' : 'ok');
      await refresh({ silent: true });
    });
  }

  async function actionClear() {
    await withBusy('clear', async () => {
      await tsApi('/api/screen/track', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clear: true })
      });
      if (window.YinshuTrackBridge && window.YinshuTrackBridge.clearTrack) window.YinshuTrackBridge.clearTrack();
      setMsg('大屏歌词已清屏', 'ok');
      await refresh({ silent: true });
    });
  }

  async function actionWriteback(panel) {
    const ref = activeRef();
    if (!ref) { setMsg('没有可写回的歌曲', 'warn'); return; }
    if (!state.binding || !state.binding.timelineReady) { setMsg('请先识别当前歌曲，再写回读盘软件', 'warn'); return; }
    const targetEl = panel && panel.querySelector('[data-ts="writeTarget"]');
    const target = targetEl ? targetEl.value : 'serato';
    await withBusy('writeback', async () => {
      setMsg('正在写回读盘软件…', '');
      const data = await tsApi('/api/track/writeback', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...ref, target })
      });
      let text = data.note || '已写回读盘软件';
      if (target === 'serato' && Array.isArray(data.written) && data.written.length) {
        text += '：' + data.written.map(w => w.file).join('；');
      } else if (data.file) {
        text += '：' + data.file;
      }
      text += `（共 ${data.count || 0} 首）`;
      if (data.rejected && data.rejected.length) {
        text += `；跳过 ${data.rejected.length} 首未通过识别校验（${data.rejected.map(r => r.name).join('、')}）`;
      }
      setMsg(text, data.rejected && data.rejected.length && !data.count ? 'warn' : 'ok');
      if (target === 'serato') {
        // .crate 只是导出物，Serato 4/5 以 SQLite 为准；不要把「文件写成功」说成「已写回曲库」。
        if (typeof toast === 'function') toast('已导出 .crate 文件；这不是写入 Serato SQLite 曲库，是否显示以重启后 Serato 实际导入为准');
      } else if (typeof toast === 'function') {
        toast(text.length > 60 ? text.slice(0, 60) + '…' : text);
      }
      await refresh({ silent: true });
    });
  }

  async function actionUseLive() {
    await withBusy('useLive', async () => {
      const data = await tsApi('/api/track/select', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ useLive: true })
      });
      applyState(data);
      setMsg('已切回现场读盘曲目', 'ok');
      if (window.YinshuTrackBridge && window.YinshuTrackBridge.refreshLive) window.YinshuTrackBridge.refreshLive();
    });
  }

  async function onPick(value) {
    if (value === '__divider__' || value === '__empty__' || value === '__manual__') return;
    if (!value) { await actionUseLive(); return; }
    await withBusy('pick', async () => {
      const data = await tsApi('/api/track/select', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ songId: value })
      });
      applyState(data);
      if (data.manual) state.msg = '已选择歌曲；点击「识别当前歌曲」或「大屏预览」进行同步';
      state.msgKind = '';
      updateView();
    });
  }

  /* ---------- 写回目标：按已连接软件生成选项 ---------- */
  // 当前生效的读盘软件（来自首页 liveSource / 后端 /api/live 的 connected 状态）
  function activeSource() {
    const src = (window.__yinshuLiveSource && window.__yinshuLiveSource()) || '';
    if (src === 'serato' || src === 'rekordbox') return src;
    const live = state.live || {};
    if (live && live.source === 'serato') return 'serato';
    return '';
  }

  /** 写回选项：Serato 只在连 Serato 时出现，Rekordbox XML 只在连 rekordbox 时出现，M3U8 始终可选 */
  function writeTargetOptions(src) {
    const opts = [];
    if (src === 'serato') opts.push({ v: 'serato', label: 'Serato crate 文件（仅导出）' });
    else if (src === 'rekordbox') opts.push({ v: 'rekordbox', label: 'Rekordbox XML（导出）' });
    else {
      // 没连上任何软件时把两种都列出来，让用户可手动选
      opts.push({ v: 'serato', label: 'Serato crate 文件（仅导出）' });
      opts.push({ v: 'rekordbox', label: 'Rekordbox XML（导出）' });
    }
    opts.push({ v: 'm3u8', label: 'M3U8 播放列表' });
    return opts;
  }

  /** 重画所有面板的写回下拉，尽量保留用户已选项 */
  function renderWriteTargets(force) {
    const src = activeSource();
    const opts = writeTargetOptions(src);
    const allowed = opts.map(o => o.v);
    panelEls().forEach(panel => {
      const sel = panel.querySelector('[data-ts="writeTarget"]');
      if (!sel) return;
      const prev = sel.dataset.picked || sel.value || '';
      sel.innerHTML = opts.map(o => '<option value="' + o.v + '">' + o.label + '</option>').join('');
      // 优先级：用户手选且仍可用 > 已连接软件对应项 > 第一项
      let pick = (force ? '' : prev);
      if (!pick || allowed.indexOf(pick) < 0) pick = allowed.indexOf(src) >= 0 ? src : allowed[0];
      sel.value = pick;
      if (!sel.dataset.bound) {
        sel.dataset.bound = '1';
        sel.addEventListener('change', () => { sel.dataset.picked = sel.value; });
      }
    });
  }

  function onLiveState(s) {
    // 链接的软件变了 → 重算写回选项默认值，并清空上一首的 live key
    const prevSrc = lastActiveSrc;
    lastActiveSrc = (window.__yinshuLiveSource && window.__yinshuLiveSource()) || (s && s.source) || '';
    if (prevSrc !== lastActiveSrc) {
      lastLiveKey = '';
      try { renderWriteTargets(true); } catch {}
    }
    if (typeof getLiveTrackFromState === 'function') {
      const t = getLiveTrackFromState(s);
      if (!t) {
        const hadLive = !!lastLiveKey || !!(state.live && (state.live.title || state.live.artist || state.live.connected));
        lastLiveKey = '';
        if (hadLive) {
          state.msg = '';
          state.msgKind = '';
          refresh({ silent: true });
        }
        return;
      }
      const key = lastActiveSrc + '|' + (t.file ? ('f:' + String(t.file).toLowerCase()) : ((t.artist || '') + '|' + (t.title || '')));
      if (key !== lastLiveKey) {
        lastLiveKey = key;
        refresh({ silent: true });
      }
    } else {
      refresh({ silent: true });
    }
  }

  document.addEventListener('click', e => {
    const btn = e.target.closest('button[data-ts]');
    if (!btn) return;
    const act = btn.dataset.ts;
    const panel = btn.closest('[data-track-sync-panel]');
    if (act === 'recognize') actionRecognize();
    else if (act === 'preview') actionPreview();
    else if (act === 'screen') actionScreen();
    else if (act === 'clear') actionClear();
    else if (act === 'writeback') actionWriteback(panel);
    else if (act === 'useLive') actionUseLive();
    else if (act === 'howto') openConnectHelp();
    else if (act === 'nofilehint') openNoFileHelp();
    else if (act === 'recogerr') openRecogErrorHelp();
    else if (act === 'chip-recognize') {
      if (currentRecogError()) openRecogErrorHelp();
      else if (state.binding && state.binding.timelineReady && window.YinshuLyricsReview) {
        window.YinshuLyricsReview.open({ projectId: state.binding.projectId || '', all: true });
      }
    }
  });

  document.addEventListener('change', e => {
    const el = e.target.closest('[data-ts]');
    if (!el) return;
    const act = el.dataset.ts;
    if (act === 'pick') onPick(el.value);
    else if (act === 'autoFollow') {
      state.autoFollow = !!el.checked;
      writeBool(STORAGE_FOLLOW, state.autoFollow);
      updateView();
      if (state.autoFollow && window.YinshuTrackBridge && window.YinshuTrackBridge.refreshLive) window.YinshuTrackBridge.refreshLive();
    } else if (act === 'autoRecognize') {
      state.autoRecognize = !!el.checked;
      writeBool(STORAGE_RECOGNIZE, state.autoRecognize);
      updateView();
    }
  });

  /* actionBar 里的两个自动开关（切歌跟随 / 未识别自动识别） */
  function bindActionToggles() {
    const af = document.getElementById('actionAutoFollow');
    const ar = document.getElementById('actionAutoRecognize');
    if (af && !af.dataset.bound) {
      af.dataset.bound = '1';
      af.checked = state.autoFollow;
      af.addEventListener('change', () => {
        state.autoFollow = !!af.checked;
        writeBool(STORAGE_FOLLOW, state.autoFollow);
        if (ar) ar.disabled = !state.autoFollow;
        if (state.autoFollow && window.YinshuTrackBridge && window.YinshuTrackBridge.refreshLive) window.YinshuTrackBridge.refreshLive();
        updateView();
      });
    }
    if (ar && !ar.dataset.bound) {
      ar.dataset.bound = '1';
      ar.checked = state.autoRecognize;
      ar.disabled = !state.autoFollow;
      ar.addEventListener('change', () => {
        state.autoRecognize = !!ar.checked;
        writeBool(STORAGE_RECOGNIZE, state.autoRecognize);
        updateView();
      });
    }
  }
  /* ---------- 连接方法弹窗：等待现场歌曲时展示 Serato / rekordbox 配置步骤 ---------- */
  let howModal = null;

  function ensureHowModal() {
    if (howModal && howModal.isConnected) return howModal;
    const div = document.createElement('div');
    div.className = 'tsHowModal';
    div.id = 'tsHowModal';
    div.hidden = true;
    div.innerHTML = `
      <div class="tsHowBox" role="dialog" aria-modal="true" aria-labelledby="tsHowTitle">
        <div class="tsHowHead">
          <div>
            <b id="tsHowTitle">读盘软件连接方法</b>
            <span>Serato DJ Pro / rekordbox 连接与配置步骤</span>
          </div>
          <button type="button" class="tsHowX" data-how="close" aria-label="关闭">×</button>
        </div>
        <p class="tsHowLead">请先打开读盘软件并加载歌曲。音术 Super DJ Mix 会自动检测运行中的软件并读取当前曲目；<b>新版 Serato 通常会自动连接，无需手动激活</b>，只有 4.x 等旧版本需要到 External Control 里激活 <b>YINSHU</b>。</p>
        <div class="tsHowStatus">
          <span class="tsHowStat" data-how-stat="serato">Serato：检测中…</span>
          <span class="tsHowStat" data-how-stat="rekordbox">rekordbox：检测中…</span>
        </div>
        <div class="tsHowReason" data-how-reason="serato"></div>
        <div class="tsHowGrid">
          <section class="tsHowCard">
            <div class="tsHowCardHead"><b>Serato DJ Pro</b><span class="tsHowTag">External Control</span></div>
            <ol>
              <li>打开 <b>Serato DJ Pro</b>，进入 <b>Performance</b> 模式。</li>
              <li>在 Serato 打开 <b>设置 → 扩展包 → External Control</b>（旧版本为外部控制 / Remote 相关入口）。</li>
              <li>新版 Serato DJ Pro（5.x）会自动连接并显示 YINSHU，<b>不需要手动激活</b>；只有旧版本才需要到 <b>设置 → 扩展包 → External Control</b> 里找到 <b>YINSHU</b> 并点<b>“激活”</b>。</li>
              <li>将歌曲加载到 Deck 并播放；已装盘但暂停时也会显示曲目，歌词保持暂停位置。</li>
              <li>如果超过 2 秒仍未连接：确认本机已打开 Serato 且只开了一个音术，回到这里点<b>“连接 / 重连 Serato”</b>；若旧版本列表显示一串编号而不是 YINSHU，也点重连后重新激活。</li>
            </ol>
          </section>
          <section class="tsHowCard">
            <div class="tsHowCardHead"><b>rekordbox</b><span class="tsHowTag">6 / 7</span></div>
            <ol>
              <li>打开 <b>rekordbox 6/7</b>，切换到 <b>PERFORMANCE</b> 模式，不要停留在 EXPORT / 浏览模式。</li>
              <li>将歌曲加载到 Deck 并<b>开始播放</b>，保持主界面窗口可见、不要最小化。</li>
              <li>回到音术 Super DJ Mix，点击顶部 <b>rekordbox</b> 按钮；Windows 与 macOS 均通过只读 UI Automation 读取曲名、歌手与播放进度，检测到运行后会自动连接。</li>
              <li>若仍等待歌曲：确认音术 Super DJ Mix 与 rekordbox 权限一致（Windows 下 rekordbox 以管理员启动时，音术 Super DJ Mix 也需以管理员身份运行）；macOS 需在「系统设置 → 隐私与安全性 → 辅助功能」中允许音术 Super DJ Mix，并在「自动化」中允许控制 System Events。</li>
            </ol>
          </section>
        </div>
        <div class="tsHowTips">
          <b>还是没有读取到歌曲？</b>
          <span>① 顶部显示“等待激活”且超过 2 秒未自动连接时，先点“连接 / 重连 Serato”；旧版 Serato 再到 External Control 里激活 YINSHU；② 已连接但仍无曲目时，播放或切换一下 Deck；③ 也可直接在「当前歌曲」下拉框选择歌曲库中的歌曲手动同步。</span>
        </div>
        <div class="tsHowActions">
          <button type="button" class="tsBtn" data-how="serato-reconnect">连接 / 重连 Serato</button>
          <button type="button" class="tsBtn" data-how="serato-stop">停止 Serato 跟随</button>
          <button type="button" class="tsBtn" data-how="refresh">重新检测</button>
          <button type="button" class="tsBtn primary" data-how="close">我知道了</button>
        </div>
      </div>`;
    document.body.appendChild(div);
    howModal = div;
    div.addEventListener('click', async e => {
      if (e.target === div || e.target.closest('[data-how="close"]')) { closeConnectHelp(); return; }
      if (e.target.closest('[data-how="refresh"]')) { refreshConnectHelpStatus(true); return; }
      if (e.target.closest('[data-how="serato-reconnect"]')) {
        setHowStat('serato', 'Serato：正在重启连接与广播…', 'warn');
        try {
          const r = await fetch('/api/serato/reconnect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
          const d = await r.json().catch(() => ({}));
          if (!r.ok && d && d.error && typeof toast === 'function') toast(d.error);
        } catch (e) {}
        await refreshConnectHelpStatus(true);
        return;
      }
      if (e.target.closest('[data-how="serato-stop"]')) {
        try { await fetch('/api/serato/disconnect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); } catch (e) {}
        await refreshConnectHelpStatus(true);
        return;
      }
    });
    if (!window.__tsHowKeyBound) {
      window.__tsHowKeyBound = true;
      document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && howModal && !howModal.hidden) closeConnectHelp();
      });
    }
    return div;
  }

  function setHowStat(key, text, kind) {
    if (!howModal) return;
    const el = howModal.querySelector('[data-how-stat="' + key + '"]');
    if (!el) return;
    el.textContent = text;
    el.className = 'tsHowStat' + (kind ? ' ' + kind : '');
  }

  async function refreshConnectHelpStatus(rerun) {
    if (!howModal || howModal.hidden) return;
    if (rerun) {
      try { if (window.YinshuTrackBridge && window.YinshuTrackBridge.refreshLive) window.YinshuTrackBridge.refreshLive(); } catch {}
      try { await refresh({ silent: true }); } catch {}
    }
    if (!howModal || howModal.hidden) return;
    setHowStat('serato', 'Serato：检测中…', '');
    setHowStat('rekordbox', 'rekordbox：检测中…', '');
    try {
      const r = await fetch('/api/live', { cache: 'no-store' });
      const d = await r.json();
      const s = (d && d.serato) || {};
      const k = (d && d.rekordbox) || {};
      const sc = s.connection || {};
      if (s.connected) setHowStat('serato', 'Serato：已连接', 'ok');
      else if (sc.phase === 'waiting-activate') setHowStat('serato', 'Serato：运行中 · 等待自动连接（旧版需在 External Control 激活 YINSHU）', 'warn');
      else if (sc.phase === 'stopped') setHowStat('serato', 'Serato：已停止跟随', '');
      else if (sc.phase === 'failed') setHowStat('serato', 'Serato：连接异常', 'warn');
      else if (sc.phase === 'reconnecting') setHowStat('serato', 'Serato：连接中断，等待重连', 'warn');
      else if (sc.phase === 'connecting') setHowStat('serato', 'Serato：正在启动连接…', 'warn');
      else if (s.running) setHowStat('serato', 'Serato：运行中 · 等待播放歌曲', 'warn');
      else setHowStat('serato', 'Serato：未运行', '');
      if (k.connected) setHowStat('rekordbox', 'rekordbox：运行中 · 已连接', 'ok');
      else if (k.running) setHowStat('rekordbox', 'rekordbox：运行中 · 等待读取歌曲', 'warn');
      else setHowStat('rekordbox', 'rekordbox：未运行', '');
      const reasonEl = howModal.querySelector('[data-how-reason="serato"]');
      if (reasonEl) {
        if (s.connected) reasonEl.textContent = '';
        else {
          const hint = sc.reason || (s.running ? '如果刚打开 Serato，请稍候 1–2 秒再点“重新检测”。' : '');
          reasonEl.textContent = hint ? ('Serato 下一步：' + hint) : '';
        }
      }
    } catch (e) {
      setHowStat('serato', 'Serato：检测失败，请重试', '');
      setHowStat('rekordbox', 'rekordbox：检测失败，请重试', '');
      const reasonEl = howModal.querySelector('[data-how-reason="serato"]');
      if (reasonEl) reasonEl.textContent = '';
    }
  }

  function openConnectHelp() {
    ensureHowModal();
    howModal.hidden = false;
    document.body.classList.add('tsHowOpen');
    refreshConnectHelpStatus(true);
  }
  function closeConnectHelp() {
    if (howModal) howModal.hidden = true;
    document.body.classList.remove('tsHowOpen');
  }

  /* ---------- 「没找到这首歌的音频文件」解决方法弹窗 ---------- */
  let noFileModal = null;

  function ensureNoFileModal() {
    if (noFileModal && noFileModal.isConnected) return noFileModal;
    const div = document.createElement('div');
    div.className = 'tsHowModal tsNoFileModal';
    div.id = 'tsNoFileModal';
    div.hidden = true;
    div.innerHTML = `
      <div class="tsHowBox" role="dialog" aria-modal="true" aria-labelledby="tsNoFileTitle">
        <div class="tsHowHead">
          <div>
            <b id="tsNoFileTitle">没找到这首歌的音频文件</b>
            <span>读盘软件只给了曲名/歌手，没有给文件路径</span>
          </div>
          <button type="button" class="tsHowX" data-nofile="close" aria-label="关闭">×</button>
        </div>
        <p class="tsHowLead">读盘软件（Serato / rekordbox）只告诉了音术这首歌的<b>曲名和歌手</b>，没有告诉<b>文件在哪里</b>；音术在本机的 <b>歌曲库 / 桌面 / 下载 / 音乐</b> 目录里也没找到能对上的音频，所以暂时无法识别歌词。<b>不是识别功能坏了，是还缺这首歌的音频文件。</b></p>
        <div class="tsNoFileWhat">
          <div class="tsNoFileTrack"><span>当前曲目</span><b data-nofile="track">—</b></div>
          <div class="tsNoFileWhy">已查找：歌曲库已扫描目录 · 桌面 · 下载 · 音乐（按曲名/歌手 + 时长匹配）</div>
        </div>
        <div class="tsHowGrid">
          <section class="tsHowCard">
            <div class="tsHowCardHead"><b>方法一：把音频加入歌曲库</b><span class="tsHowTag">推荐</span></div>
            <ol>
              <li>点下方<b>「打开歌曲库」</b>（歌曲库 → 歌曲库页）。</li>
              <li>在「扫描目录」里<b>选择或输入音乐文件夹</b>（例如 D:\\Music），点<b>「扫描目录」</b>。</li>
              <li>回到这里，再点<b>「重新识别」</b>，即可按曲名自动找到这首歌。</li>
            </ol>
          </section>
          <section class="tsHowCard">
            <div class="tsHowCardHead"><b>方法二：把音频放到常用目录</b><span class="tsHowTag">最快</span></div>
            <ol>
              <li>把这首歌的音频文件（mp3 / wav / flac / m4a…）复制到<b>桌面</b>、<b>下载</b>或<b>音乐</b>文件夹。</li>
              <li>回到这里，点<b>「重新识别」</b>；音术会按曲名/歌手 + 时长自动匹配。</li>
              <li>歌曲在 U 盘 / 移动硬盘时：先确认已插好，再把音频拷到本机。</li>
            </ol>
          </section>
        </div>
        <div class="tsHowTips">
          <b>也可以不用找文件：</b>
          <span>在「当前歌曲」下拉框里直接选歌曲库中的同名歌曲（已识别过的），就能直接上屏；或在歌曲库对这首歌手动点击「识别」。</span>
        </div>
        <div class="tsHowActions">
          <button type="button" class="tsBtn" data-nofile="library">打开歌曲库</button>
          <button type="button" class="tsBtn" data-nofile="retry">重新识别</button>
          <button type="button" class="tsBtn primary" data-nofile="close">我知道了</button>
        </div>
      </div>`;
    document.body.appendChild(div);
    noFileModal = div;
    div.addEventListener('click', e => {
      if (e.target === div || e.target.closest('[data-nofile="close"]')) { closeNoFileHelp(); return; }
      if (e.target.closest('[data-nofile="library"]')) {
        closeNoFileHelp();
        const href = '/library.html?tab=library';
        try { if (window.yinshuOpenView) window.yinshuOpenView(href); else location.href = href; } catch { location.href = href; }
        return;
      }
      if (e.target.closest('[data-nofile="retry"]')) {
        closeNoFileHelp();
        try { actionRecognize(); } catch {}
      }
    });
    if (!window.__tsNoFileKeyBound) {
      window.__tsNoFileKeyBound = true;
      document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && noFileModal && !noFileModal.hidden) closeNoFileHelp();
      });
    }
    return div;
  }

  function openNoFileHelp(info) {
    const m = ensureNoFileModal();
    const hint = currentNoFileHint() || state.noFileHint || null;
    const title = (info && info.title) || (hint && hint.title) || (state.track && state.track.title) || (state.live && state.live.title) || '';
    const artist = (info && info.artist) || (hint && hint.artist) || (state.track && state.track.artist) || (state.live && state.live.artist) || '';
    const trackEl = m.querySelector('[data-nofile="track"]');
    if (trackEl) trackEl.textContent = [artist, title].filter(Boolean).join(' - ') || '（未取到曲名）';
    m.hidden = false;
    document.body.classList.add('tsHowOpen');
  }
  function closeNoFileHelp() {
    if (noFileModal) noFileModal.hidden = true;
    document.body.classList.remove('tsHowOpen');
  }

  /* ---------- 「未识别」后面的「查看错误」：详细错误弹窗 ---------- */
  const RECOG_ERROR_TITLES = {
    'no-file': '没有找到这首歌的音频文件',
    'no-deck-file': '没有找到这首歌的音频文件',
    'file-missing': '歌曲文件不存在',
    'insufficient-credits': '识别积分不足',
    'cloud-login-required': '需要登录云账号',
    'no-track': '没有拿到当前歌曲',
    'too-large': '文件超过 300MB 上限',
    'bad-type': '不支持的音频格式'
  };
  let recogErrModal = null;

  function recogErrorExplain(code) {
    if (isNoFileCode(code)) {
      return '读盘软件（Serato / rekordbox）只提供了曲名/歌手，没有提供文件路径；音术在 歌曲库 / 桌面 / 下载 / 音乐 目录里也没找到能对上的音频。<br>解决方法：把音频加入「歌曲库」（歌曲库 → 选文件夹 → 扫描目录），或把音频文件放到 桌面 / 下载 / 音乐 文件夹后点「识别当前歌曲」重试。';
    }
    if (code === 'insufficient-credits') return '识别需要消耗积分，当前积分不足。点击下方「立即充值」购买积分套餐，到账后会自动返回首页并继续识别当前歌曲。';
    if (code === 'cloud-login-required') return '识别需要登录云账号。请先完成登录后重试。';
    if (code === 'file-missing') return '歌曲文件路径存在，但文件已不在原位置。请把音频加入歌曲库后重试。';
    if (code === 'no-track') return '还没有拿到当前歌曲：请先在读盘软件里播放歌曲，或在下方「当前歌曲」下拉框里选择歌曲库中的歌曲。';
    if (code === 'too-large') return '这个音频文件超过 300MB 上限，请压缩或换一个文件。';
    if (code === 'bad-type') return '这个音频/视频格式不受支持，请转成 mp3 / wav / m4a / flac 等格式后重试。';
    return '';
  }

  function ensureRecogErrModal() {
    if (recogErrModal && recogErrModal.isConnected) return recogErrModal;
    const div = document.createElement('div');
    div.className = 'tsHowModal tsRecogErrModal';
    div.id = 'tsRecogErrModal';
    div.hidden = true;
    div.innerHTML = `
      <div class="tsHowBox" role="dialog" aria-modal="true" aria-labelledby="tsRecogErrTitle">
        <div class="tsHowHead">
          <div>
            <b id="tsRecogErrTitle">识别失败</b>
            <span data-recerr="sub">详细错误信息</span>
          </div>
          <button type="button" class="tsHowX" data-recerr="close" aria-label="关闭">×</button>
        </div>
        <div class="tsRecogErrBody">
          <div class="tsRecogErrRow"><span>曲目</span><b data-recerr="track">—</b></div>
          <div class="tsRecogErrRow"><span>错误代码</span><code data-recerr="code">—</code></div>
          <div class="tsRecogErrRow"><span>错误信息</span><b data-recerr="message">—</b></div>
          <div class="tsRecogErrExplain" data-recerr="explain"></div>
        </div>
        <div class="tsHowActions">
          <button type="button" class="tsBtn" data-recerr="retry">重试识别</button>
          <button type="button" class="tsBtn primary" data-recerr="close">我知道了</button>
        </div>
      </div>`;
    document.body.appendChild(div);
    recogErrModal = div;
    div.addEventListener('click', e => {
      if (e.target === div || e.target.closest('[data-recerr="close"]')) { closeRecogErrorHelp(); return; }
      if (e.target.closest('[data-recerr="recharge"]')) {
        try {
          const R = window.YinshuRecognizeResume;
          if (R && R.peek && !R.peek() && R.savePending) {
            const ref = activeRef() || {};
            R.savePending({
              flow: 'track-sync',
              source: (window.__yinshuLiveSource && window.__yinshuLiveSource()) || (state.live && state.live.source) || '',
              trackKey: ref.trackKey || (state.track && state.track.trackKey) || '',
              songId: ref.songId || '', file: ref.file || '', title: ref.title || '', artist: ref.artist || '',
              durationMs: Number((state.track && state.track.durationMs) || 0),
              autoScreen: !!(state.autoFollow && state.autoRecognize)
            });
          }
        } catch {}
        closeRecogErrorHelp(); location.href = '/recharge.html'; return;
      }
      if (e.target.closest('[data-recerr="retry"]')) { closeRecogErrorHelp(); try { actionRecognize(); } catch {} }
    });
    if (!window.__tsRecogErrKeyBound) {
      window.__tsRecogErrKeyBound = true;
      document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && recogErrModal && !recogErrModal.hidden) closeRecogErrorHelp();
      });
    }
    return div;
  }

  function openRecogErrorHelp(info) {
    const m = ensureRecogErrModal();
    const e = info || currentRecogError() || state.recogError || null;
    const code = (e && e.code) || '';
    const message = (e && e.message) || '';
    const title = (e && e.title) || (state.track && state.track.title) || (state.live && state.live.title) || '';
    const artist = (e && e.artist) || (state.track && state.track.artist) || (state.live && state.live.artist) || '';
    const q2 = s => m.querySelector('[data-recerr="' + s + '"]');
    if (q2('track')) q2('track').textContent = [artist, title].filter(Boolean).join(' - ') || '（未取到曲名）';
    if (q2('code')) q2('code').textContent = code || '（无）';
    if (q2('message')) q2('message').textContent = message || '（无错误信息）';
    const head = RECOG_ERROR_TITLES[code] || '识别失败';
    const t = m.querySelector('#tsRecogErrTitle');
    if (t) t.textContent = head;
    const ex = recogErrorExplain(code);
    if (q2('explain')) { q2('explain').innerHTML = ex || ''; q2('explain').hidden = !ex; }
    // 积分不足场景：弹窗主按钮统一为「立即充值」，点击跳转充值页
    const primaryBtn = m.querySelector('.tsHowActions .tsBtn.primary');
    if (primaryBtn) {
      if (code === 'insufficient-credits') {
        primaryBtn.textContent = '立即充值';
        primaryBtn.setAttribute('data-recerr', 'recharge');
      } else {
        primaryBtn.textContent = '我知道了';
        primaryBtn.setAttribute('data-recerr', 'close');
      }
    }
    m.hidden = false;
    document.body.classList.add('tsHowOpen');
  }
  function closeRecogErrorHelp() {
    if (recogErrModal) recogErrModal.hidden = true;
    document.body.classList.remove('tsHowOpen');
  }

  mountPanels();
  bindActionToggles();
  updateView();
  refresh();
  setTimeout(() => {
    if (window.YinshuTrackBridge && window.YinshuTrackBridge.refreshLive) {
      try { window.YinshuTrackBridge.refreshLive(); } catch {}
    }
  }, 600);
  // SSE 推送正常时完全事件驱动（切歌 / 大屏 / 识别完成都会触发刷新）；仅在 SSE 不可用时做 1.5s 兜底轮询。
  setInterval(() => {
    if (document.hidden) return;
    if (window.__yinshuSseHealthy && window.__yinshuSseHealthy()) return;
    refresh({ silent: true });
  }, 1500);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh({ silent: true }); });

  window.addEventListener('yinshu:lyrics-updated', () => { refresh({ silent: true }); });
  window.addEventListener('yinshu:recognize-resume-paid', () => { refresh({ silent: true }); });
  window.TrackSync = {
    refresh,
    onLiveState,
    resumeAfterRecharge: tryResumeAfterRecharge,
    setStatus(text, kind) { state.msg = String(text || ''); state.msgKind = kind || ''; updateView(); },
    isAutoFollow() { return state.autoFollow; },
    wantsAutoFollow() { return state.autoFollow; },
    wantsAutoRecognize() { return state.autoFollow && state.autoRecognize; },
    getState() {
      return {
        live: state.live, manual: state.manual, track: state.track,
        binding: state.binding, screenTrack: state.screenTrack,
        autoFollow: state.autoFollow, autoRecognize: state.autoRecognize
      };
    },
    openConnectHelp,
    showNoFileHint,
    clearNoFileHint,
    openNoFileHelp,
    hasNoFileHint() { return !!currentNoFileHint(); },
    getNoFileHint() { return currentNoFileHint(); },
    showRecogError,
    clearRecogError,
    openRecogErrorHelp,
    hasRecogError() { return !!currentRecogError(); },
    getRecogError() { return currentRecogError(); },
    beginRecognize,
    endRecognize,
    isRecognizing: isRecognizingCurrent
  };
  window.YinshuTrackSync = window.TrackSync;
})();