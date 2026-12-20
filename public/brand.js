/* 音术 Super DJ Mix · 品牌资源加载
 * 1) 默认使用内置 LOGO：/brand/logo-64.png（侧栏）、/brand/favicon.png（页签图标）
 * 2) 启动后请求 /api/brand，管理端配置了自定义 LOGO 时自动替换
 * 3) 需要展示 LOGO 的节点统一加 data-brand-logo 属性
 */
(function () {
  'use strict';
  var DEFAULT_LOGO = '/brand/logo-64.png';
  var DEFAULT_ICON = '/brand/favicon.png';
  var CACHE_KEY = 'yinshu.brand.v1';
  var CACHE_MAX_AGE = 7 * 24 * 3600 * 1000;

  function setVar(url) {
    try { document.documentElement.style.setProperty('--brand-logo', 'url("' + url + '")'); } catch (e) {}
  }

  function setFavicon(url) {
    var links = document.querySelectorAll('link[rel="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]');
    if (!links.length) {
      var l = document.createElement('link');
      l.rel = 'icon';
      document.head.appendChild(l);
      links = [l];
    }
    for (var i = 0; i < links.length; i++) links[i].href = url;
  }

  function apply(logo, icon) {
    if (!logo) return;
    setVar(logo);
    setFavicon(icon || logo);
    var imgs = document.querySelectorAll('[data-brand-logo]');
    for (var i = 0; i < imgs.length; i++) imgs[i].src = logo;
  }

  function readCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || !o.at || !o.logo) return null;
      if (Date.now() - Number(o.at) > CACHE_MAX_AGE) return null;
      return o;
    } catch (e) { return null; }
  }

  var cached = readCache();
  apply(cached ? cached.logo : DEFAULT_LOGO, cached ? cached.logo : DEFAULT_ICON);

  function load() {
    fetch('/api/brand', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.ok || !d.logo) return;
        apply(d.logo, d.logo);
        try { localStorage.setItem(CACHE_KEY, JSON.stringify({ logo: d.logo, at: Date.now() })); } catch (e) {}
        if (d.name && document.documentElement) document.documentElement.setAttribute('data-brand-name', d.name);
      })
      .catch(function () {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load);
  else load();

  window.YinshuBrand = {
    apply: apply,
    reload: load,
    reset: function () {
      try { localStorage.removeItem(CACHE_KEY); } catch (e) {}
      apply(DEFAULT_LOGO, DEFAULT_ICON);
    }
  };
})();