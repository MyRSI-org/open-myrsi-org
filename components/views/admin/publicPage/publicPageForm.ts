import {
    PUBLIC_PAGE_PURPOSES,
    PUBLIC_PAGE_TAG_MAX,
    PUBLIC_PAGE_TAG_LENGTH_MAX,
    PUBLIC_PAGE_FOUNDED_MIN,
    PUBLIC_PAGE_FOUNDED_MAX,
    publicPurposeAnswersWork,
} from '../../../../types';
import type { PublicPageConfig, PublicPagePurpose } from '../../../../types';

// =============================================================================
// The public page tab's form substrate. Pure helpers, no React: the tab and its tests share
// one reading of the config. The purpose words and the caps are the SERVER's (types.ts,
// beside the validator), so the field can never accept what the save refuses.
// =============================================================================

export type { PublicPagePurpose };

/** The front door has a purpose the org picks. No mode is a plan tier. */
export const PURPOSES: readonly PublicPagePurpose[] = PUBLIC_PAGE_PURPOSES;

/** The four purposes, each its mono label alone (no sentence under a choice). */
export const PURPOSE_CARDS: ReadonlyArray<{ value: PublicPagePurpose; label: string }> = [
    { value: 'client_services', label: 'CLIENT SERVICES' },
    { value: 'recruiting', label: 'RECRUITING' },
    { value: 'both', label: 'BOTH' },
    { value: 'presence', label: 'PRESENCE ONLY' },
];

/** The purposes that answer work: the referral switch and the answering chip are theirs. */
export const answersWork = (purpose: PublicPagePurpose): boolean => publicPurposeAnswersWork(purpose);

export const MAX_TAGS = PUBLIC_PAGE_TAG_MAX;
export const MAX_TAG_LENGTH = PUBLIC_PAGE_TAG_LENGTH_MAX;
export const MIN_FOUNDED = PUBLIC_PAGE_FOUNDED_MIN;
export const MAX_FOUNDED = PUBLIC_PAGE_FOUNDED_MAX;
export const MAX_TESTIMONIALS = 6;
export const MAX_MOTTO = 120;

/**
 * `PublicPageConfig` (types.ts) is the server's type and gains the five new fields in the
 * same turn; the intersection keeps this module honest whether it lands before or after.
 */
export type PublicPageDraft = PublicPageConfig & {
    listed: boolean;
    purpose: PublicPagePurpose;
    referral: boolean;
    tags: string[];
    founded: number | null;
};

const HTML_TAG_RE = /<[^>]*>/g;

/** One tag as the server will keep it: no markup, single-spaced, at most 24 characters. Empty when nothing survives. */
export const cleanTag = (raw: unknown): string =>
    typeof raw === 'string' ? raw.replace(HTML_TAG_RE, '').replace(/\s+/g, ' ').trim().slice(0, MAX_TAG_LENGTH) : '';

/** The tag list the server will keep: cleaned, deduped without regard to case, capped at six. */
export function normaliseTags(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
        const tag = cleanTag(item);
        if (!tag) continue;
        const key = tag.toUpperCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(tag);
        if (out.length >= MAX_TAGS) break;
    }
    return out;
}

/** A founded year in the 2900–3100 window, or null for "not said". */
export function normaliseFounded(raw: unknown): number | null {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n < MIN_FOUNDED || n > MAX_FOUNDED) return null;
    return n;
}

export const isPurpose = (raw: unknown): raw is PublicPagePurpose =>
    typeof raw === 'string' && (PURPOSES as readonly string[]).includes(raw);

/**
 * The server's config as the tab edits it. `enabled` and `listed` are read each as stored,
 * exactly: two decisions.
 */
export function normaliseConfig(raw: PublicPageConfig): PublicPageDraft {
    const r = raw as Partial<PublicPageDraft>;
    return {
        enabled: r.enabled === true,
        listed: r.listed === true,
        purpose: isPurpose(r.purpose) ? r.purpose : 'client_services',
        referral: r.referral === true,
        tags: normaliseTags(r.tags),
        founded: normaliseFounded(r.founded),
        motto: typeof r.motto === 'string' ? r.motto : '',
        blurb: typeof r.blurb === 'string' ? r.blurb : '',
        heroImageUrl: typeof r.heroImageUrl === 'string' ? r.heroImageUrl : '',
        profileImageUrl: typeof r.profileImageUrl === 'string' ? r.profileImageUrl : '',
        modules: {
            stats: r.modules?.stats === true,
            testimonials: r.modules?.testimonials === true,
            services: r.modules?.services === true,
            links: r.modules?.links === true,
        },
        links: Array.isArray(r.links) ? r.links.map((l) => ({ ...l })) : [],
        featuredTestimonialIds: Array.isArray(r.featuredTestimonialIds) ? [...r.featuredTestimonialIds] : [],
    };
}

