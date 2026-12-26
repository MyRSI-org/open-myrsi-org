import React, { useState } from 'react';
import MonoLabel from './MonoLabel';
import { ModuleNavSpecimen } from './KitPreviewNav';
import StepRail from './StepRail';
import LevelBar from './LevelBar';
import DivisionGrid from './DivisionGrid';
import EmptyChair from './EmptyChair';
import RankedBallot, { type RankedChoice } from './RankedBallot';
import SignedLine from './SignedLine';
import StatusChip from './StatusChip';
import StatementRow from './StatementRow';
import BenchCard from './BenchCard';

/**
 * The serif for what a body agreed, the passage rail, the division grid, the quorum line, the signed line, the empty
 * chair, the ranked ballot and the one loop (the pulse on an open vote's dot). Nothing here reads state or represents a
 * real organization.
 */

function Card({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) {
    return (
        <section className="flex min-w-0 flex-col gap-4 rounded-[14px] border border-line bg-panel px-5 py-5">
            <div className="min-h-[52px]">{children}</div>
            <div>
                <h3 className="text-[15px] font-semibold text-ink">{title}</h3>
                <MonoLabel size="xs" tone="faint" className="mt-1 block">{sub}</MonoLabel>
            </div>
        </section>
    );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="mb-9">
            <MonoLabel as="h3" size="sm" tone="faint" className="mb-3.5">{title}</MonoLabel>
            {children}
        </section>
    );
}

const BILL = [
    { key: 'draft', label: 'Draft' }, { key: 'proposed', label: 'Proposed' }, { key: 'debate', label: 'Debate' },
    { key: 'voting', label: 'Voting', count: { done: 3, of: 7 } }, { key: 'decided', label: 'Decided' },
];
const ELECTION = [
    { key: 'nominations', label: 'Nominations', note: 'Closed 12 Sep · 3 stood' },
    { key: 'voting', label: 'Voting', note: 'Closes in 2 days, at 20:00 on 17 Sep' },
    { key: 'count', label: 'Count' }, { key: 'certify', label: 'Certify' },
];
const MOTION = [{ key: 'open', label: 'Open', count: { done: 5, of: 7 } }, { key: 'decided', label: 'Decided' }];

// A hearing's statements in turn and its bench, on example people (no roster: plain chips, no links).
const OKONKWO = { id: 9001, name: 'CPO Okonkwo' };
const VANCE = { id: 9002, name: 'T. Vance' };
const KRAUS = { id: 9003, name: 'A. Kraus' };
const RAGHUNATHAN = { id: 9004, name: 'Lt Raghunathan' };
const BENCH_CHECKS: readonly string[] = [
    'Holds a seat that can judge cases',
    'Not a party to the case, and did not bring it',
    'Not the subject, the complainant or anyone named in a statement',
    "Not in the member's chain of command",
    'Did not make the decision being challenged',
];

const CANDIDATES: readonly RankedChoice[] = [
    { key: 'kraus', name: 'Ander Kraus', statement: "I've run the salvage books for a year. Same again, with receipts." },
    { key: 'vance', name: 'Teodor Vance', statement: 'Every payout published within a day. No exceptions.' },
    { key: 'priya', name: 'Priya Raghunathan' },
];

