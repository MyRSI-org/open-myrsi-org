// caseAccess's reads. lib/caseAccess.ts decides; this file reads its inputs ONCE per request, for one viewer on one case:
// the case (org-scoped), the viewer's own row (their role, by the system Client ROLE ID, and whether they departed), their
// open access-list row, their break glass and their override on this case, and their recusal from the case's own context.
// Every read is strict: a read that fails throws (the request refuses), never grants. A viewer who cannot be placed reads
// nothing: a missing member row answers as departed, a Client role that cannot be placed as Client.
//
// It also holds the projections every path that returns case content uses: CASE_WITHHELD_SELECT and withheldCase for a
// withheld row (for the one viewer the override would lift, withheldRecusalOf adds the kind, the stage and why, never
// who), and subjectCaseEntry for the subject's own view, which blanks a complainant whose name is withheld wherever a
// field would name them.

import { supabase, getSystemRoles } from './common.js';
import { caseAccess, overrideWouldLift, type CaseAccess, type CaseAccessRow, type CaseViewer } from '../caseAccess.js';
import { isCaseKind, isCaseOutcome, isCaseTier } from '../peopleOps.js';
import { recusedWhyOf, type CaseRecusalContext } from '../recusal.js';
import type { RecusedWhy } from '../recusalWords.js';
import type { WithheldRecusal } from '../peopleOpsReads.js';
import { caseRecusalOf, readCaseRecusalContext } from './recusal.js';
import type { CaseHandleSealer } from '../caseHandle.js';
import { atPace, type ReadPace } from './readPace.js';

/** The case columns the writers and the access answer read (never content: no notes, no vetting data). */
export const CASE_AUTH_SELECT = 'id, kind, sensitivity, assigned_recruiter_id, subject_user_id, linked_user_id, '
    + 'complainant_user_id, complainant_withheld, outcome, ladder_stage, court_from_stage, ban_id, stage_due_at';

/** A withheld row's columns: its place and age ("A case exists · sealed · day 9"), nothing a reader could learn from. */
export const CASE_WITHHELD_SELECT = 'id, sensitivity, created_at';

export interface CaseAuthRow {
    id: string;
    kind: string;
    sensitivity: string;
    assigned_recruiter_id: number | null;
    subject_user_id: number | null;
    linked_user_id: number | null;
    complainant_user_id: number | null;
    complainant_withheld: boolean;
    outcome: string | null;
    ladder_stage: string | null;
    court_from_stage: string | null;
    ban_id: number | null;
    stage_due_at: string | null;
}

/** Who is asking: the dispatcher's authenticated member and their RESOLVED permissions (never a client value). */
export interface CaseActor {
    userId: number;
    permissions: readonly string[];
}

export interface CaseAccessRead {
    caseRow: CaseAuthRow;
    access: CaseAccess;
    viewer: CaseViewer;
    recusalCtx: CaseRecusalContext;
    /** Set only when the override would lift this viewer's withheld read (overrideWouldLift): why, for their row alone. */
    recusedWhy?: RecusedWhy[];
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isCaseId = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

/** The answer's case columns, from the row; a word the CHECKs would refuse throws rather than guessing. */
export function caseAccessRowOf(row: CaseAuthRow): CaseAccessRow {
    if (!isCaseKind(row.kind) || !isCaseTier(row.sensitivity) || (row.outcome !== null && !isCaseOutcome(row.outcome))) {
        throw new Error('caseAccessRowOf: the case carries a word 028 does not admit');
    }
    return {
        kind: row.kind,
        sensitivity: row.sensitivity,
        ownerId: isId(row.assigned_recruiter_id) ? row.assigned_recruiter_id : null,
        subjectUserId: isId(row.subject_user_id) ? row.subject_user_id : null,
        applicantUserId: isId(row.linked_user_id) ? row.linked_user_id : null,
        complainantUserId: isId(row.complainant_user_id) ? row.complainant_user_id : null,
        outcome: row.outcome,
    };
}

/** The case, org-scoped, or null (missing or another org's: the caller answers both with ONE 404). Throws on a failed read. */
export async function readCaseAuthRow(organizationId: string, caseId: string): Promise<CaseAuthRow | null> {
    if (!organizationId) throw new Error('readCaseAuthRow: organizationId is required');
    if (!isCaseId(caseId)) return null;
    const { data, error } = await supabase.from('hr_applications')
        .select(CASE_AUTH_SELECT)
        .eq('organization_id', organizationId)
        .eq('id', caseId)
        .maybeSingle();
    if (error) throw new Error(`readCaseAuthRow: ${error.code ?? 'read failed'}`);
    return (data as unknown as CaseAuthRow | null) ?? null;
}

/** Ids per `.in()` read. */
const ID_CHUNK = 200;

/**
 * The cases among `caseIds` that are this org's (readCaseAuthRow's columns and rule, many at once): one in another org, or
 * none, is absent; an id that is not a case id is never sent. Throws on a failed read.
 */
export async function readCaseAuthRows(organizationId: string, caseIds: readonly string[]): Promise<CaseAuthRow[]> {
    if (!organizationId) throw new Error('readCaseAuthRows: organizationId is required');
    const ids = [...new Set(caseIds.filter(isCaseId))];
    const out: CaseAuthRow[] = [];
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
        const chunk = ids.slice(i, i + ID_CHUNK);
        const { data, error } = await supabase.from('hr_applications')
            .select(CASE_AUTH_SELECT)
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (error) throw new Error(`readCaseAuthRows: ${error.code ?? 'read failed'}`);
        out.push(...((data ?? []) as unknown as CaseAuthRow[]));
    }
    return out;
}

