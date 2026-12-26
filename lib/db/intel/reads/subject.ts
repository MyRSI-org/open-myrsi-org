// A subject's file (the dossier head) and its peek. ONE 404 for a subject that is missing, another org's, or one the
// reader can see nothing about (no record that is not a decision record, no advisory they clear: the Index's own listing
// rule, so a subject that never lists never opens, and a reader never learns the handle of a subject whose every record is
// above them). The assessment is the subject's ONE row, projected for this reader (lib/intelAssessment.ts); nothing here
// recomputes it. What is above the reader is said only here, as hatched rows and a count.
import { listMetaOf } from '../../../listMeta.js';
import { boardWord } from '../../../intelStanding.js';
import { projectAssessment, readableRow, saysNothingOffBoard, shownWordOf, type StoredOverride, type StoredStanding } from '../../../intelAssessment.js';
import { clearsDraws, levelOf, type IntelReader } from '../../../intelReader.js';
import { INTEL_WORDS, type IntelAdvisorySeverity, type IntelConfidence, type IntelRecordKind, type IntelWord } from '../../../intelVocab.js';
import type { IntelPeek, IntelPerson, IntelSubjectFile, IntelSubjectRef, IntelWithheldRow } from '../../../intelReads.js';
import { INTEL_CHANGES_SHOWN, INTEL_CHANGES_WALK_MAX, isIntelUuid } from '../../../intelReads.js';
import {
    ADVISORIES, advisoriesBlockedTree, applyTrees, beforeTree, clearedLegs, IntelReadError, legSelect, mergeNewestFirst, narrowToLeg, oneOf,
    readBlockedSources, readPeople, RECORDS, recordsBlockedTree, requireOrg, rowsOf, selectFrom,
    type BlockedSources, type GatedTable,
} from './common.js';
import { countAllRecords, countClearedRecords, hydrateRecords, readClearedRecordRows, readWithheldRecords } from './records.js';
import {
    countAllAdvisories, countClearedAdvisories, hydrateAdvisories, readAdvisoryRows, readWithheldAdvisories,
} from './advisories.js';
import { readBulletinsPage } from './bulletins.js';
import { readTasksPage } from './tasks.js';
import { WITHHELD_ROWS_MAX } from './records.js';
import { readWikiCitedBy } from '../../wikiCitedBy.js';
import { atPace, type ReadPace } from '../../readPace.js';
import type { WikiViewerCtx } from '../../wikiGate.js';

const SUBJECT_COLS = 'id, kind, handle, override_word, override_reason, override_level, override_by, override_at, created_at';
export const STANDING_COLS = 'subject_id, score, decay_words, decay_at, override_word, confidence, reporters, lines, max_level, markers, clock_at, held, computed_at';

interface SubjectRaw {
    id: string; kind: string; handle: string; override_word: string | null; override_reason: string | null;
    override_level: number | null; override_by: number | null; override_at: string | null; created_at: string;
}

export interface StandingRaw {
    subject_id: string; score: number | string; decay_words: string[]; decay_at: string[]; override_word: string | null;
    confidence: string; reporters: number | string; lines: unknown; max_level: number; markers: unknown[];
    clock_at: string | null; held: boolean; computed_at: string;
}

const isWord = (v: unknown): v is IntelWord => typeof v === 'string' && (INTEL_WORDS as readonly string[]).includes(v);

