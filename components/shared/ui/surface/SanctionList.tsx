import React, { ReactNode, useId } from 'react';
import { cx } from './cx';
import MonoLabel from './MonoLabel';
import { RECOMMENDS_NOTE, shownSanctionLines, type SanctionSplit } from './sanctionListMeasure';

/**
 * The SANCTION LIST. Two columns: "This applies", what the app carries out when the finding is recorded, and "This
 * recommends", what lands as owed work on somebody else's desk. Every line says its consequence in words under its
 * name, so a reader knows what each choice does before they make it; it is also the checkbox's description.
 *
 * Choosing: given `onToggle`, each line is a native checkbox (Tab between lines, Space to choose), the line's accent and a
 * tick marking it chosen; a chosen line draws its `detail` under it (the amount, the days, the rank). A `locked` line is
 * always part of the finding (drawn chosen, no control). Without `onToggle` the list reads back what was chosen, as 24t's
 * judgment does.
 *
 * Additive for Justice: `courtLines` are the court's own kinds, drawn in their column after the finding's lines and marked
 * `data-source="court"`. A module that is off takes its lines with it, hidden never greyed: `finances={false}` hides every
 * fine line, `government={false}` every Government line.
 */
export interface SanctionLine {
    key: string;
    kind: string;
    split: SanctionSplit;
    label: string;
    /** What happens, in words, drawn before the click. */
    consequence: string;
    /** A FontAwesome token, decorative. */
    icon?: string;
    /** Always part of it: drawn chosen, with no control. */
    locked?: boolean;
    /** Drawn under the line while it is chosen (its parameters). */
    detail?: ReactNode;
}

export interface SanctionListProps {
    lines: readonly SanctionLine[];
    /** The court's own lines, additive, each in its column after the finding's. */
    courtLines?: readonly SanctionLine[];
    /** Finances is on (default). Off: every fine line is hidden. */
    finances?: boolean;
    /** Government is on (default). Off: every Government line is hidden. */
    government?: boolean;
    /** The keys chosen. */
    chosen?: ReadonlySet<string>;
    /** Given: each line is a checkbox. Absent: the list reads back what was chosen. */
    onToggle?: (key: string, next: boolean) => void;
    /** The group's accessible name. */
    label?: string;
    appliesTitle?: string;
    recommendsTitle?: string;
    /** Under the recommendations (24t). Null draws none. */
    recommendsNote?: ReactNode | null;
    className?: string;
}

interface Placed extends SanctionLine { source: 'finding' | 'court' }

const KIT_FOCUS = 'peer-focus-visible:outline-solid peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent-line';

function LineBody({ line, chosen, selectable, consequenceId }: { line: Placed; chosen: boolean; selectable: boolean; consequenceId: string }) {
    const recommends = line.split === 'recommends';
    return (
        <span
            className={cx(
                'flex min-w-0 items-start gap-3 rounded-[10px] border px-3.5 py-3 transition-[border-color,background-color] duration-150',
                chosen
                    ? (recommends ? 'border-warn/60 bg-warn/10' : 'border-accent-line bg-accent-soft')
                    : (recommends ? 'border-warn/30 bg-panel' : 'border-line bg-panel'),
                selectable && !line.locked && 'cursor-pointer hover:border-line-strong',
                selectable && KIT_FOCUS,
            )}
        >
            <span aria-hidden="true" className={cx('mt-0.5 grid size-5 shrink-0 place-items-center rounded-md border text-[10px]',
                chosen ? (recommends ? 'border-warn bg-warn text-ground' : 'border-accent bg-accent text-pick-ink') : 'border-line-strong text-transparent')}
            >
                <i className={cx('fa-solid', line.locked ? 'fa-lock' : 'fa-check')} />
            </span>
            {line.icon && <i aria-hidden="true" className={cx('fa-solid mt-1 w-4 shrink-0 text-center text-[12px]', line.icon, recommends ? 'text-warn' : 'text-ok')} />}
            <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[13px] font-semibold text-ink">{line.label}</span>
                <span id={consequenceId} data-consequence="" className="text-[12px] leading-snug text-mute">{line.consequence}</span>
            </span>
            {line.locked && <MonoLabel size="xs" tone="dim" className="ml-auto shrink-0 pt-0.5">Always</MonoLabel>}
        </span>
    );
}

