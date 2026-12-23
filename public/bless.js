'use strict';
const $ = id => document.getElementById(id);
const text = $('text'), from = $('from'), btn = $('send'), msg = $('msg');

text.addEventListener('input', () => { $('count').textContent = text.value.length; });

async function api(path, opts) {
  const r = await fetch(path, opts);
  const ct = r.headers.get('content-type') || '';
  if (!ct.includes('application/json')) throw new Error('HTTP ' + r.status);
  return r.json();
}

async function send() {
  const t = text.value.trim();
  if (!t) { msg.textContent = '先写一句祝福吧'; msg.className = 'msg err'; text.focus(); return; }
  btn.disabled = true;
  msg.textContent = '正在送上大屏…';
  msg.className = 'msg';
  try {
    const r = await api('/api/screen/blessing', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: t, from: from.value.trim() })
    });
    if (!r.ok) throw new Error(r.error || '发送失败');
    msg.textContent = '已上屏，看看大屏吧！';
    msg.className = 'msg ok';
    text.value = '';
    $('count').textContent = '0';
    render(r.screen);
  } catch (e) {
    msg.textContent = e.message;
    msg.className = 'msg err';
  } finally {
    btn.disabled = false;
  }
}

function esc(s) {
  return String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function render(screen) {
  const list = (screen && screen.blessings) || [];
  $('recent').innerHTML = list.length
    ? list.slice(0, 6).map(x => `<div class="rItem"><b>${esc(x.from)}</b>${esc(x.text)}</div>`).join('')
    : '<div class="empty">还没有祝福，来做第一个。</div>';
}

async function refresh() {
  if (document.hidden) return;
  try {
    const r = await api('/api/screen');
    if (r.ok) render(r.screen);
  } catch {}
}

btn.addEventListener('click', send);
text.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') send();
});
refresh();
setInterval(refresh, 5000);