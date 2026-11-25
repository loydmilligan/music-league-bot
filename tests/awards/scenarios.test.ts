import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadHistory, loadScenarios, pickScenario, recordScenario, sceneText, type Scenario } from '../../src/awards/scenarios.js';

const mk = (id: string, tier: 'green' | 'yellow' = 'green'): Scenario => ({ id, name: id.toUpperCase(), tier, scene: `scene of ${id}` });
const ALL = ['a', 'b', 'c', 'd', 'e'].map((i) => mk(i));

describe('pickScenario', () => {
  it('never picks one already tried this run', () => {
    for (let i = 0; i < 50; i++) expect(['d', 'e']).toContain(pickScenario(ALL, { exclude: ['a', 'b', 'c'] }).id);
  });
  it('avoids the recently used ones while others remain', () => {
    for (let i = 0; i < 50; i++) expect(['d', 'e']).toContain(pickScenario(ALL, { recent: ['a', 'b', 'c'] }).id);
  });
  it('relaxes the recent rule rather than failing when everything is recent', () => {
    expect(ALL.map((s) => s.id)).toContain(pickScenario(ALL, { recent: ['a', 'b', 'c', 'd', 'e'] }).id);
  });
  it('is deterministic for a given random source', () => {
    expect(pickScenario(ALL, { rng: () => 0 }).id).toBe('a');
    expect(pickScenario(ALL, { rng: () => 0.99 }).id).toBe('e');
  });
  it('throws when there are none', () => expect(() => pickScenario([])).toThrow());
});

describe('sceneText', () => {
  it('includes the setting, the three seats, the weed and the sign', () => {
    const t = sceneText(mk('hammock'));
    expect(t).toContain('scene of hammock');
    expect(t).toMatch(/LEFT.*CENTER.*RIGHT/s);
    expect(t).toMatch(/cannabis/);
    expect(t).toContain('WEEKLY HIGH-LIGHTS');
    expect(t).not.toMatch(/Exaggerate/);
  });
  it('seats four men when there are four', () => {
    const t = sceneText(mk('hammock'), 4);
    expect(t).toMatch(/four men/i);
    expect(t).toMatch(/column 4/);
    expect(sceneText(mk('hammock'), 3)).not.toMatch(/column/);
  });
  it('asks for an exaggerated prop on yellow scenes only', () => {
    expect(sceneText(mk('x', 'yellow'))).toMatch(/Exaggerate the defining prop/);
  });
});

describe('loadScenarios / history', () => {
  it('prefers the kit file in the store, ignores malformed entries, and is empty when there is none', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'scn-'));
    mkdirSync(path.join(dir, 'kits'));
    writeFileSync(path.join(dir, 'kits', 'zzz-scenarios.json'), JSON.stringify([mk('ok'), { id: 'bad' }, 5]));
    expect(loadScenarios(dir, 'zzz').map((s) => s.id)).toEqual(['ok']);
    expect(loadScenarios(dir, 'no-such-award')).toEqual([]);
  });
  it('falls back to the list shipped with the bot, and it holds the 42 agreed scenes', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'scn-'));
    const l = loadScenarios(dir, 'hba');
    expect(l).toHaveLength(42);
    expect(l.filter((s) => s.tier === 'yellow')).toHaveLength(8);
    expect(l.map((s) => s.name)).toContain('Hammock gathering');
    expect(l.map((s) => s.name.toLowerCase()).join('|')).not.toMatch(/astrology|chakra|forest bathing|cacao|meditation|bookstore|chess/);
  });
  it('keeps the most recent ids per award', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'scn-'));
    expect(loadHistory(dir, 'hba')).toEqual([]);
    for (let i = 0; i < 15; i++) recordScenario(dir, 'hba', `s${i}`);
    recordScenario(dir, 'hba', 's14');
    const h = loadHistory(dir, 'hba');
    expect(h).toHaveLength(12);
    expect(h[h.length - 1]).toBe('s14');
    expect(loadHistory(dir, 'bbb')).toEqual([]);
  });
});
