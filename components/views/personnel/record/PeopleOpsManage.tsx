import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActionButton, Field, Modal, MonoLabel, Select, StatusChip, TextArea, useCursorPages } from '../../../shared/ui';
import CursorPager from '../../../shared/CursorPager';
import PageTop from '../../../shared/PageTop';
import { cursorPaged } from '../../../shared/recordPages';
import { useDiscardQuestion } from '../../../shared/useDiscardQuestion';
import { DEPARTURE_CONSEQUENCES } from '../../../../lib/departureWords';
import { DEPARTURE_REASON_MAX, TRANSFER_REASON_MAX } from '../../../../lib/peopleOps';
import type { CaseListRow } from '../../../../lib/peopleOpsReads';
import { formatUserDate, type FormatPrefs } from '../../../../lib/time';
import { answerDataOf } from '../../../../services/rpcAnswer';
import { caseKindWord, caseStageWords, tierWord } from '../../peopleOps/peopleOpsWords';
import { peopleOpsAct, readMemberCasework, readMemberPlatformBan, wordsOf, type PlatformBanMarker } from '../../peopleOps/peopleOpsClient';
import OpenCaseSheet from '../../peopleOps/casework/OpenCaseSheet';
import ManageBlock, { ManageButton } from './ManageBlock';
import { TRY_AGAIN, UNAVAILABLE_LINE } from './RecordSection';

/**
 * The People Ops blocks of another member's Manage tab, each on its own permission and hidden without it; Record a
 * departure, whose dialog lists what happens before the one confirm; the platform-ban marker (16g, `member_platform_ban`,
 * admin:user:ban), drawn only when the platform has banned them; and a unit lead's (or People Ops') Propose a transfer.
 */

export const CASEWORK_PAGE = 25;
/** Readable rows only: an empty list says what it knows, never "no cases". */
export const NO_READABLE_CASES = 'No cases about them that you can open.';

