import React, { useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useAuth } from '../../../../contexts/AuthContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { ActionButton, Chip, Fact, Field, MemberChip, StatusChip, Switch, TextInput, refusalWords, Panel } from '../../../shared/ui';
import { SkeletonRows } from '../../../shared/ui/surface/Skeleton';
import { preloadable } from '../../../../lib/preloadable';
import { formatRelativeTime, formatUserDateTime } from '../../../../lib/time';
import type { LinkAnswer, LinkOpPlan, LinkOperation } from '../../../../lib/link/types';
import { useLinkRead } from '../shared/useLinkRead';
import { AllianceCard, AllianceGone, AllianceSkeleton, AllianceUnavailable, ConfirmInPlace } from '../shared/allianceParts';
import { answerOf, fromWords, keyed, many } from '../shared/linkWords';
import { answersInvites, statusWordOf } from './partnerOperations';

// The canvas is loaded only where there is a board to draw
const PartnerBoard = preloadable(() => import('./PartnerBoard'), { fallback: <SkeletonRows rows={1} bar="h-full rounded-lg" label="Opening the board" className="h-[420px] p-4" /> });

export const TOLD_LATER = 'Saved here. Their server will hear it when it is back.';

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

/** A partner's operation, read only, with our own people's answers on it. The same body on its page and in the Operations rail's dialog. */
export default function PartnerOperationView({ id, onGone }: { id: string; onGone: () => void }) {
    const { hasPermission } = useAuth();
    const read = useLinkRead<LinkOperation>(`link_operation&id=${id}`, 'linkOperation', true);
    const op = read.data;
    if (read.status === 'loading') return <Panel padding="none"><AllianceSkeleton rows={6} label="Loading the operation" /></Panel>;
    if (read.status === 'gone') return <AllianceGone />;
    if (read.status === 'unavailable' || !op) return <Panel padding="none"><AllianceUnavailable what="this operation" onRetry={read.reload} /></Panel>;
    const plan = op.plan;
    const answers = answersInvites(hasPermission);
    return (
        <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]" data-capture={plan && plan.clearanceLevel > 0 ? 'classified' : undefined} data-testid="partner-operation">
            <div className="flex min-w-0 flex-col gap-4">
                <PlanCard op={op} plan={plan} />
                {plan && <OrderCards plan={plan} />}
                {plan && plan.command.length > 0 && <CommandCard plan={plan} />}
                {plan && plan.board.length > 0 && (
                    <AllianceCard title="Tactical board" icon="fa-map" data-testid="partner-board">
                        <PartnerBoard marks={plan.board} />
                    </AllianceCard>
                )}
            </div>
            <div className="flex min-w-0 flex-col gap-4">
                {!op.accepted && answers && (
                    <AllianceCard title="Invitation" icon="fa-handshake">
                        <div className="flex flex-col gap-3 px-4 py-4">
                            <p className="text-[13px] leading-[1.5] text-ink-2">{fromWords(op)} asks our org to join.</p>
                            <InviteAnswer op={op} onDone={(accepted) => { if (accepted) read.reload(); else onGone(); }} />
                        </div>
                    </AllianceCard>
                )}
                {op.accepted && plan && plan.status !== 'Concluded' && <MyAnswer key={`${op.id}:${JSON.stringify(op.ours ?? [])}`} op={op} onDone={read.reload} />}
                {op.accepted && <OurPeople op={op} />}
                {plan && plan.people.length > 0 && <TheirPeople plan={plan} />}
                {op.accepted && answers && <Leave op={op} onGone={onGone} />}
            </div>
        </div>
    );
}

