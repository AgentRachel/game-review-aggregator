// Shared request helpers for the JSON API (reviews and account management).

export function fail(status, message, extra = {}) {
  throw Object.assign(new Error(message), {status}, extra);
}

export async function readJson(req) {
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

export function parseId(value) {
  if ((typeof value !== 'string' && typeof value !== 'number') ||
      !/^[1-9]\d{0,9}$/.test(String(value)) || Number(value) > 4294967295) fail(400, 'Invalid ID.');
  return Number(value);
}

export function requiredText(value, label, maxLength) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean || clean.length > maxLength) fail(400, `${label} must be 1 to ${maxLength} characters.`);
  return clean;
}

export async function inTransaction(db, work) {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}
