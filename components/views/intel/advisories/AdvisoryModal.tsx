import React, { useId, useMemo, useState } from 'react';
import { useNotification } from '../../../../contexts/NotificationContext';
import type { IntelAdvisoryRow, IntelSubjectRef } from '../../../../lib/intelReads';
import { clearsDraws } from '../../../../lib/intelReader';
import { ADVISORY_REVIEW_DEFAULT_DAYS, ADVISORY_REVIEW_MAX_DAYS, INTEL_ADVISORY_REASON_MAX, INTEL_INSTRUCTION_MAX } from '../../../../lib/intelVocab';
import { ActionButton, Field, Modal, Select, TextArea, TextInput } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import ChoiceCard, { CheckCards } from '../../../shared/ui/surface/ChoiceCard';
import { ADVISORY_SEVERITIES, clampLevel, classificationOf, classificationOfRefs, dayValue, levelChoices, levelName, markerChoices, reviewInstant } from '../flowsModel';
import { intelAct, useIntelReader, wordsOf } from '../intelClient';
import SubjectPicker from '../file/SubjectPicker';
import { NO_SUBJECT, pickOfSubject, subjectChosen, subjectPayload, type SubjectPick } from '../file/subjectPick';

type Severity = typeof ADVISORY_SEVERITIES[number]['value'];

const sameSet = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((x) => b.includes(x));

/**
 * Issue an advisory, or amend one of ours (Intelligence 1g): who it is about (issue only; opened from a subject's file, that
 * subject, as Raise bulletin opens there), its severity (Extreme, High, Caution, or Notice, which runs the other way), what
 * members should do, why, who may read it and when it is next reviewed (30 days by default, 180 at most). An amend sends a
 * level or caveats only when they changed, and offers them only to an amender who clears what the advisory is now by their
 * own clearance (an issuer who reads it by authorship sees its marking and never declassifies it, the server's
 * assertCanReclassify).
 */
