// Recusal's strict reads. lib/recusal.ts decides; this file reads what it decides from: the org's units (id, parent,
// lead), each member's unit, and a case's own context (its subject, complainant, statement givers, named members and,
// on a ban appeal, the member who placed the ban). Every read is org-scoped and STRICT: a failed or incomplete read
// throws, because a recusal that could not be read is never drawn as "not recused". Nothing here reads an override or
// a break glass (lib/db/caseAccess.ts does, for the one viewer it answers for).
//
// The org's chain scope (lib/recusalWords.ts) is read with the units, strictly: a failed read throws (the request refuses,
// as a failed unit read does), and a missing row or an unknown value is the whole chain. It governs People Ops casework
// (caseRecusalOf, and readCaseAccessMany's bulk read); Justice's recusalOf never reads it, so the court's bench runs the
// whole chain whatever People Ops chose. Under `direct` the standing of each lead the walks weigh (readLeadStanding) is
// read straight after the units, as strictly (withLeadStanding): their ids are known only once the units are read, since no
// relation joins units.leader_id to users. The whole chain reads nothing more.

import { supabase, getSystemRoles } from './common.js';
import {
    caseRecusalReasons, chainLeadIds, recusalReasons, type CaseRecusalContext, type RecusalContext, type RecusalReason,
    type RecusalRelations,
} from '../recusal.js';
import type { RecusalOf } from '../peopleOpsContract.js';
import type { UnitLink } from '../unitTree.js';
import { recusalScopeOf, type RecusalScope } from '../recusalWords.js';
import { atPace, type ReadPace } from './readPace.js';

/** A keyset page (PostgREST cuts every response at 1,000 rows). */
const PAGE = 1000;
/** Ids per `.in()` read. */
const ID_CHUNK = 200;

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

/** Every unit of the org as a chain link, keyset-paged on id. Throws on a failed read. */
export async function readOrgUnitLinks(organizationId: string): Promise<UnitLink[]> {
    if (!organizationId) throw new Error('readOrgUnitLinks: organizationId is required');
    const out: UnitLink[] = [];
    let after = 0;
    for (;;) {
        const { data, error } = await supabase.from('units')
            .select('id, parent_unit_id, leader_id')
            .eq('organization_id', organizationId)
            .gt('id', after)
            .order('id', { ascending: true })
            .limit(PAGE);
        if (error) throw new Error(`readOrgUnitLinks: ${error.code ?? 'read failed'}`);
        const rows = (data ?? []) as Array<{ id: number; parent_unit_id: number | null; leader_id: number | null }>;
        for (const r of rows) out.push({ id: r.id, parentUnitId: r.parent_unit_id, leaderId: r.leader_id });
        if (rows.length < PAGE) return out;
        const last = rows[rows.length - 1].id;
        if (last <= after) throw new Error('readOrgUnitLinks: the read did not advance');
        after = last;
    }
}

/** Each member's unit (null for none). Every id must be a member of the org, or it throws. */
export async function readUnitOf(organizationId: string, memberIds: readonly number[]): Promise<Map<number, number | null>> {
    if (!organizationId) throw new Error('readUnitOf: organizationId is required');
    const ids = Array.from(new Set(memberIds));
    if (ids.some((id) => !isId(id))) throw new Error('readUnitOf: a member id is not an id');
    const out = new Map<number, number | null>();
    for (let i = 0; i < ids.length; i += ID_CHUNK) {
        const chunk = ids.slice(i, i + ID_CHUNK);
        const { data, error } = await supabase.from('users')
            .select('id, unit_id')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(ID_CHUNK);
        if (error) throw new Error(`readUnitOf: ${error.code ?? 'read failed'}`);
        for (const r of (data ?? []) as Array<{ id: number; unit_id: number | null }>) out.set(r.id, isId(r.unit_id) ? r.unit_id : null);
    }
    for (const id of ids) if (!out.has(id)) throw new Error(`readUnitOf: member ${id} is not in the org`);
    return out;
}

/** The settings key the People Ops recusal scope is stored under (`{ scope }`; server-only, lib/settingsKeys.ts). */
export const RECUSAL_SETTINGS_KEY = 'peopleOpsRecusal';

/**
 * The org's People Ops chain scope. STRICT: a failed read throws; no row, or any value but 'direct', is the whole chain.
 */
export async function readRecusalScope(organizationId: string): Promise<RecusalScope> {
    if (!organizationId) throw new Error('readRecusalScope: organizationId is required');
    const { data, error } = await supabase.from('settings')
        .select('value')
        .eq('organization_id', organizationId)
        .eq('key', RECUSAL_SETTINGS_KEY)
        .maybeSingle();
    if (error) throw new Error(`readRecusalScope: ${error.code ?? 'read failed'}`);
    const value = (data as { value?: unknown } | null)?.value;
    return recusalScopeOf(value && typeof value === 'object' && !Array.isArray(value) ? (value as { scope?: unknown }).scope : undefined);
}

