/**
 * Intelligence: the request caution check, read for ONE viewer. What a request's window row, its detail and the status
 * writer's decision record know about the client from Intelligence, and nothing else.
 *
 * WHO. Only a holder of `intel:view` (the resolved set, `permissionSatisfied`), with Intelligence on, who is not the
 * requester (their own request, or a client handle that is their own) and not on the system Client ROLE (a Client role
 * that cannot be placed fails closed). Anyone else gets no field at all: never a word, never "not checked".
 *
 * WHAT. The client's subject is the person subject whose handle the database matches case-insensitively (no code
 * computes the subject's key). The word is the subject's ONE row read through the board mapping: CLEAR and TRUSTED only
 * to a request-board reader.
 *   - The rail (`riskVerdict`, the detail) shows only when the viewer may open the subject, the Index's listing rule
 *     (`readListedSubjects`: a record that is not a decision record, or an advisory, they clear); never a withheld
 *     count.
 *   - A window row (`assessment`) carries the word when the viewer clears everything the row draws on (then the word says
 *     nothing they cannot read; an UNKNOWN there is no word at all), else when they may open the subject (the same listing
 *     rule, read for every subject of the window in one batched read: no cap).
 * A client with no file and a client whose file the viewer may not see read ALIKE, on every row and in every failure. So
 * the reads after the subject lookup run whatever it found (an empty list still asks), and when any of them fails, or the
 * lookup cannot place a handle, every row without a word reads `not_checked`, the no-file rows too. A read that fails, a
 * switch that cannot be read, a subject the lookup cannot place, a subject with no row yet, all read `not_checked`; never
 * through safeFetch, never a confident clear.
 *
 * `clientHasHistory`: for a request-board reader, whether a registered client has a close of ANOTHER request, exactly, or
 * null when it could not be told.
 */
import { getSystemRoles, moduleSwitchOf } from './common.js';
import { escapeLikePattern, quoteFilterValue, refusedEmbed } from '../pgrest.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { canReadRequestBoard } from './requestScope.js';
import { clearsDraws, intelReaderOf, type IntelReader, type IntelReaderSource } from '../intelReader.js';
import { projectAssessment, shownWordOf, type StoredStanding } from '../intelAssessment.js';
import {
    STANDING_COLS, readListedSubjects, readSubjectSight, toStoredStanding, type StandingRaw,
} from './intel/reads/subject.js';
import { IntelReadError, oneOf, readBlockedSources, rowsOf, selectFrom, type BlockedSources } from './intel/reads/common.js';
import { readDoor } from './readPace.js';
import { startRead } from '../startRead.js';
import { TERMINAL_REQUEST_STATUSES } from '../requestStates.js';
import type { RequestAssessment, RequestRiskVerdict, ServiceRequestStatus } from '../../types.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.requestCaution' });

/** The viewer as the request readers and the status writer hold them (db.getUserById → toUser, or payload.user). */
export type CautionViewer = (IntelReaderSource & { roleId?: number | null; rsiHandle?: string | null }) | null | undefined;

/** A request's client: the registered member's id (null for a walk-in) and the handle the request names. */
export interface RequestClientRef {
    readonly clientId?: number | null;
    readonly handle: string;
}

export interface ClientSubject {
    readonly id: string;
    readonly kind: 'person' | 'org';
    readonly handle: string;
}

const NOT_CHECKED: RequestRiskVerdict = Object.freeze({ state: 'not_checked' as const });

/** Handles one subject lookup asks for at once (one `.or()` tree), and the lookups in flight at once. */
const SUBJECT_LOOKUP_CHUNK = 50;
const SUBJECT_LOOKUPS_MOST = 4;
/** Subject ids one standings read asks for at once. */
const STANDINGS_CHUNK = 100;
/** The window's history read: one page of other closes (PostgREST's ceiling); past it a row it could not decide is null. */
const HISTORY_READ_MAX = 1000;

/** Attribution only: which typed handle a row the DATABASE matched belongs to. Never used to find a row. */
const sameHandle = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

const chunksOf = <T,>(xs: readonly T[], n: number): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
    return out;
};

/** Is this viewer the request's requester (their own request, or the client handle is their own)? */
export function isRequester(viewer: CautionViewer, client: RequestClientRef): boolean {
    if (!viewer) return false;
    if (typeof viewer.id === 'number' && typeof client.clientId === 'number' && viewer.id === client.clientId) return true;
    const own = typeof viewer.rsiHandle === 'string' ? viewer.rsiHandle.trim() : '';
    return own !== '' && sameHandle(own, client.handle);
}

