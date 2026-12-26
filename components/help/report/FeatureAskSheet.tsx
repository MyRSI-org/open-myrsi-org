import React, { useRef, useState } from 'react';
import Modal from '../../shared/ui/surface/Modal';
import Field, { TextArea, TextInput } from '../../shared/ui/surface/Field';
import ActionButton from '../../shared/ui/surface/ActionButton';
import type { SupportEnvelopeLine } from '../../../lib/support/envelope';
import { SUPPORT_WHAT_INSTEAD_MAX, SUPPORT_WORDS_MAX } from '../../../lib/support/vocabulary';
import type { EnvelopeDraft } from '../../../lib/capture/envelope';
import EnvelopeLines from './EnvelopeLines';
import { envelopeToSend } from './envelopeParts';
import { fileAsk, filingRefusal, type FilingPayload, type FilingResult } from './supportClient';

/**
 * What the member wants to be able to do (the one required field), and what they do today instead. Private on submit: it goes
 * to the org's admins. It carries one envelope line, the screen it was asked from, shown as Where it belongs and strikable
 * like every line.
 */
const ASK_LINES: readonly SupportEnvelopeLine[] = ['screen'];

export interface FeatureAskSheetProps {
    open: boolean;
    onClose: () => void;
    draft: EnvelopeDraft;
    screenLabel: (view: string) => string;
    onSent: (result: FilingResult) => void;
    confirmDiscard?: () => Promise<boolean> | boolean;
    send?: (p: FilingPayload) => Promise<FilingResult>;
}

export default function FeatureAskSheet({ open, onClose, draft, screenLabel, onSent, confirmDiscard, send = fileAsk }: FeatureAskSheetProps) {
    const [words, setWords] = useState('');
    const [instead, setInstead] = useState('');
    const [struck, setStruck] = useState<ReadonlySet<SupportEnvelopeLine>>(() => new Set());
    const [missing, setMissing] = useState(false);
    const [sending, setSending] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const wordsRef = useRef<HTMLInputElement>(null);

    const submit = async () => {
        if (sending) return;
        if (words.trim() === '') {
            setMissing(true);
            wordsRef.current?.focus();
            return;
        }
        setSending(true);
        setFailed(null);
        try {
            const result = await send({
                words, whatInstead: instead.trim() === '' ? null : instead, creditOk: false, envelope: envelopeToSend(draft, struck, ASK_LINES),
            });
            onSent(result);
        } catch (e) {
            setFailed(filingRefusal(e));
        } finally {
            setSending(false);
        }
    };

    return (
        <Modal
            open={open}
            onClose={onClose}
            eyebrow="Private until picked up"
            title="Ask for a feature"
            size="standard"
            dirty={words.trim() !== '' || instead.trim() !== ''}
            confirmDiscard={confirmDiscard}
            initialFocusRef={wordsRef}
            onSubmit={() => { void submit(); }}
            data-report-sheet="ask"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={sending} icon={<i className="fa-solid fa-paper-plane text-[11px]" aria-hidden="true" />}>{"Send to my org's admins"}</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-5">
                <Field label="What do you want to be able to do?" required error={missing ? 'Say what you want to be able to do.' : undefined}>
                    <TextInput
                        ref={wordsRef}
                        maxLength={SUPPORT_WORDS_MAX}
                        value={words}
                        onChange={(e) => { setWords(e.target.value); if (missing) setMissing(false); }}
                    />
                </Field>
                <Field label="What do you do today instead?">
                    <TextArea rows={3} maxLength={SUPPORT_WHAT_INSTEAD_MAX} value={instead} onChange={(e) => setInstead(e.target.value)} />
                </Field>
                <EnvelopeLines draft={draft} struck={struck} onToggle={(l) => setStruck((s) => (s.has(l) ? new Set() : new Set([l])))} screenLabel={screenLabel} lines={ASK_LINES} heading="Where it belongs" />
                {failed && <p role="alert" className="m-0 text-[12.5px] text-risk" data-report-failed="">{failed}</p>}
            </div>
        </Modal>
    );
}
