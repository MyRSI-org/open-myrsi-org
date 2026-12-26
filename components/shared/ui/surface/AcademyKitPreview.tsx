import React, { useState } from 'react';
import MonoLabel from './MonoLabel';
import MemberChip from './MemberChip';
import TwoTrackBar from './TwoTrackBar';
import VerdictCell from './VerdictCell';
import AwardSeal from './AwardSeal';
import ActionButton from './ActionButton';
import type { AcademyOutcomeVerdict } from '../../../../types';

/**
 * Two tracks part-way, on a completed enrolment that ticked 13 of 14 (never forced full), on an assessment with no lessons
 * and before anything is judged; the verdict cell read back (not assessed, competent, not yet with its note) and as the
 * instructor's control (Not yet asks for its note before it saves); the award seal at rest and landing once. Nothing here
 * reads state or represents a real organization or person.
 */

function Block({ title, children }: { title: string; children: React.ReactNode }) {
    return (
        <section className="mb-9">
            <MonoLabel as="h3" size="sm" tone="accent" className="mb-3.5">{title}</MonoLabel>
            {children}
        </section>
    );
}

function VerdictDemo() {
    const [cell, setCell] = useState<{ verdict: AcademyOutcomeVerdict | null; note: string | null }>({ verdict: null, note: null });
    const [writes, setWrites] = useState(0);
    return (
        <div className="flex max-w-[260px] flex-col gap-2">
            <VerdictCell
                label="Seals a breach solo, example learner"
                verdict={cell.verdict}
                note={cell.note}
                onVerdict={(verdict, note) => { setCell({ verdict, note }); setWrites((n) => n + 1); }}
            />
            <p className="text-[12px] text-mute" data-testid="academy-kit-verdicts">{`${writes} ${writes === 1 ? 'verdict' : 'verdicts'} written`}</p>
        </div>
    );
}

export default function AcademyKitPreview() {
    const [landing, setLanding] = useState(0);
    return (
        <div className="mx-auto w-full max-w-[1480px] px-4 py-10 sm:px-6 lg:px-8" data-testid="academy-kit">
            <MonoLabel as="h2" size="md" tone="ink" weight="bold" className="mb-6">Academy: two tracks, the verdict cell, the award seal</MonoLabel>

            <Block title="Two tracks: lessons ticked, competencies judged, each in a plain well; never one bar, never forced full">
                <div className="grid max-w-[720px] gap-6 md:grid-cols-2">
                    <TwoTrackBar read={{ done: 9, total: 14 }} judged={{ done: 1, total: 3 }} />
                    <TwoTrackBar read={{ done: 13, total: 14 }} judged={{ done: 3, total: 3 }} />
                    <TwoTrackBar read={{ done: 0, total: 0 }} judged={{ done: 2, total: 4 }} />
                    <TwoTrackBar read={{ done: 14, total: 14 }} judged={{ done: 0, total: 3 }} />
                </div>
            </Block>

            <Block title="Verdict cell: not assessed is drawn, a not yet carries its note">
                <div className="grid max-w-[720px] gap-4 sm:grid-cols-3">
                    <VerdictCell label="Pilots a recovery approach, example learner" verdict={null} />
                    <VerdictCell label="Seals a breach solo, example learner" verdict="competent" note="clean solo seal, second attempt" />
                    <VerdictCell label="Runs comms during a lift, example learner" verdict="not_yet_competent" note="re-run the drill on the night lift" />
                </div>
                <div className="mt-5">
                    <VerdictDemo />
                </div>
            </Block>

            <Block title="Award seal (1n): lands once, where the award has just arrived">
                <div className="flex flex-col gap-4">
                    <AwardSeal name="Search and rescue pilot II" issuer={<MemberChip former={4821} density="inline" />} when="19 Sep 2026" />
                    <AwardSeal key={landing} name="Field medic I" when="20 Oct 2026" fresh />
                    <div><ActionButton size="sm" variant="ghost" onClick={() => setLanding((n) => n + 1)}>Land it again</ActionButton></div>
                </div>
            </Block>
        </div>
    );
}
