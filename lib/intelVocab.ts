/**
 * A word here and not in the CHECK is a 23514 on the first write; a word in the CHECK and not here is a row
 * nothing can read. The assessment's arithmetic is NOT here: it lives only in lib/intelStanding.ts.
 *
 * Plain module: no React, no database, no imports. The server, the client and the tests read the same lists.
 */

/** The six words, worst first. The order is the Index's rank. */
export const INTEL_WORDS = ['hostile', 'caution', 'watch', 'unknown', 'clear', 'trusted'] as const;
export type IntelWord = (typeof INTEL_WORDS)[number];

/** The four confidence steps, weakest first. */
export const INTEL_CONFIDENCE = ['unconfirmed', 'single_source', 'corroborated', 'confirmed'] as const;
export type IntelConfidence = (typeof INTEL_CONFIDENCE)[number];

/** A subject is a person or an organisation (intel_subjects.kind). v15's intel_subject_type maps Person / Organization. */
export const INTEL_SUBJECT_KINDS = ['person', 'org'] as const;
export type IntelSubjectKind = (typeof INTEL_SUBJECT_KINDS)[number];

/** intel_reports.record_kind: what a record on a dossier is. Decision and bulletin records never weigh. */
export const INTEL_RECORD_KINDS = ['report', 'encounter', 'decision', 'bulletin'] as const;
export type IntelRecordKind = (typeof INTEL_RECORD_KINDS)[number];

/** intel_reports.origin: filed here, arrived from a partner, or on file before v16 (a local v15 report). */
export const INTEL_RECORD_ORIGINS = ['local', 'ext', 'v15'] as const;
export type IntelRecordOrigin = (typeof INTEL_RECORD_ORIGINS)[number];

/** intel_reports.review_state. Only an accepted record can weigh. */
export const INTEL_REVIEW_STATES = ['unverified', 'accepted', 'rejected', 'withdrawn'] as const;
export type IntelReviewState = (typeof INTEL_REVIEW_STATES)[number];

/** intel_reports.sureness: the filer's fourth field. */
export const INTEL_SURENESS = ['first_hand', 'second_hand', 'rumour'] as const;
export type IntelSureness = (typeof INTEL_SURENESS)[number];

/** NULL on every later record. */
export const INTEL_CARRIED_THREATS = ['none', 'low', 'medium', 'high', 'critical'] as const;
export type IntelCarriedThreat = (typeof INTEL_CARRIED_THREATS)[number];

/** warrants.severity: an advisory's severity (NOTICE is the pass's positive one). */
export const INTEL_ADVISORY_SEVERITIES = ['extreme', 'high', 'caution', 'notice'] as const;
export type IntelAdvisorySeverity = (typeof INTEL_ADVISORY_SEVERITIES)[number];

/** v15's warrant_action, as 024 maps it onto severity (the real enum strings). */
export const SEVERITY_OF_WARRANT_ACTION: Readonly<Record<'Extreme Caution' | 'High Caution' | 'Caution', IntelAdvisorySeverity>> = Object.freeze({
    'Extreme Caution': 'extreme',
    'High Caution': 'high',
    Caution: 'caution',
});

/** intel_source_tiers.tier. A blocked source's records are hidden entirely. */
export const INTEL_SOURCE_TIERS = ['trusted', 'accepted', 'review', 'blocked'] as const;
export type IntelSourceTier = (typeof INTEL_SOURCE_TIERS)[number];

/** intel_collection_tasks.priority: 1l's two cards, a priority task with a window and a standing question. */
export const INTEL_TASK_PRIORITIES = ['priority', 'standing'] as const;
export type IntelTaskPriority = (typeof INTEL_TASK_PRIORITIES)[number];

/** intel_collection_tasks.closed_reason (a task closes itself when its question is answered). */
export const INTEL_TASK_CLOSE_REASONS = ['answered', 'expired', 'withdrawn'] as const;
export type IntelTaskCloseReason = (typeof INTEL_TASK_CLOSE_REASONS)[number];

/** intel_standing_changes.cause: why the one word moved. */
export const INTEL_CHANGE_CAUSES = ['accept', 'decay', 'override', 'clear', 'advisory', 'record', 'feed', 'commercial', 'purge', 'tier', 'recompute'] as const;
export type IntelChangeCause = (typeof INTEL_CHANGE_CAUSES)[number];

