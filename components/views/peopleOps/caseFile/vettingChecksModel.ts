/**
 * A vetting case's checks (v15's four, each with a comment), pure. The stored record (`vetting_data`, read with
 * hr:get_application_data) seeds them; Save progress sends only what changed since that read, with `base` (the stored
 * parts as read), and hr:update_application_data refuses a save over a value someone else changed since.
 */

export const VETTING_CHECKS = Object.freeze([
    { key: 'rsiProfile', label: 'RSI profile validation' },
    { key: 'orgHistory', label: 'Organisation history check' },
    { key: 'internalRecord', label: 'Internal conduct record' },
    { key: 'interview', label: 'Interview assessment' },
] as const);
export type VettingCheckKey = typeof VETTING_CHECKS[number]['key'];
export const CHECK_STATES = ['pending', 'clear', 'flagged'] as const;
export type CheckState = typeof CHECK_STATES[number];
export const CHECK_WORDS: Readonly<Record<CheckState, string>> = Object.freeze({ pending: 'Pending', clear: 'Clear', flagged: 'Flagged' });
/** A comment's bound on this screen (the store has none of its own; a long one already stored is shown whole). */
export const VETTING_COMMENT_MAX = 2000;

export interface VettingForm { checks: Record<VettingCheckKey, CheckState>; comments: Record<VettingCheckKey, string> }
/**
 * What the case read: the form as seeded (a change is a value that differs from it), the stored parts as they came, and the
 * level the case asks for (`requestedClearanceId`, the record's own; null when it names none).
 */
export interface VettingRead { shown: VettingForm; base: { checks: Record<string, unknown>; comments: Record<string, unknown> }; asked: number | null }
export interface VettingChanges { checks?: Record<string, CheckState>; comments?: Record<string, string> }

const isPlainRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isCheckState = (v: unknown): v is CheckState => (CHECK_STATES as readonly unknown[]).includes(v);

/** The stored record landed: each check its stored state (pending when none or unknown), each comment its stored words. */
export function landVettingRecord(stored: unknown): VettingRead {
    const record = isPlainRecord(stored) ? stored : {};
    const checks = isPlainRecord(record.checks) ? record.checks : {};
    const comments = isPlainRecord(record.comments) ? record.comments : {};
    const form = {
        checks: Object.fromEntries(VETTING_CHECKS.map(({ key }) => [key, isCheckState(checks[key]) ? checks[key] : 'pending'])),
        comments: Object.fromEntries(VETTING_CHECKS.map(({ key }) => [key, typeof comments[key] === 'string' ? comments[key] : ''])),
    } as VettingForm;
    const asked = record.requestedClearanceId;
    return {
        shown: form, base: { checks: { ...checks }, comments: { ...comments } },
        asked: typeof asked === 'number' && Number.isInteger(asked) && asked > 0 ? asked : null,
    };
}

/** How many of the four checks have a state (clear or flagged): "3 of 4 done". */
export const checksDone = (form: VettingForm): number => VETTING_CHECKS.filter(({ key }) => form.checks[key] !== 'pending').length;

/** What changed since the read, part by part; null when nothing did (a save then sends nothing). */
export function vettingChanges(read: VettingForm, now: VettingForm): VettingChanges | null {
    const checks: Record<string, CheckState> = {};
    const comments: Record<string, string> = {};
    for (const { key } of VETTING_CHECKS) {
        if (now.checks[key] !== read.checks[key]) checks[key] = now.checks[key];
        if (now.comments[key] !== read.comments[key]) comments[key] = now.comments[key];
    }
    const out: VettingChanges = {};
    if (Object.keys(checks).length > 0) out.checks = checks;
    if (Object.keys(comments).length > 0) out.comments = comments;
    return out.checks || out.comments ? out : null;
}

/** After a save landed: what was saved is what this case read, so the next save compares against it. */
export function vettingAfterSave(read: VettingRead, sent: VettingChanges): VettingRead {
    return {
        shown: { checks: { ...read.shown.checks, ...sent.checks }, comments: { ...read.shown.comments, ...sent.comments } },
        base: { checks: { ...read.base.checks, ...sent.checks }, comments: { ...read.base.comments, ...sent.comments } },
        asked: read.asked,
    };
}
