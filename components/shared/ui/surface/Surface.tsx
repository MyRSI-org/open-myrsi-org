import React, { ReactNode } from 'react';
import { cx } from './cx';

export type SurfaceKind = 'console' | 'operator' | 'landing';

interface SurfaceProps extends React.HTMLAttributes<HTMLDivElement> {
    /** Which token set the subtree renders with — see styles/surfaces.css. */
    kind: SurfaceKind;
    className?: string;
    children?: ReactNode;
}

/**
 * The surface root. Renders `<div data-surface={kind}>`; the scoped CSS in
 * styles/surfaces.css supplies the font, ground and ink for everything underneath.
 * Set it ONCE at the top of each redesigned app (portal, the operator, landing) —
 * nothing else in the kit paints without an ancestor root.
 */
export default function Surface({ kind, className = '', children, ...rest }: SurfaceProps) {
    return (
        <div data-surface={kind} className={cx('min-h-dvh', className)} {...rest}>
            {children}
        </div>
    );
}
