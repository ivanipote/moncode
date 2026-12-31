require('dotenv').config();
const express = require('express');
const path = require('path');
const fsSync = require('fs');
const fs = fsSync.promises;
const crypto = require('crypto');
const readline = require('readline');
const { AsyncLocalStorage } = require('async_hooks');
const baileys = require('@whiskeysockets/baileys');
const P = require('pino');

const { pool } = require('./database');
const {
  handleVirtBotMessage,
  messageNouvelAn,
  ciblesNouvelAn,
  marquerEnvoye,
} = require('./virtbot');

const makeWASocket = baileys.default;
const {
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  jidNormalizedUser,
  normalizeMessageContent,
  generateMessageIDV2,
  Browsers,
} = baileys;

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.API_KEY || crypto.randomBytes(16).toString('hex');
const INVITE = process.env.INVITE_CODE || '';
const MAX_USERS = Number(process.env.MAX_USERS || 10);
let OWNER = process.env.BOT_PHONE || null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const logErreur = (c) => (e) => console.error(`❌ ${c} :`, e.message);
const hacher = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const dossier = (phone) => `./auth_${phone}`;
const users = new Map();

// ───────────── SÉPARATION DES DONNÉES ─────────────
const contexte = new AsyncLocalStorage();
const TABLES = [
  'contacts', 'chats', 'messages', 'sessions',
  'scheduled_messages', 'virtbot_sessions', 'newyear_sent',
];
const REGEX = new RegExp(`\\b(FROM|JOIN|INTO|UPDATE)(\\s+)(${TABLES.join('|')})\\b`, 'g');
const brut = pool.query.bind(pool);

pool.query = (sql, params) => {
  const u = contexte.getStore();
  if (!u) return Promise.reject(new Error('Requête sans utilisateur'));
  return brut(sql.replace(REGEX, `$1$2${u.schema}.$3`), params);
};

async function preparerSchema(u) {
  if (u.schema === 'public') return;
  await brut(`CREATE SCHEMA IF NOT EXISTS ${u.schema}`);
  for (const t of TABLES) {
    await brut(`CREATE TABLE IF NOT EXISTS ${u.schema}.${t} (LIKE public.${t} INCLUDING ALL)`);
  }
}

function creerFile(u, nom) {
  let fin = Promise.resolve();
  return (tache) =>
    (fin = fin.then(() => contexte.run(u, tache)).catch(logErreur(`${nom} ${u.phone}`)));
}

function creerUser(phone, hash = null) {
  const u = {
    phone,
    hash,
    schema: phone === OWNER ? 'public' : `u_${phone}`,
    sock: null,
    status: 'disconnected',
    code: null,
    lid: null,
    essais: 0,
    idsBot: new Set(),
    idsTraites: new Set(),
    occupe: false,
    envoi: false,
    arret: false,
    go: false,
  };
  u.fileDB = creerFile(u, 'Base');
  u.fileBot = creerFile(u, 'VirtBot');
  users.set(phone, u);
  return u;
}

async function supprimerUser(u) {
  users.delete(u.phone);
  await fs.rm(dossier(u.phone), { recursive: true, force: true });
  if (u.schema !== 'public') await brut(`DROP SCHEMA IF EXISTS ${u.schema} CASCADE`);
}

function memoriser(set, id) {
  set.add(id);
  if (set.size > 1000) set.delete(set.values().next().value);
}

// ───────────── BASE DE DONNÉES ─────────────
const normJid = (jid) => (jid ? jidNormalizedUser(jid) || jid : null);

function versNombre(t) {
  if (!t) return null;
  if (typeof t === 'object') return t.toNumber ? t.toNumber() : t.low >>> 0;
  return Number(t);
}

function dedoublonner(lignes) {
  const map = new Map();
  for (const l of lignes) {
    const ancien = map.get(l[0]);
    map.set(l[0], ancien ? l.map((v, i) => v ?? ancien[i]) : l);
  }
  return [...map.values()];
}

async function insererLot(table, colonnes, lignes, conflit, suffixe = []) {
  for (let i = 0; i < lignes.length; i += 500) {
    const lot = lignes.slice(i, i + 500);
    let n = 0;
    const valeurs = lot
      .map((l) => `(${[...l.map(() => `$${++n}`), ...suffixe.map(([, v]) => v)].join(',')})`)
      .join(',');
    const noms = [...colonnes, ...suffixe.map(([c]) => c)].join(',');
    await pool.query(`INSERT INTO ${table} (${noms}) VALUES ${valeurs} ${conflit}`, lot.flat());
  }
}

