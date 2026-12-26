/**
 * Platform notices: the ONE vocabulary. Every rule a platform notice is made of lives here, so the server, the
 * tenant's top slot and the operator's composer cannot drift apart.
 *
 *   - what each kind is (KIND_SPEC: its word, its colour, its tape, whether a member can dismiss it, the composer's
 *     labels and rule line) and what each component is (COMPONENT_SPEC: the operator's word, the member's capability
 *     sentence, which orgs it reaches);
 *   - who sees a notice: the audience and expiry rule (lib/db/platform.ts announcementReachesSurface, the same
 *     rule word for word), the tenant rule on top of it, the portal rule, and an org's component reach — decided
 *     per org at read time from three settings paths and the module switches.
 *   - the composer's parser, which refuses and never truncates, for a new notice and for an edit;
 *   - the slot's order, the browser's dismissal and acknowledgement keys, and the band's kicker words in the reader's
 *     own zone on the 24-hour clock every EAM sentence uses (lib/eam.ts eamClock);
 *   - the wire names.
 *
 * Plain module, type-only imports from types.ts, so it compiles under both tsconfigs.
 */
import type { PlatformNotice } from '../types.js';
import type { FormatPrefs } from './time.js';
import { eamClock } from './eam.js';
import { moduleOn } from './modules.js';
import { RELEASE_KEY } from './version.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;


/** platform_announcements_kind_check. The kind decides the colour, the word and whether it can be dismissed. */
export const PLATFORM_NOTICE_KINDS = ['incident', 'maintenance', 'degraded', 'resolved', 'release', 'policy', 'billing'] as const;
export type PlatformNoticeKind = typeof PLATFORM_NOTICE_KINDS[number];

/** platform_announcements_component_check. */
export const PLATFORM_COMPONENTS = ['discord', 'voice', 'push', 'catalogue', 'database', 'platform'] as const;
export type PlatformComponent = typeof PLATFORM_COMPONENTS[number];

/** platform_announcements_policy_path_check: the three legal pages, served on the apex only (App.tsx). */
export const POLICY_PATHS = ['/terms', '/privacy', '/disclaimers'] as const;
export type PolicyPath = typeof POLICY_PATHS[number];

export const NOTICE_AUDIENCES = ['portal', 'members', 'clients', 'all'] as const;
export type NoticeAudience = typeof NOTICE_AUDIENCES[number];

/** The two audiences a tenant read asks for; the server picks one by the system Client ROLE ID (api/query.ts). */
export type TenantNoticeAudience = 'members' | 'clients';

/** The legacy `type` every notice still carries, so a reader that knows no kind keeps a colour word (lib/db/platform.ts ANNOUNCEMENT_TYPES). */
export const LEGACY_NOTICE_TYPES = ['info', 'warning', 'alert'] as const;
export type LegacyNoticeType = typeof LEGACY_NOTICE_TYPES[number];

const oneOf = <T extends string>(list: readonly T[]) => (v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);
export const isPlatformNoticeKind = oneOf(PLATFORM_NOTICE_KINDS);
export const isPlatformComponent = oneOf(PLATFORM_COMPONENTS);
export const isPolicyPath = oneOf(POLICY_PATHS);
export const isNoticeAudience = oneOf(NOTICE_AUDIENCES);

// ── The limits: 014's CHECKs and the composer's rules ──────────────────────────────────────────

/** platform_announcements_title_length: a kinded notice's title, in characters (code points, as char_length counts). */
export const NOTICE_TITLE_MAX = 140;
/** platform_announcements_still_works_check. */
export const STILL_WORKS_MAX = 400;
/** The body's bound (lib/db/platform.ts ANNOUNCEMENT_CONTENT_MAX): it is rendered on every portal page. */
export const NOTICE_CONTENT_MAX = 4000;
/** A policy notice says what changes in at most three short paragraphs; the full terms are linked. */
export const POLICY_PARAGRAPHS_MAX = 3;
/** A maintenance window longer than a week is not a window. */
export const MAINTENANCE_WINDOW_MAX_MS = 7 * DAY;
/** "Started" may run this far ahead of the server's clock (an operator's browser), and no further. */
export const INCIDENT_START_GRACE_MS = 5 * MINUTE;
/** How long a RESOLVED notice shows: 014's platform_resolve_notice writes expires_at = now + 24 hours. */
export const RESOLVED_SHOWN_MS = DAY;
/** The changelog's resolved-incident lines: the last 90 days, at most 20 (the server's read). */
export const RESOLVED_INCIDENTS_DAYS = 90;
export const RESOLVED_INCIDENTS_CAP = 20;

// ── The kinds ────────────────────────────────────────────────────────────────────────────────

/** The band's hue: a status hue, or the platform's own violet (`--color-platform*`), never the org's accent. */
export type NoticeTone = 'risk' | 'warn' | 'info' | 'ok' | 'platform';
/** The static hazard tape across the band's top (styles/surfaces.css `.sf-tape-*`): red, amber, blue by severity. */
export type NoticeTape = 'risk' | 'warn' | 'info';
/** Three kinds are not dismissable while true; policy waits for each member's acknowledgement. */
export type NoticeDismiss = 'until_resolved' | 'one_tap' | 'acknowledge';
/** How a notice's expiry is decided: never, by its window, by the RESOLVED function, or by the operator. */
export type NoticeExpiry = 'none' | 'window' | 'server' | 'optional';