/** A stored row, mapped. A row that does not parse reads as none (not checked), never as a guessed word. */
export function toStoredStanding(r: StandingRaw | null): StoredStanding | null {
    if (!r) return null;
    const row: StoredStanding = {
        score: Number(r.score),
        decayWords: Array.isArray(r.decay_words) ? r.decay_words as IntelWord[] : [],
        decayAt: Array.isArray(r.decay_at) ? r.decay_at : [],
        overrideWord: r.override_word === null ? null : isWord(r.override_word) ? r.override_word : ('?' as IntelWord),
        confidence: r.confidence as IntelConfidence,
        reporters: Number(r.reporters),
        lines: Array.isArray(r.lines) ? r.lines : [],
        maxLevel: levelOf(r.max_level),
        // A NULL or a non-integer in the stored markers is kept as a marker nobody holds (the row is then withheld).
        markers: Array.isArray(r.markers) ? r.markers.map((m) => (typeof m === 'number' && Number.isSafeInteger(m) ? m : -1)) : [-1],
        clockAt: r.clock_at,
        held: r.held === true,
        computedAt: r.computed_at,
    };
    return readableRow(row) && Number.isFinite(row.score) && Number.isFinite(row.reporters) ? row : null;
}

async function readSubjectRow(organizationId: string, id: string): Promise<SubjectRaw | null> {
    return oneOf<SubjectRaw>(await selectFrom('intel_subjects', SUBJECT_COLS).eq('organization_id', organizationId).eq('id', id).maybeSingle(), 'the subject');
}

/** The subject's one row (strict: a failed read throws; no row is null, read as not checked). */
export async function readStandingRow(organizationId: string, subjectId: string): Promise<StoredStanding | null> {
    const raw = oneOf<StandingRaw>(await selectFrom('intel_standings', STANDING_COLS).eq('organization_id', organizationId).eq('subject_id', subjectId).maybeSingle(), 'the assessment');
    return toStoredStanding(raw);
}

const overrideOf = (s: SubjectRaw): StoredOverride | null =>
    isWord(s.override_word) && s.override_reason !== null && s.override_at !== null
        ? { word: s.override_word, reason: s.override_reason, level: levelOf(s.override_level), at: s.override_at, byId: s.override_by }
        : null;

const refOf = (s: SubjectRaw): IntelSubjectRef => ({ id: s.id, kind: s.kind === 'org' ? 'org' : 'person', handle: s.handle });

/** What the reader can see about a subject, counted exactly (the legs, the gate in SQL). */
export interface SubjectSight {
    /** Records they clear, decision records included for a board reader (the Index row's `records`). */
    records: number;
    /** Records and advisories they clear that put the subject on the Index (no decision records). */
    listing: number;
    /** Records (not decision records) and advisories above them. */
    above: number;
}

/** `pace`: the five counts at once (every screen), or one at a time (a search); the same counts either way. */
export async function readSubjectSight(organizationId: string, reader: IntelReader, blocked: BlockedSources, subjectId: string, pace?: ReadPace): Promise<SubjectSight> {
    const [clearedNd, clearedAll, totalNd, clearedA, totalA] = await atPace<number | null>(pace, [
        () => countClearedRecords(organizationId, reader, blocked, { subjectId, noDecisions: true }, pace),
        () => (reader.board ? countClearedRecords(organizationId, reader, blocked, { subjectId }, pace) : Promise.resolve(null)),
        () => countAllRecords(organizationId, reader, blocked, { subjectId, noDecisions: true }),
        () => countClearedAdvisories(organizationId, reader, blocked, { subjectId, state: 'all' }),
        () => countAllAdvisories(organizationId, blocked, { subjectId, state: 'all' }),
    ]) as [number, number | null, number, number, number];
    const above = Math.max(0, totalNd - clearedNd) + Math.max(0, totalA - clearedA);
    return { records: clearedAll ?? clearedNd, listing: clearedNd + clearedA, above };
}

/** A subject this reader may open (it exists in the org and they can see something on it), or null (the ONE 404). */
export async function readSubjectSightFor(organizationId: string, reader: IntelReader, subjectId: string): Promise<SubjectSight | null> {
    requireOrg(organizationId, 'readSubjectSightFor');
    const subject = await readSubjectRow(organizationId, subjectId);
    if (!subject) return null;
    const sight = await readSubjectSight(organizationId, reader, await readBlockedSources(organizationId), subjectId);
    return sight.listing > 0 ? sight : null;
}

