const el = id => document.getElementById(id);
const dateTime = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});
const day = new Intl.DateTimeFormat(undefined, {dateStyle: 'long'});
const EVENT_LABELS = {
  registered: 'Account created', signed_in: 'Signed in', password_changed: 'Password changed',
  email_changed: 'Email changed', sessions_revoked: 'Signed out other sessions', role_changed: 'Role changed',
  suspended: 'Account suspended', reactivated: 'Account reactivated'
};
let busy = false;

async function request(path, method = 'GET', body) {
  const response = await fetch(path, {
    method,
    ...(body === undefined ? {} : {headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)})
  });
  const data = await response.json().catch(() => ({error: 'The server sent an unexpected response.'}));
  if (!response.ok) throw Object.assign(new Error(data.error), {field: data.field, status: response.status});
  return data;
}

function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

// Only follow same-site relative paths after sign-in.
function nextPage() {
  const next = new URLSearchParams(location.search).get('next');
  if (!next?.startsWith('/')) return null;
  try {
    const url = new URL(next, location.origin);
    return url.origin === location.origin ? url.href : null;
  } catch {
    return null;
  }
}

function clearInvalid(form) {
  for (const input of form.querySelectorAll('[aria-invalid]')) input.removeAttribute('aria-invalid');
}

// Runs one action at a time; shows the server's message and marks the field it names.
async function submit(form, feedback, run) {
  if (busy) return;
  busy = true;
  const button = form.querySelector('button:not([type=button])') ?? form;
  button.disabled = true;
  clearInvalid(form);
  try {
    const result = await run(Object.fromEntries(new FormData(form)));
    feedback.textContent = result?.message ?? '';
    return result;
  } catch (error) {
    feedback.textContent = error.message;
    const field = error.field && form.elements[error.field];
    if (field) { field.setAttribute('aria-invalid', 'true'); field.focus(); }
  } finally {
    button.disabled = false;
    busy = false;
  }
}

function fieldError(field, message) {
  throw Object.assign(new Error(message), {field});
}

function requireFilled(form, data) {
  for (const input of form.querySelectorAll('input[required]')) {
    if (!data[input.name]) fieldError(input.name, input.closest('label').firstChild.textContent.trim() + ' is required.');
  }
}

// ---------------------------------------------------------------
// Signed out: UC-08 Register/Login
// ---------------------------------------------------------------
function showTab(name) {
  for (const tab of ['sign-in', 'register']) {
    el(tab).hidden = tab !== name;
    el('tab-' + tab).setAttribute('aria-selected', String(tab === name));
  }
  el('auth-feedback').textContent = '';
  el(name).querySelector('input').focus();
}
el('tab-sign-in').onclick = () => showTab('sign-in');
el('tab-register').onclick = () => showTab('register');

async function afterAuth(result) {
  if (!result) return;
  const next = nextPage();
  if (next) { location.assign(next); return; }
  window.refreshNav?.();
  await load();
  el('account-feedback').textContent = result.message;
}

el('sign-in').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  afterAuth(await submit(form, el('auth-feedback'), data => {
    requireFilled(form, data);
    return request('/api/session', 'POST', {login: data.login, password: data.password});
  }));
};

el('register').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  afterAuth(await submit(form, el('auth-feedback'), data => {
    requireFilled(form, data);
    if (data.password !== data.confirm) fieldError('confirm', 'Passwords do not match.');
    return request('/api/accounts', 'POST', {username: data.username, email: data.email, password: data.password});
  }));
};

// ---------------------------------------------------------------
// Signed in: profile and self-service management
// ---------------------------------------------------------------
function describeAgent(agent) {
  if (!agent) return 'Unknown device';
  const browser = /Edg\//.test(agent) ? 'Edge' : /OPR\//.test(agent) ? 'Opera' : /Firefox\//.test(agent) ? 'Firefox'
    : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : agent.split(/[\s/]/)[0];
  const system = /Windows/.test(agent) ? 'Windows' : /Android/.test(agent) ? 'Android' : /iPhone|iPad/.test(agent) ? 'iOS'
    : /Mac OS X/.test(agent) ? 'macOS' : /Linux/.test(agent) ? 'Linux' : '';
  return system ? `${browser} on ${system}` : browser;
}

