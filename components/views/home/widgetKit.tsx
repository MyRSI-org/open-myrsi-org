import React, { ReactNode, useLayoutEffect, useRef } from 'react';
import { ActionButton, Chip } from '../../shared/ui';
import { WIDGET_CHIP, WIDGET_RAIL, WIDGET_TEXT, type WidgetTone } from './widgetTones';

/**
 * The member home's widget rows: body rows of 3px status rail + icon + title + mono meta +
 * status chips. ONE row shape for every widget body, so nine widgets read as one page. The
 * FRAME (header, source word, arrange controls) is `WidgetFrame.tsx`; a body renders
 * `WidgetRow`s, or ONE `WidgetEmpty` line when it has nothing — and nothing else.
 *
 * Tones are `widgetTones.ts`; a row's rail and icon take a tone, never a colour literal (this
 * folder is colour-literal-guarded).
 */
export type { WidgetTone } from './widgetTones';

const RAIL = WIDGET_RAIL;
const TEXT = WIDGET_TEXT;
const CHIP = WIDGET_CHIP;

export interface WidgetChip {
    label: string;
    tone: WidgetTone;
}

export interface WidgetRowProps {
    /** The 3px rail on the left — the row's state at a glance (never colour alone: the chip says the word). */
    rail: WidgetTone;
    /** Font Awesome class fragment, e.g. `fa-kit-medical`. */
    icon: string;
    iconTone?: WidgetTone;
    /** The org's stored colour for the icon (a service type's `color`) — org data, applied at runtime. */
    iconStyle?: React.CSSProperties;
    title: ReactNode;
    /** The mono line under the title ("REF-9F4D2E · LEAD · 2 RESPONDERS"). Already uppercase or not — it renders as given. */
    meta?: ReactNode;
    chips?: WidgetChip[];
    /**
     * The open control's WORD on the right ("Vote", "Read it"), a label inside the row's own button, never a second control;
     * `hot` fills it with the accent for the one row the reader should take first. Drawn only on a row that opens something.
     */
    cta?: { label: string; hot?: boolean };
    /** The title and the meta wrap to two lines each rather than cutting their noun (the citizen strip's sentences). */
    wrapTitle?: boolean;
    /** Opens the record behind the row. Without it the row is not a control. */
    onOpen?: () => void;
    'aria-label'?: string;
    'data-testid'?: string;
}

/**
 * One widget row: 3px rail · icon · title + mono meta · chips. A `<button>` when it opens
 * something, a plain row otherwise.
 */
export function WidgetRow({ rail, icon, iconTone = 'mute', iconStyle, title, meta, chips, cta, wrapTitle = false, onOpen, ...rest }: WidgetRowProps) {
    const inner = (
        <>
            <span aria-hidden className={`w-[3px] self-stretch rounded-full shrink-0 ${RAIL[rail]}`} />
            <i aria-hidden className={`fa-solid ${icon} text-[13px] w-4 text-center shrink-0 ${TEXT[iconTone]}`} style={iconStyle} />
            <span className="flex-1 min-w-0">
                <span className={`block text-[13px] font-semibold leading-[1.3] text-ink ${wrapTitle ? 'line-clamp-2' : 'truncate'}`}>{title}</span>
                {meta != null && meta !== '' && (
                    <span className={`block mt-2 font-mono text-[10.5px] leading-[1.4] text-mute ${wrapTitle ? 'line-clamp-2' : 'truncate'}`}>{meta}</span>
                )}
            </span>
            {/* The chip group may wrap: a narrow widget degrades by stacking its chips, never by clipping them. */}
            {chips && chips.length > 0 && (
                <span className="flex flex-wrap items-center justify-end gap-1.5 min-w-0">
                    {chips.map((c) => (
                        <Chip key={c.label} tone={CHIP[c.tone]} size="sm" className="whitespace-nowrap">{c.label}</Chip>
                    ))}
                </span>
            )}
            {cta && onOpen && (
                <span
                    aria-hidden
                    data-widget-cta=""
                    className={`shrink-0 rounded-md px-2.5 py-1 font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] ${cta.hot ? 'bg-accent text-on-accent' : 'text-accent'}`}
                >
                    {cta.label}
                </span>
            )}
        </>
    );
    const cls = 'flex items-center gap-[13px] px-[17px] py-[13px] border-b border-line-2 last:border-b-0 text-left w-full';
    if (onOpen) {
        return (
            <button type="button" onClick={onOpen} className={`${cls} hover:bg-panel-2 transition-colors motion-reduce:transition-none`} aria-label={rest['aria-label']} data-testid={rest['data-testid']}>
                {inner}
            </button>
        );
    }
    return <div className={cls} role="listitem" aria-label={rest['aria-label']} data-testid={rest['data-testid']}>{inner}</div>;
}

/**
 * What a widget draws from could not be read: one line and Try again, never a list without it. When the read lands the line
 * gives way to what it read; focus that was on it goes to the widget's own heading, never to the page's body.
 */
export function WidgetUnread({ words, onRetry }: { words: string; onRetry: () => void }) {
    const lineRef = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const line = lineRef.current;
        return () => {
            if (!line || !line.contains(document.activeElement)) return;
            const heading = line.closest('section[data-widget]')?.querySelector<HTMLElement>('h2') ?? null;
            queueMicrotask(() => {
                // Left Home altogether, or focus already placed elsewhere: nothing to do.
                if (!heading?.isConnected || (document.activeElement && document.activeElement !== document.body)) return;
                if (!heading.hasAttribute('tabindex')) heading.tabIndex = -1;
                heading.focus();
            });
        };
    }, []);
    return (
        <div ref={lineRef} role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 px-[17px] py-3 text-[12.5px] leading-[1.5] text-mute" data-testid="widget-unread">
            <span>{words}</span>
            <ActionButton variant="link" size="sm" onClick={onRetry}>Try again</ActionButton>
        </div>
    );
}

/** A widget with nothing in it says so in ONE line ("Nothing is assigned to you.") — and nothing else. */
export function WidgetEmpty({ children }: { children: ReactNode }) {
    return (
        <p className="px-[17px] py-4 text-[12.5px] leading-[1.5] text-mute">{children}</p>
    );
}

/**
 * Under a body's capped rows, how many more there are ("4 more open"): a body draws five rows at most, and a viewer is never
 * left to think five is all of it. Drawn only when there are more; the frame's link is the way to them.
 */
export function WidgetMore({ children }: { children: ReactNode }) {
    return (
        <p className="border-t border-line-2 px-[17px] py-2.5 text-[12px] leading-[1.4] tabular-nums text-mute" data-testid="widget-more">{children}</p>
    );
}
