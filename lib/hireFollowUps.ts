// A hire's follow-ups that did not land, named so the officer can do them by hand. The server answers the parts it carries
// out after the decision that did not land: the v15 board's Hired (lib/db/hr.ts updateApplicationStatus, `HIRE_FOLLOW_UPS`)
// and the v16 accept (lib/db/hrRecruitment.ts acceptApplication, `ACCEPT_FOLLOW_UPS`, with its placement, its probation and
// the sponsor it carries); the screens say them in these words. Shared by the server and the browser, so it imports
// nothing.

/** The parts of a hire the server carries out after its decision, in the order it runs them. */
export const HIRE_FOLLOW_UPS = ['member', 'track', 'position'] as const;
export type HireFollowUp = typeof HIRE_FOLLOW_UPS[number];

/** What the v15 board's writer (updateApplicationStatus) answers: the parts of a hire that did not land (empty when all did). */
export interface HireFollowUpsAnswer {
    notApplied: HireFollowUp[];
}

export const HIRE_FOLLOW_UP_WORDS: Record<HireFollowUp, string> = {
    member: 'They were not made a member.',
    track: 'Their onboarding track was not opened.',
    position: "They were not given the job's position.",
};

/** The file's own steps after a hire (its placement and clearance), said the same way when one fails. */
export function hirePlacementWords(unit: boolean, rank: boolean): string {
    if (unit && rank) return 'Their unit and rank were not set.';
    return unit ? 'Their unit was not set.' : 'Their rank was not set.';
}
export const HIRE_CLEARANCE_WORDS = 'Their clearance was not set.';

/** The browser's belt on the answer: only a known part, each once, in the server's order; anything else is none. */
export function hireNotAppliedOf(answer: unknown): HireFollowUp[] {
    const raw = answer && typeof answer === 'object' ? (answer as { notApplied?: unknown }).notApplied : undefined;
    if (!Array.isArray(raw)) return [];
    return HIRE_FOLLOW_UPS.filter((part) => raw.includes(part));
}

// ── The v16 accept (hr:accept_application) ───────────────────────────────────────

/** The placement a joining member may be given at the accept, each with its own permission (unit and rank, clearance). */
export const ACCEPT_PLACEMENT_PARTS = ['unit', 'rank', 'clearance'] as const;
export type AcceptPlacementPart = typeof ACCEPT_PLACEMENT_PARTS[number];

/**
 * The permission each placement part needs ON TOP of hr:recruiter: the ones the console's own writers are gated on
 * (`admin:update_user` for the unit and the rank, `admin:update_user_clearance` for the clearance; api/services.ts).
 */
export const ACCEPT_PLACEMENT_PERMISSIONS = Object.freeze({ unitRank: 'admin:user:update', clearance: 'admin:user:manage_clearance' } as const);

/**
 * How high a reader may grant a clearance (lib/db/clearanceGrant.ts clearanceGrantCeiling, the grant clamp's own rule):
 * 'any' for the org's system Admin role (by role id); else the highest level they may grant, their own as it reads (0 with
 * none); null where they may grant none.
 */
export type ClearanceCeiling = 'any' | number | null;

/** A level this ceiling may grant: the clamp (lib/db/users.ts assertCanGrantClearance) refuses only a level above it. */
export const clearanceGrantable = (level: number, ceiling: ClearanceCeiling | undefined): boolean =>
    ceiling === 'any' || (typeof ceiling === 'number' && Number.isFinite(level) && level <= ceiling);

/**
 * The placement parts asked for that wrote nothing (`unchanged` on the accept's answer), in words: a clearance the joining
 * member already reads at. `names.clearance` is the level's name where the screen knows it.
 */
export function acceptUnchangedWords(parts: readonly AcceptPlacementPart[], names: { clearance: string | null }): string[] {
    if (!parts.includes('clearance')) return [];
    return [names.clearance
        ? `They already read at ${names.clearance}, so their clearance was not changed.`
        : 'They already read at that level, so their clearance was not changed.'];
}

