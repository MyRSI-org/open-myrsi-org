import { THE_ORG_ID } from '../installation.js';
import { supabase, handleSupabaseError } from './common.js';
import { getPublicSettings, publicPageCacheKey, PUBLIC_PAGE_CACHE_TTL_MS } from './system.js';
import { cleanTags, identityOf, pageLinksOf } from '../brandIdentity.js';
import { getPublicEventsForOrg } from './eventsPublic.js';
import { publicPageGeneration, publicPageFeaturedKey } from './publicCaches.js';
import { getDutyReading } from './duty.js';
import { dutyModeOf } from '../duty.js';
import { cache } from '../cache.js';
import { opaqueId } from '../publicId.js';
import { isPublicAdvertise, PUBLIC_ADVERTISE } from '../vacancies.js';
import { VACANCY_READER_LABEL_MAX } from '../peopleOps.js';
import { escapeLikePattern } from '../pgrest.js';
import { tryParseTiptapJson, tiptapJsonToSafeHtmlForRead, isEmptyTiptapDoc } from '../tiptapValidate.js';
import type { Tables } from './rows.js';
import { log as baseLog } from '../log.js';
import {
    ServiceRequestStatus,
    DEFAULT_PUBLIC_PAGE_PURPOSE,
    PUBLIC_PAGE_PURPOSES,
    PUBLIC_PAGE_FOUNDED_MIN,
    PUBLIC_PAGE_FOUNDED_MAX,
    publicPurposeAnswersWork,
    publicPurposeRecruits,
} from '../../types.js';
import type {
    AnnouncementType,
    DutyMode,
    OrgFace,
    PublicPageConfig,
    PublicPageNotice,
    PublicPageOffProjection,
    PublicPageOpening,
    PublicPageProjection,
    PublicPagePurpose,
    PublicPageResponse,
    PublicPageService,
    PublicPageStats,
} from '../../types.js';

const log = baseLog.child({ module: 'lib.db.public' });

// Rows as selected from service_requests for the public/admin testimonial paths.
type TestimonialRow = Pick<
    Tables<'service_requests'>,
    'id' | 'client_rating' | 'client_feedback' | 'service_type' | 'updated_at'
>;
type ServiceTypeRow = Pick<
    Tables<'service_types'>,
    'name' | 'icon' | 'description'
>;
// `audience` is selected for the belt-and-braces re-filter below, never mapped out.
type NoticeRow = Pick<
    Tables<'announcements'>,
    'id' | 'title' | 'body' | 'type' | 'audience' | 'publish_date' | 'expiry_date'
>;
// `closes_at` and the position's `advertise` are selected for pickPublicOpenings' re-filter, never mapped out.
type OpeningRow = Partial<Pick<Tables<'hr_job_postings'>, 'id' | 'title' | 'department' | 'closes_at' | 'reader_label'>> & {
    position?: { advertise?: unknown } | null;
};
type PickupRow = Pick<Tables<'service_requests'>, 'created_at' | 'accepted_at'>;

// ---------------------------------------------------------------------------
// The front door is UNAUTHENTICATED, so every list here is bounded and ordered
// — an anonymous visitor must never be able to force a scan.
// ---------------------------------------------------------------------------
/** The 'Login Screen' notices the door shows: a handful in practice; ordered newest-first so the cap trims the oldest. */
const PUBLIC_NOTICE_LIMIT = 50;
/** The openings list on a recruiting door — the newest twelve open postings. */
export const PUBLIC_OPENINGS_LIMIT = 12;
/** Completed requests accepted in the last 90 days, newest 500. */
export const PICKUP_WINDOW_DAYS = 90;
export const PICKUP_SAMPLE_LIMIT = 500;
/** Under this many samples the median is an honest null, never a number from three jobs. */
export const PICKUP_MIN_SAMPLES = 5;

const LOGIN_SCREEN_AUDIENCE = 'Login Screen';

type PublicOrgRow = Pick<Tables<'organizations'>, 'id' | 'subscription_status' | 'suspended_at' | 'member_count'>;

/** One organisation: whatever short name the page sent, it is this one. */
async function resolveSlugToOrg(slug: string): Promise<{ id: string; memberCount: number | null } | null> {
    if (!slug || typeof slug !== 'string') return null;
    const { data } = await supabase
        .from('organizations')
        .select('id, subscription_status, suspended_at, member_count')
        .eq('id', THE_ORG_ID)
        .maybeSingle();
    return publicOrgOf(data);
}

