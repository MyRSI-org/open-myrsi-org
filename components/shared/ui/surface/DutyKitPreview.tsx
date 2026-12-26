import React, { useState } from 'react';
import MonoLabel from './MonoLabel';
import Panel from './Panel';
import CrewCard from './CrewCard';
import CoverGrid, { type CoverCell, type CoverLine } from './CoverGrid';
import { coverGapCount } from './dutyKitMeasure';

// The week of 19 Oct 2026, Monday first (example data).
const DAYS = ['2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24', '2026-10-25'];

const held = (name: string): CoverCell => ({ state: 'covered', holder: <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-ok">{name}</span> });

/** The element in one shape and the week's cover with its three cell states. Example data. */
export default function DutyKitPreview() {
    const [taken, setTaken] = useState<string | null>(null);
    const take = (what: string) => () => setTaken(what);
    const lines: CoverLine[] = [
        {
            key: 'med', label: 'Medical', window: '19:00 to 23:00',
            cells: [held('Doc'), held('Doc'), { state: 'gap', onTake: take('Wednesday, Medical') }, held('Kestrel'), held('Doc'),
                { state: 'covered', you: true, onDrop: take('Dropped Saturday') }, { state: 'gap', onTake: take('Sunday, Medical') }],
        },
        {
            key: 'sal', label: 'Salvage', window: '20:00 to 00:00',
            cells: [{ state: 'not-run' }, held('Magpie'), held('Magpie'), { state: 'not-run' }, held('Kraus'),
                { state: 'gap', onTake: take('Saturday, Salvage') }, { state: 'not-run' }],
        },
    ];
    const gaps = coverGapCount(lines);
    return (
        <div className="px-6 py-10 flex flex-col gap-6 max-w-[1100px]" data-testid="kit-duty">
            <MonoLabel size="md" tone="accent">Duty · the element and the cover</MonoLabel>
            <div className="grid gap-6 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)] items-start">
                <Panel padding="md" header={<MonoLabel as="h3" size="sm" tone="accent" weight="bold">What dispatch sees</MonoLabel>}>
                    <div className="flex flex-col gap-2.5">
                        <CrewCard kind="crew" name="Rescue 1" crewCount={3} hull="Cutlass Red" net="MED-NET" state="free" />
                        <CrewCard kind="crew" name="Salvage 2" crewCount={2} hull="Reclaimer" net="a net" state="tasked" taskedOn="Req #4471" />
                        <CrewCard kind="solo" name="T. Vance" capability="Escort" hull={null} state="free" />
                    </div>
                </Panel>
                <Panel
                    padding="md"
                    header={(
                        <div className="flex items-center gap-3">
                            <MonoLabel as="h3" size="sm" tone="accent" weight="bold" className="flex-1">This week’s cover</MonoLabel>
                            <MonoLabel size="xs" tone="risk">{`${gaps} gaps`}</MonoLabel>
                        </div>
                    )}
                >
                    <CoverGrid days={DAYS} zone="Europe/London" caption="Cover, week of 19 Oct (example)" lines={lines} />
                    {taken && <p className="mt-3 text-[12px] text-mute" role="status">{`Example: ${taken}`}</p>}
                </Panel>
            </div>
            <Panel padding="md" header={<MonoLabel as="h3" size="sm" tone="accent" weight="bold">Cover · unavailable</MonoLabel>} className="max-w-[640px]">
                <CoverGrid days={DAYS} zone="Europe/London" caption="Cover (example)" lines={[]} unavailable />
            </Panel>
        </div>
    );
}
