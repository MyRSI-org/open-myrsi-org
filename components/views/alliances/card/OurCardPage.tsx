import React, { useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ActionButton, Field, Switch, TextArea, TextInput, refusalWords, Panel } from '../../../shared/ui';
import PageBody from '../../../shared/ui/surface/PageBody';
import type { LinkCard, LinkPartnersAnswer } from '../../../../lib/link/types';
import type { AllianceRead } from '../shared/useAllianceRead';
import { AllianceCard, AllianceSkeleton, AllianceUnavailable } from '../shared/allianceParts';
import { OrgLogo } from '../shared/OrgMark';

/** What partners see of our org. */
export default function OurCardPage({ read }: { read: AllianceRead<LinkPartnersAnswer> }) {
    const card = read.data?.managed === true ? read.data.card : null;
    return (
        <div className="flex-1 min-h-0 overflow-y-auto" data-testid="card-page">
            <PageBody className="flex flex-col gap-4 py-5">
                {read.status === 'loading' && <Panel padding="none"><AllianceSkeleton rows={6} label="Loading our card" /></Panel>}
                {(read.status === 'unavailable' || read.status === 'gone' || (read.status === 'ready' && !card)) && <Panel padding="none"><AllianceUnavailable what="our card" onRetry={read.reload} /></Panel>}
                {card && <CardForm key={JSON.stringify(card)} card={card} onSaved={read.reload} />}
            </PageBody>
        </div>
    );
}

function CardForm({ card, onSaved }: { card: LinkCard; onSaved: () => void }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [draft, setDraft] = useState<LinkCard>(card);
    const [busy, setBusy] = useState(false);
    const changed = JSON.stringify(draft) !== JSON.stringify(card);
    const set = (patch: Partial<LinkCard>) => setDraft((d) => ({ ...d, ...patch }));
    const save = async () => {
        setBusy(true);
        try {
            await rpcAction('alliance:save_card', { card: draft });
            addToast('Card saved.', null, '', { variant: 'success' });
            onSaved();
        } catch (e) {
            addToast('Not saved', null, '', { variant: 'error', description: refusalWords(e, 'Try again in a moment.') });
        } finally {
            setBusy(false);
        }
    };
    return (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
            <AllianceCard title="Our card" icon="fa-id-card">
                <form className="flex flex-col gap-4 px-4 py-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
                    <Switch label="Show our card to partners" checked={draft.directoryVisible} onChange={(on) => set({ directoryVisible: on })} />
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_160px]">
                        <Field label="Name"><TextInput value={draft.orgName} maxLength={120} onChange={(e) => set({ orgName: e.target.value })} /></Field>
                        <Field label="Tag"><TextInput value={draft.orgTag ?? ''} maxLength={32} onChange={(e) => set({ orgTag: e.target.value })} /></Field>
                    </div>
                    <Field label="Icon address"><TextInput value={draft.iconUrl ?? ''} maxLength={500} placeholder="https://" onChange={(e) => set({ iconUrl: e.target.value })} /></Field>
                    <Field label="About"><TextArea value={draft.blurb ?? ''} rows={5} maxLength={500} onChange={(e) => set({ blurb: e.target.value })} /></Field>
                    <ActionButton variant="primary" type="submit" className="self-start max-md:min-h-11" loading={busy} disabled={busy || !changed}>Save</ActionButton>
                </form>
            </AllianceCard>
            <AllianceCard title="Preview" icon="fa-eye">
                {draft.directoryVisible ? (
                    <div className="flex items-start gap-3 px-4 py-4">
                        <OrgLogo name={draft.orgName || 'Our org'} src={draft.iconUrl ?? null} className="size-11 rounded-[10px]" initialsClassName="text-[12px]" />
                        <div className="min-w-0 flex-1">
                            <p className="text-[13.5px] font-semibold text-ink">{draft.orgName || 'Our org'}</p>
                            {draft.orgTag && <p className="font-mono text-[11px] text-mute">{draft.orgTag}</p>}
                            {draft.blurb && <p className="mt-2 whitespace-pre-line break-words text-[13px] leading-[1.5] text-ink-2">{draft.blurb}</p>}
                        </div>
                    </div>
                ) : <p className="px-4 py-3.5 text-[13px] text-mute">Hidden. Partners see only the name they gave your org.</p>}
            </AllianceCard>
        </div>
    );
}
