import { beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { handleAwardDm, resetAwardDmState, retryAwaitingForwards, type AwardDmDeps } from '../../src/awards/dm.js';
import { openAwardStore } from '../../src/awards/store.js';
import type { AwardsConfig } from '../../src/awards/types.js';

const G = 'Test Group';
const WAIT_REPLY = "Couldn't find that message in the group chat yet. I'll keep checking for 10 minutes and message you when it turns up.";
const MATT = '15550001@c.us';
const CONOR = '15550002@c.us';
const STRANGER = '15550009@c.us';

let db: Database.Database;
let files: { to: string; file: string; caption: string }[] = [];
let dir: string;
let sent: { to: string; text: string }[];
let reacts: string[];
let clock: Date;
let n: number;
let deps: AwardDmDeps;

const config: AwardsConfig = {
  postGroup: 'test@g.us', groupName: G, leagueId: 1, digestBaseUrl: 'https://d', recapBaseUrl: 'https://r',
  avatars: { 'Zed Tester': 'zed.png' },
  awards: [
    { key: 'bbb', prefix: 'bbb', name: 'BBB', owners: [MATT], approvers: [MATT], day: 1, window: 'round', promptTemplate: 'bbb.md' },
    { key: 'hba', prefix: 'hba', name: 'Half Baked', owners: [CONOR], approvers: [CONOR, MATT], day: 6, window: 'round', promptTemplate: 'hba.md' },
  ],
};

function chat(sender: string, text: string, ts: string) {
  db.prepare(`INSERT INTO chat_messages (id, platform, group_name, group_key, sender, text, ts, msg_hash, captured_at) VALUES (?, 'wa', ?, ?, ?, ?, ?, ?, ?)`)
    .run(`c${++n}`, G, G, sender, text, ts, `h${n}`, ts);
}

function dm(author: string, body: string, extra: Record<string, unknown> = {}) {
  return { body, from: author, author, chatName: '', fromMe: false, react: async (e: string) => { reacts.push(e); }, ...extra } as never;
}
const fwd = (author: string, body: string) => dm(author, body, { isForwarded: true, hasMedia: false });
const last = () => sent[sent.length - 1]?.text;

beforeEach(() => {
  resetAwardDmState();
  n = 0; sent = []; reacts = [];
  // Round 7 released 11-03 20:00Z; BBB day 1 = 11-04 16:00Z, so BBB still targets 7 until 11-05 16:00Z.
  clock = new Date('2026-11-04T20:00:00Z');
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE seasons(id INTEGER PRIMARY KEY, league_id INTEGER, season_number INTEGER, status TEXT);
    CREATE TABLE rounds(id INTEGER PRIMARY KEY, season_id INTEGER, round_number INTEGER, submission_deadline TEXT);
    CREATE TABLE digest2_shares(round_id INTEGER PRIMARY KEY, slug TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE chat_messages (id TEXT PRIMARY KEY, platform TEXT, group_name TEXT, group_key TEXT, sender TEXT, text TEXT, ts TEXT, msg_hash TEXT, captured_at TEXT, sender_handle TEXT, source_path TEXT);
    CREATE TABLE wa_messages (msg_id TEXT PRIMARY KEY, chat_id TEXT, chat_name TEXT, author_id TEXT, author_name TEXT, snippet TEXT, ts TEXT);
    INSERT INTO seasons VALUES (1, 1, 1, 'active');
    INSERT INTO rounds VALUES (7, 1, 1, '2026-11-01T00:00:00Z');
    INSERT INTO digest2_shares VALUES (7, 's', '2026-11-03T20:00:00Z', '2026-11-03T20:00:00Z');
  `);
  dir = mkdtempSync(path.join(tmpdir(), 'awdm-'));
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  mkdirSync(path.join(dir, 'kits'));
  writeFileSync(path.join(dir, 'kits', 'bbb.md'), 'Poster for {{AWARD_NAME}}: {{P1_NAME}} / {{P2_NAME}} / {{P3_NAME}}');
  writeFileSync(path.join(dir, 'kits', 'hba.md'), 'Broken {{NOPE}}');
  const store = openAwardStore(dir);
  deps = {
    store, storeDir: dir, db, groupName: G, now: () => clock,
    isPerson: async (a, ids) => ids.includes(a),
    readReactions: async () => [{ emoji: '😂', who: ['x'] }],
    sendText: async (to, text) => { sent.push({ to, text }); },
    sendImage: async () => {},
    sendFile: async (to, file, caption) => { files.push({ to, file, caption }); },
    savePoster: async () => 'p.png',
    log: () => {},
  };
  files = [];
});

describe('handleAwardDm', () => {
  it('test mode: Matt runs hba end to end on a private copy; Conor is untouched', async () => {
    const cfg = { ...config, awards: config.awards.map((a) => (a.key === 'hba' ? { ...a, posterMaker: MATT, genModel: 'm', autoFlag: true } : a)) };
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg));
    writeFileSync(path.join(dir, 'kits', 'hba.md'), 'Poster {{P1_NAME}}');
    let k = 0;
    const images: { to: string; caption: string }[] = [];
    deps.generatePoster = async () => ({ mimetype: 'image/png', data: 'AA==' });
    deps.savePoster = async (award) => `${award}-${++k}.png`;
    deps.sendImage = async (to, _f, caption) => { images.push({ to, caption }); };
    expect(await handleAwardDm(dm(CONOR, 'hba test on'), deps)).toBe(false); // owners can't
    expect(await handleAwardDm(dm(MATT, 'hba test on'), deps)).toBe(true);
    expect(last()).toMatch(/^Test mode ON/);
    const lines = ['first funny line here', 'second funny line here', 'third funny line here', 'conor only line here'];
    lines.forEach((t, i) => chat(`P${i}`, t, `2026-11-04T1${i}:00:00Z`));
    // Matt's forward still needs the command (he owns bbb too).
    sent = [];
    await handleAwardDm(fwd(MATT, lines[0]), deps);
    expect(sent).toEqual([]);
    await handleAwardDm(dm(MATT, 'hba'), deps);
    expect(last()).toMatch(/^Added to Half Baked \(TEST\) candidates: #1 P0/);
    await handleAwardDm(fwd(CONOR, lines[3]), deps); // Conor auto-flags into the real record
    for (const t of lines.slice(1, 3)) { await handleAwardDm(fwd(MATT, t), deps); await handleAwardDm(dm(MATT, 'hba'), deps); }
    for (const p of ['hba-1st 1', 'hba-2nd 2', 'hba-3rd 3']) await handleAwardDm(dm(MATT, p), deps);
    expect(deps.store.get('hba-test', 7)).toMatchObject({ poster: 'hba-test-1.png' });
    expect(images.map((x) => x.to)).toEqual([MATT]); // preview to Matt
    // Three redos: the third needs Matt's own OK.
    await handleAwardDm(dm(MATT, 'hba redo a'), deps);
    await handleAwardDm(dm(MATT, 'hba redo b'), deps);
    await handleAwardDm(dm(MATT, 'hba redo c'), deps);
    expect(last()).toMatch(/used your 2 redos/);
    await handleAwardDm(dm(MATT, 'hba redo ok'), deps);
    expect(deps.store.get('hba-test', 7).poster).toBe('hba-test-4.png');
    images.length = 0;
    await handleAwardDm(dm(MATT, 'approve'), deps);
    expect(images).toHaveLength(1);
    expect(images[0].to).toBe(MATT);
    expect(last()).toMatch(/^TEST: approved\..*Nothing was posted/);
    // Real record: only Conor's candidate, no picks, no poster.
    const real = deps.store.get('hba', 7);
    expect(real.candidates.map((x) => x.who)).toEqual(['P3']);
    expect(real.picks).toEqual({});
    expect(real.poster).toBeUndefined();
    await handleAwardDm(dm(MATT, 'hba test reset'), deps);
    expect(deps.store.get('hba-test', 7).candidates).toEqual([]);
    await handleAwardDm(dm(MATT, 'hba test off'), deps);
    // Back on the real record: as an approver Matt can read the list, but not flag or pick.
    expect(await handleAwardDm(dm(MATT, 'hba candidates'), deps)).toBe(true);
    expect(last()).toMatch(/^Half Baked candidates this round:\n1\. P3 /);
    expect(await handleAwardDm(dm(MATT, 'hba-1st 1'), deps)).toBe(false);
    expect(await handleAwardDm(dm(STRANGER, 'hba candidates'), deps)).toBe(false);
  });

  it('genModel: poster made on the 3rd pick; owner gets 2 redos, then the maker must OK', async () => {
    const cfg = { ...config, awards: config.awards.map((a) => (a.key === 'hba' ? { ...a, posterMaker: MATT, genModel: 'm', posterPendingNote: 'Hang tight.' } : a)) };
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg));
    writeFileSync(path.join(dir, 'kits', 'hba.md'), 'Poster {{P1_NAME}}');
    const prompts: string[] = [];
    let fail = false;
    let k = 0;
    deps.generatePoster = async (_m, prompt, files) => {
      if (fail) throw new Error('boom');
      prompts.push(prompt);
      expect(files).toHaveLength(4);
      return { mimetype: 'image/png', data: 'AA==' };
    };
    deps.savePoster = async () => `p${++k}.png`;
    for (const [i, t] of ['first funny line here', 'second funny line here', 'third funny line here'].entries()) {
      chat(`P${i}`, t, `2026-11-04T1${i}:00:00Z`);
      await handleAwardDm(fwd(CONOR, t), deps);
      await handleAwardDm(dm(CONOR, 'hba'), deps);
    }
    sent = []; files = [];
    await handleAwardDm(dm(CONOR, 'hba-1st 1'), deps);
    await handleAwardDm(dm(CONOR, 'hba-2nd 2'), deps);
    await handleAwardDm(dm(CONOR, 'hba-3rd 3'), deps);
    expect(deps.store.get('hba', 7).poster).toBe('p1.png');
    expect(files).toEqual([]); // no kit: the bot made it
    expect(sent.filter((x) => x.to === CONOR).map((x) => x.text).join('\n')).toMatch(/Hang tight\.[\s\S]*Reply "approve"[\s\S]*2 redos left/);

    await handleAwardDm(dm(CONOR, 'hba redo Make the smoke THICKER'), deps);
    expect(prompts[1]).toMatch(/## Changes requested\n\nMake the smoke THICKER/);
    expect(deps.store.get('hba', 7)).toMatchObject({ poster: 'p2.png', regens: 1, approvals: [] });
    expect(last()).toMatch(/1 redo left/);

    // A failed redo doesn't count.
    fail = true;
    await handleAwardDm(dm(CONOR, 'hba redo again'), deps);
    expect(deps.store.get('hba', 7).regens).toBe(1);
    expect(last()).toMatch(/didn't count/);
    fail = false;
    await handleAwardDm(dm(CONOR, 'hba redo'), deps);
    expect(deps.store.get('hba', 7).regens).toBe(2);

    // Third redo: asks Matt.
    sent = [];
    await handleAwardDm(dm(CONOR, 'hba redo bigger laurels'), deps);
    expect(deps.store.get('hba', 7).poster).toBe('p3.png');
    expect(sent.find((x) => x.to === MATT)?.text).toMatch(/wants another Half Baked redo: "bigger laurels"\. Reply "hba redo ok"/);
    expect(last()).toMatch(/used your 2 redos/);

    await handleAwardDm(dm(MATT, 'hba redo ok'), deps);
    expect(prompts[prompts.length - 1]).toMatch(/bigger laurels/);
    expect(deps.store.get('hba', 7)).toMatchObject({ poster: 'p4.png' });
    expect(deps.store.get('hba', 7).redoRequest).toBeUndefined();
    expect(await handleAwardDm(dm(MATT, 'hba redo ok'), deps)).toBe(true);
    expect(last()).toBe('No redo is waiting for your OK.');
    expect(await handleAwardDm(dm(STRANGER, 'hba redo'), deps)).toBe(false);
  });

  it('genModel: failed generation hands the kit to the posterMaker', async () => {
    const cfg = { ...config, awards: config.awards.map((a) => (a.key === 'hba' ? { ...a, posterMaker: MATT, genModel: 'm' } : a)) };
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg));
    writeFileSync(path.join(dir, 'kits', 'hba.md'), 'Poster {{P1_NAME}}');
    deps.generatePoster = async () => { throw new Error('boom'); };
    for (const [i, t] of ['first funny line here', 'second funny line here', 'third funny line here'].entries()) {
      chat(`P${i}`, t, `2026-11-04T1${i}:00:00Z`);
      await handleAwardDm(fwd(CONOR, t), deps);
      await handleAwardDm(dm(CONOR, 'hba'), deps);
    }
    for (const p of ['hba-1st 1', 'hba-2nd 2', 'hba-3rd 3']) await handleAwardDm(dm(CONOR, p), deps);
    expect(sent.find((x) => x.to === MATT)?.text).toMatch(/^Couldn't make the Half Baked poster automatically/);
    expect(files.map((f) => f.to)).toEqual([MATT]);
  });

  it('posterMaker: owner gets the note; maker gets prompt and kit, and may send the poster', async () => {
    const cfg = { ...config, awards: config.awards.map((a) => (a.key === 'hba' ? { ...a, posterMaker: MATT, posterPendingNote: 'Hang tight.' } : a)) };
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg));
    writeFileSync(path.join(dir, 'kits', 'hba.md'), 'Poster {{P1_NAME}}');
    for (const [i, t] of ['first funny line here', 'second funny line here', 'third funny line here'].entries()) {
      chat(`P${i}`, t, `2026-11-04T1${i}:00:00Z`);
      await handleAwardDm(fwd(CONOR, t), deps);
      await handleAwardDm(dm(CONOR, 'hba'), deps);
    }
    sent = []; files = [];
    await handleAwardDm(dm(CONOR, 'hba-1st 1'), deps);
    await handleAwardDm(dm(CONOR, 'hba-2nd 2'), deps);
    await handleAwardDm(dm(CONOR, 'hba-3rd 3'), deps);
    const toConor = sent.filter((x) => x.to === CONOR).map((x) => x.text);
    const toMatt = sent.filter((x) => x.to === MATT).map((x) => x.text);
    expect(toConor[toConor.length - 1]).toMatch(/is decided! .*Hang tight\.$/);
    expect(toConor.join('\n')).not.toMatch(/Poster P0/);
    expect(toMatt[0]).toMatch(/caption "hba poster"/);
    expect(toMatt[1]).toBe('Poster P0');
    expect(files.map((f) => f.to)).toEqual([MATT]);
    // The maker may resend the kit and send the poster; a stranger may not.
    expect(await handleAwardDm(dm(MATT, 'hba kit'), deps)).toBe(true);
    expect(await handleAwardDm(dm(STRANGER, 'hba kit'), deps)).toBe(false);
    const img = { hasMedia: true, downloadMedia: async () => ({ mimetype: 'image/png', data: 'AA==' }) };
    expect(await handleAwardDm(dm(MATT, 'hba poster', img), deps)).toBe(true);
    expect(deps.store.get('hba', 7).poster).toBe('p.png');
    // Matt cannot pick: that stays owner-only.
    expect(await handleAwardDm(dm(MATT, 'hba-1st 2'), deps)).toBe(false);
  });

  it('autoFlag: an owner forward is flagged with no prefix message', async () => {
    const auto = { ...config, awards: config.awards.map((a) => (a.key === 'hba' ? { ...a, autoFlag: true } : a)) };
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify(auto));
    chat('Alex Q', 'unique joke about toast number one', '2026-11-04T10:00:00Z');
    chat('Bo Z', 'lol', '2026-11-04T10:01:00Z');
    chat('Cy W', 'lol', '2026-11-04T10:02:00Z');
    expect(await handleAwardDm(fwd(CONOR, 'unique joke about toast number one'), deps)).toBe(true);
    expect(reacts).toEqual(['👍']);
    expect(last()).toMatch(/^Added to Half Baked candidates: #1 Alex Q, /);
    // Ambiguous forward lists matches; hba 2 still chooses.
    await handleAwardDm(fwd(CONOR, 'lol'), deps);
    expect(last()).toMatch(/^That text appears 2 times\. Send hba 1…hba 2/);
    await handleAwardDm(dm(CONOR, 'hba 2'), deps);
    expect(last()).toMatch(/^Added to Half Baked candidates: #2 Cy W, /);
    // Owners without autoFlag stay silent on forward.
    const before = sent.length;
    expect(await handleAwardDm(fwd(MATT, 'unique joke about toast number one'), deps)).toBe(true);
    expect(sent.length).toBe(before);
  });

  it('non-owner bbb: false, no react, no send', async () => {
    expect(await handleAwardDm(dm(STRANGER, 'bbb'), deps)).toBe(false);
    expect(reacts).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('Conor hba works; Conor bbb falls through', async () => {
    chat('Alex Q', 'unique joke about toast number one', '2026-11-04T10:00:00Z');
    expect(await handleAwardDm(fwd(CONOR, 'unique joke about toast number one'), deps)).toBe(true);
    expect(await handleAwardDm(dm(CONOR, 'hba'), deps)).toBe(true);
    expect(last()).toMatch(/^Added to Half Baked candidates: #1 Alex Q, /);
    expect(await handleAwardDm(dm(CONOR, 'bbb'), deps)).toBe(false);
  });

  it('forward from a non-owner falls through; from an owner is silent', async () => {
    expect(await handleAwardDm(fwd(STRANGER, 'hi'), deps)).toBe(false);
    expect(await handleAwardDm(fwd(MATT, 'hi'), deps)).toBe(true);
    expect(sent).toEqual([]);
  });

  it('owner: forward then bbb adds a candidate with reactions', async () => {
    chat('Alex Q', 'unique joke about toast number one', '2026-11-04T03:58:00Z');
    db.prepare(`INSERT INTO wa_messages VALUES ('m1','g@g.us',?,?,?,?,?)`).run(G, '1@c.us', 'Alex Q', 'unique joke about toast number one', '2026-11-04T03:58:00Z');
    await handleAwardDm(fwd(MATT, 'unique joke about toast number one'), deps);
    expect(await handleAwardDm(dm(MATT, 'bbb'), deps)).toBe(true);
    expect(reacts).toEqual(['👍']);
    expect(last()).toBe('Added to BBB candidates: #1 Alex Q, Tue Nov 3 7:58 PM');
    const r = deps.store.get('bbb', 7);
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0].reactions).toEqual([{ emoji: '😂', who: ['x'] }]);
    await handleAwardDm(fwd(MATT, 'unique joke about toast number one'), deps);
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    expect(last()).toBe('Already a candidate: #1 Alex Q, Tue Nov 3 7:58 PM');
    expect(deps.store.get('bbb', 7).candidates).toHaveLength(1);
  });

  it('no recent forward / stale forward', async () => {
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    expect(last()).toBe('Forward me the message first, then send bbb within 2 minutes.');
    await handleAwardDm(fwd(MATT, 'x'), deps);
    clock = new Date(clock.getTime() + 3 * 60_000);
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    expect(last()).toBe('Forward me the message first, then send bbb within 2 minutes.');
  });

  it('not found adds nothing', async () => {
    await handleAwardDm(fwd(MATT, 'nothing like this'), deps);
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    expect(last()).toBe(WAIT_REPLY);
    expect(deps.store.get('bbb', 7).candidates).toHaveLength(0);
  });

  it('ambiguous lists matches, then bbb 2 adds the second', async () => {
    chat('Alex Q', 'lol', '2026-11-04T03:58:00Z');
    chat('Bo Z', 'lol', '2026-11-04T04:10:00Z');
    await handleAwardDm(fwd(MATT, 'lol'), deps);
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    expect(last()).toBe('That text appears 2 times. Send bbb 1…bbb 2 to choose:\n1. Alex Q, Tue Nov 3 7:58 PM\n2. Bo Z, Tue Nov 3 8:10 PM');
    expect(deps.store.get('bbb', 7).candidates).toHaveLength(0);
    await handleAwardDm(dm(MATT, 'bbb 2'), deps);
    expect(last()).toBe('Added to BBB candidates: #1 Bo Z, Tue Nov 3 8:10 PM');
    await handleAwardDm(dm(MATT, 'bbb 9'), deps);
    expect(deps.store.get('bbb', 7).candidates).toHaveLength(1);
  });

  it('list output', async () => {
    await handleAwardDm(dm(MATT, 'bbb candidates'), deps);
    expect(last()).toBe('No BBB candidates yet.');
    chat('Alex Q', 'a joke', '2026-11-04T03:58:00Z');
    await handleAwardDm(fwd(MATT, 'a joke'), deps);
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    await handleAwardDm(dm(MATT, 'bbb candidates'), deps);
    expect(last()).toBe('BBB candidates this round:\n1. Alex Q (Tue Nov 3 7:58 PM): a joke');
  });

  async function seed(k: number) {
    for (let i = 1; i <= k; i++) {
      const name = i === 1 ? 'Zed Tester' : `P${i} Person`;
      chat(name, `joke number ${i} is here`, `2026-11-04T0${i}:00:00Z`);
      await handleAwardDm(fwd(MATT, `joke number ${i} is here`), deps);
      await handleAwardDm(dm(MATT, 'bbb'), deps);
    }
  }

  it('bad numbers leave state unchanged (0, 9)', async () => {
    await seed(2);
    sent = []; reacts = [];
    const before = JSON.stringify(deps.store.get('bbb', 7));
    await handleAwardDm(dm(MATT, 'bbb-1 9'), deps);
    expect(last()).toBe("There's no #9; the list has 2.");
    await handleAwardDm(dm(MATT, 'bbb-1 0'), deps);
    expect(last()).toBe("There's no #0; the list has 2.");
    expect(JSON.stringify(deps.store.get('bbb', 7))).toBe(before);
    expect(reacts).toEqual(['👍', '👍']);
  });

  it('full picks: confirmations, decided message, prompt', async () => {
    await seed(3);
    sent = [];
    await handleAwardDm(dm(MATT, 'bbb-1 1'), deps);
    expect(last()).toBe('First place: #1 Zed Tester, "joke number 1 is here"');
    await handleAwardDm(dm(MATT, 'bbb-2 2'), deps);
    sent = [];
    await handleAwardDm(dm(MATT, 'bbb-3 3'), deps);
    expect(sent.map((s) => s.text)).toEqual([
      'Third place: #3 P3 Person, "joke number 3 is here"',
      'BBB is decided! 🥇 Zed Tester 🥈 P2 Person 🥉 P3 Person. Ready to design the poster. Prompt below; attach: zed.png, p2-person.png, p3-person.png.',
      'Poster for BBB: Zed Tester / P2 Person / P3 Person',
    ]);
    expect(deps.store.get('bbb', 7).decidedAt).toBeTruthy();
  });

  it('moving a pick reports the cleared place; changed pick resets approvals', async () => {
    await seed(3);
    await handleAwardDm(dm(MATT, 'bbb-1 1'), deps);
    await handleAwardDm(dm(MATT, 'bbb-2 2'), deps);
    await handleAwardDm(dm(MATT, 'bbb-2 1'), deps);
    expect(last()).toBe('Second place: #1 Zed Tester, "joke number 1 is here" (First place is now empty.)');
    const r = deps.store.get('bbb', 7);
    deps.store.put({ ...r, approvals: [MATT], approvedAt: '2026-11-05T00:00:00Z' });
    await handleAwardDm(dm(MATT, 'bbb-3 3'), deps);
    expect(last()).toMatch(/ Approval was reset\.$/);
    const r2 = deps.store.get('bbb', 7);
    expect(r2.approvals).toEqual([]);
    expect(r2.approvedAt).toBeUndefined();
  });

  it('missing kit or bad template: decided message still sent, prompt message explains', async () => {
    // hba template has an unknown field
    for (let i = 1; i <= 3; i++) {
      chat(`Q${i} X`, `hba joke ${i} text`, `2026-11-04T0${i}:00:00Z`);
      await handleAwardDm(fwd(CONOR, `hba joke ${i} text`), deps);
      await handleAwardDm(dm(CONOR, 'hba'), deps);
    }
    for (const p of [1, 2, 3]) await handleAwardDm(dm(CONOR, `hba-${p} ${p}`), deps);
    const t = sent.slice(-2).map((s) => s.text);
    expect(t[0]).toMatch(/^Half Baked is decided!/);
    expect(t[1]).toMatch(/^Couldn't build the poster prompt: /);
  });

  it('no round to target (no active season rounds)', async () => {
    db.exec('DELETE FROM rounds');
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    expect(last()).toBe('No released round yet; nothing to add to.');
  });

  it('R13: curation works on the next, unreleased round once this round is past', async () => {
    db.exec(`INSERT INTO rounds VALUES (8, 1, 2, '2026-11-08T00:00:00Z')`);
    clock = new Date('2026-11-05T17:00:00Z'); // past 7's BBB day 1 + 24h
    chat('Alex Q', 'a joke after the release', '2026-11-05T10:00:00Z');
    chat('Bo Z', 'an old joke before the release', '2026-11-03T10:00:00Z');
    await handleAwardDm(fwd(MATT, 'a joke after the release'), deps);
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    expect(last()).toMatch(/^Added to BBB candidates: #1 Alex Q/);
    expect(deps.store.get('bbb', 8).candidates).toHaveLength(1);
    expect(deps.store.get('bbb', 7).candidates).toHaveLength(0);
    // window starts at round 7's release, so the older message is out of range
    await handleAwardDm(fwd(MATT, 'an old joke before the release'), deps);
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    expect(last()).toBe(WAIT_REPLY);
  });

  it('a configured owner given as bare digits is recognised', async () => {
    const bare = { ...config, awards: config.awards.map((a) => (a.key === 'bbb' ? { ...a, owners: ['1 555 0001'], approvers: ['15550001'] } : a)) };
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify(bare));
    expect(await handleAwardDm(dm(MATT, 'bbb candidates'), deps)).toBe(true);
    expect(last()).toBe('No BBB candidates yet.');
    expect(await handleAwardDm(dm(STRANGER, 'bbb candidates'), deps)).toBe(false);
  });

  it('flag on a round that posted meanwhile is refused', async () => {
    chat('Alex Q', 'unique joke about toast number one', '2026-11-04T03:58:00Z');
    db.prepare(`INSERT INTO wa_messages VALUES ('m1','g@g.us',?,?,?,?,?)`).run(G, '1@c.us', 'Alex Q', 'unique joke about toast number one', '2026-11-04T03:58:00Z');
    deps.readReactions = async () => {
      deps.store.put({ ...deps.store.get('bbb', 7), postedAt: '2026-11-04T16:00:00Z', sentAt: '2026-11-04T16:00:01Z' });
      return null;
    };
    await handleAwardDm(fwd(MATT, 'unique joke about toast number one'), deps);
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    expect(last()).toBe("That round's BBB already posted.");
    expect(deps.store.get('bbb', 7).candidates).toHaveLength(0);
  });

  it('poster and approve fall through', async () => {
    expect(await handleAwardDm(dm(MATT, 'bbb poster'), deps)).toBe(false);
    expect(await handleAwardDm(dm(MATT, 'approve'), deps)).toBe(false);
  });

  describe('poster kit zip', () => {
  const pickAll = async () => {
    await handleAwardDm(dm(MATT, 'bbb-1 1'), deps);
    await handleAwardDm(dm(MATT, 'bbb-2 2'), deps);
    await handleAwardDm(dm(MATT, 'bbb-3 3'), deps);
  };

  it('sends the kit zip after the decided message and prompt', async () => {
    await seed(3);
    await pickAll();
    expect(files).toHaveLength(1);
    expect(files[0].to).toBe(MATT);
    expect(files[0].file).toMatch(/kits-out[\\/]7-bbb-kit\.zip$/);
    expect(existsSync(files[0].file)).toBe(true);
    expect(files[0].caption).toBe('BBB poster kit: prompt, style reference and faces. Missing: bbb-style-reference.png, zed.png, p2-person.png, p3-person.png.');
  });

  it('"bbb kit" resends it; before all three picks it asks for them', async () => {
    await seed(3);
    await handleAwardDm(dm(MATT, 'bbb kit'), deps);
    expect(last()).toBe('Pick all three places first.');
    expect(files).toHaveLength(0);
    await pickAll();
    files = [];
    expect(await handleAwardDm(dm(MATT, 'bbb kit'), deps)).toBe(true);
    expect(files).toHaveLength(1);
  });

  it('a failed file send is reported, not thrown', async () => {
    await seed(3);
    deps.sendFile = async () => { throw new Error('boom'); };
    await pickAll();
    expect(last()).toBe("Couldn't send the poster kit: boom");
  });

  it('a stranger cannot fetch a kit', async () => {
    expect(await handleAwardDm(dm(STRANGER, 'bbb kit'), deps)).toBe(false);
    expect(files).toHaveLength(0);
  });
});
});

describe('candidate pictures', () => {
  let htmls: string[];
  let imgs: { to: string; file: string; caption: string; existed: boolean }[];
  const TEXT = 'a long enough line to match the forward';

  beforeEach(() => {
    htmls = []; imgs = [];
    for (const c of ['full_text', 'quoted_stanza', 'quoted_author_id', 'quoted_text']) db.exec(`ALTER TABLE wa_messages ADD COLUMN ${c} TEXT`);
    chat('Alice', TEXT, '2026-11-04T10:00:00Z');
    db.prepare("INSERT INTO wa_messages (msg_id, chat_id, author_id, author_name, snippet, ts) VALUES ('false_g@g.us_ORIG_a@lid','g@g.us','a@lid','Alice',?, '2026-11-04T10:00:00Z')").run(TEXT);
    db.prepare("INSERT INTO wa_messages (msg_id, chat_id, author_id, author_name, snippet, ts, quoted_stanza) VALUES ('false_g@g.us_R1_b@lid','g@g.us','b@lid','Bob','bob reply here','2026-11-04T10:01:00Z','ORIG')").run();
    deps.readReactions = async () => [{ emoji: '😂', who: ['b@lid'] }];
    deps.screenshot = async (html, out) => { htmls.push(html); writeFileSync(out as string, 'png'); };
    deps.sendImage = async (to, file, caption) => { imgs.push({ to, file, caption, existed: existsSync(file) }); };
  });

  it('sends a picture of a newly added candidate, with its reactions and replies', async () => {
    await handleAwardDm(fwd(MATT, TEXT), deps);
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    expect(last()).toMatch(/^Added to BBB candidates: #1 Alice/);
    expect(imgs).toHaveLength(1);
    expect(imgs[0]).toMatchObject({ to: MATT, caption: 'BBB candidate #1', existed: true });
    expect(htmls[0]).toContain(TEXT);
    expect(htmls[0]).toContain('<em>😂</em> Bob'); // reactor id resolved to a name
    expect(htmls[0]).toContain('bob reply here'); // a reply to the candidate
    expect(existsSync(imgs[0].file)).toBe(false); // private content is not left on disk
  });

  it('sends the candidate list as pictures, three to a page', async () => {
    for (let i = 0; i < 4; i++) {
      const t = `candidate number ${i} with enough characters`;
      chat('Alice', t, `2026-11-04T11:0${i}:00Z`);
      await handleAwardDm(fwd(MATT, t), deps);
      await handleAwardDm(dm(MATT, 'bbb'), deps);
    }
    imgs = []; htmls = [];
    await handleAwardDm(dm(MATT, 'bbb candidates'), deps);
    expect(last()).toMatch(/^BBB candidates this round:/);
    expect(imgs.map((i) => i.caption)).toEqual(['BBB candidates #1-#3', 'BBB candidates #4-#4']);
  });

  it('falls back to the reactions recorded in the database when the live page has none', async () => {
    deps.readReactions = async () => [];
    db.exec('CREATE TABLE chat_reactions (target_msg_id TEXT, reactor_id TEXT, reaction TEXT, reactor_name TEXT, ts TEXT, removed INTEGER)');
    db.prepare("INSERT INTO chat_reactions VALUES ('false_g@g.us_ORIG_a@lid','b@lid','🙏','Bob','2026-11-04T10:02:00Z',0)").run();
    db.prepare("INSERT INTO chat_reactions VALUES ('false_g@g.us_ORIG_a@lid','c@lid','👍','Cy','2026-11-04T10:03:00Z',1)").run(); // removed: not shown
    await handleAwardDm(fwd(MATT, TEXT), deps);
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    expect(htmls[0]).toContain('<em>🙏</em> Bob');
    expect(htmls[0]).not.toContain('<em>👍</em> Cy');
  });

  it('a failing screenshot never breaks the command', async () => {
    deps.screenshot = async () => { throw new Error('browser gone'); };
    await handleAwardDm(fwd(MATT, TEXT), deps);
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    expect(last()).toMatch(/^Added to BBB candidates: #1 Alice/);
    expect(imgs).toHaveLength(0);
  });

  it('without a screenshot function it stays text only', async () => {
    deps.screenshot = undefined;
    await handleAwardDm(fwd(MATT, TEXT), deps);
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    expect(last()).toMatch(/^Added to BBB candidates/);
    expect(imgs).toHaveLength(0);
  });
});

describe('forwards that are not in the database yet', () => {
  const TEXT = 'a line that has not reached the database yet';
  const awaitingFile = () => path.join(dir, 'awaiting.json');
  const waiting = () => (existsSync(awaitingFile()) ? JSON.parse(readFileSync(awaitingFile(), 'utf8')) : []);

  it('queues the forward, then adds it and tells the owner when the message turns up', async () => {
    await handleAwardDm(fwd(MATT, TEXT), deps);
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    expect(last()).toBe(WAIT_REPLY);
    expect(waiting()).toHaveLength(1);
    expect(await retryAwaitingForwards(deps)).toBe(0); // still not there
    expect(waiting()).toHaveLength(1);

    chat('Alice', TEXT, '2026-11-04T19:59:00Z');
    clock = new Date('2026-11-04T20:03:00Z');
    expect(await retryAwaitingForwards(deps)).toBe(1);
    expect(sent.map((x) => x.text).slice(-2)).toEqual(['Found it.', 'Added to BBB candidates: #1 Alice, Wed Nov 4 11:59 AM']);
    expect(sent[sent.length - 1].to).toBe(MATT);
    expect(deps.store.get('bbb', 7).candidates.map((c) => c.text)).toEqual([TEXT]);
    expect(waiting()).toEqual([]);
  });

  it('survives a restart: the queue is a file, not memory', async () => {
    await handleAwardDm(fwd(MATT, TEXT), deps);
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    resetAwardDmState(); // what a restart does to in-memory state
    chat('Alice', TEXT, '2026-11-04T19:59:00Z');
    expect(await retryAwaitingForwards(deps)).toBe(1);
    expect(deps.store.get('bbb', 7).candidates).toHaveLength(1);
  });

  it('gives up after 10 minutes and says so', async () => {
    await handleAwardDm(fwd(MATT, TEXT), deps);
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    clock = new Date(clock.getTime() + 11 * 60_000);
    expect(await retryAwaitingForwards(deps)).toBe(0);
    expect(last()).toMatch(/^Still couldn't find that message/);
    expect(waiting()).toEqual([]);
  });

  it('forwarding the same text again does not queue it twice', async () => {
    for (let i = 0; i < 2; i++) {
      await handleAwardDm(fwd(MATT, TEXT), deps);
      await handleAwardDm(dm(MATT, 'bbb'), deps);
    }
    expect(waiting()).toHaveLength(1);
  });

  it('two messages with the same text are listed for the owner to choose from', async () => {
    await handleAwardDm(fwd(MATT, TEXT), deps);
    await handleAwardDm(dm(MATT, 'bbb'), deps);
    chat('Alice', TEXT, '2026-11-04T18:00:00Z');
    chat('Bob', TEXT, '2026-11-04T19:00:00Z');
    expect(await retryAwaitingForwards(deps)).toBe(1);
    expect(last()).toMatch(/^That text appears 2 times\. Send bbb 1…bbb 2 to choose:/);
    await handleAwardDm(dm(MATT, 'bbb 2'), deps);
    expect(deps.store.get('bbb', 7).candidates.map((c) => c.who)).toEqual(['Bob']);
  });

  it('an autoFlag owner forwarding just once also gets the retry', async () => {
    const cfg = { ...config, awards: config.awards.map((a) => (a.key === 'hba' ? { ...a, autoFlag: true } : a)) };
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg));
    await handleAwardDm(fwd(CONOR, TEXT), deps);
    expect(sent[sent.length - 1].text).toBe(WAIT_REPLY);
    chat('Alice', TEXT, '2026-11-04T19:59:00Z');
    expect(await retryAwaitingForwards(deps)).toBe(1);
    expect(deps.store.get('hba', 7).candidates.map((c) => c.text)).toEqual([TEXT]);
  });
});

describe('poster scenes and reviewers', () => {
  const SCENES = ['alpha', 'bravo', 'charlie', 'delta', 'echo'].map((id) => ({ id, name: `Scene ${id}`, tier: 'green' as const, scene: `SCENE-TEXT-${id}` }));
  let prompts: string[];
  let verdicts: { pass: boolean }[];
  let reviewed: string[];
  let k: number;

  async function decide() {
    const cfg = { ...config, awards: config.awards.map((a) => (a.key === 'hba' ? { ...a, posterMaker: MATT, genModel: 'm' } : a)) };
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg));
    writeFileSync(path.join(dir, 'kits', 'hba.md'), 'Poster {{P1_NAME}}\n\n## Scene\n\n{{SCENE}}');
    writeFileSync(path.join(dir, 'kits', 'hba-scenarios.json'), JSON.stringify(SCENES));
    for (const [i, t] of ['first funny line here', 'second funny line here', 'third funny line here'].entries()) {
      chat(`P${i}`, t, `2026-11-04T1${i}:00:00Z`);
      await handleAwardDm(fwd(CONOR, t), deps);
      await handleAwardDm(dm(CONOR, 'hba'), deps);
    }
    for (const p of ['hba-1st 1', 'hba-2nd 2', 'hba-3rd 3']) await handleAwardDm(dm(CONOR, p), deps);
  }

  beforeEach(() => {
    prompts = []; verdicts = []; reviewed = []; k = 0;
    deps.generatePoster = async (_m, prompt) => { prompts.push(prompt); return { mimetype: 'image/png', data: 'AA==' }; };
    deps.savePoster = async () => `p${++k}.png`;
    deps.reviewPoster = async (_media, truth) => {
      reviewed.push(truth.id);
      const v = verdicts.shift() ?? { pass: true };
      return { pass: v.pass, valid: 3, correct: v.pass ? 3 : 0, weed: v.pass ? 3 : 0, votes: [] };
    };
  });

  it('puts one scene from the list into the brief and records it on the round', async () => {
    await decide();
    expect(prompts).toHaveLength(1);
    const used = SCENES.filter((s) => prompts[0].includes(s.scene));
    expect(used).toHaveLength(1);
    expect(prompts[0]).not.toContain('{{SCENE}}');
    expect(prompts[0]).toMatch(/WEEKLY HIGH-LIGHTS/);
    expect(deps.store.get('hba', 7)).toMatchObject({ poster: 'p1.png', scenario: used[0].id });
    expect(reviewed).toEqual([used[0].id]);
  });

  it('a poster the reviewers cannot place (and is not clearly weed) is not offered; another scene is tried', async () => {
    verdicts = [{ pass: false }, { pass: true }];
    await decide();
    expect(prompts).toHaveLength(2);
    expect(reviewed[0]).not.toBe(reviewed[1]); // a different scene the second time
    expect(deps.store.get('hba', 7)).toMatchObject({ poster: 'p1.png', scenario: reviewed[1] });
    // Only the accepted poster was saved and previewed to the approvers.
    expect(k).toBe(1);
  });

  it('after three rejected posters nothing is offered and the kit goes to the poster maker', async () => {
    verdicts = [{ pass: false }, { pass: false }, { pass: false }];
    sent = [];
    await decide();
    expect(prompts).toHaveLength(3);
    expect(new Set(reviewed).size).toBe(3);
    expect(deps.store.get('hba', 7).poster).toBeUndefined();
    expect(sent.some((x) => x.to === MATT && /Couldn't make the Half Baked poster automatically/.test(x.text))).toBe(true);
  });

  it('a reviewer outage accepts the poster rather than blocking it', async () => {
    deps.reviewPoster = async () => { throw new Error('all reviewers down'); };
    await decide();
    expect(deps.store.get('hba', 7).poster).toBe('p1.png');
  });

  it('a redo with a comment keeps the scene; a plain redo draws a new one', async () => {
    await decide();
    const first = deps.store.get('hba', 7).scenario!;
    await handleAwardDm(dm(CONOR, 'hba redo make the smoke thicker'), deps);
    expect(deps.store.get('hba', 7).scenario).toBe(first);
    expect(prompts[1]).toContain(SCENES.find((s) => s.id === first)!.scene);
    expect(prompts[1]).toMatch(/make the smoke thicker/);
    await handleAwardDm(dm(CONOR, 'hba redo'), deps);
    const third = deps.store.get('hba', 7).scenario!;
    expect(prompts[2]).toContain(SCENES.find((s) => s.id === third)!.scene);
  });

  it('does not repeat a recently used scene while others remain', async () => {
    await decide();
    const used = [deps.store.get('hba', 7).scenario!];
    for (let i = 0; i < 2; i++) { // the owner gets two redos
      await handleAwardDm(dm(CONOR, 'hba redo'), deps);
      used.push(deps.store.get('hba', 7).scenario!);
    }
    expect(new Set(used).size).toBe(used.length);
  });

  it('tells the approver which scene the poster shows', async () => {
    db.exec("INSERT INTO digest2_shares VALUES (8, 's8', '2026-11-04T00:00:00Z', '2026-11-04T00:00:00Z')");
    sent = [];
    await decide();
    const scene = SCENES.find((s) => s.id === deps.store.get('hba', 7).scenario)!;
    expect(sent.map((x) => x.text).join('\n')).toContain(`Scene: ${scene.name}.`);
  });
});

describe('a fourth pick (second honorable mention)', () => {
  let prompts: string[];
  let attached: string[][];
  let k: number;

  async function candidates4() {
    const cfg = { ...config, awards: config.awards.map((a) => (a.key === 'hba' ? { ...a, posterMaker: MATT, genModel: 'm' } : a)) };
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg));
    writeFileSync(path.join(dir, 'kits', 'hba.md'), 'THREE {{P1_NAME}}/{{P2_NAME}}/{{P3_NAME}}\n{{SCENE}}');
    writeFileSync(path.join(dir, 'kits', 'hba-4.md'), 'FOUR {{P1_NAME}}/{{P2_NAME}}/{{P3_NAME}}/{{P4_NAME}} {{P4_AVATAR}}\n{{SCENE}}');
    for (const [i, t] of ['first funny line here', 'second funny line here', 'third funny line here', 'fourth funny line here'].entries()) {
      chat(`P${i}`, t, `2026-11-04T1${i}:00:00Z`);
      await handleAwardDm(fwd(CONOR, t), deps);
      await handleAwardDm(dm(CONOR, 'hba'), deps);
    }
  }
  const pickAll = async (...p: string[]) => { for (const x of p) await handleAwardDm(dm(CONOR, x), deps); };

  beforeEach(() => {
    prompts = []; attached = []; k = 0;
    deps.generatePoster = async (_m, prompt, files) => { prompts.push(prompt); attached.push(files); return { mimetype: 'image/png', data: 'AA==' }; };
    deps.savePoster = async () => `p${++k}.png`;
  });

  it('three picks make a three-person poster; a fourth pick replaces it with a four-person one and resets approvals', async () => {
    await candidates4();
    await pickAll('hba-1 1', 'hba-2 2', 'hba-3 3');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatch(/^THREE P0\/P1\/P2/);
    expect(attached[0]).toHaveLength(4); // style + 3 faces
    expect(deps.store.get('hba', 7)).toMatchObject({ poster: 'p1.png' });
    await handleAwardDm(dm(CONOR, 'approve'), deps);
    expect(deps.store.get('hba', 7).approvals.length).toBe(1);

    sent = [];
    await pickAll('hba-4 4');
    expect(sent.map((x) => x.text).join('\n')).toMatch(/Fourth place: #4 P3/);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toMatch(/^FOUR P0\/P1\/P2\/P3 /);
    expect(attached[1]).toHaveLength(5); // style + 4 faces
    expect(deps.store.get('hba', 7)).toMatchObject({ poster: 'p2.png', picks: { 1: 1, 2: 2, 3: 3, 4: 4 }, approvals: [] });
  });

  it('a fourth pick that lands while the poster is being made is not lost', async () => {
    await candidates4();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    let calls = 0;
    deps.generatePoster = async (_m, prompt, files) => {
      prompts.push(prompt); attached.push(files);
      if (++calls === 1) await gate; // the first poster is slow
      return { mimetype: 'image/png', data: 'AA==' };
    };
    await pickAll('hba-1 1', 'hba-2 2');
    const third = handleAwardDm(dm(CONOR, 'hba-3 3'), deps); // starts generating, then waits on the gate
    await new Promise((r) => setTimeout(r, 20));
    await pickAll('hba-4 4');
    expect(last()).toMatch(/Already making a poster/);
    release();
    await third;
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toMatch(/^THREE/);
    expect(prompts[1]).toMatch(/^FOUR/);
    expect(k).toBe(1); // only the four-person poster was saved
    expect(deps.store.get('hba', 7)).toMatchObject({ poster: 'p1.png', picks: { 1: 1, 2: 2, 3: 3, 4: 4 } });
  });

  it('a fourth pick given first just waits; the poster is made once the three are in, with four people', async () => {
    await candidates4();
    await pickAll('hba-4 4', 'hba-1 1', 'hba-2 2');
    expect(prompts).toHaveLength(0);
    await pickAll('hba-3 3');
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatch(/^FOUR/);
  });

  it('the preview caption and the kit mention all four', async () => {
    await candidates4();
    db.exec("INSERT INTO digest2_shares VALUES (8, 's8', '2026-11-04T00:00:00Z', '2026-11-04T00:00:00Z')");
    const caps: string[] = [];
    deps.sendImage = async (_to, _f, caption) => { caps.push(caption); };
    await pickAll('hba-1 1', 'hba-2 2', 'hba-3 3', 'hba-4 4');
    expect(caps[caps.length - 1]).toContain('🥇 P0 · 🥈 P1 · 🥉 P2 · 🏅 P3');
  });
});

describe('poster cards show replies and reactions', () => {
  it('the brief tells the model what each pick replied to and how it was reacted to', async () => {
    const cfg = { ...config, awards: config.awards.map((a) => (a.key === 'hba' ? { ...a, posterMaker: MATT, genModel: 'm' } : a)) };
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg));
    writeFileSync(path.join(dir, 'kits', 'hba.md'), 'W {{P1_NAME}}{{P1_EXTRA}}\nR {{P2_NAME}}{{P2_EXTRA}}\nH {{P3_NAME}}{{P3_EXTRA}}\n{{SCENE}}');
    for (const c of ['full_text', 'quoted_stanza', 'quoted_author_id', 'quoted_text']) db.exec(`ALTER TABLE wa_messages ADD COLUMN ${c} TEXT`);
    const texts = ['the original take here', 'the winning reply here', 'second place line here', 'third place line here'];
    texts.forEach((t, i) => {
      chat(i === 0 ? 'Alice' : `P${i}`, t, `2026-11-04T1${i}:00:00Z`);
      db.prepare('INSERT INTO wa_messages (msg_id, chat_id, author_id, author_name, snippet, ts, quoted_stanza) VALUES (?,?,?,?,?,?,?)')
        .run(`false_g@g.us_M${i}_a${i}@lid`, 'g@g.us', `a${i}@lid`, i === 0 ? 'Alice' : `P${i}`, t, `2026-11-04T1${i}:00:00Z`, i === 1 ? 'M0' : null);
    });
    deps.readReactions = async (id) => (id.includes('_M1_') ? [{ emoji: '😂', who: ['a0@lid', 'a2@lid'] }] : null);
    const prompts: string[] = [];
    deps.generatePoster = async (_m, prompt) => { prompts.push(prompt); return { mimetype: 'image/png', data: 'AA==' }; };
    deps.savePoster = async () => 'p.png';
    for (const t of texts.slice(1)) { await handleAwardDm(fwd(CONOR, t), deps); await handleAwardDm(dm(CONOR, 'hba'), deps); }
    for (const p of ['hba-1 1', 'hba-2 2', 'hba-3 3']) await handleAwardDm(dm(CONOR, p), deps);
    expect(prompts).toHaveLength(1);
    const winner = prompts[0].split('\n').filter((l) => l.startsWith('W ') || l.startsWith('- ')).slice(0, 3).join('\n');
    expect(winner).toMatch(/Quoted reply[^\n]*sender name Alice[^\n]*the original take here/);
    expect(winner).toMatch(/Reactions[^\n]*😂 and the number 2/);
    expect(prompts[0].match(/Quoted reply/g)).toHaveLength(1); // only the winner replied to something
  });
});
