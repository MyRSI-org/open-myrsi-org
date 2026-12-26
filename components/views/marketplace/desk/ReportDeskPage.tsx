import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useAuth } from '../../../../contexts/AuthContext';
import { DECISION_WORDS_MAX } from '../../../../lib/marketplace';
import { OWN_RECORD_PERMISSION } from '../../../../lib/ownRecord';
import { moduleOn } from '../../../../lib/modules';
import type { MarketplaceCategory } from '../../../../types';
import { ActionButton, AgeStain, Field, FilterBar, MemberChip, OrgActorMark, Pager, Select, TextArea, useCursorPages } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { dayWords } from '../contracts/contractModel';
import { MarketCard, MarketSkeleton, MarketUnavailable } from '../shared/marketParts';
import { count, kindWord, listingTypeWord, reportReasonWord } from '../shared/marketWords';
import { useOwnOrgName } from '../shared/useOwnOrgName';
import ReportedContractDialog from './ReportedContractDialog';
import {
    DESK_FILTER_WORDS, actCall, actSays, actsFor, deskPayload, isDecision, isWaiting, landDesk, reasonTone, reportStatusWord,
    reportsWord, waitingDays, waitingWords, wordsProblem, type DeskAct, type DeskActChoice, type DeskFilter, type DeskReport,
} from './reportDeskModel';

/** The categories a fix may set: read once a Fix it opens, Unavailable with Try again if the read fails (never an empty list). */
type Categories = { state: 'idle' | 'loading' | 'failed' } | { state: 'ready'; list: MarketplaceCategory[] };

/**
 * 1k's columns: Listing, Reason, Waiting from lg; the Decision column from xl, where the row is wide enough to hold the
 * decisions beside the reporter's words. Below xl the decisions sit under the row.
 */
const DESK_GRID = 'lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_120px] xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_104px_248px]';
const REASON_TONE = { risk: 'text-risk', mute: 'text-dim' } as const;

/**
 * Reports (Marketplace 1k, "Reported listings"): the org's desk, for `marketplace:admin` (never a Client's; the navigation
 * and the dispatcher refuse the Client role by id). It reads `report_desk`, the org's own queue, oldest first (the reporter
 * is never named: their words, and how many reports wait on the listing). Each waiting report offers only what its writers
 * accept: Leave up, Take down and Fix it (a contract report's two closes), Under review while it is open, and Send to the
 * platform, said as one way. Every act but Under review needs words the reporter reads (1 to 1,000 once trimmed); the send
 * renders only once they are written (hidden, never greyed). A contract report opens its contract and its conversation
 * read-only. A decided report shows its words. Unavailable in words, never a confident empty. While the Marketplace is off
 * (the desk stays for the reports that wait) a fix offers no category: the categories are not live work, and the writer
 * takes a fix without one.
 */
