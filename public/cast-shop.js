'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const PHOTOS = ['01.jpg', '02.jpg', '03.jpg', '04.jpg', '05.jpg', '06.jpg'].map(n => '/assets/cast-photos/' + n);
  const STORE = 'yinshu.castShop.orders.v1';
  const UNIT_FEN = 68800;
  let payMethod = 'wechat';

  $('shopThumbs').addEventListener('click', e => {
    const btn = e.target.closest('[data-photo]');
    if (!btn) return;
    [...$('shopThumbs').querySelectorAll('button')].forEach(b => b.classList.toggle('active', b === btn));
    const i = Number(btn.dataset.photo) || 0;
    $('shopMainImg').src = PHOTOS[i];
  });

  function clampQty(v) {
    let n = Math.round(Number(v) || 1);
    if (n < 1) n = 1; if (n > 99) n = 99;
    $('shopQty').value = n;
    return n;
  }
  $('qtyMinus').addEventListener('click', () => clampQty(Number($('shopQty').value) - 1));
  $('qtyPlus').addEventListener('click', () => clampQty(Number($('shopQty').value) + 1));
  $('shopQty').addEventListener('change', () => clampQty($('shopQty').value));

  $('payMethods').addEventListener('click', e => {
    const btn = e.target.closest('[data-pay]');
    if (!btn) return;
    payMethod = btn.dataset.pay;
    [...$('payMethods').querySelectorAll('button')].forEach(b => b.classList.toggle('active', b === btn));
  });

  $('btnParseAddr').addEventListener('click', () => {
    const raw = ($('addrPaste').value || '').trim();
    if (!raw) { $('parseMsg').textContent = '先粘贴一段收货信息，例如：张三 13800138000 河南省郑州市金水区花园路100号'; return; }
    const phone = (raw.match(/1[3-9]\d{9}/) || [''])[0];
    let rest = raw.replace(phone, ' ');
    const nameM = rest.match(/^[\s,，:：]*([\u4e00-\u9fa5A-Za-z·]{2,12})/);
    const name = nameM ? nameM[1] : '';
    if (name) rest = rest.slice(rest.indexOf(name) + name.length);
    rest = rest.replace(/^[\s,，:：;；-]+/, '');
    const regionM = rest.match(/^([\u4e00-\u9fa5]{2,}(?:省|自治区|市)[\u4e00-\u9fa5]{0,}(?:市|州|盟)?[\u4e00-\u9fa5]{0,}(?:区|县|旗)?)/);
    let region = regionM ? regionM[1] : '';
    let detail = rest;
    if (region) detail = rest.slice(rest.indexOf(region) + region.length).trim();
    if (!region) {
      const cityM = rest.match(/^([\u4e00-\u9fa5]{2,}(?:市|区|县)[\u4e00-\u9fa5]{0,}(?:区|县)?)/);
      if (cityM) { region = cityM[1]; detail = rest.slice(cityM[1].length).trim(); }
    }
    if (name) $('shipName').value = name;
    if (phone) $('shipPhone').value = phone;
    if (region) $('shipRegion').value = region;
    if (detail) $('shipDetail').value = detail;
    $('parseMsg').textContent = (name ? '姓名 ✓ ' : '') + (phone ? '手机 ✓ ' : '') + (region ? '省市区 ✓ ' : '') + (detail ? '详细地址 ✓' : '') + '（请核对后下单）';
  });

  function readOrders() {
    try { const arr = JSON.parse(localStorage.getItem(STORE) || '[]'); return Array.isArray(arr) ? arr : []; } catch { return []; }
  }
  function saveOrders(list) {
    try { localStorage.setItem(STORE, JSON.stringify(list.slice(0, 30))); } catch {}
  }
  function renderOrders() {
    const list = readOrders();
    if (!list.length) {
      $('ordersBody').innerHTML = '<div class="orderEmpty">还没有投屏订单。填写收货信息并下单后，会显示在这里。</div>';
      return;
    }
    $('ordersBody').innerHTML = list.map(o => `<article class="orderItem">
      <b>${escapeHtml(o.title)}</b>
      <span>订单号：${escapeHtml(o.id)} · ${escapeHtml(o.createdAt)}</span>
      <span>${escapeHtml(o.spec)} · 数量 ${o.qty} · 合计 ¥${(o.totalFen / 100).toFixed(0)}</span>
      <span>${escapeHtml(o.payMethod)} · ${escapeHtml(o.shipTo)}</span>
      <span class="orderStatus">状态：${escapeHtml(o.status)}</span>
    </article>`).join('');
  }
  function openOrders() {
    renderOrders();
    $('ordersModal').hidden = false;
  }
  $('btnMyOrders').addEventListener('click', openOrders);
  $('btnOpenOrders').addEventListener('click', openOrders);
  $('btnOrdersClose').addEventListener('click', () => { $('ordersModal').hidden = true; });
  $('ordersModal').addEventListener('click', e => { if (e.target === $('ordersModal')) $('ordersModal').hidden = true; });

  $('btnSubmitOrder').addEventListener('click', () => {
    const err = $('shopError');
    const name = ($('shipName').value || '').trim();
    const phone = ($('shipPhone').value || '').trim();
    const region = ($('shipRegion').value || '').trim();
    const detail = ($('shipDetail').value || '').trim();
    const qty = clampQty($('shopQty').value);
    if (!name) return err.textContent = '请填写收货人姓名';
    if (!/^1[3-9]\d{9}$/.test(phone)) return err.textContent = '请填写正确的 11 位手机号';
    if (!region) return err.textContent = '请填写省市区';
    if (!detail) return err.textContent = '请填写详细地址';
    if (!$('shopAgree').checked) return err.textContent = '请先勾选同意商品说明与售后条款';
    err.textContent = '';
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    const order = {
      id: 'YS' + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds()) + Math.floor(Math.random() * 90 + 10),
      title: 'DJ 包厢 4K 超高清专用无线投屏器（200米远距离）',
      spec: '200米远距离无线投屏器 · 4K 200米 1发1收',
      unitFen: UNIT_FEN,
      qty,
      totalFen: UNIT_FEN * qty,
      payMethod: payMethod === 'wechat' ? '微信支付' : '支付宝',
      shipName: name,
      shipPhone: phone,
      shipTo: `${region} ${detail} ${name} ${phone}`,
      status: '待支付',
      createdAt: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`
    };
    const list = readOrders();
    list.unshift(order);
    saveOrders(list);
    openOrders();
  });

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
})();