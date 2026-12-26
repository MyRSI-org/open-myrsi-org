// WRITTEN ONLY WHERE ALL SIX READ ON: the body says "All six stayed on", and a frozen row that said it
// of an org where one was off would be false for good. "On" is the app's own reading — `moduleOn`
// (lib/modules.ts: the six are default-on, so a key that is absent reads on and only `enabled: false`
// reads off) — over `organizations.features`, ONE column of ONE row, read through the guarded handle
// (the leaderboard step's read). True for every production org at uplift: the keys do not exist there
// yet. Anywhere else: no notice, and a `defaulted` line says why. A read error, or no org row, fails the
// step (nothing written) rather than guess.
//
// Audience `admin:config:features` (Admin Console › Modules' own gate). Tag `modules` (reach `always`).
// The names come from the registry, in its order, so the body names exactly the switches the owner will
// find there (tests/upliftModulesPlace.test.ts walks to each).

import { MODULES, NEW_FEATURE_KEYS, moduleOn } from '../../../modules.js';
import type { StepOutcome, UpliftReadCtx, UpliftStep } from '../types.js';
import { UpliftStepError } from '../types.js';
import { placeOf } from '../../../adminConsole/pages.js';

/** The tag (lib/releaseNotices.ts RELEASE_NOTICE_TAGS — `always`). */
export const MODULES_MODULE = 'modules';
export const MODULES_NOTICE_KEY = 'new_switches';
/** Owner work (0–9): after the emergency senders (5), before the duty mode (9). */
export const MODULES_NOTICE_PRIORITY = 8;
/** Admin Console › Modules' gate (lib/adminConsole/pages.ts `modules`; api/services.ts `admin:update_features`). */
export const MODULES_AUDIENCE = 'admin:config:features';
/**
 * Where the switches are, in the LIVE words: the console page that holds them, through the page
 * registry. Written into a FROZEN row — a move changes this in the same commit, before the release's
 * uplift runs. tests/upliftModulesPlace.test.ts walks it through the rendered console.
 */
export const MODULES_SETTING_PLACE = placeOf('modules');
/** A view key (the spine's link rule); the Admin tabs are not addressable. */
export const MODULES_LINK = 'admin';
export const MODULES_LINK_LABEL = 'Have a look →';
/** The module registry's switches, default-on for every org that existed before them. */
export const MODULES_RULE = 'D-298';

/** The six, as the registry names them and in its order ("Operations", "Desk & Openings", …). */
export const NEW_SWITCH_NAMES: readonly string[] = Object.freeze(
    MODULES.filter((m) => (NEW_FEATURE_KEYS as readonly string[]).includes(m.key)).map((m) => m.name),
);

const inWords = (names: readonly string[]): string =>
    names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

export const MODULES_TITLE = 'Six more modules can be switched off';
/** "All six stayed on" is the line drawn in the stronger ink. */
export const MODULES_BODY =
    `When v16 arrived, ${inWords(NEW_SWITCH_NAMES)} each got a switch. `
    + '**All six stayed on.** '
    + `You can turn off any your org doesn't use in ${MODULES_SETTING_PLACE}.`;

type FeaturesBlob = Record<string, { enabled?: boolean } | undefined>;

const featuresOf = (row: unknown): FeaturesBlob => {
    if (typeof row !== 'object' || row === null) return {};
    const features = (row as { features?: unknown }).features;
    return typeof features === 'object' && features !== null && !Array.isArray(features) ? features as FeaturesBlob : {};
};

/** Each of the six as the app reads it (moduleOn), and whether a switch was stored for it at all. */
export function newSwitchStates(features: FeaturesBlob): Array<{ key: string; on: boolean; stored: boolean }> {
    return NEW_FEATURE_KEYS.map((key) => {
        const entry = features[key];
        return {
            key,
            on: moduleOn(features, key),
            stored: typeof entry === 'object' && entry !== null && typeof entry.enabled === 'boolean',
        };
    });
}

async function planModules(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('modules.new_switches plan: organizationId is required');
    const { data, error } = await ctx.db.from('organizations')
        .select('features')
        .eq('id', ctx.org.id)
        .maybeSingle();
    if (error) throw new UpliftStepError("could not read the org's module switches", { cause: error });
    if (!data) throw new UpliftStepError('the organisation row was not found');

    const states = newSwitchStates(featuresOf(data));
    const off = states.filter((s) => !s.on).length;
    const outcome = (notices: StepOutcome['notices'], defaulted: StepOutcome['defaulted']): StepOutcome =>
        ({ notices, carried: 0, defaulted, unmatched: { count: 0, ids: [] } });

    if (off > 0) {
        return outcome([], [{ what: `no modules notice: ${off} of the six switches read off`, rule: MODULES_RULE }]);
    }
    const unstored = states.filter((s) => !s.stored).length;
    return outcome([{
        module: MODULES_MODULE,
        key: MODULES_NOTICE_KEY,
        priority: MODULES_NOTICE_PRIORITY,
        audiencePermission: MODULES_AUDIENCE,
        title: MODULES_TITLE,
        body: MODULES_BODY,
        link: MODULES_LINK,
        linkLabel: MODULES_LINK_LABEL,
    }], unstored > 0 ? [{ what: `${unstored} of the six switches read as on (no switch stored)`, rule: MODULES_RULE }] : []);
}

export const modulesNewSwitchesStep: UpliftStep = Object.freeze({
    id: 'modules.new_switches',
    // The v16.0 notice, for ever: a 16.1 run never re-runs it (registry.ts).
    release: '16.0',
    module: MODULES_MODULE,
    rule: MODULES_RULE,
    owedSources: Object.freeze([]),
    plan: planModules,
});
