import { classificationString } from '../../../lib/classificationString';
import { levelOf, type IntelReader } from '../../../lib/intelReader';
import type { IntelAdvisoryRow, IntelAdvisoryState, IntelBulletinRow, IntelEyesRow, IntelIndexRow, IntelRecordRow, IntelSourceRow, IntelFeedRow, IntelSubjectRef } from '../../../lib/intelReads';
import { BULLETIN_UNSIGHTED_RENEWALS, type IntelSourceTier } from '../../../lib/intelVocab';
import type { WindowRailSegment } from '../../shared/ui/surface/WindowRail';
import { STANDING_WORDS, isStandingKey } from '../../shared/ui/surface/intelMeasure';
import { handleKeyOf, OWN_RECORD_PERMISSION } from '../../../lib/ownRecord';

/**
 * The rules the filing, review, advisory, bulletin, collection and sources screens draw on. Pure: no React, no fetch.
 * Every rule here is the screen's half of a server rule (the server refuses the same thing in words); none of it decides
 * what a reader may READ, which the server already did.
 */

// ── Levels and caveats ──────────────────────────────────────────────────────────────────────────────────────────────

export interface LevelDef { level: number; name: string }
/** `blocksShare`: the org marked this caveat as never leaving for a partner (security_limiting_markers.sync_restricted). */
export interface MarkerDef { id: number; name: string; code: string; blocksShare?: boolean }

/** "Level 3" when the org left a level unnamed: the ladder's number, never an empty badge (1k). */
export function levelName(level: number, ladder: readonly LevelDef[]): string {
    const named = ladder.find((l) => l.level === level)?.name?.trim();
    return named ? named : `Level ${level}`;
}

/**
 * The levels a reader may set (a filer's suggestion, an officer's acceptance, a bulletin, a task): every level at or below
 * their own, the lowest first; intel:manage sets any. Levels above the reader are not offered at all (hidden, never greyed:
 * an officer never learns a level they do not hold exists). Level 0 is always there, named or not.
 */
export function levelChoices(ladder: readonly LevelDef[], reader: Pick<IntelReader, 'level' | 'bypass'>): LevelDef[] {
    const seen = new Map<number, LevelDef>();
    seen.set(0, { level: 0, name: levelName(0, ladder) });
    for (const l of ladder) {
        const level = levelOf(l.level);
        if (level !== l.level) continue;
        if (!reader.bypass && level > reader.level) continue;
        seen.set(level, { level, name: levelName(level, ladder) });
    }
    return [...seen.values()].sort((a, b) => a.level - b.level);
}

/** The caveats a reader may put on a thing: the ones they hold (intel:manage: any). */
export function markerChoices(markers: readonly MarkerDef[], reader: Pick<IntelReader, 'held' | 'bypass'>): MarkerDef[] {
    const held = new Set(reader.held);
    return markers.filter((m) => reader.bypass || held.has(m.id));
}

/** "CONFIDENTIAL (NOFORN/SEC)": a level and caveats as every surface writes them (lib/classificationString.ts). */
export function classificationOf(level: number, markerIds: readonly number[], ladder: readonly LevelDef[], markers: readonly MarkerDef[]): string {
    const codes = markerIds.map((id) => {
        const m = markers.find((x) => x.id === id);
        return m ? (m.code.trim() !== '' ? m.code : m.name) : '';
    });
    return classificationString(levelName(level, ladder), codes);
}

/** The same string for a row the server named its caveats on (an advisory, a bulletin, a record). */
export function classificationOfRefs(level: number, refs: ReadonlyArray<{ code: string | null; name: string }>, ladder: readonly LevelDef[]): string {
    return classificationString(levelName(level, ladder), refs.map((m) => (m.code && m.code.trim() !== '' ? m.code : m.name)));
}

/**
 * The alliance share a classification gives up (1f, under "Will read as"): a caveat the org marked as never leaving keeps
 * the record home whatever an ally clears (the outbound feed drops it: lib/db/system.ts getPublicFeedData). Null when no
 * chosen caveat blocks it. Never a count of who could read it.
 */
