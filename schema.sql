-- Contacts / répertoire
CREATE TABLE IF NOT EXISTS contacts (
  jid TEXT PRIMARY KEY,
  lid TEXT,
  phone_number TEXT,
  name TEXT,
  push_name TEXT,
  verified_name TEXT,
  notify TEXT,
  profile_pic_url TEXT,
  about_status TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Conversations
CREATE TABLE IF NOT EXISTS chats (
  jid TEXT PRIMARY KEY,
  name TEXT,
  last_message_at TIMESTAMPTZ,
  unread_count INT DEFAULT 0,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Messages
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  chat_jid TEXT REFERENCES chats(jid) ON DELETE CASCADE,
  sender_jid TEXT,
  from_me BOOLEAN DEFAULT FALSE,
  message_type TEXT,
  content TEXT,
  message_timestamp BIGINT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Sessions de connexion du bot
CREATE TABLE IF NOT EXISTS sessions (
  id SERIAL PRIMARY KEY,
  phone_number TEXT,
  connected_at TIMESTAMPTZ DEFAULT NOW(),
  disconnected_at TIMESTAMPTZ,
  status TEXT
);

-- Index pour les requêtes fréquentes
CREATE INDEX IF NOT EXISTS idx_messages_chat_jid ON messages(chat_jid);
CREATE INDEX IF NOT EXISTS idx_messages_timestamp ON messages(message_timestamp);
CREATE INDEX IF NOT EXISTS idx_chats_last_message ON chats(last_message_at);

-- Messages programmés
CREATE TABLE IF NOT EXISTS scheduled_messages (
  id SERIAL PRIMARY KEY,
  target_type TEXT NOT NULL,          -- 'contact' ou 'all'
  target_jid TEXT,                    -- JID du contact si target_type = 'contact'
  target_label TEXT,                  -- nom/numéro affiché pour référence
  content TEXT NOT NULL,
  scheduled_at TIMESTAMPTZ NOT NULL,
  status TEXT DEFAULT 'pending',      -- 'pending', 'sent', 'failed', 'cancelled'
  sent_at TIMESTAMPTZ,
  error TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Sessions de conversation VirtBot (machine à états)
CREATE TABLE IF NOT EXISTS virtbot_sessions (
  chat_jid TEXT PRIMARY KEY,
  state TEXT NOT NULL,                -- 'idle', 'awaiting_target_type', 'awaiting_contact', 'awaiting_content', 'awaiting_schedule'
  draft_target_type TEXT,
  draft_target_jid TEXT,
  draft_target_label TEXT,
  draft_content TEXT,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Index
CREATE INDEX IF NOT EXISTS idx_scheduled_status ON scheduled_messages(status);
CREATE INDEX IF NOT EXISTS idx_scheduled_at ON scheduled_messages(scheduled_at);

CREATE TABLE IF NOT EXISTS newyear_sent (
  chat_jid TEXT PRIMARY KEY,
  sent_at TIMESTAMPTZ DEFAULT NOW(),
  message TEXT
);