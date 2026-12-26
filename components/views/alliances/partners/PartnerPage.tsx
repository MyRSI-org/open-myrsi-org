import React, { useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useAuth } from '../../../../contexts/AuthContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useNavigation } from '../../../../contexts/NavigationContext';
import { ActionButton, Chip, Fact, Field, PageBar, Select, Switch, TextInput, refusalWords, Panel } from '../../../shared/ui';
import PageBody from '../../../shared/ui/surface/PageBody';
import { formatRelativeTime, formatUserDate, formatUserDateTime } from '../../../../lib/time';
import { LINK_CHANNELS, LINK_KINDS, type LinkEntry, type LinkFleet, type LinkPartner, type LinkPartnersAnswer, type LinkRoster, type LinkShares } from '../../../../lib/link/types';
import type { AllianceRead } from '../shared/useAllianceRead';
import { useLinkRead } from '../shared/useLinkRead';
import { AllianceCard, AllianceGone, AllianceSkeleton, AllianceUnavailable, ConfirmInPlace } from '../shared/allianceParts';
import { OrgLogo } from '../shared/OrgMark';
import LevelSelect from '../shared/LevelSelect';
import { CHANNEL_WORDS, KEPT_WORDS, KIND_WORDS, clashWords, healthOf, keyed, many, stateOf } from '../shared/linkWords';

