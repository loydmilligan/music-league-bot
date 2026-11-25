import { describe, expect, it } from 'vitest';
import { makeOpenRouterReviewer, parseAnswer, reviewPoster, type Reviewer } from '../../src/awards/review.js';
import type { Scenario } from '../../src/awards/scenarios.js';

const mk = (id: string): Scenario => ({ id, name: `Name ${id}`, tier: 'green', scene: id });
const ALL = Array.from({ length: 12 }, (_, i) => mk(`s${i}`));
const TRUTH = ALL[3];
const IMG = { mimetype: 'image/png', data: 'AA==' };
const rv = (model: string, ans: { scene: string | null; weed: boolean | null } | 'throw'): Reviewer => ({
  model,
  ask: async () => { if (ans === 'throw') throw new Error('down'); return ans; },
});

describe('reviewPoster', () => {
  it('passes when most reviewers name the right scene', async () => {
    const r = await reviewPoster(IMG, TRUTH, ALL, [rv('a', { scene: 's3', weed: false }), rv('b', { scene: 's3', weed: false }), rv('c', { scene: 's1', weed: false })]);
    expect(r).toMatchObject({ pass: true, valid: 3, correct: 2, weed: 0 });
  });
  it('wrong scene but clearly a weed poster still passes', async () => {
    const r = await reviewPoster(IMG, TRUTH, ALL, [rv('a', { scene: 'none', weed: true }), rv('b', { scene: 's1', weed: true }), rv('c', { scene: 's2', weed: false })]);
    expect(r).toMatchObject({ pass: true, correct: 0, weed: 2 });
  });
  it('rejects when the scene is not recognised AND weed is not clearly shown', async () => {
    const r = await reviewPoster(IMG, TRUTH, ALL, [rv('a', { scene: 'none', weed: false }), rv('b', { scene: 's1', weed: false }), rv('c', { scene: 's3', weed: true })]);
    expect(r).toMatchObject({ pass: false, correct: 1, weed: 1, valid: 3 });
  });
  it('needs a strict majority: one of two is not enough', async () => {
    const r = await reviewPoster(IMG, TRUTH, ALL, [rv('a', { scene: 's3', weed: false }), rv('b', { scene: 's1', weed: false })]);
    expect(r.pass).toBe(false);
  });
  it('fails open when fewer than two reviewers answer (an outage must not block the poster)', async () => {
    expect((await reviewPoster(IMG, TRUTH, ALL, [rv('a', 'throw'), rv('b', 'throw'), rv('c', { scene: 's1', weed: false })])).pass).toBe(true);
    expect((await reviewPoster(IMG, TRUTH, ALL, [])).pass).toBe(true);
  });
  it('counts a scene that was not offered as a wrong answer', async () => {
    const r = await reviewPoster(IMG, TRUTH, ALL, [rv('a', { scene: 'made-up', weed: false }), rv('b', { scene: 'made-up', weed: false }), rv('c', { scene: 'made-up', weed: false })]);
    expect(r).toMatchObject({ pass: false, valid: 3, correct: 0, weed: 0 });
  });
  it('shows each reviewer 8 options with the truth among them, in differing order, without saying which is right', async () => {
    const seen: string[][] = [];
    const spy = (m: string): Reviewer => ({ model: m, ask: async (_i, options) => { seen.push(options.map((o) => o.id)); return { scene: 's3', weed: true }; } });
    await reviewPoster(IMG, TRUTH, ALL, [spy('a'), spy('b'), spy('c')]);
    for (const o of seen) { expect(o).toHaveLength(8); expect(o).toContain('s3'); expect(new Set(o).size).toBe(8); }
    expect(new Set(seen.map((o) => o.join(','))).size).toBeGreaterThan(1);
  });
});

describe('parseAnswer', () => {
  it('reads plain, fenced and chatty JSON', () => {
    expect(parseAnswer('{"scene":"s3","weed":true}')).toEqual({ scene: 's3', weed: true });
    expect(parseAnswer('```json\n{"scene":"none","weed":false}\n```')).toEqual({ scene: 'none', weed: false });
    expect(parseAnswer('Sure! Here: {"scene": "s1", "weed": true} hope that helps')).toEqual({ scene: 's1', weed: true });
  });
  it('returns nulls for junk', () => {
    expect(parseAnswer('no idea')).toEqual({ scene: null, weed: null });
    expect(parseAnswer('{"scene": 5, "weed": "yes"}')).toEqual({ scene: null, weed: null });
  });
});

describe('makeOpenRouterReviewer', () => {
  it('sends the image and the options, but never the answer', async () => {
    let body: { model: string; messages: { content: { type: string; text?: string }[] }[] } | undefined;
    const fake = (async (_u: string, init: { body: string }) => {
      body = JSON.parse(init.body);
      return { ok: true, json: async () => ({ choices: [{ message: { content: '{"scene":"s3","weed":true}' } }] }) };
    }) as unknown as typeof fetch;
    const out = await makeOpenRouterReviewer('k', 'some/model', fake).ask(IMG, [{ id: 's3', name: 'Name s3' }, { id: 's4', name: 'Name s4' }]);
    expect(out).toEqual({ scene: 's3', weed: true });
    expect(body!.model).toBe('some/model');
    const text = body!.messages[0].content.find((c) => c.type === 'text')!.text!;
    expect(text).toContain('- s3: Name s3');
    expect(body!.messages[0].content.some((c) => c.type === 'image_url')).toBe(true);
  });
  it('throws on an HTTP error so the vote is dropped', async () => {
    const fake = (async () => ({ ok: false, status: 500 })) as unknown as typeof fetch;
    await expect(makeOpenRouterReviewer('k', 'm', fake).ask(IMG, [])).rejects.toThrow(/500/);
  });
});
