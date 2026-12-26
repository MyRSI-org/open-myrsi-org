// Foundation 07a — the ordered list of uplift steps.
//
// ORDER IS THE RUN ORDER within each org, and the report prints steps in this order.
//
// A STEP BELONGS TO ONE RELEASE, FOR EVER. `release` is the release line it was written for; a run
// executes only the steps of its own line (runner.ts). So appending a v16.x step never re-runs a
// 16.0 one — the 16.0 step would otherwise re-key its notices under the new line, and every member
// who acknowledged 16.0 would be shown them again. Never edit a shipped step's `release`.
//
// `upliftRegistryProblems` is the registry's shape check. The runner refuses to start on any
// problem in the WHOLE registry (a malformed registry never half-runs, whichever release is being
// run). tests/upliftRegistryParity.test.ts runs it with the dispatcher's real action map, which the
// runner cannot import (a step never imports api/**) — and that proves only that each owed-work
// source's `resolvedBy` is a registered action NAME, not that its handler resolves the subject.
// The same file's tripwire keeps every step owing nothing until a resolve-pair test exists.

import { isNotificationCategory, isNotificationSource } from '../../notificationSpine.js';
import { RELEASE_LINE_RE, RELEASE_NOTICE_MODULE_RE, releaseNoticeTagReach } from '../../releaseNotices.js';
import type { UpliftStep } from './types.js';
import { dutyStep } from './steps/duty.js';
import { clientSetStep, rolesStep } from './steps/roles.js';
import { governmentStep } from './steps/government.js';
import { governmentV16Step } from './steps/governmentV16.js';
import { justiceV16Step } from './steps/justiceV16.js';
import { pastWindowsStep } from './steps/governmentWindows.js';
import { placePinsStep } from './steps/places.js';
import { commodityMatchesStep } from './steps/commodities.js';
import { commsCensusStep } from './steps/comms.js';
import { leaderboardRemovedStep, recordsAndProfilesStep } from './steps/personnel.js';
import { eamReceiveChangesStep, signalOperatorRemovedStep } from './steps/eamNotes.js';
import { noticesResolveStep } from './steps/notices.js';
import { modulesNewSwitchesStep } from './steps/modules.js';
import { dispatchAssignUndoStep } from './steps/dispatch.js';
import { seatApplicationsStep, seatsClaimedStep, shipNamesStep } from './steps/operations.js';
import { purgePermissionStep, positionsMovedStep } from './steps/console.js';
import { openBooksStep, altNameStep, statementsStep } from './steps/finances.js';
import { kitPrivateStep, placesMovedStep } from './steps/logistics.js';
import { conditionCarryStep, sharedAsVisibleStep, registerChangedStep } from './steps/fleet.js';
import { deletedHandlesStep, peopleOpsV16Step } from './steps/peopleOps.js';
import { academyV16Step } from './steps/academyV16.js';
import { wikiV16Step } from './steps/wiki.js';
import { marketplaceV16Step } from './steps/marketplaceV16.js';
import { notificationSettingsV16Step } from './steps/notificationSettingsV16.js';
import { fleetLoansV16Step } from './steps/fleetLoansV16.js';
import { helpV16Step } from './steps/helpV16.js';
import { toolsV16Step } from './steps/toolsV16.js';
import { eventsV16Step } from './steps/eventsV16.js';
import { overCapClockV16Step } from './steps/overCapClockV16.js';
import { brandingOneHomeStep } from './steps/brandingOneHome.js';

