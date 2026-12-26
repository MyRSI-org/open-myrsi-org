import React, { useState } from 'react';
import Field, { Select } from '../../../shared/ui/surface/Field';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import type { FinanceBooks, TreasuryAccount } from '../../../../types';
import type { FinanceRead } from '../useFinanceRead';
import { SkeletonBar, Unavailable } from '../shell/states';
import RulePanel from './RulePanel';
import { SERVICE_FEE_WORDS } from './accountsModel';

const words = (e: unknown): string => (e instanceof Error ? e.message : '').replace(/\s*\(ref: [^)]*\)\s*$/, '').trim() || 'Try again.';

/**
 * Where a completed client job's fee lands. One choice in Accounts & rules, the org's active accounts or none; the server
 * holds it to this org and an active account, and checks it again at each completion. A choice archived since is named as
 * archived, never shown as active.
 */
export default function ServiceFees({ books, accounts, onSaved }: {
    books: FinanceRead<FinanceBooks>;
    accounts: TreasuryAccount[];
    onSaved: () => void;
}) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [saving, setSaving] = useState(false);
    const read = books.read;
    const block = read.status === 'ok' ? read.data.serviceFeeAccount : null;

    const panel = (body: React.ReactNode) => (
        <RulePanel id="service-fees" icon="fa-file-invoice-dollar" title="Service fees" enter={2}>{body}</RulePanel>
    );
    if (read.status === 'loading') return panel(<SkeletonBar className="h-10 w-full max-w-[360px]" />);
    if (read.status === 'error' || !block || block.state !== 'ok') return panel(<Unavailable what="the service fee account" onRetry={books.retry} />);

    const chosen = block.data;
    const active = accounts.filter((a) => a.isActive);
    const held = chosen === null ? null : accounts.find((a) => a.id === chosen) ?? null;
    const archived = chosen !== null && (!held || !held.isActive);

    const choose = async (raw: string) => {
        const next = raw === '' ? null : Number(raw);
        if (saving || next === chosen) return;
        setSaving(true);
        try {
            await rpcAction('finance:set_service_fee_account', { accountId: next });
            addToast(SERVICE_FEE_WORDS.saved, null, '', { variant: 'success' });
            onSaved();
        } catch (err) {
            addToast(SERVICE_FEE_WORDS.notSaved, null, '', { variant: 'error', description: words(err) });
        } finally {
            setSaving(false);
        }
    };

    return panel(
        <div className="max-w-[420px]" data-testid="service-fees">
            <Field label={SERVICE_FEE_WORDS.label} hint={chosen === null ? SERVICE_FEE_WORDS.hintNone : archived ? SERVICE_FEE_WORDS.hintArchived : SERVICE_FEE_WORDS.hintChosen}>
                <Select value={chosen === null ? '' : String(chosen)} disabled={saving} onChange={(e) => { void choose(e.target.value); }} data-testid="service-fee-account">
                    <option value="">{SERVICE_FEE_WORDS.none}</option>
                    {archived && <option value={String(chosen)} disabled>{held ? `${held.name} (archived)` : 'An archived account'}</option>}
                    {active.map((a) => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
                </Select>
            </Field>
        </div>,
    );
}
