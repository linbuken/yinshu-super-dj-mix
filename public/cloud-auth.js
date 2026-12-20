/* 音术 Super DJ Mix · 云端账号登录/注册/客服二维码公共 UI */
(function () {
  'use strict';

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function authHtml(st, prefix) {
    return `<div class="cloudLoginForm cloudAuthBox" data-auth-prefix="${esc(prefix)}">
      <div class="cloudLoginTip">登录或注册后，可同步积分、订单与设备授权。</div>
      <div class="cloudAuthPanel" id="${esc(prefix)}LoginPanel">
        <input id="${esc(prefix)}User" type="text" autocomplete="username" placeholder="账号">
        <input id="${esc(prefix)}Pass" type="password" autocomplete="current-password" placeholder="密码">
        <button type="button" id="${esc(prefix)}Btn">登录云端账号</button>
        <div class="cloudAuthSwitch"><span>还没有账号？</span><button type="button" class="cloudLinkBtn" id="${esc(prefix)}ShowReg">立即注册</button></div>
        <div class="cloudLoginMsg" id="${esc(prefix)}Msg"></div>
        <div class="cloudAgreeRow">
          <label><input type="checkbox" id="${esc(prefix)}Agree" /> 我已阅读并同意
            <a href="#" class="cloudLinkBtn" data-legal="privacy">《隐私协议》</a>和
            <a href="#" class="cloudLinkBtn" data-legal="terms">《用户政策》</a>
          </label>
        </div>
      </div>
      <div class="cloudAuthPanel" id="${esc(prefix)}RegPanel" hidden>
        <input id="${esc(prefix)}RegUser" type="text" autocomplete="username" maxlength="30" placeholder="用户名（登录用，2-30位）">
        <input id="${esc(prefix)}RegNickname" type="text" autocomplete="nickname" maxlength="30" placeholder="昵称（选填）">
        <input id="${esc(prefix)}RegPass" type="password" autocomplete="new-password" maxlength="64" placeholder="密码（至少6位）">
        <input id="${esc(prefix)}RegPass2" type="password" autocomplete="new-password" maxlength="64" placeholder="确认密码">
        <div class="cloudInviteInputRow">
          <input id="${esc(prefix)}RegInvite" type="text" maxlength="16" autocomplete="off" placeholder="邀请码（必填，6位）">
          <button type="button" class="cloudLinkBtn" id="${esc(prefix)}NeedInvite">没有邀请码？</button>
        </div>
        <button type="button" id="${esc(prefix)}RegBtn">注册并登录</button>
        <div class="cloudAuthSwitch"><span>已有账号？</span><button type="button" class="cloudLinkBtn" id="${esc(prefix)}ShowLogin">返回登录</button></div>
        <div class="cloudLoginMsg" id="${esc(prefix)}RegMsg"></div>
        <div class="cloudAgreeRow">
          <label><input type="checkbox" id="${esc(prefix)}RegAgree" /> 我已阅读并同意
            <a href="#" class="cloudLinkBtn" data-legal="privacy">《隐私协议》</a>和
            <a href="#" class="cloudLinkBtn" data-legal="terms">《用户政策》</a>
          </label>
        </div>
        <div class="cloudRegisterHelp">注册需填写邀请码；没有邀请码可点击“没有邀请码？”联系客服获取。</div>
      </div>
    </div>`;
  }

  function toggleAuth(prefix, showReg) {
    const lp = document.getElementById(prefix + 'LoginPanel');
    const rp = document.getElementById(prefix + 'RegPanel');
    if (lp) lp.hidden = !!showReg;
    if (rp) rp.hidden = !showReg;
    if (!showReg) {
      const u = document.getElementById(prefix + 'User');
      if (u) u.focus();
    }
  }

  let kefuBound = false;
  function showKefu(opts) {
    opts = opts || {};
    let modal = document.getElementById('ysKefuModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'ysKefuModal';
      modal.className = 'ysKefuModal';
      modal.hidden = true;
      modal.innerHTML = `<div class="ysKefuBox" role="dialog" aria-modal="true" aria-labelledby="ysKefuTitle">
        <div class="ysKefuHead"><b id="ysKefuTitle">联系客服获取邀请码</b><button type="button" id="ysKefuClose">关闭</button></div>
        <p class="ysKefuMsg" id="ysKefuMsg"></p>
        <div class="ysKefuQrWrap" id="ysKefuQrWrap"></div>
        <p class="ysKefuHint" id="ysKefuHint"></p>
        <button type="button" class="primary ysKefuOk" id="ysKefuOk">我知道了</button>
      </div>`;
      document.body.appendChild(modal);
    }
    if (!kefuBound) {
      kefuBound = true;
      modal.addEventListener('click', function (e) {
        if (e.target === modal || e.target.id === 'ysKefuClose' || e.target.id === 'ysKefuOk') {
          modal.hidden = true;
        }
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && modal && !modal.hidden) modal.hidden = true;
      });
    }
    const msgEl = document.getElementById('ysKefuMsg');
    const qrEl = document.getElementById('ysKefuQrWrap');
    const hintEl = document.getElementById('ysKefuHint');
    const msg = opts.message || '没有邀请码？请联系客服获取邀请码';
    const hint = opts.hint || '没有邀请码？请扫码添加音术 Super DJ Mix 客服获取邀请码';
    msgEl.textContent = msg;
    if (opts.loading) {
      qrEl.innerHTML = '<div class="ysKefuNoQr">正在加载客服二维码…</div>';
      hintEl.textContent = '';
    } else {
      const qr = String(opts.qr || '').trim();
      if (qr) {
        qrEl.innerHTML = `<img src="${esc(qr)}" alt="音术 Super DJ Mix 客服二维码" />`;
        hintEl.textContent = hint;
      } else {
        qrEl.innerHTML = '<div class="ysKefuNoQr">客服二维码暂未配置</div>';
        hintEl.textContent = (opts.warning ? opts.warning + '；' : '') + '请通过在线客服或邮箱 support@yinshu.local 联系获取邀请码。';
      }
    }
    modal.hidden = false;
  }

  let publicInviteCache = null;
  let publicInviteAt = 0;
  async function fetchPublicInvite(force) {
    if (!force && publicInviteCache && (Date.now() - publicInviteAt) < 60000) return publicInviteCache;
    try {
      const res = await fetch('/api/invite/public', { cache: 'no-store' });
      const data = await res.json();
      if (data && data.ok !== false) {
        publicInviteCache = data;
        publicInviteAt = Date.now();
        return data;
      }
      return { customer_qrcode: '', customer_hint: '', warning: data && data.error ? data.error : '' };
    } catch (e) {
      return { customer_qrcode: '', customer_hint: '', warning: '客服二维码读取失败' };
    }
  }

  async function showNeedInvite(message) {
    if (publicInviteCache && (Date.now() - publicInviteAt) < 60000) {
      const pub = publicInviteCache;
      showKefu({
        message: message || pub.customer_hint || '没有邀请码？请联系客服获取邀请码',
        hint: pub.customer_hint || '没有邀请码？请扫码添加音术 Super DJ Mix 客服获取邀请码',
        qr: pub.customer_qrcode || '',
        warning: pub.warning || ''
      });
      return;
    }
    showKefu({ message: message || '没有邀请码？请联系客服获取邀请码', loading: true });
    const pub = await fetchPublicInvite();
    showKefu({
      message: message || pub.customer_hint || '没有邀请码？请联系客服获取邀请码',
      hint: pub.customer_hint || '没有邀请码？请扫码添加音术 Super DJ Mix 客服获取邀请码',
      qr: pub.customer_qrcode || '',
      warning: pub.warning || ''
    });
  }

  async function register(prefix) {
    const val = function (suffix, trim) {
      const el = document.getElementById(prefix + suffix);
      if (!el) return '';
      const v = el.value || '';
      return trim === false ? v : v.trim();
    };
    const msg = document.getElementById(prefix + 'RegMsg');
    const btn = document.getElementById(prefix + 'RegBtn');
    const username = val('RegUser');
    const nickname = val('RegNickname');
    const password = val('RegPass', false);
    const password2 = val('RegPass2', false);
    const invite = val('RegInvite').toUpperCase();
    const setMsg = function (t) { if (msg) msg.textContent = t || ''; };
    if (!username) { setMsg('请输入用户名'); return { ok: false, error: '请输入用户名' }; }
    const agreeReg = document.getElementById(prefix + 'RegAgree');
    if (agreeReg && !agreeReg.checked) {
      setMsg('请先勾选同意《隐私协议》和《用户政策》');
      return { ok: false, error: '请先同意隐私协议和用户政策' };
    }
    if (username.length < 2) { setMsg('用户名至少 2 位'); return { ok: false, error: '用户名至少 2 位' }; }
    if (password.length < 6) { setMsg('密码长度不能少于6位'); return { ok: false, error: '密码长度不能少于6位' }; }
    if (password !== password2) { setMsg('两次输入的密码不一致'); return { ok: false, error: '两次输入的密码不一致' }; }
    if (!invite) {
      setMsg('请填写邀请码；没有邀请码请联系客服获取');
      await showNeedInvite('请填写邀请码；没有邀请码请联系客服获取');
      return { ok: false, needInvite: true, error: '请填写邀请码' };
    }
    if (btn) btn.disabled = true;
    setMsg('正在注册并登录…');
    try {
      const res = await fetch('/api/cloud/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username, nickname: nickname, password: password, passwordConfirm: password2, invite_code: invite })
      });
      const data = await res.json().catch(function () { return {}; });
      if (!res.ok || !data || data.ok === false) {
        const text = (data && data.error) || '注册失败，请稍后重试';
        setMsg(text);
        if ((data && (data.need_invite || data.customer_qrcode || data.code === 'INVITE_REQUIRED' || data.code === 'INVITE_INVALID'))) {
          if (data.customer_qrcode) {
            showKefu({ message: text, hint: data.customer_hint || '', qr: data.customer_qrcode });
          } else {
            await showNeedInvite(text);
          }
          return { ok: false, needInvite: true, error: text };
        }
        return { ok: false, error: text };
      }
      setMsg('注册成功，已自动登录');
      // 标记首次注册引导：进入主界面后由 guide-tour.js 自动展示，并消费掉该标记
      try {
        const cloud = (data && data.cloud) || {};
        const acc = (data && (data.account || data.user)) || {};
        const mid = Number(cloud.mid || acc.mid || acc.id || 0) || 0;
        localStorage.setItem('yinshu.guide.pending', JSON.stringify({ mid: mid, at: Date.now() }));
      } catch (e) {}
      return { ok: true, data: data };
    } catch (e) {
      const text = (e && e.message) || '网络异常，注册失败';
      setMsg(text);
      return { ok: false, error: text };
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  /* ── 隐私协议 / 用户政策 ── */
  const LEGAL = {
    privacy: {
      title: '隐私协议',
      body: [
        ['我们收集什么', '登录/注册时收集账号、昵称与密码（密码仅以不可逆摘要形式保存）；识别歌词时会把音频上传用于生成歌词；使用互动功能时收集活动场次、礼物与点歌记录。'],
        ['我们如何使用', '用于账号登录、积分结算、素材与订单同步、设备授权、现场互动的礼物与点歌处理。'],
        ['我们如何保存', '账号凭据仅保存在你本机，不会以明文上传；云端仅保存业务数据。'],
        ['数据安全', '音频识别由音术 Super DJ Mix 统一处理，客户端不直接连接外部识别服务，也不在本机保存任何外部服务凭据。'],
        ['你的权利', '你可以随时退出登录、清除本机缓存数据；如需删除账号数据，请通过客服联系。'],
        ['联系我们', '如有隐私相关问题，可通过「在线客服」页面提供的微信或邮箱联系我们。']
      ]
    },
    terms: {
      title: '用户政策',
      body: [
        ['服务内容', '本软件提供歌词识别、现场提词、大屏展示、DJ 串烧编排与现场互动等本地/云端能力。'],
        ['账号与积分', '积分按分钟计费，缓存命中与识别失败不扣积分；禁止转售、共享账号或用于违法用途。'],
        ['内容与版权', '你上传的音频与生成的歌词内容由你自行负责版权；请勿使用未获授权的音乐作品进行商业演出。'],
        ['识别服务', '识别能力按软件当前版本提供，其可用性、准确率与扣费规则以软件内说明为准。'],
        ['互动与打赏', '礼物、点歌相关的定价、收入与结算由你（主播/场地方）自行设定与承担税务责任；平台仅提供记录与同步能力。'],
        ['免责与变更', '软件按现状提供；我们可能更新本政策，重大变更会在软件内提示。继续使用视为接受更新后的条款。']
      ]
    }
  };

  function showLegal(kind) {
    const doc = LEGAL[kind] || LEGAL.privacy;
    let mask = document.getElementById('yinshuLegalMask');
    if (!mask) {
      mask = document.createElement('div');
      mask.id = 'yinshuLegalMask';
      mask.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(4,8,16,.72);padding:24px;';
      mask.innerHTML = '<div id="yinshuLegalBox" style="max-width:720px;width:100%;max-height:82vh;overflow:auto;background:#141a24;color:#e8edf7;border:1px solid #2c3444;border-radius:16px;padding:22px 24px;line-height:1.75;font-size:14px"></div>';
      mask.addEventListener('click', function (e) { if (e.target === mask) mask.remove(); });
      document.body.appendChild(mask);
    }
    const box = document.getElementById('yinshuLegalBox');
    box.innerHTML = '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">'
      + '<b style="font-size:17px">' + esc(doc.title) + '</b>'
      + '<button type="button" id="yinshuLegalClose" style="background:transparent;border:1px solid #2c3444;color:#9fb0c8;border-radius:8px;padding:4px 12px;cursor:pointer">关闭</button>'
      + '</div>'
      + '<div style="color:#8fa0b8;font-size:12.5px;margin-bottom:14px">最近更新：2026-12 · 音术 Super DJ Mix</div>'
      + doc.body.map(function (kv) {
        return '<h4 style="margin:14px 0 6px;font-size:14.5px">' + esc(kv[0]) + '</h4><p style="margin:0;color:#c6d2e2">' + esc(kv[1]) + '</p>';
      }).join('');
    const close = document.getElementById('yinshuLegalClose');
    if (close) close.addEventListener('click', function () { mask.remove(); });
    mask.hidden = false;
  }

  // 全局委托：任何 data-legal="privacy|terms" 的链接都能打开协议
  document.addEventListener('click', function (e) {
    const a = e.target && e.target.closest ? e.target.closest('[data-legal]') : null;
    if (!a) return;
    e.preventDefault();
    showLegal(a.getAttribute('data-legal'));
  });

  window.YinshuAuth = {
    esc: esc,
    authHtml: authHtml,
    toggleAuth: toggleAuth,
    showKefu: showKefu,
    showNeedInvite: showNeedInvite,
    fetchPublicInvite: fetchPublicInvite,
    register: register,
    showLegal: showLegal,
    LEGAL: LEGAL
  };
})();