export interface KindSpec {
    /** The band's kind word, upper case: "INCIDENT". */
    word: string;
    /** The composer's chip. */
    label: string;
    tone: NoticeTone;
    tape: NoticeTape | null;
    /** Font Awesome class fragment for the band's glyph. */
    icon: string;
    dismiss: NoticeDismiss;
    /** Where it shows: in the tenant's top slot, or in the server settings only. */
    surface: 'tenant' | 'portal';
    /** How it is published: from the composer, or only by RESOLVED on a live incident. */
    publish: 'composer' | 'resolve';
    /** The colour word 014 keeps writing into the legacy `type` column. */
    legacyType: LegacyNoticeType;
    /** The composer's one line under the kind chips. */
    rule: string;
    /** The title field's label, and the words when it is empty. */
    titleLabel: string;
    titleMissing: string;
    /** The still-works field's label, and the words when it is empty. */
    stillWorksLabel: string;
    stillWorksMissing: string;
    /** The composer asks which part of MyRSI it is about. */
    needsComponent: boolean;
    /** The composer asks when it started (optional; blank is now). */
    needsStarted: boolean;
    /** The composer asks for the window (start and end). */
    needsWindow: boolean;
    /** The composer asks when it takes effect, the full terms and up to three paragraphs. */
    needsEffective: boolean;
    expiry: NoticeExpiry;
    /** The audience the kind is held to, whatever the composer sends. */
    audienceLocked: NoticeAudience | null;
}

const ADD_WHAT_STILL_WORKS = 'Add what still works.';

export const KIND_SPEC: Readonly<Record<PlatformNoticeKind, KindSpec>> = {
    incident: {
        word: 'INCIDENT', label: 'Incident', tone: 'risk', tape: 'risk', icon: 'fa-triangle-exclamation',
        dismiss: 'until_resolved', surface: 'tenant', publish: 'composer', legacyType: 'alert',
        rule: "Can't be dismissed. Clears when you publish Resolved.",
        titleLabel: 'What broke', titleMissing: 'Add what broke.', stillWorksLabel: 'What still works', stillWorksMissing: ADD_WHAT_STILL_WORKS,
        needsComponent: true, needsStarted: true, needsWindow: false, needsEffective: false, expiry: 'none', audienceLocked: null,
    },
    maintenance: {
        word: 'MAINTENANCE', label: 'Maintenance', tone: 'info', tape: 'info', icon: 'fa-wrench',
        dismiss: 'one_tap', surface: 'tenant', publish: 'composer', legacyType: 'warning',
        rule: 'Members can dismiss it. Set the window.',
        titleLabel: "What's happening", titleMissing: "Add what's happening.", stillWorksLabel: 'What still works', stillWorksMissing: ADD_WHAT_STILL_WORKS,
        needsComponent: true, needsStarted: false, needsWindow: true, needsEffective: false, expiry: 'window', audienceLocked: null,
    },
    degraded: {
        word: 'DEGRADED', label: 'Degraded', tone: 'warn', tape: 'warn', icon: 'fa-signal',
        dismiss: 'until_resolved', surface: 'tenant', publish: 'composer', legacyType: 'warning',
        rule: "Can't be dismissed while it's true.",
        titleLabel: 'What broke', titleMissing: 'Add what broke.', stillWorksLabel: 'What still works', stillWorksMissing: ADD_WHAT_STILL_WORKS,
        needsComponent: true, needsStarted: true, needsWindow: false, needsEffective: false, expiry: 'none', audienceLocked: null,
    },
    resolved: {
        word: 'RESOLVED', label: 'Resolved', tone: 'ok', tape: null, icon: 'fa-circle-check',
        dismiss: 'one_tap', surface: 'tenant', publish: 'resolve', legacyType: 'info',
        rule: 'Clears the incident everywhere. Gone after 24 hours.',
        titleLabel: "What's working again", titleMissing: "Add what's working again.", stillWorksLabel: 'What happened', stillWorksMissing: 'Add what happened.',
        needsComponent: false, needsStarted: false, needsWindow: false, needsEffective: false, expiry: 'server', audienceLocked: null,
    },
    release: {
        word: 'RELEASE', label: 'Release', tone: 'platform', tape: null, icon: 'fa-rocket',
        dismiss: 'one_tap', surface: 'tenant', publish: 'composer', legacyType: 'info',
        rule: "Links to each member's briefing.",
        titleLabel: 'Headline', titleMissing: 'Add a headline.', stillWorksLabel: 'What still works', stillWorksMissing: ADD_WHAT_STILL_WORKS,
        needsComponent: false, needsStarted: false, needsWindow: false, needsEffective: false, expiry: 'optional', audienceLocked: null,
    },
    policy: {
        word: 'POLICY', label: 'Policy', tone: 'platform', tape: null, icon: 'fa-scale-balanced',
        dismiss: 'acknowledge', surface: 'tenant', publish: 'composer', legacyType: 'info',
        rule: 'Stays until each member acknowledges it.',
        titleLabel: "What's changing", titleMissing: "Add what's changing.", stillWorksLabel: 'What still works', stillWorksMissing: ADD_WHAT_STILL_WORKS,
        needsComponent: false, needsStarted: false, needsWindow: false, needsEffective: true, expiry: 'optional', audienceLocked: null,
    },
    billing: {
        word: 'BILLING', label: 'Billing', tone: 'info', tape: null, icon: 'fa-credit-card',
        dismiss: 'one_tap', surface: 'portal', publish: 'composer', legacyType: 'info',
        rule: 'Goes to account owners in the portal.',
        titleLabel: 'Headline', titleMissing: 'Add a headline.', stillWorksLabel: 'What still works', stillWorksMissing: ADD_WHAT_STILL_WORKS,
        needsComponent: false, needsStarted: false, needsWindow: false, needsEffective: false, expiry: 'optional', audienceLocked: 'portal',
    },
};

