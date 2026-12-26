import { ARRIVAL_DOOR_KEY, formatPickupMinutes, type ArrivalDoor } from '../../lib/clientThread';
import type { Announcement } from '../../types';
import { isFaceRecruitment, type FaceRecruitment } from '../../lib/allianceFace';
import type { PublicEventRow } from '../../lib/events';

// =============================================================================
// The front door's words and its payload shape.
// =============================================================================
// Plain helpers, no React — `react-refresh/only-export-components` wants them out of the
// component files, and the tests read the same words the door renders. Everything here is
// EITHER copy the canvas carries OR a pure read of the projection the server already built.
// Nothing computes a public fact from a settings blob on the client: `getPublicPageData` is
// the one projection, and this file only reads what it sends.

/** The four purposes an org picks for its door. */
export type PublicPurpose = 'client_services' | 'recruiting' | 'both' | 'presence';

export type DoorMode = 'on' | 'off';

/** The two doors this page can attribute a later request to — ONE source, shared with the client home. */
export type { ArrivalDoor } from '../../lib/clientThread';
export { ARRIVAL_DOOR_KEY } from '../../lib/clientThread';

export interface DoorLink { id: string; label: string; url: string; icon?: string }
/** `readerLabel` is a position word ("the recruiting officer"), never a member's name. */
export interface DoorOpening { id: string; title: string; department: string; readerLabel: string | null }
export interface DoorService { name: string; icon: string; description: string }
export interface DoorTestimonial { id: string; rating: number; quote: string; serviceType: string; ratedAt: string }
export interface DoorStats {
    /** The median of accepted − filed over the last 90 days; null under five samples. */
    medianPickupMinutes: number | null;
    totalCompleted: number;
    avgRatingTimes10: number;
    last30Completed: number;
}

/**
 * The projection as `window.__PUBLIC_PAGE__` / `resource=page` carries it. The OFF projection is
 * the first block only less the two image links (the off door is the sign-in door: its name, mark, motto and notices);
 * the full projection adds the rest. `announcements` is the key the SSR injection wrote before
 * `notices` existed — read both, so the page never goes blank over a rename.
 */
export interface DoorPayload {
    enabled: boolean;
    org: { name: string; iconUrl: string };
    motto?: string;
    heroImageUrl?: string;
    notices?: Announcement[];
    announcements?: Announcement[];
    // --- the full projection ---
    blurb?: string;
    blurbHtml?: string;
    modules?: { stats: boolean; testimonials: boolean; services: boolean; links: boolean };
    links?: DoorLink[];
    purpose?: PublicPurpose;
    // `listed` and `referral` are deliberately NOT modelled: no region of the door draws either
    // (they are the org's consent bit and its referral policy — the tab reads them from its own
    // config), and the anonymous projection no longer carries them.
    tags?: string[];
    founded?: number | null;
    memberCount?: number | null;
    /** The profile's recruitment, where a row exists. */
    recruitment?: FaceRecruitment | null;
    /** null: the org does not run shifts, or does not answer work. A word leaves the server, never a count. */
    answering?: boolean | null;
    openings?: DoorOpening[];
    /** The general path is offered ("Apply without an opening"). */
    generalApply?: boolean;
    stats?: DoorStats | null;
    /**
     * v16 Events EB: the org's open days (lib/db/eventsPublic.ts), exactly title, start and place. The server decides which (the
     * switch on, never a unit's, upcoming, Operations on); the door draws what comes and nothing when none does.
     */
    events?: PublicEventRow[];
    /** Optional: the lazy cards' rows, when the projection carries them (the admin preview does). */
    services?: DoorService[];
    testimonials?: DoorTestimonial[];
}

const PURPOSES: readonly PublicPurpose[] = ['client_services', 'recruiting', 'both', 'presence'];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const optNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * A defensive read of the injected global / the fetched body. The server is ours, but the
 * page renders before anything else has loaded and a missing key must never throw — it must
 * simply not draw that region.
 */