/** The same row by the org's id, for a caller whose request context already resolved the Host to it (the tenant document). */
async function resolveOrgById(organizationId: string): Promise<{ id: string; memberCount: number | null } | null> {
    if (!organizationId) throw new Error('resolveOrgById: organizationId is required');
    const { data } = await supabase
        .from('organizations')
        .select('id, subscription_status, suspended_at, member_count')
        .eq('id', organizationId)
        .maybeSingle();
    return publicOrgOf(data);
}

function publicOrgOf(data: PublicOrgRow | null): { id: string; memberCount: number | null } | null {
    if (!data) return null;
    // Operator suspension (suspended_at) hides the public page like the legacy statuses.
    if (data.suspended_at != null) return null;
    if (data.subscription_status === 'suspended' || data.subscription_status === 'deleted') return null;
    return {
        id: data.id,
        // The cached seat count (organizations.member_count) — null when it has never been computed.
        memberCount: typeof data.member_count === 'number' && Number.isFinite(data.member_count) ? data.member_count : null,
    };
}

/** The stored purpose, read defensively: a legacy config has none, an unknown word reads as the default. */
function purposeOf(cfg: PublicPageConfig): PublicPagePurpose {
    const raw = cfg.purpose;
    return typeof raw === 'string' && (PUBLIC_PAGE_PURPOSES as readonly string[]).includes(raw)
        ? raw as PublicPagePurpose
        : DEFAULT_PUBLIC_PAGE_PURPOSE;
}

/** The stored tags, re-bounded on read (12 of 40, the focus-area rule) so a hand-edited row can never widen the wire. */
function tagsOf(cfg: PublicPageConfig): string[] {
    return cleanTags(cfg.tags).tags;
}

function foundedOf(cfg: PublicPageConfig): number | null {
    const raw = cfg.founded;
    return typeof raw === 'number' && Number.isInteger(raw) && raw >= PUBLIC_PAGE_FOUNDED_MIN && raw <= PUBLIC_PAGE_FOUNDED_MAX ? raw : null;
}

/**
 * THE public projection of an org's front door.
 *
 *   null                     — the org is unresolvable, suspended or deleted (as before);
 *   the OFF projection       — the page is off: the name, mark, motto and notices, nothing else (no image link)
 *                              (the off door still wears the shell and
 *                              explains itself); the full projection —
 *                              the page is on, OR `preview` is set.
 *
 * `preview` is the admin's preview-before-enable: the SAME function, no second code path, so what
 * the admin sees is provably what leaves the server once the switch is on. In a preview `enabled`
 * reads true — it is the projection of the page AS PUBLISHED; the real switch state is the
 * config's, which the tab already holds. The caller (api/query.ts `public-preview`) gates it on
 * `admin:config:branding`; the anonymous reader (api/public.ts) never passes it.
 *
 * Every field is computed here from explicit columns; never the settings blob as stored. Nothing
 * about a member, a client, a duty COUNT or a note leaves: `answering` is a word.
 */
export async function getPublicPageData(slug: string, opts: { preview?: boolean } = {}): Promise<PublicPageResponse | null> {
    const resolved = await getPublicPageBySlug(slug, opts);
    return resolved ? resolved.page : null;
}

/**
 * getPublicPageData with the org id beside it — SERVER-INTERNAL, for the caller that keys a
 * cache by org (the cached loader below, api/public.ts). The id never rides the projection.
 */
export async function getPublicPageBySlug(slug: string, opts: { preview?: boolean } = {}, seen?: PublicPageSeen): Promise<{ orgId: string; page: PublicPageResponse } | null> {
    const org = await resolveSlugToOrg(slug);
    if (!org) return null;
    const page = await buildPublicPage(org, opts, undefined, seen);
    return { orgId: org.id, page };
}

/** SERVER-INTERNAL: what a build read that the projection does not carry. Filled by buildPublicPage; never on the wire. */
interface PublicPageSeen {
    /** The featured testimonial ids as stored (none when the blob names none), read in the build's own settings read. */
    featured?: string[];
}

/** The featured ids as the testimonials resource has always read them: the stored list, else none. */
export function featuredTestimonialIdsOf(cfg: Pick<PublicPageConfig, 'featuredTestimonialIds'> | null | undefined): string[] {
    return Array.isArray(cfg?.featuredTestimonialIds) ? [...cfg.featuredTestimonialIds] : [];
}

/** The slug → org id the cached loader resolved, so a hot request never touches the DB to find its cache key. */
const PUBLIC_PAGE_ORG_TTL_MS = 5 * 60_000;
export const publicPageOrgKey = (slug: string) => `public_page_org:${slug.toLowerCase()}`;

