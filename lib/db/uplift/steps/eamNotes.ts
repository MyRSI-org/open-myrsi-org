// The first-run notices the emergency message brings.
//
// comms.signal_operator_removed. Signal Operator was a row control in OPERATE › Comms that sent
// `broadcast:alert` — a toast and a push to every member of the org, Clients included, naming a member
// by a raw id — and never reached the person named. This notice tells the people who could use it
// (`radio:manage`, the Comms console's gate; the comms census's audience) what to do instead. Tag
// `comms` (reach `always`: nets have no switch).
//
// eam.receive_changes. Shows who sent them ........ the takeover's meta and the band name the sender
// (components/eam/**).
//                                The v15 message carried its words and a time only the tone plays once
//                                ........ only when the org chose one stays at the top ........... the
//                                pinned band (EamBand), live three hours after the thread's last line
//                                (EAM_LIVE_MS), or 15 minutes after a stand-down
//                                (EAM_STOOD_DOWN_SHOW_MS) dismiss once stood down .... a stood-down
//                                band's button is Dismiss and takes it away whole. Tag `eam` (reach
//                                `always`: the EAM has no switch). Audience `user:receive:eam` — the
//                                reading recorded for the owner: of the grants that make someone
//                                receive (lib/eam.ts EAM_RECEIVE_GRANTS: that permission, or any staff
//                                view permission), it is the one the reader can test as ONE permission,
//                                the one the catalogue names "Receive EAM Alerts", and every seeded
//                                role that receives holds it (Member, Dispatcher, Admin). A custom role
//                                that receives only through a staff view permission is not told; the
//                                notice is FYI.
//
// Both FYI ONLY (`owedSources: []`), no `apply()`, and plan() reads nothing: the notices are written
// for every org and the reader shows each only to its audience (never to a Client). Frozen at first
// write; no count, no name.

import type { StepOutcome, UpliftReadCtx, UpliftStep } from '../types.js';
import { COMMS_AUDIENCE, COMMS_LINK, COMMS_LINK_LABEL, COMMS_MODULE } from './comms.js';

/** The notice key, within the `comms` tag and the release line. */
export const SIGNAL_OPERATOR_NOTICE_KEY = 'signal_operator_removed';
/** After the nets notice (40), before the records notices (30 is records; 45 keeps comms together). */
export const SIGNAL_OPERATOR_NOTICE_PRIORITY = 45;
export const SIGNAL_OPERATOR_TITLE = 'Signal Operator was removed';
export const SIGNAL_OPERATOR_BODY = 'To reach someone, call them on their net.';
/** The org-wide ping is deleted. */
export const SIGNAL_OPERATOR_RULE = 'D-380';

async function planSignalOperator(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('comms.signal_operator_removed plan: organizationId is required');
    return {
        notices: [{
            module: COMMS_MODULE,
            key: SIGNAL_OPERATOR_NOTICE_KEY,
            priority: SIGNAL_OPERATOR_NOTICE_PRIORITY,
            audiencePermission: COMMS_AUDIENCE,
            title: SIGNAL_OPERATOR_TITLE,
            body: SIGNAL_OPERATOR_BODY,
            link: COMMS_LINK,
            linkLabel: COMMS_LINK_LABEL,
        }],
        carried: 0,
        defaulted: [],
        unmatched: { count: 0, ids: [] },
    };
}

export const signalOperatorRemovedStep: UpliftStep = Object.freeze({
    id: 'comms.signal_operator_removed',
    // The v16.0 notice, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: COMMS_MODULE,
    rule: SIGNAL_OPERATOR_RULE,
    owedSources: Object.freeze([]),
    plan: planSignalOperator,
});

// ── eam.receive_changes ─────────────────────────────────────────────────────────────────

/** The tag (lib/releaseNotices.ts RELEASE_NOTICE_TAGS — `always`). */
export const EAM_NOTICE_MODULE = 'eam';
export const EAM_RECEIVE_NOTICE_KEY = 'receive_changes';
/** Member news (10–39): after duty (10) and notices (20), before the records notice (30). */
export const EAM_RECEIVE_NOTICE_PRIORITY = 25;
/**
 * Who receives an emergency message, as ONE permission (lib/eam.ts EAM_RECEIVE_PERMISSION — restated,
 * not imported, so the step's run-time imports stay inside the stale-build check's watched list;
 * tests/upliftDayOneSteps.test.ts holds the two equal).
 */
export const EAM_RECEIVE_AUDIENCE = 'user:receive:eam';
export const EAM_RECEIVE_TITLE = 'Emergency messages show who sent them';
export const EAM_RECEIVE_BODY =
    'An emergency message now names its sender. '
    + 'Its tone plays once, and only if your org chose one. '
    + 'After you acknowledge, it stays at the top of your screen for three hours after its last update. '
    + "Once it's stood down, it stays for 15 minutes or until you dismiss it.";
/** Acknowledging collapses the takeover to a pinned band, live while the message is. */
export const EAM_RECEIVE_RULE = 'D-993';

async function planEamReceive(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('eam.receive_changes plan: organizationId is required');
    return {
        notices: [{
            module: EAM_NOTICE_MODULE,
            key: EAM_RECEIVE_NOTICE_KEY,
            priority: EAM_RECEIVE_NOTICE_PRIORITY,
            audiencePermission: EAM_RECEIVE_AUDIENCE,
            title: EAM_RECEIVE_TITLE,
            body: EAM_RECEIVE_BODY,
        }],
        carried: 0,
        defaulted: [],
        unmatched: { count: 0, ids: [] },
    };
}

export const eamReceiveChangesStep: UpliftStep = Object.freeze({
    id: 'eam.receive_changes',
    release: '16.0',
    module: EAM_NOTICE_MODULE,
    rule: EAM_RECEIVE_RULE,
    owedSources: Object.freeze([]),
    plan: planEamReceive,
});
