import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useData } from '../../../contexts/DataContext';
import { useNotification } from '../../../contexts/NotificationContext';
import type { IntelIndexRowLite, IntelWatchBoard } from '../../../lib/intelReads';
import { Pager, Panel, useCursorPages } from '../../shared/ui';
import IntelSubjectChip from './IntelSubjectChip';
import { KIND_WORD, landWatchBoard } from './intelScreensModel';
import { readIntel } from './intelClient';
import { IntelUnavailable } from './intelStates';
import { cx } from '../../shared/ui/surface/cx';
import { HUB_CARD_FILL, HubEmpty } from './hub/HubPanels';

/**
 * The reader's own watchlist (1b's right column): the subjects they pinned, each with its one word and the peek, newest pin
 * first. It lists the reader's own pins and nothing else, so a pinned subject they can no longer see anything about is simply
 * not here. Every pin is reachable: page 1 is the board's own read, and Older reads the pins before the last one read
 * (`intel_watch_board&before=`). The peek carries Watch: here every row is watched, so it reads Stop watching, and Watch
 * again until the board is read again (`intel:unwatch` / `intel:watch`, the reader's own pin, intel:view).
 */
function WatchRow({ row, onOpen }: { row: IntelIndexRowLite; onOpen: (id: string) => void }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [watching, setWatching] = useState(true);
    const [busy, setBusy] = useState(false);
    const toggle = async () => {
        if (busy) return;
        setBusy(true);
        try {
            await rpcAction(watching ? 'intel:unwatch' : 'intel:watch', { subjectId: row.id });
            setWatching(!watching);
        } catch {
            addToast(watching ? "Couldn't stop watching" : "Couldn't watch this subject", <i className="fa-solid fa-triangle-exclamation" />, '', { variant: 'error' });
        } finally {
            setBusy(false);
        }
    };
    const actions = [{ key: 'watch', label: watching ? 'Stop watching' : 'Watch', icon: 'fa-thumbtack', onSelect: () => void toggle() }];
    return (
        <li className="border-b border-line-2 px-4 py-2.5 last:border-b-0 md:px-5" data-watching={watching ? '' : undefined}>
            <IntelSubjectChip subject={{ id: row.id, handle: row.handle, kind: row.kind, standing: row.word, meta: KIND_WORD[row.kind] }} density="row" actions={actions} onOpen={onOpen} />
        </li>
    );
}

/** The board's first page, then the reader's older pins a page at a time (the board's read again with `before`). */
export default function WatchList({ first, onOpen, head, headId }: { first: IntelWatchBoard; onOpen: (id: string) => void; head?: React.ReactNode; headId?: string }) {
    const load = useCallback(async (cursor: string | null) => {
        if (cursor === null) return { rows: first.watching, next: first.next ?? null };
        const older = landWatchBoard(await readIntel(`intel_watch_board&before=${encodeURIComponent(cursor)}`));
        if (!older) throw new Error('bad watch page');
        return { rows: older.watching, next: older.next ?? null };
    }, [first]);
    // One stack for the reader's pins (a stable key): a board read again (a pin, a realtime tick) lands page 1 IN PLACE
    // through refresh(), and a later page is left where it is (the kit's rule); page 1 lands the newest board read when the
    // reader comes back to it.
    const pages = useCursorPages<IntelIndexRowLite, string>(load, 'watchlist');
    const landedRef = useRef(first);
    const { page, status, refresh } = pages;
    useEffect(() => {
        if (page !== 1 || status === 'loading' || Object.is(landedRef.current, first)) return;
        landedRef.current = first;
        refresh();
    }, [first, page, status, refresh]);
    const rows = pages.page === 1 && pages.status === 'loading' && pages.rows.length === 0 ? first.watching : pages.rows;
    const paged = pages.hasOlder || pages.page > 1 || (pages.status === 'loading' && first.next !== null);
    return (
        <>
            {/* The board's row stretches the card to its partner's height; an empty one keeps its note in the middle. */}
            <Panel as={head ? 'section' : 'div'} padding="none" className={HUB_CARD_FILL} {...(head && headId ? { 'aria-labelledby': headId } : {})}>
                {head}
                {rows.length === 0 && pages.page === 1 && !paged && (
                    <div className={cx('flex flex-1 flex-col', head != null && 'border-t border-line-2')}>
                        <HubEmpty words="You are not watching anyone. Watch a subject from its file to keep it here." testId="watchlist-empty" />
                    </div>
                )}
                {rows.length === 0 && (pages.page > 1 || paged) && pages.status !== 'error' && (
                    <div className={cx('flex flex-1 flex-col', head != null && 'border-t border-line-2')}>
                        <HubEmpty words="No pin on this page is one you can still open." testId="watchlist-page-empty" />
                    </div>
                )}
                {rows.length > 0 && (
                    <ul key={pages.page} aria-label="Subjects you watch" className={cx('sf-stagger flex flex-col', head != null && 'border-t border-line-2')} data-testid="watchlist">
                        {rows.map((r) => <WatchRow key={r.id} row={r} onOpen={onOpen} />)}
                    </ul>
                )}
                {pages.status === 'error' && <IntelUnavailable what="your older pins" onRetry={pages.retry} className="px-4 py-2.5 md:px-5" testId="watchlist-unavailable" />}
            </Panel>
            {paged && pages.status !== 'error' && (
                <Pager
                    page={pages.page}
                    pages={null}
                    hasNext={pages.hasOlder}
                    busy={pages.status === 'loading'}
                    noun="pins"
                    nounOne="pin"
                    order="newest first"
                    words="time"
                    onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                    label="Watchlist pages"
                />
            )}
        </>
    );
}
