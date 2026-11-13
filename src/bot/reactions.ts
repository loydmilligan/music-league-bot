import type { Palette, PaletteCategory } from './reactionPalette.js';
import { matchRules, type ReactionRule } from './reactionRules.js';
import type { CmuSwitch } from './cmuSwitch.js';
import { jevPickState, JevPickHttpError, type JevPicker } from '../chat/jevPick.js';
import { NOOP_TRACE, type InteractionTrace } from '../storage/interactionLog.js';

export interface ReactionMessage {
  from: string;
  author: string;
  body: string;
  chatName: string;
  notifyName?: string;
  priorMessages: Array<{ sender: string; timeMs: number; text: string }>;
  react?(emoji: string): Promise<void>;
}

export interface ReactionDeps {
  palette: Palette;
  picker: JevPicker | null;
  forceFallback: boolean;
  cmuSwitch: CmuSwitch;
  trace: () => InteractionTrace;
  log(line: string): void;
  now?(): number;
  random?(): number;
  guard?: BurstGuard;
  /** Signature reactions (src/bot/reactionRules.json). Absent = none. */
  rules?: ReactionRule[];
}

type FallbackReason = 'no-key' | 'forced-off' | 'error' | 'timeout' | 'bad-answer' | 'burst' | 'send-failed';

/** Global sliding-window limiter on Jev pairs; only an allowed call is recorded. */
export class BurstGuard {
  private readonly global: number;
  private readonly windowMs: number;
  private all: number[] = [];

  constructor(o: { global?: number; windowMs?: number } = {}) {
    this.global = o.global ?? 30;
    this.windowMs = o.windowMs ?? 60_000;
  }

  allow(_author: string, now: number): boolean {
    const cutoff = now - this.windowMs;
    this.all = this.all.filter((t) => t > cutoff);
    if (this.all.length >= this.global) return false;
    this.all.push(now);
    return true;
  }
}

const DEFAULT_GUARD = new BurstGuard();

function safeCall<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

function authorKind(author: string): 'lid' | 'c.us' | 'other' {
  if (author.endsWith('@lid')) return 'lid';
  if (author.endsWith('@c.us')) return 'c.us';
  return 'other';
}

const ms = (t0: number) => Math.round(performance.now() - t0);

class PickFailure extends Error {
  constructor(readonly reason: FallbackReason) {
    super(reason);
  }
}

const INTRO =
  'Pick the reaction a funny friend in this group chat would add to the message. ' +
  'Play along, one-up the joke, or take a side; for a sincere question, choose a warm "heard you". ';

/** Reacts to a command-less @-mention with one emoji. Never throws. */
export async function runReaction(msg: ReactionMessage, deps: ReactionDeps): Promise<void> {
  const raw = safeCall(() => deps.trace()) ?? NOOP_TRACE;
  const step = (name: string, f: { ok: boolean; ms?: number } & Record<string, string | number | boolean>) =>
    void safeCall(() => raw.step(name, f));
  const end = (outcome: string) => void safeCall(() => raw.end(outcome));
  const fail = () => {
    end('failed');
    safeCall(() => deps.log('[react] failed'));
  };
  safeCall(() =>
    raw.start({
      group: msg.from,
      groupName: msg.chatName,
      who: msg.notifyName ?? '',
      authorKind: authorKind(msg.author),
      command: 'reaction',
    }),
  );
  try {
    if (safeCall(() => deps.cmuSwitch.isEnabled()) === false) {
      end('disabled');
      deps.log('[react] disabled');
      return;
    }
    const now = (deps.now ?? Date.now)();
    const random = deps.random ?? Math.random;
    const pool = deps.palette.fallbackPool;
    const fallbackEmoji = () => pool[Math.floor(random() * pool.length)];

    const matched = safeCall(() => matchRules(deps.rules ?? [], msg)) ?? [];
    const forced = matched.find((r) => random() < r.chance);

    let reason: FallbackReason | undefined;
    let cause: string | undefined;
    let emoji: string | undefined;
    if (forced) {
      emoji = forced.emoji;
      step('signature', { ok: true, rule: forced.id, emoji });
    } else if (!deps.picker) reason = 'no-key';
    else if (deps.forceFallback) reason = 'forced-off';
    else if (!(deps.guard ?? DEFAULT_GUARD).allow(msg.author, now)) reason = 'burst';
    else {
      try {
        emoji = await jevEmoji(msg, deps, deps.picker, step, matched);
      } catch (e) {
        reason = e instanceof PickFailure ? e.reason : timedOut(e) ? 'timeout' : 'error';
        if (!(e instanceof PickFailure)) {
          cause = causeOf(e);
          const line = `[react] pick failed: ${cause}`;
          safeCall(() => deps.log(line));
        }
      }
    }
    if (emoji === undefined) {
      emoji = fallbackEmoji();
      step('fallback', { ok: true, reason: reason ?? 'error', ...(cause ? { cause } : {}) });
    }

    if (await send(msg, emoji, step, false)) {
      end(forced ? 'signature' : reason ? 'fallback' : 'jev');
      return;
    }
    // Send failed: one retry with a safe emoji.
    if (!reason) step('fallback', { ok: true, reason: 'send-failed' });
    const others = pool.filter((x) => x !== emoji);
    const retryEmoji = others.length ? others[Math.floor(random() * others.length)] : fallbackEmoji();
    if (await send(msg, retryEmoji, step, true)) end('fallback');
    else fail();
  } catch {
    fail();
  }
}

