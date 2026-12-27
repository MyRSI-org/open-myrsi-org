import React, { useMemo, useState } from 'react';
import { ActionButton, Banner, Chip, EmptyNote, KitSearch, Panel } from '../../../shared/ui';
import PageBody from '../../../shared/ui/surface/PageBody';
import { formatRelativeTime } from '../../../../lib/time';
import type { LinkEntry, LinkPartner, LinkPartnersAnswer } from '../../../../lib/link/types';
import type { AllyDesk } from '../../../../lib/myrsiAlly/types';
import type { AllianceRead } from '../shared/useAllianceRead';
import { AllianceSkeleton, AllianceUnavailable } from '../shared/allianceParts';
import { OrgLogo } from '../shared/OrgMark';
import { KIND_WORDS, healthOf, needsOf, stateOf } from '../shared/linkWords';
import { allyState, heldWords, isAlly, pausedWords } from '../shared/allyWords';

const ORDER: Readonly<Record<string, number>> = Object.freeze({ Pending: 0, Active: 1, Dissolved: 2 });
const isManaged = (p: LinkEntry | LinkPartner): p is LinkPartner => 'health' in p;

/** Every org we are allied with, on myrsi.org or a server of its own, and those still to answer or connect. */
export default function PartnersPage({ read, onOpen, pair, onResumeAll, resuming = false }: { read: AllianceRead<LinkPartnersAnswer>; onOpen: (id: string) => void; pair?: React.ReactNode; onResumeAll?: () => void; resuming?: boolean }) {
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
                {read.data?.managed && <DeskBanner desk={read.data.desk} onResumeAll={onResumeAll} resuming={resuming} />}
                {read.status === 'loading' && <Panel padding="none"><AllianceSkeleton rows={5} label="Loading partners" /></Panel>}
                {(read.status === 'unavailable' || read.status === 'gone') && <Panel padding="none"><AllianceUnavailable what="partners" onRetry={read.reload} /></Panel>}
                {read.status === 'ready' && partners.length === 0 && (
                    <EmptyNote words="No partners" icon="fa-link" action={pair} data-testid="partners-none" />
                )}
                {read.status === 'ready' && partners.length > 0 && (
                    <>
                        {partners.length > 8 && <KitSearch value={q} onChange={setQ} placeholder="Name or tag" label="Find a partner" className="sm:w-72" />}
                        <Panel padding="none"><ul className="flex flex-col">
                            {shown.map((p) => <PartnerRow key={p.id} p={p} onOpen={onOpen} />)}
                            {shown.length === 0 && <li className="px-4 py-3.5 text-[13px] text-mute">No results</li>}
                        </ul></Panel>
                    </>
                )}
            </PageBody>
        </div>
    );
}

/** Why nothing passes to orgs on myrsi.org, once for all of them. */
function DeskBanner({ desk, onResumeAll, resuming }: { desk: AllyDesk; onResumeAll?: () => void; resuming: boolean }) {
    const paused = desk.live > 0 ? pausedWords(desk) : null;
    if (paused === null && desk.held === 0) return null;
    return (
        <Banner
            tone="warn"
            title={paused ?? (desk.held === 1 ? '1 alliance on hold' : `${desk.held.toLocaleString('en-GB')} alliances on hold`)}
            action={desk.held > 0 && onResumeAll && desk.paused !== 'replaces' ? <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" loading={resuming} disabled={resuming} onClick={onResumeAll} data-act="resume-all">Resume all</ActionButton> : undefined}
            data-testid="ally-desk"
        />
    );
}

/** What an alliance on myrsi.org needs from us now, or null. */
const allyNeeds = (p: LinkPartner): string | null => (isAlly(p) ? p.ally.held !== null && p.status === 'Active' ? heldWords(p.ally.held) : p.ally.unread > 0 ? `${p.ally.unread.toLocaleString('en-GB')} unread` : p.status === 'Active' ? p.alert : null : null);

function PartnerRow({ p, onOpen }: { p: LinkEntry | LinkPartner; onOpen: (id: string) => void }) {
    const ally = isManaged(p) && isAlly(p) ? p : null;
    const state = ally ? allyState(ally) : stateOf(p);
    const needs = ally ? allyNeeds(ally) : isManaged(p) ? needsOf(p) : null;
    const health = isManaged(p) && !ally && p.status === 'Active' ? healthOf(p) : null;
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
                        {[p.tag, p.theirName ? `Name given ${p.theirName}` : null, ally ? 'myrsi.org' : null, ally && p.type === 'Alliance' ? null : KIND_WORDS[p.type] ?? p.type, p.lastContactAt ? `Last contact ${formatRelativeTime(p.lastContactAt)}` : null].filter(Boolean).join(' · ')}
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
