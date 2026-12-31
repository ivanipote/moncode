require('dotenv').config();
const fs = require('fs');
const { pool } = require('./database');

(async () => {
  try {
    const sql = fs.readFileSync('./schema.sql', 'utf8');
    await pool.query(sql);
    console.log('✅ Schéma appliqué avec succès');
  } catch (err) {
    console.error('❌ Erreur schéma :', err.message);
  } finally {
    await pool.end();
  }
})();