/** Subject ids one listing read asks about at once (one `in` list). */
const LISTED_CHUNK = 100;
/** Rows one page of a listing read holds (PostgREST's ceiling). */
const LISTED_PAGE = 1000;

/**
 * Which of these subjects the reader may open: `readSubjectSight`'s `listing > 0` (a record that is not a decision record,
 * or an advisory, they clear), read for many subjects at once. Each leg of each table reads subject ids alone; a full page
 * drops the subjects it found and asks again, so no cap cuts the answer. An empty list still asks, so the request caution
 * check reads the same tables whatever its lookup found. A failed read throws. `pace`: every leg of every table at once (the
 * screens), or one statement at a time (a search); the same set either way.
 */
export async function readListedSubjects(organizationId: string, reader: IntelReader, blocked: BlockedSources, subjectIds: readonly string[], pace?: ReadPace): Promise<Set<string>> {
    requireOrg(organizationId, 'readListedSubjects');
    const listed = new Set<string>();
    const ids = [...new Set(subjectIds)];
    const chunks: string[][] = [];
    for (let i = 0; i < ids.length; i += LISTED_CHUNK) chunks.push(ids.slice(i, i + LISTED_CHUNK));
    if (chunks.length === 0) chunks.push([]);
    const recordsTree = recordsBlockedTree(blocked);
    const advisoriesTree = advisoriesBlockedTree(blocked);
    const tables: Array<{ t: GatedTable; trees: string[]; noDecisions: boolean }> = [
        { t: RECORDS, trees: recordsTree ? [recordsTree] : [], noDecisions: true },
        { t: ADVISORIES, trees: advisoriesTree ? [advisoriesTree] : [], noDecisions: false },
    ];
    await atPace(pace, chunks.flatMap((chunk) => tables.flatMap((src) => clearedLegs(reader).map((leg) => async () => {
        let ask = chunk;
        for (;;) {
            let q = selectFrom(src.t.table, legSelect('subject_id', leg, src.t)).eq('organization_id', organizationId).in('subject_id', ask);
            if (src.noDecisions) q = q.neq('record_kind', 'decision');
            const rows = rowsOf<{ subject_id: string | null }>(
                await narrowToLeg(q, leg, src.t, reader, src.trees).order('subject_id', { ascending: true }).limit(LISTED_PAGE),
                'the subjects you can open');
            for (const r of rows) if (r.subject_id) listed.add(r.subject_id);
            if (rows.length < LISTED_PAGE) return;
            // Every row's subject was in `ask`, so a full page always finds one: the next ask is shorter.
            ask = ask.filter((id) => !listed.has(id));
            if (ask.length === 0) return;
        }
    }))));
    return listed;
}

/**
 * Which of these subjects the reader may open (the file's ONE 404 rule, readListedSubjects), each with its handle and kind,
 * for the recents' re-check. Another org's subject, one the reader may not open and none at all are simply absent, and the
 * listing read is asked whatever the lookup found. A failed read throws.
 */
export async function readOpenableSubjectRefs(organizationId: string, reader: IntelReader, ids: readonly string[]): Promise<IntelSubjectRef[]> {
    requireOrg(organizationId, 'readOpenableSubjectRefs');
    const wanted = [...new Set(ids.filter(isIntelUuid).map((id) => id.toLowerCase()))];
    const rows = wanted.length === 0 ? [] : rowsOf<{ id: string; kind: string; handle: string }>(await selectFrom('intel_subjects', 'id, kind, handle')
        .eq('organization_id', organizationId).in('id', wanted).order('id', { ascending: true }).limit(wanted.length), 'the subjects');
    const listed = await readListedSubjects(organizationId, reader, await readBlockedSources(organizationId), rows.map((r) => r.id));
    return rows.filter((r) => listed.has(r.id) && typeof r.handle === 'string')
        .map((r) => ({ id: r.id.toLowerCase(), kind: r.kind === 'org' ? 'org' as const : 'person' as const, handle: r.handle }));
}

