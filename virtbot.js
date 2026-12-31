const { jidNormalizedUser } = require('@whiskeysockets/baileys');
const { pool } = require('./database');

// Format : 26/12/2026 10H45 (ou 10h45, 10:45, 10h). Heure d'Abidjan = UTC.
function parseDateFr(str) {
  const m = String(str || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2})\s*[hH:]\s*(\d{2})?$/);
  if (!m) return null;
  const [jour, mois, annee, heure, minute] = m.slice(1).map((v) => Number(v || 0));
  const d = new Date(Date.UTC(annee, mois - 1, jour, heure, minute));
  const valide = d.getUTCDate() === jour && d.getUTCMonth() === mois - 1
    && d.getUTCHours() === heure && d.getUTCMinutes() === minute;
  return valide ? d : null;
}

// ───────────── MESSAGE NOUVEL AN ─────────────
function messageNouvelAn(estGroupe) {
  const vous = estGroupe ? 'à vous!' : 'à toi!!!';
  return `Bonjour ! Bonne et heureuse année 2027 ${vous}

Puis que Dieu te bénisse et passe une excellente journée !!
🎊🎊🎊🎉🎉🎉🎉🎉❤`;
}

// ───────────── SESSIONS ─────────────
async function getSession(chatJid) {
  const r = await pool.query(
    `SELECT * FROM virtbot_sessions
     WHERE chat_jid = $1 AND updated_at > NOW() - INTERVAL '10 minutes'`,
    [chatJid],
  );
  return r.rows[0] || null;
}

async function setSession(chatJid, state, draft = {}) {
  await pool.query(`
    INSERT INTO virtbot_sessions (chat_jid, state, draft_target_type, draft_target_jid, draft_target_label, draft_content, updated_at)
    VALUES ($1, $2, $3, $4, $5, $6, NOW())
    ON CONFLICT (chat_jid) DO UPDATE SET
      state = EXCLUDED.state,
      draft_target_type = EXCLUDED.draft_target_type,
      draft_target_jid = EXCLUDED.draft_target_jid,
      draft_target_label = EXCLUDED.draft_target_label,
      draft_content = EXCLUDED.draft_content,
      updated_at = NOW()
  `, [chatJid, state, draft.target_type ?? null, draft.target_jid ?? null,
      draft.target_label ?? null, draft.content ?? null]);
}

const clearSession = (chatJid) =>
  pool.query('DELETE FROM virtbot_sessions WHERE chat_jid = $1', [chatJid]);

// ───────────── MENUS ─────────────
const MENU = `📋 *VirtBot*

1 → Programmer un message
2 → Mes 10 derniers contacts
go! → Envoyer le message du Nouvel An
stop → Arrêter l'envoi
0 → Annuler`;

const MENU_TARGET = `🎯 À qui envoyer le message ?

• Tape un *numéro* (ex : 2250700000000) ou un *nom*
• Ou tape *tous* (50 dernières discussions)`;

const MENU_CONTENT = '✏️ Quel est le *contenu* du message ?';

const MENU_SCHEDULE = `🕒 Quand envoyer ? (heure d'Abidjan)

Exemple : *31/12/2026 23H50*`;

// ───────────── DESTINATAIRE ─────────────
async function chercherContact(saisie, sock) {
  let numero = saisie.replace(/[\s.\-]/g, '').match(/^\+?(\d{6,15})$/)?.[1];

  if (numero) {
    if (numero.length === 10 && numero.startsWith('0')) numero = `225${numero}`;
    const [res] = (await sock.onWhatsApp(numero).catch(() => [])) || [];
    return res?.exists ? [{ jid: res.jid, label: `+${numero}` }] : [];
  }

  const motif = `%${saisie.replace(/[\\%_]/g, '\\$&')}%`;
  const r = await pool.query(`
    SELECT jid, COALESCE(name, push_name, verified_name) AS label, phone_number
    FROM contacts
    WHERE (name ILIKE $1 OR push_name ILIKE $1 OR verified_name ILIKE $1)
      AND jid NOT LIKE '%@g.us' AND jid NOT LIKE '%@newsletter' AND jid NOT LIKE '%@broadcast'
    ORDER BY label LIMIT 6
  `, [motif]);

  return r.rows.map((c) => ({
    jid: c.jid,
    label: c.phone_number ? `${c.label} (+${c.phone_number.split('@')[0]})` : c.label,
  }));
}

