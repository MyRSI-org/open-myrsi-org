import type { QmIssuance, QRecord, QRecordCursor } from '../../../../types';
import { REALTIME_RECONNECTED_EVENT } from '../../../../contexts/DataCoreContext';
import type { CursorPages } from '../../../shared/ui';
import { useRecordPages } from '../../../shared/recordPages';
import { useRead, useWindowSignals, type ReadState } from '../../logistics/useRead';
import { fetchRecord } from '../qmReads';

/** The relays a Q-Record re-reads on: the quartermasters' kit relay, a reconnect, and (your own record) your notices. */
export const QRECORD_SIGNALS = ['app:realtime:qm-armory-refresh', REALTIME_RECONNECTED_EVENT, 'app:realtime:notification-update'] as const;
/** Another member's record: the viewer's own notices say nothing about it. */
const QRECORD_STAFF_SIGNALS = ['app:realtime:qm-armory-refresh', REALTIME_RECONNECTED_EVENT] as const;

export interface QRecordState {
    state: ReadState<QRecord>;
    reload: () => void;
    /** The history on the kit Pager: page 1 is the record's first page, Older reads the next on the keyset. */
    history: CursorPages<QmIssuance>;
}

/**
 * One member's Q-Record (`qm_record`): the first page, re-read on the kit relays, and older history a page at a time on the
 * kit Pager (keyset; `next` null only when the history is complete). A new first page starts the pages again from it (the
 * older ones may have moved).
 *
 * The read keeps its last answer while a new one runs, so a record for another member (the one on screen before the
 * holder changed) is loading here, never drawn, and no act on it can reach the wrong member.
 */
export function useQRecord(memberId: number | null, enabled: boolean, rev = 0, self = false): QRecordState {
    const read = useRead(() => fetchRecord(memberId as number), enabled && memberId !== null, `${memberId}:${rev}`);
    useWindowSignals(read.reload, self ? QRECORD_SIGNALS : QRECORD_STAFF_SIGNALS);
    const state: ReadState<QRecord> = read.state.status === 'ok' && read.state.data.subject.id !== memberId ? { status: 'loading' } : read.state;
    const at = state.status === 'ok' ? state.at : null;
    const first = state.status === 'ok' && state.data.history.state === 'ok' ? state.data.history.data : null;
    const history = useRecordPages<QmIssuance, QRecordCursor>(first, async (cursor) => {
        if (memberId === null) throw new Error('qm_record: no member');
        const page = await fetchRecord(memberId, cursor);
        if (page.history.state !== 'ok') throw new Error('qm_record: the older history was not read');
        return page.history.data;
    }, at);
    return { state, reload: read.reload, history };
}
