import React, { useMemo, useState } from 'react';
import { Chip, EmptyNote, KitSearch, Panel } from '../../../shared/ui';
import PageBody from '../../../shared/ui/surface/PageBody';
import { formatRelativeTime } from '../../../../lib/time';
import type { LinkEntry, LinkPartner, LinkPartnersAnswer } from '../../../../lib/link/types';
import type { AllianceRead } from '../shared/useAllianceRead';
import { AllianceSkeleton, AllianceUnavailable } from '../shared/allianceParts';
import { OrgLogo } from '../shared/OrgMark';
import { KIND_WORDS, healthOf, needsOf, stateOf } from '../shared/linkWords';

const ORDER: Readonly<Record<string, number>> = Object.freeze({ Pending: 0, Active: 1, Dissolved: 2 });
const isManaged = (p: LinkEntry | LinkPartner): p is LinkPartner => 'health' in p;

/** Every org whose server is paired with ours, and those still to connect. */
export default function PartnersPage({ read, onOpen, pair }: { read: AllianceRead<LinkPartnersAnswer>; onOpen: (id: string) => void; pair?: React.ReactNode }) {
    const [q, setQ] = useState('');
    const partners = useMemo(() => (read.data?.partners ?? []) as Array<LinkEntry | LinkPartner>, [read.data]);
    const shown = useMemo(() => {
        const term = q.trim().toLowerCase();
        return partners
            .filter((p) => term === '' || p.name.toLowerCase().includes(term) || (p.tag ?? '').toLowerCase().includes(term))
            .sort((a, b) => (ORDER[a.status] ?? 3) - (ORDER[b.status] ?? 3) || a.name.localeCompare(b.name));
    }, [partners, q]);
    return (
        <div className="flex-1 min-h-0 overflow-y-auto" data-testid="partners-page">
            <PageBody className="flex flex-col gap-4 py-5">
                {read.status === 'loading' && <Panel padding="none"><AllianceSkeleton rows={5} label="Loading partners" /></Panel>}
                {(read.status === 'unavailable' || read.status === 'gone') && <Panel padding="none"><AllianceUnavailable what="partners" onRetry={read.reload} /></Panel>}
                {read.status === 'ready' && partners.length === 0 && (
                    <EmptyNote words="No partners yet." icon="fa-link" action={pair} data-testid="partners-none" />
                )}
                {read.status === 'ready' && partners.length > 0 && (
                    <>
                        {partners.length > 8 && <KitSearch value={q} onChange={setQ} placeholder="Name or tag" label="Find a partner" className="sm:w-72" />}
                        <Panel padding="none"><ul className="flex flex-col">
                            {shown.map((p) => <PartnerRow key={p.id} p={p} onOpen={onOpen} />)}
                            {shown.length === 0 && <li className="px-4 py-3.5 text-[13px] text-mute">No partner matches.</li>}
                        </ul></Panel>
                    </>
                )}
            </PageBody>
        </div>
    );
}

function PartnerRow({ p, onOpen }: { p: LinkEntry | LinkPartner; onOpen: (id: string) => void }) {
    const state = stateOf(p);
    const needs = isManaged(p) ? needsOf(p) : null;
    const health = isManaged(p) && p.status === 'Active' ? healthOf(p) : null;
    return (
        <li className="border-b border-line-2 last:border-b-0">
            <button
                type="button"
                onClick={() => onOpen(p.id)}
                className="flex min-h-11 w-full flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 text-left transition-colors hover:bg-panel-2 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line"
                data-testid="partner-row"
            >
                <OrgLogo name={p.name} src={null} className="size-9 rounded-[9px]" initialsClassName="text-[11px]" />
                <span className="min-w-0 flex-1 basis-[180px]">
                    <span className="block truncate text-[13.5px] font-semibold text-ink">{p.name}</span>
                    <span className="block truncate text-[12px] text-mute">
                        {[p.theirName ? `Calls itself ${p.theirName}` : null, p.tag, KIND_WORDS[p.type] ?? p.type, p.lastContactAt ? `Last heard ${formatRelativeTime(p.lastContactAt)}` : null].filter(Boolean).join(' · ')}
                    </span>
                    {needs !== null && <span className="mt-0.5 block text-[12px] text-warn">{needs}</span>}
                </span>
                <span className="flex shrink-0 items-center gap-2 max-sm:pl-12">
                    {health !== null && <Chip tone={health.tone} size="sm">{health.word}</Chip>}
                    <Chip tone={state.tone} size="sm">{state.word}</Chip>
                </span>
            </button>
        </li>
    );
}
