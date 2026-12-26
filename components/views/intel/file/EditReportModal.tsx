import React, { useRef, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { clearsDraws } from '../../../../lib/intelReader';
import type { IntelRecordRow, IntelSubjectRef } from '../../../../lib/intelReads';
import { formatUserDateTime, toLocalDatetimeValue } from '../../../../lib/time';
import { ActionButton, Field, MonoLabel, SubjectChip, TextArea, TextInput } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { useIntelReader, wordsOf } from '../intelClient';
import { REVIEW_TONE, REVIEW_WORD } from '../intelScreensModel';
import AffiliationField, { AFFILIATION_LABEL } from './AffiliationField';
import ReportWizard from './ReportWizard';
import { editPayload, openedEvidence, openedTags, placeOf } from './editRecordModel';
import { useReportForm } from './useReportForm';

interface Props {
    record: IntelRecordRow;
    /** The file it is on, as this screen shows it (null: on none). An edit never changes it. */
    subject: IntelSubjectRef | null;
    /** intel:manage: an officer's edit, at any time, with the tags and evidence links too. */
    manage: boolean;
    /** Where this member may move it (intel:move_report's own rule): asked for from the Who step, once this has closed. */
    onMove?: (() => void) | null;
    onClose: () => void;
    onSaved: () => void;
}

/** An org an older record on an org's file still holds: only a person belongs to one, so it can be taken off, never changed. */
function HeldOrg({ held, value, onChange }: { held: string; value: string; onChange: (v: string) => void }) {
    const kept = value !== '';
    return (
        <div className="flex flex-col gap-1.5" data-testid="intel-edit-org-held">
            <MonoLabel size="xs" tone="mute">{AFFILIATION_LABEL}</MonoLabel>
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-ink">
                <span className="min-w-0 break-words">{kept ? held : `${held} is taken off when you save.`}</span>
                <ActionButton variant="link" size="sm" onClick={() => onChange(kept ? '' : held)}>{kept ? 'Take it off' : 'Keep it'}</ActionButton>
            </p>
            <p className="text-[12px] text-mute">Only a person can belong to an org, so this can be taken off but not changed.</p>
        </div>
    );
}

/** What saving does, by where the record is in its review. */
function SaveNote({ record: r, manage, handle }: { record: IntelRecordRow; manage: boolean; handle: string | null }) {
    if (r.state === 'accepted') {
        return (
            <>
                <p>It stays accepted, and changes at once for everyone who can read it.</p>
                <p>{handle ? `${handle}'s threat assessment` : 'Its threat assessment'} is worked out again as soon as you save.</p>
            </>
        );
    }
    if (r.state !== 'unverified') return <p>{`It stays ${REVIEW_WORD[r.state].toLowerCase()}, and moves no threat assessment.`}</p>;
    return (
        <>
            <p>It keeps waiting for review, marked <b className="font-mono font-semibold text-warn">UNVERIFIED</b>.</p>
            <p>It moves no threat assessment until an officer accepts it.{manage ? '' : ' You can change it until an officer reviews it.'}</p>
        </>
    );
}

/**
 * Edit a record (`intel:update_report`) in the form it is filed in (`ReportWizard`), everything filled in from the record: who
 * it is about shown and never swapped, the org they belong to beside them, what happened, where and when and how sure; an
 * officer also keeps its tags and evidence links. The classification is offered only where the server takes it from this
 * member (an officer, or a filer who clears what the record is now), and says what it is: a suggestion while the record
 * waits, its real level once reviewed. Its caveats are never sent. Only what changed is sent; the server's words come back as
 * they are, with everything typed still there. Mounted only while it is open: it holds the record it opened on, so a read
 * that lands meanwhile is never sent back as this member's change.
 */
export default function EditReportModal({ record, subject, manage, onMove = null, onClose, onSaved }: Props) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const discardQuestion = useDiscardQuestion();
    const { reader, can } = useIntelReader();
    const [r] = useState(record);
    const orgRef = useRef<HTMLInputElement>(null);
    const whatRef = useRef<HTMLTextAreaElement>(null);
    const held = r.affiliatedOrg ?? '';
    const form = useReportForm(() => ({ org: held, what: r.summary, place: placeOf(r), when: toLocalDatetimeValue(r.occurredAt), sureness: r.sureness, level: r.level }));
    const [tags, setTags] = useState(() => openedTags(r));
    const [evidence, setEvidence] = useState(() => openedEvidence(r));
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);

    const noun = r.kind === 'encounter' ? 'encounter' : 'report';
    const waiting = r.state === 'unverified';
    const onPerson = subject?.kind !== 'org';
    // The server's own rule (assertCanReclassify): reading it because you filed it is not enough to change its level.
    const levelOffered = manage || clearsDraws(reader, { level: r.level, markers: r.markers.map((m) => m.id) });
    const payload = editPayload(r, { ...form, affiliatedOrg: form.org, tags, evidence, level: levelOffered ? form.level : null }, manage);
    const ready = form.what.trim() !== '' && Object.keys(payload).length > 0;
    const dirty = form.touched || tags !== openedTags(r) || evidence !== openedEvidence(r);

    const submit = async () => {
        if (!ready || busy) return;
        setBusy(true);
        setProblem(null);
        try {
            await rpcAction('intel:update_report', payload);
            addToast(`The ${noun} is saved`, <i className="fa-solid fa-check" />, '', { variant: 'success' });
            onSaved();
            onClose();
        } catch (err) {
            setProblem(wordsOf(err, `The ${noun} wasn't saved. Try again.`));
            setBusy(false);
        }
    };
    // The move is a form of its own: this one closes first, asking about what was changed.
    const move = async () => {
        if (!onMove || (dirty && !(await discardQuestion()))) return;
        onMove();
    };

    const levelHint = !levelOffered ? "You don't hold all the clearance it needs (its level and any caveats), so only an officer can change its classification."
        : waiting ? 'It reads at this level while it waits. The officer who accepts it sets the real level.'
            : 'This is its real level, not a suggestion: another one changes who can read it as soon as you save.';

    return (
        <ReportWizard
            open
            onClose={onClose}
            testId="intel-edit"
            title={`Edit this ${noun}`}
            eyebrow={manage ? 'Intelligence manager' : 'Your filing, before review'}
            initialFocusRef={onPerson ? orgRef : whatRef}
            whatRef={whatRef}
            dirty={dirty}
            form={form}
            who={{
                body: (
                    <div className="flex items-center gap-2 max-sm:flex-col max-sm:items-start max-sm:gap-1.5" data-testid="intel-edit-who">
                        {subject
                            ? <SubjectChip subject={{ id: subject.id, handle: subject.handle, kind: subject.kind }} density="row" link="none" peek={false} className="flex-1 max-sm:w-full" />
                            : <span className="min-w-0 flex-1 text-[13px] text-mute">On no file</span>}
                        {onMove && <ActionButton variant="link" size="sm" disabled={busy} onClick={() => { void move(); }} data-testid="intel-edit-move">Move to another subject</ActionButton>}
                    </div>
                ),
                done: true,
                handle: subject?.handle ?? 'On no file',
                affiliation: onPerson ? <AffiliationField value={form.org} onChange={(org) => form.set({ org })} readsIndex={can('intel:view')} inputRef={orgRef} testId="intel-edit-org" />
                    : held !== '' ? <HeldOrg held={held} value={form.org} onChange={(org) => form.set({ org })} /> : null,
                org: form.org.trim(),
            }}
            onRecord
            othersFiling={!r.own}
            surenessOptional={r.sureness === null}
            when={{ empty: 'No time given', clear: 'Clear', preview: `Filed ${formatUserDateTime(r.createdAt)}` }}
            level={{
                legend: waiting ? 'Suggest a classification' : 'Classification',
                offered: levelOffered,
                markers: r.markers,
                hint: <p className="text-[12px] text-faint" data-testid="intel-edit-level-hint">{levelHint}{r.markers.length > 0 && levelOffered ? ' Its caveats stay as they are.' : ''}</p>,
            }}
            preview={{ heading: waiting ? 'As the officer will read it' : 'As it will read on file', state: REVIEW_WORD[r.state], tone: REVIEW_TONE[r.state] }}
            note={{ heading: 'When you save', body: <SaveNote record={r} manage={manage} handle={subject?.handle ?? null} /> }}
            classified={r.level > 0 || r.markers.length > 0}
            act={{ label: 'Save', icon: 'fa-check', keys: 'saves' }}
            ready={ready}
            busy={busy}
            problem={problem}
            onSubmit={() => { void submit(); }}
        >
            {manage && (
                <div className="flex flex-col gap-4 border-t border-line-2 pt-5">
                    <Field label="Tags" hint="Separated by commas.">
                        <TextInput value={tags} onChange={(e) => setTags(e.target.value)} maxLength={1300} data-testid="intel-edit-tags" />
                    </Field>
                    <Field label="Evidence links" hint="One web address a line.">
                        <TextArea value={evidence} onChange={(e) => setEvidence(e.target.value)} rows={3} data-testid="intel-edit-evidence" />
                    </Field>
                </div>
            )}
        </ReportWizard>
    );
}
