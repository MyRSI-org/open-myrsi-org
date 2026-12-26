import { supabase } from './common.js';
import { SecurityDenial } from '../errors.js';
import { effectiveClearanceLevels } from './clearanceLapse.js';

/**
 * The clearance an actor actually holds — the ceiling on what they may classify.
 *
 * Hosted filters classified content thoroughly on READ (clearanceOrFilter and the
 * marker joins in intel.ts, viewerCanSeeWikiPage in wiki.ts). The WRITE side is
 * where it was uneven: several paths accept a client-supplied
 * `classificationLevel` and `markerIds`, validate only that both belong to the
 * caller's org, and persist them. Nothing compared either against the AUTHOR's own
 * clearance, so a member at level 0 could stamp a report Top Secret and drop it
 * into a compartment they hold no marker for — content they then cannot read
 * themselves, sitting above every colleague who could have reviewed it.
 *
 * Kept in its own module because more than one domain needs it (intel today, wiki
 * and operations are the same shape) and because a per-file copy is how the
 * asymmetry appeared in the first place.
 *
 * NOTE: lib/db/users.ts has a sibling clamp for clearance GRANTS with its own
 * inline lookup. The two are not merged yet only because they are on separate
 * branches; fold that one into this helper once both have landed.
 */

/** Members counted into a marker set. Far above any real compartment count. */
const HELD_MARKER_SCAN_LIMIT = 500;

export interface ActorClearance {
    /** Numeric clearance level; 0 when the actor holds no clearance row. */
    level: number;
    /** Limiting markers the actor personally holds. */
    markerIds: Set<number>;
    roleId: number | null;
}

/**
 * Resolve an actor's clearance, ORG-SCOPED.
 *
 * The org predicate is not decoration. Returns null when the actor cannot be
 * resolved in this org — every caller must treat that as "grants nothing", never
 * as "no restriction".
 *
 * A read that fails narrows (level 0, nothing held): right for a gate, wrong for a SNAPSHOT a later gate compares
 * against. `strict` makes a failed read (the 12-month lapse's included) and a marker set too long to read whole THROW
 * instead, so a snapshot never records less than was held.
 */
export async function getActorClearance(
    userId: number | null | undefined,
    organizationId: string,
    opts: { strict?: boolean } = {},
): Promise<ActorClearance | null> {
    if (typeof userId !== 'number' || !Number.isFinite(userId) || userId <= 0) return null;
    const strict = opts.strict === true;
    const failed = (what: string): never => { throw new Error(`getActorClearance: the ${what} read failed`); };

    const { data: actor, error: actorError } = await supabase.from('users')
        .select('id, role_id, clearance_level_id, clearance_reviewed_at')
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (actorError && strict) failed('member');
    if (!actor) return null;

    let level = 0;
    if (actor.clearance_level_id) {
        const { data: row, error: levelError } = await supabase.from('security_clearances')
            .select('level')
            .eq('id', actor.clearance_level_id)
            .eq('organization_id', organizationId)
            .maybeSingle();
        if (levelError && strict) failed('clearance');
        // Compare the numeric `level`, never the surrogate id — ids are insertion
        // order and say nothing about rank.
        level = Math.max(0, Math.floor(Number(row?.level) || 0));
        // The clearance as it READS.
        [level] = await effectiveClearanceLevels(organizationId, [{ level, reviewedAt: actor.clearance_reviewed_at ?? null }], undefined, { strict });
    }

    const { data: held, error: heldError } = await supabase.from('user_limiting_markers')
        .select('marker_id')
        .eq('user_id', userId)
        .order('marker_id', { ascending: true })
        .limit(strict ? HELD_MARKER_SCAN_LIMIT + 1 : HELD_MARKER_SCAN_LIMIT);
    if (strict && (heldError || (held ?? []).length > HELD_MARKER_SCAN_LIMIT)) failed('marker');

    return {
        level,
        markerIds: new Set((held || []).map((r: { marker_id: number }) => r.marker_id)),
        roleId: actor.role_id ?? null,
    };
}

/**
 * Refuse to classify content above the actor's own clearance, or into a
 * compartment they do not hold.
 *
 * `bypass` is for the roles whose job is to police classified material — pass the
 * result of a PERMISSION check (e.g. `intel:manage`), never a role name or tier.
 * A caller that cannot be resolved is denied outright.
 *
 * Level 0 and an empty marker list are always allowed: that is DEclassification,
 * and a clamp that blocked it would trap over-classified content in place.
 */
