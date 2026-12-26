import React, { ReactNode } from 'react';
import { ActionButton } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import ReadFailed from '../../../shared/ui/surface/ReadFailed';

/**
 * The one head every fleet officer page wears; a framed panel whose bar carries the page's mono summary ("3 NEED WORK
 * · 1 IN REPAIR"). The module's PageBar already rules the page and holds the h1, so the frame's title is for screen
 * readers only, at every width (an h2 naming the section), never drawn twice. Under md the frame drops its border, so
 * 390 keeps its width for the content.
 */
export function OfficerFrame({ icon, title, summary, children, bodyClassName, testId }: {
    icon: string;
    title: string;
    summary?: ReactNode;
    children: ReactNode;
    bodyClassName?: string;
    testId?: string;
}) {
    return (
        <section aria-labelledby={`${testId ?? title}-title`} data-testid={testId}
            className="sf-enter min-w-0 md:rounded-xl md:border md:border-line md:bg-panel/60 md:overflow-hidden">
            <header className={cx('flex flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-line-2 pb-3 md:px-5 md:py-3.5', summary == null && 'sr-only')}>
                <h2 id={`${testId ?? title}-title`} className="sr-only">{title}</h2>
                {summary != null && (
                    <>
                        <i aria-hidden="true" className={cx('fa-solid text-[11px] text-accent max-md:hidden', icon)} />
                        <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-faint tabular-nums" data-officer-summary="">{summary}</span>
                    </>
                )}
            </header>
            <div className={cx('pt-4 md:p-5', bodyClassName)}>{children}</div>
        </section>
    );
}

/** A block of an officer page that could not be read: the one panel every page draws, with Try again. */
export function OfficerUnavailable({ what, onRetry, testId }: { what: string; onRetry: () => void; testId?: string }) {
    return <ReadFailed density="band" what={what} onRetry={onRetry} data-testid={testId} data-fleet-unavailable="" className="rounded-xl border border-line bg-panel" />;
}

/** An officer page with nothing to draw yet: the org's state in one line, and the one next step. */
export function OfficerEmpty({ icon, line, action, testId }: {
    icon: string;
    line: string;
    action?: { label: string; onClick: () => void } | null;
    testId?: string;
}) {
    return (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-dashed border-line-strong bg-panel px-5 py-5" data-testid={testId}>
            <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
                <i className={cx('fa-solid text-[15px]', icon)} />
            </span>
            <p className="min-w-0 flex-1 basis-48 text-[14px] font-semibold text-ink">{line}</p>
            {action && <ActionButton variant="primary" size="sm" className="max-md:min-h-11" onClick={action.onClick} data-action="empty-next">{action.label}</ActionButton>}
        </div>
    );
}