/** The system Client role's id, or null when it cannot be placed (the callers fail closed on null). */
async function clientRoleIdOf(organizationId: string): Promise<number | null> {
    try {
        const id = (await getSystemRoles(organizationId))?.client?.id;
        return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
    } catch (err) {
        log.warn('caution check: the Client role could not be read; nothing is shown', { organizationId, err });
        return null;
    }
}

/**
 * May this viewer have the caution check at all: 'off' (no field), 'on', or 'unknown' (they may, but the Intelligence switch
 * could not be read: not checked).
 */
export async function cautionGate(organizationId: string, viewer: CautionViewer): Promise<'off' | 'on' | 'unknown'> {
    if (!viewer || typeof viewer.id !== 'number') return 'off';
    if (!permissionSatisfied(viewer.permissions ?? [], 'intel:view')) return 'off';
    const clientRoleId = await clientRoleIdOf(organizationId);
    if (clientRoleId === null || viewer.roleId === clientRoleId) return 'off';
    let on: boolean | null;
    try { on = await moduleSwitchOf(organizationId, 'intel'); } catch { on = null; }
    return on === true ? 'on' : on === null ? 'unknown' : 'off';
}

/**
 * Each typed handle's person subject: the subject, null (none on file), or 'unknown' (the lookup could not place it). The
 * match is the database's (ILIKE on the escaped handle, a quoted value inside the tree); the chunks run together, and a
 * failed read throws.
 */
export async function findClientSubjects(organizationId: string, handles: readonly string[]): Promise<Map<string, ClientSubject | null | 'unknown'>> {
    if (!organizationId) throw new Error('findClientSubjects: organizationId is required');
    return placeHandles(await readHandleRows<SubjectRow>(organizationId, handles, SUBJECT_COLS));
}

interface SubjectRow { id: string; kind: string; handle: string }
interface HandleRows<R extends SubjectRow> { chunk: string[]; cap: number; rows: R[] }
const SUBJECT_COLS = 'id, kind, handle';

/** The subjects the database matches to these handles, a chunk of them a read (findClientSubjects' match). */
async function readHandleRows<R extends SubjectRow>(organizationId: string, handles: readonly string[], cols: string): Promise<Array<HandleRows<R>>> {
    const wanted = [...new Set(handles.map((h) => h.trim()).filter((h) => h !== ''))];
    const door = readDoor(SUBJECT_LOOKUPS_MOST);
    return Promise.all(chunksOf(wanted, SUBJECT_LOOKUP_CHUNK).map((chunk) => door(async () => {
        const tree = chunk.map((h) => `handle.ilike.${quoteFilterValue(escapeLikePattern(h))}`).join(',');
        const cap = chunk.length * 2;
        const rows = rowsOf<R>(
            await selectFrom('intel_subjects', cols)
                .eq('organization_id', organizationId)
                .eq('kind', 'person')
                .or(tree)
                .order('id', { ascending: true })
                .limit(cap),
            'the clients\' subjects');
        return { chunk, cap, rows };
    })));
}

/** Each typed handle's subject, among the rows its chunk's read answered. */
function placeHandles(read: ReadonlyArray<HandleRows<SubjectRow>>): Map<string, ClientSubject | null | 'unknown'> {
    const out = new Map<string, ClientSubject | null | 'unknown'>();
    for (const { chunk, cap, rows } of read) {
        // A row the database matched that no typed handle claims, or a cut answer, leaves every unplaced handle unknown.
        const unplaced = rows.length >= cap || rows.some((r) => !chunk.some((h) => sameHandle(r.handle, h)));
        for (const h of chunk) {
            const hits = rows.filter((r) => sameHandle(r.handle, h));
            if (hits.length === 1) out.set(h, { id: hits[0].id, kind: 'person', handle: hits[0].handle });
            else if (hits.length > 1) out.set(h, 'unknown');
            else out.set(h, unplaced ? 'unknown' : null);
        }
    }
    return out;
}

