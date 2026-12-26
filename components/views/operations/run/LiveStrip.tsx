import React from 'react';
import type { HydratedOperation } from '../../../../types';
import { ActionButton, MonoLabel, Segmented } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import type { OpAbilities } from '../shell/shellModel';
import OpRadioPanel from '../OpRadioPanel';
import { OpChannelPeople } from '../OpDiscordChannel';
import { WikiText } from '../../wiki/reader/WikiText';
import { isLiveStatusWord, LIVE_STATUS_TONE } from './liveStatus';
import LiveClock from './LiveClock';
import { activePhaseOf } from './runModel';
import { useEncounterSheet } from '../../intel/collection/useEncounterSheet';
import { opEncounterContext } from './opEncounter';

/** Live's two views (direction B): the Desk (the default) and the Board, one press away. */
export type LiveShow = 'desk' | 'board';

/**
 * Live's strip: what everyone on a live operation reads, between the Command bar and the view. The mission clock, the phase and
 * the op status (the run staff's are their Command bar's), the rules of engagement, and the Desk and Board switch, with the
 * board's marks counted. Someone not on the roster has no You bar, so the op net, Log contact (the host org's `intel:create`
 * holders) and, for the run staff, the Discord channel's people sit here.
 */
export default function LiveStrip({ operation, abilities, show, onShow }: {
    operation: HydratedOperation;
    abilities: OpAbilities;
    /** What the view shows; null while a panel (Seat someone, Take a seat, the ledger) fills it, so neither is said. */
    show: LiveShow | null;
    onShow: (show: LiveShow) => void;
}) {
    const phase = abilities.runStaff ? null : activePhaseOf(operation);
    const marks = operation.boardElementsUnavailable === true ? 0 : (operation.boardElements ?? []).length;
    const roe = operation.roe?.trim() ?? '';
    return (
        <section aria-label="The operation, live" className="shrink-0 rounded-[13px] border border-line bg-panel" data-testid="live-strip">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2">
                <span className="flex items-baseline gap-2">
                    <LiveClock start={operation.activeStartTime} className="font-mono text-[21px] font-bold tabular-nums text-ok" testId="live-clock" />
                    <MonoLabel size="xs" tone="faint" className="tracking-[0.14em]">Mission clock</MonoLabel>
                </span>
                {phase && (
                    <span className="min-w-0" data-testid="live-phase">
                        <MonoLabel as="span" size="xs" tone="accent" className="block tracking-[0.14em]">Phase {phase.index} of {phase.total}</MonoLabel>
                        <span className="block max-w-[18rem] truncate text-[13px] font-semibold text-ink">{phase.phase.name}</span>
                    </span>
                )}
                {!abilities.runStaff && operation.liveStatus && isLiveStatusWord(operation.liveStatus) && (
                    <span className={cx('inline-flex items-center gap-2 rounded-[10px] border px-3 py-1.5 font-mono text-[10.5px] font-semibold uppercase tracking-[0.12em]', LIVE_STATUS_TONE[operation.liveStatus])} data-testid="live-op-status">
                        <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
                        Op status · {operation.liveStatus}
                    </span>
                )}
                {roe !== '' && (
                    <p className="flex min-w-0 max-w-full basis-[16rem] flex-1 items-baseline gap-2 text-[12.5px] text-ink-2" data-testid="live-roe">
                        <MonoLabel as="span" size="xs" weight="bold" tone="accent" className="shrink-0 tracking-[0.14em]">ROE</MonoLabel>
                        <span className="min-w-0 line-clamp-1"><WikiText text={roe} segments={operation.textLinks?.roe} unavailable={operation.textLinksUnavailable} /></span>
                    </p>
                )}
                {roe === '' && <span className="flex-1" aria-hidden="true" />}
                {!abilities.onRoster && (
                    <>
                        <OpRadioPanel operation={operation} layout="bar" />
                        <LogContact operation={operation} abilities={abilities} />
                        {abilities.runStaff && <OpChannelPeople operation={operation} look="chip" />}
                    </>
                )}
                {/* The board's home on Live (secondary, one press away); while it shows, the board is its own home. */}
                <span className="flex items-center gap-2.5" data-op-home={show === 'board' ? undefined : 'board'}>
                    {marks > 0 && <MonoLabel size="xs" tone="faint" className="tabular-nums tracking-[0.1em]" data-testid="live-board-marks">{marks === 1 ? '1 mark' : `${marks} marks`}</MonoLabel>}
                    <Segmented size="sm" label="Show" value={show ?? ''} onChange={(v) => onShow(v as LiveShow)}
                        options={[{ value: 'desk', label: 'Desk' }, { value: 'board', label: 'Board' }]} data-testid="live-show" />
                </span>
            </div>
        </section>
    );
}

/** A contact logged from the live op. The host org's members only: an ally's member files into their own org's Intelligence. */
function LogContact({ operation, abilities }: { operation: HydratedOperation; abilities: OpAbilities }) {
    const encounter = useEncounterSheet();
    if (!(abilities.host && encounter.may)) return null;
    return (
        <>
            <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-crosshairs" />} onClick={() => encounter.open(opEncounterContext(operation))} data-testid="live-log-contact">
                Log contact
            </ActionButton>
            {encounter.sheet}
        </>
    );
}
