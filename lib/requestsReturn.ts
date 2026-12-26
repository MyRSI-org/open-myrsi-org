/**
 * Service requests' way back to the list: the request the list itself opened (Open request, Accept) and where the reader
 * was. The next time the list mounts on that request (the record's back link, the sidebar) it lands there once. A request
 * opened from anywhere else (the bell, a link) is only marked on the list.
 *
 * Kept out of the list so the address layer (AddressableRecords) can say when history is replayed onto it: every list entry
 * already carries its own tab (a tab switch is a history step), so Back, Forward or a jump of several entries lands on the
 * tab the entry names, never on the remembered one, and never rewrites that entry. Imports nothing (the browser program).
 */
export type ReturnTo = { readonly id: string; readonly tab: string; readonly page: number; readonly replayed?: true };

let openedFromList: ReturnTo | null = null;

export const rememberReturn = (to: ReturnTo | null): void => { openedFromList = to; };

export const pendingReturn = (): ReturnTo | null => openedFromList;

/** History replayed onto the list (a Back or Forward the address layer applies): the remembered place stands only on its own tab. */
export const replayReturn = (): void => {
    if (openedFromList !== null) openedFromList = { ...openedFromList, replayed: true };
};