export function normalizeDoorPayload(raw: unknown): DoorPayload | null {
    if (!isRecord(raw) || !isRecord(raw.org)) return null;
    const notices = Array.isArray(raw.notices) ? raw.notices : Array.isArray(raw.announcements) ? raw.announcements : [];
    const out: DoorPayload = {
        enabled: raw.enabled === true,
        org: { name: str(raw.org.name), iconUrl: str(raw.org.iconUrl) },
        motto: str(raw.motto),
        notices: notices as Announcement[],
    };
    if (!out.enabled) return out;
    out.heroImageUrl = str(raw.heroImageUrl);
    out.blurb = str(raw.blurb);
    out.blurbHtml = str(raw.blurbHtml);
    const m = isRecord(raw.modules) ? raw.modules : {};
    out.modules = { stats: m.stats === true, testimonials: m.testimonials === true, services: m.services === true, links: m.links === true };
    out.links = Array.isArray(raw.links)
        ? raw.links.filter((l): l is DoorLink => isRecord(l) && typeof l.label === 'string' && typeof l.url === 'string')
            .map((l, i) => ({ id: typeof l.id === 'string' && l.id ? l.id : `link-${i}`, label: l.label, url: l.url, ...(typeof l.icon === 'string' && l.icon ? { icon: l.icon } : {}) }))
        : [];
    out.purpose = PURPOSES.includes(raw.purpose as PublicPurpose) ? (raw.purpose as PublicPurpose) : 'client_services';
    out.tags = Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === 'string' && t.trim() !== '').slice(0, 6) : [];
    out.founded = optNum(raw.founded);
    out.memberCount = optNum(raw.memberCount);
    out.recruitment = isFaceRecruitment(raw.recruitment) ? raw.recruitment : null;
    out.answering = typeof raw.answering === 'boolean' ? raw.answering : null;
    out.openings = Array.isArray(raw.openings)
        ? raw.openings.filter((o): o is Record<string, unknown> => isRecord(o) && typeof o.id === 'string' && typeof o.title === 'string')
            .map((o): DoorOpening => ({ id: str(o.id), title: str(o.title), department: str(o.department), readerLabel: typeof o.readerLabel === 'string' && o.readerLabel.trim() ? o.readerLabel.trim() : null }))
        : [];
    out.generalApply = raw.generalApply === true;
    // Exactly the three keys a stranger may read: whatever else a row carries is not kept.
    out.events = Array.isArray(raw.events)
        ? raw.events.filter((e): e is Record<string, unknown> => isRecord(e) && typeof e.title === 'string' && e.title.trim() !== ''
            && typeof e.startsAt === 'string' && Number.isFinite(Date.parse(e.startsAt)))
            .map((e): PublicEventRow => ({ title: str(e.title), startsAt: str(e.startsAt), placeLabel: typeof e.placeLabel === 'string' && e.placeLabel.trim() ? e.placeLabel : null }))
        : [];
    if (isRecord(raw.stats)) {
        const s = raw.stats;
        out.stats = {
            medianPickupMinutes: optNum(s.medianPickupMinutes),
            totalCompleted: optNum(s.totalCompleted) ?? 0,
            avgRatingTimes10: optNum(s.avgRatingTimes10) ?? 0,
            last30Completed: optNum(s.last30Completed) ?? 0,
        };
    }
    if (Array.isArray(raw.services)) {
        out.services = raw.services.filter((s): s is Record<string, unknown> => isRecord(s) && typeof s.name === 'string')
            .map((s): DoorService => ({ name: str(s.name), icon: str(s.icon), description: str(s.description) }));
    }
    if (Array.isArray(raw.testimonials)) {
        out.testimonials = raw.testimonials.filter((t): t is Record<string, unknown> => isRecord(t) && typeof t.id === 'string' && typeof t.quote === 'string')
            .map((t): DoorTestimonial => ({ id: str(t.id), rating: optNum(t.rating) ?? 0, quote: str(t.quote), serviceType: str(t.serviceType), ratedAt: str(t.ratedAt) }));
    }
    return out;
}

/** The OFF projection from nothing but the boot branding — what the door wears when the server has not answered. */
export const offProjection = (org: { name: string; iconUrl: string }): DoorPayload => ({
    enabled: false, org: { name: org.name, iconUrl: org.iconUrl }, motto: '', notices: [],
});

/** The notices the payload carries, under either key. */
export const doorNotices = (p: DoorPayload): Announcement[] => p.notices ?? p.announcements ?? [];

// ── What the purpose governs ─────────────────────────────────────

/** SERVICES, WHAT CLIENTS SAY and the answering chip render only where the org answers work. */
export const purposeAnswersWork = (p: PublicPurpose | undefined): boolean => p === 'client_services' || p === 'both';
/** OPENINGS renders only where the org recruits. */
export const purposeRecruits = (p: PublicPurpose | undefined): boolean => p === 'recruiting' || p === 'both';

