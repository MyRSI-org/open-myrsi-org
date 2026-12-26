import React from 'react';
import { moveKeysWords } from '../../../../../../lib/readerKeys';
import { Banner, MonoLabel } from '../../../../../shared/ui';
import ConsoleSkeleton from '../../shell/ConsoleSkeleton';
import ConsoleUnavailable from '../../shell/ConsoleUnavailable';
import type { ConsoleRead } from '../../shell/useConsoleRead';
import type { PeopleSetup } from './setupModel';

/** The read's states: a skeleton, "Couldn't read this." with Try again (never a default drawn as the org's), or the page. */
export function SetupBody({ setup, children }: { setup: ConsoleRead<PeopleSetup>; children: (data: PeopleSetup) => React.ReactNode }) {
    if (setup.read.status === 'loading') return <ConsoleSkeleton rows={6} />;
    if (setup.read.status === 'error') return <ConsoleUnavailable onRetry={setup.retry} />;
    return <>{children(setup.read.data)}</>;
}

/** One block of a setup page: its heading (the kit eyebrow, numbered as 6a draws it) and its body. */
export function SetupSection({ title, meta, children, testId }: { title: string; meta?: React.ReactNode; children: React.ReactNode; testId?: string }) {
    return (
        <section className="flex flex-col gap-4 rounded-[13px] border border-line bg-panel p-4 md:p-5" data-testid={testId}>
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
                {meta && <MonoLabel size="xs" tone="faint">{meta}</MonoLabel>}
            </div>
            {children}
        </section>
    );
}

/** A refusal or a stale answer, said above the save row in the server's words (or the page's, for a stale one). */
export function SetupFailed({ words }: { words: string | null }) {
    if (!words) return null;
    return <Banner tone="risk" variant="boxed" title={words} />;
}

const MOVE = 'inline-flex size-8 max-md:size-11 items-center justify-center rounded-md text-dim hover:bg-ghost hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line';

/** The room a move that cannot be made keeps, so the rows' buttons stay in line. */
const MOVE_GAP = 'inline-flex size-8 max-md:size-11';

/**
 * Move up / Move down for one row (the same move the drag and the keys make). Absent for a row that never moves; a move
 * the row cannot make (the top row up, the bottom row down) is not drawn, its room kept.
 */
export function MoveButtons({ name, canUp, canDown, onMove }: { name: string; canUp: boolean; canDown: boolean; onMove: (step: -1 | 1) => void }) {
    return (
        <span className="flex items-center">
            {canUp ? (
                <button type="button" className={MOVE} aria-label={`Move ${name} up`} onClick={() => onMove(-1)}>
                    <i className="fa-solid fa-chevron-up text-[10px]" aria-hidden="true" />
                </button>
            ) : <span aria-hidden="true" className={MOVE_GAP} />}
            {canDown ? (
                <button type="button" className={MOVE} aria-label={`Move ${name} down`} onClick={() => onMove(1)}>
                    <i className="fa-solid fa-chevron-down text-[10px]" aria-hidden="true" />
                </button>
            ) : <span aria-hidden="true" className={MOVE_GAP} />}
        </span>
    );
}

/** The hint under a reorderable list, in the reader's own keys. */
export function ReorderHint({ what }: { what: string }) {
    return <p className="text-[12px] leading-[1.5] text-mute">{`Drag ${what}, or move it with ${moveKeysWords()}.`}</p>;
}
