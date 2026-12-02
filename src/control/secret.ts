/**
 * Shared secret for the control server (every route except GET /health).
 *
 * Callers send it as the `X-Control-Secret` header. Settings:
 * - BOT_CONTROL_SECRET       the secret. Unset: nothing is checked (as before), with a warning at startup.
 * - BOT_CONTROL_SECRET_MODE  `warn` (default): a request without the right secret is logged and still served, so
 *                            callers can be moved over without breaking anything; `enforce`: it gets 401.
 *
 * Joining the bot's Docker network must not be enough to send WhatsApp messages: with `enforce`, it isn't.
 */
import { timingSafeEqual, createHash } from 'node:crypto';

export type SecretMode = 'warn' | 'enforce';
export interface SecretDecision { allow: boolean; logLine: string | null }

export function secretMode(raw: string | undefined): SecretMode {
  return raw?.trim().toLowerCase() === 'enforce' ? 'enforce' : 'warn';
}

const digest = (s: string) => createHash('sha256').update(s).digest();

/** Constant-time comparison of the presented header against the configured secret. */
export function secretMatches(presented: string | string[] | undefined, secret: string): boolean {
  const value = Array.isArray(presented) ? presented[0] : presented;
  if (typeof value !== 'string' || !value) return false;
  return timingSafeEqual(digest(value), digest(secret));
}

export function checkControlSecret(opts: {
  method: string;
  path: string;
  presented: string | string[] | undefined;
  secret: string | undefined;
  mode: SecretMode;
}): SecretDecision {
  const pathname = opts.path.split('?')[0];
  if (opts.method === 'GET' && pathname === '/health') return { allow: true, logLine: null };
  if (!opts.secret) return { allow: true, logLine: null };
  if (secretMatches(opts.presented, opts.secret)) return { allow: true, logLine: null };
  const why = opts.presented ? 'wrong' : 'missing';
  const line = `[control] ${why} X-Control-Secret on ${opts.method} ${pathname}`;
  return opts.mode === 'enforce'
    ? { allow: false, logLine: `${line} — refused (enforce)` }
    : { allow: true, logLine: `${line} — allowed (warn mode; set BOT_CONTROL_SECRET_MODE=enforce once every caller sends it)` };
}
