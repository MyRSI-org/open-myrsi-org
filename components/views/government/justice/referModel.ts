import { GOV_PAGE_DEFAULT } from '../../../../lib/governmentReads';
import { isSeatLive } from '../../../../lib/governmentReadTime';
import type { JusticeCaseKind } from '../../../../lib/justice';
import type { GovernmentPosition, GovernmentPositionHolder } from '../../../../types';

/**
 * Refer a case (24r as the form's copy): what the dialog offers this referrer, the ids it sends, and the server's forecast
 * as it lands. Pure: no React. Everything here is advice: `gov:preview_case` and `gov:refer_case` decide the basis, the
 * people and the bench every time (lib/db/government/justice/refer.ts), and refuse in words.
 */

/**
 * The kinds a member brings from Cases: a party's dispute with another member, and from a seat with a power a challenge to
 * an order or an election, or (while the court hears removal) removal from office. Contested conduct comes to the court
 * from People Ops (an officer's referral) or from the member's own Dispute of a finding, on People Ops' screens.
 */
export type ReferKind = Extract<JusticeCaseKind, 'member_dispute' | 'order_or_election' | 'office_removal'>;
export type ReferBasis = 'party' | 'seat';
export const REFER_BASIS: Readonly<Record<ReferKind, ReferBasis>> = Object.freeze({
    member_dispute: 'party',
    order_or_election: 'seat',
    office_removal: 'seat',
});

/** The six seat powers (lib/db/government/seatAuthority.ts SEAT_POWER_COLUMN): a title-only seat never refers. */
type PowerFlags = Pick<GovernmentPosition, 'id' | 'canProposeLegislation' | 'canVoteLegislation' | 'canVetoLegislation' | 'canCallElections' | 'canIssueOrders' | 'canJudge'>;
const hasPower = (p: PowerFlags): boolean => p.canProposeLegislation === true || p.canVoteLegislation === true || p.canVetoLegislation === true
    || p.canCallElections === true || p.canIssueOrders === true || p.canJudge === true;

/** Does the member sit in a LIVE seat of an office with any power (never `user.role`; the server reads it again)? */
export function holdsPoweredSeat(
    meId: number | null | undefined,
    positions: readonly PowerFlags[],
    holders: readonly Pick<GovernmentPositionHolder, 'userId' | 'positionId' | 'endedAt' | 'termEndsAt'>[],
    nowMs: number,
): boolean {
    if (meId == null) return false;
    const powered = new Set(positions.filter(hasPower).map((p) => p.id));
    return holders.some((h) => h.userId === meId && powered.has(h.positionId) && isSeatLive(h, nowMs));
}

/** The kinds this referrer may bring from here, in 24r's order: a removal only while the court hears it (read as known). */
export function referKindsFor(f: { poweredSeat: boolean; hearsRemoval: boolean | null | undefined }): ReferKind[] {
    const out: ReferKind[] = ['member_dispute'];
    if (f.poweredSeat) {
        out.push('order_or_election');
        if (f.hearsRemoval === true) out.push('office_removal');
    }
    return out;
}

/** What the case is about: ids only, each asserted in-org by the server. */
export type ReferTarget =
    | { on: 'member'; id: number }
    | { on: 'order'; id: string }
    | { on: 'election'; id: number }
    | { on: 'holder'; id: number };

/** The target fits the kind (a dispute names a member; a challenge an order or an election; a removal a seat). */
export function targetFits(kind: ReferKind, t: ReferTarget | null): t is ReferTarget {
    if (!t) return false;
    if (kind === 'member_dispute') return t.on === 'member';
    if (kind === 'order_or_election') return t.on === 'order' || t.on === 'election';
    return t.on === 'holder';
}

/**
 * The page the order and election pickers ask for: a size the Government list readers accept (GOV_PAGE_SIZES). Any other
 * size is refused before a reader runs (400 "Invalid limit"), and the picker could only ever say it could not read.
 */