// ── The answering word (a word, never a number) ────────────

export interface AnsweringChip { label: string; tone: 'ok' | 'neutral'; pulse: boolean }

/**
 * `true` ⇒ ANSWERING NOW (ok, the one pulse); `false` ⇒ NOBODY ON DUTY RIGHT NOW (mute, no
 * pulse); `null` ⇒ no chip (the org does not run shifts, or does not answer work).
 */
export function answeringChip(answering: boolean | null | undefined): AnsweringChip | null {
    if (answering === true) return { label: 'Answering now', tone: 'ok', pulse: true };
    if (answering === false) return { label: 'Nobody on duty right now', tone: 'neutral', pulse: false };
    return null;
}

// ── The sign-in card's copy ──

/**
 * What the card's words describe: the ORG — its own switch, its purpose, and whether it has
 * anything to apply for — never the layout a route forced. `/login` on a published org keeps
 * the ON copy; a failed sign-in collapses the layout, not the sentence; and a recruiting door
 * with no open postings does not invite an application the page shows no way into.
 */
export interface SignInCopyOf {
    /** The org's page switch, as the projection says it. */
    enabled: boolean;
    purpose?: PublicPurpose;
    /** Whether OPENINGS is on the page — the org recruits AND has an Open posting. */
    hasOpenings?: boolean;
}

/** The copy mode the card takes from the org: `on` when its page is published, whatever the shell was forced to. */
export const signInCopyMode = (enabled: boolean): DoorMode => (enabled ? 'on' : 'off');

const CLIENTS_FILE = 'Clients sign in to file and track a request';
const MEMBERS_DECK = 'Members sign in to reach the ops deck.';

/**
 * The private page's sentence is v15's sign-in card, word for word. Anyone may sign in: a first sign-in joins the org as
 * a client, so the card never says it is only for people already inside, and a visitor who reached this page already
 * holds its link.
 */
const PRIVATE_SIGN_IN = 'Sign in with Discord to submit a service request, join the org, or access restricted areas.';

/** Body copy: the canvas's ON sentence, with the door's purpose (and its openings) deciding who it addresses. */
export function signInBody({ enabled, purpose, hasOpenings = false }: SignInCopyOf): string {
    if (!enabled) return PRIVATE_SIGN_IN;
    switch (purpose) {
        case 'recruiting': return hasOpenings ? `Sign in to apply for an opening. ${MEMBERS_DECK}` : MEMBERS_DECK;
        case 'presence': return MEMBERS_DECK;
        case 'both': return hasOpenings ? `${CLIENTS_FILE}, or to apply for an opening. ${MEMBERS_DECK}` : `${CLIENTS_FILE}. ${MEMBERS_DECK}`;
        case 'client_services':
        default: return `${CLIENTS_FILE}. ${MEMBERS_DECK}`;
    }
}

/** Foot copy under the button: the first-timer line, whether the org's page is on or private (the visitor is already here). */
export function signInFoot(): string {
    return 'First time here? After Discord you’ll link your RSI handle. Takes about a minute.';
}

export const SIGN_IN_LABEL = 'Continue with Discord';
export const SIGN_IN_RETRY_LABEL = 'Try again';
export const AUTH_ERROR_EYEBROW = 'Login failed';
export const POWERED_BY = 'Powered by My RSI Org';
export const PREVIEW_STRIP = 'Preview · what a visitor sees';

// ── The four refusals ──────────────────

export type RefusalKind = 'banned' | 'org_offline' | 'not_a_member' | 'org_unlisted';

export interface RefusalCopy {
    /** The eyebrow — 17h's refusal name. */
    name: string;
    /** The headline under it (pass-1i: a 19px title over the body). BANNED's is Bans' own. */
    title: string;
    tone: 'risk' | 'warn' | 'info' | 'neutral';
    icon: string;
    what: string;
    do: string;
    who: string;
}

/**
 * 17h's rows, with one correction: the BANNED rows promise only what the wrapped notice
 * carries — a reason and a duration, one appeal — and never a date, an officer, or a deletion
 * the app does not offer. The canvas's parentheticals on `who` are design notes, not copy.
 */
