import React from 'react';
import { ActionButton, Dial, MonoLabel, StatusChip } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import type { BlueprintRequest, QmIssuance, QmMine, QmRecordCounts } from '../../../../types';
import HubPanel, { PageUnavailable, PanelLoading, PanelUnavailable } from '../HubPanel';
import {
    daysSince, dayWords, grouped, isConsumable, issuanceItem, quantityItem, recordBack, recordSentence, supplyPanelStands, type LogisticsReach,
} from '../logisticsModel';
import type { ReadState } from '../useRead';
import { CRAFT_WORD } from '../../blueprints/blueprintsModel';
import { whoSees, withdrawnAsk } from '../../quartermaster/qmModel';
import StoreDoors from './StoreDoors';
import SupplyAsks from './SupplyAsks';
import type { HubReads } from './hubReads';

const OPEN_CRAFT: ReadonlyArray<BlueprintRequest['status']> = ['open', 'claimed', 'ready', 'delivered'];
// One word per craft state across Logistics.

/**
 * It opens on the store doors (what is theirs in each store and their verb; Ask for kit, Withdraw commodities, Request a craft, StoreDoors), then the kit
 * signed out to them (overdue first), what they asked for, what the org is asking them to bring and their own record. Nothing here is anyone else's; a module
 * that is off is never mentioned (1m's member side).
 */
export default function MemberHub({ reach, reads, now }: { reach: LogisticsReach; reads: HubReads; now: number }) {
    const { currentUser } = useAuth();
    const { mine, crafts } = reads;
    const myCrafts = crafts.state.status === 'ok'
        ? crafts.state.data.filter((r) => r.requesterId === currentUser?.id && OPEN_CRAFT.includes(r.status))
        : [];

    if (reads.made.length > 0 && reads.made.every((s) => s.status === 'unavailable')) return <PageUnavailable what="your kit and requests" onRetry={reads.reloadAll} />;
    const left: React.ReactNode[] = [];
    const right: React.ReactNode[] = [];
    // The doors rise first; the panels after them in the stagger.
    const order = { n: 3 };
    const nextIndex = () => order.n++;
    // With nothing held, the record says so and no panel stands empty.
    const holdsNone = mine.state.status === 'ok' && mine.state.data.issuances.state === 'ok'
        && !mine.state.data.issuances.data.some((x) => x.status === 'active');
    if (reach.mine && !holdsNone) left.push(<SignedOut key="out" state={mine.state} now={now} index={nextIndex()} retry={mine.reload} />);
    if (reach.mine || reach.myCrafts) {
        left.push(<Asked key="asked" mine={reach.mine ? mine.state : null} crafts={reach.myCrafts ? crafts.state : null} myCrafts={myCrafts} now={now} index={nextIndex()} retry={() => { mine.reload(); crafts.reload(); }} />);
    }
    // What the org is asking for, for a store the viewer can offer to. A read still going or failed keeps the panel; nothing asked takes it away.
    const kitAsks = reach.askKit ? reads.kitSupply : null;
    const stockAsks = reach.withdraw ? reads.stockSupply : null;
    if (supplyPanelStands(kitAsks?.state ?? null, stockAsks?.state ?? null, now)) right.push(<SupplyAsks key="supply" kit={kitAsks} stock={stockAsks} now={now} index={nextIndex()} area={2} />);
    // The record keeps its column whatever the reads answer (a panel that moved column would be drawn anew).
    if (reach.mine) right.push(<Record key="record" state={mine.state} index={nextIndex()} retry={mine.reload} holdsNone={holdsNone} />);

    const single = left.length === 0 || right.length === 0;
    return (
        <div className="lg-hub flex flex-col gap-5">
            <StoreDoors reach={reach} reads={reads} now={now} />
            {(left.length > 0 || right.length > 0) && (
                <div className="lg-hub-cols" data-single={single || undefined}>
                    {single ? <div className="lg-hub-col">{[...left, ...right]}</div> : (
                        <>
                            <div className="lg-hub-col">{left}</div>
                            <div className="lg-hub-col">{right}</div>
                        </>
                    )}
                </div>
            )}
        </div>
    );
}

