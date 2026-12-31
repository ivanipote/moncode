const makeWASocket = require('@whiskeysockets/baileys').default;
const { useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason } = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const P = require('pino');
const qrcode = require('qrcode-terminal');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tousLesChats = [];
let tousLesMessages = [];

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState('./auth_baileys');
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger: P({ level: 'silent' }),
    browser: ['MonBot', 'Chrome', '1.0.0'],
    syncFullHistory: true,
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('messaging-history.set', ({ chats, contacts, messages, syncType }) => {
    console.log(`📦 Historique reçu (syncType: ${syncType})`);
    console.log(`   chats: ${chats?.length || 0}, contacts: ${contacts?.length || 0}, messages: ${messages?.length || 0}`);

    if (chats && chats.length > 0) {
      const map = new Map();
      [...tousLesChats, ...chats].forEach((c) => {
        if (c.id) map.set(c.id, c);
      });
      tousLesChats = Array.from(map.values());
    }

    if (messages && messages.length > 0) {
      // dédupliquer par key.id
      const map = new Map();
      [...tousLesMessages, ...messages].forEach((m) => {
        if (m.key?.id) map.set(m.key.id, m);
      });
      tousLesMessages = Array.from(map.values());
    }
  });

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('📱 Scannez ce QR code avec WhatsApp :');
      qrcode.generate(qr, { small: true });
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
        console.log('⚠️ Déconnecté. Supprime auth_baileys et relance.');
        process.exit(1);
      }
      console.log('❌ Connexion fermée. Reconnexion...');
      await sleep(3000);
      start();
      return;
    }

    if (connection === 'open') {
      console.log('✅ Connecté à WhatsApp !');
      console.log('📞 Mon ID :', sock.user.id);
      console.log('\n⏳ Attente de l\'historique...');
      await sleep(15000);
      analyserEtAfficher();
      process.exit(0);
    }
  });
}

function extraireTexte(msg) {
  if (!msg?.message) return '(pas de contenu)';

  if (msg.message.conversation) return msg.message.conversation;
  if (msg.message.extendedTextMessage?.text) return msg.message.extendedTextMessage.text;
  if (msg.message.imageMessage) return `[Image] ${msg.message.imageMessage.caption || ''}`.trim();
  if (msg.message.videoMessage) return `[Vidéo] ${msg.message.videoMessage.caption || ''}`.trim();
  if (msg.message.audioMessage) return '[Audio]';
  if (msg.message.documentMessage) return `[Document] ${msg.message.documentMessage.fileName || ''}`.trim();
  if (msg.message.stickerMessage) return '[Sticker]';
  if (msg.message.locationMessage) return '[Localisation]';
  if (msg.message.contactMessage) return '[Contact]';

  return '(type non géré)';
}

function analyserEtAfficher() {
  console.log('\n═══════════════════════════════════════');
  console.log('📊 ANALYSE DES CONVERSATIONS RÉCENTES');
  console.log('═══════════════════════════════════════');

  if (tousLesChats.length === 0) {
    console.log('❌ Aucune conversation reçue.');
    return;
  }

  const tries = tousLesChats
    .filter((c) =>
      c.id &&
      !c.id.endsWith('@g.us') &&
      !c.id.endsWith('@newsletter') &&
      !c.id.endsWith('@broadcast') &&
      c.id !== 'status@broadcast'
    )
    .sort((a, b) => (b.conversationTimestamp || 0) - (a.conversationTimestamp || 0));

  console.log(`\n📋 ${tries.length} conversations personnelles trouvées`);
  console.log(`💬 ${tousLesMessages.length} messages en cache\n`);

  tries.slice(0, 2).forEach((chat, index) => {
    const date = chat.conversationTimestamp
      ? new Date(Number(chat.conversationTimestamp) * 1000).toLocaleString('fr-FR')
      : 'date inconnue';

    console.log(`--- Contact #${index + 1} ---`);
    console.log(`   📱 JID : ${chat.id}`);
    console.log(`   🕒 Dernier message : ${date}`);
    console.log(`   💬 Non lus : ${chat.unreadCount || 0}`);

    const msgs = tousLesMessages
      .filter((m) => m.key?.remoteJid === chat.id)
      .sort((a, b) => Number(b.messageTimestamp || 0) - Number(a.messageTimestamp || 0));

    if (msgs.length > 0) {
      const dernier = msgs[0];
      const auteur = dernier.key.fromMe ? 'Moi' : 'Contact';
      const heure = dernier.messageTimestamp
        ? new Date(Number(dernier.messageTimestamp) * 1000).toLocaleString('fr-FR')
        : 'inconnue';

      console.log(`   📨 Dernier message (${auteur}, ${heure}) :`);
      console.log(`      "${extraireTexte(dernier)}"`);
    } else {
      console.log(`   📨 Dernier message : non disponible dans le cache`);
    }

    console.log('');
  });

  console.log('═══════════════════════════════════════');
}

start();