export default function ReportDeskPage() {
    const { rpcAction, orgMeta } = useData();
    const headRef = useRef<HTMLHeadingElement>(null);
    const [filter, setFilter] = useState<DeskFilter>('waiting');
    const [now] = useState(() => Date.now());
    const [reading, setReading] = useState<number | null>(null);
    const [categories, setCategories] = useState<Categories>({ state: 'idle' });
    const categoriesAskedRef = useRef(false);
    const categoryOffered = moduleOn(orgMeta?.features, 'marketplace');

    const load = useCallback(async (cursor: number | null) => {
        const page = landDesk(await rpcAction('marketplace:report_desk', deskPayload(filter, cursor)));
        if (!page) throw new Error('marketplace:report_desk: not the read');
        return { rows: page.reports, next: page.next };
    }, [rpcAction, filter]);
    const pages = useCursorPages<DeskReport, number>(load, filter);
    const rows = pages.rows;

    // The categories a fix may set, read once a Fix it is opened (Try again reads them again).
    const readCategories = useCallback(() => {
        setCategories({ state: 'loading' });
        rpcAction('marketplace:get_categories', {}).then(
            (raw: unknown) => setCategories(Array.isArray(raw)
                ? { state: 'ready', list: (raw as MarketplaceCategory[]).filter((c) => c.parentId !== null && c.active !== false) }
                : { state: 'failed' }),
            () => setCategories({ state: 'failed' }),
        );
    }, [rpcAction]);
    const needCategories = useCallback(() => {
        if (categoriesAskedRef.current) return;
        categoriesAskedRef.current = true;
        readCategories();
    }, [readCategories]);

    return (
        <div className="flex flex-col gap-4" data-testid="marketplace-report-desk" data-desk-filter={filter}>
            <FilterBar
                label="Filter the reports"
                quick={{
                    label: 'Which reports',
                    options: (['waiting', 'decided'] as const).map((k) => ({ key: k, label: DESK_FILTER_WORDS[k], count: null })),
                    value: filter,
                    defaultValue: 'waiting',
                    onChange: (k) => setFilter(k === 'decided' ? 'decided' : 'waiting'),
                    tone: 'accent',
                }}
                onClearAll={() => setFilter('waiting')}
            />

            <MarketCard title="Reported listings" icon="fa-flag" aside="Oldest first" data-testid="report-desk">
                <h2 ref={headRef} tabIndex={-1} className="sr-only">{`Reports, page ${pages.page}`}</h2>
                {pages.status === 'error' && rows.length === 0 && <MarketUnavailable what="the reports" onRetry={pages.retry} data-testid="report-desk-unavailable" />}
                {pages.status === 'loading' && rows.length === 0 && <MarketSkeleton rows={4} label="Loading the reports" />}
                {pages.status === 'ready' && rows.length === 0 && pages.page === 1 && (
                    <p className="px-4 py-5 text-[13.5px] text-mute" data-testid="report-desk-empty">{filter === 'waiting' ? 'No reports wait on the desk.' : 'No decided reports yet.'}</p>
                )}
                {rows.length > 0 && (
                    <div aria-hidden="true" className={cx('hidden gap-x-5 border-b border-line-2 px-4 py-2 font-mono text-[10px] uppercase tracking-[0.14em] text-faint lg:grid', DESK_GRID)} data-testid="report-desk-heads">
                        <span>Listing</span>
                        <span>Reason</span>
                        <span className="text-right">{filter === 'decided' ? 'Decided' : 'Waiting'}</span>
                        <span className="hidden text-right xl:block">Decision</span>
                    </div>
                )}
                {rows.length > 0 && (
                    <ul key={pages.page} className="animate-rise divide-y divide-line-2" data-testid="report-desk-rows">
                        {rows.map((r) => (
                            <DeskRowView
                                key={r.reportId}
                                r={r}
                                now={now}
                                categories={categories}
                                categoryOffered={categoryOffered}
                                onNeedCategories={needCategories}
                                onRetryCategories={readCategories}
                                onRead={() => setReading(r.reportId)}
                                onDone={pages.reload}
                            />
                        ))}
                    </ul>
                )}
                {pages.status === 'error' && rows.length > 0 && <MarketUnavailable what="the next page" onRetry={pages.retry} />}
            </MarketCard>

            {(rows.length > 0 || pages.page > 1) && (
                <Pager
                    page={pages.page}
                    pages={null}
                    total={null}
                    hasNext={pages.hasOlder}
                    busy={pages.status === 'loading'}
                    noun="reports"
                    nounOne="report"
                    words="pages"
                    onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                    focusRef={headRef}
                    label="Report pages"
                />
            )}

            {reading !== null && <ReportedContractDialog reportId={reading} onClose={() => setReading(null)} />}
        </div>
    );
}

const errWords = (err: unknown): string | undefined => (err instanceof Error && err.message ? err.message : undefined);

