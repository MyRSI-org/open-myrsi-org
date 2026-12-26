import React, { useEffect, useState } from 'react';
import MemberChip from '../../../shared/ui/surface/MemberChip';

/**
 * "Also editing:". While a page's editor is open it stamps the member's claim every 30 seconds (`wiki:edit_heartbeat`) and
 * draws who else the server answers: only members who may edit AND read the page (the server's rule), as member chips.
 * Nothing is broadcast; closing the editor ends the claim (`wiki:end_edit`). With nobody else there it draws nothing; a
 * heartbeat that failed says so, never an empty room.
 */
export const WIKI_HEARTBEAT_MS = 30_000;

export interface WikiPresenceRowProps {
    pageId: string;
    /** The dispatcher's call (DataContext `rpcAction`). */
    call: (action: string, payload: Record<string, unknown>) => Promise<unknown>;
}

const editorIdsOf = (answer: unknown): number[] | null => {
    const ids = answer && typeof answer === 'object' ? (answer as { editorIds?: unknown }).editorIds : null;
    return Array.isArray(ids) ? ids.filter((n): n is number => Number.isSafeInteger(n)) : null;
};

export default function WikiPresenceRow({ pageId, call }: WikiPresenceRowProps) {
    const [state, setState] = useState<{ pageId: string; ids: number[] | 'failed' } | null>(null);

    useEffect(() => {
        let live = true;
        const beat = () => {
            if (typeof document !== 'undefined' && document.hidden) return;
            call('wiki:edit_heartbeat', { pageId }).then(
                (answer) => { if (live) setState({ pageId, ids: editorIdsOf(answer) ?? 'failed' }); },
                () => { if (live) setState({ pageId, ids: 'failed' }); },
            );
        };
        beat();
        const timer = setInterval(beat, WIKI_HEARTBEAT_MS);
        return () => {
            live = false;
            clearInterval(timer);
            call('wiki:end_edit', { pageId }).catch(() => { /* the claim lapses on its own within 90 seconds */ });
        };
    }, [pageId, call]);

    const ids = state && state.pageId === pageId ? state.ids : null;
    if (ids === null || (Array.isArray(ids) && ids.length === 0)) return null;
    if (ids === 'failed') {
        return <p className="m-0 text-[12px] text-mute" data-wiki-presence="failed">Couldn&apos;t check who else is editing.</p>;
    }
    return (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-ink-2" data-wiki-presence="editors" role="status">
            <span className="text-mute">Also editing:</span>
            {ids.map((id) => <MemberChip key={id} userId={id} density="inline" />)}
        </div>
    );
}
