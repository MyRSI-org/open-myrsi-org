/** The Academy kit's pure measures (TwoTrackBar, VerdictCell). No React, so each rule is tested on its own. */

/** A count as the kit reads it: a whole number from 0, else nothing to count. */
const whole = (n: unknown): number | null => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : null);

/**
 * A track's share of its bar: what is done over what there is, clamped to it, and NEVER rounded up: 199 of 200 is 99.5%,
 * never a full bar, and a completed enrolment's lessons are drawn as ticked, never forced to 100%. Null when there is
 * nothing to count (no total, or a total of 0), so no bar claims a share it cannot vouch for.
 */
export function trackShare(done: number, total: number): number | null {
    const t = whole(total);
    const d = whole(done);
    if (t === null || t === 0 || d === null) return null;
    return Math.min(d, t) / t;
}

const of = (done: number, total: number, one: string, many: string, verb: string): string =>
    `${Math.min(done, total).toLocaleString('en-GB')} of ${total.toLocaleString('en-GB')} ${total === 1 ? one : many} ${verb}`;

/** The Read track's words, with the verb that says whose claim it is (13a): "9 of 14 lessons ticked"; no lessons says so. */
export function readTrackWords(done: number, total: number): string {
    const t = whole(total);
    const d = whole(done);
    if (t === null || d === null) return 'Not counted';
    return t === 0 ? 'No lessons' : of(d, t, 'lesson', 'lessons', 'ticked');
}

/** The Judged track's words, its verb kept (13a): "1 of 3 competencies judged"; a course with none to judge says so. */
export function judgedTrackWords(done: number, total: number): string {
    const t = whole(total);
    const d = whole(done);
    if (t === null || d === null) return 'Not counted';
    return t === 0 ? 'Nothing to judge' : of(d, t, 'competency', 'competencies', 'judged');
}

/** A verdict note as it is sent: trimmed; null when nothing is left. */
export function verdictNoteOf(raw: string | null | undefined): string | null {
    const t = (raw ?? '').trim();
    return t.length > 0 ? t : null;
}
