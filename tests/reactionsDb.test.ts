import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const dir = mkdtempSync(join(tmpdir(), 'reactions-'));
process.env.DATA_DIR = dir;

const { recordSeenMessage, recordReaction, replyInfo, seenMessagesDb } = await import('../src/storage/reactionsDb.js');
const read = () =>
  new Database(join(dir, 'league.db')).prepare('SELECT * FROM chat_reactions ORDER BY reactor_id').all() as Record<string, unknown>[];

describe('reactionsDb', () => {
  beforeAll(() => {
    recordSeenMessage({ msgId: 'm1', chatId: 'g@g.us', chatName: 'Boarz', authorId: 'alice@lid', authorName: 'Alice', text: 'the joke', ts: '2026-10-15T00:00:00Z' });
  });

  it('credits the reacted message author and names a reactor once they speak', () => {
    recordReaction({ targetMsgId: 'm1', chatId: 'g@g.us', reactorId: 'bob@lid', reaction: '😂', ts: '2026-10-15T00:01:00Z' });
    let row = read()[0];
    expect(row).toMatchObject({ group_name: 'Boarz', target_author_name: 'Alice', target_snippet: 'the joke', reactor_name: null, reaction: '😂' });
    recordSeenMessage({ msgId: 'm2', chatId: 'g@g.us', chatName: 'Boarz', authorId: 'bob@lid', authorName: 'Bob', text: 'hi', ts: '2026-10-15T00:02:00Z' });
    row = read()[0];
    expect(row.reactor_name).toBe('Bob');
  });

  it('replaces a changed reaction and marks a removed one', () => {
    recordReaction({ targetMsgId: 'm1', chatId: 'g@g.us', reactorId: 'bob@lid', reaction: '👍', ts: '2026-10-15T00:03:00Z' });
    expect(read()).toHaveLength(1);
    expect(read()[0]).toMatchObject({ reaction: '👍', removed: 0 });
    recordReaction({ targetMsgId: 'm1', chatId: 'g@g.us', reactorId: 'bob@lid', reaction: '', ts: '2026-10-15T00:04:00Z' });
    expect(read()[0]).toMatchObject({ reaction: '👍', removed: 1 });
  });
});

describe('reply capture', () => {
  const G = '120363@g.us';
  const id = (stanza: string, who = 'a@lid') => `false_${G}_${stanza}_${who}`;
  beforeAll(() => {
    recordSeenMessage({ msgId: id('ORIG'), chatId: G, chatName: 'Boarz', authorId: 'a@lid', authorName: 'Alice', text: 'original take', ts: '2026-11-16T10:00:00Z' });
    recordSeenMessage({
      msgId: id('R1', 'b@lid'), chatId: G, chatName: 'Boarz', authorId: 'b@lid', authorName: 'Bob', text: 'bad take',
      ts: '2026-11-16T10:01:00Z', quotedStanza: 'ORIG', quotedAuthorId: 'a@lid', quotedText: 'original take',
    });
    recordSeenMessage({
      msgId: id('R2', 'c@lid'), chatId: G, chatName: 'Boarz', authorId: 'c@lid', authorName: 'Cy', text: 'lol agree with bob',
      ts: '2026-11-16T10:02:00Z', quotedStanza: 'R1', quotedAuthorId: 'b@lid', quotedText: 'bad take',
    });
  });

  it('lists the replies to a message, oldest first, and what it replied to', () => {
    const info = replyInfo(seenMessagesDb(), id('ORIG'));
    expect(info.replyingTo).toBeNull();
    expect(info.replies.map((r) => [r.who, r.text])).toEqual([['Bob', 'bad take']]);
    const bob = replyInfo(seenMessagesDb(), id('R1', 'b@lid'));
    expect(bob.replyingTo).toMatchObject({ who: 'Alice', text: 'original take' });
    expect(bob.replies.map((r) => r.who)).toEqual(['Cy']);
  });

  it('keeps the full text beyond the 200-character snippet', () => {
    const long = 'x'.repeat(500);
    recordSeenMessage({ msgId: id('LONG'), chatId: G, chatName: 'Boarz', authorId: 'a@lid', authorName: 'Alice', text: long, ts: '2026-11-16T11:00:00Z' });
    const row = seenMessagesDb().prepare('SELECT snippet, full_text FROM wa_messages WHERE msg_id = ?').get(id('LONG')) as { snippet: string; full_text: string };
    expect(row.snippet).toHaveLength(200);
    expect(row.full_text).toHaveLength(500);
  });

  it('a later record fills in a quote the first one missed, without overwriting text', () => {
    recordSeenMessage({ msgId: id('LATE', 'b@lid'), chatId: G, chatName: 'Boarz', authorId: 'b@lid', authorName: 'Bob', text: 'first seen without quote', ts: '2026-11-16T12:00:00Z' });
    recordSeenMessage({ msgId: id('LATE', 'b@lid'), chatId: G, chatName: 'Boarz', authorId: 'b@lid', authorName: 'Bob', text: 'first seen without quote', ts: '2026-11-16T12:00:00Z', quotedStanza: 'ORIG', quotedAuthorId: 'a@lid' });
    expect(replyInfo(seenMessagesDb(), id('ORIG')).replies.map((r) => r.text)).toEqual(['bad take', 'first seen without quote']);
  });

  it('migrates an old wa_messages table that has no reply columns', async () => {
    const old = new Database(join(mkdtempSync(join(tmpdir(), 'old-')), 'x.db'));
    old.exec('CREATE TABLE wa_messages (msg_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, chat_name TEXT, author_id TEXT, author_name TEXT, snippet TEXT, ts TEXT NOT NULL)');
    old.prepare("INSERT INTO wa_messages VALUES ('m','g','n','a','A','s','2026-01-01T00:00:00Z')").run();
    const { ensureSeenTables } = await import('../src/storage/reactionsDb.js');
    ensureSeenTables(old);
    ensureSeenTables(old); // idempotent
    const cols = (old.prepare('PRAGMA table_info(wa_messages)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['full_text', 'quoted_stanza', 'quoted_author_id', 'quoted_text']));
    expect(old.prepare('SELECT count(*) c FROM wa_messages').get()).toEqual({ c: 1 });
  });
});

describe('quoteOf', () => {
  it('reads the reply target from the _data envelope', async () => {
    const { quoteOf } = await import('../src/whatsapp/client.js');
    expect(quoteOf(undefined)).toEqual({});
    expect(quoteOf({ body: 'hi' })).toEqual({});
    expect(quoteOf({ quotedStanzaID: 'ABC', quotedParticipant: { _serialized: 'a@lid' }, quotedMsg: { body: 'orig' } })).toEqual({
      quotedStanza: 'ABC', quotedAuthorId: 'a@lid', quotedText: 'orig',
    });
    expect(quoteOf({ quotedStanzaID: 'ABC', quotedParticipant: 'b@lid' })).toEqual({ quotedStanza: 'ABC', quotedAuthorId: 'b@lid' });
  });
});
