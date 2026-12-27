import React, { useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useAuth } from '../../../../contexts/AuthContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ActionButton, Chip, Fact, Field, MemberChip, MonoLabel, PageBar, StatusChip, Switch, TextInput, refusalWords, Panel } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import PageBody from '../../../shared/ui/surface/PageBody';
import { SkeletonRows } from '../../../shared/ui/surface/Skeleton';
import { nameMark } from '../../../../lib/capture/marks';
import { preloadable } from '../../../../lib/preloadable';
import { formatRelativeTime, formatUserDateTime } from '../../../../lib/time';
import { LINK_ANSWERS, type LinkAnswer, type LinkOpPlan, type LinkOperation } from '../../../../lib/link/types';
import { PlanSectionCard } from '../../operations/plan/planParts';
import type { AllianceRead } from '../shared/useAllianceRead';
import { useLinkRead } from '../shared/useLinkRead';
import { AllianceCard, AllianceGone, AllianceSkeleton, AllianceUnavailable, ConfirmInPlace } from '../shared/allianceParts';
import { answerOf, fromWords, keyed } from '../shared/linkWords';
import { answersInvites, opNameOf, statusWordOf } from './partnerOperations';

// The canvas is loaded only where there is a board to draw
const PartnerBoard = preloadable(() => import('./PartnerBoard'), { fallback: <SkeletonRows rows={1} bar="h-full rounded-lg" label="Loading board" className="h-[420px] p-4" /> });

export const TOLD_LATER = 'Their server is not answering. It is sent once it does.';
const TEXT = 'whitespace-pre-wrap break-words text-[13.5px] leading-[1.65] text-ink-2';
const FACT = 'border-b border-line-2 py-2.5 last:border-b-0';

/** Yes or no to a partner's operation, for the whole org. */
export function InviteAnswer({ op, onDone }: { op: LinkOperation; onDone: (accepted: boolean) => void }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [busy, setBusy] = useState<'accept' | 'decline' | null>(null);
    const answer = async (kind: 'accept' | 'decline') => {
        setBusy(kind);
        try {
            await rpcAction(kind === 'accept' ? 'alliance:accept_operation' : 'alliance:decline_operation', { operationId: op.id, partnerId: op.partnerId });
            onDone(kind === 'accept');
        } catch (e) {
            addToast(kind === 'accept' ? 'Not accepted' : 'Not declined', null, '', { variant: 'error', description: refusalWords(e, 'Try again in a moment.') });
        } finally {
            setBusy(null);
        }
    };
    return (
        <div className="flex gap-2">
            <ActionButton size="sm" className="flex-1 max-md:min-h-11" loading={busy === 'accept'} disabled={busy !== null} onClick={() => { void answer('accept'); }} data-act="accept-invite">Accept</ActionButton>
            <ActionButton size="sm" variant="ghost" className="flex-1 max-md:min-h-11" loading={busy === 'decline'} disabled={busy !== null} onClick={() => { void answer('decline'); }} data-act="decline-invite">Decline</ActionButton>
        </div>
    );
}

const useOperation = (id: string): AllianceRead<LinkOperation> => useLinkRead<LinkOperation>(`link_operation&id=${id}`, 'linkOperation', true);

/** The page of a partner's operation: `&operation=<uuid>`. */
export function PartnerOperationPage({ id, onBack }: { id: string; onBack: () => void }) {
    const read = useOperation(id);
    return (
        <>
            <PageBar icon="fa-handshake" pageGutter crumbs={[{ label: 'Alliances', onClick: onBack }, { label: read.data ? opNameOf(read.data) : 'Partner operation' }]} />
            <div className="flex-1 min-h-0 overflow-y-auto"><PageBody className="py-5"><Operation read={read} onGone={onBack} /></PageBody></div>
        </>
    );
}

/** The same in the dialog of the Operations rail. */
export default function PartnerOperationView({ id, onGone }: { id: string; onGone: () => void }) {
    return <Operation read={useOperation(id)} onGone={onGone} />;
}

