import React, { useId, useMemo, useState } from 'react';
import type { CataloguedPermission } from '../../../../../../lib/officeGrantContracts';
import { ActionButton, Modal, MonoLabel, TextInput } from '../../../../../shared/ui';
import { cx } from '../../../../../shared/ui/surface/cx';
import { CHOSEN, countWords, groupPermissions, wordsFor } from './officeGrantsModel';

/**
 * The permission picker both blocks open: the catalogue in its own words and groups, as the roles editor shows it,
 * filtered, each row a checkbox. The caller decides what is OFFERED (`options`: never a never-grantable or retired name,
 * and only what this editor may hand out); a name already chosen is listed so it can be taken away. At `max` an unchosen
 * row states the fact instead of offering a box (hidden, never greyed). Every tick changes the caller's draft at once;
 * nothing is saved here.
 */
export default function PermissionPicker({ open, title, consequence, options, chosen, max, limited = false, onToggle, onClose }: {
    open: boolean;
    title: string;
    consequence?: string;
    options: readonly CataloguedPermission[];
    chosen: ReadonlySet<string>;
    max: number;
    /** The editor is not on the system Admin set: only what their own set has is offered, and the picker says so once. */
    limited?: boolean;
    onToggle: (name: string) => void;
    onClose: () => void;
}) {
    const id = useId();
    const [filter, setFilter] = useState('');
    const groups = useMemo(() => groupPermissions(options, filter), [options, filter]);
    const full = chosen.size >= max;
    return (
        <Modal
            open={open}
            onClose={onClose}
            title={title}
            consequence={consequence}
            size="wide"
            footer={(
                <div className="flex w-full flex-wrap items-center justify-between gap-3">
                    <span className="text-[12.5px] tabular-nums text-mute" aria-live="polite">{countWords(chosen.size, max, CHOSEN)}</span>
                    <ActionButton className="min-h-11" onClick={onClose}>Done</ActionButton>
                </div>
            )}
        >
            <div className="flex flex-col gap-4" data-testid="permission-picker">
                <div className="relative">
                    <i className="fa-solid fa-magnifying-glass pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[11px] text-dim" aria-hidden="true" />
                    <TextInput type="search" aria-label="Filter permissions" placeholder="Filter permissions" value={filter} onChange={(e) => setFilter(e.target.value)} className="pl-8 py-2 max-md:min-h-11" />
                </div>
                {limited && <p className="text-[12.5px] text-mute" data-testid="picker-limited">Only permissions your own set has are listed.</p>}
                {full && <p role="status" className="text-[12.5px] text-warn" data-testid="picker-full">{`That's the most there can be (${max}). Take one away to add another.`}</p>}
                {groups.length === 0 && <p className="text-[13px] text-mute">No permission matches.</p>}
                {groups.map((g) => (
                    <section key={g.key} aria-labelledby={`${id}-${g.key}`}>
                        <div className="flex items-center gap-3">
                            {/* Ink on purpose: a group's label inside the card, under the card's accent header. */}
                            <MonoLabel as="h3" id={`${id}-${g.key}`} size="xs" weight="bold" tone="ink" className="tracking-[0.14em]">{g.label}</MonoLabel>
                            <span aria-hidden="true" className="h-px flex-1 bg-line-2" />
                        </div>
                        <ul className="mt-2.5 grid gap-2 md:grid-cols-2">
                            {g.perms.map((p) => {
                                const on = chosen.has(p.name);
                                const offer = on || !full;
                                const body = (
                                    <>
                                        {offer ? (
                                            <input
                                                type="checkbox"
                                                checked={on}
                                                onChange={() => onToggle(p.name)}
                                                className="mt-[3px] size-4 shrink-0 cursor-pointer accent-accent"
                                                aria-labelledby={`${id}-${p.name}-w`}
                                                aria-describedby={`${id}-${p.name}-n`}
                                            />
                                        ) : <i className="fa-solid fa-minus mt-[3px] w-4 shrink-0 text-center text-[11px] text-trace" aria-hidden="true" />}
                                        <span className="min-w-0 flex-1">
                                            <span id={`${id}-${p.name}-w`} className={cx('block text-[13px] font-semibold', on ? 'text-ink' : 'text-ink-2')}>{wordsFor(p)}</span>
                                            <span id={`${id}-${p.name}-n`} className="mt-0.5 block truncate font-mono text-[11px] text-faint">{p.name}</span>
                                        </span>
                                    </>
                                );
                                const cls = cx(
                                    'flex min-h-11 items-start gap-3 rounded-[11px] border px-3.5 py-3 transition-[background-color,border-color] duration-150',
                                    on ? 'border-accent-line/45 bg-accent-soft/60' : 'border-line bg-panel',
                                );
                                return (
                                    <li key={p.name} data-picker-option={p.name}>
                                        {offer ? <label className={cx(cls, 'cursor-pointer hover:border-line-strong')}>{body}</label> : <div className={cls}>{body}</div>}
                                    </li>
                                );
                            })}
                        </ul>
                    </section>
                ))}
            </div>
        </Modal>
    );
}
