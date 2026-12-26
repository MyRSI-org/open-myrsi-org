/**
 * People Ops' kit words, pure (no React, so the components' files export components only): the stage board's card age,
 * the seal band's reader count, and a withheld case's age.
 */

/** A stage card's wait in the shortest form: "3d"; a card that arrived today is "today". */
export const stageAgeWords = (days: number): string => (days <= 0 ? 'today' : `${Math.floor(days)}d`);

/** The seal band's access list: "1 person", "3 people". */
export const readersWords = (n: number): string => `${n.toLocaleString('en-GB')} ${n === 1 ? 'person' : 'people'}`;

/** A withheld case's age: "day 9"; one opened today is "today". Null for a value that is not a count of days. */
export function withheldAgeWords(days: unknown): string | null {
    if (typeof days !== 'number' || !Number.isFinite(days) || days < 0) return null;
    const whole = Math.floor(days);
    return whole === 0 ? 'today' : `day ${whole}`;
}
