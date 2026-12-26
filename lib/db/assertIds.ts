
import { supabase, handleSupabaseError } from './common.js';
import { recordGoneDenial } from './recordGone.js';

/**
 * Tables whose ids may be validated through {@link assertIdsInOrg}. Deliberately a
 * closed union rather than a string: the caller picks the table, so a typo must be
 * a compile error, not a silently unchecked write.
 */
export type OrgScopedIdTable = 'users' | 'security_limiting_markers' | 'government_positions' | 'fleet_groups' | 'government_branches';

/**
 * The largest id each table's column holds: an `integer` id ends at 2,147,483,647, and a value past it is no id of that table,
 * refused as one before any read; a `bigint` id holds every safe integer.
 */
const ID_MAX: Readonly<Record<OrgScopedIdTable, number>> = Object.freeze({
    users: 2_147_483_647,
    security_limiting_markers: 2_147_483_647,
    fleet_groups: 2_147_483_647,
    government_positions: Number.MAX_SAFE_INTEGER,
    government_branches: Number.MAX_SAFE_INTEGER,
});

/**
 * Confirm every client-supplied row id belongs to the caller's org, and hand back
 * the validated set for the caller to persist.
 *
 * REFUSES anything that is not a real id rather than skipping it. Several call
 * sites used to narrow with `typeof id === 'number'` and DROP the rest — but they
 * then went on to write their OWN unfiltered array, and PostgREST casts a numeric
 * STRING into an int4 column. So `['4211']` was never org-checked and still landed.
 * Ids come from global sequences, so they are trivially enumerable and that was a
 * working cross-tenant write (and, through the to-one embeds that resolve by FK
 * rather than by org, a read oracle over the foreign row).
 *
 * Two halves are load-bearing and BOTH must be used:
 *   1. it throws on a non-id instead of dropping it, and
 *   2. it RETURNS the validated ids — persist that array, never the caller's raw one.
 *
 * null/undefined stay legal (they are the "no value" case on optional-id callers)
 * and are simply skipped. The result is de-duplicated, so a repeated id cannot
 * produce a duplicate child row or a false count mismatch.
 *
 * Lives in its own module rather than in common.ts so the many test suites that
 * mock `lib/db/common` (for `supabase`) do not each have to re-stub it.
 *
 * A refusal is the ONE 404 (`recordGoneDenial`: "That is no longer available."), so another org's id, an id that
 * exists nowhere and a value that is no id are answered alike, status and words; `opts.message` is no longer shown.
 * A read that failed is a plain failure in our words (handleSupabaseError), never a denial and never audited.
 */
export async function assertIdsInOrg(
    table: OrgScopedIdTable,
    ids: Array<unknown> | null | undefined,
    organizationId: string,
    opts: { fn: string; message: string; field: string },
): Promise<number[]> {
    // The offending VALUE is never put in the audit record: it is attacker-controlled
    // and may be an arbitrary string. Only ids we have confirmed are numbers are named.
    const deny = (extra?: Record<string, number>) => recordGoneDenial(organizationId, { fn: opts.fn, ...(extra || {}) });

    const supplied: number[] = [];
    for (const raw of ids || []) {
        if (raw === null || raw === undefined) continue;
        if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0 || raw > ID_MAX[table]) throw deny();
        supplied.push(raw);
    }

    const distinct = Array.from(new Set(supplied));
    if (distinct.length === 0) return distinct;

    const { data, error } = await supabase.from(table).select('id').in('id', distinct).eq('organization_id', organizationId);
    if (error) handleSupabaseError({ error, message: 'Could not check those records. Try again.' });
    const valid = new Set((data || []).map((r: { id: number }) => r.id));
    for (const id of distinct) {
        if (!valid.has(id)) throw deny({ [opts.field]: id });
    }
    return distinct;
}