const garder = (table, cols) =>
  cols.map((c) => `${c} = COALESCE(EXCLUDED.${c}, ${table}.${c})`).join(', ');

async function sauverContacts(contacts = []) {
  const lignes = dedoublonner(
    contacts.filter((c) => c?.id).map((c) => [
      c.id,
      c.lid || null,
      c.phoneNumber || null,
      c.name || null,
      c.notify || null,
      c.verifiedName || null,
      c.notify || null,
    ]),
  );
  const cols = ['lid', 'phone_number', 'name', 'push_name', 'verified_name', 'notify'];
  await insererLot(
    'contacts',
    ['jid', ...cols],
    lignes,
    `ON CONFLICT (jid) DO UPDATE SET ${garder('contacts', cols)}, updated_at = NOW()`,
    [['updated_at', 'NOW()']],
  );
}

async function sauverChats(chats = []) {
  const lignes = dedoublonner(
    chats.filter((c) => c?.id).map((c) => {
      const ts = versNombre(c.conversationTimestamp);
      return [
        c.id,
        c.name || null,
        ts ? new Date(ts * 1000).toISOString() : null,
        c.unreadCount || 0,
      ];
    }),
  );
  await insererLot(
    'chats',
    ['jid', 'name', 'last_message_at', 'unread_count'],
    lignes,
    `ON CONFLICT (jid) DO UPDATE SET
      ${garder('chats', ['name', 'last_message_at'])},
      unread_count = EXCLUDED.unread_count,
      updated_at = NOW()`,
    [['updated_at', 'NOW()']],
  );
}

const texteDe = (m) => {
  const c = normalizeMessageContent(m?.message);
  return c?.conversation || c?.extendedTextMessage?.text || '';
};

function typeEtContenu(msg) {
  const m = normalizeMessageContent(msg?.message);
  if (!m) return ['unknown', null];
  const texte = m.conversation || m.extendedTextMessage?.text;
  if (texte) return ['text', texte];
  if (m.imageMessage) return ['image', m.imageMessage.caption || ''];
  if (m.videoMessage) return ['video', m.videoMessage.caption || ''];
  if (m.audioMessage) return ['audio', ''];
  if (m.documentMessage) return ['document', m.documentMessage.fileName || ''];
  if (m.stickerMessage) return ['sticker', ''];
  if (m.locationMessage) return ['location', ''];
  if (m.contactMessage) return ['contact', m.contactMessage.displayName || ''];
  return ['other', null];
}

async function sauverMessages(messages = []) {
  const valides = messages.filter((m) => m?.key?.id && m.key.remoteJid);
  if (!valides.length) return;

  const chats = [...new Set(valides.map((m) => m.key.remoteJid))].map((jid) => [jid]);
  await insererLot(
    'chats',
    ['jid'],
    chats,
    'ON CONFLICT (jid) DO NOTHING',
    [['last_message_at', 'NOW()'], ['updated_at', 'NOW()']],
  );

  const lignes = dedoublonner(
    valides.map((m) => {
      const { id, remoteJid, participant, fromMe } = m.key;
      const sender = fromMe ? contexte.getStore().phone : participant || remoteJid;
      return [
        id,
        remoteJid,
        sender,
        !!fromMe,
        ...typeEtContenu(m),
        versNombre(m.messageTimestamp),
      ];
    }),
  );

  await insererLot(
    'messages',
    ['id', 'chat_jid', 'sender_jid', 'from_me', 'message_type', 'content', 'message_timestamp'],
    lignes,
    'ON CONFLICT (id) DO NOTHING',
  );
}

// ───────────── VIRTBOT ─────────────
function isSelfChat(u, jid) {
  const cible = normJid(jid);
  return !!cible && [u.sock?.user?.id, u.lid].some((moi) => normJid(moi) === cible);
}

function suivreEnvois(u, s) {
  const envoyer = s.sendMessage.bind(s);
  s.sendMessage = (jid, contenu, options = {}) => {
    const messageId = options.messageId || generateMessageIDV2(s.user?.id);
    memoriser(u.idsBot, messageId);
    return envoyer(jid, contenu, { ...options, messageId });
  };
}

async function repondre(s, m) {
  const texte = texteDe(m);
  if (!texte) return;
  const jid = m.key.remoteJid;
  for (const rep of (await handleVirtBotMessage(jid, texte, s)) || []) {
    await s.sendMessage(jid, { text: rep });
  }
}

