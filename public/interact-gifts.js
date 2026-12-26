'use strict';
/* 大屏互动 → 礼物点歌：主播端礼物勾选/排序、播放设置、预览、歌单开放、点歌队列 */
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var catalog = [];
  var selectedIds = [];
  var settings = { position: 'center', scale: 80, opacity: 100, aboveLyrics: true, duration: 0, showBanner: true };
  var cloudSettings = { position: 'center', scale: 80, opacity: 100, aboveLyrics: true, duration: 0, showBanner: true };
  var POS_LABEL = { center: '屏幕居中', top: '上方居中', 'bottom-right': '右下角' };
  var songbook = [];
  var requests = [];
  var reqGovernance = null;
  var reqSummary = null;
  var reqFilter = 'active';
  var reqSelected = {};
  var giftQueue = [];
  var previewGiftId = '';
  var previewLayer = null;
  var previewSeq = 0;
  var saveChain = Promise.resolve();
  var lastSongSig = '';
  var lastReqSig = '';
  var lastQueueSig = '';
  var qrUrl = '';
  var eventCode = '';
  var eventPath = '';
  var qrInfo = { qr: '', code: '', error: '', loaded: false };
  var started = false;
  // 礼物 / 点歌定价（价格本地保存，最低 1 元；平台分成比例由云端后台配置下发）
  var MIN_PRICE = 1;
  var pricing = { currency: '¥', minPrice: MIN_PRICE, songPrice: MIN_PRICE, giftPrices: {}, giftRevenueShare: 30, songRevenueShare: 30, revenueShare: 30, enabled: { gift: true, song: true } };
  var incomeTotals = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function clamp(n, min, max, fb) {
    var v = Number(n); if (!Number.isFinite(v)) return fb; return Math.max(min, Math.min(max, v));
  }
  function api(url, opts) {
    opts = opts || {}; opts.cache = 'no-store';
    return fetch(url, opts).then(function (r) {
      return r.json().catch(function () { return { ok: false, error: '响应异常' }; }).then(function (d) {
        if (!d || typeof d !== 'object') d = { ok: false, error: '响应异常' };
        d._status = r.status; return d;
      });
    }).catch(function () { return { ok: false, error: '网络错误' }; });
  }
  function feedbackTo(id, text, kind) {
    var el = $(id);
    if (!el) return;
    el.textContent = text || '';
    el.className = 'wsFeedback' + (kind ? ' ' + kind : '');
  }
  function feedback(text, kind) { feedbackTo('giSettingsFeedback', text, kind); }
  function curSymbol() {
    var raw = String((pricing && pricing.currency) || '¥').trim();
    return /^[¥￥$€£]/.test(raw) ? raw.slice(0, 1) : '¥';
  }
  function fmtTime(ts) {
    var d = new Date(Number(ts) || 0);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  function fmtDur(ms) {
    var s = Math.round((Number(ms) || 0) / 1000);
    if (!s) return '';
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  function coll() { return catalog.filter(function (g) { return selectedIds.indexOf(g.id) >= 0; }); }

  /* ---------- 礼物库 ---------- */
  function ensurePreviewLayer() {
    if (previewLayer) return previewLayer;
    if (!window.YinshuGift) return null;
    try {
      previewLayer = window.YinshuGift.createLayer({
        overlay: $('previewGiftOverlay'), effect: $('previewGiftEffect'), canvasBox: $('previewGiftCanvasBox'),
        banner: $('previewGiftBanner'), senderEl: $('previewGiftSender'), nameEl: $('previewGiftName'), msgEl: $('previewGiftMsg'),
        preview: true
      });
    } catch (e) { previewLayer = null; }
    return previewLayer;
  }
  function collectSettings() {
    // 礼物播放设置（位置/大小/透明度/横幅）由管理端后台控制，DJ 端只读展示、原样回传，避免覆盖后台配置
    return {
      position: cloudSettings.position || settings.position || 'center',
      scale: clamp(cloudSettings.scale != null ? cloudSettings.scale : settings.scale, 80, 120, 80),
      opacity: clamp(cloudSettings.opacity != null ? cloudSettings.opacity : settings.opacity, 10, 100, 100),
      showBanner: cloudSettings.showBanner != null ? !!cloudSettings.showBanner : settings.showBanner !== false,
      duration: Number(cloudSettings.duration != null ? cloudSettings.duration : settings.duration) || 0,
      aboveLyrics: true
    };
  }
  function updateChip() {
    var chip = $('giStateChip');
    if (chip) chip.textContent = '已开放 ' + selectedIds.length + ' 款 · 待播 ' + giftQueue.length;
    var gc = $('giGiftCount'); if (gc) gc.textContent = selectedIds.length + ' 款';
    var qc = $('giQueueCount'); if (qc) qc.textContent = giftQueue.length + ' 个待播';
  }
  function renderCatalog() {
    var grid = $('giGiftGrid'); if (!grid) return;
    if (!catalog.length) { grid.innerHTML = '<p class="giEmpty">礼物库为空</p>'; return; }
    var kw = String(($('giGiftSearch') && $('giGiftSearch').value) || '').trim().toLowerCase();
    var list = kw ? catalog.filter(function (g) { return String(g.name || '').toLowerCase().indexOf(kw) >= 0; }) : catalog;
    if (!list.length) { grid.innerHTML = '<p class="giEmpty">没有匹配的礼物。</p>'; return; }
    grid.innerHTML = list.map(function (g) {
      var on = selectedIds.indexOf(g.id) >= 0;
      var price = (pricing && pricing.giftPrices && pricing.giftPrices[g.id] != null) ? pricing.giftPrices[g.id] : '';
      if (price === '' || Number(price) < MIN_PRICE) price = MIN_PRICE;
      var cur = curSymbol();
      return '<div class="giGiftCard' + (on ? ' selected' : '') + '" data-gi-card="' + esc(g.id) + '">' +
        '<button type="button" class="giGiftMain" data-gift-toggle="' + esc(g.id) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
        '<img src="' + esc(g.thumbUrl) + '" alt="' + esc(g.name) + '" loading="lazy" />' +
        '<b>' + esc(g.name) + '</b><span class="giGiftState">' + (on ? '✓ 已开放' : '未开放') + '</span></button>' +
        '<span class="giGiftPriceTag">' + esc(cur) + esc(price === '' ? '—' : price) + '</span></div>';
    }).join('');
  }
  function renderSelected() {
    var box = $('giSelectedList'); if (!box) return;
    var list = coll();
    if (!list.length) { box.innerHTML = '<p class="giEmpty">还没有开放礼物，点击「选择礼物」添加。</p>'; return; }
    var cur = curSymbol();
    box.innerHTML = list.map(function (g, i) {
      var price = (pricing && pricing.giftPrices && pricing.giftPrices[g.id] != null) ? pricing.giftPrices[g.id] : '';
      if (price === '' || Number(price) < MIN_PRICE) price = MIN_PRICE;
      return '<div class="giSelectedRow" data-gi-row="' + esc(g.id) + '">' +
        '<span class="giOrder">' + (i + 1) + '</span>' +
        '<img src="' + esc(g.thumbUrl) + '" alt="" loading="lazy" decoding="async" />' +
        '<b>' + esc(g.name) + '</b>' +
        '<label class="giPriceLabel" title="观众送这款礼物的价格（最低 1 元）">' + esc(cur) +
          '<input type="number" min="1" step="1" data-gi-price="' + esc(g.id) + '" value="' + esc(price) + '" placeholder="1" />' +
        '</label>' +
        '<button type="button" data-gi-up="' + esc(g.id) + '" title="上移"' + (i === 0 ? ' disabled' : '') + '>↑</button>' +
        '<button type="button" data-gi-down="' + esc(g.id) + '" title="下移"' + (i === list.length - 1 ? ' disabled' : '') + '>↓</button>' +
        '<button type="button" class="danger" data-gi-remove="' + esc(g.id) + '" title="取消开放">×</button></div>';
    }).join('');
  }
  function persistSelection(silent) {
    var payload = { selected: selectedIds.slice(), settings: collectSettings() };
    saveChain = saveChain.then(function () {
      return api('/api/gifts/selection', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      }).then(function (d) {
        if (!d.ok) { feedback(d.error || '保存失败', 'err'); return; }
        settings = Object.assign({}, settings, d.settings || payload.settings);
        if (!silent) feedback('已保存，微信小程序端实时生效', 'ok');
      });
    });
    return saveChain;
  }
  function toggleGift(id) {
    var idx = selectedIds.indexOf(id);
    if (idx >= 0) selectedIds.splice(idx, 1);
    else selectedIds.push(id);
    renderCatalog(); renderSelected(); updateChip();
    persistSelection(true);
  }
  function moveSelected(id, dir) {
    var i = selectedIds.indexOf(id);
    if (i < 0) return;
    var j = i + dir;
    if (j < 0 || j >= selectedIds.length) return;
    var tmp = selectedIds[i]; selectedIds[i] = selectedIds[j]; selectedIds[j] = tmp;
    renderSelected();
    persistSelection(true);
  }
  function playPreview(gift) {
    if (!gift) { feedback('请先勾选一款礼物', 'err'); return; }
    previewGiftId = gift.id;
    ensurePreviewLayer();
    if (!previewLayer) { feedback('SVGA 播放器未加载', 'err'); return; }
    previewSeq += 1;
    var my = previewSeq;
    if ($('giPreviewEmpty')) $('giPreviewEmpty').hidden = true;
    if ($('giPreviewTag')) $('giPreviewTag').textContent = '预览：' + gift.name;
    feedback('正在预览：' + gift.name, '');
    previewLayer.play({ giftName: gift.name, name: gift.name, count: 1, sender: '预览', svgaUrl: gift.svgaUrl }, collectSettings()).then(function (why) {
      if (my !== previewSeq) return;
      if ($('giPreviewEmpty')) $('giPreviewEmpty').hidden = false;
      if ($('giPreviewTag')) $('giPreviewTag').textContent = '预览';
      if (String(why || '').indexOf('error') >= 0) {
        var err = previewLayer && previewLayer.lastError ? previewLayer.lastError() : '';
        feedback('该礼物素材无法播放' + (err ? '：' + err : '') , 'err');
      } else if (why && why !== 'stopped') {
        feedback('预览结束', '');
      }
    });
  }
  function loadCatalog() {
    return api('/api/gifts/catalog').then(function (d) {
      if (!d.ok) { feedback(d.error || '礼物库加载失败', 'err'); return; }
      catalog = Array.isArray(d.catalog) ? d.catalog : [];
      selectedIds = Array.isArray(d.selected) ? d.selected.filter(function (id) { return catalog.some(function (g) { return g.id === id; }); }) : [];
      settings = Object.assign(settings, d.settings || {});
      cloudSettings = Object.assign({}, cloudSettings, d.settings || {});
      renderCatalog(); renderSelected(); updateChip();
    });
  }
  function actionEnabled() {
    return {
      gift: !pricing.enabled || pricing.enabled.gift !== false,
      song: !pricing.enabled || pricing.enabled.song !== false
    };
  }
  function qrHintText(en) {
    if (en.gift && en.song) return '微信扫码直接进入当前活动现场，可送礼或点歌';
    if (en.gift) return '微信扫码直接进入当前活动现场送礼';
    if (en.song) return '微信扫码直接进入当前活动现场点歌';
    return '礼物和点歌均已关闭，大屏不显示互动码';
  }
  function renderQrBoxes() {
    var en = actionEnabled();
    var show = en.gift || en.song;
    var hasQr = !!(qrInfo.loaded && qrInfo.qr && show);
    var hint = qrInfo.error || qrHintText(en);
    if ($('giQrBox')) $('giQrBox').hidden = !en.gift;
    if ($('soQrBox')) $('soQrBox').hidden = !en.song;
    if ($('giQrImg')) { $('giQrImg').src = hasQr ? qrInfo.qr : ''; $('giQrImg').hidden = !hasQr; }
    if ($('giEventCode')) $('giEventCode').textContent = (hasQr && qrInfo.code) ? ('场次码 ' + qrInfo.code) : '';
    if ($('giQrHint')) $('giQrHint').textContent = hint;
    if ($('soQrImg')) { $('soQrImg').src = hasQr ? qrInfo.qr : ''; $('soQrImg').hidden = !hasQr; }
    if ($('soEventCode')) $('soEventCode').textContent = (hasQr && qrInfo.code) ? ('场次码 ' + qrInfo.code) : '';
    if ($('soQrHint')) $('soQrHint').textContent = hint;
  }
  function loadQr() {
    return api('/api/screen/qr?target=interact').then(function (d) {
      if (!d.ok) {
        eventCode = ''; eventPath = ''; qrUrl = ''; qrInfo = { qr: '', code: '', error: d.error || '请先登录云端账号后再开启现场互动', loaded: true };
        renderQrBoxes();
        return;
      }
      if (d.show === false && d.why === 'disabled') {
        eventCode = ''; eventPath = ''; qrUrl = ''; qrInfo = { qr: '', code: '', error: '', loaded: true };
        renderQrBoxes();
        return;
      }
      eventCode = d.code || '';
      eventPath = d.url || '';
      qrUrl = d.page ? (d.page + (eventCode ? '?code=' + eventCode : '')) : '';
      var err = '';
      if (d.qr) err = '';
      else if (d.error) err = '小程序码未生成：' + d.error;
      else if (eventCode) err = '微信小程序码生成中，请稍后刷新';
      qrInfo = { qr: d.qr || '', code: eventCode, error: err, loaded: true };
      renderQrBoxes();
    });
  }

  /* ---------- 礼物队列 ---------- */
  function renderQueue() {
    var box = $('giGiftQueue'); if (!box) return;
    updateChip();
    var sig = JSON.stringify(giftQueue.map(function (x) { return [x.id, x.sender, x.count]; }));
    if (sig === lastQueueSig) return;
    lastQueueSig = sig;
    if (!giftQueue.length) { box.innerHTML = '<p class="giEmpty">暂无礼物，观众在微信小程序送礼后会进入这里并自动上大屏。</p>'; return; }
    box.innerHTML = giftQueue.map(function (g, i) {
      return '<div class="giQueueRow' + (i === 0 ? ' is-head' : '') + '">' +
        '<span class="giQueueIdx">' + (i === 0 ? '待播' : i + 1) + '</span>' +
        '<img src="' + esc(g.thumbUrl || ('/gifts/' + g.giftId + '.png')) + '" alt="" loading="lazy" decoding="async" />' +
        '<div class="giQueueMeta"><b>' + esc(g.sender || '现场观众') + ' <i>送出</i> ' + esc(g.giftName || g.giftId) + (g.count > 1 ? ' ×' + g.count : '') + '</b>' +
        '<span>' + (g.message ? '“' + esc(g.message) + '” · ' : '') + fmtTime(g.at) + '</span></div>' +
        '<button type="button" class="danger" data-gi-qremove="' + esc(g.id) + '">移除</button></div>';
    }).join('');
  }

  /* ---------- 点歌歌单：主界面只显示已选歌曲，曲库在弹窗里勾选 ---------- */
  function applySongOrder(ids) {
    var picked = [];
    var rest = [];
    ids.forEach(function (id) {
      var s = songbook.find(function (x) { return x.id === id; });
      if (s) picked.push(Object.assign({}, s, { enabled: true }));
    });
    songbook.forEach(function (s) {
      if (ids.indexOf(s.id) < 0) rest.push(Object.assign({}, s, { enabled: false }));
    });
    songbook = picked.concat(rest);
  }
  function renderSelectedSongs() {
    var box = $('giSelectedSongs'); if (!box) return;
    var list = songbook.filter(function (x) { return x.enabled; });
    if ($('giSongCount')) $('giSongCount').textContent = list.length + ' 首';
    if (!list.length) { box.innerHTML = '<p class="giEmpty">还没有开放歌曲，点击「选择歌曲」添加。</p>'; return; }
    box.innerHTML = list.map(function (s, i) {
      var meta = [];
      if (s.lineCount) meta.push(s.lineCount + ' 句歌词');
      else meta.push('未识别歌词');
      if (s.durationMs) meta.push(fmtDur(s.durationMs));
      return '<div class="giSongRow on" data-gi-song="' + esc(s.id) + '">' +
        '<span class="giOrder">' + (i + 1) + '</span>' +
        '<span class="giSongTitle">' + esc(s.title) + '<span class="giSongbadge' + (s.lineCount ? '' : ' off') + '">' + (s.lineCount ? '已识别' : '未识别') + '</span></span>' +
        '<span class="giSongMeta">' + esc(meta.join(' · ')) + '</span>' +
        '<span class="giSongTools"><button type="button" data-sb-move="' + esc(s.id) + '" data-dir="-1" title="上移"' + (i === 0 ? ' disabled' : '') + '>↑</button>' +
        '<button type="button" data-sb-move="' + esc(s.id) + '" data-dir="1" title="下移"' + (i === list.length - 1 ? ' disabled' : '') + '>↓</button>' +
        '<button type="button" class="danger" data-sb-remove="' + esc(s.id) + '" title="取消开放">×</button></span></div>';
    }).join('');
  }
  function renderSongPicker() {
    var box = $('giSongbook'); if (!box) return;
    if (!songbook.length) {
      box.innerHTML = '<p class="giEmpty">当前曲库为空，请先在曲库中导入歌曲。</p>';
      return;
    }
    var kw = String(($('giSongSearch') && $('giSongSearch').value) || '').trim().toLowerCase();
    var list = kw ? songbook.filter(function (s) { return String(s.title || '').toLowerCase().indexOf(kw) >= 0; }) : songbook.slice().sort(function (a, b) {
      // 已选歌曲排前面，方便查看
      return (b.enabled ? 1 : 0) - (a.enabled ? 1 : 0);
    });
    if (!list.length) { box.innerHTML = '<p class="giEmpty">没有匹配的曲库歌曲。</p>'; return; }
    box.innerHTML = list.map(function (s) {
      var meta = [];
      if (s.lineCount) meta.push(s.lineCount + ' 句歌词');
      else meta.push('未识别歌词');
      if (s.durationMs) meta.push(fmtDur(s.durationMs));
      return '<div class="giSongRow' + (s.enabled ? ' on' : '') + '" data-gi-song="' + esc(s.id) + '">' +
        '<label class="giSongCheck"><input type="checkbox" data-sb-toggle="' + esc(s.id) + '"' + (s.enabled ? ' checked' : '') + ' />' +
        '<span class="giSongTitle">' + esc(s.title) + '<span class="giSongbadge' + (s.lineCount ? '' : ' off') + '">' + (s.lineCount ? '已识别' : '未识别') + '</span></span></label>' +
        '<span class="giSongMeta">' + esc(meta.join(' · ')) + '</span></div>';
    }).join('');
  }
  function renderSongbook() {
    renderSelectedSongs();
    renderSongPicker();
  }
  function loadSongbook(force) {
    return api('/api/songbook').then(function (d) {
      if (!d.ok) return;
      var items = Array.isArray(d.items) ? d.items : [];
      var sig = JSON.stringify(items.map(function (x) { return [x.id, x.enabled, x.title, x.lineCount]; }));
      if (!force && sig === lastSongSig) return;
      lastSongSig = sig;
      songbook = items;
      renderSongbook();
    });
  }
  function saveSongbook(ids, msg) {
    return api('/api/songbook/selection', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: ids })
    }).then(function (d) {
      if (!d.ok) { feedbackTo('soSettingsFeedback', d.error || '歌单保存失败', 'err'); return; }
      songbook = Array.isArray(d.items) ? d.items : songbook;
      lastSongSig = JSON.stringify(songbook.map(function (x) { return [x.id, x.enabled, x.title, x.lineCount]; }));
      renderSongbook();
      if (msg) feedbackTo('soSettingsFeedback', msg, 'ok');
    });
  }
  function toggleSong(id, on) {
    var enabled = songbook.filter(function (x) { return x.enabled && x.id !== id; }).map(function (x) { return x.id; });
    if (on) enabled.push(id);
    applySongOrder(enabled);
    renderSongbook();
    saveSongbook(enabled, '点歌歌单已更新');
  }
  function removeSong(id) {
    toggleSong(id, false);
  }
  function moveSong(id, dir) {
    var enabled = songbook.filter(function (x) { return x.enabled; }).map(function (x) { return x.id; });
    var idx = enabled.indexOf(id);
    if (idx < 0) return;
    var j = idx + dir;
    if (j < 0 || j >= enabled.length) return;
    var tmp = enabled[idx]; enabled[idx] = enabled[j]; enabled[j] = tmp;
    applySongOrder(enabled);
    renderSongbook();
    saveSongbook(enabled, '');
  }

  /* ---------- 点歌申请 ---------- */
  var REQ_STATUS = { pending: '待接受', accepted: '已接受', playing: '正在播放', done: '已完成', ignored: '已忽略' };
  function reqIsActive(r) { return r.status === 'pending' || r.status === 'accepted' || r.status === 'playing'; }
  function reqVisible() {
    if (reqFilter === 'all') return requests;
    if (reqFilter === 'high') return requests.filter(function (r) { return r.governance && r.governance.level === 'high' && reqIsActive(r); });
    return requests.filter(reqIsActive);
  }
  function reqSelectedIds() { return Object.keys(reqSelected).filter(function (id) { return reqSelected[id]; }); }
  function renderRequests() {
    var box = $('giRequestList'); if (!box) return;
    var active = requests.filter(reqIsActive);
    if ($('giReqCount')) $('giReqCount').textContent = active.length + ' 条待处理' +
      (reqSummary && reqSummary.high ? ' · ' + reqSummary.high + ' 条高风险' : '') +
      (reqGovernance ? ' · 上限 ' + reqGovernance.maxActive : '');
    var sig = JSON.stringify([reqFilter, reqSelected, reqSummary, requests.map(function (r) {
      return [r.id, r.status, r.position, r.title, r.sender, r.message, r.governance && [r.governance.score, r.governance.level, r.governance.flags]];
    })]);
    if (sig === lastReqSig) return;
    lastReqSig = sig;
    var rows = reqVisible();
    var thumbs = '<div class="giReqToolbar">' +
      '<div class="giReqFilters">' +
      '<button type="button" data-req-filter="active" class="' + (reqFilter === 'active' ? 'on' : '') + '">待处理</button>' +
      '<button type="button" data-req-filter="high" class="' + (reqFilter === 'high' ? 'on' : '') + '">高风险</button>' +
      '<button type="button" data-req-filter="all" class="' + (reqFilter === 'all' ? 'on' : '') + '">全部</button>' +
      '</div><div class="giReqBatch">' +
      '<button type="button" data-req-batch="accept">批量接受</button>' +
      '<button type="button" data-req-batch="done">批量完成</button>' +
      '<button type="button" class="danger" data-req-batch="ignore">批量忽略</button>' +
      '<button type="button" class="danger" data-req-batch="ignore-high">一键忽略高风险</button>' +
      '</div></div>';
    if (!rows.length) {
      box.innerHTML = thumbs + '<p class="giEmpty">' + (requests.length ? '当前筛选下没有点歌申请。' : '暂无点歌申请。') + '</p>';
      return;
    }
    box.innerHTML = thumbs + rows.map(function (r) {
      var st = r.status || 'pending';
      var activeRow = reqIsActive(r);
      var gov = r.governance || null;
      var btns = '';
      if (activeRow) btns += '<label class="giReqPick"><input type="checkbox" data-req-select="' + esc(r.id) + '"' + (reqSelected[r.id] ? ' checked' : '') + '><span>选</span></label>';
      if (st === 'pending') {
        btns += '<button type="button" data-req-action="top" data-req-id="' + esc(r.id) + '">置顶</button>';
        btns += '<button type="button" data-req-action="accept" data-req-id="' + esc(r.id) + '">接受</button>';
      }
      if (st === 'accepted') btns += '<button type="button" data-req-action="top" data-req-id="' + esc(r.id) + '">置顶</button>';
      if (activeRow) {
        btns += '<button type="button" class="primary" data-req-action="play" data-req-id="' + esc(r.id) + '">▶ 上屏播放</button>';
        btns += '<button type="button" data-req-action="done" data-req-id="' + esc(r.id) + '">完成</button>';
        btns += '<button type="button" class="danger" data-req-action="ignore" data-req-id="' + esc(r.id) + '">忽略</button>';
      }
      var risk = '';
      if (gov && gov.level && gov.level !== 'low') {
        risk = '<div class="giReqRisk ' + esc(gov.level) + '"><b>风险 ' + esc(gov.score) + '</b>' +
          (gov.flags || []).map(function (f) { return '<span>' + esc(f) + '</span>'; }).join('') +
          ((gov.suggestions || []).length ? '<em>' + esc(gov.suggestions[0]) + '</em>' : '') + '</div>';
      }
      return '<div class="giReqRow ' + esc(st) + (gov && gov.level === 'high' ? ' highRisk' : '') + '">' +
        '<span class="giReqStatus ' + esc(st) + '">' + esc(REQ_STATUS[st] || st) + (r.position > 0 && activeRow ? ' · #' + r.position : '') + '</span>' +
        '<div class="giReqMeta"><b>' + esc(r.title || '现场点歌') + '</b>' +
        '<span>来自 ' + esc(r.sender || '现场观众') + ' · ' + fmtTime(r.at) + (r.message ? ' · “' + esc(r.message) + '”' : '') + '</span>' + risk + '</div>' +
        '<div class="giReqActions">' + btns + '</div></div>';
    }).join('');
  }
  function loadRequests(force) {
    return api('/api/song-requests/review').then(function (d) {
      if (!d.ok) return;
      requests = Array.isArray(d.items) ? d.items : [];
      reqSummary = d.summary || null;
      reqGovernance = d.settings || reqGovernance;
      var activeIds = {};
      requests.forEach(function (r) { if (reqIsActive(r)) activeIds[r.id] = true; });
      Object.keys(reqSelected).forEach(function (id) { if (!activeIds[id]) delete reqSelected[id]; });
      lastReqSig = '';
      renderRequests();
    }).catch(function () {
      return api('/api/song-requests').then(function (d) {
        if (!d.ok) return;
        requests = Array.isArray(d.items) ? d.items : [];
        reqSummary = null;
        lastReqSig = '';
        renderRequests();
      });
    });
  }
  function doReqBatch(action, explicitIds) {
    var ids = explicitIds || reqSelectedIds();
    if (!ids.length) { feedback(action === 'ignore-high' ? '当前没有自动判定为高风险的待处理点歌' : '请先勾选要处理点歌', 'err'); return; }
    var realAction = action === 'ignore-high' ? 'ignore' : action;
    return api('/api/song-requests/batch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: realAction, ids: ids })
    }).then(function (d) {
      if (!d.ok && !d.processed) { feedback(d.error || '批量操作失败', 'err'); return; }
      if (Array.isArray(d.items)) requests = d.items;
      reqSelected = {};
      lastReqSig = '';
      renderRequests();
      feedback('批量' + (realAction === 'accept' ? '接受' : realAction === 'done' ? '完成' : '忽略') + ' ' + (d.processed || 0) + ' 条' + (d.failed ? '，失败 ' + d.failed + ' 条' : ''), d.failed ? 'err' : 'ok');
      loadRequests();
    });
  }
  function doReqAction(id, action) {
    if (action === 'play') {
      var req = requests.find(function (r) { return r.id === id; });
      return api('/api/song-requests/action', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id, action: action })
      }).then(function (d) {
        if (!d.ok) { feedback(d.error || '操作失败', 'err'); return; }
        requests = Array.isArray(d.items) ? d.items : requests;
        lastReqSig = '';
        renderRequests();
        if (typeof window.yinshuPlayRequestedSong === 'function' && req && req.projectId) {
          window.yinshuPlayRequestedSong(req.projectId, req.title).then(function (r2) {
            if (r2 && r2.ok) feedback('已上屏播放：' + (req.title || r2.title) + '，歌词已同步到预览/大屏', 'ok');
            else feedback('点歌已标记播放，但歌词同步失败：' + ((r2 && r2.error) || '未知错误'), 'err');
          });
        } else {
          feedback('点歌已上屏（仅显示点歌卡片）', 'ok');
        }
        loadRequests();
      });
    }
    return api('/api/song-requests/action', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id, action: action })
    }).then(function (d) {
      if (!d.ok) { feedback(d.error || '操作失败', 'err'); return; }
      requests = Array.isArray(d.items) ? d.items : requests;
      lastReqSig = '';
      renderRequests();
      feedback(action === 'done' ? '已标记完成' : action === 'ignore' ? '已忽略该点歌' : '已更新点歌状态', 'ok');
    });
  }

  /* ---------- 轮询状态 ---------- */
  function loadState() {
    if (document.hidden) return Promise.resolve();
    return api('/api/gifts/state').then(function (d) {
      if (!d.ok) return;
      var gs = d.gifts || {};
      giftQueue = Array.isArray(gs.queue) ? gs.queue : [];
      renderQueue();
      if (Array.isArray(d.songbook)) {
        var sig = JSON.stringify(d.songbook.map(function (x) { return [x.id, x.enabled, x.title, x.lineCount]; }));
        if (sig !== lastSongSig) { lastSongSig = sig; songbook = d.songbook; renderSongbook(); }
      }
      if (Array.isArray(d.requests)) {
        var reqSig = JSON.stringify(d.requests.map(function (r) { return [r.id, r.status, r.position, r.title, r.sender, r.message]; }));
        if (reqSig !== lastReqSig) {
          requests = d.requests;
          renderRequests();
        }
      }
    });
  }
  function pollAll() {
    loadState();
  }

  /* ---------- 事件绑定 ---------- */
  function bind() {
    if (started) return;
    started = true;
    var grid = $('giGiftGrid');
    if (grid) grid.addEventListener('click', function (ev) {
      var pv = ev.target.closest ? ev.target.closest('[data-gift-preview]') : null;
      if (pv) {
        var g0 = catalog.find(function (g) { return g.id === pv.getAttribute('data-gift-preview'); });
        if (g0) playPreview(g0);
        return;
      }
      var tg = ev.target.closest ? ev.target.closest('[data-gift-toggle]') : null;
      if (tg) toggleGift(tg.getAttribute('data-gift-toggle'));
    });
    var sel = $('giSelectedList');
    if (sel) sel.addEventListener('click', function (ev) {
      var up = ev.target.closest ? ev.target.closest('[data-gi-up]') : null;
      var dn = ev.target.closest ? ev.target.closest('[data-gi-down]') : null;
      var rm = ev.target.closest ? ev.target.closest('[data-gi-remove]') : null;
      if (up) moveSelected(up.getAttribute('data-gi-up'), -1);
      else if (dn) moveSelected(dn.getAttribute('data-gi-down'), 1);
      else if (rm) toggleGift(rm.getAttribute('data-gi-remove'));
    });
    var qbox = $('giGiftQueue');
    if (qbox) qbox.addEventListener('click', function (ev) {
      var rm = ev.target.closest ? ev.target.closest('[data-gi-qremove]') : null;
      if (!rm) return;
      var id = rm.getAttribute('data-gi-qremove');
      api('/api/gifts/remove', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id }) }).then(function (d) {
        if (d.ok && d.gifts) { giftQueue = d.gifts.queue || []; lastQueueSig = ''; renderQueue(); feedback('已移除该礼物', 'ok'); }
      });
    });
    if ($('giQueueClear')) $('giQueueClear').addEventListener('click', function () {
      if (!giftQueue.length) return;
      if (typeof confirm === 'function' && !confirm('确定清空所有待播礼物吗？')) return;
      api('/api/gifts/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(function (d) {
        if (d.ok && d.gifts) { giftQueue = d.gifts.queue || []; lastQueueSig = ''; renderQueue(); feedback('礼物队列已清空', 'ok'); }
      });
    });
    if ($('giOpenGiftPicker')) $('giOpenGiftPicker').addEventListener('click', function () { if ($('giGiftModal')) $('giGiftModal').hidden = false; renderCatalog(); });
    if ($('giGiftModalClose')) $('giGiftModalClose').addEventListener('click', function () { if ($('giGiftModal')) $('giGiftModal').hidden = true; });
    if ($('giGiftModal')) $('giGiftModal').addEventListener('click', function (ev) { if (ev.target === $('giGiftModal')) $('giGiftModal').hidden = true; });
    if ($('giOpenSongPicker')) $('giOpenSongPicker').addEventListener('click', function () { if ($('giSongModal')) $('giSongModal').hidden = false; renderSongPicker(); });
    if ($('giSongModalClose')) $('giSongModalClose').addEventListener('click', function () { if ($('giSongModal')) $('giSongModal').hidden = true; });
    if ($('giSongModal')) $('giSongModal').addEventListener('click', function (ev) { if (ev.target === $('giSongModal')) $('giSongModal').hidden = true; });
    var sb = $('giSongbook');
    if (sb) {
      sb.addEventListener('change', function (ev) {
        var cb = ev.target.closest ? ev.target.closest('[data-sb-toggle]') : null;
        if (cb) toggleSong(cb.getAttribute('data-sb-toggle'), cb.checked);
      });
    }
    var selSongs = $('giSelectedSongs');
    if (selSongs) selSongs.addEventListener('click', function (ev) {
      var mv = ev.target.closest ? ev.target.closest('[data-sb-move]') : null;
      if (mv) { moveSong(mv.getAttribute('data-sb-move'), Number(mv.getAttribute('data-dir')) || 0); return; }
      var rm = ev.target.closest ? ev.target.closest('[data-sb-remove]') : null;
      if (rm) removeSong(rm.getAttribute('data-sb-remove'));
    });
    var rb = $('giRequestList');
    if (rb) rb.addEventListener('click', function (ev) {
      var b = ev.target.closest ? ev.target.closest('[data-req-action]') : null;
      if (b) { doReqAction(b.getAttribute('data-req-id'), b.getAttribute('data-req-action')); return; }
      var f = ev.target.closest ? ev.target.closest('[data-req-filter]') : null;
      if (f) { reqFilter = f.getAttribute('data-req-filter') || 'active'; lastReqSig = ''; renderRequests(); return; }
      var batch = ev.target.closest ? ev.target.closest('[data-req-batch]') : null;
      if (batch) {
        var act = batch.getAttribute('data-req-batch');
        if (act === 'ignore-high') {
          var highIds = requests.filter(function (r) { return reqIsActive(r) && r.governance && r.governance.recommend === 'ignore'; }).map(function (r) { return r.id; });
          if (!highIds.length) { feedback('当前没有自动判定为高风险的待处理点歌', 'err'); return; }
          if (typeof confirm === 'function' && !confirm('确定批量忽略 ' + highIds.length + ' 条高风险点歌吗？')) return;
          doReqBatch('ignore-high', highIds);
        } else doReqBatch(act);
      }
    });
    if (rb) rb.addEventListener('change', function (ev) {
      var cb = ev.target.closest ? ev.target.closest('[data-req-select]') : null;
      if (!cb) return;
      var id = cb.getAttribute('data-req-select');
      if (cb.checked) reqSelected[id] = true; else delete reqSelected[id];
      lastReqSig = '';
      var cnt = $('giReqCount');
      if (cnt && reqSummary) cnt.textContent = reqSummary.active + ' 条待处理 · 已选 ' + reqSelectedIds().length + (reqSummary.high ? ' · ' + reqSummary.high + ' 条高风险' : '');
    });
    if ($('giReqClearHistory')) $('giReqClearHistory').addEventListener('click', function () {
      api('/api/song-requests/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'clear' }) }).then(function (d) {
        if (d.ok) { requests = d.items || requests.filter(function (r) { return r.status === 'pending' || r.status === 'accepted' || r.status === 'playing'; }); lastReqSig = ''; renderRequests(); feedback('已清空已结束的点歌记录', 'ok'); }
      });
    });
    if ($('giReqClearActive')) $('giReqClearActive').addEventListener('click', function () {
      if (typeof confirm === 'function' && !confirm('确定清空所有待处理的点歌申请吗？')) return;
      api('/api/song-requests/action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'clearActive' }) }).then(function (d) {
        if (d.ok) { requests = d.items || requests.filter(function (r) { return !(r.status === 'pending' || r.status === 'accepted' || r.status === 'playing'); }); lastReqSig = ''; renderRequests(); feedback('已清空待处理点歌', 'ok'); }
      });
    });
    if ($('giQrCopy')) $('giQrCopy').addEventListener('click', function () {
      if (!eventCode) { feedback('场次码尚未生成', 'err'); return; }
      var copyText = '音术 Super DJ Mix 现场互动，微信扫码直接进入当前活动现场，场次码：' + eventCode;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(copyText).then(function () { feedback('已复制：' + copyText, 'ok'); }).catch(function () { feedback(copyText, ''); });
      } else feedback(copyText, '');
    });
  }

  /* ---------- 礼物 / 点歌定价与收入 ---------- */
  function moneyText(n) {
    var v = Math.round((Number(n) || 0) * 100) / 100;
    return curSymbol() + (Number.isInteger(v) ? v : v.toFixed(2));
  }
  function shareOf(kind) {
    var raw = kind === 'song' ? pricing.songRevenueShare : pricing.giftRevenueShare;
    if (raw == null) raw = pricing.revenueShare;
    return Math.max(0, Math.min(100, Number(raw == null ? 30 : raw) || 0));
  }
  function splitSentence() {
    return '礼物平台抽成 ' + shareOf('gift') + '% · 点歌平台抽成 ' + shareOf('song') + '% · 其余结算给 DJ · 币种 ' + curSymbol();
  }
  function applyPricingToUi() {
    var giftDjPct = Math.round((100 - shareOf('gift')) * 100) / 100;
    var songDjPct = Math.round((100 - shareOf('song')) * 100) / 100;
    if ($('giSplitInline')) $('giSplitInline').textContent = '送礼收入 ' + giftDjPct + '% 结算给 DJ';
    if ($('soSplitInline')) $('soSplitInline').textContent = songDjPct + '%';
    var songPrice = Number(pricing.songPrice);
    if (!Number.isFinite(songPrice) || songPrice < MIN_PRICE) songPrice = MIN_PRICE;
    if ($('soSongPrice')) {
      $('soSongPrice').min = String(MIN_PRICE);
      $('soSongPrice').value = String(songPrice);
    }
    renderCatalog(); renderSelected();
    renderQrBoxes();
  }
  function loadPricing() {
    return api('/api/interaction/pricing').then(function (d) {
      if (d && d.ok && d.pricing) pricing = d.pricing;
      applyPricingToUi();
      return pricing;
    }).catch(function () { applyPricingToUi(); return pricing; });
  }
  function collectPricingFromUi() {
    var songRaw = $('soSongPrice') && $('soSongPrice').value !== '' ? Number($('soSongPrice').value) : Number(pricing.songPrice);
    if (!Number.isFinite(songRaw) || songRaw < MIN_PRICE) throw new Error('点歌价格不得低于 ' + MIN_PRICE + ' 元');
    var giftPrices = {};
    var rows = document.querySelectorAll('[data-gi-price]');
    for (var i = 0; i < rows.length; i++) {
      var id = rows[i].getAttribute('data-gi-price');
      var raw = rows[i].value === '' ? MIN_PRICE : Number(rows[i].value);
      if (!id) continue;
      if (!Number.isFinite(raw) || raw < MIN_PRICE) throw new Error('礼物价格不得低于 ' + MIN_PRICE + ' 元');
      giftPrices[id] = Math.round(raw * 100) / 100;
    }
    // 保留未在界面上出现的旧价格（避免取消勾选时丢价）
    Object.keys(pricing.giftPrices || {}).forEach(function (k) {
      if (giftPrices[k] == null && document.querySelector('[data-gi-price="' + k + '"]') == null) {
        giftPrices[k] = Math.max(MIN_PRICE, Number(pricing.giftPrices[k]) || MIN_PRICE);
      }
    });
    return {
      // 抽成、币种、礼物/点歌开关由管理端后台/大屏控制面板维护，这里只提交 DJ 可改的歌曲价格与礼物定价
      songPrice: Math.round(songRaw * 100) / 100,
      giftPrices: giftPrices
    };
  }
  function savePricing(fromSong) {
    var payload;
    try {
      payload = collectPricingFromUi();
    } catch (e) {
      var vmsg = (e && e.message) || '价格不得低于 1 元';
      if (fromSong) feedbackTo('soSettingsFeedback', vmsg, 'err');
      else if (typeof toast === 'function') toast('保存失败：' + vmsg);
      return Promise.resolve();
    }
    return api('/api/interaction/pricing', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pricing: payload })
    }).then(function (d) {
      if (!d.ok) throw new Error(d.error || '保存失败');
      pricing = d.pricing;
      applyPricingToUi();
      renderSelected();
      if (d.synced === false) {
        var warn = '已保存到本地，但未同步到微信小程序：' + (d.syncWarning || '请检查云端登录状态');
        if (fromSong) feedbackTo('soSettingsFeedback', warn, 'err');
        else if (typeof toast === 'function') toast(warn);
        return;
      }
      if (fromSong) feedbackTo('soSettingsFeedback', '价格已保存，微信小程序端已同步', 'ok');
      if (typeof toast === 'function') toast(fromSong ? '点歌价格已保存并同步' : '礼物定价已保存并同步');
    }).catch(function (e) {
      var msg = (e && e.message) || '保存失败';
      if (fromSong) feedbackTo('soSettingsFeedback', msg, 'err');
      else if (typeof toast === 'function') toast('保存失败：' + msg);
    });
  }
  function loadIncome() {
    return api('/api/interaction/income').then(function (d) {
      if (!d || !d.ok) return;
      incomeTotals = d.totals || null;
      var t = incomeTotals || {};
      if ($('giIncomeMini')) $('giIncomeMini').innerHTML = '今日礼物收入：<b>' + esc(moneyText(t.giftGross || 0)) + '</b> · 应结算 DJ：<b>' + esc(moneyText(t.giftDjShare || 0)) + '</b>';
      if ($('soIncomeMini')) $('soIncomeMini').innerHTML = '今日点歌收入：<b>' + esc(moneyText(t.songGross || 0)) + '</b> · 应结算 DJ：<b>' + esc(moneyText(t.songDjShare || 0)) + '</b>';
    }).catch(function () {});
  }
  function bindPricing() {
    if ($('soSongPrice')) $('soSongPrice').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); savePricing(true); }
    });
    if ($('soSavePriceBtn')) $('soSavePriceBtn').addEventListener('click', function () { savePricing(true); });
    // 礼物价格输入：失焦即保存
    document.addEventListener('change', function (ev) {
      var el = ev.target;
      if (el && el.getAttribute && el.getAttribute('data-gi-price')) savePricing(false);
    });
  }

  function init() {
    if (!$('giftInteractSettings')) return;
    bind();
    bindPricing();
    loadPricing();
    loadCatalog().then(function () {
      loadQr();
      loadSongbook(true);
      loadRequests(true);
      loadState();
      loadIncome();
    });
    if ($('giSongSearch')) $('giSongSearch').addEventListener('input', function () { renderSongPicker(); });
    if ($('giGiftSearch')) $('giGiftSearch').addEventListener('input', function () { renderCatalog(); });
    // 轮询自适应：礼物/点歌页签可见时 5s，其余 20s（云端无推送，只能轮询）
    function interactTabVisible() {
      var p = document.getElementById('interactPaneGift');
      var q = document.getElementById('interactPaneSong');
      return !!((p && !p.hidden) || (q && !q.hidden));
    }
    var interactTick = 0;
    setInterval(function () {
      if (document.hidden) return;
      // 礼物/点歌页签不可见时不再后台轮询；SSE gifts 事件仍会触发 reloadState 即时刷新
      if (!interactTabVisible()) return;
      loadState();
    }, 5000);
    // 切到该页签时立即刷新一次
    document.querySelectorAll('.interactTabs [data-interact-tab="gift"]').forEach(function (b) {
      b.addEventListener('click', function () { loadCatalog().then(loadQr); loadState(); loadIncome(); });
    });
    document.querySelectorAll('.interactTabs [data-interact-tab="song"]').forEach(function (b) {
      b.addEventListener('click', function () { loadSongbook(true); loadRequests(true); loadPricing(); loadIncome(); });
    });
  }
  // actionBar 的置反开关改了定价后，同步面板内的勾选状态
  window.addEventListener('yinshu:pricing-changed', function (e) {
    if (e && e.detail) pricing = e.detail;
    try { applyPricingToUi(); } catch {}
    if (actionEnabled().gift || actionEnabled().song) { try { loadQr(); } catch (err) {} }
  });
  window.YinshuInteractGifts = {
    reloadPricing: function () { return loadPricing().then(function () { loadQr(); }); },
    reloadState: function () { return loadState(); },
    reloadAll: function () { return loadCatalog().then(function () { loadPricing(); loadQr(); loadSongbook(true); loadState(); loadIncome(); }); }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();