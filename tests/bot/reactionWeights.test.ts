import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import {
  insideJokes, matchWeights, openWeightStore, parseChance, parseWeightCommand, type WeightRecord,
} from '../../src/bot/reactionWeights.js';

function db() {
  const d = new Database(':memory:');
  d.exec(`CREATE TABLE players (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE player_identities (id INTEGER PRIMARY KEY, player_id INT, league_id INT, identity_type TEXT, identifier TEXT);
    INSERT INTO players VALUES (69,'Ronnie Bertolina'),(2,'Dave Steingart'),(3,'Dave Koziol');
    INSERT INTO player_identities (player_id, identity_type, identifier) VALUES
      (69,'whatsapp','~ Ron Bertolina'),(69,'whatsapp','+1 (916) 555-0101'),(2,'whatsapp','Dave S'),(3,'whatsapp','Dave K');`);
  return d;
}

describe('parseChance', () => {
  it('blank is 100%, fractions and percents both work', () => {
    expect(parseChance(undefined)).toBe(1);
    expect(parseChance('.3')).toBe(0.3);
    expect(parseChance('0.05')).toBe(0.05);
    expect(parseChance('30')).toBe(0.3);
    expect(parseChance('1')).toBe(0.01);
    expect(parseChance('100%')).toBe(1);
    expect(parseChance('0')).toBeNull();
    expect(parseChance('150')).toBeNull();
    expect(parseChance('.005')).toBeNull();
  });
});

describe('parseWeightCommand', () => {
  const p = parseWeightCommand;
  it('ignores other text', () => {
    expect(p('hello')).toBeNull();
    expect(p('rlbsx')).toBeNull();
  });
  it('help', () => {
    expect(p('rlbs')).toEqual({ op: 'help' });
    expect(p('rlbs help')).toEqual({ op: 'help' });
    expect(p('RLBS ?')).toEqual({ op: 'help' });
    expect(p('rlbs-p')).toEqual({ op: 'help', kind: 'personal' });
    expect(p('rlbs-p help')).toEqual({ op: 'help', kind: 'personal' });
    expect(p('rlbs-content help')).toEqual({ op: 'help', kind: 'content' });
  });
  it('personal add forms', () => {
    expect(p('rlbs-p berto !')).toEqual({ op: 'add', kind: 'personal', name: 'berto', word: '!', chance: 1 });
    expect(p('rlbs-personal Berto !.3')).toEqual({ op: 'add', kind: 'personal', name: 'berto', word: '!', chance: 0.3 });
    expect(p('rlbs-p berto !,30')).toEqual({ op: 'add', kind: 'personal', name: 'berto', word: '!', chance: 0.3 });
    expect(p('rlbs-p berto Zorba 50')).toEqual({ op: 'add', kind: 'personal', name: 'berto', word: 'zorba', chance: 0.5 });
    expect(p('rlbs-p berto 25')).toEqual({ op: 'add', kind: 'personal', name: 'berto', word: '!', chance: 0.25 });
    expect(p('rlbs-p berto big fat .4')).toMatchObject({ word: 'big fat', chance: 0.4 });
  });
  it('content add forms', () => {
    expect(p('rlbs-c zorba berto .5')).toEqual({ op: 'add', kind: 'content', name: 'berto', word: 'zorba', chance: 0.5 });
    expect(p('rlbs-content zorba !')).toEqual({ op: 'add', kind: 'content', name: '!', word: 'zorba', chance: 1 });
    expect(p('rlbs-c zorba 20')).toEqual({ op: 'add', kind: 'content', name: '!', word: 'zorba', chance: 0.2 });
  });
  it('list and rm', () => {
    expect(p('rlbs-p list')).toEqual({ op: 'list', kind: 'personal' });
    expect(p('rlbs-c ls')).toEqual({ op: 'list', kind: 'content' });
    expect(p('rlbs-p berto')).toEqual({ op: 'list', kind: 'personal', filter: 'berto' });
    expect(p('rlbs-c zorba')).toEqual({ op: 'list', kind: 'content', filter: 'zorba' });
    expect(p('rlbs-p rm 4')).toEqual({ op: 'rm', kind: 'personal', id: 4 });
    expect(p('rlbs-c rm #12')).toEqual({ op: 'rm', kind: 'content', id: 12 });
    expect(p('rlbs-c rm x')).toMatchObject({ op: 'error' });
  });
  it('errors', () => {
    expect(p('rlbs-p berto zorba 500')).toMatchObject({ op: 'error' });
    expect(p('rlbs-c zorba berto dave')).toMatchObject({ op: 'error' });
  });
});

