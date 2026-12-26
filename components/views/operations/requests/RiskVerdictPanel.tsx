import React, { use, useCallback, useEffect, useId, useState } from 'react';
import type { IntelPeek } from '../../../../lib/intelReads';
import { ActionButton, MonoLabel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { SubjectChipGateContext, subjectChipLinks } from '../../../shared/ui/surface/subjectChipGate';
import { canOpenView } from '../../../../lib/viewGates';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { useNavActions } from '../../../../contexts/useNavActions';
import apiService from '../../../../services/apiService';
import { useNow } from '../../../../hooks/useNow';
import { landPeek, recordKindOf } from '../../intel/intelScreensModel';
import { CLASSIFIED_MARK } from '../../../../lib/capture/marks';
import { ADVISORY_LEAD_TONE, NO_ADVISORY_LINE, advisoryLead, evidenceTail, verdictFoot, verdictHead, verdictSummary, verdictTint, type VerdictConfidence, type VerdictWord } from './requestCautionModel';

type PeekRead = { state: 'reading' } | { state: 'read'; peek: IntelPeek } | { state: 'failed' };

/** The evidence: the one peek read (`intel_peek`, the Index's listing rule), once per subject, again on Try again. */
function useVerdictEvidence(subjectId: string): { read: PeekRead; retry: () => void } {
    const [attempt, setAttempt] = useState(0);
    // The answer is held against the read it answers, so a new subject or a retry reads as reading until its own lands.
    const key = `${subjectId}|${attempt}`;
    const [got, setGot] = useState<{ key: string; read: PeekRead } | null>(null);
    const setRead = useCallback((r: PeekRead) => setGot({ key, read: r }), [key]);
    useEffect(() => {
        let live = true;
        Promise.resolve()
            .then(() => apiService.getStateSubset(`intel_peek&id=${encodeURIComponent(subjectId)}`))
            .then((data: unknown) => {
                const peek = landPeek(data);
                if (live) setRead(peek ? { state: 'read', peek } : { state: 'failed' });
            })
            .catch(() => { if (live) setRead({ state: 'failed' }); });
        return () => { live = false; };
    }, [subjectId, setRead]);
    const retry = useCallback(() => setAttempt((n) => n + 1), []);
    return { read: got?.key === key ? got.read : { state: 'reading' }, retry };
}

export interface FileLinkProps { id: string; tint: string; label: string; testId: string }

/** The way into the subject's file: only where the viewer may open it (the chip's own gate). */
export function FileLink(p: FileLinkProps) {
    const preset = use(SubjectChipGateContext);
    return preset ? <FileButton {...p} canOpen={preset.canOpen} open={preset.open} /> : <AppFileLink {...p} />;
}

function AppFileLink(p: FileLinkProps) {
    const ctx = useViewGateContext();
    const { openIntel } = useNavActions();
    const open = useCallback((sid: string) => openIntel('index', { subject: sid }), [openIntel]);
    return <FileButton {...p} canOpen={subjectChipLinks(ctx, canOpenView('intel', ctx))} open={open} />;
}

function FileButton({ id, tint, label, testId, canOpen, open }: FileLinkProps & { canOpen: boolean; open: (id: string) => void }) {
    if (!canOpen) return null;
    return (
        <button
            type="button"
            onClick={() => open(id)}
            className={cx('shrink-0 rounded-sm font-mono text-[10px] font-semibold uppercase tracking-[0.06em] hover:underline outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line', tint)}
            data-testid={testId}
        >
            {label}
        </button>
    );
}

export interface RiskVerdictPanelProps {
    subjectId: string;
    word: VerdictWord;
    /** How sure the file is; null when it is withheld from this reader (nothing is said). */
    confidence: VerdictConfidence;
    /** The records this reader clears on the subject (the server's count). */
    records: number;
    /** The words of the way into the file ("Open the dossier ›", "Open the full file ›"). */
    openLabel: string;
    /** The test ids' prefix (`rail`: the request rail's, `mdt`: the MDT's). */
    testIdPrefix: string;
}

/**
 * The risk verdict, inline: tinted in the word's hue from WATCH, a head ("RISK VERDICT · PROCEED WITH CARE"), a summary line
 * from the records and how sure, the evidence the reader clears (the same `intel_peek` read the chip's peek makes: the
 * latest records and the advisory line), and "WORD · CONFIDENCE · LAST CONTACT" with the way into the file last. Shared by
 * the request rail and the MDT; it weighs nothing (the word is the server's). Intelligence is rule 1 whatever its level: the
 * whole panel is a block in a report's picture, wherever it is drawn.
 */
export default function RiskVerdictPanel({ subjectId, word, confidence, records, openLabel, testIdPrefix: p }: RiskVerdictPanelProps) {
    const headId = useId();
    const tint = verdictTint(word);
    const { read, retry } = useVerdictEvidence(subjectId);
    const peek = read.state === 'read' ? read.peek : null;
    const lead = peek?.advisory ? advisoryLead(peek.advisory) : null;
    const now = useNow(60_000).getTime();
    return (
        <section aria-labelledby={headId} className={cx('overflow-hidden rounded-[11px] border', tint.panel)} data-testid={`${p}-verdict`} data-tinted={tint.tinted ? '' : undefined} {...CLASSIFIED_MARK}>
            <div className={cx('flex items-start gap-[11px] border-b px-[15px] py-[13px]', tint.line)}>
                <span className={cx('grid size-7 flex-none place-items-center rounded-[8px] border', tint.box)} aria-hidden="true">
                    <i className={cx('fa-solid text-[13px]', tint.icon, tint.text)} />
                </span>
                <div className="min-w-0">
                    <h3 id={headId} className={cx('text-[13px] font-semibold leading-snug', tint.text)} data-testid={`${p}-verdict-head`}>
                        {verdictHead(word)}
                    </h3>
                    <p className="mt-1 text-[13px] leading-[1.45] text-ink-2 text-pretty" data-testid={`${p}-verdict-summary`}>
                        {verdictSummary(records, confidence)}
                    </p>
                </div>
            </div>
            <div className="px-[15px] pb-[13px] pt-[3px]">
                {/* What to do leads (the Intelligence directions, vignette 02): the advisory in its own words, before the evidence. */}
                {lead && (
                    <div className={cx('mb-1 mt-2.5 rounded-[8px] border px-3 py-2.5', ADVISORY_LEAD_TONE.box)} data-testid={`${p}-advisory-line`} data-advisory-leads="">
                        <MonoLabel size="xs" weight="semibold" className={ADVISORY_LEAD_TONE.word}>What to do</MonoLabel>
                        <p className="mt-1 text-dialog leading-snug text-ink text-pretty">{lead.instruction}</p>
                        <MonoLabel size="xs" tone="mute" className="mt-1 block">{lead.signed}</MonoLabel>
                    </div>
                )}
                {read.state === 'reading' && (
                    <div className="flex flex-col gap-2 py-2" aria-hidden="true" data-testid={`${p}-evidence-reading`}>
                        <span className="h-3 w-4/5 rounded-sm bg-line-2 motion-safe:animate-pulse" />
                        <span className="h-3 w-3/5 rounded-sm bg-line-2 motion-safe:animate-pulse" />
                    </div>
                )}
                {read.state === 'failed' && (
                    <p className={cx('flex flex-wrap items-center gap-x-3 gap-y-1 border-b py-2 text-[12.5px] text-mute', tint.line)} data-testid={`${p}-evidence-failed`}>
                        <span>Couldn&apos;t read what is on file.</span>
                        <ActionButton variant="link" size="sm" onClick={retry}>Try again</ActionButton>
                    </p>
                )}
                {peek && (
                    <ul aria-label="Evidence" data-testid={`${p}-evidence`}>
                        {peek.latest.map((r) => {
                            const k = recordKindOf(r.kind, 'local');
                            return (
                                <li key={r.id} className={cx('flex items-start gap-2.5 border-b py-2', tint.line)}>
                                    <i className={cx('fa-solid mt-[3px] w-3 flex-none text-[10px] text-accent', k.icon)} aria-hidden="true" />
                                    <p className="min-w-0 text-[12.5px] leading-[1.5] text-ink-2 text-pretty">
                                        &ldquo;{r.summary}&rdquo; <span className="text-dim" data-state={r.state}>· {evidenceTail(r, k.word, now)}</span>
                                    </p>
                                </li>
                            );
                        })}
                        {/* None the reader may read: said quietly as theirs, never a green tick (it is not the file's whole truth). */}
                        {!peek.advisory && (
                            <li className={cx('border-b py-2', tint.line)} data-testid={`${p}-advisory-line`}>
                                <p className="min-w-0 text-[12.5px] leading-[1.5] text-dim text-pretty">{NO_ADVISORY_LINE}</p>
                            </li>
                        )}
                    </ul>
                )}
                <div className="flex items-center gap-2.5 pt-[11px]">
                    <span className="min-w-0 font-mono text-[10px] uppercase leading-[1.4] text-dim" data-testid={`${p}-verdict-foot`}>
                        {verdictFoot(word, confidence, peek ? peek.lastAt : undefined, now)}
                    </span>
                    <div className="flex-1" />
                    <FileLink id={subjectId} tint={tint.text} label={openLabel} testId={`${p}-open-dossier`} />
                </div>
            </div>
        </section>
    );
}
