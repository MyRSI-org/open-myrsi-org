import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';

/** A spied place inside a release (a kind's list, What changed for you): the timeline's branch rows light by it. */
export interface SpiedPart {
    readonly id: string;
    readonly release: string;
}

export interface ReleaseSpy {
    /** The release the reader is at, by its anchor. */
    readonly active: string | null;
    /** The branch row the reader is at, or null. */
    readonly activePart: string | null;
    /** A timeline press: light this place now and hold it until the scroll it starts has ended. */
    readonly hold: (id: string) => void;
}

/** The reading band a quarter of the way down the page: the release crossing it is where the reader is. */
export const SPY_MARGIN = '-25% 0px -74% 0px';
/** How long a press holds its light where the browser cannot say the scroll ended. */
export const HOLD_MS = 700;
/** Where it can, the light waits for the scroll's end, but never longer than this. */
const HOLD_MAX_MS = 2000;

/**
 * Where the reader is in the changelog (the timeline's light, the card's lit edge, the narrow bar's version). One
 * IntersectionObserver on the page scroller watches every release section and the branch's parts; in a gap between them the
 * last one holds. At the very top the first release is lit, at the very bottom the last (so the oldest can light). A press holds
 * its light until the scroll ends, so the light never ripples through the releases in between. Nothing is announced. Without an
 * IntersectionObserver (jsdom) the first release is lit.
 */
export function useReleaseSpy(scrollerRef: RefObject<HTMLElement | null>, releases: readonly string[], parts: readonly SpiedPart[]): ReleaseSpy {
    const [lit, setActive] = useState<string | null>(releases[0] ?? null);
    // A release no longer on the page (a list that changed under it) gives its light back to the first.
    const active = lit !== null && releases.includes(lit) ? lit : releases[0] ?? null;
    const [activePart, setActivePart] = useState<string | null>(null);
    const heldRef = useRef(false);
    const releaseKey = releases.join(' ');
    const partKey = parts.map((p) => `${p.id}@${p.release}`).join(' ');
    // The lists as last handed in, read by the observer's callbacks without re-arming it on every draw.
    const listsRef = useRef({ releases, parts });
    useEffect(() => { listsRef.current = { releases, parts }; });

    useEffect(() => {
        const root = scrollerRef.current;
        if (!root || typeof IntersectionObserver === 'undefined') return undefined;
        const hits = new Set<string>();
        const io = new IntersectionObserver((entries) => {
            for (const e of entries) {
                const id = (e.target as HTMLElement).id;
                if (e.isIntersecting) hits.add(id);
                else hits.delete(id);
            }
            if (heldRef.current) return;
            const { releases: rs, parts: ps } = listsRef.current;
            // A part in the band names its release (a kind's list lies inside its release).
            const part = ps.find((p) => hits.has(p.id));
            const release = part?.release ?? rs.find((id) => hits.has(id));
            if (release !== undefined) setActive(release);
            if (part !== undefined) setActivePart(part.id);
            else if (release !== undefined && !ps.some((p) => p.release === release)) setActivePart(null);
        }, { root, rootMargin: SPY_MARGIN, threshold: 0 });
        const { releases: rs, parts: ps } = listsRef.current;
        for (const id of [...rs, ...ps.map((p) => p.id)]) {
            const el = document.getElementById(id);
            if (el) io.observe(el);
        }
        return () => io.disconnect();
    }, [scrollerRef, releaseKey, partKey]);

    // The edges: the band never reaches the first release above it or the last below it.
    useEffect(() => {
        const root = scrollerRef.current;
        if (!root) return undefined;
        let frame: number | null = null;
        const onScroll = () => {
            if (frame !== null) return;
            frame = window.requestAnimationFrame(() => {
                frame = null;
                if (heldRef.current) return;
                const { releases: rs } = listsRef.current;
                if (root.scrollTop <= 0 && rs.length > 0) { setActive(rs[0]); setActivePart(null); }
                else if (root.scrollTop + root.clientHeight >= root.scrollHeight - 2 && rs.length > 0) { setActive(rs[rs.length - 1]); setActivePart(null); }
            });
        };
        root.addEventListener('scroll', onScroll, { passive: true });
        return () => {
            root.removeEventListener('scroll', onScroll);
            if (frame !== null) window.cancelAnimationFrame(frame);
        };
    }, [scrollerRef]);

    const releaseTimer = useRef<number | null>(null);
    useEffect(() => () => { if (releaseTimer.current !== null) window.clearTimeout(releaseTimer.current); }, []);
    const hold = useCallback((id: string) => {
        const { releases: rs, parts: ps } = listsRef.current;
        const part = ps.find((p) => p.id === id);
        if (part !== undefined) { setActive(part.release); setActivePart(part.id); }
        else if (rs.includes(id)) { setActive(id); setActivePart(null); }
        else return;
        heldRef.current = true;
        const root = scrollerRef.current;
        const letGo = () => {
            heldRef.current = false;
            root?.removeEventListener('scrollend', letGo);
            if (releaseTimer.current !== null) { window.clearTimeout(releaseTimer.current); releaseTimer.current = null; }
        };
        const ends = root !== null && 'onscrollend' in root;
        if (ends) root.addEventListener('scrollend', letGo, { once: true });
        if (releaseTimer.current !== null) window.clearTimeout(releaseTimer.current);
        releaseTimer.current = window.setTimeout(letGo, ends ? HOLD_MAX_MS : HOLD_MS);
    }, [scrollerRef]);

    return useMemo(() => ({ active, activePart, hold }), [active, activePart, hold]);
}
