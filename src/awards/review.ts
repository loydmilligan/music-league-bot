import type { Scenario } from './scenarios.js';

export interface ReviewVote {
  model: string;
  /** The scene id the reviewer named; 'none' when it matched nothing; null when it gave no usable answer. */
  scene: string | null;
  /** Whether the reviewer says cannabis is clearly shown; null when it gave no usable answer. */
  weed: boolean | null;
}

export interface ReviewResult {
  pass: boolean;
  /** Reviewers that gave a usable answer. */
  valid: number;
  /** Of those, how many named the right scene. */
  correct: number;
  /** Of those, how many said cannabis is clearly shown. */
  weed: number;
  votes: ReviewVote[];
}

/** One reviewer: shown the poster and a list of options, it picks one and says whether weed is clearly shown. */
export interface Reviewer {
  model: string;
  ask(image: { mimetype: string; data: string }, options: { id: string; name: string }[]): Promise<{ scene: string | null; weed: boolean | null }>;
}

const OPTION_COUNT = 8;

function shuffle<T>(a: T[], rng: () => number): T[] {
  const out = [...a];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Have each reviewer try to name the scene (from the right one plus random wrong ones, so it cannot just
 * guess "the only plausible one"). A poster passes when most reviewers name the right scene, OR most say
 * cannabis is clearly shown. It is rejected only when it fails both: unreadable AND not clearly a weed
 * poster. If fewer than two reviewers answer at all, the poster passes: an outage must not block the user.
 */
export async function reviewPoster(
  image: { mimetype: string; data: string },
  truth: Scenario,
  all: Scenario[],
  reviewers: Reviewer[],
  rng: () => number = Math.random,
): Promise<ReviewResult> {
  const others = shuffle(all.filter((s) => s.id !== truth.id), rng).slice(0, OPTION_COUNT - 1);
  const votes: ReviewVote[] = await Promise.all(
    reviewers.map(async (r) => {
      // Each reviewer sees its own shuffled order, so position carries no hint.
      const options = shuffle([truth, ...others], rng).map((s) => ({ id: s.id, name: s.name }));
      try {
        const a = await r.ask(image, options);
        const scene = a.scene && (a.scene === 'none' || options.some((o) => o.id === a.scene)) ? a.scene : null;
        return { model: r.model, scene, weed: typeof a.weed === 'boolean' ? a.weed : null };
      } catch {
        return { model: r.model, scene: null, weed: null };
      }
    }),
  );
  const answered = votes.filter((v) => v.scene !== null || v.weed !== null);
  const valid = answered.length;
  const correct = answered.filter((v) => v.scene === truth.id).length;
  const weed = answered.filter((v) => v.weed === true).length;
  const pass = valid < 2 || correct * 2 > valid || weed * 2 > valid;
  return { pass, valid, correct, weed, votes };
}

/** A reviewer backed by an OpenRouter vision model. */
export function makeOpenRouterReviewer(apiKey: string, model: string, fetchFn: typeof fetch = fetch): Reviewer {
  return {
    model,
    async ask(image, options) {
      const list = options.map((o) => `- ${o.id}: ${o.name}`).join('\n');
      const text =
        'This is a comic awards poster. It shows one setting where three men are hanging out. ' +
        'Which of these settings is it?\n\n' + list + '\n\nAnswer "none" if none of them fits. ' +
        'Also say whether cannabis (weed) is clearly visible in the picture, for example joints, bongs, pipes, vapes, cannabis leaves or smoke. ' +
        'Reply with only this JSON: {"scene":"<id or none>","weed":true|false}';
      const res = await fetchFn('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          temperature: 0,
          messages: [{ role: 'user', content: [{ type: 'text', text }, { type: 'image_url', image_url: { url: `data:${image.mimetype};base64,${image.data}` } }] }],
        }),
        signal: AbortSignal.timeout(90_000),
      });
      if (!res.ok) throw new Error(`openrouter ${res.status}`);
      const j = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      return parseAnswer(j.choices?.[0]?.message?.content ?? '');
    },
  };
}

/** Pull `{"scene":..., "weed":...}` out of a reply that may have prose or code fences around it. */
export function parseAnswer(text: string): { scene: string | null; weed: boolean | null } {
  const m = /\{[^{}]*\}/s.exec(text);
  if (!m) return { scene: null, weed: null };
  try {
    const o = JSON.parse(m[0]) as { scene?: unknown; weed?: unknown };
    return { scene: typeof o.scene === 'string' && o.scene ? o.scene : null, weed: typeof o.weed === 'boolean' ? o.weed : null };
  } catch { return { scene: null, weed: null }; }
}
