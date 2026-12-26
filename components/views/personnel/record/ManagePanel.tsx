import React, { ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { HeldInputContext, useHeldInputs } from '../../../shared/ui/surface/heldInput';
import { ActionButton, Field, LEASE_TICK_MS, Modal, MonoLabel, Select, TextArea, TextInput } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import SaveLine from '../../../shared/ui/surface/SaveLine';
import { useFieldSave } from '../../../shared/ui/surface/useFieldSave';
import { usePendingAct } from '../../../shared/ui/surface/usePendingAct';
import BanPanel from '../../admin/console/people/BanPanel';
import { refusalWords } from '../../admin/console/people/refusal';
import { useNow } from '../../../../hooks/useNow';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useHR } from '../../../../contexts/HRContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useModalActions } from '../../../../contexts/useModalActions';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNotification } from '../../../../contexts/NotificationContext';
import { wireShiftState } from '../../../../lib/duty';
import { formatUserTime, type FormatPrefs } from '../../../../lib/time';
import { isClientTier } from '../../../../lib/clientTier';
import { CLEARANCE_REVIEWED_LEVEL, CLIENT_CLEARANCE_WORDS } from '../../../../lib/clearanceLapse';
import { RANK_REASON_LONG_WORDS, RANK_REASON_MAX, RANK_REASON_MISSING_WORDS, RANK_REASON_READERS, rankReasonOf } from '../../../../lib/memberProfile';
import type { DutyShiftWire, PersonnelRecord, User } from '../../../../types';
import { OWN_RECORD_WORDS } from '../../../../lib/ownRecord';
import ManageBlock, { ManageButton } from './ManageBlock';
import OfficeGrantsManageBlock from './OfficeGrantsManageBlock';
import { CaseworkBlock, DepartureDialog, PlatformBanMarkerBlock, ProposeTransferBlock } from './PeopleOpsManage';
import StartOnboardingBlock from './StartOnboardingBlock';
import { UNAVAILABLE_LINE } from './RecordSection';
import { useRecordContext, useReportManageDirty, useReportManageEmpty } from './recordContext';
import { useManageBlocks } from './useManageBlocks';
import ManageLoading from './ManageLoading';
import { WikiLinkTextArea } from '../../wiki/editor/WikiLinkTextField';
import { dialogIntent } from '../../../../lib/screenPreload';
import ReadFailed from '../../../shared/ui/surface/ReadFailed';
import { answerDataOf } from '../../../../services/rpcAnswer';
import { requestInboxRefresh } from '../../../../lib/inboxRefresh';

/**
 * The record's Manage tab: the staff tools on another member's record (HR pass [#1l]: "Open record" is the record
 * plus the staff's controls, each on its own permission). HR's Manage Members, the console's member record and the
 * `member-record` page hand the SAME record this panel; nothing here redraws the record. Every block renders only
 * under its permission; blocks that act on the member themselves are hidden on your own record where the server
 * refuses self (clearing duty, removing a profile field, signing out, demoting, banning, and the links to their
 * money and kit, which are your own pages).
 *
 * The tools are a full tab, never a column beside the record. Independent stacks (Standing and Clearance | Awards | Conduct,
 * Duty, Profile, Money and kit, Casework), one, two or three across by the record's own width; the staff notes one block with
 * the two notes side by side; the consequences one danger block with its acts in a row. Nothing pinned in place, no height cap,
 * no scroll of its own. The record draws the tab only when this panel says it has something (`useReportManageEmpty`); it reads
 * the member's details only once the tab has been opened, and stays mounted after, so a draft survives a look at another tab.
 *
 * The acts that change what a person can do sit together under CONSEQUENCES, each with what it does said before the
 * click, in true words; Sign out everywhere (their sessions end; no count, there is none to read), Demote to client
 * (their permission set becomes Client; rank, unit and records stay; the role write alone, as the roster's bulk
 * demote), Ban from this org.
 */
export interface ManagePanelProps {
    /** After a demote the member is a client: the console opens their client record (a mount without one re-reads). */
    onDemoted?: (userId: number) => void;
    /** Say whether the panel has anything here (default). False where the mount says it itself (MemberRecordView's ManageMount). */
    reportsEmpty?: boolean;
    /** The Manage tab has been opened already (a mount that drew this panel's code only then). */
    wasOpened?: boolean;
}

/** The consequence lines Manage states before each act. */
export const SIGN_OUT_CONSEQUENCE = 'Every session they have ends now, and alerts stop on their devices. They can sign straight back in, then turn alerts on again.';
export const DEMOTE_CONSEQUENCE = 'Their permission set becomes Client. Rank, unit and records stay.';
export const BAN_CONSEQUENCE = "They're locked out at once and see your reason. They can appeal once.";
/** The departure in one line beside its act; its dialog lists every consequence before the confirm. */
export const DEPARTURE_CONSEQUENCE = 'They leave the org: their access ends and their record stays.';
/** A conduct entry a judgment wrote is withdrawn only by a successful appeal. */
export const JUDGMENT_ENTRY_WORDS = 'Withdrawn only on appeal';

type Detail = { id: number; user: User | null; failed: boolean };

/** A withdrawn commendation leaves a line in the member's history. */
export const COMMENDATION_REVOKE_MESSAGE = 'It comes off their record and they are told. Their history shows you withdrew it.';
/** Said before the click. */
export const CERTIFICATION_REVOKE_MESSAGE = COMMENDATION_REVOKE_MESSAGE;
/** Personnel notes are on the member's own record; admin notes are staff only. */
export const PERSONNEL_NOTES_HINT = 'The member reads these on their record.';
export const ADMIN_NOTES_HINT = 'Staff only.';

const toDateInput = (iso: string | null | undefined) => (iso ? iso.substring(0, 10) : '');
const idOf = (v: { id: number } | null | undefined) => (v ? String(v.id) : '');
/** A set of ids as one string (ascending, comma-joined): two equal sets are equal strings. */
const idSetOf = (ids: readonly number[]): string => [...new Set(ids)].sort((a, b) => a - b).join(',');
const idsOfSet = (s: string): number[] => (s === '' ? [] : s.split(',').map(Number).filter((n) => Number.isSafeInteger(n) && n > 0));

/** A list inside a block: one column in a narrow block, two across a wide one. */
const BLOCK_LIST = 'grid gap-x-6 gap-y-0.5 @2xl/block:grid-cols-2';
/** A block's buttons: stacked in a narrow block, in a row across a wide one. */
const BLOCK_BUTTONS = 'flex flex-col gap-2 @lg/block:flex-row @lg/block:flex-wrap';
/** The consequences in a row (one cell per act drawn), stacked in a narrow block. */
const ACT_COLS: Readonly<Record<number, string>> = { 1: '', 2: '@xl/block:grid-cols-2', 3: '@xl/block:grid-cols-3', 4: '@xl/block:grid-cols-2 @4xl/block:grid-cols-4' };
/** Each act after the first: a rule above it when stacked, beside it when in a row. */
const ACT_CELL = 'flex flex-col gap-0.5 min-w-0 border-risk/15 [&:not(:first-child)]:border-t [&:not(:first-child)]:pt-3 @xl/block:[&:not(:first-child)]:border-t-0 @xl/block:[&:not(:first-child)]:pt-0 @xl/block:[&:not(:first-child)]:border-l @xl/block:[&:not(:first-child)]:pl-4';

