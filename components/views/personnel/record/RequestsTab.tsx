import React, { useCallback, useEffect, useState } from 'react';
import { ActionButton, MemberChip, MonoLabel, Segmented, SkeletonRows, StepRail } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { useFormatDate } from '../../../../contexts/AuthContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import RequestSheet, { type RequestSheetKind } from './RequestSheet';
import { PEOPLE_OPS_UPDATE_EVENT } from '../../../../lib/peopleOpsRealtime';
import { formatUserDate, formatUserDateTime, type FormatPrefs } from '../../../../lib/time';
import { ReadFailed } from '../../peopleOps/ReadFailed';
import { peopleOpsAct, wordsOf } from '../../peopleOps/peopleOpsClient';
import {
    REQUEST_KIND_WORDS, countWords, holderWords, outcomeWords, railOf, readMyRequests, withdrawOffered,
    type MyRequestRow, type MyRequestsRead, type PipelineStage,
} from './requestsModel';

/**
 * Your own record's Requests tab (HR Redesign 1c: actions, not tabs): Open requests and Closed in the last year, each saying what was asked
 * (the units, the level, the opening; an application's next interview) with its StepRail, who has it, and Withdraw where it can be withdrawn
 * from here; 1c's request sheet docks beside the list for a transfer or a clearance (`RequestSheet`, the v16 writers). Drawn only while
 * People Ops is on (MeView). Its read is its own (`people_my_requests`, self only), so it opens even while the record cannot be read; a
 * failed read is said with Try again, never "nothing asked".
 */
export interface RequestsTabProps {
    /** The read, injected for tests. */
    load?: () => Promise<MyRequestsRead>;
    /** A request asked for from elsewhere (the record's header, People Ops' My transfers): its sheet opens, once. */
    ask?: RequestSheetKind | null;
    onAsked?: () => void;
}

type Which = 'open' | 'closed';

export default function RequestsTab({ load = readMyRequests, ask = null, onAsked }: RequestsTabProps) {
    const fmt = useFormatDate();
    const { addToast, confirm } = useNotification();
    const [sheet, setSheet] = useState<RequestSheetKind | null>(ask);
    // The ask is taken once, as it arrives (state adjusted in render, never in an effect): its sheet docks.
    const [taken, setTaken] = useState<RequestSheetKind | null>(ask);
    if (ask !== taken) {
        setTaken(ask);
        if (ask) setSheet(ask);
    }
    const [state, setState] = useState<{ status: 'loading' | 'ready' | 'error'; read: MyRequestsRead | null }>({ status: 'loading', read: null });
    const [which, setWhich] = useState<Which>('open');
    const [busy, setBusy] = useState<string | null>(null);
    // One instant per mount for the reapply line, not a ticking clock.
    const [now] = useState(() => Date.now());

    const reload = useCallback(() => {
        load().then(
            (read) => setState({ status: 'ready', read }),
            () => setState((s) => ({ status: 'error', read: s.read })),
        );
    }, [load]);
    useEffect(() => { reload(); }, [reload]);
    // …and the hand-off is cleared, so a later visit opens on the list.
    useEffect(() => { if (ask) onAsked?.(); }, [ask, onAsked]);
    // A request of yours moved (an id-only People Ops signal): read again, keeping the list on screen meanwhile.
    useEffect(() => {
        window.addEventListener(PEOPLE_OPS_UPDATE_EVENT, reload);
        return () => window.removeEventListener(PEOPLE_OPS_UPDATE_EVENT, reload);
    }, [reload]);

    const withdraw = async (row: MyRequestRow) => {
        // A clearance request is said whole: "your clearance" alone would read as the level they hold.
        const what = row.kind === 'vetting' ? 'clearance request' : REQUEST_KIND_WORDS[row.kind].toLowerCase();
        const ok = await confirm({ title: `Withdraw your ${what}?`, message: row.kind === 'vetting' ? 'It stops where it is. Your clearance stays as it is, and you can ask again later.' : 'It stops where it is. You can ask again later.', confirmText: 'Withdraw', variant: 'danger' });
        if (!ok) return;
        setBusy(row.id);
        try {
            await peopleOpsAct('hr:withdraw_request', { caseId: row.id });
            addToast('Withdrawn.', null, '', { variant: 'success' });
            reload();
        } catch (err) {
            addToast(wordsOf(err, 'It was not withdrawn. Try again.'), null, '', { variant: 'error' });
        } finally {
            setBusy(null);
        }
    };

    const read = state.read;
    const rows = read ? (which === 'open' ? read.open : read.closed) : [];
    return (
        <section className="flex flex-col gap-4 min-w-0 sf-stagger-2" data-testid="record-requests" aria-label="Your requests">
            <div className="flex flex-wrap items-center gap-3">
                {read && (
                    <Segmented
                        label="Which requests"
                        value={which}
                        onChange={(v) => setWhich(v as Which)}
                        options={[
                            { value: 'open', label: `Open requests · ${countWords(read.open, read.openMeta)}` },
                            { value: 'closed', label: `Closed in the last year · ${countWords(read.closed, read.closedMeta)}` },
                        ]}
                    />
                )}
                <div className="flex flex-wrap gap-2 sm:ml-auto">
                    <ActionButton variant={sheet === 'transfer' ? 'primary' : 'ghost'} size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-right-left" />} aria-expanded={sheet === 'transfer'} onClick={() => setSheet('transfer')}>Request a transfer</ActionButton>
                    <ActionButton variant={sheet === 'clearance' ? 'primary' : 'ghost'} size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-user-shield" />} aria-expanded={sheet === 'clearance'} onClick={() => setSheet('clearance')}>Request clearance</ActionButton>
                </div>
            </div>
            {/* 1c: the sheet docks beside the list (above it on a narrow screen), the list keeps its place. */}
            <div className={sheet ? 'grid gap-4 items-start lg:grid-cols-[minmax(0,1fr)_340px]' : 'flex flex-col'}>
                {sheet && (
                    <div className="min-w-0 lg:order-2">
                        <RequestSheet
                            key={sheet}
                            kind={sheet}
                            onClose={() => setSheet(null)}
                            onFiled={() => { setSheet(null); setWhich('open'); addToast('Request sent.', null, '', { variant: 'success' }); reload(); }}
                        />
                    </div>
                )}
                <div className="flex flex-col gap-4 min-w-0 lg:order-1">
                    {state.status === 'error' && <ReadFailed what="your requests" words={read ? "Couldn't refresh. This is what was read last." : undefined} onRetry={reload} />}
                    {state.status === 'loading' && !read && <SkeletonRows rows={3} bar="h-14 rounded-[8px]" label="Reading your requests" delay={SKELETON_DELAY_MS} className="py-6" />}
                    {read && rows.length === 0 && (
                        <p className="py-6 text-[13px] text-mute" data-testid="requests-empty">{which === 'open' ? 'Nothing open. What you ask for appears here.' : 'Nothing closed in the last year.'}</p>
                    )}
                    {read && rows.length > 0 && (
                        <ul className="flex flex-col rounded-[13px] border border-line bg-panel divide-y divide-line-2" data-requests-list={which}>
                            {rows.map((row) => (
                                <RequestRow key={row.id} row={row} open={which === 'open'} now={now} stages={read.stages} prefs={fmt.prefs} busy={busy === row.id} onWithdraw={() => { void withdraw(row); }} />
                            ))}
                        </ul>
                    )}
                </div>
            </div>
        </section>
    );
}

