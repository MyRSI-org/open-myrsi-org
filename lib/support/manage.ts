// Help and feedback: the operator's own hands on faults and feature asks. Import-free but for the vocabulary and shared.
//
//   CREATE  a fault the platform found (a named, confirmed fault, open to voices) or a feature ask (Add an item's path: a published
//           card and its thread). Neither holds a member report, and nobody is told.
//   EDIT    a thread's name and size at any state. An ask with a card takes its words from the card (the roadmap editor).
//   REOPEN  a decided thread back to open (REOPEN below), its reports moved back with it, quietly: a wrong decision undone.
//   DELETE  the thread goes with its voices; every report on it stays its member's, closed with DELETED_WORDS (the owner's choice a).
import { SUPPORT_SIZES, type SupportState } from './vocabulary.js';

/** The two kinds of thread the operator manages here. Billing, content and marketplace reports keep their own tools. */
export const MANAGE_KINDS = ['fault', 'ask'] as const;
export type ManageKind = (typeof MANAGE_KINDS)[number];
export const isManageKind = (v: unknown): v is ManageKind => typeof v === 'string' && (MANAGE_KINDS as readonly string[]).includes(v);

/** The words every report on a deleted item closes with, as its member reads them under Closed. */
export const DELETED_WORDS = 'Closed by the platform.';

/**
 * A thread its queue lists (a PostgREST or-tree): one a report still holds, or one the platform sized (a fault it named for the desk
 * or found itself, an ask it published or wrote). A thread an org's purge emptied that nobody sized stays out, as before.
 */
export const LISTED_THREAD = `org_count.gt.0,size.in.(${SUPPORT_SIZES.join(',')})`;

/** The states a decided thread is reopened from: every closing state a thread can take (046's support_decide_thread list). */
export const REOPENABLE_STATES = ['answered', 'fixed', 'not_a_bug', 'shipped', 'not_planned', 'declined', 'closed'] as const satisfies readonly SupportState[];
export const isReopenable = (s: unknown): boolean => typeof s === 'string' && (REOPENABLE_STATES as readonly string[]).includes(s);

/** The Faults queue's two lists: the open faults (worst first) and the decided ones (newest decision first), to reopen. */
export const FAULT_STAGES = ['open', 'decided'] as const;
export type FaultStage = (typeof FAULT_STAGES)[number];
export const isFaultStage = (v: unknown): v is FaultStage => typeof v === 'string' && (FAULT_STAGES as readonly string[]).includes(v);

/**
 * REOPEN: where a decided thread goes back to, or null for a thread still open. No thread keeps the state it was decided from, so
 * this reads what the thread itself still proves: a fault the platform named and sized was confirmed (Reproduced, open to voices
 * again), any other fault goes back to With the platform; an ask with a card on the roadmap goes back to its stage there (a card
 * still at Investigating is Considering, any other On the roadmap; a shipped card goes back to Planned), an ask with none to
 * With the platform.
 */
export function reopenStateOf(t: { kind: ManageKind; state: string; named: boolean; cardStatus: string | null }): SupportState | null {
    if (!isReopenable(t.state)) return null;
    if (t.kind === 'fault') return t.named ? 'reproduced' : 'with_platform';
    if (t.cardStatus === null) return 'with_platform';
    return t.cardStatus === 'investigating' ? 'considering' : 'on_roadmap';
}

/** A thread's name: one line, at most 140 characters (support_threads.title's CHECK). */
export const MANAGE_TITLE_MAX = 140;
