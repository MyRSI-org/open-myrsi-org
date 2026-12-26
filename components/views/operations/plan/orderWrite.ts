/**
 * Where an edit of the order goes. Every order editor saves through `useOrderWrite`, so the shell's "This one | The series"
 * switch decides once what a save reaches: this operation alone (operation:update, which detaches an instance whose brief it
 * changes), or the series (operation:update_series, compared on its rev). No editor knows which. Outside the shell it is
 * operation:update, as it always was.
 */
import { createContext, use, useCallback } from 'react';
import { useOperations } from '../../../../contexts/OperationsContext';

export type OrderScope = 'one' | 'series';

export interface OrderWrite {
    scope: OrderScope;
    write: (updates: Record<string, unknown>) => Promise<unknown>;
    /** What a save here reaches, said on the editor's dialog while the operation follows a series. */
    note?: string;
}

/**
 * What a save's answer says Discord could not be kept in step with (operation:update's `discordChannelFailed`: the op channel was not
 * renamed, or not taken away when the operation was made PIN; `discordPostsKept`: a coding edit could not take the comms log or the
 * starting post off Discord; `discordAnnouncementKept`: the announcement could not be rendered again), or null. Said under the save,
 * beside Saved.
 */
export function discordSaveWordsOf(answer: unknown, only?: 'channel' | 'posts'): string | null {
    if (!answer || typeof answer !== 'object') return null;
    const said = (key: 'discordChannelFailed' | 'discordPostsKept' | 'discordAnnouncementKept'): string | null => {
        const words = (answer as Record<string, unknown>)[key];
        return typeof words === 'string' && words.trim() !== '' ? words.trim() : null;
    };
    // `channel`: the op channel's words alone; `posts`: the rest (each save's own).
    const words = [
        only === 'posts' ? null : said('discordChannelFailed'),
        only === 'channel' ? null : said('discordPostsKept'),
        only === 'channel' ? null : said('discordAnnouncementKept'),
    ].filter((w): w is string => w !== null);
    return words.length > 0 ? words.join(' ') : null;
}

/**
 * A clearance or marker raise takes off the roster whoever no longer meets it; its save answers how many (`rosterDropWords`,
 * operation:update and operation:update_series alike), said under the save beside Saved. Null when none.
 */
export function rosterSaveWordsOf(answer: unknown): string | null {
    if (!answer || typeof answer !== 'object') return null;
    const words = (answer as Record<string, unknown>).rosterDropWords;
    return typeof words === 'string' && words.trim() !== '' ? words.trim() : null;
}

const OrderWriteContext = createContext<OrderWrite | null>(null);
export const OrderWriteProvider = OrderWriteContext.Provider;

/** Only what a save would reach, for an editor whose caller does the saving (the details dialog). */
export function useOrderScope(): Pick<OrderWrite, 'scope' | 'note'> {
    return use(OrderWriteContext) ?? { scope: 'one' };
}

export function useOrderWrite(operationId: string): OrderWrite {
    const { updateOperationDetails } = useOperations();
    const given = use(OrderWriteContext);
    const write = useCallback((updates: Record<string, unknown>) => updateOperationDetails(operationId, updates), [updateOperationDetails, operationId]);
    return given ?? { scope: 'one', write };
}

// The rail's EDIT opens the next instance with the switch on The series. One press's landing: the address has no word for a switch.
let seriesEditLanding: string | null = null;

export function landOnSeriesEdit(operationId: string): void {
    seriesEditLanding = operationId;
}
/** Read without clearing (a state initialiser may run twice); the shell clears it once mounted. */
export const peekSeriesEdit = (operationId: string): boolean => seriesEditLanding === operationId;
export function clearSeriesEdit(operationId: string): void {
    if (seriesEditLanding === operationId) seriesEditLanding = null;
}
