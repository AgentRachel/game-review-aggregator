const sorts = {
  popular: 'likeCount DESC, r.created_at DESC, r.review_id DESC',
  recent: 'r.created_at DESC, r.review_id DESC'
};
const statuses = ['Not Played', 'Playing', 'Played'];
const moderators = ['moderator', 'admin'];

function fail(status, message) {
  throw Object.assign(new Error(message), {status});
}

async function readJson(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
    fail(415, 'Send a JSON request.');
  }
  const chunks = [];
  let size = 0;
  // Keep the connection open so oversized requests still receive a JSON error.
  for await (const chunk of req.iterator({destroyOnReturn: false})) {
    size += chunk.length;
    if (size > 32768) {
      req.resume();
      fail(413, 'Request is too large.');
    }
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { fail(400, 'Invalid JSON.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Expected a JSON object.');
  return body;
}

function requiredText(value, label, maxLength) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean || clean.length > maxLength) fail(400, `${label} must be 1 to ${maxLength} characters.`);
  return clean;
}

async function gameDetails(db, gameId) {
  const [[game]] = await db.execute(
    `SELECT g.game_id AS id, g.title, g.description, g.image_url, g.developer, g.publisher,
            DATE_FORMAT(g.release_date, '%Y-%m-%d') AS releaseDate,
            a.avg_user_rating AS rating, a.user_review_count AS reviews
     FROM Games g JOIN GameAggregateRatings a USING (game_id) WHERE g.game_id = ?`, [gameId]);
  if (!game) fail(404, 'Game not found.');
  return game;
}

async function gameReviews(db, gameId, sort, user) {
  const [reviews] = await db.execute(
    `SELECT r.review_id AS id, u.username, r.rating, r.review_text AS text, r.created_at AS createdAt,
            (SELECT COUNT(*) FROM Likes l WHERE l.review_id = r.review_id) AS likeCount,
            EXISTS (SELECT 1 FROM Likes l WHERE l.review_id = r.review_id AND l.user_id = ?) AS liked
     FROM Reviews r JOIN Users u USING (user_id)
     WHERE r.game_id = ? AND r.is_published = TRUE ORDER BY ${sorts[sort]}`, [user?.id ?? null, gameId]);
  const [comments] = await db.execute(
    `SELECT c.comment_id AS id, c.review_id AS reviewId, u.username, c.comment_text AS text, c.created_at AS createdAt
     FROM Comments c JOIN Users u USING (user_id) JOIN Reviews r USING (review_id)
     WHERE r.game_id = ? AND r.is_published = TRUE ORDER BY c.created_at, c.comment_id`, [gameId]);
  const byId = new Map(reviews.map(review => [review.id, Object.assign(review, {comments: []})]));
  for (const comment of comments) byId.get(comment.reviewId)?.comments.push(comment);
  return reviews;
}

const reportTargets = `FROM Reports p
  LEFT JOIN Comments c ON c.comment_id = p.comment_id
  JOIN Reviews r ON r.review_id = COALESCE(p.review_id, c.review_id)`;
const pendingForGame = "WHERE r.game_id = ? AND r.is_published = TRUE AND p.status = 'pending'";

async function getPage(db, gameId, sort, user) {
  if (!Object.hasOwn(sorts, sort)) fail(400, 'Invalid review sort.');
  const game = await gameDetails(db, gameId);
  const viewer = user ? {username: user.username, canModerate: moderators.includes(user.role)} : null;
  const reviews = await gameReviews(db, gameId, sort, user);
  const page = {game, reviews, viewer};
  if (user) {
    const [[[playthrough]], [[ownReview]]] = await Promise.all([
      db.execute('SELECT status FROM UserGameStatus WHERE game_id = ? AND user_id = ?', [gameId, user.id]),
      db.execute('SELECT review_id FROM Reviews WHERE game_id = ? AND user_id = ?', [gameId, user.id])
    ]);
    page.playthrough = playthrough?.status ?? 'Not Played';
    page.hasReview = Boolean(ownReview);
  }
  if (viewer?.canModerate) {
    [page.reports] = await db.execute(
      `SELECT p.report_id AS id, p.reason, r.review_id AS reviewId, c.comment_id AS commentId,
              CASE WHEN c.comment_id IS NULL THEN r.review_text ELSE c.comment_text END AS text,
              CASE WHEN p.review_id IS NULL THEN 1 ELSE (
                SELECT COUNT(DISTINCT other.reporter_id) FROM Reports other
                WHERE other.review_id = p.review_id AND other.status = 'pending'
              ) END AS reporterCount
       ${reportTargets} ${pendingForGame}
       ORDER BY reporterCount DESC, p.created_at, p.report_id`, [gameId]);
  }
  return page;
}

