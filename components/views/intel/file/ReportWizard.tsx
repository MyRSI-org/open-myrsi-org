import React, { useId, useState } from 'react';
import { fromLocalDatetimeValue } from '../../../../lib/time';
import { INTEL_SUMMARY_MAX } from '../../../../lib/intelVocab';
import type { IntelMarkerRef } from '../../../../lib/intelReads';
import { ActionButton, Modal, MonoLabel, TextArea, TextInput } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import ChoiceCard from '../../../shared/ui/surface/ChoiceCard';
import NumberedStep from '../../../shared/ui/surface/NumberedStep';
import { cx } from '../../../shared/ui/surface/cx';
import { ENCOUNTER_WORDS, FILER_SURENESS_CHOICES, SURENESS_CHOICES, SURENESS_WORDS, classificationOfRefs, filingSteps, startWith, type SurenessChoice } from '../flowsModel';
import { useIntelReader } from '../intelClient';
import PlaceStep, { RecordPlaceStep } from './PlaceStep';
import type { ReportForm } from './useReportForm';

/** What an empty time says: a filing's is now, a record's is when it was filed. */
export interface WhenWords { empty: string; clear: string; preview: string }

/** When: the empty words until a time is set (1f's chip beside the place); then a date and time, cleared back to them. */
function WhenStep({ value, onChange, words, testId }: { value: string; onChange: (v: string) => void; words: WhenWords; testId: string }) {
    const [editing, setEditing] = useState(value !== '');
    if (!editing && value === '') {
        return (
            <ActionButton variant="ghost" className="sm:w-[150px]" aria-label={`When: ${words.empty.toLowerCase()}. Set a time`} onClick={() => setEditing(true)} icon={<i className="fa-regular fa-clock text-[11px]" aria-hidden="true" />} data-testid={`${testId}-when-now`}>
                {words.empty}
            </ActionButton>
        );
    }
    return (
        <span className="flex items-center gap-1.5 sm:w-[260px]">
            <TextInput type="datetime-local" aria-label="When" value={value} autoFocus={value === ''} onChange={(e) => onChange(e.target.value)} className="min-w-0 flex-1" data-testid={`${testId}-when`} />
            <ActionButton variant="link" size="sm" onClick={() => { onChange(''); setEditing(false); }}>{words.clear}</ActionButton>
        </span>
    );
}

