// =============================================================================
// The owed-work routing rule: owed work goes to the holders who can act on it now. When none can, it goes to the holders
// who could act once they lift their recusal with the Override (hr:case:override_recusal, hr:override_recusal), and their
// row says so. When even that leaves nobody, the caller keeps its audience and words the row honestly
// (OWED_ROUTE_WORDS.nobody), so nobody is owed work with no way to see why. ONE place turns a permission audience into
// those three answers, on caseRecusalOf (the same reasons caseAccess reads) and the override's own rule (lib/recusal.ts
// overrideCovers: never a party). Strict: a failed read throws.
// =============================================================================

import { supabase, isModuleOn } from './common.js';
import { caseRecusalOf } from './recusal.js';
import { userHoldsPermission, usersHoldingPermission } from './permissionHolders.js';
import { isParty, overrideCovers, type CaseRecusalContext } from '../recusal.js';
import { OVERRIDE_RECUSAL_PERMISSION } from '../peopleOps.js';
/** The override tier's mark on the row (its metadata): the bell opens such a row on People Ops' Needs you (needsYouModel owedRowLink). */
export { OWED_OVERRIDE_METADATA } from '../peopleOpsReads.js';
/** The nobody tier's mark, on a row whose own link every recipient reads withheld: the bell opens it on Needs you instead. */
export { OWED_NOBODY_METADATA } from '../peopleOpsReads.js';

/** Who an owed row goes to: the holders who act now, the holders who could after Override, or nobody. */
export type OwedRoute =
    | { to: 'now'; ids: number[] }
    | { to: 'override'; ids: number[] }
    | { to: 'nobody' };

/** The row's body for each audience the rule may leave (titles stay the caller's). Plain words; never the recusal's source. */
export const OWED_ROUTE_WORDS = Object.freeze({
    override: 'You are recused from it. Override your recusal to act on it.',
    nobody: 'Everyone who could act on it is recused from it, so nobody can act on it yet.',
} as const);

/** One holder as the case judges them: free now, or recused with the Override able to lift it (permission aside). */
export interface HolderJudgement { free: boolean; overridable: boolean }

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const CHUNK = 200;

/** Of these members, the ones with an override on this case. Strict. */
async function overrodeOn(organizationId: string, caseId: string, ids: readonly number[]): Promise<Set<number>> {
    const out = new Set<number>();
    for (let i = 0; i < ids.length; i += CHUNK) {
        const chunk = ids.slice(i, i + CHUNK);
        const { data, error } = await supabase.from('hr_case_overrides')
            .select('user_id')
            .eq('organization_id', organizationId)
            .eq('case_id', caseId)
            .in('user_id', chunk)
            .order('user_id', { ascending: true })
            .limit(chunk.length);
        if (error) throw new Error(`owedRouting: ${error.code ?? 'override read failed'}`);
        for (const r of (data ?? []) as Array<{ user_id: number }>) out.add(r.user_id);
    }
    return out;
}

/**
 * Each member as a case (or the case a member's matter would open, `caseId` null) judges them: free when no recusal reason
 * holds them, or when they already overrode a recusal that is not a party's on that case; `overridable` when the Override
 * would lift what holds them (recused, not a party). Strict.
 */
export async function judgeCaseHolders(
    organizationId: string, ctx: CaseRecusalContext, caseId: string | null, ids: readonly number[],
): Promise<Map<number, HolderJudgement>> {
    if (!organizationId) throw new Error('judgeCaseHolders: organizationId is required');
    const want = [...new Set(ids.filter(isId))];
    const out = new Map<number, HolderJudgement>();
    if (want.length === 0) return out;
    const [reasons, overrode] = await Promise.all([
        caseRecusalOf(organizationId, ctx, want),
        caseId ? overrodeOn(organizationId, caseId, want) : Promise.resolve(new Set<number>()),
    ]);
    for (const id of want) {
        const r = reasons.get(id) ?? [];
        const free = r.length === 0 || (overrode.has(id) && !isParty(r));
        out.set(id, { free, overridable: !free && overrideCovers(r) });
    }
    return out;
}

/**
 * The rule over one audience (`candidates`: the act's permission holders, the caller's exclusions already made): those
 * free of the case now; else, where there is a case to lift a recusal on (`caseId`), those the Override would lift who
 * hold it; else nobody. A matter with no case yet (`caseId` null) has no Override to offer, so it goes from now to nobody.
 * The Override is a People Ops act offered on People Ops' pages: while People Ops (the `hr` switch) is off it is refused,
 * and a holder who cannot open People Ops (hr:view) cannot reach it, so the override tier is offered only while the switch
 * is on, and only to holders of both. Otherwise nobody (the ban desk runs with People Ops off).
 */
export async function routeOwedWork(
    organizationId: string,
    input: { ctx: CaseRecusalContext; caseId: string | null; candidates: readonly number[] },
): Promise<OwedRoute> {
    if (!organizationId) throw new Error('routeOwedWork: organizationId is required');
    const judged = await judgeCaseHolders(organizationId, input.ctx, input.caseId, input.candidates);
    const now = [...judged].filter(([, j]) => j.free).map(([id]) => id);
    if (now.length > 0) return { to: 'now', ids: now };
    if (input.caseId === null) return { to: 'nobody' };
    const lift = [...judged].filter(([, j]) => j.overridable).map(([id]) => id);
    if (lift.length === 0) return { to: 'nobody' };
    if (!(await isModuleOn(organizationId, 'hr'))) return { to: 'nobody' };
    const holders = await usersHoldingPermission(organizationId, OVERRIDE_RECUSAL_PERMISSION);
    const may = new Set('ids' in holders ? holders.ids : []);
    // hr:view is every member's self-service (the seeded Member role holds it): a list of its holders is the roster, cut at the
    // holder cap in a large org, so it is asked of these few Override holders alone.
    const able = lift.filter((id) => may.has(id));
    const opens = await Promise.all(able.map((id) => userHoldsPermission(organizationId, id, 'hr:view')));
    const ids = able.filter((_, i) => opens[i]);
    return ids.length > 0 ? { to: 'override', ids } : { to: 'nobody' };
}

/** The desks owed work is routed over (a literal each: tests/notifyPermissionLiterals.test.ts). */
export type OwedDesk = 'admin:user:ban' | 'hr:manager';

/** A desk's holders, less the given members (the caller's exclusions). Strict. */
export async function holdersLess(organizationId: string, permission: OwedDesk, exclude: readonly (number | null | undefined)[]): Promise<number[]> {
    const holders = await usersHoldingPermission(organizationId, permission);
    const out = new Set(exclude.filter(isId));
    return ('ids' in holders ? holders.ids : []).filter((id) => !out.has(id));
}
