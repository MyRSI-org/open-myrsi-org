import React, { useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useAuth } from '../../../../contexts/AuthContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useNavigation } from '../../../../contexts/NavigationContext';
import { ActionButton, Chip, MonoLabel, PageBar, Switch, refusalWords, Panel } from '../../../shared/ui';
import PageBody from '../../../shared/ui/surface/PageBody';
import { cx } from '../../../shared/ui/surface/cx';
import { formatRelativeTime, formatUserDate, formatUserDateTime } from '../../../../lib/time';
import { LINK_CHANNELS, type LinkEntry, type LinkFleet, type LinkPartner, type LinkPartnersAnswer, type LinkRoster, type LinkShares } from '../../../../lib/link/types';
import type { AllianceRead } from '../shared/useAllianceRead';
import { useLinkRead } from '../shared/useLinkRead';
import { AllianceCard, AllianceGone, AllianceSkeleton, AllianceUnavailable, ConfirmInPlace } from '../shared/allianceParts';
import { OrgLogo } from '../shared/OrgMark';
import LevelSelect from '../shared/LevelSelect';
import AllyLinks from '../shared/AllyLinks';
import { allyState, endedWords, isAlly, type Ally } from '../shared/allyWords';
import { AllyActions, AllySharing, HoldBanners, RequestCard, RequestMessage, TalkCards, type Act } from './AllyCards';
import NameForm from './NameForm';
import { CHANNEL_WORDS, KEPT_WORDS, KIND_WORDS, clashWords, healthOf, keyed, many, stateOf } from '../shared/linkWords';

/** Runs one act: its refusal in the server's words, and which act is on its way. */
function useAct(done: () => void): Act {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [busy, setBusy] = useState<string | null>(null);
    const act = async (key: string, action: string, payload: Record<string, unknown>, said?: string): Promise<boolean> => {
        setBusy(key);
        try {
            await rpcAction(action, payload);
            if (said) addToast(said, null, '', { variant: 'success' });
            return true;
        } catch (e) {
            addToast('Not done', null, '', { variant: 'error', description: refusalWords(e, 'Try again in a moment.') });
            return false;
        } finally {
            setBusy(null);
            done();
        }
    };
    return { busy, act };
}

/** One partner: the line to it, what goes each way, and what it shows us. */
export default function PartnerPage({ id, read, onPairAgain, onAskAgain }: { id: string; read: AllianceRead<LinkPartnersAnswer>; onPairAgain: (address: string) => void; onAskAgain: () => void }) {
    const { openAlliances } = useNavigation();
    const { hasPermission } = useAuth();
    const answer = read.data;
    const entry = (answer?.partners ?? []).find((p) => p.id === id) ?? null;
    const managed = answer?.managed === true && entry ? entry as LinkPartner : null;
    const act = useAct(read.reload);
    const back = () => openAlliances('partners');
    const ally = managed && isAlly(managed) ? managed : null;
    // An org on myrsi.org shares neither its roster nor its fleet
    const shares = useLinkRead<LinkShares>(managed && ally === null && managed.status === 'Active' || entry?.status === 'Active' && answer?.managed === false ? `link_partner_shares&id=${id}` : null, 'linkShares');
    const signs = hasPermission('alliance:sign');
    // An ended partner has nothing but its actions
    const main = ally ? ally.status === 'Pending' || hasPermission('alliance:manage') : entry?.status === 'Active' || (managed?.status === 'Pending' && signs);
    return (
        <>
            <PageBar icon="fa-handshake" pageGutter crumbs={[{ label: 'Alliances', onClick: back }, { label: entry?.name ?? 'Partner' }]} meta={entry && !ally ? KIND_WORDS[entry.type] ?? entry.type : undefined} />
            <div className="flex-1 min-h-0 overflow-y-auto" data-testid="partner-page">
                {entry && <PartnerHeader p={entry} managed={managed} ally={ally} />}
                <PageBody className="flex flex-col gap-4 py-5">
                    {read.status === 'loading' && <Panel padding="none"><AllianceSkeleton rows={6} label="Loading partner" /></Panel>}
                    {read.status === 'unavailable' && <Panel padding="none"><AllianceUnavailable what="this partner" onRetry={read.reload} /></Panel>}
                    {(read.status === 'gone' || (read.status === 'ready' && !entry)) && <AllianceGone />}
                    {ally && answer?.managed && <HoldBanners p={ally} desk={answer.desk} act={act} signs={signs} />}
                    {entry && (
                        <div className={cx('grid grid-cols-1 items-start gap-4', main ? 'lg:grid-cols-[minmax(0,1fr)_360px]' : 'lg:grid-cols-[360px]')}>
                            <div className={main ? 'flex min-w-0 flex-col gap-4' : 'hidden'}>
                                {ally && ally.status === 'Pending' && <RequestMessage p={ally} />}
                                {ally && ally.status !== 'Pending' && hasPermission('alliance:manage') && <TalkCards p={ally} onChanged={read.reload} />}
                                {managed && !ally && signs && managed.status === 'Pending' && <PairingCard p={managed} act={act} onPairAgain={onPairAgain} />}
                                {entry.status === 'Active' && !ally && (
                                    <>
                                        <RosterCard read={shares} />
                                        <FleetCard read={shares} />
                                    </>
                                )}
                            </div>
                            {ally && answer?.managed && (
                                <div className="flex min-w-0 flex-col gap-4">
                                    {ally.status === 'Pending' && <RequestCard p={ally} act={act} signs={signs} />}
                                    {ally.status === 'Active' && <AllySharing p={ally} act={act} signs={signs} orgCeiling={answer.ceiling} />}
                                    {ally.status !== 'Pending' && signs && <AllyActions p={ally} act={act} onGone={back} onAskAgain={onAskAgain} />}
                                </div>
                            )}
                            {managed && !ally && (
                                <div className="flex min-w-0 flex-col gap-4">
                                    {managed.status === 'Active' && <HealthCard p={managed} act={act} mayAct={hasPermission('alliance:manage')} />}
                                    {signs && managed.status === 'Active' && <SharingCard p={managed} act={act} orgCeiling={answer?.managed ? answer.ceiling : 0} />}
                                    {signs && <ActionsCard p={managed} act={act} onGone={back} onPairAgain={onPairAgain} />}
                                </div>
                            )}
                        </div>
                    )}
                </PageBody>
            </div>
        </>
    );
}

