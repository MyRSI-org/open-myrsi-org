// caseAccess for one viewer over many cases: every input read ONCE per request, in bulk, strictly — the viewer's standing, their open access-list rows,
// break glass and overrides on these cases, and each case's recusal context (statement givers, named members, the appealed decider, the subject's chain
// of command). lib/caseAccess.ts decides each row exactly as it does for the case writers (lib/db/caseAccess.ts readCaseAccess, one case at a time). A
// read that fails throws: a recusal that could not be read is never drawn as "not recused". The org's chain scope (lib/db/recusal.ts readRecusalScope,
// strict, the whole chain when unset) is read with the units, once per request; under `direct` the standing of the leads the walks weigh follows them,
// as strictly (withLeadStanding). readCaseAccessDetailed also answers, for each case the override would lift for this viewer (lib/caseAccess.ts
// overrideWouldLift), why they are recused (lib/recusal.ts recusedWhyOf): the withheld row's words, for that viewer alone. `pace`: the screens read the
// reads that may go together at once (unchanged); a search passes SEQUENCED and holds one statement at a time, the same answer either way
// (tests/caseAccessPace.test.ts).

import { supabase } from '../common.js';
import { caseAccess, overrideWouldLift, type CaseAccess, type CaseViewer } from '../../caseAccess.js';
import { caseRecusalReasons, recusedWhyOf, type CaseRecusalContext, type RecusalReason, type RecusalRelations } from '../../recusal.js';
import type { RecusalScope, RecusedWhy } from '../../recusalWords.js';
import { permissionSatisfied } from '../../permissionImplications.js';
import { BAN_APPEAL_PERMISSION, BREAK_GLASS_PERMISSION, PEOPLE_OPS_CASEWORK_PERMISSION } from '../../peopleOps.js';
import { caseAccessRowOf, readMemberStanding, type CaseActor, type CaseAuthRow } from '../caseAccess.js';
import { readOrgUnitLinks, readRecusalScope, readUnitOf, withLeadStanding } from '../recusal.js';
import type { CaseScope } from './common.js';
import { atPace, type ReadPace } from '../readPace.js';

const PAGE = 1000;
const CHUNK = 200;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

function chunked<T>(xs: readonly T[]): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < xs.length; i += CHUNK) out.push(xs.slice(i, i + CHUNK));
    return out;
}

function fail(what: string, error: { code?: string } | null | undefined): never {
    throw new Error(`peopleOpsReads.access: ${what} ${error?.code ?? 'read failed'}`);
}

/** The viewer's own rows on these cases: an open access-list row, break glass, an override. */
async function readViewerRows(organizationId: string, userId: number, caseIds: readonly string[], pace?: ReadPace) {
    const access = new Map<string, { canWrite: boolean }>();
    const glass = new Set<string>();
    const over = new Set<string>();
    for (const ids of chunked(caseIds)) {
        const [acc, gl, ov] = await atPace<{ data: unknown; error: { code?: string } | null }>(pace, [
            async () => supabase.from('hr_case_access').select('case_id, can_write')
                .eq('organization_id', organizationId).eq('user_id', userId).is('removed_at', null).in('case_id', ids)
                .order('case_id', { ascending: true }).limit(PAGE),
            async () => supabase.from('hr_case_glass').select('case_id')
                .eq('organization_id', organizationId).eq('actor_id', userId).in('case_id', ids)
                .order('case_id', { ascending: true }).limit(PAGE),
            async () => supabase.from('hr_case_overrides').select('case_id')
                .eq('organization_id', organizationId).eq('user_id', userId).in('case_id', ids)
                .order('case_id', { ascending: true }).limit(PAGE),
        ]);
        for (const r of [acc, gl, ov]) if (r.error || !Array.isArray(r.data)) fail('the viewer\'s case rows', r.error);
        if ((gl.data as unknown[]).length >= PAGE || (ov.data as unknown[]).length >= PAGE) fail('the viewer\'s case rows (too many)', null);
        for (const r of acc.data as Array<{ case_id: string; can_write: boolean }>) access.set(r.case_id, { canWrite: r.can_write === true });
        for (const r of gl.data as Array<{ case_id: string }>) glass.add(r.case_id);
        for (const r of ov.data as Array<{ case_id: string }>) over.add(r.case_id);
    }
    return { access, glass, over };
}