/** Runs one act: its refusal in the server's words, and which act is on its way. */
function useAct(done: () => void) {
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
type Act = ReturnType<typeof useAct>;

/** One partner: the line to it, what goes each way, and what it shows us. */
export default function PartnerPage({ id, read, onPairAgain }: { id: string; read: AllianceRead<LinkPartnersAnswer>; onPairAgain: (address: string) => void }) {
    const { openAlliances } = useNavigation();
    const { hasPermission } = useAuth();
    const answer = read.data;
    const entry = (answer?.partners ?? []).find((p) => p.id === id) ?? null;
    const managed = answer?.managed === true && entry ? entry as LinkPartner : null;
    const act = useAct(read.reload);
    const back = () => openAlliances('partners');
    const shares = useLinkRead<LinkShares>(entry?.status === 'Active' ? `link_partner_shares&id=${id}` : null, 'linkShares');
    const signs = hasPermission('alliance:sign');
    return (
        <>
            <PageBar icon="fa-handshake" pageGutter crumbs={[{ label: 'Alliances', onClick: back }, { label: entry?.name ?? 'Partner' }]} meta={entry ? KIND_WORDS[entry.type] ?? entry.type : undefined} />
            <div className="flex-1 min-h-0 overflow-y-auto" data-testid="partner-page">
                <PageBody className="flex flex-col gap-4 py-5">
                    {read.status === 'loading' && <Panel padding="none"><AllianceSkeleton rows={6} label="Loading the partner" /></Panel>}
                    {read.status === 'unavailable' && <Panel padding="none"><AllianceUnavailable what="this partner" onRetry={read.reload} /></Panel>}
                    {(read.status === 'gone' || (read.status === 'ready' && !entry)) && <AllianceGone />}
                    {entry && (
                        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
                            <div className="flex min-w-0 flex-col gap-4">
                                <WhoCard p={entry} clash={managed ? clashWords(managed) : null} />
                                {managed && signs && managed.status === 'Pending' && <PairingCard p={managed} act={act} onPairAgain={onPairAgain} />}
                                {entry.status === 'Active' && (
                                    <>
                                        <RosterCard read={shares} />
                                        <FleetCard read={shares} />
                                    </>
                                )}
                            </div>
                            {managed && (
                                <div className="flex min-w-0 flex-col gap-4">
                                    {managed.status === 'Active' && <HealthCard p={managed} act={act} mayAct={hasPermission('alliance:manage')} />}
                                    {signs && managed.status === 'Active' && <SharingCard p={managed} act={act} orgCeiling={answer?.managed ? answer.ceiling : 0} />}
                                    {signs && <LineCard p={managed} act={act} onGone={back} onPairAgain={onPairAgain} />}
                                </div>
                            )}
                        </div>
                    )}
                </PageBody>
            </div>
        </>
    );
}

function WhoCard({ p, clash }: { p: LinkEntry; clash: string | null }) {
    const state = stateOf(p);
    return (
        <AllianceCard title="Who they are" icon="fa-flag" data-testid="partner-who">
            <div className="flex flex-wrap items-start gap-3 px-4 py-4">
                <OrgLogo name={p.name} src={null} className="size-12 rounded-[10px]" initialsClassName="text-[13px]" />
                <div className="min-w-0 flex-1 basis-[200px]">
                    <p className="text-[17px] font-semibold leading-tight text-ink">{p.name}</p>
                    {p.theirName && <p className="mt-1 text-[12.5px] text-mute" data-testid="partner-their-name">Calls itself {p.theirName}</p>}
                    {clash && <p className="mt-1 text-[12.5px] leading-[1.5] text-warn" data-testid="partner-name-clash">{clash}</p>}
                    {p.tag && <p className="mt-1 font-mono text-[11px] text-mute">{p.tag}</p>}
                    {p.blurb && <p className="mt-2 whitespace-pre-line text-[13px] leading-[1.55] text-ink-2">{p.blurb}</p>}
                </div>
                <Chip tone={state.tone}>{state.word}</Chip>
            </div>
        </AllianceCard>
    );
}

function PairingCard({ p, act, onPairAgain }: { p: LinkPartner; act: Act; onPairAgain: (address: string) => void }) {
    return (
        <AllianceCard title="Pairing" icon="fa-link" data-testid="partner-pairing">
            <div className="flex flex-col gap-3 px-4 py-4">
                <p className="text-[13px] leading-[1.5] text-ink-2">
                    {p.codeEntered ? 'When they have added us with our code, connect. One side is enough.' : 'Their code has run out. Swap new ones.'}
                </p>
                <div className="flex flex-wrap gap-2">
                    {p.codeEntered && (
                        <ActionButton variant="primary" size="sm" className="max-md:min-h-11" loading={act.busy === 'connect'} disabled={act.busy !== null} onClick={() => { void act.act('connect', 'alliance:connect_partner', { partnerId: p.id }, 'Paired'); }} data-act="connect">Connect</ActionButton>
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
        <AllianceCard title="What we share" icon="fa-right-left" data-testid="partner-sharing">
            <div className="flex flex-col gap-4 px-4 py-4">
                <div className="flex flex-col gap-3">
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
                </div>
                <LevelSelect label="We send up to" hint={p.outboundMaxClearance > orgCeiling ? `Our org sends nothing above level ${orgCeiling}` : undefined} value={p.outboundMaxClearance} busy={act.busy !== null} onChange={(v) => change('out', { outboundMaxClearance: v })} />
                <LevelSelect label="We take in up to" value={p.inboundMaxClearance} busy={act.busy !== null} onChange={(v) => change('in', { inboundMaxClearance: v })} />
                <p className="text-[12.5px] leading-[1.5] text-mute" data-testid="partner-kept">{KEPT_WORDS}</p>
            </div>
        </AllianceCard>
    );
}

function LineCard({ p, act, onGone, onPairAgain }: { p: LinkPartner; act: Act; onGone: () => void; onPairAgain: (address: string) => void }) {
    const [label, setLabel] = useState(p.label);
    const [type, setType] = useState(p.type);
    const changed = label.trim() !== p.label || type !== p.type;
    const live = p.status === 'Active';
    const forget = () => { void act.act('forget', 'alliance:forget_partner', { partnerId: p.id }, 'Deleted').then((ok) => { if (ok) onGone(); }); };
    return (
        <AllianceCard title="This partner" icon="fa-sliders" data-testid="partner-line">
            <div className="flex flex-col gap-4 px-4 py-4">
                <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void act.act('save', 'alliance:change_partner', { partnerId: p.id, label, type }, 'Saved'); }}>
                    <Field label="Our name for them"><TextInput value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} /></Field>
                    <Field label="Relation">
                        <Select value={type} onChange={(e) => setType(e.target.value)}>{LINK_KINDS.map((k) => <option key={k} value={k}>{KIND_WORDS[k]}</option>)}</Select>
                    </Field>
                    {changed && <ActionButton variant="primary" size="sm" type="submit" className="self-start max-md:min-h-11" loading={act.busy === 'save'} disabled={act.busy !== null || label.trim() === ''}>Save</ActionButton>}
                </form>
                <dl className="flex flex-col gap-2 border-t border-line-2 pt-3">
                    <Fact term label="Address"><span className="break-all">{p.baseUrl}</span></Fact>
                    <Fact term label="Added">{formatUserDate(p.createdAt)}</Fact>
                </dl>
                <div className="flex flex-wrap items-center gap-2 border-t border-line-2 pt-3">
                    {live
                        ? <ConfirmInPlace label="End partnership" ask="Everything between us stops." variant="danger" busy={act.busy === 'end'} onConfirm={() => { void act.act('end', 'alliance:end_partner', { partnerId: p.id }, 'Partnership ended'); }} />
                        : (
                            <>
                                {p.status === 'Dissolved' && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" disabled={act.busy !== null} onClick={() => onPairAgain(p.baseUrl)}>Pair again</ActionButton>}
                                <ConfirmInPlace label="Delete" ask="What they sent us stays." variant="danger" busy={act.busy === 'forget'} onConfirm={forget} />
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
        <AllianceCard title="Their roster" icon="fa-users" aside={roster ? many(roster.memberCount, 'member') : undefined} data-testid="partner-roster">
            {read.status === 'loading' && <AllianceSkeleton rows={4} label="Loading their roster" />}
            {(read.status === 'unavailable' || read.status === 'gone' || unread) && <AllianceUnavailable what="their roster" onRetry={read.reload} />}
            {read.status === 'ready' && !roster && !unread && <p className="px-4 py-3.5 text-[13px] text-mute">They don&apos;t share their roster.</p>}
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
        <AllianceCard title="Their fleet" icon="fa-rocket" aside={fleet ? many(fleet.totalShips, 'ship') : undefined} data-testid="partner-fleet">
            {read.status === 'loading' && <AllianceSkeleton rows={3} label="Loading their fleet" />}
            {(read.status === 'unavailable' || read.status === 'gone' || unread) && <AllianceUnavailable what="their fleet" onRetry={read.reload} />}
            {read.status === 'ready' && !fleet && !unread && <p className="px-4 py-3.5 text-[13px] text-mute">They don&apos;t share their fleet.</p>}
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