function renderProfile({account, sessions, events}) {
  const facts = [
    ['Username', account.username], ['Email', account.email], ['Role', account.role],
    ['Member since', day.format(new Date(account.createdAt))],
    ['Published reviews', account.counts.reviews], ['Lists', account.counts.lists], ['Comments', account.counts.comments],
    ['Password last changed', account.passwordChangedAt ? dateTime.format(new Date(account.passwordChangedAt)) : 'Not recorded']
  ];
  el('profile').replaceChildren(...facts.flatMap(([key, value]) => [element('dt', key), element('dd', String(value))]));
  el('change-password').elements.username.value = account.username;

  el('sessions').replaceChildren(...sessions.map(session => {
    const item = document.createElement('li');
    item.append(element('strong', describeAgent(session.userAgent) + (session.current ? ' (this browser)' : '')),
      element('span', ` · signed in ${dateTime.format(new Date(session.createdAt))}, expires ${dateTime.format(new Date(session.expiresAt))}`));
    const button = element('button', session.current ? 'Sign out' : 'Sign out this session');
    button.type = 'button';
    button.onclick = () => action(button, () => request('/api/account/sessions/' + session.id, 'DELETE'));
    item.append(button);
    return item;
  }));
  el('revoke-others').hidden = sessions.length < 2;

  el('events').replaceChildren(...(events.length ? events.map(event => {
    const by = event.bySelf ? '' : event.actor ? ` by ${event.actor}` : ' by a site administrator';
    const text = `${EVENT_LABELS[event.type] ?? event.type}${by}${event.detail ? ' — ' + event.detail : ''}`;
    const item = element('li', '');
    item.append(element('strong', text), element('span', ' · ' + dateTime.format(new Date(event.createdAt))));
    return item;
  }) : [element('li', 'No activity yet.')]));
}

async function action(control, run) {
  if (busy) return;
  busy = true;
  control.disabled = true;
  try {
    const result = await run();
    if (result.signedOut) { window.refreshNav?.(); await load(); el('auth-feedback').textContent = result.message; return; }
    el('account-feedback').textContent = result.message;
    await load();
  } catch (error) {
    el('account-feedback').textContent = error.message;
    if (error.status === 401) await load();
  } finally {
    control.disabled = false;
    busy = false;
  }
}

el('sign-out').onclick = event => action(event.currentTarget, async () => {
  const result = await request('/api/session', 'DELETE');
  return {...result, signedOut: true};
});
el('revoke-others').onclick = event => action(event.currentTarget, () => request('/api/account/sessions', 'DELETE'));

el('change-email').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  if (await submit(form, el('account-feedback'), data => {
    requireFilled(form, data);
    return request('/api/account/email', 'PUT', {email: data.email, currentPassword: data.currentPassword});
  })) { form.reset(); await refreshQuietly(); }
};

el('change-password').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  if (await submit(form, el('account-feedback'), data => {
    requireFilled(form, data);
    if (data.newPassword !== data.confirm) fieldError('confirm', 'New passwords do not match.');
    return request('/api/account/password', 'PUT', {currentPassword: data.currentPassword, newPassword: data.newPassword});
  })) { form.reset(); await refreshQuietly(); }
};

el('delete-account').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const result = await submit(form, el('account-feedback'), data => {
    requireFilled(form, data);
    return request('/api/account', 'DELETE', {password: data.password, confirm: data.confirm.trim()});
  });
  if (result) {
    form.reset();
    window.refreshNav?.();
    await load();
    el('auth-feedback').textContent = result.message;
  }
};

async function refreshQuietly() {
  const message = el('account-feedback').textContent;
  await load();
  el('account-feedback').textContent = message;
}

async function load() {
  try {
    const {viewer} = await request('/api/session');
    el('signed-out').hidden = Boolean(viewer);
    el('signed-in').hidden = !viewer;
    el('auth-feedback').textContent = el('account-feedback').textContent = '';
    if (viewer) {
      document.title = 'Your account · Game Review Aggregator';
      renderProfile(await request('/api/account'));
    } else {
      document.title = 'Sign in · Game Review Aggregator';
      if (new URLSearchParams(location.search).get('mode') === 'register') showTab('register');
    }
    el('load-error').hidden = true;
  } catch (error) {
    el('load-error').textContent = error.message;
    el('load-error').hidden = false;
  }
}

load();
