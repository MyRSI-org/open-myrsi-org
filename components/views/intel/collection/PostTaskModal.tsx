import React, { useId, useMemo, useState } from 'react';
import { useNotification } from '../../../../contexts/NotificationContext';
import { fromLocalDatetimeValue } from '../../../../lib/time';
import type { IntelSubjectRef } from '../../../../lib/intelReads';
import { INTEL_TASK_DETAIL_MAX, INTEL_TASK_QUESTION_MAX } from '../../../../lib/intelVocab';
import { ActionButton, Field, Modal, Select, TextArea, TextInput } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import ChoiceCard from '../../../shared/ui/surface/ChoiceCard';
import { clampLevel, levelChoices } from '../flowsModel';
import { intelAct, useIntelReader, wordsOf } from '../intelClient';
import SubjectPicker from '../file/SubjectPicker';
import { NO_SUBJECT, type SubjectPick } from '../file/subjectPick';

/** An ask for eyes this task answers (Collection's "Answer"): the task is posted on its subject and settles it. */
export interface EyesContext { id: string; subject: IntelSubjectRef; note: string }

/**
 * Post a task (intel:verify, Intelligence 1l / 12c "an officer can ask for eyes"): a question, a window (a priority task
 * ends within 30 days; a standing question has none), a level at most the poster's (members below it never see the task),
 * and an optional subject they can read. Answering it is an ordinary report filed against the task.
 */
export default function PostTaskModal({ open, onClose, eyes = null, onPosted }: { open: boolean; onClose: () => void; eyes?: EyesContext | null; onPosted?: () => void }) {
    const { addToast } = useNotification();
    const { reader, ladder, can } = useIntelReader();
    const baseId = useId();
    const levels = useMemo(() => levelChoices(ladder, reader), [ladder, reader]);
    const discardQuestion = useDiscardQuestion();
    const [question, setQuestion] = useState('');
    const [detail, setDetail] = useState(eyes?.note ?? '');
    const [priority, setPriority] = useState<'priority' | 'standing'>('priority');
    const [ends, setEnds] = useState('');
    const [about, setAbout] = useState<SubjectPick>(NO_SUBJECT);
    const [level, setLevel] = useState(0);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);

    const endsAt = fromLocalDatetimeValue(ends);
    const ready = question.trim() !== '' && (priority === 'standing' || endsAt !== null);

    const submit = async () => {
        if (!ready || busy) return;
        setBusy(true);
        setProblem(null);
        try {
            await intelAct('intel:post_task', {
                question: question.trim(),
                ...(detail.trim() ? { detail: detail.trim() } : {}),
                priority,
                ...(priority === 'priority' && endsAt ? { windowEndsAt: endsAt } : {}),
                level: clampLevel(level, levels),
                ...(eyes ? { eyesId: eyes.id } : about.picked ? { subjectId: about.picked.id } : {}),
            });
            addToast('Task posted', <i className="fa-solid fa-binoculars" />, '', { variant: 'success', description: eyes ? 'The ask for eyes is answered with it.' : undefined });
            onPosted?.();
            onClose();
        } catch (err) {
            setProblem(wordsOf(err, "The task wasn't posted. Try again."));
            setBusy(false);
        }
    };

    return (
        <Modal
            open={open}
            onClose={onClose}
            title={eyes ? `Answer: eyes on ${eyes.subject.handle}` : 'Post a task'}
            dirty={question !== '' || detail !== (eyes?.note ?? '') || priority !== 'priority' || ends !== '' || about.picked !== null || about.handle !== '' || level !== 0}
            confirmDiscard={discardQuestion}
            consequence="Ask the org for the intel you need. Answers are filed as ordinary reports against the task."
            size="standard"
            onSubmit={() => { void submit(); }}
            data-testid="intel-task-modal"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={busy} disabled={!ready} data-testid="intel-task-submit">Post it</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-5">
                <Field label="The question">
                    <TextInput value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={INTEL_TASK_QUESTION_MAX} data-testid="intel-task-question" />
                </Field>
                <Field label="What you need to know">
                    <TextArea value={detail} onChange={(e) => setDetail(e.target.value)} rows={2} maxLength={INTEL_TASK_DETAIL_MAX} />
                </Field>
                <ChoiceCard
                    name={`${baseId}-priority`}
                    legend="Kind"
                    legendStyle="label"
                    variant="chip"
                    options={[{ value: 'priority', title: 'Priority task' }, { value: 'standing', title: 'Standing question' }]}
                    value={priority}
                    onChange={(v) => setPriority(v as 'priority' | 'standing')}
                />
                {priority === 'priority' && (
                    <Field label="Closes at" hint="Within 30 days.">
                        <TextInput type="datetime-local" value={ends} onChange={(e) => setEnds(e.target.value)} data-testid="intel-task-ends" />
                    </Field>
                )}
                {!eyes && <SubjectPicker value={about} onChange={setAbout} readsIndex={can('intel:view')} typed={false} label="About a subject (optional)" showFileLine={false} testId="intel-task-subject" />}
                <Field label="Who sees it">
                    <Select value={String(clampLevel(level, levels))} onChange={(e) => setLevel(Number(e.target.value))}>
                        {levels.map((l) => <option key={l.level} value={l.level}>{l.name}</option>)}
                    </Select>
                </Field>
                {problem && <p role="alert" className="text-[12.5px] text-risk">{problem}</p>}
            </div>
        </Modal>
    );
}
