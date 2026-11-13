import { describe, expect, it, vi } from 'vitest';
import { loadReactionRules, matchRules, REACTION_RULES } from '../../src/bot/reactionRules.js';
import { BurstGuard, runReaction, type ReactionDeps, type ReactionMessage } from '../../src/bot/reactions.js';
import type { Palette } from '../../src/bot/reactionPalette.js';
import type { JevPicker } from '../../src/chat/jevPick.js';
import type { InteractionTrace } from '../../src/storage/interactionLog.js';

const rule = (o: Record<string, unknown> = {}) => ({ id: 'r', emoji: '🇬🇷', label: 'Greek flag', note: 'he is a Zorba', who: ['Berto'], chance: 0.3, ...o });

describe('loadReactionRules', () => {
  it('bundled file loads and has the Berto rule', () => {
    expect(REACTION_RULES.find((r) => r.id === 'berto-zorba')).toMatchObject({ emoji: '🇬🇷', chance: 0.3 });
  });

  it('rejects bad rules', () => {
    expect(() => loadReactionRules({})).toThrow(/rules missing/);
    expect(() => loadReactionRules({ rules: [rule({ chance: 2 })] })).toThrow(/chance/);
    expect(() => loadReactionRules({ rules: [rule({ emoji: '' })] })).toThrow(/emoji/);
    expect(() => loadReactionRules({ rules: [rule({ who: [], words: [] })] })).toThrow(/who or words/);
    expect(() => loadReactionRules({ rules: [rule(), rule()] })).toThrow(/duplicate/);
  });

  it('label defaults to the emoji', () => {
    expect(loadReactionRules({ rules: [rule({ label: undefined })] })[0].label).toBe('🇬🇷');
  });
});

describe('matchRules', () => {
  const rules = loadReactionRules({
    rules: [rule({ id: 'p', who: ['Bertolina', 'x@lid'] }), rule({ id: 'w', who: [], words: ['ouzo', 'big fat'] })],
  });
  const ids = (t: { author: string; notifyName?: string; body: string }) => matchRules(rules, t).map((r) => r.id);

  it('matches display-name fragments case-insensitively', () => {
    expect(ids({ author: 'a@lid', notifyName: '~ Ron BERTOLINA', body: 'hi' })).toEqual(['p']);
  });
  it('matches an exact author id', () => {
    expect(ids({ author: 'x@lid', body: 'hi' })).toEqual(['p']);
  });
  it('matches whole words only', () => {
    expect(ids({ author: 'a@lid', notifyName: 'Sam', body: 'Ouzo time!' })).toEqual(['w']);
    expect(ids({ author: 'a@lid', notifyName: 'Sam', body: 'a big fat wedding' })).toEqual(['w']);
    expect(ids({ author: 'a@lid', notifyName: 'Sam', body: 'ouzos' })).toEqual([]);
  });
  it('no name does not match every rule', () => {
    expect(ids({ author: 'a@lid', body: 'hi' })).toEqual([]);
  });
});

const palette: Palette = {
  labels: { '🍆': 'eggplant', '😂': 'tears of joy' },
  categories: [{ id: 'hype', describe: 'celebrate', emojis: ['🍆'] }],
  all: ['🍆', '😂'],
  fallbackPool: ['😂'],
};

function setup(random: number, choose: (opts: string[]) => string) {
  const steps: Array<[string, unknown]> = [];
  let outcome: string | undefined;
  const trace: InteractionTrace = {
    id: 't', start() {}, step: (n, f) => void steps.push([n, f]), end: (o) => void (outcome = o), thumbPath: () => '',
  };
  const react = vi.fn(async (_e: string) => {});
  const pick = vi.fn(async (_i: string, opts: string[]) => ({ choice: choose(opts), cost: 0 }));
  const picker: JevPicker = { pick };
  const msg: ReactionMessage = {
    from: 'g@g.us', author: 'a@lid', body: '@bot opa', chatName: 'G', notifyName: 'Ron Bertolina', priorMessages: [], react,
  };
  const deps: ReactionDeps = {
    palette, picker, forceFallback: false, cmuSwitch: { isEnabled: () => true, set() {} },
    trace: () => trace, log: () => {}, now: () => 1, random: () => random, guard: new BurstGuard(),
    rules: loadReactionRules({ rules: [rule({ id: 'berto', who: ['Bertolina'] })] }),
  };
  return { msg, deps, react, pick, steps, outcome: () => outcome };
}

describe('runReaction with signature rules', () => {
  it('roll under chance forces the emoji without calling Jev', async () => {
    const s = setup(0.1, (o) => o[0]);
    await runReaction(s.msg, s.deps);
    expect(s.react).toHaveBeenCalledWith('🇬🇷');
    expect(s.pick).not.toHaveBeenCalled();
    expect(s.outcome()).toBe('signature');
    expect(s.steps.find(([n]) => n === 'signature')?.[1]).toMatchObject({ rule: 'berto', emoji: '🇬🇷' });
  });

  it('roll over chance offers a signature kind to Jev, with the note and label', async () => {
    const s = setup(0.9, (o) => o[0]);
    await runReaction(s.msg, s.deps);
    const [catInstr, catOpts] = s.pick.mock.calls[0];
    expect(catOpts).toEqual(['signature', 'hype']);
    expect(catInstr).toContain('he is a Zorba');
    expect(s.pick.mock.calls[1][1]).toEqual(['🇬🇷']);
    expect((s.pick.mock.calls[1] as unknown[])[3]).toEqual({ '🇬🇷': 'Greek flag' });
    expect(s.react).toHaveBeenCalledWith('🇬🇷');
    expect(s.outcome()).toBe('jev');
  });

  it('Jev can still pick a normal kind', async () => {
    const s = setup(0.9, (o) => (o.includes('hype') ? 'hype' : o[0]));
    await runReaction(s.msg, s.deps);
    expect(s.react).toHaveBeenCalledWith('🍆');
  });

  it('non-matching sender sees the plain palette', async () => {
    const s = setup(0.1, (o) => o[0]);
    s.msg.notifyName = 'Sam';
    await runReaction(s.msg, s.deps);
    expect(s.pick.mock.calls[0][1]).toEqual(['hype']);
    expect(s.react).toHaveBeenCalledWith('🍆');
  });
});