/** Every id one log column names on these cases, by case, keyset-paged on the line's id. */
async function readLogIds(organizationId: string, caseIds: readonly string[], column: 'statement_by_user_id' | 'named_user_ids'): Promise<Map<string, number[]>> {
    const out = new Map<string, number[]>();
    for (const ids of chunked(caseIds)) {
        let after = '';
        for (;;) {
            let q = supabase.from('hr_application_logs')
                .select(`id, application_id, ${column}`)
                .eq('organization_id', organizationId)
                .in('application_id', ids)
                .not(column, 'is', null);
            if (after) q = q.gt('id', after);
            const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
            if (error || !Array.isArray(data)) fail('the cases\' statements', error);
            const rows = data as Array<Record<string, unknown> & { id: string; application_id: string }>;
            for (const r of rows) {
                const v = r[column];
                const list = out.get(r.application_id) ?? [];
                for (const id of Array.isArray(v) ? v : [v]) if (isId(id)) list.push(id);
                out.set(r.application_id, list);
            }
            if (rows.length < PAGE) break;
            const last = String(rows[rows.length - 1].id);
            if (last <= after) fail('the cases\' statements (did not advance)', null);
            after = last;
        }
    }
    return out;
}

/** Who placed each ban (a ban appeal's appealed decider). */
async function readBanDeciders(organizationId: string, banIds: readonly number[]): Promise<Map<number, number>> {
    const out = new Map<number, number>();
    for (const ids of chunked([...new Set(banIds)])) {
        const { data, error } = await supabase.from('organization_bans')
            .select('id, banned_by')
            .eq('organization_id', organizationId)
            .in('id', ids)
            .order('id', { ascending: true })
            .limit(ids.length);
        if (error || !Array.isArray(data)) fail('the appealed bans', error);
        for (const r of data as Array<{ id: number; banned_by: number | null }>) if (isId(r.banned_by)) out.set(r.id, r.banned_by);
    }
    return out;
}

/** caseAccess's subject of a case: its subject, else its linked member (an application's applicant). */
export const subjectOf = (r: CaseAuthRow): number | null => (isId(r.subject_user_id) ? r.subject_user_id : isId(r.linked_user_id) ? r.linked_user_id : null);

/** Whether the viewer is a Client (by ROLE ID) and whether they departed (lib/db/caseAccess.ts readMemberStanding). */
type Standing = { isClient: boolean; departed: boolean };

/** One case decided: its access and, where the override would lift it for this viewer, why they are recused. */
interface Decision { access: CaseAccess; recusedWhy?: RecusedWhy[] }
/** A case decided from inputs already read: `seat` true decides it as the interview seat's gate does (see readCaseAccessMany). */
type Decide = (r: CaseAuthRow, seat: boolean) => Decision;

/**
 * Every input caseAccess decides these rows from, read ONCE, strictly: the viewer's standing (`known`: as the caller already
 * read it, or is reading it), their own rows on the cases about others, and the recusal of every row a reader path reaches
 * with `seated` as the seat set. The decider then answers any of these rows, seated or not, without a read of its own; a row
 * it reaches whose recusal was not read throws (never decided without it). `seated` decides which rows' recusal is read: a
 * seat reaches every row a reader path does (a writing row), so a seated read also serves the row unseated. `everyRow`: the
 * recusal of every row not about the viewer is read, reached or not, as readCaseAccess reads it case by case (so whatever
 * refuses that read refuses this one: a subject no longer in the org, a failed read of an appeal's ban); the decisions are
 * the same, recusal only ever lowering.
 */
