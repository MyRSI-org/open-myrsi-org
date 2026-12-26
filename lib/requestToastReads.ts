/**
 * The staff request toast (components/utility/NotificationListener.tsx) reads a request's move off this tab's own read of the
 * request, by its id or in the requests list that carries it, never off the relay, which names the request alone (security
 * stage 3, question 2), and never off any change to the list, which this tab's own paint makes too. What the tab tells it besides the relay, as window events, and the one order
 * the relay and a read are compared in. Imports nothing, so the contexts and the listener share it without a cycle.
 */

/** A by-id read of a request landed in this tab's slice (DataContext). */
export const REQUEST_ROW_READ_EVENT = 'app:request-row-read';
/** This tab sent an act on a request (RequestsContext): what that act moves is this tab's own news, never a toast. */
export const REQUEST_ACT_EVENT = 'app:request-act';

export interface RequestRowRead {
    requestId: string;
    /** Where the read began, in requestReadOrder's order. */
    began: number;
    /** The request as this viewer reads it now; null when it has left this viewer's slice. */
    status: string | null;
    clientId: number | null;
    /** The request's service type as this viewer reads it (the new-request toast's words); absent or null when unread. */
    serviceType?: string | null;
}

/** The requests list landed in this tab's slice (DataContext): it carries the move of each request in it, as a by-id read does. */
export const REQUEST_LIST_READ_EVENT = 'app:request-list-read';

export interface RequestListRead {
    /** Where the list read began, in requestReadOrder's order. */
    began: number;
    /** The requests the list carried, as this viewer reads them. One it does not carry (a cut window) settles nothing. */
    rows: Array<{ id: string; status: string; clientId: number | null; serviceType?: string | null }>;
}

let last = 0;
/** The next place in one order for this tab's relays and request reads: a read that began after a relay came carries its move. */
export const requestReadOrder = (): number => (last += 1);