/** The request's client as the status writer needs it (in-org); null when the request names nobody. */
export async function readRequestClient(organizationId: string, requestId: string): Promise<RequestClientRef | null> {
    if (!organizationId) throw new Error('readRequestClient: organizationId is required');
    const row = oneOf<{ client_id: number | null; unregistered_client_rsi_handle: string | null; client: { rsi_handle: string | null } | null }>(
        await selectFrom('service_requests', 'client_id, unregistered_client_rsi_handle, client:users!service_requests_client_id_fkey(rsi_handle)')
            .eq('id', requestId)
            .eq('organization_id', organizationId)
            .maybeSingle(),
        'the request\'s client');
    if (!row) return null;
    // 024's rule: the member's handle, else the handle the walk-in gave (a deleted member's is blank).
    const handle = (row.client?.rsi_handle ?? '').trim() || (row.unregistered_client_rsi_handle ?? '').trim();
    return handle ? { clientId: row.client_id, handle } : null;
}

/**
 * The request rail's verdict for one viewer (12d), or undefined when they get none (the gate, the requester, no handle, no
 * subject, or a subject they may not open). Never throws: a failure is `not_checked`.
 */
export async function readRiskVerdict(organizationId: string, client: RequestClientRef, viewer: CautionViewer, now: string = new Date().toISOString()): Promise<RequestRiskVerdict | undefined> {
    return (await readRiskVerdictDrawn(organizationId, client, viewer, now)).verdict;
}

/** The classification of everything a subject's row draws on: its level and caveats (the row's union). */
export interface VerdictDraws {
    readonly level: number;
    readonly markers: readonly number[];
}

/**
 * readRiskVerdict, with the union of the subject's row the word was read from when the verdict is checked (null
 * otherwise). The decision record filed on the verdict carries it, so it is never read below what the word draws on.
 * Never on the wire.
 */
export async function readRiskVerdictDrawn(organizationId: string, client: RequestClientRef, viewer: CautionViewer, now: string = new Date().toISOString()): Promise<{ verdict: RequestRiskVerdict | undefined; draws: VerdictDraws | null }> {
    if (!organizationId) throw new Error('readRiskVerdict: organizationId is required');
    const none = (verdict: RequestRiskVerdict | undefined) => ({ verdict, draws: null });
    const handle = client.handle.trim();
    if (!handle || isRequester(viewer, client)) return none(undefined);
    const gate = await cautionGate(organizationId, viewer);
    if (gate === 'off') return none(undefined);
    if (gate === 'unknown') return none(NOT_CHECKED);
    const reader = intelReaderOf(viewer);
    const facts = await readCautionFacts(organizationId, [handle], reader, 'every');
    // A read that failed after the lookup is not checked whether or not the client has a file (they read alike).
    if (!facts) return none(NOT_CHECKED);
    return verdictOf(organizationId, facts, handle, reader, now);
}

/** The rail's verdict from the facts read for its handle with the listing rule for `every` subject (readRiskVerdictDrawn). */
async function verdictOf(organizationId: string, facts: CautionFacts, handle: string, reader: IntelReader, now: string): Promise<{ verdict: RequestRiskVerdict | undefined; draws: VerdictDraws | null }> {
    const none = (verdict: RequestRiskVerdict | undefined) => ({ verdict, draws: null });
    const found = facts.subjects.get(handle);
    if (found === undefined || found === 'unknown') return none(NOT_CHECKED);
    if (found === null || !facts.listed.has(found.id)) return none(undefined);
    try {
        // From here the viewer may open the subject: a failure says only what they may already read.
        const row = facts.standings.get(found.id) ?? null;
        const assessment = projectAssessment(row, null, reader, now);
        if (assessment.state !== 'checked') return none(NOT_CHECKED);
        const sight = await readSubjectSight(organizationId, reader, facts.blocked, found.id);
        return {
            verdict: { state: 'checked', subject: found, word: assessment.word, confidence: assessment.confidence, records: sight.records },
            draws: { level: row?.maxLevel ?? 0, markers: [...(row?.markers ?? [])] },
        };
    } catch (err) {
        log.warn('caution check failed: read as not checked', { organizationId, err });
        return none(NOT_CHECKED);
    }
}

/** A window row as the assessment reads it. */
export interface CautionRow extends RequestClientRef {
    readonly id: string;
}

/** The stored rows of these subjects (a row that does not parse is none). An empty list still asks. A failed read throws. */
async function readStandingRows(organizationId: string, ids: readonly string[]): Promise<Map<string, StoredStanding | null>> {
    const out = new Map<string, StoredStanding | null>();
    const chunks = ids.length === 0 ? [[]] : chunksOf(ids, STANDINGS_CHUNK);
    for (const chunk of chunks) {
        const rows = rowsOf<StandingRaw>(
            await selectFrom('intel_standings', STANDING_COLS).eq('organization_id', organizationId).in('subject_id', chunk).limit(Math.max(chunk.length, 1)),
            'the clients\' assessments');
        for (const r of rows) out.set(r.subject_id, toStoredStanding(r));
    }
    return out;
}

