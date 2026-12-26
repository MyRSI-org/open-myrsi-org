// A notice that went to several people closes for all of them when one of them deals with it, and says
// who did (the resolved row names the actor, hooks/useActionRequired.ts); and any notice that is not
// their own open work can be deleted. "Nine of your unread items were already handled" (a per-member
// count cannot live in a per-org frozen row) and "set quiet hours" (v16.x).
//
// FYI ONLY (`owedSources: []`), no `apply()`, plan() reads nothing. Audience NULL: every member (the
// reader never shows a Client anything). Tag `notices` (reach `always`: the spine has no switch). No
// link: the notices live in the bell, which has no view of its own to open.

import type { StepOutcome, UpliftReadCtx, UpliftStep } from '../types.js';

/** The tag (lib/releaseNotices.ts RELEASE_NOTICE_TAGS — `always`). */
export const NOTICES_MODULE = 'notices';
export const NOTICES_RESOLVE_NOTICE_KEY = 'resolve_for_everyone';
/** Member news (10–39): after duty (10), before the emergency message (25) and records (30). */
export const NOTICES_RESOLVE_NOTICE_PRIORITY = 20;
/** Canon 28i, verbatim. */
export const NOTICES_RESOLVE_TITLE = 'Notices go away when somebody deals with them';
export const NOTICES_RESOLVE_BODY =
    'If a job went to several people and one of them does it, the notice closes for everyone and says who did it. '
    + "You can delete any notice that doesn't need you.";
/** A group notice resolves for everyone it went to. */
export const NOTICES_RESOLVE_RULE = 'D-1056';

async function planNoticesResolve(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('notices.resolve_for_everyone plan: organizationId is required');
    return {
        notices: [{
            module: NOTICES_MODULE,
            key: NOTICES_RESOLVE_NOTICE_KEY,
            priority: NOTICES_RESOLVE_NOTICE_PRIORITY,
            audiencePermission: null,
            title: NOTICES_RESOLVE_TITLE,
            body: NOTICES_RESOLVE_BODY,
        }],
        carried: 0,
        defaulted: [],
        unmatched: { count: 0, ids: [] },
    };
}

export const noticesResolveStep: UpliftStep = Object.freeze({
    id: 'notices.resolve_for_everyone',
    // The v16.0 notice, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: NOTICES_MODULE,
    rule: NOTICES_RESOLVE_RULE,
    owedSources: Object.freeze([]),
    plan: planNoticesResolve,
});
