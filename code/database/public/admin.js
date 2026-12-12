// Account administration for moderators and admins. The server decides what each
// staff member may do (ADR-03); this page only shows the controls it is told are allowed.
const el = id => document.getElementById(id);
const day = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium'});
const dateTime = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});
const EVENT_LABELS = {
  registered: 'Account created', password_changed: 'Password changed', email_changed: 'Email changed',
  sessions_revoked: 'Signed out other sessions', role_changed: 'Role changed', suspended: 'Suspended', reactivated: 'Reactivated'
};
let page = 1, timer, generation = 0, busy = false;

async function request(path, method = 'GET', body) {
  const response = await fetch(path, {
    method,
    ...(body === undefined ? {} : {headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)})
  });
  const data = await response.json().catch(() => ({error: 'The server sent an unexpected response.'}));
  if (!response.ok) throw Object.assign(new Error(data.error), {status: response.status});
  return data;
}

function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function change(control, id, body) {
  if (busy) return;
  busy = true;
  control.disabled = true;
  try {
    el('feedback').textContent = (await request('/api/admin/users/' + id, 'PATCH', body)).message;
    await render();
  } catch (error) {
    el('feedback').textContent = error.message;
    control.disabled = false;
  } finally {
    busy = false;
  }
}

function roleControl(account) {
  const label = element('label', 'Role');
  const select = document.createElement('select');
  for (const role of ['user', 'moderator', 'admin']) select.add(new Option(role[0].toUpperCase() + role.slice(1), role));
  select.value = account.role;
  const save = element('button', 'Save role');
  save.type = 'button';
  save.disabled = true;
  select.onchange = () => { save.disabled = select.value === account.role; };
  save.onclick = () => change(save, account.id, {role: select.value});
  label.append(select);
  const wrap = element('div', '', 'inline-form');
  wrap.append(label, save);
  return wrap;
}

function statusControl(account) {
  if (account.status === 'suspended') {
    const button = element('button', 'Reactivate');
    button.type = 'button';
    button.onclick = () => change(button, account.id, {status: 'active'});
    return button;
  }
  const panel = document.createElement('details');
  const form = document.createElement('form');
  form.className = 'stacked';
  const label = element('label', 'Reason (shown to the account holder)');
  const reason = document.createElement('textarea');
  Object.assign(reason, {required: true, maxLength: 500, rows: 2});
  label.append(reason);
  const send = element('button', 'Suspend and sign out', 'danger-button');
  form.append(label, send);
  form.onsubmit = event => {
    event.preventDefault();
    if (!reason.value.trim()) { el('feedback').textContent = 'Give a reason for the suspension.'; reason.focus(); return; }
    change(send, account.id, {status: 'suspended', reason: reason.value});
  };
  panel.append(element('summary', 'Suspend account'), form);
  return panel;
}

function historyControl(account) {
  const panel = document.createElement('details');
  const list = element('ul', '', 'plain-list');
  panel.append(element('summary', 'Account history'), list);
  panel.ontoggle = async () => {
    if (!panel.open || list.childElementCount) return;
    list.append(element('li', 'Loading…'));
    try {
      const {events} = await request(`/api/admin/users/${account.id}/events`);
      list.replaceChildren(...(events.length ? events.map(event => {
        const item = element('li', '');
        item.append(element('strong', (EVENT_LABELS[event.type] ?? event.type) + (event.detail ? ' — ' + event.detail : '')),
          element('span', ` · ${event.actor ?? 'system'} · ${dateTime.format(new Date(event.createdAt))}`));
        return item;
      }) : [element('li', 'No recorded changes.')]));
    } catch (error) {
      list.replaceChildren(element('li', error.message));
    }
  };
  return panel;
}

function card(account) {
  const node = document.createElement('article');
  node.className = 'review-card account-card' + (account.status === 'suspended' ? ' suspended' : '');
  const title = element('h2', account.username);
  title.append(element('span', ` ${account.role}${account.status === 'suspended' ? ' · suspended' : ''}`, 'badge'));
  node.append(title);
  if (account.email) node.append(element('p', account.email));
  node.append(element('p', `Joined ${day.format(new Date(account.createdAt))} · ` +
    (account.lastLoginAt ? `last sign-in ${day.format(new Date(account.lastLoginAt))}` : 'never signed in') +
    ` · ${account.reviews} ${account.reviews === 1 ? 'review' : 'reviews'}`));
  if (account.status === 'suspended' && account.statusReason) node.append(element('p', 'Reason: ' + account.statusReason, 'report-reason'));
  const controls = element('div', '', 'controls');
  if (account.canSetRole) controls.append(roleControl(account));
  if (account.canSetStatus) controls.append(statusControl(account));
  controls.append(historyControl(account));
  node.append(controls);
  return node;
}

async function render() {
  const current = ++generation;
  const params = new URLSearchParams({page: String(page)});
  for (const [key, value] of new FormData(el('filters'))) if (value) params.set(key, value);
  el('prev').disabled = el('next').disabled = true;
  try {
    const data = await request('/api/admin/users?' + params);
    if (current !== generation) return;
    el('scope').textContent = data.viewer.isAdmin
      ? 'As an admin you can change roles and suspend or reactivate any account except admins and your own.'
      : 'As a moderator you can suspend or reactivate regular user accounts. Only admins can change roles.';
    el('accounts').replaceChildren(...(data.accounts.length ? data.accounts.map(card) : [element('p', 'No matching accounts.')]));
    el('prev').disabled = page <= 1;
    el('next').disabled = !data.hasMore;
    el('admin').hidden = false;
    el('load-error').hidden = true;
  } catch (error) {
    if (current !== generation) return;
    el('load-error').textContent = error.status === 401 ? 'Sign in with a moderator or admin account to manage accounts.' : error.message;
    el('load-error').hidden = false;
    el('admin').hidden = error.status === 401 || error.status === 403;
  }
}

el('filters').oninput = () => { clearTimeout(timer); page = 1; timer = setTimeout(render, 200); };
el('filters').onsubmit = event => { event.preventDefault(); clearTimeout(timer); page = 1; render(); };
el('prev').onclick = () => { if (page > 1) { page--; render(); } };
el('next').onclick = () => { page++; render(); };

async function renderFlaggedPages() {
  try {
    const {pages} = await request('/api/admin/reports');
    el('flagged-pages').replaceChildren(...pages.map(({kind, id, title, reportCount}) => {
      const entry = document.createElement('li');
      const link = element('a', title);
      link.href = `./${kind === 'game' ? 'game' : 'lists'}.html?id=${id}#moderation`;
      const count = Number(reportCount);
      entry.append(link, ` · ${kind === 'game' ? 'Game' : 'List'} · ${count} pending ${count === 1 ? 'report' : 'reports'}`);
      return entry;
    }));
    el('moderation-status').textContent = pages.length ? '' : 'No flagged content.';
  } catch (error) {
    el('flagged-pages').replaceChildren();
    el('moderation-status').textContent = error.message;
  }
}

render();
window.addEventListener('pageshow', renderFlaggedPages);