/** The record's head: the name, how it stands, and the facts of its server. */
function PartnerHeader({ p, managed, ally }: { p: LinkEntry; managed: LinkPartner | null; ally: Ally | null }) {
    const state = ally ? allyState(ally) : stateOf(p);
    const clash = managed ? clashWords(managed) : null;
    const facts: Array<{ label: string; value: React.ReactNode }> = [
        ...(p.tag ? [{ label: 'Tag', value: p.tag }] : []),
        ...(ally ? [{ label: 'Server', value: 'myrsi.org' }] : managed ? [{ label: 'Address', value: <span className="break-all">{managed.baseUrl.replace(/^https:\/\//, '')}</span> }] : []),
        ...(p.theirName ? [{ label: 'Name given', value: <bdi className="wrap-anywhere">{p.theirName}</bdi> }] : []),
        ...(managed && !(ally && p.status === 'Pending') ? [{ label: 'Known since', value: formatUserDate(managed.createdAt) }] : []),
        ...(p.status === 'Active' && p.lastContactAt ? [{ label: 'Last contact', value: formatRelativeTime(p.lastContactAt) }] : []),
        ...(ally && ally.ally.ended !== null ? [{ label: 'Outcome', value: `${endedWords(ally.ally.ended)}${ally.ally.waiting ? ' · Not sent yet' : ''}` }] : []),
    ];
    const focus = ally?.ally.links.focus ?? [];
    return (
        <header className="border-b border-line-2 bg-panel/40" data-testid="partner-who">
            <PageBody className="flex min-w-0 items-start gap-[15px] py-5">
                <OrgLogo name={p.name} src={null} className="size-[52px] rounded-[12px]" initialsClassName="text-[17px]" />
                <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2.5">
                        <h2 className="min-w-0 break-words text-record-title tracking-[-0.01em] text-ink" data-testid="partner-title">{p.name}</h2>
                        <Chip size="sm" tone={state.tone}>{state.word}</Chip>
                    </div>
                    {clash && <p className="mt-2 text-[12.5px] font-medium leading-[1.45] text-warn" data-testid="partner-name-clash">{clash}</p>}
                    {focus.length > 0 && <MonoLabel as="div" size="md" tone="dim" weight="normal" className="mt-2 leading-snug tracking-normal">{focus.join(', ')}</MonoLabel>}
                    {facts.length > 0 && (
                        <dl className="mt-3 flex flex-wrap gap-x-7 gap-y-2.5" data-testid="partner-facts">
                            {facts.map((f) => (
                                <div key={f.label} className="flex min-w-0 flex-col gap-0.5">
                                    <MonoLabel as="dt" size="xs" weight="normal" className="tracking-[0.08em]">{f.label}</MonoLabel>
                                    <dd className="min-w-0 text-[12.5px] leading-[1.45] text-ink-2">{f.value}</dd>
                                </div>
                            ))}
                        </dl>
                    )}
                    {p.blurb && <p className="mt-3 max-w-[640px] whitespace-pre-line break-words font-serif text-[15px] leading-[1.6] text-ink-2">{p.blurb}</p>}
                    {ally && <AllyLinks links={ally.ally.links} />}
                </div>
            </PageBody>
        </header>
    );
}

function PairingCard({ p, act, onPairAgain }: { p: LinkPartner; act: Act; onPairAgain: (address: string) => void }) {
    return (
        <AllianceCard title="Pairing" icon="fa-link" data-testid="partner-pairing">
            <div className="flex flex-col gap-3 px-4 py-4">
                <p className="text-[13px] leading-[1.5] text-ink-2">
                    {p.codeEntered ? 'Connect once they have added your org. One side is enough.' : 'Their code has expired. Exchange new codes.'}
                </p>
                <div className="flex flex-wrap gap-2">
                    {p.codeEntered && (
                        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={act.busy === 'connect'} disabled={act.busy !== null} onClick={() => { void act.act('connect', 'alliance:connect_partner', { partnerId: p.id }, 'Paired.'); }} data-act="connect">Connect</ActionButton>
                    )}
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={act.busy !== null} onClick={() => onPairAgain(p.baseUrl)}>New codes</ActionButton>
                </div>
            </div>
        </AllianceCard>
    );
}

function HealthCard({ p, act, mayAct }: { p: LinkPartner; act: Act; mayAct: boolean }) {
    const health = healthOf(p);
    return (
        <AllianceCard title="Sync" icon="fa-rotate" data-testid="partner-health">
            <div className="flex flex-col gap-3.5 px-4 py-4">
                <div className="flex flex-wrap items-center gap-2">
                    <Chip tone={health.tone} data-testid="partner-health-word">{health.word}</Chip>
                    {p.lastOkAt && <span className="text-[12px] text-mute">Answered {formatRelativeTime(p.lastOkAt)}</span>}
                </div>
                {p.health === 'down' && p.nextAttemptAt && <p className="text-[12px] text-mute">Next try {formatUserDateTime(p.nextAttemptAt)}</p>}
                {p.alert && <p className="text-[12.5px] leading-[1.5] text-warn" data-testid="partner-alert">{p.alert}</p>}
                {mayAct && (
                    <ActionButton variant="ghost" size="sm" className="self-start max-md:min-h-11" loading={act.busy === 'sync'} disabled={act.busy !== null} onClick={() => { void act.act('sync', 'alliance:sync_partner', { partnerId: p.id }); }} data-act="sync">Sync now</ActionButton>
                )}
            </div>
        </AllianceCard>
    );
}

function SharingCard({ p, act, orgCeiling }: { p: LinkPartner; act: Act; orgCeiling: number }) {
    const change = (key: string, patch: Record<string, unknown>) => { void act.act(key, 'alliance:change_partner', { partnerId: p.id, ...patch }); };
    return (
        <AllianceCard title="Sharing" icon="fa-right-left" data-testid="partner-sharing">
            <section className="flex flex-col gap-3 border-b border-line-2 px-4 py-4" aria-label="Outgoing">
                <MonoLabel as="h3" size="xs" weight="bold" tone="accent" className="tracking-[0.12em]">Outgoing</MonoLabel>
                {LINK_CHANNELS.map((c) => (
                    <Switch
                        key={c}
                        label={CHANNEL_WORDS[c].label}
                        hint={CHANNEL_WORDS[c].hint}
                        checked={p.channels[c] === true}
                        disabled={act.busy !== null}
                        onChange={(on) => change(c, { channels: { ...p.channels, [c]: on } })}
                        data-testid={`channel-${c}`}
                    />
                ))}
                <LevelSelect label="Classification limit" hint={p.outboundMaxClearance > orgCeiling ? `Org limit is level ${orgCeiling}.` : undefined} value={p.outboundMaxClearance} busy={act.busy !== null} onChange={(v) => change('out', { outboundMaxClearance: v })} />
                <p className="text-[11.5px] leading-[1.5] text-mute" data-testid="partner-kept">{KEPT_WORDS}</p>
            </section>
            <section className="flex flex-col gap-3 px-4 py-4" aria-label="Incoming">
                <MonoLabel as="h3" size="xs" weight="bold" tone="accent" className="tracking-[0.12em]">Incoming</MonoLabel>
                <LevelSelect label="Accept up to" value={p.inboundMaxClearance} busy={act.busy !== null} onChange={(v) => change('in', { inboundMaxClearance: v })} />
            </section>
        </AllianceCard>
    );
}

function ActionsCard({ p, act, onGone, onPairAgain }: { p: LinkPartner; act: Act; onGone: () => void; onPairAgain: (address: string) => void }) {
    const forget = () => { void act.act('forget', 'alliance:forget_partner', { partnerId: p.id }, 'Deleted.').then((ok) => { if (ok) onGone(); }); };
    return (
        <AllianceCard title="Actions" icon="fa-signature" data-testid="partner-line">
            <div className="flex flex-col gap-4 px-4 py-4">
                <NameForm p={p} act={act} />
                <div className="flex flex-wrap items-center gap-2">
                    {p.status === 'Active'
                        ? <ConfirmInPlace label="End partnership" ask="Sharing and joint operations end, both ways." variant="danger" busy={act.busy === 'end'} onConfirm={() => { void act.act('end', 'alliance:end_partner', { partnerId: p.id }, 'Partnership ended.'); }} />
                        : (
                            <>
                                {p.status === 'Dissolved' && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={act.busy !== null} onClick={() => onPairAgain(p.baseUrl)}>Pair again</ActionButton>}
                                <ConfirmInPlace label="Delete" ask="Their intelligence is kept." variant="danger" busy={act.busy === 'forget'} onConfirm={forget} />
                            </>
                        )}
                </div>
            </div>
        </AllianceCard>
    );
}

function RosterCard({ read }: { read: AllianceRead<LinkShares> }) {
    const [all, setAll] = useState(false);
    const roster: LinkRoster | null = read.data?.roster ?? null;
    const unread = read.data?.unread.includes('roster') === true;
    const shown = roster ? (all ? roster.members : roster.members.slice(0, 20)) : [];
    return (
        <AllianceCard title="Roster" icon="fa-users" aside={roster ? many(roster.memberCount, 'member') : undefined} data-testid="partner-roster">
            {read.status === 'loading' && <AllianceSkeleton rows={4} label="Loading roster" />}
            {(read.status === 'unavailable' || read.status === 'gone' || unread) && <AllianceUnavailable what="their roster" onRetry={read.reload} />}
            {read.status === 'ready' && !roster && !unread && <p className="px-4 py-3.5 text-[13px] text-mute">Not shared</p>}
            {roster && (
                <>
                    <ul className="grid grid-cols-1 sm:grid-cols-2" data-capture="classified">
                        {keyed(shown, (m) => String(m.id)).map(({ key, row: m }) => (
                            <li key={key} className="flex min-w-0 flex-col gap-0.5 border-b border-line-2 px-4 py-2.5">
                                <span className="flex min-w-0 items-center gap-2">
                                    <span className="truncate text-[13px] font-semibold text-ink">{m.name}</span>
                                    {m.isDuty && <Chip tone="ok" size="sm">On duty</Chip>}
                                </span>
                                <span className="truncate text-[12px] text-mute">{[m.rankName, m.unitName, m.roleName].filter(Boolean).join(' · ') || m.rsiHandle}</span>
                            </li>
                        ))}
                    </ul>
                    {roster.members.length > 20 && (
                        <div className="px-4 py-3"><ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${roster.members.length.toLocaleString('en-GB')}`}</ActionButton></div>
                    )}
                </>
            )}
        </AllianceCard>
    );
}

function FleetCard({ read }: { read: AllianceRead<LinkShares> }) {
    const fleet: LinkFleet | null = read.data?.fleet ?? null;
    const unread = read.data?.unread.includes('fleet') === true;
    return (
        <AllianceCard title="Fleet" icon="fa-rocket" aside={fleet ? many(fleet.totalShips, 'ship') : undefined} data-testid="partner-fleet">
            {read.status === 'loading' && <AllianceSkeleton rows={3} label="Loading fleet" />}
            {(read.status === 'unavailable' || read.status === 'gone' || unread) && <AllianceUnavailable what="their fleet" onRetry={read.reload} />}
            {read.status === 'ready' && !fleet && !unread && <p className="px-4 py-3.5 text-[13px] text-mute">Not shared</p>}
            {fleet && (
                <div className="grid grid-cols-1 sm:grid-cols-2">
                    <CountList title="By kind" rows={fleet.shipsByCategory.map((c) => ({ name: c.category, count: c.count }))} />
                    <CountList title="By group" rows={fleet.groups.map((g) => ({ name: g.name, count: g.totalShips }))} />
                </div>
            )}
        </AllianceCard>
    );
}

function CountList({ title, rows }: { title: string; rows: ReadonlyArray<{ name: string; count: number }> }) {
    if (rows.length === 0) return null;
    return (
        <div className="px-4 py-3">
            <h3 className="mb-1.5 text-[12px] font-semibold text-ink-2">{title}</h3>
            <ul className="flex flex-col gap-1">
                {keyed(rows, (r) => r.name).map(({ key, row: r }) => (
                    <li key={key} className="flex items-baseline justify-between gap-3 text-[13px]">
                        <span className="min-w-0 truncate text-ink-2">{r.name}</span>
                        <span className="font-mono tabular-nums text-ink">{r.count.toLocaleString('en-GB')}</span>
                    </li>
                ))}
            </ul>
        </div>
    );
}
