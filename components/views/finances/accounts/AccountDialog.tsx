import React, { useState } from 'react';
import { ActionButton, Banner, ChoiceCard, Field, Modal, TextArea, TextInput } from '../../../shared/ui';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import type { TreasuryAccountType } from '../../../../types';
import { TREASURY_ACCOUNT_DESCRIPTION_MAX, TREASURY_ACCOUNT_NAME_MAX } from '../../../../lib/ledger';
import { ACCOUNT_GLYPH, ACCOUNT_TYPE_WORD } from '../ledger/ledgerWords';
import { ACCOUNT_TYPE_ORDER, ACCOUNT_TYPE_SENTENCE, altInput, nameProblem, nearCap } from './accountsModel';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';

/**
 * 1h — a new treasury account (finance:manage): its name, what it is for (the four types, each with its job), the alt its
 * aUEC sits in (members see it when they record a deposit) and a description. Replaces v15's CreateAccountModal. An
 * account that exists is edited in its row, never here.
 */
const words = (e: unknown): string => (e instanceof Error ? e.message : '').replace(/\s*\(ref: [^)]*\)\s*$/, '').trim() || 'Try again.';

export default function AccountDialog({ onClose, onDone }: {
    onClose: () => void;
    onDone: () => void;
}) {
    const discardQuestion = useDiscardQuestion();
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [name, setName] = useState('');
    const [type, setType] = useState<TreasuryAccountType>('general');
    const [alt, setAlt] = useState('');
    const [description, setDescription] = useState('');
    const [busy, setBusy] = useState(false);
    const [tried, setTried] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const nameIssue = nameProblem(name);
    const altParsed = altInput(alt);
    const descIssue = description.trim().length > TREASURY_ACCOUNT_DESCRIPTION_MAX ? `Keep it to ${TREASURY_ACCOUNT_DESCRIPTION_MAX} characters.` : null;
    const dirty = name.length > 0 || alt.length > 0 || description.length > 0;

    const submit = async () => {
        setTried(true);
        if (busy || nameIssue || altParsed.problem || descIssue) return;
        setBusy(true);
        setError(null);
        try {
            const body = { name: name.trim(), type, description: description.trim(), gameHandle: altParsed.value ?? '' };
            await rpcAction('finance:create_account', body);
            addToast('Account created', null, '', { variant: 'success', description: name.trim() });
            onDone();
        } catch (err) {
            setError(words(err));
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            size="wide"
            title="New account"
            dirty={dirty}
            confirmDiscard={discardQuestion}
            onSubmit={(e) => { e.preventDefault(); void submit(); }}
            footer={(
                <div className="flex w-full flex-wrap items-center justify-end gap-2">
                    <ActionButton variant="ghost" className="max-md:min-h-11" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={busy} className="max-md:min-h-11" data-testid="account-save">Create account</ActionButton>
                </div>
            )}
            data-testid="account-dialog"
        >
            <div className="flex flex-col gap-5">
                {error && <Banner tone="risk" variant="boxed" title="Not created" role="alert">{error}</Banner>}
                <Field label="Name" required error={tried && nameIssue ? nameIssue : undefined} hint={nearCap(name.trim().length, TREASURY_ACCOUNT_NAME_MAX)}>
                    <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Insurance reserve" data-testid="account-name" />
                </Field>
                <ChoiceCard
                    name="account-type"
                    legend="What is it for?"
                    legendStyle="label"
                    columns={2}
                    value={type}
                    onChange={setType}
                    options={ACCOUNT_TYPE_ORDER.map((t) => ({ value: t, title: ACCOUNT_TYPE_WORD[t], icon: ACCOUNT_GLYPH[t], sentence: ACCOUNT_TYPE_SENTENCE[t] }))}
                />
                <Field label="Which alt holds it" hint="Members see it when they record a deposit." error={tried && altParsed.problem ? altParsed.problem : undefined}>
                    <TextInput value={alt} onChange={(e) => setAlt(e.target.value)} placeholder="ORG_BANK" autoComplete="off" spellCheck={false} className="font-mono" data-testid="account-alt" />
                </Field>
                <Field label="Description" error={descIssue ?? undefined}>
                    <TextArea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
                </Field>
            </div>
        </Modal>
    );
}
