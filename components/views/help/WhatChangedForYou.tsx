import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ActionButton, ReadFailed, SkeletonRows, UpliftItemList } from '../../shared/ui';
import { cx } from '../../shared/ui/surface/cx';
import { useConfig } from '../../../contexts/ConfigContext';
import { useReleaseBriefingAccess, useReleaseItems } from '../../../hooks/useReleaseBriefing';
import { briefingRows } from '../../../lib/releaseBriefing';
import { RELEASE_KEY } from '../../../lib/version';

type Read = 'reading' | 'done' | 'failed';

/** The rows drawn before "Show all N". */
const WHAT_CHANGED_FIRST_ROWS = 5;
/** A landing gives up when the rows have not come by then. */
const LAND_WAIT_MS = 5000;

/** What the timeline's For you row shows: the rows' count, a read that failed (no count), or nothing (no block). */
export type WhatChangedState = { rows: number } | 'failed' | null;

/** A way in that draws every row (lib/help/landing.ts): its count, and whether it brings the block to the top. */
export interface WhatChangedLanding {
    readonly seq: number;
    readonly scroll: boolean;
}

export interface WhatChangedForYouProps {
    /** From the page: the ways in that draw every row, the first taken as the page opened. */
    land?: WhatChangedLanding;
    /** The block's id (the timeline's For you row scrolls to it). */
    id?: string;
    className?: string;
    /** Tells the page what the timeline's For you row shows. */
    onState?: (state: WhatChangedState) => void;
}

const NO_LANDING: WhatChangedLanding = { seq: 0, scroll: false };

/**
 * "What changed for you", inside the release that opened its line (16.0's in 16.0.0: the relaunch's own story starts with it).
 * The viewer's OWN release notices for this build's line, every one of them (no cap), drawn by the home card's row renderer, with
 * the same gated links: the first five, and "Show all N" opens the rest in place (and "Show fewer" folds them again). Never
 * filtered by the changelog's search, Module or Show.
 *
 *   - Read through `refreshReleaseBriefing()` when the changelog opens (the `release_notices` subset: the server's per-viewer
 *     answer, seen or not). Reading it never acknowledges anything.
 *   - The home card's "See all" and fold row and the release band's "See what changed for you" land on it (the page hands them
 *     down as `land`): every row drawn, and once they (or the failure) are drawn the block comes to the top and its heading takes
 *     the focus. It waits five seconds at most and gives way to a reader who scrolls, types or points first.
 *   - Absent when there is nothing for this viewer; a read that failed with nothing to show says "Couldn't load what changed for
 *     you." with Try again (never a calm empty). A list already held stays up when a re-read fails.
 *   - Nothing at all for a Client (the system Client ROLE ID) — no read, no section.
 */
export default function WhatChangedForYou(props: WhatChangedForYouProps) {
    const { allowed } = useReleaseBriefingAccess();
    if (!allowed) return null;
    return <WhatChangedForYouList {...props} />;
}

