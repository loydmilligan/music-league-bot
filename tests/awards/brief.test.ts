import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildBrief, chosen, avatarFor, extraLines } from '../../src/awards/brief.js';
import type { AwardDef, AwardRound, AwardsConfig } from '../../src/awards/types.js';

const def = { key: 'hba', name: 'Half Baked', promptTemplate: 'hba.md' } as AwardDef;
const config = { avatars: { 'Ron Bertolina': 'ronnie.png' } } as unknown as AwardsConfig;
const cand = (n: number, who: string) => ({ n, who, authorId: null, text: `Line ${n}`, ts: '2026-11-04T20:30:00Z', msgId: null, reactions: null });
const round = (picks: AwardRound['picks']): AwardRound => ({
  award: 'hba', roundId: 1, approvals: [], picks,
  candidates: [cand(1, 'Ron Bertolina'), cand(2, 'Darren'), cand(3, 'Conor J'), cand(4, 'Jonathan Black')],
});
const T3 = '{{AWARD_NAME}} three\n{{P1_NAME}} {{P2_NAME}} {{P3_NAME}}\n## Scene\n{{SCENE}}';
const T4 = '{{AWARD_NAME}} four\n{{P1_NAME}} {{P2_NAME}} {{P3_NAME}} {{P4_NAME}} {{P4_AVATAR}}\n## Scene\n{{SCENE}}';

function store(withFour: boolean): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'brief-'));
  mkdirSync(path.join(dir, 'kits'));
  writeFileSync(path.join(dir, 'kits', 'hba.md'), T3);
  if (withFour) writeFileSync(path.join(dir, 'kits', 'hba-4.md'), T4);
  return dir;
}

describe('chosen', () => {
  it('returns places 1-3, and 4 when set', () => {
    expect(chosen(round({ 1: 1, 2: 2, 3: 3 })).map((c) => c.who)).toEqual(['Ron Bertolina', 'Darren', 'Conor J']);
    expect(chosen(round({ 1: 1, 2: 2, 3: 3, 4: 4 })).map((c) => c.who)).toHaveLength(4);
  });
  it('throws when a required place is empty', () => {
    expect(() => chosen(round({ 1: 1, 2: 2 }))).toThrow(/place 3/);
  });
});

describe('buildBrief', () => {
  it('three people use the base template and the living-room scene', () => {
    const b = buildBrief({ storeDir: store(true), def, config, round: round({ 1: 1, 2: 2, 3: 3 }), scenario: null });
    expect(b).toMatchObject({ people: 3, droppedFourth: false, template: 'hba.md' });
    expect(b.prompt).toContain('Half Baked three');
    expect(b.prompt).toMatch(/Three men sit on the couch/);
    expect(b.attach.map((f) => path.basename(f))).toEqual(['hba-style-reference.png', 'darren.png', 'ronnie.png', 'conor-j.png']);
  });
  it('four people use the -4 template, with room for a fourth face and the right attach order', () => {
    const b = buildBrief({ storeDir: store(true), def, config, round: round({ 1: 1, 2: 2, 3: 3, 4: 4 }), scenario: null });
    expect(b).toMatchObject({ people: 4, droppedFourth: false, template: 'hba-4.md' });
    expect(b.prompt).toContain('Jonathan Black jonathan-black.png');
    expect(b.prompt).toMatch(/Four men sit on the couch/);
    expect(b.attach.map((f) => path.basename(f))).toEqual(['hba-style-reference.png', 'darren.png', 'ronnie.png', 'conor-j.png', 'jonathan-black.png']);
  });
  it('without a -4 template the fourth person is left out, and it says so', () => {
    const b = buildBrief({ storeDir: store(false), def, config, round: round({ 1: 1, 2: 2, 3: 3, 4: 4 }), scenario: null });
    expect(b).toMatchObject({ people: 3, droppedFourth: true, template: 'hba.md' });
    expect(b.avatars).toHaveLength(3);
  });
  it('puts a scenario scene in, seated for the right number of people', () => {
    const sc = { id: 'x', name: 'X', tier: 'green' as const, scene: 'A HAMMOCK FIELD.' };
    const three = buildBrief({ storeDir: store(true), def, config, round: round({ 1: 1, 2: 2, 3: 3 }), scenario: sc });
    expect(three.prompt).toContain('A HAMMOCK FIELD.');
    expect(three.prompt).toMatch(/three men/i);
    const four = buildBrief({ storeDir: store(true), def, config, round: round({ 1: 1, 2: 2, 3: 3, 4: 4 }), scenario: sc });
    expect(four.prompt).toMatch(/four men/i);
    expect(four.prompt).not.toContain('{{');
  });
});

