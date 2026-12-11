import {randomBytes, scrypt, timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';

const deriveKey = promisify(scrypt);
const sessionLifetime = 8 * 60 * 60;
const cookieName = 'review_session';

export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const key = await deriveKey(password, salt, 64);
  return `scrypt$${salt}$${key.toString('hex')}`;
}

export function reviewSessions(db) {
  const sessions = new Map();

  function token(req) {
    return req.headers.cookie?.match(/(?:^|;\s*)review_session=([a-f0-9]{64})(?:;|$)/)?.[1];
  }

  function setCookie(res, value, maxAge) {
    res.setHeader('Set-Cookie', `${cookieName}=${value}; Path=/api; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`);
  }

  return {
    async signIn(req, res, {username, password}) {
      if (typeof username !== 'string' || !username.trim() || username.length > 50 ||
          typeof password !== 'string' || !password || password.length > 1024) return false;
      const [[user]] = await db.execute('SELECT user_id, password_hash FROM Users WHERE username = ?', [username.trim()]);
      const stored = user?.password_hash.match(/^scrypt\$([a-f0-9]{32})\$([a-f0-9]{128})$/);
      const key = await deriveKey(password, stored?.[1] ?? '00000000000000000000000000000000', 64);
      if (!stored || !timingSafeEqual(key, Buffer.from(stored[2], 'hex'))) return false;

      const now = Date.now();
      for (const [id, session] of sessions) {
        if (session.expires <= now) sessions.delete(id);
      }
      sessions.delete(token(req));
      const id = randomBytes(32).toString('hex');
      sessions.set(id, {userId: user.user_id, expires: now + sessionLifetime * 1000});
      setCookie(res, id, sessionLifetime);
      return true;
    },

    signOut(req, res) {
      sessions.delete(token(req));
      setCookie(res, '', 0);
    },

    async getUser(req) {
      const session = sessions.get(token(req));
      if (!session || session.expires <= Date.now()) return null;
      const [[user]] = await db.execute('SELECT user_id AS id, username, `role` FROM Users WHERE user_id = ?', [session.userId]);
      return user ?? null;
    }
  };
}
