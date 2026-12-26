// v16 Events EB: what v16 did for gatherings that are not operations. Registered LAST (the registry is append-only). FYI only
// (`owedSources: []`): it owes nobody anything and writes nothing (no apply, the alliances.v16 shape). Nothing existed to carry:
// v15 had no events.
//
//   plan()   reads the org's Operations switch from its own row; one notice while Operations is on, none while it is off. A read
//            that fails fails the org, never a guess.
//
// RELEASE NOTICE (tag `operations`, module reach: dropped while Operations is off; written only for an org with it on; no counts,
// nothing to count): events_tab operations:create Operations gained an Events tab: whoever can create an operation can post an
// event.
//                                     so they are the ones told, in the desks band.
//                                     A member reads about it in the 16.0 changelog
//                                     line (`events`), never as one more day-one
//                                     notice.

import { moduleOn } from '../../../modules.js';
import type { ReleaseNoticeDraft } from '../../../releaseNotices.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep } from '../types.js';
import { UpliftStepError } from '../types.js';

/** Events drawn, then canonised. */
export const EVENTS_V16_RULE = 'D-1178';
/** The step's release line for ever (registry.ts). */
export const EVENTS_V16_RELEASE = '16.0';
/** The tag (lib/modules.ts `operations`, module reach). */
export const EVENTS_NOTICE_MODULE = 'operations';
export const EVENTS_TAB_KEY = 'events_tab';
/** Who may post an event: the people who create operations. */
export const EVENTS_TAB_AUDIENCE = 'operations:create';
/** The desks band (35 to 59), after the seat applications notice (52). */
export const EVENTS_TAB_PRIORITY = 54;
export const EVENTS_TAB_LINK = '?view=operations&tab=events';
export const EVENTS_TAB_LINK_LABEL = 'Open Events';
export const EVENTS_TAB_TITLE = 'Operations gained an Events tab';
export const EVENTS_TAB_BODY =
    'In v16, a gathering that is not an operation became an event: a title, a time, a place and who it is for, with no order '
    + "or seats. Anyone who can create an operation can post one, and members answer Going, Maybe or Can't.";

async function operationsOn(db: UpliftDb, organizationId: string): Promise<boolean> {
    const { data, error } = await db.from('organizations').select('features').eq('id', organizationId).maybeSingle();
    if (error) throw new UpliftStepError("could not read the org's module switches", { cause: error });
    if (!data) throw new UpliftStepError('the organisation row was not found');
    const raw = (data as { features?: unknown }).features;
    const features = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, { enabled?: boolean } | undefined> : {};
    return moduleOn(features, 'operations');
}

/** The step's notices for an org's switch (pure, so the tests read the words the run writes). */
export function eventsV16Notices(on: boolean): ReleaseNoticeDraft[] {
    if (!on) return [];
    return [{
        module: EVENTS_NOTICE_MODULE, key: EVENTS_TAB_KEY, priority: EVENTS_TAB_PRIORITY, audiencePermission: EVENTS_TAB_AUDIENCE,
        title: EVENTS_TAB_TITLE, body: EVENTS_TAB_BODY, link: EVENTS_TAB_LINK, linkLabel: EVENTS_TAB_LINK_LABEL,
    }];
}

export const eventsV16Step: UpliftStep = Object.freeze({
    id: 'events.v16',
    // The v16.0 step, for ever: a 16.1 run never re-runs it (registry.ts).
    release: EVENTS_V16_RELEASE,
    module: EVENTS_NOTICE_MODULE,
    rule: EVENTS_V16_RULE,
    owedSources: Object.freeze([]),
    async plan(ctx: UpliftReadCtx): Promise<StepOutcome> {
        if (!ctx.org.id) throw new Error('events.v16 plan: organizationId is required');
        return { notices: eventsV16Notices(await operationsOn(ctx.db, ctx.org.id)), carried: 0, defaulted: [], unmatched: { count: 0, ids: [] } };
    },
});