export function shareConsequence(caveatIds: readonly number[], markers: readonly MarkerDef[]): string | null {
    const codes = caveatIds
        .map((id) => markers.find((m) => m.id === id))
        .filter((m): m is MarkerDef => m !== undefined && m.blocksShare === true)
        .map((m) => (m.code.trim() !== '' ? m.code : m.name));
    if (codes.length === 0) return null;
    return `${codes.join(' and ')} ${codes.length === 1 ? 'blocks' : 'block'} the alliance share outright: no ally receives it, whatever they clear.`;
}

/** "Suggested: Restricted." (1f), naming nobody: an officer's edit may have set it, and the row cannot say. A partner's import suggested nothing. */
export const suggestedLine = (row: Pick<IntelRecordRow, 'filer' | 'level'>, ladder: readonly LevelDef[]): string | null =>
    (row.filer ? `Suggested: ${levelName(row.level, ladder)}.` : null);

/** A level a reader may set, as given, else the highest they may (the suggestion clamped to the reader's ceiling). */
export function clampLevel(level: number, choices: readonly LevelDef[]): number {
    if (choices.some((c) => c.level === level)) return level;
    const below = choices.filter((c) => c.level <= level);
    return (below[below.length - 1] ?? choices[0] ?? { level: 0 }).level;
}

// ── Filing ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The line under an existing subject the filer picked (12c): what is already on its file, counted only over the records
 * THIS filer can read (the Index row's `records`, the server's count under their clearance). Nothing on the file they can
 * read: no line at all (never "already 0 records", never a count of what they cannot see).
 */
export function existingFileLine(row: Pick<IntelIndexRow, 'records'> | null | undefined): string | null {
    const n = row?.records ?? 0;
    if (!Number.isSafeInteger(n) || n <= 0) return null;
    return `Already ${n.toLocaleString('en-GB')} ${n === 1 ? 'record' : 'records'}. Yours joins that file rather than starting a new one.`;
}

/**
 * The rule said where a form can open a new file (Terms of Service 4.7, and never more than it): under the who of a handle
 * typed (SubjectPicker's typed entry) or of a suggestion that names no file (the encounter sheet: the MDT's nothing on file,
 * or a member who does not read the Index), never under a file picked or suggested from the record, a picker that takes only
 * a file on record, or a screen that only reads.
 */
export const NEW_FILE_RULE = 'For in-game matters only. Identify people by RSI handle and organisations by name, nothing more. Never use a file to harass anyone, or to target anyone in real life.';

export const SURENESS_CHOICES = [
    { value: 'first_hand', title: 'I was there: this happened to me', badge: 'First hand' },
    { value: 'second_hand', title: 'Someone in the org told me', badge: 'Second hand' },
    { value: 'rumour', title: 'Heard it around: worth checking', badge: 'Rumour' },
] as const;
/** The same three asked about the filer: an officer's edit of a report someone else filed. */
export const FILER_SURENESS_CHOICES = [
    { value: 'first_hand', title: 'They were there: it happened to them', badge: 'First hand' },
    { value: 'second_hand', title: 'Someone else told them', badge: 'Second hand' },
    { value: 'rumour', title: 'They heard it around: worth checking', badge: 'Rumour' },
] as const;
export type SurenessChoice = typeof SURENESS_CHOICES[number]['value'];

export const SURENESS_WORDS: Readonly<Record<SurenessChoice, string>> = Object.freeze({ first_hand: 'First hand', second_hand: 'Second hand', rumour: 'Rumour' });

/** The one-tap words of a field filing (1l). */
export const ENCOUNTER_WORDS = ['Interdicted us', 'Shot at us', 'Demanded payment', 'Just sighted', 'Helped us'] as const;

/** What an encounter says: the word tapped, then the line typed; the server's own words when neither ("Sighting logged."). */
export function encounterWhat(word: string | null, line: string): string | undefined {
    const parts = [word, line.trim()].filter((p): p is string => typeof p === 'string' && p !== '');
    return parts.length > 0 ? parts.join('. ') : undefined;
}

/**
 * "Start with" (1f, step 2): one of the encounter's five words leads what happened. A second word replaces the first one
 * tapped and keeps what the filer wrote after it; the result is held to the writer's bound.
 */
