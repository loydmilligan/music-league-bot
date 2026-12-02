/**
 * Local control server for the bot. Binds to 0.0.0.0 so it is reachable by
 * sibling compose containers (e.g. bot-ui POSTing /trigger). The compose file
 * also publishes it on the host loopback interface for the local survey sync
 * worker; it is never exposed on a LAN-facing interface.
 *
 * Routes (see router.ts):
 *   GET  /health                        WhatsApp Web liveness (200 ok / 503 not)
 *   GET  /awards/round?award=&round=    one award round, read-only (round optional)
 *   GET  /awards/poster?award=&round=   that round's poster image, read-only
 *   POST /trigger                       run one scheduled poll now
 *   POST /send {roundId, target, mode}  send any round's digest to any group
 *                                       (mode defaults to dry-run)
 *   POST /notify {text}                 DM the bot owner (fixed recipient)
 *   POST /login-code {league,name,code,app?} DM a login code to the player's
 *                                       number on file (or LOGIN_CODE_REDIRECT)
 *
 * Every route except GET /health checks X-Control-Secret (secret.ts):
 * BOT_CONTROL_SECRET, and BOT_CONTROL_SECRET_MODE=warn (default) or enforce.
 */
import http from 'node:http';
import { parseControlRequest } from './router.js';
import { checkControlSecret, secretMode } from './secret.js';
import type { ManualSendReq, ManualSendResult } from '../digest/manualSend.js';
import type { RoundRevealRequest, RevealAnnouncementResult } from '../reveal/announcement.js';
import type { HealthResult } from '../whatsapp/health.js';
import type { LoginCodeRequest, LoginCodeResult } from '../whatsapp/loginCode.js';

export interface ControlHandlers {
  onTrigger: () => Promise<void>;
  onSend: (req: ManualSendReq) => Promise<ManualSendResult>;
  onNotify: (text: string) => Promise<void>;
  onPoll: (
    target: string | null,
    name: string,
    options: string[],
    allowMultiple: boolean,
  ) => Promise<{ target: string }>;
  onMedia: (
    target: string | null,
    file: string,
    caption: string | null,
    pin: number | null,
  ) => Promise<{ target: string }>;
  onSay: (
    target: string | null,
    text: string,
    pin: number | null,
  ) => Promise<{ target: string }>;
  onDm: (to: string, text: string) => Promise<{ sent: boolean; target?: string; reason: string }>;
  onLoginCode: (req: LoginCodeRequest) => Promise<LoginCodeResult>;
  onRoundReveal: (request: RoundRevealRequest) => Promise<RevealAnnouncementResult>;
  onPrompt: (prompt: Record<string, unknown>) => Promise<{ id: string }>;
  onHealth: () => Promise<HealthResult>;
  /** Read-only: one award round as JSON, or null when there is none. */
  onAwardRound: (award: string, roundId: number | null) => Promise<unknown | null>;
  /** Read-only: the round's poster image, or null. */
  onAwardPoster: (award: string, roundId: number) => Promise<{ name: string; data: Buffer } | null>;
}

// Bind on the compose network so bot-ui (a sibling container) can POST /trigger
// for immediate sends. Docker publishes this only to 127.0.0.1 for the local
// survey worker. /send and /round-reveal remain fail-closed unless their
// dedicated send modes are explicitly live.
const CONTROL_HOST = process.env.BOT_CONTROL_HOST ?? '0.0.0.0';
const DEFAULT_CONTROL_PORT = 3003;

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

export function startControlServer(handlers: ControlHandlers): http.Server {
  const port = Number(process.env.BOT_CONTROL_PORT) || DEFAULT_CONTROL_PORT;
  const secret = process.env.BOT_CONTROL_SECRET?.trim() || undefined;
  const mode = secretMode(process.env.BOT_CONTROL_SECRET_MODE);
  if (!secret) console.warn('[control] BOT_CONTROL_SECRET is not set: control routes are open to anything that can reach them');
  else console.log(`[control] shared secret required (mode: ${mode})`);

  const server = http.createServer((req, res) => {
    void (async () => {
      const gate = checkControlSecret({
        method: req.method ?? '', path: req.url ?? '', presented: req.headers['x-control-secret'], secret, mode,
      });
      if (gate.logLine) console.warn(gate.logLine);
      if (!gate.allow) {
        req.resume();
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, reason: 'control secret required' }));
        return;
      }
      const body = await readBody(req);
      const route = parseControlRequest(req.method ?? '', req.url ?? '', body);
      const reply = (status: number, payload: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      };

      try {
        if (route.action === 'health') {
          const result = await handlers.onHealth();
          reply(result.ok ? 200 : 503, result);
        } else if (route.action === 'award-round') {
          const round = await handlers.onAwardRound(route.award, route.roundId);
          reply(round ? 200 : 404, round ? { ok: true, round } : { ok: false, reason: 'no such award round' });
        } else if (route.action === 'award-poster') {
          const poster = await handlers.onAwardPoster(route.award, route.roundId);
          if (!poster) reply(404, { ok: false, reason: 'no poster for that round' });
          else {
            res.writeHead(200, { 'content-type': /\.png$/i.test(poster.name) ? 'image/png' : 'image/jpeg', 'content-length': poster.data.length });
            res.end(poster.data);
          }
        } else if (route.action === 'trigger') {
          await handlers.onTrigger();
          reply(200, { ok: true, action: 'trigger' });
        } else if (route.action === 'round-reveal') {
          const result = await handlers.onRoundReveal(route);
          reply(200, { ok: true, action: 'round-reveal', ...result });
        } else if (route.action === 'send') {
          const result = await handlers.onSend(route);
          reply(200, { ok: true, action: 'send', ...result });
        } else if (route.action === 'notify') {
          await handlers.onNotify(route.text);
          reply(200, { ok: true, action: 'notify' });
        } else if (route.action === 'poll') {
          const result = await handlers.onPoll(route.target, route.name, route.options, route.allowMultiple);
          reply(200, { ok: true, action: 'poll', ...result });
        } else if (route.action === 'media') {
          const result = await handlers.onMedia(route.target, route.file, route.caption, route.pin);
          reply(200, { ok: true, action: 'media', ...result });
        } else if (route.action === 'prompt') {
          const result = await handlers.onPrompt(route.prompt);
          reply(200, { ok: true, action: 'prompt', ...result });
        } else if (route.action === 'say') {
          const result = await handlers.onSay(route.target, route.text, route.pin);
          reply(200, { ok: true, action: 'say', ...result });
        } else if (route.action === 'dm') {
          const result = await handlers.onDm(route.to, route.text);
          reply(result.sent ? 200 : 400, { ok: result.sent, action: 'dm', ...result });
        } else if (route.action === 'login-code') {
          // Shape is exactly { sent, reason? } — never the phone number.
          const result = await handlers.onLoginCode({
            league: route.league, name: route.name, code: route.code, ...(route.app ? { app: route.app } : {}),
          });
          reply(200, result);
        } else {
          reply(400, { ok: false, reason: route.reason });
        }
      } catch (err) {
        reply(500, { ok: false, reason: err instanceof Error ? err.message : String(err) });
      }
    })();
  });

  server.listen(port, CONTROL_HOST, () => {
    console.log(`[control] listening on ${CONTROL_HOST}:${port}`);
  });
  server.unref();
  return server;
}