/** The order notices take in the tenant's one top slot; billing never enters it. */
export const SLOT_ORDER: readonly PlatformNoticeKind[] = ['incident', 'degraded', 'policy', 'maintenance', 'resolved', 'release'];

/** The slot's notices in SLOT_ORDER, newest first within a kind; any kind outside the slot is dropped. A new array. */
export function sortForSlot<T extends Pick<PlatformNotice, 'kind' | 'updatedAt' | 'createdAt'>>(notices: readonly T[]): T[] {
    const at = (n: T): number => {
        const ms = Date.parse(n.updatedAt ?? n.createdAt ?? '');
        return Number.isFinite(ms) ? ms : 0;
    };
    return notices
        .filter((n) => SLOT_ORDER.includes(n.kind))
        .map((n, i) => ({ n, i }))
        .sort((a, b) => SLOT_ORDER.indexOf(a.n.kind) - SLOT_ORDER.indexOf(b.n.kind) || at(b.n) - at(a.n) || a.i - b.i)
        .map(({ n }) => n);
}

// ── The components ───────────────────────────────────────────────────────────────────────────

/** Which orgs a component's notice reaches: every org, or only those that use the part. */
export type ComponentReach = 'all' | 'discord' | 'voice' | 'catalogue';

export interface ComponentSpec {
    /** The operator's word, on the composer's chip. */
    label: string;
    /** What a member can do with it, in their words (the status page's row, v16.x). */
    capability: string;
    reach: ComponentReach;
    /** The reach panel's second line, for a component not every org uses; null for one every org does. */
    reachLine: string | null;
}

export const COMPONENT_SPEC: Readonly<Record<PlatformComponent, ComponentSpec>> = {
    discord: { label: 'Discord', capability: 'Discord alerts and Discord nets', reach: 'discord', reachLine: "Orgs that don't use Discord won't see it." },
    voice: { label: 'Voice', capability: 'Talking on voice', reach: 'voice', reachLine: "Orgs that don't use voice won't see it." },
    push: { label: 'Push', capability: 'Alerts on your phone and desktop', reach: 'all', reachLine: null },
    catalogue: { label: 'Catalogue sync', capability: 'Ship and commodity prices', reach: 'catalogue', reachLine: "Orgs that don't use ship or commodity prices won't see it." },
    database: { label: 'Database', capability: 'Saving anything', reach: 'all', reachLine: null },
    platform: { label: 'The whole site', capability: 'MyRSI', reach: 'all', reachLine: null },
};

/** The modules that show catalogue prices: an org with any of them on uses the catalogue. */
export const CATALOGUE_MODULES = ['fleet', 'quartermaster', 'warehouse', 'marketplace', 'blueprints'] as const;

/**
 * What one org uses, as far as a component's reach is concerned. Null in a field = could not be read: the notice is
 * SHOWN (it is platform text, not org data).
 */
export interface NoticeOrgFacts {
    /** A Discord server is bound (`discordConfig.guildId`). */
    discordBound: boolean | null;
    /** A voice carrier is set: LiveKit (`radioConfig.url`), or a Star Comms shard (`starCommsConfig.baseUrl`) with that module on. */
    voiceConfigured: boolean | null;
    /** A module that shows catalogue prices is on (CATALOGUE_MODULES). */
    catalogueUser: boolean | null;
}

/**
 * The three settings values the reach reads, each through a JSON path (`value->>guildId`, `value->>url`,
 * `value->>baseUrl`), never the whole value: no secret is read or decrypted for it.
 */
export interface NoticeOrgSettingFacts {
    guildId?: string | null;
    radioUrl?: string | null;
    starCommsBaseUrl?: string | null;
}

/** An org's `organizations.features` blob, as lib/modules.ts moduleOn reads it. */
export type NoticeOrgFeatures = NonNullable<Parameters<typeof moduleOn>[0]>;

const isSet = (v: string | null | undefined): boolean => typeof v === 'string' && v.trim() !== '';

/**
 * One org's facts from its settings paths and its module switches. `settings` null = the settings read failed;
 * `features` null = the features read failed. Each fact that leans on a failed read is null (unknown), never false.
 */
