import Database from 'better-sqlite3';
import { resolve } from 'node:path';

// Emoji reactions, recorded by the bot's own WhatsApp Web session.
//
// The GroupRelay phone only ever sees reactions to ITS OWN messages (that is
// all WhatsApp notifies about), and chat exports drop reactions entirely. The
// bot's session is a member of the league groups and receives every
// `message_reaction` event, so it is the only source for "who 😂'd whom".
//
// wa_messages is a slim index of messages the bot has seen (id → author/text),
// so a reaction can be credited to the person who wrote the message.
// chat_reactions holds one row per (message, reactor): WhatsApp allows one
// reaction per person per message, a change replaces it, an empty reaction
// removes it.

let _db: Database.Database | null = null;

function getDb(): Database.Database {
  if (_db) return _db;
  _db = new Database(resolve(process.env.DATA_DIR ?? 'data', 'league.db'));
  _db.pragma('journal_mode = WAL');
  ensureSeenTables(_db);
  return _db;
}

/** The league.db handle this module writes to; the DM router reads wa_messages through it. */
export function seenMessagesDb(): Database.Database {
  return getDb();
}

/** Create wa_messages / chat_reactions when missing (idempotent). */
export function ensureSeenTables(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wa_messages (
      msg_id      TEXT PRIMARY KEY,
      chat_id     TEXT NOT NULL,
      chat_name   TEXT,
      author_id   TEXT,
      author_name TEXT,
      snippet     TEXT,
      ts          TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_wa_messages_author ON wa_messages(author_id, ts);
    CREATE TABLE IF NOT EXISTS chat_reactions (
      target_msg_id      TEXT NOT NULL,
      reactor_id         TEXT NOT NULL,
      chat_id            TEXT NOT NULL,
      group_name         TEXT,
      reaction           TEXT NOT NULL,
      reactor_name       TEXT,
      target_author_id   TEXT,
      target_author_name TEXT,
      target_snippet     TEXT,
      ts                 TEXT NOT NULL,
      removed            INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (target_msg_id, reactor_id)
    );
    CREATE INDEX IF NOT EXISTS idx_chat_reactions_group_ts ON chat_reactions(group_name, ts);
  `);
  // Reply capture + untruncated text (added after the table existed in the wild).
  const cols = new Set((db.prepare('PRAGMA table_info(wa_messages)').all() as { name: string }[]).map((c) => c.name));
  for (const c of ['full_text', 'quoted_stanza', 'quoted_author_id', 'quoted_text']) {
    if (!cols.has(c)) db.exec(`ALTER TABLE wa_messages ADD COLUMN ${c} TEXT`);
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_wa_messages_quoted ON wa_messages(quoted_stanza)');
}

/**
 * Read only: the chat of the latest message by any of `authorIds` in any of `chatIds` at or after
 * `sinceIso` (ts is an ISO string, so text order is time order). Undefined when none.
 */
export function latestSeenChat(
  db: Pick<Database.Database, 'prepare'>,
  authorIds: string[],
  chatIds: string[],
  sinceIso: string,
): string | undefined {
  if (authorIds.length === 0 || chatIds.length === 0) return undefined;
  const a = authorIds.map(() => '?').join(', ');
  const c = chatIds.map(() => '?').join(', ');
  const row = db
    .prepare(`SELECT chat_id FROM wa_messages WHERE author_id IN (${a}) AND chat_id IN (${c}) AND ts >= ? ORDER BY ts DESC LIMIT 1`)
    .get(...authorIds, ...chatIds, sinceIso) as { chat_id: string } | undefined;
  return row?.chat_id;
}

export interface SeenMessage {
  msgId: string;
  chatId: string;
  chatName: string | null;
  authorId: string | null;
  authorName: string | null;
  text: string;
  ts: string;
  /** Bare WhatsApp id of the message this one replies to (the part between chat and participant). */
  quotedStanza?: string | null;
  quotedAuthorId?: string | null;
  quotedText?: string | null;
}

/** Index a message the bot saw, and fill in names on reactions that predate it. */
export function recordSeenMessage(m: SeenMessage): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO wa_messages (msg_id, chat_id, chat_name, author_id, author_name, snippet, ts, full_text, quoted_stanza, quoted_author_id, quoted_text)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(msg_id) DO UPDATE SET
       full_text        = COALESCE(wa_messages.full_text, excluded.full_text),
       quoted_stanza    = COALESCE(wa_messages.quoted_stanza, excluded.quoted_stanza),
       quoted_author_id = COALESCE(wa_messages.quoted_author_id, excluded.quoted_author_id),
       quoted_text      = COALESCE(wa_messages.quoted_text, excluded.quoted_text)`,
  ).run(
    m.msgId, m.chatId, m.chatName, m.authorId, m.authorName, m.text.slice(0, 200), m.ts,
    m.text || null, m.quotedStanza ?? null, m.quotedAuthorId ?? null, m.quotedText ?? null,
  );
  if (m.authorId && m.authorName) {
    db.prepare(`UPDATE chat_reactions SET reactor_name = ? WHERE reactor_id = ? AND reactor_name IS NULL`).run(
      m.authorName,
      m.authorId,
    );
    db.prepare(
      `UPDATE chat_reactions SET target_author_name = ? WHERE target_author_id = ? AND target_author_name IS NULL`,
    ).run(m.authorName, m.authorId);
  }
}

