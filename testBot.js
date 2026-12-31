require('dotenv').config();
const { handleVirtBotMessage, parseDateFr } = require('./virtbot');
const { pool } = require('./database');

(async () => {
  const chat = 'test@c.us';

  console.log('\n=== TEST 1 : Menu ===');
  let r = await handleVirtBotMessage(chat, '1');
  console.log(r);

  console.log('\n=== TEST 2 : Cible ===');
  r = await handleVirtBotMessage(chat, 'tous');
  console.log(r);

  console.log('\n=== TEST 3 : Contenu ===');
  r = await handleVirtBotMessage(chat, 'Bonjour ! Ceci est un test.');
  console.log(r);

  console.log('\n=== TEST 4 : Date invalide ===');
  r = await handleVirtBotMessage(chat, 'demain');
  console.log(r);

  console.log('\n=== TEST 5 : Date valide ===');
  r = await handleVirtBotMessage(chat, '25/12/2027 23H00');
  console.log(r);

  console.log('\n=== TEST 6 : Parse direct ===');
  console.log('25/12/2027 23H00 =>', parseDateFr('25/12/2027 23H00'));
  console.log('25/12/2027 23h00 =>', parseDateFr('25/12/2027 23h00'));
  console.log('25/12/2027 23:00 =>', parseDateFr('25/12/2027 23:00'));
  console.log('25/12/2027 23h =>', parseDateFr('25/12/2027 23h'));

  console.log('\n=== TEST 7 : Vérifier en base ===');
  const res = await pool.query(`
    SELECT id, target_type, target_label, content, scheduled_at, status
    FROM scheduled_messages
    ORDER BY id DESC
    LIMIT 5
  `);
  console.log(res.rows);

  await pool.query('DELETE FROM virtbot_sessions WHERE chat_jid = $1', [chat]);

  await pool.end();
  process.exit(0);
})();