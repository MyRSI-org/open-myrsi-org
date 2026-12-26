import React from 'react';
import { ActionButton, Modal } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { INSTRUMENT_CARDS, offeredInstruments, type Instrument } from './instruments';

/**
 * "Which one do I use?": the Legislation header's New, when the viewer may start more than one instrument. Three cards,
 * each the one sentence that tells them apart and how long it takes, each a button that opens its own form in one tap;
 * each offered ONLY to whoever may start it (a motion: gov:manage or a proposing seat; a bill: a proposing seat; an order:
 * a seat that can issue orders; and its page shown in this government). Hidden, never greyed.
 */
const CARDS = INSTRUMENT_CARDS;

export default function InstrumentChooser({ may, onPick, onClose }: {
    may: Readonly<Record<Instrument, boolean>>;
    onPick: (kind: Instrument) => void;
    onClose: () => void;
}) {
    const offered = offeredInstruments(may);
    return (
        <Modal
            open
            onClose={onClose}
            title="Which one do I use?"
            footer={<ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>}
        >
            <ul className="flex flex-col gap-3" data-testid="instrument-chooser" aria-label="Start a motion, a bill or an order">
                {offered.map((k, i) => {
                    const c = CARDS[k];
                    return (
                        <li key={k} className="sf-enter" style={{ '--sf-stagger': `${i * 40}ms` } as React.CSSProperties}>
                            <button
                                type="button"
                                onClick={() => onPick(k)}
                                data-instrument={k}
                                aria-label={`${c.verb}: ${c.lead} ${c.rest}`}
                                className={cx(
                                    'group flex w-full flex-col gap-1.5 rounded-xl border border-line bg-panel px-4 py-3.5 text-left',
                                    'transition-[border-color,background-color,transform] duration-150 hover:border-accent-line hover:bg-panel-2 active:scale-[0.99]',
                                    'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line',
                                )}
                            >
                                <span className="flex items-center justify-between gap-3">
                                    <span className="flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-[0.1em] text-ink">
                                        <i className={cx('fa-solid text-[12px] text-accent', c.icon)} aria-hidden="true" />{c.title}
                                    </span>
                                    <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-faint">{c.badge}</span>
                                </span>
                                <span className="text-[13px] leading-[1.5] text-ink-2">
                                    <strong className="font-semibold text-ink">{c.lead}</strong>{` ${c.rest}`}
                                </span>
                                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-accent">
                                    {c.verb}
                                    <i className="fa-solid fa-arrow-right text-[10px] transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none" aria-hidden="true" />
                                </span>
                            </button>
                        </li>
                    );
                })}
            </ul>
        </Modal>
    );
}