function DeskRowView({ r, now, categories, categoryOffered, onNeedCategories, onRetryCategories, onRead, onDone }: {
    r: DeskReport;
    now: number;
    categories: Categories;
    categoryOffered: boolean;
    onNeedCategories: () => void;
    onRetryCategories: () => void;
    onRead: () => void;
    onDone: () => void;
}) {
    const { rpcAction } = useData();
    const { openMarketplace } = useNavActions();
    const { addToast } = useNotification();
    const ownOrgName = useOwnOrgName();
    const { currentUser, hasPermission } = useAuth();
    const [open, setOpen] = useState<DeskActChoice | null>(null);
    const [words, setWords] = useState('');
    const [categoryId, setCategoryId] = useState<number | null>(null);
    const [busy, setBusy] = useState(false);
    // One send at a time, whatever the presses: the state lands only after the render, the ref at once.
    const sendingRef = useRef(false);
    const openListing = (l: DeskReport['listing']) => { if (l) openMarketplace(null, { record: { kind: 'listing', id: l.id } }); };
    const waiting = isWaiting(r.status);
    const contractReport = r.contract !== null && r.listing === null;
    // Someone else leaves up or fixes the viewer's own listing (lib/ownRecord.ts), an admin excepted.
    const own = r.listing !== null && !r.listing.byOrg && r.listing.ownerId !== null && r.listing.ownerId === currentUser?.id && !hasPermission(OWN_RECORD_PERMISSION);
    const acts = actsFor(r, own);
    const problem = open?.needsWords ? wordsProblem(words) : null;
    const showCategory = open?.act === 'fix' && !contractReport && categoryOffered;
    const says = open !== null ? actSays(open.act, contractReport, categoryOffered) : null;
    useEffect(() => { if (showCategory) onNeedCategories(); }, [showCategory, onNeedCategories]);

    const choose = (a: DeskActChoice) => { setOpen((cur) => (cur?.act === a.act ? null : a)); setWords(''); setCategoryId(null); };
    /** A decision is a button (Take down in the risk tone); Under review and Send to the platform are links. */
    const actButton = (a: DeskActChoice) => {
        const chosen = open?.act === a.act;
        const decision = isDecision(a.act);
        const variant = !decision ? 'link' : a.tone === 'danger' ? 'danger' : chosen ? 'primary' : 'ghost';
        return (
            <ActionButton
                key={a.act}
                variant={variant}
                size="sm"
                className={cx('max-md:min-h-11', !decision && 'px-1', chosen && a.tone === 'danger' && 'bg-risk/10', chosen && !decision && 'underline underline-offset-4')}
                aria-expanded={a.needsWords || a.act === 'review' ? chosen : undefined}
                data-testid={`report-act-${a.act}`}
                data-variant={variant}
                onClick={() => choose(a)}
            >
                {a.label}
            </ActionButton>
        );
    };
    const send = async (act: DeskAct) => {
        if (sendingRef.current || (open?.needsWords && problem !== null)) return;
        sendingRef.current = true;
        setBusy(true);
        try {
            const call = actCall(act, r.reportId, words, categoryId);
            await rpcAction(call.action, call.payload);
            addToast(act === 'review' ? 'Under review' : 'Decided', null, '', { variant: 'success' });
            setOpen(null);
            onDone();
        } catch (err) {
            addToast(errWords(err) ?? "That didn't go through. Try again.", null, '', { variant: 'error' });
        } finally {
            setBusy(false);
            sendingRef.current = false;
        }
    };

    return (
        <li className="flex flex-col gap-3 px-4 py-3.5" data-testid="report-row" data-report-id={r.reportId} data-report-status={r.status}>
            <div className={cx('grid gap-x-5 gap-y-2.5', DESK_GRID)}>
                <div className="flex min-w-0 flex-col gap-1">
                    {r.listing !== null ? (
                        <>
                            {/* The listing page is not offered while the Marketplace is off: its title is words then, never a door home. */}
                            {categoryOffered ? (
                                <button type="button" className="min-h-6 max-w-full truncate text-left text-[13.5px] font-semibold text-ink hover:text-accent focus-visible:outline-2 focus-visible:outline-accent max-md:min-h-11" onClick={() => openListing(r.listing)} data-testid="report-listing">
                                    {r.listing.title}
                                </button>
                            ) : (
                                <span className="max-w-full truncate text-[13.5px] font-semibold text-ink" data-testid="report-listing">{r.listing.title}</span>
                            )}
                            <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-dim">
                                {r.listing.byOrg ? <OrgActorMark name={ownOrgName} /> : r.listing.ownerId !== null ? <MemberChip userId={r.listing.ownerId} density="inline" /> : <span>A former member</span>}
                                <span className="font-mono uppercase tracking-[0.04em]">{`${kindWord(r.listing.kind)} · ${listingTypeWord(r.listing.listingType)}`}</span>
                                {r.listing.waitingReports > 0 && <span className="font-mono tabular-nums text-ink-2" data-testid="report-count">{reportsWord(r.listing.waitingReports)}</span>}
                                {r.listing.takenDown ? <span className="text-risk">Taken down</span> : r.listing.hidden ? <span className="text-warn">Hidden</span> : null}
                            </span>
                        </>
                    ) : r.contract !== null ? (
                        <>
                            <span className="truncate text-[13.5px] font-semibold text-ink" data-testid="report-contract">{r.contract.title}</span>
                            <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-dim">
                                <span className="font-mono uppercase tracking-[0.04em]">{`Contract ${r.contract.reference}`}</span>
                                {waiting && <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={onRead} data-testid="report-read-contract">Read the contract</ActionButton>}
                            </span>
                        </>
                    ) : (
                        <span className="text-[13px] text-mute">The reported record is gone.</span>
                    )}
                </div>
                <div className="flex min-w-0 flex-col gap-1">
                    <span className={cx('font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em]', REASON_TONE[reasonTone(r.reason)])} data-tone={reasonTone(r.reason)} data-testid="report-reason">{reportReasonWord(r.reason)}</span>
                    {r.details && <p className="text-[12.5px] leading-snug text-mute whitespace-pre-wrap" data-capture="classified" data-testid="report-details">{r.details}</p>}
                </div>
                <div className="flex min-w-0 flex-col gap-1 lg:items-end">
                    {waiting ? (
                        <>
                            <span className="font-mono text-[11.5px] tabular-nums text-ink-2">{waitingWords(r.filedAt, now) ?? reportStatusWord(r.status)}</span>
                            <AgeStain days={waitingDays(r.filedAt, now)} className="w-20" />
                            {r.status === 'reviewing' && <span className="text-[11.5px] text-warn" data-testid="report-under-review">Under review</span>}
                        </>
                    ) : (
                        <span className="text-[11.5px] text-mute">{`${reportStatusWord(r.status)}${dayWords(r.decidedAt) ? ` · ${dayWords(r.decidedAt)}` : ''}`}</span>
                    )}
                </div>
                {acts.length > 0 && (
                    // 1k's Decision column from xl (under the row below it): the decisions as buttons, Take down in the
                    // risk tone; Under review and Send to the platform as links, kept together at the right.
                    <div className="flex flex-wrap items-center gap-2 lg:col-span-3 xl:col-span-1 xl:content-start xl:justify-end" role="group" aria-label="Decide this report" data-testid="report-acts">
                        {acts.filter((a) => isDecision(a.act)).map((a) => actButton(a))}
                        <span className="ml-auto flex flex-wrap items-center justify-end gap-x-3 xl:basis-full">
                            {acts.filter((a) => !isDecision(a.act)).map((a) => actButton(a))}
                        </span>
                    </div>
                )}
            </div>

            {!waiting && r.decisionWords && (
                <p className="rounded-[9px] bg-well px-3 py-2 text-[12.5px] leading-snug text-ink-2 whitespace-pre-wrap" data-capture="classified" data-testid="report-decision-words">{r.decisionWords}</p>
            )}

            {open !== null && (
                <div className="flex flex-col gap-3 rounded-[11px] border border-line-2 bg-well/60 p-3.5" data-testid="report-decide" data-act={open.act}>
                    {says && <p className={"text-[12.5px] text-mute"} data-testid="report-act-says">{says}</p>}
                    {open.needsWords && (
                        <Field label={'Words the reporter reads'} required aside={`${count(words.trim().length)} of ${count(DECISION_WORDS_MAX)}`}>
                            <TextArea value={words} rows={3} maxLength={DECISION_WORDS_MAX} onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setWords(e.target.value)} data-capture="classified" data-testid="report-words" />
                        </Field>
                    )}
                    {showCategory && (
                        <Field label="Category" control={categories.state !== 'failed'}>
                            {categories.state === 'failed' ? (
                                <MarketUnavailable what="the categories" onRetry={onRetryCategories} className="rounded-[9px] border border-line-2 bg-panel px-3 py-2.5" data-testid="report-category-unavailable" />
                            ) : (
                                <Select value={categoryId === null ? '' : String(categoryId)} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setCategoryId(e.target.value === '' ? null : Number(e.target.value))} data-testid="report-category">
                                    <option value="">Leave it as it is</option>
                                    {categories.state === 'ready' && categories.list.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                                </Select>
                            )}
                        </Field>
                    )}
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        <ActionButton variant="ghost" size="md" className="max-md:min-h-11" onClick={() => setOpen(null)}>Cancel</ActionButton>
                        {/* The send renders only once the words are written: hidden, never greyed. */}
                        {problem === null && (
                            <ActionButton variant={open.tone === 'danger' ? 'danger' : 'primary'} size="md" className="max-md:min-h-11" loading={busy} onClick={() => { void send(open.act); }} data-testid="report-send">
                                {open.act === 'review' ? 'Put under review' : open.label}
                            </ActionButton>
                        )}
                    </div>
                </div>
            )}
        </li>
    );
}
