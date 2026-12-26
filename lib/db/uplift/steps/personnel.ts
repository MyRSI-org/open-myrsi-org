// The first-run notices; what v16 did to the leaderboard, to records and profiles, and to personnel
// notes.
//
// Both steps are FYI only (`owedSources: []`): nothing here is work anyone owes. Neither step has an
// `apply()` — there is nothing to carry. The leaderboard stored nothing (it ranked the viewer's
// loaded request window in the browser), so "removed" deletes nothing; `features.leaderboard` stays
// in the org's JSONB, unread. The profile fields are a new table that starts empty.
//
//   personnel.leaderboard_removed   plan() reads ONE column of ONE row — `organizations.features` —
//                                   through the guarded handle, and drafts the notice only
//                                   where the leaderboard was on
//                                   (`features.leaderboard?.enabled !== false`, the old nav's
//                                   absent-means-on). Audience `user:toggle_duty`: the people
//                                   the old nav row showed it to. A read error fails the step
//                                   (nothing written) rather than guessing.
//                                   personnel.records_and_profiles reads nothing. Audience
//                                   NULL: every member (the reader never shows a Client
//                                   anything). Its row's `created_at` is where the record's
//                                   history begins: lib/db/memberRecord.ts reads it as
//                                   `historySince`, so its key and tag are part of that
//                                   contract. It drafts a second notice for the people who
//                                   write personnel notes (`user:manage:personnel_notes`):
//                                   members now read those notes on their own record, earlier
//                                   ones included. Written for every org; the reader shows it
//                                   only to holders.
//
// Neither reads a member row, presence or the last-seen column (./context.ts refuses those anyway).
// Tag `personnel` (lib/releaseNotices.ts RELEASE_NOTICE_TAGS, reach `always`: Personnel has no
// switch). Bodies are past tense and frozen at first write: no count, no name, and no "today" — a
// relative day in a frozen row goes false the next morning.

import { DUTY_MEMBER_PERMISSION } from '../../../releaseNotices.js';
import type { ReleaseNoticeDraft } from '../../../releaseNotices.js';
import type { StepOutcome, UpliftReadCtx, UpliftStep } from '../types.js';
import { UpliftStepError } from '../types.js';

/** The tag (lib/releaseNotices.ts RELEASE_NOTICE_TAGS — `always`). */
export const PERSONNEL_MODULE = 'personnel';

/** The notice keys. `records_and_profiles` is READ by lib/db/memberRecord.ts. */
export const LEADERBOARD_NOTICE_KEY = 'leaderboard_removed';
export const RECORDS_NOTICE_KEY = 'records_and_profiles';

/** Who the old leaderboard nav row showed it to. */
export const LEADERBOARD_AUDIENCE = DUTY_MEMBER_PERMISSION;

/**
 * What v16 did to member records comes first in every member's briefing (it keeps a place in
 * everyone's five), ahead of the owner work (5 and on). The leaderboard stays last (60), so it is the
 * one that falls past the five first.
 */
export const RECORDS_NOTICE_PRIORITY = 4;
export const LEADERBOARD_NOTICE_PRIORITY = 60;

export const LEADERBOARD_TITLE = 'The leaderboard was removed';
export const LEADERBOARD_BODY =
    'It ranked members by money earned and listed their failed jobs. '
    + "Each member's record now shows what they did, with no ranking.";
/** A view key: `member-record` with no member opens the reader's own record. */
export const LEADERBOARD_LINK = 'member-record';
export const LEADERBOARD_LINK_LABEL = 'Open my record';

/**
 * Canon 28i's title. The profile starts empty and hidden (the callsign, which has no hide switch,
 * shows only once you set one), the usual week is typed, never read from presence, and the record's
 * history starts at this row.
 */
export const RECORDS_TITLE = "You have a profile now, and it's empty on purpose";
export const RECORDS_BODY =
    '**Nothing was filled in for you and nothing was guessed from your login times.** '
    + 'Nobody sees a field until you choose to show it. '
    + 'Rank, unit and position changes are on your record from when v16 arrived.';
/** An address: the member's own surface on its Profile tab (lib/addressable.ts, `me`'s `tab` param). */
export const RECORDS_LINK = '?view=me&tab=profile';
/** Pass 1i's words for this row's way in: an invitation, the profile being empty on purpose. */
export const RECORDS_LINK_LABEL = 'Have a look →';

