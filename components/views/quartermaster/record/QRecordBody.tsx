import React, { useId, useRef } from 'react';
import { ActionButton, Dial, EraMark, MonoLabel, PlaceLabel, StatusChip, Tally } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { useFormatDate } from '../../../../contexts/AuthContext';
import type { LogisticsEraSummary, QmIssuance, QmRecordCounts, QRecord } from '../../../../types';
import { PanelLoading, PanelUnavailable } from '../../logistics/HubPanel';
import { dayWords, grouped, isConsumable, issuanceItem, quantityItem, recordBack, recordSentence } from '../../logistics/logisticsModel';
import type { ReadState } from '../../logistics/useRead';
import KitMenu from '../KitMenu';
import type { QmActions } from '../QuartermasterView';
import {
    chasedWords, daysOut, daysOver, eraOf, historyLine, holdingOrder, holdingWords, isOverdue, type OutcomeWord,
} from '../qmModel';
import type { QRecordState } from './useQRecord';
import CursorPager from '../../../shared/CursorPager';
import PageTop from '../../../shared/PageTop';
import { cursorPaged } from '../../../shared/recordPages';

/** History lines the record section shows before it hands over to the page. */
const COMPACT_LINES = 5;
/** Holding now and the history side by side from here (the record's own width, on its page or as a section). */
const TWO_UP = '@min-[62rem]:col-span-2';

const OUTCOME_ICON: Record<OutcomeWord, string> = {
    Returned: 'fa-arrow-rotate-left text-ok',
    Late: 'fa-clock text-warn',
    Damaged: 'fa-wrench text-warn',
    'Written off': 'fa-file-circle-xmark text-risk',
    Declined: 'fa-ban text-risk',
    Withdrawn: 'fa-circle-minus text-mute',
    Wiped: 'fa-rotate text-mute',
};

/**
 * 1e — the Q-Record's content, the same on its own page and as a section of the member record: the record first and
 * large (back on time as a ring, the live fact or the sentence, the counts), then HOLDING NOW (overdue first) beside the
 * HISTORY on a wide record, each line dated, signed and marked with its era when the record spans more than one. Counts,
 * never a score or an adjective. Each block that could not be read says so, never a zero.
 *
 * `manage` (qm:manage) adds Record return (Write off behind the ⋯) to the kit held; the member sees an overdue line in
 * risk with how to hand it back.
 */
