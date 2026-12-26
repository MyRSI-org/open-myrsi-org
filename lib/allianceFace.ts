// =============================================================================
// Our face, the ladder and the directory's shape
// =============================================================================
// One profile per org (org_directory_profiles) is read by the directory card, partners' consoles and, where the row exists, the org's public
// page. Visibility is a three-rung ladder: unlisted; listed to other orgs on MyRSI (the profile's is_listed); public on the open web. No upgrade
// and no first save climbs it. Every toggle states its consequence in the sentence beside it, counts included. The member count is the roster's,
// never typed; a typed count more than 20 % out is said once. Import-free: the browser program reads it.

/**
 * Is this `alliance:update_profile` payload the step down (the Listed switch turned off)? Such a save writes the listing off
 * (and the approaches off when sent false) and nothing else, never a face field and never a first row (saveOurFace), so the
 * plan lock lets it through: a locked org can always come down.
 */
export function isFaceTakeDown(payload: unknown): boolean {
    return !!payload && typeof payload === 'object' && !Array.isArray(payload) && (payload as { isListed?: unknown }).isListed === false;
}

/** The profile's bounds (the name is printed inside partners' consoles), trimmed and cut at the write. */
export const FACE_NAME_MAX = 80;
/** The plain About other orgs read: every reader's clampText keeps the whole of it. */
export const FACE_DESCRIPTION_MAX = 4000;
export const FACE_FOCUS_MAX = 12;
export const FACE_FOCUS_LENGTH_MAX = 40;
/** What a focus area may not hold, so the Directory and /orgs can filter on every one an org saves (a text[] filter: nothing
 *  that could end or split its array literal). The face's save refuses it in words; both filters refuse it as a query. */
