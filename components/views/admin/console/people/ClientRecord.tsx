import React, { useEffect, useId, useState } from 'react';
import { useDiscardQuestion } from '../../../../shared/useDiscardQuestion';
import { HeldInputContext, useHeldInputs } from '../../../../shared/ui/surface/heldInput';
import type { HydratedReputationHistoryEntry, User } from '../../../../../types';
import { useAuth, useFormatDate } from '../../../../../contexts/AuthContext';
import { useData } from '../../../../../contexts/DataContext';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useNavActions } from '../../../../../contexts/useNavActions';
import type { RequestOrigin } from '../../../../../contexts/NavigationContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { bandTone, LOCK_LIFT_SCORE, REPUTATION_MAX } from '../../../../../lib/reputation';
import { requestWord } from '../../../../../lib/requestStates';
import { canOpenView } from '../../../../../lib/viewGates';
import { toChipData } from '../../../../../lib/memberChip';
import { ActionButton, Chip, MemberAvatar, MemberChip, Modal, MonoLabel, Panel, StatusChip, SubjectChip, Switch } from '../../../../shared/ui';
import { WikiLinkTextArea } from '../../../wiki/editor/WikiLinkTextField';
import StaffNoteText from '../../../personnel/record/StaffNoteText';
import { useClientWords } from './clientWords';
import { cx } from '../../../../shared/ui/surface/cx';
import SaveLine from '../../../../shared/ui/surface/SaveLine';
import { SKELETON_DELAY_MS } from '../../../../shared/ui/surface/useShownAfter';
import { useFieldSave } from '../../../../shared/ui/surface/useFieldSave';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import { useNow } from '../shell/useNow';
import { grouped } from '../shell/consoleNav';
import BanPanel from './BanPanel';
import ClientTradingCard from './ClientTradingCard';
import { BAND_TEXT, useClientFacts } from './clientFacts';
import { bandWord, clientBand, promoteConsequence, REQUEST_FLOOR, shortAge, spanWords, spareSeats, standingSentence, statsFor } from './peopleModel';
import { memberCapWords, refusalWords } from './refusal';
import ReasonDialog from '../../../government/shell/ReasonDialog';

/**
 * A client's record (1f, the right-hand card) — their own file, not a member's: standing, requests, flags, notes.
 *
 * Canon over the drawing: no Adjust reputation (reputation is never set by hand), no "Watchful", no "Rating given to us"; the intel box is a CAUTION COUNT. Every control renders only under the
 * permission its write sits on — History (admin:user:view_history), the affiliate and VIP flags and the notes (admin:user:update), Promote to member (admin:user:update_role), Ban from this org
 * (admin:user:ban) — and every refusal is said in words. The standing card's sentence is what the org's rules do today: the request floor at 10 and the band dispatch reads beside every request. A client
 * at the floor or below has Lift the request lock (admin:user:update, a reason required; the server moves them to one over the floor and audits it), hidden otherwise.
 */
interface ClientRecordProps {
    client: User;
    onBack?: () => void;
    /** After a promote the client is a member: where to go (the console opens their member record). */
    onPromoted?: (id: number) => void;
    /**
     * The record is the console's page: the name is the page's one h1 at the record title's size, the way back is the
     * bar's crumb, and the file is laid out in two columns at the console's width.
     */
    asPage?: boolean;
    /**
     * dispatch-3: the way back from a request opened here (its first crumb and Esc), named by the host as the page its
     * history step lands on: the console's address holds the client (their name), People Ops' Manage holds only its tab.
     * Absent: Service requests.
     */
    requestOrigin?: RequestOrigin;
}

const DIAL_R = 21;
const DIAL_C = 2 * Math.PI * DIAL_R;

