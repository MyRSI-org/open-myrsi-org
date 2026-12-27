// =============================================================================
// What the Alliances reads answer on the wire: the board, a partner, a request, the terms, the strip, sharing and its
// ledger CSV, the inbox and a conversation, and the request card's caution partner line. Shared by the server readers
// (lib/db/alliances/reads/) and the screens. Browser-safe (its one runtime import is lib/alliances.ts): the browser
// program reads it.
// =============================================================================
// Every org is its id, name (its directory name, else the org's) and short code (lib/alliances.ts orgCodeOf); nothing of
// a partner's but what a row names. A partner whose Intelligence subject is above the reader's clearance is a hatched
// row on the board, dropped from the strip with no count, and its records (the partner, its request, its terms) answer
// the ONE 404.

import type { AllianceReading, AllianceStanding, SharingState, TermKind } from './alliances.js';
import type { ListMeta } from '../types.js';
import { ALLIANCE_WORDS } from './alliances.js';

/** The word members read for a standing. */
export type StandingWord = 'ally' | 'neutral' | 'rival';
export function standingWordOf(standing: AllianceStanding): StandingWord {
    return standing === 'Alliance' ? 'ally' : standing === 'Rivalry' ? 'rival' : 'neutral';
}

/** The ONE 404 every reader-decided Alliances record answers (a stranger, a Client, another org's member, no record). */
export const ALLIANCE_GONE_WORDS: string = ALLIANCE_WORDS.RECORD_GONE.words;

// ── The board (`alliance_board`) ────────────────────────────────────────────────────────────────────────────────────

/** Terms in force each way and both agreements' states: what flows. */
export interface BoardFlows {
    /** Our agreement with them (what we send), or null when none was ever written. */
    ours: SharingState | null;
    /** Theirs with us (what they send). */
    theirs: SharingState | null;
    /** The terms we grant them, in force, each kind once. */
    granted: TermKind[];
    /** The terms they grant us, in force. */
    received: TermKind[];
}

export interface BoardRelationship {
    withheld: false;
    allianceId: string;
    orgId: string;
    name: string;
    code: string;
    /** The roster's count (organizations.member_count), null when the org has none recorded. */
    memberCount: number | null;
    /** Their profile's logo and banner (the two images their directory card serves, sanitised), null when none is set. */
    logoUrl: string | null;
    bannerUrl: string | null;
    standing: AllianceStanding;
    since: string | null;
    /** Our private reading of them, or null. */
    reading: AllianceReading | null;
    flows: BoardFlows;
    /** Our last message either way (our copy), or null: "never", said only on a read that succeeded. */
    lastContactAt: string | null;
    /** Ninety days or more since the last message, else since the relationship began. */
    quiet: boolean;
}

/** A relationship above the reader's clearance: its place (the standing) and its age only. */
export interface BoardWithheldRow {
    withheld: true;
    standing: AllianceStanding;
    since: string | null;
}

export type BoardRow = BoardRelationship | BoardWithheldRow;

export interface PartnerPage<T> { items: T[]; meta: ListMeta | null; next: string | null }

// ── The strip (`alliance_strip`) and the caution partner line ───────────────────────────────────────────────────────

export interface AllianceStripEntry {
    name: string;
    code: string;
    standing: StandingWord;
    /** The one line a signer wrote for our members, or null. */
    line: string | null;
}

export interface CautionPartnerLine extends AllianceStripEntry {
    /** The request was stamped as theirs at filing, or the client's records name the partner's code. */
    source: 'stamped' | 'records';
}

/** The request card's partner line: the partners the request is linked to, or `not_checked` when a read failed. */
export type CautionPartner = { state: 'checked'; partners: CautionPartnerLine[] } | { state: 'not_checked' };

/** The days from `fromIso` to `now`, whole, never below 0; 0 for an unreadable instant. */
export function daysSince(fromIso: string | null, now: Date): number {
    const t = fromIso ? Date.parse(fromIso) : NaN;
    if (!Number.isFinite(t)) return 0;
    return Math.max(0, Math.floor((now.getTime() - t) / 86_400_000));
}
