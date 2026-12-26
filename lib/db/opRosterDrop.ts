/**
 * When an operation's clearance or markers are raised, every member on its roster who no longer meets them is TAKEN OFF it,
 * through the one removal path (leaveOperation, as an officer's removal; the seat released with its event, open seat requests
 * withdrawn, nominations closed, the log line, the signal; a PIN operation's net re-checked). So nothing that follows the roster
 * (the go-live and seat notices, the reminders, the seats, the operation's net) reaches them again. The net itself is cut by the
 * clearance edit's own room check (lib/db/commsCutSignal.ts, `op_access`). The same raise clears the stored Maybe or Can't of a
 * member it keeps out (go-live's fyi follows the Maybes) and takes back the run grant of a deputy it keeps out (revokeRun, with
 * its own room check: a seat request's owed work follows the live deputies), and withdraws the open seat request of an asker it
 * keeps out (a request needs no place on the roster, and its outcome, declined or filled, is told to the asker; withdrawn by the
 * system, so the staff's owed work resolves and the asker is told nothing), each counted in the words.
 *
 * Who still meets it is the seat write's own verdict (memberWouldSee as the roster, or as a deputy: the clearance and marker
 * rule, the host-org manage bypass, the owner), each member resolved as they would read it themselves (their live office grants
 * included) in their own org (an accepted ally's member in theirs). Judged from a STRICT read only: the member's role grants,
 * clearance and markers by their own select (never a lighter fallback row, which carries no markers), the office grants and the
 * clearance lapse resolved strict, so a read that fails is "could not judge", never "no longer cleared". A concluded operation's
 * roster is its record and is never touched.
 *
 * Never throws: the save has landed. A member who could not be judged, or whose removal failed, stays as they were and is
 * counted in `unchecked`, so the words say the roster needs a look (never a confident "nobody").
 */
import { supabase } from './common.js';
import { toUser } from './mappers.js';
import { grantingPolicyMemo, resolveActingUser, type GrantingPolicyMemo } from './officeGrants.js';
import { clearIntent, readStoredIntents } from './opIntents.js';
import { listRunDeputies, revokeRun } from './opGrants.js';
import { dropAsks, readOpenAsks, type OpenAsk } from './opSeats.js';
import { memberWouldSee, type OperationProjectionSource, type OperationReader } from '../operations/projection.js';
import { OperationStatus, type HydratedOperation } from '../../types.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.opRosterDrop' });

/** Roster rows per page (PostgREST's ceiling), and the most pages one raise reads: past them the rest is `unchecked`, never silently kept. */
const ROSTER_PAGE = 1000;
const ROSTER_PAGES_MOST = 20;
/** Members read per `.in()` (each row carries its role's grants and its markers). */
const JUDGE_CHUNK = 100;
/** readOpenAsks reads one page (PostgREST's ceiling): a full page may leave asks unread, so it counts as `unchecked`. */
const ASKS_PAGE = 1000;

/**
 * What the verdict reads of a member, and nothing else: their role's grants (toUser resolves them, the one place), their
 * clearance with its review date (the lapse, resolved strict) and the ids of their markers. No fallback select: a member this
 * read cannot answer for is unchecked.
 */
export const MEMBER_JUDGE_SELECT = 'id, organization_id, role_id, clearance_reviewed_at, role:roles(id, role_permissions(permission:permissions(name))), clearance_level:security_clearances(id, level, name, description), limiting_markers:user_limiting_markers(marker:security_limiting_markers(id))';

export interface RosterDropAnswer {
    /** Members taken off the roster because they no longer meet the operation's clearance or markers. */
    dropped: number;
    /** Members who could not be judged or changed (left as they were); 0 when every member was judged. */
    unchecked: number;
    /** Stored Maybe or Can't answers cleared, of members who no longer meet it. */
    answersCleared?: number;
    /** Deputies whose run grant was taken back because they no longer meet it. */
    deputiesRevoked?: number;
    /** Open seat requests withdrawn because the asker no longer meets it (beyond those leaving the roster took with it). */
    asksWithdrawn?: number;
}

