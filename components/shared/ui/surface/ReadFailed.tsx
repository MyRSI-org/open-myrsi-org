import React, { useState, type ReactNode } from 'react';
import ActionButton from './ActionButton';
import { cx } from './cx';
import { readFailedWords } from './readFailedWords';

/** Where the line sits: in a run of text or a block, its padding the caller's (`line`), in place of a card's rows (`band`), or in place of a whole page (`page`). */
export type ReadFailedDensity = 'line' | 'band' | 'page';


export interface ReadFailedProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children' | 'role'> {
    /** The thing, as a sentence's object: "the treasury", "your cases". */
    what?: string | null;
    /** Replaces the sentence where the server said why in words of its own, or a kept page says it could not refresh. */
    words?: string | null;
    /** Asks again. A promise holds Try again busy until it settles, so it is never pressed twice meanwhile. */
    onRetry?: () => unknown;
    density?: ReadFailedDensity;
    /** `page` only: a second act beside Try again (the member's own money beside the treasury). */
    children?: ReactNode;
}

const isThenable = (v: unknown): v is PromiseLike<unknown> =>
    v !== null && (typeof v === 'object' || typeof v === 'function') && typeof (v as { then?: unknown }).then === 'function';

/**
 * A read that failed, said the same way on every screen: the warn glyph, one sentence, Try again where the read can be asked
 * again. Never a 0, a "none" or an empty list in its place. `role="status"`, and any `data-*` or `data-testid` given lands
 * on the line itself.
 */
export default function ReadFailed({ what, words, onRetry, density = 'line', className, children, ...rest }: ReadFailedProps) {
    const [busy, setBusy] = useState(false);
    const retry = () => {
        if (busy || !onRetry) return;
        const asked = onRetry();
        if (!isThenable(asked)) return;
        setBusy(true);
        asked.then(() => setBusy(false), () => setBusy(false));
    };
    const sentence = words || readFailedWords(what);
    if (density === 'page') {
        return (
            <section
                role="status"
                data-read-failed="page"
                className={cx('flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[13px] border border-line bg-panel px-5 py-6', className)}
                {...rest}
            >
                <i aria-hidden="true" className="fa-solid fa-circle-exclamation text-[20px] text-warn" />
                <p className="m-0 min-w-0 flex-1 basis-48 text-[15px] font-semibold text-ink">{sentence}</p>
                {(onRetry || children != null) && (
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                        {onRetry && (
                            <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={retry} loading={busy}>Try again</ActionButton>
                        )}
                        {children}
                    </div>
                )}
            </section>
        );
    }
    return (
        <div
            role="status"
            data-read-failed={density}
            className={cx('flex flex-wrap items-center gap-x-3 gap-y-1', density === 'band' && 'px-4 py-3.5', className)}
            {...rest}
        >
            <span className="inline-flex min-w-0 items-center gap-2 text-[12.5px] leading-[1.45] text-mute">
                <i className="fa-solid fa-circle-exclamation shrink-0 text-[11px] text-warn" aria-hidden="true" />
                <span className="min-w-0 wrap-break-word">{sentence}</span>
            </span>
            {onRetry && <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={retry} loading={busy}>Try again</ActionButton>}
        </div>
    );
}
