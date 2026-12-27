import React, { useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ActionButton, Field, Modal, Segmented, Select, TextInput, refusalWords } from '../../../shared/ui';
import { formatUserDateTime } from '../../../../lib/time';
import { LINK_KINDS } from '../../../../lib/link/types';
import type { AllyDesk } from '../../../../lib/myrsiAlly/types';
import { KIND_WORDS } from '../shared/linkWords';
import AskOrg from './AskOrg';

interface OurCode { code: string; expiresAt: string }

type Where = 'myrsi' | 'server';

/** A partner on myrsi.org is asked; one on its own server is paired with. */
export default function PairDialog({ open, desk = null, address, partnerId, onClose, onAdded }: {
    open: boolean;
    /** How alliances on myrsi.org stand here; null where that is not known. */
    desk?: AllyDesk | null;
    /** Filled in when a partner that is known already pairs again. */
    address?: string;
    /** And which one: at another address it is the same partner, moved. */
    partnerId?: string;
    onClose: () => void;
    onAdded: (partnerId: string) => void;
}) {
    const again = Boolean(partnerId || address);
    const [where, setWhere] = useState<Where>(!again && desk?.state === 'on' ? 'myrsi' : 'server');
    if (!open) return null;
    const choice = again ? null : (
        <Segmented label="Their server" options={[{ value: 'myrsi', label: 'On myrsi.org' }, { value: 'server', label: 'Their own server' }]} value={where} onChange={(v) => setWhere(v as Where)} className="self-start" />
    );
    return where === 'myrsi' && !again ? <AskOrg desk={desk} where={choice} onClose={onClose} onAsked={onAdded} /> : <PairForm where={choice} address={address ?? ''} partnerId={partnerId} onClose={onClose} onAdded={onAdded} />;
}

/** From one side: a code of ours for them, and theirs with their address for us. Both sides do the same, and then either one connects. */
function PairForm({ where, address, partnerId, onClose, onAdded }: { where: React.ReactNode; address: string; partnerId?: string; onClose: () => void; onAdded: (partnerId: string) => void }) {
    const { rpcAction } = useData();
    const { confirm } = useNotification();
    const [ours, setOurs] = useState<OurCode | null>(null);
    const [copied, setCopied] = useState(false);
    const [baseUrl, setBaseUrl] = useState(address);
    const [code, setCode] = useState('');
    const [label, setLabel] = useState('');
    const [type, setType] = useState<string>('Alliance');
    const [busy, setBusy] = useState<'code' | 'add' | null>(null);
    const [refusal, setRefusal] = useState<string | null>(null);

    const makeCode = async () => {
        setBusy('code');
        setRefusal(null);
        try {
            setOurs(await rpcAction('alliance:new_code', {}) as OurCode);
            setCopied(false);
        } catch (e) {
            setRefusal(refusalWords(e, 'Code not generated. Try again.'));
        } finally {
            setBusy(null);
        }
    };
    const copy = async () => {
        if (!ours) return;
        try {
            await navigator.clipboard.writeText(ours.code);
            setCopied(true);
        } catch {
            setCopied(false);
        }
    };
    const add = async () => {
        setBusy('add');
        setRefusal(null);
        try {
            const partner = { baseUrl, code, label, type, ...(partnerId ? { partnerId } : {}) };
            const send = (more: Record<string, unknown> = {}) => rpcAction('alliance:add_partner', { ...partner, ...more }) as Promise<{ partnerId: string }>;
            const made = await send().catch(async (e: unknown) => {
                if ((e as { code?: unknown } | null)?.code !== 'PARTNER_PAIRED') throw e;
                // It would drop a line that works
                return await confirm({ title: 'Pair again?', message: refusalWords(e, 'Already paired with this org. Adding it again ends the current pairing.'), confirmText: 'Pair again', variant: 'danger' }) ? send({ again: true }) : null;
            });
            if (made) onAdded(made.partnerId);
            else setBusy(null);
        } catch (e) {
            setRefusal(refusalWords(e, 'Partner not added. Try again.'));
            setBusy(null);
        }
    };

    return (
        <Modal
            open
            onClose={onClose}
            title={where === null ? 'Pair again' : 'Add a partner'}
            consequence="Each org adds the other, then one of them connects."
            onSubmit={() => { void add(); }}
            refusal={refusal}
            dirty={code !== ''}
            busy={busy !== null}
            data-testid="pair-dialog"
            footer={(
                <>
                    <ActionButton variant="ghost" type="button" disabled={busy !== null} onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="primary" type="submit" loading={busy === 'add'} disabled={busy !== null || baseUrl.trim() === '' || code.trim() === ''}>Add partner</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-5">
                {where}
                <Field label="Our code" control={false}>
                    {ours ? (
                        <div className="flex flex-col gap-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                                <code className="min-w-0 break-all rounded-lg border border-line bg-well px-3 py-2 font-mono text-[13px] text-ink" data-capture="secret" data-testid="our-code">{ours.code}</code>
                                <ActionButton variant="ghost" size="sm" type="button" className="max-md:min-h-11" onClick={() => { void copy(); }}>{copied ? 'Copied' : 'Copy'}</ActionButton>
                            </div>
                            <p className="text-[12px] text-mute">Works until {formatUserDateTime(ours.expiresAt)}. Send it privately.</p>
                        </div>
                    ) : (
                        <ActionButton variant="ghost" type="button" loading={busy === 'code'} disabled={busy !== null} className="self-start max-md:min-h-11" onClick={() => { void makeCode(); }} data-act="new-code">Generate code</ActionButton>
                    )}
                </Field>
                <Field label="Their address" required>
                    <TextInput value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://their-org.example" maxLength={300} autoComplete="off" spellCheck={false} />
                </Field>
                {partnerId && <p className="-mt-3 text-[12px] leading-[1.5] text-mute">If they moved, enter the new address.</p>}
                <Field label="Their code" required>
                    <TextInput value={code} onChange={(e) => setCode(e.target.value)} maxLength={200} autoComplete="off" spellCheck={false} data-capture="secret" />
                </Field>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Field label="Display name (optional)">
                        <TextInput value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} />
                    </Field>
                    <Field label="Relation">
                        <Select value={type} onChange={(e) => setType(e.target.value)}>
                            {LINK_KINDS.map((k) => <option key={k} value={k}>{KIND_WORDS[k]}</option>)}
                        </Select>
                    </Field>
                </div>
            </div>
        </Modal>
    );
}
