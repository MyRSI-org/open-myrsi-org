/**
 * Whether the move being drawn is history replayed (a Back, a Forward, a jump of several entries) rather than a new move.
 * The address layer (components/layout/AddressableRecords.tsx) says so: it begins as a `popstate` arrives and ends once
 * that entry is settled (its navigation written back, or the entry put right when there was nothing to apply), so it holds
 * across exactly the commit that draws the entry. A module shell's scroller (`useScrollResetOn`) reads it there: a return
 * lands where the reader left the page, a new move opens it at its top. Imports nothing (the browser program).
 */
let replaying = false;

export const beginHistoryReplay = (): void => { replaying = true; };

export const endHistoryReplay = (): void => { replaying = false; };

export const isHistoryReplay = (): boolean => replaying;
