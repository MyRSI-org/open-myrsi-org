import React, { useCallback, useEffect, useRef, useState } from 'react';
import apiService from '../../../../services/apiService';
import { MonoLabel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { grouped } from '../../../shared/ui/surface/filterKit';
import type { AwardsPendingRow } from '../../../../lib/awards';
import { useNow } from '../../../../hooks/useNow';
import { OPERATION_DETAIL_REFRESH_EVENT } from '../debrief/debriefClient';
import { pendingWords } from '../debrief/awardsModel';
import { FOCUS } from './LaneRow';

type PendingRead =
    | { status: 'loading' }
    | { status: 'unavailable' }
    | { status: 'ok'; rows: AwardsPendingRow[]; more: boolean };

/** A busy op raises its signal often: the rail asks again at most this often. */
const REREAD_MS = 5_000;

/** `ops_awards_pending`. A refresh that fails keeps what landed; a first read that fails says so, never an empty list. */
function useAwardsPending(): PendingRead {
    const [read, setRead] = useState<PendingRead>({ status: 'loading' });
    const seqRef = useRef(0);
    const fetchPending = useCallback(async () => {
        const mine = ++seqRef.current;
        try {
            const body = await apiService.getStateSubset('ops_awards_pending') as { rows?: unknown; more?: unknown } | null;
            if (mine !== seqRef.current) return;
            setRead(body && Array.isArray(body.rows)
                ? { status: 'ok', rows: body.rows as AwardsPendingRow[], more: body.more === true }
                : { status: 'unavailable' });
        } catch {
            if (mine !== seqRef.current) return;
            setRead((was) => (was.status === 'ok' ? was : { status: 'unavailable' }));
        }
    }, []);
    useEffect(() => {
        void (async () => { await fetchPending(); })();
        let timer: ReturnType<typeof setTimeout> | null = null;
        const soon = () => {
            if (timer === null) timer = setTimeout(() => { timer = null; void fetchPending(); }, REREAD_MS);
        };
        const onShow = () => { if (document.visibilityState === 'visible') void fetchPending(); };
        window.addEventListener(OPERATION_DETAIL_REFRESH_EVENT, soon);
        document.addEventListener('visibilitychange', onShow);
        return () => {
            if (timer !== null) clearTimeout(timer);
            window.removeEventListener(OPERATION_DETAIL_REFRESH_EVENT, soon);
            document.removeEventListener('visibilitychange', onShow);
            seqRef.current += 1;
        };
    }, [fetchPending]);
    return read;
}

/**
 * AWARDS PENDING: debriefs still open with nominations waiting, for a holder of the award permission (the rail draws it only
 * for them). Nothing waiting draws nothing; a read that failed says Unavailable, never 0.
 */
export default function AwardsPendingCard({ onReview }: { onReview: (operationId: string) => void }) {
    const read = useAwardsPending();
    const now = useNow(60_000).getTime();
    if (read.status === 'loading') return null;
    if (read.status === 'ok' && read.rows.length === 0) return null;
    const total = read.status === 'ok' ? read.rows.reduce((sum, r) => sum + r.nominations, 0) : null;
    return (
        <section className="rounded-[12px] border border-line bg-panel px-4 py-[15px]" aria-labelledby="awards-pending" data-testid="awards-pending">
            <div className="flex items-center gap-2">
                <i className="fa-solid fa-medal text-[11px] text-accent" aria-hidden="true" />
                <MonoLabel as="h2" id="awards-pending" size="sm" tone="accent" weight="bold" className="min-w-0 flex-1 tracking-[0.16em]">Awards pending</MonoLabel>
                {total !== null && (
                    <span className="rounded bg-accent px-1.5 py-1 font-mono text-[9px] font-bold leading-none tabular-nums text-on-accent" data-testid="awards-pending-count">
                        {grouped(total)}{read.status === 'ok' && read.more ? '+' : ''}
                    </span>
                )}
            </div>
            {read.status === 'unavailable' ? (
                <p className="mt-[11px] text-[11.5px] leading-[1.55] text-mute" data-testid="awards-pending-unavailable">Unavailable</p>
            ) : (
                <>
                    <ul className="mt-[11px] flex flex-col gap-3">
                        {read.rows.map((row) => (
                            <li key={row.operationId} data-testid="awards-pending-row">
                                <p className="text-[11.5px] leading-[1.55] text-mute text-pretty">{pendingWords(row, now)}</p>
                                <button
                                    type="button"
                                    onClick={() => onReview(row.operationId)}
                                    className={cx('mt-1.5 rounded-sm font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-accent hover:text-accent-hover max-sm:min-h-11', FOCUS)}
                                    aria-label={`Review nominations: ${row.name}`}
                                >
                                    Review nominations →
                                </button>
                            </li>
                        ))}
                    </ul>
                    <p className="mt-3 text-[11.5px] leading-[1.55] text-mute text-pretty">
                        {read.more ? 'More are waiting. ' : ''}Issue or drop them before the debrief locks.
                    </p>
                </>
            )}
        </section>
    );
}
