import React from 'react';
import { cx } from './cx';
import { pageBodyClass, type PageWidth } from './pageFrame';

export interface PageBodyProps extends React.HTMLAttributes<HTMLElement> {
    /** `default` the 1480 cap, `read` the 820 reading width, `split` 1080 for a reading page with its list beside it, `bleed` no cap (the boards). */
    width?: PageWidth;
    /** false leaves the sides to the page (a body inside a pane that carries the gutter already, the Wiki's). */
    gutter?: boolean;
    as?: 'div' | 'section' | 'article';
    ref?: React.Ref<HTMLElement>;
}

/**
 * A module page's body: centred at its width on the house gutter (pageFrame.ts). A page's own vertical spacing
 * and layout (a grid, a gap) ride in `className`, never a side padding of its own.
 */
export default function PageBody({ width = 'default', gutter = true, as = 'div', className, children, ref, ...rest }: PageBodyProps) {
    const Tag = as as React.ElementType;
    return (
        <Tag ref={ref} data-page-body={width} className={cx(pageBodyClass(width, gutter), className)} {...rest}>
            {children}
        </Tag>
    );
}