function WhatChangedForYouList({ land = NO_LANDING, id, className, onState }: WhatChangedForYouProps) {
    const { releaseBriefing, refreshReleaseBriefing } = useConfig();
    const { openSubjects, toItems } = useReleaseItems();
    const headingId = useId();
    const headingRef = useRef<HTMLHeadingElement>(null);
    const [read, setRead] = useState<Read>('reading');
    const [attempt, setAttempt] = useState(0);
    const [allOpen, setAllOpen] = useState(land.seq > 0);
    const listId = useId();
    // A landing waiting to bring the block to the top (its seq), until the rows come, five seconds pass or the reader moves first.
    const [waiting, setWaiting] = useState<number | null>(land.seq > 0 && land.scroll ? land.seq : null);

    useEffect(() => {
        let live = true;
        refreshReleaseBriefing()
            .then(() => { if (live) setRead('done'); })
            .catch(() => { if (live) setRead('failed'); });
        return () => { live = false; };
    }, [refreshReleaseBriefing, attempt]);

    // A way in that comes while the page is up (the band shows on the changelog too): every row, and the block to the top.
    const [seenSeq, setSeenSeq] = useState(land.seq);
    if (land.seq !== seenSeq) {
        setSeenSeq(land.seq);
        setAllOpen(true);
        if (land.scroll) setWaiting(land.seq);
    }

    useEffect(() => {
        if (waiting === null) return undefined;
        const give = () => setWaiting(null);
        const timer = window.setTimeout(give, LAND_WAIT_MS);
        const opts = { capture: true, passive: true } as const;
        window.addEventListener('wheel', give, opts);
        window.addEventListener('touchmove', give, opts);
        window.addEventListener('keydown', give, opts);
        window.addEventListener('pointerdown', give, opts);
        return () => {
            window.clearTimeout(timer);
            window.removeEventListener('wheel', give, opts);
            window.removeEventListener('touchmove', give, opts);
            window.removeEventListener('keydown', give, opts);
            window.removeEventListener('pointerdown', give, opts);
        };
    }, [waiting]);

    const retry = () => {
        setRead('reading');
        setAttempt((n) => n + 1);
    };

    const { all } = briefingRows(releaseBriefing?.notices ?? [], openSubjects, Number.POSITIVE_INFINITY);
    const heading = `What changed for you in v${releaseBriefing?.version ?? RELEASE_KEY}`;
    const failedEmpty = all.length === 0 && read === 'failed';
    const holding = all.length === 0 && read === 'reading' && waiting !== null;
    const drawn = all.length > 0 || failedEmpty;

    // The timeline's For you row follows the block: its count, no count after a failed read, none while nothing is drawn.
    const stateKey = all.length > 0 ? String(all.length) : failedEmpty ? 'failed' : 'none';
    useEffect(() => {
        onState?.(stateKey === 'none' ? null : stateKey === 'failed' ? 'failed' : { rows: Number(stateKey) });
        return () => onState?.(null);
    }, [onState, stateKey]);

    // The landing arrives: the rows (or the failure) are drawn, so the block comes to the top and its heading takes the focus, once
    // for each way in.
    const arrivedRef = useRef<number | null>(null);
    useLayoutEffect(() => {
        if (waiting === null || !drawn || arrivedRef.current === waiting) return;
        arrivedRef.current = waiting;
        const h = headingRef.current;
        h?.scrollIntoView?.({ block: 'start' });
        h?.focus({ preventScroll: true });
    }, [waiting, drawn]);

    if (!drawn && !holding) return null;
    const folds = all.length > WHAT_CHANGED_FIRST_ROWS;
    const rows = folds && !allOpen ? all.slice(0, WHAT_CHANGED_FIRST_ROWS) : all;

    return (
        <section id={id} aria-labelledby={headingId} data-testid="changelog-what-changed" className={cx('mb-1 space-y-3 border-b border-line-2 pb-5', className)}>
            <h3 id={headingId} ref={headingRef} tabIndex={-1} className="m-0 scroll-mt-16 rounded-xs text-dialog text-accent outline-hidden focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent-line @min-[50rem]/cl:scroll-mt-4">{heading}</h3>
            {all.length > 0 ? (
                <>
                    {/* The card's rows, re-read: the first is the lead here too. No entrance: a list read later just appears. */}
                    <div id={listId}>
                        <UpliftItemList items={toItems(rows)} accentFirst />
                    </div>
                    {folds && (
                        <ActionButton
                            variant="link"
                            size="sm"
                            className="min-h-11"
                            aria-expanded={allOpen}
                            aria-controls={listId}
                            onClick={() => setAllOpen((o) => !o)}
                            data-testid="changelog-what-changed-all"
                        >
                            {allOpen ? 'Show fewer' : `Show all ${all.length}`}
                        </ActionButton>
                    )}
                </>
            ) : failedEmpty ? (
                <ReadFailed density="band" words="Couldn't load what changed for you." onRetry={retry} />
            ) : (
                <SkeletonRows rows={3} label="What changed for you" />
            )}
        </section>
    );
}
