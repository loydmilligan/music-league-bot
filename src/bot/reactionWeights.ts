import type Database from 'better-sqlite3';

/**
 * Reaction weights ("rlbs"): saved emoji the bot leans toward for a person or a word.
 *
 * personal — the sender: `who` is the person, `word` is a word they say or '!' (anything they send).
 * content  — anyone talking about something: `word` is the trigger, `who` a name/nickname
 *            that must also appear, or '!' (anyone).
 *
 * One deterministic roll per message: the single best match (personal > content,
 * specific > '!', higher chance) fires `chance` of the time. Every saved emoji is also
 * offered to Jev as an inside joke on some runs (see reactions.ts).
 */
export type WeightKind = 'personal' | 'content';

export interface WeightRecord {
  id: number;
  kind: WeightKind;
  /** personal: 'player:<id>' or a lowercased display-name fragment. content: lowercased name word or '!'. */
  who: string;
  whoLabel: string;
  /** personal: lowercased word/phrase or '!'. content: lowercased trigger word/phrase. */
  word: string;
  chance: number;
  emoji: string;
}

export type WeightDraft = Omit<WeightRecord, 'id' | 'emoji'>;

// ---------------------------------------------------------------- commands

export type WeightCmd =
  | { op: 'help'; kind?: WeightKind }
  | { op: 'list'; kind: WeightKind; filter?: string }
  | { op: 'rm'; kind: WeightKind; id: number }
  | { op: 'add'; kind: WeightKind; name: string; word: string; chance: number }
  | { op: 'error'; text: string };

const PREFIX = /^rlbs(?:-(p|personal|c|content))?(?=\s|$)/i;

/** Parse a percentage: blank = 100%, 0.01–0.99 = fraction, 1–100 = percent. */
export function parseChance(tok: string | undefined): number | null {
  if (tok === undefined || tok === '') return 1;
  const m = /^(\d+(?:\.\d+)?|\.\d+)%?$/.exec(tok);
  if (!m) return null;
  const v = Number(m[1]);
  if (v > 0 && v < 1) return v >= 0.01 ? v : null;
  if (v >= 1 && v <= 100) return v / 100;
  return null;
}
const isChance = (t: string) => /^(\d+(?:\.\d+)?|\.\d+)%?$/.test(t);

/** `rlbs-p berto !.3` style: split on spaces/commas and peel a number glued to '!'. */
function tokens(rest: string): string[] {
  return rest
    .split(/[\s,]+/)
    .filter(Boolean)
    .flatMap((t) => {
      const m = /^!(.+)$/.exec(t);
      return m && isChance(m[1]) ? ['!', m[1]] : [t];
    });
}