/**
 * THE cached anonymous projection: the ONE loader every unauthenticated path reads —
 * `api/public.ts` (`resource=page` and the three lazy resources' gate) AND the SSR
 * injection in `api/index.ts` — so a stranger's GET / costs the same as a cache hit and
 * never rebuilds the projection per render. Two entries, one hot path.
 *   - `public_page_org:<slug>` — the org id the slug resolved (PUBLIC_PAGE_ORG_TTL_MS);
 *   - `public_page:<orgId>`; the projection itself (PUBLIC_PAGE_CACHE_TTL_MS), keyed by
 *     ORG so `updatePublicPageConfig`'s invalidate hits it on every save. The TTL bounds
 *     staleness of what the projection COMPUTES (the answering word, notices, stats) —
 *     accepted, ≤ TTL.
 * Null ⇒ not found (an unresolvable / suspended org) — never cached, so a lift shows up on the next request; a suspension
 * lands within the projection TTL. The OFF projection is a hit, not a miss. `preview: true` NEVER passes through here — the
 * admin's preview is `getPublicPageData(slug, { preview: true })`, uncached by construction. `organizationId`: the org the
 * caller's request context already resolved this host to (lib/context.ts). The slug is then not looked up again: the org's
 * row (the suspension, the seat count) is read by id beside the projection's settings.
 */
export async function getPublicPageCached(slug: string, organizationId?: string): Promise<{ orgId: string; page: PublicPageResponse; featured?: string[] } | null> {
    if (!slug || typeof slug !== 'string') return null;
    const knownOrgId = organizationId ?? cache.get<string>(publicPageOrgKey(slug));
    if (knownOrgId) {
        const hit = cache.get<PublicPageResponse>(publicPageCacheKey(knownOrgId));
        if (hit) return { orgId: knownOrgId, page: hit, featured: cache.get<string[]>(publicPageFeaturedKey(knownOrgId)) };
    }
    // A drop that lands while this build runs (invalidatePublicPage: an event write, Operations off) moves the generation: the
    // build is served to this caller but not cached, so it never puts back what the drop took off the door.
    const generation = publicPageGeneration();
    const seen: PublicPageSeen = {};
    const resolved = organizationId ? await getPublicPageByOrg(organizationId, seen) : await getPublicPageBySlug(slug, {}, seen);
    if (!resolved) return null;
    cache.set(publicPageOrgKey(slug), resolved.orgId, PUBLIC_PAGE_ORG_TTL_MS);
    if (publicPageGeneration() === generation) {
        cache.set(publicPageCacheKey(resolved.orgId), resolved.page, PUBLIC_PAGE_CACHE_TTL_MS);
        // The featured ids this build read, held beside the projection under the same guard and TTL, and dropped with it
        // (invalidatePublicPage): a hit answers both from one build, a page held without them reads the settings as before.
        if (seen.featured) cache.set(publicPageFeaturedKey(resolved.orgId), seen.featured, PUBLIC_PAGE_CACHE_TTL_MS);
    }
    return { ...resolved, featured: seen.featured };
}

/** getPublicPageBySlug by the org's id, its row and its two settings keys read together. A refused org's settings go nowhere. */
async function getPublicPageByOrg(organizationId: string, seen?: PublicPageSeen): Promise<{ orgId: string; page: PublicPageResponse } | null> {
    const settings = getPublicSettings(organizationId);
    settings.catch(() => undefined); // read by buildPublicPage, or by nobody when the org refuses
    const org = await resolveOrgById(organizationId);
    if (!org) return null;
    return { orgId: org.id, page: await buildPublicPage(org, {}, settings, seen) };
}

/**
 * The face of the org's page: Branding's name, and the tagline, About and banner from the page's blob. The door
 * (buildPublicPage) and the org's own signed-in viewers (readOrgFace) read it through this one function, so the two never show
 * different faces. The tags are the door's alone (buildPublicPage adds them): Branding's audience map gives them to the page and
 * other orgs, never to clients (lib/brandIdentity.ts FIELD_AUDIENCES).
 */
