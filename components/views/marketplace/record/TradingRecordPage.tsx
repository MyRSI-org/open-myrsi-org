import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useNavActions } from '../../../../contexts/useNavActions';
import type { MyListingsView, TraderRating, TraderRecordView } from '../../../../lib/marketplaceReads';
import { ActionButton, Fact, MemberChip, OrgActorMark, RatingDial, Segmented } from '../../../shared/ui';
import CursorPager from '../../../shared/CursorPager';
import PageTop from '../../../shared/PageTop';
import { cursorPaged, useRecordPages } from '../../../shared/recordPages';
import { MarketCard, MarketSkeleton, MarketUnavailable, TraderMark } from '../shared/marketParts';
import { cancelledWords, count, deliveredDetail, deliveredWords, listingTypeWord, priceWords, replyWords, reportReasonWord } from '../shared/marketWords';
import { statusWord } from '../listings/listingModel';
import { useOwnOrgName } from '../shared/useOwnOrgName';
import { dayWords } from '../contracts/contractModel';
import {
    SUBJECT_WORDS, landMyListings, landRecord, landReports, ratedWords, raterWords, recordQuery, reportOutcomeWord, stars, type MyReportRow, type RecordSubject,
    type TraderOf,
} from './recordModel';

/**
 * The viewer's own or the org's, one at a time and never both (acting for the org builds the org's record; the member's stays
 * their own). The rating dial with its count, completed, delivered of accepted, the typical reply and cancellations as a
 * count (never a penalty, never a ranking, never a label); what buyers said, a page at a time, each in their words, the rater
 * named only where the read names one of ours. On the viewer's own record, their reports and each outcome in the decider's
 * words (`marketplace:my_reports`) and their own listings in any state (`marketplace:my_listings`, the v15 profile tab's
 * list). Another trader's record is asked by what the viewer met them through, a listing or a contract, never by a member id:
 * that record alone, no choice of whose, no reports and no listings. Unavailable in words with Try again where a read failed
 * (older ratings too); "none" only on a read that succeeded. While the Marketplace is off for the viewer it is their reports
 * alone, live work the server keeps open (`my_reports`), each target in words: no record, no listings, no switch.
 */
type Load<T> = { state: 'loading' } | { state: 'ready'; data: T } | { state: 'failed' };

function Said({ r }: { r: TraderRating }) {
    const who = raterWords(r);
    return (
        <li className="flex flex-col gap-1.5 border-b border-line-2 px-4 py-3.5 last:border-b-0" data-testid="record-rating">
            {r.feedback
                ? <p className="font-serif text-[14px] leading-[1.6] text-ink" data-capture="classified">{`"${r.feedback}"`}</p>
                : <p className="text-[12.5px] text-dim">No words left.</p>}
            <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[10px] uppercase tracking-[0.06em] text-dim">
                <span className="tabular-nums text-accent" aria-label={`${r.stars} of 5`}>{stars(r.stars)}</span>
                <span aria-hidden="true">·</span>
                {'memberId' in who ? <MemberChip userId={who.memberId} density="inline" link="none" /> : <span>{who.words}</span>}
                {r.contractTitle && <><span aria-hidden="true">·</span><span className="normal-case tracking-normal" data-testid="record-rating-title">{r.contractTitle}</span></>}
                <span aria-hidden="true">·</span>
                <span>{dayWords(r.createdAt) ?? ''}</span>
            </p>
        </li>
    );
}

