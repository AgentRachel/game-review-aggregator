// Internal account management subsystem (UC-08 Register/Login, Account / Authorization
// Service in P2 §6.3, ADR-03 server-side authorization for QAS-03 / QR-03).
import {
  AttemptLimiter, ROLES, STAFF_ROLES, hashPassword, logEvent, optionalReason,
  validateEmail, validatePassword, validateUsername, verifyPassword
} from './account-auth.mjs';
import {fail, inTransaction, parseId, readJson} from './http.mjs';
import {flaggedPages} from './social.mjs';

const ADMIN_PAGE_SIZE = 25;
const STATUSES = ['active', 'suspended'];

// Public view of who is signed in; the browser uses it to decide what to show.
export function viewerOf(user) {
  return user ? {
    username: user.username, role: user.role,
    canModerate: STAFF_ROLES.includes(user.role), isAdmin: user.role === 'admin'
  } : null;
}

export function accountRoutes(db, sessions, {
  registerLimiter = new AttemptLimiter(5, 60 * 60 * 1000),
  passwordCheckLimiter = new AttemptLimiter(5, 15 * 60 * 1000)
} = {}) {
  async function requireUser(req) {
    const user = await sessions.getUser(req);
    if (!user) fail(401, 'Sign in to continue.');
    return user;
  }

  async function requireStaff(req) {
    const user = await requireUser(req);
    if (!STAFF_ROLES.includes(user.role)) fail(403, 'Moderator or admin access required.');
    return user;
  }

  // Re-authentication for sensitive changes, throttled per account.
  async function confirmPassword(user, password, field = 'currentPassword') {
    const key = 'account:' + user.id;
    const finish = passwordCheckLimiter.reserve(key);
    let invalid = false;
    try {
      const [[row]] = await db.execute('SELECT password_hash FROM Users WHERE user_id = ?', [user.id]);
      if (typeof password !== 'string' || password.length > 1024 || !await verifyPassword(password, row?.password_hash)) {
        invalid = true;
        fail(403, 'Your current password is incorrect.', {field});
      }
      passwordCheckLimiter.clear(key);
      return row.password_hash;
    } finally {
      finish(invalid);
    }
  }

  async function lockConfirmedAccount(connection, user, confirmedHash) {
    const [[current]] = await connection.execute(
      'SELECT email, `role`, account_status AS status, password_hash FROM Users WHERE user_id = ? FOR UPDATE', [user.id]);
    if (!current || current.status !== 'active') fail(401, 'Sign in to continue.');
    if (current.password_hash !== confirmedHash) fail(409, 'Your password changed. Confirm your current password and try again.');
    return current;
  }

  function duplicate(error) {
    if (error.code !== 'ER_DUP_ENTRY') throw error;
    if (/uq_users_username/.test(error.message)) fail(409, 'That username is taken.', {field: 'username'});
    fail(409, 'An account with that email already exists.', {field: 'email'});
  }

  // ---------------------------------------------------------------
  // UC-08 Register
  // ---------------------------------------------------------------
  async function register(req, res) {
    const body = await readJson(req);
    const username = validateUsername(body.username);
    const email = validateEmail(body.email);
    const password = validatePassword(body.password, {username, email});
    const key = 'ip:' + (req.socket?.remoteAddress ?? 'unknown');
    registerLimiter.check(key);
    registerLimiter.record(key);
    const passwordHash = await hashPassword(password);
    await sessions.pruneExpired();
    const token = await inTransaction(db, async connection => {
      let userId;
      try {
        [{insertId: userId}] = await connection.execute(
          'INSERT INTO Users (username, email, password_hash, password_changed_at) VALUES (?, ?, ?, NOW())',
          [username, email, passwordHash]);
      } catch (error) { duplicate(error); }
      await logEvent(connection, userId, userId, 'registered');
      return sessions.create(req, userId, connection);
    });
    sessions.setSignedIn(res, token);
    return {message: `Welcome, ${username}! Your account is ready and you are signed in.`, viewer: viewerOf({username, role: 'user'})};
  }

  // ---------------------------------------------------------------
  // Own account (profile, email, password, sessions, deletion)
  // ---------------------------------------------------------------
  async function profile(user) {
    const [[[account]], [[counts]], [sessionRows], [events]] = await Promise.all([
      db.execute(
        `SELECT username, email, \`role\`, created_at AS createdAt, last_login_at AS lastLoginAt,
                password_changed_at AS passwordChangedAt
         FROM Users WHERE user_id = ?`, [user.id]),
      db.execute(
        `SELECT (SELECT COUNT(*) FROM Reviews WHERE user_id = ? AND is_published = TRUE) AS reviews,
                (SELECT COUNT(*) FROM Lists WHERE user_id = ?) AS lists,
                (SELECT COUNT(*) FROM Comments WHERE user_id = ?) AS comments`, [user.id, user.id, user.id]),
      db.execute(
        `SELECT session_hash AS hash, created_at AS createdAt, expires_at AS expiresAt, user_agent AS userAgent
         FROM UserSessions WHERE user_id = ? AND expires_at > NOW() ORDER BY created_at DESC`, [user.id]),
      db.execute(
        `SELECT e.event_type AS type, e.detail, e.created_at AS createdAt, a.username AS actor,
                e.actor_id <=> e.user_id AS bySelf
         FROM AccountEvents e LEFT JOIN Users a ON a.user_id = e.actor_id
         WHERE e.user_id = ? ORDER BY e.created_at DESC, e.event_id DESC LIMIT 15`, [user.id])
    ]);
    return {
      account: {...account, counts: {reviews: Number(counts.reviews), lists: Number(counts.lists), comments: Number(counts.comments)}},
      viewer: viewerOf(user),
      sessions: sessionRows.map(({hash, ...session}) => ({...session, id: hash.slice(0, 16), current: hash === user.sessionHash})),
      events: events.map(event => ({...event, bySelf: Boolean(event.bySelf), detail: event.type === 'signed_in' ? null : event.detail}))
    };
  }

  async function changeEmail(user, body) {
    const email = validateEmail(body.email);
    const confirmedHash = await confirmPassword(user, body.currentPassword);
    await inTransaction(db, async connection => {
      const current = await lockConfirmedAccount(connection, user, confirmedHash);
      if (email === current.email) fail(400, 'That is already your email address.', {field: 'email'});
      try {
        await connection.execute('UPDATE Users SET email = ? WHERE user_id = ?', [email, user.id]);
      } catch (error) { duplicate(error); }
      await logEvent(connection, user.id, user.id, 'email_changed');
    });
    return {message: 'Email updated.'};
  }

  async function changePassword(user, body) {
    const confirmedHash = await confirmPassword(user, body.currentPassword);
    const password = validatePassword(body.newPassword, user, 'newPassword');
    if (password === body.currentPassword) fail(400, 'Choose a password you are not already using.', {field: 'newPassword'});
    const passwordHash = await hashPassword(password);
    const signedOut = await inTransaction(db, async connection => {
      await lockConfirmedAccount(connection, user, confirmedHash);
      await connection.execute('UPDATE Users SET password_hash = ?, password_changed_at = NOW() WHERE user_id = ?',
        [passwordHash, user.id]);
      await logEvent(connection, user.id, user.id, 'password_changed');
      return sessions.revokeAll(user.id, connection, user.sessionHash);
    });
    return {message: 'Password changed.' + (signedOut ? ` Signed out ${signedOut} other session${signedOut === 1 ? '' : 's'}.` : '')};
  }

  async function revokeSessions(req, res, user, sessionId) {
    if (sessionId === undefined) {
      const count = await sessions.revokeAll(user.id, db, user.sessionHash);
      if (count) await logEvent(db, user.id, user.id, 'sessions_revoked', `${count} other session${count === 1 ? '' : 's'}`);
      return {message: count ? `Signed out ${count} other session${count === 1 ? '' : 's'}.` : 'No other sessions were signed in.'};
    }
    if (!/^[a-f0-9]{16}$/.test(sessionId)) fail(400, 'Invalid session.');
    if (user.sessionHash.startsWith(sessionId)) {
      await sessions.signOut(req, res);
      return {message: 'Signed out.', signedOut: true};
    }
    const [result] = await db.execute('DELETE FROM UserSessions WHERE user_id = ? AND LEFT(session_hash, 16) = ?', [user.id, sessionId]);
    if (!result.affectedRows) fail(404, 'Session not found.');
    await logEvent(db, user.id, user.id, 'sessions_revoked', '1 other session');
    return {message: 'Session signed out.'};
  }

  async function deleteAccount(req, res, user, body) {
    const confirmedHash = await confirmPassword(user, body.password, 'password');
    if (body.confirm !== user.username) fail(400, 'Type your username to confirm deletion.', {field: 'confirm'});
    await inTransaction(db, async connection => {
      const current = await lockConfirmedAccount(connection, user, confirmedHash);
      if (current.role === 'admin') {
        const [[{admins}]] = await connection.execute(
          "SELECT COUNT(*) AS admins FROM Users WHERE `role` = 'admin' AND account_status = 'active' FOR UPDATE");
        if (Number(admins) <= 1) fail(409, 'You are the only active admin. Make another account an admin before deleting yours.');
      }
      await connection.execute('DELETE FROM Users WHERE user_id = ?', [user.id]);
    });
    await sessions.signOut(req, res);
    return {message: 'Your account and everything you posted have been deleted.'};
  }

  // ---------------------------------------------------------------
  // Account administration (staff). Authorization is enforced here,
  // never in the browser (ADR-03).
  // ---------------------------------------------------------------
  async function listAccounts(staff, params) {
    const q = (params.get('q') ?? '').trim();
    if (q.length > 254) fail(400, 'Search must be 254 characters or fewer.');
    const role = params.get('role') || null, status = params.get('status') || null;
    if (role && !ROLES.includes(role)) fail(400, 'Invalid role filter.');
    if (status && !STATUSES.includes(status)) fail(400, 'Invalid status filter.');
    const page = params.get('page') || '1';
    if (!/^[1-9]\d{0,5}$/.test(page)) fail(400, 'Invalid page number.');
    const isAdmin = staff.role === 'admin';
    const where = [], args = [];
    if (q) {
      const like = '%' + q.replace(/[!%_]/g, '!$&') + '%';
      where.push(isAdmin ? "(username LIKE ? ESCAPE '!' OR email LIKE ? ESCAPE '!')" : "username LIKE ? ESCAPE '!'");
      args.push(like, ...(isAdmin ? [like] : []));
    }
    if (role) { where.push('`role` = ?'); args.push(role); }
    if (status) { where.push('account_status = ?'); args.push(status); }
    const [rows] = await db.execute(
      `SELECT user_id AS id, username, ${isAdmin ? 'email,' : ''} \`role\`, account_status AS status,
              status_reason AS statusReason, created_at AS createdAt, last_login_at AS lastLoginAt,
              (SELECT COUNT(*) FROM Reviews r WHERE r.user_id = u.user_id) AS reviews
       FROM Users u ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY username, user_id LIMIT ${ADMIN_PAGE_SIZE + 1} OFFSET ${(Number(page) - 1) * ADMIN_PAGE_SIZE}`, args);
    return {
      accounts: rows.slice(0, ADMIN_PAGE_SIZE).map(row => ({...row, reviews: Number(row.reviews), ...permissions(staff, row)})),
      page: Number(page), hasMore: rows.length > ADMIN_PAGE_SIZE, viewer: viewerOf(staff)
    };
  }

  // What the acting staff member may do to a target account.
  function permissions(staff, target) {
    const self = target.id === staff.id;
    const canSetStatus = !self && (staff.role === 'admin' ? target.role !== 'admin' : target.role === 'user');
    return {canSetStatus, canSetRole: !self && staff.role === 'admin'};
  }

  async function accountHistory(staff, targetId) {
    const [[target]] = await db.execute('SELECT user_id AS id, username FROM Users WHERE user_id = ?', [targetId]);
    if (!target) fail(404, 'Account not found.');
    const [events] = await db.execute(
      `SELECT e.event_type AS type, e.detail, e.created_at AS createdAt, a.username AS actor
       FROM AccountEvents e LEFT JOIN Users a ON a.user_id = e.actor_id
       WHERE e.user_id = ? AND e.event_type <> 'signed_in'
       ORDER BY e.created_at DESC, e.event_id DESC LIMIT 30`, [targetId]);
    return {username: target.username, events};
  }

  async function updateAccount(staff, targetId, body) {
    const wantsRole = body.role !== undefined, wantsStatus = body.status !== undefined;
    if (!wantsRole && !wantsStatus) fail(400, 'Choose a role or status to change.');
    if (wantsRole && !ROLES.includes(body.role)) fail(400, 'Choose user, moderator or admin.', {field: 'role'});
    if (wantsStatus && !STATUSES.includes(body.status)) fail(400, 'Choose active or suspended.', {field: 'status'});
    const reason = optionalReason(body.reason, wantsStatus && body.status === 'suspended');
    const changes = [];
    await inTransaction(db, async connection => {
      const [accounts] = await connection.execute(
        `SELECT user_id AS id, \`role\`, account_status AS status
         FROM Users WHERE user_id IN (?, ?) ORDER BY user_id FOR UPDATE`, [staff.id, targetId]);
      const actor = accounts.find(account => account.id === staff.id);
      if (!actor || actor.status !== 'active' || !STAFF_ROLES.includes(actor.role)) {
        fail(403, 'Moderator or admin access required.');
      }
      const target = accounts.find(account => account.id === targetId);
      if (!target) fail(404, 'Account not found.');
      if (target.id === staff.id) fail(409, 'You cannot change your own role or status.');
      if (wantsRole && body.role !== target.role) {
        if (actor.role !== 'admin') fail(403, 'Only admins can change roles.');
        await connection.execute('UPDATE Users SET `role` = ? WHERE user_id = ?', [body.role, target.id]);
        await logEvent(connection, target.id, staff.id, 'role_changed', `${target.role} → ${body.role}`);
        changes.push(`role is now ${body.role}`);
        target.role = body.role;
      }
      if (wantsStatus && body.status !== target.status) {
        if (!permissions(actor, target).canSetStatus) {
          fail(403, actor.role === 'admin' ? 'Remove the admin role before suspending this account.'
            : 'Moderators can only suspend or reactivate regular user accounts.');
        }
        await connection.execute('UPDATE Users SET account_status = ?, status_reason = ? WHERE user_id = ?',
          [body.status, body.status === 'suspended' ? reason : null, target.id]);
        if (body.status === 'suspended') await sessions.revokeAll(target.id, connection);
        await logEvent(connection, target.id, staff.id, body.status === 'suspended' ? 'suspended' : 'reactivated', reason);
        changes.push(body.status === 'suspended' ? 'suspended and signed out' : 'reactivated');
      }
    });
    return {message: changes.length ? 'Account updated: ' + changes.join(', ') + '.' : 'No changes were needed.'};
  }

  // ---------------------------------------------------------------
  // Router
  // ---------------------------------------------------------------
  const methods = (req, allowed) => { if (!allowed.includes(req.method)) fail(405, 'Use ' + allowed.join(' or ') + '.'); };

  return async function route(req, res, url, reply) {
    const path = url.pathname;
    // /api/review-session is kept so older copies of the game page keep working.
    if (path === '/api/session' || path === '/api/review-session') {
      methods(req, ['GET', 'POST', 'DELETE']);
      if (req.method === 'GET') reply(200, {viewer: viewerOf(await sessions.getUser(req))});
      else if (req.method === 'POST') {
        const user = await sessions.signIn(req, res, await readJson(req));
        reply(200, {message: `Signed in as ${user.username}.`, viewer: viewerOf(user)});
      }
      else { await sessions.signOut(req, res); reply(200, {message: 'Signed out.'}); }
      return true;
    }
    if (path === '/api/accounts') {
      methods(req, ['POST']);
      reply(201, await register(req, res));
      return true;
    }
    let match = path.match(/^\/api\/account(?:\/(email|password|sessions)(?:\/([^/]+))?)?$/);
    if (match) {
      const [, section, item] = match;
      if (item !== undefined && section !== 'sessions') fail(404, 'Page not found.');
      const user = await requireUser(req);
      if (!section) {
        methods(req, ['GET', 'DELETE']);
        reply(200, req.method === 'GET' ? await profile(user) : await deleteAccount(req, res, user, await readJson(req)));
      } else if (section === 'email') {
        methods(req, ['PUT']);
        reply(200, await changeEmail(user, await readJson(req)));
      } else if (section === 'password') {
        methods(req, ['PUT']);
        reply(200, await changePassword(user, await readJson(req)));
      } else {
        methods(req, ['DELETE']);
        reply(200, await revokeSessions(req, res, user, item));
      }
      return true;
    }
    if (path === '/api/admin/reports') {
      methods(req, ['GET']);
      await requireStaff(req);
      reply(200, {pages: await flaggedPages(db)});
      return true;
    }
    match = path.match(/^\/api\/admin\/users(?:\/([^/]+)(?:\/(events))?)?$/);
    if (match) {
      const staff = await requireStaff(req);
      const [, item, events] = match;
      if (!item) {
        methods(req, ['GET']);
        reply(200, await listAccounts(staff, url.searchParams));
      } else if (events) {
        methods(req, ['GET']);
        reply(200, await accountHistory(staff, parseId(item)));
      } else {
        methods(req, ['PATCH']);
        reply(200, await updateAccount(staff, parseId(item), await readJson(req)));
      }
      return true;
    }
    return false;
  };
}