async function logPlaythrough(db, gameId, userId, {status}) {
  if (!statuses.includes(status)) fail(400, 'Choose a valid playthrough status.');
  await db.execute(
    `INSERT INTO UserGameStatus (game_id, user_id, status) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE status = ?`, [gameId, userId, status, status]);
  return {message: status === 'Not Played' ? "Can't create review until you log Playing or Played." : 'Playthrough saved.'};
}

async function createReview(db, gameId, userId, {rating, text}) {
  if (typeof rating !== 'number' || rating < 0 || rating > 10 || !Number.isInteger(rating * 10)) {
    fail(400, 'Enter a rating from 0 to 10 with at most one decimal place.');
  }
  const review = requiredText(text, 'Review', 4000);
  try {
    const [result] = await db.execute(
      `INSERT INTO Reviews (game_id, user_id, rating, review_text)
       SELECT game_id, user_id, ?, ? FROM UserGameStatus
       WHERE game_id = ? AND user_id = ? AND status IN ('Playing', 'Played')`,
      [rating, review, gameId, userId]);
    if (!result.affectedRows) fail(409, "Can't create review until you log Playing or Played.");
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') fail(409, 'You already have a review for this game.');
    throw error;
  }
  return {message: 'Review created.'};
}

async function reviewAction(db, gameId, reviewId, userId, action, body) {
  const published = 'WHERE r.game_id = ? AND r.review_id = ? AND r.is_published = TRUE';
  const args = [gameId, reviewId];
  if (action === 'likes') {
    try {
      const [result] = await db.execute(
        `INSERT INTO Likes (user_id, review_id) SELECT ?, r.review_id FROM Reviews r ${published}`, [userId, ...args]);
      if (result.affectedRows) return {message: 'Review liked.'};
    } catch (error) {
      if (error.code !== 'ER_DUP_ENTRY') throw error;
      return {message: 'Review liked.'};
    }
  } else if (action === 'comments') {
    const comment = requiredText(body.text, 'Comment', 2000);
    const [result] = await db.execute(
      `INSERT INTO Comments (user_id, review_id, comment_text)
       SELECT ?, r.review_id, ? FROM Reviews r ${published}`, [userId, comment, ...args]);
    if (result.affectedRows) return {message: 'Comment posted.'};
  } else if (body.commentId === undefined) {
    return reportReview(db, gameId, reviewId, userId, requiredText(body.reason, 'Reason', 1000));
  } else {
    const reason = requiredText(body.reason, 'Reason', 1000);
    const [result] = await db.execute(
      `INSERT INTO Reports (reporter_id, comment_id, reason)
       SELECT ?, c.comment_id, ? FROM Reviews r JOIN Comments c USING (review_id)
       ${published} AND c.comment_id = ?`, [userId, reason, ...args, parseId(body.commentId)]);
    if (result.affectedRows) return {message: 'Report submitted.'};
  }
  fail(404, 'Published review or comment not found.');
}