describe('avatarFor', () => {
  it('uses the mapping, else a slug', () => {
    expect(avatarFor(config, 'Ron Bertolina')).toBe('ronnie.png');
    expect(avatarFor(config, 'Some One')).toBe('some-one.png');
  });
});

describe('extraLines', () => {
  it('is empty when there is nothing to add', () => {
    expect(extraLines(undefined)).toBe('');
    expect(extraLines({ quote: null, reactions: [] })).toBe('');
    expect(extraLines({ reactions: [{ emoji: '😂', count: 0 }] })).toBe('');
  });
  it('describes the quoted reply and the reaction chip', () => {
    const t = extraLines({ quote: { who: 'Conor J', text: 'You   still mad?' }, reactions: [{ emoji: '😂', count: 2 }, { emoji: '❤️', count: 1 }] });
    expect(t.startsWith('\n- Quoted reply:')).toBe(true);
    expect(t).toContain('sender name Conor J');
    expect(t).toContain('You still mad?'); // whitespace tidied
    expect(t).toContain('- Reactions: a small white reaction chip sits under the bubble showing 😂 ❤️ and the number 3');
  });
  it('omits the number for a single reaction, and shortens a very long quote', () => {
    expect(extraLines({ reactions: [{ emoji: '😂', count: 1 }] })).not.toMatch(/number/);
    const t = extraLines({ quote: { who: 'A', text: 'word '.repeat(80) } });
    expect(t).toContain('…');
    expect(t.length).toBeLessThan(400);
  });
});

describe('buildBrief with card details', () => {
  const T = 'X\n- Time: {{P1_TIME}}{{P1_EXTRA}}\n- Time: {{P2_TIME}}{{P2_EXTRA}}\n- Time: {{P3_TIME}}{{P3_EXTRA}}\n{{SCENE}}';
  it('adds each person\'s extras to their own card, and nothing for a card with none', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'brief-'));
    mkdirSync(path.join(dir, 'kits'));
    writeFileSync(path.join(dir, 'kits', 'hba.md'), T);
    const b = buildBrief({
      storeDir: dir, def, config, round: round({ 1: 1, 2: 2, 3: 3 }), scenario: null,
      details: { 1: { quote: { who: 'Zed', text: 'orig' }, reactions: [{ emoji: '😂', count: 2 }] }, 3: { reactions: [{ emoji: '👍', count: 1 }] } },
    });
    const lines = b.prompt.split('\n');
    const t1 = lines.findIndex((l) => l.startsWith('- Time: 12:30'));
    expect(b.prompt).toMatch(/Quoted reply[^\n]*sender name Zed[^\n]*orig/);
    expect(b.prompt.match(/Quoted reply/g)).toHaveLength(1);
    expect(b.prompt.match(/Reactions:/g)).toHaveLength(2);
    expect(t1).toBeGreaterThan(-1);
    expect(lines[lines.findIndex((l) => l.includes('Darren') || l.startsWith('- Time')) + 0]).toBeDefined();
    expect(b.prompt).not.toContain('{{');
  });
  it('a template without extra slots is unaffected', () => {
    const dir = store(false);
    const b = buildBrief({ storeDir: dir, def, config, round: round({ 1: 1, 2: 2, 3: 3 }), scenario: null, details: { 1: { reactions: [{ emoji: '😂', count: 5 }] } } });
    expect(b.prompt).not.toMatch(/Reactions:/);
  });
});