const counted = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The words to whoever raised it, or null when nobody was taken off or changed and every member was judged. */
export function rosterDropWords(answer: RosterDropAnswer | null | undefined): string | null {
    if (!answer) return null;
    const parts: string[] = [];
    if (answer.dropped > 0) parts.push(`${counted(answer.dropped, 'member no longer cleared was', 'members no longer cleared were')} taken off the roster.`);
    const asks = answer.asksWithdrawn ?? 0;
    if (asks > 0) parts.push(`${counted(asks, 'seat request from a member no longer cleared was', 'seat requests from members no longer cleared were')} withdrawn.`);
    const deputies = answer.deputiesRevoked ?? 0;
    if (deputies > 0) parts.push(`${counted(deputies, 'deputy no longer cleared was', 'deputies no longer cleared were')} taken off the deputies.`);
    const answers = answer.answersCleared ?? 0;
    if (answers > 0) parts.push(`${counted(answers, "Maybe or Can't answer from a member no longer cleared was", "Maybe or Can't answers from members no longer cleared were")} cleared.`);
    if (answer.unchecked > 0) parts.push(`${counted(answer.unchecked, 'member', 'members')} could not be checked against the new clearance: look at the roster, the deputies and the seat requests.`);
    return parts.length > 0 ? parts.join(' ') : null;
}

type DropOpRow = {
    id?: unknown; status?: unknown; type?: unknown; owner_id?: unknown; is_special?: unknown; clearance_level?: unknown;
    limiting_markers?: Array<{ marker_id?: unknown }> | null;
};

const isPersonId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/**
 * The operation as the verdict reads it (projection.ts), from its own row in its host org. `source` is null when the read failed
 * or found no row (`code` is the failed read's, for the log): the caller then judges nobody. Shared by the drop and the
 * operation's notice audience, so both judge one operation alike.
 */
export async function readOperationVerdictSource(hostOrgId: string, operationId: string): Promise<{ source: OperationProjectionSource | null; code: string | null }> {
    if (!hostOrgId) throw new Error('readOperationVerdictSource: organizationId is required');
    const { data: op, error: opErr } = await supabase.from('operations')
        .select('id, status, type, owner_id, is_special, clearance_level, limiting_markers:operation_limiting_markers(marker_id)')
        .eq('id', operationId)
        .eq('organization_id', hostOrgId)
        .maybeSingle();
    const row = op as DropOpRow | null;
    if (opErr || !row || typeof row.id !== 'string') return { source: null, code: opErr?.code ?? null };
    return {
        source: {
            id: row.id,
            status: typeof row.status === 'string' ? row.status : '',
            type: (typeof row.type === 'string' ? row.type : 'Other') as HydratedOperation['type'],
            organizationId: hostOrgId,
            ownerId: isPersonId(row.owner_id) ? row.owner_id : undefined,
            isSpecial: row.is_special === true,
            clearanceLevel: typeof row.clearance_level === 'number' ? row.clearance_level : null,
            limitingMarkers: (row.limiting_markers ?? []).map((m) => ({ id: Number(m.marker_id) })),
        },
        code: null,
    };
}

/**
 * A member as they would read an operation themselves, from their MEMBER_JUDGE_SELECT row: their role's grants, their live office
 * grants and their clearance lapse, all resolved strict. Throws when they cannot be judged (the caller leaves them out).
 */
export async function strictOperationReader(raw: Record<string, unknown>, memo: GrantingPolicyMemo): Promise<OperationReader> {
    const member = await resolveActingUser(toUser(raw as unknown as Parameters<typeof toUser>[0]), { grantingPolicy: memo, strict: true });
    if (!member) throw new Error('the member could not be mapped');
    return member as unknown as OperationReader;
}

/**
 * After a clearance or marker change on `operationId` (the host org's): take off its roster everyone who would no longer read it
 * in full as a member of its roster, clear the stored answers of those it keeps out, and take back the run grants of deputies it
 * keeps out. `leave` is leaveOperation (passed in: this module is below ops.ts), called as an officer's removal by `actorId`.
 */
