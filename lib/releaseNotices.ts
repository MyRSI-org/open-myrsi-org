// The release-notice row contract. Change a shape here and there together. The JS side may be
// STRICTER than the CHECKs (the tag registry, the owed-work rules, NUL / lone surrogates); it
// may never be looser.
//
// A release notice is the BUILD speaking, once per release line, about what changed for the
// reader: a title in the member's own words, a body with the org's counts already rendered into
// it (frozen at write — a re-run never rewrites a stored row), at most one place to go, and a
// registered tag. It is scoped by ONE permission string (or NULL = every member; Clients never
// read the table at all), evaluated on the server. When `action` is set the row is ALSO owed work:
// the runner writes a spine action row with the same subject, which only a mutation that calls
// resolveNotifications for it clears (the notification spine's rule — an action nobody resolves
// is a permanent badge item).
import { isNotificationLink, isNotificationSource, isNotificationSourceId } from './notificationSpine.js';
import { MODULES } from './modules.js';
import { PERMISSION_SATISFIED_BY } from './permissionImplications.js';

/** `major.minor` — the release line (lib/version.ts `releaseLineOf` / `RELEASE_KEY`). */
export const RELEASE_LINE_RE = /^\d{1,3}\.\d{1,3}$/;
/** The tag's SHAPE (the CHECK mirrors it). A draft's tag must also be REGISTERED — see RELEASE_NOTICE_TAGS. */
export const RELEASE_NOTICE_MODULE_RE = /^[a-z][a-z0-9_]{0,31}$/;
/** The notice's stable key within its tag and release line — the idempotency key's last part. */
export const RELEASE_NOTICE_KEY_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
/** One permission string ("user:toggle_duty", "admin:config:branding"). */
export const PERMISSION_STRING_RE = /^[a-z_]+(?::[a-z_]+)+$/;
export const PERMISSION_STRING_MAX = 64;

export const RELEASE_NOTICE_TITLE_MAX = 120;
export const RELEASE_NOTICE_BODY_MAX = 600;
export const RELEASE_NOTICE_LINK_MAX = 200;
export const RELEASE_NOTICE_LINK_LABEL_MAX = 40;

/** Lower comes first. The briefing shows five; the order decides which five. */
export const RELEASE_NOTICE_PRIORITY_MIN = 0;
export const RELEASE_NOTICE_PRIORITY_MAX = 100;
export const RELEASE_NOTICE_PRIORITY_DEFAULT = 50;

/** The briefing's display cap — the kit's UpliftNotice clamps to it too. */
export const RELEASE_BRIEFING_ITEM_CAP = 5;
/** The reader's hard cap on rows per org per release line. */
export const RELEASE_NOTICES_READ_LIMIT = 50;

// ── The tag registry: what a tag IS, and when a reader can reach it ─────────────────────

/**
 * When a notice with a tag can be shown — "never describe a feature the reader cannot reach":
 * - `module`: the tag names a switchable module (lib/modules.ts); dropped while it is switched off.
 * - `duty_mode`: duty is a MODE (brandingConfig.dutyMode), not a module switch; dropped while the
 *   org's duty is off — except a notice addressed to the people who SET the mode
 *   (`DUTY_MODE_SETTER_PERMISSION`), which tells them where the switch is.
 * - `always`: nothing to reach (a change everyone who holds the audience has).
 */
export type ReleaseNoticeTagReach =
    | { readonly kind: 'module'; readonly moduleKey: string }
    | { readonly kind: 'duty_mode' }
    | { readonly kind: 'always' };

/** The duty tag (lib/db/uplift/steps/duty.ts writes it). */
export const DUTY_NOTICE_MODULE = 'duty';
/** The people who go on duty — the duty control's gate. */
export const DUTY_MEMBER_PERMISSION = 'user:toggle_duty';
/** The people who set the duty mode (`admin:update_branding_config`'s permission). */
export const DUTY_MODE_SETTER_PERMISSION = 'admin:config:branding';

/** A module key as a tag: lower-case with underscores ("externalTools" → "external_tools"). */
export const tagForModuleKey = (key: string): string => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/**
 * THE tags a release notice may carry. A writer uses a registered tag or adds one here in the
 * same change (with its reach) — an unregistered tag is refused at write (the runner) and dropped
 * at read (the reader: a tag it cannot place is a notice it cannot prove reachable). Every
 * switchable module is registered under its tag.
 */
