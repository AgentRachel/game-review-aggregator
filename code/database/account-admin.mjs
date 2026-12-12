// Command-line account administration for whoever manages the database host.
// Needed once to make the first admin; after that admins use /admin.html.
//
//   npm run accounts -- set-role <username> <user|moderator|admin>
//   npm run accounts -- reactivate <username>
//   npm run accounts -- list
import {connect} from './db.mjs';
import {ROLES, logEvent} from './account-auth.mjs';

const [command, username, value] = process.argv.slice(2);
const usage = 'Usage: npm run accounts -- set-role <username> <user|moderator|admin> | reactivate <username> | list';
const db = connect(process.env.DATABASE_URL);

async function findUser(name) {
  const [[user]] = await db.execute('SELECT user_id AS id, username, `role` FROM Users WHERE username = ?', [name ?? '']);
  if (!user) throw Error(`No account named "${name}".`);
  return user;
}

try {
  if (command === 'set-role' && username && ROLES.includes(value)) {
    const user = await findUser(username);
    await db.execute('UPDATE Users SET `role` = ? WHERE user_id = ?', [value, user.id]);
    await logEvent(db, user.id, null, 'role_changed', `${user.role} → ${value} (command line)`);
    console.log(`${user.username} is now ${value}.`);
  } else if (command === 'reactivate' && username) {
    const user = await findUser(username);
    await db.execute("UPDATE Users SET account_status = 'active', status_reason = NULL WHERE user_id = ?", [user.id]);
    await logEvent(db, user.id, null, 'reactivated', 'command line');
    console.log(`${user.username} is active.`);
  } else if (command === 'list') {
    const [rows] = await db.execute(
      'SELECT username, email, `role`, account_status AS status FROM Users ORDER BY FIELD(`role`, \'admin\', \'moderator\', \'user\'), username');
    console.table(rows);
  } else {
    console.error(usage);
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await db.end();
}