const CHANGES_READ = 50;
const CHANGES_SHOWN = INTEL_CHANGES_SHOWN;
const AI_READS = 20;

/**
 * `intel_subject?id=`: the dossier head for this reader at `now` (the server's clock), or null (ONE 404).
 */
/**
 * The dossier head for this reader, or null (the ONE 404). `citer` is the acting member as the Wiki reads them: Cited by is
 * read only after the subject opens, through the Wiki's own gate; without one (or for a reader who does not read the Wiki) it
 * is null.
 */
export async function readSubjectFile(organizationId: string, reader: IntelReader, subjectId: string, now: string, citer: WikiViewerCtx | null = null): Promise<IntelSubjectFile | null> {
    requireOrg(organizationId, 'readSubjectFile');
    const subject = await readSubjectRow(organizationId, subjectId);
    if (!subject) return null;
    const blocked = await readBlockedSources(organizationId);
    const sight = await readSubjectSight(organizationId, reader, blocked, subjectId);
    if (sight.listing === 0) return null;

    const [standing, withheld, advisories, bulletins, tasks, watching, changes, aiRead, citedBy] = await Promise.all([
        readStandingRow(organizationId, subjectId),
        sight.above > 0 ? readWithheldRows(organizationId, reader, blocked, subjectId) : Promise.resolve([] as IntelWithheldRow[]),
        readAdvisoryRows(organizationId, reader, blocked, { subjectId, state: 'all', before: null, limit: 50 })
            .then(async ({ rows }) => hydrateAdvisories(organizationId, reader, rows)),
        readBulletinsPage(organizationId, reader, { state: 'any', subjectId, before: null, limit: 25, now }),
        readTasksPage(organizationId, reader, { state: 'open', subjectId, before: null, limit: 25 }),
        readWatching(organizationId, reader, subjectId),
        readChanges(organizationId, reader, subjectId),
        readAiRead(organizationId, reader, subjectId),
        readWikiCitedBy(organizationId, citer, subjectId),
    ]);

    const override = overrideOf(subject);
    const assessment = projectAssessment(standing, override, reader, now);
    let overrideBy: IntelPerson | null = null;
    if (assessment.state === 'checked' && assessment.override && assessment.override.byId !== null) {
        overrideBy = (await readPeople(organizationId, [assessment.override.byId])).get(assessment.override.byId) ?? null;
    }
    return {
        subject: { ...refOf(subject), createdAt: subject.created_at },
        assessment,
        overrideBy,
        records: sight.records,
        above: sight.above,
        withheld,
        withheldMeta: listMetaOf(withheld, WITHHELD_ROWS_MAX, (r) => r.at),
        advisories,
        advisoriesMeta: listMetaOf(advisories, 50, (r) => r.createdAt),
        bulletins: bulletins.rows,
        bulletinsMeta: bulletins.meta,
        tasks: tasks.rows,
        tasksMeta: tasks.meta,
        watching,
        changes,
        // Decided from what this reader is shown alone, never from change rows they may not see; off the board a path that
        // reads UNKNOWN throughout says nothing.
        changesCut: changes.length === 0 && assessment.state === 'checked' && readableRow(standing) && !saysNothingOffBoard(standing, reader),
        aiRead,
        citedBy,
    };
}

/** The newest withheld records and advisories, merged, as hatched rows; nothing but the five fields leaves. */
async function readWithheldRows(organizationId: string, reader: IntelReader, blocked: BlockedSources, subjectId: string): Promise<IntelWithheldRow[]> {
    const [recs, advs] = await Promise.all([
        readWithheldRecords(organizationId, reader, blocked, subjectId, WITHHELD_ROWS_MAX),
        readWithheldAdvisories(organizationId, reader, blocked, subjectId, WITHHELD_ROWS_MAX),
    ]);
    return mergeNewestFirst([recs, advs], (r) => r.at, (r) => r._id, WITHHELD_ROWS_MAX)
        .map((r) => ({ kind: r.kind, level: r.level, at: r.at, reason: r.reason, grantor: r.grantor }));
}