export default function ClientRecord({ client, onBack, onPromoted, asPage = false, requestOrigin }: ClientRecordProps) {
    const { hasPermission } = useAuth();
    const fmt = useFormatDate();
    const { orgMeta, rpcAction, refreshMainState, getReputationHistory } = useData();
    const { updateUserRecord, promoteUserToMember } = useMembers();
    const { viewRequestDetails } = useNavActions();
    const { addToast, confirm } = useNotification();
    const gate = useViewGateContext();
    const facts = useClientFacts();
    const now = useNow();

    const [editingNotes, setEditingNotes] = useState(false);
    const [flagBusy, setFlagBusy] = useState(false);
    const [promoting, setPromoting] = useState(false);
    const [promoteRefusal, setPromoteRefusal] = useState<string | null>(null);
    const [banning, setBanning] = useState(false);
    const banHeld = useHeldInputs();
    const discardQuestion = useDiscardQuestion();
    const [liftingLock, setLiftingLock] = useState(false);
    // The reputation history opens in the standing card (never a window over the record), read each time it opens.
    const [historyOpen, setHistoryOpen] = useState(false);
    const historyId = useId();

    const stats = statsFor(facts.stats, client.id);
    const band = clientBand(client.reputation, stats.closed, facts.scope);
    const score = typeof client.reputation === 'number' ? Math.min(Math.max(client.reputation, 0), REPUTATION_MAX) : null;
    // The server's word on this client (intel_client_words): only for an intel:view holder with Intelligence on.
    const word = useClientWords([client.id])(client.id);
    const spare = spareSeats(orgMeta?.memberCount, orgMeta?.memberLimit);
    const canHistory = hasPermission('admin:user:view_history');
    const canEdit = hasPermission('admin:user:update');
    const canPromote = hasPermission('admin:user:update_role');
    const canBan = hasPermission('admin:user:ban');
    const canOpenRequests = canOpenView('request-detail', gate);
    const since = Date.parse(client.createdAt);
    const tenure = Number.isFinite(since) ? spanWords(now - since) : null;

    // The switch SETS the flag to what it shows, never toggles it: a toggle from a stale register (another officer set
    // it a moment ago) flipped it back and said the opposite of what happened. The bulk setter takes the value, and its
    // count says whether anything moved.
    const FLAG_WORDS = {
        affiliate: { action: 'admin:bulk_set_affiliate', on: 'Marked as an affiliate', off: 'No longer an affiliate', was: 'an affiliate', wasNot: 'not an affiliate' },
        vip: { action: 'admin:bulk_set_vip', on: 'Marked as VIP', off: 'No longer VIP', was: 'VIP', wasNot: 'not VIP' },
    } as const;
    const setFlag = async (flag: keyof typeof FLAG_WORDS, next: boolean) => {
        const w = FLAG_WORDS[flag];
        setFlagBusy(true);
        try {
            const res = await rpcAction(w.action, { targetUserIds: [client.id], value: next }) as { updated?: number } | null;
            await refreshMainState();
            if (res?.updated === 1) addToast(next ? w.on : w.off, null, '', { variant: 'success' });
            else addToast('Nothing changed', null, '', { variant: 'info', description: `${client.name} was already ${next ? w.was : w.wasNot}, or is no longer a client.` });
        } catch (e) {
            addToast('Not changed', null, '', { variant: 'error', description: refusalWords(e, 'Try again.') });
        } finally {
            setFlagBusy(false);
        }
    };

    const promote = async () => {
        const ok = await confirm({ title: `Promote ${client.name} to member?`, message: promoteConsequence(client, spare), confirmText: 'Promote to member' });
        if (!ok) return;
        setPromoting(true);
        setPromoteRefusal(null);
        try {
            await promoteUserToMember(client.id);
            addToast('Promoted to member', null, '', { variant: 'success', description: `${client.name} has a service record now.` });
            onPromoted?.(client.id);
        } catch (e) {
            setPromoteRefusal(memberCapWords(e) ?? refusalWords(e, 'They were not promoted. Try again.'));
        } finally {
            setPromoting(false);
        }
    };

    const liftLock = async (reason: string) => {
        try {
            await rpcAction('admin:lift_request_lock', { targetUserId: client.id, reason });
        } catch (e) {
            throw new Error(refusalWords(e, 'Nothing changed. Try again.'), { cause: e });
        }
        await refreshMainState();
        addToast('Request lock lifted', null, '', { variant: 'success', description: `${client.name} can send a request again.` });
    };

    const tone = band ? bandTone(band) : 'neutral';
    const locked = score !== null && score <= REQUEST_FLOOR;
    const nameId = `client-${client.id}-name`;

    const header = (
        <header className="flex items-center gap-4">
            <MemberAvatar person={toChipData(client)} size={56} />
            <div className="min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                    {asPage
                        ? <h1 id={nameId} className="text-record-title text-ink truncate">{client.name}</h1>
                        : <h2 id={nameId} className="text-[19px] font-semibold text-ink truncate">{client.name}</h2>}
                    {client.isVip && <Chip size="sm" tone="warn" className="shrink-0 gap-1" data-testid="client-record-vip"><i className="fa-solid fa-crown text-[8px]" aria-hidden="true" />VIP</Chip>}
                </div>
                <p className="font-mono text-[12px] text-faint">{[client.rsiHandle, tenure ? `client ${tenure}` : null].filter(Boolean).join(' · ')}</p>
            </div>
        </header>
    );

    // Standing: the number, its band in words, and what the org's rules do with it today.
    const standing = band !== null && score !== null && (
        <section
            aria-label="Standing"
            className={cx('rounded-[13px] border px-4 py-4', band === 'POOR' ? 'border-risk/35 bg-risk/5' : 'border-line bg-panel')}
            data-testid="client-standing"
        >
            <div className="flex items-center gap-4">
                {/* 1f's dial: the score in the middle of its ring. DIAL arrives once (@starting-style), folded still under reduced motion. */}
                <span className="relative size-[52px] shrink-0" data-testid="standing-dial">
                    <svg viewBox="0 0 52 52" className="size-full -rotate-90" aria-hidden="true">
                        <circle cx="26" cy="26" r={DIAL_R} className="fill-none stroke-well" strokeWidth="4" />
                        {band !== 'NEW' && (
                            <circle
                                cx="26" cy="26" r={DIAL_R}
                                className={cx('fill-none transition-[stroke-dashoffset] duration-[1600ms] ease-[cubic-bezier(0.2,0.8,0.2,1)] starting:[stroke-dashoffset:var(--dial-c)]', `stroke-current ${BAND_TEXT[tone]}`)}
                                strokeWidth="4"
                                strokeLinecap="round"
                                strokeDasharray={DIAL_C}
                                strokeDashoffset={DIAL_C * (1 - score / REPUTATION_MAX)}
                                style={{ '--dial-c': String(DIAL_C) } as React.CSSProperties}
                            />
                        )}
                    </svg>
                    <span className={cx('absolute inset-0 flex items-center justify-center font-mono text-[15px] font-bold tabular-nums', BAND_TEXT[tone])}>
                        {band === 'NEW' ? '·' : String(Math.round(score))}
                    </span>
                </span>
                <div className="min-w-0">
                    <p className="text-[14px] font-semibold text-ink">{band === 'NEW' ? 'New · no closed requests yet' : `${bandWord(band)} standing`}</p>
                    <p className="mt-0.5 text-[12.5px] leading-[1.5] text-mute">{standingSentence(score, band)}</p>
                </div>
            </div>
            {(canEdit && locked) || canHistory ? (
                <div className={cx('mt-3 flex gap-2', asPage ? 'flex-wrap' : 'flex-col')}>
                    {canEdit && locked && (
                        <ActionButton variant="primary" size="sm" className={cx('justify-center max-md:min-h-11', !asPage && 'w-full')} onClick={() => setLiftingLock(true)} data-testid="client-lift-lock">Lift the request lock</ActionButton>
                    )}
                    {canHistory && (
                        <ActionButton variant="ghost" size="sm" className={cx('justify-center max-md:min-h-11', !asPage && 'w-full')} aria-expanded={historyOpen} aria-controls={historyId} onClick={() => setHistoryOpen((o) => !o)} data-testid="client-history-toggle">History</ActionButton>
                    )}
                </div>
            ) : null}
            {canHistory && historyOpen && <ReputationHistory key={client.id} id={historyId} clientId={client.id} read={getReputationHistory} />}
        </section>
    );

    const account = (
        <Part asPage={asPage} label="Account">
            <MonoLabel as="h3" size="xs" tone="accent">Account</MonoLabel>
            <dl className="mt-2 flex flex-col divide-y divide-line-2 text-[13px]">
                {facts.scope !== 'none' && (
                    <>
                        <div className="flex items-center justify-between gap-3 py-2.5">
                            <dt className="text-ink-2">Requests filed</dt>
                            <dd className="font-mono font-semibold text-ink tabular-nums">{grouped(stats.filed)}</dd>
                        </div>
                        <div className="flex items-center justify-between gap-3 py-2.5">
                            <dt className="text-ink-2">Completed / refused</dt>
                            <dd className="font-mono font-semibold tabular-nums">
                                <span className="text-ink">{grouped(stats.completed)}</span>
                                <span className="text-faint">{' / '}</span>
                                <span className={stats.refused > 0 ? 'text-risk' : 'text-ink'}>{grouped(stats.refused)}</span>
                            </dd>
                        </div>
                    </>
                )}
                {!canEdit && (
                    <div className="flex items-center justify-between gap-3 py-2.5">
                        <dt className="text-ink-2">Affiliate</dt>
                        <dd className="text-ink">{client.isAffiliate ? 'Yes' : 'No'}</dd>
                    </div>
                )}
                {!canEdit && (
                    <div className="flex items-center justify-between gap-3 py-2.5">
                        <dt className="text-ink-2">VIP</dt>
                        <dd className="text-ink">{client.isVip ? 'Yes' : 'No'}</dd>
                    </div>
                )}
            </dl>
            {canEdit && (
                <div className="border-t border-line-2 py-1.5">
                    <Switch label="Affiliate" hint="A partner or referral: the mark beside their name." checked={client.isAffiliate === true} disabled={flagBusy} onChange={(next) => { void setFlag('affiliate', next); }} />
                    <Switch label="VIP" hint="A high-value client: the crown beside their name." checked={client.isVip === true} disabled={flagBusy} onChange={(next) => { void setFlag('vip', next); }} />
                </div>
            )}
            {facts.scope === 'partial' && (
                <p className="mt-1.5 text-[12px] text-mute">Counted from the newest requests you can see.</p>
            )}
        </Part>
    );

    // The Intelligence directions (vignette 04): the person is the record; their file is its own card, "On file", the subject's
    // square tile, mono handle and word, never the person's avatar, and no explainer.
    const intel = word !== null && client.rsiHandle && (
        <section aria-label="On file" className="rounded-[13px] border border-line bg-panel-2 px-4 py-3.5" data-testid="client-intel">
            <MonoLabel as="h3" size="xs" tone="accent" weight="bold">On file</MonoLabel>
            <div className="mt-2">
                <SubjectChip subject={{ id: null, kind: 'person', handle: client.rsiHandle, standing: word === 'not_checked' ? null : word }} density="row" />
            </div>
        </section>
    );

    const requests = facts.scope !== 'none' && (
        <Part asPage={asPage} label="Requests">
            <MonoLabel as="h3" size="xs" tone="accent">{`Requests · last ${Math.min(3, stats.recent.length) || 3}`}</MonoLabel>
            {stats.recent.length === 0 ? (
                <p className="mt-2 text-[13px] text-mute">{facts.scope === 'complete' ? 'No requests filed yet.' : 'None among the requests you can see.'}</p>
            ) : (
                <ul className="mt-1 flex flex-col divide-y divide-line-2">
                    {stats.recent.slice(0, 3).map((r) => {
                        const body = (
                            <>
                                <span className="w-10 shrink-0 font-mono text-[11px] text-faint" title={fmt(r.createdAt)}>{shortAge(r.createdAt, now)}</span>
                                <span className="min-w-0 flex-1">
                                    <span className="flex flex-wrap items-center gap-2">
                                        <span className="text-[13px] font-semibold text-ink">{r.serviceType}</span>
                                        <StatusChip word={requestWord(r)} size="sm" />
                                    </span>
                                    {r.stoodDownReason && <span className="mt-0.5 block text-[12px] text-mute">{`“${r.stoodDownReason}”`}</span>}
                                </span>
                            </>
                        );
                        return (
                            <li key={r.id}>
                                {canOpenRequests ? (
                                    <button type="button" onClick={() => viewRequestDetails(r, requestOrigin)} className="w-full flex items-start gap-3 py-2.5 text-left rounded-md hover:bg-ghost outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line">{body}</button>
                                ) : <div className="flex items-start gap-3 py-2.5">{body}</div>}
                            </li>
                        );
                    })}
                </ul>
            )}
        </Part>
    );

    const notes = canEdit && (
        <Part asPage={asPage} label="Admin notes" testId="client-notes">
            <MonoLabel as="h3" size="xs" tone="accent">Admin notes</MonoLabel>
            {editingNotes ? (
                <ClientNotesBox key={client.id} clientId={client.id} stored={client.adminNotes ?? ''}
                    send={(text) => updateUserRecord(client.id, { adminNotes: text })} onDone={() => setEditingNotes(false)} />
            ) : client.adminNotes?.trim() ? (
                <div className="mt-2 rounded-[11px] border border-line bg-panel px-3.5 py-3">
                    <p className="whitespace-pre-wrap text-[13px] leading-[1.55] text-ink"><StaffNoteText text={client.adminNotes} segments={client.staffNoteLinks?.adminNotes} unavailable={client.staffNoteLinksUnavailable === true} /></p>
                    <div className="mt-2 flex items-center justify-between gap-3">
                        <span className="font-mono text-[10.5px] text-faint">Staff only</span>
                        <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => setEditingNotes(true)}>Edit</ActionButton>
                    </div>
                </div>
            ) : (
                <button type="button" onClick={() => setEditingNotes(true)} className="mt-2 w-full min-h-11 rounded-[11px] border border-dashed border-line-strong px-3.5 text-left text-[13px] text-mute hover:text-ink hover:border-accent-line outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line">
                    <i className="fa-solid fa-plus mr-2 text-[11px]" aria-hidden="true" />
                    Add a note
                </button>
            )}
        </Part>
    );

    const consequences = (canPromote || canBan) && (
        <Part asPage={asPage} label="Consequences" className={asPage ? undefined : 'border-t border-line-2 pt-4'}>
            <div className="flex flex-col gap-3">
            {asPage && <MonoLabel as="h3" size="xs" tone="accent">Membership</MonoLabel>}
            {canPromote && (
                <div>
                    <ActionButton variant="ghost" className="w-full justify-start min-h-11" loading={promoting} icon={<i className="fa-solid fa-arrow-up text-[11px] text-ok" />} onClick={() => { void promote(); }}>
                        Promote to member
                    </ActionButton>
                    <p className="mt-1.5 text-[12px] leading-[1.5] text-mute">{promoteConsequence(client, spare)}</p>
                    {promoteRefusal !== null && <p role="alert" className="mt-1.5 text-[12.5px] text-risk">{promoteRefusal}</p>}
                </div>
            )}
            {canBan && (
                <ActionButton variant="danger" className="w-full justify-start min-h-11" icon={<i className="fa-solid fa-user-slash text-[11px]" />} onClick={() => setBanning(true)}>
                    Ban from this org
                </ActionButton>
            )}
            </div>
        </Part>
    );

    const dialogs = (
        <>
            {liftingLock && canEdit && (
                <ReasonDialog
                    title="Lift the request lock"
                    consequence={`${client.name} can send a request again. Their score moves to ${LOCK_LIFT_SCORE}, still Poor, and your reason goes on their history.`}
                    act="Lift the lock"
                    required
                    tone="default"
                    testId="client-lift-lock-dialog"
                    onClose={() => setLiftingLock(false)}
                    onSubmit={liftLock}
                />
            )}
            {banning && (
                <Modal open onClose={() => setBanning(false)} title={`Ban ${client.name}`} size="standard" tone="danger" persistent dirty={banHeld.dirty} confirmDiscard={discardQuestion}>
                    <HeldInputContext value={banHeld.report}>
                    <BanPanel
                        target={{ id: client.id, name: client.name, rsiHandle: client.rsiHandle ?? '' }}
                        onCancel={() => setBanning(false)}
                        onDone={() => { setBanning(false); addToast('Ban placed', null, '', { variant: 'success', description: `${client.name} is locked out.` }); }}
                    />
                    </HeldInputContext>
                </Modal>
            )}
        </>
    );

    // At the console's width: the record's own title, then its file in two columns from lg (the standing, the
    // requests and the notes; beside them the account, what the other modules know and the acts). In a column of its
    // own (People Ops' panel) the one column, as 1f drew the card.
    if (asPage) {
        return (
            <article aria-labelledby={nameId} className="flex flex-col gap-6" data-testid="client-record">
                {header}
                <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)] lg:items-start">
                    <div className="flex min-w-0 flex-col gap-5">
                        {standing}
                        {requests}
                        {notes}
                    </div>
                    <div className="flex min-w-0 flex-col gap-5">
                        {account}
                        {intel}
                        {/* The client's Trading record, the Marketplace's own read, for a viewer who sees the Marketplace. */}
                        <ClientTradingCard clientId={client.id} />
                        {consequences}
                    </div>
                </div>
                {dialogs}
            </article>
        );
    }
    return (
        <article aria-labelledby={nameId} className="flex flex-col gap-5" data-testid="client-record">
            {onBack && (
                <ActionButton variant="link" size="sm" className="self-start max-md:min-h-11" onClick={onBack} icon={<i className="fa-solid fa-arrow-left text-[10px]" />}>Clients</ActionButton>
            )}
            {header}
            {standing}
            {account}
            {intel}
            {/* The client's Trading record, the Marketplace's own read, for a viewer who sees the Marketplace. */}
            <ClientTradingCard clientId={client.id} />
            {requests}
            {notes}
            {consequences}
            {dialogs}
        </article>
    );
}

