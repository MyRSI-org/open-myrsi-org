// What the second Fleet packet did. Registered last (the registry is append-only). FYI only (`owedSources: []`) and no
// `apply()`: it writes nothing but its notices and owes nobody anything, so the registry's owed-work tripwire stays
// untouched. Only where the Fleet switch is on (lib/modules.ts moduleOn); nothing past the switch is read while it is off.
//
// RELEASE NOTICES (tag `fleet`, module reach: dropped while Fleet is off). Counts and a link, never a name:
// fleet_loans_carried fleet:manage_own only when the org has a carried loan (039's backfill of a Lent out marker.
//                                           source `unrecorded`, still open): "Ships marked Lent out became loans ..."
//   fleet_maintenance     fleet:manage      always (Fleet on): Maintenance is its own page; the count of open loans with no
//                                           borrower recorded, a sentence only when there is one.
//   fleet_diagrams        fleet:view        only where the org has a fleet group: the chain of command is a live diagram.
//
// Every count is exact (../reads.ts): a read that fails or changes fails the step in the report, and nothing of it is
// written (a re-run reads again). The runner writes ON CONFLICT DO NOTHING, so a re-run writes nothing new.

import { moduleOn } from '../../../modules.js';
import type { ReleaseNoticeDraft } from '../../../releaseNotices.js';
import { countExactly } from '../reads.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep } from '../types.js';
import { UpliftStepError } from '../types.js';
import { FLEET_NOTICE_MODULE } from './fleet.js';

/** A carried Lent out marker became a loan ("Who has this, and when is it due?") */
export const FLEET_LOANS_V16_RULE = 'D-438';

export const LOANS_CARRIED_KEY = 'fleet_loans_carried';
export const MAINTENANCE_KEY = 'fleet_maintenance';
export const DIAGRAMS_KEY = 'fleet_diagrams';

export const LOANS_CARRIED_AUDIENCE = 'fleet:manage_own';
export const MAINTENANCE_AUDIENCE = 'fleet:manage';
export const DIAGRAMS_AUDIENCE = 'fleet:view';

export const HANGAR_LINK = '?view=fleet&page=hangar';
export const MAINTENANCE_LINK = '?view=fleet&page=maintenance&tab=loans';
export const DIAGRAMS_LINK = '?view=fleet&page=diagrams';

/** A carried loan: 039's backfill of a v15 Lent out marker (lib/fleet/loans.ts LOAN_SOURCES). */
const CARRIED = 'unrecorded';

export interface FleetLoansCensus {
    /** The Fleet switch (lib/modules.ts moduleOn). */
    on: boolean;
    /** Open carried loans (source `unrecorded`, not returned). */
    carried: number;
    /** Open loans with no borrower recorded (no member, no partner org). */
    noBorrower: number;
    /** The org's fleet groups. */
    groups: number;
}

const count = (n: number): string => n.toLocaleString('en-GB');

function featuresOf(raw: unknown): Record<string, { enabled?: boolean } | undefined> {
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, { enabled?: boolean } | undefined> : {};
}

async function fleetOn(db: UpliftDb, organizationId: string): Promise<boolean> {
    const { data, error } = await db.from('organizations').select('features').eq('id', organizationId).maybeSingle();
    if (error) throw new UpliftStepError("could not read the org's module switches", { cause: error });
    if (!data) throw new UpliftStepError('the organisation row was not found');
    return moduleOn(featuresOf((data as { features?: unknown }).features), 'fleet');
}

/** The org's loans and groups as v16 finds them. Org-scoped: throws without an org. */
export async function fleetLoansCensus(db: UpliftDb, organizationId: string): Promise<FleetLoansCensus> {
    if (!organizationId) throw new Error('fleetLoansCensus: organizationId is required');
    const on = await fleetOn(db, organizationId);
    if (!on) return { on, carried: 0, noBorrower: 0, groups: 0 };
    const carried = await countExactly("the org's carried loans", () => db.from('fleet_loans')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('source', CARRIED).is('returned_at', null));
    const noBorrower = await countExactly("the org's open loans with no borrower recorded", () => db.from('fleet_loans')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).is('returned_at', null).is('borrower_user_id', null).is('borrower_org_id', null));
    const groups = await countExactly("the org's fleet groups", () => db.from('fleet_groups')
        .select('id', { count: 'exact', head: true }).eq('organization_id', organizationId));
    return { on, carried, noBorrower, groups };
}

export const LOANS_CARRIED_TITLE = 'Ships marked Lent out are now loans';
/** No count: every holder of fleet:manage_own reads it, and the org's figure is not the reader's own ships. */
export const LOANS_CARRIED_BODY = 'Ships marked Lent out became loans when v16 arrived. If one of yours was, say who has it and when it is due, from its record.';

export const MAINTENANCE_TITLE = 'Loans, repairs and claims have their own page';
export function maintenanceBody(noBorrower: number): string {
    const lead = 'Find them under Fleet › Maintenance.';
    if (noBorrower <= 0) return lead;
    return `${lead} ${noBorrower === 1 ? '1 loan had' : `${count(noBorrower)} loans had`} no borrower recorded when v16 arrived.`;
}

export const DIAGRAMS_TITLE = 'Your chain of command is now a diagram';
export const DIAGRAMS_BODY = 'It sits beside any you draw.';

/** The step's notices for a census (pure, so the tests read the words the run writes). Only where Fleet is on. */
export function fleetLoansV16Notices(c: FleetLoansCensus): ReleaseNoticeDraft[] {
    if (!c.on) return [];
    const out: ReleaseNoticeDraft[] = [];
    if (c.carried > 0) {
        out.push({
            module: FLEET_NOTICE_MODULE, key: LOANS_CARRIED_KEY, priority: 42, audiencePermission: LOANS_CARRIED_AUDIENCE,
            title: LOANS_CARRIED_TITLE, body: LOANS_CARRIED_BODY, link: HANGAR_LINK, linkLabel: 'Open your hangar →',
        });
    }
    out.push({
        module: FLEET_NOTICE_MODULE, key: MAINTENANCE_KEY, priority: 43, audiencePermission: MAINTENANCE_AUDIENCE,
        title: MAINTENANCE_TITLE, body: maintenanceBody(c.noBorrower), link: MAINTENANCE_LINK, linkLabel: 'Open Maintenance →',
    });
    if (c.groups > 0) {
        out.push({
            module: FLEET_NOTICE_MODULE, key: DIAGRAMS_KEY, priority: 44, audiencePermission: DIAGRAMS_AUDIENCE,
            title: DIAGRAMS_TITLE, body: DIAGRAMS_BODY, link: DIAGRAMS_LINK, linkLabel: 'Open the diagrams →',
        });
    }
    return out;
}

export const fleetLoansV16Step: UpliftStep = Object.freeze({
    id: 'fleet.loans_v16',
    // The v16.0 step, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: FLEET_NOTICE_MODULE,
    rule: FLEET_LOANS_V16_RULE,
    owedSources: Object.freeze([]),
    async plan(ctx: UpliftReadCtx): Promise<StepOutcome> {
        if (!ctx.org.id) throw new Error('fleet.loans_v16 plan: organizationId is required');
        const census = await fleetLoansCensus(ctx.db, ctx.org.id);
        return {
            notices: fleetLoansV16Notices(census), carried: 0,
            defaulted: census.on && census.carried > 0 ? [{ what: 'a carried loan reads Out since: not recorded, with no due date', rule: FLEET_LOANS_V16_RULE }] : [],
            unmatched: { count: 0, ids: [] },
        };
    },
});