function pageFaceOf(cfg: PublicPageConfig, orgName: string): { name: string; motto: string; blurb: string; blurbHtml: string; heroImageUrl: string } {
    // #14: Convert Tiptap-JSON blurb to safe HTML server-side. The walker
    // emits only allowlisted tags (p/h2/h3/ul/ol/li/strong/em/br/a) and
    // HTML-escapes all text — XSS-safe by construction. Anonymous client
    // mounts the HTML via dangerouslySetInnerHTML. An empty doc (cleared
    // editor saves `{doc:[paragraph]}`) is suppressed so the "About" card
    // is hidden by the client's `(blurb || blurbHtml)` truthy check.
    const rawBlurb = typeof cfg.blurb === 'string' ? cfg.blurb : '';
    const parsedBlurb = tryParseTiptapJson(rawBlurb);
    const blurbIsEmpty = parsedBlurb
        ? isEmptyTiptapDoc(parsedBlurb)
        : rawBlurb.trim().length === 0;
    // Read-path wrapper. buildPublicPage has no local catch — a throw here propagates
    // to api/public.ts's switch-level try, so the org's WHOLE public page (motto,
    // links, the stats/testimonials/services gating that all re-resolve through
    // `page`) would fail over one oversize About document, not just the card.
    const blurbHtml = parsedBlurb && !blurbIsEmpty
        ? tiptapJsonToSafeHtmlForRead(parsedBlurb, 'minimal',
            err => log.warn('public blurb refused by the walk budget', { err }))
        : '';
    return {
        name: orgName,
        motto: typeof cfg.motto === 'string' ? cfg.motto : '',
        // Plain-text blurb stays for legacy clients + accessibility fallback.
        // Empty string when the blurb is JSON (clients use blurbHtml instead)
        // or when the doc is empty.
        blurb: parsedBlurb || blurbIsEmpty ? '' : rawBlurb,
        blurbHtml,
        heroImageUrl: typeof cfg.heroImageUrl === 'string' ? cfg.heroImageUrl : '',
    };
}

/**
 * The org's face for its own signed-in viewers: the name, tagline and banner its public page draws (pageFaceOf) and
 * Branding's logo, whether or not the page is switched on, since that switch is about strangers. Never the About or the
 * tags: the client's pages draw neither, so the read does not send them. Org-public data only: the two settings blobs the
 * door reads. A failed read throws (the route answers 500).
 */
export async function readOrgFace(organizationId: string): Promise<OrgFace> {
    if (!organizationId) throw new Error('readOrgFace: organizationId is required');
    const settings = await getPublicSettings(organizationId);
    const cfg: PublicPageConfig = settings.publicPageConfig || { enabled: false, modules: { stats: false, testimonials: false, services: false, links: false }, links: [], featuredTestimonialIds: [] };
    const branding = settings.brandingConfig || {};
    const orgName = typeof branding.name === 'string' ? branding.name : '';
    const face = pageFaceOf(cfg, orgName);
    return { name: face.name, iconUrl: typeof branding.iconUrl === 'string' ? branding.iconUrl : '', motto: face.motto, heroImageUrl: face.heroImageUrl };
}