/** Casework: the cases about this member the viewer may read, newest first; each opens its file; Open a case. */
export function CaseworkBlock({ memberId, members, levels, prefs, enterIndex, onOpenCase, mayOpenCase }: {
    memberId: number;
    /** Who the Open a case sheet may name (the roster less the viewer and Clients). */
    members: React.ComponentProps<typeof OpenCaseSheet>['members'];
    /** The org's clearance levels: Open a case offers vetting with them. */
    levels?: React.ComponentProps<typeof OpenCaseSheet>['levels'];
    prefs: FormatPrefs;
    enterIndex?: number;
    onOpenCase: (caseId: string) => void;
    /** hr:recruiter: Open a case (conduct, or vetting with the levels). */
    mayOpenCase: boolean;
}) {
    // A new page of cases takes the focus at its top, and brings it into view (PageTop, the kit Pager's focusRef).
    const topRef = useRef<HTMLHeadingElement>(null);
    // The server's own pages: Older reads the page after the last case shown, Newer steps back.
    const pages = useCursorPages<CaseListRow, string>((cursor) => readMemberCasework(memberId, CASEWORK_PAGE, cursor), memberId);
    const [opening, setOpening] = useState(false);
    const rows = pages.rows;

    return (
        <ManageBlock title="Casework" enterIndex={enterIndex}>
            {mayOpenCase && <ManageButton icon="fa-folder-plus" onClick={() => setOpening(true)}>Open a case</ManageButton>}
            {pages.status === 'error' && (
                <p className="flex flex-wrap items-center gap-x-3 text-[12.5px] text-mute" role="status" data-testid="manage-casework-unread">
                    <span>{UNAVAILABLE_LINE}</span>
                    <ActionButton variant="link" size="sm" onClick={pages.retry}>{TRY_AGAIN}</ActionButton>
                </p>
            )}
            {pages.status === 'loading' && rows.length === 0 && <div aria-hidden="true" className="h-9 rounded-lg bg-well animate-pulse" />}
            {pages.status === 'ready' && rows.length === 0 && !pages.unsure && <p className="text-[12.5px] text-mute">{NO_READABLE_CASES}</p>}
            {rows.length > 0 && (
                // One item of the block's column: the page top adds no gap above the list.
                <div className="min-w-0">
                    <PageTop headRef={topRef} shown={cursorPaged(pages)} level={4}>{`Casework, page ${pages.page}`}</PageTop>
                    <ul key={pages.page} aria-label={`Casework, page ${pages.page}`} className="animate-rise flex flex-col gap-0.5" data-testid="manage-casework">
                        {rows.map((row) => (
                            <li key={row.id}>
                                <button
                                    type="button"
                                    onClick={() => onOpenCase(row.id)}
                                    className="w-full min-h-11 lg:min-h-9 flex items-center gap-2 rounded-lg px-2.5 text-left text-[12.5px] text-ink-2 hover:bg-ghost hover:text-ink outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                                >
                                    <span className="min-w-0 flex-1 truncate">{`${caseKindWord(row.kind)} · ${row.outcome && row.outcome !== 'on_hold' && row.outcome !== 'referred_command' ? 'Decided' : caseStageWords(row)}`}</span>
                                    <span className="font-mono text-[11px] text-faint tabular-nums">{formatUserDate(row.createdAt, prefs)}</span>
                                    <StatusChip word={tierWord(row.tier)} size="sm" />
                                </button>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            <CursorPager pages={pages} noun="cases" nounOne="case" label="Casework pages" focusRef={topRef} />
            {mayOpenCase && opening && (
                <OpenCaseSheet
                    open={opening}
                    onClose={() => setOpening(false)}
                    members={members}
                    levels={levels}
                    initialSubjectId={memberId}
                    onOpened={(caseId) => { setOpening(false); pages.reload(); if (caseId) onOpenCase(caseId); }}
                />
            )}
        </ManageBlock>
    );
}

/**
 * The org-side marker of a platform ban: read once Manage opens; drawn only when the platform has banned the member (a
 * failed read is said, never taken for "not banned"). Read-only: the org cannot lift or appeal it.
 */
export function PlatformBanMarkerBlock({ memberId, prefs }: { memberId: number; prefs: FormatPrefs }) {
    const [state, setState] = useState<{ status: 'loading' | 'ready' | 'error'; marker: PlatformBanMarker | null }>({ status: 'loading', marker: null });
    const [nonce, setNonce] = useState(0);
    useEffect(() => {
        let live = true;
        readMemberPlatformBan(memberId).then(
            (marker) => { if (live) setState({ status: 'ready', marker }); },
            () => { if (live) setState({ status: 'error', marker: null }); },
        );
        return () => { live = false; };
    }, [memberId, nonce]);
    if (state.status === 'loading') return null;
    if (state.status === 'error') {
        return (
            <p className="flex flex-wrap items-center gap-x-3 text-[12.5px] text-mute" role="status" data-testid="platform-ban-unread">
                <span>{"Couldn't check whether this server has banned them."}</span>
                <ActionButton variant="link" size="sm" onClick={() => { setState({ status: 'loading', marker: null }); setNonce((n) => n + 1); }}>{TRY_AGAIN}</ActionButton>
            </p>
        );
    }
    if (!state.marker?.banned) return null;
    const m = state.marker;
    return (
        <section className="rounded-[13px] border border-warn/40 bg-warn/5 px-4 py-3.5 flex flex-col gap-2 min-w-0" data-testid="platform-ban-marker">
            <div className="flex flex-wrap items-center gap-2">
                <i className="fa-solid fa-shield-halved text-warn text-[13px]" aria-hidden="true" />
                <span className="text-[13.5px] font-semibold text-ink">{m.bannedAt ? `Banned from this server · ${formatUserDate(m.bannedAt, prefs)}` : 'Banned from this server'}</span>
                <MonoLabel size="xs" tone="warn" className="ml-auto">Set in the database · read-only</MonoLabel>
            </div>
            {m.reason && <p className="text-[12.5px] text-ink-2"><span className="text-mute">Reason given: </span>{m.reason}</p>}
            <p className="text-[12px] text-mute">Not an org decision: this org cannot lift or appeal it. Their membership here is untouched; release their seats and duty yourself.</p>
        </section>
    );
}

/** Record a departure: what happens, listed before the one confirm; an optional staff-only reason. */
export function DepartureDialog({ memberId, memberName, onClose, onDone }: { memberId: number; memberName: string; onClose: () => void; onDone: () => void }) {
    const discardQuestion = useDiscardQuestion();
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    const submit = useCallback(async () => {
        if (busy || reason.trim().length > DEPARTURE_REASON_MAX) return;
        setBusy(true);
        setRefusal(null);
        try {
            await peopleOpsAct('personnel:record_departure', { memberId, ...(reason.trim() ? { reason: reason.trim() } : {}) });
            onDone();
        } catch (err) {
            setRefusal(wordsOf(err, "Couldn't record the departure. Try again."));
        } finally {
            setBusy(false);
        }
    }, [busy, reason, memberId, onDone]);
    return (
        <Modal
            open
            onClose={onClose}
            title={`Record ${memberName}'s departure`}
            dirty={reason !== ''}
            confirmDiscard={discardQuestion}
            consequence="They leave the organisation. Their record stays."
            size="standard"
            tone="danger"
            persistent
            onSubmit={() => { void submit(); }}
            data-testid="record-departure"
            footer={(
                <>
                    <ActionButton variant="ghost" onClick={onClose}>Cancel</ActionButton>
                    <ActionButton variant="danger" type="submit" loading={busy} data-testid="record-departure-confirm">Record the departure</ActionButton>
                </>
            )}
        >
            <div className="flex flex-col gap-4">
                <ul className="flex flex-col gap-1.5 rounded-[10px] border border-risk/30 bg-risk/5 px-3.5 py-3 text-[12.5px] leading-[1.5] text-ink-2" data-testid="departure-consequences">
                    {DEPARTURE_CONSEQUENCES.map((line) => (
                        <li key={line} className="flex gap-2"><i className="fa-solid fa-arrow-right mt-[5px] text-[9px] text-risk" aria-hidden="true" />{line}</li>
                    ))}
                </ul>
                <Field label="Reason" hint="Optional. Staff read it; it never shows on their record." aside={`${reason.length} / ${DEPARTURE_REASON_MAX}`}>
                    <TextArea rows={3} value={reason} maxLength={DEPARTURE_REASON_MAX} onChange={(e) => setReason(e.target.value)} />
                </Field>
                {refusal && <p role="alert" className="text-[12.5px] text-risk">{refusal}</p>}
            </div>
        </Modal>
    );
}

/**
 * Propose a transfer (the member's unit lead, or People Ops): goes to the units' leads and People Ops as a request. The one just
 * proposed here can be taken back (`hr:withdraw_transfer`, the opener's at any stage) while this block is on screen: its case id
 * is held in the block, never read again.
 */
export function ProposeTransferBlock({ memberId, memberName, currentUnitId, units, enterIndex }: {
    memberId: number;
    memberName: string;
    currentUnitId: number | null;
    units: readonly { id: number; name: string }[];
    enterIndex?: number;
}) {
    const discardQuestion = useDiscardQuestion();
    const [open, setOpen] = useState(false);
    const [unit, setUnit] = useState('');
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [refusal, setRefusal] = useState<string | null>(null);
    // The transfer proposed from here, for this member alone: its case id (when the answer carried one), and whether it was taken back.
    const [sent, setSent] = useState<{ memberId: number; caseId: string | null; withdrawn: boolean } | null>(null);
    const [withdrawing, setWithdrawing] = useState(false);
    const [withdrawRefusal, setWithdrawRefusal] = useState<string | null>(null);
    const own = sent !== null && sent.memberId === memberId ? sent : null;
    const proposed = own !== null && !own.withdrawn ? own : null;
    const choices = units.filter((u) => u.id !== currentUnitId).sort((a, b) => a.name.localeCompare(b.name));
    const ready = unit !== '' && reason.trim().length > 0 && !busy;
    const close = () => { setOpen(false); setUnit(''); setReason(''); setRefusal(null); };
    const submit = async () => {
        if (!ready) return;
        setBusy(true);
        setRefusal(null);
        try {
            const answer = answerDataOf(await peopleOpsAct('hr:propose_transfer', { memberId, toUnitId: Number(unit), reason: reason.trim() })) as { caseId?: unknown } | undefined;
            close();
            setSent({ memberId, caseId: typeof answer?.caseId === 'string' ? answer.caseId : null, withdrawn: false });
            setWithdrawRefusal(null);
        } catch (err) {
            setRefusal(wordsOf(err, 'The transfer was not proposed. Try again.'));
        } finally {
            setBusy(false);
        }
    };
    const withdraw = async () => {
        if (!proposed?.caseId || withdrawing) return;
        setWithdrawing(true);
        setWithdrawRefusal(null);
        try {
            await peopleOpsAct('hr:withdraw_transfer', { caseId: proposed.caseId });
            setSent({ ...proposed, withdrawn: true });
        } catch (err) {
            setWithdrawRefusal(wordsOf(err, "That wasn't withdrawn. Try again."));
        } finally {
            setWithdrawing(false);
        }
    };
    if (choices.length === 0) return null;
    return (
        <ManageBlock title="Transfer" enterIndex={enterIndex} testId="Transfer">
            <ManageButton icon="fa-right-left" onClick={() => setOpen(true)}>Propose a transfer</ManageButton>
            <p className="px-2.5 text-[12px] leading-[1.5] text-mute">
                {proposed ? "Proposed. Each unit's lead and People Ops answer it in turn." : own ? 'Withdrawn. You can propose another.' : 'The lead proposes; People Ops posts it.'}
            </p>
            {proposed?.caseId && <ManageButton icon="fa-rotate-left" busy={withdrawing} onClick={() => { void withdraw(); }}>Withdraw it</ManageButton>}
            {proposed && withdrawRefusal && <p role="alert" className="px-2.5 text-[12.5px] text-risk" data-testid="withdraw-transfer-refusal">{withdrawRefusal}</p>}
            {open && (
                <Modal
                    open
                    onClose={close}
                    title={`Propose a transfer for ${memberName}`}
                    consequence="Each unit's lead answers, then People Ops posts or declines it. They can see it on their record."
                    size="standard"
                    dirty={unit !== '' || reason.trim() !== ''}
                    confirmDiscard={discardQuestion}
                    onSubmit={() => { void submit(); }}
                    data-testid="propose-transfer"
                    footer={(
                        <>
                            <ActionButton variant="ghost" onClick={close}>Cancel</ActionButton>
                            <ActionButton variant="primary" type="submit" loading={busy} disabled={!ready}>Propose the transfer</ActionButton>
                        </>
                    )}
                >
                    <div className="flex flex-col gap-4">
                        <Field label="To" required>
                            <Select value={unit} onChange={(e) => setUnit(e.target.value)} data-testid="propose-transfer-unit">
                                <option value="">Choose a unit</option>
                                {choices.map((u) => <option key={u.id} value={String(u.id)}>{u.name}</option>)}
                            </Select>
                        </Field>
                        <Field label="Why" required hint="Both units' leads read it.">
                            <TextArea rows={3} value={reason} maxLength={TRANSFER_REASON_MAX} onChange={(e) => setReason(e.target.value)} data-testid="propose-transfer-reason" />
                        </Field>
                        {refusal && <p role="alert" className="text-[12.5px] text-risk">{refusal}</p>}
                    </div>
                </Modal>
            )}
        </ManageBlock>
    );
}