// ───────────── ENVOI NOUVEL AN (go!) ─────────────
async function lancerEnvoiGo(u) {
  if (!actif(u)) return;
  if (u.occupe) return;

  u.occupe = true;
  u.envoi = true;
  u.arret = false;

  try {
    const cibles = await ciblesNouvelAn(u.sock, 50);
    let envoyes = 0;
    let echecs = 0;

    for (const [i, cible] of cibles.entries()) {
      if (u.arret || !actif(u)) break;

      const message = messageNouvelAn(cible.estGroupe);

      try {
        await u.sock.sendMessage(cible.jid, { text: message });
        await marquerEnvoye(cible.jid, message);
        envoyes++;
      } catch (e) {
        echecs++;
        logErreur('Go envoi')(e);
      }

      if (i < cibles.length - 1 && !u.arret) {
        const attente = 8000 + Math.random() * 12000;
        for (let t = 0; t < attente && !u.arret; t += 500) await sleep(500);
      }
    }

    if (actif(u)) {
      const bilan = `${envoyes}/${cibles.length} envoyés${echecs ? `, ${echecs} échecs` : ''}`;
      await u.sock.sendMessage(normJid(u.sock.user.id), {
        text: `${u.arret ? '⛔ Envoi arrêté' : '📤 Envoi terminé'} : ${bilan}`,
      });
    }
  } catch (e) {
    logErreur('Go')(e);
  } finally {
    u.go = false;
    u.envoi = false;
    u.occupe = false;
  }
}

// ───────────── BAILEYS ─────────────
async function demarrer(u) {
  const { state, saveCreds } = await useMultiFileAuthState(dossier(u.phone));
  const { version } = await fetchLatestBaileysVersion();
  if (users.get(u.phone) !== u) return;

  const s = makeWASocket({
    version,
    auth: state,
    logger: P({ level: 'silent' }),
    browser: Browsers.ubuntu('Chrome'),
    syncFullHistory: true,
  });

  u.sock = s;
  suivreEnvois(u, s);

  const fileCreds = creerFile(u, 'Session');
  let ecriture = Promise.resolve();
  s.ev.on('creds.update', () => {
    ecriture = fileCreds(saveCreds);
  });

  s.ev.on('messaging-history.set', ({ chats, contacts, messages }) => {
    console.log(`📦 ${u.phone} : chats=${chats?.length || 0}, messages=${messages?.length || 0}`);
    u.fileDB(() => sauverContacts(contacts));
    u.fileDB(() => sauverChats(chats));
    u.fileDB(() => sauverMessages(messages));
  });

  s.ev.on('contacts.upsert', (c) => u.fileDB(() => sauverContacts(c)));
  s.ev.on('contacts.update', (c) => u.fileDB(() => sauverContacts(c)));

  s.ev.on('messages.upsert', ({ messages = [], type }) => {
    u.fileDB(() => sauverMessages(messages));
    if (type !== 'notify') return;

    for (const m of messages) {
      const { id, remoteJid } = m.key || {};
      if (!id || u.idsBot.has(id) || u.idsTraites.has(id) || !isSelfChat(u, remoteJid)) continue;
      memoriser(u.idsTraites, id);

      const texte = texteDe(m).trim().toLowerCase();

      if (texte === 'go!') {
        u.go = true;
        u.arret = false;
        u.fileBot(() =>
          s.sendMessage(remoteJid, {
            text: '🚀 Envoi lancé vers tes 50 dernières discussions...\nTape *stop* pour arrêter.',
          }),
        );
        u.fileDB(() => lancerEnvoiGo(u));
        continue;
      }

      if (texte === 'stop') {
        u.arret = true;
        u.go = false;
        u.fileBot(() => s.sendMessage(remoteJid, { text: '⛔ Envoi arrêté.' }));
        continue;
      }

      if (u.envoi && texte === '0') u.arret = true;
      u.fileBot(() => repondre(s, m));
    }
  });

  let codeDemande = false;
  s.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (users.get(u.phone) !== u) return;

    if (qr && !codeDemande) {
      codeDemande = true;
      try {
        if (state.creds) {
          state.creds.registered = false;
          state.creds.account = undefined;
        }
        u.code = await s.requestPairingCode(u.phone);
        if (u.phone === OWNER) console.log('📱 CODE DE COUPLAGE :', u.code);
      } catch (e) {
        logErreur('Demande de code')(e);
      }
    }

    if (connection === 'open') {
      Object.assign(u, {
        status: 'connected',
        code: null,
        essais: 0,
        lid: s.user?.lid || null,
      });
      console.log('✅ Connecté :', u.phone);
      u.fileDB(() =>
        pool.query(
          `INSERT INTO sessions (phone_number, connected_at, status)
           VALUES ($1, NOW(), 'connected')`,
          [u.phone],
        ),
      );
    }

    if (connection !== 'close') return;

    s.ev.removeAllListeners('connection.update');
    Object.assign(u, { status: 'connecting', code: null });
    await ecriture;

    const code = lastDisconnect?.error?.output?.statusCode;
    if (code === DisconnectReason.restartRequired) return lancer(u, 500);

    const { loggedOut, badSession, forbidden, connectionReplaced } = DisconnectReason;

    if (code === loggedOut || code === badSession || !state.creds.account) {
      if (u.phone !== OWNER) return supprimerUser(u).catch(logErreur('Suppression'));
      await fs.rm(dossier(u.phone), { recursive: true, force: true });
      u.status = 'disconnected';
      return;
    }

    if (code === forbidden || code === connectionReplaced || ++u.essais > 5) {
      Object.assign(u, { status: 'disconnected', essais: 0 });
      return;
    }

    lancer(u, Math.min(2000 * 2 ** (u.essais - 1), 30000));
  });
}