export const REFUSALS: Readonly<Record<RefusalKind, RefusalCopy>> = {
    banned: {
        name: 'Banned', title: 'Access Revoked', tone: 'risk', icon: 'fa-ban',
        what: 'This org has locked you out, with a reason and for how long.',
        do: 'Read it, or appeal once.',
        who: 'The org that decided it.',
    },
    org_offline: {
        name: 'Org offline', title: 'This org is switched off', tone: 'warn', icon: 'fa-plug-circle-xmark',
        what: 'This org’s MyRSI is switched off.',
        do: 'Nothing here. Come back, or reach them wherever you normally do.',
        who: 'Someone with the Admin role.',
    },
    not_a_member: {
        name: 'Not a member', title: 'This org has no record of you', tone: 'info', icon: 'fa-user-xmark',
        what: 'You signed in, and this org has no record of you, which is not a failure.',
        do: 'Apply if they are recruiting, or file a job as a client.',
        who: 'A recruiter at that org.',
    },
    org_unlisted: {
        name: 'Org unlisted', title: 'This org keeps its page private', tone: 'neutral', icon: 'fa-eye-slash',
        what: 'This org is private by its own choice, so there is no public page to read.',
        do: 'Sign in if you belong here, or ask them for a link directly.',
        who: 'Nobody, and that is the point. It is a decision, not a fault.',
    },
};

// ── AT A GLANCE formatting ────────────────────────────────────────────────────

/**
 * `—` when the server has no honest number (under five samples); otherwise the ONE short
 * spelling the client home also draws (`lib/clientThread.ts formatPickupMinutes`: `6 min`,
 * `1 h 30 min`, `2 h 5 min`) — so a visitor reads the same number before and after sign-in,
 * never a rounded `2h` here against `1 H 30 MIN` there.
 */
export const formatPickup = (minutes: number | null | undefined): string => formatPickupMinutes(minutes) ?? '·';

/** x.x from the tenths integer the stats RPC returns; `—` with no ratings. */
export function formatRating(times10: number | null | undefined): string {
    if (typeof times10 !== 'number' || !Number.isFinite(times10) || times10 <= 0) return '·';
    return (times10 / 10).toFixed(1);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const pad2 = (n: number): string => String(n).padStart(2, '0');

/**
 * WHAT CLIENTS SAY's attribution date as the canvas draws it — `09 Sep 2955`, the mono label
 * uppercases it — from the `YYYY-MM-DD` the projection sends. A date-only string is read as the
 * calendar day it names (no zone shift); a full timestamp falls back to the viewer's local day;
 * anything unreadable is '' and the attribution drops its date.
 */
export function formatRatedAt(iso: string | null | undefined): string {
    if (typeof iso !== 'string' || iso === '') return '';
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    if (day) {
        const [, y, m, d] = day;
        const month = MONTHS[Number(m) - 1];
        return month && Number(d) >= 1 && Number(d) <= 31 ? `${d} ${month} ${y}` : '';
    }
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    const date = new Date(t);
    return `${pad2(date.getDate())} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

// ── The arrival door ────────────────────────────────────────────────────

/** A visitor who reached the org's address with `?from=directory` came through the directory; anyone else, the page. */
export function arrivalDoorFor(search: string): ArrivalDoor {
    try {
        return new URLSearchParams(search).get('from') === 'directory' ? 'directory' : 'public_page';
    } catch {
        return 'public_page';
    }
}

/**
 * Which door a sign-in from this page may attribute the first request to — or null, meaning
 * stash nothing and let the server write its default (`client_home`).
 *   - `/login` (the internal bypass) is not a door anyone READ, so it never stashes;
 *   - `?from=directory` names the directory: the address says which door they came through;
 *   - otherwise `public_page` only when the org's page is ON — a visitor who signed in at the
 *     OFF card of a private org did not come through a public page, so nothing is stashed.
 * The org's switch decides, not the layout: a failed sign-in draws the ON page as the OFF
 * shape, and its retry is still the page's own control.
 */
export function stashableDoor(input: { arrived: ArrivalDoor; enabled: boolean; forceOff: boolean }): ArrivalDoor | null {
    if (input.forceOff) return null;
    if (input.arrived === 'directory') return 'directory';
    return input.enabled ? 'public_page' : null;
}

/**
 * Stash the door before `login()` — sessionStorage survives the Discord round trip in the same
 * tab, and the client home's first `createRequest` sends it once, then removes it. A blocked
 * store (private mode, cleared site data) is not a reason to stop the sign-in.
 */
export function stashArrivalDoor(door: ArrivalDoor): void {
    try {
        window.sessionStorage.setItem(ARRIVAL_DOOR_KEY, door);
    } catch {
        // storage refused: the request will attribute as client_home, which is the server's default
    }
}
