import React, { useRef, useState } from 'react';
import { useNotification } from '../../../../contexts/NotificationContext';
import { fromLocalDatetimeValue } from '../../../../lib/time';
import type { IntelPlace, IntelSubjectRef } from '../../../../lib/intelReads';
import { MonoLabel } from '../../../shared/ui';
import { levelName, staysLine } from '../flowsModel';
import { intelAct, useIntelReader, wordsOf } from '../intelClient';
import AffiliationField from './AffiliationField';
import ReportWizard from './ReportWizard';
import SubjectPicker from './SubjectPicker';
import { NO_SUBJECT, filePlaceOf, pickKind, pickOfSubject, placePayload, subjectChosen, subjectPayload, typedPickOf, type FileAbout, type SubjectPick } from './subjectPick';
import { useReportForm } from './useReportForm';

/** A collection task a filing answers (Collection's "File against this task"); `level` is the task's own marking, drawn beside its question. */
export interface FileTaskContext { id: string; question: string; level: number; /** What the task asks about: the form opens on them. */ subject?: IntelSubjectRef | null; place?: IntelPlace | null }

interface Props {
    open: boolean;
    onClose: () => void;
    /** Filing against a task: the report is tagged to it and the task closes when an officer accepts it. */
    task?: FileTaskContext | null;
    onFiled?: () => void;
    /** A handle a door hands in (the debrief's client): the form opens on it as typed, and it is the form's starting point. */
    handle?: string;
    /** Opened from a subject's file: on that subject, or on the org a person is being put in. */
    about?: FileAbout | null;
}

/**
 * File a report (Intelligence 12c / 1f): the report form (`ReportWizard`) opened empty, with a suggested classification at
 * most the filer's own, starting at the task's for an answer to one, and the honest note: it goes live UNVERIFIED and moves
 * no threat assessment until an officer accepts it. An existing subject the filer can read shows what is already on its
 * file, counted only over the records THEY can read (SubjectPicker). Mounted only while it is open, so every opening starts
 * empty.
 */
export default function FileReportModal({ open, onClose, task = null, onFiled, handle = '', about = null }: Props) {
    const { addToast } = useNotification();
    const { ladder, can } = useIntelReader();
    const [start] = useState<SubjectPick>(() => (about?.subject ? pickOfSubject(about.subject) : task?.subject ? typedPickOf(task.subject) : handle.trim() ? { picked: null, handle: handle.trim(), kind: 'person' } : NO_SUBJECT));
    const [who, setWho] = useState<SubjectPick>(start);
    const orgRef = useRef<HTMLInputElement>(null);
    // An answer to a task starts at the task's own level (its filer clears it, or could not have read it).
    const taskLevel = task?.level ?? 0;
    const form = useReportForm(() => ({ org: about?.affiliatedOrg ?? '', what: '', place: filePlaceOf(task?.place), when: '', sureness: null, level: taskLevel }));
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);

    const whoDone = subjectChosen(who);
    // Only a person belongs to an org: a report on an org neither asks nor sends one.
    const onPerson = pickKind(who) === 'person';
    const orgShown = onPerson ? form.org.trim() : '';
    const ready = whoDone && form.what.trim() !== '' && form.sureness !== null;
    const stays = staysLine(who.picked);

    const submit = async () => {
        if (!ready || busy) return;
        setBusy(true);
        setProblem(null);
        try {
            const occurredAt = fromLocalDatetimeValue(form.when);
            await intelAct('intel:file_report', {
                ...subjectPayload(who),
                ...(orgShown ? { affiliatedOrg: orgShown } : {}),
                what: form.what.trim(),
                ...placePayload(form.place),
                ...(occurredAt ? { occurredAt } : {}),
                sureness: form.sureness,
                suggestedLevel: form.level,
                ...(task ? { taskId: task.id } : {}),
            });
            addToast('Report filed', <i className="fa-solid fa-file-shield" />, '', { variant: 'success', description: 'It waits for an officer to accept it.' });
            onFiled?.();
            onClose();
        } catch (err) {
            setProblem(wordsOf(err, "Your report wasn't filed. Try again."));
            setBusy(false);
        }
    };

    return (
        <ReportWizard
            open={open}
            onClose={onClose}
            testId="intel-file"
            title="File a report"
            initialFocusRef={about?.onAffiliation ? orgRef : undefined}
            dirty={who.picked?.id !== start.picked?.id || who.handle !== start.handle || who.kind !== start.kind || form.touched}
            eyebrow={task ? 'Answering a task' : 'Intelligence'}
            consequence={task ? (
                <span className="inline-flex max-w-full flex-wrap items-center gap-2" data-capture={task.level > 0 ? 'classified' : undefined}>
                    <span className="min-w-0">{task.question}</span>
                    {task.level > 0 && <MonoLabel size="xs" tone="mute" className="shrink-0 rounded border border-line px-1.5 py-0.5" data-testid="intel-file-task-level">{levelName(task.level, ladder)}</MonoLabel>}
                </span>
            ) : undefined}
            form={form}
            who={{
                body: <SubjectPicker value={who} onChange={setWho} readsIndex={can('intel:view')} testId="intel-file" />,
                done: whoDone,
                handle: who.picked ? who.picked.handle : who.handle.trim(),
                affiliation: onPerson ? <AffiliationField value={form.org} onChange={(org) => form.set({ org })} readsIndex={can('intel:view')} inputRef={orgRef} testId="intel-file-org" /> : null,
                org: orgShown,
            }}
            when={{ empty: 'Just now', clear: 'Now', preview: 'Just now' }}
            level={{
                legend: 'Suggest a classification',
                offered: true,
                markers: [],
                hint: taskLevel > 0 ? (
                    <p className="text-[12px] text-faint" data-testid="intel-file-level-task">
                        {form.level === taskLevel ? 'Same as the task.' : `The task is ${levelName(taskLevel, ladder)}.`} The officer who accepts it sets the real level.
                    </p>
                ) : <p className="text-[12px] text-faint">Optional. The officer who accepts it sets the real level.</p>,
            }}
            preview={{ heading: 'As the officer will read it', state: 'Unverified', tone: 'warn' }}
            note={{
                heading: 'When you file',
                body: (
                    <>
                        <p>It goes live to the org at once, marked <b className="font-mono font-semibold text-warn">UNVERIFIED</b>.</p>
                        <p>It moves no threat assessment until an officer accepts it.{stays ? ` ${stays}` : ''}</p>
                    </>
                ),
            }}
            classified={taskLevel > 0}
            act={{ label: 'File it', icon: 'fa-paper-plane', keys: 'files it' }}
            ready={ready}
            busy={busy}
            problem={problem}
            onSubmit={() => { void submit(); }}
        />
    );
}