async function lancer(u, delai = 0) {
  u.status = 'connecting';
  await sleep(delai);
  try {
    await demarrer(u);
  } catch (e) {
    logErreur(`Connexion ${u.phone}`)(e);
    u.status = 'disconnected';
  }
}

async function initialiser(u) {
  await preparerSchema(u);
  await contexte.run(u, async () => {
    await pool.query('DELETE FROM virtbot_sessions');
    await pool.query(`
      UPDATE scheduled_messages
      SET status = 'failed', error = 'Annulé au redémarrage'
      WHERE status = 'pending' AND scheduled_at <= NOW()
    `);
  });
  await lancer(u);
}

// ───────────── SCHEDULER ─────────────
const marquer = (id, status, erreur) =>
  pool.query(
    'UPDATE scheduled_messages SET status = $1, sent_at = NOW(), error = $2 WHERE id = $3',
    [status, erreur, id],
  );

async function destinataires(u, row) {
  if (row.target_type === 'contact' && row.target_jid) return [row.target_jid];
  if (row.target_type !== 'all') return [];

  const moi = [u.sock.user?.id, u.lid].map(normJid).filter(Boolean);

  const r = await pool.query(`
    SELECT MIN(m.chat_jid) AS jid
    FROM messages m
    LEFT JOIN contacts c ON c.jid = m.chat_jid
    WHERE (m.chat_jid LIKE '%@s.whatsapp.net' OR m.chat_jid LIKE '%@lid')
      AND m.chat_jid <> ALL($1::text[])
      AND m.message_timestamp IS NOT NULL
    GROUP BY COALESCE(c.lid, m.chat_jid)
    ORDER BY MAX(m.message_timestamp) DESC
    LIMIT 50`, [moi]);

  return r.rows.map((x) => x.jid);
}

const actif = (u) => users.get(u.phone) === u && u.status === 'connected';

async function traiterEnvois(u) {
  if (u.occupe || !actif(u)) return;
  u.occupe = true;

  try {
    const { rows } = await pool.query(`
      SELECT * FROM scheduled_messages
      WHERE status = 'pending' AND scheduled_at <= NOW()
      ORDER BY scheduled_at ASC LIMIT 20`);

    u.arret = false;
    u.envoi = rows.length > 0;

    for (const row of rows) {
      if (u.arret) {
        await marquer(row.id, 'failed', 'Arrêté par 0');
        continue;
      }
      if (!actif(u)) break;

      await marquer(row.id, 'failed', 'Envoi interrompu');
      const cibles = await destinataires(u, row);
      let envoyes = 0;

      for (const [i, cible] of cibles.entries()) {
        const attente = i ? 8000 + Math.random() * 12000 : 0;
        for (let t = 0; t < attente && !u.arret; t += 500) await sleep(500);
        if (u.arret || !actif(u)) break;

        try {
          await u.sock.sendMessage(cible, { text: row.content });
          envoyes++;
        } catch (e) {
          logErreur('Envoi')(e);
        }
      }

      const complet = cibles.length > 0 && envoyes === cibles.length;
      const bilan = `${envoyes}/${cibles.length} envoyés`;
      await marquer(row.id, complet ? 'sent' : 'failed', complet ? null : bilan);

      if (row.target_type === 'all' && actif(u)) {
        await u.sock.sendMessage(normJid(u.sock.user.id), {
          text: `${u.arret ? '⛔ Envoi arrêté' : '📤 Envoi terminé'} : ${bilan}`,
        });
      }
    }
  } catch (e) {
    logErreur(`Scheduler ${u.phone}`)(e);
  } finally {
    u.occupe = false;
    u.envoi = false;
  }
}