const placedIds = (subjects: ReadonlyMap<string, ClientSubject | null | 'unknown'>): string[] =>
    [...new Set([...subjects.values()].filter((s): s is ClientSubject => !!s && s !== 'unknown').map((s) => s.id))];

/**
 * The handles' subjects with each one's stored row, ONE statement a chunk (the row's key is the org's and the subject's, so it
 * is never another org's). A database that cannot embed it answers the same in pieces: the lookup, then the rows, asked
 * whatever the lookup found. Any other failure throws.
 */
async function readSubjectsAndRows(organizationId: string, handles: readonly string[]): Promise<{ subjects: Map<string, ClientSubject | null | 'unknown'>; standings: Map<string, StoredStanding | null> }> {
    let read: Array<HandleRows<SubjectRow & { standing?: StandingRaw | StandingRaw[] | null }>> | null = null;
    try {
        read = await readHandleRows(organizationId, handles, `${SUBJECT_COLS}, standing:intel_standings(${STANDING_COLS})`);
    } catch (err) {
        if (!(err instanceof IntelReadError) || !refusedEmbed(err.cause)) throw err;
        log.warn('caution check: the subjects could not be read with their rows; read apart', { organizationId, code: (err.cause as { code?: string }).code });
    }
    if (read && read.every((c) => c.rows.every((r) => r.standing !== undefined))) {
        const standings = new Map<string, StoredStanding | null>();
        for (const { rows } of read) {
            for (const r of rows) {
                const row = Array.isArray(r.standing) ? r.standing[0] : r.standing;
                if (row) standings.set(r.id, toStoredStanding(row));
            }
        }
        return { subjects: placeHandles(read), standings };
    }
    const subjects = await findClientSubjects(organizationId, handles);
    return { subjects, standings: await readStandingRows(organizationId, placedIds(subjects)) };
}

/** What the caution check read for a set of handles, before anything is decided for the viewer. */
interface CautionFacts {
    /** Each typed handle (trimmed): its person subject, null (none on file), or 'unknown' (the lookup could not place it). */
    readonly subjects: Map<string, ClientSubject | null | 'unknown'>;
    readonly standings: Map<string, StoredStanding | null>;
    readonly blocked: BlockedSources;
    /** The subjects the viewer may open, among those the listing rule was read for. */
    readonly listed: ReadonlySet<string>;
}

/** Everything the row draws on is the viewer's to read: then its word tells them nothing they cannot see. */
const clearsRow = (reader: IntelReader, row: StoredStanding | null | undefined): row is StoredStanding =>
    !!row && clearsDraws(reader, { level: row.maxLevel, markers: row.markers });

/**
 * The lookup with the subjects' rows beside the blocked sources, then the listing rule, ALWAYS (an empty list still asks):
 * which reads run never depends on whether a client has a file, so neither does a failure. The listing rule is read for `every`
 * subject (the rail) or only for those whose row the viewer does not wholly clear (the window). Null when any read failed.
 */
async function readCautionFacts(organizationId: string, handles: readonly string[], reader: IntelReader, listing: 'every' | 'uncleared'): Promise<CautionFacts | null> {
    try {
        const blockedRead = startRead(() => readBlockedSources(organizationId));
        const { subjects, standings } = await readSubjectsAndRows(organizationId, handles);
        const blocked = await blockedRead;
        const ids = placedIds(subjects);
        const ask = listing === 'every' ? ids : ids.filter((id) => !clearsRow(reader, standings.get(id)));
        const listed = await readListedSubjects(organizationId, reader, blocked, ask);
        return { subjects, standings, blocked, listed };
    } catch (err) {
        log.warn('caution check: a read failed; every row without a word reads not checked', { organizationId, err });
        return null;
    }
}

/**
 * The window's `assessment` per row id, for one viewer (see the header). A row the viewer gets nothing for is absent from
 * the map, and only when every row was decided: otherwise every row without a word reads not checked. Never throws.
 */