export default function TradingRecordPage({ of = null, reportsOnly = false }: { of?: TraderOf | null; reportsOnly?: boolean }) {
    const { rpcAction } = useData();
    const { currentUser } = useAuth();
    const { openMarketplace } = useNavActions();
    const ownOrgName = useOwnOrgName();
    const [subject, setSubject] = useState<RecordSubject>('mine');
    const viewerId = currentUser?.id ?? null;
    const viewerOrg = currentUser?.organizationId ?? null;
    const query = useMemo(() => (reportsOnly ? null : of ?? recordQuery(subject, { id: viewerId, organizationId: viewerOrg })), [reportsOnly, of, subject, viewerId, viewerOrg]);
    const own = of === null;
    const mine = own && subject === 'mine';

    // Each answer is held under the ask it answers, so a stale one is never drawn under another subject.
    const [nonce, setNonce] = useState(0);
    const key = `${JSON.stringify(query)}|${nonce}`;
    const [got, setGot] = useState<{ key: string; load: Load<TraderRecordView> } | null>(null);
    useEffect(() => {
        if (!query) return undefined;
        let gone = false;
        rpcAction('marketplace:trader_record', query).then(
            (raw: unknown) => { if (!gone) { const data = landRecord(raw); setGot({ key, load: data ? { state: 'ready', data } : { state: 'failed' } }); } },
            () => { if (!gone) setGot({ key, load: { state: 'failed' } }); },
        );
        return () => { gone = true; };
    }, [rpcAction, query, key]);
    const record: Load<TraderRecordView> = !query ? { state: 'failed' } : got?.key === key ? got.load : { state: 'loading' };

    // The viewer's own reports, on their own record only.
    const [reportsNonce, setReportsNonce] = useState(0);
    const [reportsGot, setReportsGot] = useState<{ nonce: number; load: Load<{ reports: MyReportRow[]; next: number | null }> } | null>(null);
    useEffect(() => {
        if (!mine) return undefined;
        let gone = false;
        rpcAction('marketplace:my_reports', {}).then(
            (raw: unknown) => { if (!gone) { const data = landReports(raw); setReportsGot({ nonce: reportsNonce, load: data ? { state: 'ready', data } : { state: 'failed' } }); } },
            () => { if (!gone) setReportsGot({ nonce: reportsNonce, load: { state: 'failed' } }); },
        );
        return () => { gone = true; };
    }, [rpcAction, mine, reportsNonce]);
    const reports: Load<{ reports: MyReportRow[]; next: number | null }> = reportsGot?.nonce === reportsNonce ? reportsGot.load : { state: 'loading' };
    // The reports on the kit Pager: page 1 is the read's, an older page my_reports' cursor (under the read it follows); one
    // that fails is said, Try again.
    const firstReports = reports.state === 'ready' ? { rows: reports.data.reports, next: reports.data.next } : null;
    const reportPages = useRecordPages<MyReportRow, number>(firstReports, async (after) => {
        const page = landReports(await rpcAction('marketplace:my_reports', { after }));
        if (!page) throw new Error('marketplace:my_reports: the older reports were not read');
        return { rows: page.reports, next: page.next };
    }, reports.state === 'ready' ? reports.data : null);
    const reportRows = reports.state === 'ready' ? reportPages.rows : [];

    // The viewer's own listings, on their own record only.
    const [listingsNonce, setListingsNonce] = useState(0);
    const [listingsGot, setListingsGot] = useState<{ nonce: number; load: Load<MyListingsView> } | null>(null);
    useEffect(() => {
        if (!mine || reportsOnly) return undefined;
        let gone = false;
        rpcAction('marketplace:my_listings', {}).then(
            (raw: unknown) => { if (!gone) { const data = landMyListings(raw); setListingsGot({ nonce: listingsNonce, load: data ? { state: 'ready', data } : { state: 'failed' } }); } },
            () => { if (!gone) setListingsGot({ nonce: listingsNonce, load: { state: 'failed' } }); },
        );
        return () => { gone = true; };
    }, [rpcAction, mine, reportsOnly, listingsNonce]);
    const myListings: Load<MyListingsView> = listingsGot?.nonce === listingsNonce ? listingsGot.load : { state: 'loading' };

    const data = record.state === 'ready' ? record.data : null;
    // What they said on the kit Pager: page 1 is the record's, an older page the same read past the last rating shown.
    const firstRatings = data ? { rows: data.ratings, next: data.next } : null;
    const ratingPages = useRecordPages<TraderRating, number>(firstRatings, async (after) => {
        const page = query ? landRecord(await rpcAction('marketplace:trader_record', { ...query, after })) : null;
        if (!page) throw new Error('marketplace:trader_record: the older ratings were not read');
        return { rows: page.ratings, next: page.next };
    }, data);
    const ratings = ratingPages.rows;
    // A new page of ratings or reports takes the focus at its top, and brings it into view (PageTop, the kit Pager's focusRef).
    const ratingsRef = useRef<HTMLHeadingElement | null>(null);
    const reportsRef = useRef<HTMLHeadingElement | null>(null);
    const name = data?.trader.kind === 'org' ? (data.trader.own ? ownOrgName : data.trader.name) : null;

    return (
        <div className="flex flex-col gap-4" data-testid="marketplace-record" data-record-subject={own ? subject : 'trader'}>
            {own && !reportsOnly && (
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="font-mono text-[10.5px] uppercase tracking-[0.1em] text-dim" data-testid="record-whose">{subject === 'org' ? 'The org, not a member' : 'You, not the org'}</p>
                    <Segmented
                        label="Whose record"
                        options={[{ value: 'mine', label: SUBJECT_WORDS.mine }, { value: 'org', label: SUBJECT_WORDS.org }]}
                        value={subject}
                        onChange={(v) => setSubject(v === 'org' ? 'org' : 'mine')}
                        data-testid="record-subject"
                    />
                </div>
            )}

            {!reportsOnly && record.state === 'loading' && <div className="rounded-[11px] border border-line bg-panel"><MarketSkeleton rows={5} label="Loading the trading record" /></div>}
            {!reportsOnly && record.state === 'failed' && (
                <div className="rounded-[11px] border border-line bg-panel"><MarketUnavailable what="the trading record" onRetry={() => setNonce((n) => n + 1)} data-testid="record-unavailable" /></div>
            )}
            {data && (
                <div className="flex flex-col gap-4" data-testid="record-body">
                    <section className="flex flex-wrap items-center gap-x-8 gap-y-5 rounded-[11px] border border-line bg-panel px-5 py-5" aria-label="The record" data-testid="record-head">
                        <div className="flex min-w-0 flex-col gap-2">
                            <p className="font-mono text-[10.5px] font-semibold uppercase tracking-[0.16em] text-accent">{`Trading record${name ? ` · ${name}` : ''}`}</p>
                            {data.trader.kind === 'org'
                                ? <OrgActorMark density="tile" name={name ?? ''} />
                                : <TraderMark face={data.trader} ownOrgName={ownOrgName} link="none" />}
                        </div>
                        <RatingDial mean={data.record.rating.mean} count={data.record.rating.count} size={64} />
                        <div className="grid flex-1 basis-[320px] grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
                            <Fact layout="stat" size="md" figure={count(data.record.completed)} label="Completed" data-testid="record-completed" />
                            <Fact layout="stat" size="md" figure={deliveredWords(data.record)} label={deliveredDetail(data.record)} data-testid="record-delivered" />
                            <Fact layout="stat" size="md" figure={replyWords(data.record)} label="Typical reply" data-testid="record-reply" />
                            <Fact layout="stat" size="md" figure={cancelledWords(data.record)} label="Cancelled" data-testid="record-cancelled" />
                        </div>
                    </section>

                    <div className="flex min-w-0 flex-col">
                    <MarketCard title={own && subject === 'org' ? 'What buyers said' : 'What they said'} icon="fa-quote-left" aside={ratedWords(data.record.rating.count)} data-testid="record-said">
                        <PageTop headRef={ratingsRef} shown={cursorPaged(ratingPages)}>{`Ratings, page ${ratingPages.page}`}</PageTop>
                        {ratings.length === 0
                            ? <p className="px-4 py-3.5 text-[12.5px] text-mute" data-testid="record-said-none">No ratings yet.</p>
                            : <ul key={ratingPages.page} className="flex flex-col" data-testid="record-ratings">{ratings.map((r) => <Said key={r.id} r={r} />)}</ul>}
                        {ratingPages.status === 'error' && (
                            <MarketUnavailable what="the older ratings" onRetry={ratingPages.retry} className="border-t border-line-2" data-testid="record-older-unavailable" />
                        )}
                    </MarketCard>
                    <CursorPager pages={ratingPages} noun="ratings" nounOne="rating" label="Rating pages" focusRef={ratingsRef} className="mt-3" />
                    </div>
                </div>
            )}

            {mine && !reportsOnly && (
                <MarketCard title="Your listings" icon="fa-tags" data-testid="record-listings">
                    {myListings.state === 'loading' && <MarketSkeleton rows={2} label="Loading your listings" />}
                    {myListings.state === 'failed' && <MarketUnavailable what="your listings" onRetry={() => setListingsNonce((n) => n + 1)} data-testid="record-listings-unavailable" />}
                    {myListings.state === 'ready' && (myListings.data.rows.length === 0
                        ? <p className="px-4 py-3.5 text-[12.5px] text-mute" data-testid="record-listings-none">{"You haven't listed anything."}</p>
                        : (
                            <ul className="flex flex-col">
                                {myListings.data.rows.map((l) => (
                                    <li key={l.id} className="border-b border-line-2 last:border-b-0" data-testid="record-listing" data-status={l.status}>
                                        <button
                                            type="button"
                                            className="flex w-full min-w-0 items-center gap-3 px-4 py-3 text-left hover:bg-well focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 max-md:min-h-11"
                                            onClick={() => openMarketplace(null, { record: { kind: 'listing', id: l.id } })}
                                        >
                                            <span className="flex min-w-0 flex-1 flex-col gap-1">
                                                <span className="truncate text-[13px] font-semibold text-ink">{l.title}</span>
                                                <span className="truncate font-mono text-[10px] uppercase tracking-[0.06em] text-dim">{`${listingTypeWord(l.listingType)} · ${statusWord(l.status) ?? 'On sale'}`}</span>
                                            </span>
                                            <span className="shrink-0 font-mono text-[12px] tabular-nums text-ink-2">{priceWords(l.priceUec, l.priceType, null).unit}</span>
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        ))}
                    {myListings.state === 'ready' && myListings.data.more && (
                        <p className="border-t border-line-2 px-4 py-2.5 text-[12px] text-dim" data-testid="record-listings-more">Your newest listings are shown here; older ones are not.</p>
                    )}
                </MarketCard>
            )}

            {mine && (
                <div className="flex min-w-0 flex-col">
                <MarketCard title="Your reports" icon="fa-flag" data-testid="record-reports">
                    {reports.state === 'loading' && <MarketSkeleton rows={2} label="Loading your reports" />}
                    {reports.state === 'failed' && <MarketUnavailable what="your reports" onRetry={() => setReportsNonce((n) => n + 1)} data-testid="record-reports-unavailable" />}
                    {reports.state === 'ready' && <PageTop headRef={reportsRef} shown={cursorPaged(reportPages)}>{`Your reports, page ${reportPages.page}`}</PageTop>}
                    {reports.state === 'ready' && (reports.data.reports.length === 0
                        ? <p className="px-4 py-3.5 text-[12.5px] text-mute" data-testid="record-reports-none">You haven't reported anything.</p>
                        : (
                            <ul key={reportPages.page} className="flex flex-col" data-testid="record-report-lines">
                                {reportRows.map((r) => (
                                    <li key={r.reportId} className="flex flex-col gap-1.5 border-b border-line-2 px-4 py-3 last:border-b-0" data-testid="record-report">
                                        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink">
                                            {reportsOnly
                                                ? <span>{r.contractId ? 'A contract' : r.listingId ? 'A listing' : 'A listing that has gone'}</span>
                                                : r.contractId
                                                ? <ActionButton variant="link" size="sm" onClick={() => openMarketplace(null, { record: { kind: 'contract', id: r.contractId as string } })}>A contract</ActionButton>
                                                : r.listingId
                                                    ? <ActionButton variant="link" size="sm" onClick={() => openMarketplace(null, { record: { kind: 'listing', id: r.listingId as string } })}>A listing</ActionButton>
                                                    : <span>A listing that has gone</span>}
                                            <span className="text-mute">{reportReasonWord(r.reason)}</span>
                                            <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-dim">{`Filed ${dayWords(r.filedAt) ?? ''}`.trim()}</span>
                                            <span className="ml-auto font-mono text-[10px] font-semibold uppercase tracking-[0.08em] text-accent" data-testid="record-report-outcome">{reportOutcomeWord(r.outcome)}</span>
                                        </p>
                                        {r.words && <p className="text-[12.5px] leading-snug text-mute" data-capture="classified" data-testid="record-report-words">{r.words}</p>}
                                    </li>
                                ))}
                            </ul>
                        ))}
                    {reports.state === 'ready' && reportPages.status === 'error' && (
                        <MarketUnavailable what="your older reports" onRetry={reportPages.retry} className="border-t border-line-2" data-testid="record-reports-older-unavailable" />
                    )}
                </MarketCard>
                {reports.state === 'ready' && <CursorPager pages={reportPages} noun="reports" nounOne="report" label="Report pages" focusRef={reportsRef} className="mt-3" />}
                </div>
            )}
        </div>
    );
}