export function noticeOrgFactsOf(settings: NoticeOrgSettingFacts | null, features: NoticeOrgFeatures | null): NoticeOrgFacts {
    let voiceConfigured: boolean | null;
    if (settings === null) voiceConfigured = null;
    else if (isSet(settings.radioUrl)) voiceConfigured = true;
    else if (isSet(settings.starCommsBaseUrl)) voiceConfigured = features === null ? null : moduleOn(features, 'starcomms');
    else voiceConfigured = false;
    return {
        discordBound: settings === null ? null : isSet(settings.guildId),
        voiceConfigured,
        catalogueUser: features === null ? null : CATALOGUE_MODULES.some((k) => moduleOn(features, k)),
    };
}

/**
 * Does a notice about `component` reach an org with these facts? A component every org uses reaches every org; one
 * a part of the platform only some orgs use reaches the orgs that use it. Unknown facts (null, or no facts at all)
 * reach: fail toward telling. No component, or one outside the list, reaches every org.
 */
export function componentReachesOrg(component: string | null | undefined, facts: NoticeOrgFacts | null): boolean {
    if (!isPlatformComponent(component)) return true;
    const reach = COMPONENT_SPEC[component].reach;
    if (reach === 'all' || facts === null) return true;
    const known = reach === 'discord' ? facts.discordBound : reach === 'voice' ? facts.voiceConfigured : facts.catalogueUser;
    return known !== false;
}

/** The sentence under the reach count for a component only some orgs use (null for one every org does). */
export const componentReachLine = (component: PlatformComponent): string | null => COMPONENT_SPEC[component].reachLine;

// ── Who sees a notice ────────────────────────────────────────────────────────────────────────

/** The columns the delivery rules read, as the database names them. */
export interface NoticeDeliveryRow {
    is_active?: boolean | null;
    audience?: string | null;
    expires_at?: string | null;
    kind?: string | null;
    component?: string | null;
    resolved_at?: string | null;
    ends_at?: string | null;
}

export type NoticeSurface = 'portal' | 'members' | 'clients';

/**
 * The audience and expiry rule, word for word lib/db/platform.ts announcementReachesSurface (tests/platformNoticesPure
 * holds the two equal): published (`is_active` exactly true); the surface's own audience or `all` (an unknown audience
 * is the column default `portal`, the narrowest); not expired (no expiry = never; an unparseable one = expired).
 */
export function noticeReachesAudience(row: Pick<NoticeDeliveryRow, 'is_active' | 'audience' | 'expires_at'>, surface: NoticeSurface, nowMs: number): boolean {
    if (row.is_active !== true) return false;
    const audience = isNoticeAudience(row.audience) ? row.audience : 'portal';
    if (audience !== 'all' && audience !== surface) return false;
    if (row.expires_at === null || row.expires_at === undefined) return true;
    const exp = Date.parse(row.expires_at);
    return Number.isFinite(exp) && exp > nowMs;
}

/** A maintenance window still open at `nowMs` (an unreadable end is closed). */
const windowOpen = (endsAt: string | null | undefined, nowMs: number): boolean => {
    const end = typeof endsAt === 'string' ? Date.parse(endsAt) : NaN;
    return Number.isFinite(end) && end > nowMs;
};

/**
 * THE tenant rule: does this notice show in this org's top slot, for this audience, now? On top of the audience and
 * expiry rule: it has a kind, the kind shows in the app (billing is the portal's), an incident or degradation that
 * has been RESOLVED is gone, a maintenance window that has closed is gone, and the org uses the part of MyRSI it is
 * about (unknown facts: shown).
 */
export function noticeDeliversToTenant(row: NoticeDeliveryRow, audience: TenantNoticeAudience, facts: NoticeOrgFacts | null, nowMs: number): boolean {
    if (!noticeReachesAudience(row, audience, nowMs)) return false;
    if (!isPlatformNoticeKind(row.kind)) return false;
    if (KIND_SPEC[row.kind].surface !== 'tenant') return false;
    if (row.resolved_at !== null && row.resolved_at !== undefined) return false;
    if (row.kind === 'maintenance' && !windowOpen(row.ends_at, nowMs)) return false;
    return componentReachesOrg(row.component, facts);
}

/**
 * The server settings' rule: the audience and expiry rule for `portal`, and, for a kinded notice, the same retirements
 * as the slot (RESOLVED, a closed window). The portal knows no org of its own here, so no component scope.
 */
export function noticeDeliversToPortal(row: NoticeDeliveryRow, nowMs: number): boolean {
    if (!noticeReachesAudience(row, 'portal', nowMs)) return false;
    if (row.kind === null || row.kind === undefined) return true;
    if (!isPlatformNoticeKind(row.kind)) return false;
    if (row.resolved_at !== null && row.resolved_at !== undefined) return false;
    return row.kind !== 'maintenance' || windowOpen(row.ends_at, nowMs);
}

// ── The composer's parser ────────────────────────────────────────────────────────────────────

/** The row a parsed notice writes (snake_case, as the table names it). `is_active` and the resolve columns are the server's. */
export interface PlatformNoticeRow {
    kind: PlatformNoticeKind;
    title: string;
    /** The body: the paragraphs on a policy; on every other kind, the still-works line (what a reader that knows no kind shows). */
    content: string;
    type: LegacyNoticeType;
    audience: NoticeAudience;
    component: PlatformComponent | null;
    still_works: string;
    starts_at: string | null;
    ends_at: string | null;
    policy_path: PolicyPath | null;
    expires_at: string | null;
}

