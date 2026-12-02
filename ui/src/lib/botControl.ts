/**
 * Headers for calls to the bot's control server: adds X-Control-Secret when BOT_CONTROL_SECRET is set
 * (src/control/secret.ts). Without it the bot still serves the call in warn mode and refuses it in enforce mode.
 */
export function botControlHeaders(headers: Record<string, string> = {}): Record<string, string> {
  const secret = process.env.BOT_CONTROL_SECRET?.trim();
  return secret ? { ...headers, 'x-control-secret': secret } : headers;
}