describe('store', () => {
  it('saves, replaces same trigger, lists, removes by kind', () => {
    const s = openWeightStore(db());
    const a = s.save({ kind: 'personal', who: 'player:69', whoLabel: 'Ronnie Bertolina', word: '!', chance: 0.3 }, '🇬🇷').record;
    const b = s.save({ kind: 'personal', who: 'player:69', whoLabel: 'Ronnie Bertolina', word: '!', chance: 0.5 }, '🫒');
    expect(b.replaced).toBe(a.id);
    expect(s.all()).toHaveLength(1);
    expect(s.all()[0]).toMatchObject({ emoji: '🫒', chance: 0.5 });
    expect(s.remove('content', b.record.id)).toBeUndefined();
    expect(s.remove('personal', b.record.id)?.emoji).toBe('🫒');
    expect(s.all()).toHaveLength(0);
  });
  it('finds players and resolves senders', () => {
    const s = openWeightStore(db());
    expect(s.findPlayers('berto').map((h) => h.id)).toEqual([69]);
    expect(s.findPlayers('dave')).toHaveLength(2);
    expect(s.senderPlayer('x@lid', 'Ron Bertolina')).toBe(69);
    expect(s.senderPlayer('19165550101@c.us')).toBe(69);
    expect(s.senderPlayer('x@lid', 'Someone')).toBeNull();
  });
});

const rec = (o: Partial<WeightRecord>): WeightRecord => ({
  id: 1, kind: 'personal', who: 'player:69', whoLabel: 'Berto', word: '!', chance: 0.3, emoji: '🇬🇷', ...o,
});

describe('matchWeights', () => {
  const recs = [
    rec({ id: 1 }),
    rec({ id: 2, word: 'zorba', chance: 0.2, emoji: '🕺' }),
    rec({ id: 3, kind: 'content', who: '!', whoLabel: '!', word: 'ouzo', chance: 0.9, emoji: '🥃' }),
    rec({ id: 4, kind: 'content', who: 'berto', whoLabel: 'berto', word: 'zorba', chance: 0.5, emoji: '🏛️' }),
    rec({ id: 5, kind: 'content', who: '!', whoLabel: '!', word: 'zorba', chance: 0.95, emoji: '🍋' }),
  ];
  const ids = (body: string, player: number | null, name = '') =>
    matchWeights(recs, { author: 'a@lid', notifyName: name, body }, player).map((r) => r.id);

  it('personal word beats personal ! beats content', () => {
    expect(ids('zorba time, ouzo', 69)).toEqual([2, 1, 5, 3]);
    expect(ids('berto zorba ouzo', 69)).toEqual([2, 1, 4, 5, 3]);
  });
  it('content with a name beats content with !', () => {
    expect(ids('berto is a zorba', null)).toEqual([4, 5]);
  });
  it('within a tier the higher chance wins', () => {
    const r = matchWeights(
      [rec({ id: 1, word: 'a', chance: 0.2 }), rec({ id: 2, word: 'b', chance: 0.6 })],
      { author: 'x', body: 'a b' }, 69,
    );
    expect(r.map((x) => x.id)).toEqual([2, 1]);
  });
  it('other senders get only content rules', () => {
    expect(ids('ouzo', 2)).toEqual([3]);
    expect(ids('nothing here', 2)).toEqual([]);
  });
  it('unresolved personal records match a display-name fragment', () => {
    const r = matchWeights([rec({ who: 'zed' })], { author: 'x', notifyName: 'Zed Z', body: 'hi' }, null);
    expect(r).toHaveLength(1);
  });
});

describe('insideJokes', () => {
  it('groups triggers by emoji in plain words', () => {
    expect(insideJokes([rec({ id: 1 }), rec({ id: 2, kind: 'content', who: '!', word: 'gyro' })])).toEqual([
      { emoji: '🇬🇷', context: 'anything Berto sends; anyone says "gyro"' },
    ]);
  });
});