function httpStatus(e: unknown): { status?: number } {
  return e instanceof JevPickHttpError ? { status: e.status } : {};
}

function causeOf(e: unknown): string {
  if (e instanceof JevPickHttpError) return `http-${e.status}`;
  if (timedOut(e)) return 'timeout';
  if (e instanceof TypeError) return 'network';
  const name = (e as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name ? name : 'error';
}

function timedOut(e: unknown): boolean {
  const name = (e as { name?: unknown } | null)?.name;
  return name === 'TimeoutError' || name === 'AbortError';
}

async function send(
  msg: ReactionMessage,
  emoji: string,
  step: (n: string, f: { ok: boolean; ms?: number } & Record<string, string | number | boolean>) => void,
  retry: boolean,
): Promise<boolean> {
  const t0 = performance.now();
  try {
    if (!msg.react) throw new Error('no react');
    await msg.react(emoji);
    step('react', { ok: true, ms: ms(t0), emoji, ...(retry ? { retry: true } : {}) });
    return true;
  } catch {
    step('react', { ok: false, ms: ms(t0), emoji, ...(retry ? { retry: true } : {}) });
    return false;
  }
}

async function jevEmoji(
  msg: ReactionMessage,
  deps: ReactionDeps,
  picker: JevPicker,
  step: (n: string, f: { ok: boolean; ms?: number } & Record<string, string | number | boolean>) => void,
  matched: ReactionRule[],
): Promise<string> {
  const state = jevPickState({
    chatName: msg.chatName,
    speaker: msg.notifyName ?? '',
    body: msg.body,
    priorMessages: msg.priorMessages,
  });
  const signature = signatureCategory(matched);
  const cats = signature ? [signature, ...deps.palette.categories] : deps.palette.categories;
  const labels: Record<string, string> = { ...deps.palette.labels };
  for (const r of matched) labels[r.emoji] = r.label;
  const catInstructions =
    INTRO + 'First choose the kind of reaction. The options are:\n' + cats.map((c) => `${c.id} — ${c.describe}`).join('\n');
  const catDescriptions = Object.fromEntries(cats.map((c) => [c.id, c.describe]));
  let t0 = performance.now();
  let c: Awaited<ReturnType<JevPicker['pick']>>;
  try {
    c = await picker.pick(catInstructions, cats.map((x) => x.id), state, catDescriptions);
  } catch (err) {
    step('pick-category', { ok: false, ms: ms(t0), ...httpStatus(err) });
    throw err;
  }
  const category = cats.find((x) => x.id === c.choice);
  step('pick-category', { ok: !!category, ms: ms(t0), cost: c.cost, category: category?.id ?? '' });
  if (!category) throw new PickFailure('bad-answer');

  t0 = performance.now();
  let e: Awaited<ReturnType<JevPicker['pick']>>;
  try {
    e = await picker.pick(
      INTRO + `Now choose the single emoji from the "${category.id}" kind (${category.describe}) that fits best.`,
      category.emojis,
      state,
      Object.fromEntries(category.emojis.map((x) => [x, labels[x] ?? x])),
    );
  } catch (err) {
    step('pick-emoji', { ok: false, ms: ms(t0), ...httpStatus(err) });
    throw err;
  }
  const emoji = category.emojis.find((x) => x === e.choice);
  step('pick-emoji', { ok: !!emoji, ms: ms(t0), cost: e.cost, emoji: emoji ?? '' });
  if (!emoji) throw new PickFailure('bad-answer');
  return emoji;
}

/** Matched rules the dice skipped, offered to Jev as their own kind of reaction. */
function signatureCategory(matched: ReactionRule[]): PaletteCategory | null {
  if (matched.length === 0) return null;
  const notes = matched.map((r) => r.note).filter(Boolean);
  return {
    id: 'signature',
    describe: 'a running-gag signature reaction for this person or topic' + (notes.length ? ` (${notes.join('; ')})` : ''),
    emojis: [...new Set(matched.map((r) => r.emoji))],
  };
}
