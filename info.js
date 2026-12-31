const makeWASocket = require('@whiskeysockets/baileys').default;
const { useMultiFileAuthState, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const P = require('pino');

const MON_NUMERO = '2250503588336'; // ton numéro principal (avec le 0)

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

      // 1. Infos du compte connecté
      console.log('📞 Mon ID :', sock.user.id);
      console.log('📛 Mon nom (pushName) :', sock.user.name);

      // 2. Infos via onWhatsApp sur mon propre numéro
      const [monResult] = await sock.onWhatsApp(MON_NUMERO);
      console.log('\n🔎 onWhatsApp(mon numéro) =>', monResult);

      const monJid = monResult?.jid || sock.user.id;

      // 3. Statut "À propos"
      try {
        const status = await sock.fetchStatus(monJid);
        console.log('📝 Statut (About) :', status?.status || '(vide)');
      } catch (e) {
        console.log('📝 Statut : impossible à récupérer ->', e.message);
      }

      // 4. Photo de profil
      try {
        const pp = await sock.profilePictureUrl(monJid, 'image');
        console.log('🖼️ Photo de profil URL :', pp);
      } catch (e) {
        console.log('🖼️ Photo de profil : aucune (ou privée)');
      }

      // 5. Liste des contacts (aperçu des 20 premiers)
      try {
        const contacts = Object.values(store.contacts || {});
        console.log(`\n👥 Nombre de contacts en cache : ${contacts.length}`);
        contacts.slice(0, 20).forEach((c, i) => {
          console.log(`   ${i + 1}. ${c.name || c.notify || 'Sans nom'} — ${c.id}`);
        });
      } catch (e) {
        console.log('👥 Contacts : impossible ->', e.message);
      }

      console.log('\n🎯 Exploration terminée.');
      process.exit(0);
    }
  });
}

start();