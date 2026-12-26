import React, { type ReactNode } from 'react';
import { MonoLabel, PageBar, type PageCrumb } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';

/**
 * A Government form that holds a page's worth is a page with its own address (`form=` on the Government address,
 * lib/addressable.ts GOVERNMENT_FORMS), never a dialog over the page; Refer a case, Restructure, Enter judgment, and a
 * bill's or an order's editor. The crumbs-only PageBar names where it sits ("Government › Cases › Refer a case"), the
 * title's consequence line sits under it, the body scrolls, and the commit band stays at the foot of the page.
 *
 * Leaving keeps the dialog's question: Cancel and every crumb that goes back ask "Discard …?" while the form holds input
 * (`dirty`), and go only on Discard. A send leaves without it (the caller's own `onClose` after its write).
 */

export interface GovFormPageProps {
    icon: string;
    /** The crumbs before the form's own (Government, Cases; a case's record). Each that goes somewhere asks first. */
    crumbs: readonly PageCrumb[];
    /** The form's name, the page's h1 (the last crumb). */
    title: string;
    /** A quiet line above the title's consequence (a case's reference). */
    eyebrow?: ReactNode;
    /** What happens when it is sent, said before the send. */
    consequence?: ReactNode;
    /** From ./useLeaveForm. */
    leave: (to?: () => void) => void | Promise<void>;
    onSubmit?: (e: React.FormEvent<HTMLFormElement>) => void;
    /** The commit band (Cancel first, the send last). */
    footer?: ReactNode;
    /** The page's body column. */
    bodyClassName?: string;
    children: ReactNode;
    'data-testid'?: string;
}

export default function GovFormPage({ icon, crumbs, title, eyebrow, consequence, leave, onSubmit, footer, bodyClassName, children, 'data-testid': testId }: GovFormPageProps) {
    const guarded: PageCrumb[] = [
        ...crumbs.map((c) => (c.onClick ? { ...c, onClick: () => { void leave(c.onClick); } } : c)),
        { label: title },
    ];
    const body = (
        <>
            <div className="flex-1 min-h-0 overflow-y-auto">
                <div className={cx('px-4 py-4 md:px-8 md:py-6', bodyClassName)}>
                    {(eyebrow || consequence) && (
                        <div className="mb-6 flex flex-col gap-1">
                            {eyebrow && <MonoLabel size="xs" tone="accent" weight="bold">{eyebrow}</MonoLabel>}
                            {consequence && <p className="text-[13.5px] leading-[1.55] text-mute" data-gov-form-consequence="">{consequence}</p>}
                        </div>
                    )}
                    {children}
                </div>
            </div>
            {footer && (
                <div className="shrink-0 border-t border-line-2 bg-chrome/70 px-4 py-3 md:px-8" data-gov-form-band="">
                    <div className={cx('flex flex-wrap items-center justify-end gap-2', bodyClassName)}>{footer}</div>
                </div>
            )}
        </>
    );
    return (
        <div className="h-full flex flex-col overflow-hidden bg-ground" data-testid="government-view" data-gov-form-page="">
            <PageBar icon={icon} crumbs={guarded} />
            {onSubmit
                ? <form className="flex-1 min-h-0 flex flex-col" onSubmit={(e) => { e.preventDefault(); onSubmit(e); }} data-testid={testId}>{body}</form>
                : <div className="flex-1 min-h-0 flex flex-col" data-testid={testId}>{body}</div>}
        </div>
    );
}
