import React, { ReactNode } from 'react';
import { cx } from './cx';
import { nameMark } from '../../../../lib/capture/marks';

/**
 * The ORG-AS-ACTOR MARK (Marketplace 1o: "cyan for the org-as-actor marker that also appears in Alliances"; the plan's
 * A-mark): an org acting as itself (the org as a listing's seller, a contract's side, an alliance's party), never a member.
 * Built once here for the Marketplace and Alliances. Its hue is the one fixed `actor` cyan (styles/surfaces.css `--sf-actor`),
 * never the accent and never a status, and the building glyph carries it too, so it never rests on colour alone. `inline`: the
 * glyph and the org's name, as a row's Seller cell or a listing's header line draws it; `tile`: the glyph on a square tile
 * with the name over a quiet line (1c's "The org, not a member"). A screen reader hears the name and that it is the org.
 */
export interface OrgActorMarkProps {
    /** The org's name, as the read gives it. */
    name: string;
    density?: 'inline' | 'tile';
    /** The tile's quiet line; absent: "The org, not a member". */
    sub?: ReactNode;
    className?: string;
}

export const ORG_ACTOR_SUB = 'The org, not a member';

export default function OrgActorMark({ name, density = 'inline', sub, className = '' }: OrgActorMarkProps) {
    if (density === 'tile') {
        return (
            <span data-actor="org" data-density="tile" {...nameMark()} className={cx('flex min-w-0 items-center gap-[11px]', className)}>
                <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] bg-well">
                    <i data-actor-glyph="" className="fa-solid fa-building text-[12px] text-actor" />
                </span>
                <span className="min-w-0">
                    <span className="block truncate text-[12.5px] font-semibold leading-tight text-ink">{name}</span>
                    <span className="mt-[5px] block truncate font-mono text-[10px] uppercase leading-none tracking-[0.04em] text-dim">{sub ?? ORG_ACTOR_SUB}</span>
                </span>
            </span>
        );
    }
    return (
        <span data-actor="org" data-density="inline" {...nameMark()} className={cx('inline-flex min-w-0 items-center gap-2', className)}>
            <i aria-hidden="true" data-actor-glyph="" className="fa-solid fa-building shrink-0 text-[10px] text-actor" />
            <span className="min-w-0 truncate text-[12px] font-medium text-ink">{name}</span>
            <span className="sr-only">, the org</span>
        </span>
    );
}
