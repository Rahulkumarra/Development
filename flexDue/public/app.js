'use strict';
const $ = (s, el = document) => el.querySelector(s);
const page = $('#page'), dialog = $('#dialog');
let start = null;      // gym info, logged-in user, today
let admin = null;      // trainer data
let search = '';

// every value from the database goes through esc() before it is put in HTML
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const niceDate = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const money = (n) => `${esc(start.gym.currency)}${Number(n).toLocaleString('en-IN')}`;
const statusText = (m) => ({ overdue: `Overdue ${-m.days} day${m.days === -1 ? '' : 's'}`, today: 'Due today', soon: `${m.days} day${m.days === 1 ? '' : 's'} left`, ok: 'Paid' }[m.status]);

async function api(path, method = 'GET', body) {
  const res = await fetch('/api/' + path, { method, ...(method !== 'GET' && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== 'login') { start.user = null; dialog.close(); location.hash = 'login'; }
    throw new Error(data.error || 'Server error');
  }
  return data;
}

let toastTimer;
function toast(message) {
  const t = $('#toast');
  t.textContent = message;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3500);
}

/* Runs a form: collects values, disables the button while saving, shows errors */
function onSubmit(form, action) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = e.submitter || $('button', form);
    const data = Object.fromEntries(new FormData(form));
    form.querySelectorAll('input[type=checkbox]').forEach((c) => { data[c.name] = c.checked; });
    button.disabled = true;
    try { await action(data); } catch (err) { toast(err.message); }
    button.disabled = false;
  });
}
const field = (label, name, attrs = '', value = '') => `<label>${label}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
const area = (label, name, value = '') => `<label>${label}<textarea name="${name}" rows="4">${esc(value)}</textarea></label>`;

function popup(title, html) {
  dialog.innerHTML = `<div class="actions" style="justify-content:space-between;align-items:center"><h2>${title}</h2><button class="btn" data-close>Close</button></div><div class="stack">${html}</div>`;
  $('[data-close]', dialog).onclick = () => dialog.close();
  if (!dialog.open) dialog.showModal();
}

/* ---------- Public pages ---------- */
function homePage() {
  const g = start.gym;
  page.innerHTML = `
    <section class="hero"><h1>Focus on training.<br><span>We track your fees.</span></h1>
      <p class="muted">See your fee due date, check your payment history and send a complaint if you have a problem.</p>
      <a class="btn main" href="#${start.user ? 'app' : 'login'}">${start.user ? 'Open my page' : 'Check my fees'}</a></section>
    <div class="grid">
      <div class="card"><h2>Gym timing</h2><p class="pre">${esc(g.timing)}</p></div>
      <div class="card"><h2>Fees</h2><p class="pre">${esc(g.fees)}</p></div>
      <div class="card"><h2>Gym rules</h2><p class="pre">${esc(g.rules)}</p></div>
    </div>
    <p class="muted small">${[g.name, g.address, g.phone].filter(Boolean).map(esc).join(' · ')}</p>`;
}

function loginPage() {
  const setup = start.needsSetup;
  page.innerHTML = `<div class="narrow"><h1>${setup ? 'Trainer setup' : 'Log in'}</h1>
    <form class="stack">
      ${setup ? '<p class="muted">Create the trainer account. The setup code is shown in the server terminal.</p>' + field('Setup code', 'code', 'required autocomplete="off"') + field('Your name', 'name', 'required') : ''}
      ${field('Phone number', 'phone', 'type="tel" required autocomplete="username"')}
      ${field('Password', 'password', `type="password" required minlength="6" autocomplete="${setup ? 'new-password' : 'current-password'}"`)}
      <button class="btn main">${setup ? 'Create account' : 'Log in'}</button>
      ${setup ? '' : '<p class="muted small">Forgot your password? Ask your trainer to reset it.</p>'}
    </form></div>`;
  onSubmit($('form', page), async (data) => {
    await api(setup ? 'setup' : 'login', 'POST', data);
    start = await api('start');
    location.hash = 'app';
  });
}

/* ---------- Member ---------- */
async function memberPage() {
  const { member: m, payments, complaints } = await api('me');
  const headline = m.status === 'ok' ? 'You are all paid' : m.status === 'overdue' ? 'Fees overdue' : m.status === 'today' ? 'Pay your fees today' : `Only ${m.days} day${m.days === 1 ? '' : 's'} left`;
  page.innerHTML = `
    <h1>Hi, ${esc(m.name)}</h1>
    <div class="alert ${m.status}"><div class="big">${headline}</div>
      <p>${m.status === 'ok' ? `Next fee: ${money(m.fee)} on ${niceDate(m.nextDue)}` : `${money(m.owed || m.fee)} · Due date ${niceDate(m.nextDue)}`}</p></div>
    <div class="grid">
      <div class="card"><h2>Payment history</h2>${payments.map((p) => `<div class="row"><div class="info">${niceDate(p.dueDate)}<div class="muted small">Paid ${niceDate(p.paidOn)} by ${esc(p.method)}</div></div><strong>${money(p.amount)}</strong></div>`).join('') || '<p class="muted">No payments recorded yet.</p>'}</div>
      <div class="card"><h2>Send a complaint</h2><form class="stack" id="complain">
        <label>What is the problem?<textarea name="text" rows="4" required maxlength="1000"></textarea></label><button class="btn main">Submit</button></form></div>
      <div class="card"><h2>My complaints</h2>${complaints.map((c) => `<div class="row"><div class="info">${esc(c.text)}<div class="muted small">${niceDate(c.created)}</div>${c.reply ? `<div class="small">Trainer: ${esc(c.reply)}</div>` : ''}</div><span class="badge ${c.status === 'Solved' ? 'ok' : ''}">${c.status}</span></div>`).join('') || '<p class="muted">No complaints.</p>'}</div>
    </div>
    <div class="actions"><a class="btn" href="#home">Gym timing and rules</a><button class="btn" id="pw">Change password</button></div>`;
  onSubmit($('#complain'), async (data) => { await api('me/complaints', 'POST', data); toast('Complaint sent'); render(); });
  $('#pw').onclick = passwordPopup;
}

function passwordPopup() {
  popup('Change password', `<form class="stack">${field('Current password', 'current', 'type="password" required')}${field('New password', 'password', 'type="password" required minlength="6"')}<button class="btn main">Save</button></form>`);
  onSubmit($('form', dialog), async (data) => { await api('password', 'POST', data); dialog.close(); toast('Password changed'); });
}

/* ---------- Trainer ---------- */
function reminderLink(m) {
  let phone = m.phone;
  if (phone.length <= 10) phone = start.gym.countryCode + phone.replace(/^0/, '');
  const when = m.status === 'overdue' ? `was due on ${niceDate(m.nextDue)}` : m.status === 'today' ? 'is due today' : `is due on ${niceDate(m.nextDue)}. Only ${m.days} day${m.days === 1 ? '' : 's'} left`;
  const msg = `Hi ${m.name}, your gym fee of ${start.gym.currency}${m.owed || m.fee} ${when}. Please pay. - ${start.gym.name}`;
  return `https://wa.me/${encodeURIComponent(phone)}?text=${encodeURIComponent(msg)}`;
}

