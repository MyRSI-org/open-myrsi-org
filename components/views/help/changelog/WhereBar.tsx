import React, { useRef, useState } from 'react';
import { ActionButton, Modal } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import ReleaseRail, { type ReleaseRailProps } from './ReleaseRail';

/** A frame from now (the next paint), or a tick where the browser has no frames. */
const nextFrame = (fn: () => void): void => {
    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(() => fn());
    else window.setTimeout(fn, 0);
};

/**
 * The narrow page's timeline (under 800px of content, where there is no room for the rail): a bar that sticks once the filters
 * have scrolled away, naming the release the reader is at, and "Releases", which opens the same rail as a sheet. A choice closes
 * the sheet, then the page scrolls to that release and focuses it (after the sheet has handed the focus back to its button).
 */
export default function WhereBar({ here, rail, onGo, className }: {
    /** The release the reader is at: its version and title. */
    here: { label: string; title: string | null } | null;
    rail: Omit<ReleaseRailProps, 'variant' | 'onGo' | 'activeNodeRef' | 'className'>;
    onGo: (id: string) => void;
    className?: string;
}) {
    const [open, setOpen] = useState(false);
    const activeRef = useRef<HTMLAnchorElement | null>(null);
    const choose = (id: string, e?: React.MouseEvent<HTMLAnchorElement>) => {
        if (e && (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
        e?.preventDefault();
        setOpen(false);
        nextFrame(() => onGo(id));
    };
    const part = (id: string) => {
        setOpen(false);
        nextFrame(() => rail.onPart(id));
    };
    return (
        <>
            <div
                data-where-bar=""
                className={cx(
                    'sticky top-0 z-(--z-index-sticky) -mx-4 flex h-12 items-center gap-3 border-b border-line-2 bg-ground/95 px-4 backdrop-blur-sm md:-mx-8 md:px-8',
                    className,
                )}
            >
                <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-accent" />
                {here !== null && (
                    <span key={here.label} className="sf-enter flex min-w-0 items-baseline gap-2" data-where-here="">
                        <span className="shrink-0 font-mono text-note font-semibold text-ink">{here.label}</span>
                        {here.title !== null && <span className="min-w-0 truncate text-meta text-mute">{here.title}</span>}
                    </span>
                )}
                <ActionButton
                    variant="ghost"
                    size="sm"
                    className="ml-auto min-h-11 shrink-0"
                    icon={<i aria-hidden="true" className="fa-solid fa-timeline" />}
                    aria-haspopup="dialog"
                    aria-label={here !== null ? `Releases, now at version ${here.label}` : 'Releases'}
                    onClick={() => setOpen(true)}
                >
                    Releases
                </ActionButton>
            </div>
            <Modal open={open} onClose={() => setOpen(false)} title="Releases" initialFocusRef={activeRef}>
                {/* Drawn only while open: the dialog stays in the page closed, and the rail beside the reading is the one timeline. */}
                {open && <ReleaseRail {...rail} variant="sheet" onGo={choose} onPart={part} activeNodeRef={activeRef} />}
            </Modal>
        </>
    );
}