async function buildPublicPage(org: { id: string; memberCount: number | null }, opts: { preview?: boolean }, settingsRead = getPublicSettings(org.id), seen?: PublicPageSeen): Promise<PublicPageResponse> {
    const settings = await settingsRead;
    if (seen) seen.featured = featuredTestimonialIdsOf(settings.publicPageConfig);
    const cfg: PublicPageConfig = settings.publicPageConfig || { enabled: false, modules: { stats: false, testimonials: false, services: false, links: false }, links: [], featuredTestimonialIds: [] };
    if (seen) seen.featured = featuredTestimonialIdsOf(settings.publicPageConfig);
    const branding = settings.brandingConfig || {};

    const orgCard = {
        name: typeof branding.name === 'string' ? branding.name : '',
        iconUrl: typeof branding.iconUrl === 'string' ? branding.iconUrl : '',
    };
    const motto = typeof cfg.motto === 'string' ? cfg.motto : '';
    // Notices still publish with the page off — an org that has paused needs to say so
    // before somebody tries to sign in.
    const notices = await getPublicNoticesForOrg(org.id);

    const enabled = cfg.enabled === true;
    if (!enabled && opts.preview !== true) {
        const off: PublicPageOffProjection = { enabled: false, org: orgCard, motto, notices };
        return off;
    }

    // The page reads Branding alone (the name and logo from brandingConfig, the rest from this blob), never the profile;
    // other orgs read a copy of the same identity. The off door (the sign-in card) keeps the branding.
    const identity = identityOf(branding, cfg);
    const pageFace = pageFaceOf(cfg, orgCard.name);

    const modules = {
        stats: !!cfg.modules?.stats,
        testimonials: !!cfg.modules?.testimonials,
        services: !!cfg.modules?.services,
        links: !!cfg.modules?.links,
    };
    const purpose = purposeOf(cfg);
    const answersWork = publicPurposeAnswersWork(purpose);
    const recruits = publicPurposeRecruits(purpose);
    // The duty MODE from the brandingConfig this build already holds — the two-key
    // getPublicSettings read above — never getAllSettings of every row (the encrypted
    // Discord / radio / Gemini blobs included) on an anonymous path.
    const dutyMode = dutyModeOf(branding);

    // The three computed reads, only where the page shows them: the word about duty (the
    // chip is a claim about answering work), the openings, the published stats.
    const [answering, openings, stats, generalApply] = await Promise.all([
        answersWork ? getPublicAnsweringWord(org.id, dutyMode) : Promise.resolve<boolean | null>(null),
        recruits ? getPublicOpeningsForOrg(org.id) : Promise.resolve<PublicPageOpening[]>([]),
        modules.stats ? getPublicStatsForOrg(org.id) : Promise.resolve<PublicPageStats | null>(null),
        // The general path, offered only where the org recruits and its model takes one.
        recruits ? getPublicGeneralApply(org.id) : Promise.resolve(false),
    ]);
    // v16 Events EA: the open days (lib/db/events.ts: exact keys, Operations on, never a unit's; a failed read is []).
    const events = await getPublicEventsForOrg(org.id);
    // The preview is the visitor projection PLUS the rows its two lazy cards would fetch; those
    // resources answer 404 while the page is off, and an admin previewing an unpublished page
    // must still see the services and testimonials it would publish. The same two readers the
    // resources use (the anonymised testimonial rows, the active service types), gated by the
    // same module switches and the same purpose; never on the anonymous projection.
    const previewRows = opts.preview === true
        ? await Promise.all([
            modules.services && answersWork ? getPublicServicesForOrg(org.id) : Promise.resolve([]),
            modules.testimonials && answersWork ? getPublicFeaturedTestimonials(org.id, Array.isArray(cfg.featuredTestimonialIds) ? cfg.featuredTestimonialIds : []) : Promise.resolve([]),
        ])
        : null;

    const full: PublicPageProjection = {
        enabled: true,
        org: orgCard,
        motto: pageFace.motto,
        blurb: pageFace.blurb,
        blurbHtml: pageFace.blurbHtml,
        heroImageUrl: pageFace.heroImageUrl,
        modules,
        // The Elsewhere list: Discord, the RSI org page and the website first, then the more links; at most 10.
        links: pageLinksOf(identity),
        purpose,
        tags: tagsOf(cfg),
        founded: foundedOf(cfg),
        memberCount: org.memberCount,
        // Branding's recruiting; not said is no chip.
        recruitment: identity.recruiting,
        answering,
        openings,
        generalApply,
        events,
        stats,
        notices,
        // PREVIEW ONLY: the two policy bits and the lazy cards' rows. No visitor region draws
        // `listed` or `referral` — the tab reads its switches from the config it holds and the
        // client home reads referral from the authed bundle — so the anonymous wire omits them.
        // Computed as the switches mean them, so the preview shows what is true: listed — the
        // page's own Listed switch, exactly, whether or not the page is on
        //              Only where the purpose answers work; a recruiting door never
        //              hands a client on.
        ...(previewRows
            ? {
                listed: cfg.listed === true,
                referral: answersWork && cfg.referral === true,
                services: previewRows[0],
                testimonials: previewRows[1],
            }
            : {}),
    };
    return full;
}

/**
 * The answering WORD. Reduced to a boolean before it leaves the server. The MODE is the caller's,
 * from its own narrow settings read: with it in hand the reading selects nothing from `settings`,
 * and with the mode off the board is not read at all. null ⇒ no chip: duty mode off (an org with
 * duty off never claims to be answering).
 *           or the reading could not be taken (Law 02 — unknown is legitimate output, and
 *           "nobody on duty" is a claim the app did not observe).
 */
async function getPublicAnsweringWord(organizationId: string, mode: DutyMode): Promise<boolean | null> {
    if (mode === 'off') return null;
    const reading = await getDutyReading(organizationId, { mode });
    if (reading.mode === 'off' || reading.unknown) return null;
    return reading.onDutyCount > 0;
}

/**
 * The notices on the door: the org's 'Login Screen'-audience announcements that have not
 * expired, newest first — the same set the login screen shows, so the door and the sign-in
 * card never disagree. Explicit columns; the audience filter runs in the query and is
 * re-checked here (belt and braces on an unauthenticated read), but neither the audience
 * (the org's internal targeting) nor the author leaves the server.
 */
