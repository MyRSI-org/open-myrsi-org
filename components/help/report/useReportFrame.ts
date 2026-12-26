import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FrameCounts, FrameRegion, FrameSnapshot } from '../../../lib/capture/frameClone';
import type { RosterPerson } from '../../../lib/capture/frameNets';
import type { PageOptions, RenderOptions } from '../../../lib/capture/drawFrame';
import { addStroke, type BrushRect, type FrameSize } from './frameBrush';

/**
 * The report's picture, from the moment the sheet opens to the blob it sends. The drawing code is a lazy chunk
 * (`lib/capture/drawFrame.ts`, with modern-screenshot): it is fetched here, when a sheet opens, never at boot.
 *
 * The page is copied once, as it was when the sheet opened (the sheet itself left out). The reveal draws the copy again; a
 * brush stroke shows at once over the preview and is baked in when the picture is drawn for sending.
 */
export interface FrameModule {
    snapshotPage: (o: PageOptions) => FrameSnapshot;
    renderFrame: (o: RenderOptions) => Promise<Blob>;
}

export const loadFrameModule = (): Promise<FrameModule> => import('../../../lib/capture/drawFrame');

export type FrameStatus = 'drawing' | 'ready' | 'failed';

export interface ReportFrame {
    status: FrameStatus;
    /** The preview: the picture as last drawn. */
    url: string | null;
    size: FrameSize | null;
    counts: FrameCounts | null;
    regions: readonly FrameRegion[];
    /** Whether there is anything the one reveal would show. */
    revealable: boolean;
    reveal: boolean;
    /** True while the picture is being drawn again for the reveal. */
    redrawing: boolean;
    brush: readonly BrushRect[];
    setReveal: (on: boolean) => void;
    stroke: (r: BrushRect) => void;
    /** The picture as it will be sent: drawn again first if the reveal or the brush moved since it was last drawn. */
    picture: () => Promise<Blob>;
}

export interface UseReportFrameOptions {
    enabled: boolean;
    view: string | null;
    roster: readonly RosterPerson[];
    revealIds: readonly number[];
    /** Every classified title the browser holds when the sheet opens (classifiedTitles.ts). */
    classified?: readonly string[];
    load?: () => Promise<FrameModule>;
}

const objectUrl = (blob: Blob): string | null => {
    try { return typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : null; } catch { return null; }
};
const revoke = (url: string | null) => {
    try { if (url && typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(url); } catch { /* gone */ }
};

interface Drawn { blob: Blob; reveal: boolean; strokes: number }

const NO_TITLES: readonly string[] = [];

/** The address now, or null where there is none (the page as opened is compared with it once the chunk is in). */
const addressNow = (): string | null => {
    try { return typeof window !== 'undefined' ? window.location.href : null; } catch { return null; }
};

export function useReportFrame({ enabled, view, roster, revealIds, classified = NO_TITLES, load = loadFrameModule }: UseReportFrameOptions): ReportFrame | null {
    const [status, setStatus] = useState<FrameStatus>('drawing');
    const [url, setUrl] = useState<string | null>(null);
    const [snapshot, setSnapshot] = useState<FrameSnapshot | null>(null);
    const [reveal, setRevealState] = useState(false);
    const [redrawing, setRedrawing] = useState(false);
    const [brush, setBrush] = useState<readonly BrushRect[]>([]);
    const modRef = useRef<FrameModule | null>(null);
    const drawnRef = useRef<Drawn | null>(null);
    const urlRef = useRef<string | null>(null);
    const liveRef = useRef(true);
    const revealRef = useRef(false);
    const brushRef = useRef<readonly BrushRect[]>([]);
    // The page as it was when the sheet opened: what the first render reads, never re-read.
    const first = useRef({ view, roster, revealIds, classified, load, address: addressNow() });
    // The view now. The copy is taken only once the lazy chunk is in: a Back, a Forward or a redirect in between would copy
    // another screen under the first one's key (its reach class and its record), so the picture is not drawn at all. Written
    // as the new screen commits (a layout effect), never after it: a passive effect can run a task later, and a chunk landing
    // in that gap would read the first view over the new screen's DOM.
    const viewNow = useRef(view);
    useLayoutEffect(() => { viewNow.current = view; }, [view]);

    const show = useCallback((d: Drawn) => {
        drawnRef.current = d;
        const next = objectUrl(d.blob);
        revoke(urlRef.current);
        urlRef.current = next;
        setUrl(next);
    }, []);

    useEffect(() => {
        liveRef.current = true;
        if (!enabled) return () => { liveRef.current = false; };
        const { view: v, roster: r, revealIds: ids, classified: titles, load: loadIt, address } = first.current;
        void (async () => {
            try {
                const mod = await loadIt();
                if (!liveRef.current) return;
                if (viewNow.current !== v || addressNow() !== address) {
                    setStatus('failed');
                    return;
                }
                const snap = mod.snapshotPage({ view: v, roster: r, revealIds: ids, classified: titles });
                modRef.current = mod;
                setSnapshot(snap);
                const blob = await mod.renderFrame({ snapshot: snap, reveal: false, brush: [] });
                if (!liveRef.current) return;
                show({ blob, reveal: false, strokes: 0 });
                setStatus('ready');
            } catch {
                if (liveRef.current) setStatus('failed');
            }
        })();
        return () => {
            liveRef.current = false;
            revoke(urlRef.current);
            urlRef.current = null;
        };
    }, [enabled, show]);

    const draw = useCallback(async (): Promise<Blob> => {
        const mod = modRef.current;
        if (!mod || !snapshot) throw new Error('The picture is not drawn.');
        const want = { reveal: revealRef.current, strokes: brushRef.current.length };
        const had = drawnRef.current;
        if (had && had.reveal === want.reveal && had.strokes === want.strokes) return had.blob;
        const blob = await mod.renderFrame({ snapshot, reveal: want.reveal, brush: brushRef.current });
        if (liveRef.current) show({ blob, ...want });
        return blob;
    }, [snapshot, show]);

    const setReveal = useCallback((on: boolean) => {
        revealRef.current = on;
        setRevealState(on);
        setRedrawing(true);
        void draw().catch(() => { if (liveRef.current) setStatus('failed'); }).finally(() => { if (liveRef.current) setRedrawing(false); });
    }, [draw]);

    const stroke = useCallback((r: BrushRect) => {
        const next = addStroke(brushRef.current, r);
        brushRef.current = next;
        setBrush(next);
    }, []);

    if (!enabled) return null;
    return {
        status,
        url,
        size: snapshot ? { width: snapshot.width, height: snapshot.height } : null,
        counts: snapshot ? snapshot.counts : null,
        regions: snapshot ? snapshot.regions : [],
        revealable: snapshot ? snapshot.slots.size > 0 : false,
        reveal,
        redrawing,
        brush,
        setReveal,
        stroke,
        picture: draw,
    };
}

export type { RosterPerson, FrameCounts, FrameRegion };