/**
 * The member's editable facts, from user_detail (the same projection `user_detail` gives this viewer).
 * Read again when the record is (`version`: the record object, which changes only on a user_update
 * naming the member or an explicit re-read — never on a roster refresh) or on `reload`.
 */
function useStaffDetail(userId: number | null, wanted: boolean, version: unknown): { detail: User | null; failed: boolean; reload: () => void } {
    const { fetchUserDetail } = useData();
    const [nonce, setNonce] = useState(0);
    const [state, setState] = useState<Detail | null>(null);
    useEffect(() => {
        if (!wanted || userId === null) return;
        let cancelled = false;
        fetchUserDetail(userId).then(
            (user) => { if (!cancelled) setState({ id: userId, user, failed: user === null }); },
            () => { if (!cancelled) setState({ id: userId, user: null, failed: true }); },
        );
        return () => { cancelled = true; };
    }, [wanted, userId, nonce, version, fetchUserDetail]);
    const mine = state && state.id === userId ? state : null;
    return { detail: mine?.user ?? null, failed: mine?.failed ?? false, reload: () => setNonce((n) => n + 1) };
}

/** A block whose controls wait on the member's details: its frame and title, and a quiet bar where they will be. */
function PendingBlock({ title, enterIndex }: { title: string; enterIndex: number }) {
    return (
        <ManageBlock title={title} enterIndex={enterIndex} busy>
            <div aria-hidden="true" className="h-20 rounded-lg bg-well animate-pulse" />
        </ManageBlock>
    );
}

/**
 * One stack of blocks. `spread`: the last of three, which on a middling record runs across both columns under the
 * first two, two blocks to a row, and is a column of its own again when three fit across.
 */
function Stack({ name, children, spread = false }: { name: string; children: ReactNode; spread?: boolean }) {
    return (
        <div
            className={spread
                ? 'grid gap-[14px] items-start min-w-0 @2xl/record:col-span-2 @2xl/record:grid-cols-2 @5xl/record:col-span-1 @5xl/record:grid-cols-1'
                : 'flex flex-col gap-[14px] min-w-0'}
            data-manage-stack={name}
        >
            {children}
        </div>
    );
}

/** The member's details could not be read: said in the block that waits on them, with Try again. */
export const DETAIL_FAILED = "Couldn't read their details.";
function DetailFailed({ onRetry }: { onRetry: () => void }) {
    return (
        <ReadFailed words={DETAIL_FAILED} onRetry={onRetry} />
    );
}

/** The live shift Clear duty ends, in the header's words: "On shift: Salvage, ends 23:00." (Tasked when tasked). */
function dutyLine(shift: DutyShiftWire, now: number, prefs: FormatPrefs): string {
    const word = wireShiftState(shift, now) === 'tasked' ? 'Tasked' : 'On shift';
    const ends = `ends ${formatUserTime(shift.endsAt, prefs)}`;
    return shift.capability ? `${word}: ${shift.capability}, ${ends}.` : `${word}, ${ends}.`;
}

/** A block with a draft tells the panel (and through it the Manage tab), and stops saying so when it unmounts. */
type MarkDirty = (key: string, dirty: boolean) => void;
function useDirtyMark(mark: MarkDirty | undefined, key: string, dirty: boolean): void {
    useEffect(() => { mark?.(key, dirty); }, [mark, key, dirty]);
    useEffect(() => () => mark?.(key, false), [mark, key]);
}