function PlanCard({ op, plan }: { op: LinkOperation; plan: LinkOpPlan | null }) {
    if (!plan) {
        return (
            <AllianceCard title="Operation" icon="fa-crosshairs">
                <p className="px-4 py-3.5 text-[13px] text-mute">{op.partnerName} shares nothing of this operation right now.</p>
            </AllianceCard>
        );
    }
    return (
        <AllianceCard title={plan.type || 'Operation'} icon="fa-crosshairs" aside={op.updatedAt ? `Updated ${formatRelativeTime(op.updatedAt)}` : undefined}>
            <div className="flex flex-col gap-4 px-4 py-4">
                <div className="flex flex-wrap items-center gap-2">
                    <h3 className="min-w-0 break-words text-[17px] font-semibold leading-tight text-ink">{plan.name}</h3>
                    <StatusChip word={statusWordOf(plan.status)} />
                    {plan.training && <Chip tone="info" size="sm">Training</Chip>}
                    {plan.clearanceLevel > 0 && <Chip tone="warn" size="sm">{Number.isSafeInteger(plan.clearanceLevel + 1) ? `Level ${plan.clearanceLevel}` : 'Level not readable'}</Chip>}
                    {plan.markers.map((m) => <Chip key={m.code} tone="warn" size="sm">{m.code}</Chip>)}
                </div>
                <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Fact term label="Run by">{fromWords(op)}{plan.lead ? ` · ${plan.lead}` : ''}</Fact>
                    <Fact term label="Starts">{plan.scheduledStart ? formatUserDateTime(plan.scheduledStart) : 'No start time yet'}</Fact>
                    {plan.scheduledEnd && <Fact term label="Ends">{formatUserDateTime(plan.scheduledEnd)}</Fact>}
                    {plan.maxParticipants !== null && plan.maxParticipants > 0 && <Fact term label="Room for">{plan.maxParticipants.toLocaleString('en-GB')}</Fact>}
                    {plan.places.length > 0 && <Fact term label="Where">{plan.places.join(', ')}</Fact>}
                </dl>
                {plan.description && <Text title="Brief" words={plan.description} />}
                {plan.roe && <Text title="Rules of engagement" words={plan.roe} />}
                {plan.notes && <Text title="Notes" words={plan.notes} />}
            </div>
        </AllianceCard>
    );
}

function Text({ title, words }: { title: string; words: string }) {
    return (
        <div>
            <h4 className="text-[12px] font-semibold text-ink-2">{title}</h4>
            <p className="mt-1 whitespace-pre-line break-words text-[13px] leading-[1.55] text-ink-2">{words}</p>
        </div>
    );
}

function OrderCards({ plan }: { plan: LinkOpPlan }) {
    const rows: Array<{ key: string; title: string; icon: string; items: Array<{ name: string; more: string | null; aside: string | null }> }> = [
        { key: 'schedule', title: 'Timeline', icon: 'fa-clock', items: plan.schedule.map((s) => ({ name: s.label, more: s.notes, aside: s.at ? formatUserDateTime(s.at) : null })) },
        { key: 'phases', title: 'Phases', icon: 'fa-list-ol', items: plan.phases.map((p) => ({ name: p.name, more: p.description, aside: p.status })) },
        { key: 'tasks', title: 'Tasks', icon: 'fa-list-check', items: plan.tasks.map((t) => ({ name: t.title, more: t.description, aside: t.status })) },
        { key: 'supplies', title: 'Supplies', icon: 'fa-boxes-stacked', items: plan.supplies.map((s) => ({ name: s.item, more: null, aside: `${s.have.toLocaleString('en-GB')} of ${s.needed.toLocaleString('en-GB')}` })) },
    ];
    return rows.filter((r) => r.items.length > 0).map((r) => (
        <AllianceCard key={r.key} title={r.title} icon={r.icon}>
            <ul>
                {keyed(r.items, (it) => it.name).map(({ key, row: it }) => (
                    <li key={key} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-line-2 px-4 py-2.5 last:border-b-0">
                        <span className="min-w-0 flex-1 break-words text-[13px] font-medium text-ink">{it.name}</span>
                        {it.aside && <span className="text-[12px] text-mute">{it.aside}</span>}
                        {it.more && <span className="w-full whitespace-pre-line break-words text-[12.5px] leading-[1.5] text-mute">{it.more}</span>}
                    </li>
                ))}
            </ul>
        </AllianceCard>
    ));
}

/** Who answers to whom, as they drew it: a step in for each step down. */
function CommandCard({ plan }: { plan: LinkOpPlan }) {
    return (
        <AllianceCard title="Command structure" icon="fa-sitemap" data-testid="partner-command">
            <ul className="flex flex-col gap-1.5 px-4 py-3.5">
                {keyed(plan.command, (n) => `${n.depth}:${n.label}`).map(({ key, row: n }) => (
                    <li key={key} className="flex min-w-0 items-baseline gap-2 text-[13px] text-ink" style={{ paddingLeft: `${Math.min(n.depth, 6) * 16}px` }} data-depth={n.depth}>
                        {n.depth > 0 && <i className="fa-solid fa-turn-up rotate-90 text-[9px] text-faint" aria-hidden="true" />}
                        <span className="min-w-0 break-words">{n.label}</span>
                    </li>
                ))}
            </ul>
        </AllianceCard>
    );
}

const ANSWERS: ReadonlyArray<{ value: LinkAnswer; label: string }> = [{ value: 'Accepted', label: "I'm in" }, { value: 'Tentative', label: 'Maybe' }, { value: 'Declined', label: "Can't" }];

