import { describe, it, expect, afterEach } from 'vitest';
import { botControlHeaders } from './botControl.js';

describe('botControlHeaders', () => {
  afterEach(() => { delete process.env.BOT_CONTROL_SECRET; });

  it('adds the shared secret when it is set', () => {
    process.env.BOT_CONTROL_SECRET = ' s3cret ';
    expect(botControlHeaders({ 'content-type': 'application/json' }))
      .toEqual({ 'content-type': 'application/json', 'x-control-secret': 's3cret' });
  });

  it('leaves headers alone when it is not', () => {
    expect(botControlHeaders({ a: 'b' })).toEqual({ a: 'b' });
    expect(botControlHeaders()).toEqual({});
  });
});