/** Parse an owner DM. Returns null when the text is not an rlbs command. */
export function parseWeightCommand(body: string): WeightCmd | null {
  const text = body.trim();
  const m = PREFIX.exec(text);
  if (!m) return null;
  if (!m[1]) return { op: 'help' }; // rlbs, rlbs help, rlbs anything
  const kind: WeightKind = m[1].toLowerCase().startsWith('p') ? 'personal' : 'content';
  const t = tokens(text.slice(m[0].length));
  if (t.length === 0 || /^(help|\?)$/i.test(t[0])) return { op: 'help', kind };
  if (/^(ls|list)$/i.test(t[0]) && t.length === 1) return { op: 'list', kind };
  if (/^rm$/i.test(t[0])) {
    const id = Number(t[1]?.replace(/^#/, ''));
    return Number.isInteger(id) && id > 0 && t.length === 2
      ? { op: 'rm', kind, id }
      : { op: 'error', text: `Usage: rlbs-${kind[0]} rm <#>  (numbers come from rlbs-${kind[0]} list)` };
  }
  const name = t[0].toLowerCase();
  if (t.length === 1) return { op: 'list', kind, filter: name };

  let rest = t.slice(1);
  let chanceTok: string | undefined;
  if (rest.length > 1 && isChance(rest[rest.length - 1])) chanceTok = rest.pop();
  else if (rest.length === 1 && isChance(rest[0])) {
    chanceTok = rest[0];
    rest = ['!'];
  }
  const chance = parseChance(chanceTok);
  if (chance === null) return { op: 'error', text: `"${chanceTok}" isn't a percentage. Use .01–.99 or 1–100 (blank = 100%).` };
  const second = rest.join(' ').toLowerCase();

  if (kind === 'personal') {
    if (name === '!') return { op: 'error', text: 'Personal weights need a person: rlbs-p <name> <word|!> [%]' };
    return { op: 'add', kind, name, word: second, chance };
  }
  if (name === '!') return { op: 'error', text: 'Content weights need a word: rlbs-c <word> <name|!> [%]' };
  if (rest.length > 1) return { op: 'error', text: 'Content weights take one name or "!": rlbs-c <word> <name|!> [%]' };
  return { op: 'add', kind, name: second, word: name, chance };
}

const HELP_PERSONAL = [
  'PERSONAL — what the sender says',
  '  rlbs-p <name> <word|!> [%]',
  '  rlbs-p berto zorba 30   → when Berto says "zorba", 30%',
  '  rlbs-p berto !.3        → anything Berto sends, 30%',
  '  rlbs-p berto !          → anything Berto sends, every time',
  '  rlbs-p list             → everyone with records, numbered',
  '  rlbs-p berto            → just Berto\'s records',
  '  rlbs-p rm 3             → delete record #3',
];

const HELP_CONTENT = [
  'CONTENT — anyone talking about something',
  '  rlbs-c <word> <name|!> [%]',
  '  rlbs-c zorba berto .5   → someone says "zorba" and "berto", 50%',
  '  rlbs-c zorba !          → anyone says "zorba", every time',
  '  rlbs-c list             → every word with records, numbered',
  '  rlbs-c zorba            → just the "zorba" records',
  '  rlbs-c rm 3             → delete record #3',
  '  (names match literally — add a record per nickname)',
];

const HELP_SETUP = [
  'SETTING ONE UP',
  '  I 👍 your command and read it back. React to my reply with the',
  '  emoji to use; I confirm with ✅. The prompt lasts 15 minutes.',
  '  Same person + word again replaces the old record.',
];

const HELP_PCT = ['% = .01–.99 or 1–100. Blank = 100%. Long forms: rlbs-personal, rlbs-content.'];

const HELP_RULES = [
  'WHICH ONE WINS',
  '  Personal beats content; a word beats !; then the higher %.',
  '  Only the winner rolls its % (once). If it misses, the AI picks —',
  '  and sometimes weighs your saved emoji as inside jokes anyway.',
];

export function weightsHelp(kind?: WeightKind): string {
  const blocks =
    kind === 'personal'
      ? [HELP_PERSONAL, HELP_SETUP, HELP_PCT]
      : kind === 'content'
        ? [HELP_CONTENT, HELP_SETUP, HELP_PCT]
        : [['Reaction weights (rlbs) — help: rlbs help · rlbs-p help · rlbs-c help'], HELP_PERSONAL, HELP_CONTENT, HELP_SETUP, HELP_PCT, HELP_RULES];
  return blocks.map((b) => b.join('\n')).join('\n\n');
}

export const WEIGHTS_HELP = weightsHelp();

// ---------------------------------------------------------------- store

interface PlayerHit {
  id: number;
  name: string;
}

export interface WeightStore {
  all(): WeightRecord[];
  list(kind: WeightKind): WeightRecord[];
  get(id: number): WeightRecord | undefined;
  /** Insert, replacing a record with the same kind/who/word. Returns the new record and any replaced id. */
  save(draft: WeightDraft, emoji: string): { record: WeightRecord; replaced?: number };
  remove(kind: WeightKind, id: number): WeightRecord | undefined;
  /** Players whose name or WhatsApp display name contains the fragment. */
  findPlayers(fragment: string): PlayerHit[];
  /** The player this sender is, or null. */
  senderPlayer(author: string, notifyName?: string): number | null;
}

const norm = (s: string) => s.replace(/^~\s*/, '').trim().toLowerCase().replace(/\s+/g, ' ');
const digits = (s: string) => s.replace(/\D/g, '');

export function openWeightStore(db: Database.Database, now: () => number = Date.now): WeightStore {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reaction_weights (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      kind       TEXT NOT NULL CHECK(kind IN ('personal','content')),
      who        TEXT NOT NULL,
      who_label  TEXT NOT NULL,
      word       TEXT NOT NULL,
      chance     REAL NOT NULL CHECK(chance > 0 AND chance <= 1),
      emoji      TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
      UNIQUE(kind, who, word)
    )`);
  const hasPlayers = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='player_identities'").get();
  const row = (r: Record<string, unknown>): WeightRecord => ({
    id: r.id as number,
    kind: r.kind as WeightKind,
    who: r.who as string,
    whoLabel: r.who_label as string,
    word: r.word as string,
    chance: r.chance as number,
    emoji: r.emoji as string,
  });
  const all = () => (db.prepare('SELECT * FROM reaction_weights ORDER BY id').all() as Record<string, unknown>[]).map(row);
  const get = (id: number) => {
    const r = db.prepare('SELECT * FROM reaction_weights WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? row(r) : undefined;
  };

  // Sender -> player map from WhatsApp identities, refreshed every 5 minutes.
  let idCache: { at: number; byName: Map<string, number>; byPhone: Map<string, number> } | null = null;
  const identities = () => {
    if (idCache && now() - idCache.at < 300_000) return idCache;
    const byName = new Map<string, number>();
    const byPhone = new Map<string, number>();
    if (hasPlayers) {
      const rows = db
        .prepare("SELECT player_id, identifier FROM player_identities WHERE identity_type = 'whatsapp'")
        .all() as { player_id: number; identifier: string }[];
      for (const r of rows) {
        const d = digits(r.identifier);
        if (r.identifier.trim().startsWith('+') && d.length >= 10) byPhone.set(d, r.player_id);
        else byName.set(norm(r.identifier), r.player_id);
      }
    }
    idCache = { at: now(), byName, byPhone };
    return idCache;
  };

  return {
    all,
    list: (kind) => all().filter((r) => r.kind === kind),
    get,
    save(d, emoji) {
      const old = db.prepare('SELECT id FROM reaction_weights WHERE kind = ? AND who = ? AND word = ?').get(d.kind, d.who, d.word) as
        | { id: number }
        | undefined;
      const tx = db.transaction(() => {
        if (old) db.prepare('DELETE FROM reaction_weights WHERE id = ?').run(old.id);
        return db
          .prepare('INSERT INTO reaction_weights (kind, who, who_label, word, chance, emoji) VALUES (?, ?, ?, ?, ?, ?)')
          .run(d.kind, d.who, d.whoLabel, d.word, d.chance, emoji).lastInsertRowid as number;
      });
      const id = Number(tx());
      return { record: get(id)!, ...(old ? { replaced: old.id } : {}) };
    },
    remove(kind, id) {
      const r = get(id);
      if (!r || r.kind !== kind) return undefined;
      db.prepare('DELETE FROM reaction_weights WHERE id = ?').run(id);
      return r;
    },
    findPlayers(fragment) {
      if (!hasPlayers) return [];
      const like = `%${fragment.toLowerCase()}%`;
      return db
        .prepare(
          `SELECT DISTINCT p.id, p.name FROM players p
             JOIN player_identities i ON i.player_id = p.id AND i.identity_type = 'whatsapp'
            WHERE lower(p.name) LIKE ? OR lower(i.identifier) LIKE ?
            ORDER BY p.name`,
        )
        .all(like, like) as PlayerHit[];
    },
    senderPlayer(author, notifyName) {
      const { byName, byPhone } = identities();
      if (notifyName) {
        const hit = byName.get(norm(notifyName));
        if (hit !== undefined) return hit;
      }
      if (author.endsWith('@c.us')) {
        const hit = byPhone.get(digits(author));
        if (hit !== undefined) return hit;
      }
      return null;
    },
  };
}

// ---------------------------------------------------------------- matching

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function hasWord(body: string, word: string): boolean {
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escape(word)}($|[^\\p{L}\\p{N}])`, 'iu').test(body);
}

export interface WeightTarget {
  author: string;
  notifyName?: string;
  body: string;
}

function tier(r: WeightRecord): number {
  if (r.kind === 'personal') return r.word === '!' ? 3 : 4;
  return r.who === '!' ? 1 : 2;
}

/** All records that apply to this message, best first. */
export function matchWeights(records: WeightRecord[], m: WeightTarget, senderPlayer: number | null): WeightRecord[] {
  const name = norm(m.notifyName ?? '');
  const isSender = (who: string) =>
    who.startsWith('player:') ? senderPlayer !== null && who === `player:${senderPlayer}` : name !== '' && name.includes(who);
  return records
    .filter((r) =>
      r.kind === 'personal'
        ? isSender(r.who) && (r.word === '!' || hasWord(m.body, r.word))
        : hasWord(m.body, r.word) && (r.who === '!' || hasWord(m.body, r.who)),
    )
    .sort((a, b) => tier(b) - tier(a) || b.chance - a.chance || a.id - b.id);
}

// ---------------------------------------------------------------- display

export const pct = (c: number) => `${Math.round(c * 1000) / 10}%`;

/** Plain-words trigger, e.g. `when Berto says "zorba"`. */
export function describe(r: Pick<WeightRecord, 'kind' | 'who' | 'whoLabel' | 'word'>): string {
  if (r.kind === 'personal') return r.word === '!' ? `anything ${r.whoLabel} sends` : `when ${r.whoLabel} says "${r.word}"`;
  return r.who === '!' ? `anyone says "${r.word}"` : `someone says "${r.word}" about ${r.whoLabel}`;
}

export function formatRecord(r: WeightRecord): string {
  return `#${r.id} ${r.emoji} ${describe(r)} · ${pct(r.chance)}`;
}

export interface InsideJoke {
  emoji: string;
  /** Every saved trigger for this emoji, in plain words. */
  context: string;
}

/** Saved emoji with their triggers, for Jev's inside-joke run. */
export function insideJokes(records: WeightRecord[]): InsideJoke[] {
  const by = new Map<string, string[]>();
  for (const r of records) by.set(r.emoji, [...(by.get(r.emoji) ?? []), describe(r)]);
  return [...by].map(([emoji, ctx]) => ({ emoji, context: ctx.join('; ') }));
}
