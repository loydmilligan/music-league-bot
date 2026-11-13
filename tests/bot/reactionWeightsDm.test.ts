import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { openWeightStore } from '../../src/bot/reactionWeights.js';
import { createWeightsDm } from '../../src/bot/reactionWeightsDm.js';

const OWNER = 'owner@lid';

function setup() {
  const d = new Database(':memory:');
  d.exec(`CREATE TABLE players (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE player_identities (id INTEGER PRIMARY KEY, player_id INT, league_id INT, identity_type TEXT, identifier TEXT);
    INSERT INTO players VALUES (69,'Ronnie Bertolina'),(2,'Dave S'),(3,'Dave K');
    INSERT INTO player_identities (player_id, identity_type, identifier) VALUES (69,'whatsapp','Ron Bertolina'),(2,'whatsapp','Dave S'),(3,'whatsapp','Dave K');`);
  const store = openWeightStore(d);
  const sent: Array<[string, string]> = [];
  let n = 0;
  let t = 0;
  const dm = createWeightsDm({
    store,
    isOwner: async (a) => a === OWNER,
    sendText: async (to, text) => { sent.push([to, text]); return `m${++n}`; },
    now: () => t,
    log: () => {},
  });
  const say = async (body: string, author = OWNER) => {
    const react = vi.fn(async () => {});
    const handled = await dm.onMessage({ from: 'dm@lid', author, body, react });
    return { handled, react };
  };
  return { dm, store, sent, say, last: () => sent[sent.length - 1][1], lastId: () => `m${n}`, advance: (ms: number) => (t += ms) };
}

describe('rlbs DM flow', () => {
  it('add: thumbs up, prompt, reaction saves, confirmation', async () => {
    const s = setup();
    const { handled, react } = await s.say('rlbs-p berto zorba 30');
    expect(handled).toBe(true);
    expect(react).toHaveBeenCalledWith('👍');
    expect(s.last()).toContain('when Ronnie Bertolina says "zorba" · 30%');
    expect(s.last()).toContain('React to this message');
    await s.dm.onReaction({ msgId: s.lastId(), chatId: 'dm@lid', senderId: OWNER, emoji: '🇬🇷' });
    expect(s.store.all()).toEqual([expect.objectContaining({ who: 'player:69', word: 'zorba', chance: 0.3, emoji: '🇬🇷' })]);
    expect(s.last()).toMatch(/^✅ Saved #1 🇬🇷 when Ronnie Bertolina says "zorba" · 30%/);
  });

  it('content add reads back the trigger', async () => {
    const s = setup();
    await s.say('rlbs-c zorba berto .5');
    expect(s.last()).toContain('someone says "zorba" about berto · 50%');
    await s.dm.onReaction({ msgId: s.lastId(), chatId: 'dm@lid', senderId: OWNER, emoji: '🏛️' });
    expect(s.store.list('content')).toHaveLength(1);
  });

  it('ignores non-owners, other messages, other reactors, removed reactions, expired prompts', async () => {
    const s = setup();
    expect((await s.say('rlbs-p berto !', 'someone@lid')).handled).toBe(false);
    expect((await s.say('hello')).handled).toBe(false);
    await s.say('rlbs-p berto !');
    const id = s.lastId();
    await s.dm.onReaction({ msgId: 'other', chatId: 'dm@lid', senderId: OWNER, emoji: '🇬🇷' });
    await s.dm.onReaction({ msgId: id, chatId: 'dm@lid', senderId: 'someone@lid', emoji: '🇬🇷' });
    await s.dm.onReaction({ msgId: id, chatId: 'dm@lid', senderId: OWNER, emoji: '' });
    expect(s.store.all()).toHaveLength(0);
    s.advance(16 * 60_000);
    await s.dm.onReaction({ msgId: id, chatId: 'dm@lid', senderId: OWNER, emoji: '🇬🇷' });
    expect(s.store.all()).toHaveLength(0);
  });

  it('ambiguous name asks for more of it', async () => {
    const s = setup();
    await s.say('rlbs-p dave !');
    expect(s.last()).toContain('matches 2 people');
  });

  it('list, filter, rm', async () => {
    const s = setup();
    await s.say('rlbs-p berto !.3');
    await s.dm.onReaction({ msgId: s.lastId(), chatId: 'dm@lid', senderId: OWNER, emoji: '🇬🇷' });
    await s.say('rlbs-p list');
    expect(s.last()).toContain('#1 🇬🇷 anything Ronnie Bertolina sends · 30%');
    await s.say('rlbs-p berto');
    expect(s.last()).toContain('#1');
    await s.say('rlbs-p nobody');
    expect(s.last()).toContain('No personal weights for "nobody"');
    await s.say('rlbs-c rm 1');
    expect(s.last()).toContain('No content weight #1');
    await s.say('rlbs-p rm 1');
    expect(s.last()).toContain('Removed #1');
    expect(s.store.all()).toHaveLength(0);
  });

  it('help and errors reply', async () => {
    const s = setup();
    await s.say('rlbs help');
    expect(s.last()).toContain('rlbs-p <name>');
    expect(s.last()).toContain('rlbs-c <word>');
    expect(s.last()).toContain('WHICH ONE WINS');
    await s.say('rlbs-p help');
    expect(s.last()).toContain('PERSONAL');
    expect(s.last()).not.toContain('CONTENT —');
    await s.say('rlbs-c help');
    expect(s.last()).toContain('CONTENT');
    expect(s.last()).not.toContain('PERSONAL —');
    await s.say('rlbs-p berto zorba 500');
    expect(s.last()).toContain("isn't a percentage");
  });
});