type StandingRows = { data: unknown; error: { code?: string } | null };

/**
 * Each lead's standing for a `direct` walk: true while they are a current member of the org, judged as caseAccess judges
 * a departed viewer (lib/db/caseAccess.ts readMemberStanding): a row in the org with `departed_at` and `deleted_at` unset,
 * not on the system Client ROLE ID; and not banned for good (an un-lifted ban with no expiry, keyed on user_id as
 * filterActivelyBanned keys it). Departure (lib/db/departure.ts) stamps `departed_at` and moves the member to the Client
 * role, and a ban for good (api/actions/bans.ts: "banned for good is gone") touches no users row; neither touches
 * units.leader_id, so a unit led by someone gone still names them. A temporary ban is a lockout, not a removal (the seat
 * waits for them), so its lead stays current. A lead with no row in the org is not a current member. STRICT: a failed read,
 * or a Client role that cannot be placed, throws; a lead whose standing could not be read is never drawn as gone or as
 * active. The bans are read in the same wave as the rows. `pace` as readCaseAccessMany's (a search: one statement at a time).
 */
export async function readLeadStanding(organizationId: string, leadIds: readonly number[], pace?: ReadPace): Promise<Map<number, boolean>> {
    if (!organizationId) throw new Error('readLeadStanding: organizationId is required');
    const ids = Array.from(new Set(leadIds));
    if (ids.some((id) => !isId(id))) throw new Error('readLeadStanding: a lead id is not an id');
    const out = new Map<number, boolean>();
    if (ids.length === 0) return out;
    const chunks: number[][] = [];
    for (let i = 0; i < ids.length; i += ID_CHUNK) chunks.push(ids.slice(i, i + ID_CHUNK));
    const [roles, ...pages] = await atPace<unknown>(pace, [
        () => getSystemRoles(organizationId),
        ...chunks.map((chunk) => async () => supabase.from('users')
            .select('id, role_id, departed_at, deleted_at')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(ID_CHUNK)),
        // A member holds at most one un-lifted ban (the partial unique index on (organization_id, user_id) WHERE lifted_at
        // IS NULL), so a chunk of ID_CHUNK ids never returns more than ID_CHUNK rows: the limit never cuts a banned lead.
        ...chunks.map((chunk) => async () => supabase.from('organization_bans')
            .select('user_id')
            .eq('organization_id', organizationId)
            .in('user_id', chunk)
            .is('lifted_at', null)
            .is('expires_at', null)
            .order('user_id', { ascending: true })
            .limit(ID_CHUNK)),
    ]) as [Awaited<ReturnType<typeof getSystemRoles>>, ...StandingRows[]];
    for (const page of pages) {
        if (page.error || !Array.isArray(page.data)) throw new Error(`readLeadStanding: ${page.error?.code ?? 'read failed'}`);
    }
    const clientRoleId = roles?.client?.id;
    if (typeof clientRoleId !== 'number') throw new Error('readLeadStanding: the Client role could not be placed');
    const bannedForGood = new Set<number>();
    for (const page of pages.slice(chunks.length)) {
        for (const r of page.data as Array<{ user_id: number | null }>) if (isId(r.user_id)) bannedForGood.add(r.user_id);
    }
    for (const page of pages.slice(0, chunks.length)) {
        for (const r of page.data as Array<{ id: number; role_id: number | null; departed_at: string | null; deleted_at: string | null }>) {
            out.set(r.id, r.departed_at === null && r.deleted_at === null && r.role_id !== clientRoleId && !bannedForGood.has(r.id));
        }
    }
    for (const id of ids) if (!out.has(id)) out.set(id, false);
    return out;
}

/**
 * The relations as a decision needs them: under `direct`, with the standing of every lead the walks weigh (chainLeadIds,
 * read strictly by readLeadStanding); under the whole chain, as they are (nothing more is read).
 */
export async function withLeadStanding(organizationId: string, rel: RecusalRelations, pace?: ReadPace): Promise<RecusalRelations> {
    if (rel.scope !== 'direct') return rel;
    return { ...rel, leadStanding: await readLeadStanding(organizationId, chainLeadIds(rel), pace) };
}

/** The units, each member's unit and (People Ops only, `scoped`) the org's scope, read together; under `direct`, then the leads' standing. */
async function relationsFor(organizationId: string, subjectId: number, candidateIds: readonly number[], scoped: boolean): Promise<RecusalRelations> {
    const [units, unitOf, scope] = await Promise.all([
        readOrgUnitLinks(organizationId),
        readUnitOf(organizationId, [subjectId, ...candidateIds]),
        scoped ? readRecusalScope(organizationId) : Promise.resolve<RecusalScope>('chain'),
    ]);
    return withLeadStanding(organizationId, { units, unitOf, scope });
}