export default function QRecordBody({ q, now, self, manage, actions, compact = false, onAsk, visibility, onOpen, lead }: {
    q: QRecordState;
    now: number;
    self: boolean;
    manage: boolean;
    actions?: QmActions;
    /** The member's own record with nothing on it: the way to the armoury (qm:request), in place of an empty page. */
    onAsk?: () => void;
    /** Who reads this record, one short line in the band. */
    visibility?: string;
    /** The Q-Record's own page (compact: where the rest of the history is). */
    onOpen?: () => void;
    /** On the member record: a flat band (the section is the card) and the latest lines only. */
    compact?: boolean;
    /** Blocks the page draws under the band (your asks waiting, what is free on the shelf). */
    lead?: React.ReactNode;
}) {
    const state: ReadState<QRecord> = q.state;
    // A new page of the history takes the focus at its top, and brings it into view (PageTop, the kit Pager's focusRef).
    const historyRef = useRef<HTMLHeadingElement | null>(null);
    if (state.status === 'loading') return <div className="rounded-[13px] border border-line bg-panel"><PanelLoading rows={4} label="Loading the Q-Record" /></div>;
    if (state.status === 'unavailable') return <div className="rounded-[13px] border border-line bg-panel"><PanelUnavailable what="the Q-Record" onRetry={q.reload} /></div>;
    const r = state.data;
    const counts = r.counts.state === 'ok' ? r.counts.data.lifetime : null;
    const holding = r.holding.state === 'ok' ? [...r.holding.data].sort((a, b) => holdingOrder(a, b, now)) : null;
    const eras = r.eras.state === 'ok' ? r.eras.data : [];
    const live = eras.filter((e) => !e.reversedAt);
    const firstHistory = r.history.state === 'ok' ? r.history.data : null;
    // On the member record the section stays short: the latest lines, and the page for the rest. On the page, the kit Pager.
    const history = firstHistory === null ? null : compact ? firstHistory.rows.slice(0, COMPACT_LINES) : q.history.rows;
    const more = compact ? (firstHistory !== null && (firstHistory.rows.length > COMPACT_LINES || firstHistory.next !== null)) : false;
    const holdingBlock = r.holding.state === 'unavailable' || (holding !== null && holding.length > 0);
    const historyBlock = r.history.state === 'unavailable' || (history !== null && history.length > 0);
    // The held list stops at its cap (lib/db/qRecord.ts MINE_CAP); the count says how many there are.
    const heldCut = holding !== null && counts !== null && counts.holding > holding.length;
    return (
        <div className="@container" data-testid="q-record">
            <div className="grid grid-cols-1 gap-4 @min-[62rem]:grid-cols-2 items-start">
                <div className={TWO_UP}>
                    <Band
                        counts={counts}
                        countsFailed={r.counts.state === 'unavailable'}
                        onRetry={q.reload}
                        holding={holding}
                        now={now}
                        joinedAt={compact ? null : r.subject.joinedAt}
                        onAsk={onAsk}
                        visibility={visibility}
                        flat={compact}
                    />
                </div>
                {lead && <div className={cx('flex flex-col gap-4', TWO_UP)}>{lead}</div>}
                {r.holding.state === 'unavailable' && (
                    <RecordBlock title="Holding now" className={historyBlock ? undefined : TWO_UP}><PanelUnavailable what="the kit held" onRetry={q.reload} /></RecordBlock>
                )}
                {holding && holding.length > 0 && (
                    <RecordBlock
                        title="Holding now"
                        className={historyBlock ? undefined : TWO_UP}
                        right={heldCut && counts
                            ? <MonoLabel size="xs" tone="warn" className="tabular-nums">Showing {grouped(holding.length)} of {grouped(counts.holding)}</MonoLabel>
                            : <MonoLabel size="xs" tone="faint" className="tabular-nums">{grouped(holding.length)} {holding.length === 1 ? 'line' : 'lines'}</MonoLabel>}
                        testId="q-holding"
                    >
                        <ul className="flex flex-col gap-2 p-3">
                            {holding.map((i) => <HeldCard key={i.id} issuance={i} now={now} self={self} manage={manage} actions={actions} />)}
                        </ul>
                    </RecordBlock>
                )}
                {r.history.state === 'unavailable' && (
                    <RecordBlock title="History" className={holdingBlock ? undefined : TWO_UP}><PanelUnavailable what="the history" onRetry={q.reload} /></RecordBlock>
                )}
                {history && history.length > 0 && (
                    <RecordBlock title="History" testId="q-history" className={holdingBlock ? undefined : TWO_UP}>
                        {!compact && <PageTop headRef={historyRef} shown={cursorPaged(q.history)}>{`History, page ${q.history.page}`}</PageTop>}
                        <ol key={compact ? 0 : q.history.page} className="divide-y divide-line-2">
                            {history.map((i, n) => <HistoryRow key={i.id} issuance={i} index={n} eras={live.length > 0 ? eras : null} />)}
                        </ol>
                        {more && onOpen && (
                            <div className="border-t border-line-2 px-4 py-3">
                                <ActionButton variant="link" size="sm" onClick={onOpen}>The whole record</ActionButton>
                            </div>
                        )}
                        {!compact && q.history.status === 'error' && <div className="border-t border-line-2"><PanelUnavailable what="the older lines" onRetry={q.history.retry} /></div>}
                        {!compact && <CursorPager docked pages={q.history} noun="lines" nounOne="line" label="History pages" focusRef={historyRef} className="border-t border-line-2" />}
                    </RecordBlock>
                )}
                {!compact && counts && live.length > 0 && r.counts.state === 'ok' && r.counts.data.byEra.length > 1 && (
                    <RecordBlock title="By era" className={TWO_UP}>
                        <ul className="grid grid-cols-1 @min-[44rem]:grid-cols-2 divide-y divide-line-2 @min-[44rem]:divide-y-0">
                            {[...r.counts.data.byEra].sort((a, b) => b.era - a.era).map((e) => (
                                <li key={e.era} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
                                    <EraMark number={e.era} />
                                    <span className="text-[12.5px] text-ink-2">{recordSentence(e)}</span>
                                </li>
                            ))}
                        </ul>
                    </RecordBlock>
                )}
            </div>
        </div>
    );
}

/**
 * The record, first and large: the ring (back on time of back), then the fact that matters now. With kit overdue the
 * headline is what is held and how late (in risk) and the record's sentence steps down a line; otherwise the sentence
 * leads. The counts the ring does not carry sit beside it.
 */