function MyAnswer({ op, onDone }: { op: LinkOperation; onDone: () => void }) {
    const { rpcAction } = useData();
    const { currentUser } = useAuth();
    const { addToast } = useNotification();
    const mine = (op.ours ?? []).find((p) => p.userId === currentUser?.id) ?? null;
    const [ship, setShip] = useState(mine?.ship ?? '');
    const [ready, setReady] = useState(mine?.ready ?? false);
    const [busy, setBusy] = useState<string | null>(null);
    const run = async (key: string, action: string, payload: Record<string, unknown>) => {
        setBusy(key);
        try {
            const r = await rpcAction(action, { operationId: op.id, ...payload }) as { told?: boolean } | null;
            if (r?.told === false) addToast('Saved', null, '', { variant: 'info', description: TOLD_LATER });
            onDone();
        } catch (e) {
            addToast('Not saved', null, '', { variant: 'error', description: refusalWords(e, 'Try again in a moment.') });
        } finally {
            setBusy(null);
        }
    };
    const send = (answer: LinkAnswer) => run(answer, 'alliance:answer_operation', { answer, ship, ready });
    const changed = mine !== null && (ship.trim() !== (mine.ship ?? '') || ready !== mine.ready);
    return (
        <AllianceCard title="Your answer" icon="fa-hand" data-testid="my-answer">
            <div className="flex flex-col gap-3.5 px-4 py-4">
                <div className="grid grid-cols-3 gap-2" role="group" aria-label="Your answer">
                    {ANSWERS.map((a) => (
                        <ActionButton key={a.value} size="sm" variant={mine?.answer === a.value ? 'primary' : 'ghost'} aria-pressed={mine?.answer === a.value} className="max-md:min-h-11" loading={busy === a.value} disabled={busy !== null} onClick={() => { void send(a.value); }} data-answer={a.value}>{a.label}</ActionButton>
                    ))}
                </div>
                <Field label="Your ship"><TextInput value={ship} maxLength={200} onChange={(e) => setShip(e.target.value)} /></Field>
                <Switch label="Ready" checked={ready} disabled={busy !== null} onChange={setReady} />
                {mine && (
                    <div className="flex flex-wrap gap-2">
                        {changed && <ActionButton size="sm" className="max-md:min-h-11" disabled={busy !== null} onClick={() => { void send(mine.answer as LinkAnswer); }}>Save</ActionButton>}
                        <ActionButton size="sm" variant="link" className="max-md:min-h-11" loading={busy === 'withdraw'} disabled={busy !== null} onClick={() => { void run('withdraw', 'alliance:withdraw_answer', {}); }} data-act="withdraw">Withdraw my answer</ActionButton>
                    </div>
                )}
            </div>
        </AllianceCard>
    );
}

function OurPeople({ op }: { op: LinkOperation }) {
    const ours = op.ours ?? [];
    return (
        <AllianceCard title="From our org" icon="fa-users" aside={ours.length > 0 ? many(ours.length, 'answer') : undefined} data-testid="our-people">
            {ours.length === 0 ? <p className="px-4 py-3.5 text-[13px] text-mute">Nobody has answered yet.</p> : (
                <ul>
                    {ours.map((p) => (
                        <li key={p.userId} className="flex flex-wrap items-center gap-2 border-b border-line-2 px-4 py-2.5 last:border-b-0">
                            <span className="min-w-0 flex-1"><MemberChip userId={p.userId} person={{ id: p.userId, name: p.name }} density="inline" /></span>
                            {p.ship && <span className="truncate text-[12px] text-mute">{p.ship}</span>}
                            {p.ready && <Chip tone="ok" size="sm">Ready</Chip>}
                            <Chip tone={answerOf(p.answer).tone} size="sm">{answerOf(p.answer).word}</Chip>
                        </li>
                    ))}
                </ul>
            )}
        </AllianceCard>
    );
}

function TheirPeople({ plan }: { plan: LinkOpPlan }) {
    return (
        <AllianceCard title="Already on it" icon="fa-user-group" aside={many(plan.people.length, 'person', 'people')}>
            <ul className="max-h-[420px] overflow-y-auto" data-capture="classified">
                {keyed(plan.people, (p) => p.name).map(({ key, row: p }) => (
                    <li key={key} className="flex flex-wrap items-center gap-2 border-b border-line-2 px-4 py-2.5 last:border-b-0">
                        <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{p.name}</span>
                        <span className="truncate text-[12px] text-mute">{[p.role, p.ship].filter(Boolean).join(' · ')}</span>
                        <Chip tone={answerOf(p.answer).tone} size="sm">{answerOf(p.answer).word}</Chip>
                    </li>
                ))}
            </ul>
        </AllianceCard>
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
            addToast('Not done', null, '', { variant: 'error', description: refusalWords(e, 'Try again in a moment.') });
        } finally {
            setBusy(false);
        }
    };
    return <ConfirmInPlace label="Take our org off it" ask="Our answers go too." busy={busy} onConfirm={() => { void leave(); }} className="self-start" />;
}
