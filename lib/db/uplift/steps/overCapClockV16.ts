// Once, at release, this clears the expired clock of every organisation under its cap. A clock is kept while the organisation
// is over its cap, running or expired, and the server's evaluator (lib/db/organizations.ts evaluateOverCapGrace) clears it
// whenever a count finds the organisation under its cap.
//
//   plan()   reads the org's clock, its stored member count and its plan, then the plan's cap as the lock reads it (the active
//            pricing_tiers row, no fallback ladder); says whether it would clear. No notice, no owed work: the operator reads
//            the dry run's report.
//   apply()  clears the clock as a compare-and-set on the clock, count and plan as read, so a clock opened since (the org went
//            over its cap) or a plan changed since stands. A second run finds nothing to clear.
//
// "Under its cap" is the lock's own reading (evaluateOrgLock): no cap, or the stored count at or under it. A running clock is
// left (it still gives its window, and the next count clears it). A count never backfilled, a plan with no active row and a
// clock that is not a time are left and counted unmatched: never cleared on a guess.

import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep, UpliftWriteCtx } from '../types.js';
import { UpliftStepError } from '../types.js';

/** The over-cap window stays 14 days, then the lock (the clock this step tidies). */
export const OVER_CAP_CLOCK_RULE = 'D-48';
/** The step's release line for ever (registry.ts). */
export const OVER_CAP_CLOCK_RELEASE = '16.0';
/** The tag that files the step's report (no switch to reach): it writes no notice under it. */
export const OVER_CAP_CLOCK_MODULE = 'console';

export type OverCapClockCensus =
    /** No clock, or one still running: left. */
    | { kind: 'none' }
    | { kind: 'over' }
    /** Expired and under its cap: cleared, as a compare-and-set on what was read. */
    | { kind: 'clear'; clock: string; memberCount: number; tier: string | null }
    /** Cannot be judged: left. */
    | { kind: 'unread' };

interface OrgClockRow { over_cap_grace_until: string | null; member_count: number | null; pricing_tier: string | null }

/** What this org's clock is, read through the guarded handle. A failed read throws (the org is reported, nothing written). */
export async function overCapClockCensus(db: UpliftDb, organizationId: string, nowMs: number): Promise<OverCapClockCensus> {
    if (!organizationId) throw new Error('overCapClockCensus: organizationId is required');
    const { data, error } = await db.from('organizations')
        .select('over_cap_grace_until, member_count, pricing_tier')
        .eq('id', organizationId)
        .maybeSingle();
    if (error) throw new UpliftStepError("could not read the org's over-cap clock", { cause: error });
    const org = data as OrgClockRow | null;
    if (!org) throw new UpliftStepError('could not find the org');
    if (org.over_cap_grace_until == null) return { kind: 'none' };
    const clockMs = Date.parse(org.over_cap_grace_until);
    if (!Number.isFinite(clockMs)) return { kind: 'unread' };
    if (clockMs > nowMs) return { kind: 'none' };
    if (typeof org.member_count !== 'number') return { kind: 'unread' };

    const { data: capRow, error: capErr } = await db.from('pricing_tiers')
        .select('max_members')
        .eq('tier_name', org.pricing_tier || 'free')
        .eq('is_active', true)
        .maybeSingle();
    if (capErr) throw new UpliftStepError("could not read the org's plan cap", { cause: capErr });
    if (!capRow) return { kind: 'unread' };
    const max = (capRow as { max_members: number | null }).max_members;
    if (typeof max === 'number' && org.member_count > max) return { kind: 'over' };
    return { kind: 'clear', clock: org.over_cap_grace_until, memberCount: org.member_count, tier: org.pricing_tier };
}

/** What the operator reads for this org: what it did or would do, never a value. */
function outcome(c: OverCapClockCensus, verb: 'to clear' | 'cleared'): StepOutcome {
    return {
        notices: [],
        carried: 0,
        defaulted: c.kind === 'clear' ? [{ what: `the expired over-cap clock of an org under its cap ${verb}`, rule: OVER_CAP_CLOCK_RULE }] : [],
        unmatched: { count: c.kind === 'unread' ? 1 : 0, ids: [] },
    };
}

export const overCapClockV16Step: UpliftStep = Object.freeze({
    id: 'console.over_cap_clock',
    // The v16.0 step, for ever: a 16.1 run never re-runs it (registry.ts).
    release: OVER_CAP_CLOCK_RELEASE,
    module: OVER_CAP_CLOCK_MODULE,
    rule: OVER_CAP_CLOCK_RULE,
    owedSources: Object.freeze([]),
    async plan(ctx: UpliftReadCtx): Promise<StepOutcome> {
        if (!ctx.org.id) throw new Error('console.over_cap_clock plan: organizationId is required');
        return outcome(await overCapClockCensus(ctx.db, ctx.org.id, Date.now()), 'to clear');
    },
    async apply(ctx: UpliftWriteCtx): Promise<StepOutcome> {
        if (!ctx.org.id) throw new Error('console.over_cap_clock apply: organizationId is required');
        const c = await overCapClockCensus(ctx.db, ctx.org.id, Date.now());
        if (c.kind !== 'clear') return outcome(c, 'cleared');
        const write = ctx.write.from('organizations').update({ over_cap_grace_until: null })
            .eq('id', ctx.org.id)
            .eq('over_cap_grace_until', c.clock)
            .eq('member_count', c.memberCount);
        const { data, error } = await (c.tier === null ? write.is('pricing_tier', null) : write.eq('pricing_tier', c.tier)).select('id');
        if (error) throw new UpliftStepError("could not clear the org's over-cap clock; a re-run finishes this", { cause: error });
        // Nothing written: the clock, count or plan moved since the read, and what stands now is the server's to judge.
        return outcome((data ?? []).length > 0 ? c : { kind: 'none' }, 'cleared');
    },
});
