import mysql from 'mysql2/promise';

export function connect(value) {
  if (!value) throw Error('Set DATABASE_URL in code/database/.env to your team MySQL database.');
  const url = new URL(value);
  if (url.protocol !== 'mysql:' || !url.pathname.slice(1)) throw Error('Expected a mysql:// URL with a database name.');
  return mysql.createPool({
    host: url.hostname, port: Number(url.port || 3306),
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)), charset: 'utf8mb4',
    decimalNumbers: true, waitForConnections: true, connectionLimit: 8,
    ...(process.env.MYSQL_TLS === 'true' ? {ssl: {rejectUnauthorized: true}} : {})
  });
}

