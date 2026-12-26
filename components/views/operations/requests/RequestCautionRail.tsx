import React, { useId, useRef, useState } from 'react';
import type { RequestRiskVerdict } from '../../../../types';
import { ActionButton, MonoLabel, Panel, TextArea } from '../../../shared/ui';
import IntelSubjectChip from '../../intel/IntelSubjectChip';
import { INTEL_REASON_MAX } from '../../../../lib/intelVocab';
import { REASON_FILES_ON, type VerdictWord } from './requestCautionModel';
import { useAuth } from '../../../../contexts/AuthContext';
import { readingMarking } from '../../intel/shell/intelShellModel';
import RiskVerdictPanel from './RiskVerdictPanel';

/**
 * The request rail's caution check, replacing v15's caution card. It exists only when the server sent this viewer a verdict
 * (`riskVerdict`: an intel:view holder, never the requester, a subject they may open), so its being drawn is itself the
 * server's call.
 *
 * The Intelligence directions, quieter than v15's: no lead sentence and no capitals; "On file as" and the client's subject (the requester the person, the file its own chip, kept
 * apart), the verdict with the advisory leading it in its own words, and the decision last, once it has been read. Under that: the client's subject as the kit draws it
 * everywhere, then the verdict panel, tinted in the word's hue from WATCH (taped at HOSTILE): "RISK VERDICT · PROCEED WITH CARE", a summary line, the evidence the reader clears
 * (the same `intel_peek` read the chip's peek makes: the latest records and the advisory line), and "WORD · CONFIDENCE · LAST CONTACT" with "Open the dossier". At WATCH or worse
 * it asks why, before the viewer's own Accept or Decline in this rail: a reason box, three fills, and the two acts the viewer may take (hidden, never greyed, otherwise). The
 * SERVER never needs the reason (a decision with none files "No reason given", and no path is refused).
 */

type CheckedVerdict = Extract<RequestRiskVerdict, { state: 'checked' }>;

/** WATCH or worse: the rail asks why. */
const ASKS: ReadonlySet<string> = new Set(['watch', 'caution', 'hostile']);

/** The three fills (one tap each), editable once in the box. */
const FILLS: readonly string[] = [
    'Checked with an intelligence officer first.',
    'Payment up front and a second crew on standby.',
    'What is on file matches this kind of job.',
];

const MISSING = 'Give a reason first. It files with your decision.';

interface RequestCautionRailProps {
    verdict: CheckedVerdict;
    /** Accept with the reason; null when the viewer may not accept here (the control is not drawn). */
    onAccept: ((riskReason: string) => void) | null;
    /** Decline with the reason (the stand-down asks the client's words next); null when the viewer may not refuse here. */
    onRefuse: ((riskReason: string) => void) | null;
    busy: boolean;
    accepting: boolean;
}

export default function RequestCautionRail({ verdict, onAccept, onRefuse, busy, accepting }: RequestCautionRailProps) {
    const [reason, setReason] = useState('');
    const [error, setError] = useState<string | null>(null);
    const boxRef = useRef<HTMLTextAreaElement>(null);
    const boxId = useId();
    const errorId = useId();
    const word: VerdictWord = verdict.word;
    const asks = ASKS.has(word) && (onAccept !== null || onRefuse !== null);
    const hostile = word === 'hostile';
    const { currentUser } = useAuth();
    const marking = readingMarking(currentUser);

    const decide = (act: (riskReason: string) => void) => {
        const trimmed = reason.trim();
        if (!trimmed) {
            setError(MISSING);
            boxRef.current?.focus();
            return;
        }
        act(trimmed);
    };

    return (
        <Panel as="section" padding="none" tone={hostile ? 'danger' : 'default'} aria-label="Caution check" data-testid="request-caution-rail" data-word={word}>
            {/* Hazard tape only at HOSTILE (the subject file's own rule): decoration, the head says the word. */}
            {hostile && <div aria-hidden="true" data-rail-tape="" className="sf-tape sf-tape-risk h-1.5" />}
            <div className="flex flex-col gap-3 px-[18px] py-[15px]">
                <MonoLabel as="p" size="xs" tone="dim" data-testid="rail-on-file">On file as</MonoLabel>
                <IntelSubjectChip
                    marking={marking}
                    density="row"
                    subject={{
                        id: verdict.subject.id,
                        handle: verdict.subject.handle,
                        kind: verdict.subject.kind,
                        standing: word,
                        // A confidence withheld from this reader is not drawn (it is not "Not checked").
                        ...(verdict.confidence !== null ? { confidence: verdict.confidence } : {}),
                        meta: verdict.records === 1 ? '1 record' : `${verdict.records} records`,
                    }}
                />

                <RiskVerdictPanel subjectId={verdict.subject.id} word={word} confidence={verdict.confidence} records={verdict.records} openLabel="Open the dossier ›" testIdPrefix="rail" />

                {asks && (
                    <>
                        <div className="flex flex-col gap-2.5 rounded-[11px] border border-line-strong bg-well px-3.5 py-3">
                            <div className="flex items-center gap-2">
                                <i className="fa-solid fa-pen-to-square text-[11px] text-accent" aria-hidden="true" />
                                <label htmlFor={boxId} className="min-w-0 flex-1"><MonoLabel size="xs" tone="mute">{onAccept ? 'Why you are taking it anyway' : 'Why you are declining it'}</MonoLabel></label>
                                <MonoLabel size="xs" tone="dim">Required</MonoLabel>
                            </div>
                            <TextArea
                                ref={boxRef}
                                id={boxId}
                                value={reason}
                                maxLength={INTEL_REASON_MAX}
                                rows={3}
                                aria-invalid={error ? true : undefined}
                                aria-describedby={error ? errorId : undefined}
                                onChange={(e) => { setReason(e.target.value); if (error) setError(null); }}
                                placeholder="Why you are taking or declining this job"
                            />
                            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Fill the reason">
                                {FILLS.map((f) => (
                                    <button
                                        key={f}
                                        type="button"
                                        onClick={() => { setReason(f); setError(null); }}
                                        className="rounded-full border border-line px-2.5 py-1 text-left text-[11.5px] leading-snug text-ink-2 transition-colors hover:border-line-strong hover:text-ink"
                                    >
                                        {f}
                                    </button>
                                ))}
                            </div>
                            {error && <p id={errorId} role="alert" className="text-[12px] text-risk">{error}</p>}
                            <p className="text-[12px] leading-[1.5] text-dim text-pretty" data-testid="rail-files-on">{REASON_FILES_ON}</p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                            {onAccept && (
                                <ActionButton variant="affirm" className="min-w-[60%] flex-[2_1_0%]" disabled={busy} data-testid="rail-accept" loading={accepting} onClick={() => decide(onAccept)} icon={<i className="fa-solid fa-check" />}>
                                    Accept and assign
                                </ActionButton>
                            )}
                            {onRefuse && (
                                <ActionButton variant="ghost" className={onAccept ? 'flex-[1_1_0%]' : 'w-full'} disabled={busy} data-testid="rail-decline" onClick={() => decide(onRefuse)} icon={<i className="fa-solid fa-ban" />}>
                                    Decline and log why
                                </ActionButton>
                            )}
                        </div>
                    </>
                )}
            </div>
        </Panel>
    );
}