/**
 * Whether the member is a Client (by ROLE ID) and whether they departed. Unplaceable answers true on both counts.
 * `pace`: the two reads at once (every screen and writer), or one after the other (a search); the same answer.
 */
export async function readMemberStanding(organizationId: string, userId: number, pace?: ReadPace): Promise<{ isClient: boolean; departed: boolean }> {
    const [member, roles] = await atPace<unknown>(pace, [
        async () => supabase.from('users')
            .select('id, role_id, departed_at, deleted_at')
            .eq('organization_id', organizationId)
            .eq('id', userId)
            .maybeSingle(),
        () => getSystemRoles(organizationId),
    ]) as [{ data: unknown; error: { code?: string } | null }, Awaited<ReturnType<typeof getSystemRoles>>];
    const { data, error } = member;
    if (error) throw new Error(`caseAccess: ${error.code ?? 'read failed'}`);
    const me = data as { role_id: number | null; departed_at: string | null; deleted_at: string | null } | null;
    if (!me) return { isClient: true, departed: true };
    const clientRoleId = roles?.client?.id;
    return {
        isClient: typeof clientRoleId !== 'number' || me.role_id === clientRoleId,
        departed: me.departed_at !== null || me.deleted_at !== null,
    };
}

/**
 * readMemberStanding for many members at once, by the same rule: a Client by ROLE ID, departed by departed_at or deleted_at,
 * and a member with no row in the org (or a Client role that cannot be placed) unplaceable, true on both counts. Every id
 * asked has an entry. Throws on a failed read.
 */
export async function readMembersStanding(organizationId: string, userIds: readonly number[]): Promise<Map<number, { isClient: boolean; departed: boolean }>> {
    if (!organizationId) throw new Error('readMembersStanding: organizationId is required');
    const ids = [...new Set(userIds.filter(isId))];
    const out = new Map<number, { isClient: boolean; departed: boolean }>();
    if (ids.length === 0) return out;
    const chunks: number[][] = [];
    for (let i = 0; i < ids.length; i += ID_CHUNK) chunks.push(ids.slice(i, i + ID_CHUNK));
    const [roles, ...pages] = await Promise.all([
        getSystemRoles(organizationId),
        ...chunks.map((chunk) => supabase.from('users')
            .select('id, role_id, departed_at, deleted_at')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length)),
    ]) as [Awaited<ReturnType<typeof getSystemRoles>>, ...Array<{ data: unknown; error: { code?: string } | null }>];
    const clientRoleId = roles?.client?.id;
    for (const { data, error } of pages) {
        if (error) throw new Error(`caseAccess: ${error.code ?? 'read failed'}`);
        for (const m of (data ?? []) as Array<{ id: number; role_id: number | null; departed_at: string | null; deleted_at: string | null }>) {
            out.set(m.id, {
                isClient: typeof clientRoleId !== 'number' || m.role_id === clientRoleId,
                departed: m.departed_at !== null || m.deleted_at !== null,
            });
        }
    }
    for (const id of ids) if (!out.has(id)) out.set(id, { isClient: true, departed: true });
    return out;
}

/** The viewer's open access-list row, their break glass and their override on this case. */
async function readViewerCaseRows(organizationId: string, caseId: string, userId: number): Promise<Pick<CaseViewer, 'access' | 'brokeGlass' | 'overrode'>> {
    const [acc, glass, over] = await Promise.all([
        supabase.from('hr_case_access').select('can_write')
            .eq('organization_id', organizationId).eq('case_id', caseId).eq('user_id', userId).is('removed_at', null)
            .maybeSingle(),
        supabase.from('hr_case_glass').select('id')
            .eq('organization_id', organizationId).eq('case_id', caseId).eq('actor_id', userId)
            .limit(1),
        supabase.from('hr_case_overrides').select('id')
            .eq('organization_id', organizationId).eq('case_id', caseId).eq('user_id', userId)
            .limit(1),
    ]);
    for (const r of [acc, glass, over]) if (r.error) throw new Error(`caseAccess: ${r.error.code ?? 'read failed'}`);
    const row = acc.data as { can_write: boolean } | null;
    return {
        access: row ? { canWrite: row.can_write === true } : null,
        brokeGlass: ((glass.data ?? []) as unknown[]).length > 0,
        overrode: ((over.data ?? []) as unknown[]).length > 0,
    };
}

/**
 * The viewer's access to one case: every input read once, strictly. Null when the case is not in the org (or the id is
 * not a case id). A Client, a departed member and the case's own subject are answered without reading further.
 */
