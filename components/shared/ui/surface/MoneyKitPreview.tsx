import React, { useState } from 'react';
import MonoLabel from './MonoLabel';
import Money from './Money';
import CommitBar from './CommitBar';
import CategoryBar from './CategoryBar';
import TrendComb from './TrendComb';
import SignedLine from './SignedLine';
import CopyValue from './CopyValue';
import ChoiceCard from './ChoiceCard';
import { ModuleNavSpecimen } from './KitPreviewNav';
import StatStrip from './StatStrip';
import OwedRow from './OwedRow';
import ActionButton from './ActionButton';
import AgeingBars from './AgeingBars';
import BeforeAfter from './BeforeAfter';
import FigureCard from './FigureCard';
import NumberedStep from './NumberedStep';
import { compactAuec, formatAuec } from '../../../../lib/money';

/** Nothing here reads state or represents a real organization. */

function Block({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="mb-9">
            <MonoLabel as="h3" size="sm" tone="faint" className="mb-3.5">{title}</MonoLabel>
            {children}
        </section>
    );
}

const exact = (v: number) => `${formatAuec(v) ?? ''} aUEC`;
const short = (v: number) => compactAuec(v) ?? '';

export default function MoneyKitPreview() {
    const [purpose, setPurpose] = useState<string | null>('op_earnings');
    const [preset, setPreset] = useState<string | null>('open');
    const [hull, setHull] = useState<string | null>(null);
    return (
        <div className="px-6 py-10" data-kit-money="">
            <MonoLabel size="md" tone="accent">Finances</MonoLabel>
            <h2 className="mt-2 mb-8 text-[22px] font-bold text-ink">Money, typeset (example data)</h2>

            <Block title="ModuleHeader · Finances">
                <ModuleNavSpecimen
                    module="finances"
                    counts={{ desk: 2 }}
                    urgent={{ desk: true }}
                    actions={<><ActionButton variant="ghost" size="sm">Export</ActionButton><ActionButton variant="primary" size="sm">Record a deposit</ActionButton></>}
                />
            </Block>

            <Block title="Money · sizes">
                <div className="flex flex-wrap items-end gap-10">
                    <Money amount={7_412_500} size="hero" />
                    <Money amount={1_902_000} size="lg" sign="signed" />
                    <Money amount={9_240_000} size="row" />
                    <p className="text-[13px] text-ink-2">Paying this leaves <Money amount={6_925_000} size="inline" unit /> available.</p>
                </div>
            </Block>

            <Block title="Money · sign three ways">
                <div className="flex flex-col items-start gap-2.5">
                    <Money amount={840_000} sign="flow" />
                    <Money amount={-412_000} sign="flow" />
                    <Money amount={0} sign="flow" paired />
                </div>
            </Block>

            <Block title="Money · four states">
                <div className="flex flex-wrap items-start gap-10">
                    <Money amount={840_000} sign="signed" state="confirmed" />
                    <Money amount={840_000} sign="signed" state="pending" />
                    <Money amount={840_000} size="lg" state="pending" />
                    <Money amount={95_000} sign="signed" state="rejected" />
                    <Money amount={840_000} sign="signed" state="reversed" />
                </div>
            </Block>

            <Block title="CommitBar · committed">
                <div className="max-w-[460px] space-y-6">
                    <CommitBar free={7_412_500} promised={1_827_500} />
                    <CommitBar free={200_000} promised={0} size="sm" freeLabel="Free" promisedLabel="Promised" />
                </div>
            </Block>

            <Block title="CategoryBar · categories">
                <div className="max-w-[760px] space-y-6">
                    <CategoryBar
                        caption="Money out by category (example)"
                        format={short}
                        exact={exact}
                        segments={[
                            { key: 'payout', label: 'Payout', value: 2_100_000 },
                            { key: 'repairs', label: 'Repairs', value: 1_400_000 },
                            { key: 'kit_supply', label: 'Kit & supply', value: 1_870_000 },
                            { key: 'insurance', label: 'Insurance', value: 500_000 },
                            { key: 'unsorted', label: 'Unsorted', value: 310_000, hatched: true },
                        ]}
                    />
                    <CategoryBar
                        caption="Hulls by readiness (example)"
                        size="sm"
                        segments={[
                            { key: 'ready', label: 'Ready', value: 14, tone: 'ok' },
                            { key: 'repair', label: 'In repair', value: 3, tone: 'warn' },
                            { key: 'lost', label: 'Lost', value: 1, tone: 'risk' },
                        ]}
                    />
                </div>
            </Block>

            <Block title="TrendComb · weeks">
                <div className="grid max-w-[640px] grid-cols-1 gap-8 sm:grid-cols-2">
                    <TrendComb caption="Net per week (example)" format={exact} bars={[180, 260, 90, 520, 230, 140, 330, 210].map((v, i) => ({ key: `w${i}`, label: `Week ${i + 1}`, value: v * 1000 }))} />
                    <TrendComb caption="Net per week with a loss (example)" format={exact} bars={[180, -260, 90, 520, -130, 140, 330, 210].map((v, i) => ({ key: `n${i}`, label: `Week ${i + 1}`, value: v * 1000 }))} />
                </div>
            </Block>

            <Block title="SignedLine · fixed format">
                <div className="max-w-[360px] space-y-4">
                    <SignedLine name="Cdr Vale" variant="framed" />
                    <SignedLine name="Cdr Vale" when="14 Sep 2026 21:40" />
                </div>
            </Block>

            <Block title="CopyValue · plain and held">
                <div className="max-w-[640px] overflow-hidden rounded-xl border border-accent-line divide-y divide-accent-line">
                    <CopyValue label="To" value="LYRAR_BANK" />
                    <CopyValue label="Reference" value="LYRA-8F2KQ" tone="accent" />
                </div>
            </Block>

            <Block title="ChoiceCard · chips, cards">
                <div className="max-w-[760px] space-y-7">
                    <ChoiceCard
                        name="kit-purpose"
                        legend="What is it for?"
                        variant="chip"
                        value={purpose}
                        onChange={setPurpose}
                        options={[
                            { value: 'op_earnings', title: 'Op earnings' },
                            { value: 'cargo_sale', title: 'Cargo sale' },
                            { value: 'contract', title: 'Contract' },
                            { value: 'dues_gifts', title: 'Dues & gifts' },
                        ]}
                    />
                    <ChoiceCard
                        name="kit-preset"
                        legend="Who sees the money?"
                        value={preset}
                        onChange={setPreset}
                        options={[
                            { value: 'open', title: 'Open books', badge: 'Today', sentence: 'Every member reads the ledger.', consequence: '412 members can read every entry.' },
                            { value: 'officers', title: 'Officers only', sentence: 'Members see their own money only.', consequence: '407 members would lose the ledger.' },
                        ]}
                    />
                    <ChoiceCard
                        name="kit-hull"
                        legend="Which hull? (Fleet, example)"
                        columns={3}
                        value={hull}
                        onChange={setHull}
                        options={[
                            { value: 'a', title: 'Anvil Carrack', icon: 'fa-shuttle-space', sentence: 'Ready · Port Olisar' },
                            { value: 'b', title: 'RSI Constellation', icon: 'fa-shuttle-space', sentence: 'In repair' },
                            { value: 'c', title: 'Drake Cutlass', icon: 'fa-shuttle-space', sentence: 'Ready · Lorville' },
                        ]}
                    />
                </div>
            </Block>

            <Block title="StatStrip · operator">
                <StatStrip
                    cells={[
                        { key: 'earned', label: 'Earned', value: '+3,420,000', tone: 'ok' },
                        { key: 'costs', label: 'Costs', value: '−430,000', tone: 'risk', operator: '−' },
                        { key: 'pool', label: 'Net pool', value: '2,990,000', operator: '=' },
                    ]}
                />
            </Block>

            <Block title="OwedRow · rail tile">
                <div className="max-w-[300px] space-y-2.5">
                    <OwedRow kind="action" variant="rail" at="2026-10-02T12:00:00Z" title="Deposits to confirm" detail="1,340,000 aUEC · oldest 3d" tile={{ icon: 'fa-inbox', tone: 'accent', count: 5 }} onOpen={() => undefined} cta={{ label: 'Open', hot: true }} className="rounded-xl border border-accent-line" />
                    <OwedRow kind="action" variant="rail" at="2026-10-04T12:00:00Z" title="Withdrawals to pay" detail="487,500 aUEC requested" tile={{ icon: 'fa-inbox', tone: 'mute', count: 2 }} onOpen={() => undefined} className="rounded-xl border border-line" />
                </div>
            </Block>

            <Block title="AgeingBars · ageing">
                <AgeingBars
                    className="max-w-[280px]"
                    buckets={[
                        { key: 'day', label: '< 24h', count: 2, tone: 'ok' },
                        { key: 'days', label: '1–3d', count: 3, tone: 'warn' },
                        { key: 'week', label: '3–7d', count: 0, tone: 'warn' },
                        { key: 'old', label: '> 7d', count: 1, tone: 'risk' },
                    ]}
                />
            </Block>

            <Block title="BeforeAfter · before and after">
                <div className="max-w-[280px] space-y-2.5">
                    <BeforeAfter label="Balance" before={9_240_000} after={10_742_000} />
                    <BeforeAfter label="Available" before={7_412_500} after={7_412_500} />
                    <BeforeAfter label="Held" before={9_240_000} after={8_852_000} />
                </div>
            </Block>

            <Block title="FigureCard · figure">
                <div className="grid max-w-[760px] grid-cols-1 gap-3 sm:grid-cols-[1.4fr_1fr_1fr]">
                    <FigureCard focal tone="ok" label="The org owes me" figure={<Money amount={190_272} size="lg" sign="signed" />} sub="1 payout · since 11 Sep" />
                    <FigureCard label="I've paid in" figure={<Money amount={2_140_000} size="lg" />} sub="All time · 9 deposits" />
                    <FigureCard tone="warn" label="Waiting on an officer" figure={<Money amount={840_000} size="lg" state="pending" />} sub="1 claim · since 2 Oct" />
                </div>
            </Block>

            <Block title="NumberedStep · steps">
                <div className="flex max-w-[560px] flex-col gap-5">
                    <NumberedStep n={1} title="Name the account" done hint="One is enough to start.">
                        <div className="rounded-[10px] border border-line bg-well px-4 py-3 text-[13px] text-ink">General</div>
                    </NumberedStep>
                    <NumberedStep n={2} title="Which alt is it?">
                        <div className="rounded-[10px] border border-line bg-well px-4 py-3 font-mono text-[13px] text-ink">EXAMPLE_BANK</div>
                    </NumberedStep>
                    <NumberedStep n={3} title="Which account, and on whose behalf" optional />
                </div>
            </Block>
        </div>
    );
}