// ───────────── DISCUSSIONS ─────────────
async function derniersContacts(sock, limite = 10) {
  const moi = [sock.user?.id, sock.user?.lid].filter(Boolean).map((j) => jidNormalizedUser(j));
  const r = await pool.query(`
    SELECT MIN(m.chat_jid) AS jid,
           MAX(COALESCE(c.name, c.push_name, c.verified_name)) AS nom,
           MAX(c.phone_number) AS numero
    FROM messages m
    LEFT JOIN contacts c ON c.jid = m.chat_jid OR c.lid = m.chat_jid
    WHERE (m.chat_jid LIKE '%@s.whatsapp.net' OR m.chat_jid LIKE '%@lid')
      AND m.chat_jid <> ALL($1::text[])
      AND m.message_timestamp IS NOT NULL
    GROUP BY COALESCE(c.lid, m.chat_jid)
    ORDER BY MAX(m.message_timestamp) DESC
    LIMIT $2`, [moi, limite]);

  return r.rows.map((c) => ({
    jid: c.jid,
    label: c.nom || `+${(c.numero || c.jid).split('@')[0]}`,
  }));
}

async function discussionDuJour({ jid, label }) {
  const minuit = Math.floor(new Date().setUTCHours(0, 0, 0, 0) / 1000);
  const r = await pool.query(`
    SELECT from_me, message_type, content, message_timestamp
    FROM messages
    WHERE chat_jid IN (
        SELECT $1::text
        UNION SELECT jid FROM contacts WHERE lid = $1
        UNION SELECT lid FROM contacts WHERE jid = $1 AND lid IS NOT NULL
      )
      AND message_timestamp >= $2
      AND message_type NOT IN ('unknown', 'other')
    ORDER BY message_timestamp DESC
    LIMIT 30`, [jid, minuit]);

  if (!r.rows.length) return `💬 *${label}*\nAucun message aujourd'hui.`;

  const lignes = r.rows.reverse().map((m) => {
    const heure = new Date(Number(m.message_timestamp) * 1000)
      .toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Abidjan' });
    const media = m.message_type === 'text' ? '' : `[${m.message_type}] `;
    return `${heure} *${m.from_me ? 'Moi' : label}* : ${media}${(m.content || '').slice(0, 300)}`;
  });
  return `💬 *${label}* (aujourd'hui, 30 derniers max)\n\n${lignes.join('\n')}`;
}

// ───────────── CIBLES NOUVEL AN (50 dernières, hors déjà envoyés) ─────────────
async function ciblesNouvelAn(sock, limite = 50) {
  const moi = [sock.user?.id, sock.user?.lid].filter(Boolean).map((j) => jidNormalizedUser(j));
  const r = await pool.query(`
    SELECT MIN(m.chat_jid) AS jid,
           MAX(CASE WHEN m.chat_jid LIKE '%@g.us' THEN 1 ELSE 0 END) AS est_groupe
    FROM messages m
    LEFT JOIN contacts c ON c.jid = m.chat_jid OR c.lid = m.chat_jid
    WHERE (
      m.chat_jid LIKE '%@s.whatsapp.net'
      OR m.chat_jid LIKE '%@lid'
      OR m.chat_jid LIKE '%@g.us'
    )
    AND m.chat_jid <> ALL($1::text[])
    AND m.message_timestamp IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM newyear_sent n WHERE n.chat_jid = m.chat_jid
    )
    GROUP BY COALESCE(c.lid, m.chat_jid)
    ORDER BY MAX(m.message_timestamp) DESC
    LIMIT $2`, [moi, limite]);

  return r.rows.map((x) => ({ jid: x.jid, estGroupe: Number(x.est_groupe) === 1 }));
}

async function marquerEnvoye(chatJid, message) {
  await pool.query(`
    INSERT INTO newyear_sent (chat_jid, message, sent_at)
    VALUES ($1, $2, NOW())
    ON CONFLICT (chat_jid) DO UPDATE SET sent_at = NOW(), message = EXCLUDED.message
  `, [chatJid, message]);
}

