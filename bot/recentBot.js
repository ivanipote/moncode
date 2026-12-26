const makeWASocket = require('@whiskeysockets/baileys').default;
const {
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  DisconnectReason,
  jidNormalizedUser,
} = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const P = require('pino');
const readline = require('readline');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let tousLesChats = [];
let tousLesMessages = [];
let contactsMap = new Map();
let pushNamesMap = new Map();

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

function ajouterContacts(liste = []) {
  if (!Array.isArray(liste)) return;

  liste.forEach((c) => {
    if (!c) return;

    // Debug : afficher les 2 premiers contacts bruts
    if (contactsMap.size < 2) {
      console.log('🔍 Contact brut :', JSON.stringify(c, null, 2));
    }

    const cles = new Set();
    if (c.id) cles.add(c.id);
    if (c.lid) cles.add(c.lid);
    if (c.phoneNumber) cles.add(c.phoneNumber);

    cles.forEach((cle) => {
      const existant = contactsMap.get(cle) || {};
      contactsMap.set(cle, { ...existant, ...c });
    });
  });
}

function extrairePushNames(messages = []) {
  if (!Array.isArray(messages)) return;

  messages.forEach((m) => {
    const jid = m?.key?.remoteJid;
    const pushName = m?.pushName || m?.verifiedBizName;
    if (jid && pushName) {
      pushNamesMap.set(jid, pushName);
    }
  });
}

function infosContact(chat) {
  let c = contactsMap.get(chat.id);

  if (!c) {
    for (const val of contactsMap.values()) {
      if (val.id === chat.id || val.lid === chat.id) {
        c = val;
        break;
      }
    }
  }

  let pushName = pushNamesMap.get(chat.id);
  if (!pushName) {
    const msgAvecNom = tousLesMessages.find(
      (m) => m.key?.remoteJid === chat.id && m.pushName
    );
    pushName = msgAvecNom?.pushName;
  }

  const nomBrut =
    c?.name ||
    c?.verifiedName ||
    c?.notify ||
    pushName ||
    '';

  const nom = nomBrut && !nomBrut.startsWith('+')
    ? nomBrut
    : '(pas de nom)';

  let numero = 'non disponible';
  const sourceNum = c?.phoneNumber || (c?.id?.endsWith('@s.whatsapp.net') ? c.id : null);
  if (sourceNum) {
    numero = '+' + jidNormalizedUser(sourceNum).split('@')[0];
  } else if (chat.id.endsWith('@s.whatsapp.net')) {
    numero = '+' + jidNormalizedUser(chat.id).split('@')[0];
  }

  return { nom, numero };
}