export const UPLIFT_STEPS: readonly UpliftStep[] = Object.freeze([
    dutyStep,
    // What v16 did to the government (the automatic office permission entries cleared on apply; the overfilled
    // offices, the seats whose flags now act and the unelectable elections counted). BEFORE roles, so the roles step's
    // office census reads the offices as this step leaves them (tests/upliftGovernmentV16.test.ts pins the order).
    governmentV16Step,
    // The first-run report (who could send the emergency alert, and the operator's office
    // census), then the seats of members who left before v16 — roles first, so its census reads
    // the seats as v16 found them.
    rolesStep,
    governmentStep,
    // What the Government clock's first tick will raise, and what it leaves as it is — a
    // report after the seat clean-up, so members who left are not counted.
    pastWindowsStep,
    // Pin places to the location catalogue on an exact name match, then count (never apply) the
    // catalogue lines that name exactly one commodity.
    placePinsStep,
    commodityMatchesStep,
    // Count what the org's radio channels, unit channels and op comms plans are as nets (read
    // through, never copied); one notice to radio:manage, counting channels and unit channels only.
    commsCensusStep,
    // What v16 did to records and profiles, then the leaderboard's removal (only where it was on). FYI
    // only.
    recordsAndProfilesStep,
    leaderboardRemovedStep,
    // Signal Operator was removed — one FYI notice to radio:manage, every org.
    signalOperatorRemovedStep,
    // What an emergency message now does on a member's screen; the notices that close for
    // everyone; the six module switches, only where all six read on; the dispatch board's
    // three-second undo.
    eamReceiveChangesStep,
    noticesResolveStep,
    modulesNewSwitchesStep,
    dispatchAssignUndoStep,
    // Claiming a seat replaced the RSVP (operations:view); the seat applications left as they were
    // (operations:manage, only where there are any); the typed ship names pointed at their one hull.
    seatsClaimedStep,
    seatApplicationsStep,
    shipNamesStep,
    // Deleting old records got its own permission, and positions moved to the admin console. FYI only.
    purgePermissionStep,
    positionsMovedStep,
    // Who could read the treasury when v16 arrived (the people who manage permission sets, where Finances is on and the
    // Member set reads the ledger), and the accounts that name no in-game alt (the treasurers). FYI only.
    openBooksStep,
    altNameStep,
    statementsStep,
    kitPrivateStep,
    placesMovedStep,
    // Carry each hull's v15 status into its condition and markers (the one fleet write), then tell members their ships arrived
    // Visible and fleet staff what moved — read after the carry, so the counts are the register as v16 found it. FYI only.
    conditionCarryStep,
    sharedAsVisibleStep,
    registerChangedStep,
    // Accounts deleted before v16 lose their stored handle and display name; then what v16 did to People Ops, which
    // clears the case owners who could not hold their case and counts them. FYI only.
    deletedHandlesStep,
    peopleOpsV16Step,
    // Justice arrived, off for every org; how many offices in a judicial branch cannot judge yet (a report and two release
    // notices; it writes nothing and owes nothing). After government.v16, appended (the registry is append-only).
    justiceV16Step,
    // What v16 did to the Academy; the courses waiting for review go back to their authors as drafts (the one write), then
    // two notices (the publish checks to the people who build courses, the refresh interval to the people who set
    // certificates). Owes nothing. Registered last (the registry is append-only).
    academyV16Step,
    // What v16 did to the Wiki: one notice to its readers (every page looks as it did, counted only where every page is open; the
    // two taps arrived; and where the Client role read the Wiki, that Clients no longer do). Owes nothing; appended.
    wikiV16Step,
    // Owes nothing; appended.
    marketplaceV16Step,
    // What reaches me landed with the drawn defaults (Org business and Trade push nobody until a member turns them back on), so
    // one line to every member says so and links to the card. Writes nothing, owes nothing; appended.
    notificationSettingsV16Step,
    fleetLoansV16Step,
    // No notice and no owed work: the 16.0 changelog line says it. Appended.
    helpV16Step,
    // External Tools' audience, from tier words to everyone or one permission; no notice, no owed work.
    toolsV16Step,
    // Events EB: Operations gained an Events tab (lib/db/uplift/steps/eventsV16.ts). FYI only: one notice to operations:create
    // where Operations is on; it owes nothing and writes nothing.
    eventsV16Step,
    // Security stage 2: every permission on the Client role beyond the Client set taken off, once per org (the one write), and one
    // notice to the people who edit permission sets saying how many. Owes nothing; appended.
    clientSetStep,
    // The expired over-cap clock of an org under its cap cleared, once (the one write), so a later plan change opens a window
    // rather than locking at once. No notice, owes nothing; appended.
    overCapClockV16Step,
    // Branding becomes the one home of the org's face. Once per org, Branding wins every compared field, each change kept in
    // the org's move record with a way back, the page's blob gains the tags, recruiting and named links, and other orgs' copy
    // is written. No notice (a 16.0 notice is never shown to a member who acknowledged 16.0: the changelog and Branding's own
    // notice carry it), owes nothing; run alone with --step; appended.
    brandingOneHomeStep,
]);

