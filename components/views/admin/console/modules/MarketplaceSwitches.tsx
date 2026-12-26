import React, { useEffect, useState } from 'react';
import { useAuth } from '../../../../../contexts/AuthContext';
import { useConfig } from '../../../../../contexts/ConfigContext';
import { useData } from '../../../../../contexts/DataContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import type { TreasuryAccount } from '../../../../../types';
import { ActionButton, Select, Setting, SkeletonRows, StatusChip } from '../../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../../shared/ui/surface/useShownAfter';
import {
    MARKETPLACE_SWITCH_WORDS, accountLine, accountPickerShown, defaultAccountOf, heldOffBy, switchShown, type MarketplaceSwitchWords,
} from './marketplaceSwitchesModel';

type Features = Record<string, Record<string, unknown> | undefined>;
type Accounts = { state: 'loading' } | { state: 'ready'; rows: TreasuryAccount[] } | { state: 'failed' };

const errWords = (err: unknown): string | null => (err instanceof Error && err.message ? err.message : null);

/**
 * Marketplace's switches inside its Admin › Modules row: Accept part-trade in goods, The org can trade as itself (the
 * account picker; its consequence "This commits org assets"), each stating what it commits the org to, then Clients'
 * access, kept. Each is the kit's compact Setting, its consequence confirm before it flips (`admin:update_features`, the
 * row's own write). Org selling shows whether it is in effect (Finances included); turning it on is never pre-empted here:
 * without Finances or an account the server refuses, and its words are said under the switch. Turning any of them off stops
 * new activity and never voids a live contract.
 */
export default function MarketplaceSwitches({ features, canChange }: { features: Features; canChange: boolean }) {
    const { updateOrgFeatures } = useConfig();
    const sub = features.marketplace ?? {};
    const [refusals, setRefusals] = useState<Partial<Record<MarketplaceSwitchWords['flag'] | 'client_visible', string>>>({});

    const flip = (flag: MarketplaceSwitchWords['flag'] | 'client_visible') => async (next: boolean) => {
        setRefusals((r) => ({ ...r, [flag]: undefined }));
        try {
            await updateOrgFeatures({ marketplace: { [flag]: next } });
        } catch (err) {
            // The server's words under the switch (never a toast that leaves): it stays where it was.
            setRefusals((r) => ({ ...r, [flag]: errWords(err) ?? 'This was not changed.' }));
            throw err;
        }
    };

    return (
        <div className="flex flex-col divide-y divide-line-2" data-testid="marketplace-switches">
            {MARKETPLACE_SWITCH_WORDS.map((w) => (
                <Setting
                    key={w.flag}
                    density="compact"
                    data-switch={w.flag}
                    name={w.name}
                    explainer={w.explainer}
                    now=""
                    consequence={w.consequence}
                    lands={[]}
                    checked={switchShown(features as never, w.flag)}
                    onChange={flip(w.flag)}
                    disabled={!canChange}
                >
                    {w.flag === 'org_selling' && <SalesAccount features={features} canChange={canChange} />}
                    {w.flag === 'org_selling' && heldOffBy(features as never) && <p className="text-[12px] text-warn" data-testid="org-selling-held">{heldOffBy(features as never)}</p>}
                    {refusals[w.flag] && <p role="alert" className="text-[12.5px] text-risk" data-testid={`switch-refusal-${w.flag}`}>{refusals[w.flag]}</p>}
                </Setting>
            ))}
            <Setting
                density="compact"
                data-switch="client_visible"
                name="Can clients use the marketplace?"
                explainer="When it is off, only members see the marketplace. A client still finishes a contract under way."
                now=""
                consequence={{ audience: 'Every client', gains: 'the marketplace' }}
                lands={[]}
                checked={sub.client_visible !== false}
                onChange={flip('client_visible')}
                disabled={!canChange}
            >
                {refusals.client_visible && <p role="alert" className="text-[12.5px] text-risk">{refusals.client_visible}</p>}
            </Setting>
        </div>
    );
}

/**
 * The account the org's sales are paid into (1l's picker, `marketplace.default_account_id`): for a viewer who may read the
 * treasury's accounts, the active ones to choose from, saved as it is chosen; the server checks it is this org's and active.
 * Anyone else is told whether one is chosen. A read that failed is Unavailable with Try again, never an empty list.
 */
function SalesAccount({ features, canChange }: { features: Features; canChange: boolean }) {
    const { rpcAction } = useData();
    const { hasPermission } = useAuth();
    const { updateOrgFeatures } = useConfig();
    const { addToast } = useNotification();
    const chosen = defaultAccountOf(features as never);
    const picker = canChange && accountPickerShown(hasPermission, features as never);
    const [nonce, setNonce] = useState(0);
    const [got, setGot] = useState<{ nonce: number; accounts: Accounts } | null>(null);
    const [saving, setSaving] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    useEffect(() => {
        if (!picker) return undefined;
        let gone = false;
        rpcAction('finance:list_accounts', {}).then(
            (raw: unknown) => { if (!gone) setGot({ nonce, accounts: Array.isArray(raw) ? { state: 'ready', rows: (raw as TreasuryAccount[]).filter((a) => a.isActive) } : { state: 'failed' } }); },
            () => { if (!gone) setGot({ nonce, accounts: { state: 'failed' } }); },
        );
        return () => { gone = true; };
    }, [picker, rpcAction, nonce]);

    const accounts: Accounts = got?.nonce === nonce ? got.accounts : { state: 'loading' };
    if (!picker) return <p className="text-[12px] text-mute" data-testid="sales-account-line">{accountLine(chosen)}</p>;
    if (accounts.state === 'loading') return <SkeletonRows rows={1} bar="h-9 rounded-[8px]" ragged label="Reading the accounts" delay={SKELETON_DELAY_MS} />;
    if (accounts.state === 'failed') {
        return (
            <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1.5" data-testid="sales-account-unavailable">
                <StatusChip word="Unavailable" size="sm" className="shrink-0" />
                <span className="text-[12px] text-mute">{"Couldn't read the accounts."}</span>
                <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => setNonce((v) => v + 1)}>Try again</ActionButton>
            </div>
        );
    }
    if (accounts.rows.length === 0) return <p className="text-[12px] text-mute" data-testid="sales-account-none">The treasury has no active account to pay the sales into.</p>;

    const choose = async (id: number) => {
        if (id === chosen || saving) return;
        setSaving(true);
        setRefusal(null);
        try {
            await updateOrgFeatures({ marketplace: { default_account_id: id } });
            addToast('Sales account saved', null, '', { variant: 'success', description: accounts.rows.find((a) => a.id === id)?.name });
        } catch (err) {
            setRefusal(errWords(err) ?? 'The account was not changed.');
        } finally {
            setSaving(false);
        }
    };
    const known = chosen !== null && accounts.rows.some((a) => a.id === chosen);
    return (
        <div className="flex flex-col gap-1.5" data-testid="sales-account">
            <label className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <span className="text-[12px] font-semibold text-ink-2">Sales are paid into</span>
                <span className="min-w-[220px] max-w-[320px] flex-1">
                    <Select value={known ? String(chosen) : ''} disabled={saving} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => { const id = Number(e.target.value); if (id > 0) void choose(id); }} data-testid="sales-account-pick">
                        {!known && <option value="">Choose an account</option>}
                        {accounts.rows.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </Select>
                </span>
            </label>
            {refusal && <p role="alert" className="text-[12.5px] text-risk">{refusal}</p>}
        </div>
    );
}