// ───────────── HANDLER ─────────────
async function handleVirtBotMessage(chatJid, text, sock) {
  const saisie = (text || '').trim();
  const mot = saisie.toLowerCase();

  if (mot === 'stop' || mot === '0') {
    await clearSession(chatJid);
    return ['⛔ Envoi arrêté.'];
  }
  if (mot === 'annuler') {
    await clearSession(chatJid);
    return ['❌ Opération annulée.'];
  }
  if (mot === 'menu') {
    await clearSession(chatJid);
    return [MENU];
  }
  if (mot === 'go!') {
    await clearSession(chatJid);
    return ['🚀 Envoi lancé vers tes 50 dernières discussions...\nTape *stop* pour arrêter.'];
  }

  const session = await getSession(chatJid);
  const state = session?.state || 'idle';

  if (state === 'idle') {
    if (saisie === '2') {
      const contacts = await derniersContacts(sock);
      if (!contacts.length) return ['Aucune discussion en base.'];
      await setSession(chatJid, 'awaiting_contact', { content: JSON.stringify(contacts) });
      const liste = contacts.map((c, i) => `${i + 1}. ${c.label}`).join('\n');
      return [`👥 *Tes derniers contacts*\n\n${liste}\n\nTape un numéro de la liste, ou *0* pour quitter.`];
    }
    if (saisie !== '1') return [MENU];
    await setSession(chatJid, 'awaiting_target_type');
    return [MENU_TARGET];
  }

  const draft = {
    target_type: session.draft_target_type,
    target_jid: session.draft_target_jid,
    target_label: session.draft_target_label,
    content: session.draft_content,
  };

  if (state === 'awaiting_contact') {
    const contacts = JSON.parse(draft.content);
    const contact = /^\d{1,2}$/.test(saisie) ? contacts[Number(saisie) - 1] : null;
    if (!contact) return [`Tape un numéro entre 1 et ${contacts.length}, ou *0*.`];
    await setSession(chatJid, 'awaiting_contact', draft);
    return [await discussionDuJour(contact)];
  }

  if (state === 'awaiting_target_type') {
    let cible;
    if (mot === 'tous') {
      cible = { target_type: 'all', target_label: '50 dernières discussions' };
    } else {
      const trouves = await chercherContact(saisie, sock);
      if (!trouves.length) {
        return [`❌ Contact introuvable : « ${saisie} ».\nRéessaie ou tape *annuler*.`];
      }
      if (trouves.length > 1) {
        const liste = trouves.slice(0, 5).map((c) => `• ${c.label}`).join('\n');
        return [`🔎 Plusieurs contacts :\n${liste}\n\nTape le *numéro* ou un nom plus précis.`];
      }
      cible = { target_type: 'contact', target_jid: trouves[0].jid, target_label: trouves[0].label };
    }
    await setSession(chatJid, 'awaiting_content', cible);
    return [`✅ Destinataire : *${cible.target_label}*\n\n${MENU_CONTENT}`];
  }

  if (state === 'awaiting_content') {
    await setSession(chatJid, 'awaiting_schedule', { ...draft, content: saisie });
    return [`✅ Message pour *${draft.target_label}* noté.\n\n${MENU_SCHEDULE}`];
  }

  if (state === 'awaiting_schedule') {
    const date = parseDateFr(saisie);
    if (!date) return [`❌ Date invalide.\n\n${MENU_SCHEDULE}`];
    if (date.getTime() < Date.now()) return [`⏰ Cette heure est déjà passée.\n\n${MENU_SCHEDULE}`];

    await pool.query(`
      INSERT INTO scheduled_messages
        (target_type, target_jid, target_label, content, scheduled_at, status)
      VALUES ($1, $2, $3, $4, $5, 'pending')
    `, [draft.target_type, draft.target_jid, draft.target_label, draft.content, date.toISOString()]);
    await clearSession(chatJid);

    const quand = date.toLocaleString('fr-FR', { timeZone: 'Africa/Abidjan' });
    return [`✅ Message programmé !\n\n📅 ${quand}\n🎯 ${draft.target_label}\n💬 ${draft.content}`];
  }

  await clearSession(chatJid);
  return [MENU];
}

module.exports = {
  handleVirtBotMessage,
  parseDateFr,
  MENU,
  messageNouvelAn,
  ciblesNouvelAn,
  marquerEnvoye,
};