export async function readWindowAssessments(organizationId: string, rows: readonly CautionRow[], viewer: CautionViewer, now: string = new Date().toISOString()): Promise<Map<string, RequestAssessment>> {
    if (!organizationId) throw new Error('readWindowAssessments: organizationId is required');
    const out = new Map<string, RequestAssessment>();
    const eligible = rows.filter((r) => r.handle.trim() !== '' && !isRequester(viewer, r));
    if (eligible.length === 0) return out;
    const gate = await cautionGate(organizationId, viewer);
    if (gate === 'off') return out;
    const notChecked = (which: readonly CautionRow[]) => { for (const r of which) out.set(r.id, 'not_checked'); return out; };
    if (gate === 'unknown') return notChecked(eligible);

    const reader = intelReaderOf(viewer);
    const facts = await readCautionFacts(organizationId, eligible.map((r) => r.handle), reader, 'uncleared');
    if (!facts) return notChecked(eligible);
    return assessmentsOf(facts, eligible, reader, now, out);
}

/**
 * Each eligible row's word from the facts read for their handles (readWindowAssessments, readDetailCaution). The listing rule
 * is consulted only for a row the viewer does not wholly clear, so facts read for `every` subject answer exactly as facts read
 * for the `uncleared` ones.
 */
function assessmentsOf(facts: CautionFacts, eligible: readonly CautionRow[], reader: IntelReader, now: string, out: Map<string, RequestAssessment> = new Map()): Map<string, RequestAssessment> {
    /** A word, null (nothing to show: no file, a file they may not open, an UNKNOWN they wholly clear), or not checked. */
    const shown = (s: ClientSubject): RequestAssessment | null => {
        const row = facts.standings.get(s.id) ?? null;
        if (clearsRow(reader, row)) {
            const word = shownWordOf(row, reader, now);
            return word === null ? 'not_checked' : word === 'unknown' ? null : word;
        }
        if (!facts.listed.has(s.id)) return null;
        return shownWordOf(row, reader, now) ?? 'not_checked';
    };
    // A handle the lookup could not place may be a file the viewer may not see: then no row may read "nothing".
    const undecided = eligible.some((r) => { const s = facts.subjects.get(r.handle.trim()); return s === undefined || s === 'unknown'; });
    for (const r of eligible) {
        const s = facts.subjects.get(r.handle.trim());
        const a = s && s !== 'unknown' ? shown(s) : null;
        if (a !== null) out.set(r.id, a);
        else if (undecided) out.set(r.id, 'not_checked');
    }
    return out;
}

/**
 * The detail's caution check: the rail's `riskVerdict` and the row's `assessment` for ONE request, from ONE read of the facts
 * (the lookup, the rows, the blocked sources and the listing rule for its subject), where the detail used to read them twice,
 * once for each. The same who (the gate, the requester), the same words and the same failures as readRiskVerdict and
 * readWindowAssessments asked apart (tests/requestAssessmentField.test.ts proves them equal). Never throws.
 */
export async function readDetailCaution(organizationId: string, row: CautionRow, viewer: CautionViewer, now: string = new Date().toISOString()): Promise<{ verdict: RequestRiskVerdict | undefined; assessment: RequestAssessment | undefined }> {
    if (!organizationId) throw new Error('readDetailCaution: organizationId is required');
    const handle = row.handle.trim();
    if (!handle || isRequester(viewer, row)) return { verdict: undefined, assessment: undefined };
    const gate = await cautionGate(organizationId, viewer);
    if (gate === 'off') return { verdict: undefined, assessment: undefined };
    if (gate === 'unknown') return { verdict: NOT_CHECKED, assessment: 'not_checked' };
    const reader = intelReaderOf(viewer);
    const facts = await readCautionFacts(organizationId, [handle], reader, 'every');
    if (!facts) return { verdict: NOT_CHECKED, assessment: 'not_checked' };
    const assessment = assessmentsOf(facts, [row], reader, now).get(row.id);
    const { verdict } = await verdictOf(organizationId, facts, handle, reader, now);
    return { verdict, assessment };
}

/** A window row as the history reads it. */
export interface HistoryRow {
    readonly id: string;
    readonly clientId?: number | null;
    readonly status: ServiceRequestStatus;
}

/**
 * `clientHasHistory` per row id: a close of ANOTHER request of this registered client, exactly, or null when it could not
 * be told. Only for a request-board reader who is not on the Client role; never on the viewer's own request. `whole` is
 * true when the window IS the org's every request (it was not cut), so the rows decide alone. Never throws.
 */
