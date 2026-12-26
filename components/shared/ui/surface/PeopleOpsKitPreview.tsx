import React, { useState } from 'react';
import MonoLabel from './MonoLabel';
import StatusChip from './StatusChip';
import Chip from './Chip';
import StageBoard, { type StageCardDef, type StageDef } from './StageBoard';
import SealBand from './SealBand';
import WithheldRow from './Withheld';
import MemberChip from './MemberChip';
import SanctionList, { type SanctionLine } from './SanctionList';
import { hrSanctionLines } from './sanctionListMeasure';

/** The court's own lines, example words only. */
const COURT_LINES: SanctionLine[] = [
    { key: 'order_revoke', kind: 'order_revoke', split: 'applies', icon: 'fa-scroll', label: 'An order struck down', consequence: 'The standing order stops binding from the judgment.' },
    { key: 'ban_review', kind: 'ban_review', split: 'recommends', icon: 'fa-gavel', label: 'A ban reviewed', consequence: 'Lands on the ban desk as owed work.' },
];

function SanctionListDemo() {
    const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(['conduct', 'org_removal']));
    const [days, setDays] = useState(14);
    const toggle = (key: string, next: boolean) => setChosen((s) => {
        const n = new Set(s);
        if (next) n.add(key); else n.delete(key);
        return n;
    });
    const lines: SanctionLine[] = hrSanctionLines({ rankApplies: false }).map((l) => (l.kind === 'suspension'
        ? { ...l, detail: <label className="flex items-center gap-2 text-[12.5px] text-ink-2">For <input type="number" min={1} max={90} value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-16 rounded-md border border-line bg-well px-2 py-1 text-ink" /> days</label> }
        : l));
    return (
        <div className="flex flex-col gap-6">
            <SanctionList lines={lines} chosen={chosen} onToggle={toggle} />
            <p className="text-[12px] text-mute" data-testid="people-ops-kit-sanctions">{`${chosen.size} chosen`}</p>
            <div className="rounded-[10px] border border-line bg-panel p-4">
                <SanctionList lines={hrSanctionLines({ rankApplies: true })} chosen={new Set(['conduct', 'fine', 'unit_transfer'])} finances={false} />
            </div>
            <SanctionList lines={hrSanctionLines({ rankApplies: true })} courtLines={COURT_LINES} chosen={new Set()} onToggle={() => undefined} appliesTitle="The app does these" recommendsTitle="These are recommendations" />
        </div>
    );
}

/**
 * The stage board (drag a card, or Tab to its "Move to" and pick any other stage; one move each), the seal band over a
 * sealed case and along a sealed register row, a withheld case with its age, and a former member's chip in its three
 * densities, and the sanction list; choosing lines (Tab and Space), a chosen line's detail, a read-back with Finances off,
 * and the court's additive lines. Nothing here reads state or represents a real organization or person.
 */

function Block({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="mb-9">
            <MonoLabel as="h3" size="sm" tone="faint" className="mb-3.5">{title}</MonoLabel>
            {children}
        </section>
    );
}

const STAGES: StageDef[] = [
    { key: 'applied', label: 'Applied', tone: 'ok', alert: '1 over 7d' },
    { key: 'screening', label: 'Screening', tone: 'ok' },
    { key: 'interviewing', label: 'Interviewing', tone: 'info' },
    { key: 'offered', label: 'Offered', tone: 'accent' },
    { key: 'hired', label: 'Hired', tone: 'ok' },
];

