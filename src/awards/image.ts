import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** What the image needs to show about one candidate message. Names are already resolved. */
export interface CardMsg { who: string; text: string; ts: string | null }
export interface CandidateCard {
  n: number;
  who: string;
  ts: string;
  text: string;
  /** Emoji with the names of who used each; null when reactions could not be read. */
  reactions: { emoji: string; who: string[] }[] | null;
  /** The message this candidate replied to. */
  replyingTo: CardMsg | null;
  /** Messages that replied to this candidate, oldest first. */
  replies: CardMsg[];
  /** False when the candidate is not tied to a WhatsApp message, so replies and reactions are unknown. */
  linked?: boolean;
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const clip = (s: string, n: number): string => {
  const t = s.replace(/[ \t]+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
};

// WhatsApp's own sender-name palette is a fixed set; pick one by a stable hash of the name.
const NAME_COLORS = ['#1f7aec', '#d62976', '#00a884', '#c47f00', '#8e44ad', '#d9534f', '#0b8fa8', '#5b8c00', '#b5651d', '#e1306c'];
export function nameColor(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return NAME_COLORS[h % NAME_COLORS.length];
}

const TZ = 'America/Los_Angeles';
const timeFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true });
const dayFmt = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric' });
const clock = (ts: string | null): string => (ts && !Number.isNaN(Date.parse(ts)) ? timeFmt.format(new Date(ts)) : '');
const day = (ts: string): string => (Number.isNaN(Date.parse(ts)) ? '' : dayFmt.format(new Date(ts)));

const MAX_REPLIES = 4;

function quote(q: CardMsg, lines = 3): string {
  const who = q.who || 'Unknown';
  return `<div class="q" style="border-color:${nameColor(who)}"><b style="color:${nameColor(who)}">${esc(who)}</b><span style="-webkit-line-clamp:${lines}">${esc(clip(q.text, 220))}</span></div>`;
}

function bubble(o: { who: string; text: string; ts: string | null; quote?: CardMsg | null; pill?: string; cls?: string }): string {
  const who = o.who || 'Unknown';
  return `<div class="bub ${o.cls ?? ''}">${o.quote ? quote(o.quote) : ''}<div class="nm" style="color:${nameColor(who)}">${esc(who)}</div><div class="tx">${esc(clip(o.text, 700))}</div><div class="tm">${esc(clock(o.ts))}</div>${o.pill ?? ''}</div>`;
}

function reactionBlock(r: CandidateCard['reactions']): { pill: string; who: string } {
  if (!r || r.length === 0) return { pill: '', who: '' };
  const total = r.reduce((a, x) => a + x.who.length, 0);
  const emojis = r.map((x) => esc(x.emoji)).join('');
  const pill = `<div class="pill">${emojis}${total > 1 ? `<i>${total}</i>` : ''}</div>`;
  const names = r.map((x) => `<em>${esc(x.emoji)}</em> ${esc(x.who.filter(Boolean).join(', ') || '?')}`).join('  ·  ');
  return { pill, who: `<div class="rwho">${names}</div>` };
}

function card(c: CandidateCard): string {
  const rx = reactionBlock(c.reactions);
  const replies = c.replies.slice(0, MAX_REPLIES).map((r) =>
    bubble({ who: r.who, text: r.text, ts: r.ts, quote: { who: c.who, text: c.text, ts: c.ts }, cls: 'rep' })).join('');
  const more = c.replies.length > MAX_REPLIES ? `<div class="more">+${c.replies.length - MAX_REPLIES} more ${c.replies.length - MAX_REPLIES === 1 ? 'reply' : 'replies'}</div>` : '';
  const none = c.replies.length === 0 ? `<div class="more">${c.linked === false ? 'Replies and reactions unknown (not matched to a WhatsApp message)' : 'No replies'}</div>` : '';
  return `<section class="card"><div class="chip"><b>#${c.n}</b> ${esc(day(c.ts))}</div>${bubble({ who: c.who, text: c.text, ts: c.ts, quote: c.replyingTo, pill: rx.pill, cls: 'main' })}${rx.who}${replies}${more}${none}</section>`;
}

const CSS = `
html{zoom:2}
*{box-sizing:border-box}
body{margin:0;width:540px;background:#efeae2;font:15px/1.32 "Helvetica Neue","Liberation Sans",Arial,EmojiSub,sans-serif;color:#111b21;padding:12px 10px 16px}
.head{font-size:13px;color:#54656f;text-align:center;margin:2px 0 10px}
.card{margin-bottom:18px}
.chip{display:block;width:max-content;margin:0 auto 8px;background:#fff;color:#54656f;font-size:12.5px;padding:4px 12px;border-radius:8px;box-shadow:0 1px .5px rgba(11,20,26,.13)}
.chip b{color:#111b21;margin-right:6px}
.bub{position:relative;display:block;width:fit-content;max-width:88%;background:#fff;border-radius:0 8px 8px 8px;padding:5px 8px 5px 9px;box-shadow:0 1px .5px rgba(11,20,26,.13);margin:0 0 6px}
.bub.main{margin-bottom:20px}
.bub.rep{margin-left:26px;margin-top:6px;border-radius:8px}
.nm{font-weight:600;font-size:13.5px;margin-bottom:1px}
.tx{white-space:pre-wrap;word-wrap:break-word;overflow-wrap:anywhere;padding-right:46px}
.tm{position:absolute;right:8px;bottom:4px;font-size:11px;color:#667781}
.q{border-left:4px solid #1f7aec;background:#f5f6f6;border-radius:6px;padding:4px 8px;margin:0 0 5px;display:block;font-size:13px}
.q b{display:block;font-size:13px;font-weight:600}
.q span{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;color:#54656f;white-space:pre-wrap;overflow-wrap:anywhere}
.pill{position:absolute;left:8px;bottom:-14px;background:#fff;border-radius:13px;padding:2px 7px;font-size:14px;line-height:1.2;box-shadow:0 1px 3px rgba(11,20,26,.25)}
.pill i{font-style:normal;font-size:12px;color:#54656f;margin-left:4px}
.rwho{font-size:12px;color:#54656f;margin:-4px 0 8px 10px}
.rwho em{font-style:normal;font-family:EmojiSub,sans-serif;font-size:14px}
.more{font-size:12px;color:#667781;margin:2px 0 0 26px}
`;

let fontCss: string | null = null;
/** @font-face for the bundled emoji subset; the container has no emoji font of its own. */
export function emojiFontCss(file = path.resolve(process.cwd(), 'assets/fonts/emoji-subset.ttf')): string {
  if (fontCss !== null) return fontCss;
  fontCss = existsSync(file)
    ? `@font-face{font-family:EmojiSub;src:url(data:font/ttf;base64,${readFileSync(file).toString('base64')}) format("truetype")}`
    : '';
  return fontCss;
}

export function candidatesHtml(cards: CandidateCard[], opts: { title?: string; fontCss?: string } = {}): string {
  const head = opts.title ? `<div class="head">${esc(opts.title)}</div>` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><style>${opts.fontCss ?? emojiFontCss()}${CSS}</style></head><body>${head}${cards.map(card).join('')}</body></html>`;
}

/** Split into images of at most `per` candidates, so WhatsApp does not squash a tall picture. */
export function chunkCards<T>(cards: T[], per = 3): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < cards.length; i += per) out.push(cards.slice(i, i + per));
  return out;
}