// ── Signed out to you ────────────────────────────────────────────────────────────────────────────────────────────

function isOverdue(i: QmIssuance, now: number): boolean {
    if (i.isOverdue) return true;
    const due = i.dueBackAt ? Date.parse(i.dueBackAt) : NaN;
    return !Number.isNaN(due) && due < now;
}

function SignedOut({ state, now, index, retry }: { state: ReadState<QmMine>; now: number; index: number; retry: () => void }) {
    const issued = state.status === 'ok' && state.data.issuances.state === 'ok' ? state.data.issuances.data : null;
    const out = (issued ?? [])
        .filter((x) => x.status === 'active')
        .sort((a, b) => Number(isOverdue(b, now)) - Number(isOverdue(a, now)) || Date.parse(a.issuedAt ?? a.createdAt) - Date.parse(b.issuedAt ?? b.createdAt));
    const unavailable = state.status === 'unavailable' || (state.status === 'ok' && state.data.issuances.state === 'unavailable');
    const units = out.reduce((s, x) => s + x.quantity, 0);
    return (
        <HubPanel
            title="Signed out to you"
            index={index}
            area={1}
            tone={out.length > 0 ? 'warn' : 'default'}
            right={issued && out.length > 0 ? <MonoLabel size="xs" tone="faint" className="tabular-nums">{grouped(units)} {units === 1 ? 'item' : 'items'}</MonoLabel> : null}
        >
            {state.status === 'loading' && <PanelLoading label="Loading your kit" />}
            {unavailable && <PanelUnavailable what="your kit" onRetry={retry} />}
            {issued && out.length === 0 && <p className="px-4 py-4 text-[13px] text-mute">You hold no org kit.</p>}
            {out.length > 0 && <ul className="divide-y divide-line-2">{out.map((x) => <OutRow key={x.id} issuance={x} now={now} />)}</ul>}
        </HubPanel>
    );
}

/**
 * One thing signed out to you, as the Q-Record draws it: an overdue line in risk with the Overdue chip and how to give it
 * back under it (a quartermaster signs a return in; there is nothing for the member to press).
 */
function OutRow({ issuance: x, now }: { issuance: QmIssuance; now: number }) {
    const fmt = useFormatDate();
    const late = isOverdue(x, now);
    const consumable = isConsumable(x);
    const item = x.quantity > 1 ? quantityItem(x.quantity, issuanceItem(x)) : issuanceItem(x);
    let sub: string;
    if (consumable) sub = 'Consumable, not expected back';
    else if (x.dueBackAt && late) sub = `Due back ${fmt.date(x.dueBackAt)} · ${dayWords(daysSince(x.dueBackAt, now) ?? 0)} over`;
    else if (x.dueBackAt) sub = `Due back ${fmt.date(x.dueBackAt)}`;
    else {
        const out = daysSince(x.issuedAt ?? x.createdAt, now);
        sub = out === null ? 'No return date' : `Out ${dayWords(out)} · no return date`;
    }
    return (
        <li className={cx('px-4 py-3', late && !consumable && 'bg-risk/5')}>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="min-w-0 flex-1 basis-44">
                    <p className="text-[13.5px] font-semibold text-ink truncate">{item}</p>
                    <p className={cx('text-[11.5px] truncate', late && !consumable ? 'text-risk' : 'text-dim')}>{sub}</p>
                    {late && !consumable && <p className="text-[12px] text-ink-2">Hand it to a quartermaster.</p>}
                </div>
                {consumable ? <StatusChip word="Consumed" size="sm" />
                    : late ? <StatusChip word="Overdue" size="sm" />
                        : <StatusChip word="On issue" size="sm" />}
            </div>
        </li>
    );
}

// ── What you've asked for ────────────────────────────────────────────────────────────────────────────────────────

