import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fillPrompt } from './prompt.js';
import { defaultScene, sceneText, type Scenario } from './scenarios.js';
import type { AwardDef, AwardRound, AwardsConfig, Candidate } from './types.js';

/** Display name -> kit avatar filename. Default: lowercased, hyphenated name + .png. */
export const avatarFor = (config: AwardsConfig, who: string): string =>
  config.avatars?.[who] ?? `${who.toLowerCase().replace(/\s+/g, '-')}.png`;

/** The picked candidates in place order: places 1-3, plus place 4 (a second honorable mention) when set. */
export function chosen(r: AwardRound): Candidate[] {
  const out: Candidate[] = [];
  for (const p of [1, 2, 3, 4] as const) {
    const n = r.picks[p];
    if (n === undefined) {
      if (p === 4) break;
      throw new Error(`place ${p} is not picked`);
    }
    const c = r.candidates.find((x) => x.n === n);
    if (!c) throw new Error(`candidate #${n} not found`);
    out.push(c);
  }
  return out;
}

/** What the poster should show on a pick's card besides the message: what it replied to, and the reactions. */
export interface PickDetail {
  quote?: { who: string; text: string } | null;
  reactions?: { emoji: string; count: number }[] | null;
}

const clipQuote = (t: string): string => {
  const x = t.replace(/\s+/g, ' ').trim();
  return x.length > 160 ? `${x.slice(0, 157).trimEnd()}…` : x;
};

/** Extra bullet lines for a card (each starts with a newline), or '' when there is nothing to add. */
export function extraLines(d?: PickDetail): string {
  const out: string[] = [];
  if (d?.quote && d.quote.text.trim()) {
    out.push(`- Quoted reply: this message is a reply, so the top of its bubble shows a small grey quoted-message block (like WhatsApp does) with the sender name ${d.quote.who || 'Unknown'} and this text: ${clipQuote(d.quote.text)}`);
  }
  const rx = (d?.reactions ?? []).filter((r) => r.count > 0);
  if (rx.length > 0) {
    const total = rx.reduce((a, r) => a + r.count, 0);
    out.push(`- Reactions: a small white reaction chip sits under the bubble showing ${rx.map((r) => r.emoji).join(' ')}${total > 1 ? ` and the number ${total}` : ''}`);
  }
  return out.length ? `\n${out.join('\n')}` : '';
}

export interface Brief {
  /** The filled image brief. */
  prompt: string;
  /** Faces in place order (winner first). */
  avatars: string[];
  /** Image files in the order the brief lists them: style reference, then LEFT, CENTER, RIGHT (and far RIGHT) faces. */
  attach: string[];
  people: 3 | 4;
  /** The four-person template was wanted but missing, so the fourth person was left out. */
  droppedFourth: boolean;
  /** Which template file was used. */
  template: string;
}

/**
 * Build the image brief for a decided round. Three people use the award's template; four use its `-4`
 * sibling (`hba.md` -> `hba-4.md`), and if that file is missing the fourth person is left out rather than
 * failing. `scenario` null means the original living-room scene.
 */
export function buildBrief(o: {
  storeDir: string;
  def: AwardDef;
  config: AwardsConfig;
  round: AwardRound;
  scenario: Scenario | null;
  /** Reply quote and reactions per candidate number, shown on the cards. */
  details?: Record<number, PickDetail>;
}): Brief {
  const kitsDir = path.join(o.storeDir, 'kits');
  const all = chosen(o.round);
  const four = path.join(kitsDir, o.def.promptTemplate.replace(/\.md$/, '-4.md'));
  const wantFour = all.length === 4;
  const useFour = wantFour && existsSync(four);
  const picks = useFour ? all : all.slice(0, 3);
  const people = (useFour ? 4 : 3) as 3 | 4;
  const templatePath = useFour ? four : path.join(kitsDir, o.def.promptTemplate);
  const scene = o.scenario ? sceneText(o.scenario, people) : defaultScene(people);
  const extras: Record<string, string> = { SCENE: scene };
  for (let k = 1; k <= 4; k++) extras[`P${k}_EXTRA`] = picks[k - 1] ? extraLines(o.details?.[picks[k - 1].n]) : '';
  const { prompt, avatars } = fillPrompt(readFileSync(templatePath, 'utf8'), o.def, picks, (w) => avatarFor(o.config, w), extras);
  const style = path.join(kitsDir, `${o.def.key}-style-reference.png`);
  const face = (a: string) => path.join(kitsDir, 'avatars', a);
  const attach = [style, face(avatars[1]), face(avatars[0]), face(avatars[2]), ...(avatars[3] ? [face(avatars[3])] : [])];
  return { prompt, avatars, attach, people, droppedFourth: wantFour && !useFour, template: path.basename(templatePath) };
}
