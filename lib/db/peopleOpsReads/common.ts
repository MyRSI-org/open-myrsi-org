// What every People Ops reader shares. STRICT: a read that fails throws (never safeFetch, never a silent []), and a
// section that can fail on its own is a block (`ok | unavailable`). Every read is org-scoped and fails CLOSED on a
// missing org. A case's columns are read in two steps: what caseAccess decides from (CASE_AUTH_SELECT, plus the
// register's stage and age), then the subject's name only for the rows the viewer may see, so a withheld row's names are
// never read for it, let alone sent (CASE_WITHHELD_SELECT is all it leaves with).

import { supabase } from '../common.js';
import { CASE_AUTH_SELECT, withheldCase, withheldRecusalOf, type CaseAuthRow, type CaseActor } from '../caseAccess.js';
import { handleSealerFor, type CaseHandleViewer } from '../../caseHandle.js';
import type { CaseAccess } from '../../caseAccess.js';
import type { CaseKind, CaseTier } from '../../peopleOps.js';
import type { CaseListRow, CaseRegisterEntry, PeopleSubject, WithheldCaseRow, WithheldRecusal } from '../../peopleOpsReads.js';
import { readCaseAccessDetailed } from './access.js';

export type { CaseActor } from '../caseAccess.js';

/** A read that could not be completed. Nothing is decided or shown from it. */
export class PeopleReadError extends Error {
    constructor(what: string, cause?: unknown) {
        super(`could not read ${what}`, cause === undefined ? undefined : { cause });
        this.name = 'PeopleReadError';
    }
}

type Answer = { data: unknown; error: unknown };
type HeadAnswer = { count: number | null; error: unknown };

/** The rows of a list read, or a throw: an error, or anything that is not a list, is never an empty list. */
export function rowsOf<T>(res: Answer, what: string): T[] {
    if (res.error) throw new PeopleReadError(what, res.error);
    if (!Array.isArray(res.data)) throw new PeopleReadError(what);
    return res.data as T[];
}

/** The one row of a by-id read (null: there is none), or a throw. */
export function oneOf<T>(res: Answer, what: string): T | null {
    if (res.error) throw new PeopleReadError(what, res.error);
    if (res.data === null || res.data === undefined) return null;
    if (Array.isArray(res.data) || typeof res.data !== 'object') throw new PeopleReadError(what);
    return res.data as T;
}

/** An exact head count, or null when it could not be counted (never a 0 for "could not tell"). */
export function countOf(res: HeadAnswer): number | null {
    return !res.error && typeof res.count === 'number' && res.count >= 0 ? res.count : null;
}

export const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;
export const requireOrg = (fn: string, organizationId: string): void => {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
};

/** Ids per `.in()` read. */
export const ID_CHUNK = 200;
export function chunks<T>(xs: readonly T[], size = ID_CHUNK): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
    return out;
}

/** An instant or a uuid as a value inside a logic tree: shape-checked, then quoted, so nothing in it is syntax. */
export const quotedInstant = (iso: string): string => {
    if (!/^[0-9T:.+\-Z ]+$/.test(iso)) throw new Error('quotedInstant: not an instant');
    return `"${iso}"`;
};
export const plainUuid = (id: string): string => {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('plainUuid: not a uuid');
    return id;
};

// ── Cases as list rows ───────────────────────────────────────────────────────────

/** What a list reads of a case to decide and place it: the access columns, its pipeline stage and its age. */
export const CASE_LIST_SELECT = `${CASE_AUTH_SELECT}, stage_id, created_at`;
/** The subject's name as the case names them: read only for rows the viewer may see. */
export const CASE_NAME_SELECT = 'id, applicant_name, rsi_handle';

export interface CaseListSource extends CaseAuthRow {
    stage_id: string | null;
    created_at: string;
}

/** Each case's name columns, org-scoped. Strict. */
export async function readCaseNames(organizationId: string, ids: readonly string[]): Promise<Map<string, { name: string; handle: string | null }>> {
    requireOrg('readCaseNames', organizationId);
    const out = new Map<string, { name: string; handle: string | null }>();
    for (const chunk of chunks([...new Set(ids)])) {
        const rows = rowsOf<{ id: string; applicant_name: string | null; rsi_handle: string | null }>(await supabase.from('hr_applications')
            .select(CASE_NAME_SELECT)
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length), 'the cases\' names');
        for (const r of rows) out.set(r.id, { name: r.applicant_name ?? '', handle: r.rsi_handle ? r.rsi_handle : null });
    }
    return out;
}

/** Undecided: no outcome, or referred to command (whose holders still decide it). */
export const isOpenOutcome = (outcome: string | null): boolean => outcome === null || outcome === 'referred_command';

/**
 * A withheld row: its place and age, and a handle sealed for this viewer in place of its id (lib/db/caseAccess.ts
 * withheldCase, the one projection). Nothing on it is the case's id, or stable across reads or viewers. `recusal` only
 * for the viewer the override would lift (the caller passes it from readCaseAccessDetailed or readCaseAccess alone).
 */