// ───────────── API ─────────────
const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'bot')));

const jeton = (req) =>
  req.get('x-token') ||
  req.get('x-api-key') ||
  decodeURIComponent(/(?:^|;\s*)vb_token=([^;]+)/.exec(req.headers.cookie || '')?.[1] || '');

const poserCookie = (req, res, valeur) =>
  res.cookie('vb_token', valeur, {
    httpOnly: true,
    sameSite: 'lax',
    secure: req.secure,
    maxAge: 30 * 24 * 3600 * 1000,
  });

function trouverUser(req) {
  const t = jeton(req);
  if (!t) return null;
  if (hacher(t) === hacher(API_KEY)) return users.get(OWNER) || null;
  return [...users.values()].find((u) => u.hash === hacher(t)) || null;
}

function route(handler) {
  return async (req, res) => {
    const u = trouverUser(req);
    if (!u) return res.status(401).json({ ok: false, error: 'Non autorisé' });
    try {
      res.json({ ok: true, ...(await contexte.run(u, () => handler(req, u))) });
    } catch (e) {
      logErreur('API')(e);
      res.status(500).json({ ok: false, error: 'Erreur serveur' });
    }
  };
}

const lire = async (sql, params) => (await pool.query(sql, params)).rows;

app.get('/moi', (req, res) => {
  if (hacher(req.query.cle) !== hacher(API_KEY)) return res.sendStatus(401);
  poserCookie(req, res, API_KEY);
  res.redirect('/');
});

const etat = (u) => ({
  botStatus: u?.status || 'disconnected',
  botPhone: u?.phone || null,
  pairingCode: u?.code || null,
  connected: u?.status === 'connected',
  myLid: u?.lid || null,
  go: u?.go || false,
});

app.get('/api/health', (req, res) =>
  res.json({ ok: true, server: 'running', ...etat(trouverUser(req)) }),
);

app.post('/api/login', async (req, res) => {
  const { phoneNumber, invite } = req.body || {};
  const phone = String(phoneNumber || '');

  if (!/^\d{8,15}$/.test(phone)) {
    return res.status(400).json({ ok: false, error: 'Numéro invalide' });
  }

  const nettoyerSession = async () => {
    try {
      await fs.rm(dossier(phone), { recursive: true, force: true });
    } catch {}
    try {
      await brut('DELETE FROM sessions WHERE phone_number = $1', [phone]);
    } catch {}

    const existant = users.get(phone);
    if (existant && existant.schema !== 'public') {
      try {
        await brut(`DROP SCHEMA IF EXISTS ${existant.schema} CASCADE`);
      } catch {}
    }
    users.delete(phone);
  };

  const existant = users.get(phone);

  if (existant) {
    if (trouverUser(req) !== existant) {
      return res.status(409).json({ ok: false, error: 'Numéro déjà enregistré' });
    }
    await nettoyerSession();
    const u = creerUser(phone, existant.hash);
    u.status = 'connecting';
    await preparerSchema(u);
    lancer(u);
    return res.json({ ok: true, message: 'Nouvelle session lancée', phoneNumber: phone });
  }

  if (phone === OWNER) {
    await nettoyerSession();
    const u = creerUser(phone);
    u.status = 'connecting';
    await preparerSchema(u);
    lancer(u);
    return res.json({ ok: true, message: 'Nouvelle session lancée', phoneNumber: phone });
  }

  if (INVITE && hacher(invite) !== hacher(INVITE)) {
    return res.status(401).json({ ok: false, error: 'Non autorisé' });
  }
  if (users.size >= MAX_USERS) {
    return res.status(429).json({ ok: false, error: 'Plus de place' });
  }

  const token = crypto.randomBytes(32).toString('hex');
  const u = creerUser(phone, hacher(token));
  u.status = 'connecting';

  try {
    await fs.mkdir(dossier(phone), { recursive: true });
    await fs.writeFile(`${dossier(phone)}/owner`, u.hash);
    await preparerSchema(u);
  } catch (e) {
    logErreur('Inscription')(e);
    users.delete(phone);
    return res.status(500).json({ ok: false, error: 'Erreur serveur' });
  }

  lancer(u);
  poserCookie(req, res, token);
  res.json({ ok: true, message: 'Connexion lancée', token, phoneNumber: phone });
});