export default function GovernmentKitPreview() {
    const [order, setOrder] = useState<string[]>(CANDIDATES.map((c) => c.key));
    const ranked = order.map((k) => CANDIDATES.find((c) => c.key === k)).filter((c): c is RankedChoice => !!c);
    return (
        <div className="px-6 py-10" data-kit-government="">
            <MonoLabel size="md" tone="accent">Government</MonoLabel>
            <h2 className="mt-2 mb-8 text-[22px] font-bold text-ink">Motion and material (example data)</h2>

            <Block title="ModuleHeader · Government">
                <ModuleNavSpecimen module="government" initial="legislation" counts={{ elections: 1, legislation: 2, motions: 1 }} countWords={{ elections: 'open', legislation: 'open', motions: 'open' }} meta="9 officials · 2 vacant seats · Democratic Republic" />
            </Block>

            <div className="mb-9 grid gap-4 md:grid-cols-2 xl:grid-cols-3" data-kit-government-material="">
                <Card title="Serif is the institution" sub="Bills, motions, citations, the constitution">
                    <p className="font-serif text-[19px] font-semibold leading-snug text-ink">An Act concerning salvage...</p>
                </Card>
                <Card title="The passage rail" sub="One device, three instruments">
                    <StepRail variant="passage" steps={BILL} current="voting" label="The bill's passage (example)" />
                </Card>
                <Card title="The division grid" sub="One cell per seat, always all of them">
                    <DivisionGrid
                        label="The division (example)"
                        summary={false}
                        density="marks"
                        seats={[
                            { key: 'qm', office: 'Quartermaster-General', holder: 'CPO Okonkwo', vote: 'for' },
                            { key: 'a2', office: 'Assembly seat 2', holder: 'A. Kraus', vote: 'for' },
                            { key: 'a4', office: 'Assembly seat 4', holder: 'T. Vance', vote: 'against' },
                            { key: 'dir', office: 'Director', holder: 'Cdr Vale', vote: null },
                        ]}
                    />
                </Card>
                <Card title="The quorum line" sub="A threshold you can see approaching">
                    <LevelBar held={156} level={412} marker={144.2} markerLabel="Quorum 35%" words="none" />
                </Card>
                <Card title="The signed line" sub="Certification, veto, revocation, removal">
                    <SignedLine variant="framed" verb="Certified by" name="Lt Raghunathan" />
                </Card>
                <Card title="The empty chair" sub="Dashed outline, days counted">
                    <EmptyChair office="Treasurer" days={13} />
                </Card>
            </div>

            <Block title="StepRail variant=passage · bill, election, motion">
                <div className="flex flex-col gap-6 rounded-[14px] border border-line bg-panel px-5 py-5">
                    <StepRail variant="passage" steps={BILL} current="voting" label="A bill's passage (example)" />
                    <StepRail variant="passage" steps={ELECTION} current="voting" label="An election's passage (example)" />
                    <StepRail variant="passage" steps={MOTION} current="open" label="A motion's passage (example)" />
                </div>
            </Block>

            <Block title="LevelBar marker · the quorum line, under it and over it; share · a turnout with no quorum">
                <div className="flex flex-col gap-4 rounded-[14px] border border-line bg-panel px-5 py-5">
                    <LevelBar held={156} level={412} marker={144.2} markerLabel="Quorum 35%" words="below" />
                    <LevelBar held={98} level={412} marker={144.2} markerLabel="Quorum 35%" words="below" />
                    <LevelBar share held={5} level={7} words="below" />
                </div>
            </Block>

            <Block title="DivisionGrid · by seat, in public (empty seats included)">
                <DivisionGrid
                    label="The division (example)"
                    seats={[
                        { key: 'qm', office: 'Quartermaster-General', holder: 'CPO Okonkwo', vote: 'for' },
                        { key: 'a2', office: 'Assembly seat 2', holder: 'A. Kraus', vote: 'for' },
                        { key: 'a4', office: 'Assembly seat 4', holder: 'T. Vance', vote: 'against' },
                        { key: 'dir', office: 'Director', holder: 'Cdr Vale', vote: null },
                        { key: 'a5', office: 'Assembly seat 5', holder: 'P. Raghunathan', vote: 'abstain' },
                        { key: 'a6', office: 'Assembly seat 6', holder: null, vote: null },
                    ]}
                />
            </Block>

            <Block title="EmptyChair · young, old, not known">
                <div className="flex flex-col gap-4 rounded-[14px] border border-line bg-panel px-5 py-5 sm:max-w-[420px]">
                    <EmptyChair office="Treasurer" days={13} />
                    <EmptyChair office="Quartermaster-General" days={4} />
                    <EmptyChair office="Speaker" days={null} />
                    <EmptyChair office="Treasurer" days={13} size="compact" />
                </div>
            </Block>

            <Block title="RankedBallot · drag, the grip's arrows, or Move up and Move down">
                <div className="max-w-[420px]">
                    <RankedBallot label="Rank the candidates (example)" choices={ranked} onReorder={setOrder} />
                </div>
            </Block>

            <Block title="Justice · StatementRow and BenchCard (24s): statements in turn, the awaiting row, the bench and its draw count">
                <div className="flex flex-col overflow-hidden rounded-[14px] border border-line bg-panel lg:flex-row" data-kit-justice="">
                    <div className="order-2 flex min-w-0 flex-1 flex-col gap-3 px-5 py-5 lg:order-1">
                        <MonoLabel size="xs" tone="faint">Statements · in turn</MonoLabel>
                        <ol className="flex flex-col gap-3">
                            <StatementRow role="Putting the case" person={OKONKWO} when="12 Sep" body="The order is unambiguous and the flight log shows one hull. The loss is not the point; the order is." />
                            <StatementRow role="The member" side="member" person={VANCE} when="13 Sep" body="The second hull turned back with a hardpoint fault after we'd jumped. I was already there and there was a crew in the water." />
                            <StatementRow role="Called to speak" person={KRAUS} when="13 Sep" edited body="I was the second hull. I turned back. That's on my ship, not on him." />
                            <StatementRow role="Reply" person={null} when="14 Sep" body="A former member's statement stands as it was taken." />
                            <StatementRow awaiting="the one putting the case, then the bench" />
                        </ol>
                    </div>
                    <div className="order-1 flex w-full flex-none flex-col gap-3 border-b border-line-2 px-4 py-4 lg:order-2 lg:w-[320px] lg:border-b-0 lg:border-l">
                        <MonoLabel size="xs" tone="faint">The bench · a Court</MonoLabel>
                        <BenchCard judges={[{ id: 'r', person: RAGHUNATHAN, office: 'Judge', termEnds: 'Mar 26' }]} checks={BENCH_CHECKS} eligibleCount={5} />
                        <MonoLabel size="xs" tone="faint" className="mt-2">The bench · a Tribunal, one seat left by a former member</MonoLabel>
                        <BenchCard
                            judges={[
                                { id: 'r', person: RAGHUNATHAN, office: 'Judge', termEnds: 'Mar 26' },
                                { id: 'k', person: KRAUS, office: 'Judge', termEnds: null },
                                { id: 'f', person: null, office: 'Judge', termEnds: 'Jan 27' },
                            ]}
                            checks={BENCH_CHECKS.slice(0, 2)}
                            eligibleCount={4}
                        />
                    </div>
                </div>
            </Block>

            <Block title="The one loop · an open vote's dot">
                <div className="flex flex-wrap items-center gap-4">
                    <StatusChip word="Voting" dot live />
                    <StatusChip word="Counting" dot />
                    <StatusChip word="Failed" />
                </div>
            </Block>
        </div>
    );
}