async function readDecider(
    organizationId: string,
    actor: CaseActor,
    rows: readonly CaseAuthRow[],
    known: Standing | PromiseLike<Standing> | undefined,
    pace: ReadPace | undefined,
    seated: ReadonlySet<string> | undefined,
    everyRow = false,
): Promise<Decide> {
    const me = actor.userId;
    const standing = known !== undefined ? await known : await readMemberStanding(organizationId, me, pace);
    const base: CaseViewer = {
        userId: me, permissions: actor.permissions, ...standing, access: null, brokeGlass: false, overrode: false, recusal: [],
    };
    const others = rows.filter((r) => r.subject_user_id !== me && r.linked_user_id !== me);
    if (standing.isClient || standing.departed || others.length === 0) return (r) => ({ access: caseAccess(base, caseAccessRowOf(r)) });
    const mine = await readViewerRows(organizationId, me, others.map((r) => r.id), pace);
    const viewerOf = (r: CaseAuthRow, seat: boolean): CaseViewer => (seat
        ? { ...base, access: { canWrite: true }, brokeGlass: false, overrode: mine.over.has(r.id) }
        : { ...base, access: mine.access.get(r.id) ?? null, brokeGlass: mine.glass.has(r.id), overrode: mine.over.has(r.id) });

    // Without recusal first: a row no reader path reaches is none, and recusal (which only lowers) is not read for it.
    const reached = everyRow ? others : rows.filter((r) => caseAccess(viewerOf(r, seated?.has(r.id) === true), caseAccessRowOf(r)).level !== 'none');
    const reasonsOf = new Map<string, RecusalReason[]>();
    if (reached.length > 0) {
        const ids = reached.map((r) => r.id);
        const subjects = reached.map(subjectOf).filter(isId);
        const [statements, named, deciders, units, unitOf, scope] = await atPace<unknown>(pace, [
            () => readLogIds(organizationId, ids, 'statement_by_user_id'),
            () => readLogIds(organizationId, ids, 'named_user_ids'),
            () => readBanDeciders(organizationId, reached.filter((r) => r.kind === 'ban_appeal' && isId(r.ban_id)).map((r) => r.ban_id as number)),
            async () => (subjects.length > 0 ? readOrgUnitLinks(organizationId) : []),
            async () => (subjects.length > 0 ? readUnitOf(organizationId, [me, ...subjects]) : new Map([[me, null]])),
            // The chain's reach, strict (a failed read refuses the page), read only where a chain is drawn.
            async () => (subjects.length > 0 ? readRecusalScope(organizationId) : 'chain'),
        ]) as [Map<string, number[]>, Map<string, number[]>, Map<number, number>, RecusalRelations['units'], RecusalRelations['unitOf'], RecusalScope];
        const relations = await withLeadStanding(organizationId, { units, unitOf, scope }, pace);
        for (const r of reached) {
            const decider = r.kind === 'ban_appeal' && isId(r.ban_id) ? deciders.get(r.ban_id) : undefined;
            const ctx: CaseRecusalContext = {
                subjectId: subjectOf(r),
                ...(isId(r.complainant_user_id) ? { complainantId: r.complainant_user_id } : {}),
                statementAuthorIds: [...new Set(statements.get(r.id) ?? [])],
                namedIds: [...new Set(named.get(r.id) ?? [])],
                ...(decider !== undefined ? { appealedDeciderId: decider } : {}),
            };
            reasonsOf.set(r.id, caseRecusalReasons(ctx, [me], relations).get(me) ?? []);
        }
    }
    return (r, seat) => {
        const row = caseAccessRowOf(r);
        const pre = caseAccess(viewerOf(r, seat), row);
        if (pre.level === 'none') return { access: pre };
        const reasons = reasonsOf.get(r.id);
        if (reasons === undefined) throw new Error('peopleOpsReads.access: a case reached a reader path whose recusal was not read');
        const viewer: CaseViewer = { ...viewerOf(r, seat), recusal: reasons };
        const access = caseAccess(viewer, row);
        return overrideWouldLift(viewer, row, access) ? { access, recusedWhy: recusedWhyOf(reasons) } : { access };
    };
}