export const RELEASE_NOTICE_TAGS: Readonly<Record<string, ReleaseNoticeTagReach>> = Object.freeze({
    ...Object.fromEntries(MODULES.map((m) => [tagForModuleKey(m.key), Object.freeze({ kind: 'module' as const, moduleKey: m.key })])),
    [DUTY_NOTICE_MODULE]: Object.freeze({ kind: 'duty_mode' as const }),
    // Roles & permissions — no switch to reach; the audience gates it.
    roles: Object.freeze({ kind: 'always' as const }),
    // Comms nets. Not the `starcomms` module: nets have no switch (radio_channels exist in every
    // org); the audience (radio:manage) gates it.
    comms: Object.freeze({ kind: 'always' as const }),
    // Personnel. Personnel is always on (no switch to reach); the audience gates the leaderboard
    // notice, every member reads the other.
    personnel: Object.freeze({ kind: 'always' as const }),
    // None of these has a switch to reach; each notice's audience gates it. eam the emergency message as
    // a member receives it (lib/db/uplift/steps/eamNotes.ts). notices the notification spine.
    eam: Object.freeze({ kind: 'always' as const }),
    notices: Object.freeze({ kind: 'always' as const }),
    modules: Object.freeze({ kind: 'always' as const }),
    dispatch: Object.freeze({ kind: 'always' as const }),
    // The admin console and its Structure area. Neither has a switch to reach — positions left the HR switch
    // with them; the audience gates both.
    console: Object.freeze({ kind: 'always' as const }),
    structure: Object.freeze({ kind: 'always' as const }),
    // Help has no switch to reach. The step writes no notice; a later one would be gated by its audience.
    help: Object.freeze({ kind: 'always' as const }),
});

/** The tag's reach, or undefined for an unregistered tag. Own keys only (no prototype lookups). */
export function releaseNoticeTagReach(tag: string): ReleaseNoticeTagReach | undefined {
    return Object.prototype.hasOwnProperty.call(RELEASE_NOTICE_TAGS, tag) ? RELEASE_NOTICE_TAGS[tag] : undefined;
}

// ── How a tag looks on the briefing ──

/** The tag the card's fold row wears when the notices it gathers span tags (lib/releaseBriefing.ts). Not a writable tag. */
export const BRIEFING_FOLD_TAG = 'release';

/** A tag's face: the word the row is filed under (MonoLabel upper-cases it) and a Font Awesome glyph. */
export interface ReleaseTagFace {
    readonly label: string;
    /** `fa-` class without the family prefix. */
    readonly icon: string;
}

/**
 * Every registered tag's face. A module tag wears its module's own name and icon (lib/modules.ts:
 * "Desk & Openings", "Intelligence"); the others are named here. The word is the TAG's, never the
 * row's: the reader sends no notice key (lib/db/releaseNotices.ts), so `personnel` reads "Record" on
 * the profile row as on the leaderboard and notes rows it also files.
 *
 * No hue per tag. Pass 1i tints each row's glyph its own colour (duty amber, comms indigo, notices
 * green, profile sky), but the Baseline overrides a pass on style (Foundation 00: "Modules
 * differentiate by icon, layout and words — never by colour", and no literal is lifted out of the
 * design HTML). The lead's glyph wears the accent, every other the info hue (UpliftNotice).
 */