/**
 * The note-writers' notice: members read the personnel notes about them on their own record from v16,
 * earlier notes included. Drafted by the records step, for the people who write those notes. Never the
 * key `records_and_profiles` (memberRecord.ts reads that one).
 */
export const NOTES_NOTICE_KEY = 'personnel_notes_on_record';
export const NOTES_NOTICE_PRIORITY = 35;
export const NOTES_AUDIENCE = 'user:manage:personnel_notes';
export const NOTES_TITLE = 'Personnel notes moved onto records';
export const NOTES_BODY =
    'Each member now reads the personnel notes about them on their own record, earlier notes included. '
    + 'Admin notes stayed with staff.';

/** The decisions that authorise each step. */
export const LEADERBOARD_RULE = 'D-163';
export const RECORDS_RULE = 'D-150';

type FeaturesLike = { leaderboard?: { enabled?: unknown } | null } | null;

const featuresOf = (row: unknown): FeaturesLike => {
    if (typeof row !== 'object' || row === null) return null;
    const features = (row as { features?: unknown }).features;
    return typeof features === 'object' && features !== null && !Array.isArray(features) ? features as FeaturesLike : null;
};

/** The old nav gate's rule, exactly: the leaderboard was on unless its switch said `enabled: false`. */
export function leaderboardWasOn(features: FeaturesLike): boolean {
    const entry = features?.leaderboard;
    if (typeof entry !== 'object' || entry === null) return true;
    return entry.enabled !== false;
}

const outcome = (notices: ReleaseNoticeDraft[], defaulted: StepOutcome['defaulted'] = []): StepOutcome =>
    ({ notices, carried: 0, defaulted, unmatched: { count: 0, ids: [] } });

async function planLeaderboard(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('personnel.leaderboard_removed plan: organizationId is required');
    const { data, error } = await ctx.db.from('organizations')
        .select('features')
        .eq('id', ctx.org.id)
        .maybeSingle();
    if (error) throw new UpliftStepError("could not read the org's module switches", { cause: error });
    if (!data) throw new UpliftStepError('the organisation row was not found');
    const features = featuresOf(data);
    if (!leaderboardWasOn(features)) return outcome([]);
    const defaulted: StepOutcome['defaulted'] = typeof features?.leaderboard === 'object' && features?.leaderboard !== null
        ? []
        : [{ what: 'leaderboard read as on (no switch stored)', rule: LEADERBOARD_RULE }];
    return outcome([{
        module: PERSONNEL_MODULE,
        key: LEADERBOARD_NOTICE_KEY,
        priority: LEADERBOARD_NOTICE_PRIORITY,
        audiencePermission: LEADERBOARD_AUDIENCE,
        title: LEADERBOARD_TITLE,
        body: LEADERBOARD_BODY,
        link: LEADERBOARD_LINK,
        linkLabel: LEADERBOARD_LINK_LABEL,
    }], defaulted);
}

async function planRecords(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('personnel.records_and_profiles plan: organizationId is required');
    return outcome([{
        module: PERSONNEL_MODULE,
        key: RECORDS_NOTICE_KEY,
        priority: RECORDS_NOTICE_PRIORITY,
        audiencePermission: null,
        title: RECORDS_TITLE,
        body: RECORDS_BODY,
        link: RECORDS_LINK,
        linkLabel: RECORDS_LINK_LABEL,
    }, {
        module: PERSONNEL_MODULE,
        key: NOTES_NOTICE_KEY,
        priority: NOTES_NOTICE_PRIORITY,
        audiencePermission: NOTES_AUDIENCE,
        title: NOTES_TITLE,
        body: NOTES_BODY,
    }]);
}

export const leaderboardRemovedStep: UpliftStep = Object.freeze({
    id: 'personnel.leaderboard_removed',
    // The v16.0 notice, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: PERSONNEL_MODULE,
    rule: LEADERBOARD_RULE,
    owedSources: Object.freeze([]),
    plan: planLeaderboard,
});

export const recordsAndProfilesStep: UpliftStep = Object.freeze({
    id: 'personnel.records_and_profiles',
    release: '16.0',
    module: PERSONNEL_MODULE,
    rule: RECORDS_RULE,
    owedSources: Object.freeze([]),
    plan: planRecords,
});
