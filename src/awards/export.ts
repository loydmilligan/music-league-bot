/**
 * Read-only view of one award round for other local programs (the Half Baked show builder).
 * Never changes the store. The poster is named by basename only; `posterFile` reads it.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { fullyApproved } from './model.js';
import { targetRound } from './schedule.js';
import type { AwardRound, AwardsConfig, Candidate } from './types.js';

export interface AwardRoundView {
  award: string;
  awardName: string;
  roundId: number;
  roundName: string | null;
  /** True when this is the round the award's DMs act on right now. */
  current: boolean;
  candidates: Candidate[];
  picks: AwardRound['picks'];
  approved: boolean;
  approvedAt: string | null;
  scenario: string | null;
  hasPoster: boolean;
  sentAt: string | null;
}

interface Store { config(): AwardsConfig; all(): AwardRound[]; get(award: string, roundId: number): AwardRound }

/**
 * The named round, or with no round: the round the award is collecting for now, else its newest record.
 * null when the award is unknown or has no round at all.
 */
export function exportRound(
  store: Store, db: Database.Database, award: string, roundId: number | null, now: Date,
): AwardRoundView | null {
  const config = store.config();
  const def = config.awards.find((a) => a.key === award);
  if (!def) return null;
  const all = store.all();
  const target = targetRound(db, config.leagueId, def, all, now);
  let id = roundId;
  if (id === null) {
    id = target?.roundId ?? all.filter((r) => r.award === award).map((r) => r.roundId).sort((a, b) => b - a)[0] ?? null;
  }
  if (id === null) return null;
  const r = store.get(award, id);
  const row = db.prepare('SELECT name FROM rounds WHERE id = ?').get(id) as { name: string | null } | undefined;
  if (!row && r.candidates.length === 0) return null;
  const approved = def.approvers.length > 0 && fullyApproved(def, r);
  return {
    award,
    awardName: def.name,
    roundId: id,
    roundName: row?.name ?? null,
    current: target?.roundId === id,
    candidates: r.candidates,
    picks: r.picks,
    approved,
    approvedAt: r.approvedAt ?? null,
    scenario: r.scenario ?? null,
    hasPoster: !!r.poster,
    sentAt: r.sentAt ?? null,
  };
}

/** The round's poster image, or null. Only ever reads inside `<storeDir>/posters`. */
export function posterFile(store: Store, storeDir: string, award: string, roundId: number): { name: string; data: Buffer } | null {
  const r = store.get(award, roundId);
  if (!r.poster) return null;
  const name = path.basename(r.poster);
  try {
    return { name, data: readFileSync(path.join(storeDir, 'posters', name)) };
  } catch {
    return null;
  }
}