/** `<module>.<what>` — lower-case words joined by dots ("duty.shift_clock"). */
const STEP_ID_RE = /^[a-z][a-z0-9_]{0,31}(?:\.[a-z][a-z0-9_]{0,31}){1,3}$/;
/** A decision id. */
const RULE_RE = /^D-\d{1,4}$/;
/** An RPC action name (`namespace:verb[:more]`). */
const ACTION_NAME_RE = /^[a-z][a-z_]*:[a-z0-9_:]+$/;

/**
 * Every reason `steps` is not a runnable registry. `isRegisteredAction`, when given, also checks
 * that each owed-work source's `resolvedBy` is a registered RPC action name.
 */
export function upliftRegistryProblems(
    steps: readonly UpliftStep[],
    opts: { isRegisteredAction?: (action: string) => boolean } = {},
): string[] {
    const out: string[] = [];
    const ids = new Set<string>();
    steps.forEach((step, i) => {
        const label = typeof step?.id === 'string' && STEP_ID_RE.test(step.id) ? step.id : `step #${i + 1}`;
        if (typeof step?.id !== 'string' || !STEP_ID_RE.test(step.id)) out.push(`${label}: id must be <module>.<what> in lower case`);
        else if (ids.has(step.id)) out.push(`${label}: id is used twice`);
        else ids.add(step.id);
        if (typeof step?.release !== 'string' || !RELEASE_LINE_RE.test(step.release)) {
            out.push(`${label}: release must be the release line the step belongs to, like 16.0`);
        }
        if (typeof step?.module !== 'string' || !RELEASE_NOTICE_MODULE_RE.test(step.module)) out.push(`${label}: module is not a lower-case word`);
        else if (!releaseNoticeTagReach(step.module)) out.push(`${label}: module "${step.module}" is not a registered tag (RELEASE_NOTICE_TAGS)`);
        if (typeof step?.rule !== 'string' || !RULE_RE.test(step.rule)) out.push(`${label}: rule must be a decision id like D-53`);
        if (typeof step?.plan !== 'function') out.push(`${label}: plan() is missing`);
        if (step?.apply !== undefined && typeof step.apply !== 'function') out.push(`${label}: apply is not a function`);
        if (!Array.isArray(step?.owedSources)) {
            out.push(`${label}: owedSources must be a list (empty when the step owes nothing)`);
            return;
        }
        const sources = new Set<string>();
        for (const owed of step.owedSources) {
            if (!isNotificationSource(owed?.source)) {
                out.push(`${label}: owed-work source is not a module noun`);
                continue;
            }
            if (sources.has(owed.source)) out.push(`${label}: owed-work source "${owed.source}" is declared twice`);
            sources.add(owed.source);
            if (!isNotificationCategory(owed.category)) out.push(`${label}: owed-work source "${owed.source}" has no valid category`);
            if (typeof owed.resolvedBy !== 'string' || !ACTION_NAME_RE.test(owed.resolvedBy)) {
                out.push(`${label}: owed-work source "${owed.source}" must name the RPC action that resolves it`);
            } else if (opts.isRegisteredAction && !opts.isRegisteredAction(owed.resolvedBy)) {
                out.push(`${label}: owed-work source "${owed.source}" names "${owed.resolvedBy}", which is not a registered action`);
            }
        }
    });
    return out;
}
