import React from 'react';
import { ActionButton, MonoLabel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import type { MoveLine } from './commsBoardModel';
import type { OutcomeStrip } from './useCommsBoardActs';

/*
 * The board's strips, under a page's header: what is held, what is in its undo window, then what the last orders came to, each
 * a polite status. Dispatch draws them over its three columns, OPERATE › Comms over the board it holds for a comms manager
 * without Dispatch; the window and the answers are useCommsBoardActs'.
 */

/** What is held: its picture, who, and what a target does with them; Esc or Cancel lets go. */
export const HeldStrip: React.FC<{ lead: React.ReactNode; title: string; hint: string; onCancel: () => void }> = ({ lead, title, hint, onCancel }) => (
    <div role="status" data-testid="assign-strip" className="shrink-0 flex items-center gap-3 px-5 py-3 bg-linear-to-r from-accent-soft to-transparent border-b border-accent-line motion-safe:animate-rise">
        {lead}
        <div className="flex-1 min-w-0">
            <div className="text-[13px] font-semibold text-ink truncate">{title}</div>
            <MonoLabel as="div" size="xs" tone="accent" className="mt-1.5">{hint}</MonoLabel>
        </div>
        <ActionButton variant="ghost" size="sm" onClick={onCancel}>Esc · Cancel</ActionButton>
    </div>
);

/** The drop in its window, with Undo. A net order carries the move's glyph, a crew's the tick. */
export const PendingStrip: React.FC<{ net: boolean; message: string; onUndo: () => void }> = ({ net, message, onUndo }) => (
    <div role="status" data-testid="assigned-strip" className="shrink-0 flex items-center gap-3 px-5 py-3 bg-linear-to-r from-ok/10 to-transparent border-b border-ok/30 motion-safe:animate-rise">
        <i className={cx('fa-solid text-[14px] shrink-0', net ? 'fa-arrow-right-to-bracket text-accent' : 'fa-circle-check text-ok')} aria-hidden="true" />
        <div className="flex-1 min-w-0 text-[13px] font-semibold text-ink truncate">{message}</div>
        <ActionButton variant="ok" size="sm" onClick={onUndo}>Undo</ActionButton>
    </div>
);

const OUTCOME_ICON: Record<MoveLine['tone'], string> = {
    ok: 'fa-circle-check text-ok',
    accent: 'fa-paper-plane text-accent',
    risk: 'fa-circle-xmark text-risk',
};

/** The orders' answers in their sentences, newest first, each dismissed by its reader. */
export const OutcomeStrips: React.FC<{ outcomes: readonly OutcomeStrip[]; onDismiss: (id: number) => void }> = ({ outcomes, onDismiss }) => (
    <>
        {outcomes.map((o) => (
            <div
                key={o.id}
                role="status"
                data-testid="outcome-strip"
                className={cx(
                    'shrink-0 flex items-start gap-3 px-5 py-3 border-b motion-safe:animate-rise',
                    o.lines.some((l) => l.tone === 'risk') ? 'bg-linear-to-r from-risk/10 to-transparent border-risk/30' : 'bg-linear-to-r from-ok/10 to-transparent border-ok/30',
                )}
            >
                <ul className="flex-1 min-w-0 flex flex-col gap-1.5">
                    {o.lines.map((l) => (
                        <li key={l.text} data-outcome={l.outcome} className="flex items-start gap-2.5 text-[13px] font-semibold leading-snug text-ink">
                            <i className={cx('fa-solid mt-[2px] text-[13px] shrink-0', OUTCOME_ICON[l.tone])} aria-hidden="true" />
                            <span className="min-w-0">{l.text}</span>
                        </li>
                    ))}
                </ul>
                <button
                    type="button"
                    onClick={() => onDismiss(o.id)}
                    aria-label="Dismiss"
                    className="size-7 shrink-0 inline-flex items-center justify-center rounded-md text-dim hover:text-ink hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
                >
                    <i className="fa-solid fa-xmark text-[12px]" aria-hidden="true" />
                </button>
            </div>
        ))}
    </>
);
