// =============================================================================
// The week's My unit: the viewer's unit and every unit under it, the events contract's rule turned the other way, resolved
// on the server only.
// =============================================================================
// Offered only to a member with a unit (users.unit_id) who holds `user:view:roster` (the gate of the unit's own feed and of the
// roster that names a member's unit); anyone else is refused in words (WEEK_NO_UNIT). The tree is `unitTree`
// (lib/db/events.ts), read code-only, refused past UNIT_TREE_MAX in words (WEEK_UNIT_TOO_LARGE), never cut. The unit, its tree
// and its members are in no log line: a failed read throws its PostgREST code alone.

import { supabase } from '../common.js';
import { unitTree, UnitTreeTooLarge } from '../events.js';
import { permissionSatisfied } from '../../permissionImplications.js';
import { RenderableDenial } from '../../errors.js';
import { pgCodeOf } from '../search/text.js';
import { WEEK_WORDS } from '../../week/kinds.js';

/** The permission My unit needs beside a unit: the roster's, the unit feed's own gate. */
export const WEEK_UNIT_PERMISSION = 'user:view:roster';
/** The most live members a member-id leg takes (a table that cannot embed on `unit_id`); past it the same refusal. */
export const WEEK_UNIT_MEMBERS_MAX = 1_000;
/** A member-id leg sends its ids in chunks of this many. */
export const WEEK_UNIT_MEMBER_CHUNK = 200;

/** My unit, resolved: the viewer's unit, its name, and every unit under it (itself included, at most UNIT_TREE_MAX). */
export interface WeekUnit {
    id: number;
    name: string;
    unitIds: readonly number[];
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** A failed read: its PostgREST code alone, never the message (it can quote the unit or the frontier). */
function codeOnly(error: unknown, what: string): Error {
    const e = new Error(`could not read ${what}`) as Error & { code?: string };
    const code = pgCodeOf(error);
    if (code) e.code = code;
    return e;
}

export function weekNoUnitDenial(organizationId: string, userId: number): RenderableDenial {
    return new RenderableDenial(WEEK_WORDS.noUnit, {
        auditEvent: 'authz.week.unit.denied', outcome: 'denied', clientCode: 'WEEK_NO_UNIT', httpStatus: 403,
        fields: { organizationId, userId },
    });
}

export function weekUnitTooLargeDenial(organizationId: string, userId: number): RenderableDenial {
    return new RenderableDenial(WEEK_WORDS.unitTooLarge, {
        auditEvent: 'week.unit.too_large', outcome: 'refused', clientCode: 'WEEK_UNIT_TOO_LARGE', httpStatus: 409,
        fields: { organizationId, userId },
    });
}

/**
 * My unit for this viewer, or a refusal in words: no roster, no unit, a unit that is not there (WEEK_NO_UNIT), a tree past
 * UNIT_TREE_MAX (WEEK_UNIT_TOO_LARGE). Read fresh on every call, so a member moved out of a unit leaves it on the next read.
 * Strict: a failed read throws its code alone. One statement at a time.
 */
export async function readWeekUnit(organizationId: string, viewer: { id: number; permissions?: string[] }): Promise<WeekUnit> {
    if (!organizationId) throw new Error('readWeekUnit: organizationId is required');
    if (!isId(viewer?.id)) throw new Error('readWeekUnit: a viewer is required');
    if (!permissionSatisfied(viewer.permissions ?? [], WEEK_UNIT_PERMISSION)) throw weekNoUnitDenial(organizationId, viewer.id);
    const me = await supabase.from('users').select('unit_id')
        .eq('organization_id', organizationId).eq('id', viewer.id).is('deleted_at', null).maybeSingle();
    if (me.error) throw codeOnly(me.error, 'your unit');
    const unitId = (me.data as { unit_id: unknown } | null)?.unit_id;
    if (!isId(unitId)) throw weekNoUnitDenial(organizationId, viewer.id);
    const unit = await supabase.from('units').select('id, name')
        .eq('organization_id', organizationId).eq('id', unitId).maybeSingle();
    if (unit.error) throw codeOnly(unit.error, 'your unit');
    const row = unit.data as { id: unknown; name: unknown } | null;
    if (!row || !isId(row.id)) throw weekNoUnitDenial(organizationId, viewer.id);
    let unitIds: number[];
    try {
        unitIds = await unitTree(organizationId, unitId, { codeOnly: true });
    } catch (e) {
        if (e instanceof UnitTreeTooLarge) throw weekUnitTooLargeDenial(organizationId, viewer.id);
        throw e;
    }
    return { id: unitId, name: typeof row.name === 'string' ? row.name : '', unitIds };
}

/**
 * The live members of My unit's tree (not deleted, not on the system Client ROLE ID), for a leg whose table cannot embed on
 * the member's `unit_id`: at most WEEK_UNIT_MEMBERS_MAX (PostgREST's own page), and a full page asks for one more past it,
 * which refuses the tree (never a cut list). Ids only; the caller sends them in chunks (weekChunks). Strict.
 */
export async function readWeekUnitMembers(organizationId: string, viewerId: number, unit: WeekUnit, clientRoleId: number): Promise<number[]> {
    if (!organizationId) throw new Error('readWeekUnitMembers: organizationId is required');
    if (!isId(clientRoleId)) throw new Error('readWeekUnitMembers: the Client role is required');
    if (unit.unitIds.length === 0) return [];
    const live = (n: number) => supabase.from('users').select('id')
        .eq('organization_id', organizationId).in('unit_id', [...unit.unitIds]).is('deleted_at', null)
        .or(`role_id.is.null,role_id.neq.${clientRoleId}`).order('id', { ascending: true }).limit(n);
    const { data, error } = await live(WEEK_UNIT_MEMBERS_MAX);
    if (error || !Array.isArray(data)) throw codeOnly(error, 'the unit members');
    const ids = (data as Array<{ id: unknown }>).map((r) => r.id).filter(isId);
    if (data.length >= WEEK_UNIT_MEMBERS_MAX) {
        const past = await live(1).gt('id', ids[ids.length - 1] ?? 0);
        if (past.error || !Array.isArray(past.data)) throw codeOnly(past.error, 'the unit members');
        if (past.data.length > 0) throw weekUnitTooLargeDenial(organizationId, viewerId);
    }
    return ids;
}

/** Ids in chunks of WEEK_UNIT_MEMBER_CHUNK, in order. */
export function weekChunks<T>(ids: readonly T[], size: number = WEEK_UNIT_MEMBER_CHUNK): T[][] {
    const out: T[][] = [];
    for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
    return out;
}
