import type { WikiPathStep, WikiPathView } from '../../../../types';

/**
 * The onboarding path's words and figure. Pure, so the frame and its test read one rule. Every figure here is over
 * `path.steps` alone: the steps THIS reader may read, as the server sends them (lib/db/wikiPaths.ts). A step they may not
 * read is no step for them: it is never named, counted or placed here; the body below shows its withheld link where it
 * sits, as every body does.
 */

const minutesWords = (n: number): string => `${n} ${n === 1 ? 'minute' : 'minutes'}`;

/** The step the path lights: the first not done, while the member has not marked the path complete. */
export function nextStepOf(path: WikiPathView): WikiPathStep | null {
    if (path.complete) return null;
    return path.steps.find((s) => !s.done) ?? null;
}

/** The dial: steps ticked of the steps there are; a path the member marked complete is full, whatever was ticked. */
export function pathDial(path: WikiPathView): { value: number; max: number; label: string; centre: string | null } {
    const total = path.steps.length;
    const done = path.steps.filter((s) => s.done).length;
    if (path.complete) return { value: 1, max: 1, label: 'Path complete', centre: null };
    return { value: done, max: total, label: `${done} of ${total} ${total === 1 ? 'step' : 'steps'} done`, centre: `${done}/${total}` };
}

/** The head's one line: where the member is, and what the next step costs. */
export function pathHeadline(path: WikiPathView): string {
    const total = path.steps.length;
    if (path.complete) return 'Path complete.';
    if (total === 0) return 'There are no steps on this path for you yet.';
    const done = path.steps.filter((s) => s.done).length;
    const next = nextStepOf(path);
    if (!next) return 'Every step done. Mark the path complete when you are ready.';
    const cost = `takes ${minutesWords(next.minutes)}`;
    if (done === 0) return `Start with the first step. It ${cost}.`;
    if (done * 2 === total) return `Halfway. Next up ${cost}.`;
    return `${done} of ${total} done. Next up ${cost}.`;
}

/** The foot's total: every step's minutes, done or not ("15 minutes, total."). */
export function pathTotalWords(path: WikiPathView): string {
    return `${minutesWords(path.steps.reduce((n, s) => n + s.minutes, 0))}, total.`;
}

/** A step's minutes on its row ("4 min"). */
export const stepMinutesWords = (n: number): string => `${n} min`;
