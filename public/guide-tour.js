/* 音术 Super DJ Mix · 新手引导教程
 * 1) 首次注册成功后由 cloud-auth.js 写入 pending 标记，进入主界面自动播放一遍；
 * 2) 侧栏「引导教程」按钮可随时重放；
 * 3) 其他子页面点击按钮会跳回现场首页并带 ?guide=1 重放。
 */
(function () {
  'use strict';
  const PENDING_KEY = 'yinshu.guide.pending';
  const SEEN_PREFIX = 'yinshu.guide.seen.';
  const PENDING_MAX_AGE = 7 * 24 * 3600 * 1000;

  const LIVE_STEPS = [
    {
      kicker: '欢迎使用',
      title: '欢迎使用音术 Super DJ Mix',
      desc: '只需 1 分钟，带你熟悉现场工作台的主要流程：先扫描本地曲库并提前识别 → 连接读盘软件 → 同步歌曲与歌词 → 设置大屏样式 → 选择屏幕并打开大屏。',
      tips: ['首次注册进入系统时会自动显示本引导', '之后可随时点击左侧「引导教程」重新播放']
    },
    {
      selector: '.homeRail a[href="/recognize.html"]',
      kicker: '第 1 步',
      title: '先扫描本地曲库并提前识别',
      desc: '进入「歌曲识别 → 扫描本地曲库」，选择或填写音乐文件夹路径，将音频索引进曲库；已存在的文件不会重复添加，识别完成后可直接用于大屏提词。建议演出前先扫描并提前识别常用歌曲，现场切歌时可直接上屏歌词，减少自动识别的延迟。',
      tips: ['支持直接选择音乐文件夹或手动填写路径', '点击下方「去扫描本地曲库」进入扫描与批量识别页面'],
      cta: { label: '去扫描本地曲库', href: '/recognize.html?guide=1' }
    },
    {
      selector: '.topBand',
      kicker: '第 2 步',
      title: '连接读盘软件与保存方案',
      desc: '这里用于选择并连接 Serato DJ Pro / rekordbox，调整大屏亮度。右上角可以保存本场演出方案，下次打开软件可直接应用。',
      tips: ['先打开读盘软件并播放歌曲，音术 Super DJ Mix 会自动检测连接', '点击「连接教学」可查看两个软件的详细配置方法']
    },
    {
      selector: '.previewPanelHead',
      kicker: '第 3 步',
      title: '预览顶部快捷控制条',
      desc: '现场预览顶部集中放置了防卡顿、让屏放 MP4、黑场以及「自动跟随」「自动识别」等现场开关；演出总结与开播方案切换位于顶栏。',
      tips: ['开启自动跟随后，读盘软件切歌会自动同步歌词', '未识别歌曲可在下方歌曲同步面板中一键识别']
    },
    {
      selector: '[data-track-sync-mount]',
      kicker: '第 4 步',
      title: '歌曲同步与歌词识别',
      desc: '这里显示读盘软件当前歌曲与歌词绑定状态。已识别的歌曲会直接预览、写入大屏或写回读盘软件；未识别时点击「识别当前歌曲」。',
      tips: ['一直显示「等待现场歌曲」时，点标题旁「连接方法」查看配置步骤', '也可以从「当前歌曲」下拉框直接选择曲库中的歌曲']
    },
    {
      selector: '.stylePanel .blindHead',
      kicker: '第 5 步',
      title: '歌词样式与字体',
      desc: '字体、配色、位置、模板特效、跑马灯、水印 Logo、直播模式等都在「歌词样式」中设置，修改后实时预览并自动保存。',
      tips: ['字体列表已内置常用字体，无需额外安装', '点击标题栏可展开或收起面板']
    },
    {
      selector: '.mallPanel .blindHead',
      kicker: '第 6 步',
      title: '素材商城与大屏素材',
      desc: '「素材商城 / 本地素材 / 上传素材 / 管理素材」都在这一栏；在大屏素材弹窗中选择要上屏的视频，支持多选、排序与播放模式设置。',
      tips: ['已购买的素材会同步到「大屏素材」列表', '切换视频素材不需要退出当前演出']
    },
    {
      selector: '.interactPanel .blindHead',
      kicker: '第 7 步',
      title: '大屏互动与暖场',
      desc: '在这里编辑暖场文案与背景、大屏祝福、祝福相册，以及配置礼物和点歌定价；弹窗选择即可，本地只展示已选中的列表。',
      tips: ['礼物、点歌、祝福、相册、跑马灯总开关在大屏控制面板（按 M 显示/隐藏）', '收入按比例自动结算，订单管理中可查看明细']
    },
    {
      selector: '.previewPanel',
      kicker: '第 8 步',
      title: '大屏预览与输出',
      desc: '左侧是实时大屏预览；下方「选择屏幕」可以直接读取本机显示器并把大屏窗口输出到副屏、投影或 LED 屏，也支持直接点「打开大屏窗口」。',
      tips: ['大屏窗口与本机预览同步更新', '礼物、点歌广播会在页面顶部悬浮提醒 10 秒']
    },
    {
      selector: '.previewFooter',
      kicker: '第 9 步',
      title: '选择屏幕并打开大屏',
      desc: '点击「选择屏幕」会读取本机所有显示器，选中副屏 / 投影 / LED 后大屏窗口会直接打开到对应屏幕；大屏窗口按 F 可切换全屏，按 M 显示或隐藏大屏操作板。默认推荐用 HDMI 线连接大屏。',
      tips: ['多屏时先在系统显示设置里选择「扩展这些显示器」', '「大屏显示」可选适应（保持比例）或铺满（裁边）']
    },
    {
      selector: '.railBottom',
      kicker: '第 10 步',
      title: '日志、充值与引导教程',
      desc: '左侧底部可以一键导出排查日志、进入充值、重放本引导教程；下方是账号与帮助入口。遇到问题可先导出日志再联系客服。',
      tips: ['随时点击「引导教程」可重新播放', '退出读盘软件后会自动清理旧连接缓存，避免切歌残留']
    }
  ];

  const RECOGNIZE_STEPS = [
    {
      kicker: '第 1 步',
      selector: '#panelScan',
      title: '扫描本地曲库',
      desc: '选择或填写音乐文件夹路径，将音频索引进曲库；已存在的文件不会重复添加，识别完成后可直接用于大屏提词。',
      tips: ['点击「选择文件夹」或直接填写音乐目录，再点「扫描目录」', '扫描只建立曲库索引，已有的歌曲不会重复添加']
    },
    {
      kicker: '第 2 步',
      selector: '#libSongsPanel',
      title: '提前识别常用歌曲',
      desc: '扫描完成后，在曲库歌曲中勾选常用歌曲，或点击「全选待识别」后点「识别所选」批量识别；建议演出前提前识别好，现场切歌时可直接上屏歌词，减少自动识别的延迟。',
      tips: ['相同内容命中缓存时不重复扣积分', '已识别的歌曲可直接用于大屏提词']
    },
    {
      kicker: '第 3 步',
      selector: '.quickLinks',
      title: '高级曲库管理',
      desc: '需要搜索筛选、查看识别历史或诊断与维护时，可从「高级曲库管理 / 识别历史 / 诊断与维护」进入；也可以在上方直接上传单个音频识别。',
      tips: ['高级曲库管理支持搜索、风格 / 语言筛选与分页显示']
    }
  ];

  const LIBRARY_STEPS = [
    {
      kicker: '欢迎使用',
      title: '歌曲库功能导览',
      desc: '歌曲库集中管理本地歌曲、识别歌词、一键串烧、格式转换与人声分离，也可以返回现场首页继续演出。'
    },
    {
      selector: '.libTabs',
      kicker: '功能分区',
      title: '按用途切换页签',
      desc: '「歌曲库 / 歌曲 / 批量识别 / 识别历史 / 一键串烧 / 我的曲库 / 格式转换 / 人声·伴奏 / 诊断与维护」全部在这里切换。',
      tips: ['批量识别会统一走云端识别并扣除积分', '删除歌曲后重新识别需要重新付费']
    },
    {
      selector: '#panel-library',
      kicker: '歌曲管理',
      title: '扫描、搜索与筛选曲库',
      desc: '点击「扫描目录」导入本地音乐，支持搜索、风格/语言筛选和分页显示；从读盘软件同步过来的歌曲也会出现在曲库中。',
      tips: ['支持从全部曲库中勾选歌曲组成「我的曲库」', '歌曲列表支持批量操作与删除确认']
    },
    {
      selector: '.railBottom',
      kicker: '更多帮助',
      title: '引导教程与日志',
      desc: '左侧底部可随时重放引导教程、一键导出日志或充值；再次点击「引导教程」即可重新查看现场工作台引导。'
    }
  ];

  let active = false;
  let steps = [];
  let stepIndex = 0;
  let root = null;
  let lockEl = null;
  let spotEl = null;
  let popEl = null;
  let targetEl = null;
  let prevFocus = null;
  let repositionTimer = 0;
  let currentMid = 0;

  function isLivePage() {
    return !!document.querySelector('.homeMain .topBand') || !!document.getElementById('trackSyncSlotBody');
  }
  function isLibraryPage() {
    return !!document.querySelector('.libraryMain') || /\/library\.html/i.test(location.pathname);
  }
  function isRecognizePage() {
    return !!document.getElementById('scanRoot') || /\/recognize\.html/i.test(location.pathname);
  }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function rawSteps() {
    if (isRecognizePage()) return RECOGNIZE_STEPS;
    if (isLivePage()) return LIVE_STEPS;
    if (isLibraryPage()) return LIBRARY_STEPS;
    return [];
  }
  function resolveSteps() {
    const raw = rawSteps();
    return raw.filter(s => !s.selector || !!document.querySelector(s.selector));
  }

  function markOnboardingPending(mid) {
    try {
      localStorage.setItem(PENDING_KEY, JSON.stringify({ mid: Number(mid) || 0, at: Date.now() }));
    } catch (e) {}
  }
  function readPending() {
    try {
      const raw = localStorage.getItem(PENDING_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (!obj || !obj.at) { localStorage.removeItem(PENDING_KEY); return null; }
      if (Date.now() - Number(obj.at) > PENDING_MAX_AGE) { localStorage.removeItem(PENDING_KEY); return null; }
      return obj;
    } catch (e) { return null; }
  }
  function clearPending() {
    try { localStorage.removeItem(PENDING_KEY); } catch (e) {}
  }
  function markSeen(mid) {
    try { localStorage.setItem(SEEN_PREFIX + String(mid || '0'), '1'); } catch (e) {}
  }

  function injectRailButton() {
    const bottom = document.querySelector('.homeRail .railBottom');
    if (!bottom || bottom.querySelector('[data-guide-tour]')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'railBtn guide';
    btn.setAttribute('data-guide-tour', '');
    btn.textContent = '引导教程';
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      replay();
    });
    const acc = bottom.querySelector('.railAccount');
    bottom.insertBefore(btn, acc || null);
  }

  function replay() {
    if (isRecognizePage() || isLivePage() || isLibraryPage()) {
      start({ replay: true });
    } else {
      location.href = '/live.html?guide=1';
    }
  }

  function ensureDom() {
    if (root) return;
    root = document.createElement('div');
    root.className = 'gtRoot';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', '引导教程');
    root.innerHTML = '<div class="gtLock" data-gt="lock"></div>' +
      '<div class="gtSpot" data-gt="spot" style="display:none"></div>' +
      '<div class="gtPop" data-gt="pop">' +
        '<div class="gtHead"><span class="gtBadge" data-gt="badge"></span><button type="button" class="gtSkip" data-gt="skip">跳过引导</button></div>' +
        '<h3 class="gtTitle" data-gt="title"></h3>' +
        '<p class="gtDesc" data-gt="desc"></p>' +
        '<ul class="gtList" data-gt="tips" style="display:none"></ul>' +
        '<div class="gtCtaRow" data-gt="ctaRow" style="display:none"><button type="button" class="gtBtn primary" data-gt="cta" style="display:none"></button></div>' +
        '<div class="gtFoot">' +
          '<span class="gtProgress" data-gt="progress"></span>' +
          '<div class="gtDots" data-gt="dots"></div>' +
          '<div class="gtActions">' +
            '<button type="button" class="gtBtn" data-gt="prev">上一步</button>' +
            '<button type="button" class="gtBtn primary" data-gt="next">下一步</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(root);
    lockEl = root.querySelector('[data-gt="lock"]');
    spotEl = root.querySelector('[data-gt="spot"]');
    popEl = root.querySelector('[data-gt="pop"]');
    popEl.addEventListener('click', function (e) {
      const b = e.target.closest('button[data-gt]');
      if (!b) return;
      const act = b.getAttribute('data-gt');
      if (act === 'skip') finish(true);
      else if (act === 'prev') go(stepIndex - 1);
      else if (act === 'cta') {
        const step = steps[stepIndex];
        const href = step && step.cta && step.cta.href;
        if (href) {
          finish(true);
          location.href = href;
        }
      }
      else if (act === 'next') {
        if (stepIndex >= steps.length - 1) finish(true);
        else go(stepIndex + 1);
      }
    });
  }

  function onResize() {
    if (!active) return;
    clearTimeout(repositionTimer);
    repositionTimer = setTimeout(function () { if (active) positionCurrent(); }, 80);
  }
  function onKeydown(e) {
    if (!active) return;
    if (e.key === 'Escape') { e.preventDefault(); finish(true); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); if (stepIndex < steps.length - 1) go(stepIndex + 1); else finish(true); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); if (stepIndex > 0) go(stepIndex - 1); }
  }

  function start(opts) {
    if (active) finish(false);
    steps = resolveSteps();
    if (!steps.length) {
      if (!isLivePage()) { location.href = '/live.html?guide=1'; }
      return;
    }
    active = true;
    stepIndex = 0;
    prevFocus = document.activeElement;
    // 引导期间收起启动时的「应用演出方案」弹窗，避免两层弹窗叠加遮挡高亮区域
    try { const sp = document.getElementById('schemePromptModal'); if (sp && !sp.hidden) sp.hidden = true; } catch (e) {}
    ensureDom();
    root.style.display = '';
    document.addEventListener('keydown', onKeydown, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onResize, true);
    renderStep();
    try { const nb = popEl.querySelector('[data-gt="next"]'); if (nb) nb.focus({ preventScroll: true }); } catch (e) {}
    if (opts && opts.mid) currentMid = Number(opts.mid) || 0;
    if (opts && opts.auto && currentMid) markSeen(currentMid);
  }

  function finish(mark) {
    if (!active) return;
    active = false;
    targetEl = null;
    document.removeEventListener('keydown', onKeydown, true);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('scroll', onResize, true);
    clearTimeout(repositionTimer);
    if (root) root.style.display = 'none';
    if (mark) markSeen(currentMid || 'current');
    try { if (prevFocus && prevFocus.focus) prevFocus.focus({ preventScroll: true }); } catch (e) {}
  }

  function go(next) {
    if (next < 0 || next >= steps.length) return;
    stepIndex = next;
    renderStep();
  }

  function positionCurrent() {
    if (!active || !popEl) return;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    if (!targetEl || !targetEl.isConnected) {
      if (spotEl) spotEl.style.display = 'none';
      const pw = popEl.offsetWidth || 380;
      const ph = popEl.offsetHeight || 220;
      popEl.style.left = Math.max(12, Math.round((vw - pw) / 2)) + 'px';
      popEl.style.top = Math.max(12, Math.round((vh - ph) / 2)) + 'px';
      return;
    }
    const rect = targetEl.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) {
      if (spotEl) spotEl.style.display = 'none';
      const pw = popEl.offsetWidth || 380;
      const ph = popEl.offsetHeight || 220;
      popEl.style.left = Math.max(12, Math.round((vw - pw) / 2)) + 'px';
      popEl.style.top = Math.max(12, Math.round((vh - ph) / 2)) + 'px';
      return;
    }
    const pad = 8;
    const sLeft = Math.max(6, rect.left - pad);
    const sTop = Math.max(6, rect.top - pad);
    const sWidth = Math.min(vw - 12, rect.width + pad * 2);
    const sHeight = Math.min(vh - 12, rect.height + pad * 2);
    if (spotEl) {
      spotEl.style.display = 'block';
      spotEl.style.left = Math.round(sLeft) + 'px';
      spotEl.style.top = Math.round(sTop) + 'px';
      spotEl.style.width = Math.round(sWidth) + 'px';
      spotEl.style.height = Math.round(sHeight) + 'px';
    }
    const popW = popEl.offsetWidth || 380;
    const popH = popEl.offsetHeight || 220;
    const gap = 14;
    const margin = 12;
    let left, top;
    const spaceRight = vw - rect.right - gap - margin;
    const spaceLeft = rect.left - gap - margin;
    const spaceBelow = vh - rect.bottom - gap - margin;
    const spaceAbove = rect.top - gap - margin;
    const narrow = rect.width < vw * 0.58;
    if (narrow) {
      if (spaceRight >= popW) {
        left = rect.right + gap;
        top = rect.top + rect.height / 2 - popH / 2;
      } else if (spaceLeft >= popW) {
        left = rect.left - gap - popW;
        top = rect.top + rect.height / 2 - popH / 2;
      } else if (spaceBelow >= popH) {
        left = rect.left + rect.width / 2 - popW / 2;
        top = rect.bottom + gap;
      } else {
        left = rect.left + rect.width / 2 - popW / 2;
        top = rect.top - gap - popH;
      }
    } else {
      if (spaceBelow >= popH) {
        left = rect.left + rect.width / 2 - popW / 2;
        top = rect.bottom + gap;
      } else if (spaceAbove >= popH) {
        left = rect.left + rect.width / 2 - popW / 2;
        top = rect.top - gap - popH;
      } else if (spaceRight >= popW) {
        left = rect.right + gap;
        top = rect.top + rect.height / 2 - popH / 2;
      } else if (spaceLeft >= popW) {
        left = rect.left - gap - popW;
        top = rect.top + rect.height / 2 - popH / 2;
      } else {
        left = rect.left + rect.width / 2 - popW / 2;
        top = vh - popH - margin;
      }
    }
    left = Math.max(margin, Math.min(vw - popW - margin, left));
    top = Math.max(margin, Math.min(vh - popH - margin, top));
    popEl.style.left = Math.round(left) + 'px';
    popEl.style.top = Math.round(top) + 'px';
  }

  function renderStep() {
    if (!active || !popEl) return;
    const step = steps[stepIndex];
    popEl.querySelector('[data-gt="badge"]').textContent = step.kicker || '新手引导';
    popEl.querySelector('[data-gt="title"]').textContent = step.title || '';
    popEl.querySelector('[data-gt="desc"]').textContent = step.desc || '';
    const tipsEl = popEl.querySelector('[data-gt="tips"]');
    if (step.tips && step.tips.length) {
      tipsEl.style.display = '';
      tipsEl.innerHTML = step.tips.map(t => '<li>' + esc(t) + '</li>').join('');
    } else {
      tipsEl.style.display = 'none';
      tipsEl.innerHTML = '';
    }
    popEl.querySelector('[data-gt="progress"]').textContent = (stepIndex + 1) + ' / ' + steps.length;
    const dots = popEl.querySelector('[data-gt="dots"]');
    dots.innerHTML = steps.map((_, i) => '<span class="gtDot' + (i === stepIndex ? ' on' : '') + '"></span>').join('');
    const prevBtn = popEl.querySelector('[data-gt="prev"]');
    prevBtn.disabled = stepIndex === 0;
    popEl.querySelector('[data-gt="next"]').textContent = stepIndex === steps.length - 1 ? '完成' : '下一步';
    const ctaRow = popEl.querySelector('[data-gt="ctaRow"]');
    const ctaBtn = popEl.querySelector('[data-gt="cta"]');
    if (ctaBtn) {
      if (step.cta && step.cta.label) {
        if (ctaRow) ctaRow.style.display = '';
        ctaBtn.style.display = '';
        ctaBtn.textContent = step.cta.label;
      } else {
        if (ctaRow) ctaRow.style.display = 'none';
        ctaBtn.style.display = 'none';
        ctaBtn.textContent = '';
      }
    }

    targetEl = step.selector ? document.querySelector(step.selector) : null;
    if (targetEl && targetEl.scrollIntoView) {
      try { targetEl.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' }); } catch (e) {}
    }
    // 内容变化后等一帧再量尺寸，避免定位用到旧高度
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        if (active) positionCurrent();
      });
    });
  }

  function maybeStartOnOnboarding() {
    if (active) return false;
    let forced = false;
    try {
      const u = new URL(location.href);
      forced = u.searchParams.get('guide') === '1';
      if (forced) {
        u.searchParams.delete('guide');
        history.replaceState(null, '', u.pathname + (u.search || '') + (u.hash || ''));
      }
    } catch (e) {}
    const pending = readPending();
    if (!forced && !pending) return false;
    if (pending) {
      currentMid = Number(pending.mid) || 0;
      clearPending();
      markSeen(pending.mid);
    }
    const raw = rawSteps();
    if (!raw.length) {
      // 子页面没有引导目标：跳回现场首页重放
      if (isRecognizePage() || isLivePage() || isLibraryPage()) { setTimeout(function () { start({ auto: true, mid: currentMid }); }, 500); return true; }
      location.replace('/live.html?guide=1');
      return true;
    }
    setTimeout(function () {
      if (!active) start({ auto: true, mid: currentMid });
    }, forced ? 350 : 650);
    return true;
  }

  document.addEventListener('click', function (e) {
    const btn = e.target && e.target.closest ? e.target.closest('[data-guide-tour]') : null;
    if (!btn) return;
    e.preventDefault();
    replay();
  });

  function init() {
    injectRailButton();
    maybeStartOnOnboarding();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
  window.addEventListener('load', function () {
    injectRailButton();
    // login 重定向/注册后延迟进入时再兜底检测一次
    if (!active) setTimeout(function () { maybeStartOnOnboarding(); }, 200);
  }, { once: true });

  window.YinshuGuide = {
    start: start,
    replay: replay,
    finish: finish,
    maybeStartOnOnboarding: maybeStartOnOnboarding,
    markOnboardingPending: markOnboardingPending,
    clearPending: clearPending,
    isActive: function () { return active; }
  };
})();