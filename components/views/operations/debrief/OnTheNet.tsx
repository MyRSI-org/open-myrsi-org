import React from 'react';
import type { HydratedOperation } from '../../../../types';
import { useFormatDate } from '../../../../contexts/AuthContext';
import Pager from '../../../shared/ui/surface/Pager';
import { usePagedRows } from '../../../shared/ui/surface/usePagedRows';
import { LogLines } from '../dispatch/CommsLogLine';
import { ON_THE_NET_MAX } from '../../../../lib/commsLogShapes';
import { DebriefPanel, QuietLine } from './debriefParts';

/** Lines a page: an operation's record can run long, and the debrief never scrolls inside a card. */
export const ON_THE_NET_PAGE = 25;

/**
 * "On the net", the operation's comms record, copied from the log when it concluded and never swept, so it outlives the
 * log's 90 days. Oldest first, in the log's own grammar. The server sends it only to a reader in the host org (absent for an
 * ally's: nothing is drawn) and null when it could not be read. Voice is no attendance: Who flew stays the seats'.
 */
export default function OnTheNet({ operation, concluded }: { operation: HydratedOperation; concluded: boolean }) {
    const lines = operation.debrief?.onTheNet;
    // The record is copied when the operation concludes: a running one has none yet, which is not "nothing was logged".
    if (!concluded || lines === undefined) return null;
    return (
        <DebriefPanel icon="fa-tower-broadcast" title="Comms log" data-testid="debrief-on-the-net">
            {lines === null ? (
                <QuietLine icon="fa-circle-exclamation">Couldn&apos;t load the comms log</QuietLine>
            ) : lines.length === 0 ? (
                <QuietLine>No entries</QuietLine>
            ) : (
                <RecordLines lines={lines} cut={operation.debrief?.onTheNetCut === true} />
            )}
        </DebriefPanel>
    );
}

function RecordLines({ lines, cut }: { lines: NonNullable<NonNullable<HydratedOperation['debrief']>['onTheNet']>; cut: boolean }) {
    const fmt = useFormatDate();
    const paged = usePagedRows(lines, ON_THE_NET_PAGE);
    return (
        <div className="-mx-[21px] -mb-[19px] overflow-hidden border-t border-line-2">
            <LogLines lines={paged.rows} fmt={fmt} />
            {paged.pages > 1 && (
                <Pager docked page={paged.page} pages={paged.pages} total={paged.total} noun="lines" nounOne="line" order="Oldest first" onPage={paged.setPage} label="Comms log pages" />
            )}
            {cut && (
                <p className="border-t border-line-2 px-4 py-2.5 text-[12px] text-mute md:px-5" data-testid="debrief-on-the-net-cut">
                    Incomplete. Showing the first {ON_THE_NET_MAX.toLocaleString('en-GB')} lines.
                </p>
            )}
        </div>
    );
}
