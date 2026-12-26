import React, { ReactNode, useState } from 'react';
import Surface from './Surface';
import MonoLabel from './MonoLabel';
import ActionButton from './ActionButton';
import Comb from './Comb';
import LevelBar from './LevelBar';
import Dial from './Dial';
import PlaceLabel from './PlaceLabel';
import QueueRow from './QueueRow';
import { EraConfirm } from './Era';
import { ModuleNavSpecimen } from './KitPreviewNav';
import Tally from './Tally';
import StoreDoor from './StoreDoor';

/**
 * DEV-ONLY: the Logistics kit parts (1o) for `/__kit`, mounted by KitPreview. Example data only; nothing here reads
 * state or calls an RPC. Kept in its own file so the lanes that add kit parts the same week touch KitPreview by one
 * import and one line each.
 */

function Section({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section className="flex flex-col gap-4">
            <MonoLabel as="h2" size="lg" tone="dim">{title}</MonoLabel>
            {children}
        </section>
    );
}

export default function KitPreviewLogistics() {
    const [started, setStarted] = useState<string | null>(null);
    const [replay, setReplay] = useState(0);
    return (
        <Surface kind="console" className="min-w-0">
            <div className="px-6 py-10 flex flex-col gap-10 max-w-[760px]">
                <div>
                    <MonoLabel size="md" tone="accent">Logistics · the material layer</MonoLabel>
                    <h2 className="font-sans font-bold tracking-tight text-[22px] text-ink mt-2">Comb, level, dial, place, queue, era</h2>
                    <p className="text-[12.5px] text-mute mt-1.5">Example data.</p>
                </div>

                <Section title="Comb · one tooth per unit, empty teeth to the level">
                    <div key={replay} className="flex flex-col gap-3">
                        <Comb held={{ good: 4, worn: 2, damaged: 1 }} level={12} words="7 here · 6 out" showConditions size="md" />
                        <Comb held={{ good: 3 }} level={25} />
                        <Comb held={{ good: 9, worn: 3 }} level={12} />
                        <Comb held={{ good: 2, broken: 1 }} />
                        <Comb held={{ good: 30, worn: 6 }} level={40} showConditions />
                    </div>
                    <div><ActionButton variant="ghost" size="sm" onClick={() => setReplay((n) => n + 1)}>Play again</ActionButton></div>
                </Section>

                <Section title="LevelBar · bulk against the level">
                    <div className="flex flex-col gap-3">
                        <LevelBar held={3400} level={3000} unit="SCU" />
                        <LevelBar held={1240} level={3000} unit="SCU" />
                        <LevelBar held={400} level={3000} unit="SCU" />
                        <LevelBar held={800} level={null} unit="SCU" />
                        <LevelBar held={1240} level={3000} unit="SCU" words="below" className="max-w-xs" />
                    </div>
                </Section>

                <Section title="Dial · 28 / 64 / 96, a centre slot, fills once">
                    <div key={replay} className="flex flex-wrap items-center gap-6">
                        <Dial value={29} max={31} size={28} label="29 of 31 back on time" />
                        <Dial value={29} max={31} size={64} label="29 of 31 back on time">29/31</Dial>
                        <Dial value={29} max={31} size={96} label="29 of 31 back on time">29/31</Dial>
                        <Dial value={6} max={11} size={64} tone="warn" label="6 of 11 ready">6/11</Dial>
                        <Dial value={1} max={4} size={64} tone="accent" label="1 of 4 seats filled">1/4</Dial>
                        <Dial value={0} max={0} size={64} tone="neutral" label="Nothing drawn yet">0</Dial>
                    </div>
                </Section>

                <Section title="PlaceLabel · path over label">
                    <div className="flex flex-col gap-3 max-w-sm">
                        <PlaceLabel name="Bay 3" path="Stanton > Crusader > Yela > Grim HEX" />
                        <PlaceLabel name="Main Hangar" path="Stanton > ArcCorp > Area18" variant="inline" />
                        <PlaceLabel name="Area18" path="Stanton > ArcCorp > Area18" />
                        <PlaceLabel name="Aboard the Albatross" />
                    </div>
                </Section>

                <Section title="QueueRow · count, title, meta, chevron">
                    <div className="rounded-[13px] border border-line bg-panel divide-y divide-line-2 overflow-hidden">
                        <QueueRow count={6} title="Kit requests" meta="Oldest waiting 2 days · M. Sovik ×2" hot />
                        <QueueRow count={3} title="Withdrawal requests" meta="2,400 SCU across 3 asks" />
                        <QueueRow count={2} title="Overdue kit, not chased" meta="One 9 days out" metaTone="risk" tone="risk" />
                        <QueueRow count={0} title="Craft requests on the board" meta="None open" />
                        <QueueRow count={null} title="Kit requests" />
                    </div>
                </Section>

                <Section title="EraConfirm · one signed action">
                    {started ? (
                        <div className="flex items-center gap-3">
                            <MonoLabel size="sm" tone="ok">Started: {started}</MonoLabel>
                            <ActionButton variant="ghost" size="sm" onClick={() => setStarted(null)}>Again</ActionButton>
                        </div>
                    ) : (
                        <EraConfirm
                            next={4}
                            phrase="START ERA 4"
                            rows={[
                                { tone: 'risk', icon: 'fa-arrow-down-long', title: '142 kit lines and 11,480 SCU to zero', detail: 'One ledger entry per line, reason wipe' },
                                { tone: 'ok', icon: 'fa-shield-halved', title: 'Q-Records, places, catalogue and levels kept', detail: '34 open issuances close as wiped' },
                                { tone: 'neutral', icon: 'fa-list-check', title: 'A rebuild list from your own levels', detail: 'You held 12 medium armour and 25 cure packs' },
                            ]}
                            reach="Members holding kit and every logistics manager are told."
                            holders="Undo within 7 days."
                            onStart={(name) => setStarted(name)}
                        />
                    )}
                </Section>
                <Section title="ModuleHeader · one header across Logistics, a store's pages as tabs">
                    <ModuleNavSpecimen
                        module="logistics"
                        initial="warehouse"
                        counts={{ quartermaster: 6, warehouse: 3, blueprints: 4 }}
                        urgent={{ quartermaster: true }}
                        pageCounts={{ 'warehouse.withdrawals': 3, 'quartermaster.requests': 6 }}
                        meta="4 places · 11,480 SCU held"
                    />
                </Section>
                {/* The Q-Record's counters. */}
                <Section title="Tally · named counts that tick up once">
                    <div className="flex flex-wrap items-center gap-6 rounded-xl border border-line bg-panel px-5 py-4">
                        <Dial value={29} max={31} size={64} tone="ok" label="29 of 31 back on time">29/31</Dial>
                        <Tally
                            key={replay}
                            items={[
                                { key: 'ontime', label: 'On time', value: 29, tone: 'ok' },
                                { key: 'late', label: 'Late', value: 1, tone: 'warn' },
                                { key: 'damaged', label: 'Damaged', value: 1, tone: 'warn' },
                                { key: 'off', label: 'Written off', value: 0, tone: 'mute' },
                            ]}
                        />
                    </div>
                    <Tally size="sm" tick="none" items={[{ key: 'a', label: 'Here', value: 7 }, { key: 'b', label: 'Out', value: 6, tone: 'warn' }, { key: 'c', label: 'Units', value: 1240 }]} />
                </Section>
                <Section title="StoreDoor · a store, its figures and the work waiting there">
                    <div className="grid grid-cols-1 gap-4">
                        <StoreDoor
                            icon="fa-shield-halved"
                            name="Quartermaster"
                            purpose="Kit the org lends out"
                            onOpen={() => undefined}
                            figures={[
                                { key: 'shelf', label: 'On the shelf', value: 77 },
                                { key: 'out', label: 'Signed out', value: 17 },
                                { key: 'overdue', label: 'Overdue', value: 2, tone: 'risk', onSelect: () => undefined, selectWords: 'See the overdue kit' },
                            ]}
                            lines={<p><b className="font-semibold text-warn">6 kit requests</b> wait on you. Oldest waiting 2 days.</p>}
                            act={{ label: 'Work requests', count: 6, onSelect: () => undefined }}
                        />
                        <StoreDoor
                            icon="fa-boxes-stacked"
                            name="Warehouse"
                            purpose="Commodities the org holds. Ask to draw some for a job."
                            onOpen={() => undefined}
                            figures={[
                                { key: 'held', label: 'SCU held', value: 11480 },
                                { key: 'places', label: 'Places', value: null },
                                { key: 'asks', label: 'Your asks', value: 0 },
                            ]}
                            lines={<p>Nothing waiting on you.</p>}
                            act={{ label: 'Withdraw commodities', count: null, onSelect: () => undefined }}
                        />
                    </div>
                </Section>
            </div>
        </Surface>
    );
}