app.post('/api/logout', route(async (req, u) => {
  await u.sock?.logout().catch(() => {});
  if (u.phone !== OWNER) await supprimerUser(u);
  return {};
}));

app.get('/api/status', (req, res) =>
  res.json({ ok: true, ...etat(trouverUser(req)) }),
);

app.get('/api/stats', route(async () => {
  const [r] = await lire(`SELECT
    (SELECT COUNT(*) FROM contacts) AS contacts,
    (SELECT COUNT(*) FROM chats) AS chats,
    (SELECT COUNT(*) FROM messages) AS messages,
    (SELECT COUNT(*) FROM scheduled_messages WHERE status = 'pending') AS pending,
    (SELECT COUNT(*) FROM newyear_sent) AS newyear_sent`);
  return {
    contacts: Number(r.contacts),
    chats: Number(r.chats),
    messages: Number(r.messages),
    scheduledPending: Number(r.pending),
    newyearSent: Number(r.newyear_sent),
  };
}));

app.get('/api/contacts', route(async () => {
  const contacts = await lire(`
    SELECT jid, lid, phone_number, name, push_name, verified_name, notify
    FROM contacts ORDER BY updated_at DESC LIMIT 200`);
  return { count: contacts.length, contacts };
}));

app.get('/api/chats', route(async () => {
  const chats = await lire(`
    SELECT c.jid, c.name, c.last_message_at, c.unread_count,
           ct.phone_number, ct.name AS contact_name
    FROM chats c
    LEFT JOIN contacts ct ON ct.jid = c.jid
    ORDER BY c.last_message_at DESC LIMIT 100`);
  return { count: chats.length, chats };
}));

app.get('/api/messages/:jid', route(async (req) => {
  const messages = await lire(`
    SELECT id, chat_jid, sender_jid, from_me, message_type, content, message_timestamp
    FROM messages WHERE chat_jid = $1
    ORDER BY message_timestamp DESC LIMIT 200`, [req.params.jid]);
  return { count: messages.length, messages };
}));

app.get('/api/scheduled', route(async () => ({
  scheduled: await lire(`
    SELECT id, target_type, target_jid, target_label, content, scheduled_at, status, sent_at, error
    FROM scheduled_messages ORDER BY scheduled_at DESC LIMIT 100`),
})));

app.get('/api/newyear', route(async () => ({
  sent: await lire(`
    SELECT chat_jid, sent_at, message
    FROM newyear_sent ORDER BY sent_at DESC LIMIT 200`),
})));

app.use((req, res) =>
  res.sendFile(path.join(__dirname, 'bot', 'index.html')),
);

// ───────────── DÉMARRAGE ─────────────
function demanderNumero() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) =>
    rl.question('📞 Ton numéro avec indicatif : ', (r) => {
      rl.close();
      resolve(r.replace(/\D/g, ''));
    }),
  );
}

async function main() {
  OWNER = OWNER || (await demanderNumero());
  if (!/^\d{8,15}$/.test(OWNER)) throw new Error('Numéro invalide');

  // Supprimer la session OWNER au démarrage pour forcer un nouveau code
  await fs.rm(dossier(OWNER), { recursive: true, force: true }).catch(() => {});
  try {
    await brut('DELETE FROM sessions WHERE phone_number = $1', [OWNER]);
  } catch {}

  creerUser(OWNER);

  for (const nom of fsSync.readdirSync('.')) {
    const phone = nom.match(/^auth_(\d+)$/)?.[1];
    const fichier = `${nom}/owner`;
    if (phone && phone !== OWNER && fsSync.existsSync(fichier)) {
      creerUser(phone, fsSync.readFileSync(fichier, 'utf8'));
    }
  }

  for (const u of users.values()) {
    await initialiser(u).catch(logErreur(`Démarrage ${u.phone}`));
  }

  setInterval(
    () => users.forEach((u) => contexte.run(u, () => traiterEnvois(u))),
    30000,
  );

  app.listen(PORT, () => {
    console.log(`🚀 Serveur démarré sur http://localhost:${PORT}`);
    console.log(`🔑 Ton compte : http://localhost:${PORT}/moi?cle=${API_KEY}`);
  });
}

main().catch((e) => {
  logErreur('Démarrage')(e);
  process.exit(1);
});