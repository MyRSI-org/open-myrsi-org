// Foundation 07a — the first real uplift step: the duty handover.
//
// An existing org is "asked once at upgrade, defaulting to availability — never silently placed".
// It writes FYI notices only (`owedSources; the member's "what changed" line and the admin's
// REPORTED default.
//
// No `apply()`: 002 already gave every member flagged on duty a three-hour shift, so the data half
// is done. Nothing here counts shifts — a live `duty_shifts` row cannot tell 002's rows from ones a
// member started since, so any count would be invented.
//
// It reads ONE row: the org's `brandingConfig` setting (the blob `dutyMode` and
// `dutyTimeoutMinutes` live in — lib/db/duty.ts readDutySettings), never decrypted, never the rest
// of the settings. `dutyModeOf` / `dutyTimeoutMinutesOf` (lib/duty.ts) are THE readers, so the
// notice states exactly what the app does with the stored value.
//
// The 28i body is NOT used: "switched you off automatically after 180 minutes — that hasn't changed"
// has been false since.
//
// The row is FROZEN, so the admin's notice says what the org's duty mode WAS when v16 arrived; never the live state, which
// the org may change the next minute. Every fact below has its source; three-hour shift ............ lib/duty.ts
// DEFAULT_SHIFT_MS, lib/db/duty.ts startShift how long it has left ........ the header's shift cell ("… left") and its
// Lease popover top up to three hours ....... lib/db/duty.ts topUpShift (ends_at = now + DEFAULT_SHIFT_MS, on the live
// row) not touching the app ........ the duty_cleanup sweep (expireShifts) reads only ends_at, never presence shown for an
// hour ........... lib/duty.ts LAPSED_VISIBLE_MS; README) quiet to dispatch ........... lib/duty.ts presenceBucket (≥ the
// org's minutes ⇒ quiet; tasked ⇒ never) no duty control / no list ... Header dutyRuns; DutyRosterView "This org does not
// run shifts." four settings, each adding . lib/duty.ts DUTY_MODES, modeAtLeast; the console's four rows (modulesModel
// DUTY_MODE_ROWS) crews dispatch tasks as one. request:task_element (lib/db/requests.ts taskElement: a crew is one write)
// a weekly rota ............... lib/db/dutyWatches.ts (the keeper publishes; members take a watch, up to 4 weeks ahead)
//
// The admin's notice says which of the four modes the org was on. With duty off it names all four (Off, Availability,
// + Elements, + Watches); with duty on it names the org's own as one of four.

import {
    DUTY_MODES, dutyModeOf, dutyTimeoutMinutesOf, MIN_DUTY_TIMEOUT_MINUTES, MAX_DUTY_TIMEOUT_MINUTES,
} from '../../../duty.js';
import type { DutyMode } from '../../../../types.js';
import { DUTY_MEMBER_PERMISSION, DUTY_MODE_SETTER_PERMISSION, DUTY_NOTICE_MODULE } from '../../../releaseNotices.js';
import type { ReleaseNoticeDraft } from '../../../releaseNotices.js';
import type { StepOutcome, UpliftReadCtx, UpliftStep } from '../types.js';
import { UpliftStepError } from '../types.js';
import { placeOf } from '../../../adminConsole/pages.js';

/**
 * Who can go on duty (a notice is scoped to what the reader holds). The reader drops a duty notice
 * while the org's duty mode is off (lib/db/releaseNotices.ts, the `duty_mode` tag reach).
 */
export const DUTY_MEMBER_AUDIENCE = DUTY_MEMBER_PERMISSION;
/**
 * The permission that gates the duty-mode setting (api/services.ts `admin:update_branding_config`).
 * A duty notice addressed to it survives duty being off — it says where the switch is.
 */
export const DUTY_ADMIN_AUDIENCE = DUTY_MODE_SETTER_PERMISSION;

/**
 * Where the Duty shifts switch lives, in the LIVE words: the console page that holds it, through the page
 * registry (lib/adminConsole/pages.ts `placeOf` — "Admin Console › Modules"). It is written into a FROZEN
 * row: moving the setting means changing this in the same commit, before the release's uplift runs —
 * tests/upliftDutyPlace.test.ts walks this path through the rendered console and fails the day it stops
 * leading to the switch (moduleSettings.tsx points back here).
 */
export const DUTY_SETTING_PLACE = placeOf('modules');
/** The Setting's name at that place (console/modules/moduleSettings.tsx `<Setting name=…>`). */
export const DUTY_SETTING_NAME = 'Duty shifts';

/** Canon 28i, verbatim. */
export const DUTY_MEMBER_TITLE = 'You can see when your duty runs out, and top it up';
/** Three facts, each in the source list above. What did not happen to someone on duty when v16 arrived. */
export const DUTY_MEMBER_BODY =
    'Going on duty now starts a three-hour shift that you can see and top up. '
    + 'Stepping away from the app no longer takes you off duty. '
    + '**If you were on duty when v16 arrived, you stayed on with three hours on the clock.**';

/** The modes by the names the console's four rows give them (modulesModel DUTY_MODE_ROWS). */
export const DUTY_MODE_NAMES: Readonly<Record<DutyMode, string>> = {
    off: 'Off', availability: 'Availability', elements: 'Elements', watches: 'Watches',
};
/** The four modes in plain words, each adding to the one before (`modeAtLeast`). */
export const DUTY_MODES_LINE =
    'Duty now has four settings, each adding to the one before: Off; Availability, where members say when they are on '
    + 'and what they can do; Elements, which adds crews that dispatch tasks as one; and Watches, which adds a weekly rota '
    + 'that members sign up to in advance.';

