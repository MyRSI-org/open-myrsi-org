import { useEffect, useRef, useState } from 'react';
import { DIAGRAM_PRESENCE_BEAT_MS } from '../../../../lib/fleet/diagrams';

/**
 * Who else has this diagram open: while the canvas is open AND visible it stamps the member's claim on open, every 30
 * seconds and on coming back into view; nothing while the tab is hidden; `diagram_end_edit` on leaving. The chips are the
 * server's answer (`editorIds`) and nothing else; a beat that failed is said, never an empty room. `on` false (a reader
 * without fleet:manage, whose beat the server refuses) beats nothing at all.
 */
export type DiagramEditors = number[] | 'failed' | null;

const idsOf = (answer: unknown): number[] | null => {
    const ids = answer && typeof answer === 'object' ? (answer as { editorIds?: unknown }).editorIds : null;
    return Array.isArray(ids) ? ids.filter((n): n is number => Number.isSafeInteger(n) && n > 0) : null;
};

export function useDiagramPresence(diagramId: string, on: boolean, call: (action: string, payload: Record<string, unknown>) => Promise<unknown>): DiagramEditors {
    const [state, setState] = useState<{ diagramId: string; ids: number[] | 'failed' } | null>(null);
    // The dispatcher's call, kept aside: the beat follows the diagram and the switch, never a new function identity.
    const callRef = useRef(call);
    useEffect(() => { callRef.current = call; });

    useEffect(() => {
        if (!on) return undefined;
        let live = true;
        const beat = () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            Promise.resolve().then(() => callRef.current('fleet:diagram_heartbeat', { diagramId })).then(
                (answer) => { if (live) setState({ diagramId, ids: idsOf(answer) ?? 'failed' }); },
                () => { if (live) setState({ diagramId, ids: 'failed' }); },
            );
        };
        beat();
        const timer = setInterval(beat, DIAGRAM_PRESENCE_BEAT_MS);
        const seen = () => { if (document.visibilityState === 'visible') beat(); };
        document.addEventListener('visibilitychange', seen);
        return () => {
            live = false;
            clearInterval(timer);
            document.removeEventListener('visibilitychange', seen);
            Promise.resolve().then(() => callRef.current('fleet:diagram_end_edit', { diagramId })).catch(() => { /* the claim lapses on its own within 90 seconds */ });
        };
    }, [diagramId, on]);

    return on && state && state.diagramId === diagramId ? state.ids : null;
}