export default function ManagePanel({ onDemoted, reportsEmpty = true, wasOpened = false }: ManagePanelProps = {}) {
    const { record, retry, manageOpen } = useRecordContext();
    const { clearDuty, currentUser } = useAuth();
    const { rpcAction, orgMeta } = useData();
    const {
        roles, ranks, units, securityClearances, limitingMarkers, dutyMode, shiftFor, allUsers,
        updateUserRecord, updateUserClearance, refreshRoster,
    } = useMembers();
    const { hrPositions } = useHR();
    const { openAwardSingleCertModal, openAwardSingleCommendModal, openAddConductEntryModal } = useModalActions();
    const { addToast, confirm } = useNotification();
    const { openFinances, openQuartermaster, openPeopleOps } = useNavActions();

    // Hydrate on first open only (the tab is drawn on permission alone), then stay: a draft outlives a tab switch. A mount
    // that drew this panel's code only once the tab was opened says it was (`wasOpened`), though another tab is up now.
    const [opened, setOpened] = useState(manageOpen || wasOpened);
    if (manageOpen && !opened) setOpened(true);

    const subject = record?.subject ?? null;
    const subjectId = subject?.id ?? null;
    const isSelf = subject?.isSelf === true;
    // Which blocks this viewer gets here: the one verdict the record's mount also asks before this code is here
    // (manageVerdict.ts), so the Manage tab is drawn as soon as the record is read.
    const {
        canStanding, canRank, canRole, canClearance, canAwardCert, canAwardComm, canRevokeCert, canRevokeComm, canAwards,
        canConduct, canWithdrawConduct, canPersonnelNotes, canAdminNotes, canCasework, canDeparture, canTransfer, canOnboard,
        canSessions, canDemote, canBan, canMoney, canKit, canOfficeGrants, canDuty,
        profileFields, profileUnavailable, showProfile, anyOtherBlock, anyBlock,
    } = useManageBlocks(record);
    // A revoked award leaves its list at once; the record's re-read lands behind it.
    const awardActs = usePendingAct<'revoked'>({ slice: record, send: rpcAction });
    const [banning, setBanning] = useState(false);
    const banHeld = useHeldInputs();
    const banDiscardQuestion = useDiscardQuestion();
    const [demoting, setDemoting] = useState(false);
    const [departing, setDeparting] = useState(false);

    const now = useNow(LEASE_TICK_MS).getTime();
    const fmt = useFormatDate();
    const shift = subjectId !== null && dutyMode !== 'off' ? shiftFor(subjectId) : null;

    const wantsDetail = canStanding || canClearance || canPersonnelNotes || canAdminNotes || canAwardCert || canAwardComm || canConduct;
    const { detail, failed: detailFailed, reload } = useStaffDetail(subjectId, wantsDetail && opened, record);

    // The members an Open a case sheet may name (the roster less the viewer and Clients).
    const caseMembers = useMemo(
        () => allUsers.filter((u) => u.id !== currentUser?.id && !isClientTier(u, orgMeta)),
        [allUsers, currentUser, orgMeta],
    );

    // An unsaved edit in any block marks the Manage tab.
    const [dirtyBlocks, setDirtyBlocks] = useState<Readonly<Record<string, boolean>>>({});
    const markDirty = useCallback<MarkDirty>((key, dirty) => setDirtyBlocks((prev) => (prev[key] === dirty ? prev : { ...prev, [key]: dirty })), []);
    useReportManageDirty(Object.values(dirtyBlocks).some(Boolean));

    // Not known until the record is read: your own record leaves some staff nothing here. A mount that asked the verdict
    // itself (the record page, before this code was here) says it, and this panel says nothing (`reportsEmpty`).
    useReportManageEmpty(reportsEmpty ? (record ? !anyBlock : null) : undefined);

    if (!opened) return null;
    if (!record || !subject) return <ManageLoading />;
    if (!anyBlock) return null;

    const fail = (title: string) => (e: unknown) => addToast(title, null, '', { variant: 'error', description: e instanceof Error && e.message ? e.message : 'Try again.' });
    const thenOpen = (open: (u: User) => void) => () => { if (detail) open(detail); };

    const clearProfileField = async (field: 'callsign' | 'intro' | 'week_note', noun: string) => {
        const ok = await confirm({ title: `Remove their ${noun}?`, message: 'They will be told who removed it.', confirmText: 'Remove', variant: 'danger' });
        if (!ok) return;
        try {
            await rpcAction('personnel:clear_profile_field', { targetUserId: subject.id, field });
            retry();
        } catch (e) { fail('Not removed')(e); }
    };

    const clearTheirDuty = async () => {
        const ok = await confirm({ title: 'Clear their duty?', message: `${subject.name} will be taken off duty and told.`, confirmText: 'Clear duty' });
        if (!ok) return;
        try { await (await clearDuty(subject.id))?.board; } catch (e) { fail('Duty was not cleared')(e); }
    };

    const signOutEverywhere = async () => {
        const ok = await confirm({ title: 'Sign them out everywhere?', message: SIGN_OUT_CONSEQUENCE, confirmText: 'Sign out everywhere', variant: 'danger' });
        if (!ok) return;
        try {
            await rpcAction('admin:revoke_user_sessions', { targetUserId: subject.id });
            addToast('Signed out everywhere', null, '', { variant: 'success' });
        } catch (e) { fail('Not signed out')(e); }
    };

    // The role write alone — the same path as the roster's bulk demote, so "rank, unit and records stay" is what
    // happens (the Standing block's role picker clears the standing as well; this act does not).
    const demoteToClient = async () => {
        const ok = await confirm({ title: `Demote ${subject.name} to client?`, message: DEMOTE_CONSEQUENCE, confirmText: 'Demote to client', variant: 'danger' });
        if (!ok) return;
        setDemoting(true);
        try {
            const res = await rpcAction('admin:bulk_demote_to_client', { targetUserIds: [subject.id] }) as { updated?: number } | null;
            if (res?.updated !== 1) {
                // Skipped: most often another officer made them a client a moment ago, so "still on their set" could be
                // untrue. Say only what is known, and read the record again so the page shows where they are now.
                addToast('Not demoted', null, '', { variant: 'error', description: `Nothing changed for ${subject.name}. Their record has been read again.` });
                retry();
                return;
            }
            addToast('Demoted to client', null, '', { variant: 'success', description: `${subject.name} is a client now.` });
            if (onDemoted) onDemoted(subject.id);
            else retry();
        } catch (e) {
            addToast('Not demoted', null, '', { variant: 'error', description: refusalWords(e, 'Try again.') });
        } finally {
            setDemoting(false);
        }
    };

    // Asked first (the consequence is read before it lands), then painted: the award leaves its list at once, the write goes,
    // and the record and the roster are read again (forced) with nothing waiting on them. A refusal puts the row back with
    // the server's words in it.
    const revoke = async (kind: 'certification' | 'commendation', id: number, name: string) => {
        const ok = await confirm({ title: `Revoke ${name}?`, message: kind === 'certification' ? CERTIFICATION_REVOKE_MESSAGE : COMMENDATION_REVOKE_MESSAGE, confirmText: 'Revoke', variant: 'danger' });
        if (!ok) return;
        void awardActs.act({
            key: awardKey(kind, id),
            paint: 'revoked',
            action: kind === 'certification' ? 'admin:revoke_certification' : 'admin:revoke_commendation',
            payload: kind === 'certification' ? { targetUserId: subject.id, certificationId: id } : { awardedCommendationId: id },
            reconcile: () => {
                retry();
                // The roster's forced read (DataContext's refreshMainState).
                void refreshRoster();
            },
        });
    };

    // withdrawn, never deleted. A judgment's entry is refused in words (only its appeal withdraws it).
    const withdrawConduct = async (entryId: number) => {
        const ok = await confirm({ title: 'Withdraw this conduct entry?', message: 'It comes off their record. Their history shows you withdrew it.', confirmText: 'Withdraw', variant: 'danger' });
        if (!ok) return;
        try {
            await rpcAction('admin:withdraw_conduct_entry', { entryId });
            retry();
        } catch (e) { fail('Not withdrawn')(e); }
    };

    // A block that needs the member's details waits for them in its own place. A failed read is said where it leaves a
    // block standing (Awards, Conduct), and once above for the blocks it leaves out (Standing, Clearance, notes).
    const waiting = !detail && !detailFailed;
    let order = 0;
    const next = () => order++;

    const standingStack: ReactNode[] = [];
    if (canStanding && (detail || waiting)) {
        standingStack.push(detail ? (
            <StandingBlock
                key="standing"
                enterIndex={next()}
                user={detail}
                canRank={canRank}
                canRole={canRole}
                clientRoleId={orgMeta?.clientRoleId ?? null}
                roles={roles} ranks={ranks} units={units} positions={hrPositions}
                onDirty={markDirty}
                onSave={async (patch) => {
                    await updateUserRecord(subject.id, patch);
                    // The record reads again, and the detail with it (useStaffDetail's version).
                    retry();
                }}
            />
        ) : <PendingBlock key="standing" title="Standing" enterIndex={next()} />);
    }
    if (canClearance && (detail || waiting)) {
        standingStack.push(detail ? (
            <ClearanceBlock
                key="clearance"
                enterIndex={next()}
                user={detail}
                isClient={isClientTier(detail, orgMeta)}
                levels={securityClearances}
                markers={limitingMarkers}
                onDirty={markDirty}
                onSave={async (levelId, markerIds, reason) => {
                    await updateUserClearance(subject.id, levelId, markerIds, reason);
                    retry();
                }}
                owed={record?.owedClearance}
                onSetOwed={async (levelId) => {
                    const answer = await rpcAction(OWED_CLEARANCE_ACTION, { targetUserId: subject.id, levelId });
                    const wrote = (answerDataOf(answer) as { wrote?: unknown } | null)?.wrote === 'held' ? 'held' : 'set';
                    requestInboxRefresh();
                    void refreshRoster();
                    retry();
                    return wrote;
                }}
            />
        ) : <PendingBlock key="clearance" title="Clearance" enterIndex={next()} />);
    }
    if (canOfficeGrants) {
        standingStack.push(<OfficeGrantsManageBlock key="office-grants" memberId={subject.id} memberName={subject.name} timeZone={fmt.prefs.timezone} enterIndex={next()} alone={!anyOtherBlock} />);
    }

    const awardsStack: ReactNode[] = [];
    if (canAwards) {
        const mayAward = canAwardCert || canAwardComm;
        const awarding = mayAward && detail;
        const standing = <R extends { id: number }>(kind: 'certification' | 'commendation', rows: readonly R[]) => rows.filter((r) => !awardActs.pending.has(awardKey(kind, r.id)));
        const certs = canRevokeCert ? standing('certification', record.certifications) : [];
        const comms = canRevokeComm ? standing('commendation', record.commendations) : [];
        const revokable = certs.length > 0 || comms.length > 0;
        awardsStack.push(
            <ManageBlock key="awards" title="Awards" enterIndex={next()}>
                {mayAward && waiting && <div aria-hidden="true" className="h-9 rounded-lg bg-well animate-pulse" />}
                {mayAward && detailFailed && <DetailFailed onRetry={reload} />}
                {awarding && (
                    <div className={BLOCK_BUTTONS}>
                        {canAwardCert && <span className="contents" {...dialogIntent('award-cert')}><ManageButton icon="fa-certificate" onClick={thenOpen(openAwardSingleCertModal)}>Award certification</ManageButton></span>}
                        {canAwardComm && <span className="contents" {...dialogIntent('award-commend')}><ManageButton icon="fa-medal" onClick={thenOpen(openAwardSingleCommendModal)}>Award commendation</ManageButton></span>}
                    </div>
                )}
                {certs.length > 0 && (
                    <RevokeList title="Certifications" rows={certs} refusalOf={(id) => awardActs.refusals.get(awardKey('certification', id))} onRevoke={(id, name) => { void revoke('certification', id, name); }} />
                )}
                {comms.length > 0 && (
                    <RevokeList title="Commendations" rows={comms} refusalOf={(id) => awardActs.refusals.get(awardKey('commendation', id))} onRevoke={(id, name) => { void revoke('commendation', id, name); }} />
                )}
                {!mayAward && !revokable && <p className="text-[12.5px] text-mute">Nothing to revoke.</p>}
            </ManageBlock>,
        );
    }

    const conduct = record.conduct ?? [];
    // "Nothing on record." only for a list the record carried (absent is not read, never empty).
    const conductEmpty = Array.isArray(record.conduct) && record.conduct.length === 0;
    const dutyStack: ReactNode[] = [];
    if (canConduct) {
        dutyStack.push(
            <ManageBlock key="conduct" title="Conduct" enterIndex={next()}>
                {detail && <span className="contents" {...dialogIntent('conduct')}><ManageButton icon="fa-plus" onClick={thenOpen(openAddConductEntryModal)}>Add conduct entry</ManageButton></span>}
                {detailFailed && <DetailFailed onRetry={reload} />}
                {conductEmpty && <p className="text-[12.5px] text-mute">Nothing on record.</p>}
                {conduct.length > 0 && (
                    <ul className={BLOCK_LIST}>
                        {conduct.map((c) => (
                            <li key={c.id} className="flex items-center justify-between gap-2 text-[12.5px] text-ink-2 min-w-0" data-conduct-entry={c.id}>
                                <span className="min-w-0 truncate">{`${c.type} · ${c.reason}`}</span>
                                {c.judgment ? (
                                    // A judgment's entry is withdrawn only by a successful appeal; no withdraw is offered.
                                    <span className="shrink-0 font-mono text-[10.5px] uppercase tracking-[0.1em] text-faint" data-testid="conduct-judgment-entry">{JUDGMENT_ENTRY_WORDS}</span>
                                ) : canWithdrawConduct && (
                                    <button type="button" onClick={() => { void withdrawConduct(c.id); }} aria-label={`Withdraw conduct entry: ${c.type}`} className="shrink-0 size-8 max-lg:size-11 rounded-md text-dim hover:text-risk hover:bg-risk/10 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line">
                                        <i className="fa-solid fa-rotate-left text-[11px]" aria-hidden="true" />
                                    </button>
                                )}
                            </li>
                        ))}
                    </ul>
                )}
                {!canWithdrawConduct && conduct.some((c) => !c.judgment) && <p className="text-[12.5px] text-mute" data-testid="conduct-own">{OWN_RECORD_WORDS.conduct}</p>}
            </ManageBlock>,
        );
    }
    if (canDuty) {
        dutyStack.push(
            <ManageBlock key="duty" title="Duty" enterIndex={next()}>
                <ManageButton icon="fa-power-off" onClick={() => { void clearTheirDuty(); }}>Clear duty</ManageButton>
                {/* What the act ends, in the header's words: the shift's state, its capability, its end. */}
                {shift && <p className="px-2.5 text-[12px] leading-[1.5] text-mute" data-testid="manage-duty-line">{dutyLine(shift, now, fmt.prefs)}</p>}
            </ManageBlock>,
        );
    }
    if (showProfile) {
        dutyStack.push(
            <ManageBlock key="profile" title="Profile" enterIndex={next()}>
                {profileUnavailable ? (
                    <ReadFailed words={UNAVAILABLE_LINE} onRetry={retry} />
                ) : (
                    <div className={BLOCK_BUTTONS}>
                        {profileFields.map((f) => (
                            <ManageButton key={f.field} icon="fa-eraser" onClick={() => { void clearProfileField(f.field, f.noun); }}>{f.label}</ManageButton>
                        ))}
                    </div>
                )}
            </ManageBlock>,
        );
    }
    if (canMoney || canKit) {
        dutyStack.push(
            <ManageBlock key="money" title="Money and kit" enterIndex={next()}>
                <div className={BLOCK_BUTTONS}>
                    {canMoney && <ManageButton icon="fa-wallet" onClick={() => openFinances('member', null, subject.id)}>Their money</ManageButton>}
                    {canKit && <ManageButton icon="fa-id-card-clip" onClick={() => openQuartermaster('quartermaster-record', { holder: subject.id })}>Their kit</ManageButton>}
                </div>
            </ManageBlock>,
        );
    }
    if (canCasework) {
        dutyStack.push(
            <CaseworkBlock
                key="casework"
                memberId={subject.id}
                members={caseMembers}
                levels={securityClearances}
                prefs={fmt.prefs}
                enterIndex={next()}
                mayOpenCase
                onOpenCase={(caseId) => openPeopleOps(null, { caseId })}
            />,
        );
    }
    if (canTransfer) {
        dutyStack.push(
            <ProposeTransferBlock key="transfer" memberId={subject.id} memberName={subject.name} currentUnitId={subject.unit?.id ?? null} units={units} enterIndex={next()} />,
        );
    }
    if (canOnboard) {
        dutyStack.push(<StartOnboardingBlock key="onboarding" memberId={subject.id} memberName={subject.name} enterIndex={next()} onDone={retry} />);
    }

    const stacks = [
        { name: 'standing', blocks: standingStack },
        { name: 'awards', blocks: awardsStack },
        { name: 'duty', blocks: dutyStack },
    ].filter((s) => s.blocks.length > 0);

    // The same three tracks whatever is drawn: three across a wide record, two on a middling one, one on a phone, so a
    // block is as wide for a viewer with two stacks as for one with three. With three on a middling record, Standing
    // and Clearance sit beside Awards and the last stack runs under both, two blocks to a row.
    const grid = stacks.length > 0 ? (
        <div className="grid grid-cols-1 @2xl/record:grid-cols-2 @5xl/record:grid-cols-3 gap-[14px] items-start" data-manage-grid={String(stacks.length)}>
            {stacks.map((s, i) => <Stack key={s.name} name={s.name} spread={stacks.length === 3 && i === 2}>{s.blocks}</Stack>)}
        </div>
    ) : null;

    const notesShown = canPersonnelNotes || canAdminNotes;
    const acts = [canSessions, canDemote, canBan, canDeparture].filter(Boolean).length;
    // The blocks a failed read leaves out are named once, above; Awards and Conduct say it in their own place.
    const detailLeftOut = detailFailed && (canStanding || canClearance || notesShown);
    return (
        <div className="flex flex-col gap-[14px] min-w-0" data-manage="">
            {/* The platform's ban, read-only, for the org's ban desk; nothing drawn while it is not one. */}
            {canBan && <PlatformBanMarkerBlock memberId={subject.id} prefs={fmt.prefs} />}
            {detailLeftOut && <DetailFailed onRetry={reload} />}
            {grid}
            {notesShown && (detail ? (
                <NotesBlock
                    enterIndex={next()}
                    user={detail}
                    canPersonnel={canPersonnelNotes}
                    canAdmin={canAdminNotes}
                    onDirty={markDirty}
                    onSave={async (patch) => {
                        await updateUserRecord(subject.id, patch);
                        reload();
                    }}
                />
            ) : waiting ? <PendingBlock title="Staff notes" enterIndex={next()} /> : null)}
            {acts > 0 && (
                <ManageBlock title="Consequences" tone="danger" testId="consequences" enterIndex={next()}>
                    <div className={cx('grid gap-3', ACT_COLS[acts])}>
                        {canSessions && (
                            <div className={ACT_CELL}>
                                <ManageButton icon="fa-right-from-bracket" tone="danger" onClick={() => { void signOutEverywhere(); }}>Sign out everywhere</ManageButton>
                                <p className="px-2.5 text-[12px] leading-[1.5] text-mute">{SIGN_OUT_CONSEQUENCE}</p>
                            </div>
                        )}
                        {canDemote && (
                            <div className={ACT_CELL}>
                                <ManageButton icon="fa-arrow-down" tone="danger" busy={demoting} onClick={() => { void demoteToClient(); }}>Demote to client</ManageButton>
                                <p className="px-2.5 text-[12px] leading-[1.5] text-mute">{DEMOTE_CONSEQUENCE}</p>
                            </div>
                        )}
                        {canBan && (
                            <div className={ACT_CELL}>
                                <ManageButton icon="fa-user-slash" tone="danger" onClick={() => setBanning(true)}>Ban from this org</ManageButton>
                                <p className="px-2.5 text-[12px] leading-[1.5] text-mute">{BAN_CONSEQUENCE}</p>
                            </div>
                        )}
                        {canDeparture && (
                            <div className={ACT_CELL}>
                                <ManageButton icon="fa-door-open" tone="danger" onClick={() => setDeparting(true)}>Record a departure</ManageButton>
                                <p className="px-2.5 text-[12px] leading-[1.5] text-mute">{DEPARTURE_CONSEQUENCE}</p>
                            </div>
                        )}
                    </div>
                </ManageBlock>
            )}
            {departing && (
                <DepartureDialog
                    memberId={subject.id}
                    memberName={subject.name}
                    onClose={() => setDeparting(false)}
                    onDone={() => {
                        setDeparting(false);
                        addToast('Departure recorded', null, '', { variant: 'success', description: `${subject.name} has left the org. Their record stays.` });
                        // A departed member's record is one 404 to every reader: reading it again closes it.
                        retry();
                    }}
                />
            )}
            {banning && (
                <Modal open onClose={() => setBanning(false)} title={`Ban ${subject.name}`} size="standard" tone="danger" persistent dirty={banHeld.dirty} confirmDiscard={banDiscardQuestion}>
                    <HeldInputContext value={banHeld.report}>
                    <BanPanel
                        target={{ id: subject.id, name: subject.name, rsiHandle: subject.rsiHandle }}
                        onCancel={() => setBanning(false)}
                        onDone={() => {
                            setBanning(false);
                            addToast('Ban placed', null, '', { variant: 'success', description: `${subject.name} is locked out.` });
                            retry();
                        }}
                    />
                    </HeldInputContext>
                </Modal>
            )}
        </div>
    );
}