function Line({ line, chosen, onToggle }: { line: Placed; chosen: boolean; onToggle?: (key: string, next: boolean) => void }) {
    const consequenceId = useId();
    const selectable = !!onToggle;
    const shownChosen = chosen || !!line.locked;
    const attrs = { 'data-sanction-line': line.key, 'data-kind': line.kind, 'data-split': line.split, 'data-source': line.source, 'data-chosen': shownChosen ? '' : undefined };
    if (!selectable || line.locked) {
        // Read back, or always part of it: no control to operate.
        return (
            <li {...attrs} className="min-w-0">
                <LineBody line={line} chosen={shownChosen} selectable={false} consequenceId={consequenceId} />
                {shownChosen && line.detail && selectable && <div className="mt-2 pl-8">{line.detail}</div>}
            </li>
        );
    }
    return (
        <li {...attrs} className="min-w-0">
            <label className="block">
                <input
                    type="checkbox"
                    className="peer sr-only"
                    checked={chosen}
                    onChange={(e) => onToggle(line.key, e.target.checked)}
                    aria-describedby={consequenceId}
                />
                <LineBody line={line} chosen={chosen} selectable consequenceId={consequenceId} />
            </label>
            {chosen && line.detail && <div className="mt-2 pl-8" data-sanction-detail={line.key}>{line.detail}</div>}
        </li>
    );
}

function Column({ split, title, lines, chosen, onToggle, note, selectable }: {
    split: SanctionSplit; title: string; lines: readonly Placed[]; chosen: ReadonlySet<string>;
    onToggle?: (key: string, next: boolean) => void; note: ReactNode | null; selectable: boolean;
}) {
    const headId = useId();
    const recommends = split === 'recommends';
    const shown = selectable ? lines : lines.filter((l) => l.locked || chosen.has(l.key));
    return (
        <div role="group" aria-labelledby={headId} data-sanction-column={split} className="flex min-w-0 flex-col gap-2.5">
            <MonoLabel as="h4" id={headId} size="sm" tone={recommends ? 'warn' : 'ok'} weight="bold" className="flex items-center gap-2">
                <i aria-hidden="true" className={cx('fa-solid text-[11px]', recommends ? 'fa-hand-point-right' : 'fa-bolt')} />
                {title}
            </MonoLabel>
            {shown.length > 0 ? (
                <ul className="flex flex-col gap-2">
                    {shown.map((l) => <Line key={l.key} line={l} chosen={chosen.has(l.key)} onToggle={onToggle} />)}
                </ul>
            ) : (
                <p className="text-[12.5px] text-dim" data-sanction-none={split}>{selectable ? 'None for this finding.' : 'Nothing.'}</p>
            )}
            {recommends && note && shown.length > 0 && <p className="text-[12px] leading-snug text-mute">{note}</p>}
        </div>
    );
}

export default function SanctionList({
    lines, courtLines = [], finances = true, government = true, chosen, onToggle, label = 'Sanctions',
    appliesTitle = 'This applies', recommendsTitle = 'This recommends', recommendsNote = RECOMMENDS_NOTE, className = '',
}: SanctionListProps) {
    const all: Placed[] = shownSanctionLines([
        ...lines.map((l) => ({ ...l, source: 'finding' as const })),
        ...courtLines.map((l) => ({ ...l, source: 'court' as const })),
    ], { finances, government });
    const picked = chosen ?? new Set<string>();
    const selectable = !!onToggle;
    return (
        <fieldset data-sanction-list="" className={cx('min-w-0 border-0 p-0 m-0', className)}>
            <legend className="sr-only">{label}</legend>
            <div className="grid min-w-0 gap-5 md:grid-cols-2 md:gap-6">
                <Column split="applies" title={appliesTitle} lines={all.filter((l) => l.split === 'applies')} chosen={picked} onToggle={onToggle} note={null} selectable={selectable} />
                <Column split="recommends" title={recommendsTitle} lines={all.filter((l) => l.split === 'recommends')} chosen={picked} onToggle={onToggle} note={recommendsNote} selectable={selectable} />
            </div>
        </fieldset>
    );
}
