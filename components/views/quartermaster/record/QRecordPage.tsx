import React, { useMemo, useState } from 'react';
import { ActionButton, PageBar, StatusChip, refusalWords, type PageCrumb } from '../../../shared/ui';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNavigation } from '../../../../contexts/NavigationContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useQuartermaster } from '../../../../contexts/QuartermasterContext';
import type { QmIssuance, QmOwnUnitAsk } from '../../../../types';
import { LogisticsBody, TOOL_BUTTON } from '../../logistics/LogisticsFrame';
import { STORE_ICON } from '../../../../lib/moduleNav';
import { useViewGateContext } from '../../../../hooks/useJumpTo';
import { canOpenView } from '../../../../lib/viewGates';
import { daysSince, grouped, issuanceItem, quantityItem } from '../../logistics/logisticsModel';
import { PanelUnavailable } from '../../logistics/HubPanel';
import { useRead } from '../../logistics/useRead';
import type { QmPageProps } from '../QuartermasterView';
import { readStoredPlace } from '../armoury/placeChoice';
import { QM_PAGE_VIEW, UNIT_ASK_WORD, busiestPlace, drawLine, freeAt, isOverdue, ownUnitAskWhat, shelfItems, unitsLedBy, waitWords, waitedDays, whoSees } from '../qmModel';
import { fetchInventory } from '../qmReads';
import QRecordBody, { RecordBlock } from './QRecordBody';
import { useQRecord } from './useQRecord';

/**
 * 1e — a member's Q-Record as a page (`?view=quartermaster-record&holder=<id>`; no holder is your own). Yours to read;
 * anyone's for a qm:manage holder (the server's `qm_record`: one 404 for everyone else, said here as a record that
 * could not load). A quartermaster issues kit to the member and signs several returns at once from here (v15's By
 * Member, one member at a time). Your own record also lists your asks waiting, and with nothing drawn yet, what is free
 * on the shelf to ask for.
 *
 * Your own record is Quartermaster's My record tab (the module header, the page tabs); another member's is a record
 * page, with crumbs and no tabs (Logistics › Quartermaster › Q-Record · M. Sovik), never a tab.
 */
export default function QRecordPage({ can, actions, rev, mine, header, tabs }: QmPageProps) {
    const { currentUser } = useAuth();
    const { qmHolder, setActiveView } = useNavigation();
    const gate = useViewGateContext();
    const [now] = useState(() => Date.now());
    const selfId = currentUser?.id ?? null;
    const holder = qmHolder ?? selfId;
    const self = holder !== null && holder === selfId;
    const q = useQRecord(holder, holder !== null, rev, self);
    const record = q.state.status === 'ok' ? q.state.data : null;
    const name = record?.subject.name ?? null;
    const held = record && record.holding.state === 'ok' ? record.holding.data : [];
    const returnable = held.filter((i) => i.inventory?.catalog?.category !== 'consumable');
    const member = record ? { id: record.subject.id, name: record.subject.name, avatarUrl: record.subject.avatarUrl ?? '', rsiHandle: '' } : null;
    const overdue = held.some((i) => isOverdue(i, now));

    // Your own asks waiting (qm_mine is always the caller's own, read once for Quartermaster's pages): listed here, and
    // Ask for kit steps back while one waits.
    const asks = self && mine.state.status === 'ok' && mine.state.data.issuances.state === 'ok'
        ? mine.state.data.issuances.data.filter((i) => i.status === 'requested') : null;
    const counts = record && record.counts.state === 'ok' ? record.counts.data.lifetime : null;
    const nothingYet = self && counts !== null && record?.holding.state === 'ok' && held.length === 0
        && counts.onTime + counts.late + counts.damaged + counts.writtenOff === 0;
    const askable = self && can.view && can.request;

    const lead = (
        <>
            {asks && asks.length > 0 && <AsksWaiting asks={asks} now={now} canWithdraw={can.request} onChanged={mine.reload} />}
            <UnitAsksMine mine={mine} now={now} manage={can.manage} />
            {nothingYet && can.view && <ShelfPeek ask={can.request ? actions.ask : null} onArmoury={() => setActiveView(QM_PAGE_VIEW.armoury)} />}
        </>
    );

    const canReturnSeveral = can.manage && member !== null && returnable.length > 1;
    const returnSeveral = canReturnSeveral && member ? (
        <ActionButton variant="ghost" size="sm" icon={<i className="fa-solid fa-rotate-left" />} onClick={() => actions.returnMany(member, returnable)} className={TOOL_BUTTON}>
            Return several
        </ActionButton>
    ) : null;
    // Another member's record: crumbs back to Logistics and the armoury (when the viewer can open them) and the member's
    // name; on a phone the store still names itself (Quartermaster stays, the tile wears its shield).
    const crumbs: PageCrumb[] = [
        ...(canOpenView('logistics', gate) ? [{ label: 'Logistics', onClick: () => setActiveView('logistics'), hideNarrow: true }] : []),
        canOpenView(QM_PAGE_VIEW.armoury, gate)
            ? { label: 'Quartermaster', onClick: () => setActiveView(QM_PAGE_VIEW.armoury) }
            : { label: 'Quartermaster' },
        { label: name ? `Q-Record · ${name}` : 'Q-Record' },
    ];

    return (
        <>
            {self
                ? header(QM_PAGE_VIEW.record, {
                    issueTo: member,
                    more: canReturnSeveral && member ? [{ key: 'returns', label: 'Return several', icon: 'fa-rotate-left', onSelect: () => actions.returnMany(member, returnable) }] : undefined,
                })
                : (
                    <PageBar
                        icon={STORE_ICON.quartermaster}
                        crumbs={crumbs}
                        pageGutter
                        actions={can.manage && member ? (
                            <>
                                {returnSeveral}
                                <ActionButton variant={overdue ? 'ghost' : 'primary'} size="sm" icon={<i className="fa-solid fa-people-carry-box" />} onClick={() => actions.issue({ member })} className={TOOL_BUTTON}>
                                    Issue kit
                                </ActionButton>
                            </>
                        ) : undefined}
                    />
                )}
            <LogisticsBody tabs={self ? tabs(QM_PAGE_VIEW.record) : undefined}>
                <QRecordBody q={q} now={now} self={self} manage={can.manage} actions={actions}
                    visibility={record ? whoSees(self ? null : record.subject.name) : undefined}
                    onAsk={askable && !(asks && asks.length > 0) ? () => setActiveView(QM_PAGE_VIEW.armoury) : undefined}
                    lead={self ? lead : undefined} />
            </LogisticsBody>
        </>
    );
}

