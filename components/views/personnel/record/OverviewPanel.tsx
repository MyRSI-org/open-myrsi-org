import React, { ReactNode, useMemo } from 'react';
import { ActionButton, AwardSeal, MemberChip, MonoLabel, RankInsignia, RibbonRack, Timeline, WithheldSummary } from '../../../shared/ui';
import { NEEDS_REVIEW_WORDS } from '../../../../lib/certCurrency';
import type { FormatPrefs } from '../../../../lib/time';
import type { PersonnelRecord } from '../../../../types';
import type { ConductEntry } from './ConductSection';
import { HISTORY_PART_FAILED, HistoryEntry, REQUESTS_WITHHELD_HOW, type HistoryOpeners } from './HistoryStream';
import PrivateCard from './PrivateCard';
import RecordBand from './RecordBand';
import RecordSection, { EmptyLine, TRY_AGAIN } from './RecordSection';
import SpecialisationsSection from './SpecialisationsSection';
import OfficeGrantsSection from './OfficeGrantsSection';
import YourCasesSection from './YourCasesSection';
import OnboardingSection from './OnboardingSection';
import { buildHistory, dayMonthYear, historyInView } from './recordFormat';
import type { HistoryMoreMap } from './useHistoryPages';
import type { GovMemberSeat } from '../../../../lib/governmentReads';
import type { GovRead } from '../../government/shell/useGovRead';
import { useAuth } from '../../../../contexts/AuthContext';
import { ownOfficePermissions, useMemberSeats } from './memberSeats';

/**
 * The strip of at most three figures, then two independent stacks by the file's own width (`@3xl/record`), so a short
 * card never sits beside a hole: on the left what the member is proud of and what they did lately (Awards: the ribbon
 * rack beside the latest citation, then the certificates as AwardSeal rows; Latest service), on the right who they are
 * now (Posts held, Specialisations) and the Private card (conduct, clearance history and their own notes, folded). Each
 * part keeps its server gate: a part the viewer may not read is absent, one that could not be read says so, never an
 * empty list or a 0.
 */

/** Latest service: this many of the history's newest rows; a reader with no staff tools on someone else's sees fewer. */
export const LATEST_SHOWN = 8;
export const LATEST_SHOWN_PEER = 6;

interface OverviewPanelProps {
    /** The record as the server sent it (the band and the cards). */
    record: PersonnelRecord;
    /** The history as paged so far (Latest service shows what the Service tab opens on). */
    history: PersonnelRecord;
    more: HistoryMoreMap;
    now: number;
    prefs: FormatPrefs;
    onRetry: () => void;
    openers?: HistoryOpeners;
    /** A staff viewer (the record has staff tools for them) sees as many latest rows as the member does. */
    staff: boolean;
    /** The Service tab's count, or null (the link then names no number). */
    serviceCount: number | null;
    /** The Awards tab, or absent where the record draws no tabs and its mount follows none (the link is not drawn). */
    onOpenAwards?: () => void;
    onOpenHistory?: () => void;
    onEditSpecialisations?: () => void;
    /** Sections another module mounts on Overview (the left stack's foot). */
    extras?: ReactNode;
    /** The conduct entries' slot. */
    conductActions?: (entry: ConductEntry) => ReactNode;
}

/** A way to another tab reads as a link with an arrow (navigation, never a filter). */
const ARROW = <i className="fa-solid fa-arrow-right text-[10px]" />;