export interface SeenReaction {
  targetMsgId: string;
  chatId: string;
  reactorId: string;
  reaction: string; // '' = removed
  ts: string;
}

export function recordReaction(r: SeenReaction): void {
  const db = getDb();
  if (!r.reaction) {
    db.prepare(`UPDATE chat_reactions SET removed = 1, ts = ? WHERE target_msg_id = ? AND reactor_id = ?`).run(
      r.ts,
      r.targetMsgId,
      r.reactorId,
    );
    return;
  }
  const target = db
    .prepare(`SELECT chat_name, author_id, author_name, snippet FROM wa_messages WHERE msg_id = ?`)
    .get(r.targetMsgId) as
    | { chat_name: string | null; author_id: string | null; author_name: string | null; snippet: string | null }
    | undefined;
  const chatName =
    target?.chat_name ??
    ((db.prepare(`SELECT chat_name FROM wa_messages WHERE chat_id = ? AND chat_name IS NOT NULL ORDER BY ts DESC LIMIT 1`).get(r.chatId) as
      | { chat_name: string }
      | undefined)?.chat_name ?? null);
  const reactorName =
    (db.prepare(`SELECT author_name FROM wa_messages WHERE author_id = ? AND author_name IS NOT NULL ORDER BY ts DESC LIMIT 1`).get(r.reactorId) as
      | { author_name: string }
      | undefined)?.author_name ?? null;
  db.prepare(
    `INSERT INTO chat_reactions
       (target_msg_id, reactor_id, chat_id, group_name, reaction, reactor_name,
        target_author_id, target_author_name, target_snippet, ts, removed)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
     ON CONFLICT(target_msg_id, reactor_id) DO UPDATE SET
       reaction = excluded.reaction, ts = excluded.ts, removed = 0,
       group_name = COALESCE(excluded.group_name, chat_reactions.group_name),
       reactor_name = COALESCE(excluded.reactor_name, chat_reactions.reactor_name)`,
  ).run(
    r.targetMsgId,
    r.reactorId,
    r.chatId,
    chatName,
    r.reaction,
    reactorName,
    target?.author_id ?? null,
    target?.author_name ?? null,
    target?.snippet ?? null,
    r.ts,
  );
}

/** The bare id inside a serialized message id: "false_<chat>_<ID>_<participant>" -> "<ID>". */
export function stanzaOf(msgId: string): string | null {
  const parts = msgId.split('_');
  return parts.length >= 3 ? parts[2] : null;
}

export interface ReplyRef { msgId: string | null; who: string; authorId: string | null; text: string; ts: string | null }
export interface ReplyInfo {
  /** The message this one replied to (null when it is not a reply, or the original was never seen). */
  replyingTo: ReplyRef | null;
  /** Messages that replied to this one, oldest first. */
  replies: ReplyRef[];
}

/** Who replied to a message, and what it replied to. Reads wa_messages only. */
export function replyInfo(db: Database.Database, msgId: string): ReplyInfo {
  const stanza = stanzaOf(msgId);
  const row = db
    .prepare('SELECT quoted_stanza, quoted_author_id, quoted_text FROM wa_messages WHERE msg_id = ?')
    .get(msgId) as { quoted_stanza: string | null; quoted_author_id: string | null; quoted_text: string | null } | undefined;
  let replyingTo: ReplyRef | null = null;
  if (row?.quoted_stanza) {
    const orig = db
      .prepare(`SELECT msg_id, author_id, author_name, COALESCE(full_text, snippet) AS text, ts FROM wa_messages WHERE msg_id LIKE ? ESCAPE '\\' LIMIT 1`)
      .get(`%\\_${row.quoted_stanza.replace(/[%_\\]/g, '\\$&')}\\_%`) as { msg_id: string; author_id: string | null; author_name: string | null; text: string | null; ts: string } | undefined;
    replyingTo = orig
      ? { msgId: orig.msg_id, who: orig.author_name ?? '', authorId: orig.author_id, text: orig.text ?? '', ts: orig.ts }
      : { msgId: null, who: '', authorId: row.quoted_author_id, text: row.quoted_text ?? '', ts: null };
  }
  const replies = stanza
    ? (db
        .prepare(`SELECT msg_id, author_id, author_name, COALESCE(full_text, snippet) AS text, ts FROM wa_messages WHERE quoted_stanza = ? ORDER BY ts ASC`)
        .all(stanza) as { msg_id: string; author_id: string | null; author_name: string | null; text: string | null; ts: string }[]).map((r) => ({
        msgId: r.msg_id, who: r.author_name ?? '', authorId: r.author_id, text: r.text ?? '', ts: r.ts,
      }))
    : [];
  return { replyingTo, replies };
}