export function startWith(word: string, text: string, max: number): string {
    const lead = ENCOUNTER_WORDS.find((w) => text === w || text.startsWith(`${w}.`));
    const rest = (lead ? text.slice(lead.length).replace(/^./, '') : text).trimStart();
    return (rest === '' ? `${word}. ` : `${word}. ${rest}`).slice(0, max);
}

/**
 * The filing's honest note on a picked subject (1f "stays"): the threat word THIS filer is shown holds until an officer
 * accepts the report. A typed handle, or a subject not checked, says nothing (never a word the filer was not shown).
 */
export function staysLine(row: Pick<IntelIndexRow, 'handle' | 'word'> | null | undefined): string | null {
    if (!row || !isStandingKey(row.word)) return null;
    return `${row.handle} stays ${STANDING_WORDS[row.word]} until then.`;
}

/**
 * The filing's four steps as its strip draws them: each done or not, and the next one to fill, the first required step not
 * done (where and when is optional, so it is never the step the strip waits on, nor is how sure when `sureAsked` is false;
 * every required one done: none).
 */
export function filingSteps(done: readonly boolean[], sureAsked = true): Array<{ label: string; done: boolean; current: boolean }> {
    const labels = ['Who', 'What', 'Where', 'How sure'];
    const next = (sureAsked ? [0, 1, 3] : [0, 1]).find((i) => done[i] !== true) ?? -1;
    return labels.map((label, i) => ({ label, done: done[i] === true, current: i === next }));
}

// ── The review queue ────────────────────────────────────────────────────────────────────────────────────────────────

/** The other reports waiting on the same subject (the duplicate compare): the officer's own queue page, nothing more. */
export function sameSubjectWaiting(rows: readonly IntelRecordRow[], row: IntelRecordRow): IntelRecordRow[] {
    if (!row.subjectId) return [];
    return rows.filter((r) => r.id !== row.id && r.subjectId === row.subjectId);
}

/** The duplicate compare's heading: the number only when every queue page is loaded; while a further page waits, none. */
export function alsoWaitingHeading(shown: number, more: boolean): string {
    const head = 'Also waiting on this subject';
    return more ? head : `${head} · ${shown.toLocaleString('en-GB')}`;
}

/** "1 of 4": where the officer is in what waits for them. The total is the server's count, or the page when it could not be read. */
export function queuePosition(index: number, shown: number, counted: number | null): string {
    const total = counted !== null && counted >= shown ? counted : shown;
    return `${Math.min(index + 1, total)} of ${total.toLocaleString('en-GB')}`;
}

/**
 * The threat assessment's scale as the workbench draws it, least threat at the left: the six words of the kit (Trusted to
 * Hostile). A word drawn at its stop; anything else (not checked, not cleared) has no stop and is never placed on it.
 */
export const STANDING_SCALE = ['trusted', 'clear', 'unknown', 'watch', 'caution', 'hostile'] as const;
export function standingStop(word: unknown): number | null {
    const i = (STANDING_SCALE as readonly unknown[]).indexOf(word);
    return i >= 0 ? i : null;
}

/**
 * The desk's asks for eyes: the exact number when the read held them all; past one page, no number. None this verifier can
 * read: no line, whatever the cursor says (a cursor past asks on subjects they cannot read is no ask they can act on, and the
 * desk never differs by withheld rows).
 */
export function eyesLine(shown: number, more: boolean): string | null {
    if (shown <= 0) return null;
    if (more) return 'Asks for eyes wait';
    return `${shown.toLocaleString('en-GB')} ${shown === 1 ? 'ask' : 'asks'} for eyes`;
}

/** The desk's questions on the reader's own reports: the number read, "at least" when the read was cut. */
export function questionsLine(shown: number, cut: boolean): string | null {
    if (shown <= 0) return null;
    const n = shown.toLocaleString('en-GB');
    const what = shown === 1 && !cut ? 'question waits' : 'questions wait';
    return `${cut ? `At least ${n}` : n} ${what} on your reports`;
}

// ── Bulletins ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The ten windows. */
export const BULLETIN_WINDOWS: ReadonlyArray<{ minutes: number; label: string }> = Object.freeze([
    { minutes: 15, label: '15m' }, { minutes: 30, label: '30m' }, { minutes: 60, label: '1h' }, { minutes: 120, label: '2h' },
    { minutes: 240, label: '4h' }, { minutes: 360, label: '6h' }, { minutes: 720, label: '12h' }, { minutes: 1440, label: '24h' },
    { minutes: 4320, label: '72h' }, { minutes: 10080, label: '7d' },
]);