const FACE = <i className="fa-solid fa-user" aria-hidden="true" />;
const CARDS: StageCardDef[] = [
    { id: 'a1', stage: 'applied', name: 'Example applicant one', sub: '@example_one', avatar: FACE, ageDays: 9, body: <span className="flex flex-wrap items-center gap-2"><Chip tone="risk" size="sm">9d untouched</Chip><span className="font-mono text-[10.5px] text-mute">Discord</span></span> },
    { id: 'a2', stage: 'applied', name: 'Example applicant two', sub: '@example_two', avatar: FACE, ageDays: 2, body: <span className="font-mono text-[10.5px] text-mute">Public page</span> },
    { id: 's1', stage: 'screening', name: 'Example applicant three', sub: '@example_three', avatar: FACE, flag: <Chip tone="ok" size="sm">4/4</Chip>, ageDays: 3, body: 'No standing against the handle' },
    { id: 'i1', stage: 'interviewing', name: 'Example applicant four', sub: '@example_four', avatar: FACE, ageDays: 1, body: 'Tonight 20:30 · panel of 2' },
    { id: 'o1', stage: 'offered', name: 'Example applicant five', sub: '@example_five', avatar: FACE, ageDays: 2, body: 'Offered a seat · waiting on their answer' },
];

export default function PeopleOpsKitPreview() {
    const [cards, setCards] = useState<StageCardDef[]>(CARDS);
    const [moves, setMoves] = useState(0);
    const move = (id: string, to: string) => {
        setCards((cs) => cs.map((c) => (c.id === id ? { ...c, stage: to, ageDays: 0 } : c)));
        setMoves((n) => n + 1);
    };
    return (
        <div className="mx-auto w-full max-w-[1480px] px-4 py-10 sm:px-6 lg:px-8" data-testid="people-ops-kit">
            <MonoLabel as="h2" size="md" tone="ink" weight="bold" className="mb-6">People Ops: the stage board, the seal band, a withheld case, a former member</MonoLabel>

            <Block title="Stage board (1f, 15g): drag, or Move to any stage; one move, one write">
                <StageBoard
                    label="Recruitment board"
                    stages={STAGES}
                    cards={cards}
                    onMove={move}
                    outcomes={[{ key: 'rejected', label: 'Rejected', count: 12, tone: 'risk' }, { key: 'withdrawn', label: 'Withdrawn', count: 4 }, { key: 'held', label: 'On hold', count: 2 }]}
                    outcomesNote="A decline asks for a reason and one line the applicant may be shown."
                />
                <p className="mt-2 text-[12px] text-mute" data-testid="people-ops-kit-moves">{`${moves} ${moves === 1 ? 'move' : 'moves'} written`}</p>
                <div className="mt-4">
                    <StageBoard label="Read-only board" stages={STAGES.slice(0, 3)} cards={CARDS.slice(0, 3)} />
                </div>
            </Block>

            <Block title="Seal band (1m, 15k): a sealed case, and a sealed register row">
                <div className="grid gap-4 md:grid-cols-2">
                    <SealBand readers={3} />
                    <SealBand />
                </div>
                <div className="mt-4 overflow-hidden rounded-[10px] border border-line bg-panel">
                    <SealBand variant="edge" />
                    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
                        <MonoLabel size="xs" tone="risk">Conduct</MonoLabel>
                        <span className="text-[13px] font-semibold text-ink">C-0181</span>
                        <StatusChip word="Sealed" size="sm" />
                        <MonoLabel size="xs" tone="dim" className="ml-auto">day 11</MonoLabel>
                    </div>
                </div>
            </Block>

            <Block title="Withheld with an age (15k): a case exists, sealed, and how long; never the subject">
                <div className="flex flex-col gap-2">
                    <WithheldRow variant="case" info={{ reason: 'Sealed', ageDays: 9 }} />
                    <WithheldRow variant="case" info={{ reason: 'Restricted', ageDays: 0 }} />
                </div>
            </Block>

            <Block title="Sanction list: what applies and what it recommends, each consequence before the click">
                <SanctionListDemo />
            </Block>

            <Block title="Former member (15e): a state of the chip, never a renderer of its own">
                <div className="flex flex-col gap-4">
                    <p className="text-[13px] text-ink-2">Assessed by <MemberChip former={4821} density="inline" />, 19 Sep 2026</p>
                    <MemberChip former={4821} density="row" meta="Flight lead · 147 operations" />
                    <MemberChip former={4821} density="card" meta="Flight lead · 147 operations" />
                </div>
            </Block>
        </div>
    );
}
