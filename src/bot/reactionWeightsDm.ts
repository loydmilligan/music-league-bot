import {
  describe,
  formatRecord,
  parseWeightCommand,
  pct,
  weightsHelp,
  type WeightCmd,
  type WeightDraft,
  type WeightKind,
  type WeightRecord,
  type WeightStore,
} from './reactionWeights.js';

export interface WeightsDmMessage {
  from: string;
  author: string;
  body: string;
  react?(emoji: string): Promise<void>;
}

export interface WeightsReaction {
  /** Serialized id of the message that was reacted to. */
  msgId: string;
  chatId: string;
  senderId: string;
  emoji: string;
}

export interface WeightsDmDeps {
  store: WeightStore;
  isOwner(author: string): Promise<boolean>;
  /** Send text to a chat; resolves to the sent message's serialized id (null if unknown). */
  sendText(chatId: string, text: string): Promise<string | null>;
  now?(): number;
  log(line: string): void;
}

export const WEIGHTS_ACK = '👍';
const PENDING_TTL_MS = 15 * 60_000;

interface Pending {
  draft: WeightDraft;
  chatId: string;
  expires: number;
}

export interface WeightsDm {
  /** True when the DM was an rlbs command from the owner (handled). */
  onMessage(msg: WeightsDmMessage): Promise<boolean>;
  /** A reaction in a DM: saves the record when it answers a pending prompt. */
  onReaction(r: WeightsReaction): Promise<void>;
}

const label = (k: WeightKind) => (k === 'personal' ? 'Personal' : 'Content');

function listText(store: WeightStore, kind: WeightKind, filter?: string): string {
  let rows = store.list(kind);
  if (filter) {
    const f = filter.toLowerCase();
    rows =
      kind === 'personal'
        ? rows.filter((r) => r.whoLabel.toLowerCase().includes(f) || r.who.includes(f))
        : rows.filter((r) => r.word.includes(f));
  }
  if (rows.length === 0) return filter ? `No ${kind} weights for "${filter}".` : `No ${kind} weights yet.`;
  const groups = new Map<string, WeightRecord[]>();
  for (const r of rows) {
    const key = kind === 'personal' ? r.whoLabel : `"${r.word}"`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const lines = [`${label(kind)} weights${filter ? ` · ${filter}` : ''}:`];
  for (const [key, rs] of groups) {
    lines.push('', key);
    for (const r of rs) lines.push(`  ${formatRecord(r)}`);
  }
  lines.push('', `Remove one: rlbs-${kind[0]} rm <#>`);
  return lines.join('\n');
}

export function createWeightsDm(deps: WeightsDmDeps): WeightsDm {
  const now = deps.now ?? Date.now;
  const pending = new Map<string, Pending>();

  const reply = async (chatId: string, text: string) => {
    try {
      return await deps.sendText(chatId, text);
    } catch {
      deps.log('[rlbs] send failed');
      return null;
    }
  };

  /** Resolve the typed person for a personal record. Returns an error text instead when ambiguous. */
  function personalDraft(cmd: Extract<WeightCmd, { op: 'add' }>): { draft: WeightDraft; note?: string } | { error: string } {
    const hits = deps.store.findPlayers(cmd.name);
    if (hits.length > 1) {
      const names = hits.slice(0, 6).map((h) => h.name).join(', ');
      return { error: `"${cmd.name}" matches ${hits.length} people (${names}). Use more of the name.` };
    }
    if (hits.length === 1) {
      return { draft: { kind: 'personal', who: `player:${hits[0].id}`, whoLabel: hits[0].name, word: cmd.word, chance: cmd.chance } };
    }
    return {
      draft: { kind: 'personal', who: cmd.name, whoLabel: cmd.name, word: cmd.word, chance: cmd.chance },
      note: `(No player named "${cmd.name}" found; I'll match WhatsApp names containing "${cmd.name}".)`,
    };
  }

  return {
    async onMessage(msg) {
      const cmd = parseWeightCommand(msg.body);
      if (!cmd) return false;
      let owner = false;
      try {
        owner = await deps.isOwner(msg.author);
      } catch {
        owner = false;
      }
      if (!owner) return false;
      try {
        await msg.react?.(WEIGHTS_ACK);
      } catch {
        /* best effort */
      }
      const to = msg.from;
      switch (cmd.op) {
        case 'help':
          await reply(to, weightsHelp(cmd.kind));
          return true;
        case 'error':
          await reply(to, cmd.text);
          return true;
        case 'list':
          await reply(to, listText(deps.store, cmd.kind, cmd.filter));
          return true;
        case 'rm': {
          const gone = deps.store.remove(cmd.kind, cmd.id);
          await reply(to, gone ? `Removed ${formatRecord(gone)}` : `No ${cmd.kind} weight #${cmd.id}. See rlbs-${cmd.kind[0]} list.`);
          return true;
        }
        case 'add': {
          let draft: WeightDraft;
          let note: string | undefined;
          if (cmd.kind === 'personal') {
            const p = personalDraft(cmd);
            if ('error' in p) {
              await reply(to, p.error);
              return true;
            }
            ({ draft, note } = p);
          } else {
            draft = { kind: 'content', who: cmd.name, whoLabel: cmd.name, word: cmd.word, chance: cmd.chance };
          }
          const text = [
            `${label(draft.kind)} weight: ${describe(draft)} · ${pct(draft.chance)}`,
            ...(note ? [note] : []),
            '',
            'React to this message with the emoji to use.',
          ].join('\n');
          const id = await reply(to, text);
          if (!id) {
            deps.log('[rlbs] prompt sent without an id; cannot wait for a reaction');
            await reply(to, "Couldn't set that up (no message id). Try again.");
            return true;
          }
          pending.set(id, { draft, chatId: to, expires: now() + PENDING_TTL_MS });
          return true;
        }
      }
    },

    async onReaction(r) {
      for (const [id, p] of pending) if (p.expires < now()) pending.delete(id);
      const p = pending.get(r.msgId);
      if (!p || !r.emoji) return;
      let owner = false;
      try {
        owner = await deps.isOwner(r.senderId);
      } catch {
        owner = false;
      }
      if (!owner) return;
      pending.delete(r.msgId);
      try {
        const { record, replaced } = deps.store.save(p.draft, r.emoji);
        deps.log(`[rlbs] saved #${record.id} (${record.kind})`);
        await reply(p.chatId, `✅ Saved ${formatRecord(record)}${replaced ? ` (replaces #${replaced})` : ''}`);
      } catch (e) {
        deps.log(`[rlbs] save failed: ${e instanceof Error ? e.message : 'error'}`);
        await reply(p.chatId, "Couldn't save that one. Try the command again.");
      }
    },
  };
}
