import { readFileSync } from 'node:fs';

/**
 * Signature reactions: a person or word that leans the bot toward one emoji.
 *
 * A matched rule fires as a hard override `chance` of the time (no AI call).
 * When the roll misses, the emoji is still offered to Jev as a "signature"
 * kind, with `note` as the reason, so it can still land when it fits the joke.
 */
export interface ReactionRule {
  id: string;
  emoji: string;
  /** Short plain-word label, sent to Jev as the option description. */
  label: string;
  /** Why this emoji fits; shown to Jev on the soft path. */
  note: string;
  /** Display-name fragments (case-insensitive) or exact author ids. */
  who: string[];
  /** Whole words or phrases in the message body (case-insensitive). */
  words: string[];
  /** 0..1 probability of the hard override. */
  chance: number;
}

function strings(v: unknown, what: string): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every((e) => typeof e === 'string' && e.trim().length > 0)) {
    throw new Error(`invalid reaction rules: ${what} must be an array of non-empty strings`);
  }
  return (v as string[]).map((s) => s.trim());
}

/** Validate raw rules (default: the bundled JSON). */
export function loadReactionRules(raw?: unknown): ReactionRule[] {
  const data =
    raw ?? JSON.parse(readFileSync(new URL('./reactionRules.json', import.meta.url), 'utf8'));
  const list = (data as { rules?: unknown } | null)?.rules;
  if (!Array.isArray(list)) throw new Error('invalid reaction rules: rules missing');
  const ids = new Set<string>();
  return list.map((r: Record<string, unknown>) => {
    const id = r?.id;
    if (typeof id !== 'string' || !id) throw new Error('invalid reaction rules: rule needs an id');
    if (ids.has(id)) throw new Error(`invalid reaction rules: duplicate id ${id}`);
    ids.add(id);
    if (typeof r.emoji !== 'string' || !r.emoji) throw new Error(`invalid reaction rules: ${id} needs an emoji`);
    const chance = r.chance;
    if (typeof chance !== 'number' || !(chance >= 0 && chance <= 1)) {
      throw new Error(`invalid reaction rules: ${id} chance must be between 0 and 1`);
    }
    const who = strings(r.who, `${id} who`);
    const words = strings(r.words, `${id} words`);
    if (who.length === 0 && words.length === 0) throw new Error(`invalid reaction rules: ${id} needs who or words`);
    const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim() : r.emoji;
    const note = typeof r.note === 'string' ? r.note.trim() : '';
    return { id, emoji: r.emoji, label, note, who, words, chance };
  });
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function hasWord(body: string, word: string): boolean {
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escape(word)}($|[^\\p{L}\\p{N}])`, 'iu').test(body);
}

export interface RuleTarget {
  author: string;
  notifyName?: string;
  body: string;
}

/** Rules that apply to this message, in file order. */
export function matchRules(rules: ReactionRule[], m: RuleTarget): ReactionRule[] {
  const name = (m.notifyName ?? '').toLowerCase();
  return rules.filter(
    (r) =>
      r.who.some((w) => w === m.author || (name !== '' && name.includes(w.toLowerCase()))) ||
      r.words.some((w) => hasWord(m.body, w)),
  );
}

export const REACTION_RULES: ReactionRule[] = loadReactionRules();
