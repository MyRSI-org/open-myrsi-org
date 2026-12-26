// The logistics release notices.
//
//   quartermaster.kit_private   to qm:view: kit records became private — each member sees their own, quartermasters
//                               see everyone's. quartermaster.levels_new to qm:manage: minimum levels are new and
//                               none are set (019 writes no level). logistics.places_moved to org:places:manage:
//                               places moved to one list under Logistics, with the count of the org's live places
//                               that came across. Written only when the org has a place.
//
// FYI ONLY (`owedSources: []`) and no `apply()`: nothing is carried and nothing is owed. Past tense, counts and a link,
// never a name; frozen at first write. The tags are the modules' own (lib/releaseNotices.ts registers every MODULES
// key), so the quartermaster notices reach an org only while Quartermaster is on, and the places notice only while
// Logistics is. The places count is exact (../reads.ts): a read that fails fails the step, an undercount is never frozen.

import type { ReleaseNoticeDraft } from '../../../releaseNotices.js';
import { countExactly } from '../reads.js';
import type { StepOutcome, UpliftReadCtx, UpliftStep } from '../types.js';

export const QM_NOTICE_MODULE = 'quartermaster';
export const LOGISTICS_NOTICE_MODULE = 'logistics';

export const KIT_PRIVATE_NOTICE: ReleaseNoticeDraft = Object.freeze({
    module: QM_NOTICE_MODULE,
    key: 'kit_private',
    priority: 30,
    audiencePermission: 'qm:view',
    title: 'Kit records became private',
    body: "Each member sees their own kit; quartermasters see everyone's.",
    link: 'quartermaster',
    linkLabel: 'Have a look →',
});

export const LEVELS_NEW_NOTICE: ReleaseNoticeDraft = Object.freeze({
    module: QM_NOTICE_MODULE,
    key: 'levels_new',
    priority: 31,
    audiencePermission: 'qm:manage',
    title: 'Minimum levels arrived',
    body: 'None were set when v16 arrived. You can set them in Quartermaster.',
    link: 'quartermaster',
    linkLabel: 'Have a look →',
});

const places = (n: number): string => (n === 1 ? '1 place' : `${n} places`);

/** The places notice, when the org has a live place. */
export function placesMovedNotice(count: number): ReleaseNoticeDraft | null {
    if (count <= 0) return null;
    return {
        module: LOGISTICS_NOTICE_MODULE,
        key: 'places_moved',
        priority: 32,
        audiencePermission: 'org:places:manage',
        title: 'Places moved to one list',
        body: `${places(count)} came across. Find ${count === 1 ? 'it' : 'them'} under Logistics.`,
        link: 'places',
        linkLabel: 'Have a look →',
    };
}

async function planKit(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('quartermaster.kit_private plan: organizationId is required');
    return {
        notices: [{ ...KIT_PRIVATE_NOTICE }, { ...LEVELS_NEW_NOTICE }],
        carried: 0,
        defaulted: [{ what: 'kit records: each member reads their own; qm:manage reads everyone\'s', rule: 'D-454' }],
        unmatched: { count: 0, ids: [] },
    };
}

async function planPlaces(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('logistics.places_moved plan: organizationId is required');
    const orgId = ctx.org.id;
    const count = await countExactly("the org's live places", () => ctx.db.from('quartermaster_locations')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .is('archived_at', null));
    const notice = placesMovedNotice(count);
    return { notices: notice ? [notice] : [], carried: 0, defaulted: [], unmatched: { count: 0, ids: [] } };
}

export const kitPrivateStep: UpliftStep = Object.freeze({
    id: 'quartermaster.kit_private',
    release: '16.0',
    module: QM_NOTICE_MODULE,
    rule: 'D-454',
    owedSources: Object.freeze([]),
    plan: planKit,
});

export const placesMovedStep: UpliftStep = Object.freeze({
    id: 'logistics.places_moved',
    release: '16.0',
    module: LOGISTICS_NOTICE_MODULE,
    rule: 'D-449',
    owedSources: Object.freeze([]),
    plan: planPlaces,
});
