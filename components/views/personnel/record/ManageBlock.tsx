import React, { ReactNode } from 'react';
import { MonoLabel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { ENTER_CLASS, enterDelay } from './recordFormat';

/**
 * One block of the record's Manage tab: a mono title and its controls. `danger` is the console's CONSEQUENCES
 * block: the risk frame and title, for the acts that change what a person can do.
 *
 * Each block is its own container (`@container/block`), so what it holds lays itself out by the block's width, never
 * the viewport's: a block in a column of three keeps its controls stacked, a block across the whole tab sets them
 * side by side. It rises in turn when the tab opens (`enterIndex`), folded by both reduce rules.
 */
export default function ManageBlock({ title, children, testId, tone = 'default', enterIndex, busy = false }: {
    title: string;
    children: ReactNode;
    testId?: string;
    tone?: 'default' | 'danger';
    enterIndex?: number;
    /** Its controls are still on their way (the member's details): said to assistive tech, never a disabled control. */
    busy?: boolean;
}) {
    return (
        <section
            className={cx(
                '@container/block rounded-[13px] border px-4 py-3.5 min-w-0',
                tone === 'danger' ? 'border-risk/35 bg-risk/5' : 'border-line bg-panel',
                enterIndex !== undefined && ENTER_CLASS,
            )}
            style={enterIndex !== undefined ? enterDelay(enterIndex) : undefined}
            aria-busy={busy || undefined}
            data-manage-block={testId ?? title}
        >
            <MonoLabel as="h3" size="sm" tone={tone === 'danger' ? 'risk' : 'accent'} weight="bold" className="mb-2.5">{title}</MonoLabel>
            <div className="flex flex-col gap-2 min-w-0">{children}</div>
        </section>
    );
}

/**
 * A block's row that is a real button: 44 px tall on touch, the kit's focus ring; the block's width in a narrow block,
 * its own width in a wide one. `disabled` is for a state that passes (a cooldown, said beside it), never a missing
 * permission — a control the viewer may not use is not drawn.
 */
export function ManageButton({ icon, children, onClick, tone = 'default', busy = false, disabled = false }: {
    icon: string;
    children: ReactNode;
    onClick: () => void;
    tone?: 'default' | 'danger';
    busy?: boolean;
    disabled?: boolean;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            disabled={busy || disabled}
            aria-busy={busy || undefined}
            className={`w-full @lg/block:w-auto @lg/block:self-start min-h-11 lg:min-h-9 flex items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-[color,background-color] duration-150 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line disabled:opacity-60 ${tone === 'danger' ? 'text-risk hover:bg-risk/10' : 'text-ink-2 hover:bg-ghost hover:text-ink'}`}
        >
            <i className={`fa-solid ${busy ? 'fa-circle-notch animate-spin' : icon} w-4 text-center text-[12px] ${tone === 'danger' ? '' : 'text-dim'}`} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{children}</span>
        </button>
    );
}
