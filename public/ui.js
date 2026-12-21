/* 音术 Super DJ Mix · 源软件对齐导航 + 主体壳层内嵌切换 */
(function () {
  'use strict';

  // 全局加载系统文件/文件夹选择器桥接（Electron 走原生对话框，浏览器走本地服务原生对话框）
  try {
    if (!document.getElementById('ysFilePickerScript')) {
      var pickerScript = document.createElement('script');
      pickerScript.id = 'ysFilePickerScript';
      pickerScript.src = '/file-picker.js?v=20261224token1';
      pickerScript.async = false;
      document.head.appendChild(pickerScript);
    }
  } catch (e) {}

  var THEME_KEY = 'yinshu.theme.v2';
  var LIVE_HOME = '/live.html';
  function isLivePath(path) { return path === LIVE_HOME || path === '/live'; }
  var root = document.documentElement;
  var isTop = window.self === window.top;
  var embedFrame = document.getElementById('embedFrame');
  var isShell = isTop && !!embedFrame;
  var isEmbedded = !isTop && new URLSearchParams(location.search).get('embed') === '1';
  var shell = document.querySelector('.homeShell');

  function parseRoute(href) {
    var u = new URL(href, location.origin);
    return {
      path: u.pathname.replace(/\/+$/, '') || '/',
      tab: u.searchParams.get('tab') || '',
      nav: u.searchParams.get('nav') || '',
      panel: u.searchParams.get('panel') || '',
      hash: u.hash || ''
    };
  }

  var route = parseRoute(location.href);

  /* 统一线性图标（内联 SVG，跟随 currentColor） */
  var NAV_ICONS = {
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.5V21h13V9.5"/><path d="M9.5 21v-6h5v6"/></svg>',
    recognize: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4"/></svg>',
    tools: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h9M19 7h1M4 17h2M12 17h8"/><circle cx="16" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/></svg>',
    account: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.4"/><path d="M4.6 20c.8-3.2 3.8-5 7.4-5s6.6 1.8 7.4 5"/></svg>'
  };

  var groups = [
    {
      id: 'home', label: '', icon: 'home',
      items: [
        { label: '首页', href: '/live.html', fullPage: true, match: function () { return route.path === '/live.html' || route.path === '/live'; } }
      ]
    },
    {
      id: 'recognize', label: '', icon: 'recognize',
      items: [
        { label: '歌曲识别', href: '/recognize.html', match: function () { return route.path === '/recognize.html'; } }
      ]
    },
    {
      id: 'tools', label: '工具', icon: 'tools',
      items: [
        { label: '格式转换', href: '/library.html?tab=convert', match: function () { return route.path === '/library.html' && route.tab === 'convert'; } },
        { label: '人声分离', href: '/library.html?tab=separate', match: function () { return route.path === '/library.html' && route.tab === 'separate'; } },
        { label: '串烧编排', href: '/library.html?tab=medley', match: function () { return route.path === '/library.html' && route.tab === 'medley'; } },
        { label: 'DJ形象', href: '/dj-image.html', match: function () { return route.path === '/dj-image.html'; } }
      ]
    },
    {
      id: 'account', label: '账号', icon: 'account',
      items: [
        { label: '购买投屏设备', href: '/cast-shop.html', match: function () { return route.path === '/cast-shop.html'; } },
        { label: '订单管理', href: '/orders.html', match: function () { return route.path === '/orders.html'; } },
        { label: '邀请奖励', href: '/invite.html', match: function () { return route.path === '/invite.html'; } },
        { label: '导出日志', href: '/logs.html', match: function () { return route.path === '/logs.html'; } },
        { label: '充值', href: '/recharge.html', match: function () { return route.path === '/recharge.html'; } },
        { label: '在线客服', href: '/support.html', match: function () { return route.path === '/support.html'; } },
        { label: '系统信息', href: '/system.html', match: function () { return route.path === '/system.html'; } },
        { label: '意见建议', href: '/feedback.html', match: function () { return route.path === '/feedback.html'; } }
      ]
    }
  ];

  function currentTheme() {
    return root.dataset.theme === 'light' ? 'light' : 'dark';
  }

  function applyTheme(theme, persist) {
    var next = theme === 'light' ? 'light' : 'dark';
    root.dataset.theme = next;
    if (persist) {
      try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
    }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.name = 'theme-color';
      document.head.appendChild(meta);
    }
    meta.content = next === 'light' ? '#eef1f6' : '#0c1525';
    var labels = document.querySelectorAll('[data-theme-label]');
    Array.prototype.forEach.call(labels, function (label) {
      label.textContent = next === 'light' ? '☀ 浅色 · 日场' : '☾ 深色 · 夜场';
    });
    var switches = document.querySelectorAll('.themeSwitch');
    Array.prototype.forEach.call(switches, function (sw) {
      sw.setAttribute('aria-pressed', next === 'light' ? 'true' : 'false');
    });
    if (isShell && embedFrame && embedFrame.contentWindow) {
      try { embedFrame.contentWindow.postMessage({ type: 'yinshu:theme', theme: next }, location.origin); } catch (e) {}
    }
    document.dispatchEvent(new CustomEvent('yinshu:theme', { detail: { theme: next } }));
  }

  function findActiveIndex(group) {
    for (var i = 0; i < group.items.length; i++) {
      if (typeof group.items[i].match === 'function' && group.items[i].match()) return i;
    }
    return -1;
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function updateActive() {
    groups.forEach(function (group) {
      var activeIndex = findActiveIndex(group);
      var parent = document.querySelector('.navLink[data-nav-parent="' + group.id + '"]');
      if (parent) parent.classList.toggle('has-active', activeIndex >= 0);
      group.items.forEach(function (item, index) {
        var link = document.querySelector('.navLink[data-group="' + group.id + '"][data-index="' + index + '"]');
        if (!link) return;
        var on = index === activeIndex;
        link.classList.toggle('active', on);
        if (on) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
        var dot = link.querySelector('.navDot');
        if (on && !dot) link.appendChild(el('span', 'navDot'));
        if (!on && dot) dot.remove();
      });
    });
  }

  var NAV_COLLAPSE_KEY = 'yinshu.nav.collapsed.v1';
  function loadCollapsedGroups() {
    try {
      var v = JSON.parse(localStorage.getItem(NAV_COLLAPSE_KEY) || '[]');
      return Array.isArray(v) ? v : [];
    } catch (e) { return []; }
  }
  function saveCollapsedGroups(list) {
    try { localStorage.setItem(NAV_COLLAPSE_KEY, JSON.stringify(list)); } catch (e) {}
  }

  var RAIL_COLLAPSE_KEY = 'yinshu.nav.railCollapsed.v1';
  function isRailCollapsed() {
    return root.classList.contains('rail-collapsed');
  }
  function setRailCollapsed(collapsed, persist) {
    collapsed = !!collapsed;
    root.classList.toggle('rail-collapsed', collapsed);
    var btn = document.querySelector('.railCollapseBtn');
    if (btn) {
      var label = collapsed ? '展开菜单' : '收起菜单';
      btn.setAttribute('aria-expanded', String(!collapsed));
      btn.setAttribute('aria-label', label);
      btn.title = label;
    }
    if (persist) {
      try { localStorage.setItem(RAIL_COLLAPSE_KEY, collapsed ? '1' : '0'); } catch (e) {}
    }
  }
  function setupRailCollapse() {
    var rail = document.querySelector('.homeRail');
    if (!rail) return;
    var brand = rail.querySelector('.brand');
    var btn = rail.querySelector('.railCollapseBtn');
    if (!btn) {
      btn = el('button', 'railCollapseBtn');
      btn.type = 'button';
      btn.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 6 8.5 12l6 6"/></svg>';
      if (brand) brand.appendChild(btn);
      else rail.insertBefore(btn, rail.firstChild);
      btn.addEventListener('click', function () { setRailCollapsed(!isRailCollapsed(), true); });
    }
    Array.prototype.forEach.call(rail.querySelectorAll('.railBtn'), function (b) {
      var text = String(b.textContent || '').replace(/\s+/g, ' ').trim();
      if (text && !b.title) b.title = text;
    });
    var saved = false;
    try { saved = localStorage.getItem(RAIL_COLLAPSE_KEY) === '1'; } catch (e) {}
    setRailCollapsed(saved, false);
  }

  function buildNav() {
    var oldNav = document.querySelector('.nav, .railNav');
    if (!oldNav || oldNav.dataset.flatSource === '1') return;
    /* 制作台自己的左侧工作区按钮（现场 / 制作台 / 导出任务 / 素材库）保留原逻辑 */
    if (oldNav.closest('.fsRail') && oldNav.querySelector('button:not(.navLink)')) return;
    oldNav.dataset.flatSource = '1';
    oldNav.classList.add('navTree');
    oldNav.innerHTML = '';

    var collapsed = loadCollapsedGroups();
    groups.forEach(function (group) {
      var parentBtn = null;
      var container = oldNav;
      if (group.label) {
        var activeIndex = findActiveIndex(group);
        var isCollapsed = activeIndex < 0 && collapsed.indexOf(group.id) >= 0;
        parentBtn = el('button', 'navLink navTopLink navParentLink');
        parentBtn.type = 'button';
        parentBtn.dataset.navParent = group.id;
        parentBtn.title = group.label;
        parentBtn.setAttribute('aria-expanded', String(!isCollapsed));
        if (group.icon && NAV_ICONS[group.icon]) {
          var pIcon = el('span', 'navIcon');
          pIcon.setAttribute('aria-hidden', 'true');
          pIcon.innerHTML = NAV_ICONS[group.icon];
          parentBtn.appendChild(pIcon);
        }
        parentBtn.appendChild(el('span', 'navParentText', group.label));
        parentBtn.appendChild(el('span', 'navChevron', '▾'));
        var subGroup = el('div', 'navSubGroup');
        subGroup.dataset.navGroup = group.id;
        subGroup.hidden = isCollapsed;
        container = subGroup;
        parentBtn.addEventListener('click', function () {
          if (isRailCollapsed()) {
            var list = loadCollapsedGroups().filter(function (id) { return id !== group.id; });
            saveCollapsedGroups(list);
            subGroup.hidden = false;
            parentBtn.setAttribute('aria-expanded', 'true');
            setRailCollapsed(false, true);
            return;
          }
          var nextCollapsed = !subGroup.hidden;
          subGroup.hidden = nextCollapsed;
          parentBtn.setAttribute('aria-expanded', String(!nextCollapsed));
          var list = loadCollapsedGroups().filter(function (id) { return id !== group.id; });
          if (nextCollapsed) list.push(group.id);
          saveCollapsedGroups(list);
        });
        oldNav.appendChild(parentBtn);
      }

      group.items.forEach(function (item, index) {
        var link = el('a', 'navLink' + (group.label ? ' navSubLink' : ' navTopLink'));
        link.href = item.href;
        link.dataset.group = group.id;
        link.dataset.index = String(index);
        if (group.label) link.dataset.navChild = group.id;
        if (item.target) {
          link.target = item.target;
          link.rel = 'noopener';
        }
        if (!group.label && NAV_ICONS[group.icon]) {
          var itemIcon = el('span', 'navIcon');
          itemIcon.setAttribute('aria-hidden', 'true');
          itemIcon.innerHTML = NAV_ICONS[group.icon];
          link.appendChild(itemIcon);
        }
        var text = el('span', '', item.label);
        link.title = item.label;
        link.appendChild(text);
        if (item.note) link.appendChild(el('em', '', item.note));

        link.addEventListener('click', function (ev) {
          if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
          if (item.target === '_blank' || item.fullPage || !isShell) return;
          ev.preventDefault();
          if (item.action) {
            showHome(true, item.action);
            return;
          }
          openView(item.href, { push: true });
        });
        container.appendChild(link);
      });
      if (group.label) oldNav.appendChild(container);
    });

    updateActive();
  }

  /* ---------- 主体壳层：内嵌 iframe 视图切换 ---------- */
  function embedUrl(href) {
    var u = new URL(href, location.origin);
    u.searchParams.set('embed', '1');
    return u.pathname + u.search + u.hash;
  }

  function showHome(push, action) {
    if (!isShell) return;
    route = parseRoute(action ? LIVE_HOME + '?nav=' + encodeURIComponent(action) : LIVE_HOME);
    if (shell) shell.classList.remove('embed-active');
    if (embedFrame) {
      embedFrame.src = 'about:blank';
      embedFrame.hidden = true;
    }
    updateActive();
    if (push) history.pushState({ view: 'home' }, '', action ? LIVE_HOME + '?nav=' + encodeURIComponent(action) : LIVE_HOME);
    var main = document.querySelector('.homeMain');
    if (main) main.scrollTop = 0;
    if (action) setTimeout(function () { runAction(action); }, 30);
    else if (typeof window.yinshuHomeAction === 'function') window.yinshuHomeAction('home');
  }

  function isNewWindowPath(p) {
    return p === '/stage' || p === '/stage.html' || p === '/stage' || p === '/bless' || p === '/bless.html' || p === '/fonts-preview';
  }

  function openView(href, opts) {
    opts = opts || {};
    var u = new URL(href, location.origin);
    if (u.origin !== location.origin) {
      location.href = href;
      return;
    }
    var p = u.pathname.replace(/\/+$/, '') || '/';
    if (p === '/' || p === '/index.html' || p === '/studio.html' || p === '/studio' || p === '/studio/') {
      // 制作台是源软件默认入口（index.html），从嵌页/现场点击时整页进入制作台
      location.href = '/' + u.search + u.hash;
      return;
    }
    if (isLivePath(p)) {
      var action = u.searchParams.get('nav') || '';
      showHome(opts.push !== false, action);
      return;
    }
    if (isNewWindowPath(p)) {
      window.open(u.pathname + u.search + u.hash, '_blank', 'noopener');
      return;
    }
    if (!isShell) {
      location.href = href;
      return;
    }
    route = parseRoute(href);
    if (embedFrame) {
      embedFrame.hidden = false;
      embedFrame.src = embedUrl(href);
    }
    if (shell) shell.classList.add('embed-active');
    updateActive();
    if (opts.push !== false) {
      /* 地址留在主壳层（/?view=…），刷新后仍恢复主壳层与当前嵌入页 */
      history.pushState({ view: href }, '', LIVE_HOME + '?view=' + encodeURIComponent(p + u.search + u.hash));
    }
  }

  function syncFromLocation() {
    if (!isShell) return;
    var params = new URLSearchParams(location.search);
    var p = location.pathname.replace(/\/+$/, '') || '/';
    if (isLivePath(p)) {
      var view = params.get('view') || '';
      var nav = params.get('nav') || '';
      if (view) {
        var vp = parseRoute(view).path;
        if (isNewWindowPath(vp)) { showHome(false); return; }
        openView(view, { push: false });
        return;
      }
      showHome(false, nav || undefined);
      return;
    }
    openView(location.pathname + location.search + location.hash, { push: false });
  }

  function bindShell() {
    window.yinshuOpenView = function (href) { openView(href, { push: true }); };
    window.addEventListener('popstate', syncFromLocation);
    window.addEventListener('message', function (ev) {
      if (ev.origin !== location.origin) return;
      var data = ev.data || {};
      if (data.type === 'yinshu:navigate' && data.href) {
        openView(data.href, { push: true });
      }
    });
    if (embedFrame) {
      embedFrame.addEventListener('load', function () {
        try {
          embedFrame.contentWindow.postMessage({ type: 'yinshu:theme', theme: currentTheme() }, location.origin);
        } catch (e) {}
      });
    }
  }

  /* ---------- 被嵌入页面：隐藏自身侧栏，转发内部链接给主体壳层 ---------- */
  function bindEmbedded() {
    root.classList.add('embed-mode');
    if (document.body) document.body.classList.add('embed-mode');
    window.addEventListener('message', function (ev) {
      if (ev.origin !== location.origin) return;
      var data = ev.data || {};
      if (data.type === 'yinshu:theme') applyTheme(data.theme, false);
    });
    document.addEventListener('click', function (ev) {
      var a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
      if (!a) return;
      var href = a.getAttribute('href');
      if (!href || href.charAt(0) === '#' || href.indexOf('javascript:') === 0) return;
      if (a.target === '_blank' || a.hasAttribute('download') || a.dataset.noEmbedNav === '1') return;
      var u;
      try { u = new URL(href, location.origin); } catch (e) { return; }
      if (u.origin !== location.origin) return;
      var p = u.pathname.replace(/\/+$/, '') || '/';
      // 接口下载/音频文件链接交给浏览器原生下载，不能被嵌入壳当成页面导航
      if (p.indexOf('/api/') === 0) return;
      if (isNewWindowPath(p)) return;
      ev.preventDefault();
      ev.stopPropagation();
      try {
        window.parent.postMessage({ type: 'yinshu:navigate', href: p + u.search + u.hash }, location.origin);
      } catch (e) {}
    }, true);
  }

  /* ---------- 制作台独立工作区（源软件 4 入口壳层） ---------- */
  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function bindStudioNav() {
    var rail = document.querySelector('.fsRail');
    var fsMain = document.querySelector('.fsMain');
    var ws = document.getElementById('studioWorkspace');
    var wsTitle = document.getElementById('wsTitle');
    var wsBody = document.getElementById('wsBody');
    var panel = new URLSearchParams(location.search).get('panel') || '';

    function setActive(name) {
      if (!rail || rail.querySelector('.railNav .navLink')) return;
      var btns = rail.querySelectorAll('.railNav button');
      Array.prototype.forEach.call(btns, function (btn, i) {
        btn.classList.toggle('active', i === (name === 'export' ? 2 : name === 'materials' ? 3 : 1));
      });
    }

    function closeWorkspace() {
      if (fsMain) fsMain.classList.remove('workspace-open');
      if (ws) ws.hidden = true;
    }
    window.yinshuOpenStudioPanel = function (kind) { openWorkspace(kind === 'materials' ? 'materials' : 'export', true); };

    function loadWs(kind) {
      if (!wsBody) return;
      if (kind === 'export') {
        wsBody.innerHTML = '<div class="wsEmpty">正在读取导出任务…</div>';
        fetch('/api/exports').then(function (r) { return r.json(); }).then(function (d) {
          var jobs = (d.jobs || []).slice(0, 20);
          var railBtn = document.querySelectorAll('.fsRail .railNav button')[2];
          if (railBtn) railBtn.textContent = '导出任务 · ' + jobs.length;
          var topJob = document.getElementById('btnExportTasks');
          if (topJob) topJob.textContent = '导出任务 · ' + jobs.length;
          if (!jobs.length) { wsBody.innerHTML = '<div class="wsEmpty">还没有导出任务。先在制作台导出 MP4。</div>'; return; }
          var map = { running: '渲染中', done: '完成', failed: '失败', cancelled: '已取消', interrupted: '已中断' };
          wsBody.innerHTML = jobs.map(function (j) {
            var rawTitle = j.projectTitle || j.name || j.title || '';
            if (/^[0-9a-f-]{32,36}$/i.test(rawTitle)) rawTitle = '';
            var label = rawTitle || j.filename || ('导出任务 · ' + (j.createdAt ? new Date(j.createdAt).toLocaleString('zh-CN') : j.id.slice(0, 8)));
            var dl = j.status === 'done' ? '<a class="wsLink" href="/api/export/' + j.id + '/file">下载</a>' : '';
            return '<div class="wsRow"><b>' + escHtml(label) + '</b><span>' +
              escHtml(map[j.status] || j.status || '') + '</span>' + dl + '</div>';
          }).join('');
        }).catch(function () { wsBody.innerHTML = '<div class="wsEmpty">读取失败，请稍后重试。</div>'; });
      } else {
        wsBody.innerHTML = '<div class="wsEmpty">正在读取素材库…</div>';
        fetch('/api/materials?owned=1').then(function (r) { return r.json(); }).then(function (d) {
          var list = d.materials || [];
          if (!list.length) { wsBody.innerHTML = '<div class="wsEmpty">还没有已购素材。去素材商城免费领取或购买后可在这里管理。</div>'; return; }
          wsBody.innerHTML = list.map(function (m) {
            return '<div class="wsRow"><b>' + escHtml(m.title || m.id) + '</b><span>' +
              escHtml(m.seconds || 0) + ' 秒</span><span>已拥有</span></div>';
          }).join('');
        }).catch(function () { wsBody.innerHTML = '<div class="wsEmpty">读取失败，请稍后重试。</div>'; });
      }
    }

    function openWorkspace(kind, push) {
      if (!fsMain || !ws) return;
      fsMain.classList.add('workspace-open');
      ws.hidden = false;
      if (wsTitle) wsTitle.textContent = kind === 'materials' ? '素材库' : '导出任务';
      setActive(kind);
      loadWs(kind);
      if (push) {
        var url = kind === 'materials' ? '/?panel=materials' : '/?panel=export';
        history.pushState({ view: kind }, '', url);
      }
    }

    if (rail && !rail.querySelector('.railNav .navLink')) {
      var btns = rail.querySelectorAll('.railNav button');
      Array.prototype.forEach.call(btns, function (btn, i) {
        btn.addEventListener('click', function () {
          if (i === 0) { location.href = LIVE_HOME; return; }
          if (i === 1) { closeWorkspace(); setActive('studio'); history.pushState({ view: 'studio' }, '', '/'); return; }
          if (i === 2) { openWorkspace('export', true); return; }
          if (i === 3) { openWorkspace('materials', true); return; }
        });
      });
    }
    var back = document.getElementById('wsBackStudio');
    if (back) back.addEventListener('click', function () { closeWorkspace(); setActive('studio'); history.pushState({ view: 'studio' }, '', '/'); });
    window.addEventListener('popstate', function () {
      var p = new URLSearchParams(location.search).get('panel') || '';
      if (p === 'export' || p === 'materials') openWorkspace(p, false);
      else { closeWorkspace(); setActive('studio'); }
    });

    var toggle = document.getElementById('btnPropsToggle');
    var shell = document.querySelector('.fsShell');
    if (toggle && shell) {
      toggle.addEventListener('click', function () {
        shell.classList.toggle('inspector-open');
        toggle.setAttribute('aria-pressed', shell.classList.contains('inspector-open') ? 'true' : 'false');
      });
    }
    if (panel === 'export' || panel === 'materials') openWorkspace(panel, false);
  }

  function bindHomeBlinds() {
    var wrap = document.querySelector('.homeBlinds');
    if (!wrap || wrap.dataset.blindBound) return;
    wrap.dataset.blindBound = '1';
    var blinds = Array.prototype.slice.call(wrap.children).filter(function (el) {
      return el.classList && el.classList.contains('blind');
    });
    function setOpen(panel, open) {
      panel.classList.toggle('is-open', !!open);
      var btn = panel.querySelector('.blindToggle');
      if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      var body = panel.querySelector('.blindBody');
      if (body) {
        if (open) body.removeAttribute('aria-hidden');
        else body.setAttribute('aria-hidden', 'true');
      }
    }
    function openBlind(name) {
      blinds.forEach(function (p) { setOpen(p, p.dataset.blind === name); });
    }
    window.__openHomeBlind = openBlind;
    blinds.forEach(function (panel) {
      var btn = panel.querySelector('.blindToggle');
      if (!btn) return;
      btn.addEventListener('click', function () {
        if (panel.classList.contains('is-open')) setOpen(panel, false);
        else openBlind(panel.dataset.blind);
      });
    });
  }

  function bindStylePanel() {
    var panel = document.querySelector('.stylePanel');
    if (!panel) return;
    var tabs = panel.querySelectorAll('.styleTabs button');
    var panes = panel.querySelectorAll('.stylePane');
    // tab 文案 → pane 名，避免用下标对齐（增删 tab 时下标会错位）
    var TAB_PANE = {
      '字体': 'font', '配色': 'color', '位置': 'pos', '模板特效': 'motion',
      'logo': 'logo', '直播模式': 'stream',
      '顶部滚条': 'ticker3', '加好友码': 'friendqr'
    };
    function paneNameOf(tab) {
      var txt = String(tab.textContent || '').replace(/\s+/g, '').replace(/新$/, '');
      var lower = txt.toLowerCase();
      if (TAB_PANE[lower]) return TAB_PANE[lower];
      for (var k in TAB_PANE) { if (txt.indexOf(k) === 0) return TAB_PANE[k]; }
      return '';
    }
    Array.prototype.forEach.call(tabs, function (tab) {
      tab.addEventListener('click', function () {
        Array.prototype.forEach.call(tabs, function (t) { t.classList.remove('active'); t.setAttribute('aria-pressed', 'false'); });
        var name = paneNameOf(tab);
        var matched = false;
        Array.prototype.forEach.call(panes, function (p) {
          var on = name && p.dataset.pane === name;
          p.hidden = !on;
          if (on) matched = true;
        });
        // 找不到对应 pane 时（如未映射的新 tab），退回按顺序兜底
        if (!matched) {
          var idx = Array.prototype.indexOf.call(tabs, tab);
          Array.prototype.forEach.call(panes, function (p, j) { p.hidden = j !== idx; });
        }
        tab.classList.add('active');
        tab.setAttribute('aria-pressed', 'true');
      });
    });
    var range = panel.querySelector('#styleFontSize');
    var out = panel.querySelector('#styleFontSizeOut');
    if (range && out) {
      range.addEventListener('input', function () { out.textContent = range.value; });
    }
  }

  function createThemeSwitch() {
    var sw = el('button', 'themeSwitch');
    sw.type = 'button';
    sw.setAttribute('aria-pressed', currentTheme() === 'light' ? 'true' : 'false');
    sw.setAttribute('title', '切换深色夜场 / 浅色日场');
    sw.innerHTML = '<span class="tsTrack" aria-hidden="true"><span class="tsThumb"></span></span><span class="tsLabel" data-theme-label></span>';
    sw.addEventListener('click', function () {
      applyTheme(currentTheme() === 'light' ? 'dark' : 'light', true);
    });
    var label = sw.querySelector('[data-theme-label]');
    if (label) label.textContent = currentTheme() === 'light' ? '☀ 浅色 · 日场' : '☾ 深色 · 夜场';
    return sw;
  }

  function addThemeSwitch() {
    if (document.querySelector('.themeSwitch')) return;
    var rail = document.querySelector('.homeRail, .fsRail');
    if (rail) {
      var sw = createThemeSwitch();
      var bottom = rail.querySelector('.railBottom');
      if (bottom) rail.insertBefore(sw, bottom);
      else rail.appendChild(sw);
      return;
    }
    /* 无侧栏页面（帮助 / 祝福相册 / 大屏与祝福）：头部内联或右上角悬浮 */
    if (!document.body) return;
    var sw2 = createThemeSwitch();
    var head = document.querySelector('header.toolHead, .toolHead, header');
    if (head) {
      sw2.classList.add('themeSwitchFloat', 'themeSwitchInline');
      head.appendChild(sw2);
    } else {
      sw2.classList.add('themeSwitchFloat');
      document.body.appendChild(sw2);
    }
  }

  function clickIfPresent(selector) {
    var target = document.querySelector(selector);
    if (!target) return false;
    target.click();
    return true;
  }

  function runAction(action) {
    if (!action) return false;
    if (action === 'recharge') return clickIfPresent('#btnRecharge');
    if (action === 'export') return clickIfPresent('#btnExportTop');
    if (action === 'upload') {
      if (typeof window.yinshuHomeAction === 'function') return window.yinshuHomeAction('mallLocal');
      if (typeof window.__openHomeBlind === 'function') window.__openHomeBlind('mall');
      var mall = document.querySelector('.mallPanel');
      if (mall) mall.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return true;
    }
    if (action === 'log') return clickIfPresent('[data-action="log"]');
    if (action === 'diagnostics') {
      if (clickIfPresent('[data-action="diagnostics"]')) return true;
      location.href = '/library.html?tab=diagnostics';
      return true;
    }
    if (action === 'mall' || action === 'local' || action === 'mallLocal' || action === 'owned' || action === 'account' || action === 'materials') {
      if (typeof window.yinshuHomeAction === 'function') {
        window.yinshuHomeAction(action);
        return true;
      }
      document.dispatchEvent(new CustomEvent('yinshu:homeAction', { detail: action }));
      return true;
    }
    if (action === 'style') {
      if (typeof window.yinshuHomeAction === 'function') return window.yinshuHomeAction('style');
      if (typeof window.__openHomeBlind === 'function') window.__openHomeBlind('style');
      var stylePanel = document.querySelector('.stylePanel');
      if (stylePanel) {
        stylePanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return true;
      }
      return false;
    }
    return clickIfPresent('[data-action="' + action + '"]');
  }

  function enforceCloudLogin() {
    if (window.self !== window.top) return;
    if (location.pathname === '/login.html' || location.pathname === '/bless.html' || location.pathname === '/bless') return;
    try {
      fetch('/api/cloud/status', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) {
        var c = d && d.cloud;
        if (c && c.loggedIn === false) {
          var next = location.pathname + location.search + location.hash;
          location.replace('/login.html?next=' + encodeURIComponent(next));
        }
      }).catch(function () {});
    } catch (e) {}
  }

  function boot() {
    enforceCloudLogin();
    applyTheme(currentTheme(), false);
    if (isEmbedded) {
      bindEmbedded();
      return;
    }
    if (document.querySelector('.fsShell')) {
      buildNav();
      setupRailCollapse();
      bindStudioNav();
      addThemeSwitch();
      return;
    }
    buildNav();
    setupRailCollapse();
    addThemeSwitch();
    bindHomeBlinds();
    bindStylePanel();
    if (isShell) bindShell();
    var navParam = new URLSearchParams(location.search).get('nav') || '';
    if (isShell && isLivePath(route.path) && new URLSearchParams(location.search).get('view')) {
      syncFromLocation();
      return;
    }
    var action = navParam || '';
    if (action) {
      setTimeout(function () { runAction(action); }, 80);
    }
    document.querySelectorAll('.homeMain, .libraryMain, .fsMain').forEach(function (main) {
      main.classList.add('is-themed');
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();