async function readWatching(organizationId: string, reader: IntelReader, subjectId: string): Promise<boolean> {
    if (reader.id === null) return false;
    const row = oneOf<{ subject_id: string }>(await selectFrom('intel_watch', 'subject_id')
        .eq('organization_id', organizationId).eq('subject_id', subjectId).eq('user_id', reader.id).maybeSingle(), 'whether you watch the subject');
    return row !== null;
}

/**
 * The word's history this reader may see: a change whose cause they do not clear is left out; the board's words mapped. The
 * log is paged newest first (CHANGES_READ a page) until CHANGES_SHOWN moves the reader clears or its end, at most
 * INTEL_CHANGES_WALK_MAX rows (changes above the reader never cut the older moves they clear). Nothing here says whether a row
 * was left out: the file's changesCut is decided from what the reader is shown (readSubjectFile).
 */
async function readChanges(organizationId: string, reader: IntelReader, subjectId: string): Promise<IntelSubjectFile['changes']> {
    type ChangeRow = { id: number | string; from_word: string | null; to_word: string; cause: string; cause_max_level: number; cause_markers: unknown[]; at: string };
    const out: IntelSubjectFile['changes'] = [];
    let before: { at: string; id: string } | null = null;
    for (let walked = 0; walked < INTEL_CHANGES_WALK_MAX && out.length < CHANGES_SHOWN;) {
        const base = selectFrom('intel_standing_changes', 'id, from_word, to_word, cause, cause_max_level, cause_markers, at')
            .eq('organization_id', organizationId)
            .eq('subject_id', subjectId);
        const rows: ChangeRow[] = rowsOf<ChangeRow>(await applyTrees(base, before ? [beforeTree('at', before)] : [])
            .order('at', { ascending: false })
            .order('id', { ascending: false })
            .limit(CHANGES_READ), 'the assessment history');
        walked += rows.length;
        for (const r of rows) {
            if (!isWord(r.to_word) || !(r.from_word === null || isWord(r.from_word))) continue;
            if ((r.cause === 'commercial' && !reader.board)
                || !clearsDraws(reader, { level: r.cause_max_level, markers: Array.isArray(r.cause_markers) ? r.cause_markers : [null] })) {
                continue;
            }
            const to = boardWord(r.to_word, reader.board);
            const from = r.from_word === null ? null : boardWord(r.from_word, reader.board);
            if (from === to) continue;
            out.push({ from, to, cause: r.cause, at: r.at });
            if (out.length >= CHANGES_SHOWN) break;
        }
        const last = rows[rows.length - 1];
        if (rows.length < CHANGES_READ || !last) break;
        before = { at: last.at, id: String(last.id) };
    }
    return out;
}

/** The level a stored AI read holds until its check passes (equals AI_READ_SEALED.level in lib/db/intelAiRead.ts, which imports this file). */
export const AI_READ_SEALED_LEVEL = 2_147_483_647;

/**
 * The newest cached AI read this reader clears everything of (its generator's draws); none otherwise, and no count. A row
 * still at the sealed basis (lib/db/intelAiRead.ts AI_READ_SEALED: a press in flight, or one refused or failed whose drop or
 * opening failed) is no one's read, not even an intel:manage reader's. The level is judged in SQL and the caveats here, and
 * the reads (one per generator) are walked newest first a page at a time, so an older read the reader clears is never missed.
 */