function Band({ counts, countsFailed, onRetry, holding, now, joinedAt, onAsk, visibility, flat }: {
    counts: QmRecordCounts | null;
    countsFailed: boolean;
    onRetry: () => void;
    holding: QmIssuance[] | null;
    now: number;
    joinedAt: string | null;
    onAsk?: () => void;
    visibility?: string;
    flat: boolean;
}) {
    const fmt = useFormatDate();
    const back = counts ? recordBack(counts) : 0;
    const held = holding ? holdingWords(holding, now) : null;
    const liveFact = counts && held?.over ? held : null;
    const since = joinedAt ? `Member since ${fmt.date(joinedAt)}` : null;
    const sub = [since, liveFact && counts ? recordSentence(counts) : held?.base ?? null].filter(Boolean).join(' · ');
    return (
        <section aria-label="The record" data-testid="q-band" className={cx(!flat && 'lg-panel overflow-hidden rounded-[13px] border border-line bg-panel')}>
            <div className={cx('flex flex-wrap items-center gap-x-6 gap-y-4', flat ? 'py-1' : 'px-5 py-5 md:px-6 bg-linear-150 from-accent-soft to-panel to-60%')}>
                {counts && back > 0 && (
                    <div className="flex flex-col items-center gap-1.5">
                        <Dial value={counts.onTime} max={back} size={96} tone="ok" label={`${counts.onTime} of ${back} back on time`}>{`${counts.onTime}/${back}`}</Dial>
                        <MonoLabel size="xs" tone="faint">On time</MonoLabel>
                    </div>
                )}
                <div className="min-w-0 flex-1 basis-64">
                    {liveFact ? (
                        <p className="text-[19px] md:text-[21px] font-semibold leading-snug tracking-[-0.01em] text-ink">
                            {liveFact.base}, <span className="text-risk">{liveFact.over}</span>.
                        </p>
                    ) : counts ? (
                        <p className="text-[19px] md:text-[21px] font-semibold leading-snug tracking-[-0.01em] text-ink">
                            {recordSentence(counts)}
                            {back > 0 && counts.writtenOff === 0 && <span className="text-ink-2"> Nothing written off.</span>}
                        </p>
                    ) : countsFailed ? (
                        <p role="status" className="flex flex-wrap items-center gap-2 text-[14px] text-mute">
                            <StatusChip word="Unavailable" size="sm" /> Couldn&apos;t read the counts.
                            <ActionButton variant="link" size="sm" onClick={onRetry}>Try again</ActionButton>
                        </p>
                    ) : null}
                    {sub && (
                        <p className="mt-1.5 text-[13px] text-dim">
                            {sub}{!liveFact && held?.over && <span className="font-medium text-risk">, {held.over}</span>}
                        </p>
                    )}
                    {visibility && (
                        <p className="mt-2 inline-flex items-center gap-1.5 text-[11.5px] text-mute" data-testid="q-record-visibility">
                            <i aria-hidden="true" className="fa-solid fa-eye text-[10px] text-dim" />{visibility}
                        </p>
                    )}
                </div>
                {counts && back === 0 && holding && holding.length === 0 && onAsk && (
                    <ActionButton variant="primary" size="md" icon={<i className="fa-solid fa-hand" />} onClick={onAsk}>Ask for kit</ActionButton>
                )}
                {counts && back > 0 && (
                    <Tally
                        className="basis-full @min-[44rem]:basis-auto"
                        items={[
                            { key: 'late', label: 'Late', value: counts.late, tone: counts.late > 0 ? 'warn' : 'mute' },
                            { key: 'damaged', label: 'Damaged', value: counts.damaged, tone: counts.damaged > 0 ? 'warn' : 'mute' },
                            { key: 'off', label: 'Written off', value: counts.writtenOff, tone: counts.writtenOff > 0 ? 'risk' : 'mute' },
                        ]}
                    />
                )}
            </div>
        </section>
    );
}

/** One headed block of the record (Holding now, History, By era; the page's own Waiting and On the shelf). */
export function RecordBlock({ title, right, children, testId, className }: { title: string; right?: React.ReactNode; children: React.ReactNode; testId?: string; className?: string }) {
    const id = useId();
    return (
        <section aria-labelledby={id} className={cx('lg-panel rounded-[13px] border border-line bg-panel overflow-hidden', className)} data-testid={testId}>
            <div className="flex items-center gap-2.5 px-4 min-h-11 py-2 border-b border-line-2">
                <MonoLabel as="h2" size="xs" tone="accent" weight="semibold" id={id} className="tracking-[0.16em]">{title}</MonoLabel>
                {right != null && <div className="ml-auto flex items-center">{right}</div>}
            </div>
            {children}
        </section>
    );
}

/**
 * One thing held now: overdue on a risk wash with its days and chases; a consumable is not expected back. It leads with where
 * it came from: a line with no place says nothing of one, and a place that could not be read says so, never a line that reads
 * as having none.
 */
