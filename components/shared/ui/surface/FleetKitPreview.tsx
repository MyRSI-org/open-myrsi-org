import React, { useState } from 'react';
import MonoLabel from './MonoLabel';
import { ModuleNavSpecimen } from './KitPreviewNav';
import StatStrip from './StatStrip';
import Comb from './Comb';
import WeekGrid from './WeekGrid';
import ChoiceCard from './ChoiceCard';
import FigureCard from './FigureCard';
import ScaleTile from './ScaleTile';
import FilterBar from './FilterBar';
import Pager from './Pager';
import TabStrip from './TabStrip';
import LoanCard from './LoanCard';
import RepairCard from './RepairCard';
import DiagramCard, { DiagramNewCard } from './DiagramCard';
import DiagramGrid, { DiagramLoose, DiagramScaleLegend, DiagramTile, ElementFrame } from './DiagramGrid';
import ShipGlyph, { ShipGlyphLegend } from './ShipGlyph';

/** Nothing here reads state or represents a real organization. */

function Block({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="mb-9">
            <MonoLabel as="h3" size="sm" tone="faint" className="mb-3.5">{title}</MonoLabel>
            {children}
        </section>
    );
}

const WEEK = new Date(2026, 8, 14);
const at = (day: number, hour: number) => new Date(WEEK.getTime() + day * 86_400_000 + hour * 3_600_000).toISOString();

