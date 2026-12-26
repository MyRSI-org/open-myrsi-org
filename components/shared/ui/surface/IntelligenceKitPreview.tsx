import React, { useState } from 'react';
import MonoLabel from './MonoLabel';
import StandingMark from './StandingMark';
import StandingScale from './StandingScale';
import ConfidencePips from './ConfidencePips';
import SubjectChip from './SubjectChip';
import { SubjectChipGateContext } from './subjectChipGate';
import WindowRail from './WindowRail';
import Dial from './Dial';
import WithheldRow from './Withheld';
import { STANDING_KEYS, CONFIDENCE_STEPS, timeLeftWords } from './intelMeasure';
import { classificationString } from '../../../../lib/classificationString';

/**
 * The threat word with its colour (the six words in six hues, Not checked, the one pulse), how sure the file is (four steps, no
 * record, not checked), the subject chip in its three densities with its peek (hover or focus an inline or row chip), the window
 * rail (a bulletin's window, a decay path, before and after), the dial's needle ("score 7 of 6"), the canonical classification
 * string and a withheld record (kind, level, date, a generic grantor, hatched; never a name or a count). Nothing here reads
 * state or represents a real organization.
 */

/** A verdict dial's centre, as 1m draws it: the score, the word in its hue, and the line it is measured against. */
function DialWords({ figure, word, line, tone, small = false }: { figure: string; word: string; line?: string; tone: string; small?: boolean }) {
    return (
        <span className="flex flex-col items-center gap-0.5">
            <span>{figure}</span>
            <span className={`font-mono ${small ? 'text-[8px]' : 'text-[8.5px]'} font-bold uppercase tracking-[0.12em] ${tone}`}>{word}</span>
            {line && <span className="font-mono text-[8px] font-medium uppercase tracking-[0.1em] text-mute">{line}</span>}
        </span>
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

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SUBJECT = '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const ORG_SUBJECT = '7a6b5c4d-3e2f-4a1b-9c8d-7e6f5a4b3c2d';

export default function IntelligenceKitPreview() {
    // One instant for the whole preview, so every rail and its words agree.
    const [now] = useState(() => Date.now());
    const [opened, setOpened] = useState<string | null>(null);
    const iso = (ms: number) => new Date(ms).toISOString();
    const gate = { canOpen: true, open: (id: string) => setOpened(id) };
    // Keyed by the threat words, so each segment wears its own word's hue (no tone given).
    const decay = [
        { key: 'hostile', label: 'Hostile', endsAt: iso(now + 9 * DAY) },
        { key: 'caution', label: 'Caution', endsAt: iso(now + 54 * DAY) },
        { key: 'watch', label: 'Watch', endsAt: iso(now + 114 * DAY) },
    ];
    const marking = classificationString('Confidential', ['SEC', 'NOFORN']);
    return (
        <div className="px-6 py-10" data-testid="kit-intelligence">
            <h2 className="mb-6 text-[20px] font-semibold text-ink">Intelligence · the material layer (example)</h2>

            <Block title="StandingMark · the six words, worst first, and Not checked">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                    {STANDING_KEYS.map((k) => <StandingMark key={k} standing={k} size="md" />)}
                    <StandingMark standing={null} size="md" />
                </div>
                <div className="mt-4 flex flex-wrap items-end gap-x-8 gap-y-4">
                    <StandingMark standing="hostile" size="lg" live detail="Computed · score 7 of 6" />
                    <StandingMark standing="caution" size="sm" />
                    <StandingMark standing="trusted" size="sm" />
                    <StandingMark standing={undefined} size="lg" detail="The assessment could not be read" />
                    <StandingMark standing="caution" size="xl" />
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3" data-testid="kit-ladder">
                    {STANDING_KEYS.map((k) => <StandingMark key={k} standing={k} mark="ladder" live={k === 'hostile'} />)}
                    <StandingMark standing={null} mark="ladder" />
                </div>
            </Block>

            <Block title="StandingScale · the score on its scale, a score past it, and a score not read">
                <div className="grid max-w-[720px] gap-6 md:grid-cols-2">
                    <StandingScale score={7} />
                    <StandingScale score={16} />
                    <StandingScale score={null} />
                </div>
            </Block>

            <Block title="ConfidencePips · four steps, no record, not checked">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                    {CONFIDENCE_STEPS.map((c) => <ConfidencePips key={c} step={c} />)}
                    <ConfidencePips step="none" />
                    <ConfidencePips step={null} />
                </div>
                <div className="mt-4 flex flex-wrap items-start gap-x-8 gap-y-3">
                    <ConfidencePips step="confirmed" size="sm" layout="stacked" />
                    <ConfidencePips step="corroborated" detail="3 independent reporters" />
                    <ConfidencePips step="single_source" word={false} />
                </div>
            </Block>

            <Block title="SubjectChip · inline, row, card; hover or focus a linked chip for its peek">
                <SubjectChipGateContext value={gate}>
                    <div className="flex max-w-[720px] flex-col gap-4">
                        <p className="text-[14px] text-ink-2">
                            Seen near the L1 marker:{' '}
                            <SubjectChip
                                density="inline"
                                subject={{ id: SUBJECT, handle: 'DeadeyeDrayton', kind: 'person', standing: 'hostile', confidence: 'confirmed', classification: marking, meta: 'Nine-Tails Collective · 11 records', watching: true, live: true }}
                                peek={{
                                    marking: classificationString('Secret', ['MED']),
                                    verdict: 'Confirmed · 4 reporters · fresh',
                                    advisory: { instruction: 'Do not engage single-ship. Report the sighting, break off, call it in on the org net.', signed: 'Advisory · Extreme · R. Vale, 11 Sep', tone: 'caution' },
                                    facts: [
                                        { label: 'Last seen', value: '2h ago', sub: 'Stanton L1' },
                                        { label: 'With us', value: '5 hostile', sub: '0 jobs flown', tone: 'standing' },
                                        { label: 'Flies with', value: 'Marrow_Vex', sub: '3 associates' },
                                    ],
                                    recent: [
                                        { key: 'a', icon: 'fa-eye', text: 'Sat on the far side of the L1 marker again. Broke off when our second bird dropped in.', meta: 'Sighting · 2h ago', by: 'Arden', waiting: true },
                                        { key: 'b', icon: 'fa-file-lines', text: 'Interdicted our medical run and demanded 40k to pass.', meta: 'Report · 5h ago', by: 'Tal' },
                                    ],
                                    more: '9 more in the file',
                                }}
                                actions={[{ key: 'sighting', label: 'Log a sighting', icon: 'fa-eye', onSelect: () => undefined }, { key: 'watch', label: 'Watch', icon: 'fa-thumbtack', onSelect: () => undefined }]}
                            />
                            {' '}on the approach.
                        </p>
                        <div className="max-w-[420px] rounded-[10px] border border-line bg-panel px-3 py-2.5">
                            <SubjectChip density="row" subject={{ id: ORG_SUBJECT, handle: 'Red-Wake Haulage', kind: 'org', standing: 'caution', classification: 'UNRESTRICTED', meta: '6 records' }} />
                        </div>
                        <div className="max-w-[520px] rounded-[12px] border border-line bg-panel p-3.5">
                            <SubjectChip density="card" subject={{ id: SUBJECT, handle: 'DeadeyeDrayton', kind: 'person', standing: 'hostile', confidence: 'confirmed', classification: marking, meta: 'Nine-Tails Collective · 11 records' }} />
                        </div>
                        <div className="max-w-[420px] rounded-[10px] border border-line bg-panel px-3 py-2.5">
                            {/* Not on file (no id): plain text, never a link, and no assessment to show. */}
                            <SubjectChip density="row" subject={{ id: null, handle: 'Wrenna_Kade', kind: 'person', meta: 'Not on file' }} />
                        </div>
                        <div className="max-w-[420px] rounded-[10px] border border-line bg-panel px-3 py-2.5">
                            {/* On file, its assessment could not be read: Not checked, never Unknown. */}
                            <SubjectChip density="row" subject={{ id: ORG_SUBJECT, handle: 'Ashfall Syndicate', kind: 'org', standing: null, classification: 'SECRET (NOFORN)', meta: '14 records' }} />
                        </div>
                        {opened && <MonoLabel size="xs" tone="faint">{`Opened ${opened}`}</MonoLabel>}
                    </div>
                </SubjectChipGateContext>
            </Block>

            <Block title="WindowRail · a bulletin's window and a decay path">
                <div className="grid max-w-[920px] gap-6 md:grid-cols-2">
                    <WindowRail
                        variant="window"
                        live
                        startsAt={iso(now - 2 * HOUR)}
                        segments={[{ key: 'live', label: 'Live', endsAt: iso(now + 2 * HOUR + 14 * 60_000), tone: 'risk' }]}
                        now={now}
                        caption="Bulletin window"
                        remaining={`${timeLeftWords(now + 2 * HOUR + 14 * 60_000, now) ?? ''} left`}
                        label="The bulletin goes dark in 2h 14m"
                    />
                    <WindowRail
                        variant="decay"
                        startsAt={iso(now - 21 * DAY)}
                        segments={decay}
                        now={now}
                        caption="Freshness"
                        remaining="9 days left"
                        label="Hostile for 9 more days, then Caution, then Watch"
                    />
                    <WindowRail
                        variant="window"
                        startsAt={iso(now + 3 * HOUR)}
                        segments={[{ key: 'live', label: 'Live', endsAt: iso(now + 9 * HOUR), tone: 'warn' }]}
                        now={now}
                        caption="Not started"
                        label="The bulletin starts in 3 hours"
                    />
                    <WindowRail
                        variant="window"
                        startsAt={iso(now - 8 * HOUR)}
                        segments={[{ key: 'live', label: 'Live', endsAt: iso(now - HOUR), tone: 'info' }]}
                        now={now}
                        caption="Gone dark"
                        label="The bulletin went dark an hour ago"
                    />
                </div>
            </Block>

            <Block title="Dial · the needle: score 7 against a threshold of 6">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-4">
                    <Dial value={7} max={10} needle={6} size={96} tone="risk" label="Score 7, threshold 6: Hostile"><DialWords figure="7" word="Hostile" line="Threshold 6" tone="text-risk" /></Dial>
                    <Dial value={5} max={10} needle={5} size={64} tone="caution" label="Score 5, threshold 5: Caution"><DialWords figure="5" word="Caution" tone="text-caution" small /></Dial>
                    <Dial value={3} max={10} needle={4} size={64} tone="warn" label="Score 3, threshold 4: Watch"><DialWords figure="3" word="Watch" tone="text-warn" small /></Dial>
                    {/* At 28px no needle is drawn: the words beside it carry the line. */}
                    <span className="inline-flex items-center gap-2">
                        <Dial value={5} max={10} needle={6} size={28} tone="neutral" label="Score 5, threshold 6" />
                        <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-mute">5 of 6</span>
                    </span>
                </div>
            </Block>

            <Block title="Classification string and a withheld record">
                <div className="flex max-w-[720px] flex-col gap-3">
                    <p className="font-mono text-[12px] tracking-[0.08em] text-ink" data-testid="kit-classification">{marking}</p>
                    <WithheldRow info={{ reason: 'Above your clearance', kind: 'Report', level: 'Secret', date: iso(now - 3 * DAY), grantor: 'Set on your record, through vetting' }} />
                </div>
            </Block>
        </div>
    );
}
