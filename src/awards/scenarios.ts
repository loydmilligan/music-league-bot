import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface Scenario {
  id: string;
  name: string;
  /** 'yellow' scenes only read at a glance when the defining prop is made huge, so the brief says so. */
  tier: 'green' | 'yellow';
  /** The setting, written to be drawn: what the place looks like and its defining prop. */
  scene: string;
}

/** The original fixed scene, used when an award has no scenario list. */
export const DEFAULT_SCENE =
  'A cosy, smoky 1970s living room: plaid couches, a glowing lava lamp, wood panelling, smoke curling everywhere, golden laurels framing the title. Three men sit on the couch looking blissed out: the one on the LEFT holds a bong, the one in the CENTER a pipe, the one on the RIGHT a vape pen, with smoke drifting up. A low table in front holds an ashtray, a jar and a wooden sign.';

/** The same living-room scene with room for the fourth person (a second honorable mention). */
export const DEFAULT_SCENE_4 =
  'A cosy, smoky 1970s living room: plaid couches, a glowing lava lamp, wood panelling, smoke curling everywhere, golden laurels framing the title. Four men sit on the couch in a row, one per column of the poster, looking blissed out: the man in column 1 (far left) holds a bong, the man in column 2 (the winner, a little larger) a pipe, the man in column 3 a vape pen and the man in column 4 (far right) a joint, with smoke drifting up. A low table in front holds an ashtray, a jar and a wooden sign.';

export const defaultScene = (people: 3 | 4): string => (people === 4 ? DEFAULT_SCENE_4 : DEFAULT_SCENE);

function valid(x: unknown): x is Scenario {
  const s = x as Scenario;
  return !!s && typeof s.id === 'string' && !!s.id && typeof s.name === 'string' && typeof s.scene === 'string' && (s.tier === 'green' || s.tier === 'yellow');
}

/**
 * An award's scenes: `<storeDir>/kits/<key>-scenarios.json` if present, else the copy shipped in
 * `assets/awards/`. An absent or unreadable file means the award has no scenes (empty list).
 */
export function loadScenarios(storeDir: string, awardKey: string): Scenario[] {
  const files = [path.join(storeDir, 'kits', `${awardKey}-scenarios.json`), path.resolve(process.cwd(), 'assets/awards', `${awardKey}-scenarios.json`)];
  for (const f of files) {
    if (!existsSync(f)) continue;
    try {
      const d = JSON.parse(readFileSync(f, 'utf8')) as unknown;
      if (Array.isArray(d)) return d.filter(valid);
    } catch { /* try the next file */ }
  }
  return [];
}

/**
 * A random scene that was not tried in this run and is not among the most recently used ones.
 * If that leaves nothing, the exclusion relaxes (tried-this-run always holds) so a pick is always possible.
 */
export function pickScenario(all: Scenario[], opts: { rng?: () => number; exclude?: string[]; recent?: string[] } = {}): Scenario {
  if (all.length === 0) throw new Error('no scenarios');
  const rng = opts.rng ?? Math.random;
  const tried = new Set(opts.exclude ?? []);
  const recent = (opts.recent ?? []).slice(-Math.max(0, Math.min(10, all.length - tried.size - 1)));
  let pool = all.filter((s) => !tried.has(s.id) && !recent.includes(s.id));
  if (pool.length === 0) pool = all.filter((s) => !tried.has(s.id));
  if (pool.length === 0) pool = all;
  return pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))];
}

/** The scene section of the brief: the setting plus the same staging rules for every scene. */
export function sceneText(s: Scenario, people: 3 | 4 = 3): string {
  const seats =
    people === 4
      ? 'The four men are right in the middle of this scene, in a row facing the viewer, one per column of the poster: column 1 (far left), column 2 (the winner, shown a little larger), column 3 and column 4 (far right). Each looks blissed out and is clearly holding or using cannabis: the man in column 1 a bong, column 2 a pipe, column 3 a vape pen, column 4 a joint, with smoke drifting up.'
      : 'The three men are right in the middle of this scene, in a row facing the viewer: LEFT, CENTER (the winner, shown a little larger) and RIGHT. Each looks blissed out and is clearly holding or using cannabis: the LEFT man a bong, the CENTER man a pipe, the RIGHT man a vape pen or a joint, with smoke drifting up.';
  const parts = [
    s.scene,
    `${seats} A small wooden sign in front reads WEEKLY HIGH-LIGHTS.`,
    'Make the setting unmistakable at a glance: a viewer should be able to name the place from the picture alone.',
  ];
  if (s.tier === 'yellow') parts.push('Exaggerate the defining prop of this setting so it is unusually large and prominent.');
  return parts.join('\n\n');
}

const HISTORY_KEEP = 12;
const historyFile = (storeDir: string) => path.join(storeDir, 'scenario-history.json');

export function loadHistory(storeDir: string, awardKey: string): string[] {
  try {
    const d = JSON.parse(readFileSync(historyFile(storeDir), 'utf8')) as Record<string, unknown>;
    const l = d[awardKey];
    return Array.isArray(l) ? l.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}

export function recordScenario(storeDir: string, awardKey: string, id: string): void {
  let all: Record<string, string[]> = {};
  try { all = JSON.parse(readFileSync(historyFile(storeDir), 'utf8')) as Record<string, string[]>; } catch { /* first one */ }
  all[awardKey] = [...(all[awardKey] ?? []).filter((x) => x !== id), id].slice(-HISTORY_KEEP);
  writeFileSync(historyFile(storeDir), JSON.stringify(all), { mode: 0o600 });
}