/** A partner's operation, read only, with our own people's answers on it. */
function Operation({ read, onGone }: { read: AllianceRead<LinkOperation>; onGone: () => void }) {
    const { hasPermission } = useAuth();
    const op = read.data;
    if (read.status === 'loading') return <Panel padding="none"><AllianceSkeleton rows={6} label="Loading operation" /></Panel>;
    if (read.status === 'gone') return <AllianceGone />;
    if (read.status === 'unavailable' || !op) return <Panel padding="none"><AllianceUnavailable what="the operation" onRetry={read.reload} /></Panel>;
    const plan = op.plan;
    const answers = answersInvites(hasPermission);
    return (
        <div className="@container" data-capture={plan && plan.clearanceLevel > 0 ? 'classified' : undefined} data-testid="partner-operation">
            <div className="grid gap-4 @min-[56rem]:grid-cols-[minmax(0,1fr)_300px] @min-[56rem]:items-start">
                <div className="order-2 flex min-w-0 flex-col gap-4 @min-[56rem]:order-1">
                    {op.accepted && plan && plan.status !== 'Concluded' && <Rsvp key={op.id} op={op} onDone={read.reload} />}
                    {plan ? <Order plan={plan} /> : <Panel padding="md"><p className="text-[13px] text-mute">No details shared</p></Panel>}
                    <Rosters op={op} plan={plan} />
                </div>
                <aside className="order-1 flex min-w-0 flex-col gap-4 @min-[56rem]:order-2" aria-label="Details">
                    {!op.accepted && answers && (
                        <AllianceCard title="Invitation" icon="fa-handshake">
                            <div className="px-4 py-4"><InviteAnswer op={op} onDone={(accepted) => { if (accepted) read.reload(); else onGone(); }} /></div>
                        </AllianceCard>
                    )}
                    <Details op={op} plan={plan} />
                    {op.accepted && answers && <Leave op={op} onGone={onGone} />}
                </aside>
            </div>
        </div>
    );
}

function Details({ op, plan }: { op: LinkOperation; plan: LinkOpPlan | null }) {
    const time = (iso: string) => <span className="font-mono text-[12px] tabular-nums">{formatUserDateTime(iso)}</span>;
    const start = plan?.startedAt ?? plan?.scheduledStart ?? null, end = plan?.endedAt ?? plan?.scheduledEnd ?? null;
    return (
        <Panel padding="sm" data-testid="partner-operation-facts">
            <MonoLabel as="h2" size="xs" weight="bold" tone="accent" className="tracking-[0.16em]">Details</MonoLabel>
            <dl className="mt-3 grid grid-cols-1 gap-x-8 @min-[40rem]:@max-[56rem]:grid-cols-2">
                <Fact term className={FACT} label="Host">{fromWords(op)}</Fact>
                {plan && <Fact term className={FACT} label="Status"><StatusChip word={statusWordOf(plan.status)} size="sm" /></Fact>}
                <Fact term className={FACT} label="Org RSVP">{op.accepted ? 'Accepted' : 'Pending'}</Fact>
                {plan && (
                    <>
                        <Fact term className={FACT} label="Start">{start ? time(start) : <span className="text-dim">No start time</span>}</Fact>
                        {end && <Fact term className={FACT} label="End">{time(end)}</Fact>}
                        {plan.places.length > 0 && <Fact term className={FACT} label="Location"><ul>{plan.places.map((p) => <li key={p}>{p}</li>)}</ul></Fact>}
                        {(plan.type || plan.training) && <Fact term className={FACT} label="Type">{[plan.type, plan.training ? 'Training' : ''].filter(Boolean).join(' · ')}</Fact>}
                        {plan.lead && <Fact term className={FACT} label="Commander"><span {...nameMark()}>{plan.lead}</span></Fact>}
                        {plan.maxParticipants !== null && plan.maxParticipants > 0 && <Fact term className={FACT} label="Capacity">{plan.maxParticipants.toLocaleString('en-GB')}</Fact>}
                        {(plan.clearanceLevel > 0 || plan.markers.length > 0) && (
                            <Fact term className={FACT} label="Visibility">
                                <span className="flex flex-wrap gap-1.5">
                                    {plan.clearanceLevel > 0 && <Chip size="sm">{Number.isSafeInteger(plan.clearanceLevel + 1) ? `Clearance ${plan.clearanceLevel}` : 'Clearance unknown'}</Chip>}
                                    {plan.markers.map((m) => <Chip key={m.code} size="sm" title={m.name}>{m.code}</Chip>)}
                                </span>
                            </Fact>
                        )}
                    </>
                )}
                {op.updatedAt && <Fact term className={FACT} label="Updated">{formatRelativeTime(op.updatedAt)}</Fact>}
            </dl>
        </Panel>
    );
}