function Asked({ mine, crafts, myCrafts, now, index, retry }: {
    mine: ReadState<QmMine> | null;
    crafts: ReadState<BlueprintRequest[]> | null;
    myCrafts: BlueprintRequest[];
    now: number;
    index: number;
    retry: () => void;
}) {
    const fmt = useFormatDate();
    const issued = mine?.status === 'ok' && mine.data.issuances.state === 'ok' ? mine.data.issuances.data : [];
    const asked = issued.filter((x) => x.status === 'requested');
    // Declined in the last 90 days: the member reads why, on the hub as on their record.
    const declined = issued.filter((x) => x.status === 'declined').slice(0, 3);
    // The unit asks you filed, open or declined, the same two shapes.
    const unitPart = mine?.status === 'ok' ? mine.data.unitAsks : null;
    const units = unitPart?.state === 'ok' ? unitPart.data : [];
    const unitOpen = units.filter((a) => a.status === 'requested');
    const unitDeclined = units.filter((a) => a.status === 'declined').slice(0, 3);
    const loading = (mine?.status === 'loading') || (crafts?.status === 'loading');
    const failed = (mine !== null && (mine.status === 'unavailable' || (mine.status === 'ok' && (mine.data.issuances.state === 'unavailable' || mine.data.unitAsks.state === 'unavailable'))))
        || crafts?.status === 'unavailable';
    const nothing = asked.length === 0 && declined.length === 0 && myCrafts.length === 0 && unitOpen.length === 0 && unitDeclined.length === 0;
    return (
        <HubPanel title="What you've asked for" icon="fa-paper-plane" index={index} area={2}>
            {loading && <PanelLoading rows={2} label="Loading what you asked for" />}
            {!loading && (
                <ul className="divide-y divide-line-2">
                    {asked.map((x) => {
                        const waited = daysSince(x.requestedAt ?? x.createdAt, now);
                        return (
                            <li key={`k-${x.id}`} className="flex items-center gap-3 px-4 py-3">
                                <span aria-hidden="true" className="size-1.5 rounded-full bg-info shrink-0" />
                                <div className="min-w-0 flex-1">
                                    <p className="text-[13px] text-ink">
                                        {quantityItem(x.quantity, issuanceItem(x))}
                                        <span className="text-dim"> · kit request{waited !== null ? `, waiting ${dayWords(waited)}` : ''}</span>
                                    </p>
                                </div>
                                <StatusChip word="With QM" size="sm" />
                            </li>
                        );
                    })}
                    {unitOpen.map((a) => {
                        const waited = daysSince(a.createdAt, now);
                        return (
                            <li key={`u-${a.id}`} className="flex items-center gap-3 px-4 py-3">
                                <span aria-hidden="true" className="size-1.5 rounded-full bg-info shrink-0" />
                                <p className="min-w-0 flex-1 text-[13px] text-ink">
                                    {a.unitName ?? 'A unit'}
                                    <span className="text-dim"> · unit request{waited !== null ? `, waiting ${dayWords(waited)}` : ''}</span>
                                </p>
                                <StatusChip word="With QM" size="sm" />
                            </li>
                        );
                    })}
                    {myCrafts.map((r) => (
                        <li key={`c-${r.id}`} className="flex items-center gap-3 px-4 py-3">
                            <span aria-hidden="true" className="size-1.5 rounded-full bg-accent shrink-0" />
                            <p className="min-w-0 flex-1 text-[13px] text-ink">
                                {quantityItem(r.quantity, r.itemName)}<span className="text-dim"> · craft request</span>
                            </p>
                            <StatusChip word={CRAFT_WORD[r.status]} size="sm" />
                        </li>
                    ))}
                    {declined.map((x) => {
                        // An ask the member took back reads Withdrawn, with no reason to quote.
                        const withdrawn = withdrawnAsk(x);
                        return (
                        <li key={`d-${x.id}`} className="flex items-start gap-3 px-4 py-3">
                            <span aria-hidden="true" className={cx('mt-1.5 size-1.5 rounded-full shrink-0', withdrawn ? 'bg-mute' : 'bg-risk')} />
                            <div className="min-w-0 flex-1">
                                <p className="text-[13px] text-ink">
                                    {quantityItem(x.quantity, issuanceItem(x))}
                                    {x.declinedAt && <span className="text-dim"> · {fmt.date(x.declinedAt)}</span>}
                                </p>
                                {!withdrawn && x.declineReason && <p className="text-[12px] text-ink-2 mt-0.5">&ldquo;{x.declineReason}&rdquo;</p>}
                            </div>
                            <StatusChip word={withdrawn ? 'Withdrawn' : 'Declined'} size="sm" />
                        </li>
                        );
                    })}
                    {unitDeclined.map((a) => (
                        <li key={`ud-${a.id}`} className="flex items-start gap-3 px-4 py-3">
                            <span aria-hidden="true" className="mt-1.5 size-1.5 rounded-full bg-risk shrink-0" />
                            <div className="min-w-0 flex-1">
                                <p className="text-[13px] text-ink">
                                    {a.unitName ?? 'A unit'}
                                    <span className="text-dim"> · unit request{a.decidedAt ? ` · ${fmt.date(a.decidedAt)}` : ''}</span>
                                </p>
                                {a.declineReason && <p className="text-[12px] text-ink-2 mt-0.5">&ldquo;{a.declineReason}&rdquo;</p>}
                            </div>
                            <StatusChip word="Declined" size="sm" />
                        </li>
                    ))}
                    {nothing && !failed && <li className="px-4 py-4 text-[13px] text-mute">Nothing asked for yet.</li>}
                </ul>
            )}
            {!loading && failed && <PanelUnavailable what="everything you asked for" onRetry={retry} />}
        </HubPanel>
    );
}