/** Each row decided, keyed by case id: the rows no reader path reaches first, then the rest, each in the order given. */
function decideAll(rows: readonly CaseAuthRow[], decide: Decide, seatOf: (r: CaseAuthRow) => boolean): { access: Map<string, CaseAccess>; recusedWhy: Map<string, RecusedWhy[]> } {
    const access = new Map<string, CaseAccess>();
    const recusedWhy = new Map<string, RecusedWhy[]>();
    const decided = rows.map((r) => [r, decide(r, seatOf(r))] as const);
    for (const [r, d] of decided) if (d.access.level === 'none') access.set(r.id, d.access);
    for (const [r, d] of decided) {
        if (d.access.level === 'none') continue;
        access.set(r.id, d.access);
        if (d.recusedWhy) recusedWhy.set(r.id, d.recusedWhy);
    }
    return { access, recusedWhy };
}

/**
 * Each case's access for this viewer, keyed by case id. A Client or a departed member reads none of them (rule 0); the
 * subject reads none of their own (rule 1); recusal is read only for the rows a reader path reaches (it only ever lowers).
 * `seated`: the cases the viewer holds an interview seat on, where the seat stands in for the case's access list as the
 * interview gate has it (lib/db/hrInterviews.ts authorizeInterview: a writing row, no break glass), so a seat that is a
 * party or recused reads below `full` exactly as it does there.
 */
export async function readCaseAccessMany(
    organizationId: string,
    actor: CaseActor,
    rows: readonly CaseAuthRow[],
    known?: Standing | PromiseLike<Standing>,
    pace?: ReadPace,
    seated?: ReadonlySet<string>,
): Promise<Map<string, CaseAccess>> {
    return (await readCaseAccessDetailed(organizationId, actor, rows, known, pace, seated)).access;
}

/**
 * readCaseAccessMany, and `recusedWhy`: for each case the override would lift for this viewer (overrideWouldLift: withheld
 * for recusal alone, holding the override, no party reason, and lifted above withheld), why they are recused. No other
 * case has an entry, so a withheld row for any other viewer, or any other case, is projected exactly as before.
 */
export async function readCaseAccessDetailed(
    organizationId: string,
    actor: CaseActor,
    rows: readonly CaseAuthRow[],
    known?: Standing | PromiseLike<Standing>,
    pace?: ReadPace,
    seated?: ReadonlySet<string>,
): Promise<{ access: Map<string, CaseAccess>; recusedWhy: Map<string, RecusedWhy[]> }> {
    if (!organizationId) throw new Error('readCaseAccessMany: organizationId is required');
    if (!isId(actor?.userId)) throw new Error('readCaseAccessMany: the actor is required');
    if (rows.length === 0) return { access: new Map(), recusedWhy: new Map() };
    const decide = await readDecider(organizationId, actor, rows, known, pace, seated);
    return decideAll(rows, decide, (r) => seated?.has(r.id) === true);
}

/**
 * readCaseAccessDetailed as readCaseAccess answers case by case, for Needs you's owed rows (needsYou.ts judgeOwedCases): the
 * same decisions, with the recusal of every case not about the viewer read whether a reader path reaches it or not, so a read
 * readCaseAccess would refuse on (a subject no longer in the org, a failed read of an appeal's ban) refuses this one too. The
 * reads stay one of each however many rows (tests/needsYouJudgeParity.test.ts holds the two equal, refusals included).
 */
export async function readCaseAccessJudged(
    organizationId: string,
    actor: CaseActor,
    rows: readonly CaseAuthRow[],
    known?: Standing | PromiseLike<Standing>,
): Promise<{ access: Map<string, CaseAccess>; recusedWhy: Map<string, RecusedWhy[]> }> {
    if (!organizationId) throw new Error('readCaseAccessMany: organizationId is required');
    if (!isId(actor?.userId)) throw new Error('readCaseAccessMany: the actor is required');
    if (rows.length === 0) return { access: new Map(), recusedWhy: new Map() };
    const decide = await readDecider(organizationId, actor, rows, known, undefined, undefined, true);
    return decideAll(rows, decide, () => false);
}

