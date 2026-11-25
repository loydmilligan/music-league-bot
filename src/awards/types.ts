export interface AwardDef {
  key: string;
  prefix: string;
  name: string;
  /** Phone numbers or ids. */
  owners: string[];
  approvers: string[];
  day: number;
  window: 'round' | '7d' | 'week';
  promptTemplate: string;
  /** Flag an owner's text forward straight away, with no follow-up prefix message. Only used when the sender owns just this award. */
  autoFlag?: boolean;
  /** Id of the person who makes the poster instead of the owner: they get the prompt and kit, and may send `<prefix> poster` / `<prefix> kit`. */
  posterMaker?: string;
  /** What the owner is told once the picks are complete when posterMaker is set. */
  posterPendingNote?: string;
  /** OpenRouter image model; when set, the bot makes the poster itself once the picks are complete. */
  genModel?: string;
  /** Redos an owner may run per round before each further redo needs the posterMaker's OK. Default 2. */
  ownerRegens?: number;
  /** OpenRouter vision models that review a generated poster's scene. Default: three cheap ones. */
  reviewModels?: string[];
}

export interface AwardsConfig {
  postGroup: string;
  /** chat_messages.group_name of the group being awarded. */
  groupName: string;
  leagueId: number;
  digestBaseUrl: string;
  recapBaseUrl: string;
  awards: AwardDef[];
  /** Owner/approver id (as listed in an AwardDef) -> display name used in approval replies. */
  names?: Record<string, string>;
  /** Display name -> kit avatar filename. Default: lowercased, hyphenated name + .png. */
  avatars?: Record<string, string>;
}

export interface Candidate {
  n: number;
  who: string;
  authorId: string | null;
  text: string;
  ts: string;
  msgId: string | null;
  reactions: { emoji: string; who: string[] }[] | null;
}

export interface AwardRound {
  award: string;
  roundId: number;
  candidates: Candidate[];
  /** Places 1-3 decide the award; place 4 is an optional second honorable mention. */
  picks: { 1?: number; 2?: number; 3?: number; 4?: number };
  decidedAt?: string;
  poster?: string;
  approvals: string[];
  approvedAt?: string;
  /** Claim mark, set before the send starts (never double-posts). */
  postedAt?: string;
  /** Set only after the send resolved; the Awards tab shows only rounds with sentAt. */
  sentAt?: string;
  /** The send threw after postedAt was set; approving again clears this and retries. */
  postFailed?: boolean;
  skipped?: string;
  /** Owner redos used this round. */
  regens?: number;
  /** Id of the scene the current poster shows (awards with a scenario list). */
  scenario?: string;
  /** The post's exact text, used instead of the built caption (hand-written copy). */
  caption?: string;
  /** An explicit post time (ISO), used instead of the usual award-day 08:00 rule. */
  postAt?: string;
  /** An owner redo past the limit, waiting for the posterMaker's OK. */
  redoRequest?: { comment: string | null; at: string };
}