export async function getPublicNoticesForOrg(organizationId: string): Promise<PublicPageNotice[]> {
    if (!organizationId) throw new Error('getPublicNoticesForOrg: organizationId is required');
    const { data, error } = await supabase
        .from('announcements')
        .select('id, title, body, type, audience, publish_date, expiry_date')
        .eq('organization_id', organizationId)
        .contains('audience', [LOGIN_SCREEN_AUDIENCE])
        // `id` as the total-order tie-breaker: publish_date is date-precision.
        .order('publish_date', { ascending: false })
        .order('id', { ascending: false })
        .limit(PUBLIC_NOTICE_LIMIT);
    // Migration lag / a failed read ⇒ no notices, never a failed door (the page is the org's
    // front door; a notices fault must not take the sign-in card down with it).
    if (error) {
        log.warn('public notices read failed', { organizationId, code: error.code });
        return [];
    }
    const nowMs = Date.now();
    return ((data || []) as NoticeRow[])
        .filter((a) => Array.isArray(a.audience) && a.audience.includes(LOGIN_SCREEN_AUDIENCE))
        .filter((a) => !a.expiry_date || (Date.parse(a.expiry_date) || 0) > nowMs)
        .map((a) => ({
            id: a.id,
            title: a.title,
            body: a.body,
            type: a.type as unknown as AnnouncementType,
            publishDate: a.publish_date,
            ...(a.expiry_date ? { expiryDate: a.expiry_date } : {}),
        }));
}

/**
 * The door's allowlist, rebuilt field by field; exactly the opaque id, the title, the department and the
 * reader's label (5b; a position word, "Read by the recruiting officer", never a member's name; one
 * trimmed line of at most VACANCY_READER_LABEL_MAX, else none), never anything else a row carries. Belt
 * and braces with the read's own filters: a row whose position is not advertised externally, or whose
 * closing time has passed, is dropped here too. Exported so the rule is executed, not restated, by
 * tests.
 */
export function pickPublicOpenings(rows: readonly unknown[], nowMs: number): PublicPageOpening[] {
    const out: PublicPageOpening[] = [];
    for (const raw of rows) {
        const r = (raw ?? {}) as OpeningRow;
        if (typeof r.id !== 'string' || !isPublicAdvertise(r.position?.advertise)) continue;
        if (r.closes_at && !(Date.parse(r.closes_at) > nowMs)) continue;
        const label = typeof r.reader_label === 'string' ? r.reader_label.trim() : '';
        out.push({
            id: opaqueId(r.id),
            title: typeof r.title === 'string' ? r.title : '',
            department: typeof r.department === 'string' ? r.department : '',
            readerLabel: label.length > 0 && Array.from(label).length <= VACANCY_READER_LABEL_MAX ? label : null,
        });
    }
    return out;
}

/**
 * Whether the door offers "Apply without an opening" — the org's openings model takes general applications. One word
 * from `hr_settings`, never the row; an org with no row reads the column default (named only), and a failed read
 * offers nothing (the door stays up).
 */
export async function getPublicGeneralApply(organizationId: string): Promise<boolean> {
    if (!organizationId) throw new Error('getPublicGeneralApply: organizationId is required');
    const { data, error } = await supabase.from('hr_settings').select('openings_model').eq('organization_id', organizationId).maybeSingle();
    if (error) {
        log.warn('public general-apply read failed', { organizationId, code: error.code });
        return false;
    }
    const model = (data as { openings_model?: unknown } | null)?.openings_model;
    return model === 'named_and_general' || model === 'general';
}

/**
 * `public_openings`: the openings a recruiting door lists — the org's OPEN vacancies taking
 * applications (not by nomination) whose position is advertised externally or both and that have
 * not closed, newest PUBLIC_OPENINGS_LIMIT, through pickPublicOpenings (ids opaque: the internal
 * posting id never leaves; the apply action after sign-in resolves its own). Never the
 * description, requirements, seats or the poster: a stranger reads that there is a role, not the
 * org's internal brief for it. A legacy vacancy naming no position is advertised nowhere.
 */
