import React from 'react';
import { CLAIM_LEVELS, type ClaimLevel } from '../../../../lib/fleet/claim';
import { Modal } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { RUNG } from '../fleetModel';

/**
 * The claim ladder, opened from My hangar, Register and a hull's record. A private hull IS counted, never named;
 * every booking of a member's hull asks its owner; loans fly under a loan record. Below 640px the four rungs are four
 * cards. `current` lifts the column of the level a hull is on.
 */
type Cell = { yes: true } | { no: true } | { words: string };
const YES: Cell = { yes: true };
const NO: Cell = { no: true };
const w = (words: string): Cell => ({ words });

const LADDER_ROWS: ReadonlyArray<{ key: string; label: string; cells: Readonly<Record<ClaimLevel, Cell>> }> = [
    { key: 'counted', label: 'Counted in totals', cells: { private: w('Yes, unnamed'), visible: YES, pledged: YES, loanable: YES } },
    { key: 'readiness', label: 'In readiness', cells: { private: NO, visible: w('Listed only'), pledged: w('With you aboard'), loanable: w('With any crew') } },
    { key: 'book', label: 'Bookable', cells: { private: NO, visible: w('Once pledged'), pledged: w('With your approval'), loanable: w('With your approval') } },
    { key: 'without', label: 'Flown without you', cells: { private: NO, visible: NO, pledged: NO, loanable: w('On loan') } },
    { key: 'sees', label: 'Shared details', cells: { private: w('Count only'), visible: w('All but loadout notes'), pledged: w('All but loadout notes'), loanable: w('All') } },
];

function CellView({ cell }: { cell: Cell }) {
    if ('yes' in cell) return <><i className="fa-solid fa-check text-ok" aria-hidden="true" /><span className="sr-only">Yes</span></>;
    if ('no' in cell) return <><i className="fa-solid fa-xmark text-risk" aria-hidden="true" /><span className="sr-only">No</span></>;
    return <span>{cell.words}</span>;
}

export function LadderTable({ current }: { current?: ClaimLevel | null }) {
    return (
        <div data-testid="claim-ladder">
            <div className="hidden sm:block overflow-hidden rounded-xl border border-line">
                <table className="w-full table-fixed border-collapse text-[12.5px]">
                    <caption className="sr-only">Visibility levels compared</caption>
                    <colgroup><col className="w-[22%]" />{CLAIM_LEVELS.map((l) => <col key={l} />)}</colgroup>
                    <thead>
                        <tr>
                            <td className="border-b border-line" />
                            {CLAIM_LEVELS.map((l) => (
                                <th key={l} scope="col" data-current={l === current || undefined}
                                    className={cx('border-b border-l border-line px-4 py-3.5 text-left align-top font-normal', l === current && 'bg-accent-soft')}>
                                    <i className={cx('fa-solid text-[13px]', RUNG[l].icon, l === current ? 'text-accent' : 'text-mute')} aria-hidden="true" />
                                    <span className="mt-2 block text-[13.5px] font-semibold text-ink">{RUNG[l].label}</span>
                                    <span className="mt-1 block text-[12px] text-mute">{RUNG[l].line}</span>
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {LADDER_ROWS.map((row) => (
                            <tr key={row.key} className="border-b border-line-2 last:border-b-0">
                                <th scope="row" className="px-4 py-3 text-left font-normal text-ink-2">{row.label}</th>
                                {CLAIM_LEVELS.map((l) => (
                                    <td key={l} className={cx('border-l border-line px-3 py-3 text-center text-ink-2', l === current && 'bg-accent-soft text-ink')}>
                                        <CellView cell={row.cells[l]} />
                                    </td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <ul className="sm:hidden flex flex-col gap-3">
                {CLAIM_LEVELS.map((l) => (
                    <li key={l} className={cx('rounded-xl border p-4', l === current ? 'border-accent bg-accent-soft' : 'border-line bg-panel-2')}>
                        <p className="flex items-center gap-2 text-[14px] font-semibold text-ink">
                            <i className={cx('fa-solid text-[12px]', RUNG[l].icon, l === current ? 'text-accent' : 'text-mute')} aria-hidden="true" />
                            {RUNG[l].label}
                            <span className="font-normal text-[12px] text-mute">{RUNG[l].line}</span>
                        </p>
                        <dl className="mt-2.5 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 text-[12.5px]">
                            {LADDER_ROWS.map((row) => (
                                <React.Fragment key={row.key}>
                                    <dt className="text-mute">{row.label}</dt>
                                    <dd className="text-right text-ink-2"><CellView cell={row.cells[l]} /></dd>
                                </React.Fragment>
                            ))}
                        </dl>
                    </li>
                ))}
            </ul>
            <div className="mt-4">
                <p className="rounded-lg border-l-2 border-accent bg-accent-soft px-4 py-3 text-[12.5px] leading-[1.5] text-ink-2">Set by the owner only. Officers can request a pledge.</p>
            </div>
        </div>
    );
}

export default function ClaimLadder({ open, onClose, current = null }: { open: boolean; onClose: () => void; current?: ClaimLevel | null }) {
    return (
        <Modal open={open} onClose={onClose} title="Visibility levels" size="page">
            <LadderTable current={current} />
        </Modal>
    );
}
