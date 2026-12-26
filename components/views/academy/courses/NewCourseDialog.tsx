import React, { useState } from 'react';
import { academyErrWords } from '../academyRefusal';
import { useData } from '../../../../contexts/DataContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ActionButton, ChoiceCard, Field, Modal, TextArea, TextInput } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { ACADEMY_DELIVERIES, type AcademyDelivery } from '../../../../lib/academy';
import { COURSE_DESCRIPTION_MAX, COURSE_TITLE_MAX, DELIVERY_CHOICE_WORDS } from './coursesModel';

/**
 * New course: a name, a line on what it is, and how people take it as the three ChoiceCards (together on a date, alone any
 * time, just an assessment), chosen before the course exists. It sends `academy:create_course` (the server makes the creator
 * its first instructor and sets who can get on it from the delivery), then opens the new course's workspace on Build. Nothing
 * is sent until Create; a refusal says the server's words.
 */
/** The refusal's own words, never its support reference. */
const errWords = academyErrWords;

export default function NewCourseDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { openAcademy } = useNavActions();
    const { addToast } = useNotification();
    const [title, setTitle] = useState('');
    const [description, setDescription] = useState('');
    const [delivery, setDelivery] = useState<AcademyDelivery | null>(null);
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const dirty = title !== '' || description !== '' || delivery !== null;
    const titleProblem = tried && title.trim() === '' ? 'Give the course a name.' : null;
    const deliveryProblem = tried && delivery === null ? 'Choose how people take it.' : null;

    const reset = () => { setTitle(''); setDescription(''); setDelivery(null); setTried(false); setRefusal(null); };
    const close = () => { if (!busy) { reset(); onClose(); } };
    const create = async (e?: React.FormEvent) => {
        e?.preventDefault();
        setTried(true);
        if (busy || title.trim() === '' || delivery === null) return;
        setBusy(true);
        setRefusal(null);
        try {
            const made = await rpcAction('academy:create_course', { title: title.trim(), description: description.trim() || null, delivery }) as { id?: unknown } | null;
            addToast('Course created', null, '', { variant: 'success' });
            reset();
            onClose();
            if (made && typeof made.id === 'string') openAcademy(null, { record: { kind: 'course', id: made.id, phase: 'build' } });
        } catch (err) {
            setRefusal(errWords(err) ?? "That didn't go through. Try again.");
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open={open}
            onClose={close}
            size="wide"
            title="New course"
            dirty={dirty}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { void create(e); }}
            busy={busy}
            refusal={refusal}
            footer={(
                <>
                    <ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={close}>Cancel</ActionButton>
                    {/* The press marks the form tried before the browser checks its required fields, so our words show beside its own. */}
                    <ActionButton variant="primary" size="md" type="submit" className="max-md:min-h-11" loading={busy} onClick={() => setTried(true)} data-testid="new-course-create">Create</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4" data-testid="new-course">
                <Field label="Name" required error={titleProblem}>
                    <TextInput value={title} maxLength={COURSE_TITLE_MAX} onChange={(ev: React.ChangeEvent<HTMLInputElement>) => setTitle(ev.target.value)} placeholder="Medic I" />
                </Field>
                <Field label="What it is">
                    <TextArea value={description} rows={3} maxLength={COURSE_DESCRIPTION_MAX} onChange={(ev: React.ChangeEvent<HTMLTextAreaElement>) => setDescription(ev.target.value)} />
                </Field>
                <ChoiceCard
                    name="new-course-delivery"
                    legend="How people take it"
                    options={ACADEMY_DELIVERIES.map((d) => ({ value: d, title: DELIVERY_CHOICE_WORDS[d].title, sentence: DELIVERY_CHOICE_WORDS[d].sentence, icon: DELIVERY_CHOICE_WORDS[d].icon }))}
                    value={delivery}
                    onChange={setDelivery}
                    columns={3}
                    required
                />
                {deliveryProblem && <p role="alert" className="-mt-2 text-[12px] text-risk" data-testid="new-course-delivery-problem">{deliveryProblem}</p>}
            </div>
        </Modal>
    );
}