export const windowLabel = (minutes: number): string => BULLETIN_WINDOWS.find((w) => w.minutes === minutes)?.label ?? `${minutes}m`;

/** Hostile / Caution / Watch, the threat scale's top three. */
export const BULLETIN_SEVERITIES = [
    { value: 'hostile', label: 'Hostile' }, { value: 'caution', label: 'Caution' }, { value: 'watch', label: 'Watch' },
] as const;

/** The rail a bulletin draws: from when it was raised (or last renewed) to when it goes dark. */
export function bulletinRail(b: Pick<IntelBulletinRow, 'createdAt' | 'lastRenewedAt' | 'expiresAt' | 'severity' | 'durationMinutes'>): { startsAt: string; segments: WindowRailSegment[] } {
    const startsAt = b.lastRenewedAt ?? b.createdAt;
    const tone = b.severity === 'hostile' ? 'risk' : b.severity === 'caution' ? 'caution' : 'warn';
    return { startsAt, segments: [{ key: 'window', label: 'Live', endsAt: b.expiresAt, tone }] };
}

/** A bulletin with no end in sight (v15's indefinite, window 0): it has no rail, it says so. */
export const bulletinIndefinite = (b: Pick<IntelBulletinRow, 'durationMinutes'>): boolean => b.durationMinutes === 0;

export interface BulletinActs { renew: boolean; end: boolean; seen: boolean; remove: boolean }

/**
 * What a reader may do to a bulletin (the server's rules, so nothing is offered that would bounce): an ally's copy is
 * renewed, ended and deleted by the org that raised it. Renew and End pass the dispatcher on intel:create first
 * (api/services.ts; intel:verify implies only intel:view), then the handler on its author, an officer (intel:verify) or
 * intel:manage (lib/db/intelBulletins.ts assertMayRun); after BULLETIN_UNSIGHTED_RENEWALS renewals with no new sighting
 * only intel:verify renews. Anyone who files says "Seen it" on a running one; only intel:manage deletes, and never a
 * filed one (a filed bulletin is history: 026).
 */
export function bulletinActs(b: Pick<IntelBulletinRow, 'live' | 'own' | 'fromAlly' | 'renewalsUnsighted'>, can: (p: string) => boolean): BulletinActs {
    const ally = b.fromAlly !== null;
    const runs = b.live && !ally && can('intel:create') && (b.own || can('intel:verify') || can('intel:manage'));
    const renewable = b.renewalsUnsighted < BULLETIN_UNSIGHTED_RENEWALS || can('intel:verify');
    return {
        renew: runs && renewable,
        end: runs,
        seen: b.live && can('intel:create'),
        remove: b.live && !ally && can('intel:manage'),
    };
}

/**
 * The ally line on the Raise form: whether allies will receive it, said BEFORE it is raised. A caveated bulletin is never
 * shared (the copy would carry no caveat), so the switch is not offered with caveats on.
 */
export function allyLine(activeAllies: number, caveated: boolean, shared: boolean): string | null {
    if (activeAllies <= 0) return null;
    if (caveated) return 'With caveats on, allies will not receive it.';
    return shared
        ? `Shared with ${activeAllies === 1 ? 'your ally' : `your ${activeAllies} allies`} as well.`
        : 'Allies will not receive it.';
}

// ── Advisories ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The advisory list's header (1g "Standing advisories · 5 open"): the server's exact count of what this reader clears in
 * the scope shown, or no number at all when it could not be counted (never 0 for "could not tell").
 */
export function advisoryHeading(count: number | null, state: IntelAdvisoryState, searched: boolean): string {
    if (count === null || !Number.isSafeInteger(count) || count < 0) return 'Standing advisories';
    const n = count.toLocaleString('en-GB');
    const words = searched ? `${n} ${count === 1 ? 'matches' : 'match'}` : state === 'open' ? `${n} open` : state === 'closed' ? `${n} rescinded` : `${n} in all`;
    return `Standing advisories · ${words}`;
}