/** When it will read it happened: the empty words until a time is set. */
function whenRead(local: string, empty: string): string {
    const iso = fromLocalDatetimeValue(local);
    if (!iso) return empty;
    return new Date(iso).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

interface Props {
    open: boolean;
    onClose: () => void;
    /** Leads every test id in the form (`intel-file`, `intel-edit`). */
    testId: string;
    title: string;
    eyebrow: string;
    consequence?: React.ReactNode;
    form: ReportForm;
    /** Step 1: who it is about, their handle for the copy, and the org field under them (null: not asked). */
    who: { body: React.ReactNode; done: boolean; handle: string; affiliation: React.ReactNode; org: string };
    /** On a record (Edit): the place it holds stands until another is given or it is removed. */
    onRecord?: boolean;
    /** Filed by someone else: how sure is asked about its filer. */
    othersFiling?: boolean;
    /** How sure may stay unsaid (a carried record that never said it). */
    surenessOptional?: boolean;
    when: WhenWords;
    /** The classification: what choosing one does. `offered` false: the server would refuse it, so only its words are said. */
    level: { legend: string; hint: React.ReactNode; offered: boolean; markers: readonly IntelMarkerRef[] };
    /** Fields that come after the classification (an officer's tags and evidence links). */
    children?: React.ReactNode;
    preview: { heading: string; state: string; tone: 'warn' | 'ok' | 'mute' };
    note: { heading: string; body: React.ReactNode };
    /** What it holds is classified: the report picture leaves it out. */
    classified: boolean;
    act: { label: string; icon: string; keys: string };
    ready: boolean;
    dirty: boolean;
    busy: boolean;
    problem: string | null;
    onSubmit: () => void;
    initialFocusRef?: React.RefObject<HTMLElement | null>;
    whatRef?: React.Ref<HTMLTextAreaElement>;
}

/**
 * The report form (Intelligence 12c / 1f), one body for File a report and Edit this report: four numbered steps (who, what
 * happened, where and when, how sure) ticking off as they fill, the strip above saying which is next, and the
 * classification. Beside the steps at lg the report as it will be read; under them, on every width, the honest note of what
 * the act does. A refusal is said inside the dialog, which stays open.
 */
export default function ReportWizard({ open, onClose, testId, title, eyebrow, consequence, form, who, onRecord = false, othersFiling = false, surenessOptional = false, when: whenWords, level, children, preview, note, classified, act, ready, dirty, busy, problem, onSubmit, initialFocusRef, whatRef }: Props) {
    const discardQuestion = useDiscardQuestion();
    const { ladder } = useIntelReader();
    const baseId = useId();
    const { what, place, when, sureness, set } = form;
    const sureTitle = othersFiling ? 'How sure the filer was' : 'How sure are you';
    const whereDone = place !== null || when !== '';
    const steps = filingSteps([who.done, what.trim() !== '', whereDone, sureness !== null], !surenessOptional);
    const placeShown = place ? ('key' in place ? place.name : place.text) : null;
    const marking = classificationOfRefs(form.level, level.markers, ladder);
    // Ctrl+Enter (Cmd+Enter) sends it from anywhere in the form, the textarea included.
    const onKeys = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); onSubmit(); }
    };

    return (
        <Modal
            open={open}
            onClose={onClose}
            title={title}
            initialFocusRef={initialFocusRef}
            dirty={dirty}
            confirmDiscard={discardQuestion}
            eyebrow={eyebrow}
            consequence={consequence}
            size="split"
            busy={busy}
            refusal={problem}
            onSubmit={onSubmit}
            data-testid={`${testId}-modal`}
            footer={(
                <>
                    <span className="mr-auto hidden items-center gap-1.5 text-[12px] text-faint sm:inline-flex" aria-hidden="true">
                        <kbd className="rounded border border-line px-1.5 py-px font-mono text-[10.5px] text-mute">Ctrl</kbd>
                        <kbd className="rounded border border-line px-1.5 py-px font-mono text-[10.5px] text-mute">Enter</kbd>
                        {act.keys}
                    </span>
                    <ActionButton variant="ghost" onClick={onClose} disabled={busy}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={busy} disabled={!ready} icon={<i className={`fa-solid ${act.icon} text-[11px]`} aria-hidden="true" />} data-testid={`${testId}-submit`}>
                        {act.label}
                    </ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-5" onKeyDown={onKeys}>
                <ol aria-label="Steps" className="grid grid-cols-4 gap-2" data-testid={`${testId}-steps`}>
                    {steps.map((s) => (
                        <li key={s.label} aria-current={s.current ? 'step' : undefined} data-done={s.done || undefined} className="flex min-w-0 flex-col gap-1.5">
                            <span aria-hidden="true" className={cx('h-[3px] rounded-full transition-colors duration-150', s.done ? 'bg-ok' : s.current ? 'bg-accent' : 'bg-line-strong')} />
                            <span className={cx('truncate text-[11px]', s.current ? 'font-semibold text-ink' : s.done ? 'text-ink-2' : 'text-faint')}>
                                {s.label}
                                {s.done && <span className="sr-only">, done</span>}
                            </span>
                        </li>
                    ))}
                </ol>

                <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_272px] lg:items-start" data-capture={classified ? 'classified' : undefined}>
                    <div className="flex min-w-0 flex-col gap-6">
                        <NumberedStep n={1} title="Who" done={who.done}>
                            {who.body}
                            {who.affiliation && <div className="mt-4">{who.affiliation}</div>}
                        </NumberedStep>

                        <NumberedStep n={2} title="What happened" done={what.trim() !== ''}>
                            <div className="mb-2 flex flex-wrap items-center gap-1.5" data-testid={`${testId}-start`}>
                                <MonoLabel size="xs" tone="faint" className="mr-1">Start with</MonoLabel>
                                {ENCOUNTER_WORDS.map((w) => (
                                    <ActionButton key={w} size="sm" variant="ghost" onClick={() => set({ what: startWith(w, what, INTEL_SUMMARY_MAX) })}>{w}</ActionButton>
                                ))}
                            </div>
                            <TextArea ref={whatRef} aria-label="What happened" value={what} onChange={(e) => set({ what: e.target.value })} rows={4} maxLength={INTEL_SUMMARY_MAX} data-testid={`${testId}-what`} />
                        </NumberedStep>

                        <NumberedStep n={3} title="Where and when" optional done={whereDone}>
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                                <div className="min-w-0 sm:flex-1">{onRecord ? <RecordPlaceStep place={place} recorded={form.start.place} onPlace={(p) => set({ place: p })} /> : <PlaceStep place={place} onPlace={(p) => set({ place: p })} />}</div>
                                <WhenStep value={when} onChange={(v) => set({ when: v })} words={whenWords} testId={testId} />
                            </div>
                        </NumberedStep>

                        <NumberedStep n={4} title={sureTitle} optional={surenessOptional} done={sureness !== null}>
                            <ChoiceCard
                                name={`${baseId}-sure`}
                                legend={sureTitle}
                                hideLegend
                                columns={1}
                                density="row"
                                options={othersFiling ? FILER_SURENESS_CHOICES : SURENESS_CHOICES}
                                value={sureness}
                                onChange={(v) => set({ sureness: v as SurenessChoice })}
                            />
                        </NumberedStep>

                        <div className="flex flex-col gap-2" data-testid={`${testId}-level`}>
                            {level.offered && (
                                <ChoiceCard
                                    name={`${baseId}-level`}
                                    legend={level.legend}
                                    legendStyle="label"
                                    variant="chip"
                                    chipCase="sentence"
                                    options={form.levels.map((l) => ({ value: String(l.level), title: l.name }))}
                                    value={String(form.level)}
                                    onChange={(v) => set({ level: Number(v) })}
                                />
                            )}
                            {level.hint}
                            {/* Below lg the preview (and its marking) is hidden, so the marking is said here. */}
                            <p className="text-[12px] text-mute lg:hidden" data-testid={`${testId}-marking-small`}>
                                Will read as <span className="font-mono font-semibold text-ink-2">{marking}</span>
                            </p>
                        </div>
                        {children}
                    </div>

                    <div className="flex min-w-0 flex-col gap-4 lg:sticky lg:top-0">
                        <section aria-labelledby={`${baseId}-preview`} className="max-lg:hidden" data-testid={`${testId}-preview`}>
                            <MonoLabel as="h3" id={`${baseId}-preview`} size="xs" tone="accent" weight="bold">{preview.heading}</MonoLabel>
                            <div className="mt-2.5 overflow-hidden rounded-lg border border-line-2 bg-well">
                                <MonoLabel as="div" size="xs" tone="mute" className="border-b border-line-2 px-3 py-1 text-center" data-testid={`${testId}-preview-marking`}>{marking}</MonoLabel>
                                <div className="flex flex-col gap-2 px-3.5 py-3">
                                    <div className="flex min-w-0 items-center gap-2">
                                        <span className={cx('min-w-0 truncate font-mono text-[12px] font-semibold', who.handle ? 'text-ink' : 'text-faint')}>{who.handle || 'Not chosen yet'}</span>
                                        <MonoLabel size="xs" tone={preview.tone} className="ml-auto shrink-0">{preview.state}</MonoLabel>
                                    </div>
                                    <p className={cx('whitespace-pre-wrap break-words text-[13px] leading-[1.55]', what.trim() ? 'text-ink-2' : 'text-faint')}>{what.trim() || 'Nothing written yet.'}</p>
                                    <MonoLabel as="p" size="xs" tone="faint">{[who.org ? `With ${who.org}` : null, placeShown, whenRead(when, whenWords.preview), sureness ? SURENESS_WORDS[sureness] : null].filter(Boolean).join(' · ')}</MonoLabel>
                                </div>
                            </div>
                        </section>
                        <div className="flex flex-col gap-1.5 rounded-lg border border-line-2 px-3.5 py-3 text-[12.5px] leading-[1.5] text-mute" data-testid={`${testId}-note`}>
                            <MonoLabel as="p" size="xs" tone="faint">{note.heading}</MonoLabel>
                            {note.body}
                        </div>
                    </div>
                </div>
            </div>
        </Modal>
    );
}
