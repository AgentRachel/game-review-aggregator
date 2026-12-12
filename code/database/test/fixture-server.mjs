import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {hashPassword} from '../account-auth.mjs';
import {connect} from '../db.mjs';

export async function withFixture(run) {
  const database = process.env.TEST_DATABASE_URL;
  if (!database) throw Error('Set TEST_DATABASE_URL to a disposable MySQL database with the application schema.');
  const db = connect(database);
  const prefix = 'p3' + randomBytes(5).toString('hex');
  const password = 'testing willow lantern 27';
  const passwordHash = await hashPassword(password);
  const server = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
    env: {...process.env, DATABASE_URL: database, PORT: '0'},
    stdio: ['ignore', 'pipe', 'inherit']
  });
  const closed = once(server, 'close');
  try {
    const port = await Promise.race([
      once(server.stdout, 'data').then(([chunk]) => {
        const match = chunk.toString().match(/listening on port (\d+)/);
        if (!match) throw Error('The fixture server did not report its listening port.');
        return match[1];
      }),
      closed.then(([code]) => { throw Error('The fixture server exited with code ' + code); })
    ]);
    const origin = 'http://localhost:' + port;

    function client() {
      let cookie;
      return async (method, path, expectedStatus, body) => {
        const headers = {};
        if (cookie) headers.Cookie = cookie;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(origin + path, {
          method, headers, body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(10_000)
        });
        cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
        const json = await response.json();
        assert.equal(response.status, expectedStatus, path + ' ' + JSON.stringify(json));
        return json;
      };
    }

    async function account(suffix, role = 'user') {
      const username = prefix + suffix;
      const [{insertId: id}] = await db.execute(
        'INSERT INTO Users (username, email, password_hash, `role`) VALUES (?, ?, ?, ?)',
        [username, username + '@example.invalid', passwordHash, role]);
      const request = client();
      await request('POST', '/api/session', 200, {login: username, password});
      return {id, username, password, request};
    }

    async function game(suffix) {
      const title = prefix + ' ' + suffix;
      const [{insertId: id}] = await db.execute('INSERT INTO Games (title) VALUES (?)', [title]);
      return {id, title, path: '/api/games/' + id};
    }

    return await run({db, prefix, origin, client, account, game});
  } finally {
    server.kill();
    try {
      await closed;
      await db.execute('DELETE FROM Users WHERE username LIKE ?', [prefix + '%']);
      await db.execute('DELETE FROM Games WHERE title LIKE ?', [prefix + ' %']);
    } finally {
      await db.end();
    }
  }
}
