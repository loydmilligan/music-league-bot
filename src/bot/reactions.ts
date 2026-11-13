import type { Palette, PaletteCategory } from './reactionPalette.js';
import type { InsideJoke } from './reactionWeights.js';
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
  /** The single best saved weight for this message (reactionWeights.ts), rolled once. */
  weightFor?(msg: ReactionMessage): { id: number; emoji: string; chance: number } | null;
  /** Every saved weight emoji with its triggers, for the inside-joke run. */
  insideJokes?(): InsideJoke[];
  /** Share of Jev runs that become an inside-joke playoff (default 0.25). */
  insideJokeRate?: number;
}

export const DEFAULT_INSIDE_JOKE_RATE = 0.25;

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

    const weight = safeCall(() => deps.weightFor?.(msg) ?? null) ?? null;
    const forced = weight && random() < weight.chance ? weight : null;
    if (weight && !forced) step('weight', { ok: true, rule: weight.id, hit: false });

    let reason: FallbackReason | undefined;
    let cause: string | undefined;
    let emoji: string | undefined;
    if (forced) {
      emoji = forced.emoji;
      step('weight', { ok: true, rule: forced.id, hit: true, emoji });
    } else if (!deps.picker) reason = 'no-key';
    else if (deps.forceFallback) reason = 'forced-off';
    else if (!(deps.guard ?? DEFAULT_GUARD).allow(msg.author, now)) reason = 'burst';
    else {
      try {
        emoji = await jevWithPlayoff(msg, deps, deps.picker, step, random);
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
      end(forced ? 'weight' : reason ? 'fallback' : 'jev');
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
  jokes: InsideJoke[] | null,
): Promise<{ emoji: string; label: string }> {
  const state = jevPickState({
    chatName: msg.chatName,
    speaker: msg.notifyName ?? '',
    body: msg.body,
    priorMessages: msg.priorMessages,
  });
  const joke = jokes?.length ? jokeCategory(jokes) : null;
  const cats = joke ? [joke, ...deps.palette.categories] : deps.palette.categories;
  const labels: Record<string, string> = { ...deps.palette.labels };
  for (const j of jokes ?? []) labels[j.emoji] = `inside joke: ${j.context}`;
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
  return { emoji, label: labels[emoji] ?? emoji };
}

/** Saved weights as one extra kind of reaction, used only on inside-joke runs. */
function jokeCategory(jokes: InsideJoke[]): PaletteCategory {
  return {
    id: 'inside-joke',
    describe:
      "one of this group's running inside jokes — only if the message plays into it: " +
      jokes.map((j) => `${j.emoji} ${j.context}`).join('; '),
    emojis: [...new Set(jokes.map((j) => j.emoji))],
  };
}

/**
 * Normal Jev pick, or (insideJokeRate of the time, when weights exist) a playoff:
 * one run that may use the inside jokes, one plain run, and a third pick between the two.
 */
async function jevWithPlayoff(
  msg: ReactionMessage,
  deps: ReactionDeps,
  picker: JevPicker,
  step: (n: string, f: { ok: boolean; ms?: number } & Record<string, string | number | boolean>) => void,
  random: () => number,
): Promise<string> {
  const jokes = safeCall(() => deps.insideJokes?.() ?? []) ?? [];
  const rate = deps.insideJokeRate ?? DEFAULT_INSIDE_JOKE_RATE;
  if (jokes.length === 0 || !(random() < rate)) return (await jevEmoji(msg, deps, picker, step, null)).emoji;

  const [a, b] = await Promise.allSettled([
    jevEmoji(msg, deps, picker, step, jokes),
    jevEmoji(msg, deps, picker, step, null),
  ]);
  if (b.status === 'rejected' && a.status === 'rejected') throw b.reason;
  if (a.status === 'rejected' || b.status === 'rejected') {
    const one = a.status === 'fulfilled' ? a.value : (b as PromiseFulfilledResult<{ emoji: string }>).value;
    step('playoff', { ok: false, winner: one.emoji, reason: 'one-run-failed' });
    return one.emoji;
  }
  if (a.value.emoji === b.value.emoji) {
    step('playoff', { ok: true, a: a.value.emoji, b: b.value.emoji, winner: a.value.emoji });
    return a.value.emoji;
  }
  const state = jevPickState({
    chatName: msg.chatName,
    speaker: msg.notifyName ?? '',
    body: msg.body,
    priorMessages: msg.priorMessages,
  });
  const t0 = performance.now();
  try {
    const opts = [a.value.emoji, b.value.emoji];
    const c = await picker.pick(
      INTRO + 'Two friends each suggested a reaction. Pick the one that lands better on this message.',
      opts,
      state,
      { [a.value.emoji]: a.value.label, [b.value.emoji]: b.value.label },
    );
    const winner = opts.find((x) => x === c.choice) ?? b.value.emoji;
    step('playoff', { ok: true, ms: ms(t0), cost: c.cost, a: a.value.emoji, b: b.value.emoji, winner });
    return winner;
  } catch (err) {
    step('playoff', { ok: false, ms: ms(t0), a: a.value.emoji, b: b.value.emoji, winner: b.value.emoji, ...httpStatus(err) });
    return b.value.emoji;
  }
}