async function start(phoneNumber) {
  if (!phoneNumber) {
    phoneNumber = await demanderNumero();
  }

  if (!/^\d+$/.test(phoneNumber)) {
    console.error('❌ Numéro invalide. Utilisez uniquement des chiffres (indicatif pays inclus).');
    process.exit(1);
  }

  console.log(`\n🔗 Connexion avec le numéro : ${phoneNumber}\n`);

  const sessionPath = `./auth_${phoneNumber}`;
  const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    auth: state,
    logger: P({ level: 'silent' }),
    browser: ['RecentBot', 'Chrome', '1.0.0'],
    syncFullHistory: true,
  });

  sock.ev.on('creds.update', saveCreds);

  let codeDemande = false;

  sock.ev.on('messaging-history.set', ({ chats, contacts, messages, syncType }) => {
    console.log(`📦 Historique reçu (syncType: ${syncType})`);
    console.log(`   chats: ${chats?.length || 0}, contacts: ${contacts?.length || 0}, messages: ${messages?.length || 0}`);

    if (chats?.length) {
      const map = new Map();
      [...tousLesChats, ...chats].forEach((c) => {
        if (c.id) map.set(c.id, c);
      });
      tousLesChats = Array.from(map.values());
    }

    if (messages?.length) {
      const map = new Map();
      [...tousLesMessages, ...messages].forEach((m) => {
        if (m.key?.id) map.set(m.key.id, m);
      });
      tousLesMessages = Array.from(map.values());
      extrairePushNames(messages);
    }

    if (contacts?.length) {
      ajouterContacts(contacts);
    }
  });

  sock.ev.on('contacts.upsert', ajouterContacts);
  sock.ev.on('contacts.update', ajouterContacts);

  sock.ev.on('messages.upsert', ({ messages }) => {
    if (!messages?.length) return;

    const map = new Map();
    [...tousLesMessages, ...messages].forEach((m) => {
      if (m.key?.id) map.set(m.key.id, m);
    });
    tousLesMessages = Array.from(map.values());

    extrairePushNames(messages);

    // 🔍 Debug des nouveaux messages
    messages.forEach((m) => {
      console.log('🔍 Nouveau message :', {
        jid: m.key?.remoteJid,
        fromMe: m.key?.fromMe,
        pushName: m.pushName,
        verifiedBizName: m.verifiedBizName,
        participant: m.key?.participant,
        remoteJidAlt: m.key?.remoteJidAlt,
      });
    });
  });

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
        start(phoneNumber);
        return;
      }

      if (statusCode === DisconnectReason.loggedOut) {
        console.log('⚠️ Déconnecté. Supprime le dossier auth et relance.');
        process.exit(1);
      }

      console.log('❌ Connexion fermée. Reconnexion...');
      await sleep(3000);
      start(phoneNumber);
      return;
    }

    if (connection === 'open') {
      console.log('✅ Connecté avec succès !');
      console.log('📞 Mon ID :', sock.user.id);
      console.log('\n⏳ Attente de l\'historique...\n');

      await sleep(15000);
      afficher10DernieresConversations();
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

function afficher10DernieresConversations() {
  console.log('═══════════════════════════════════════');
  console.log('📊 10 DERNIÈRES CONVERSATIONS');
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
    .sort((a, b) => (b.conversationTimestamp || 0) - (a.conversationTimestamp || 0))
    .slice(0, 10);

  console.log(`\n📋 ${tries.length} conversations personnelles trouvées`);
  console.log(`💬 ${tousLesMessages.length} messages en cache`);
  console.log(`👥 ${contactsMap.size} entrées dans le répertoire`);
  console.log(`🏷️  ${pushNamesMap.size} pushNames collectés\n`);

  const debutJour = new Date();
  debutJour.setHours(0, 0, 0, 0);
  const timestampDebutJour = Math.floor(debutJour.getTime() / 1000);
  const msgsAujourdhui = tousLesMessages.filter(
    (m) => Number(m.messageTimestamp || 0) >= timestampDebutJour
  );
  console.log(`📅 Messages d'aujourd'hui : ${msgsAujourdhui.length}\n`);

  tries.forEach((chat, index) => {
    const date = chat.conversationTimestamp
      ? new Date(Number(chat.conversationTimestamp) * 1000).toLocaleString('fr-FR')
      : 'date inconnue';

    const { nom, numero } = infosContact(chat);

    console.log(`--- Contact #${index + 1} ---`);
    console.log(`   📱 JID : ${chat.id}`);
    console.log(`   📛 Nom : ${nom}`);
    console.log(`   ☎️  Numéro : ${numero}`);
    console.log(`   🕒 Dernier message : ${date}`);
    console.log(`   💬 Non lus : ${chat.unreadCount || 0}`);

    // Récupérer tous les messages du chat, triés du plus récent au plus ancien
    const msgs = tousLesMessages
      .filter((m) => m.key?.remoteJid === chat.id)
      .sort((a, b) => Number(b.messageTimestamp || 0) - Number(a.messageTimestamp || 0));

    if (msgs.length > 0) {
      console.log(`   📨 Dernier message (${msgs[0].key.fromMe ? 'Moi' : 'Contact'}, ${msgs[0].messageTimestamp ? new Date(Number(msgs[0].messageTimestamp) * 1000).toLocaleString('fr-FR') : 'inconnue'}) :`);
      console.log(`      "${extraireTexte(msgs[0])}"`);

      // ✅ Afficher tout l'historique de la discussion (limité à 20 messages pour lisibilité)
      const limite = Math.min(msgs.length, 20);
      console.log(`   📜 Discussion complète (${limite}/${msgs.length} messages) :`);
      for (let i = 0; i < limite; i++) {
        const m = msgs[i];
        const auteur = m.key.fromMe ? 'Moi' : 'Contact';
        const heure = m.messageTimestamp
          ? new Date(Number(m.messageTimestamp) * 1000).toLocaleString('fr-FR')
          : 'inconnue';
        console.log(`      [${heure}] ${auteur} : "${extraireTexte(m)}"`);
      }
      if (msgs.length > limite) {
        console.log(`      ... et ${msgs.length - limite} autres messages`);
      }
    } else {
      console.log(`   📨 Aucun message en cache pour ce chat`);
    }

    console.log('');
  });

  console.log('═══════════════════════════════════════');
}

start();