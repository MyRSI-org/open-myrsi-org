import React from 'react';
import ActionButton from './ActionButton';
import MonoLabel from './MonoLabel';
import { cx } from './cx';

/**
 * One drawn diagram in the library (Fleet 1m): a small picture of what is on it (its hulls as accent tiles, its empty
 * slots dashed, the hulls kept private as plain hatched marks; counts only, never a layout or a name), the kind word on
 * the picture, the name as the card's head (the accent) and the line under it ("9 hulls · attached to RUSTED CROWN"). A
 * diagram attached to an operation the reader may see is lit, as 1m draws the live one. The whole card opens the diagram
 * from its name (one control in the tab order); the acts sit under it, each only where the screen passes it (hidden,
 * never greyed). Presentational: the screen owns the read and the writes. `DiagramNewCard` is the dashed card that starts
 * one, for fleet staff only.
 */
export interface DiagramCardAct {
    key: string;
    label: string;
    onClick: () => void;
    loading?: boolean;
}

export interface DiagramCardProps {
    /** The diagram's name (free text a member wrote: it carries the capture marking). */
    name: string;
    /** "Formation", "Task", or "Template · Formation". */
    kind: string;
    /** What is on it, in words (the picture says the same, hidden from assistive tech). */
    line: string;
    marks: { ships: number; slots: number; withheld: number };
    /** Attached to an operation the reader may see. */
    lit?: boolean;
    onOpen?: () => void;
    acts?: readonly DiagramCardAct[];
    className?: string;
    'data-testid'?: string;
}

// One row on the narrowest card (1m draws one row).
const MARKS_MAX = 8;
// Tile sizes cycle so the picture reads as hulls of different sizes (1m), never as a layout.
const WIDTHS = [26, 15, 34, 11, 20, 11, 26, 15] as const;
const OPACITY = ['opacity-85', 'opacity-60', 'opacity-90', 'opacity-50', 'opacity-70'] as const;

function Picture({ marks, kind, lit }: Pick<DiagramCardProps, 'marks' | 'kind' | 'lit'>) {
    // Each kind on the diagram keeps at least one mark (a full card still shows its empty slots and its kept private).
    const want = [['ship', marks.ships], ['slot', marks.slots], ['kept', marks.withheld]] as const;
    const take: number[] = want.map(() => 0);
    let total = 0;
    want.forEach(([, n], i) => { if (n > 0 && total < MARKS_MAX) { take[i] = 1; total++; } });
    want.forEach(([, n], i) => { while (take[i] < n && total < MARKS_MAX) { take[i]++; total++; } });
    const items: Array<{ k: 'ship' | 'slot' | 'kept'; id: string }> = [];
    want.forEach(([k], i) => { for (let j = 0; j < take[i]; j++) items.push({ k, id: `${k}-${j}` }); });
    return (
        <div aria-hidden="true" data-diagram-picture=""
            className={cx('relative flex h-[84px] items-center gap-1.5 overflow-hidden border-b border-line-2 bg-well px-3 pb-5', lit && 'bg-radial-[at_20%_10%] from-accent-soft to-well to-65%')}>
            {items.map(({ k, id }, i) => {
                const w = WIDTHS[i % WIDTHS.length];
                const style = { width: w, height: Math.max(8, Math.round(w * 0.56)) };
                return (
                    <span key={id} data-mark={k} style={style}
                        className={cx('rounded-[3px]', k === 'ship' ? cx('bg-accent', OPACITY[i % OPACITY.length]) : k === 'slot' ? 'border border-dashed border-accent-line' : 'border border-line bg-[repeating-linear-gradient(135deg,var(--color-line)_0_2px,transparent_2px_5px)]')} />
                );
            })}
            <MonoLabel as="span" size="xs" tone="accent" weight="bold" className="absolute bottom-2.5 left-3 tracking-[0.1em]">{kind}</MonoLabel>
        </div>
    );
}

export default function DiagramCard({ name, kind, line, marks, lit = false, onOpen, acts = [], className = '', 'data-testid': testId }: DiagramCardProps) {
    return (
        <article data-testid={testId} data-diagram-card="" data-lit={lit ? 'true' : undefined}
            className={cx('relative flex flex-col overflow-hidden rounded-[11px] border bg-panel animate-rise', lit ? 'border-accent-line' : 'border-line', onOpen && 'hover:border-line-strong transition-colors duration-150', className)}>
            <Picture marks={marks} kind={kind} lit={lit} />
            <div className="flex flex-1 flex-col gap-1.5 p-3">
                <h3 className="text-[12.5px] font-semibold leading-[1.25] text-accent wrap-break-word" data-capture="classified">
                    {onOpen ? (
                        <button type="button" onClick={onOpen}
                            className="text-left outline-hidden after:absolute after:inset-0 after:rounded-[11px] focus-visible:after:outline-solid focus-visible:after:outline-2 focus-visible:after:outline-accent-line hover:underline underline-offset-2">
                            {name}
                        </button>
                    ) : name}
                </h3>
                <p className="text-[10.5px] leading-[1.4] text-mute" data-diagram-line="">{line}</p>
            </div>
            {acts.length > 0 && (
                <div className="relative z-10 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line-2 px-3 py-2" data-diagram-acts="">
                    {acts.map((a) => (
                        <ActionButton key={a.key} variant="link" size="sm" className="max-md:min-h-11" loading={a.loading} onClick={a.onClick} data-diagram-act={a.key}>
                            {a.label}
                        </ActionButton>
                    ))}
                </div>
            )}
        </article>
    );
}

/** The card that starts a diagram (1m's dashed "New diagram"), for fleet staff only: the screen draws it or nothing. */
export function DiagramNewCard({ onClick, 'data-testid': testId }: { onClick: () => void; 'data-testid'?: string }) {
    return (
        <button type="button" onClick={onClick} data-testid={testId} data-diagram-new=""
            className="flex min-h-[150px] flex-col items-center justify-center gap-1.5 rounded-[11px] border border-dashed border-line-strong bg-transparent p-4 text-center transition-colors duration-150 hover:border-accent-line hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line">
            <i className="fa-solid fa-plus text-[13px] text-accent" aria-hidden="true" />
            <span className="text-[12px] font-semibold leading-[1.3] text-ink-2">New diagram</span>
            <span className="text-[10px] leading-[1.4] text-mute">{"Blank, from a template, or from an operation's ORBAT"}</span>
        </button>
    );
}
