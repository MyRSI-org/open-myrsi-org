import React from 'react';

/**
 * The top of a list paged at its foot: where the Pager's focus lands after a move (its `focusRef`). Pressed at the foot of
 * a long page, Older brings the new page's top into view, and a screen reader reads the page from there. A browser moves a
 * focused element into view only as far as it must, so the list itself, whose foot still shows, would leave a sighted
 * reader at the foot of the new page.
 *
 * A heading read by a screen reader and drawn on nothing ("Ledger, page 2"), held in a row of no height in the list's own
 * flow: a hidden heading placed against a box outside the scroller would not scroll with the list. Drawn only while the
 * list pages (`shown`), so a list on one page carries no extra heading.
 */
export default function PageTop({ headRef, shown = true, level = 3, children }: {
    headRef: React.Ref<HTMLHeadingElement>;
    shown?: boolean;
    /** One below the heading the list sits under. */
    level?: 3 | 4;
    children: string;
}) {
    if (!shown) return null;
    const Head = level === 4 ? 'h4' : 'h3';
    return (
        <div className="relative h-0" data-page-top="">
            <Head ref={headRef} tabIndex={-1} className="sr-only">{children}</Head>
        </div>
    );
}