/**
 * An interview seat's two decisions from ONE read of their inputs (interviews.ts projectMine): `seat`, every row as the
 * seat's gate decides it (readCaseAccessMany with every row seated: authorizeInterview's seat branch, a writing row, no
 * break glass), and `unseated(ids)`, those rows as the case's own access list decides them (readCaseAccessMany unseated),
 * which the casework writers' gate reads. A seat reaches every row a reader path reaches, so the seated read holds every
 * recusal the unseated decision needs: equal to two separate readCaseAccessMany calls (tests/needsYouJudgeParity.test.ts).
 */
export async function readSeatAccess(
    organizationId: string,
    actor: CaseActor,
    rows: readonly CaseAuthRow[],
    known?: Standing | PromiseLike<Standing>,
    pace?: ReadPace,
): Promise<{ seat: Map<string, CaseAccess>; unseated: (ids: ReadonlySet<string>) => Map<string, CaseAccess> }> {
    if (!organizationId) throw new Error('readCaseAccessMany: organizationId is required');
    if (!isId(actor?.userId)) throw new Error('readCaseAccessMany: the actor is required');
    if (rows.length === 0) return { seat: new Map(), unseated: () => new Map() };
    const decide = await readDecider(organizationId, actor, rows, known, pace, new Set(rows.map((r) => r.id)));
    return {
        seat: decideAll(rows, decide, () => true).access,
        unseated: (ids) => decideAll(rows.filter((r) => ids.has(r.id)), decide, () => false).access,
    };
}

/**
 * The ids of the cases the viewer is on (an open access-list row) or broke glass on. Strict: a failed read throws; past one
 * page it refuses (`overflow: 'throw'`, the scope's need) or answers null (`'null'`, a narrowing that can do without it).
 */
async function readOwnCaseIds(organizationId: string, userId: number, pace?: ReadPace): Promise<string[]>;
async function readOwnCaseIds(organizationId: string, userId: number, pace: ReadPace | undefined, overflow: 'null'): Promise<string[] | null>;
async function readOwnCaseIds(organizationId: string, userId: number, pace?: ReadPace, overflow: 'throw' | 'null' = 'throw'): Promise<string[] | null> {
    const [acc, gl] = await atPace<{ data: unknown; error: { code?: string } | null }>(pace, [
        async () => supabase.from('hr_case_access').select('case_id')
            .eq('organization_id', organizationId).eq('user_id', userId).is('removed_at', null)
            .order('case_id', { ascending: true }).limit(PAGE),
        async () => supabase.from('hr_case_glass').select('case_id')
            .eq('organization_id', organizationId).eq('actor_id', userId)
            .order('case_id', { ascending: true }).limit(PAGE),
    ]);
    for (const r of [acc, gl]) {
        if (r.error || !Array.isArray(r.data)) fail('the cases the viewer is on', r.error);
        if ((r.data as unknown[]).length >= PAGE) {
            if (overflow === 'null') return null;
            fail('the cases the viewer is on (too many)', null);
        }
    }
    const ids = new Set<string>();
    for (const r of [...(acc.data as Array<{ case_id: string }>), ...(gl.data as Array<{ case_id: string }>)]) {
        if (/^[0-9a-f-]{36}$/.test(r.case_id)) ids.add(r.case_id);
    }
    return [...ids];
}

/** The scope's any-of legs: the reader paths caseAccess opens at withheld or better (a caseworker: every case, null). */
function scopeAnyOf(held: readonly string[], own: readonly string[]): string | null | undefined {
    if (permissionSatisfied(held, PEOPLE_OPS_CASEWORK_PERMISSION)) return null;
    const legs: string[] = [];
    if (permissionSatisfied(held, BAN_APPEAL_PERMISSION)) legs.push('kind.eq.ban_appeal');
    if (permissionSatisfied(held, BREAK_GLASS_PERMISSION)) legs.push('outcome.eq.referred_command');
    if (own.length > 0) legs.push(`id.in.(${own.join(',')})`);
    return legs.length === 0 ? undefined : legs.join(',');
}

