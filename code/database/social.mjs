import {fail, inTransaction, parseId, requiredText} from './http.mjs';

// These are the only content types that can have likes and comments.
const targets = {
  review: {table: 'Reviews', id: 'review_id', scope: 'game_id', visible: 'is_published', text: 'review_text'},
  list: {table: 'Lists', id: 'list_id', scope: 'list_id', visible: 'is_public', text: 'list_name'}
};

export async function interact(db, kind, scopeId, id, userId, action, body) {
  const target = targets[kind];
  const from = `FROM ${target.table} t WHERE t.${target.scope} = ? AND t.${target.id} = ? AND t.${target.visible} = TRUE`;
  const args = [scopeId, id];
  if (action === 'likes') {
    try {
      const [result] = await db.execute(
        `INSERT INTO Likes (user_id, ${target.id}) SELECT ?, t.${target.id} ${from}`, [userId, ...args]);
      if (!result.affectedRows) fail(404, 'Published content not found.');
    } catch (error) {
      if (error.code !== 'ER_DUP_ENTRY') throw error;
    }
    return {message: kind === 'review' ? 'Review liked.' : 'List liked.'};
  }
  if (action === 'comments') {
    const text = requiredText(body.text, 'Comment', 2000);
    const [result] = await db.execute(
      `INSERT INTO Comments (user_id, ${target.id}, comment_text) SELECT ?, t.${target.id}, ? ${from}`,
      [userId, text, ...args]);
    if (!result.affectedRows) fail(404, 'Published content not found.');
    return {message: 'Comment posted.'};
  }

  const reason = requiredText(body.reason, 'Reason', 1000);
  const commentId = body.commentId === undefined ? null : parseId(body.commentId);
  const column = commentId === null ? target.id : 'comment_id';
  await inTransaction(db, async connection => {
    // Reports and moderator decisions take the same parent row lock.
    const [[parent]] = await connection.execute(`SELECT t.${target.id} ${from} FOR UPDATE`, args);
    if (!parent) fail(404, 'Published content not found.');
    if (commentId !== null) {
      const [[comment]] = await connection.execute(
        `SELECT comment_id FROM Comments WHERE comment_id = ? AND ${target.id} = ?`, [commentId, id]);
      if (!comment) fail(404, 'Comment not found.');
    }
    const [[existing]] = await connection.execute(
      `SELECT report_id FROM Reports WHERE ${column} = ? AND reporter_id = ? LIMIT 1`, [commentId ?? id, userId]);
    if (existing) fail(409, `You already reported this ${commentId === null ? kind : 'comment'}.`);
    await connection.execute(
      `INSERT INTO Reports (reporter_id, ${column}, reason) VALUES (?, ?, ?)`, [userId, commentId ?? id, reason]);
  });
  return {message: 'Report submitted.'};
}

function reportQuery(target) {
  return `FROM Reports p
    LEFT JOIN Comments c ON c.comment_id = p.comment_id
    JOIN ${target.table} t ON t.${target.id} = COALESCE(p.${target.id}, c.${target.id})
    WHERE t.${target.visible} = TRUE AND p.status = 'pending' AND t.${target.scope} = ?`;
}

export async function pendingReports(db, kind, scopeId) {
  const target = targets[kind];
  const [rows] = await db.execute(
    `SELECT p.report_id AS id, p.reason, t.${target.id} AS ${kind}Id, c.comment_id AS commentId,
            CASE WHEN c.comment_id IS NULL THEN t.${target.text} ELSE c.comment_text END AS text,
            CASE WHEN p.comment_id IS NULL THEN (
              SELECT COUNT(DISTINCT other.reporter_id) FROM Reports other
              WHERE other.${target.id} = p.${target.id} AND other.status = 'pending'
            ) ELSE (
              SELECT COUNT(DISTINCT other.reporter_id) FROM Reports other
              WHERE other.comment_id = p.comment_id AND other.status = 'pending'
            ) END AS reporterCount
     ${reportQuery(target)} ORDER BY reporterCount DESC, p.created_at, p.report_id`, [scopeId]);
  return rows;
}

export async function flaggedPages(db) {
  const [rows] = await db.execute(
    `WITH flagged AS (
       SELECT CASE WHEN g.game_id IS NULL THEN 'list' ELSE 'game' END AS kind,
              COALESCE(g.game_id, l.list_id) AS id, COALESCE(g.title, l.list_name) AS title
       FROM Reports p
       LEFT JOIN Comments c ON c.comment_id = p.comment_id
       LEFT JOIN Reviews r ON r.review_id = COALESCE(p.review_id, c.review_id) AND r.is_published = TRUE
       LEFT JOIN Games g ON g.game_id = r.game_id
       LEFT JOIN Lists l ON l.list_id = COALESCE(p.list_id, c.list_id) AND l.is_public = TRUE
       WHERE p.status = 'pending' AND (g.game_id IS NOT NULL OR l.list_id IS NOT NULL)
     )
     SELECT kind, id, title, COUNT(*) AS reportCount FROM flagged
     GROUP BY kind, id, title
     ORDER BY reportCount DESC, title, kind, id`);
  return rows;
}

export async function moderateReport(db, kind, scopeId, reportId, {action}) {
  if (action !== 'dismiss' && action !== 'remove') fail(400, 'Choose Dismiss or Remove.');
  const target = targets[kind];
  const removedParent = await inTransaction(db, async connection => {
    const [[parent]] = await connection.execute(
      `SELECT t.${target.id} AS id ${reportQuery(target)} AND p.report_id = ?`, [scopeId, reportId]);
    if (!parent) fail(404, 'Pending report not found.');
    const [[visible]] = await connection.execute(
      `SELECT ${target.id} FROM ${target.table} WHERE ${target.id} = ? AND ${target.visible} = TRUE FOR UPDATE`, [parent.id]);
    if (!visible) fail(404, 'Pending report not found.');
    const [[report]] = await connection.execute(
      "SELECT comment_id AS commentId FROM Reports WHERE report_id = ? AND status = 'pending' FOR UPDATE", [reportId]);
    if (!report) fail(404, 'Pending report not found.');
    if (action === 'dismiss') {
      await connection.execute("UPDATE Reports SET status = 'dismissed' WHERE report_id = ?", [reportId]);
    } else if (report.commentId !== null) {
      await connection.execute('DELETE FROM Comments WHERE comment_id = ?', [report.commentId]);
    } else {
      await connection.execute(`UPDATE ${target.table} SET ${target.visible} = FALSE WHERE ${target.id} = ?`, [parent.id]);
      await connection.execute(
        `UPDATE Reports p LEFT JOIN Comments c ON c.comment_id = p.comment_id
         SET p.status = 'resolved' WHERE p.status = 'pending' AND COALESCE(p.${target.id}, c.${target.id}) = ?`, [parent.id]);
      return true;
    }
    return false;
  });
  return {
    message: action === 'dismiss' ? 'Report dismissed.' : 'Content removed.',
    ...(kind === 'list' && removedParent ? {listRemoved: true} : {})
  };
}