/**
 * The fields the cards save: the page's own. The two switches and referral are Settings that write on their own; the identity
 * (tags, founded, tagline, About, banner, links) is Branding › Identity's, never saved from here.
 */
export const SAVED_FIELDS = ['purpose', 'modules', 'featuredTestimonialIds'] as const;
export type SavedField = typeof SAVED_FIELDS[number];

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The saved fields the draft changes, across every card. */
export function unsavedFields(draft: PublicPageDraft, saved: PublicPageDraft): SavedField[] {
    return SAVED_FIELDS.filter((field) => !same(draft[field], saved[field]));
}

// -----------------------------------------------------------------------------
// The cards. One card is one concern: each Panel in the tab owns a slice of the saved fields,
// counts its own unsaved edits and saves them itself.
// -----------------------------------------------------------------------------

export const CARD_KEYS = ['purpose', 'modules', 'testimonials'] as const;
export type CardKey = typeof CARD_KEYS[number];

/** The saved fields each card owns. Every saved field belongs to exactly one card. */
export const CARD_FIELDS: Record<CardKey, readonly SavedField[]> = {
    purpose: ['purpose'],
    modules: ['modules'],
    testimonials: ['featuredTestimonialIds'],
};

/** The card's own unsaved fields — its footer's count, never the page's. */
export function unsavedInCard(card: CardKey, draft: PublicPageDraft, saved: PublicPageDraft): SavedField[] {
    return CARD_FIELDS[card].filter((field) => !same(draft[field], saved[field]));
}

/**
 * What a card's Save sends: ONLY this card's fields (the server merges the page's own keys and keeps the rest as stored). Another
 * card's half-typed edit never rides along, and nothing of the identity's is ever sent from here.
 */
export function cardPayload(card: CardKey, draft: PublicPageDraft): Partial<PublicPageConfig> {
    const next: Record<string, unknown> = {};
    for (const field of CARD_FIELDS[card]) next[field] = draft[field];
    return next as Partial<PublicPageConfig>;
}

/** A switch's write: ONLY the flipped switch. The page off leaves the listing as it is. */
export function switchPayload(patch: Partial<Pick<PublicPageConfig, 'enabled' | 'listed' | 'referral'>>): Partial<PublicPageConfig> {
    return { ...patch };
}

/**
 * The draft with the fields the admin has touched kept and everything else taken from the
 * server: what survives a `settings_update` (another admin's save, or this tab's own switch
 * write) landing under a half-edited form.
 */
export function mergeServerConfig(draft: PublicPageDraft, server: PublicPageDraft, dirty: ReadonlySet<SavedField>): PublicPageDraft {
    const next: PublicPageDraft = { ...server };
    for (const field of dirty) (next as Record<SavedField, unknown>)[field] = draft[field];
    return next;
}

/** The first thing wrong with a card's payload, in words, or null. Mirrors the server's allowlist so a refused save is rare. */
export function validateDraft(payload: Partial<PublicPageDraft>): string | null {
    if (payload.purpose !== undefined && !isPurpose(payload.purpose)) return 'Pick one of the four purposes.';
    if (payload.featuredTestimonialIds !== undefined && payload.featuredTestimonialIds.length > MAX_TESTIMONIALS) return `At most ${MAX_TESTIMONIALS} featured testimonials are allowed.`;
    return null;
}

/** The first `max` characters with an ellipsis; the whole string when it fits. */
export const truncate = (s: string, max: number): string => (s.length > max ? s.slice(0, max) + '…' : s);


/** The list with `idx` and its neighbour in `dir` swapped; the same list when there is no neighbour. */
export function moveItem<T>(list: T[], idx: number, dir: -1 | 1): T[] {
    const target = idx + dir;
    if (idx < 0 || idx >= list.length || target < 0 || target >= list.length) return list;
    const next = [...list];
    [next[idx], next[target]] = [next[target], next[idx]];
    return next;
}

// -----------------------------------------------------------------------------
// The switches' consequences: the bare tab says each in ONE sentence, in the confirm.
// -----------------------------------------------------------------------------

/**
 * The page switch's consequence, in words (the kit's words-only form): strangers are uncountable, so the one sentence names
 * the audience and what it gains (or, flipping off, loses), in the switch's own description and in the confirm.
 */
export const PUBLISH_AUDIENCE = { audience: 'Anyone with the address', gains: 'this page, exactly as previewed' } as const;

/** The Listed switch's: the card strangers find on the open web, page on or off. */
export const LISTED_AUDIENCE = { audience: 'Anyone on the web', gains: 'your card on the open web' } as const;

/** The referral switch's: one line on the form of a client who arrives while nobody is on duty. No colour, no directory. */
export const REFERRAL_AUDIENCE = { audience: 'A client who arrives while nobody is on duty', gains: 'the line Find an org answering now' } as const;