const memberRow = (m) => `<div class="row">
  <div class="info"><strong>${esc(m.name)}</strong> <span class="badge ${m.active ? m.status : ''}">${m.active ? statusText(m) : 'Removed'}</span>
    <div class="muted small">Due ${niceDate(m.nextDue)} · ${money(m.fee)}/month${m.pending > 1 ? ` · ${m.pending} months pending` : ''}</div></div>
  <div class="actions">
    <button class="btn" data-view="${m.id}">Details</button>
    ${m.active && m.status !== 'ok' ? `<a class="btn" target="_blank" rel="noopener" href="${esc(reminderLink(m))}">Remind</a>` : ''}
    ${m.active ? `<button class="btn main" data-pay="${m.id}">Mark paid</button>` : ''}
  </div></div>`;

async function adminPage(tab) {
  admin = await api('admin');
  const active = admin.members.filter((m) => m.active);
  const by = (s) => active.filter((m) => m.status === s);
  const openCount = admin.complaints.filter((c) => c.status !== 'Solved').length;
  const tabs = [['fees', 'Fees'], ['members', 'Members'], ['complaints', `Issues${openCount ? ` (${openCount})` : ''}`], ['gym', 'Gym info']];
  page.innerHTML = `<nav class="tabs">${tabs.map(([id, label]) => `<a href="#app/${id}" class="${id === tab ? 'on' : ''}">${label}</a>`).join('')}</nav><div id="tab"></div>`;
  const box = $('#tab');

  if (tab === 'fees') {
    const section = (title, list) => list.length ? `<div class="card" style="margin-bottom:12px"><h2>${title} (${list.length})</h2>${list.map(memberRow).join('')}</div>` : '';
    const lists = section('Due today', by('today')) + section('Overdue', by('overdue').sort((a, b) => a.days - b.days)) + section('Due in 1 to 3 days', by('soon').sort((a, b) => a.days - b.days));
    box.innerHTML = `<h1>${niceDate(admin.today)}</h1>
      <div class="stats">
        <div class="card">Due today<div class="big">${by('today').length}</div></div>
        <div class="card">Overdue<div class="big" style="color:var(--red)">${by('overdue').length}</div></div>
        <div class="card">Collected today<div class="big">${money(admin.collectedToday)}</div></div>
        <div class="card">This month<div class="big">${money(admin.collectedMonth)}</div></div>
      </div>${lists || `<div class="card">${active.length ? 'No fees are due in the next 3 days.' : 'Start by adding a member in the Members tab.'}</div>`}`;
  }

  if (tab === 'members') {
    box.innerHTML = `<h1>Members (${active.length})</h1><div class="stack"><button class="btn main" id="add">+ Add member</button>
      <input id="search" type="search" placeholder="Search name or phone" aria-label="Search members" value="${esc(search)}">
      <label class="check"><input type="checkbox" id="removed">Show removed members</label></div><div class="card" id="list" style="margin-top:12px"></div>`;
    const draw = () => {
      const q = search.toLowerCase(), showRemoved = $('#removed').checked;
      const list = admin.members.filter((m) => (showRemoved || m.active) && (m.name.toLowerCase().includes(q) || m.phone.includes(q)));
      $('#list').innerHTML = list.map(memberRow).join('') || '<p class="muted">No members found.</p>';
    };
    $('#search').oninput = (e) => { search = e.target.value; draw(); };
    $('#removed').onchange = draw;
    $('#add').onclick = addPopup;
    draw();
  }

  if (tab === 'complaints') {
    box.innerHTML = `<h1>Complaints</h1>${admin.complaints.map((c) => `<form class="card stack" data-id="${c.id}" style="margin-bottom:12px">
      <div><strong>${esc(c.name)}</strong> <span class="muted small">${niceDate(c.created)}</span><p class="pre">${esc(c.text)}</p></div>
      <label>Status<select name="status">${['Open', 'In progress', 'Solved'].map((s) => `<option ${s === c.status ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
      ${area('Reply', 'reply', c.reply)}<button class="btn main">Save</button></form>`).join('') || '<div class="card">No complaints.</div>'}`;
    box.querySelectorAll('form').forEach((f) => onSubmit(f, async (data) => { await api(`admin/complaints/${f.dataset.id}`, 'PUT', data); toast('Saved'); render(); }));
  }

  if (tab === 'gym') {
    const g = start.gym;
    box.innerHTML = `<h1>Gym info</h1><form class="card stack">${field('Gym name', 'name', 'required', g.name)}${area('Timing', 'timing', g.timing)}${area('Fees', 'fees', g.fees)}${area('Rules', 'rules', g.rules)}
      ${field('Address', 'address', '', g.address)}${field('Gym phone', 'phone', '', g.phone)}${field('Currency symbol', 'currency', '', g.currency)}${field('WhatsApp country code', 'countryCode', 'inputmode="numeric"', g.countryCode)}
      <button class="btn main">Save</button></form><p style="margin-top:12px"><button class="btn" id="pw">Change my password</button></p>`;
    onSubmit($('form', box), async (data) => { await api('admin/gym', 'PUT', data); start = await api('start'); toast('Saved'); });
    $('#pw').onclick = passwordPopup;
  }
}

function nextMonth(date) {
  const [y, m, d] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d, last))).toISOString().slice(0, 10);
}

function addPopup() {
  popup('Add member', `<form class="stack">
    ${field('Name', 'name', 'required maxlength="100"')}${field('Phone number', 'phone', 'type="tel" required')}
    ${field('Password for member login', 'password', 'required minlength="6" autocomplete="off"')}
    ${field('Monthly fee', 'fee', 'type="number" required min="1"')}
    ${field('Join date', 'joinDate', 'type="date" required', admin.today)}
    ${field('Next fee due date', 'nextDue', 'type="date" required', nextMonth(admin.today))}
    <label class="check"><input type="checkbox" name="firstPaid">I received the first month's fee today</label>
    <label>Paid by<select name="method"><option>Cash</option><option>UPI</option></select></label>
    <button class="btn main">Add member</button></form>`);
  const form = $('form', dialog);
  form.joinDate.onchange = () => { if (form.joinDate.value) form.nextDue.value = nextMonth(form.joinDate.value); };
  onSubmit(form, async (data) => { await api('admin/members', 'POST', data); dialog.close(); toast('Member added'); render(); });
}

function payPopup(m) {
  popup(`Fee from ${esc(m.name)}`, `<form class="stack"><p>For due date <strong>${niceDate(m.nextDue)}</strong></p>
    ${field('Amount', 'amount', 'type="number" required min="1"', m.fee)}
    <label>Paid by<select name="method"><option>Cash</option><option>UPI</option></select></label>
    <button class="btn main">Confirm paid</button></form>`);
  onSubmit($('form', dialog), async (data) => {
    try { await api(`admin/members/${m.id}/pay`, 'POST', { ...data, dueDate: m.nextDue }); toast('Payment saved'); }
    finally { dialog.close(); render(); }
  });
}

async function detailPopup(id) {
  const { member: m, payments } = await api(`admin/members/${id}`);
  popup(esc(m.name), `<p class="muted small">Joined ${niceDate(m.joinDate)} · Next due ${niceDate(m.nextDue)}</p>
    <form class="stack">${field('Name', 'name', 'required', m.name)}${field('Phone number', 'phone', 'type="tel" required', m.phone)}
      ${field('Monthly fee', 'fee', 'type="number" required min="1"', m.fee)}${field('New password (leave empty to keep)', 'password', 'minlength="6" autocomplete="off"')}
      <label class="check"><input type="checkbox" name="active" ${m.active ? 'checked' : ''}>Active member (untick to remove)</label>
      <button class="btn main">Save</button></form>
    <h2>Payments</h2>${payments.map((p, i) => `<div class="row"><div class="info">${niceDate(p.dueDate)}<div class="muted small">Paid ${niceDate(p.paidOn)} by ${esc(p.method)}</div></div><strong>${money(p.amount)}</strong>${i === 0 ? `<button class="btn" data-undo="${p.id}">Undo</button>` : ''}</div>`).join('') || '<p class="muted">No payments yet.</p>'}`);
  onSubmit($('form', dialog), async (data) => { await api(`admin/members/${id}`, 'PUT', data); dialog.close(); toast('Saved'); render(); });
  const undo = $('[data-undo]', dialog);
  if (undo) undo.onclick = async () => {
    if (!confirm('Undo this payment?')) return;
    try { await api(`admin/payments/${undo.dataset.undo}`, 'DELETE'); toast('Payment removed'); dialog.close(); render(); } catch (err) { toast(err.message); }
  };
}

page.addEventListener('click', (e) => {
  const pay = e.target.closest('[data-pay]'), view = e.target.closest('[data-view]');
  if (pay) payPopup(admin.members.find((m) => m.id === Number(pay.dataset.pay)));
  if (view) detailPopup(view.dataset.view).catch((err) => toast(err.message));
});

/* ---------- Router ---------- */
async function render() {
  try {
    start ||= await api('start');
    let [route, tab] = location.hash.slice(1).split('/');
    if (start.needsSetup) route = 'login';
    if (route === 'app' && !start.user) route = 'login';
    if (route === 'login' && start.user) route = 'app';
    $('#topnav').innerHTML = start.user
      ? `<a class="btn" href="#home">Home</a> <a class="btn" href="#app">My page</a> <button class="btn" id="logout">Log out</button>`
      : '<a class="btn main" href="#login">Log in</a>';
    const out = $('#logout');
    if (out) out.onclick = async () => { await api('logout', 'POST'); start = null; admin = null; location.hash = 'home'; render(); };
    if (route === 'login') loginPage();
    else if (route === 'app') await (start.user.role === 'admin' ? adminPage(['members', 'complaints', 'gym'].includes(tab) ? tab : 'fees') : memberPage());
    else homePage();
  } catch (err) {
    if (start?.user || !start) page.innerHTML = `<div class="card">${esc(err.message)}</div>`;
    if (start && !start.user) render();
  }
}
addEventListener('hashchange', () => { dialog.close(); scrollTo(0, 0); render(); });
// refresh the data when the phone comes back to this tab (not while typing)
addEventListener('visibilitychange', () => { if (!document.hidden && !dialog.open && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { start = null; render(); } });
render();
