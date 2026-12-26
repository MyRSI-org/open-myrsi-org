import React, { useEffect, useRef, useState } from 'react';
import { ActionButton, Popover, StatusChip } from '../../../shared/ui';
import { useAuth } from '../../../../contexts/AuthContext';
import { useHR } from '../../../../contexts/HRContext';
import { usePeopleOpsOpen } from '../../../../contexts/DataCoreContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { canOpenView } from '../../../../lib/viewGates';
import { cooldownWords } from '../settings/settingsModel';
import { useDiscordRoleSync } from '../settings/useDiscordRoleSync';
import { useOwnKitOpen, useOwnMoneyOpen } from '../../../../hooks/useOwnPages';
import { useRecordContext } from './recordContext';
import AwayDialog from './AwayDialog';
import { awayDayWords } from '../../../../lib/memberChip';
import { utcDayOf } from '../../../../lib/memberProfile';
import { useNow } from '../../../../hooks/useNow';
import { useViewGate } from './useViewGate';

/**
 * What the member can DO about their own record, in the record's header. The lead act is a button, Edit profile (the
 * Profile tab); the rest in More: Request a transfer and Request clearance first, only where the HR module's gate lets the
 * member in and Me › Requests is drawn, each opening Me › Requests with 1c's sheet on that kind (the one request flow, the
 * v16 writers; the v15 modals are gone); then My money and My kit, Openings (HR) and the Discord pull (not offered while
 * it waits out its hour; More says when). The pull is the ONE pull the Client's Settings card runs too
 * (`useDiscordRoleSync`): its cooldown, and a finished pull that changed nothing says why, never "synced". A transfer
 * under review shows under the acts.
 *
 * Request a transfer and the transfer under review wait on the member's transfers having been read (HRContext `hrRead`):
 * unread, neither is drawn, and the record asks for them once if nothing has answered yet; a read that came without them says
 * so in the button's place, with Try again.
 *
 * It replaced the self rail, a 300px column of two short cards beside a long record ("massive areas of blank space").
 */
export const PULL_ROLES_LABEL = 'Pull my roles from Discord';
const ROLE_SYNC_NOTE = {
    cap: 'The org is at its member limit, so your role didn’t change.',
    not_in_server: 'You’re not in the org’s Discord server.',
} as const;

const ITEM = 'w-full flex items-center gap-2.5 rounded-md px-2.5 min-h-9 max-md:min-h-11 text-left text-[12.5px] text-ink-2 hover:bg-ghost hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line';
const BUTTON = 'max-md:min-h-11';

export interface SelfActionsProps {
    /** Me › Requests is drawn for this member (People Ops on, never a Client: MeView's `requestsTabShown`). */
    canRequest?: boolean;
}

