require('dotenv').config();
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

async function testConnection() {
  const res = await pool.query('SELECT version()');
  console.log('✅ Connecté à Neon :', res.rows[0].version);
  await pool.end();
}

module.exports = { pool, testConnection };