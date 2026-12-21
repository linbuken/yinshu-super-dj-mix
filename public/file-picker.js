/* 音术 Super DJ Mix · 全局系统文件/文件夹选择器
 * Electron 环境走 preload -> IPC -> dialog.showOpenDialog；
 * 纯浏览器访问本机服务时，回退到 /api/native/pick 由本地 Node 服务拉起系统对话框。
 */
(function () {
  'use strict';
  if (window.YinshuPicker) return;

  var toastTimer = 0;
  function notify(msg) {
    var el = document.getElementById('ysPickerToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'ysPickerToast';
      el.style.cssText = 'position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:99999;' +
        'padding:10px 16px;border-radius:10px;background:rgba(15,23,42,.94);color:#eef2ff;font-size:13px;' +
        'border:1px solid rgba(148,163,184,.35);box-shadow:0 8px 24px rgba(0,0,0,.35);max-width:min(560px,88vw);' +
        'line-height:1.5;transition:opacity .18s ease;';
      document.body.appendChild(el);
    }
    el.textContent = String(msg || '');
    el.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.style.opacity = '0'; }, 2600);
  }

  function nativeApi() {
    var api = window.yinshuNative;
    return (api && typeof api.pickFile === 'function') ? api : null;
  }

  // 本地服务每次重启会换新会话 Token；旧页面可能拿到 401。
  // 重新拉取当前页面（HTML 响应会下发新 Cookie）后自动重试，无需用户手动刷新。
  async function refreshLocalSession() {
    try {
      await fetch(location.href, { cache: 'no-store', credentials: 'same-origin' });
      return true;
    } catch (e) { return false; }
  }

  async function serverPick(mode, options) {
    var payload = JSON.stringify({
      mode: mode,
      title: options.title || '',
      accept: options.accept || '',
      multiple: !!options.multiple
    });
    async function sendPick() {
      var res = await fetch('/api/native/pick', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: payload
      });
      var data = null;
      try { data = await res.json(); } catch (e) {}
      return { res: res, data: data };
    }
    var got = await sendPick();
    if (got.res.status === 401 || (got.data && got.data.code === 'token')) {
      await refreshLocalSession();
      got = await sendPick();
    }
    var res = got.res;
    var data = got.data;
    if (res.status === 401 || (data && data.code === 'token')) {
      throw new Error('本地会话已更新，已自动刷新授权，请再点一次「选择文件 / 选择文件夹」');
    }
    if (!res.ok || !data || data.ok === false) {
      throw new Error((data && data.error) || ('本地服务不支持系统文件选择器（HTTP ' + res.status + '）'));
    }
    return { canceled: !!data.canceled, paths: Array.isArray(data.paths) ? data.paths : [] };
  }

  async function pickFile(options) {
    options = options || {};
    var api = nativeApi();
    if (!api) {
      try {
        return await serverPick('file', options);
      } catch (e) {
        notify('打开文件选择器失败：' + ((e && e.message) || e));
        return { canceled: true, paths: [], error: (e && e.message) || String(e) };
      }
    }
    try {
      return await api.pickFile(options);
    } catch (e) {
      notify('打开文件选择器失败：' + ((e && e.message) || e));
      return { canceled: true, paths: [], error: (e && e.message) || String(e) };
    }
  }

  async function pickFolder(options) {
    options = options || {};
    var api = nativeApi();
    if (!api) {
      try {
        return await serverPick('folder', options);
      } catch (e) {
        notify('打开文件夹选择器失败：' + ((e && e.message) || e));
        return { canceled: true, paths: [], error: (e && e.message) || String(e) };
      }
    }
    try {
      return await api.pickFolder(options);
    } catch (e) {
      notify('打开文件夹选择器失败：' + ((e && e.message) || e));
      return { canceled: true, paths: [], error: (e && e.message) || String(e) };
    }
  }

  function fillTarget(target, path) {
    if (!target) return;
    target.value = path;
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
    target.focus();
  }

  document.addEventListener('click', async function (e) {
    var trigger = e.target && e.target.closest ? e.target.closest('[data-yinshu-pick]') : null;
    if (!trigger || trigger.disabled) return;
    e.preventDefault();
    e.stopPropagation();
    var mode = trigger.getAttribute('data-yinshu-pick') === 'folder' ? 'folder' : 'file';
    var targetId = trigger.getAttribute('data-pick-target') || '';
    var target = targetId ? document.getElementById(targetId) : null;
    var options = {
      title: trigger.getAttribute('data-pick-title') || (mode === 'folder' ? '选择文件夹' : '选择文件'),
      accept: trigger.getAttribute('data-pick-accept') || '',
      multiple: trigger.getAttribute('data-pick-multiple') === '1'
    };
    var res = mode === 'folder' ? await pickFolder(options) : await pickFile(options);
    if (!res || res.canceled || !res.paths || !res.paths.length) return;
    fillTarget(target, res.paths[0]);
  }, true);

  window.YinshuPicker = {
    isNative: function () { return !!nativeApi(); },
    pickFile: pickFile,
    pickFolder: pickFolder,
    bindPathInput: function (inputId, mode, options) {
      var input = typeof inputId === 'string' ? document.getElementById(inputId) : inputId;
      if (!input) return null;
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn ghost';
      btn.textContent = mode === 'folder' ? '选择文件夹' : '选择文件';
      btn.setAttribute('data-yinshu-pick', mode === 'folder' ? 'folder' : 'file');
      btn.setAttribute('data-pick-target', input.id);
      if (options && options.title) btn.setAttribute('data-pick-title', options.title);
      if (options && options.accept) btn.setAttribute('data-pick-accept', options.accept);
      input.insertAdjacentElement('afterend', btn);
      return btn;
    }
  };
})();