const RELEASE_TAG_FACES: Readonly<Record<string, ReleaseTagFace>> = Object.freeze({
    ...Object.fromEntries(MODULES.map((m) => [tagForModuleKey(m.key), Object.freeze({ label: m.name, icon: m.icon })])),
    [DUTY_NOTICE_MODULE]: Object.freeze({ label: 'Duty', icon: 'fa-clock-rotate-left' }),
    roles: Object.freeze({ label: 'Roles', icon: 'fa-user-shield' }),
    comms: Object.freeze({ label: 'Comms', icon: 'fa-headset' }),
    personnel: Object.freeze({ label: 'Record', icon: 'fa-id-card' }),
    eam: Object.freeze({ label: 'Emergency', icon: 'fa-bullhorn' }),
    notices: Object.freeze({ label: 'Notices', icon: 'fa-bell' }),
    modules: Object.freeze({ label: 'Modules', icon: 'fa-toggle-on' }),
    dispatch: Object.freeze({ label: 'Dispatch', icon: 'fa-tower-broadcast' }),
    // The console as the nav names it, with the nav's glyph (lib/navManifest.ts, view 'admin'); Structure as the
    // console's rail names the area, with the org-chart glyph its Units tab wears.
    console: Object.freeze({ label: 'Admin console', icon: 'fa-screwdriver-wrench' }),
    structure: Object.freeze({ label: 'Structure', icon: 'fa-sitemap' }),
    help: Object.freeze({ label: 'Help', icon: 'fa-circle-question' }),
    // The card's fold (lib/releaseBriefing.ts briefingRows): the row it draws for the notices past its fifth when they span tags.
    // Never a stored tag (it is not in RELEASE_NOTICE_TAGS, so a writer is refused it); it wears the release's rocket.
    [BRIEFING_FOLD_TAG]: Object.freeze({ label: 'Release', icon: 'fa-rocket' }),
});

/** The face of a registered tag (or the card's fold), or undefined. Own keys only. */
export function releaseTagFace(tag: string): ReleaseTagFace | undefined {
    return Object.prototype.hasOwnProperty.call(RELEASE_TAG_FACES, tag) ? RELEASE_TAG_FACES[tag] : undefined;
}

/** The word a row is filed under ("Duty", "Desk & Openings"). An unknown tag (the reader drops those) reads as itself. */
export function releaseTagLabel(tag: string): string {
    return releaseTagFace(tag)?.label ?? tag.replace(/_/g, ' ');
}

/** The row's glyph. An unknown tag wears the release's own rocket. */
export function releaseTagIcon(tag: string): string {
    return releaseTagFace(tag)?.icon ?? 'fa-rocket';
}

// ── How a body is drawn ────────────────

/**
 * A body may mark ONE phrase for the stronger ink between a pair of `**`. The markers are frozen into
 * the row with the words; a reader that draws no emphasis shows `releaseBodyPlain`. A body whose
 * markers do not pair is drawn exactly as written, asterisks and all (never hidden, never guessed at).
 * The steps' own bodies are held to one pair by tests/upliftDayOneSteps.test.ts.
 */
export const RELEASE_BODY_EMPHASIS = '**';

export interface ReleaseBodyRun {
    readonly text: string;
    readonly strong: boolean;
    /** Where the run starts in the body as stored (markers counted): unique per body, a stable render key. */
    readonly at: number;
}

/** The body as runs of plain and emphasised words, in order. */
export function releaseBodyRuns(body: string): ReleaseBodyRun[] {
    const asWritten = [{ text: body, strong: false, at: 0 }];
    const parts = body.split(RELEASE_BODY_EMPHASIS);
    // Paired markers split into an odd number of parts, the odd-numbered ones emphasised.
    if (parts.length < 3 || parts.length % 2 === 0) return asWritten;
    const runs: ReleaseBodyRun[] = [];
    let at = 0;
    parts.forEach((text, i) => {
        if (text !== '') runs.push({ text, strong: i % 2 === 1, at });
        at += text.length + RELEASE_BODY_EMPHASIS.length;
    });
    return runs.length > 0 ? runs : asWritten;
}

/** The body's words with the markers dropped (what a reader that draws no emphasis shows). */
export function releaseBodyPlain(body: string): string {
    return releaseBodyRuns(body).map((r) => r.text).join('');
}

// ── The draft ────────────────────────────────────────────────────────────────────────────────────