// ── Your kit ──────────────────────────────────────────────────────────────────────────────────────────────────

function Record({ state, index, retry, holdsNone }: { state: ReadState<QmMine>; index: number; retry: () => void; holdsNone: boolean }) {
    const { setActiveView } = useNavActions();
    const counts: QmRecordCounts | null = state.status === 'ok' && state.data.counts.state === 'ok' ? state.data.counts.data.lifetime : null;
    const era = state.status === 'ok' && state.data.era.state === 'ok' ? state.data.era.data : null;
    const unavailable = state.status === 'unavailable' || (state.status === 'ok' && state.data.counts.state === 'unavailable');
    const back = counts ? recordBack(counts) : 0;
    return (
        <HubPanel
            title="Your kit"
            index={index}
            area={3}
            right={(
                <>
                    {era && era.number > 1 && <MonoLabel size="xs" tone="dim" className="min-w-0 truncate tabular-nums">Era {era.number}{era.name ? ` · ${era.name}` : ''}</MonoLabel>}
                    {/* carries no kit, so the way there is drawn whatever the counts' read did (loading, failed or ok). */}
                    <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => setActiveView('quartermaster-record')} icon={<i className="fa-solid fa-id-card-clip text-[10px]" aria-hidden="true" />} data-testid="hub-your-kit">Open</ActionButton>
                </>
            )}
            footer={counts ? whoSees(null) : undefined}
        >
            {state.status === 'loading' && <PanelLoading rows={2} label="Loading your record" />}
            {unavailable && <PanelUnavailable what="your record" onRetry={retry} />}
            {counts && (
                <div className="flex items-center gap-4 px-4 py-4">
                    {back > 0 && (
                        <Dial value={counts.onTime} max={back} size={64} tone="ok" label={`${counts.onTime} of ${back} back on time`}>
                            {`${counts.onTime}/${back}`}
                        </Dial>
                    )}
                    <div className="min-w-0">
                        <p className="text-[13.5px] text-ink-2 leading-snug">{recordSentence(counts)}</p>
                        {back > 0 && counts.writtenOff === 0 && <p className="text-[13.5px] font-semibold text-ink mt-0.5">Nothing written off.</p>}
                        {counts.overdue > 0 && <p className="text-[12px] text-risk mt-1">{grouped(counts.overdue)} overdue now.</p>}
                        {holdsNone && <p className="text-[12px] text-dim mt-1">You hold no org kit.</p>}
                    </div>
                </div>
            )}
        </HubPanel>
    );
}