export async function getPublicOpeningsForOrg(organizationId: string): Promise<PublicPageOpening[]> {
    if (!organizationId) throw new Error('getPublicOpeningsForOrg: organizationId is required');
    const nowMs = Date.now();
    const { data, error } = await supabase
        .from('hr_job_postings')
        .select('id, title, department, closes_at, reader_label, position:personnel_positions!inner(advertise)')
        .eq('organization_id', organizationId)
        .eq('status', 'Open')
        .eq('mode', 'open')
        .in('position.advertise', [...PUBLIC_ADVERTISE])
        .or(`closes_at.is.null,closes_at.gt.${new Date(nowMs).toISOString()}`)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(PUBLIC_OPENINGS_LIMIT);
    if (error) {
        log.warn('public openings read failed', { organizationId, code: error.code });
        return [];
    }
    return pickPublicOpenings(data || [], nowMs);
}

/**
 * The median of a sample, in the units given: the middle value, or the mean of the middle two
 * for an even count. Exported so the rule is executed, not restated, by tests.
 */
export function medianOf(samples: readonly number[]): number | null {
    if (samples.length === 0) return null;
    const sorted = [...samples].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The median pickup in minutes; accepted_at − created_at over the org's COMPLETED requests
 * (status Success) accepted in the last PICKUP_WINDOW_DAYS, newest PICKUP_SAMPLE_LIMIT,
 * computed here. The clock starts at filing (created_at), so triaging late makes the
 * number worse instead of resetting it. Rows without accepted_at are not samples; fewer
 * than PICKUP_MIN_SAMPLES ⇒ null. Whole minutes, never negative.
 */
export async function getMedianPickupMinutes(organizationId: string): Promise<number | null> {
    if (!organizationId) throw new Error('getMedianPickupMinutes: organizationId is required');
    const since = new Date(Date.now() - PICKUP_WINDOW_DAYS * 86_400_000).toISOString();
    const { data, error } = await supabase
        .from('service_requests')
        .select('created_at, accepted_at')
        .eq('organization_id', organizationId)
        .eq('status', ServiceRequestStatus.Success)
        .not('accepted_at', 'is', null)
        .gte('accepted_at', since)
        .order('accepted_at', { ascending: false })
        .limit(PICKUP_SAMPLE_LIMIT);
    if (error) {
        log.warn('median pickup read failed', { organizationId, code: error.code });
        return null;
    }
    const samples: number[] = [];
    for (const row of (data || []) as PickupRow[]) {
        if (!row.accepted_at || !row.created_at) continue;
        const filed = Date.parse(row.created_at);
        const accepted = Date.parse(row.accepted_at);
        if (!Number.isFinite(filed) || !Number.isFinite(accepted)) continue;
        samples.push(Math.max(0, (accepted - filed) / 60_000));
    }
    if (samples.length < PICKUP_MIN_SAMPLES) return null;
    const median = medianOf(samples);
    return median === null ? null : Math.round(median);
}

export async function getPublicStatsForOrg(organizationId: string): Promise<PublicPageStats> {
    const [{ data, error }, medianPickupMinutes] = await Promise.all([
        supabase.rpc('public_stats_for_org', { org_id: organizationId }),
        getMedianPickupMinutes(organizationId),
    ]);
    if (error || !data || !data.length) {
        return { medianPickupMinutes, totalCompleted: 0, avgRatingTimes10: 0, last30Completed: 0 };
    }
    const row: Record<string, unknown> = data[0];
    return {
        medianPickupMinutes,
        totalCompleted: Number(row.total_completed) || 0,
        avgRatingTimes10: Number(row.avg_rating_times10) || 0,
        last30Completed: Number(row.last30_completed) || 0,
    };
}

// Returns only the admin-selected ids, in admin order, fully anonymized.
// Silently omits any id that no longer resolves or is no longer rated.
export async function getPublicFeaturedTestimonials(organizationId: string, featuredIds: string[]) {
    if (!Array.isArray(featuredIds) || featuredIds.length === 0) return [];
    // Clamp defensively even though save-time validator limits to 6.
    const ids = featuredIds.slice(0, 6).filter((x): x is string => typeof x === 'string' && x.length > 0);
    if (ids.length === 0) return [];

    const { data } = await supabase
        .from('service_requests')
        .select('id, client_rating, client_feedback, service_type, updated_at')
        .in('id', ids)
        .eq('organization_id', organizationId)
        .eq('rated', true)
        .not('client_rating', 'is', null)
        .not('client_feedback', 'is', null);

    const rowsById = new Map<string, TestimonialRow>();
    for (const row of (data || []) as TestimonialRow[]) {
        if (row.client_feedback && String(row.client_feedback).trim().length > 0) {
            rowsById.set(row.id, row);
        }
    }

    const out: Array<{ id: string; rating: number; quote: string; serviceType: string; ratedAt: string }> = [];
    for (const id of ids) {
        const row = rowsById.get(id);
        if (!row) continue;
        const quote = String(row.client_feedback).trim().slice(0, 600);
        const ratedAt = row.updated_at ? new Date(row.updated_at).toISOString().slice(0, 10) : '';
        out.push({
            id: opaqueId(row.id),
            rating: Number(row.client_rating) || 0,
            quote,
            serviceType: typeof row.service_type === 'string' ? row.service_type : '',
            ratedAt,
        });
    }
    return out;
}

/**
 * The services on the door (`resource=services`, and the preview's inline rows): the org's
 * active service types as name, icon and description — never the per-service colour hex and
 * never a column the mapper does not read.
 */
export async function getPublicServicesForOrg(organizationId: string): Promise<PublicPageService[]> {
    if (!organizationId) throw new Error('getPublicServicesForOrg: organizationId is required');
    const { data } = await supabase
        .from('service_types')
        .select('name, icon, description')
        .eq('organization_id', organizationId)
        .eq('is_active', true)
        .order('name')
        .limit(200);
    return ((data || []) as ServiceTypeRow[]).map((r) => ({
        name: typeof r.name === 'string' ? r.name : '',
        icon: typeof r.icon === 'string' ? r.icon : '',
        description: typeof r.description === 'string' ? r.description : '',
    }));
}

// --- Admin-side candidate listing (authenticated) ---
// Exposes the SAME anonymous preview admins will publish — never joins user tables.
export async function getTestimonialCandidates(
    organizationId: string,
    params: { search?: string; limit?: number; offset?: number } = {},
) {
    if (!organizationId) return { items: [], total: 0 };
    const limit = Math.min(Math.max((params.limit ?? 50) | 0, 1), 100);
    const offset = Math.max((params.offset ?? 0) | 0, 0);

    let countQuery = supabase
        .from('service_requests')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('rated', true)
        .not('client_rating', 'is', null)
        .not('client_feedback', 'is', null);

    let dataQuery = supabase
        .from('service_requests')
        .select('id, client_rating, client_feedback, service_type, updated_at')
        .eq('organization_id', organizationId)
        .eq('rated', true)
        .not('client_rating', 'is', null)
        .not('client_feedback', 'is', null);

    if (params.search && typeof params.search === 'string' && params.search.trim()) {
        const term = params.search.trim().slice(0, 100);
        // Shared helper: the local list escaped % _ , ( ) but NOT `\` (Postgres'
        // own escape character) or `*` (PostgREST rewrites it to %). Commas and
        // parens need no escaping here — this is an .ilike() ARGUMENT, which is
        // parameterized, not a raw .or() filter string.
        const escaped = escapeLikePattern(term);
        dataQuery = dataQuery.ilike('client_feedback', `%${escaped}%`);
        countQuery = countQuery.ilike('client_feedback', `%${escaped}%`);
    }

    const [{ count }, { data, error }] = await Promise.all([
        countQuery,
        dataQuery.order('updated_at', { ascending: false }).range(offset, offset + limit - 1),
    ]);
    handleSupabaseError({ error, message: 'Failed to list testimonial candidates' });

    const items = ((data || []) as TestimonialRow[]).map((r) => ({
        id: r.id as string, // INTERNAL id — needed by admin to add to featuredTestimonialIds
        rating: Number(r.client_rating) || 0,
        quote: String(r.client_feedback || '').trim().slice(0, 600),
        serviceType: typeof r.service_type === 'string' ? r.service_type : '',
        ratedAt: r.updated_at ? new Date(r.updated_at).toISOString().slice(0, 10) : '',
    }));
    return { items, total: count || 0 };
}

// --- Save-time validation: callable from updatePublicPageConfig ---
export async function verifyFeaturedTestimonialIdsBelongToOrg(
    organizationId: string,
    ids: string[],
): Promise<{ ok: boolean; invalidIds: string[] }> {
    if (!Array.isArray(ids) || ids.length === 0) return { ok: true, invalidIds: [] };
    const { data } = await supabase
        .from('service_requests')
        .select('id')
        .in('id', ids)
        .eq('organization_id', organizationId)
        .eq('rated', true)
        .not('client_rating', 'is', null)
        .not('client_feedback', 'is', null);
    const foundSet = new Set(((data || []) as Pick<Tables<'service_requests'>, 'id'>[]).map((r) => r.id));
    const invalidIds = ids.filter((id) => !foundSet.has(id));
    return { ok: invalidIds.length === 0, invalidIds };
}
