require('dotenv').config();
const { pool } = require('./database');

(async () => {
  try {
    const res = await pool.query(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
      ORDER BY table_name
    `);
    console.log('📋 Tables :', res.rows.map(r => r.table_name));
  } catch (e) {
    console.error('❌ Erreur :', e.message);
  } finally {
    await pool.end();
  }
})();