// Integration test: the account management subsystem against a real MySQL test database,
// driven over HTTP the way a browser would. Covers UC-08 and QR-03 / QAS-03.
// Needs TEST_DATABASE_URL pointing at a TEST database with the current schema (or the migration).
// Every account it creates starts with a random prefix and is deleted at the end.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {randomBytes} from 'node:crypto';
import {connect} from '../db.mjs';
import {AttemptLimiter, accountSessions} from '../account-auth.mjs';
import {accountRoutes} from '../accounts.mjs';
import {reviewRoutes} from '../reviews.mjs';

test('Account management over HTTP with a real MySQL database', async t => {
  if (!process.env.TEST_DATABASE_URL) throw Error('Set TEST_DATABASE_URL to a test database initialized with the team MySQL schema.');
  const db = connect(process.env.TEST_DATABASE_URL);
  const roomy = () => new AttemptLimiter(1000, 60_000);
  const signInLimiter = new AttemptLimiter(3, 60_000);
  const sessions = accountSessions(db, {signInLimiter, addressLimiter: roomy()});
  const routes = [accountRoutes(db, sessions, {registerLimiter: roomy(), passwordCheckLimiter: roomy()}), reviewRoutes(db, sessions)];
  const server = http.createServer(async (req, res) => {
    const reply = (status, data) => { res.writeHead(status, {'Content-Type': 'application/json'}); res.end(JSON.stringify(data)); };
    try {
      const url = new URL(req.url, 'http://localhost');
      for (const route of routes) if (await route(req, res, url, reply)) return;
      reply(404, {error: 'Page not found.'});
    } catch (e) { reply(e.status || 500, {error: e.status ? e.message : String(e), field: e.field}); }
  });
  await new Promise(resolve => server.listen(0, resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const prefix = 't' + randomBytes(4).toString('hex');
  const password = 'blue tiger lamp 42';

  // A tiny browser: keeps its own session cookie.
  function browser() {
    let cookie = '';
    return async (method, path, body) => {
      const response = await fetch(origin + path, {
        method, headers: {cookie, ...(body ? {'content-type': 'application/json'} : {})},
        ...(body ? {body: JSON.stringify(body)} : {})
      });
      const set = response.headers.get('set-cookie');
      if (set) cookie = /Max-Age=0/.test(set) ? '' : set.split(';')[0];
      return {status: response.status, ...(await response.json())};
    };
  }
  async function register(name, role = 'user') {
    const client = browser();
    const result = await client('POST', '/api/accounts', {username: `${prefix}_${name}`, email: `${prefix}.${name}@example.invalid`, password});
    assert.equal(result.status, 201, result.error);
    const [[{user_id: id}]] = await db.execute('SELECT user_id FROM Users WHERE username = ?', [`${prefix}_${name}`]);
    if (role !== 'user') await db.execute('UPDATE Users SET `role` = ? WHERE user_id = ?', [role, id]);
    return {client, id, username: `${prefix}_${name}`};
  }

  try {
    await t.test('UC-08 register signs the new account in; duplicates and bad input are refused', async () => {
      const {client, username} = await register('alpha');
      assert.equal((await client('GET', '/api/session')).viewer.username, username);
      const profile = await client('GET', '/api/account');
      assert.equal(profile.account.email, `${prefix}.alpha@example.invalid`);
      assert.equal(profile.account.role, 'user');
      assert.deepEqual(profile.events.map(e => e.type), ['registered']);
      const other = browser();
      const sameName = await other('POST', '/api/accounts', {username: username.toUpperCase(), email: `${prefix}x@example.invalid`, password});
      assert.equal(sameName.status, 409); assert.equal(sameName.field, 'username');
      const sameEmail = await other('POST', '/api/accounts', {username: `${prefix}_x`, email: `${prefix}.ALPHA@example.invalid`, password});
      assert.equal(sameEmail.status, 409); assert.equal(sameEmail.field, 'email');
      assert.equal((await other('POST', '/api/accounts', {username: `${prefix}_y`, email: 'bad', password})).status, 400);
      assert.equal((await other('GET', '/api/session')).viewer, null);
    });

    await t.test('UC-08 login with username or email; wrong passwords are throttled', async () => {
      const {username} = await register('beta');
      const client = browser();
      assert.equal((await client('POST', '/api/session', {login: username, password})).status, 200);
      assert.equal((await client('DELETE', '/api/session')).status, 200);
      assert.equal((await client('GET', '/api/session')).viewer, null);
      assert.equal((await client('POST', '/api/session', {login: `${prefix}.BETA@example.invalid`, password})).status, 200);
      // The old game-page endpoint still works.
      assert.equal((await browser()('POST', '/api/review-session', {username, password})).status, 200);
      const attacker = browser();
      const results = await Promise.all(Array.from({length: 6}, () =>
        attacker('POST', '/api/session', {login: username, password: 'nope'})));
      assert.deepEqual(results.map(result => result.status).sort(), [401, 401, 401, 429, 429, 429]);
      assert.equal((await attacker('POST', '/api/session', {login: username, password})).status, 429);
      signInLimiter.clear('login:' + username.toLowerCase());
    });

    await t.test('QR-03: anonymous and ordinary accounts cannot reach staff-only actions', async () => {
      const {client: user} = await register('gamma');
      const {id: targetId} = await register('delta');
      const anonymous = browser();
      const attempts = [
        ['GET', '/api/admin/users'], ['GET', `/api/admin/users/${targetId}/events`],
        ['PATCH', `/api/admin/users/${targetId}`, {status: 'suspended', reason: 'x'}],
        ['PATCH', `/api/admin/users/${targetId}`, {role: 'admin'}],
        ['POST', '/api/games/1/reports/1', {action: 'remove'}]
      ];
      let blocked = 0;
      for (const [method, path, body] of attempts) {
        const asAnonymous = await anonymous(method, path, body), asUser = await user(method, path, body);
        assert.equal(asAnonymous.status, 401, path); assert.equal(asUser.status, 403, path);
        blocked += 2;
      }
      assert.equal(blocked, attempts.length * 2);
      const [[row]] = await db.execute('SELECT `role`, account_status FROM Users WHERE user_id = ?', [targetId]);
      assert.deepEqual({...row}, {role: 'user', account_status: 'active'});
    });

    await t.test('Moderators suspend regular users only; suspension signs the account out and blocks sign-in', async () => {
      const {client: moderator} = await register('mod', 'moderator');
      const {client: victim, id: victimId, username: victimName} = await register('eps');
      const {id: otherModId} = await register('mod2', 'moderator');
      const list = await moderator('GET', `/api/admin/users?q=${prefix}`);
      assert.equal(list.status, 200);
      assert.ok(list.accounts.every(a => a.email === undefined), 'moderators do not see email addresses');
      assert.equal(list.accounts.find(a => a.id === victimId).canSetStatus, true);
      assert.equal(list.accounts.find(a => a.id === otherModId).canSetStatus, false);
      assert.equal((await moderator('PATCH', `/api/admin/users/${victimId}`, {status: 'suspended'})).status, 400, 'reason required');
      assert.equal((await moderator('PATCH', `/api/admin/users/${otherModId}`, {status: 'suspended', reason: 'x'})).status, 403);
      assert.equal((await moderator('PATCH', `/api/admin/users/${victimId}`, {role: 'moderator'})).status, 403);
      const suspended = await moderator('PATCH', `/api/admin/users/${victimId}`, {status: 'suspended', reason: 'Spam reviews'});
      assert.equal(suspended.status, 200, suspended.error);
      assert.equal((await victim('GET', '/api/session')).viewer, null, 'existing session ends immediately');
      assert.equal((await victim('GET', '/api/account')).status, 401);
      const retry = await browser()('POST', '/api/session', {login: victimName, password});
      assert.equal(retry.status, 403); assert.match(retry.error, /suspended: Spam reviews/);
      assert.equal((await browser()('POST', '/api/session', {login: victimName, password: 'wrong one'})).status, 401,
        'a wrong password does not reveal the suspension');
      assert.equal((await moderator('PATCH', `/api/admin/users/${victimId}`, {status: 'active'})).status, 200);
      assert.equal((await browser()('POST', '/api/session', {login: victimName, password})).status, 200);
      const history = await moderator('GET', `/api/admin/users/${victimId}/events`);
      assert.deepEqual(history.events.map(e => e.type), ['reactivated', 'suspended', 'registered']);
      assert.equal(history.events[1].actor, `${prefix}_mod`);
    });

    await t.test('Admins manage roles but not their own, and cannot suspend another admin', async () => {
      const {client: admin, id: adminId} = await register('adm', 'admin');
      const {id: otherAdminId} = await register('adm2', 'admin');
      const {client: promoted, id: promotedId} = await register('zeta');
      const list = await admin('GET', `/api/admin/users?q=${prefix}.zeta`);
      assert.equal(list.accounts.length, 1, 'admins can search by email'); assert.ok(list.accounts[0].email);
      assert.equal((await admin('PATCH', `/api/admin/users/${adminId}`, {role: 'user'})).status, 409);
      assert.equal((await admin('PATCH', `/api/admin/users/${otherAdminId}`, {status: 'suspended', reason: 'x'})).status, 403);
      assert.equal((await admin('PATCH', `/api/admin/users/${promotedId}`, {role: 'superuser'})).status, 400);
      assert.equal((await admin('PATCH', `/api/admin/users/${promotedId}`, {role: 'moderator'})).status, 200);
      assert.equal((await promoted('GET', '/api/session')).viewer.canModerate, true, 'role applies on the next request');
      assert.equal((await promoted('GET', '/api/admin/users')).status, 200);
      assert.equal((await admin('PATCH', `/api/admin/users/${promotedId}`, {role: 'user'})).status, 200);
      assert.equal((await promoted('GET', '/api/admin/users')).status, 403);
    });

    await t.test('Own account: email, password (other sessions signed out), session list, deletion', async () => {
      const {client: laptop, username, id} = await register('eta');
      const phone = browser();
      assert.equal((await phone('POST', '/api/session', {login: username, password})).status, 200);
      const sessionsSeen = (await laptop('GET', '/api/account')).sessions;
      assert.equal(sessionsSeen.length, 2); assert.equal(sessionsSeen.filter(s => s.current).length, 1);
      assert.ok(sessionsSeen.every(s => /^[a-f0-9]{16}$/.test(s.id) && !('hash' in s)));

      assert.equal((await laptop('PUT', '/api/account/email', {email: `${prefix}.new@example.invalid`, currentPassword: 'wrong'})).status, 403);
      assert.equal((await laptop('PUT', '/api/account/email', {email: `${prefix}.new@example.invalid`, currentPassword: password})).status, 200);
      const weak = await laptop('PUT', '/api/account/password', {currentPassword: password, newPassword: 'short'});
      assert.equal(weak.status, 400); assert.equal(weak.field, 'newPassword');
      const changed = await laptop('PUT', '/api/account/password', {currentPassword: password, newPassword: 'green river stone 7'});
      assert.equal(changed.status, 200); assert.match(changed.message, /Signed out 1 other session/);
      assert.equal((await phone('GET', '/api/session')).viewer, null);
      assert.equal((await browser()('POST', '/api/session', {login: username, password})).status, 401);
      assert.equal((await browser()('POST', '/api/session', {login: `${prefix}.new@example.invalid`, password: 'green river stone 7'})).status, 200);
      const remote = (await laptop('GET', '/api/account')).sessions.find(s => !s.current);
      assert.equal((await laptop('DELETE', '/api/account/sessions/' + remote.id)).status, 200);
      assert.equal((await laptop('GET', '/api/account')).sessions.length, 1);
      const types = (await laptop('GET', '/api/account')).events.map(e => e.type);
      for (const type of ['registered', 'email_changed', 'password_changed', 'sessions_revoked']) assert.ok(types.includes(type), type);

      assert.equal((await laptop('DELETE', '/api/account', {password: 'green river stone 7', confirm: 'wrong-name'})).status, 400);
      assert.equal((await laptop('DELETE', '/api/account', {password: 'green river stone 7', confirm: username})).status, 200);
      assert.equal((await laptop('GET', '/api/session')).viewer, null);
      const [[gone]] = await db.execute('SELECT COUNT(*) AS n FROM Users WHERE user_id = ?', [id]);
      assert.equal(Number(gone.n), 0);
    });

    await t.test('Two admins cannot demote each other at the same time', async () => {
      const left = await register('leftadm', 'admin');
      const right = await register('rightadm', 'admin');
      const outcomes = await Promise.all([
        left.client('PATCH', `/api/admin/users/${right.id}`, {role: 'user'}),
        right.client('PATCH', `/api/admin/users/${left.id}`, {role: 'user'})
      ]);
      assert.deepEqual(outcomes.map(result => result.status).sort(), [200, 403]);
    });
  } finally {
    await db.execute("DELETE FROM Users WHERE username LIKE CONCAT(?, '\\_%')", [prefix]);
    await new Promise(resolve => server.close(resolve));
    await db.end();
  }
});