/**
 * Justice contract item 1 (frozen): each candidate's reasons. STRICT; never reads an override or a break glass. The whole
 * chain always: the court does not follow People Ops' scope.
 */
export const recusalOf: RecusalOf = async (org: string, ctx: RecusalContext, candidateIds: number[]): Promise<Map<number, RecusalReason[]>> => {
    if (!org) throw new Error('recusalOf: organizationId is required');
    if (!isId(ctx.subjectId)) throw new Error('recusalOf: subjectId is required');
    return recusalReasons(ctx, candidateIds, await relationsFor(org, ctx.subjectId, candidateIds, false));
};

/**
 * recusalOf for a case's own context, on the org's People Ops scope (read strictly with the units): with no member
 * subject (an external applicant) the chain is neither read nor drawn, and the scope is not read.
 */
export async function caseRecusalOf(
    organizationId: string,
    ctx: CaseRecusalContext,
    candidateIds: readonly number[],
): Promise<Map<number, RecusalReason[]>> {
    if (!organizationId) throw new Error('caseRecusalOf: organizationId is required');
    if (ctx.subjectId === null) return caseRecusalReasons(ctx, candidateIds, { units: [], unitOf: new Map() });
    return caseRecusalReasons(ctx, candidateIds, await relationsFor(organizationId, ctx.subjectId, candidateIds, true));
}

/** The case columns its recusal context reads. */
export interface CaseRecusalSource {
    id: string;
    kind: string;
    subject_user_id: number | null;
    linked_user_id: number | null;
    complainant_user_id: number | null;
    ban_id: number | null;
}

/** Ids from one non-null log column, keyset-paged on the line's id. */
async function logIds(organizationId: string, caseId: string, column: 'statement_by_user_id' | 'named_user_ids'): Promise<number[]> {
    const out: number[] = [];
    let after = '';
    for (;;) {
        let q = supabase.from('hr_application_logs')
            .select(`id, ${column}`)
            .eq('organization_id', organizationId)
            .eq('application_id', caseId)
            .not(column, 'is', null);
        if (after) q = q.gt('id', after);
        const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
        if (error) throw new Error(`readCaseRecusalContext: ${error.code ?? 'read failed'}`);
        const rows = (data ?? []) as Array<Record<string, unknown> & { id: string }>;
        for (const r of rows) {
            const v = r[column];
            for (const id of Array.isArray(v) ? v : [v]) if (isId(id)) out.push(id);
        }
        if (rows.length < PAGE) return out;
        const last = rows[rows.length - 1].id;
        if (last <= after) throw new Error('readCaseRecusalContext: the read did not advance');
        after = last;
    }
}

/**
 * A case's recusal context, read strictly: its subject (an application's applicant; null for an external applicant), its
 * complainant, everyone whose statement is on it and everyone named on it, and on a ban appeal the member who placed the
 * ban.
 */
export async function readCaseRecusalContext(organizationId: string, caseRow: CaseRecusalSource): Promise<CaseRecusalContext> {
    if (!organizationId) throw new Error('readCaseRecusalContext: organizationId is required');
    const [statementAuthorIds, namedIds, appealedDeciderId] = await Promise.all([
        logIds(organizationId, caseRow.id, 'statement_by_user_id'),
        logIds(organizationId, caseRow.id, 'named_user_ids'),
        (async (): Promise<number | undefined> => {
            if (caseRow.kind !== 'ban_appeal' || !isId(caseRow.ban_id)) return undefined;
            const { data, error } = await supabase.from('organization_bans')
                .select('banned_by')
                .eq('organization_id', organizationId)
                .eq('id', caseRow.ban_id)
                .maybeSingle();
            if (error) throw new Error(`readCaseRecusalContext: ${error.code ?? 'read failed'}`);
            const by = (data as { banned_by: number | null } | null)?.banned_by;
            return isId(by) ? by : undefined;
        })(),
    ]);
    const subject = isId(caseRow.subject_user_id) ? caseRow.subject_user_id : isId(caseRow.linked_user_id) ? caseRow.linked_user_id : null;
    return {
        subjectId: subject,
        ...(isId(caseRow.complainant_user_id) ? { complainantId: caseRow.complainant_user_id } : {}),
        statementAuthorIds: Array.from(new Set(statementAuthorIds)),
        namedIds: Array.from(new Set(namedIds)),
        ...(appealedDeciderId !== undefined ? { appealedDeciderId } : {}),
    };
}
