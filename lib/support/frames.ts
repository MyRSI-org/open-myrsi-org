// The picture's words and the shape a report's picture reads in. Import-free and shared: the server writes these
// (lib/db/support/frames.ts, file.ts, api/orgUpload.ts) and the browser lands them, so the two never drift.

/** A signed picture URL lives this long: the reporter's and a triage holder's alike. */
export const FRAME_URL_TTL_SECONDS = 15 * 60;
/** A picture is deleted this long after its report closes; the words stay. */
export const FRAME_KEEP_DAYS = 90;

export const FRAME_WORDS = {
    /** Filing or uploading: the report went, the picture did not. A full space never refuses a report. */
    capFull: "Sent without the picture: your org's space for pictures is full.",
    uploadLimit: "Sent without the picture: you've sent five pictures in the last hour.",
    tooLarge: 'Sent without the picture: it was too large.',
    notFound: "Sent without the picture: it couldn't be found.",
    alreadySent: 'Sent without the picture: it already went with another report.',
    unchecked: "Sent without the picture: it couldn't be checked.",
    noScreen: 'Sent without the picture: a picture goes only with its screen line.',
    witness: 'Added to the report you just sent, without this picture.',
    /** Reading a report. */
    withheld: "The picture is from a screen you can't open.",
    ownScreen: 'Only the reporter sees this picture: that screen shows each member their own.',
    /** The reach rule: the reader does not hold every permission, the clearance and every marker the reporter held. */
    reach: 'Only the reporter sees this picture.',
    gone: 'The picture was deleted 90 days after the report closed.',
    unavailable: "Couldn't load the picture.",
} as const;

/** A report's picture as its reader may see it: the picture itself (a 15-minute URL), or the words for why not. */
export type ReportFrameView =
    | { state: 'shown'; url: string }
    | { state: 'withheld' | 'gone' | 'unavailable'; words: string };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A picture off the wire: null for none, undefined when it does not fit. A URL only over http(s). */
export function landReportFrame(v: unknown): ReportFrameView | null | undefined {
    if (v === null || v === undefined) return null;
    if (!isObj(v)) return undefined;
    if (v.state === 'shown') return typeof v.url === 'string' && /^https?:\/\//i.test(v.url) ? { state: 'shown', url: v.url } : undefined;
    if ((v.state === 'withheld' || v.state === 'gone' || v.state === 'unavailable') && typeof v.words === 'string') return { state: v.state, words: v.words };
    return undefined;
}