/** The viewer's own answer, ship and Ready. */
function Rsvp({ op, onDone }: { op: LinkOperation; onDone: () => void }) {
    const { rpcAction } = useData();
    const { currentUser } = useAuth();
    const { addToast } = useNotification();
    const mine = (op.ours ?? []).find((p) => p.userId === currentUser?.id) ?? null;
    const [ship, setShip] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const typed = ship ?? mine?.ship ?? '';
    const changed = ship !== null && ship.trim() !== (mine?.ship ?? '');
    const run = async (action: string, payload: Record<string, unknown>) => {
        setBusy(true);
        setRefusal(null);
        try {
            const r = await rpcAction(action, { operationId: op.id, ...payload }) as { told?: boolean } | null;
            if (r?.told === false) addToast('Saved.', null, '', { variant: 'info', description: TOLD_LATER });
            setShip(null);
            onDone();
        } catch (e) {
            setRefusal(refusalWords(e, 'RSVP not saved. Try again.'));
        } finally {
            setBusy(false);
        }
    };
    const send = (answer: LinkAnswer, ready: boolean) => { void run('alliance:answer_operation', { answer, ship: typed.trim(), ready }); };
    return (
        <PlanSectionCard id="partner-rsvp" title="RSVP" data-testid="my-answer">
            <div role="group" aria-label="RSVP" className="flex flex-wrap gap-2">
                {LINK_ANSWERS.map((a) => {
                    const on = mine?.answer === a;
                    return (
                        <button
                            key={a} type="button" aria-pressed={on} disabled={busy} data-answer={a}
                            onClick={() => { if (!on || changed) send(a, a === 'Accepted' && mine?.ready === true); }}
                            className={cx('inline-flex min-h-11 min-w-[88px] items-center justify-center rounded-lg border px-4 text-[13.5px] font-semibold transition-colors md:min-h-10',
                                on ? 'border-accent-line bg-accent-soft text-accent' : 'border-line text-ink-2 hover:border-line-strong hover:text-ink',
                                'focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line')}
                        >
                            {answerOf(a).word}
                        </button>
                    );
                })}
            </div>
            {mine && mine.answer !== 'Declined' && (
                <div className="mt-4 flex flex-wrap items-end gap-3">
                    <Field label="Ship" className="min-w-[200px] flex-1"><TextInput value={typed} maxLength={200} onChange={(e) => setShip(e.target.value)} /></Field>
                    {changed && <ActionButton size="sm" className="max-md:min-h-11" loading={busy} onClick={() => send(mine.answer as LinkAnswer, mine.ready)}>Save</ActionButton>}
                </div>
            )}
            {mine?.answer === 'Accepted' && <Switch className="mt-4" label="Ready" checked={mine.ready} disabled={busy} onChange={(ready) => send('Accepted', ready)} />}
            {mine && <ActionButton size="sm" variant="link" className="mt-3 max-md:min-h-11" disabled={busy} onClick={() => { void run('alliance:withdraw_answer', {}); }} data-act="withdraw">Withdraw RSVP</ActionButton>}
            {refusal && <p role="alert" className="mt-3 text-[12.5px] text-risk">{refusal}</p>}
        </PlanSectionCard>
    );
}