// ── Bounds ───────────────────────────────────────────────────────────────

/** A subject's handle, after trimming (intel_subjects.handle; a bulletin's subject_handle). */
export const INTEL_HANDLE_MAX = 200;
/** An override's reason, a rejection's reason, an advisory's closing reason (1..500). */
export const INTEL_REASON_MAX = 500;
/** An advisory's instruction ("Do not engage single-ship"). */
export const INTEL_INSTRUCTION_MAX = 500;
/** The feed label an imported advisory is credited to. */
export const INTEL_SOURCE_LABEL_MAX = 200;
/** A record's free-text place, when no catalogue key was picked. */
export const INTEL_PLACE_TEXT_MAX = 200;
/** The org a record puts its person in, by name (as long as a handle, so any org's file can be named). */
export const INTEL_AFFILIATION_MAX = INTEL_HANDLE_MAX;
/** An officer's question to a filer, and the filer's answer. */
export const INTEL_QUESTION_MAX = 1000;
export const INTEL_ANSWER_MAX = 2000;
/** A collection task's question and its detail. */
export const INTEL_TASK_QUESTION_MAX = 200;
export const INTEL_TASK_DETAIL_MAX = 2000;
/** An ask for eyes. */
export const INTEL_EYES_NOTE_MAX = 500;
/** An AI read and its model label. */
export const INTEL_AI_SUMMARY_MAX = 20000;
export const INTEL_AI_MODEL_MAX = 100;
/** A drifted source's reason. */
export const INTEL_DRIFT_REASON_MAX = 500;
/** A bulletin's window: 7 days at most. 0 is legal only for a legacy indefinite row (flagged by the sweep). */
export const BULLETIN_WINDOW_MAX_MINUTES = 10080;

// intel_subjects.handle_key is GENERATED by Postgres (lower(btrim(handle))): no code computes it. JavaScript's
// toLowerCase is not Postgres's lower() (a final sigma, the database's locale), so a key made here could miss the row
// Postgres keyed; a subject is found or made by its handle on the database side.

/**
 * An advisory v15 must never read as live (a rollback reads warrants.status): a NOTICE (v15 cannot say a positive
 * thing), one above level 0, or one under a caveat (v15 has no gate for either). v16 writes EVERY open advisory Active and a
 * closed one Cancelled (lib/db/intelAdvisories.ts statusOf; the console purge's "closed" rule relies on it), so never write one
 * of these Cancelled while open; v15 never writes a level or a caveat, so a row with either is v16's.
 */
export function heldFromV15(a: { severity: IntelAdvisorySeverity | null; level: number; caveated: boolean }): boolean {
    return a.severity === 'notice' || a.level > 0 || a.caveated;
}

/**
 * Is an advisory open? closed_at unset, and either held from v15 (heldFromV15) or a v15 status
 * that v15 read as live (Active, Standing). A row v15 wrote after the paste has no severity: its status alone decides,
 * and v15 claiming or cancelling a note closes it. intel_index_page's `is_open` is the same rule.
 */
export function isAdvisoryOpen(a: { closedAt: string | null; severity: IntelAdvisorySeverity | null; status: string; level: number; caveated: boolean }): boolean {
    if (a.closedAt !== null) return false;
    return heldFromV15(a) || a.status === 'Active' || a.status === 'Standing';
}

/**
 * The v15 status every v16 write of an advisory stores beside its own state, so a rollback reads true: open and readable
 * by v15 is Active; closed, or held from v15, is Cancelled.
 */
export function advisoryV15Status(a: { open: boolean; severity: IntelAdvisorySeverity; level: number; caveated: boolean }): 'Active' | 'Cancelled' {
    return a.open && !heldFromV15(a) ? 'Active' : 'Cancelled';
}

/** An advisory's severity, falling back to its v15 action for a row v15 wrote after the paste. */
export function advisorySeverityOf(a: { severity: IntelAdvisorySeverity | null; action: string }): IntelAdvisorySeverity {
    if (a.severity) return a.severity;
    return (SEVERITY_OF_WARRANT_ACTION as Record<string, IntelAdvisorySeverity>)[a.action] ?? 'caution';
}

/**
 * A window a bulletin may be written with (CHECK intel_bulletins_duration_window): a whole number of minutes from 0 (the
 * legacy indefinite, flagged for a human) to 7 days. createIntelBulletin refuses anything else in words.
 */