/**
 * Your asks with the quartermasters, oldest first: what, how long it has waited. Withdraw takes one back while it is still with them
 * (qm:withdraw_issuance, qm:request. Someone who decided it first: "Already decided", and the list reads again.
 */
function AsksWaiting({ asks, now, canWithdraw, onChanged }: { asks: QmIssuance[]; now: number; canWithdraw: boolean; onChanged: () => void }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const [busy, setBusy] = useState<number | null>(null);
    const withdraw = async (x: QmIssuance) => {
        const what = quantityItem(x.quantity, issuanceItem(x));
        setBusy(x.id);
        try {
            const res = await rpcAction('qm:withdraw_issuance', { issuanceId: x.id }) as { applied?: boolean } | null;
            if (res && res.applied === false) addToast('Already decided', null, '', { variant: 'info', description: what });
            else addToast('Withdrawn', null, '', { variant: 'success', description: what });
            onChanged();
        } catch (err) {
            addToast("Couldn't withdraw it", null, '', { variant: 'error', description: refusalWords(err, 'Try again.') });
        } finally {
            setBusy(null);
        }
    };
    const sorted = [...asks].sort((a, b) => Date.parse(a.requestedAt ?? a.createdAt) - Date.parse(b.requestedAt ?? b.createdAt));
    return (
        <RecordBlock title="Asked for" testId="q-asks">
            <ul className="divide-y divide-line-2">
                {sorted.map((x) => {
                    const waited = waitedDays(x, now);
                    return (
                        <li key={x.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3" data-testid={`q-ask-${x.id}`}>
                            <span aria-hidden="true" className="size-1.5 rounded-full bg-info shrink-0" />
                            <p className="min-w-0 flex-1 basis-48 text-[13px] text-ink">
                                {quantityItem(x.quantity, issuanceItem(x))}
                                <span className="text-dim"> · {waitWords(waited).toLowerCase()}</span>
                            </p>
                            <StatusChip word="With QM" size="sm" />
                            {canWithdraw && (
                                <ActionButton variant="ghost" size="sm" onClick={() => { void withdraw(x); }} loading={busy === x.id} disabled={busy !== null && busy !== x.id}
                                    aria-label={`Withdraw the ask for ${quantityItem(x.quantity, issuanceItem(x))}`} className={TOOL_BUTTON}>Withdraw</ActionButton>
                            )}
                        </li>
                    );
                })}
            </ul>
        </RecordBlock>
    );
}

/**
 * The unit asks you filed (`qm_mine`, your own, the last ten, newest first): what each member is to get, what became of it and
 * a decline's words, which is where the notice telling a leader lands. Withdraw while it is open, for the unit's leader or a
 * quartermaster (the server asks both again). Drawn only with something to say; a read that failed says so.
 */
function UnitAsksMine({ mine, now, manage }: { mine: QmPageProps['mine']; now: number; manage: boolean }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const { currentUser } = useAuth();
    const { units } = useMembers();
    const [busy, setBusy] = useState<string | null>(null);
    const fmt = useFormatDate();
    const led = useMemo(() => new Set(unitsLedBy(units, currentUser?.id).map((u) => u.id)), [units, currentUser?.id]);
    if (mine.state.status === 'loading') return null;
    const part = mine.state.status === 'ok' ? mine.state.data.unitAsks : null;
    if (part === null || part.state === 'unavailable') {
        return <RecordBlock title="Unit requests" testId="q-unit-asks"><PanelUnavailable what="your unit requests" onRetry={mine.reload} /></RecordBlock>;
    }
    if (part.data.length === 0) return null;
    const withdraw = async (ask: QmOwnUnitAsk) => {
        setBusy(ask.id);
        try {
            const res = await rpcAction('qm:withdraw_unit_ask', { askId: ask.id }) as { applied?: boolean } | null;
            if (res && res.applied === false) addToast('Already decided', null, '', { variant: 'info', description: ask.unitName ?? undefined });
            else addToast('Withdrawn', null, '', { variant: 'success', description: ask.unitName ?? undefined });
            mine.reload();
        } catch (err) {
            addToast("Couldn't withdraw it", null, '', { variant: 'error', description: refusalWords(err, 'Try again.') });
        } finally {
            setBusy(null);
        }
    };
    return (
        <RecordBlock title="Unit requests" testId="q-unit-asks">
            <ul className="divide-y divide-line-2">
                {part.data.map((ask) => {
                    const open = ask.status === 'requested';
                    const unit = ask.unitName ?? 'A unit';
                    return (
                        <li key={ask.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3" data-testid={`q-unit-ask-${ask.id}`}>
                            <div className="min-w-0 flex-1 basis-56">
                                <p className="text-[13px] text-ink">
                                    <span className="font-semibold">{unit}</span>
                                    {ask.lines.length > 0 && <span className="text-ink-2"> · {ownUnitAskWhat(ask.lines)}</span>}
                                </p>
                                <p className="text-[12px] text-dim">
                                    {[open ? waitWords(daysSince(ask.createdAt, now)) : ask.decidedAt ? fmt.date(ask.decidedAt) : null, ask.reason].filter(Boolean).join(' · ')}
                                    {ask.operationWithheld && ' · for a restricted operation'}
                                </p>
                                {ask.status === 'declined' && ask.declineReason && <p className="mt-0.5 text-[12.5px] italic text-ink-2">&ldquo;{ask.declineReason}&rdquo;</p>}
                            </div>
                            <StatusChip word={UNIT_ASK_WORD[ask.status]} size="sm" />
                            {open && (manage || led.has(ask.unitId)) && (
                                <ActionButton variant="ghost" size="sm" onClick={() => { void withdraw(ask); }} loading={busy === ask.id} aria-label={`Withdraw the request for ${unit}`} className={TOOL_BUTTON}>Withdraw</ActionButton>
                            )}
                        </li>
                    );
                })}
            </ul>
        </RecordBlock>
    );
}

/**
 * A record with nothing on it shows the shelf: the lines free to ask for at the armoury's landing place (your last pick,
 * else the place holding the most kit), at most five. Drawn only once the read has answered with something to show.
 */
function ShelfPeek({ ask, onArmoury }: { ask: QmPageProps['actions']['ask'] | null; onArmoury: () => void }) {
    const { rpcAction } = useData();
    const { places } = useQuartermaster();
    const all = useRead(() => fetchInventory(rpcAction, null), true, 'peek');
    const items = useMemo(() => (all.state.status === 'ok' ? shelfItems(all.state.data.rows, null) : []), [all.state]);
    const stored = readStoredPlace();
    const placeId = typeof stored === 'number' && items.some((i) => i.placeId === stored && i.here > 0) ? stored : busiestPlace(items.filter((i) => i.here > 0));
    const free = freeAt(items, placeId);
    if (free.length === 0) return null;
    const placeName = places.find((p) => p.id === placeId)?.name ?? free[0].placeName;
    return (
        <RecordBlock
            title={placeName ? `On the shelf at ${placeName}` : 'On the shelf'}
            testId="q-peek"
            right={<ActionButton variant="link" size="sm" onClick={onArmoury}>The armoury</ActionButton>}
        >
            <ul className="divide-y divide-line-2">
                {free.map((it, n) => {
                    const line = drawLine(it);
                    return (
                        <li key={it.id} className="lg-rise flex items-center gap-3 px-4 py-2.5" style={{ '--i': n } as React.CSSProperties}>
                            <div className="min-w-0 flex-1">
                                <p className="text-[13px] font-medium text-ink truncate">{it.name}</p>
                                {it.sub && <p className="text-[11.5px] text-dim truncate">{it.sub}</p>}
                            </div>
                            <span className="font-mono text-[11.5px] tabular-nums text-ink-2 whitespace-nowrap">{grouped(it.here)} here</span>
                            {ask && line && (
                                <ActionButton variant="ghost" size="sm" onClick={() => ask(line, it.name)} aria-label={`Ask for ${it.name}`} className={TOOL_BUTTON}>Ask</ActionButton>
                            )}
                        </li>
                    );
                })}
            </ul>
        </RecordBlock>
    );
}