/** The overlay key of one award's revoke. */
const awardKey = (kind: 'certification' | 'commendation', id: number): string => `${kind}:${id}`;

function RevokeList({ title, rows, refusalOf, onRevoke }: {
    title: string;
    rows: PersonnelRecord['certifications'] | PersonnelRecord['commendations'];
    /** The server's words for a revoke it refused, shown in the row it left and came back to. */
    refusalOf: (id: number) => string | undefined;
    onRevoke: (id: number, name: string) => void;
}) {
    return (
        <div className="mt-1">
            <MonoLabel size="xs" tone="faint" as="p" className="mb-1">{title}</MonoLabel>
            <ul className={BLOCK_LIST}>
                {rows.map((r) => (
                    <li key={`${r.id}-${r.awardedAt}`} className="flex items-center justify-between gap-x-2 flex-wrap text-[12.5px] text-ink-2 min-w-0">
                        <span className="min-w-0 flex-1 truncate">{r.name}</span>
                        <button type="button" onClick={() => onRevoke(r.id, r.name)} aria-label={`Revoke ${r.name}`} className="shrink-0 size-8 max-lg:size-11 rounded-md text-dim hover:text-risk hover:bg-risk/10 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line">
                            <i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />
                        </button>
                        {refusalOf(r.id) && <p role="alert" className="basis-full text-[12px] text-risk">{refusalOf(r.id)}</p>}
                    </li>
                ))}
            </ul>
        </div>
    );
}