export function isBulletinWindow(n: unknown): n is number {
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= BULLETIN_WINDOW_MAX_MINUTES;
}

/** The words a refused window reads. */
export const BULLETIN_WINDOW_REFUSED = 'A bulletin needs a window of seven days or less.';

/**
 * A partner feed's bulletin window, clamped into 1 minute to 7 days: a feed never writes the indefinite 0 here, and a
 * missing, zero or broken window is 24 hours (v15's default for an import).
 */
export function feedBulletinWindowOf(raw: unknown): number {
    const n = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(n) || n <= 0) return 1440;
    return Math.min(BULLETIN_WINDOW_MAX_MINUTES, Math.max(1, Math.round(n)));
}

/**
 * A partner feed's bulletin expiry, never past now + its window: a v15 partner sends no window and pins a bulletin with
 * a far expiry, so the expiry is capped as the window is. A missing or broken expiry is now + the window.
 */
export function feedBulletinExpiryOf(raw: unknown, windowMinutes: number, nowMs: number): string {
    const cap = nowMs + windowMinutes * 60_000;
    const t = typeof raw === 'string' ? Date.parse(raw) : NaN;
    return new Date(Number.isFinite(t) ? Math.min(t, cap) : cap).toISOString();
}

/** A bulletin raised in v16 has a window of 1 minute to 7 days: never the legacy indefinite 0. */
export function isNewBulletinWindow(n: unknown): n is number {
    return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= BULLETIN_WINDOW_MAX_MINUTES;
}

// ── A bulletin's severity (the threat scale's top three) ──────────────

/** The words a bulletin raised in v16 is written with (intel_bulletins.threat_level, a free-text column). */
export const BULLETIN_SEVERITIES = ['hostile', 'caution', 'watch'] as const;
export type BulletinSeverity = (typeof BULLETIN_SEVERITIES)[number];

/** v15's five threat levels, as a bulletin written before v16 reads: ONE mapping for the server and the client. */
export const BULLETIN_SEVERITY_OF_V15: Readonly<Record<'Critical' | 'High' | 'Medium' | 'Low' | 'None', BulletinSeverity>> = Object.freeze({
    Critical: 'hostile',
    High: 'hostile',
    Medium: 'caution',
    Low: 'watch',
    None: 'watch',
});

export const isBulletinSeverity = (v: unknown): v is BulletinSeverity =>
    typeof v === 'string' && (BULLETIN_SEVERITIES as readonly string[]).includes(v);

/**
 * How a stored bulletin reads: a v16 word as it is, a v15 level through BULLETIN_SEVERITY_OF_V15 (any case), anything
 * else the quietest word (a row neither wrote is never read as more than it says).
 */
export function bulletinSeverityOf(raw: unknown): BulletinSeverity {
    if (isBulletinSeverity(raw)) return raw;
    if (typeof raw !== 'string') return 'watch';
    const key = Object.keys(BULLETIN_SEVERITY_OF_V15).find((k) => k.toLowerCase() === raw.trim().toLowerCase());
    return key ? BULLETIN_SEVERITY_OF_V15[key as keyof typeof BULLETIN_SEVERITY_OF_V15] : 'watch';
}

/** The words a refused severity reads. */
export const BULLETIN_SEVERITY_REFUSED = 'A bulletin is Hostile, Caution or Watch.';

// ── The write bounds the code holds (each a column the writers fill) ─────────────

/** A record's "what happened" (intel_reports.summary; v15's cap). */
export const INTEL_SUMMARY_MAX = 8000;
/** An advisory's reason (warrants.reason) and a field note on it. */
export const INTEL_ADVISORY_REASON_MAX = 2000;
export const INTEL_ADVISORY_NOTE_MAX = 2000;
/** A bulletin's title and body. */
export const INTEL_BULLETIN_TITLE_MAX = 200;
export const INTEL_BULLETIN_BODY_MAX = 4000;
/** How far ahead an advisory's review may be set, and where Keep and a new advisory put it by default. */
export const ADVISORY_REVIEW_MAX_DAYS = 180;
export const ADVISORY_REVIEW_DEFAULT_DAYS = 30;
/** After this many renewals with no sighting, only intel:verify may renew a bulletin. */
export const BULLETIN_UNSIGHTED_RENEWALS = 2;
