import React, { ReactNode } from 'react';
import { SettingNest } from './Setting';
import { cx } from './cx';

export interface SettingFamilyProps {
    /** Names the family for assistive tech: the parent's name. */
    label: string;
    /**
     * The parent switch: a compact Setting. Its own title line carries the family's state (its `aside`) and, while
     * it is off, its line names what it holds: the members are not drawn then, so the parent is where they are found.
     */
    parent: ReactNode;
    /**
     * Whether the parent is on. The members are drawn only then: a parent that is off hides them
     * (hide, never grey), and their own switches wait under it.
     */
    open: boolean;
    /** The members, each a compact Setting, drawn as nested rows under the parent's rule, keyed by its own id. */
    members: ReadonlyArray<{ key: string; content: ReactNode }>;
    /** One short line under the family, while open. */
    note?: ReactNode;
    /**
     * A view-transition-name for the family (a CSS ident, unique on the page), so a flip that opens or closes it can
     * move it as one piece inside the caller's View Transition (lib/motion.ts withViewTransition).
     */
    transitionName?: string;
    className?: string;
}

const InfoGlyph = () => (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true" className="flex-none mt-px">
        <circle cx="8" cy="8" r="6.5" />
        <path d="M8 7.2v4M8 4.8v.1" />
    </svg>
);

/**
 * A parent switch and the settings that live under it, read as one family (Logistics 1m: Logistics over
 * Quartermaster, Warehouse and Blueprints). Open, the parent heads it in an accent-lined box whose wash fades in (a
 * ::before layer, so the fade is opacity and folds under reduced motion with every other transition); the members
 * hang under one rule as nested rows divided by hairlines, the same pattern a compact Setting's own children use, and
 * enter with the parent. Off, the parent is a plain row like its siblings and nothing else of the family is drawn.
 *
 * It only lays out: each member is a full compact Setting with its own switch, confirm and permission, and the
 * caller decides what `open` is (the parent's switch as the server reads it).
 */
export default function SettingFamily({ label, parent, open, members, note, transitionName, className = '' }: SettingFamilyProps) {
    return (
        <div
            role="group"
            aria-label={label}
            data-setting-family=""
            data-open={open ? 'true' : 'false'}
            style={transitionName ? { viewTransitionName: transitionName } : undefined}
            className={cx(open && 'px-3 sm:px-[18px] py-[14px] flex flex-col gap-3', className)}
        >
            <div
                data-setting-family-parent=""
                className={cx(
                    'relative isolate rounded-xl border transition-[border-color] duration-200',
                    'before:absolute before:inset-0 before:-z-10 before:rounded-[inherit] before:pointer-events-none',
                    'before:bg-linear-to-r before:from-accent-soft before:to-transparent before:transition-opacity before:duration-300',
                    open ? 'border-accent-line before:opacity-100 starting:before:opacity-0' : 'border-transparent before:opacity-0',
                )}
            >
                {parent}
            </div>
            {open && members.length > 0 && (
                <SettingNest>
                    <ul
                        role="list"
                        className={cx(
                            'ml-2 pl-3 sm:ml-[37px] sm:pl-4 border-l-2 border-line-2 flex flex-col divide-y divide-line-2',
                            '[&>li]:py-3 [&>li:first-child]:pt-1 [&>li:last-child]:pb-1',
                            'transition-[opacity,translate] duration-200 starting:opacity-0 starting:-translate-y-1',
                        )}
                    >
                        {members.map((m) => <li key={m.key}>{m.content}</li>)}
                    </ul>
                </SettingNest>
            )}
            {open && note != null && (
                <p className="flex items-start gap-2 rounded-lg border border-dashed border-line-strong px-3.5 py-2.5 text-[12px] leading-[1.5] text-mute">
                    <InfoGlyph />
                    <span>{note}</span>
                </p>
            )}
        </div>
    );
}