/**
 * lib/ownRecord.ts, as the server judges it (assertNoAdvisoryAboutActor): the advisory names the reader's own verified handle
 * and is not an org's, and the reader is no admin.
 */
export function aboutReader(a: Pick<IntelAdvisoryRow, 'handle' | 'subject'>, ownHandle: string | null | undefined, can: (p: string) => boolean): boolean {
    const own = handleKeyOf(ownHandle);
    return own !== null && handleKeyOf(a.handle) === own && a.subject?.kind !== 'org' && !can(OWN_RECORD_PERMISSION);
}

export interface AdvisoryActs { amend: boolean; rescind: boolean; keep: boolean }

const REVIEW_SOON_MS = 7 * 86_400_000;

/**
 * Amend, Rescind and Keep on their gates (warrant:manage, and intel:view to read it at all): only an OPEN advisory; a
 * partner's changes at its source; Keep answers a review, so it shows once the review is due or within seven days of it.
 * An advisory about the reader is someone else's to amend or rescind (aboutReader); Keep changes nothing said, so it
 * stays.
 */
export function advisoryActs(a: Pick<IntelAdvisoryRow, 'open' | 'foreign' | 'reviewDueAt'>, can: (p: string) => boolean, now: number, about = false): AdvisoryActs {
    const manage = can('warrant:manage') && can('intel:view');
    const due = a.reviewDueAt !== null && Date.parse(a.reviewDueAt) - now <= REVIEW_SOON_MS;
    return {
        amend: manage && a.open && !a.foreign && !about,
        rescind: manage && a.open && !about,
        keep: manage && a.open && !a.foreign && due,
    };
}