function HeldCard({ issuance: i, now, self, manage, actions }: { issuance: QmIssuance; now: number; self: boolean; manage: boolean; actions?: QmActions }) {
    const fmt = useFormatDate();
    const consumable = isConsumable(i);
    const late = !consumable && isOverdue(i, now);
    const over = daysOver(i, now);
    const outDays = daysOut(i, now);
    const chased = chasedWords(i.chaseCount);
    const sub = consumable ? 'Consumable, not expected back'
        : late && i.dueBackAt ? [`Due ${fmt.date(i.dueBackAt)}`, `${dayWords(over)} over`, chased].filter(Boolean).join(' · ')
            : i.dueBackAt ? `Due ${fmt.date(i.dueBackAt)}${outDays !== null ? ` · out ${dayWords(outDays)}` : ''}`
                : outDays !== null ? `Out ${dayWords(outDays)}` : 'Out';
    const placeUnread = !('place' in i);
    const lead = i.place || placeUnread;
    return (
        <li className={cx('rounded-[10px] border px-4 py-3', late ? 'border-risk/40 bg-risk/8' : 'border-line bg-well/40')} data-testid={`held-${i.id}`}>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <i aria-hidden="true" className={cx('fa-solid text-[13px] w-4 text-center', consumable ? 'fa-box-open text-dim' : late ? 'fa-triangle-exclamation text-risk' : 'fa-shield-halved text-dim')} />
                <div className="min-w-0 flex-1 basis-44">
                    <p className="text-[13.5px] font-semibold text-ink">{quantityItem(i.quantity, issuanceItem(i))}</p>
                    <p className={cx('text-[12px]', late ? 'text-risk' : 'text-dim')} data-testid={`held-line-${i.id}`}>
                        {i.place && <><PlaceLabel variant="inline" truncate={false} name={i.place.name} path={i.place.path} />{' · '}</>}
                        {placeUnread && 'Place unavailable · '}
                        {lead ? `${sub.charAt(0).toLowerCase()}${sub.slice(1)}` : sub}{i.operationWithheld ? ' · for a restricted operation' : ''}
                    </p>
                    {late && self && !manage && <p className="text-[12px] text-ink-2">Hand it to a quartermaster.</p>}
                </div>
                {consumable ? <StatusChip word="Consumed" size="sm" />
                    : manage && actions ? (
                        <div className="flex items-center gap-1.5">
                            <ActionButton variant={late ? 'primary' : 'ghost'} size="sm" onClick={() => actions.returnOne(i)}>Record return</ActionButton>
                            <KitMenu issuance={i} actions={actions} />
                        </div>
                    ) : late ? <StatusChip word="Overdue" size="sm" />
                        : <StatusChip word={i.dueBackAt ? 'On issue' : 'Open-ended'} size="sm" />}
            </div>
        </li>
    );
}

/** One closed line: when (absolute), what was drawn, what came of it, who signed it and its era (beside it when wide), the note. */
function HistoryRow({ issuance: i, index, eras }: { issuance: QmIssuance; index: number; eras: readonly LogisticsEraSummary[] | null }) {
    const fmt = useFormatDate();
    const line = historyLine(i);
    const when = i.returnedAt ?? i.declinedAt ?? i.issuedAt ?? i.createdAt;
    const signer = i.closedBy?.name ?? i.issuedBy?.name ?? null;
    const era = eras ? eraOf(i.issuedAt ?? i.requestedAt ?? i.createdAt, eras) : null;
    return (
        <li className="lg-rise grid grid-cols-[minmax(5.5rem,auto)_1rem_minmax(0,1fr)] gap-x-3 gap-y-1 px-4 py-3 items-start" style={{ '--i': Math.min(index, 12) } as React.CSSProperties}>
            <span className="pt-0.5 font-mono text-[11px] text-dim tabular-nums whitespace-nowrap">{fmt.date(when)}</span>
            <i aria-hidden="true" className={cx('fa-solid pt-1 text-[11px] text-center', line.word ? OUTCOME_ICON[line.word] : 'fa-arrow-right text-accent')} />
            <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                    <p className="min-w-0 text-[13px] text-ink-2">
                        {line.what}
                        {i.operationWithheld && <span className="text-dim"> · for a restricted operation</span>}
                        {line.word && <span className="text-ink"> · <span className="font-semibold">{line.word.toLowerCase()}</span></span>}
                        {line.detail && <span className="text-dim"> · {line.detail.toLowerCase()}</span>}
                    </p>
                    {(signer || era !== null) && (
                        <p className="flex items-center gap-x-2 font-mono text-[10.5px] text-faint whitespace-nowrap">
                            {signer && <span>Signed by {signer}</span>}
                            {era !== null && <EraMark number={era} />}
                        </p>
                    )}
                </div>
                {line.note && <p className="text-[12.5px] italic text-ink-2">&ldquo;{line.note}&rdquo;</p>}
            </div>
        </li>
    );
}