/** The parts of an accept the server carries out after its decision that can fail, in the order it runs them. */
export const ACCEPT_FOLLOW_UPS = ['member', 'position', 'track', 'unit', 'rank', 'clearance'] as const;
export type AcceptFollowUp = typeof ACCEPT_FOLLOW_UPS[number];

export const ACCEPT_FOLLOW_UP_WORDS: Record<AcceptFollowUp, string> = {
    member: HIRE_FOLLOW_UP_WORDS.member,
    position: HIRE_FOLLOW_UP_WORDS.position,
    track: 'Their onboarding was not opened, so their probation has not started.',
    unit: 'Their unit was not set.',
    rank: 'Their rank was not set.',
    clearance: HIRE_CLEARANCE_WORDS,
};

/** The accept's parts that did not land, as sentences: a unit and a rank missed together read as one. */
export function acceptNotAppliedWords(parts: readonly AcceptFollowUp[]): string[] {
    const out: string[] = [];
    const unit = parts.includes('unit');
    const rank = parts.includes('rank');
    for (const part of ACCEPT_FOLLOW_UPS) {
        if (!parts.includes(part)) continue;
        if (part === 'unit' || part === 'rank') {
            if (part === 'unit' || !unit) out.push(hirePlacementWords(unit, rank));
            continue;
        }
        out.push(ACCEPT_FOLLOW_UP_WORDS[part]);
    }
    return out;
}

/**
 * Why the sponsor an applicant named is not carried onto their onboarding at the accept. `declined`: a required sponsorship
 * the sponsor declined; `not_agreed`: a required sponsorship the sponsor has not answered yet; `not_member`: they left, were
 * removed or are a Client now; `self`: the applicant themselves; `no_track`: no onboarding opens (an applicant with no account
 * yet, or the track could not be opened).
 */
export const SPONSOR_NOT_CARRIED = ['declined', 'not_agreed', 'not_member', 'self', 'no_track'] as const;
export type SponsorNotCarried = typeof SPONSOR_NOT_CARRIED[number];

export const SPONSOR_NOT_CARRIED_WORDS: Record<SponsorNotCarried, string> = {
    declined: 'They declined to sponsor, so no sponsor is set.',
    not_agreed: "They haven't agreed to sponsor yet, so no sponsor is set.",
    not_member: "They aren't a member any more, so no sponsor is set.",
    self: "An applicant can't sponsor themselves, so no sponsor is set.",
    no_track: 'No onboarding opens, so no sponsor is set.',
};

/**
 * What the accept's Decide box reads about a joining applicant's onboarding (`people_case`, the full view of an undecided
 * application, for an hr:recruiter reader only; lib/db/peopleOpsReads/case.ts): whether a track opens, the org's probation
 * length and checklist (People setup), the sponsor named on the application with whether the accept carries them, and how
 * high the reader may place their clearance.
 */
export interface CaseDecideFacts {
    /** The accept opens an onboarding track, started (a joining applicant with an account); false for an internal move or no account. */
    opensTrack: boolean;
    /** The org's probation length in days, or null when no track opens. */
    probationDays: number | null;
    /** The org's onboarding checklist, its labels in order ([] when it has none, or no track opens). */
    checklist: string[];
    /** The sponsor named on the application, or null when none was named. */
    sponsor: { userId: number; name: string; carried: boolean; notCarried: SponsorNotCarried | null } | null;
    /**
     * How high the reader may place their clearance (the clamp's own rule, decided on the server): only for a joining
     * applicant with an account and a reader holding admin:user:manage_clearance; else null (no Clearance is offered).
     */
    clearanceCeiling: ClearanceCeiling;
}

/** `decide` when the facts could not be read: the Decide box says so, and the rest of the case file is answered. */
export const DECIDE_UNREADABLE = 'unreadable' as const;
export type DecideFactsRead = CaseDecideFacts | typeof DECIDE_UNREADABLE | null;

/**
 * An accepted application's own open onboarding track, as the case read carries it (`trackId`): its id; null where none is
 * open, or for a reader who does not read the open tracks; 'unreadable' when it could not be read (the rest of the file stands).
 */
export type CaseTrackRead = string | typeof DECIDE_UNREADABLE | null;