const DAY_MS = 86_400_000;
/** A date input's value (YYYY-MM-DD) for a day `days` from `now`, in the reader's own calendar. */
export const dayValue = (now: number, days: number): string => {
    const d = new Date(now + days * DAY_MS);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** A review date as the server takes it: the end of that day in the reader's zone; nothing for an empty field. */
export const reviewInstant = (day: string): string | undefined => (/^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T23:59:00`).toISOString() : undefined);

export const ADVISORY_SEVERITIES = [
    { value: 'extreme', label: 'Extreme', tone: 'risk' }, { value: 'high', label: 'High', tone: 'caution' },
    { value: 'caution', label: 'Caution', tone: 'warn' }, { value: 'notice', label: 'Notice', tone: 'info' },
] as const;

// ── Collection ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** The Collection header (1l "Collection · 2 open tasks"): the exact count, or no number when it could not be counted. */
export function collectionHeading(state: 'open' | 'closed', count: number | null): string {
    if (state === 'closed') return 'Collection · closed tasks';
    if (count === null || !Number.isSafeInteger(count) || count < 0) return 'Collection · open tasks';
    return `Collection · ${count.toLocaleString('en-GB')} open ${count === 1 ? 'task' : 'tasks'}`;
}

/** 1l's "1 report in · 1 rejected": the reports filed against a task this reader clears. Nothing when none, or not counted. */
export function taskAnswersLine(a: { in: number; rejected: number } | null): string | null {
    if (a === null || (a.in === 0 && a.rejected === 0)) return null;
    const parts: string[] = [];
    if (a.in > 0) parts.push(`${a.in.toLocaleString('en-GB')} ${a.in === 1 ? 'report' : 'reports'} in`);
    if (a.rejected > 0) parts.push(`${a.rejected.toLocaleString('en-GB')} rejected`);
    return parts.join(' · ');
}

/**
 * The asks for eyes on the page shown, under their subjects, each subject where its newest ask fell (the read is
 * newest first). Only the page shown: never a count of the asks on a subject.
 */
export function eyesBySubject(rows: readonly IntelEyesRow[]): Array<{ subject: IntelSubjectRef; asks: IntelEyesRow[] }> {
    const groups = new Map<string, { subject: IntelSubjectRef; asks: IntelEyesRow[] }>();
    for (const r of rows) {
        const g = groups.get(r.subject.id);
        if (g) g.asks.push(r);
        else groups.set(r.subject.id, { subject: r.subject, asks: [r] });
    }
    return [...groups.values()];
}

// ── Sources ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What one record from a source of this tier is worth (a blocked source's items are hidden entirely). */
export const TIER_WEIGHT_WORDS: Readonly<Record<IntelSourceTier, string>> = Object.freeze({ trusted: '1.0', accepted: '0.5', review: '0.0', blocked: 'Hidden' });

/**
 * "92% agreed over 61 subjects", "Not enough overlap (3 shared)" or "Not measured yet": a measured rate only, never a guess,
 * and a source the nightly never measured (agreementAt null) never drawn as one measured with too few shared subjects. A
 * caller that reads no agreementAt passes none and gets the plain words.
 */
export function agreementWords(s: Pick<IntelSourceRow, 'agreementRate' | 'agreementOverlap'> & { agreementAt?: string | null }): string {
    if (s.agreementRate !== null && Number.isFinite(s.agreementRate)) {
        const pct = Math.round(Math.max(0, Math.min(1, s.agreementRate)) * 100);
        return s.agreementOverlap !== null ? `${pct}% agreed over ${s.agreementOverlap.toLocaleString('en-GB')} subjects` : `${pct}% agreed`;
    }
    if (s.agreementAt === null) return 'Not measured yet';
    const shared = s.agreementOverlap;
    if (s.agreementAt !== undefined && shared !== null && Number.isSafeInteger(shared) && shared >= 0) return `Not enough overlap (${shared.toLocaleString('en-GB')} shared)`;
    return 'Not enough overlap';
}

/**
 * The line under a source's name (1k): a blocked source says when and why it was blocked; one that drifted down a tier,
 * when and why; otherwise its kind and, where agreement was measured, how many subjects we share with it.
 */
export function sourceMeta(l: Pick<SourceLine, 'kind' | 'tier' | 'tiered' | 'row'>, day: (iso: string) => string): string {
    const r = l.row;
    if (l.tier === 'blocked') return [r ? `Blocked ${day(r.setAt)}` : 'Blocked', r?.driftReason ?? null].filter(Boolean).join(' · ');
    if (r?.driftedAt) return [`Drifted ${day(r.driftedAt)}`, r.driftReason].filter(Boolean).join(' · ');
    const kind = l.kind === 'feed' ? (l.tiered ? 'Feed' : 'Feed · no tier set') : 'Partner org';
    const shared = r?.agreementOverlap ?? null;
    return shared !== null && shared > 0 ? `${kind} · ${shared.toLocaleString('en-GB')} shared ${shared === 1 ? 'subject' : 'subjects'}` : kind;
}

export interface SourceLine {
    key: string;
    name: string;
    kind: 'partner' | 'feed';
    tier: IntelSourceTier;
    /** Whether a tier row stands. */
    tiered: boolean;
    row: IntelSourceRow | null;
    partnerOrganizationId: string | null;
    feedId: string | null;
}

/**
 * Who we take intel from: every tier row, and every feed of ours with no tier row (it reads as Review, weighing nothing,
 * until a tier is set). A feed that names a tiered partner is that partner's line.
 */
export function sourceLines(rows: readonly IntelSourceRow[], feeds: readonly IntelFeedRow[]): SourceLine[] {
    const out: SourceLine[] = rows.map((r) => ({
        key: `tier-${r.id}`,
        name: r.partnerName ?? r.feed?.label ?? 'A partner no longer linked',
        kind: r.feed ? 'feed' : 'partner',
        tier: r.tier,
        tiered: true,
        row: r,
        partnerOrganizationId: r.partnerOrganizationId,
        feedId: r.feed?.id ?? null,
    }));
    const tieredFeeds = new Set(rows.map((r) => r.feed?.id).filter((v): v is string => typeof v === 'string'));
    const tieredPartners = new Set(rows.map((r) => r.partnerOrganizationId).filter((v): v is string => typeof v === 'string'));
    for (const f of feeds) {
        if (tieredFeeds.has(f.id) || (f.partnerOrganizationId && tieredPartners.has(f.partnerOrganizationId))) continue;
        // A feed that names a partner is tiered as that partner (one tier per partner org); one that names none, as itself.
        out.push({ key: `feed-${f.id}`, name: f.label, kind: 'feed', tier: 'review', tiered: false, row: null, partnerOrganizationId: f.partnerOrganizationId, feedId: f.partnerOrganizationId ? null : f.id });
    }
    return out;
}
