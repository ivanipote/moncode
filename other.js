const makeWASocket = require('@whiskeysockets/baileys').default;
const { useMultiFileAuthState, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const P = require('pino');

const CONTACT_NUMBER = '2250566277138'; // ton contact secondaire

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState('./auth_baileys');
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger: P({ level: 'silent' }),
    browser: ['MonBot', 'Chrome', '1.0.0'],
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection } = update;

    if (connection === 'open') {
      console.log('✅ Connecté à WhatsApp !\n');
      console.log('📞 Compte émetteur :', sock.user.id);

      await sleep(2000);
      await explorerContact(sock);
      process.exit(0);
    }
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function explorerContact(sock) {
  try {
    // 1. Vérifier si le numéro est sur WhatsApp
    const [result] = await sock.onWhatsApp(CONTACT_NUMBER);
    console.log('\n🔎 onWhatsApp =>', result);

    if (!result || !result.exists) {
      console.error(`❌ Le numéro ${CONTACT_NUMBER} n'est pas sur WhatsApp.`);
      return;
    }

    const jid = result.jid;
    console.log('📱 JID du contact :', jid);

    // 2. Statut "À propos"
    try {
      const status = await sock.fetchStatus(jid);
      console.log('📝 Statut (About) :', status?.status || '(vide)');
      console.log('⏱️  Dernière mise à jour :', status?.setAt || 'inconnue');
    } catch (e) {
      console.log('📝 Statut : impossible à récupérer ->', e.message);
    }

    // 3. Photo de profil
    try {
      const pp = await sock.profilePictureUrl(jid, 'image');
      console.log('🖼️ Photo de profil URL :', pp);
    } catch (e) {
      console.log('🖼️ Photo de profil : aucune (ou privée)');
    }

    // 4. Présence (en ligne / hors ligne)
    try {
      await sock.presenceSubscribe(jid);
      console.log('👀 Abonné à la présence...');

      sock.ev.on('presence.update', ({ id, presences }) => {
        if (id === jid) {
          console.log('🟢 Présence :', presences);
        }
      });
    } catch (e) {
      console.log('🟢 Présence : impossible ->', e.message);
    }

    await sleep(5000); // laisser le temps de recevoir les mises à jour de présence
    console.log('\n🎯 Exploration terminée.');
  } catch (err) {
    console.error('❌ Erreur :', err.message);
  }
}

start();