export const REFER_PICK_PAGE: number = GOV_PAGE_DEFAULT;

/** `gov:preview_case`'s payload (and `gov:refer_case`'s, with the allegation and the attestation added). */
export function referInput(kind: ReferKind, t: ReferTarget): Record<string, unknown> {
    const base = { basis: REFER_BASIS[kind], kind };
    switch (t.on) {
        case 'member': return { ...base, targetUserId: t.id };
        case 'order': return { ...base, orderId: t.id };
        case 'election': return { ...base, electionId: t.id };
        case 'holder': return { ...base, holderId: t.id };
    }
}

/** The forecast as `gov:preview_case` answers it: the words to say, or its refusal (CASE_OPEN, NO_BENCH) in its words. */
export interface ReferPreview {
    forecast: string | null;
    refusal: { code: string; words: string } | null;
}

/** Landed only in its shape: exactly one of a forecast or a refusal, each in words. Anything else is "couldn't check". */
export function landReferPreview(raw: unknown): ReferPreview | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as { forecast?: unknown; refusal?: unknown };
    const refusal = r.refusal && typeof r.refusal === 'object' ? r.refusal as { code?: unknown; words?: unknown } : null;
    if (refusal && typeof refusal.code === 'string' && typeof refusal.words === 'string' && refusal.words !== '') {
        return { forecast: null, refusal: { code: refusal.code, words: refusal.words } };
    }
    if (r.refusal == null && typeof r.forecast === 'string' && r.forecast !== '') return { forecast: r.forecast, refusal: null };
    return null;
}

/** `gov:refer_case`'s answer: the case it opened. */
export function landReferResult(raw: unknown): { caseId: string; ref: string } | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as { caseId?: unknown; ref?: unknown };
    return typeof r.caseId === 'string' && r.caseId !== '' && typeof r.ref === 'string' ? { caseId: r.caseId, ref: r.ref } : null;
}

// ── The words (24r, brought to the settlements; no em dash on screen) ─────────────────────────────

export const REFER_KIND_COPY: Readonly<Record<ReferKind, { title: string; sentence: string; badge: string; icon: string }>> = Object.freeze({
    member_dispute: {
        title: 'A dispute between members',
        sentence: 'A marketplace contract that went wrong, a salvage claim, an unpaid share: where both sides want a ruling.',
        badge: 'Either party',
        icon: 'fa-handshake',
    },
    order_or_election: {
        title: 'Whether an order or election was proper',
        sentence: "An order outside an office's authority, or a contested count. The check on the executive a government otherwise lacks.",
        badge: 'From a seat',
        icon: 'fa-gavel',
    },
    office_removal: {
        title: 'Removal of an office-holder',
        sentence: 'This government routes removal from office through the court rather than a motion.',
        badge: 'From a seat',
        icon: 'fa-chair',
    },
});

/** Said under the kinds: where the fourth kind comes from. */
export const CONDUCT_FROM_WORDS = 'Contested conduct comes to the court from People Ops: an officer refers it, or the member disputes their finding.';

/** 24r's "may never" list, stated before the attestation. */
export const NEVER_LINES: readonly { title: string; words: string }[] = Object.freeze([
    { title: 'Ban anyone', words: 'Removing a person from the community has its own safeguards. A court may recommend it and nothing more.' },
    { title: 'Touch anything outside the game', words: 'No real identity, no other account, no conduct in other communities. A case that reads like a real-world accusation is refused when it is filed.' },
    { title: 'Reach another org', words: 'No jurisdiction over an allied org or its members, ever. A dispute between orgs is a diplomatic matter.' },
    { title: 'Overrule the owner', words: 'Somebody pays for the org and carries the real-world responsibility for it. A court is something they chose to create and can suspend.' },
]);

export const IN_GAME_WORDS = 'This is about conduct in the game';
export const OUTSIDE_GAME_WORDS = "It's about something outside the game";