export type NoticeDraftField = 'kind' | 'title' | 'still_works' | 'content' | 'component' | 'audience' | 'window' | 'starts_at' | 'policy_path' | 'expires_at';
export interface NoticeDraftError { field: NoticeDraftField; message: string }
export type NoticeDraftResult = { ok: true; row: PlatformNoticeRow } | { ok: false; errors: NoticeDraftError[] };

export const NOTICE_DRAFT_WORDS = {
    kind: 'Pick what kind of notice this is.',
    resolvedOnCreate: 'Publish Resolved from the live incident.',
    tooLong: (max: number) => `Keep it to ${max} characters.`,
    hidden: 'It has a hidden character. Type it again.',
    component: 'Pick what it affects.',
    audience: 'Pick who sees it.',
    windowMissing: 'Set when the window opens and closes.',
    windowOrder: 'The window has to close after it opens.',
    windowClosed: 'That window has already closed.',
    windowLong: 'Keep the window under 7 days.',
    startedLater: "It can't have started in the future.",
    badDate: 'Pick a real date and time.',
    takesEffect: 'Set the date it takes effect.',
    terms: 'Pick the full terms.',
    policyText: 'Say what changes.',
    policyParagraphs: 'Keep it to three short paragraphs.',
    expiryPast: 'Pick a time in the future.',
    resolvedDates: 'This resolved notice is missing its dates.',
} as const;

// A lone surrogate is not a character and not storable.
// eslint-disable-next-line no-control-regex -- control characters are exactly what this refuses
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/u;
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;
const hidden = (s: string): boolean => CONTROL.test(s) || LONE_SURROGATE.test(s);
const codePoints = (s: string): number => [...s].length;

type Text = { ok: true; value: string } | { ok: false; message: string };

/** One line of the operator's words: every whitespace run collapsed, trimmed, no hidden character, at most `max` characters. */
function oneLine(raw: unknown, max: number, missing: string): Text {
    const value = typeof raw === 'string' ? raw.replace(/\s+/gu, ' ').trim() : '';
    if (value === '') return { ok: false, message: missing };
    if (hidden(value)) return { ok: false, message: NOTICE_DRAFT_WORDS.hidden };
    if (codePoints(value) > max) return { ok: false, message: NOTICE_DRAFT_WORDS.tooLong(max) };
    return { ok: true, value };
}

/** A policy's paragraphs: split on blank lines, each collapsed to one line, empty ones dropped, joined by one blank line. */
function paragraphs(raw: unknown): { ok: true; value: string; count: number } | { ok: false; message: string } {
    const text = typeof raw === 'string' ? raw.replace(/\r\n?/g, '\n') : '';
    const parts = text.split(/\n[ \t]*\n/).map((p) => p.replace(/\s+/gu, ' ').trim()).filter((p) => p !== '');
    if (parts.length === 0) return { ok: false, message: NOTICE_DRAFT_WORDS.policyText };
    const value = parts.join('\n\n');
    if (parts.some(hidden)) return { ok: false, message: NOTICE_DRAFT_WORDS.hidden };
    if (parts.length > POLICY_PARAGRAPHS_MAX) return { ok: false, message: NOTICE_DRAFT_WORDS.policyParagraphs };
    if (codePoints(value) > NOTICE_CONTENT_MAX) return { ok: false, message: NOTICE_DRAFT_WORDS.tooLong(NOTICE_CONTENT_MAX) };
    return { ok: true, value, count: parts.length };
}

/** A date the operator may leave blank: null when blank, the ISO instant when it parses, 'bad' when it does not. */
function instant(raw: unknown): { ms: number; iso: string } | null | 'bad' {
    if (raw === undefined || raw === null || raw === '') return null;
    if (typeof raw !== 'string') return 'bad';
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? { ms, iso: new Date(ms).toISOString() } : 'bad';
}

const field = (raw: unknown, key: string): unknown =>
    raw !== null && typeof raw === 'object' && Object.hasOwn(raw, key) ? (raw as Record<string, unknown>)[key] : undefined;

/**
 * The shared body of both parsers: every field of `raw` judged under `kind`. `mode` 'create' fills "started" with now
 * when it is blank; 'edit' keeps what the row holds, and judges a RESOLVED notice's text while keeping its dates.
 */