export default function FleetKitPreview() {
    const [cell, setCell] = useState<string>('work');
    const [berth, setBerth] = useState<string | null>('a18');
    const [busy, setBusy] = useState('week');
    const [setupTab, setSetupTab] = useState('berths');
    return (
        <div className="px-6 py-10" data-kit-fleet="">
            <MonoLabel size="md" tone="accent">Fleet</MonoLabel>
            <h2 className="mt-2 mb-8 text-[22px] font-bold text-ink">Hulls, laid out (example data)</h2>

            <Block title="ModuleHeader · Fleet">
                <ModuleNavSpecimen module="fleet" initial="overview" counts={{ bookings: 2 }} />
            </Block>

            <Block title="StatStrip · funnel">
                <StatStrip
                    variant="funnel"
                    cells={[
                        { key: 'paper', label: 'On paper', value: 47, sub: 'hulls registered', tone: 'ink' },
                        { key: 'shared', label: 'Shared with the org', value: 31, sub: '16 kept private' },
                        { key: 'flyable', label: 'Flyable now', value: 22, sub: '6 need work · 3 lent' },
                        { key: 'crew', label: 'Crewable tonight', value: 'Not assessed', sub: 'Certifications arrive with Academy', tone: 'accent' },
                    ]}
                />
            </Block>

            <Block title="Comb · capacity">
                <div className="flex flex-wrap items-center gap-10">
                    <Comb held={6} capacity={8} />
                    <Comb held={1} capacity={1} />
                    <Comb held={9} capacity={8} />
                    <Comb held={31} capacity={40} size="md" />
                </div>
            </Block>

            <Block title="ChoiceCard · chips">
                <ChoiceCard
                    name="kit-berth"
                    legend="Where does it live"
                    legendStyle="label"
                    variant="chip"
                    value={berth}
                    onChange={setBerth}
                    options={[
                        { value: 'a18', title: 'Area18 · Hangar A' },
                        { value: 'eh', title: 'Everus Harbor · B-07' },
                        { value: 'nb', title: 'New Babbage' },
                        { value: 'none', title: 'Somewhere else', dashed: true },
                    ]}
                />
            </Block>

            <Block title="Bookings · the bar over the week (opens on the busy hulls)">
                <FilterBar
                    label="Filter the week (example)"
                    search={{ value: '', onChange: () => undefined, placeholder: 'Find a hull, owner or maker' }}
                    facets={[
                        { key: 'cap', name: 'Capability', value: null, options: [{ value: 'medical', label: 'Medical', count: 6 }], anyCount: 47, onChange: () => undefined },
                        { key: 'berth', name: 'Berth', icon: 'fa-location-dot', value: null, options: [{ value: '7', label: 'Area18 · Hangar A', count: 31 }], anyCount: 47, onChange: () => undefined },
                    ]}
                    quick={{
                        label: 'What the hull has this week (example)', value: busy, defaultValue: 'week', onChange: setBusy,
                        options: [
                            { key: 'all', label: 'Every hull', count: 47 }, { key: 'week', label: 'Busy this week', count: 4 }, { key: 'requested', label: 'Requested', count: 1 },
                            { key: 'held', label: 'Booked', count: 2 }, { key: 'reserved', label: 'Owner reserved', count: 1 }, { key: 'out', label: 'Lent', count: 1 },
                        ],
                        tone: (k) => (k === 'requested' ? 'warn' : k === 'out' ? 'info' : k === 'reserved' ? 'neutral' : 'accent'),
                    }}
                    count={{ shown: busy === 'all' ? 47 : 4, total: 47, noun: 'hulls', nounOne: 'hull', order: 'soonest first' }}
                    onClearAll={() => setBusy('week')}
                />
            </Block>

            <Block title="WeekGrid · a week">
                <WeekGrid
                    weekStart={WEEK}
                    caption="Hull bookings, week of 14 Sep (example)"
                    todayIndex={5}
                    onCell={() => undefined}
                    rows={[
                        { key: 'albatross', label: 'ALBATROSS', sub: 'Carrack · M. Sovik' },
                        { key: 'longwatch', label: 'LONG WATCH', sub: 'Terrapin · D. Okonkwo' },
                        { key: 'second', label: 'SECOND WIND', sub: 'Vulture · M. Sovik', tag: 'Needs work' },
                        { key: 'mercy', label: 'MERCY', sub: 'Cutlass Red · M. Sovik' },
                    ]}
                    blocks={[
                        { key: 'b1', row: 'albatross', startsAt: at(5, 20), endsAt: at(5, 23), label: 'Rusted Crown', state: 'held', onOpen: () => undefined },
                        { key: 'b0', row: 'albatross', startsAt: at(0, 10), endsAt: at(0, 14), label: 'Dawn Patrol · live', state: 'held', live: true },
                        { key: 'b2', row: 'longwatch', startsAt: at(2, 18), endsAt: at(3, 2), label: 'Requested', state: 'requested' },
                        { key: 'b3', row: 'second', startsAt: at(0, 0), endsAt: at(2, 0), label: 'Owner reserved', state: 'reserved' },
                        { key: 'b4', row: 'mercy', startsAt: at(0, 0), endsAt: at(7, 0), label: 'Lent · borrower not recorded', state: 'out' },
                    ]}
                />
            </Block>

            <Block title="LoanCard · overdue, out and carried">
                <div className="flex flex-col gap-3">
                    <LoanCard hull="MERCY" model="Drake Cutlass Red" lentBy="M. Sovik" heldBy="K. Arven" outSince="8 Sep" dueBack="12 Sep"
                        wentOut={{ word: 'Flyable', tone: 'ok' }} overdueDays={2}
                        note={{ text: 'Full med bay, two beds made up. Please refuel before you bring it back.', fromOwner: true }}
                        acts={[{ key: 'return', label: 'Record the return', primary: true, onClick: () => undefined }, { key: 'nudge', label: 'Nudge K. Arven', onClick: () => undefined }, { key: 'extend', label: 'Extend the loan', onClick: () => undefined }]} />
                    <LoanCard hull="FREELANCER" model="MISC Freelancer" lentBy="J. Vance" heldBy="T. Halloran" outSince="10 Sep" dueBack="Sun 20 Sep" wentOut={{ word: 'Needs work', tone: 'warn' }} />
                    <LoanCard hull="DRIFT" model="Drake Cutlass Black" lentBy={null} heldBy={null} outSince={null} dueBack={null} wentOut={null}
                        acts={[{ key: 'name', label: 'Name them', primary: true, onClick: () => undefined }, { key: 'back', label: 'It’s back', onClick: () => undefined }]} />
                </div>
            </Block>

            <Block title="RepairCard · open and in hand">
                <div className="flex flex-col gap-3">
                    <RepairCard hull="SECOND WIND" model="Aegis Vulture · M. Sovik" mark={{ text: 'Raised 11 days ago', tone: 'warn' }} waitedDays={11}
                        report={{ lead: 'Reported after Op BLACK SAND:', text: 'salvage arm jammed, power plant running hot.', tail: 'Nobody has picked the job up.' }}
                        acts={[{ key: 'take', label: 'Take the job', primary: true, onClick: () => undefined }, { key: 'assign', label: 'Assign someone', onClick: () => undefined }]} />
                    <RepairCard hull="FREELANCER" model="MISC Freelancer · org-owned" mark={{ text: 'D. Okonkwo has it', tone: 'neutral' }}
                        facts={[{ key: 'fault', label: 'What is wrong', value: 'Shield generator' }, { key: 'parts', label: 'Parts', value: 'Drawn from Logistics' },
                            { key: 'cost', label: 'Cost', value: '240,000 aUEC' }, { key: 'account', label: 'Paid from', value: 'Operations account', tone: 'text-warn' }]} />
                </div>
            </Block>

            <Block title="DiagramCard · attached, stored, a template, and New diagram">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <DiagramCard name="RUSTED CROWN task force" kind="Formation" line="9 hulls · attached to RUSTED CROWN" marks={{ ships: 9, slots: 0, withheld: 0 }} lit onOpen={() => undefined} />
                    <DiagramCard name="Home defence rotation" kind="Task" line="4 hulls · 2 empty slots · 1 kept private" marks={{ ships: 4, slots: 2, withheld: 1 }} onOpen={() => undefined}
                        acts={[{ key: 'rename', label: 'Rename', onClick: () => undefined }, { key: 'template', label: 'Save as template', onClick: () => undefined }, { key: 'archive', label: 'Archive', onClick: () => undefined }]} />
                    <DiagramCard name="Convoy order" kind="Template · Formation" line="11 empty slots" marks={{ ships: 0, slots: 11, withheld: 0 }} onOpen={() => undefined}
                        acts={[{ key: 'use', label: 'Use it', onClick: () => undefined }]} />
                    <DiagramNewCard onClick={() => undefined} />
                </div>
            </Block>

            <Block title="DiagramGrid · ElementFrame, DiagramTile and CrewRing: a wall, a card and a stacked list by @container">
                <div className="flex flex-col gap-4">
                    {['wall', 'max-w-[640px]', 'max-w-[360px]'].map((w) => (
                        <div key={w} className={w === 'wall' ? undefined : w}>
                            <DiagramGrid cols={13} rows={8} label="RUSTED CROWN task force (example)">
                                <ElementFrame area={{ col: 0, row: 0, cols: 8, rows: 3 }} name="ALPHA" purpose="Search" line="3 of 5 crew" lineTone="warn">
                                    <DiagramTile area={{ col: 0, row: 0, cols: 3, rows: 2 }} origin={{ col: 0, row: 0 }} kind="hull" name="ALBATROSS" model="RSI Carrack · Large" rung="Pledge" state={{ word: 'Needs work', tone: 'warn' }} crew={{ have: 2, of: 4 }} />
                                    <DiagramTile area={{ col: 3, row: 0, cols: 1, rows: 1 }} origin={{ col: 0, row: 0 }} kind="hull" name="LONG WATCH" model="Anvil Terrapin · Small" rung="Loan out" state={{ word: 'Ready', tone: 'ok' }} crew={{ have: 1, of: 1 }} />
                                    <DiagramTile area={{ col: 4, row: 0, cols: 1, rows: 1 }} origin={{ col: 0, row: 0 }} kind="empty" want="Medical · Small" hint="Drop a ship or ask for one" />
                                </ElementFrame>
                                <ElementFrame area={{ col: 0, row: 4, cols: 6, rows: 2 }} name="CHARLIE" purpose="Escort" line="0 of 3 hulls" hollow>
                                    <DiagramTile area={{ col: 0, row: 4, cols: 1, rows: 1 }} origin={{ col: 0, row: 4 }} kind="empty" want="Escort · Small" />
                                    <DiagramTile area={{ col: 2, row: 4, cols: 1, rows: 1 }} origin={{ col: 0, row: 4 }} kind="empty" want="Escort · Small" />
                                    <DiagramTile area={{ col: 4, row: 4, cols: 1, rows: 1 }} origin={{ col: 0, row: 4 }} kind="withheld" />
                                </ElementFrame>
                                <DiagramLoose>
                                    <DiagramTile area={{ col: 10, row: 0, cols: 2, rows: 1 }} kind="hull" name="APOLLO MEDIVAC" model="RSI Apollo · Medium" rung="Org-owned" state={{ word: 'On loan', tone: 'info' }} />
                                </DiagramLoose>
                            </DiagramGrid>
                        </div>
                    ))}
                    <DiagramScaleLegend />
                </div>
            </Block>

            <Block title="ShipGlyph · every size, an empty slot, a size not known, and the key (Fleet at a glance)">
                <div className="flex flex-col gap-3">
                    <span className="flex items-end gap-3 text-ink-2">
                        {(['vehicle', 'snub', 'small', 'medium', 'large', 'capital'] as const).map((s) => <ShipGlyph key={s} size={s} />)}
                        <ShipGlyph size="medium" empty />
                        <ShipGlyph size={null} />
                    </span>
                    <ShipGlyphLegend />
                </div>
            </Block>

            <Block title="Pager · hulls">
                <Pager page={1} pages={2} total={47} noun="hulls" nounOne="hull" onPage={() => undefined} label="Hull pages (example)" />
            </Block>

            <Block title="Setup · page tabs">
                <TabStrip items={[{ key: 'berths', label: 'Berths' }, { key: 'groups', label: 'Command groups', badge: 12, tone: 'warn' }]} value={setupTab} onChange={setSetupTab} aria-label="Setup (example)" />
            </Block>

            <Block title="FigureCard · count">
                <ul role="group" aria-label="Hulls by condition (example)" className="grid grid-cols-2 gap-3 md:grid-cols-4">
                    {([
                        { key: 'flyable', label: 'Flyable', value: 22, tone: 'ok', selectable: false },
                        { key: 'work', label: 'Needs work', value: 6, tone: 'warn', focal: true },
                        { key: 'repair', label: 'In repair', value: 0, tone: 'info' },
                        { key: 'gone', label: 'Destroyed', value: null, tone: 'risk', selectable: false },
                    ] as const).map((c) => {
                        const lit = c.value !== null && c.value > 0;
                        const narrows = !('selectable' in c);
                        return (
                            <li key={c.key} className="flex">
                                <FigureCard className="flex-1" label={c.label} count={c.value} dot={c.tone} tone={lit ? c.tone : 'neutral'}
                                    focal={'focal' in c && lit} onSelect={narrows ? () => setCell(c.key) : undefined} pressed={narrows && cell === c.key} />
                            </li>
                        );
                    })}
                </ul>
            </Block>

            <Block title="ScaleTile · sizes">
                <div className="flex items-end gap-3">
                    {['Vehicle', 'Snub', 'Small', 'Medium', 'Large', 'Capital'].map((w, i) => (
                        <span key={w} className="flex flex-col items-center gap-1.5">
                            <ScaleTile step={i} label={w} tone={i === 4 ? 'accent' : 'neutral'} />
                            <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-faint">{w}</span>
                        </span>
                    ))}
                    <span className="flex flex-col items-center gap-1.5">
                        <ScaleTile step={null} label="Size not known" />
                        <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-faint">Not known</span>
                    </span>
                </div>
            </Block>
        </div>
    );
}