/**
 * The ONE definition of "what classification level did the caller ask for".
 *
 * This expression existed inline in four places — the validator here, and the three
 * write paths — and createIntelReport validated the NORMALISED value while PERSISTING
 * the raw one. `2.7` validated as 2 and stored 2.7 (int4in rejects, so it fails safe,
 * but as a 500 carrying a Postgrest message rather than a clean denial), and `-1`
 * validated to 0, which takes the "level 0 and no markers is always allowed" early
 * return — declassification, deliberately unguarded — and then persisted -1. Nothing
 * escalates from a negative level, but the validator and the write must not be
 * looking at different numbers.
 */
export function normalizeClassificationLevel(raw: unknown): number {
    return Math.max(0, Math.floor(Number(raw) || 0));
}

export async function assertCanClassify(
    actorId: number | null | undefined,
    organizationId: string,
    requested: { level?: number | null; markerIds?: readonly number[] | null },
    opts: { bypass?: boolean; fnName: string },
): Promise<void> {
    const wantedLevel = normalizeClassificationLevel(requested.level);
    const wantedMarkers = Array.isArray(requested.markerIds) ? requested.markerIds : [];
    if (wantedLevel === 0 && wantedMarkers.length === 0) return;
    if (opts.bypass) return;

    const actor = await getActorClearance(actorId, organizationId);
    if (!actor) {
        throw new SecurityDenial('You do not have permission to classify content at that level.', {
            auditEvent: 'authz.classification.denied',
            fields: { fn: opts.fnName, organizationId, actorUserId: actorId ?? null, reason: 'actor_not_in_org' },
        });
    }

    if (wantedLevel > actor.level) {
        throw new SecurityDenial('You cannot classify content above your own clearance level.', {
            auditEvent: 'authz.classification.denied',
            fields: { fn: opts.fnName, organizationId, actorUserId: actorId, requestedLevel: wantedLevel, actorLevel: actor.level },
        });
    }

    const missing = wantedMarkers.filter(m => !actor.markerIds.has(m));
    if (missing.length > 0) {
        throw new SecurityDenial('You cannot apply a limiting marker you do not hold.', {
            auditEvent: 'authz.classification.denied',
            fields: { fn: opts.fnName, organizationId, actorUserId: actorId, missingMarkerCount: missing.length },
        });
    }
}

const markerKey = (ids: readonly number[] | null | undefined): string =>
    [...new Set(Array.isArray(ids) ? ids : [])].sort((a, b) => a - b).join(',');

/**
 * CHANGING an item's classification needs the actor to clear what it is NOW, by their own clearance; its level and every
 * caveat it carries. Reading it because they filed or issued it is not enough: a filer or issuer whose clearance fell, or
 * who never held the level an officer raised it to, would otherwise lower it for everyone (assertCanClassify lets a move
 * to level 0 through by design, as declassification). A change that keeps the same level and caveats asks nothing here
 * (assertCanClassify still judges the target). `bypass` is assertCanClassify's: pass a PERMISSION check (intel:manage),
 * never a role. Throws a SecurityDenial (403, audited).
 */
export async function assertCanReclassify(
    actorId: number | null | undefined,
    organizationId: string,
    current: { level?: number | null; markerIds?: readonly number[] | null },
    next: { level?: number | null; markerIds?: readonly number[] | null },
    opts: { bypass?: boolean; fnName: string },
): Promise<void> {
    const fromLevel = normalizeClassificationLevel(current.level);
    const fromMarkers = [...new Set(Array.isArray(current.markerIds) ? current.markerIds : [])];
    const unchanged = fromLevel === normalizeClassificationLevel(next.level) && markerKey(current.markerIds) === markerKey(next.markerIds);
    if (unchanged || opts.bypass) return;
    if (fromLevel === 0 && fromMarkers.length === 0) return; // nothing it is now is above anyone
    const actor = await getActorClearance(actorId, organizationId);
    const clears = !!actor && fromLevel <= actor.level && fromMarkers.every((m) => actor.markerIds.has(m));
    if (!clears) {
        throw new SecurityDenial('You cannot change the classification of something above your own clearance.', {
            auditEvent: 'authz.classification.denied',
            fields: { fn: opts.fnName, organizationId, actorUserId: actorId ?? null, reason: 'current_above_actor', currentLevel: fromLevel, actorLevel: actor?.level ?? null },
        });
    }
}