export async function readClientHasHistory(organizationId: string, rows: readonly HistoryRow[], viewer: CautionViewer, whole: boolean): Promise<Map<string, boolean | null>> {
    if (!organizationId) throw new Error('readClientHasHistory: organizationId is required');
    const out = new Map<string, boolean | null>();
    if (!viewer) return out;
    const clientRoleId = await clientRoleIdOf(organizationId);
    if (!canReadRequestBoard({ id: viewer.id ?? undefined, roleId: viewer.roleId ?? null, permissions: viewer.permissions ? [...viewer.permissions] : null }, clientRoleId)) return out;
    const eligible = rows.filter((r) => typeof r.clientId === 'number' && r.clientId !== viewer.id);
    if (eligible.length === 0) return out;
    if (clientRoleId === null || viewer.roleId === clientRoleId) return out;

    const closes = new Map<number, Set<string>>();
    const addClose = (clientId: number, id: string) => { const s = closes.get(clientId) ?? new Set<string>(); s.add(id); closes.set(clientId, s); };
    for (const r of rows) if (typeof r.clientId === 'number' && TERMINAL_REQUEST_STATUSES.includes(r.status)) addClose(r.clientId, r.id);
    const another = (r: HistoryRow): boolean => [...(closes.get(r.clientId as number) ?? [])].some((id) => id !== r.id);

    const undecided: HistoryRow[] = [];
    for (const r of eligible) {
        if (another(r)) out.set(r.id, true);
        else if (whole) out.set(r.id, false);
        else undecided.push(r);
    }
    if (undecided.length === 0) return out;

    const clients = [...new Set(undecided.map((r) => r.clientId as number))].sort((a, b) => a - b);
    let read: Array<{ id: string; client_id: number }>;
    try {
        read = rowsOf<{ id: string; client_id: number }>(
            await selectFrom('service_requests', 'id, client_id')
                .eq('organization_id', organizationId)
                .in('client_id', clients)
                .in('status', TERMINAL_REQUEST_STATUSES)
                .order('client_id', { ascending: true })
                .order('id', { ascending: true })
                .limit(HISTORY_READ_MAX),
            'the clients\' closes');
    } catch (err) {
        log.warn('client history: the closes could not be read', { organizationId, err });
        for (const r of undecided) out.set(r.id, null);
        return out;
    }
    for (const c of read) addClose(c.client_id, c.id);
    // Ordered by client: a cut answer holds every close of each client before the last one it reached.
    const cut = read.length >= HISTORY_READ_MAX;
    const lastClient = read.length > 0 ? read[read.length - 1].client_id : null;
    for (const r of undecided) {
        if (another(r)) out.set(r.id, true);
        else out.set(r.id, !cut || (lastClient !== null && (r.clientId as number) < lastClient) ? false : null);
    }
    return out;
}

/** The most clients one `intel_client_words` read takes (the console register's largest page). */
export const CLIENT_WORDS_MAX = 100;

/**
 * The console client register and record carry the SERVER's word for each client, as the request window does: the same
 * rule, keyed by the client's user id. Only this org's live Client-role members among `clientIds` are looked at (their
 * handle read here, never sent by the caller); any other id gets nothing. A client the viewer is told nothing about is
 * absent. The client lookup failing throws (the 500): the page then says it could not check, never a confident clean
 * list.
 */
export async function readClientWords(organizationId: string, clientIds: readonly number[], viewer: CautionViewer, now: string = new Date().toISOString()): Promise<Record<string, RequestAssessment>> {
    if (!organizationId) throw new Error('readClientWords: organizationId is required');
    const ids = [...new Set(clientIds)].slice(0, CLIENT_WORDS_MAX);
    if (ids.length === 0) return {};
    const clientRoleId = await clientRoleIdOf(organizationId);
    if (clientRoleId === null) throw new Error('readClientWords: the Client role could not be placed');
    const clients = rowsOf<{ id: number; rsi_handle: string | null }>(
        await selectFrom('users', 'id, rsi_handle')
            .eq('organization_id', organizationId)
            .eq('role_id', clientRoleId)
            .in('id', ids)
            .order('id', { ascending: true })
            .limit(ids.length),
        'the clients');
    const rows: CautionRow[] = clients
        .filter((c) => typeof c.rsi_handle === 'string' && c.rsi_handle.trim() !== '')
        .map((c) => ({ id: String(c.id), clientId: c.id, handle: c.rsi_handle as string }));
    return Object.fromEntries(await readWindowAssessments(organizationId, rows, viewer, now));
}