function RequestRow({ row, open, now, stages, prefs, busy, onWithdraw }: { row: MyRequestRow; open: boolean; now: number; stages: readonly PipelineStage[]; prefs: FormatPrefs; busy: boolean; onWithdraw: () => void }) {
    const rail = open ? railOf(row, stages) : null;
    return (
        <li className="flex flex-col gap-3 px-4 py-3.5 min-w-0" data-request-row={row.id} data-request-kind={row.kind}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
                <MonoLabel size="xs" tone="dim" weight="bold" className="rounded-md border border-line px-2 py-1">{REQUEST_KIND_WORDS[row.kind]}</MonoLabel>
                {row.title && <span className="min-w-0 break-words text-[14px] font-semibold text-ink" data-request-title="">{row.title}</span>}
                <span className="font-mono text-[11px] text-faint ml-auto">{`Opened ${formatUserDate(row.createdAt, prefs)}`}</span>
            </div>
            {rail && <StepRail variant="passage" steps={rail.steps} current={rail.current} label={`${REQUEST_KIND_WORDS[row.kind]} progress`} />}
            {open && row.interviewAt && (
                <p className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-2" data-request-interview="">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-info/15 px-2.5 py-1 font-semibold text-info">
                        <i className="fa-solid fa-calendar-day text-[10px]" aria-hidden="true" />
                        {`Interview · ${formatUserDateTime(row.interviewAt, prefs)}`}
                    </span>
                </p>
            )}
            {open ? (
                <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-[12px] text-mute">
                        <i className="fa-solid fa-user text-[10px]" aria-hidden="true" />
                        {row.holderId !== null ? <>With <MemberChip userId={row.holderId} density="inline" shift={null} /></> : holderWords(row)}
                    </span>
                    {withdrawOffered(row) && (
                        <ActionButton variant="danger" size="sm" className="ml-auto max-md:min-h-11" loading={busy} onClick={onWithdraw}>Withdraw</ActionButton>
                    )}
                </div>
            ) : (
                <div className="flex flex-col gap-1 text-[12.5px] text-ink-2">
                    <p><span className="font-semibold text-ink">{outcomeWords(row.outcome)}</span>{row.decidedAt ? ` · ${formatUserDate(row.decidedAt, prefs)}` : ''}</p>
                    {row.outcomeShown && <p className="text-mute">{row.outcomeShown}</p>}
                    {row.reapplyAfter && Date.parse(row.reapplyAfter) > now && <p className="text-mute">{`You may apply again from ${formatUserDate(row.reapplyAfter, prefs)}`}</p>}
                </div>
            )}
        </li>
    );
}