export const DUTY_ADMIN_ON_TITLE = 'Duty shifts were on when v16 arrived';
/** "Nobody is switched off for it" is the line drawn in the stronger ink. */
export const dutyAdminOnBody = (quietAfterMinutes: number, mode: DutyMode = 'availability'): string =>
    'Members go on duty for three hours at a time and can top up. '
    + `Someone on duty who hasn't used the app for ${quietAfterMinutes} minutes shows as quiet to dispatch unless they're on a job. `
    + '**Nobody is switched off for it.** '
    + `Yours was ${DUTY_MODE_NAMES[mode]}, one of four settings. `
    + `You can change it, or the minutes, in ${DUTY_SETTING_PLACE}.`;

export const DUTY_ADMIN_OFF_TITLE = 'Duty shifts were off when v16 arrived';
export const DUTY_ADMIN_OFF_BODY =
    'Members had no duty control and the roster had no on-duty list. '
    + `${DUTY_MODES_LINE} Yours was Off. `
    + `You can choose another in ${DUTY_SETTING_PLACE}.`;

/** The admin's notice comes before every member notice: roles 5, modules 8, this 9. */
export const DUTY_ADMIN_NOTICE_PRIORITY = 9;
/** The member's notice: first of the member news. */
export const DUTY_MEMBER_NOTICE_PRIORITY = 10;

/** A view key (the spine's link rule); the Admin tabs are not addressable. */
export const DUTY_ADMIN_LINK = 'admin';
export const DUTY_ADMIN_LINK_LABEL = 'Have a look →';

const BRANDING_SETTING_KEY = 'brandingConfig';

type BrandingLike = { dutyMode?: unknown; dutyTimeoutMinutes?: unknown };

const brandingOf = (row: unknown): BrandingLike | null => {
    if (typeof row !== 'object' || row === null) return null;
    const value = (row as { value?: unknown }).value;
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as BrandingLike : null;
};

/** The stored minutes are used as they are (floored) — not replaced by the reader's default or clamp. */
const timeoutIsStored = (b: BrandingLike | null): boolean => {
    const raw = b?.dutyTimeoutMinutes;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return false;
    const n = Math.floor(raw);
    return n >= MIN_DUTY_TIMEOUT_MINUTES && n <= MAX_DUTY_TIMEOUT_MINUTES;
};

async function planDuty(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('duty.shift_clock plan: organizationId is required');
    const { data, error } = await ctx.db.from('settings')
        .select('value')
        .eq('organization_id', ctx.org.id)
        .eq('key', BRANDING_SETTING_KEY)
        .maybeSingle();
    if (error) throw new UpliftStepError("could not read the org's duty settings", { cause: error });

    const branding = brandingOf(data);
    const mode = dutyModeOf(branding);
    const quietAfter = dutyTimeoutMinutesOf(branding);
    const defaulted: StepOutcome['defaulted'] = [];
    const stored = branding?.dutyMode;
    // Any of the four stored is the org's own; only an absent or unknown word is the default.
    if (!(DUTY_MODES as readonly unknown[]).includes(stored)) defaulted.push({ what: `duty mode ${mode}`, rule: 'D-53' });

    const notices: ReleaseNoticeDraft[] = [];
    if (mode === 'off') {
        notices.push({
            module: DUTY_NOTICE_MODULE, key: 'mode_default', priority: DUTY_ADMIN_NOTICE_PRIORITY, audiencePermission: DUTY_ADMIN_AUDIENCE,
            title: DUTY_ADMIN_OFF_TITLE, body: DUTY_ADMIN_OFF_BODY, link: DUTY_ADMIN_LINK, linkLabel: DUTY_ADMIN_LINK_LABEL,
        });
    } else {
        // The minutes are frozen into the admin's notice, so a default there is reported too.
        if (!timeoutIsStored(branding)) defaulted.push({ what: `quiet after ${quietAfter} minutes`, rule: 'D-22' });
        notices.push({
            module: DUTY_NOTICE_MODULE, key: 'shift_clock', priority: DUTY_MEMBER_NOTICE_PRIORITY, audiencePermission: DUTY_MEMBER_AUDIENCE,
            title: DUTY_MEMBER_TITLE, body: DUTY_MEMBER_BODY,
        });
        notices.push({
            module: DUTY_NOTICE_MODULE, key: 'mode_default', priority: DUTY_ADMIN_NOTICE_PRIORITY, audiencePermission: DUTY_ADMIN_AUDIENCE,
            title: DUTY_ADMIN_ON_TITLE, body: dutyAdminOnBody(quietAfter, mode), link: DUTY_ADMIN_LINK, linkLabel: DUTY_ADMIN_LINK_LABEL,
        });
    }
    return { notices, carried: 0, defaulted, unmatched: { count: 0, ids: [] } };
}

export const dutyStep: UpliftStep = Object.freeze({
    id: 'duty.shift_clock',
    // The v16.0 handover, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: DUTY_NOTICE_MODULE,
    rule: 'D-53',
    owedSources: Object.freeze([]),
    plan: planDuty,
});
