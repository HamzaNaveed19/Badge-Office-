import type { ImpactDelta } from '../sandbox/impact';
import { canonicalJson, sha256Hex } from './hash';

/**
 * The ledger (SRS section 11): one entry per agent step, tool call and human
 * decision, chained by hash. Append-only; entries are never edited or removed.
 */

export interface LedgerEntry {
  seq: number;
  ts: string;
  runId: string;
  kind: 'agent_step' | 'tool_call' | 'human_decision' | 'state_change' | 'error';
  actor: { type: 'agent' | 'human' | 'system'; id: string; name: string };
  model?: string;
  promptVersion?: string;
  promptHash?: string;
  /** What the model saw. */
  input?: { summary: string; full: string };
  retrievedContext?: { source: string; ref: string; excerpt: string }[];
  output?: { summary: string; full: string };
  confidence?: 'low' | 'medium' | 'high';
  toolCall?: { op: string; params: object; workItemId?: string; why?: string; strategy?: string };
  decision?: { result: 'allow' | 'hold' | 'mask' | 'deny'; grantId?: string; reason?: string; lane?: string };
  reviewer?: { name: string; role: string; decision: 'approve' | 'deny' | 'timeout'; overrides?: string; note?: string };
  impact?: ImpactDelta;
  degraded?: boolean;
  latencyMs?: number;
  tokens?: { prompt: number; completion: number };
  /** Extra filters for the ledger view. */
  station?: number;
  round?: number;
  /** Links a tool_call entry to its sandbox event. */
  ref?: string;
  prevHash: string;
  hash: string;
}

/** An entry before it joins the chain. The ledger assigns seq, runId and both hashes. */
export type LedgerDraft = Omit<LedgerEntry, 'seq' | 'runId' | 'prevHash' | 'hash'>;

export const GENESIS_HASH = '0'.repeat(64);
export const MAX_FULL_CHARS = 6000;

/** Truncate long text at 6,000 characters and note the original length. */
export function clip(text: string, max = MAX_FULL_CHARS): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n[truncated; original length ${text.length} characters]`;
}

export function summarize(text: string, max = 140): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function entryHash(entry: Omit<LedgerEntry, 'hash'>): string {
  return sha256Hex(entry.prevHash + canonicalJson(entry));
}

/** Append a draft and return the new ledger. The input array is not changed. */
export function appendEntry(ledger: readonly LedgerEntry[], draft: LedgerDraft, runId: string): LedgerEntry[] {
  const prevHash = ledger.length ? ledger[ledger.length - 1].hash : GENESIS_HASH;
  const body: Omit<LedgerEntry, 'hash'> = {
    ...draft,
    ...(draft.input ? { input: { summary: draft.input.summary, full: clip(draft.input.full) } } : {}),
    ...(draft.output ? { output: { summary: draft.output.summary, full: clip(draft.output.full) } } : {}),
    seq: ledger.length + 1,
    runId,
    prevHash,
  };
  return [...ledger, { ...body, hash: entryHash(body) }];
}

export function appendEntries(ledger: readonly LedgerEntry[], drafts: readonly LedgerDraft[], runId: string): LedgerEntry[] {
  let out = ledger as LedgerEntry[];
  for (const d of drafts) out = appendEntry(out, d, runId);
  return out;
}

export interface ChainCheck {
  ok: boolean;
  /** seq of the first entry that fails, when the chain is broken. */
  brokenAt?: number;
  reason?: string;
}

export function verifyChain(ledger: readonly LedgerEntry[]): ChainCheck {
  let prev = GENESIS_HASH;
  for (let i = 0; i < ledger.length; i++) {
    const { hash, ...body } = ledger[i];
    if (body.seq !== i + 1) return { ok: false, brokenAt: body.seq, reason: 'sequence number out of order' };
    if (body.prevHash !== prev) return { ok: false, brokenAt: body.seq, reason: 'previous hash does not match' };
    if (entryHash(body) !== hash) return { ok: false, brokenAt: body.seq, reason: 'entry content does not match its hash' };
    prev = hash;
  }
  return { ok: true };
}

const CSV_COLUMNS = ['seq', 'ts', 'kind', 'actor', 'station', 'round', 'model', 'promptVersion', 'op', 'workItemId', 'why', 'decision', 'grantId', 'reason', 'reviewer', 'reviewerDecision', 'overrides', 'confidence', 'degraded', 'input', 'output', 'impact', 'hash'] as const;

function csvCell(value: unknown): string {
  if (value === undefined || value === null) return '';
  let s = typeof value === 'string' ? value : JSON.stringify(value);
  // Neutralise spreadsheet formulas.
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One row per entry, for spreadsheets (FR-704). */
export function ledgerToCsv(ledger: readonly LedgerEntry[]): string {
  const rows = ledger.map((e) =>
    [
      e.seq, e.ts, e.kind, e.actor.name, e.station, e.round, e.model, e.promptVersion, e.toolCall?.op, e.toolCall?.workItemId, e.toolCall?.why,
      e.decision?.result, e.decision?.grantId, e.decision?.reason, e.reviewer?.name, e.reviewer?.decision, e.reviewer?.overrides, e.confidence,
      e.degraded ? 'yes' : '', e.input?.summary, e.output?.summary, e.impact, e.hash,
    ].map(csvCell).join(','),
  );
  return [CSV_COLUMNS.join(','), ...rows].join('\r\n');
}
