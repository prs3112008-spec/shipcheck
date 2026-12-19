import pg from 'pg';
import dotenv from 'dotenv';

dotenv.config();

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error('FATAL: DATABASE_URL is missing in .env');
}

function resolvePoolSslConfig(connectionString) {
  try {
    const parsed = new URL(connectionString);
    const sslMode = String(parsed.searchParams.get('sslmode') || '').trim().toLowerCase();
    if (sslMode === 'disable') {
      return false;
    }

    const host = parsed.hostname.toLowerCase();
    const isLocalHost = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (isLocalHost && !sslMode) {
      return false;
    }

    return { rejectUnauthorized: true };
  } catch {
    return { rejectUnauthorized: true };
  }
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: resolvePoolSslConfig(process.env.DATABASE_URL),
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

pool.on('error', (err) => {
  console.error('Unexpected PostgreSQL pool error:', err.message);
});

export default pool;
