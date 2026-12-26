import type { CursorPages } from '../../../shared/ui';
import { useRecordPages } from '../../../shared/recordPages';

// A keyset list read page by page (the inbox's rows and messages, the org picker), on the kit Pager.

export type Paged<T> = CursorPages<T>;

/**
 * A keyset list: its first page from the read, then the next on the kit Pager (Older reads the page after the last row
 * shown, the same keyset read; Newer steps back to a page already held). It starts again when the read answers again.
 */
export function usePaged<T>(first: { items: T[]; next: string | null } | null, at: Date | null, fetchPage: (before: string) => Promise<{ items: T[]; next: string | null } | null>): Paged<T> {
    const firstPage = first ? { rows: first.items, next: first.next } : null;
    return useRecordPages<T, string>(firstPage, async (before) => {
        const page = await fetchPage(before);
        if (page === null) throw new Error('not a page');
        return { rows: page.items, next: page.next };
    }, at);
}
