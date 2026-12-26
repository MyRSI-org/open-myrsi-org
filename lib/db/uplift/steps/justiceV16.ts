// What v16 did for Justice. A REPORT and two release notices; it writes nothing to the org's data and owes nobody anything (`owedSources:
// []`, so the registry's tripwire stays quiet). Registered after `government.v16`. It inserts no `government_configs` row) and
// `government_positions.can_judge` (false for every office), so every office in a Judicial branch starts unable to judge.
//
//   plan()   counts, never names: whether the org has a government at all (any office), and its live offices in a live
//            Judicial branch that cannot judge.
//
// RELEASE NOTICES (tag `government`, module reach: dropped while Government is off; only for an org that has a government):
// justice_added gov:admin Justice arrived switched off for the org (it turns on under Government in
//                                           Admin Console › Modules). Links the Government module.
//   judicial_offices_powerless  gov:admin   N > 0: N offices in a judicial branch can't judge cases yet. Links the console
//                                           (Structure › Government sets an office's powers).

import { placeOf } from '../../../adminConsole/pages.js';
import type { ReleaseNoticeDraft } from '../../../releaseNotices.js';
import { readExactly } from '../reads.js';
import { MODULES_PAGE_LINK } from './marketplaceV16.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep } from '../types.js';
import { UpliftStepError } from '../types.js';
import { GOVERNMENT_NOTICE_MODULE } from './governmentV16.js';

/** The judge's power. */
export const JUSTICE_V16_RULE = 'D-684';
/** The migration that adds the court and the judging power. */
export const JUSTICE_MIGRATION = 'v16-upgrade.sql';

export const JUSTICE_ADDED_KEY = 'justice_added';
export const POWERLESS_KEY = 'judicial_offices_powerless';

/**
 * The console, where Structure › Government sets an office's powers. A release notice links a view key or a short address
 * (lib/notificationSpine.ts isNotificationLink: no dot in a value), so `page=structure.government` cannot be written; the
 * console's own key is what the other console notices link (modules, roles).
 */
export const OFFICES_LINK = 'admin';
export const OFFICES_LINK_LABEL = 'Open the console →';

const OFFICE_CAP = 5000;
const BRANCH_CAP = 1000;
const JUDICIAL = 'Judicial';
const DB_CODE_MISSING_COLUMN = new Set(['42703', 'PGRST204']);

export interface JusticeCensus {
    /** The org has (or had) an office: it has a government to tell. */
    anyOffice: boolean;
    /** Live offices in a live Judicial branch that cannot judge (029's default). */
    powerlessJudicialOffices: number;
}

type OfficeRow = { id: number; branch_id: number | null; archived_at: string | null; can_judge: boolean | null };

function readError(what: string, error: unknown): UpliftStepError {
    const code = typeof error === 'object' && error !== null ? (error as { code?: unknown; cause?: { code?: unknown } }).code ?? (error as { cause?: { code?: unknown } }).cause?.code : undefined;
    if (typeof code === 'string' && DB_CODE_MISSING_COLUMN.has(code)) {
        return new UpliftStepError(`the judging power is missing: run ${JUSTICE_MIGRATION} first`, { cause: error });
    }
    return error instanceof UpliftStepError ? error : new UpliftStepError(`could not read ${what}`, { cause: error });
}

/** The org's offices and Judicial branches as v16 finds them. Org-scoped: throws without an org. Every read exact. */
export async function justiceCensus(db: UpliftDb, organizationId: string): Promise<JusticeCensus> {
    if (!organizationId) throw new Error('justiceCensus: organizationId is required');
    let offices: OfficeRow[];
    try {
        offices = await readExactly<OfficeRow>("the org's offices", OFFICE_CAP,
            () => db.from('government_positions').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
            (from, to) => db.from('government_positions').select('id, branch_id, archived_at, can_judge')
                .eq('organization_id', organizationId).order('id', { ascending: true }).range(from, to));
    } catch (err) {
        throw readError("the org's offices", err);
    }
    if (offices.length === 0) return { anyOffice: false, powerlessJudicialOffices: 0 };
    const branches = await readExactly<{ id: number; branch_type: string | null; archived_at: string | null }>("the org's branches", BRANCH_CAP,
        () => db.from('government_branches').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('branch_type', JUDICIAL),
        (from, to) => db.from('government_branches').select('id, branch_type, archived_at').eq('organization_id', organizationId).eq('branch_type', JUDICIAL)
            .order('id', { ascending: true }).range(from, to));
    const judicial = new Set(branches.filter((b) => b.branch_type === JUDICIAL && b.archived_at == null).map((b) => b.id));
    const powerless = offices.filter((o) => o.archived_at == null && typeof o.branch_id === 'number' && judicial.has(o.branch_id) && o.can_judge !== true);
    return { anyOffice: true, powerlessJudicialOffices: powerless.length };
}

const n = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

export const JUSTICE_ADDED_TITLE = 'Justice was added to Government';
export const JUSTICE_ADDED_BODY = `It arrived **switched off** for your org. Turn it on under Government in ${placeOf('modules')}.`;
/** The switch is on Modules (gov:admin opens it), so the link goes there, not to Government (day-one notices, row 12). */
export const JUSTICE_ADDED_LINK_LABEL = 'Open Modules →';
export const POWERLESS_TITLE = "Judicial offices can't judge cases yet";
export const powerlessBody = (count: number): string =>
    `${n(count, 'office', 'offices')} in a judicial branch can't judge cases yet.`;

/** The step's notices for a census (pure, so the tests read the words the run writes). */
export function justiceV16Notices(c: JusticeCensus): ReleaseNoticeDraft[] {
    // An org with no government has nothing to switch Justice on in: nothing to say.
    if (!c.anyOffice) return [];
    const out: ReleaseNoticeDraft[] = [{
        module: GOVERNMENT_NOTICE_MODULE, key: JUSTICE_ADDED_KEY, priority: 23, audiencePermission: 'gov:admin',
        title: JUSTICE_ADDED_TITLE, body: JUSTICE_ADDED_BODY, link: MODULES_PAGE_LINK, linkLabel: JUSTICE_ADDED_LINK_LABEL,
    }];
    if (c.powerlessJudicialOffices > 0) {
        out.push({
            module: GOVERNMENT_NOTICE_MODULE, key: POWERLESS_KEY, priority: 24, audiencePermission: 'gov:admin',
            title: POWERLESS_TITLE, body: powerlessBody(c.powerlessJudicialOffices), link: OFFICES_LINK, linkLabel: OFFICES_LINK_LABEL,
        });
    }
    return out;
}

async function planJusticeV16(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('justice.v16 plan: organizationId is required');
    const c = await justiceCensus(ctx.db, ctx.org.id);
    const defaulted: StepOutcome['defaulted'] = [];
    if (c.anyOffice) defaulted.push({ what: 'Justice is off for this org (029 saves no mode, and no row reads as off)', rule: JUSTICE_V16_RULE });
    if (c.powerlessJudicialOffices > 0) {
        defaulted.push({ what: `offices in a judicial branch cannot judge until an owner gives them the power: ${n(c.powerlessJudicialOffices, 'office', 'offices')}`, rule: JUSTICE_V16_RULE });
    }
    return { notices: justiceV16Notices(c), carried: 0, defaulted, unmatched: { count: 0, ids: [] } };
}

export const justiceV16Step: UpliftStep = Object.freeze({
    id: 'justice.v16',
    // The v16.0 step, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: GOVERNMENT_NOTICE_MODULE,
    rule: JUSTICE_V16_RULE,
    owedSources: Object.freeze([]),
    plan: planJusticeV16,
});