export async function dropRosterWhoNoLongerSee(
    hostOrgId: string,
    operationId: string,
    actorId: number,
    leave: (operationId: string, userId: number, organizationId: string, by: 'officer', actorId: number) => Promise<boolean>,
): Promise<RosterDropAnswer> {
    const answer: RosterDropAnswer = { dropped: 0, unchecked: 0 };
    if (!hostOrgId) throw new Error('dropRosterWhoNoLongerSee: organizationId is required');
    const read = await readOperationVerdictSource(hostOrgId, operationId);
    if (!read.source) {
        log.warn('roster drop: the operation could not be read; nobody taken off', { organizationId: hostOrgId, operationId, code: read.code });
        return { dropped: 0, unchecked: 1 };
    }
    const source = read.source;
    if (source.status === OperationStatus.Concluded) return answer;
    const opId = source.id;
    // Nothing raised: no clearance and no marker keeps nobody out who is on the roster.
    if ((source.clearanceLevel ?? 0) <= 0 && (source.limitingMarkers ?? []).length === 0) return answer;

    // The whole roster, a page at a time (PostgREST cuts a response at 1,000 rows, saying nothing), by user id.
    const all: number[] = [];
    let after = 0;
    for (let page = 0; ; page++) {
        if (page === ROSTER_PAGES_MOST) {
            answer.unchecked++;
            log.warn('roster drop: the roster is longer than the drop reads; the rest is unchecked', { organizationId: hostOrgId, operationId, read: all.length });
            break;
        }
        const { data: seats, error: seatErr } = await supabase.from('operation_participants')
            .select('user_id')
            .eq('operation_id', opId)
            .gt('user_id', after)
            .order('user_id', { ascending: true })
            .limit(ROSTER_PAGE);
        if (seatErr) {
            log.warn('roster drop: the roster could not be read; nobody taken off', { organizationId: hostOrgId, operationId, code: seatErr.code ?? null });
            return { dropped: 0, unchecked: 1 };
        }
        const rows = ((seats ?? []) as Array<{ user_id: unknown }>).map((s) => s.user_id).filter(isPersonId);
        all.push(...rows);
        if (rows.length < ROSTER_PAGE) break;
        after = rows[rows.length - 1];
    }
    const rosterIds = [...new Set(all)];
    const onRoster = new Set(rosterIds);

    // The stored answers (Maybe and Can't) and the deputies: a read that fails is unchecked, never "nobody".
    const stored = await readStoredIntents(hostOrgId, opId);
    if (stored === null) answer.unchecked++;
    const answerIds = [...new Set((stored ?? []).map((s) => s.userId).filter((id) => isPersonId(id) && !onRoster.has(id)))];
    let deputyIds: number[] = [];
    try {
        deputyIds = [...new Set((await listRunDeputies(hostOrgId, opId)).map((d) => d.userId).filter(isPersonId))];
    } catch (err) {
        answer.unchecked++;
        log.warn('roster drop: the deputies could not be read; none taken back', { organizationId: hostOrgId, operationId, kind: err instanceof Error ? err.name : typeof err });
    }
    // The open seat requests (one per member per operation): an asker need not be on the roster.
    let asks: OpenAsk[] = [];
    try {
        asks = (await readOpenAsks(opId)).filter((a) => isPersonId(a.userId));
        if (asks.length >= ASKS_PAGE) {
            answer.unchecked++;
            log.warn('roster drop: more seat requests are open than the drop reads; the rest is unchecked', { organizationId: hostOrgId, operationId, read: asks.length });
        }
    } catch (err) {
        answer.unchecked++;
        log.warn('roster drop: the seat requests could not be read; none withdrawn', { organizationId: hostOrgId, operationId, kind: err instanceof Error ? err.name : typeof err });
    }

    const ids = [...new Set([...rosterIds, ...answerIds, ...deputyIds, ...asks.map((a) => a.userId)])];
    if (ids.length === 0) return answer;

    // Each member as the verdict reads them, in their own org (the host's, or an accepted ally's). A member whose row is gone is no
    // reader, and is left as they are. A chunk that fails leaves every member in it unchecked.
    const rows = new Map<number, Record<string, unknown>>();
    const unread = new Set<number>();
    for (let i = 0; i < ids.length; i += JUDGE_CHUNK) {
        const chunk = ids.slice(i, i + JUDGE_CHUNK);
        const { data: people, error: peopleErr } = await supabase.from('users')
            .select(MEMBER_JUDGE_SELECT)
            .in('id', chunk)
            .is('deleted_at', null)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (peopleErr) {
            log.warn('roster drop: members could not be read; left as they are', { organizationId: hostOrgId, operationId, code: peopleErr.code ?? null });
            for (const id of chunk) unread.add(id);
            continue;
        }
        for (const p of (people ?? []) as unknown as Array<Record<string, unknown>>) {
            if (isPersonId(p.id) && typeof p.organization_id === 'string' && p.organization_id) rows.set(p.id, p);
        }
    }

    const memo = grantingPolicyMemo();
    const judged = new Map<number, OperationReader | null | 'gone'>();
    /** The member as they would read it themselves (strict); null when they could not be judged (counted once), 'gone' when no row. */
    const readerOf = async (userId: number): Promise<OperationReader | null | 'gone'> => {
        const known = judged.get(userId);
        if (known !== undefined) return known;
        let reader: OperationReader | null | 'gone' = null;
        const raw = rows.get(userId);
        if (unread.has(userId)) {
            answer.unchecked++;
        } else if (!raw) {
            reader = 'gone';
        } else {
            try {
                reader = await strictOperationReader(raw, memo);
            } catch (err) {
                answer.unchecked++;
                log.warn('roster drop: a member could not be judged; left as they are', { organizationId: hostOrgId, operationId, userId, kind: err instanceof Error ? err.name : typeof err });
            }
        }
        judged.set(userId, reader);
        return reader;
    };
    const keptOut = async (userId: number, as: 'roster' | 'deputy'): Promise<boolean> => {
        const member = await readerOf(userId);
        return member !== 'gone' && member !== null && !memberWouldSee(source, member, as);
    };

    for (const userId of rosterIds) {
        if (!(await keptOut(userId, 'roster'))) continue;
        try {
            if (await leave(opId, userId, hostOrgId, 'officer', actorId)) answer.dropped++;
        } catch (err) {
            answer.unchecked++;
            log.warn('roster drop: a member could not be taken off; left on the roster', { organizationId: hostOrgId, operationId, userId, kind: err instanceof Error ? err.name : typeof err });
        }
    }
    // Every open request of an asker it keeps out, judged as approving it would seat them. A roster member's went with leaving it
    // (dropAsks deletes only what is still open, so nothing is counted twice).
    const withdraw: OpenAsk[] = [];
    for (const ask of asks) if (await keptOut(ask.userId, 'roster')) withdraw.push(ask);
    if (withdraw.length > 0) {
        try {
            const gone = await dropAsks(hostOrgId, opId, withdraw, { by: 'system', reason: 'withdrawn' });
            if (gone.length > 0) answer.asksWithdrawn = gone.length;
        } catch (err) {
            answer.unchecked += withdraw.length;
            log.warn('roster drop: seat requests could not be withdrawn; left open', { organizationId: hostOrgId, operationId, asks: withdraw.length, kind: err instanceof Error ? err.name : typeof err });
        }
    }
    for (const userId of answerIds) {
        if (!(await keptOut(userId, 'roster'))) continue;
        try {
            await clearIntent(hostOrgId, opId, userId);
            answer.answersCleared = (answer.answersCleared ?? 0) + 1;
        } catch (err) {
            answer.unchecked++;
            log.warn('roster drop: an answer could not be cleared; left as it is', { organizationId: hostOrgId, operationId, userId, kind: err instanceof Error ? err.name : typeof err });
        }
    }
    for (const userId of deputyIds) {
        if (!(await keptOut(userId, 'deputy'))) continue;
        try {
            if ((await revokeRun(hostOrgId, opId, userId)).revoked) answer.deputiesRevoked = (answer.deputiesRevoked ?? 0) + 1;
        } catch (err) {
            answer.unchecked++;
            log.warn('roster drop: a deputy grant could not be taken back; left as it is', { organizationId: hostOrgId, operationId, userId, kind: err instanceof Error ? err.name : typeof err });
        }
    }
    if (answer.dropped > 0 || answer.answersCleared || answer.deputiesRevoked || answer.asksWithdrawn) {
        log.info('roster drop: members no longer cleared were taken off', { organizationId: hostOrgId, operationId, dropped: answer.dropped, answersCleared: answer.answersCleared ?? 0, deputiesRevoked: answer.deputiesRevoked ?? 0, asksWithdrawn: answer.asksWithdrawn ?? 0 });
    }
    return answer;
}
