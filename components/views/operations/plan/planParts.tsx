import React, { ReactNode } from 'react';
import { MonoLabel } from '../../../shared/ui';
import type { MonoLabelTone } from '../../../shared/ui/surface/MonoLabel';
import { cx } from '../../../shared/ui/surface/cx';
import { WikiText } from '../../wiki/reader/WikiText';
import type { WikiTextSegment } from '../../../../types';

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
export const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/**
 * One card of an order tab: the eyebrow in mono, a quiet aside on the right (an edit, an add). The id is its
 * anchor; `home` is the tab map's mark (shell/tabMap.ts). A section no longer carries an S-number (the tab's
 * letter is the order's only numbering); `number` is accepted from the A and C bodies until their slices redraw
 * them, and never drawn.
 */
export function PlanSectionCard({
    // Every card's header is the org's accent: grey only with a reason.
    id, home, number: _number, title, aside, tone = 'accent', className, children, ...rest
}: {
    id: string;
    home?: string;
    number?: string;
    title: ReactNode;
    aside?: ReactNode;
    tone?: MonoLabelTone;
    className?: string;
    children?: ReactNode;
} & Omit<React.HTMLAttributes<HTMLElement>, 'title' | 'id'>) {
    const headingId = `${id}-heading`;
    return (
        <section
            id={id}
            data-op-home={home ?? id}
            aria-labelledby={headingId}
            // A checklist jump moves focus here (a keyboard or screen-reader user lands where they jumped).
            tabIndex={-1}
            className={cx('scroll-mt-28 rounded-[13px] border border-line bg-panel px-[21px] py-[19px] outline-hidden @min-[40rem]:px-6', className)}
            {...rest}
        >
            <div className="flex items-center gap-2.5 min-w-0">
                <MonoLabel as="h2" id={headingId} size="sm" weight="bold" tone={tone} className="tracking-[0.18em] min-w-0 break-words leading-[1.45]">
                    {title}
                </MonoLabel>
                <span className="flex-1" aria-hidden="true" />
                {aside != null && <div className="flex-none flex items-center gap-2">{aside}</div>}
            </div>
            <div className="mt-4">{children}</div>
        </section>
    );
}

/** A sub-card inside a section (ROE, the commander's notes): a quiet eyebrow and its text. */
export function PlanSubCard({ title, note, tone = 'default', aside, children, ...rest }: {
    title: ReactNode;
    note?: ReactNode;
    tone?: 'default' | 'accent';
    aside?: ReactNode;
    children?: ReactNode;
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'title'>) {
    return (
        <div className={cx('rounded-[11px] border px-[17px] py-[15px] min-w-0', tone === 'accent' ? 'border-accent-line bg-accent-soft/40' : 'border-line bg-ground')} {...rest}>
            <div className="flex items-center gap-2 min-w-0">
                {/* The sub-card's tone is its frame; its header is the accent either way (the card-header rule). */}
                <MonoLabel as="h3" size="xs" weight="bold" tone="accent" className="tracking-[0.16em] min-w-0 break-words">{title}</MonoLabel>
                {note && <MonoLabel size="xs" tone="faint" className="tracking-[0.1em]">{note}</MonoLabel>}
                <span className="flex-1" aria-hidden="true" />
                {aside}
            </div>
            <div className="mt-3">{children}</div>
        </div>
    );
}

/** The quiet pen beside a heading: an icon button with its words for a screen reader. Rendered for those who may edit only. */
export function EditButton({ label, onClick, icon = 'fa-pen-to-square' }: { label: string; onClick: () => void; icon?: string }) {
    return (
        <button
            type="button"
            onClick={onClick}
            aria-label={label}
            title={label}
            className={cx('size-8 -m-1.5 grid place-items-center rounded-md text-dim hover:text-ink hover:bg-ghost motion-safe:transition-colors duration-150', FOCUS)}
        >
            <i className={cx('fa-solid text-[12px]', icon)} aria-hidden="true" />
        </button>
    );
}

/**
 * A paragraph of authored text. A text of the order that holds links draws the server's segments for this reader
 * (`links`: the operation's `textLinks` entry), each link the Wiki's chip; with none it is the words alone.
 */
export function OrderText({ text, links, linksUnavailable, empty, className }: {
    text: string | null | undefined;
    links?: readonly WikiTextSegment[];
    linksUnavailable?: boolean;
    empty: string;
    className?: string;
}) {
    const t = (text ?? '').trim();
    if (!t) return <p className={cx('text-[13px] italic text-dim', className)}>{empty}</p>;
    return <p className={cx('whitespace-pre-wrap break-words text-ink', className)}><WikiText text={t} segments={links} unavailable={linksUnavailable} /></p>;
}