function parseUnder(kind: PlatformNoticeKind, raw: unknown, nowMs: number, mode: 'create' | 'edit', storedExpiry: string | null = null): NoticeDraftResult {
    const spec = KIND_SPEC[kind];
    const errors: NoticeDraftError[] = [];
    const fail = (f: NoticeDraftField, message: string): void => { errors.push({ field: f, message }); };

    const title = oneLine(field(raw, 'title'), NOTICE_TITLE_MAX, spec.titleMissing);
    if (!title.ok) fail('title', title.message);
    const still = oneLine(field(raw, 'still_works'), STILL_WORKS_MAX, spec.stillWorksMissing);
    if (!still.ok) fail('still_works', still.message);

    // Who sees it: a kind that is held to one audience gets it whatever is sent; the rest pick members, clients or all.
    let audience: NoticeAudience = 'members';
    const rawAudience = field(raw, 'audience');
    if (spec.audienceLocked !== null) audience = spec.audienceLocked;
    else if (rawAudience === undefined || rawAudience === null || rawAudience === '') audience = 'members';
    else if (rawAudience === 'members' || rawAudience === 'clients' || rawAudience === 'all') audience = rawAudience;
    else fail('audience', NOTICE_DRAFT_WORDS.audience);

    // The part of MyRSI: chosen for what breaks, the whole platform for a release or a policy, none for billing.
    let component: PlatformComponent | null = null;
    if (spec.needsComponent || kind === 'resolved') {
        const c = field(raw, 'component');
        if (isPlatformComponent(c)) component = c;
        else fail('component', NOTICE_DRAFT_WORDS.component);
    } else if (kind === 'release' || kind === 'policy') component = 'platform';

    let startsAt: string | null = null;
    let endsAt: string | null = null;
    let expiresAt: string | null = null;
    let policyPath: PolicyPath | null = null;
    let content = still.ok ? still.value : '';

    const started = instant(field(raw, 'starts_at'));
    const ended = instant(field(raw, 'ends_at'));
    const expiry = instant(field(raw, 'expires_at'));

    if (spec.needsStarted) {
        if (started === 'bad') fail('starts_at', NOTICE_DRAFT_WORDS.badDate);
        else if (started === null) startsAt = mode === 'create' ? new Date(nowMs).toISOString() : null;
        else if (started.ms > nowMs + INCIDENT_START_GRACE_MS) fail('starts_at', NOTICE_DRAFT_WORDS.startedLater);
        else startsAt = started.iso;
    }

    if (spec.needsWindow) {
        if (started === 'bad' || ended === 'bad') fail('window', NOTICE_DRAFT_WORDS.badDate);
        else if (started === null || ended === null) fail('window', NOTICE_DRAFT_WORDS.windowMissing);
        else if (ended.ms <= started.ms) fail('window', NOTICE_DRAFT_WORDS.windowOrder);
        else if (ended.ms <= nowMs) fail('window', NOTICE_DRAFT_WORDS.windowClosed);
        else if (ended.ms - started.ms > MAINTENANCE_WINDOW_MAX_MS) fail('window', NOTICE_DRAFT_WORDS.windowLong);
        else { startsAt = started.iso; endsAt = ended.iso; expiresAt = ended.iso; }
    }

    if (spec.needsEffective) {
        if (started === 'bad') fail('starts_at', NOTICE_DRAFT_WORDS.badDate);
        else if (started === null) fail('starts_at', NOTICE_DRAFT_WORDS.takesEffect);
        else startsAt = started.iso;
        const path = field(raw, 'policy_path');
        if (isPolicyPath(path)) policyPath = path;
        else fail('policy_path', NOTICE_DRAFT_WORDS.terms);
        const text = paragraphs(field(raw, 'content'));
        if (text.ok) content = text.value;
        else fail('content', text.message);
    }

    if (spec.expiry === 'optional') {
        if (expiry === 'bad') fail('expires_at', NOTICE_DRAFT_WORDS.badDate);
        // An expiry the edit leaves where it was is not judged against now: a notice past its expiry keeps it while its
        // words are corrected (only a moved expiry must be in the future).
        else if (expiry !== null && expiry.ms <= nowMs && !sameStoredInstant(expiry.ms, storedExpiry)) fail('expires_at', NOTICE_DRAFT_WORDS.expiryPast);
        else expiresAt = expiry === null ? null : expiry.iso;
    }

    if (spec.expiry === 'server') {
        // A RESOLVED notice is written by platform_resolve_notice; an edit keeps the dates it was given.
        if (started === 'bad' || ended === 'bad' || expiry === 'bad' || started === null || ended === null || expiry === null) {
            fail('starts_at', NOTICE_DRAFT_WORDS.resolvedDates);
        } else { startsAt = started.iso; endsAt = ended.iso; expiresAt = expiry.iso; }
    }

    if (errors.length > 0 || !title.ok || !still.ok) return { ok: false, errors };
    return {
        ok: true,
        row: {
            kind, title: title.value, content, type: spec.legacyType, audience, component, still_works: still.value,
            starts_at: startsAt, ends_at: endsAt, policy_path: policyPath, expires_at: expiresAt,
        },
    };
}

/**
 * The composer's create payload (types.ts PlatformNoticeDraft) → the row it writes, or every refusal at once, each
 * against its field. Refuses, never truncates (what still works is required on every kind). RESOLVED is not published
 * from here: only platform_resolve_notice writes one. Derived, whatever is sent: the legacy `type`, the body (the
 * still-works line, except a policy's paragraphs), the component of a release or policy (`platform`) and of billing
 * (none), billing's audience (`portal`), maintenance's expiry (its window's end), incident and degraded expiry (none —
 * they end by RESOLVED or a take-down).
 */
