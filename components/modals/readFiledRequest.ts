import apiService from '../../services/apiService';
import type { HydratedServiceRequest } from '../../types';

/**
 * A new request's own row, read back through the gated by-id read the address bar opens a request with (`request_detail`,
 * the same row scope as the list): the row the server holds, never one made up in the browser. Null when the read failed or
 * answered with anything but that row; the caller then says the request was sent and where to find it.
 */
export async function readFiledRequest(id: unknown): Promise<HydratedServiceRequest | null> {
    if (typeof id !== 'string' || id === '') return null;
    try {
        const row: unknown = await apiService.getServiceRequest(id);
        return row && typeof row === 'object' && (row as { id?: unknown }).id === id ? (row as HydratedServiceRequest) : null;
    } catch {
        return null;
    }
}

/** What a create says when its request was filed but its row could not be read back: the result is off this screen. */
export const FILED_UNREAD_TITLE = 'Request sent';
export const FILED_UNREAD_WORDS = 'See it under Service requests.';
