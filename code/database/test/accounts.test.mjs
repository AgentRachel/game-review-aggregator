// Unit tests for the account management rules (no database needed).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AttemptLimiter, accountSessions, hashPassword, optionalReason, validateEmail, validatePassword, validateUsername, verifyPassword
} from '../account-auth.mjs';
import {viewerOf} from '../accounts.mjs';

const rejects = (run, field) => assert.throws(run, error => error.status === 400 && (!field || error.field === field));

test('Usernames: 3-30 safe characters, trimmed, reserved staff-like names refused', () => {
  assert.equal(validateUsername('  Pixel_Knight.99 '), 'Pixel_Knight.99');
  assert.equal(validateUsername('abc'), 'abc');
  assert.equal(validateUsername('a'.repeat(30)), 'a'.repeat(30));
  for (const bad of ['ab', 'a'.repeat(31), '.dot', '-dash', 'has space', 'at@sign', 'emoji🎮', '', null, 42]) {
    rejects(() => validateUsername(bad), 'username');
  }
  for (const reserved of ['admin', 'Administrator', 'mod_erator', 'ROOT', 'support']) rejects(() => validateUsername(reserved), 'username');
});

test('Emails are trimmed, lower-cased and must look like an address', () => {
  assert.equal(validateEmail(' Player.One@Example.COM '), 'player.one@example.com');
  for (const bad of ['no-at-sign', 'a@b', 'a@@b.com', 'a b@c.com', '@example.com', 'x@' + 'a'.repeat(250) + '.com', undefined]) {
    rejects(() => validateEmail(bad), 'email');
  }
});

test('Passwords: length bounds, common and repeated passwords, no username or email inside', () => {
  assert.equal(validatePassword('blue tiger lamp'), 'blue tiger lamp');
  assert.equal(validatePassword('8 chars!'), '8 chars!');
  rejects(() => validatePassword('7 chars'), 'password');
  rejects(() => validatePassword('x'.repeat(1025)), 'password');
  rejects(() => validatePassword('Password123'), 'password');
  rejects(() => validatePassword('zzzzzzzzzz'), 'password');
  rejects(() => validatePassword('i am Pixel_Knight!', {username: 'pixel_knight'}), 'password');
  rejects(() => validatePassword('sam.lee2026!', {email: 'sam.lee@example.com'}), 'password');
  rejects(() => validatePassword('short', {}, 'newPassword'), 'newPassword');
});

test('Suspension reasons are required when asked for and capped at 500 characters', () => {
  assert.equal(optionalReason('  spam  ', true), 'spam');
  assert.equal(optionalReason(undefined, false), null);
  rejects(() => optionalReason('   ', true), 'reason');
  rejects(() => optionalReason('x'.repeat(501), false), 'reason');
});

test('Password hashes use a fresh salt and verify only the right password', async () => {
  const first = await hashPassword('blue tiger lamp');
  const second = await hashPassword('blue tiger lamp');
  assert.match(first, /^scrypt\$[a-f0-9]{32}\$[a-f0-9]{128}$/);
  assert.notEqual(first, second);
  assert.equal(await verifyPassword('blue tiger lamp', first), true);
  assert.equal(await verifyPassword('blue tiger lamp ', first), false);
  assert.equal(await verifyPassword('anything', undefined), false);
  assert.equal(await verifyPassword('anything', 'test_hash_alice'), false);
});

test('Attempt limiter blocks after the limit inside the window and recovers after it', () => {
  let now = 0;
  const limiter = new AttemptLimiter(3, 60_000, () => now);
  limiter.record('k'); limiter.record('k'); limiter.check('k');
  limiter.record('k');
  assert.throws(() => limiter.check('k'), error => error.status === 429 && /1 minute/.test(error.message));
  limiter.check('other');
  now = 60_001;
  limiter.check('k');
  limiter.record('k'); limiter.record('k'); limiter.record('k');
  limiter.clear('k');
  limiter.check('k');
});

test('Viewer summary exposes staff flags without private fields', () => {
  assert.equal(viewerOf(null), null);
  assert.deepEqual(viewerOf({id: 1, username: 'm', email: 'm@x.io', role: 'moderator', sessionHash: 'h'}),
    {username: 'm', role: 'moderator', canModerate: true, isAdmin: false});
  assert.deepEqual(viewerOf({username: 'a', role: 'admin'}), {username: 'a', role: 'admin', canModerate: true, isAdmin: true});
  assert.equal(viewerOf({username: 'u', role: 'user'}).canModerate, false);
});

test('Sign-in rejects a password replaced before the session transaction', async () => {
  const oldHash = await hashPassword('old fixture password');
  const newHash = await hashPassword('new fixture password');
  const db = {
    async execute() { return [[{id: 1, password_hash: oldHash}]]; },
    async getConnection() {
      return {
        async beginTransaction() {},
        async execute(sql) {
          assert.match(sql, /FOR UPDATE/);
          return [[{id: 1, password_hash: newHash}]];
        },
        async rollback() {},
        release() {}
      };
    }
  };
  const sessions = accountSessions(db);
  const req = {headers: {}};
  const res = {setHeader() { assert.fail('An obsolete password must not issue a cookie.'); }};
  await assert.rejects(sessions.signIn(req, res, {login: 'tester', password: 'old fixture password'}),
    error => error.status === 401);
});
