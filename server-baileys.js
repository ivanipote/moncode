const makeWASocket = require('@whiskeysockets/baileys').default;
const { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const P = require('pino');
const qrcode = require('qrcode-terminal');

const CONTACT_NUMBER = '2250566277138'; // 0566277138
const MESSAGE = '✅ Test Baileys : message envoyé depuis mon compte principal.';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState('./auth_baileys');
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    printQRInTerminal: false,
    logger: P({ level: 'silent' }),
    browser: ['MonBot', 'Chrome', '1.0.0'],
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('📱 Scannez ce QR code avec WhatsApp :');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'close') {
      const statusCode = new Boom(lastDisconnect?.error)?.output?.statusCode;
      console.log('❌ Connexion fermée. Code :', statusCode);
      if (statusCode !== DisconnectReason.loggedOut) {
        console.log('🔄 Reconnexion...');
        await sleep(3000);
        start();
      } else {
        console.log('⚠️ Déconnecté. Supprime le dossier auth_baileys et relance.');
        process.exit(1);
      }
    }

    if (connection === 'open') {
      console.log('✅ Connecté à WhatsApp !');
      console.log('📞 Mon ID :', sock.user.id);

      await sleep(3000);
      await envoyerMessage(sock);
    }
  });
}

async function envoyerMessage(sock) {
  try {
    const [result] = await sock.onWhatsApp(CONTACT_NUMBER);
    console.log('🔎 onWhatsApp =>', result);

    if (!result || !result.exists) {
      console.error(`❌ Le numéro ${CONTACT_NUMBER} n'est pas sur WhatsApp.`);
      process.exit(1);
    }

    const jid = result.jid;
    console.log('📤 Envoi vers :', jid);

    const sent = await sock.sendMessage(jid, { text: MESSAGE });
    console.log('✅ Message envoyé. ID :', sent.key.id);
    console.log('📊 Status initial :', sent.status);

    sock.ev.on('messages.update', (updates) => {
      for (const u of updates) {
        if (u.key?.id === sent.key.id) {
          console.log('📊 Mise à jour status :', u.update?.status);
        }
      }
    });

    await sleep(8000);
    console.log('🎯 Test terminé.');
    process.exit(0);
  } catch (err) {
    console.error('❌ Échec :', err.message);
    process.exit(1);
  }
}

start();