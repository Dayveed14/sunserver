import mysql from 'mysql2/promise';
import { env } from '../config/env.js';

export const pool = mysql.createPool({
  host: env.db.host,
  port: env.db.port,
  user: env.db.user,
  password: env.db.password,
  database: env.db.database,
  // TiDB Cloud (production) requires an encrypted connection. A local database does not (see DB_SSL in env.js).
  ssl: env.db.ssl ? { minVersion: 'TLSv1.2' } : undefined,
  waitForConnections: true,
  connectionLimit: 10,
  charset: 'utf8mb4',
  timezone: 'Z',
  decimalNumbers: true,
});

// Keep every connection on UTC so created_at defaults match the JS dates we pass in.
pool.pool.on('connection', (conn) => {
  conn.query("SET time_zone = '+00:00'");
});

// MySQL 8 and TiDB round a fractional second up when a JS Date is stored in a DATETIME; MariaDB cuts it off. So the same
// code stored different times on different servers (a "90 days" subscription read 91). Every Date we send is cut to
// whole seconds first, so all of them store exactly the same value.
const wholeSeconds = (params) => (Array.isArray(params) ? params.map((p) => (p instanceof Date && Number.isFinite(p.getTime()) ? new Date(Math.floor(p.getTime() / 1000) * 1000) : p)) : params);
export { wholeSeconds };

export async function query(sql, params = []) {
  const [rows] = await pool.execute(sql, wholeSeconds(params));
  return rows;
}

export async function withTransaction(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const execute = conn.execute.bind(conn); const plain = conn.query.bind(conn);
    conn.execute = (sql, params) => execute(sql, wholeSeconds(params));
    conn.query = (sql, params) => plain(sql, wholeSeconds(params));
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}