export function parsePlatformNoticeDraft(raw: unknown, nowMs: number): NoticeDraftResult {
    const kind = field(raw, 'kind');
    if (!isPlatformNoticeKind(kind)) return { ok: false, errors: [{ field: 'kind', message: NOTICE_DRAFT_WORDS.kind }] };
    if (KIND_SPEC[kind].publish !== 'composer') return { ok: false, errors: [{ field: 'kind', message: NOTICE_DRAFT_WORDS.resolvedOnCreate }] };
    return parseUnder(kind, raw, nowMs, 'create');
}

/**
 * An edit: the row's own kind (immutable: a changed kind would change dismissibility under members' feet) and the row's
 * fields with the edit merged over them, judged by the same rules. "Started" left blank stays blank; a RESOLVED notice's
 * text may change, its dates come from the row. `storedExpiry` is the row's own expiry: the same instant is kept as it
 * is, past or not, so a notice that has expired can still have its words edited (only a moved expiry must be ahead).
 */
export function parsePlatformNoticeEdit(kind: PlatformNoticeKind, merged: unknown, nowMs: number, storedExpiry: string | null = null): NoticeDraftResult {
    return parseUnder(kind, merged, nowMs, 'edit', storedExpiry);
}

/** The row's stored expiry is this same instant (an unreadable or absent one never is). */
function sameStoredInstant(ms: number, stored: string | null): boolean {
    if (stored === null) return false;
    const at = Date.parse(stored);
    return Number.isFinite(at) && at === ms;
}

/**
 * "Publish resolved" (types.ts PlatformResolvePayload, less its id): the operator's two lines for the RESOLVED notice,
 * judged as every notice's words are — what's working again (the title, at most 140) and what happened (at most 400) —
 * before platform_resolve_notice is called, whose CHECKs hold the same bounds. The composer's modal and the server
 * judge with this one rule. Refuses, never truncates; the id is the server's to check.
 */
export function parseResolveDraft(raw: unknown): { ok: true; title: string; still_works: string } | { ok: false; errors: NoticeDraftError[] } {
    const spec = KIND_SPEC.resolved;
    const title = oneLine(field(raw, 'title'), NOTICE_TITLE_MAX, spec.titleMissing);
    const still = oneLine(field(raw, 'still_works'), STILL_WORKS_MAX, spec.stillWorksMissing);
    const errors: NoticeDraftError[] = [];
    if (!title.ok) errors.push({ field: 'title', message: title.message });
    if (!still.ok) errors.push({ field: 'still_works', message: still.message });
    if (!title.ok || !still.ok) return { ok: false, errors };
    return { ok: true, title: title.value, still_works: still.value };
}

// ── The browser's memory ───────────────────────────────────

/** The one localStorage key: a JSON array of the keys below. It is this slot's own and no other code's. */
export const NOTICE_STORAGE_KEY = 'myrsi.platformNotices.seen.v1';

type Versioned = Pick<PlatformNotice, 'id' | 'updatedAt'>;
/** A dismissal is of one version: an edited notice shows again. */
export const noticeDismissKey = (n: Versioned): string => `${n.id}:${n.updatedAt ?? ''}`;
/** A policy's acknowledgement is of one version: an edited policy asks again. */
export const noticeAckKey = (n: Versioned): string => `ack:${n.id}:${n.updatedAt ?? ''}`;

/**
 * Does what this browser stored hide this notice? Incident and degradation never, whatever is stored; a policy
 * only by an acknowledgement of this version; anything else by a dismissal of this version.
 */
export function noticeHiddenBy(n: Pick<PlatformNotice, 'id' | 'updatedAt' | 'kind'>, stored: ReadonlySet<string>): boolean {
    const dismiss = KIND_SPEC[n.kind].dismiss;
    if (dismiss === 'until_resolved') return false;
    if (dismiss === 'acknowledge') return stored.has(noticeAckKey(n));
    return stored.has(noticeDismissKey(n));
}

// ── The kicker's words, in the reader's zone ─────────────────────────────────────────────────

const WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const DAYS = new Map<string, Intl.DateTimeFormat>();

interface CalendarDay { y: number; m: number; d: number }

/** The calendar day an instant falls on in `timezone` (an unknown or blank zone: the runtime's, as eamClock does). */
function calendarDay(ms: number, timezone?: string | null): CalendarDay {
    const tz = typeof timezone === 'string' && timezone.trim() !== '' ? timezone.trim() : undefined;
    const key = tz ?? '';
    let fmt = DAYS.get(key);
    if (!fmt) {
        const options: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'numeric', day: 'numeric' };
        try { fmt = new Intl.DateTimeFormat('en-GB', { ...options, timeZone: tz }); }
        catch { fmt = new Intl.DateTimeFormat('en-GB', options); }
        DAYS.set(key, fmt);
    }
    const parts = fmt.formatToParts(ms);
    const n = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value);
    return { y: n('year'), m: n('month'), d: n('day') };
}
const dayIndex = (c: CalendarDay): number => Math.round(Date.UTC(c.y, c.m - 1, c.d) / DAY);
const weekday = (c: CalendarDay): string => WEEKDAYS[new Date(Date.UTC(c.y, c.m - 1, c.d)).getUTCDay()] ?? '';
const dateWords = (c: CalendarDay, thisYear: number): string => `${c.d} ${MONTHS[c.m - 1] ?? ''}${c.y === thisYear ? '' : ` ${c.y}`}`;
const iso = (ms: number): string => new Date(ms).toISOString();
const parsed = (v: string | null | undefined): number | null => {
    const ms = typeof v === 'string' ? Date.parse(v) : NaN;
    return Number.isFinite(ms) ? ms : null;
};