/** Awards at a glance: the rack beside the latest citation, then the certificates as seals; the whole list is the Awards tab. */
function AwardsGlance({ record, prefs, onOpen, enterIndex }: { record: PersonnelRecord; prefs: FormatPrefs; onOpen?: () => void; enterIndex: number }) {
    const commendations = [...record.commendations].sort((a, b) => (a.awardedAt < b.awardedAt ? 1 : a.awardedAt > b.awardedAt ? -1 : 0));
    const certifications = [...record.certifications].sort((a, b) => (a.awardedAt < b.awardedAt ? 1 : a.awardedAt > b.awardedAt ? -1 : 0));
    const latest = commendations[0] ?? null;
    const count = commendations.length + certifications.length;
    return (
        <RecordSection
            id="record-awards-glance"
            title="Awards"
            owner="personnel"
            count={count}
            enterIndex={enterIndex}
            actions={count > 0 && onOpen ? (
                <ActionButton variant="link" size="sm" onClick={onOpen} trailing={ARROW}>All citations</ActionButton>
            ) : undefined}
        >
            {count === 0 ? (
                <EmptyLine>None yet.</EmptyLine>
            ) : (
                <div className="flex flex-col gap-4">
                    {latest && (
                        <div className="grid grid-cols-1 @xl/record:grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-3 items-start">
                            <div className="flex flex-col gap-2 min-w-0">
                                <RibbonRack items={commendations.map((c) => ({ key: `glance-${c.id}-${c.awardedAt}`, name: c.name, imageUrl: c.imageUrl, icon: c.icon }))} className="w-fit max-w-full" />
                                <span className="font-mono text-[11px] text-mute tabular-nums">{`${commendations.length} ${commendations.length === 1 ? 'commendation' : 'commendations'}`}</span>
                            </div>
                            <div className="min-w-0" data-latest-citation="">
                                <MonoLabel size="xs" tone="faint" as="p">{`Latest · ${dayMonthYear(latest.awardedAt, prefs.timezone)}`}</MonoLabel>
                                <p className="mt-1 text-[13.5px] font-semibold text-ink">{latest.name}</p>
                                {latest.citation && <p className="mt-0.5 font-serif text-[15px] leading-snug text-ink-2 wrap-break-word line-clamp-3">{`“${latest.citation}”`}</p>}
                                {latest.awardedBy && !latest.byFormer && (
                                    <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-mute">Awarded by <MemberChip person={latest.awardedBy} density="inline" /></p>
                                )}
                                {latest.byFormer && <p className="mt-1.5 text-[12px] text-mute" data-latest-former="">Awarded by a former member</p>}
                            </div>
                        </div>
                    )}
                    {certifications.length > 0 && (
                        <div className={latest ? 'pt-3 border-t border-line-2' : ''}>
                            <p className="mb-2 flex items-center gap-2"><span className="text-[13px] font-semibold text-ink">Certifications</span><span className="font-mono text-[12px] text-mute tabular-nums">{certifications.length}</span></p>
                            <ul className="grid grid-cols-1 @xl/record:grid-cols-2 gap-x-6 gap-y-3" aria-label="Certifications held">
                                {certifications.map((c) => (
                                    <li key={`${c.id}-${c.awardedAt}`} className="min-w-0" data-cert-seal={c.id}>
                                        <AwardSeal
                                            name={c.name}
                                            issuer={c.byFormer ? 'a former member' : c.awardedBy ? <MemberChip person={c.awardedBy} density="inline" /> : undefined}
                                            when={dayMonthYear(c.awardedAt, prefs.timezone)}
                                        />
                                        {c.needsReview === true && <MonoLabel size="xs" tone="warn" className="mt-1 ml-[38px] block" data-testid="certification-needs-review">{NEEDS_REVIEW_WORDS}</MonoLabel>}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </div>
            )}
        </RecordSection>
    );
}

/** Latest service: the history's newest rows (the same rows, the same horizon), and the way to all of it. */
function LatestService({ history, more, prefs, openers, shown, serviceCount, onOpen, onRetry, enterIndex }: {
    history: PersonnelRecord; more: HistoryMoreMap; prefs: FormatPrefs; openers?: HistoryOpeners; shown: number; serviceCount: number | null; onOpen?: () => void; onRetry: () => void; enterIndex: number;
}) {
    const rows = useMemo(() => historyInView(buildHistory(history), more, 'all').cut.slice(0, shown), [history, more, shown]);
    // A part that could not be read says so here too: never a short list read as the whole.
    const failed = [history.operations, history.requests, history.positions, history.events].some((r) => r?.state === 'unavailable');
    // A peer reads a request count and no rows: those requests are withheld, never "nothing on record".
    const reqCount = history.counts.requests.state === 'ok' ? history.counts.requests.data : 0;
    const withheld = history.requests.state === 'ok' && history.requests.data === null ? reqCount : 0;
    return (
        <RecordSection
            id="record-latest"
            title="Latest service"
            owner="personnel"
            enterIndex={enterIndex}
            actions={onOpen ? (
                <ActionButton variant="link" size="sm" onClick={onOpen} trailing={ARROW}>
                    {serviceCount !== null ? `Full history · ${serviceCount.toLocaleString('en-GB')}` : 'Full history'}
                </ActionButton>
            ) : undefined}
        >
            {rows.length === 0 && !failed && withheld === 0 ? (
                <EmptyLine>Nothing on record yet.</EmptyLine>
            ) : rows.length > 0 && (
                <Timeline label="Latest service entries">
                    {rows.map((r) => <HistoryEntry key={r.key} row={r} prefs={prefs} openers={openers} />)}
                </Timeline>
            )}
            {rows.length === 0 && withheld > 0 && (
                <WithheldSummary
                    withheld={withheld}
                    total={withheld}
                    what="entries"
                    reasons={[{ count: withheld, mechanism: 'Outside your access', how: REQUESTS_WITHHELD_HOW }]}
                />
            )}
            {failed && (
                <p className="mt-2 flex flex-wrap items-center gap-x-3 text-[12.5px] text-mute" role="status">
                    <span>{HISTORY_PART_FAILED}</span>
                    <ActionButton variant="link" size="sm" onClick={onRetry}>{TRY_AGAIN}</ActionButton>
                </p>
            )}
        </RecordSection>
    );
}

/**
 * Posts held: every post the member holds now (the record's subject, so it is never a section that failed), each with the day
 * it began when the postings were read, then the rank with the day of its latest change when the changes were. Their Government
 * seats too, read live (`gov_member_seats`) only when the postings carry an open Government seat (the server lists those only
 * while Government is on and the viewer holds gov:view): a seat past its recorded term or in an abolished office is not a post
 * held. Each links its office record by address; the record decides who may open it, and the link is drawn only where the
 * viewer may open Government (`openers.office`). The seats are the Overview's one read (`govRead`, memberSeats.ts), drawn here
 * only when `anyGovSeat`.
 */
function PostsHeld({ record, prefs, enterIndex, openers, govRead }: { record: PersonnelRecord; prefs: FormatPrefs; enterIndex: number; openers?: HistoryOpeners; govRead: GovRead<GovMemberSeat[]> }) {
    const tz = prefs.timezone;
    const anyGovSeat = postsReadSeats(record);
    // The read is shared: Posts held draws it only when its own gate wants the seats.
    const seats = anyGovSeat && govRead.state.status === 'ok' ? govRead.state.data : [];
    const seatsFailed = anyGovSeat && govRead.state.status === 'error';
    // While the seats are read nothing is counted and nothing is said to be empty: the count and "None yet." wait.
    const seatsReading = anyGovSeat && govRead.state.status === 'loading';
    const held = record.positions.state === 'ok' ? record.positions.data.filter((p) => !p.endedAt) : [];
    const since = (name: string): string | null => {
        const p = held.find((h) => h.positionName === name);
        return p ? p.startedAt : null;
    };
    const rankName = record.subject.rank?.name ?? null;
    const rankAt = rankName && record.events.state === 'ok'
        ? record.events.data.filter((e) => e.kind === 'rank').reduce<string | null>((acc, e) => (acc === null || e.at > acc ? e.at : acc), null)
        : null;
    const posts = record.subject.positions;
    return (
        <RecordSection id="record-posts" title="Posts held" owner="people" count={seatsReading ? undefined : posts.length + seats.length} enterIndex={enterIndex}>
            {posts.length === 0 && seats.length === 0 && !rankName && !seatsFailed ? (
                seatsReading ? <span className="block h-5" aria-busy="true" data-testid="posts-gov-reading" /> : <EmptyLine>None yet.</EmptyLine>
            ) : (
                <ul className="flex flex-col gap-2.5">
                    {posts.map((p) => {
                        const at = since(p.name);
                        return (
                            <li key={p.id} className="flex items-baseline justify-between gap-3 min-w-0">
                                <span className="min-w-0 flex items-baseline gap-2.5">
                                    <span aria-hidden="true" className="size-2 shrink-0 translate-y-[-1px] rounded-full bg-ok ring-3 ring-ok/20" />
                                    <span className="truncate text-[13px] font-medium text-ink">{p.name}</span>
                                </span>
                                {at && <span className="shrink-0 font-mono text-[11px] text-mute tabular-nums">{`since ${dayMonthYear(at, tz)}`}</span>}
                            </li>
                        );
                    })}
                    {seats.map((s) => (
                        // A seat's name wraps whole (never cut); its branch and the day it began on one quiet line under it.
                        <li key={`gov-${s.holderId}`} className="flex items-baseline gap-2.5 min-w-0" data-post-office={s.office.id}>
                            <span aria-hidden="true" className="size-2 shrink-0 translate-y-[-1px] rounded-full bg-ok ring-3 ring-ok/20" />
                            <span className="min-w-0">
                                {openers?.office ? (
                                    <a
                                        href={`?view=government&page=overview&office=${s.office.id}`}
                                        className="block break-words text-[13px] font-medium text-ink underline-offset-2 hover:text-accent hover:underline"
                                        onClick={(e) => { e.preventDefault(); openers.office?.(s.office.id); }}
                                        data-testid="post-office-link"
                                    >
                                        {s.office.name}
                                    </a>
                                ) : (
                                    <span className="block break-words text-[13px] font-medium text-ink">{s.office.name}</span>
                                )}
                                <span className="block text-[12px] text-mute" data-testid="post-office-facts">
                                    {`${s.branchName ?? 'Government'} · since ${dayMonthYear(s.startedAt, tz)}`}
                                </span>
                            </span>
                        </li>
                    ))}
                    {seatsFailed && (
                        <li className="flex flex-wrap items-center gap-x-3 text-[12.5px] text-mute" role="status" data-testid="posts-gov-unavailable">
                            <span>{"Government posts couldn't be read."}</span>
                            <ActionButton variant="link" size="sm" onClick={() => { void govRead.reload(); }}>{TRY_AGAIN}</ActionButton>
                        </li>
                    )}
                    {rankName && (
                        <li className={`flex items-center justify-between gap-3 min-w-0 ${posts.length + seats.length > 0 ? 'pt-2.5 border-t border-line-2' : ''}`} data-posts-rank="">
                            <span className="flex min-w-0 items-center gap-2">
                                <RankInsignia src={record.subject.rank?.iconUrl} size="sm" align="start" className="-my-1" />
                                <span className="truncate text-[13px] text-ink-2">{rankName}</span>
                            </span>
                            {rankAt && <span className="shrink-0 font-mono text-[11px] text-mute tabular-nums">{`since ${dayMonthYear(rankAt, tz)}`}</span>}
                        </li>
                    )}
                </ul>
            )}
        </RecordSection>
    );
}

/** Posts held draws Government seats only when the postings carry an open one (listed only while Government is on, to gov:view). */
const postsReadSeats = (record: PersonnelRecord): boolean =>
    record.positions.state === 'ok' && record.positions.data.some((p) => p.kind === 'government' && !p.endedAt);

export default function OverviewPanel({
    record, history, more, prefs, onRetry, openers, staff, serviceCount, onOpenAwards, onOpenHistory, onEditSpecialisations, extras, conductActions,
}: OverviewPanelProps) {
    const shown = record.subject.isSelf || staff ? LATEST_SHOWN : LATEST_SHOWN_PEER;
    // The member's seats are read once for both parts that draw them (Posts held; From your offices, your own record alone,
    // when an office gives you anything), each under its own gate.
    const { currentUser } = useAuth();
    const grantsReadSeats = record.subject.isSelf && (ownOfficePermissions(currentUser, record.subject.id)?.length ?? 0) > 0;
    const seatsRead = useMemberSeats(record.subject.id, postsReadSeats(record) || grantsReadSeats);
    return (
        <>
            <RecordBand record={record} timeZone={prefs.timezone} />
            {/* Two independent stacks: a card's height never leaves a hole beside it. */}
            <div className="grid grid-cols-1 @3xl/record:grid-cols-[minmax(0,1fr)_300px] @5xl/record:grid-cols-[minmax(0,1fr)_340px] gap-[14px] items-start" data-overview-grid="">
                <div className="flex flex-col gap-[14px] min-w-0" data-overview-stack="main">
                    <AwardsGlance record={record} prefs={prefs} onOpen={onOpenAwards} enterIndex={0} />
                    <LatestService history={history} more={more} prefs={prefs} openers={openers} shown={shown} serviceCount={serviceCount} onOpen={onOpenHistory} onRetry={onRetry} enterIndex={1} />
                    {extras}
                </div>
                <div className="flex flex-col gap-[14px] min-w-0" data-overview-stack="side">
                    {/* The open onboarding track, sent to the member and its sponsor only (the sponsor ticks). */}
                    {record.onboarding && <OnboardingSection read={record.onboarding} isSelf={record.subject.isSelf} prefs={prefs} onRetry={onRetry} enterIndex={1} />}
                    <PostsHeld record={record} prefs={prefs} enterIndex={1} openers={openers} govRead={seatsRead} />
                    {/* What reaches you only through an office (your own record alone; nothing drawn when none). */}
                    {record.subject.isSelf && <OfficeGrantsSection memberId={record.subject.id} timeZone={prefs.timezone} enterIndex={2} openOffice={openers?.office} seatsRead={seatsRead} />}
                    {/* The cases you are in (your own record alone, by a viewer who may open one; nothing drawn when none). */}
                    {record.subject.isSelf && openers?.courtCase && <YourCasesSection openCase={openers.courtCase} timeZone={prefs.timezone} enterIndex={2} />}
                    <SpecialisationsSection rows={record.specialisations} loading={false} onEdit={onEditSpecialisations} enterIndex={2} />
                    {/* w6: conduct, clearance history and the member's own notes, folded, each only as the server sent it. */}
                    <PrivateCard record={record} prefs={prefs} onRetry={onRetry} enterIndex={3} openers={openers} conductActions={conductActions} />
                </div>
            </div>
        </>
    );
}
