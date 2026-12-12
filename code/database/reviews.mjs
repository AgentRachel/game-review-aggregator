import {fail, parseId, readJson, requiredText} from './http.mjs';
import {interact, moderateReport, pendingReports} from './social.mjs';

const sorts = {
  popular: 'likeCount DESC, r.created_at DESC, r.review_id DESC',
  recent: 'r.created_at DESC, r.review_id DESC'
};
const statuses = ['Not Played', 'Playing', 'Played'];
const moderators = ['moderator', 'admin'];

async function gameDetails(db, gameId) {
  const [[game]] = await db.execute(
    `SELECT g.game_id AS id, g.title, g.description, g.image_url, g.developer, g.publisher,
            DATE_FORMAT(g.release_date, '%Y-%m-%d') AS releaseDate,
            a.avg_combined_rating AS rating, a.combined_rating_count AS ratingCount, a.user_review_count AS reviews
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

async function getPage(db, gameId, sort, user) {
  if (!Object.hasOwn(sorts, sort)) fail(400, 'Invalid review sort.');
  const game = await gameDetails(db, gameId);
  const viewer = user ? {username: user.username, canModerate: moderators.includes(user.role)} : null;
  const [reviews, [externalReviews], [[likes]]] = await Promise.all([
    gameReviews(db, gameId, sort, user),
    db.execute(
      `SELECT e.external_review_id AS id, s.source_name AS source,
              CASE WHEN e.rating BETWEEN 0 AND 100 THEN e.rating END AS rating,
              e.review_text AS text, e.published_at AS publishedAt, e.review_url AS url
       FROM ExternalReviews e JOIN ReviewSources s USING (source_id)
       WHERE e.game_id = ? ORDER BY e.published_at DESC, e.external_review_id DESC`, [gameId]),
    db.execute(
      `SELECT COUNT(*) AS count, EXISTS (SELECT 1 FROM GameLikes WHERE user_id = ? AND game_id = ?) AS liked
       FROM GameLikes WHERE game_id = ?`, [user?.id ?? null, gameId, gameId])
  ]);
  const page = {game, reviews, externalReviews, viewer, likes: {count: Number(likes.count), liked: Boolean(likes.liked)}};
  if (user) {
    const [[[playthrough]], [[ownReview]]] = await Promise.all([
      db.execute('SELECT status FROM UserGameStatus WHERE game_id = ? AND user_id = ?', [gameId, user.id]),
      db.execute('SELECT review_id FROM Reviews WHERE game_id = ? AND user_id = ?', [gameId, user.id])
    ]);
    page.playthrough = playthrough?.status ?? 'Not Played';
    page.hasReview = Boolean(ownReview);
  }
  if (viewer?.canModerate) page.reports = await pendingReports(db, 'review', gameId);
  return page;
}

async function likeGame(db, gameId, userId) {
  try {
    const [result] = await db.execute(
      'INSERT INTO GameLikes (user_id, game_id) SELECT ?, game_id FROM Games WHERE game_id = ?', [userId, gameId]);
    if (!result.affectedRows) fail(404, 'Game not found.');
  } catch (error) {
    if (error.code !== 'ER_DUP_ENTRY') throw error;
  }
  return {message: 'Game liked.'};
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

export function reviewRoutes(db, sessions) {
  return async function route(req, res, url, reply) {
    // Sign-in and sign-out are handled by the account routes (accounts.mjs).
    const match = url.pathname.match(/^\/api\/games\/([^/]+)(?:\/(playthrough|likes|reviews|reports)(?:\/([^/]+)(?:\/(likes|comments|reports))?)?)?$/);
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
    if (section === 'likes' && !item) {
      if (req.method !== 'POST') fail(405, 'Use POST.');
      await readJson(req);
      reply(200, await likeGame(db, gameId, user.id));
    } else if (section === 'playthrough' && !item) {
      if (req.method !== 'PUT') fail(405, 'Use PUT.');
      await gameDetails(db, gameId);
      reply(200, await logPlaythrough(db, gameId, user.id, await readJson(req)));
    } else if (section === 'reviews' && !item) {
      if (req.method !== 'POST') fail(405, 'Use POST.');
      await gameDetails(db, gameId);
      reply(201, await createReview(db, gameId, user.id, await readJson(req)));
    } else if (section === 'reviews' && action) {
      if (req.method !== 'POST') fail(405, 'Use POST.');
      reply(200, await interact(db, 'review', gameId, parseId(item), user.id, action, await readJson(req)));
    } else if (section === 'reports' && item && !action) {
      if (req.method !== 'POST') fail(405, 'Use POST.');
      if (!moderators.includes(user.role)) fail(403, 'Moderator access required.');
      reply(200, await moderateReport(db, 'review', gameId, parseId(item), await readJson(req)));
    } else fail(404, 'Page not found.');
    return true;
  };
}
