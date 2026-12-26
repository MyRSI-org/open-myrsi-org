import React from 'react';
import { Pager } from './ui';
import type { CursorPages } from './ui/surface/useCursorPages';
import { cursorPaged } from './recordPages';

/**
 * The kit Pager over a server-paged list a record holds (its history, its casework, a partner's notes): Newer and Older on
 * the server's own cursor (`useCursorPages`). It is drawn once the list runs past one page, or where the server could not
 * tell whether more follow ("Could not tell if there are more", never "One page"); a short list that is whole draws no pager
 * under it. While a page is read the moves wait. A page that could not be read leaves the reader where they were with Newer
 * still in reach (a failed Older used to hide the pager, so page 3 had no way back); Older stands down and the caller says
 * so with its Try again (`pages.retry`). On the first page there is nowhere to go back to: no pager.
 */
export default function CursorPager<R>({ pages, noun, nounOne, label, focusRef, className, docked, words = 'time' }: {
    pages: CursorPages<R>;
    noun: string;
    nounOne?: string;
    /** The nav's name ("History pages"): a screen with two pagers names each. */
    label?: string;
    /** A heading at the list's top, never the list (`PageTop` where the list has none of its own). */
    focusRef?: React.RefObject<HTMLElement | null>;
    /** The Pager's frozen foot strip (`Pager` `docked`), for a list still inside its card. */
    docked?: boolean;
    className?: string;
    words?: 'time' | 'pages';
}) {
    const failed = pages.status === 'error';
    if (failed && pages.page <= 1) return null;
    if (!failed && !cursorPaged(pages)) return null;
    return (
        <Pager
            page={pages.page}
            pages={null}
            total={null}
            hasNext={failed ? false : pages.hasOlder}
            unsure={failed ? false : pages.unsure}
            busy={pages.status === 'loading'}
            noun={noun}
            nounOne={nounOne}
            words={words}
            onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
            focusRef={focusRef}
            label={label}
            docked={docked}
            className={className}
        />
    );
}