/** Their order, section by section; one they left empty is not drawn. */
function Order({ plan }: { plan: LinkOpPlan }) {
    const lines = (rows: ReadonlyArray<{ head: string; note: string | null; aside: React.ReactNode }>) => (
        <ul className="flex flex-col divide-y divide-line-2">
            {keyed(rows, (r) => r.head).map(({ key, row: r }) => (
                <li key={key} className="flex min-w-0 items-start gap-3 py-2.5 first:pt-0 last:pb-0">
                    <span className="min-w-0 flex-1">
                        <span className="block break-words text-[13.5px] font-medium text-ink">{r.head}</span>
                        {r.note && <span className="mt-1 block whitespace-pre-wrap break-words text-[12.5px] leading-relaxed text-mute">{r.note}</span>}
                    </span>
                    {r.aside && <span className="shrink-0 text-[12px] text-dim">{r.aside}</span>}
                </li>
            ))}
        </ul>
    );
    const texts: Array<[string, string, string | null]> = [['briefing', 'Briefing', plan.description], ['situation', 'Situation', plan.situation], ['roe', 'Rules of engagement', plan.roe], ['notes', 'Notes', plan.notes]];
    return (
        <>
            {texts.map(([id, title, words]) => words && <PlanSectionCard key={id} id={`partner-${id}`} title={title}><p className={TEXT}>{words}</p></PlanSectionCard>)}
            {plan.phases.length > 0 && <PlanSectionCard id="partner-phases" title="Phases">{lines(plan.phases.map((p) => ({ head: p.name, note: p.description, aside: p.status })))}</PlanSectionCard>}
            {plan.schedule.length > 0 && <PlanSectionCard id="partner-schedule" title="Schedule">{lines(plan.schedule.map((s) => ({ head: s.label, note: s.notes, aside: s.at ? <span className="font-mono tabular-nums">{formatUserDateTime(s.at)}</span> : null })))}</PlanSectionCard>}
            {plan.tasks.length > 0 && <PlanSectionCard id="partner-tasks" title="Tasks">{lines(plan.tasks.map((t) => ({ head: t.title, note: t.description, aside: t.status })))}</PlanSectionCard>}
            {plan.supplies.length > 0 && (
                <PlanSectionCard id="partner-supplies" title="Supplies">
                    {lines(plan.supplies.map((s) => ({ head: s.item, note: null, aside: <span className="font-mono tabular-nums">{s.have.toLocaleString('en-GB')} / {s.needed.toLocaleString('en-GB')}</span> })))}
                </PlanSectionCard>
            )}
            {plan.command.length > 0 && (
                <PlanSectionCard id="partner-command" title="Command" data-testid="partner-command">
                    <ul className="flex flex-col gap-1.5">
                        {keyed(plan.command, (n) => `${n.depth}:${n.label}`).map(({ key, row: n }) => <li key={key} className="break-words text-[13px] text-ink-2" style={{ paddingLeft: `${Math.min(n.depth, 8) * 16}px` }} data-depth={n.depth}>{n.label}</li>)}
                    </ul>
                </PlanSectionCard>
            )}
            {plan.board.length > 0 && <AllianceCard title="Tactical board" icon="fa-map" data-testid="partner-board"><PartnerBoard marks={plan.board} /></AllianceCard>}
        </>
    );
}

/** Our members who answered, then the host's own people, who are nobody's member here: a name and no chip. */
function Rosters({ op, plan }: { op: LinkOperation; plan: LinkOpPlan | null }) {
    const ours = op.ours ?? [], theirs = plan?.people ?? [];
    const row = 'flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 py-2 first:pt-0 last:pb-0';
    const more = (ship: string | null, answer: string, ready: boolean) => (
        <span className="flex flex-wrap items-center gap-1.5">
            {ship && <Chip size="sm">{ship}</Chip>}
            <MonoLabel size="xs" tone="faint">{answerOf(answer).word}</MonoLabel>
            {ready && <Chip size="sm" tone="ok">Ready</Chip>}
        </span>
    );
    return (
        <>
            {ours.length > 0 && (
                <PlanSectionCard id="partner-ours" title="Members" data-testid="our-people">
                    <ul className="flex flex-col divide-y divide-line-2">
                        {ours.map((p) => <li key={p.userId} className={row}><span className="min-w-0 flex-1"><MemberChip userId={p.userId} person={{ id: p.userId, name: p.name }} density="inline" /></span>{more(p.ship, p.answer, p.ready)}</li>)}
                    </ul>
                </PlanSectionCard>
            )}
            {theirs.length > 0 && (
                <PlanSectionCard id="partner-theirs" title={`${op.partnerName} roster`}>
                    <ul className="flex max-h-[420px] flex-col divide-y divide-line-2 overflow-y-auto" data-capture="classified">
                        {keyed(theirs, (p) => p.name).map(({ key, row: p }) => <li key={key} className={row}><span className="min-w-0 flex-1 break-words text-[13px] text-ink">{p.name}{p.role ? <span className="text-dim"> · {p.role}</span> : null}</span>{more(p.ship, p.answer, p.ready)}</li>)}
                    </ul>
                </PlanSectionCard>
            )}
        </>
    );
}

function Leave({ op, onGone }: { op: LinkOperation; onGone: () => void }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [busy, setBusy] = useState(false);
    const leave = async () => {
        setBusy(true);
        try {
            await rpcAction('alliance:decline_operation', { operationId: op.id });
            onGone();
        } catch (e) {
            addToast('Not declined', null, '', { variant: 'error', description: refusalWords(e, 'Try again in a moment.') });
        } finally {
            setBusy(false);
        }
    };
    return <ConfirmInPlace label="Decline" ask="Decline this operation? Your members' RSVPs are deleted." busy={busy} onConfirm={() => { void leave(); }} className="self-start" />;
}