export async function readCaseAccess(organizationId: string, caseId: string, actor: CaseActor): Promise<CaseAccessRead | null> {
    if (!organizationId) throw new Error('readCaseAccess: organizationId is required');
    if (!isId(actor?.userId)) throw new Error('readCaseAccess: the actor is required');
    const caseRow = await readCaseAuthRow(organizationId, caseId);
    if (!caseRow) return null;
    const row = caseAccessRowOf(caseRow);
    const standing = await readMemberStanding(organizationId, actor.userId);
    const base: CaseViewer = {
        userId: actor.userId, permissions: actor.permissions, ...standing,
        access: null, brokeGlass: false, overrode: false, recusal: [],
    };
    const emptyCtx: CaseRecusalContext = { subjectId: row.subjectUserId ?? row.applicantUserId, statementAuthorIds: [], namedIds: [] };
    if (standing.isClient || standing.departed || actor.userId === row.subjectUserId || actor.userId === row.applicantUserId) {
        return { caseRow, access: caseAccess(base, row), viewer: base, recusalCtx: emptyCtx };
    }
    const [rows, recusalCtx] = await Promise.all([
        readViewerCaseRows(organizationId, caseRow.id, actor.userId),
        readCaseRecusalContext(organizationId, caseRow),
    ]);
    const reasons = (await caseRecusalOf(organizationId, recusalCtx, [actor.userId])).get(actor.userId) ?? [];
    const viewer: CaseViewer = { ...base, ...rows, recusal: reasons };
    const access = caseAccess(viewer, row);
    if (!overrideWouldLift(viewer, row, access)) return { caseRow, access, viewer, recusalCtx };
    return { caseRow, access, viewer, recusalCtx, recusedWhy: recusedWhyOf(reasons) };
}

// ── Projections ──────────────────────────────────────────────────────────────────

/**
 * A withheld row as it leaves the server: its place and age, and the handle sealed for this viewer (lib/caseHandle.ts)
 * in place of its id. No id, kind, subject, stage, owner or content; for the one viewer the override would lift, its
 * `recusal` (the kind, the stage and why: withheldRecusalOf), and for everyone else no such key.
 */
export interface WithheldCase {
    handle: string;
    withheld: true;
    sensitivity: string;
    createdAt: string;
    recusal?: WithheldRecusal;
}

export function withheldCase(
    row: { id: string; sensitivity: string; created_at: string },
    seal: CaseHandleSealer,
    recusal?: WithheldRecusal,
): WithheldCase {
    const out: WithheldCase = { handle: seal('case', row.id), withheld: true, sensitivity: row.sensitivity, createdAt: row.created_at };
    if (recusal) out.recusal = recusal;
    return out;
}

/**
 * What a withheld row tells the viewer the override would lift (overrideWouldLift; the reasons as recusedWhyOf words
 * them): the kind, the ladder stage and whether it is with command, which is all the stage words read. Never the
 * subject, the owner, the outcome beyond that, or a unit. Throws on a kind 028 does not admit.
 */
export function withheldRecusalOf(row: { kind: string; ladder_stage: string | null; outcome: string | null }, why: readonly RecusedWhy[]): WithheldRecusal {
    if (!isCaseKind(row.kind)) throw new Error('withheldRecusalOf: the case carries a kind 028 does not admit');
    return { kind: row.kind, ladderStage: row.ladder_stage ?? null, referred: row.outcome === 'referred_command', why: [...why] };
}

/** A log entry's columns the subject's projection reads. */
export interface CaseEntryRow {
    id: string;
    entry_kind: string;
    internal: boolean;
    message: string;
    user_id: number | null;
    statement_by_user_id: number | null;
    named_user_ids: number[] | null;
    created_at: string;
}

/**
 * The subject's view of one entry, or null when it is not theirs to read (an internal entry). When the complainant's
 * name is withheld nothing names them: a statement they gave carries no statement_by_user_id (the screen reads "A
 * statement"), their id leaves named_user_ids (null when none remain), and a line they wrote carries no author.
 */
export function subjectCaseEntry(
    entry: CaseEntryRow,
    caseRow: { complainant_user_id: number | null; complainant_withheld: boolean },
): CaseEntryRow | null {
    if (entry.internal) return null;
    const hidden = caseRow.complainant_withheld && isId(caseRow.complainant_user_id) ? caseRow.complainant_user_id : null;
    if (hidden === null) return { ...entry };
    const theirs = entry.statement_by_user_id === hidden;
    const named = (entry.named_user_ids ?? []).filter((id) => id !== hidden);
    return {
        ...entry,
        user_id: entry.user_id === hidden ? null : entry.user_id,
        statement_by_user_id: theirs ? null : entry.statement_by_user_id,
        named_user_ids: named.length > 0 ? named : null,
    };
}

/** The subject's view of the case's own columns: never the complainant's id while their name is withheld. */
export function subjectCaseColumns<T extends { complainant_user_id: number | null; complainant_withheld: boolean }>(caseRow: T): T {
    return caseRow.complainant_withheld ? { ...caseRow, complainant_user_id: null } : { ...caseRow };
}
