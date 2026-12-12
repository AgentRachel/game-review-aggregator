import assert from 'node:assert/strict';
import test from 'node:test';
import {withFixture} from './fixture-server.mjs';

test('T01 QR-01: at least 95 of 100 searches finish within three seconds at concurrency 20', t =>
  withFixture(async ({db, prefix, client}) => {
    const title = number => prefix + ' Game ' + String(number).padStart(4, '0');
    for (let offset = 0; offset < 1000; offset += 100) {
      const batch = Array.from({length: 100}, (_, i) => title(offset + i));
      await db.execute('INSERT INTO Games (title) VALUES ' + batch.map(() => '(?)').join(', '), batch);
    }
    const durations = [];
    let active = 0;
    let peak = 0;
    await Promise.all(Array.from({length: 20}, async (_, worker) => {
      const request = client();
      for (let search = 0; search < 5; search++) {
        const expected = title((worker * 5 + search) * 9);
        peak = Math.max(peak, ++active);
        const startedAt = performance.now();
        try {
          const {games} = await request('GET', '/api/games/search?' + new URLSearchParams({q: expected}), 200);
          durations.push(performance.now() - startedAt);
          assert.deepEqual(games.map(game => game.title), [expected]);
        } finally {
          active--;
        }
      }
    }));
    durations.sort((a, b) => a - b);
    const withinTarget = durations.filter(ms => ms <= 3000).length;
    t.diagnostic(`20 parallel clients, 1,000 added catalog rows, ${withinTarget}/100 within 3 s, p95 ${durations[94].toFixed(1)} ms, max ${durations.at(-1).toFixed(1)} ms`);
    assert.equal(peak, 20);
    assert.equal(durations.length, 100);
    assert.ok(withinTarget >= 95);
  }));

test('T02 FR-04/FR-05 and UC-02: playthrough eligibility and rating boundaries', () =>
  withFixture(async ({client, account, game}) => {
    const {path} = await game('Review boundaries');
    const {request: playing} = await account('playing');
    const {request: played} = await account('played');
    const write = (request, status, rating, text = 'Boundary review') =>
      request('POST', path + '/reviews', status, {rating, text});
    await write(client(), 401, 5);
    await write(playing, 409, 5);
    await playing('PUT', path + '/playthrough', 200, {status: 'Not Played'});
    await write(playing, 409, 5);
    assert.deepEqual((await client()('GET', path, 200)).reviews, []);

    await playing('PUT', path + '/playthrough', 200, {status: 'Playing'});
    await played('PUT', path + '/playthrough', 200, {status: 'Played'});
    await write(playing, 400, -0.1);
    await write(playing, 400, 10.1);
    await write(playing, 400, 5, '  ');
    await write(playing, 201, 0, 'Rating at zero');
    await write(played, 201, 10, 'Rating at ten');
    const {reviews} = await client()('GET', path, 200);
    const actual = new Map(reviews.map(review => [review.text, review.rating]));
    assert.deepEqual(actual, new Map([['Rating at zero', 0], ['Rating at ten', 10]]));
  }));

test('T03 FR-07 and UC-06: popularity is the default and recency is selectable', () =>
  withFixture(async ({db, client, account, game}) => {
    const {id, path} = await game('Review sorting');
    const earlier = await account('earlier');
    const later = await account('later');
    const reader = client();
    assert.deepEqual((await reader('GET', path, 200)).reviews, []);
    const [{insertId: mostLiked}] = await db.execute(
      "INSERT INTO Reviews (user_id, game_id, rating, created_at) VALUES (?, ?, 6, '2026-01-01 12:00:00')",
      [earlier.id, id]);
    const [{insertId: newest}] = await db.execute(
      "INSERT INTO Reviews (user_id, game_id, rating, created_at) VALUES (?, ?, 9, '2026-01-02 12:00:00')",
      [later.id, id]);
    await later.request('POST', `${path}/reviews/${mostLiked}/likes`, 200, {});
    const reviewIds = async (suffix = '') => (await reader('GET', path + suffix, 200)).reviews.map(review => review.id);
    assert.deepEqual(await reviewIds(), [mostLiked, newest]);
    assert.deepEqual(await reviewIds('?sort=recent'), [newest, mostLiked]);
  }));
