import React, { useState } from 'react';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ALLEGATION_MAX } from '../../../../lib/justice';
import apiService from '../../../../services/apiService';
import { ActionButton, Banner, Field, Modal, TextArea } from '../../../shared/ui';
import { appealLeftWords, landAppealResult } from './judgmentModel';
import { judgmentTitle } from './justiceModel';

/**
 * Appeal: the judgment record's verb for whoever may, inside the 14-day window (the record hides it after). A kit Modal:
 * the window, the grounds (written for the new bench and the other side), and Lodge the appeal through
 * `gov:appeal_judgment`. The writer decides again every time, and every refusal comes back in its words with the dialog
 * left open: NO_BENCH ("... The judgment stands."), the window shut, already appealed, not yours to appeal. The appeal's
 * case then opens.
 */

export interface AppealDialogProps {
    judgment: { id: string; ref: string; appealDueAt: string };
    nowMs: number;
    onClose: () => void;
    /** The appeal's case opened: the caller opens it. */
    onLodged: (caseId: string) => void;
}

const messageOf = (err: unknown): string => (err instanceof Error && err.message ? err.message : "The appeal wasn't lodged. Try again.");

export default function AppealDialog({ judgment, nowMs, onClose, onLodged }: AppealDialogProps) {
    const fmt = useFormatDate();
    const { addToast, confirm } = useNotification();
    const [grounds, setGrounds] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const text = grounds.trim();
    const ready = text !== '' && text.length <= ALLEGATION_MAX && !busy;

    const submit = async () => {
        if (!ready) return;
        setBusy(true);
        setRefusal(null);
        try {
            const res = await apiService.rpc('gov:appeal_judgment', { judgmentId: judgment.id, grounds: text });
            const opened = landAppealResult(res?.data);
            if (!opened) throw new Error('The appeal may not have been lodged. Check the judgment before appealing again.');
            addToast(`Appeal lodged: case ${opened.ref}`, <i className="fa-solid fa-scale-balanced" />, '', { variant: 'success', description: 'A new bench is drawn and the other side is told.' });
            onLodged(opened.caseId);
        } catch (err) {
            setRefusal(messageOf(err));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title={`Appeal ${judgmentTitle(judgment.ref).toLowerCase()}`}
            consequence="A new bench hears it, with none of the judges who sat on this one, and the other side is told."
            dirty={grounds.trim() !== ''}
            confirmDiscard={() => confirm({ title: 'Discard this appeal?', message: 'What you wrote is not kept.', confirmText: 'Discard' })}
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" disabled={!ready} data-testid="appeal-submit">
                        {busy ? 'Lodging' : 'Lodge the appeal'}
                    </ActionButton>
                </>
            )}
            data-testid="appeal-dialog"
        >
            <div className="flex flex-col gap-4">
                <p className="text-[13px] text-ink-2" data-testid="appeal-window">
                    {`You can appeal until ${fmt.date(judgment.appealDueAt)} · ${appealLeftWords(judgment.appealDueAt, nowMs)}. A judgment is appealed once.`}
                </p>
                <Field label="Your grounds" required hint={`Say why the judgment is wrong, in up to ${ALLEGATION_MAX} characters. The new bench and the other side read it as written.`}>
                    <TextArea
                        value={grounds}
                        onChange={(e) => setGrounds(e.target.value)}
                        rows={5}
                        maxLength={ALLEGATION_MAX}
                        className="font-serif text-[15px] leading-[1.6]"
                        data-capture="classified"
                        data-testid="appeal-grounds"
                    />
                </Field>
                {refusal && <Banner tone="risk" variant="boxed" icon={<i className="fa-solid fa-circle-exclamation" />} title="Not lodged" data-testid="appeal-refusal">{refusal}</Banner>}
            </div>
        </Modal>
    );
}