export default function SelfActions({ canRequest = false }: SelfActionsProps) {
    const { currentUser } = useAuth();
    const { hrTransfers, hrRead, refreshHR } = useHR();
    const { units } = useMembers();
    const { openMe, setActiveView, openFinances, openPeopleOps, openMeRequest } = useNavActions();
    const ownMoney = useOwnMoneyOpen();
    const ownKit = useOwnKitOpen();
    const { retry, record } = useRecordContext();
    const gate = useViewGate();
    // A pull that wrote changes the header's rank: the record reads again.
    const roles = useDiscordRoleSync({ onSynced: retry });
    const [more, setMore] = useState(false);
    const [awayOpen, setAwayOpen] = useState(false);
    // The member's own open spell, from their record (`away`: null for none, absent while unreadable, when the control
    // is not offered rather than guessing there is nothing to replace).
    const away = record?.away;
    const awayKnown = away !== undefined;
    const now = useNow(60_000).getTime();
    const today = utcDayOf(now);
    const ahead = away != null && away.startsOn > today;

    const hrOpen = canOpenView('people-ops', gate);
    // The transfer under review is drawn from the hr lists, so the record keeps their casework re-reads live while it can
    // draw it.
    usePeopleOpsOpen(hrOpen);
    const selfId = currentUser?.id ?? null;
    const transfersKnown = hrRead.transfers;
    const [asking, setAsking] = useState(false);
    // Its own Try again keeps the line (and its spinner) in place while it reads: HRContext clears `failed` at once.
    const transfersFailed = hrOpen && !transfersKnown && (hrRead.answered || hrRead.failed || asking);
    const pending = hrOpen && transfersKnown && selfId !== null ? hrTransfers.filter((t) => t.userId === selfId && t.status === 'Pending') : [];
    // Nothing has answered for HR yet (the boot's hr slice was left off): asked once here, so the record never waits for good.
    const askedRef = useRef(false);
    useEffect(() => {
        if (!hrOpen || hrRead.answered || hrRead.failed || askedRef.current) return;
        askedRef.current = true;
        void Promise.resolve(refreshHR()).catch(() => undefined);
    }, [hrOpen, hrRead.answered, hrRead.failed, refreshHR]);
    const tryAgainRef = useRef<HTMLElement>(null);
    const actsRef = useRef<HTMLDivElement>(null);
    const focusResultRef = useRef(false);
    const readTransfersAgain = () => {
        if (asking) return;
        setAsking(true);
        void Promise.resolve(refreshHR()).catch(() => undefined).finally(() => { focusResultRef.current = true; setAsking(false); });
    };
    // Once its own retry has answered, focus moves to the result: More (where Request a transfer now is) when the
    // transfers came, else Try again.
    useEffect(() => {
        if (asking || !focusResultRef.current) return;
        focusResultRef.current = false;
        (transfersKnown ? actsRef.current?.querySelector<HTMLElement>('[data-self-more]') : tryAgainRef.current)?.focus();
    }, [asking, transfersKnown]);
    const unitName = (id: number | undefined) => (id == null ? null : units.find((u) => u.id === id)?.name ?? null);

    const pick = (act: () => void) => () => { setMore(false); act(); };
    // The v15 Job gazette is People Ops' Openings, opened at its address.
    const openings = () => openPeopleOps('openings');

    return (
        <div ref={actsRef} className="flex flex-col gap-2 min-w-0 @3xl/file:items-end" data-self-actions="">
            <div className="flex flex-wrap items-center gap-2 @3xl/file:justify-end">
                <ActionButton variant="ghost" size="sm" className={BUTTON} icon={<i className="fa-solid fa-pen" />} onClick={() => openMe('profile')}>Edit profile</ActionButton>
                {transfersFailed && (
                    <span role="status" className="inline-flex flex-wrap items-center gap-x-2 text-[12.5px] text-mute" data-testid="self-transfers-unread">
                        {"Couldn't read your transfers."}
                        <ActionButton ref={tryAgainRef} variant="link" size="sm" className={BUTTON} loading={asking} onClick={readTransfersAgain}>Try again</ActionButton>
                    </span>
                )}
                <Popover
                    role="menu"
                    label="More for your record"
                    placement="bottom-end"
                    open={more}
                    onOpenChange={setMore}
                    className="w-64"
                    trigger={(p) => <ActionButton {...p} data-self-more="" variant="ghost" size="sm" className={BUTTON} icon={<i className="fa-solid fa-ellipsis text-[11px]" aria-hidden="true" />}>More</ActionButton>}
                >
                    {hrOpen && canRequest && transfersKnown && <button type="button" role="menuitem" className={ITEM} onClick={pick(() => openMeRequest('transfer'))}><i aria-hidden="true" className="fa-solid fa-right-left w-3.5 text-[11px] text-dim" />Request a transfer</button>}
                    {hrOpen && canRequest && <button type="button" role="menuitem" className={ITEM} onClick={pick(() => openMeRequest('clearance'))}><i aria-hidden="true" className="fa-solid fa-user-shield w-3.5 text-[11px] text-dim" />Request clearance</button>}
                    {ownMoney && <button type="button" role="menuitem" className={ITEM} onClick={pick(() => openFinances('money'))}><i aria-hidden="true" className="fa-solid fa-wallet w-3.5 text-[11px] text-dim" />My money</button>}
                    {ownKit && <button type="button" role="menuitem" className={ITEM} onClick={pick(() => setActiveView('quartermaster-record'))}><i aria-hidden="true" className="fa-solid fa-id-card-clip w-3.5 text-[11px] text-dim" />My kit</button>}
                    {hrOpen && <button type="button" role="menuitem" className={ITEM} onClick={pick(openings)}><i aria-hidden="true" className="fa-solid fa-briefcase w-3.5 text-[11px] text-dim" />Openings</button>}
                    {awayKnown && (
                        <button type="button" role="menuitem" className={ITEM} onClick={pick(() => setAwayOpen(true))}>
                            <i aria-hidden="true" className="fa-solid fa-plane-departure w-3.5 text-[11px] text-dim" />{away ? 'Change away' : 'Set away'}
                        </button>
                    )}
                    {/* Waiting out its hour (or running), the pull is not offered (hidden, never greyed); the line says when. */}
                    {roles.cooldown === 0 && !roles.syncing && (
                        <button type="button" role="menuitem" className={ITEM} onClick={pick(() => { void roles.run(); })}>
                            <i aria-hidden="true" className="fa-solid fa-rotate w-3.5 text-[11px] text-dim" />{PULL_ROLES_LABEL}
                        </button>
                    )}
                    {roles.cooldown > 0 && (
                        <p className="px-2.5 pb-1 text-[12px] text-faint">
                            You can pull again in <span className="font-mono tabular-nums">{cooldownWords(roles.cooldown)}</span>.
                        </p>
                    )}
                </Popover>
            </div>
            {roles.note && (
                <p role="status" className="text-[12px] text-warn" data-testid="role-sync-note">{ROLE_SYNC_NOTE[roles.note]}</p>
            )}
            {/* A spell still ahead: the header's away line starts on its first day, so it is stated here until then. */}
            {ahead && away && (
                <p className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-2 min-w-0 @3xl/file:justify-end" data-testid="away-ahead">
                    <span className="min-w-0">{`Away from ${awayDayWords(away.startsOn, now)} until ${awayDayWords(away.endsOn, now)}`}</span>
                    <StatusChip word="Scheduled" size="sm" />
                </p>
            )}
            {awayOpen && away !== undefined && <AwayDialog current={away} onClose={() => setAwayOpen(false)} onChanged={retry} />}
            {pending.length > 0 && (
                <ul className="flex flex-col gap-1.5 @3xl/file:items-end" aria-label="Open requests">
                    {pending.map((t) => (
                        <li key={t.id} className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-2 min-w-0">
                            <span className="min-w-0 truncate">{`Transfer to ${t.targetUnit?.name ?? unitName(t.targetUnitId) ?? 'another unit'}`}</span>
                            <StatusChip word="Under review" size="sm" />
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
