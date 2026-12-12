import {viewerOf} from './accounts.mjs';
import {fail, inTransaction, parseId, readJson, requiredText} from './http.mjs';
import {interact, moderateReport, pendingReports} from './social.mjs';

const pageSize = 24;

async function browseLists(db, user, rawPage) {
  if (!/^[1-9]\d{0,6}$/.test(rawPage)) fail(400, 'Invalid page number.');
  const page = Number(rawPage);
  const viewer = viewerOf(user);
  const [rows] = await db.execute(
    `SELECT l.list_id AS id, l.list_name AS name, u.username, l.is_public AS isPublic
     FROM Lists l JOIN Users u USING (user_id)
     WHERE l.is_public = TRUE OR l.user_id = ?
     ORDER BY l.created_at DESC, l.list_id DESC LIMIT ${pageSize + 1} OFFSET ${(page - 1) * pageSize}`, [user?.id ?? null]);
  const result = {lists: rows.slice(0, pageSize), page, hasMore: rows.length > pageSize, viewer};
  if (viewer?.canModerate) {
    [result.flaggedLists] = await db.execute(
      `SELECT l.list_id AS id, l.list_name AS name
       FROM Lists l WHERE l.is_public = TRUE AND EXISTS (
         SELECT 1 FROM Reports p LEFT JOIN Comments c ON c.comment_id = p.comment_id
         WHERE p.status = 'pending' AND COALESCE(p.list_id, c.list_id) = l.list_id
       ) ORDER BY l.list_name, l.list_id`);
  }
  return result;
}

async function listDetails(db, listId, user) {
  const viewer = viewerOf(user);
  const userId = user?.id ?? null;
  const [[list]] = await db.execute(
    `SELECT l.list_id AS id, l.list_name AS name, l.description, u.username, l.is_public AS isPublic,
            l.user_id = ? AS canAdd, (SELECT COUNT(*) FROM Likes WHERE list_id = l.list_id) AS likeCount,
            EXISTS (SELECT 1 FROM Likes WHERE list_id = l.list_id AND user_id = ?) AS liked
     FROM Lists l JOIN Users u USING (user_id)
     WHERE l.list_id = ? AND (l.is_public = TRUE OR l.user_id = ?)`, [userId, userId, listId, userId]);
  if (!list) fail(404, 'List not found.');
  const [[games], [comments]] = await Promise.all([
    db.execute(
      `SELECT g.game_id AS id, g.title FROM ListGames lg JOIN Games g USING (game_id)
       WHERE lg.list_id = ? ORDER BY lg.date_added, g.game_id`, [listId]),
    db.execute(
      `SELECT c.comment_id AS id, u.username, c.comment_text AS text
       FROM Comments c JOIN Users u USING (user_id)
       WHERE c.list_id = ? ORDER BY c.created_at, c.comment_id`, [listId])
  ]);
  const result = {list, games, comments, viewer};
  if (viewer?.canModerate && list.isPublic) result.reports = await pendingReports(db, 'list', listId);
  return result;
}

async function insertGame(connection, listId, gameId) {
  try {
    const [result] = await connection.execute(
      'INSERT INTO ListGames (list_id, game_id) SELECT ?, game_id FROM Games WHERE game_id = ?', [listId, gameId]);
    if (!result.affectedRows) fail(404, 'Game not found.');
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') fail(409, 'This game is already on the list.');
    throw error;
  }
}

async function createList(db, user, body) {
  const name = requiredText(body.name, 'List name', 100);
  if (body.gameId === undefined) fail(400, 'Select a game for the list.');
  const gameId = parseId(body.gameId);
  const id = await inTransaction(db, async connection => {
    const [{insertId}] = await connection.execute('INSERT INTO Lists (user_id, list_name) VALUES (?, ?)', [user.id, name]);
    await insertGame(connection, insertId, gameId);
    return insertId;
  });
  return {id, message: 'List created.'};
}

async function addGame(db, listId, user, {gameId}) {
  const id = parseId(gameId);
  await inTransaction(db, async connection => {
    const [[list]] = await connection.execute(
      'SELECT user_id AS ownerId, is_public AS isPublic FROM Lists WHERE list_id = ? FOR UPDATE', [listId]);
    if (!list || (!list.isPublic && list.ownerId !== user.id)) fail(404, 'List not found.');
    if (list.ownerId !== user.id) fail(403, 'Only the list owner can add games.');
    await insertGame(connection, listId, id);
  });
  return {message: 'Game added to the list.'};
}

export function listRoutes(db, sessions) {
  return async (req, res, url, reply) => {
    const match = url.pathname.match(/^\/api\/lists(?:\/([^/]+)(?:\/(games|likes|comments|reports)(?:\/([^/]+))?)?)?$/);
    if (!match) return false;
    const [, key, section, reportKey] = match;
    if (reportKey && section !== 'reports') fail(404, 'Page not found.');
    const id = key === undefined ? null : parseId(key);
    const user = await sessions.getUser(req);
    if (req.method === 'GET' && !section) {
      reply(200, id === null
        ? await browseLists(db, user, url.searchParams.get('page') ?? '1')
        : await listDetails(db, id, user));
    } else {
      if (req.method !== 'POST' || (id !== null && !section)) fail(405, section ? 'Use POST.' : 'Use GET or POST.');
      if (!user) fail(401, 'Sign in to continue.');
      if (reportKey && !viewerOf(user).canModerate) fail(403, 'Moderator access required.');
      const body = await readJson(req);
      if (id === null) reply(201, await createList(db, user, body));
      else if (section === 'games') reply(201, await addGame(db, id, user, body));
      else if (reportKey) reply(200, await moderateReport(db, 'list', id, parseId(reportKey), body));
      else reply(200, await interact(db, 'list', id, id, user.id, section, body));
    }
    return true;
  };
}