/**
 * The client's reputation changes in the standing card (admin:user:view_history): who changed it, when, from and to, and
 * why, newest as the server orders them. Read when it opens; a read that fails says so with Try again, never an empty
 * history.
 */
function ReputationHistory({ id, clientId, read }: { id: string; clientId: number; read: (userId: number) => Promise<HydratedReputationHistoryEntry[]> }) {
    const fmt = useFormatDate();
    const [state, setState] = useState<{ status: 'loading' } | { status: 'failed' } | { status: 'ready'; rows: HydratedReputationHistoryEntry[] }>({ status: 'loading' });
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        let live = true;
        read(clientId).then(
            (rows) => { if (live) setState(Array.isArray(rows) ? { status: 'ready', rows } : { status: 'failed' }); },
            () => { if (live) setState({ status: 'failed' }); },
        );
        return () => { live = false; };
    }, [read, clientId, attempt]);
    return (
        <div id={id} className="mt-4 border-t border-line-2 pt-3" data-testid="client-history">
            <MonoLabel as="h3" size="xs" tone="accent">Reputation history</MonoLabel>
            {state.status === 'loading' && <ConsoleSkeleton rows={3} label="Loading the history" delay={SKELETON_DELAY_MS} className="mt-2" />}
            {state.status === 'failed' && (
                <div role="alert" className="mt-2 flex flex-wrap items-center gap-3">
                    <p className="text-[12.5px] text-ink-2">Could not load the reputation history.</p>
                    <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => { setState({ status: 'loading' }); setAttempt((n) => n + 1); }}>Try again</ActionButton>
                </div>
            )}
            {state.status === 'ready' && state.rows.length === 0 && <p className="mt-2 text-[12.5px] text-mute">No reputation changes on record.</p>}
            {state.status === 'ready' && state.rows.length > 0 && (
                <ul className="mt-2 flex flex-col divide-y divide-line-2" aria-label="Reputation changes">
                    {state.rows.map((entry) => (
                        <li key={entry.id} className="flex flex-col gap-1.5 py-2.5">
                            <div className="flex items-center justify-between gap-3">
                                <MemberChip userId={entry.adminUser.id} person={toChipData(entry.adminUser)} density="row" meta={fmt(entry.changeDate)} className="min-w-0" />
                                <span className="flex flex-none items-center gap-1.5 font-mono tabular-nums">
                                    <span className="text-[12px] text-mute">{entry.oldReputation}</span>
                                    <i className="fa-solid fa-arrow-right-long text-[10px] text-dim" aria-label="to" />
                                    <span className={cx('text-[13px] font-semibold', entry.newReputation > entry.oldReputation ? 'text-ok' : 'text-risk')}>{entry.newReputation}</span>
                                </span>
                            </div>
                            {entry.reason && <p className="text-[12.5px] text-ink-2">{`“${entry.reason}”`}</p>}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

/** A section of the record: on the console's wide record each is a kit card (Panel); in a column of its own, bare. */
function Part({ asPage, label, testId, className, children }: { asPage: boolean; label: string; testId?: string; className?: string; children: React.ReactNode }) {
    return asPage
        ? <Panel as="section" padding="sm" aria-label={label} data-testid={testId} className={className}>{children}</Panel>
        : <section aria-label={label} data-testid={testId} className={className}>{children}</section>;
}

/**
 * A client's admin notes saving themselves: a pause of 800 ms or leaving the box sends `adminNotes` alone through the record
 * write, one write at a time; the line under it says Saving, Saved, or Not saved in the server's words with Try again; no
 * toast. A new read shows unless words typed here are not yet saved. Done goes back to the note as read; what waits is sent as
 * the box closes.
 */
function ClientNotesBox({ clientId, stored, send, onDone }: {
    clientId: number;
    stored: string;
    send: (text: string) => Promise<unknown>;
    onDone: () => void;
}) {
    const save = useFieldSave<string>(send, { record: clientId });
    const [draft, setDraft] = useState<string | null>(null);
    const [seen, setSeen] = useState(stored);
    if (seen !== stored) {
        setSeen(stored);
        // The spaces and line breaks typed stay put when the read says the same words.
        if (!save.held && draft !== null && draft.trim() !== stored.trim()) setDraft(null);
    }
    const type = (next: string) => {
        setDraft(next);
        if (!save.held && next === stored) save.drop();
        else save.change(next);
    };
    return (
        <div className="mt-2 flex flex-col gap-2">
            <WikiLinkTextArea aria-label="Admin notes" rows={4} value={draft ?? stored} onValueChange={type} onBlur={save.flush} />
            <div className="flex items-start justify-between gap-3">
                <SaveLine state={save.state} onRetry={save.retry} />
                <ActionButton variant="ghost" size="sm" className="ml-auto max-md:min-h-11" onClick={onDone}>Done</ActionButton>
            </div>
        </div>
    );
}
