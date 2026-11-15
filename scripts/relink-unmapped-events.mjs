#!/usr/bin/env node
/**
 * Re-link submission_events / vote_events rows whose round_id is NULL using the
 * deadline-window rule from emailIngest (for rounds still titled "TBD").
 * Dry run by default; --write updates round_id only, never other columns.
 *   LEAGUE_DB=/path/to/copy.db node scripts/relink-unmapped-events.mjs [--write]
 */
import { spawnSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (!process.env.RELINK_TSX) {
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(resolve(ROOT, 'node_modules/tsx/dist/loader.mjs')).href,
    fileURLToPath(import.meta.url), ...process.argv.slice(2)], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, RELINK_TSX: '1' } });
  process.exit(r.status ?? 1);
}
const WRITE = process.argv.includes('--write');
const Database = createRequire(resolve(ROOT, 'ui/package.json'))('better-sqlite3');
const { resolveLeagueIdFromLabel, resolveRoundByWindow } = await import('../src/email/emailIngest.ts');
const db = new Database(process.env.LEAGUE_DB ?? resolve(ROOT, 'data/league.db'));
for (const table of ['vote_events', 'submission_events']) {
  const rows = db.prepare(`SELECT message_id, league_label, occurred_at FROM ${table} WHERE round_id IS NULL`).all();
  let linked = 0;
  for (const r of rows) {
    const leagueId = resolveLeagueIdFromLabel(db, r.league_label);
    const id = leagueId == null ? null : resolveRoundByWindow(db, leagueId, r.occurred_at);
    if (id == null) continue;
    linked++;
    if (WRITE) db.prepare(`UPDATE ${table} SET round_id = ? WHERE message_id = ? AND round_id IS NULL`).run(id, r.message_id);
  }
  console.log(`${table}: ${rows.length} unmapped, ${linked} ${WRITE ? 'linked' : 'linkable'}`);
}
if (!WRITE) console.log('(dry run; pass --write)');
