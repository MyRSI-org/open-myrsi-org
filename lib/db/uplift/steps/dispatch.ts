// What changed at the desk, as components/views/operations/DispatchCenterView.tsx does it: clicking a
// unit holds it ("Assigning …", "Pick an incident to crew it"), clicking an incident drops it there, and
// the drop is PENDING for ASSIGN_UNDO_MS (three seconds) — painted at once, nothing sent, "Undo" takes it
// back — before the one write goes.
//
// FYI ONLY (`owedSources: []`), no `apply()`, plan() reads nothing: written for every org, shown by the
// reader only to `request:dispatch` holders (the Dispatch console's own gate, lib/navManifest.ts — so
// the link always opens for the people the notice is for). Tag `dispatch` (reach `always`).

import type { StepOutcome, UpliftReadCtx, UpliftStep } from '../types.js';

/** The tag (lib/releaseNotices.ts RELEASE_NOTICE_TAGS — `always`). */
export const DISPATCH_MODULE = 'dispatch';
export const DISPATCH_NOTICE_KEY = 'assign_undo';
/** The desks (35–59): after the notes (35), comms (40) and Signal Operator (45) notices. */
export const DISPATCH_NOTICE_PRIORITY = 50;
/** The Dispatch console's gate. */
export const DISPATCH_AUDIENCE = 'request:dispatch';
/** A view key: the Dispatch console. */
export const DISPATCH_LINK = 'dispatch';
export const DISPATCH_LINK_LABEL = 'Have a look →';
export const DISPATCH_TITLE = 'Dispatch assignments can be undone for three seconds';
export const DISPATCH_BODY = 'Click a unit, then an incident. Nothing is sent for three seconds, so Undo takes it back.';
/** Dispatch assigns to an element (a lone member is an element of one). */
export const DISPATCH_RULE = 'D-52';

async function planDispatch(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('dispatch.assign_undo plan: organizationId is required');
    return {
        notices: [{
            module: DISPATCH_MODULE,
            key: DISPATCH_NOTICE_KEY,
            priority: DISPATCH_NOTICE_PRIORITY,
            audiencePermission: DISPATCH_AUDIENCE,
            title: DISPATCH_TITLE,
            body: DISPATCH_BODY,
            link: DISPATCH_LINK,
            linkLabel: DISPATCH_LINK_LABEL,
        }],
        carried: 0,
        defaulted: [],
        unmatched: { count: 0, ids: [] },
    };
}

export const dispatchAssignUndoStep: UpliftStep = Object.freeze({
    id: 'dispatch.assign_undo',
    // The v16.0 notice, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: DISPATCH_MODULE,
    rule: DISPATCH_RULE,
    owedSources: Object.freeze([]),
    plan: planDispatch,
});
