/** The profile's bounds (the name is printed inside partners' consoles), trimmed and cut at the write. */
export const FACE_NAME_MAX = 80;
/** The plain About other orgs read: every reader's clampText keeps the whole of it. */
export const FACE_DESCRIPTION_MAX = 4000;
export const FACE_FOCUS_MAX = 12;
export const FACE_FOCUS_LENGTH_MAX = 40;

/** recruitment_status as stored; Selective reads "Invite only". */
export type FaceRecruitment = 'Open' | 'Selective' | 'Closed';
export const FACE_RECRUITMENTS: readonly FaceRecruitment[] = ['Open', 'Selective', 'Closed'];
export const FACE_RECRUITMENT_WORDS: Readonly<Record<FaceRecruitment, string>> = Object.freeze({
    Open: 'Open',
    Selective: 'Invite only',
    Closed: 'Closed',
});
/** Recruitment as a card or a public page says it (the Directory, the open web, the org's door). */
export const FACE_RECRUITMENT_CHIP: Readonly<Record<FaceRecruitment, string>> = Object.freeze({
    Open: 'Recruiting',
    Selective: 'Invite only',
    Closed: 'Not recruiting',
});

export function isFaceRecruitment(v: unknown): v is FaceRecruitment {
    return typeof v === 'string' && (FACE_RECRUITMENTS as readonly string[]).includes(v);
}

// ── The ladder ─────────────────────────────────────────────────────────────────────────────────────────────────

export type FaceRung = 'unlisted' | 'listed' | 'public';

/**
 * What stops the public rung: the card unlisted (lib/alliances.ts ALLIANCE_WORDS). The page itself never does: listing on
 * the open web is its own decision, page on or off.
 */
export type PublicBlock = 'PUBLIC_NEEDS_CARD';

export interface LadderFacts {
    /** The profile's is_listed (no row reads false). */
    readonly listed: boolean;
    /** The public page's `enabled`: who reads the page, never whether the org is on the open web. */
    readonly pagePublished: boolean;
    /** The public page's own Listed switch: the public rung's switch, page on or off. */
    readonly pageListed: boolean;
}

/** The rung an org stands on: public needs the card listed and Branding's Listed switch, listed the card, else unlisted. */
export function rungOf(f: LadderFacts): FaceRung {
    if (!f.listed) return 'unlisted';
    return f.pageListed ? 'public' : 'listed';
}
