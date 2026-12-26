// The features step's words and its two pure helpers.
//
// A `.ts` sibling of FeaturesStep.tsx so the component file stays a pure component file
// (react-refresh only-export-components) and the test can pin the words and the diff rule
// without rendering. The rows themselves come from lib/modules.ts — the ONE vocabulary — never
// a list kept here.

import { MODULES, moduleOn, type ModuleSpec } from '../../../../lib/modules';
import { placeOf } from '../../../../lib/adminConsole/pages';

/** The canvas's words, verbatim where a canvas says them — the console's place through `placeOf`. */
export const FEATURES_STEP_COPY = {
    title: 'What does your org actually do?',
    lede: 'Switch on what you want in your sidebar. You can change any of it in Admin later.',
    /** The two group eyebrows. The second drops the canvas's "FOR A SEARCH & RESCUE ORG" — Jim's-Rescue-specific (flagged). */
    fundamentals: 'THE FUNDAMENTALS · ON, AND YOU CAN TURN THEM OFF',
    recommended: 'SUGGESTED · OFF UNTIL YOU SAY',
    back: 'Back',
    finish: 'Finish setup',
    /**
     * The foot's second sentence, verbatim but for the place: the console page as it renders (lib/adminConsole/pages.ts
     * `placeOf` — "Admin Console › Modules"), so the step names a page that exists.
     */
    footTail: `in ${placeOf('modules')} whenever you want them.`,
    /** Builder copy (no canvas): the two failure banners, each naming the write that did not land. */
    modulesFailed: 'Your modules didn’t save, so setup isn’t finished yet.',
    completeFailed: 'Your modules saved, but setup couldn’t be marked finished.',
    retry: 'Nothing else changed. Try again.',
} as const;

export const FUNDAMENTAL_ROWS: readonly ModuleSpec[] = MODULES.filter(m => m.kind === 'fundamental');
export const RECOMMENDED_ROWS: readonly ModuleSpec[] = MODULES.filter(m => m.kind === 'recommended');
/** Everything else — the foot's "There are {n} more" counts THESE, never a hardcoded three. */
export const LATER_ROWS: readonly ModuleSpec[] = MODULES.filter(m => m.kind === 'later');

/** The rows this step draws, in order — the only keys a FINISH may write. */
export const STEP_ROWS: readonly ModuleSpec[] = [...FUNDAMENTAL_ROWS, ...RECOMMENDED_ROWS];

/**
 * The foot's facts: how many modules live in Admin Console › Modules only, and the first three names
 * the sentence says out loud ("— Marketplace, Government, Intelligence and others —").
 */
export function laterFoot(): { count: number; names: readonly string[] } {
    return { count: LATER_ROWS.length, names: LATER_ROWS.slice(0, 3).map(m => m.name) };
}

/** The org's `features` blob as the boot bundle carries it (`orgMeta.features`). */
export type FeaturesBlob = Record<string, { enabled?: boolean } | undefined> | undefined;

/**
 * What FINISH SETUP writes: `{ key: { enabled } }` for ONLY the rows whose draft differs from
 * the EFFECTIVE value (`moduleOn` — default-ON keys read absent-as-on). A row toggled and
 * toggled back is not a diff; a row the person never touched is not a diff; skipping the step
 * writes nothing at all. Never a bare boolean: the server's one-level merge would replace a
 * module's sibling flags.
 */
export function featuresPatch(
    features: FeaturesBlob,
    draft: Readonly<Record<string, boolean>>,
): Record<string, { enabled: boolean }> {
    const patch: Record<string, { enabled: boolean }> = {};
    for (const row of STEP_ROWS) {
        if (row.source !== 'features') continue;
        const wanted = draft[row.key];
        if (wanted === undefined) continue;
        if (wanted !== moduleOn(features, row.key)) patch[row.key] = { enabled: wanted };
    }
    return patch;
}
