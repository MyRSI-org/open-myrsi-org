// The screens a house rule can be pinned to, and the save path's check of the three wiki fields (Show this in Help, Pin
// it to a screen, the answers it sits under). Browser (the page settings) and server (lib/db/wiki.ts updateWikiPage) read
// the same list, so a screen the picker offers is one the server takes.
import { ALL_NAV_ITEMS, OFF_SIDEBAR_PLACES, labelForView } from '../navManifest.js';
import { HELP_ANSWER_ENTRIES, isHelpAnswerId } from './answerIds.js';
import { HOUSE_RULE_ANSWERS_MAX, isHelpScreenKey } from './houseRules.js';

/**
 * The screens Help here is never drawn on, so a rule pinned there would show nowhere: Help itself (HelpPanel draws nothing on
 * it) and the Admin console (full screen with its own bar: DashboardApp mounts no panel in console mode).
 */
export const NO_HELP_HERE_SCREENS: readonly string[] = Object.freeze(['help', 'admin']);

/** A member's screens: every sidebar place, the places off it, and every screen an answer names; each once, in that order. */
export const HOUSE_RULE_SCREENS: readonly string[] = Object.freeze([...new Set([
    ...ALL_NAV_ITEMS.map((i) => i.view),
    ...OFF_SIDEBAR_PLACES.map((i) => i.view),
    ...HELP_ANSWER_ENTRIES.flatMap((a) => a.screens),
])].filter((v) => isHelpScreenKey(v) && !NO_HELP_HERE_SCREENS.includes(v)));

const KNOWN = new Set(HOUSE_RULE_SCREENS);
export const isHouseRuleScreen = (v: unknown): v is string => typeof v === 'string' && KNOWN.has(v);

/** The picker's words for a screen. */
/** The screen's name as its owner's nav says it: a member's, else a Client's own (My account), never the raw key. */
export const houseRuleScreenLabel = (view: string): string => labelForView(view) ?? labelForView(view, true) ?? view;

/** The answers a rule pinned to `screen` can sit under (the ones that screen's panel lists). */
export const answersOnScreen = (screen: string): string[] => HELP_ANSWER_ENTRIES.filter((a) => a.screens.includes(screen)).map((a) => a.id);

export const HOUSE_RULE_WORDS = Object.freeze({
    noScreen: 'Choose the screen this rule is pinned to.',
    badScreen: 'A house rule is pinned to a screen the app knows.',
    badAnswers: `A house rule sits under at most ${HOUSE_RULE_ANSWERS_MAX} of that screen's answers.`,
});

export interface HouseRuleFields {
    show_in_help: boolean;
    help_screen: string | null;
    help_answers: string[];
}

/**
 * The three fields a save writes, only when any was sent (all three together, never a spread of the payload), else null.
 * Shown in Help needs a screen; the answers are that screen's, each once, at most five. Anything else is refused in words.
 */
export function houseRuleFieldsOf(payload: { showInHelp?: unknown; helpScreen?: unknown; helpAnswers?: unknown }): HouseRuleFields | null {
    if (payload.showInHelp === undefined && payload.helpScreen === undefined && payload.helpAnswers === undefined) return null;
    if (typeof payload.showInHelp !== 'boolean') throw new Error(HOUSE_RULE_WORDS.noScreen);
    const screen = payload.helpScreen === null || payload.helpScreen === '' || payload.helpScreen === undefined ? null : payload.helpScreen;
    if (screen !== null && !isHouseRuleScreen(screen)) {
        if (payload.showInHelp) throw new Error(HOUSE_RULE_WORDS.badScreen);
        // Taken out of Help while pinned to a screen this build no longer offers: the stale pin and its answers go with it,
        // never a refusal that keeps the page in Help.
        return { show_in_help: false, help_screen: null, help_answers: [] };
    }
    if (payload.showInHelp && screen === null) throw new Error(HOUSE_RULE_WORDS.noScreen);
    const raw = payload.helpAnswers ?? [];
    if (!Array.isArray(raw) || raw.length > HOUSE_RULE_ANSWERS_MAX || !raw.every(isHelpAnswerId)) throw new Error(HOUSE_RULE_WORDS.badAnswers);
    const answers = [...new Set(raw as string[])];
    const here = screen === null ? [] : answersOnScreen(screen);
    if (answers.some((a) => !here.includes(a))) throw new Error(HOUSE_RULE_WORDS.badAnswers);
    return { show_in_help: payload.showInHelp, help_screen: screen, help_answers: answers };
}