/**
 * The SQL scope of the cases this viewer may see at all (lib/db/peopleOpsReads/common.ts CaseScope), or null when they
 * may see none (a Client, a departed member, or a member on no reader path). It mirrors caseAccess's reader paths: a
 * caseworker every case, an admin:user:ban holder every ban appeal, a break-glass holder every case referred to command,
 * and anyone the cases they are on or broke glass on; never a case about them. `known`: the viewer's standing, as the caller
 * already read it (else read here).
 */
export async function readCaseScope(
    organizationId: string, actor: CaseActor, pace?: ReadPace, known?: Standing,
): Promise<{ scope: CaseScope; standing: Standing } | null> {
    if (!organizationId) throw new Error('readCaseScope: organizationId is required');
    const standing = known ?? await readMemberStanding(organizationId, actor.userId, pace);
    if (standing.isClient || standing.departed) return null;
    const held = actor.permissions;
    const own = permissionSatisfied(held, PEOPLE_OPS_CASEWORK_PERMISSION) ? [] : await readOwnCaseIds(organizationId, actor.userId, pace);
    const anyOf = scopeAnyOf(held, own);
    if (anyOf === undefined) return null;
    return { scope: { anyOf, excludeAbout: actor.userId }, standing };
}

/**
 * A search's scope: readCaseScope's, and `full`, the PostgREST any-of tree of the cases a reader path opens IN FULL before
 * recusal (lib/caseAccess.ts rules 2 and 3), so a search's read never holds a case it could not return: a caseworker's
 * Routine cases, the cases they own, an admin:user:ban holder's appeals but the Sealed, a break-glass holder's referred
 * cases, and the cases they are on or broke glass on. It is a superset of what caseAccess answers `full` (recusal only
 * lowers, and is decided after the read); null when the viewer's own case rows run past one page (no narrowing then: the
 * scope alone, decided as before). A Client or a departed member: null, as readCaseScope.
 */
export async function readCaseSearchScope(organizationId: string, actor: CaseActor, pace?: ReadPace): Promise<{ scope: CaseScope; full: string | null; standing: { isClient: boolean; departed: boolean } } | null> {
    if (!organizationId) throw new Error('readCaseSearchScope: organizationId is required');
    if (!isId(actor?.userId)) throw new Error('readCaseSearchScope: the actor is required');
    const standing = await readMemberStanding(organizationId, actor.userId, pace);
    if (standing.isClient || standing.departed) return null;
    const held = actor.permissions;
    const me = actor.userId;
    const caseworker = permissionSatisfied(held, PEOPLE_OPS_CASEWORK_PERMISSION);
    const banReader = permissionSatisfied(held, BAN_APPEAL_PERMISSION);
    const glass = permissionSatisfied(held, BREAK_GLASS_PERMISSION);
    const own = await readOwnCaseIds(organizationId, me, pace, 'null');
    // Past one page the scope refuses exactly as readCaseScope does; a caseworker's scope needs no ids, so only the narrowing goes.
    if (own === null && !caseworker) fail('the cases the viewer is on (too many)', null);
    const anyOf = scopeAnyOf(held, own ?? []);
    if (anyOf === undefined) return null;
    const legs: string[] = [];
    if (caseworker) legs.push('sensitivity.eq.routine', `assigned_recruiter_id.eq.${me}`);
    else if (banReader) legs.push(`and(kind.eq.ban_appeal,assigned_recruiter_id.eq.${me})`);
    if (banReader) legs.push('and(kind.eq.ban_appeal,sensitivity.neq.sealed)');
    if (glass) legs.push('outcome.eq.referred_command');
    if (own && own.length > 0) legs.push(`id.in.(${own.join(',')})`);
    const full = own === null ? null : legs.join(',');
    // No reader path opens anything in full: an any-of that matches no case (the scope's own reads see none either).
    return { scope: { anyOf, excludeAbout: me }, full: full === '' ? 'id.is.null' : full, standing };
}
