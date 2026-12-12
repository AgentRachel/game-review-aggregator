import {readFile} from 'node:fs/promises';
import {connect} from './db.mjs';

const targets = {steam: 50, roblox: 200, itch: 100};

async function counts(db) {
  const [rows] = await db.execute(
    `SELECT CASE
              WHEN external_id LIKE 'steam:%' THEN 'steam'
              WHEN external_id LIKE 'roblox:%' THEN 'roblox'
              WHEN external_id LIKE 'itch:%' THEN 'itch'
              ELSE 'unclassified'
            END AS vendor, COUNT(*) AS total
     FROM Games GROUP BY vendor`);
  return Object.assign(
    {steam: 0, roblox: 0, itch: 0, unclassified: 0},
    Object.fromEntries(rows.map(({vendor, total}) => [vendor, Number(total)]))
  );
}

async function topUp(db) {
  const catalog = JSON.parse(await readFile(new URL('./vendor_catalog.json', import.meta.url), 'utf8'));
  const connection = await db.getConnection();
  try {
    // Only one catalog importer per database can compute and fill a shortfall at once.
    const [[{acquired}]] = await connection.execute(
      "SELECT GET_LOCK(SHA2(CONCAT(DATABASE(), ':vendor-catalog'), 256), 10) AS acquired");
    if (acquired !== 1) throw Error('Another catalog import is running. Try again shortly.');
    try {
      await connection.beginTransaction();
      try {
        const before = await counts(connection);
        const added = {};
        for (const [vendor, target] of Object.entries(targets)) {
          added[vendor] = 0;
          for (const {id, title, imageUrl = null} of catalog[vendor]) {
            if (before[vendor] + added[vendor] >= target) break;
            try {
              await connection.execute('INSERT INTO Games (external_id, title, image_url) VALUES (?, ?, ?)',
                [`${vendor}:${id}`, title, imageUrl]);
              added[vendor]++;
            } catch (error) {
              if (error.code !== 'ER_DUP_ENTRY') throw error;
            }
          }
          if (before[vendor] + added[vendor] < target) throw Error(`The bundle has too few distinct ${vendor} games.`);
        }
        await connection.commit();
        return added;
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    } finally {
      await connection.execute("DO RELEASE_LOCK(SHA2(CONCAT(DATABASE(), ':vendor-catalog'), 256))");
    }
  } finally {
    connection.release();
  }
}

const command = process.argv[2] ?? 'counts';
if (process.argv.length > 3 || !['counts', 'import'].includes(command)) {
  throw Error('Use npm run catalog -- counts or npm run catalog -- import.');
}
const db = connect(process.env.DATABASE_URL);
try {
  const added = command === 'import' ? await topUp(db) : null;
  const totals = await counts(db);
  console.table(Object.entries(totals).map(([vendor, total]) =>
    ({vendor, total, ...(added ? {added: added[vendor] ?? 0} : {})})));
} finally {
  await db.end();
}
