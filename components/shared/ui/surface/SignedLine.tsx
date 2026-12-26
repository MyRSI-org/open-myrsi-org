import React from 'react';
import { cx } from './cx';

/**
 * Who asserted a figure nobody can check, and when: an opening balance, an adjustment, a statement. A fixed format,
 * never free text: "{verb} {name} · {when}". Set in the serif, as HR's decision lines and a treaty's terms are.
 */
export interface SignedLineProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children'> {
    /** Who stated it: their name as it reads on the roster, or their MemberChip (inline density). */
    name: React.ReactNode;
    /** When, already in the reader's own format. Omitted: the name alone. */
    when?: string | null;
    /** The verb. Default "Stated by". */
    verb?: string;
    /** `framed` draws the 1q plate; `plain` sits in a row or an expansion. */
    variant?: 'framed' | 'plain';
    className?: string;
}

export default function SignedLine({ name, when, verb = 'Stated by', variant = 'plain', className = '', ...rest }: SignedLineProps) {
    return (
        <p
            data-signed-line=""
            className={cx(
                'font-serif text-ink leading-[1.4]',
                variant === 'framed'
                    ? 'rounded-[10px] border border-line-strong bg-linear-to-br from-well to-panel px-4 py-3.5 text-center text-[15px] font-semibold'
                    : 'text-[13.5px]',
                className,
            )}
            {...rest}
        >
            <span className="text-ink-2 font-normal">{verb} </span>
            <span>{name}</span>
            {when ? <span className="text-mute font-normal">{` · ${when}`}</span> : null}
        </p>
    );
}