interface StandingBlockProps {
    user: User;
    /** Off on the viewer's own record, unless they are an admin (manageVerdict.ts). */
    canRank: boolean;
    canRole: boolean;
    clientRoleId: number | null;
    roles: { id: number; name: string }[];
    ranks: { id: number; name: string; sortOrder?: number }[];
    units: { id: number; name: string; sortOrder?: number }[];
    positions: { id: number; name: string }[];
    onSave: (patch: Record<string, unknown>) => Promise<void>;
    enterIndex?: number;
    onDirty?: MarkDirty;
}

/**
 * Rank, unit, positions, tenure start (admin:user:update) and, with admin:user:update_role, the role. Sends only what changed.
 * A rank change asks why: required from one rank to another, optional for a first rank or none, at most RANK_REASON_MAX
 * characters, refused here in the server's own words before anything is sent.
 */
function StandingBlock({ user, canRank, canRole, clientRoleId, roles, ranks, units, positions, onSave, enterIndex, onDirty }: StandingBlockProps) {
    const { addToast } = useNotification();
    const initial = useMemo(() => ({
        roleId: String(user.roleId),
        rankId: idOf(user.rank),
        unitId: idOf(user.unit),
        // Every position held, as a set (ids ascending, comma-joined) so "changed" is a string compare.
        positions: idSetOf((user.positions ?? []).map((p) => p.id)),
        tenure: toDateInput(user.tenureStartDate),
    }), [user]);
    const [form, setForm] = useState(initial);
    const [seen, setSeen] = useState(initial);
    if (seen !== initial) {
        // Each field follows ITS OWN saved value (as the Settings cards do): a field whose saved value
        // moved takes it; every other field keeps its draft. A save in another block re-reads the
        // member, and that must never wipe a half-edited standing here.
        const moved = (Object.keys(initial) as (keyof typeof initial)[]).filter((k) => initial[k] !== seen[k]);
        setSeen(initial);
        if (moved.length > 0) {
            setForm((f) => {
                const next = { ...f };
                for (const k of moved) next[k] = initial[k];
                return next;
            });
        }
    }
    const [saving, setSaving] = useState(false);
    const [rankReason, setRankReason] = useState('');
    const [reasonError, setReasonError] = useState<string | null>(null);

    const byOrder = <T extends { name: string; sortOrder?: number }>(list: T[]) => [...list].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name));
    const dirty = (Object.keys(form) as (keyof typeof form)[]).some((k) => form[k] !== initial[k]);
    useDirtyMark(onDirty, 'standing', dirty);
    const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLSelectElement | HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
    const num = (v: string) => (v ? Number(v) : null);
    const heldIds = idsOfSet(form.positions);
    const nameOf = (id: number) => positions.find((p) => p.id === id)?.name ?? user.positions?.find((p) => p.id === id)?.name ?? 'Unknown';
    const held = heldIds.map((id) => ({ id, name: nameOf(id) })).sort((a, b) => a.name.localeCompare(b.name));
    const addable = positions.filter((p) => !heldIds.includes(p.id)).sort((a, b) => a.name.localeCompare(b.name));
    const setPositions = (ids: number[]) => setForm((f) => ({ ...f, positions: idSetOf(ids) }));
    const selectingClient = clientRoleId !== null && form.roleId === String(clientRoleId);
    // The reason is asked while the rank select moves (never on the move to Client, which clears the rank on its own).
    const rankMoves = !selectingClient && form.rankId !== initial.rankId;
    const reasonRequired = rankMoves && initial.rankId !== '' && form.rankId !== '';

    const save = async () => {
        const patch: Record<string, unknown> = {};
        if (canRole && form.roleId !== initial.roleId) patch.roleId = Number(form.roleId);
        const wasClient = clientRoleId !== null && initial.roleId === String(clientRoleId);
        if (selectingClient && !wasClient) {
            // Demoting to Client clears the member's standing (a Client holds no rank or seat).
            Object.assign(patch, { rankId: null, unitId: null, positionIds: [] });
        } else if (!selectingClient) {
            if (rankMoves) {
                const r = rankReasonOf(rankReason);
                if (r.ok) patch.rankReason = r.reason;
                else if (r.why === 'long' || reasonRequired) {
                    setReasonError(r.why === 'long' ? RANK_REASON_LONG_WORDS : RANK_REASON_MISSING_WORDS);
                    return;
                }
                patch.rankId = num(form.rankId);
            }
            if (form.unitId !== initial.unitId) patch.unitId = num(form.unitId);
            if (form.positions !== initial.positions) patch.positionIds = idsOfSet(form.positions);
        }
        if (form.tenure !== initial.tenure) patch.tenureStartDate = form.tenure || null;
        if (Object.keys(patch).length === 0) return;
        setReasonError(null);
        setSaving(true);
        try {
            await onSave(patch);
            if (patch.rankId !== undefined) setRankReason('');
            addToast('Saved', null, '', { variant: 'success' });
        } catch (e) {
            const msg = e instanceof Error ? e.message : '';
            if (msg === RANK_REASON_MISSING_WORDS || msg === RANK_REASON_LONG_WORDS) {
                setReasonError(msg);
            } else {
                addToast('Not saved', null, '', { variant: 'error', description: msg || 'Try again.' });
            }
        } finally {
            setSaving(false);
        }
    };

    return (
        <ManageBlock title="Standing" enterIndex={enterIndex}>
            {/* Paired in a column of three (Rank beside Unit; Role, Positions and Tenure across), one under another on a
                phone, three across when the block spans the tab. */}
            <div className="grid gap-2 @2xs/block:grid-cols-2 @3xl/block:grid-cols-3">
            {canRole && (
                <Field label="Role" className="@2xs/block:col-span-2 @3xl/block:col-span-1">
                    <Select value={form.roleId} onChange={set('roleId')}>
                        {[...roles].sort((a, b) => a.name.localeCompare(b.name)).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </Select>
                </Field>
            )}
            {canRank && (
                <Field label="Rank">
                    <Select value={form.rankId} onChange={(e) => { set('rankId')(e); setReasonError(null); }}>
                        <option value="">No rank</option>
                        {byOrder(ranks).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </Select>
                </Field>
            )}
            <Field label="Unit">
                <Select value={form.unitId} onChange={set('unitId')}>
                    <option value="">No unit</option>
                    {byOrder(units).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </Select>
            </Field>
            {rankMoves && (
                <Field
                    label="Reason for the rank change"
                    required={reasonRequired}
                    hint={RANK_REASON_READERS}
                    error={reasonError ?? undefined}
                    aside={(
                        <span className="font-mono tabular-nums" data-testid="rank-reason-count">
                            {`${rankReason.length} / ${RANK_REASON_MAX}`}
                        </span>
                    )}
                    className="@2xs/block:col-span-2 @3xl/block:col-span-3"
                >
                    <TextArea
                        rows={2}
                        maxLength={RANK_REASON_MAX}
                        value={rankReason}
                        onChange={(e) => { setRankReason(e.target.value); setReasonError(null); }}
                        className="min-h-[64px]"
                    />
                </Field>
            )}
            {/* Any number of positions, most members none. Each held one can be removed; the list adds one at a time. */}
            <Field label="Positions" className="@2xs/block:col-span-2 @3xl/block:col-span-3">
                <div className="flex flex-col gap-1.5">
                    {held.length > 0 && (
                        <ul className={BLOCK_LIST} data-testid="manage-positions">
                            {held.map((p) => (
                                <li key={p.id} className="flex items-center justify-between gap-2 text-[12.5px] text-ink-2 min-w-0">
                                    <span className="min-w-0 truncate">{p.name}</span>
                                    <button type="button" onClick={() => setPositions(heldIds.filter((id) => id !== p.id))} aria-label={`Remove ${p.name}`} className="shrink-0 size-8 max-lg:size-11 rounded-md text-dim hover:text-risk hover:bg-risk/10 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line">
                                        <i className="fa-solid fa-xmark text-[11px]" aria-hidden="true" />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                    {addable.length > 0 && (
                        <Select value="" onChange={(e) => { if (e.target.value) setPositions([...heldIds, Number(e.target.value)]); }}>
                            <option value="">{held.length === 0 ? 'None. Add a position' : 'Add a position'}</option>
                            {addable.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                        </Select>
                    )}
                </div>
            </Field>
            <Field label="Tenure start" hint="Blank uses the day they joined." className="@2xs/block:col-span-2 @3xl/block:col-span-1">
                <TextInput type="date" value={form.tenure} onChange={set('tenure')} />
            </Field>
            </div>
            {dirty && (
                <ActionButton variant="primary" size="sm" loading={saving} onClick={() => { void save(); }} className="self-start">Save</ActionButton>
            )}
        </ManageBlock>
    );
}

/**
 * Clearance level and limiting markers (admin:user:manage_clearance) — the audited path, never admin:update_user. The level
 * goes with a save only when it was changed or a reason was given: the select shows the level the member READS, which for a
 * lapsed clearance is not the one stored, so it is never sent back unasked. A Client (by the system Client ROLE ID) is
 * offered no level at 4 or above but the one they hold (the server refuses that grant in CLIENT_CLEARANCE_WORDS, which the
 * field says).
 */
function ClearanceBlock({ user, isClient, levels, markers, onSave, owed, onSetOwed, enterIndex, onDirty }: {
    user: User;
    isClient: boolean;
    levels: { id: number; level: number; name: string }[];
    markers: { id: number; code: string; name: string; description?: string }[];
    onSave: (levelId: number | null | undefined, markerIds: number[], reason?: string) => Promise<void>;
    /** An owed clearance grant (the record's `owedClearance`) and its Set; absent: nothing is owed. */
    owed?: PersonnelRecord['owedClearance'];
    onSetOwed?: (levelId: number) => Promise<'set' | 'held'>;
    enterIndex?: number;
    onDirty?: MarkDirty;
}) {
    const { addToast } = useNotification();
    const initialLevel = idOf(user.clearanceLevel);
    const initialMarkers = useMemo(() => (user.limitingMarkers ?? []).map((m) => m.id).sort((a, b) => a - b).join(','), [user.limitingMarkers]);
    const [level, setLevel] = useState(initialLevel);
    const [picked, setPicked] = useState<Set<number>>(() => new Set((user.limitingMarkers ?? []).map((m) => m.id)));
    // The level and the markers each follow their OWN saved value, never the member object: a save
    // in another block re-reads the member and must not wipe a clearance draft.
    const [seenLevel, setSeenLevel] = useState(initialLevel);
    if (seenLevel !== initialLevel) {
        setSeenLevel(initialLevel);
        setLevel(initialLevel);
    }
    const [seenMarkers, setSeenMarkers] = useState(initialMarkers);
    if (seenMarkers !== initialMarkers) {
        setSeenMarkers(initialMarkers);
        setPicked(new Set(initialMarkers === '' ? [] : initialMarkers.split(',').map(Number)));
    }
    const [reason, setReason] = useState('');
    const [saving, setSaving] = useState(false);
    const pickedKey = [...picked].sort((a, b) => a - b).join(',');
    const why = reason.trim();
    const dirty = level !== initialLevel || pickedKey !== initialMarkers || why !== '';
    useDirtyMark(onDirty, 'clearance', dirty);

    const toggle = (id: number) => setPicked((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });

    const save = async () => {
        setSaving(true);
        try {
            const sendLevel = level !== initialLevel || why !== '';
            await onSave(sendLevel ? (level ? Number(level) : null) : undefined, [...picked], why || undefined);
            setReason('');
            addToast('Saved', null, '', { variant: 'success' });
        } catch (e) {
            addToast('Not saved', null, '', { variant: 'error', description: e instanceof Error && e.message ? e.message : 'Try again.' });
        } finally {
            setSaving(false);
        }
    };

    return (
        <ManageBlock title="Clearance" enterIndex={enterIndex}>
            {owed && onSetOwed && <OwedClearanceLine owed={owed} onSet={onSetOwed} />}
            <div className="grid gap-2 @xl/block:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] @xl/block:gap-x-6">
            <Field label="Level" hint={isClient ? CLIENT_CLEARANCE_WORDS : undefined}>
                <Select value={level} onChange={(e) => setLevel(e.target.value)}>
                    <option value="">No clearance</option>
                    {[...levels].filter((c) => !isClient || c.level < CLEARANCE_REVIEWED_LEVEL || String(c.id) === initialLevel)
                        .sort((a, b) => a.level - b.level).map((c) => <option key={c.id} value={c.id}>{`L${c.level} · ${c.name}`}</option>)}
                </Select>
            </Field>
            <Field label="Reason">
                <TextInput value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
            </Field>
            {markers.length > 0 && (
                <fieldset className="min-w-0">
                    <legend className="mb-1.5"><MonoLabel size="xs" tone="dim">Limiting markers</MonoLabel></legend>
                    <div className="flex flex-wrap gap-1.5">
                        {markers.map((m) => {
                            const on = picked.has(m.id);
                            return (
                                <button
                                    key={m.id}
                                    type="button"
                                    aria-pressed={on}
                                    title={m.description || m.name}
                                    onClick={() => toggle(m.id)}
                                    className={`min-h-8 rounded-md border px-2 font-mono text-[11px] uppercase outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line ${on ? 'border-warn/40 bg-warn/10 text-warn' : 'border-line bg-well text-mute hover:text-ink'}`}
                                >
                                    {m.code}
                                </button>
                            );
                        })}
                    </div>
                </fieldset>
            )}
            </div>
            {dirty && <ActionButton variant="primary" size="sm" loading={saving} onClick={() => { void save(); }} className="self-start">Save</ActionButton>}
        </ManageBlock>
    );
}

/** An owed clearance grant's Set (lib/db/users.ts writeOwedClearance): the member and the level the line showed. */
const OWED_CLEARANCE_ACTION = 'admin:write_owed_clearance';

/** The owed grant's line on the record. The level alone: never the vetting's reasons. */
const OWED_CLEARANCE_RECORD_WORDS = Object.freeze({
    unknown: "A vetting was granted, but its level couldn't be found. Set it here.",
    unread: "Couldn't check for an owed clearance.",
    above: 'It is above your own clearance, so you cannot set it.',
});

/**
 * The clearance a granted vetting owes (the writer the `clearance_grant` row sends here sees the level and sets it). Set
 * clearance sends exactly that level (admin:write_owed_clearance); a member who already holds it is said so, and Close closes
 * the owed row. A level above the viewer's own clearance (the clamp would refuse it) offers no act and says so; a level that
 * could not be found asks for it to be set here by hand.
 */
function OwedClearanceLine({ owed, onSet }: { owed: NonNullable<PersonnelRecord['owedClearance']>; onSet: (levelId: number) => Promise<'set' | 'held'> }) {
    const { addToast } = useNotification();
    const [sending, setSending] = useState(false);
    if (owed.state === 'unavailable') {
        return <p className="text-[12px] leading-[1.5] text-mute" data-owed-clearance="unavailable">{OWED_CLEARANCE_RECORD_WORDS.unread}</p>;
    }
    const g = owed.data;
    const line = g.level === null ? OWED_CLEARANCE_RECORD_WORDS.unknown
        : `${g.held ? `They already hold ${g.level.name}.` : `Their vetting granted ${g.level.name}.`}${g.mayGrant ? '' : ` ${OWED_CLEARANCE_RECORD_WORDS.above}`}`;
    const set = async (levelId: number) => {
        setSending(true);
        try {
            const wrote = await onSet(levelId);
            addToast(wrote === 'held' ? 'Closed. They already hold it.' : 'Clearance set.', null, '', { variant: 'success' });
        } catch (e) {
            addToast('Not set', null, '', { variant: 'error', description: refusalWords(e, 'Try again.') });
        } finally {
            setSending(false);
        }
    };
    return (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5" data-owed-clearance="">
            <MonoLabel size="xs" tone="info">Owed</MonoLabel>
            <p className="min-w-0 flex-1 basis-48 text-[12.5px] text-ink-2" data-owed-clearance-line="">{line}</p>
            {g.level !== null && g.mayGrant && (
                <ActionButton size="sm" variant="primary" loading={sending} disabled={sending} onClick={() => { if (g.level) void set(g.level.id); }}
                    data-owed-clearance-act={g.held ? 'close' : 'set'}>
                    {g.held ? 'Close' : 'Set clearance'}
                </ActionButton>
            )}
        </div>
    );
}

/**
 * Staff notes. Personnel notes also show on the member's OWN record, never on anyone else's; admin notes are staff only and
 * never in the record body. Each note saves itself as it is typed, on its own and only when edited, so a viewer who may not
 * read one of them can never overwrite it with the blank the strip sent. One block across the tab, the two notes side by side
 * when it is wide enough, one under the other on a phone. Each box takes the Wiki's `[[` picker (WikiLinkTextArea, the doors
 * only with wiki:view and the Wiki on); the text it holds is the server's projection for this reader.
 */
function NotesBlock({ user, canPersonnel, canAdmin, onSave, enterIndex, onDirty }: {
    user: User;
    canPersonnel: boolean;
    canAdmin: boolean;
    onSave: (patch: { personnelNotes?: string; adminNotes?: string }) => Promise<void>;
    enterIndex?: number;
    onDirty?: MarkDirty;
}) {
    return (
        <ManageBlock title="Staff notes" enterIndex={enterIndex}>
            <div className={cx('grid gap-x-6 gap-y-3 items-start', canPersonnel && canAdmin && '@xl/block:grid-cols-2')}>
                {canPersonnel && (
                    <NoteField
                        note="personnel"
                        label="Personnel notes"
                        hint={PERSONNEL_NOTES_HINT}
                        memberId={user.id}
                        stored={user.personnelNotes ?? ''}
                        send={(text) => onSave({ personnelNotes: text })}
                        onDirty={onDirty}
                    />
                )}
                {canAdmin && (
                    <NoteField
                        note="admin"
                        label="Admin notes"
                        hint={ADMIN_NOTES_HINT}
                        memberId={user.id}
                        stored={user.adminNotes ?? ''}
                        send={(text) => onSave({ adminNotes: text })}
                        onDirty={onDirty}
                    />
                )}
            </div>
        </ManageBlock>
    );
}

/**
 * One staff note that saves itself: its own key only, one write per pause, the line under it saying where the save stands
 * (a refusal keeps the words, in the server's words, with Try again). Each note follows ITS OWN saved value: a new read
 * shows unless words typed here are not yet saved, so saving one note never wipes the other's draft. The member it is
 * typed for is the one it is written to (`record`): words waiting when the record moves on go to the member they were
 * typed against, never to the next.
 */
function NoteField({ note, label, hint, memberId, stored, send, onDirty }: {
    note: 'personnel' | 'admin';
    label: string;
    hint: string;
    memberId: number;
    stored: string;
    send: (text: string) => Promise<unknown>;
    onDirty?: MarkDirty;
}) {
    const save = useFieldSave<string>(send, { record: memberId });
    const [draft, setDraft] = useState<string | null>(null);
    const [seen, setSeen] = useState({ memberId, stored });
    if (seen.memberId !== memberId) {
        setSeen({ memberId, stored });
        setDraft(null);
    } else if (seen.stored !== stored) {
        setSeen({ memberId, stored });
        // The spaces and line breaks typed stay put when the read says the same words.
        if (!save.held && draft !== null && draft.trim() !== stored.trim()) setDraft(null);
    }
    useDirtyMark(onDirty, `notes-${note}`, save.held);
    const type = (next: string) => {
        setDraft(next);
        if (!save.held && next === stored) save.drop();
        else save.change(next);
    };
    return (
        <div className="flex flex-col gap-2 min-w-0" data-note={note}>
            <Field label={label} hint={hint}>
                <WikiLinkTextArea rows={4} value={draft ?? stored} onValueChange={type} onBlur={save.flush} />
            </Field>
            <SaveLine state={save.state} onRetry={save.retry} />
        </div>
    );
}