export const toWithheldRow = (r: { id: string; sensitivity: string; created_at: string }, viewer: CaseHandleViewer, recusal?: WithheldRecusal): WithheldCaseRow =>
    withheldCase(r, handleSealerFor(viewer), recusal);

/** The viewer a reader seals handles for: the org and the resolved member. */
export const viewerOf = (organizationId: string, actor: CaseActor): CaseHandleViewer => ({ organizationId, userId: actor.userId });

/** A readable case as a list row: an allowlist rebuild, never a spread of the row. */
export function toCaseListRow(r: CaseListSource, access: CaseAccess, name: { name: string; handle: string | null } | undefined, nowMs: number): CaseListRow {
    const subject: PeopleSubject = {
        userId: isId(r.subject_user_id) ? r.subject_user_id : isId(r.linked_user_id) ? r.linked_user_id : null,
        name: name?.name ?? '',
        handle: name?.handle ?? null,
    };
    const due = r.stage_due_at ?? null;
    return {
        id: r.id,
        withheld: false,
        level: access.level === 'full' ? 'full' : 'row',
        canWrite: access.level === 'full' && access.canWrite,
        kind: r.kind as CaseKind,
        tier: r.sensitivity as CaseTier,
        subject,
        ladderStage: r.ladder_stage ?? null,
        stageId: r.stage_id ?? null,
        ownerId: isId(r.assigned_recruiter_id) ? r.assigned_recruiter_id : null,
        outcome: r.outcome ?? null,
        createdAt: r.created_at,
        stageDueAt: due,
        overdue: isOpenOutcome(r.outcome) && due !== null && Date.parse(due) < nowMs,
    };
}

/**
 * Each case through caseAccess, in place: full and row as list rows, withheld as its place and age. A row the viewer may
 * not see at all (`none`) is left out and counted in `dropped`, so the caller carries no meta for the page. The readers
 * scope their SQL so that `none` never comes back; `dropped` is the tripwire.
 */
export async function projectCases(
    organizationId: string,
    actor: CaseActor,
    rows: readonly CaseListSource[],
    nowMs: number,
    known?: { isClient: boolean; departed: boolean },
): Promise<{ rows: CaseRegisterEntry[]; aligned: Array<CaseRegisterEntry | null>; access: Map<string, CaseAccess>; dropped: number }> {
    const { access, recusedWhy } = await readCaseAccessDetailed(organizationId, actor, rows, known);
    const seen = rows.filter((r) => {
        const level = access.get(r.id)?.level;
        return level === 'full' || level === 'row';
    });
    const names = seen.length > 0 ? await readCaseNames(organizationId, seen.map((r) => r.id)) : new Map();
    const viewer = viewerOf(organizationId, actor);
    const aligned = rows.map((r): CaseRegisterEntry | null => {
        const a = access.get(r.id);
        if (!a || a.level === 'none') return null;
        if (a.level !== 'withheld') return toCaseListRow(r, a, names.get(r.id), nowMs);
        // The kind, stage and why for the one viewer the override would lift; for anyone else the plain withheld row.
        const why = recusedWhy.get(r.id);
        return toWithheldRow(r, viewer, why ? withheldRecusalOf(r, why) : undefined);
    });
    const out = aligned.filter((e): e is CaseRegisterEntry => e !== null);
    return { rows: out, aligned, access, dropped: rows.length - out.length };
}

// The readable-only page lives in lib/db/readableOnly.ts (the Operations Past read shares it).
export { READABLE_SCAN_ROUNDS, readReadableOnly } from '../readableOnly.js';

/** Aligned projection of case rows: each one's entry, or null when it is not seen at all. */
export async function projectCasesAligned(
    organizationId: string,
    actor: CaseActor,
    rows: readonly CaseListSource[],
    nowMs: number,
    known?: { isClient: boolean; departed: boolean },
): Promise<Array<CaseRegisterEntry | null>> {
    return (await projectCases(organizationId, actor, rows, nowMs, known)).aligned;
}

/**
 * The SQL scope of the cases a viewer may see at all (caseAccess at withheld or better), so a list's cap and cursor are
 * never spent on a row it cannot show. A caseworker sees every case of the org but those about them; an admin:user:ban
 * holder every ban appeal but those about them; anyone else, and both of them besides, the cases they are on (the access
 * list), broke glass on, or (holding break glass) that were referred to command. Null when the viewer can see none.
 */
export interface CaseScope {
    /** The PostgREST logic tree the rows must match (any of), or null for every case of the org. */
    anyOf: string | null;
    /** The viewer's own id: rows about them (as subject or applicant) are left out in SQL. */
    excludeAbout: number;
}

export function aboutFilter(me: number): string[] {
    return [`subject_user_id.is.null,subject_user_id.neq.${me}`, `linked_user_id.is.null,linked_user_id.neq.${me}`];
}

/** Apply a scope to a case query: the "not about me" legs, then the any-of tree. */
export function scoped<Q extends { or(filters: string): Q }>(query: Q, scope: CaseScope): Q {
    let q = query;
    for (const leg of aboutFilter(scope.excludeAbout)) q = q.or(leg);
    if (scope.anyOf !== null) q = q.or(scope.anyOf);
    return q;
}
