import { stripHtml } from './textSanitize.js';

/** A note as it was pressed: its words as the server files them, and how many of the author's own entries read the same at the press. */
export interface NotePress { words: string; before: number }

const reading = (own: ReadonlyArray<string | null | undefined>, words: string): number => own.filter((note) => note === words).length;

/**
 * The press of a note over the author's own entries as the request reads them (`own`). `drawn`: an earlier note's press still
 * painted on the request, which the served entries do not hold yet, so the same words sent twice are two entries.
 */
export function notePress(note: string, own: ReadonlyArray<string | null | undefined>, drawn?: NotePress | null): NotePress {
    const words = stripHtml(note, note.length);
    return { words, before: reading(own, words) + (drawn?.words === words ? 1 : 0) };
}

/** The served entries hold the note: one more of the author's own entries with those words than at the press. */
export const noteIsServed = (press: NotePress, own: ReadonlyArray<string | null | undefined>): boolean => reading(own, press.words) > press.before;
