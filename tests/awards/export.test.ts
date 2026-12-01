import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exportRound, posterFile } from '../../src/awards/export.js';
import type { AwardRound, AwardsConfig } from '../../src/awards/types.js';

const config: AwardsConfig = {
  postGroup: 'g@g.us', groupName: 'G', leagueId: 5, digestBaseUrl: '', recapBaseUrl: '',
  awards: [{ key: 'hba', prefix: 'hba', name: 'The Half Baked Awards', owners: ['1@c.us'], approvers: ['1@c.us', '2@c.us'], day: 6, window: 'week', promptTemplate: 'hba.md' }],
};
const cand = (n: number) => ({ n, who: 'A', authorId: null, text: `q${n}`, ts: '2026-11-25T00:00:00.000Z', msgId: `m${n}`, reactions: [] });

function mk(rounds: AwardRound[]) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE seasons(id INTEGER PRIMARY KEY, league_id INTEGER, season_number INTEGER, status TEXT);
    CREATE TABLE rounds(id INTEGER PRIMARY KEY, season_id INTEGER, round_number INTEGER, submission_deadline TEXT, name TEXT);
    CREATE TABLE digest2_shares(round_id INTEGER PRIMARY KEY, slug TEXT, created_at TEXT, updated_at TEXT);
    INSERT INTO seasons VALUES (1, 5, 2, 'active');
    INSERT INTO rounds VALUES (172, 1, 6, '2026-11-10T00:00:00Z', 'TBD'), (173, 1, 7, '2026-11-17T00:00:00Z', 'More Cowbell!');
    INSERT INTO digest2_shares VALUES (172, 'a', '2026-11-17T08:00:00Z', ''), (173, 'b', '2026-11-24T08:00:00Z', '');
  `);
  const store = {
    config: () => config,
    all: () => rounds,
    get: (award: string, roundId: number) => rounds.find((r) => r.award === award && r.roundId === roundId) ?? { award, roundId, candidates: [], picks: {}, approvals: [] },
  };
  return { db, store };
}

const r172: AwardRound = { award: 'hba', roundId: 172, candidates: [cand(1), cand(2), cand(3)], picks: { 1: 3, 2: 1, 3: 2 }, approvals: ['1@c.us', '2@c.us'], approvedAt: 'x', poster: '/app/data/awards/posters/p.jpg', scenario: 'cat-cafe', sentAt: 's', postedAt: 's' };
const r173: AwardRound = { award: 'hba', roundId: 173, candidates: [cand(1)], picks: {}, approvals: [] };

describe('exportRound', () => {
  it('with no round, gives the round the award is collecting for, not the newest posted one', () => {
    const { db, store } = mk([r173, r172]);
    const v = exportRound(store, db, 'hba', null, new Date('2026-11-26T00:00:00Z'))!;
    expect(v.roundId).toBe(173);
    expect(v).toMatchObject({ current: true, roundName: 'More Cowbell!', approved: false, hasPoster: false, scenario: null, awardName: 'The Half Baked Awards' });
    expect(v.candidates.map((c) => c.text)).toEqual(['q1']);
  });

  it('a named round comes back with its picks, approval and poster flag', () => {
    const { db, store } = mk([r173, r172]);
    const v = exportRound(store, db, 'hba', 172, new Date('2026-11-26T00:00:00Z'))!;
    expect(v).toMatchObject({ roundId: 172, current: false, approved: true, hasPoster: true, scenario: 'cat-cafe', picks: { 1: 3, 2: 1, 3: 2 } });
  });

  it('half the approvers is not approved', () => {
    const { db, store } = mk([{ ...r172, approvals: ['1@c.us'] }]);
    expect(exportRound(store, db, 'hba', 172, new Date('2026-11-26T00:00:00Z'))!.approved).toBe(false);
  });

  it('unknown award or round is null', () => {
    const { db, store } = mk([r172]);
    expect(exportRound(store, db, 'nope', null, new Date())).toBeNull();
    expect(exportRound(store, db, 'hba', 999, new Date())).toBeNull();
  });
});

describe('posterFile', () => {
  it('reads only from the posters folder, by basename', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'aw-'));
    mkdirSync(path.join(dir, 'posters'));
    writeFileSync(path.join(dir, 'posters', 'p.jpg'), 'IMG');
    writeFileSync(path.join(dir, 'secret.txt'), 'NO');
    const { store } = mk([r172, { ...r173, poster: '../secret.txt' }]);
    expect(posterFile(store, dir, 'hba', 172)).toEqual({ name: 'p.jpg', data: Buffer.from('IMG') });
    expect(posterFile(store, dir, 'hba', 173)).toBeNull();
    expect(posterFile(store, dir, 'hba', 1)).toBeNull();
  });
});