export const FOCUS_AREA_REFUSED_RE = /[,{}"\\]/;
export const FOCUS_AREA_WORDS = 'A focus area cannot hold a comma, a brace, a quote or a backslash.';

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
/** The roster's count as a card says it; never counted is said so, never a 0. */
export const memberCountWords = (n: number | null): string =>
    (n === null ? 'Members not counted yet' : `${n.toLocaleString('en-GB')} ${n === 1 ? 'member' : 'members'}`);
export const FACE_RECRUITMENT_REFUSED = 'Recruitment is Open, Invite only or Closed.';

export function isFaceRecruitment(v: unknown): v is FaceRecruitment {
    return typeof v === 'string' && (FACE_RECRUITMENTS as readonly string[]).includes(v);
}

/** A stored word read defensively: not said (null or absent) reads null, no chip; any other word reads Closed. */
export function recruitmentOf(v: unknown): FaceRecruitment | null {
    if (v === null || v === undefined) return null;
    return isFaceRecruitment(v) ? v : 'Closed';
}

/**
 * The face fields `alliance:update_profile` no longer takes: the name, logo, banner, About, tags, recruiting and links are set
 * in Admin console › Branding, and a payload naming any of them is refused in words before anything is written. Every other key
 * is ignored (the dispatcher puts `user`, `userId` and `organizationId` in every payload).
 */
export const FACE_KEYS: readonly string[] = Object.freeze([
    'displayName', 'description', 'logoUrl', 'bannerUrl', 'focusAreas', 'recruitmentStatus', 'rsiOrgUrl', 'discordInviteUrl', 'memberCountDisplay',
]);
export const FACE_KEYS_WORDS = 'Name, logo, banner, About, tags, recruiting and links are set in Admin console › Branding now. Reload the page.';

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

/** Why the public rung cannot be stood on now, or null when nothing stops it. */
export function publicBlockOf(f: LadderFacts): PublicBlock | null {
    return f.listed ? null : 'PUBLIC_NEEDS_CARD';
}

/** The counts the consequences name, each exact (a failed count is no answer: the read throws). */
export interface FaceCounts {
    /** Listed orgs on MyRSI other than ours. */
    readonly listedOthers: number;
    /** Listed orgs other than ours recruiting Open. */
    readonly recruitingOthers: number;
    /** Orgs holding a live (Active) relationship with ours, any standing: each prints our name in its console. */
    readonly partners: number;
}

export interface FaceConsequences {
    /** Beside the Listed switch. */
    readonly listing: string;
    /** Beside Recruitment. */
    readonly recruiting: string;
    /** Beside "Accept approaches". */
    readonly approaches: string;
    /** On the public rung. */
    readonly public: string;
    /** On Save. */
    readonly save: string;
}

const orgs = (n: number): string => (n === 1 ? 'org' : 'orgs');

/** Each toggle's consequence in words, counts included, for the state the org is in. */
export function faceConsequences(f: LadderFacts & { readonly acceptsApproaches: boolean }, counts: FaceCounts, publicWords: Readonly<Record<PublicBlock, string>>): FaceConsequences {
    const rung = rungOf(f);
    const block = publicBlockOf(f);
    // Branding's Listed switch on over an unlisted card (an upgrade leaves it; a page save racing an unlist can), page on or
    // off: the card is the last rung, so listing it puts the org on the open web in the same save, and both lines say so.
    const cardIsLastRung = !f.listed && f.pageListed;
    const listing = f.listed
        ? `You are listed beside ${counts.listedOthers} other ${orgs(counts.listedOthers)}. Unlisting stops alliance requests both ways${rung === 'public' ? ' and takes you off the open web' : ''}.`
        : cardIsLastRung
            ? `Listing puts you beside ${counts.listedOthers} other ${orgs(counts.listedOthers)}, lets you send and receive alliance requests and puts you on the open web.`
            : `Listing puts you beside ${counts.listedOthers} other ${orgs(counts.listedOthers)} and lets you send and receive alliance requests.`;
    const recruiting = `Open puts you in the recruiting filter: ${counts.recruitingOthers} other ${orgs(counts.recruitingOthers)} ${counts.recruitingOthers === 1 ? 'is' : 'are'} in it.`;
    const approaches = !f.acceptsApproaches
        ? 'Only orgs you have an alliance with can write to you.'
        : f.listed
            ? 'Orgs you have no alliance with may write to you, once a day each.'
            : 'Orgs you have no alliance with may write to you once you are listed, once a day each.';
    const publicLine = cardIsLastRung
        ? 'Listed on the open web is on in Branding. Listing your card puts you there.'
        : block
            ? publicWords[block]
            : rung === 'public'
                ? 'Anyone on the web can find you at the open web.'
                : 'Your card is not on the open web.';
    const strangers = f.pagePublished ? ', and anyone who opens your public page' : rung === 'public' ? ', and anyone on the open web' : '';
    const save = `${counts.partners} ${counts.partners === 1 ? 'partner sees' : 'partners see'} this${strangers}.`;
    return { listing, recruiting, approaches, public: publicLine, save };
}

// ── The typed count ────────────────────────────────────────────────────────────────────────────────────────────

/** More than this share out from the roster and the owner is told what the field claimed. */
export const TYPED_COUNT_DRIFT = 0.2;

/** "Your directory said <typed>; your roster says <count>." when a typed count is more than 20 % from the roster, else
 *  null (no typed number, an unread roster, or within the band). Nothing is corrected; the column is never written. */
export function typedCountLine(typed: number | null | undefined, roster: number | null | undefined): string | null {
    if (typeof typed !== 'number' || !Number.isSafeInteger(typed) || typed <= 0) return null;
    if (typeof roster !== 'number' || !Number.isSafeInteger(roster) || roster < 0) return null;
    const out = roster === 0 ? true : Math.abs(typed - roster) > TYPED_COUNT_DRIFT * roster;
    return out ? `Your directory said ${typed}; your roster says ${roster}.` : null;
}

// ── The wire ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Our face's fields (the one profile), as Our face edits them. */
export interface OurFaceFields {
    displayName: string;
    description: string | null;
    logoUrl: string | null;
    bannerUrl: string | null;
    focusAreas: string[];
    /** null: not said (no chip). */
    recruitment: FaceRecruitment | null;
    rsiOrgUrl: string | null;
    discordInviteUrl: string | null;
    acceptsApproaches: boolean;
}

export interface FaceLadder extends LadderFacts {
    rung: FaceRung;
    publicBlock: PublicBlock | null;
}

/** `alliance_profile`: our face from the one profile, the ladder, each toggle's consequence, the roster count. */
export interface OurFace {
    /** False until Our face's first save creates the row (unlisted). */
    saved: boolean;
    face: OurFaceFields;
    /** The roster's figure (organizations.member_count); null when it has never been counted. */
    memberCount: number | null;
    ladder: FaceLadder;
    counts: FaceCounts;
    consequences: FaceConsequences;
    typedCountLine: string | null;
    /** Our address on MyRSI (the public page's path). */
    slug: string;
}

/** What a save did: a first save stays unlisted; unlisting while public stepped the page's listing down too. */
export interface OurFaceSaved {
    firstSave: boolean;
    listed: boolean;
    steppedDownPublic: boolean;
}

/** Search text and a focus area: plain text, bounded. */
export const DIRECTORY_SEARCH_MAX = 80;
export const DIRECTORY_PAGE_DEFAULT = 24;
export const DIRECTORY_PAGE_MAX = 50;

/** Our relationship with a directory org, when one is live. */
export interface DirectoryRelation {
    status: 'Pending' | 'Active';
    standing: 'Alliance' | 'Neutral' | 'Rivalry';
    /** A waiting request that waits on us. */
    waitingOnUs: boolean;
    /** The relationship's id: while Pending, the request's record (`&request=`, 1i's Review). */
    allianceId: string;
    /** While Pending: when the request was sent and the whole days since (the board's count, the server's clock); null once
     *  Active. */
    sentAt: string | null;
    daysWaited: number | null;
}

/** One listed org on the directory: its face, the roster count, our relationship and what we may do. */
export interface DirectoryOrg {
    orgId: string;
    slug: string;
    name: string;
    description: string | null;
    logoUrl: string | null;
    bannerUrl: string | null;
    focusAreas: string[];
    /** null: not said (no chip). */
    recruitment: FaceRecruitment | null;
    rsiOrgUrl: string | null;
    discordInviteUrl: string | null;
    /** The roster's figure; null when it has never been counted. */
    memberCount: number | null;
    relation: DirectoryRelation | null;
    /** Suspended or closed on the platform: listed as offline, no request and no write. */
    offline: boolean;
    /** The approach dialog: both listed and no live pair, and they are not offline. */
    mayRequest: boolean;
    /** "Write to them": a live relationship, or both listed and they accept approaches. */
    mayWrite: boolean;
}

export interface DirectoryListMeta { cap: number; returned: number; saturated: boolean; oldestIncludedAt: string | null }

/** `alliance_directory`: one keyset page of listed orgs, exact totals under the same search and focus. */
export interface DirectoryPage {
    orgs: DirectoryOrg[];
    /** The cursor for the next page, or null at the end. */
    next: string | null;
    meta: DirectoryListMeta;
    /** Listed orgs (ours aside) matching the search and focus, recruiting or not. */
    total: number;
    /** Of those, the ones recruiting Open (the Recruiting facet). */
    recruitingTotal: number;
    /** Whether our own card is listed. */
    weAreListed: boolean;
}

// ── the open web ──────────────────────────────────────────────────────────────────

/** One org on the public `/orgs` list: exactly these keys leave the server (an allowlist rebuild), nothing else. */
export interface PublicOrgCard {
    /** The page address: the org's public page is served at this slug. */
    slug: string;
    name: string;
    description: string | null;
    logoUrl: string | null;
    bannerUrl: string | null;
    focusAreas: string[];
    /** null: not said (no chip). */
    recruitment: FaceRecruitment | null;
    rsiOrgUrl: string | null;
    discordInviteUrl: string | null;
    /** The roster's figure; null when it has never been counted. */
    memberCount: number | null;
}

/** The exact keys of a PublicOrgCard (the target's allowlist, pinned by tests/publicOrgsTarget). */
export const PUBLIC_ORG_CARD_KEYS: readonly (keyof PublicOrgCard)[] = [
    'slug', 'name', 'description', 'logoUrl', 'bannerUrl', 'focusAreas', 'recruitment', 'rsiOrgUrl', 'discordInviteUrl', 'memberCount',
];

/** The `orgs` target: one keyset page of the orgs on the public rung, exact totals under the same search and focus. */
export interface PublicOrgsPage {
    orgs: PublicOrgCard[];
    /** The cursor for the next page, or null at the end. */
    next: string | null;
    /** Orgs on the public rung matching the search and focus, recruiting or not. */
    total: number;
    /** Of those, the ones recruiting Open (the Recruiting facet). */
    recruitingTotal: number;
}

/** The /orgs page's title and description: the SSR meta (api/index.ts, no read) and the page's own title are these. */
export const PUBLIC_ORGS_TITLE = 'Orgs · My RSI Org';
export const PUBLIC_ORGS_DESCRIPTION = 'Star Citizen orgs on My RSI Org: what they fly, how many fly with them and whether they are recruiting.';

/** The target's answer when a read failed (never an empty list for "could not tell"). */
export const PUBLIC_ORGS_UNAVAILABLE = 'The org list is unavailable right now. Try again in a minute.';