async function readAiRead(organizationId: string, reader: IntelReader, subjectId: string): Promise<IntelSubjectFile['aiRead']> {
    type AiReadRow = { id: string; summary: string; model: string; generated_at: string; used_max_level: number; used_markers: unknown[] };
    let after: AiReadRow | null = null;
    for (;;) {
        let q = selectFrom('intel_ai_reads', 'id, summary, model, generated_at, used_max_level, used_markers')
            .eq('organization_id', organizationId)
            .eq('subject_id', subjectId)
            .lt('used_max_level', reader.bypass ? AI_READ_SEALED_LEVEL : Math.min(reader.level + 1, AI_READ_SEALED_LEVEL));
        if (after) q = q.or(`generated_at.lt."${after.generated_at}",and(generated_at.eq."${after.generated_at}",id.lt.${after.id})`);
        const rows: AiReadRow[] = rowsOf<AiReadRow>(await q.order('generated_at', { ascending: false }).order('id', { ascending: false }).limit(AI_READS), 'the AI read');
        const read = rows.find((r) => clearsDraws(reader, { level: r.used_max_level, markers: Array.isArray(r.used_markers) ? r.used_markers : [null] }));
        if (read) return { summary: read.summary, model: read.model, generatedAt: read.generated_at };
        if (rows.length < AI_READS) return null;
        after = rows[rows.length - 1];
    }
}

const SEVERITY_RANK: Readonly<Record<IntelAdvisorySeverity, number>> = { extreme: 4, high: 3, caution: 2, notice: 1 };

/** `intel_peek?id=`: the chip's peek, under the dossier's ONE 404. */
export async function readPeek(organizationId: string, reader: IntelReader, subjectId: string, now: string): Promise<IntelPeek | null> {
    requireOrg(organizationId, 'readPeek');
    const subject = await readSubjectRow(organizationId, subjectId);
    if (!subject) return null;
    const blocked = await readBlockedSources(organizationId);
    const sight = await readSubjectSight(organizationId, reader, blocked, subjectId);
    if (sight.listing === 0) return null;
    const [standing, latest, open, seen] = await Promise.all([
        readStandingRow(organizationId, subjectId),
        readClearedRecordRows(organizationId, reader, blocked, { subjectId, before: null, limit: 2, noDecisions: true })
            .then(({ rows }) => hydrateRecords(organizationId, reader, rows)),
        readAdvisoryRows(organizationId, reader, blocked, { subjectId, state: 'open', before: null, limit: 25 })
            .then(({ rows }) => hydrateAdvisories(organizationId, reader, rows)),
        // Last seen (and the chip's hostile pulse) is the newest record that stands, accepted or still waiting; a
        // rejected or withdrawn one never says the subject was seen.
        readClearedRecordRows(organizationId, reader, blocked, { subjectId, before: null, limit: 1, noDecisions: true, states: ['accepted', 'unverified'] })
            .then(({ rows }) => rows[0] ?? null),
    ]);
    const assessment = projectAssessment(standing, overrideOf(subject), reader, now);
    const strongest = [...open].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || (a.createdAt < b.createdAt ? 1 : -1))[0] ?? null;
    const word = shownWordOf(standing, reader, now);
    if (assessment.state === 'checked' && assessment.word !== word) throw new IntelReadError('the assessment (two readings)');
    return {
        subject: refOf(subject),
        word,
        confidence: assessment.state === 'checked' ? assessment.confidence : null,
        records: sight.records,
        lastAt: seen ? seen.occurred_at ?? seen.created_at : null,
        advisory: strongest ? { severity: strongest.severity, instruction: strongest.instruction } : null,
        // Each row's state and filer are the hydrated row's, the same the dossier shows this reader (12d's "— Jor Hemwick, 8
        // days ago, accepted"): nothing the reader's own dossier would not say.
        latest: latest.map((r) => ({
            id: r.id, kind: r.kind as IntelRecordKind, summary: r.summary.slice(0, 160), at: r.occurredAt ?? r.createdAt,
            state: r.state, by: r.filer?.name ?? r.sourceLabel ?? null,
        })),
    };
}
