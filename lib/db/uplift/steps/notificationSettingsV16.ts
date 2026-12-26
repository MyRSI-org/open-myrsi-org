// What reaches me landed with the drawn defaults (lib/notificationPrefs.ts effectivePush: a switch left NULL reads
// CATEGORY_DEFAULTS), so a member who never chose anything stops getting a device push for Org business and Trade on the
// day v16 arrives. The bell still fills for both (the bell is always on). This line tells every member what changed and
// where to turn either back on: the Settings card, through its address (`?view=me&tab=settings`, the me surface's
// Settings tab; lib/addressable.ts ME_TABS, opened by the link opener's `go('me', tab)`).
//
// FYI ONLY (`owedSources: []`), no `apply()`, and plan() reads nothing: one notice per org, audience NULL (every member;
// the reader never shows a Client anything). Tag `notices` (reach `always`: the spine has no switch), beside the spine's
// own day-one line. Generic words: no count, no name, no module's words. Frozen at first write.

import type { StepOutcome, UpliftReadCtx, UpliftStep } from '../types.js';

/** The tag (lib/releaseNotices.ts RELEASE_NOTICE_TAGS: `notices`, reach `always`). */
export const NOTIFICATION_SETTINGS_MODULE = 'notices';
export const WHAT_REACHES_ME_NOTICE_KEY = 'what_reaches_me';
/** Member news (10 to 39): after the spine's own line (20), before the emergency message (25). */
export const WHAT_REACHES_ME_NOTICE_PRIORITY = 22;
export const WHAT_REACHES_ME_TITLE = 'You choose what reaches your devices';
export const WHAT_REACHES_ME_BODY =
    'Org business and trade notices stopped pushing to your devices. They still arrive in the bell. '
    + 'To turn either back on, or to set quiet hours, open **What reaches me** in Settings.';
/** The Settings tab of the member's own surface, where the card is. */
export const WHAT_REACHES_ME_LINK = '?view=me&tab=settings';
export const WHAT_REACHES_ME_LINK_LABEL = 'Open What reaches me →';
/** The drawn defaults, quieter than v15 for org business and trade. */
export const WHAT_REACHES_ME_RULE = 'D-1081';

async function planWhatReachesMe(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('notification_settings.v16 plan: organizationId is required');
    return {
        notices: [{
            module: NOTIFICATION_SETTINGS_MODULE,
            key: WHAT_REACHES_ME_NOTICE_KEY,
            priority: WHAT_REACHES_ME_NOTICE_PRIORITY,
            audiencePermission: null,
            title: WHAT_REACHES_ME_TITLE,
            body: WHAT_REACHES_ME_BODY,
            link: WHAT_REACHES_ME_LINK,
            linkLabel: WHAT_REACHES_ME_LINK_LABEL,
        }],
        carried: 0,
        defaulted: [],
        unmatched: { count: 0, ids: [] },
    };
}

export const notificationSettingsV16Step: UpliftStep = Object.freeze({
    id: 'notification_settings.v16',
    // The v16.0 notice, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: NOTIFICATION_SETTINGS_MODULE,
    rule: WHAT_REACHES_ME_RULE,
    owedSources: Object.freeze([]),
    plan: planWhatReachesMe,
});