export default function AdvisoryModal({ open, onClose, amend = null, subject = null, onSaved }: {
    open: boolean;
    onClose: () => void;
    /** Amend this advisory; absent: issue a new one. */
    amend?: IntelAdvisoryRow | null;
    /** Issued from a subject's file: the form opens on that subject (the picker still changes it). */
    subject?: IntelSubjectRef | null;
    onSaved?: () => void;
}) {
    const { addToast } = useNotification();
    const discardQuestion = useDiscardQuestion();
    const { reader, ladder, markers, can } = useIntelReader();
    const baseId = useId();
    const wasMarkers = useMemo(() => (amend?.markers ?? []).map((m) => m.id), [amend]);
    // An amender classifies only what they clear by clearance now (never by authorship alone).
    const classifies = amend === null || clearsDraws(reader, { level: amend.level, markers: wasMarkers });
    // The level it has stays a choice even when the ladder no longer names it, so an untouched amend never lowers it.
    const levels = useMemo(() => {
        const base = levelChoices(ladder, reader);
        if (!amend || base.some((l) => l.level === amend.level)) return base;
        return [...base, { level: amend.level, name: levelName(amend.level, ladder) }].sort((a, b) => a.level - b.level);
    }, [ladder, reader, amend]);
    const held = useMemo(() => markerChoices(markers, reader), [markers, reader]);
    const [openedAbout] = useState<SubjectPick>(() => (subject && !amend ? pickOfSubject(subject) : NO_SUBJECT));
    const [about, setAbout] = useState<SubjectPick>(openedAbout);
    const [severity, setSeverity] = useState<Severity>(amend?.severity ?? 'caution');
    const [instruction, setInstruction] = useState(amend?.instruction ?? '');
    const [reason, setReason] = useState(amend?.reason ?? '');
    const [openedReview] = useState(() => (amend ? '' : dayValue(Date.now(), ADVISORY_REVIEW_DEFAULT_DAYS)));
    const [review, setReview] = useState(openedReview);
    const [level, setLevel] = useState(amend?.level ?? 0);
    const [caveats, setCaveats] = useState<number[]>(wasMarkers);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const [now] = useState(() => Date.now());
    const dirty = (about.picked?.id ?? null) !== (openedAbout.picked?.id ?? null) || about.handle !== openedAbout.handle || severity !== (amend?.severity ?? 'caution') || instruction !== (amend?.instruction ?? '')
        || reason !== (amend?.reason ?? '') || review !== openedReview || level !== (amend?.level ?? 0) || caveats.join() !== wasMarkers.join();

    const ready = (amend !== null || subjectChosen(about)) && instruction.trim() !== '' && reason.trim() !== '';
    const chosenLevel = clampLevel(level, levels);

    /** The level and caveats to send: always on an issue; on an amend only the ones that changed, and only when it classifies. */
    const classification = (): { level?: number; markerIds?: number[] } => {
        if (!amend) return { level: chosenLevel, markerIds: caveats };
        if (!classifies) return {};
        return {
            ...(chosenLevel !== amend.level ? { level: chosenLevel } : {}),
            ...(!sameSet(caveats, wasMarkers) ? { markerIds: caveats } : {}),
        };
    };

    const submit = async () => {
        if (!ready || busy) return;
        setBusy(true);
        setProblem(null);
        try {
            const reviewDueAt = reviewInstant(review);
            if (amend) {
                await intelAct('intel:amend_advisory', {
                    advisoryId: amend.id, severity, instruction: instruction.trim(), reason: reason.trim(), ...(reviewDueAt ? { reviewDueAt } : {}), ...classification(),
                });
                addToast('Advisory amended', null, '', { variant: 'success' });
            } else {
                await intelAct('intel:issue_advisory', {
                    ...subjectPayload(about), severity, instruction: instruction.trim(), reason: reason.trim(), ...(reviewDueAt ? { reviewDueAt } : {}), ...classification(),
                });
                addToast('Advisory issued', <i className="fa-solid fa-triangle-exclamation" />, '', { variant: 'success', description: 'It shows on the subject\'s file and wherever they are met.' });
            }
            onSaved?.();
            onClose();
        } catch (err) {
            setProblem(wordsOf(err, amend ? "The advisory wasn't amended. Try again." : "The advisory wasn't issued. Try again."));
            setBusy(false);
        }
    };

    return (
        <Modal
            open={open}
            onClose={onClose}
            title={amend ? `Amend the advisory on ${amend.subject?.handle ?? amend.handle}` : 'Issue an advisory'}
            dirty={dirty}
            confirmDiscard={discardQuestion}
            consequence="A signed instruction telling members what to do when they meet this subject."
            size="standard"
            onSubmit={() => { void submit(); }}
            data-testid="intel-advisory-modal"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={busy} disabled={!ready} data-testid="intel-advisory-submit">{amend ? 'Amend it' : 'Issue it'}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-5">
                {!amend && <SubjectPicker value={about} onChange={setAbout} readsIndex={can('intel:view')} testId="intel-advisory-subject" />}
                <ChoiceCard
                    name={`${baseId}-severity`}
                    legend="Severity"
                    legendStyle="label"
                    variant="chip"
                    options={ADVISORY_SEVERITIES.map((s) => ({ value: s.value, title: s.label }))}
                    value={severity}
                    onChange={(v) => setSeverity(v as Severity)}
                />
                <Field label="What members should do">
                    <TextInput value={instruction} onChange={(e) => setInstruction(e.target.value)} maxLength={INTEL_INSTRUCTION_MAX} data-testid="intel-advisory-instruction" />
                </Field>
                <Field label="Why">
                    <TextArea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={INTEL_ADVISORY_REASON_MAX} data-testid="intel-advisory-reason" />
                </Field>
                {classifies ? (
                    <>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <Field label="Who sees it">
                                <Select value={String(chosenLevel)} onChange={(e) => setLevel(Number(e.target.value))} data-testid="intel-advisory-level">
                                    {levels.map((l) => <option key={l.level} value={l.level}>{l.name}</option>)}
                                </Select>
                            </Field>
                            <div className="flex flex-col justify-end">
                                <p className="font-mono text-[12px] font-bold text-ink" data-testid="intel-advisory-reads-as">{classificationOf(chosenLevel, caveats, ladder, markers)}</p>
                            </div>
                        </div>
                        {held.length > 0 && (
                            <CheckCards
                                name={`${baseId}-caveats`}
                                legend="Caveats"
                                legendStyle="label"
                                columns={2}
                                options={held.map((m) => ({ value: String(m.id), title: m.code || m.name, sentence: m.code ? m.name : undefined }))}
                                value={caveats.map(String)}
                                onToggle={(v) => setCaveats((c) => (c.includes(Number(v)) ? c.filter((x) => x !== Number(v)) : [...c, Number(v)]))}
                            />
                        )}
                    </>
                ) : amend && (
                    <Field label="Who sees it">
                        <p className="font-mono text-[12px] font-bold text-ink" data-testid="intel-advisory-reads-as">{classificationOfRefs(amend.level, amend.markers, ladder)}</p>
                    </Field>
                )}
                <Field label="Review it by" hint={amend ? 'Leave it empty to keep the date it has.' : `At most ${ADVISORY_REVIEW_MAX_DAYS} days ahead.`}>
                    <TextInput type="date" value={review} min={dayValue(now, 1)} max={dayValue(now, ADVISORY_REVIEW_MAX_DAYS)} onChange={(e) => setReview(e.target.value)} data-testid="intel-advisory-review" />
                </Field>
                {problem && <p role="alert" className="text-[12.5px] text-risk" data-testid="intel-advisory-problem">{problem}</p>}
            </div>
        </Modal>
    );
}