/** What a writer hands the runner. The runner adds `organization_id` and `version`. */
export interface ReleaseNoticeDraft {
    /** A registered tag (RELEASE_NOTICE_TAGS). */
    module: string;
    key: string;
    /** Default RELEASE_NOTICE_PRIORITY_DEFAULT. */
    priority?: number;
    /** ONE permission string, or null = every member (never a Client). */
    audiencePermission: string | null;
    /** In the reader's words: no "lease", "spine", "resolver", "module", "platform". */
    title: string;
    /**
     * Counts rendered in. No names, handles, amounts or row content — counts and a link only.
     * Past tense for what the release did ("When v16 arrived…"): the row is frozen, and a present-
     * tense statement of the org's live state goes false the moment somebody changes it. An owed
     * row's body must NOT claim the item is in the reader's notices — that line is the UI's, drawn
     * only from the reader's own open action with the same subject.
     */
    body: string;
    /** A view key or a 1c address (the spine's link rule), opened through the view gate. */
    link?: string | null;
    /** The link's words ("Have a look →"); only with a link. */
    linkLabel?: string | null;
    /**
     * Present ⇒ ALSO owed work: the spine action row's subject. Requires a permission audience that
     * no other permission implies (the spine's audience lookup has no implication ladder, the
     * reader does — an implied audience would show the owed row to people the spine never asked).
     */
    action?: { source: string; sourceId: string } | null;
}

/** Unpaired surrogates: JS strings may carry them, Postgres text refuses them (22P02 / 22P05). */
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
/** NUL — Postgres text cannot hold it (22P05). */
const NUL = String.fromCharCode(0);

const isNonEmptyWithin = (v: unknown, max: number): v is string =>
    typeof v === 'string' && v.trim().length > 0 && v.length <= max && !v.includes(NUL) && !LONE_SURROGATE_RE.test(v);

/** Every reason a draft would be refused — by the runner before a write, and by the CHECKs after. */
export function releaseNoticeDraftProblems(d: ReleaseNoticeDraft): string[] {
    const out: string[] = [];
    if (typeof d.module !== 'string' || !RELEASE_NOTICE_MODULE_RE.test(d.module)) out.push('tag is not a lower-case word');
    else if (!releaseNoticeTagReach(d.module)) out.push(`tag "${d.module}" is not registered in RELEASE_NOTICE_TAGS`);
    if (typeof d.key !== 'string' || !RELEASE_NOTICE_KEY_RE.test(d.key)) out.push('key has the wrong shape');
    const priority = d.priority ?? RELEASE_NOTICE_PRIORITY_DEFAULT;
    if (!Number.isInteger(priority) || priority < RELEASE_NOTICE_PRIORITY_MIN || priority > RELEASE_NOTICE_PRIORITY_MAX) {
        out.push(`priority must be a whole number ${RELEASE_NOTICE_PRIORITY_MIN}–${RELEASE_NOTICE_PRIORITY_MAX}`);
    }
    if (d.audiencePermission !== null && (typeof d.audiencePermission !== 'string'
        || d.audiencePermission.length > PERMISSION_STRING_MAX || !PERMISSION_STRING_RE.test(d.audiencePermission))) {
        out.push('audience is not one permission string');
    }
    if (!isNonEmptyWithin(d.title, RELEASE_NOTICE_TITLE_MAX)) out.push(`title must be 1–${RELEASE_NOTICE_TITLE_MAX} storable characters`);
    if (!isNonEmptyWithin(d.body, RELEASE_NOTICE_BODY_MAX)) out.push(`body must be 1–${RELEASE_NOTICE_BODY_MAX} storable characters`);
    const link = d.link ?? null;
    if (link !== null && (link.length > RELEASE_NOTICE_LINK_MAX || !isNotificationLink(link))) out.push('link is not a view key or an address');
    const linkLabel = d.linkLabel ?? null;
    if (linkLabel !== null) {
        if (link === null) out.push('a link label needs a link');
        if (!isNonEmptyWithin(linkLabel, RELEASE_NOTICE_LINK_LABEL_MAX)) out.push(`link label must be 1–${RELEASE_NOTICE_LINK_LABEL_MAX} storable characters`);
    }
    const action = d.action ?? null;
    if (action !== null) {
        if (!isNotificationSource(action.source)) out.push('action source is not a module noun');
        if (!isNotificationSourceId(action.sourceId)) out.push('action id has the wrong shape');
        if (d.audiencePermission === null) {
            out.push('owed work needs a permission audience: every member includes nobody who can do it');
        } else if (Object.prototype.hasOwnProperty.call(PERMISSION_SATISFIED_BY, d.audiencePermission)) {
            out.push('owed work to a permission other permissions imply: the spine would not ask those holders');
        }
    }
    return out;
}
