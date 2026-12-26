import React, { useState } from 'react';
import { Modal, MonoLabel, Panel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { moduleOn } from '../../../../lib/modules';
import type { LinkOperation } from '../../../../lib/link/types';
import { useLinkRead } from '../shared/useLinkRead';
import { AllianceUnavailable } from '../shared/allianceParts';
import PartnerOperationView, { InviteAnswer } from './PartnerOperationView';
import { answersInvites, opNameOf, startWords } from './partnerOperations';

const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/** In the Operations rail: what partners ask of us, and what we are on with them. Nothing is drawn while there is neither; a failed read says so. */
export default function PartnerOperationsRail() {
    const { hasPermission } = useAuth();
    const { orgMeta } = useData();
    const read = useLinkRead<LinkOperation[]>(moduleOn(orgMeta?.features, 'alliances') && hasPermission('operations:view') ? 'link_operations' : null, 'linkOperations', true);
    const [open, setOpen] = useState<string | null>(null);
    const ops = read.data ?? [];
    const invites = answersInvites(hasPermission) ? ops.filter((o) => !o.accepted) : [];
    const joined = ops.filter((o) => o.accepted && o.plan?.status !== 'Concluded');
    const shown = open !== null ? ops.find((o) => o.id === open) : undefined;
    return (
        <>
            {read.status === 'unavailable' && <Panel padding="none"><AllianceUnavailable what="our partners' operations" onRetry={read.reload} /></Panel>}
            {invites.map((op) => (
                <section key={op.id} className="rounded-[12px] border border-info/28 bg-info/5 px-4 py-[15px]" aria-label={`Joint operation invite: ${opNameOf(op)}`} data-testid="partner-invite">
                    <div className="flex items-center gap-2">
                        <i className="fa-solid fa-handshake text-[11px] text-info" aria-hidden="true" />
                        <MonoLabel size="sm" tone="info" weight="bold" className="tracking-[0.16em]">Joint op invite</MonoLabel>
                    </div>
                    <button type="button" onClick={() => setOpen(op.id)} className={cx('mt-2.5 block w-full rounded-sm text-left text-[13.5px] font-semibold leading-snug text-ink hover:text-accent max-md:min-h-11', FOCUS)}>{opNameOf(op)}</button>
                    <p className="mb-3.5 mt-1.5 text-[12px] leading-relaxed text-mute">{op.partnerName}. {startWords(op)}.</p>
                    <InviteAnswer op={op} onDone={read.reload} />
                </section>
            ))}
            {joined.length > 0 && (
                <Panel as="section" padding="sm" aria-labelledby="with-partners" data-testid="with-partners">
                    <MonoLabel as="h2" id="with-partners" size="sm" tone="accent" weight="bold" className="tracking-[0.16em]">With partners</MonoLabel>
                    <ul className="mt-3 flex flex-col gap-2.5">
                        {joined.map((op) => (
                            <li key={op.id}>
                                <button type="button" onClick={() => setOpen(op.id)} className={cx('-mx-1 block w-full rounded-md px-1 py-0.5 text-left transition-colors hover:bg-panel-2 max-md:min-h-11', FOCUS)}>
                                    <span className="block truncate text-[12.5px] font-medium text-ink-2">{opNameOf(op)}</span>
                                    <span className="mt-0.5 block truncate text-[12px] text-mute">{op.partnerName} · {startWords(op)}</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                </Panel>
            )}
            <Modal open={open !== null} onClose={() => setOpen(null)} title={shown ? opNameOf(shown) : 'Operation'} size="page">
                {open !== null && <PartnerOperationView id={open} onGone={() => { setOpen(null); read.reload(); }} />}
            </Modal>
        </>
    );
}
