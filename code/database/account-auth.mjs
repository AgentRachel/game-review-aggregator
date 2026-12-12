// Account / Authorization Service (P2 §6.3): password hashing, input rules,
// sign-in throttling and server-side sessions stored in UserSessions.
import {createHash, randomBytes, scrypt, timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {fail, inTransaction} from './http.mjs';

const deriveKey = promisify(scrypt);
export const SESSION_SECONDS = 8 * 60 * 60;
export const COOKIE_NAME = 'gra_session';
export const ROLES = ['user', 'moderator', 'admin'];
export const STAFF_ROLES = ['moderator', 'admin'];
const HASH_FORMAT = /^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/;
const DUMMY_SALT = '0'.repeat(32);

// ---------------------------------------------------------------------
// Passwords
// ---------------------------------------------------------------------
export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const key = await deriveKey(password, salt, 64);
  return `scrypt$${salt}$${key.toString('hex')}`;
}

// Always runs one scrypt derivation so a missing account takes as long as a wrong password.
export async function verifyPassword(password, stored) {
  const parts = typeof stored === 'string' ? stored.match(HASH_FORMAT) : null;
  const key = await deriveKey(String(password), parts?.[1] ?? DUMMY_SALT, 64);
  return Boolean(parts) && timingSafeEqual(key, Buffer.from(parts[2], 'hex'));
}

// ---------------------------------------------------------------------
// Input rules
// ---------------------------------------------------------------------
const RESERVED_NAMES = new Set(['admin', 'administrator', 'moderator', 'mod', 'root', 'system', 'support',
  'staff', 'official', 'gamereviewaggregator', 'anonymous', 'deleted']);
const COMMON_PASSWORDS = new Set(['password', 'password1', 'password123', '12345678', '123456789', '1234567890',
  'qwerty123', 'qwertyuiop', '11111111', '00000000', 'iloveyou', 'abc12345', 'letmein1', 'welcome1',
  'gamer123', 'passw0rd', 'football', 'baseball', 'superman', 'trustno1', 'starwars', 'minecraft']);

export function validateUsername(value) {
  const username = typeof value === 'string' ? value.trim() : '';
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{2,29}$/.test(username)) {
    fail(400, 'Username must be 3 to 30 characters: letters, numbers, _ . or -, not starting with . or -.', {field: 'username'});
  }
  if (RESERVED_NAMES.has(username.toLowerCase().replace(/[_.-]/g, ''))) {
    fail(400, 'That username is reserved. Choose another.', {field: 'username'});
  }
  return username;
}

export function validateEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]{1,64}@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) {
    fail(400, 'Enter a valid email address.', {field: 'email'});
  }
  return email;
}

export function validatePassword(value, {username = '', email = ''} = {}, field = 'password') {
  if (typeof value !== 'string' || [...value].length < 8) fail(400, 'Password must be at least 8 characters.', {field});
  if (value.length > 1024) fail(400, 'Password must be 1024 characters or fewer.', {field});
  const lower = value.toLowerCase();
  if (COMMON_PASSWORDS.has(lower) || /^(.)\1+$/.test(value)) {
    fail(400, 'That password is too common. Choose a longer or less predictable one.', {field});
  }
  const local = email.split('@')[0].toLowerCase();
  if ((username.length >= 3 && lower.includes(username.toLowerCase())) || (local.length >= 3 && lower.includes(local))) {
    fail(400, 'Password must not contain your username or email.', {field});
  }
  return value;
}

export function optionalReason(value, required) {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (required && !reason) fail(400, 'Give a reason (shown to the account holder when they try to sign in).', {field: 'reason'});
  if (reason.length > 500) fail(400, 'Reason must be 500 characters or fewer.', {field: 'reason'});
  return reason || null;
}

