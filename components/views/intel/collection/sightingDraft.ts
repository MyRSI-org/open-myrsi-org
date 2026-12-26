import type { FilePlace, SubjectPick } from '../file/subjectPick';

/**
 * What Collection's docked sighting card had typed when it left the screen unfiled, for the member who typed it: this tab's
 * memory only, never storage. Another member's card drops it; a filing clears it.
 */
export interface SightingDraft { owner: number | null; who: SubjectPick; what: string | null; line: string; place: FilePlace }

let held: SightingDraft | null = null;

/** The draft, only for the member who typed it. */
export const sightingDraftFor = (owner: number | null): SightingDraft | null => (held !== null && held.owner === owner ? held : null);

/** Keeps the card's draft (null: nothing typed, or filed). */
export function keepSightingDraft(draft: SightingDraft | null): void { held = draft; }

/** For the tests: no draft kept. */
export function forgetSightingDraft(): void { held = null; }
