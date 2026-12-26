import React, { useState } from 'react';
import { academyErrWords } from '../academyRefusal';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { fromZonedDatetimeValue } from '../../../../lib/time';
import { ActionButton, Field, Modal, TextInput } from '../../../shared/ui';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { RUN_TITLE_MAX, newRunProblems, type NewRunForm } from './workspaceModel';

/**
 * New run: a dated run of a published course, its name, when it starts and ends (on the clock the run's page shows, the reader's zone), where, and its seats
 * (none is no limit). It sends `academy:create_session` (the server asserts the course's staff, that it is published and not self-paced); nothing is sent
 * until Schedule, and a refusal says the server's words.
 */
/** The refusal's own words, never its support reference. */
const errWords = academyErrWords;

export default function NewRunDialog({ open, courseId, onClose, onCreated }: { open: boolean; courseId: string; onClose: () => void; onCreated: () => void }) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { prefs } = useFormatDate();
    const toIso = (value: string) => fromZonedDatetimeValue(value, prefs);
    const [form, setForm] = useState({ title: '', startsAt: '', endsAt: '', location: '', capacity: '' });
    const [tried, setTried] = useState(false);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const problems = tried ? newRunProblems(form, toIso) : {};
    const set = (k: keyof typeof form) => (ev: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: ev.target.value }));
    const close = () => { if (!busy) { setForm({ title: '', startsAt: '', endsAt: '', location: '', capacity: '' }); setTried(false); setRefusal(null); onClose(); } };
    const schedule = async () => {
        setTried(true);
        if (busy || Object.keys(newRunProblems(form, toIso)).length > 0) return;
        setBusy(true);
        setRefusal(null);
        try {
            await rpcAction('academy:create_session', {
                courseId, title: form.title.trim(), startsAt: toIso(form.startsAt), endsAt: toIso(form.endsAt),
                location: form.location.trim() || null, capacity: form.capacity.trim() === '' ? null : Number(form.capacity),
            });
            // No success toast: the new run lands in Runs, on screen, once the course is read again.
            setBusy(false);
            close();
            onCreated();
        } catch (err) {
            setRefusal(errWords(err) ?? "That didn't go through. Try again.");
            setBusy(false);
        }
    };
    return (
        <Modal
            open={open}
            onClose={close}
            size="standard"
            title="New run"
            dirty={Object.values(form).some((v) => v !== '')}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void schedule(); }}
            busy={busy}
            refusal={refusal}
            footer={(
                <>
                    <ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={close}>Cancel</ActionButton>
                    <ActionButton variant="primary" size="md" type="submit" className="max-md:min-h-11" loading={busy} data-testid="new-run-schedule">Schedule</ActionButton>
                </>
            )}
        >
            <RunFields form={form} problems={problems} set={set} data-testid="new-run-form" />
        </Modal>
    );
}

/** A dated run's five fields, New run's and Edit run's (`runs/EditRunDialog`). */
export function RunFields({ form, problems, set, 'data-testid': testId }: {
    form: NewRunForm; problems: Partial<Record<keyof NewRunForm, string>>;
    set: (k: keyof NewRunForm) => (ev: React.ChangeEvent<HTMLInputElement>) => void; 'data-testid'?: string;
}) {
    return (
        <div className="grid gap-4 sm:grid-cols-2" data-testid={testId}>
            <Field label="Name" required error={problems.title} className="sm:col-span-2">
                <TextInput value={form.title} maxLength={RUN_TITLE_MAX} onChange={set('title')} placeholder="Intake 5" />
            </Field>
            <Field label="Starts" error={problems.startsAt}><TextInput type="datetime-local" value={form.startsAt} onChange={set('startsAt')} /></Field>
            <Field label="Ends" error={problems.endsAt}><TextInput type="datetime-local" value={form.endsAt} onChange={set('endsAt')} /></Field>
            <Field label="Where"><TextInput value={form.location} maxLength={RUN_TITLE_MAX} onChange={set('location')} /></Field>
            <Field label="Seats" error={problems.capacity}><TextInput type="number" inputMode="numeric" min={1} value={form.capacity} onChange={set('capacity')} /></Field>
        </div>
    );
}
