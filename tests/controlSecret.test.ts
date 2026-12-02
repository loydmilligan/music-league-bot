import { describe, it, expect } from 'vitest';
import { checkControlSecret, secretMatches, secretMode } from '../src/control/secret.js';

const SECRET = 'test-secret-0123456789';
const call = (method: string, path: string, presented: string | undefined, mode: 'warn' | 'enforce', secret: string | undefined = SECRET) =>
  checkControlSecret({ method, path, presented, secret, mode });

describe('control secret', () => {
  it('enforce: every control route needs the secret', () => {
    for (const [m, p] of [['POST', '/dm'], ['POST', '/say'], ['POST', '/media'], ['POST', '/login-code'],
      ['POST', '/send'], ['POST', '/notify'], ['POST', '/trigger'], ['POST', '/poll'], ['POST', '/prompt'],
      ['POST', '/round-reveal'], ['GET', '/awards/round?award=x'], ['GET', '/awards/poster?award=x&round=1'],
      ['POST', '/health'], ['GET', '/anything']]) {
      expect(call(m, p, undefined, 'enforce').allow, `${m} ${p}`).toBe(false);
      expect(call(m, p, 'wrong', 'enforce').allow, `${m} ${p}`).toBe(false);
      expect(call(m, p, SECRET, 'enforce')).toEqual({ allow: true, logLine: null });
    }
  });

  it('GET /health stays open for the liveness probe', () => {
    expect(call('GET', '/health', undefined, 'enforce')).toEqual({ allow: true, logLine: null });
  });

  it('warn mode serves the request but logs it, without the body or the secret', () => {
    const d = call('POST', '/dm', 'nope', 'warn');
    expect(d.allow).toBe(true);
    expect(d.logLine).toContain('wrong X-Control-Secret on POST /dm');
    expect(d.logLine).not.toContain('nope');
    expect(call('POST', '/say?x=1', undefined, 'warn').logLine).toContain('missing X-Control-Secret on POST /say —');
  });

  it('with no secret configured nothing is checked (as before)', () => {
    expect(call('POST', '/dm', undefined, 'enforce', '')).toEqual({ allow: true, logLine: null });
  });

  it('mode defaults to warn; only "enforce" enforces', () => {
    expect(secretMode(undefined)).toBe('warn');
    expect(secretMode('ENFORCE ')).toBe('enforce');
    expect(secretMode('on')).toBe('warn');
  });

  it('compares in constant time and handles odd header shapes', () => {
    expect(secretMatches([SECRET, 'x'], SECRET)).toBe(true);
    expect(secretMatches('', SECRET)).toBe(false);
    expect(secretMatches(SECRET + 'x', SECRET)).toBe(false);
  });
});