/**
 * A day as a notice names it, in the reader's zone: "19 Sep", with the year when it is not this year ("19 Sep 2025").
 * '—' for nothing. The changelog's incident lines use it.
 */
export function formatNoticeDay(at: string | null | undefined, nowMs: number, prefs?: FormatPrefs): string {
    const ms = parsed(at);
    if (ms === null) return '·';
    const tz = prefs?.timezone ?? null;
    return dateWords(calendarDay(ms, tz), calendarDay(nowMs, tz).y);
}

/** How long something lasted: "under a minute", "40m", "2h", "2h 14m", "1d", "1d 3h". A negative span is "under a minute". */
export function formatNoticeDuration(ms: number): string {
    if (!Number.isFinite(ms) || ms < MINUTE) return 'under a minute';
    const minutes = Math.floor(ms / MINUTE);
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    const m = minutes % 60;
    if (hours < 24) return m === 0 ? `${hours}h` : `${hours}h ${m}m`;
    const days = Math.floor(hours / 24);
    const h = hours % 24;
    return h === 0 ? `${days}d` : `${days}d ${h}h`;
}

/** A day near `nowMs` by its weekday ("SUN"), one further off by its date ("14 OCT"), in the reader's zone. */
function dayWord(ms: number, nowMs: number, tz: string | null): string {
    const day = calendarDay(ms, tz);
    const today = calendarDay(nowMs, tz);
    return Math.abs(dayIndex(day) - dayIndex(today)) <= 6 ? weekday(day) : dateWords(day, today.y).toUpperCase();
}

/**
 * The band's kicker meta, after "MYRSI · {KIND} · ", in the reader's own zone on the EAM's 24-hour clock:
 *
 *   Incident LIVE SINCE 19:40 (the day too when it is not today; '' (nothing is said rather than something false).
 */
export function noticeMetaWords(notice: Pick<PlatformNotice, 'kind' | 'startsAt' | 'endsAt' | 'createdAt'>, nowMs: number, prefs?: FormatPrefs): string {
    const tz = prefs?.timezone ?? null;
    const clock = (ms: number): string => eamClock(iso(ms), tz);
    switch (notice.kind) {
        case 'incident': {
            const at = parsed(notice.startsAt) ?? parsed(notice.createdAt);
            if (at === null) return 'LIVE';
            const sameDay = dayIndex(calendarDay(at, tz)) === dayIndex(calendarDay(nowMs, tz));
            return `LIVE SINCE ${sameDay ? '' : `${dayWord(at, nowMs, tz)} `}${clock(at)}`;
        }
        case 'maintenance': {
            const from = parsed(notice.startsAt);
            const to = parsed(notice.endsAt);
            if (from === null || to === null) return '';
            const sameDay = dayIndex(calendarDay(from, tz)) === dayIndex(calendarDay(to, tz));
            return `${dayWord(from, nowMs, tz)} ${clock(from)}–${sameDay ? '' : `${dayWord(to, nowMs, tz)} `}${clock(to)} YOUR TIME`;
        }
        case 'resolved': {
            const from = parsed(notice.startsAt);
            const to = parsed(notice.endsAt);
            if (from === null || to === null) return '';
            return `LASTED ${formatNoticeDuration(to - from).toUpperCase()}`;
        }
        case 'release':
            return `V${RELEASE_KEY}`;
        case 'policy': {
            const at = parsed(notice.startsAt);
            if (at === null) return '';
            return `TAKES EFFECT ${dateWords(calendarDay(at, tz), calendarDay(nowMs, tz).y).toUpperCase()}`;
        }
        case 'degraded':
        case 'billing':
            return '';
    }
}

// ── The wire ─────────────────────────────────────────────────────────────────────────────────

/** The portal actions. */
export const PLATFORM_NOTICE_ACTIONS = {
    list: 'platform:get_announcements',
    create: 'platform:create_announcement',
    update: 'platform:update_announcement',
    resolve: 'platform:resolve_announcement',
    reach: 'platform:notice_reach',
    remove: 'platform:delete_announcement',
} as const;

/** The tenant read subset: `{ platformNotices, platformIncidents }` for every authed member, Clients included. */
export const PLATFORM_NOTICES_SUBSET = 'platform_notices';
/** The heartbeat answer's key: a process-cached stamp of the live notices; a change makes the tab re-read its own projection. */
export const PLATFORM_NOTICES_STAMP_KEY = 'platform_notices_stamp';

/** 014's function, and its refusal of a target that is not a live incident or degraded notice (P0001). */
export const RESOLVE_NOTICE_FUNCTION = 'platform_resolve_notice';
export const NOTICE_NOT_LIVE = 'notice_not_live';
export const NOTICE_NOT_LIVE_WORDS = "That notice isn't live, or it's already resolved.";
