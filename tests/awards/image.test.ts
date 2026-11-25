import { describe, expect, it } from 'vitest';
import { candidatesHtml, chunkCards, nameColor, type CandidateCard } from '../../src/awards/image.js';

const card = (o: Partial<CandidateCard> = {}): CandidateCard => ({
  n: 3, who: 'Alice', ts: '2026-11-14T23:32:00Z', text: 'the original take',
  reactions: [{ emoji: '😂', who: ['Bob', 'Cy'] }, { emoji: '👍', who: ['Dee'] }],
  replyingTo: null, replies: [], ...o,
});
const html = (c: CandidateCard) => candidatesHtml([c], { fontCss: '' });

describe('candidatesHtml', () => {
  it('shows the candidate, its number, the date chip and the Pacific time', () => {
    const h = html(card());
    expect(h).toContain('#3');
    expect(h).toContain('Sat, Nov 14');
    expect(h).toContain('3:32 PM');
    expect(h).toContain('the original take');
  });

  it('shows a reaction pill with the total and a line naming who reacted', () => {
    const h = html(card());
    expect(h).toContain('class="pill">😂👍<i>3</i>');
    expect(h).toContain('<em>😂</em> Bob, Cy');
    expect(h).toContain('<em>👍</em> Dee');
  });

  it('omits the pill and names when there are no reactions or they are unreadable', () => {
    for (const reactions of [null, []]) {
      const h = html(card({ reactions }));
      expect(h).not.toContain('class="pill"');
      expect(h).not.toContain('class="rwho"');
    }
  });

  it('puts the message it replied to inside the bubble as a quote', () => {
    const h = html(card({ replyingTo: { who: 'Zed', text: 'what zed said', ts: null } }));
    expect(h).toMatch(/class="q"[^>]*><b[^>]*>Zed<\/b><span[^>]*>what zed said/);
  });

  it('lists replies, each quoting the candidate, and counts the ones it leaves out', () => {
    const replies = Array.from({ length: 6 }, (_, i) => ({ who: `R${i}`, text: `reply ${i}`, ts: '2026-11-14T23:40:00Z' }));
    const h = html(card({ replies }));
    expect(h).toContain('reply 0');
    expect(h).toContain('reply 3');
    expect(h).not.toContain('reply 4');
    expect(h).toContain('+2 more replies');
    expect(h.match(/class="bub rep"/g)).toHaveLength(4);
  });

  it('says so when nobody replied', () => {
    expect(html(card())).toContain('No replies');
  });

  it('says replies are unknown when the candidate was never matched to a WhatsApp message', () => {
    expect(html(card({ linked: false }))).toContain('Replies and reactions unknown');
  });

  it('escapes message text', () => {
    const h = html(card({ text: '<img src=x onerror=1> & "quotes"' }));
    expect(h).not.toContain('<img');
    expect(h).toContain('&lt;img src=x onerror=1&gt; &amp; &quot;quotes&quot;');
  });

  it('gives the same name the same colour every time', () => {
    expect(nameColor('Conor J')).toBe(nameColor('Conor J'));
    expect(nameColor('Conor J')).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe('chunkCards', () => {
  it('splits into pages', () => {
    expect(chunkCards([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([[1, 2, 3], [4, 5, 6], [7]]);
    expect(chunkCards([], 3)).toEqual([]);
  });
});
