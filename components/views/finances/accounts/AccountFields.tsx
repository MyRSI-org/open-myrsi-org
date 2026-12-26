import React, { useEffect, useState } from 'react';
import { ActionButton, ChoiceCard } from '../../../shared/ui';
import CheckedTextField, { type TextCheck } from '../../../shared/CheckedTextField';
import SaveLine from '../../../shared/ui/surface/SaveLine';
import { useFieldSave } from '../../../shared/ui/surface/useFieldSave';
import { useData } from '../../../../contexts/DataContext';
import type { TreasuryAccount, TreasuryAccountType } from '../../../../types';
import { TREASURY_ACCOUNT_DESCRIPTION_MAX, TREASURY_ACCOUNT_NAME_MAX } from '../../../../lib/ledger';
import { ACCOUNT_GLYPH, ACCOUNT_TYPE_WORD } from '../ledger/ledgerWords';
import { ACCOUNT_TYPE_ORDER, ACCOUNT_TYPE_SENTENCE, altInput, nameProblem, nearCap } from './accountsModel';

type Check = TextCheck;

const checkName: Check = (t) => ({ value: t.trim(), problem: nameProblem(t) });
const checkAlt: Check = (t) => { const a = altInput(t); return { value: a.value ?? '', problem: a.problem }; };
const checkDescription: Check = (t) => ({
    value: t.trim(),
    problem: t.trim().length > TREASURY_ACCOUNT_DESCRIPTION_MAX ? `Keep it to ${TREASURY_ACCOUNT_DESCRIPTION_MAX} characters.` : null,
});

/**
 * An account edited in its opened row, never a dialog with Save (New account stays a create); the name, the alt and the
 * description save themselves, what it is for as it is chosen. Each write sends its own column (`finance:update_account`
 * takes each one alone); the page reads again once it lands. No toast.
 */
export default function AccountFields({ account: a, focusAlt, onSaved, onClose }: {
    account: TreasuryAccount;
    /** Opened from "Name the alt": the alt has the focus. */
    focusAlt: boolean;
    onSaved: () => void;
    onClose: () => void;
}) {
    const { rpcAction } = useData();
    const write = async (patch: Record<string, string>) => {
        const res = await rpcAction('finance:update_account', { accountId: a.id, ...patch });
        onSaved();
        return res;
    };
    const ids = { name: `account-${a.id}-name`, alt: `account-${a.id}-alt`, description: `account-${a.id}-description` };
    useEffect(() => { document.getElementById(focusAlt ? ids.alt : ids.name)?.focus(); }, [focusAlt, ids.alt, ids.name]);

    // What it is for: shown as picked at once, sent as it is chosen.
    const [kind, setKind] = useState<TreasuryAccountType>(a.type);
    const [seenKind, setSeenKind] = useState(a.type);
    const kindSave = useFieldSave<TreasuryAccountType>((t) => write({ type: t }), { record: a.id });
    if (a.type !== seenKind) {
        setSeenKind(a.type);
        if (!kindSave.held) setKind(a.type);
    }

    return (
        <div className="flex flex-col gap-5 border-t border-line-2 bg-well/30 px-4 py-4 md:pl-[66px]" role="group" aria-label={`Edit ${a.name}`} data-testid="account-fields">
            <div className="grid gap-4 md:grid-cols-2">
                <CheckedTextField
                    id={ids.name}
                    label="Name"
                    record={a.id}
                    value={a.name}
                    check={checkName}
                    send={(name) => write({ name })}
                    hint={(t) => nearCap(t.trim().length, TREASURY_ACCOUNT_NAME_MAX)}
                />
                <CheckedTextField
                    id={ids.alt}
                    label="Which alt holds it"
                    record={a.id}
                    value={a.gameHandle ?? ''}
                    check={checkAlt}
                    send={(gameHandle) => write({ gameHandle })}
                    hint={() => 'Members see it when they record a deposit.'}
                    placeholder="ORG_BANK"
                    mono
                />
            </div>
            <div>
                <ChoiceCard
                    name={`account-type-${a.id}`}
                    legend="What is it for?"
                    legendStyle="label"
                    columns={2}
                    value={kind}
                    onChange={(t) => { setKind(t); kindSave.commit(t); }}
                    options={ACCOUNT_TYPE_ORDER.map((t) => ({ value: t, title: ACCOUNT_TYPE_WORD[t], icon: ACCOUNT_GLYPH[t], sentence: ACCOUNT_TYPE_SENTENCE[t] }))}
                />
                <SaveLine state={kindSave.state} onRetry={kindSave.retry} className="mt-1.5" />
            </div>
            <CheckedTextField
                id={ids.description}
                label="Description"
                record={a.id}
                value={a.description ?? ''}
                check={checkDescription}
                send={(description) => write({ description })}
                area
            />
            <div className="flex justify-end">
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={onClose} data-testid="account-fields-done">Done</ActionButton>
            </div>
        </div>
    );
}
