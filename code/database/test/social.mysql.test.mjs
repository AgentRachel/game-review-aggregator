import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {connect} from '../db.mjs';

test('Game likes, lists, social interactions, and flagged content through the application', async () => {
  const database = process.env.TEST_DATABASE_URL;
  if (!database) throw Error('Set TEST_DATABASE_URL to a test database initialized with the team MySQL schema.');
  const db = connect(database);
  const prefix = 'social_' + randomBytes(4).toString('hex');
  const server = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
    env: {...process.env, DATABASE_URL: database, PORT: '0'}, stdio: ['ignore', 'pipe', 'inherit']
  });
  const closed = once(server, 'exit');
  try {
    const port = await Promise.race([
      once(server.stdout, 'data').then(([output]) => Number(output.toString().trim().split(' ').at(-1))),
      closed.then(([code]) => { throw Error('Application stopped before starting: ' + code); })
    ]);

    function client() {
      let cookie;
      return async (method, path, status, body) => {
        const headers = body === undefined ? {} : {'Content-Type': 'application/json'};
        if (cookie) headers.Cookie = cookie;
        const response = await fetch(`http://localhost:${port}${path}`, {
          method, headers, body: body === undefined ? undefined : JSON.stringify(body)
        });
        cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
        const data = await response.json();
        assert.equal(response.status, status, path + ' ' + JSON.stringify(data));
        return data;
      };
    }

    async function register(suffix) {
      const request = client();
      await request('POST', '/api/accounts', 201, {
        username: prefix + suffix, email: prefix + suffix + '@example.invalid', password: 'marble green lantern'
      });
      return request;
    }

    const [{insertId: gameId}] = await db.execute('INSERT INTO Games (title) VALUES (?)', [prefix + ' first']);
    const [{insertId: secondGameId}] = await db.execute('INSERT INTO Games (title) VALUES (?)', [prefix + ' second']);
    const [[{source_id: sourceId, source_name: sourceName}]] = await db.execute(
      'SELECT source_id, source_name FROM ReviewSources ORDER BY source_id LIMIT 1');
    await db.execute(
      `INSERT INTO ExternalReviews (game_id, source_id, rating, review_text, review_url)
       VALUES (?, ?, 90, 'External review with a source link', 'https://example.invalid/reviews/1'),
              (?, ?, 70, 'Another external review', NULL),
              (?, ?, NULL, 'Unrated external review', NULL),
              (?, ?, 101, 'Out-of-range score', NULL),
              (?, ?, 0, 'A valid zero rating', NULL)`,
      [gameId, sourceId, gameId, sourceId, gameId, sourceId, gameId, sourceId, secondGameId, sourceId]);
    const owner = await register('owner');
    const visitor = await register('visitor');
    const staff = await register('staff');
    await db.execute("UPDATE Users SET `role` = 'moderator' WHERE username = ?", [prefix + 'staff']);
    const guest = client();
    const game = '/api/games/' + gameId;

    assert.deepEqual((await guest('GET', game, 200)).likes, {count: 0, liked: false});
    await guest('POST', game + '/likes', 401, {});
    await owner('POST', '/api/games/4294967295/likes', 404, {});
    await Promise.all([1, 2].map(() => owner('POST', game + '/likes', 200, {})));
    await visitor('POST', game + '/likes', 200, {});
    assert.deepEqual((await owner('GET', game, 200)).likes, {count: 2, liked: true});
    assert.deepEqual((await guest('GET', game, 200)).likes, {count: 2, liked: false});
    assert.deepEqual((await owner('GET', '/api/games/' + secondGameId, 200)).likes, {count: 0, liked: false});

    await guest('POST', '/api/lists', 401, {name: 'Guest list', gameId});
    await owner('POST', '/api/lists', 400, {name: 'Missing game'});
    await owner('POST', '/api/lists', 404, {name: 'Unavailable game', gameId: 4294967295});
    const [[{count}]] = await db.execute(
      'SELECT COUNT(*) AS count FROM Lists JOIN Users USING (user_id) WHERE username = ?', [prefix + 'owner']);
    assert.equal(Number(count), 0, 'Creation rolls back if its first game cannot be added.');
    const {id} = await owner('POST', '/api/lists', 201, {name: 'Favorites', gameId});
    const {id: otherId} = await owner('POST', '/api/lists', 201, {name: 'Other list', gameId});
    const list = '/api/lists/' + id;
    const other = '/api/lists/' + otherId;
    assert.ok((await guest('GET', '/api/lists', 200)).lists.some(item => item.id === id));
    await visitor('POST', list + '/games', 403, {gameId: secondGameId});
    await owner('POST', list + '/games', 201, {gameId: secondGameId});
    await owner('POST', list + '/games', 409, {gameId: secondGameId});
    assert.deepEqual((await guest('GET', list, 200)).games.map(game => game.id), [gameId, secondGameId]);

    await guest('POST', list + '/likes', 401, {});
    await visitor('POST', list + '/likes', 200, {});
    await visitor('POST', list + '/likes', 200, {});
    await visitor('POST', list + '/comments', 200, {text: 'A list comment'});
    const liked = await guest('GET', list, 200);
    assert.equal(Number(liked.list.likeCount), 1);
    const commentId = liked.comments[0].id;
    await owner('POST', other + '/reports', 404, {commentId, reason: 'Wrong parent'});
    await owner('POST', list + '/reports', 200, {commentId, reason: 'List comment report'});
    await owner('POST', list + '/reports', 409, {commentId, reason: 'Duplicate comment report'});
    await visitor('POST', list + '/reports', 200, {reason: 'List report'});
    await visitor('POST', list + '/reports', 409, {reason: 'Duplicate list report'});
    assert.equal((await visitor('GET', list, 200)).reports, undefined);
    assert.ok((await staff('GET', '/api/lists', 200)).flaggedLists.some(item => item.id === id));
    await guest('GET', '/api/admin/reports', 401);
    await visitor('GET', '/api/admin/reports', 403);
    const flaggedList = (await staff('GET', '/api/admin/reports', 200)).pages
      .find(item => item.kind === 'list' && item.id === id);
    assert.equal(Number(flaggedList.reportCount), 2);
    const {reports} = await staff('GET', list, 200);
    const commentReport = reports.find(report => report.commentId === commentId);
    const listReport = reports.find(report => report.commentId === null);
    await visitor('POST', list + '/reports/' + listReport.id, 403, {action: 'remove'});
    await staff('POST', other + '/reports/' + listReport.id, 404, {action: 'remove'});
    await staff('POST', list + '/reports/' + commentReport.id, 200, {action: 'remove'});
    assert.deepEqual((await guest('GET', list, 200)).comments, []);
    await staff('POST', list + '/reports/' + listReport.id, 200, {action: 'remove'});
    await guest('GET', list, 404);
    assert.equal((await owner('GET', list, 200)).list.isPublic, 0);
    await visitor('POST', list + '/likes', 404, {});
    assert.ok(!(await staff('GET', '/api/admin/reports', 200)).pages.some(item => item.kind === 'list' && item.id === id));

    await owner('PUT', game + '/playthrough', 200, {status: 'Played'});
    await owner('POST', game + '/reviews', 201, {rating: 8.5, text: 'A published review'});
    const details = await guest('GET', game, 200);
    assert.equal(details.game.rating, 8.17);
    assert.equal(Number(details.game.ratingCount), 3);
    assert.equal(Number(details.game.reviews), 1);
    assert.equal(details.externalReviews.length, 4);
    const externalReview = details.externalReviews.find(row => row.rating === 90);
    assert.equal(externalReview.source, sourceName);
    assert.equal(externalReview.url, 'https://example.invalid/reviews/1');
    assert.equal(details.externalReviews.find(row => row.text === 'Out-of-range score').rating, null);
    assert.equal((await guest('GET', '/api/games/' + secondGameId, 200)).game.rating, 0);
    const search = '/api/games/search?q=' + encodeURIComponent(prefix) + '&minRating=';
    assert.deepEqual((await guest('GET', search + '8.17', 200)).games.map(row => [row.id, row.rating]), [[gameId, 8.17]]);
    assert.deepEqual((await guest('GET', search + '8.18', 200)).games, []);

    const review = game + '/reviews/' + details.reviews[0].id;
    await visitor('POST', review + '/likes', 200, {});
    await visitor('POST', review + '/comments', 200, {text: 'A review comment'});
    await visitor('POST', review + '/reports', 200, {reason: 'Review report'});
    const reviewComment = (await guest('GET', game, 200)).reviews[0].comments[0].id;
    await owner('POST', review + '/reports', 200, {commentId: reviewComment, reason: 'Review comment report'});
    assert.equal((await staff('GET', game, 200)).reports.length, 2);
    const flaggedGame = (await staff('GET', '/api/admin/reports', 200)).pages
      .find(item => item.kind === 'game' && item.id === gameId);
    assert.equal(Number(flaggedGame.reportCount), 2);
    const {id: reviewReport} = (await staff('GET', game, 200)).reports.find(report => report.commentId === null);
    await staff('POST', game + '/reports/' + reviewReport, 200, {action: 'remove'});
    const moderated = await guest('GET', game, 200);
    assert.equal(moderated.reviews.length, 0);
    assert.equal(moderated.game.rating, 8);
    assert.equal(Number(moderated.game.ratingCount), 2);
  } finally {
    server.kill();
    await closed;
    const fixture = prefix.replace('_', '!_') + '%';
    try {
      await db.execute("DELETE FROM Users WHERE username LIKE ? ESCAPE '!'", [fixture]);
      await db.execute("DELETE FROM Games WHERE title LIKE ? ESCAPE '!'", [fixture]);
    } finally { await db.end(); }
  }
});