async function inTransaction(db, work) {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    await work(connection);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function lockPublishedReview(connection, gameId, reviewId) {
  const [[review]] = await connection.execute(
    `SELECT review_id FROM Reviews
     WHERE review_id = ? AND game_id = ? AND is_published = TRUE FOR UPDATE`, [reviewId, gameId]);
  return Boolean(review);
}

async function reportReview(db, gameId, reviewId, userId, reason) {
  await inTransaction(db, async connection => {
    // Serialize submissions and moderator decisions on the same review.
    if (!await lockPublishedReview(connection, gameId, reviewId)) fail(404, 'Published review not found.');
    const [[existing]] = await connection.execute(
      'SELECT report_id FROM Reports WHERE review_id = ? AND reporter_id = ? LIMIT 1', [reviewId, userId]);
    if (existing) fail(409, 'You already reported this review.');
    await connection.execute(
      'INSERT INTO Reports (reporter_id, review_id, reason) VALUES (?, ?, ?)', [userId, reviewId, reason]);
  });
  return {message: 'Report submitted.'};
}

async function moderate(db, gameId, reportId, {action}) {
  if (action !== 'dismiss' && action !== 'remove') fail(400, 'Choose Dismiss or Remove.');
  await inTransaction(db, async connection => {
    const [[target]] = await connection.execute(
      `SELECT r.review_id AS reviewId
       ${reportTargets} ${pendingForGame} AND p.report_id = ?`, [gameId, reportId]);
    if (!target || !await lockPublishedReview(connection, gameId, target.reviewId)) fail(404, 'Pending report not found.');
    const [[report]] = await connection.execute(
      "SELECT comment_id AS commentId FROM Reports WHERE report_id = ? AND status = 'pending' FOR UPDATE",
      [reportId]);
    if (!report) fail(404, 'Pending report not found.');
    if (action === 'dismiss') {
      await connection.execute("UPDATE Reports SET status = 'dismissed' WHERE report_id = ?", [reportId]);
    } else if (report.commentId !== null) {
      await connection.execute('DELETE FROM Comments WHERE comment_id = ?', [report.commentId]);
    } else {
      await connection.execute('UPDATE Reviews SET is_published = FALSE WHERE review_id = ?', [target.reviewId]);
      await connection.execute(
        `UPDATE Reports p LEFT JOIN Comments c ON c.comment_id = p.comment_id
         SET p.status = 'resolved' WHERE p.status = 'pending' AND COALESCE(p.review_id, c.review_id) = ?`,
        [target.reviewId]);
    }
  });
  return {message: action === 'dismiss' ? 'Report dismissed.' : 'Content removed.'};
}

function parseId(value) {
  if ((typeof value !== 'string' && typeof value !== 'number') ||
      !/^[1-9]\d{0,9}$/.test(String(value)) || Number(value) > 4294967295) fail(400, 'Invalid ID.');
  return Number(value);
}

export function reviewRoutes(db, sessions) {
  return async function route(req, res, url, reply) {
    if (url.pathname === '/api/review-session') {
      if (req.method === 'DELETE') {
        sessions.signOut(req, res);
        reply(200, {message: 'Signed out.'});
      } else if (req.method === 'POST') {
        if (!await sessions.signIn(req, res, await readJson(req))) fail(401, 'Invalid username or password.');
        reply(200, {message: 'Signed in.'});
      } else fail(405, 'Use POST or DELETE.');
      return true;
    }
    const match = url.pathname.match(/^\/api\/games\/([^/]+)(?:\/(playthrough|reviews|reports)(?:\/([^/]+)(?:\/(likes|comments|reports))?)?)?$/);
    if (!match || match[1] === 'search') return false;
    const [, gameKey, section, item, action] = match;
    const gameId = parseId(gameKey);
    if (!section) {
      if (req.method !== 'GET') fail(405, 'Use GET.');
      reply(200, await getPage(db, gameId, url.searchParams.get('sort') ?? 'popular', await sessions.getUser(req)));
      return true;
    }
    const user = await sessions.getUser(req);
    if (!user) fail(401, 'Sign in to continue.');
    if (section === 'playthrough' && !item) {
      if (req.method !== 'PUT') fail(405, 'Use PUT.');
      await gameDetails(db, gameId);
      reply(200, await logPlaythrough(db, gameId, user.id, await readJson(req)));
    } else if (section === 'reviews' && !item) {
      if (req.method !== 'POST') fail(405, 'Use POST.');
      await gameDetails(db, gameId);
      reply(201, await createReview(db, gameId, user.id, await readJson(req)));
    } else if (section === 'reviews' && action) {
      if (req.method !== 'POST') fail(405, 'Use POST.');
      reply(200, await reviewAction(db, gameId, parseId(item), user.id, action, await readJson(req)));
    } else if (section === 'reports' && item && !action) {
      if (req.method !== 'POST') fail(405, 'Use POST.');
      if (!moderators.includes(user.role)) fail(403, 'Moderator access required.');
      reply(200, await moderate(db, gameId, parseId(item), await readJson(req)));
    } else fail(404, 'Page not found.');
    return true;
  };
}
