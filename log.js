const makeWASocket = require('@whiskeysockets/baileys').default;
const { useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason } = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const P = require('pino');
const readline = require('readline');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function demanderNumero() {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    rl.question('📞 Entrez votre numéro de téléphone (ex: 2250566277138) : ', (answer) => {
      rl.close();
      resolve(answer.trim().replace(/\s+/g, ''));
    });
  });
}

async function start() {
  const phoneNumber = await demanderNumero();

  if (!/^\d+$/.test(phoneNumber)) {
    console.error('❌ Numéro invalide. Utilisez uniquement des chiffres (indicatif pays inclus).');
    process.exit(1);
  }

  console.log(`\n🔗 Connexion avec le numéro : ${phoneNumber}\n`);

  const { state, saveCreds } = await useMultiFileAuthState(`./auth_${phoneNumber}`);
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger: P({ level: 'silent' }),
    browser: ['MonBot', 'Chrome', '1.0.0'],
  });

  sock.ev.on('creds.update', saveCreds);

  let codeDemande = false;

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr && !codeDemande) {
      codeDemande = true;
      try {
        const code = await sock.requestPairingCode(phoneNumber);
        console.log('═══════════════════════════════════════');
        console.log('📱 CODE DE COUPLAGE :', code);
        console.log('➡️  Tape ce code dans WhatsApp (Entrer le code)');
        console.log('═══════════════════════════════════════\n');
      } catch (e) {
        console.error('❌ Échec demande code :', e.message);
      }
    }

    if (connection === 'close') {
      const statusCode = new Boom(lastDisconnect?.error)?.output?.statusCode;

      if (statusCode === DisconnectReason.restartRequired) {
        console.log('🔄 Reconnexion requise...');
        await sleep(1000);
        start();
        return;
      }

      if (statusCode === DisconnectReason.loggedOut) {
        console.log('⚠️ Déconnecté. Supprime le dossier auth et relance.');
        process.exit(1);
      }

      console.log('❌ Connexion fermée. Reconnexion...');
      await sleep(3000);
      start();
      return;
    }

    if (connection === 'open') {
      console.log('✅ Connecté avec succès !');
      console.log('📞 Mon ID :', sock.user.id);
      console.log('📛 Mon nom :', sock.user.name);
      process.exit(0);
    }
  });
}

start();