// ---------------------------------------------------------------------
// Throttling (P1 risk R1: rate limiting). In memory, per process.
// ---------------------------------------------------------------------
export class AttemptLimiter {
  constructor(limit, windowMs, now = Date.now) {
    Object.assign(this, {limit, windowMs, now, hits: new Map()});
  }
  #recent(key) {
    const cutoff = this.now() - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter(hit => hit.time > cutoff);
    this.#save(key, list);
    return list;
  }
  #save(key, list) {
    if (list.length) this.hits.set(key, list); else this.hits.delete(key);
  }
  check(...keys) {
    for (const key of keys) {
      const list = this.#recent(key);
      if (list.length >= this.limit) {
        const wait = Math.ceil((list[0].time + this.windowMs - this.now()) / 60000);
        fail(429, `Too many attempts. Try again in ${wait} minute${wait === 1 ? '' : 's'}.`);
      }
    }
  }
  #record(hit, keys) {
    for (const key of keys) this.hits.set(key, [...this.#recent(key), hit]);
    if (this.hits.size > 10000) for (const key of [...this.hits.keys()].slice(0, 5000)) this.#recent(key);
  }
  record(...keys) { this.#record({time: this.now()}, keys); }
  clear(key) { this.#save(key, this.#recent(key).filter(hit => hit.pending)); }
  reserve(key) {
    this.check(key);
    const hit = {time: this.now(), pending: true};
    this.#record(hit, [key]);
    return failed => {
      hit.pending = false;
      if (!failed) this.#save(key, this.#recent(key).filter(entry => entry !== hit));
    };
  }
}

// ---------------------------------------------------------------------
// Account history
// ---------------------------------------------------------------------
export async function logEvent(db, userId, actorId, type, detail = null) {
  await db.execute('INSERT INTO AccountEvents (user_id, actor_id, event_type, detail) VALUES (?, ?, ?, ?)',
    [userId, actorId, type, detail === null ? null : String(detail).slice(0, 500)]);
}

// ---------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------
export const hashToken = token => createHash('sha256').update(token).digest('hex');
const clientAddress = req => req.socket?.remoteAddress ?? 'unknown';

export function accountSessions(db, {
  signInLimiter = new AttemptLimiter(5, 15 * 60 * 1000),
  addressLimiter = new AttemptLimiter(30, 15 * 60 * 1000)
} = {}) {
  function token(req) {
    return req.headers.cookie?.match(new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([a-f0-9]{64})(?:;|$)`))?.[1];
  }
  function setCookie(res, value, maxAge) {
    res.setHeader('Set-Cookie',
      `${COOKIE_NAME}=${value}; Path=/api; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`);
  }
  const currentHash = req => { const value = token(req); return value ? hashToken(value) : null; };

  const sessions = {
    currentHash,

    async pruneExpired() {
      await db.execute('DELETE FROM UserSessions WHERE expires_at <= NOW() LIMIT 500');
    },
    async create(req, userId, connection) {
      const previous = currentHash(req);
      if (previous) await connection.execute('DELETE FROM UserSessions WHERE session_hash = ?', [previous]);
      const value = randomBytes(32).toString('hex');
      const agent = String(req.headers['user-agent'] ?? '').slice(0, 255) || null;
      await connection.execute(
        'INSERT INTO UserSessions (session_hash, user_id, expires_at, user_agent) VALUES (?, ?, NOW() + INTERVAL ? SECOND, ?)',
        [hashToken(value), userId, SESSION_SECONDS, agent]);
      await connection.execute('UPDATE Users SET last_login_at = NOW() WHERE user_id = ?', [userId]);
      return value;
    },
    setSignedIn(res, value) {
      setCookie(res, value, SESSION_SECONDS);
    },

    // UC-08 Login: accepts a username or an email address.
    async signIn(req, res, body) {
      const login = typeof (body.login ?? body.username) === 'string' ? (body.login ?? body.username).trim() : '';
      const password = body.password;
      if (!login || login.length > 254 || typeof password !== 'string' || !password || password.length > 1024) {
        fail(400, 'Enter your username or email and your password.');
      }
      const loginKey = 'login:' + login.toLowerCase(), addressKey = 'ip:' + clientAddress(req);
      addressLimiter.check(addressKey);
      const finishLogin = signInLimiter.reserve(loginKey);
      const finishAddress = addressLimiter.reserve(addressKey);
      const column = login.includes('@') ? 'email' : 'username';
      const identifier = column === 'email' ? login.toLowerCase() : login;
      let invalid = false;
      try {
        const [[user]] = await db.execute(
          `SELECT user_id AS id, password_hash FROM Users WHERE ${column} = ?`, [identifier]);
        if (!await verifyPassword(password, user?.password_hash)) {
          invalid = true;
          fail(401, 'Invalid username, email or password.');
        }
        await sessions.pruneExpired();
        const {value, current} = await inTransaction(db, async connection => {
          const [[current]] = await connection.execute(
            `SELECT user_id AS id, username, \`role\`, password_hash, account_status AS status, status_reason AS reason
             FROM Users WHERE user_id = ? AND ${column} = ? FOR UPDATE`, [user.id, identifier]);
          if (!current || current.password_hash !== user.password_hash) fail(401, 'Invalid username, email or password.');
          if (current.status !== 'active') {
            const reason = current.reason ? ': ' + current.reason.replace(/[\s.!?]*$/, '') + '.' : '.';
            fail(403, 'This account is suspended' + reason + ' Contact a site administrator if you think this is a mistake.');
          }
          const value = await sessions.create(req, current.id, connection);
          await logEvent(connection, current.id, current.id, 'signed_in', req.headers['user-agent'] ?? null);
          return {value, current};
        });
        sessions.setSignedIn(res, value);
        signInLimiter.clear(loginKey);
        return {id: current.id, username: current.username, role: current.role};
      } finally {
        finishLogin(invalid);
        finishAddress(invalid);
      }
    },

    async signOut(req, res) {
      const hash = currentHash(req);
      if (hash) await db.execute('DELETE FROM UserSessions WHERE session_hash = ?', [hash]);
      setCookie(res, '', 0);
    },

    // Returns the signed-in, active account, or null. Suspension takes effect on the next request.
    async getUser(req) {
      const hash = currentHash(req);
      if (!hash) return null;
      const [[user]] = await db.execute(
        `SELECT u.user_id AS id, u.username, u.email, u.\`role\`
         FROM UserSessions s JOIN Users u USING (user_id)
         WHERE s.session_hash = ? AND s.expires_at > NOW() AND u.account_status = 'active'`, [hash]);
      return user ? {...user, sessionHash: hash} : null;
    },

    async revokeAll(userId, connection = db, exceptHash = null) {
      const [result] = await connection.execute(
        'DELETE FROM UserSessions WHERE user_id = ? AND session_hash <> ?', [userId, exceptHash ?? '']);
      return result.affectedRows;
    }
  };
  return sessions;
}
