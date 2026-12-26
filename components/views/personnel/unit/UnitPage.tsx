import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DutyShiftWire, FleetHull, MemberChipData, OrganizationalUnit, RecordRead, UnitOwedRow, UnitPage as UnitPageData, UnitPost } from '../../../../types';
import { OperationStatus } from '../../../../types';
import apiService from '../../../../services/apiService';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useDataCore } from '../../../../contexts/DataCoreContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useOperations } from '../../../../contexts/OperationsContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useModalActions } from '../../../../contexts/useModalActions';
import { useNavigation } from '../../../../contexts/NavigationContext';
import { useNow } from '../../../../hooks/useNow';
import { awayUntilWords, toChipData } from '../../../../lib/memberChip';
import { ActionButton, CountedFilter, FigureCard, FilterBar, LEASE_TICK_MS, MemberChip, Modal, MonoLabel, PageBar, Pager, RankCell, RowTable, StatusChip, TabStrip, TextArea, usePagedRows, usePageSize } from '../../../shared/ui';
import type { Column, TabItem } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { PAGE_SIZES } from '../../../shared/ui/surface/filterKit';
import { isUnitTab, type UnitTab } from '../../../../lib/addressable';
import { wireShiftState } from '../../../../lib/duty';
import { usePendingAct } from '../../../shared/ui/surface/usePendingAct';
import { useSentWords } from '../../../shared/ui/surface/useSentWords';
import UnitDetailsEditor from './UnitDetailsEditor';
import RecordSection, { EmptyLine, SkeletonLine, TRY_AGAIN, UNAVAILABLE_LINE } from '../record/RecordSection';
import { ENTER_CLASS, dayMonthYear } from '../record/recordFormat';
import { conditionWord, hullTitle, modelLine } from '../../fleet/fleetModel';
import { useMinWidth } from '../../fleet/useMinWidth';
import { CAPABILITY_WORDS, isCapabilityGroup, type CapabilityGroup } from '../../../../lib/fleet/capability';
import { SIZE_WORDS } from '../../../../lib/fleet/sizes';
import {
    availableNow, facetValues, flyableOf, gapWords, groupsInRole, hullGroups, hullsByRole, hullsBySize, isOnDuty, isUnitPageFor, membersMatching, rankOf, seatOf, membersWord, orderMembers, sortMemberRows,
    standingCounts, standingMatches, unitTabOpening, unitTabsShown, unitsUnder,
    type HullGroup, type MemberSortKey, type MemberStanding, type StandingFilter,
} from './unitPageModel';
import { CLASSIFIED_MARK } from '../../../../lib/capture/marks';
import { holdDrawnRelation } from '../../../../lib/support/drawnRelation';
import { dialogIntent } from '../../../../lib/screenPreload';
import { isClassifiedOperation } from '../../../../lib/operations/classified';
import PageBody from '../../../shared/ui/surface/PageBody';

/**
 * The member-facing unit page. It replaces the v15 UnitDetailView, and HR's My unit opens it on the member's own unit. One read,
 * `unit_page` (lib/db/unitPage.ts), resolved by the feed's own rule (resolveUnitAccess): who is in it and who is on (the board's
 * shifts, never the roster's flag; a declared away in words), who leads it, the hulls its members fly, what it has done, and for its
 * lead or a unit manager what it owes; beside them the unit's feed (read, post, delete as before).
 *
 * Ruling 7: a RESTRICTED unit seen by an outsider is pass [#1i]'s lock card alone (its name, motto, how many are in it, who to ask, the way back); nothing else is sent
 * and nothing else is drawn. Each section that could not be read says so, never an empty list; a section the viewer may not read (Fleet or Operations off, or no view
 * permission) is absent. Edit is drawn only for who may edit (the server's `may.edit`, the editor's own rule): admin:config:units opens the admin's unit form, anyone
 * else the four fields in place of the head, each saving itself (UnitDetailsEditor). The page reads again after each save, once: through the org's copy of the unit
 * changing, or, with no copy here, at once. The feed reads itself every 60 s while visible.
 *
 * The head carries the unit's name as the record title and a row of figures (its members, who is available now, the units
 * under it, the hulls flown), each "Not counted" when it could not be told; who is in it pages (the kit Pager) with a name
 * search once it runs past one page; the hulls are a summary by model, the most flown first, paged past ten models, each
 * model opening on its hulls, paged past ten hulls. Nothing is read that the page did not read before.
 */

export interface UnitPageProps {
    unitId: number;
    /** The way back (the org chart). Absent when the page is mounted inside another (HR's My unit). */
    onBack?: () => void;
    /** Inside another page: no page bar and no scroll box of its own. */
    embedded?: boolean;
    /** The open tab and the way to another, when the address holds it (the org chart's page, HR's My unit); absent, the page keeps its own. */
    tab?: UnitTab;
    onTab?: (tab: UnitTab) => void;
    /** A tab reached from the keyboard (arrow keys, Home, End): the entry swapped in place. Absent: as a press. */
    onKeyTab?: (tab: UnitTab) => void;
}

type LoadStatus = 'loading' | 'ready' | 'notFound' | 'error';
interface Settled { unitId: number; status: Exclude<LoadStatus, 'loading'>; page: UnitPageData | null }

/** The one read, keyed on the unit: an answer for another unit (the route moved) is never shown. */
function useUnitPageRead(unitId: number): { status: LoadStatus; page: UnitPageData | null; retry: () => void } {
    const [nonce, setNonce] = useState(0);
    const [settled, setSettled] = useState<Settled | null>(null);
    useEffect(() => {
        const ctrl = new AbortController();
        let live = true;
        apiService.getUnitPage(unitId, ctrl.signal)
            .then((body) => {
                if (!live) return;
                if (body === null) setSettled({ unitId, status: 'notFound', page: null });
                else if (isUnitPageFor(body, unitId)) setSettled({ unitId, status: 'ready', page: body });
                else setSettled({ unitId, status: 'error', page: null });
            })
            .catch(() => { if (live) setSettled({ unitId, status: 'error', page: null }); });
        return () => { live = false; ctrl.abort(); };
    }, [unitId, nonce]);
    const retry = useCallback(() => setNonce((n) => n + 1), []);
    const mine = settled !== null && settled.unitId === unitId ? settled : null;
    return { status: mine?.status ?? 'loading', page: mine?.page ?? null, retry };
}

// ── The feed ────────────────────────────────────────────────────────────────────────────────────

const FEED_POLL_MS = 60_000;
/** The feed a page at a time, newest first (Unit page B: "Page 1 of 7 · 26 posts · newest first", Older). */
const FEED_PAGE = 5;
/** getUnitFeed's limit (lib/db/system.ts): a read this long may not be the whole feed, so its total is not told. */
const FEED_READ_MAX = 50;
const POST_MAX = 2000;
const POST_COUNTER_FROM = 1800;
const URL_RE = /(https?:\/\/[^\s<>"]+)/g;

/** Post text with its links as links. Only http(s) is matched, so no other scheme becomes an href; nothing is embedded. */
function PostBody({ content }: { content: string }) {
    const pieces: Array<{ at: number; text: string; link: boolean }> = [];
    let at = 0;
    content.split(URL_RE).forEach((text, i) => {
        if (text !== '') pieces.push({ at, text, link: i % 2 === 1 });
        at += text.length;
    });
    return (
        <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink">
            {pieces.map((p) => (p.link
                ? <a key={p.at} href={p.text} target="_blank" rel="noopener noreferrer nofollow" className="break-all text-accent underline underline-offset-2 hover:text-accent-hover">{p.text}</a>
                : <React.Fragment key={p.at}>{p.text}</React.Fragment>))}
        </p>
    );
}

interface FeedProps {
    unitId: number;
    /** The composer's id: "Post to the unit" on Overview lands on it. */
    composerId: string;
    initial: RecordRead<UnitPost[]> | undefined;
    mayPost: boolean;
    /** The lead or a units:view_all holder (the delete action's own test); an author deletes their own regardless. */
    mayModerate: boolean;
    enterIndex: number;
}

function UnitFeed({ unitId, composerId, initial, mayPost, mayModerate, enterIndex }: FeedProps) {
    const { rpcAction } = useDataCore();
    const { currentUser } = useAuth();
    const fmt = useFormatDate();
    const { addToast, confirm } = useNotification();
    const [posts, setPosts] = useState<UnitPost[] | null>(initial?.state === 'ok' ? initial.data : null);
    const [failed, setFailed] = useState(initial?.state !== 'ok');
    const [content, setContent] = useState('');

    // The reads are ordered: one that began before a later one (a poll before an act's own read) never lands after it.
    const feedSeqRef = useRef(0);
    const fetchFeed = useCallback(async () => {
        const mine = ++feedSeqRef.current;
        const data: unknown = await (rpcAction('unit:get_feed', { unitId }) as Promise<unknown>).catch(() => null);
        if (mine !== feedSeqRef.current) return;
        // Anything but a list is a failed read, never an empty feed.
        if (!Array.isArray(data)) {
            setFailed(true);
            return;
        }
        setPosts(data as UnitPost[]);
        setFailed(false);
    }, [unitId, rpcAction]);

    // Minimal hydration: the page's read brought the first posts; then every 60 s only while the page is visible,
    // and once more when it comes back into view.
    useEffect(() => {
        const poll = setInterval(() => {
            if (typeof document === 'undefined' || document.visibilityState === 'visible') void fetchFeed();
        }, FEED_POLL_MS);
        const onVisible = () => { if (document.visibilityState === 'visible') void fetchFeed(); };
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            clearInterval(poll);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [fetchFeed]);

    const trimmed = content.trim();
    const tooLong = content.length > POST_MAX;

    // A post is in the feed from the press, and a deleted one out of it, until a feed read that began after the answer lands.
    const me = currentUser?.id ?? null;
    const own = useMemo(() => (posts ?? []).filter((p) => me !== null && p.authorId === me).map((p) => p.content), [posts, me]);
    const post = useSentWords({
        slice: posts,
        own,
        send: (words) => rpcAction('unit:create_post', { unitId, content: words }),
        reconcile: fetchFeed,
        fallback: 'Try again.',
    });
    const deletes = usePendingAct<'gone'>({ slice: posts, send: rpcAction, fallback: 'Try again.' });
    const shownPosts = useMemo(() => posts?.filter((p) => !deletes.pending.has(p.id)) ?? null, [posts, deletes.pending]);
    // A page of posts at a time; a post sent stands first on page 1, where the press takes the reader.
    const paged = usePagedRows(shownPosts ?? [], FEED_PAGE);
    const listRef = useRef<HTMLDivElement>(null);
    const full = (posts?.length ?? 0) >= FEED_READ_MAX;
    const sending = paged.page === 1 ? [...post.sent].reverse() : [];

    const handlePost = async () => {
        if (!trimmed || tooLong || post.busy) return;
        setContent('');
        paged.setPage(1);
        const refused = await post.say(trimmed);
        if (refused === null) return;
        setContent(content);
        addToast('Post not sent', null, '', { variant: 'error', description: refused });
    };

    const handleDelete = async (row: UnitPost) => {
        const ok = await confirm({ title: 'Delete this post?', message: "This can't be undone.", confirmText: 'Delete', variant: 'danger' });
        if (!ok) return;
        const res = await deletes.act({ key: row.id, paint: 'gone', action: 'unit:delete_post', payload: { postId: row.id, unitId }, reconcile: fetchFeed });
        if (!res.ok) addToast('Post not deleted', null, '', { variant: 'error', description: res.words });
    };

    return (
        <RecordSection id={`unit-${unitId}-feed`} title="Unit feed" owner="personnel" icon="fa-solid fa-comments" enterIndex={enterIndex}>
            <div className="flex flex-col gap-3" data-testid="unit-feed">
                {mayPost && (
                    <form className="flex flex-col gap-1.5 border-b border-line-2 pb-3" onSubmit={(e) => { e.preventDefault(); void handlePost(); }}>
                        <div className="flex items-end gap-2">
                            <TextArea
                                id={composerId}
                                aria-label="Post to the unit"
                                placeholder="Post to the unit"
                                value={content}
                                onChange={(e) => setContent(e.target.value)}
                                readOnly={post.busy}
                                aria-busy={post.busy || undefined}
                                className="min-h-[44px] flex-1 py-2 text-[13px]"
                                aria-invalid={tooLong || undefined}
                            />
                            <ActionButton type="submit" size="sm" disabled={!trimmed || tooLong}>Post</ActionButton>
                        </div>
                        {content.length >= POST_COUNTER_FROM && (
                            <MonoLabel size="xs" tone={tooLong ? 'risk' : 'faint'} className="tabular-nums" aria-live="polite">
                                {`${content.length.toLocaleString('en-GB')} / ${POST_MAX.toLocaleString('en-GB')}`}
                            </MonoLabel>
                        )}
                    </form>
                )}
                {failed && (
                    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="text-[13px] text-mute">{posts === null ? "Couldn't read the posts." : "Couldn't refresh the posts."}</span>
                        <ActionButton variant="link" size="sm" onClick={() => { void fetchFeed(); }}>{TRY_AGAIN}</ActionButton>
                    </div>
                )}
                {posts !== null && posts.length === 0 && post.sent.length === 0 && <EmptyLine>No posts yet.</EmptyLine>}
                {(sending.length > 0 || paged.rows.length > 0) && (
                    <div ref={listRef} tabIndex={-1} className="flex flex-col gap-3 outline-hidden" data-testid="unit-feed-posts">
                        {sending.map((p) => (
                            <article key={p.key} className="border-l-2 border-line-strong pl-3 py-0.5" data-testid="unit-post" data-sending={p.taken ? undefined : ''}>
                                <PostBody content={p.words} />
                                <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                                    {currentUser && <MemberChip userId={currentUser.id} person={toChipData(currentUser)} density="inline" />}
                                    <MonoLabel size="xs" tone="faint" className="tabular-nums">{p.taken ? fmt(p.at) : 'Sending'}</MonoLabel>
                                </div>
                            </article>
                        ))}
                        {paged.rows.map((row) => {
                            const canDelete = mayModerate || (me !== null && row.authorId === me);
                            return (
                                <article key={row.id} className="border-l-2 border-line-strong pl-3 py-0.5" data-testid="unit-post">
                                    <PostBody content={row.content} />
                                    <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                                        <MemberChip userId={row.authorId} person={row.author ? toChipData(row.author) : null} density="inline" />
                                        <MonoLabel size="xs" tone="faint" className="tabular-nums">{fmt(row.createdAt)}</MonoLabel>
                                        {canDelete && (
                                            <ActionButton variant="link" size="sm" onClick={() => { void handleDelete(row); }} aria-label="Delete post" className="ml-auto">Delete</ActionButton>
                                        )}
                                    </div>
                                </article>
                            );
                        })}
                    </div>
                )}
                {paged.total > FEED_PAGE && (
                    <Pager
                        label="Feed pages"
                        page={paged.page}
                        pages={paged.pages}
                        total={full ? null : paged.total}
                        unsure={full}
                        noun="posts"
                        nounOne="post"
                        order="newest first"
                        words="time"
                        onPage={paged.setPage}
                        focusRef={listRef}
                    />
                )}
            </div>
        </RecordSection>
    );
}

// ── Who is in it ───────────────────────────────────────────────────────────────────────────────

const STANDING_WORD: Readonly<Record<Exclude<MemberStanding, 'off'>, string>> = {
    available: 'Available', tasked: 'Tasked', lapsed: 'Lapsed', away: 'Away',
};

/** The row's standing (pass [#1i], one line): the registry's word, then what the shift declared or the away's last day. */
function StandingCell({ standing, member, shift, now }: { standing: MemberStanding; member: MemberChipData; shift: DutyShiftWire | null; now: number }) {
    if (standing === 'off') return null;
    const until = standing === 'away'
        ? awayUntilWords(member.awayUntil, now)
        : standing !== 'lapsed' && shift?.capability ? shift.capability : null;
    return (
        <span className="flex shrink-0 items-center gap-2" data-standing={standing}>
            <StatusChip word={STANDING_WORD[standing]} dot size="sm" />
            {until && <MonoLabel size="xs" tone="mute" className="leading-none">{until}</MonoLabel>}
        </span>
    );
}

type MemberRowData = ReturnType<typeof orderMembers>[number];

/** The board is a reading: the org runs it, it was read, this viewer is sent its rows, and the members were read. */
function boardReadable(page: UnitPageData): boolean {
    const av = page.availability;
    return !!av && av.mode !== 'off' && !av.unknown && !av.shiftsWithheld && page.members?.state === 'ok';
}

/** Who is in it, in the commander's order (available first; the lead first within a standing), with each one's shift. */
function useMemberRows(page: UnitPageData, now: number): { rows: MemberRowData[]; readable: boolean; leadId: number | null } {
    const readable = boardReadable(page);
    const av = page.availability;
    const read = page.members;
    const shiftOf = useMemo(() => {
        const byId = new Map<number, DutyShiftWire>((readable && av ? av.shifts : []).map((s) => [s.userId, s] as const));
        return (id: number) => byId.get(id) ?? null;
    }, [readable, av]);
    const leadId = page.lead.state === 'ok' && page.lead.data ? page.lead.data.id : null;
    const rows = useMemo(
        () => (read?.state === 'ok' ? orderMembers(read.data, shiftOf, leadId, now) : []),
        [read, shiftOf, leadId, now],
    );
    return { rows, readable, leadId };
}

const SORT_WORDS: Readonly<Record<MemberSortKey, Readonly<Record<'asc' | 'desc', string>>>> = {
    member: { asc: 'Sorted by name, A to Z', desc: 'Sorted by name, Z to A' },
    seat: { asc: 'Sorted by seat, A to Z', desc: 'Sorted by seat, Z to A' },
    standing: { asc: 'Sorted by standing, on duty first', desc: 'Sorted by standing, away first' },
    tenure: { asc: 'Sorted by time with the org, longest first', desc: 'Sorted by time with the org, newest first' },
};

const isMemberSortKey = (k: string): k is MemberSortKey => k === 'member' || k === 'seat' || k === 'standing' || k === 'tenure';

/**
 * The whole unit as the kit RowTable, sortable, searchable, filtered by standing where the board is a reading, and paged
 * (the kit Pager), so a 300-member unit is one page tall like a 6-member one.
 */
function UnitMembersTab({ page, now, onRetry }: { page: UnitPageData; now: number; onRetry: () => void }) {
    const fmt = useFormatDate();
    const zone = fmt.prefs.timezone ?? undefined;
    const { rows, readable, leadId } = useMemberRows(page, now);
    const [query, setQuery] = useState('');
    const [standing, setStanding] = useState<StandingFilter>('all');
    const [sort, setSort] = useState<{ key: MemberSortKey; dir: 'asc' | 'desc' }>({ key: readable ? 'standing' : 'member', dir: 'asc' });
    const [size, setSize] = usePageSize('unit-members');
    const tableRef = useRef<HTMLDivElement>(null);
    const read = page.members;
    // The board's Rank and Seat facets: a value at a time, each counted with the other filters on.
    const [rank, setRank] = useState<string | null>(null);
    const [seat, setSeat] = useState<string | null>(null);
    const counts = useMemo(() => standingCounts(rows), [rows]);
    const narrowed = useMemo(() => {
        const byStanding = readable ? rows.filter((r) => standingMatches(r.standing, standing)) : rows;
        return membersMatching(byStanding, query);
    }, [rows, readable, standing, query]);
    const rankOptions = useMemo(() => facetValues(seat ? narrowed.filter((r) => seatOf(r) === seat) : narrowed, rankOf), [narrowed, seat]);
    const seatOptions = useMemo(() => facetValues(rank ? narrowed.filter((r) => rankOf(r) === rank) : narrowed, seatOf), [narrowed, rank]);
    const shown = useMemo(
        () => sortMemberRows(narrowed.filter((r) => (!rank || rankOf(r) === rank) && (!seat || seatOf(r) === seat)), sort.key, sort.dir),
        [narrowed, rank, seat, sort],
    );
    const paged = usePagedRows(shown, size, `${query.trim()}|${standing}|${rank ?? ''}|${seat ?? ''}|${sort.key}|${sort.dir}`);
    const cut = page.membersMeta?.saturated ? page.membersMeta.returned : null;
    const listedNoun = cut !== null ? { noun: 'members listed', nounOne: 'member listed' } : { noun: 'members', nounOne: 'member' };
    const time = useMemo(() => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: zone }), [zone]);
    const month = useMemo(() => new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric', timeZone: zone }), [zone]);
    const none = <MonoLabel size="xs" tone="faint">None</MonoLabel>;

    const columns: Column<MemberRowData>[] = [
        {
            key: 'member', header: 'Member', width: 'minmax(0,2fr)', sortable: true, phone: true,
            render: (r) => <MemberChip userId={r.member.id} person={r.member} density="inline" mark={r.member.id === leadId ? 'Lead' : undefined} />,
        },
        // From about 1280 a floor the insignia and a usual name fit in; narrower, the column keeps its even share.
        { key: 'rank', header: 'Rank', width: 'minmax(min(8.5rem,max(0rem,100% - 45.5rem)),1fr)', hideBelow: 'md', render: (r) => (r.member.rank?.name ? <RankCell rank={r.member.rank} className="text-[13px] text-ink-2" /> : none) },
        { key: 'seat', header: 'Seat', width: 'minmax(0,1fr)', sortable: true, hideBelow: 'md', render: (r) => (r.member.position?.name ? <span className="truncate text-[13px] text-ink-2">{r.member.position.name}</span> : none) },
        ...(readable ? [
            { key: 'standing', header: 'Standing', width: '8.5rem', sortable: true, phone: true, render: (r: MemberRowData) => (r.standing === 'off' ? <MonoLabel size="xs" tone="mute">Off duty</MonoLabel> : <StatusChip word={STANDING_WORD[r.standing]} dot size="sm" />) },
            {
                key: 'ends', header: 'Shift ends', width: '6.5rem', hideBelow: 'lg' as const,
                render: (r: MemberRowData) => {
                    if (r.standing === 'away') return <MonoLabel size="xs" tone="mute">{awayUntilWords(r.member.awayUntil, now) ?? ''}</MonoLabel>;
                    return r.shift && isOnDuty(r.standing) ? <span className="font-mono text-[12.5px] tabular-nums text-ink-2">{time.format(new Date(r.shift.endsAt))}</span> : none;
                },
            },
        ] : []),
        { key: 'tenure', header: 'With the org', width: '7rem', sortable: true, hideBelow: 'lg', render: (r) => (r.member.tenureSince ? <span className="font-mono text-[12.5px] tabular-nums text-ink-2">{month.format(new Date(r.member.tenureSince))}</span> : none) },
    ];

    return (
        <div className="flex flex-col gap-4">
            <RecordSection
                id={`unit-${page.unit.id}-members`}
                title="Members"
                owner="personnel"
                icon="fa-solid fa-users"
                state={read?.state === 'ok' ? 'ok' : 'unavailable'}
                onRetry={onRetry}
                actions={page.memberCount.state === 'ok' ? <MonoLabel size="xs" tone="mute" className="tabular-nums" data-testid="unit-members-meta">{membersWord(page.memberCount.data)}</MonoLabel> : undefined}
            >
                {rows.length === 0 ? (
                    <EmptyLine>No members in this unit.</EmptyLine>
                ) : (
                    <div className="flex flex-col gap-3">
                        <FilterBar
                            label="Filter members"
                            search={{ value: query, onChange: setQuery, placeholder: 'Name or callsign' }}
                            facets={[
                                ...(rankOptions.length > 0 || rank ? [{ key: 'rank', name: 'Rank', value: rank, options: rankOptions, onChange: (v: string | number | null) => setRank(v === null ? null : String(v)) }] : []),
                                ...(seatOptions.length > 0 || seat ? [{ key: 'seat', name: 'Seat', value: seat, options: seatOptions, onChange: (v: string | number | null) => setSeat(v === null ? null : String(v)) }] : []),
                            ]}
                            quick={readable ? {
                                label: 'Standing',
                                options: [
                                    { key: 'all', label: 'All', count: rows.length },
                                    { key: 'on', label: 'On duty', count: counts.available + counts.tasked + counts.lapsed },
                                    { key: 'off', label: 'Off duty', count: counts.off },
                                    { key: 'away', label: 'Away', count: counts.away },
                                ],
                                value: standing,
                                onChange: (k) => setStanding(k as StandingFilter),
                                defaultValue: 'all',
                            } : undefined}
                            count={{ shown: shown.length, total: rows.length, ...listedNoun, narrowedOnly: true }}
                            onClearAll={() => { setQuery(''); setStanding('all'); setRank(null); setSeat(null); }}
                        />
                        {shown.length === 0
                            ? <EmptyLine>{query.trim() !== '' ? (cut !== null ? `No member by that name among the first ${cut.toLocaleString('en-GB')} listed.` : 'No member by that name.') : rank || seat ? 'No member matches.' : 'Nobody stands that way now.'}</EmptyLine>
                            : (
                                <div ref={tableRef} tabIndex={-1} className="outline-hidden">
                                    <RowTable
                                        caption={`Members of ${page.unit.name}`}
                                        columns={columns}
                                        rows={paged.rows}
                                        rowKey={(r) => String(r.member.id)}
                                        rowTestId={(r) => `unit-member-${r.member.id}`}
                                        density="compact"
                                        sort={{ key: sort.key, dir: sort.dir, label: SORT_WORDS[sort.key][sort.dir] }}
                                        onSort={(k) => {
                                            if (!isMemberSortKey(k)) return;
                                            setSort((s) => (s.key === k ? { key: k, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key: k, dir: 'asc' }));
                                        }}
                                        data-testid="unit-members"
                                    />
                                </div>
                            )}
                        {shown.length > PAGE_SIZES[0] && (
                            <Pager
                                label="Member pages"
                                page={paged.page}
                                pages={paged.pages}
                                total={paged.total}
                                {...listedNoun}
                                onPage={paged.setPage}
                                size={size}
                                onSize={setSize}
                                focusRef={tableRef}
                            />
                        )}
                    </div>
                )}
                {page.availability?.unknown && <p role="status" className="mt-2 text-[12.5px] text-mute">Couldn&apos;t read the duty board, so nobody is shown as on.</p>}
                {cut !== null && <p className="mt-2 text-[12.5px] text-mute" data-testid="unit-members-cut">{`Only the first ${cut.toLocaleString('en-GB')} members are listed.`}</p>}
            </RecordSection>
            {page.owes && <UnitOwes unitId={page.unit.id} read={page.owes} onRetry={onRetry} />}
        </div>
    );
}

/** How many members the read listed when it was cut at the cap; null when the list is whole. */
function listCut(page: UnitPageData): number | null {
    return page.membersMeta?.saturated ? page.membersMeta.returned : null;
}

/** An Overview card's foot under a cut member list: whose figures these are. */
function CutLine({ cut, testId }: { cut: number; testId: string }) {
    return <p className="text-[12px] text-mute" data-testid={testId}>{`Among the first ${cut.toLocaleString('en-GB')} members only.`}</p>;
}

/**
 * Overview: who is on now (one screen at most: six on duty, the rest in words and a way to the Members tab). A member list
 * cut at the read (`cut`) knows only the listed members' standing: no count in the header and no off duty or away figures,
 * and the foot says whose they are.
 */
function OnDutyCard({ page, now, onRetry, onMembers }: { page: UnitPageData; now: number; onRetry: () => void; onMembers: () => void }) {
    const { rows, readable, leadId } = useMemberRows(page, now);
    const counts = useMemo(() => standingCounts(rows), [rows]);
    const cut = listCut(page);
    const on = rows.filter((r) => isOnDuty(r.standing));
    const tiles = (readable ? on : rows).slice(0, OVERVIEW_TILES);
    const count = page.memberCount.state === 'ok' ? page.memberCount.data : null;
    const onCount = counts.available + counts.tasked + counts.lapsed;
    return (
        <RecordSection
            id={`unit-${page.unit.id}-on`}
            title={readable ? 'On duty now' : 'Members'}
            owner="personnel"
            icon="fa-solid fa-users"
            state={page.members?.state === 'ok' ? 'ok' : 'unavailable'}
            onRetry={onRetry}
            count={readable && cut === null ? onCount : undefined}
            className="lg:col-span-2"
            footer={(
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    {cut !== null
                        ? <CutLine cut={cut} testId="unit-on-cut" />
                        : readable
                            ? <MonoLabel size="xs" tone="mute" className="tabular-nums">{`${counts.off.toLocaleString('en-GB')} off duty · ${counts.away.toLocaleString('en-GB')} away`}</MonoLabel>
                            : <span />}
                    {count !== null && count > 0 && (
                        <ActionButton variant="link" size="sm" onClick={onMembers} data-testid="unit-all-members">{`All ${count.toLocaleString('en-GB')} ${count === 1 ? 'member' : 'members'}`}</ActionButton>
                    )}
                </div>
            )}
        >
            {rows.length === 0
                ? <EmptyLine>No members in this unit.</EmptyLine>
                : readable && on.length === 0
                    ? <EmptyLine>Nobody is on duty now.</EmptyLine>
                    : (
                        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="unit-on-tiles">
                            {tiles.map((r) => (
                                <li key={r.member.id} className="flex min-w-0 items-center gap-3 rounded-[10px] border border-line-2 bg-panel-2 px-3 py-1.5" data-unit-member={r.member.id}>
                                    <MemberChip userId={r.member.id} person={r.member} density="row" meta={null} shift={readable ? r.shift : null} now={now} mark={r.member.id === leadId ? 'Lead' : undefined} away={!readable} className="min-w-0 flex-1" />
                                    {readable && <StandingCell standing={r.standing} member={r.member} shift={r.shift} now={now} />}
                                </li>
                            ))}
                        </ul>
                    )}
            {page.availability?.unknown && <p role="status" className="mt-2 text-[12.5px] text-mute">Couldn&apos;t read the duty board, so nobody is shown as on.</p>}
        </RecordSection>
    );
}

/**
 * Overview: who holds a seat in it, the lead first (five at most; the rest on the Members tab). A member list cut at the
 * read (`cut`) holds only the listed members' seats: no count in the header, and the foot says so.
 */
function SeatsCard({ page, now, onMembers }: { page: UnitPageData; now: number; onMembers: () => void }) {
    const { rows, leadId } = useMemberRows(page, now);
    const cut = listCut(page);
    const holders = rows.filter((r) => r.member.position?.name)
        .sort((a, b) => Number(b.member.id === leadId) - Number(a.member.id === leadId) || a.member.name.localeCompare(b.member.name));
    if (page.members?.state !== 'ok' || holders.length === 0) return null;
    const allHolders = <ActionButton variant="link" size="sm" onClick={onMembers}>All seat holders</ActionButton>;
    return (
        <RecordSection
            id={`unit-${page.unit.id}-seats`}
            title="Seats"
            owner="personnel"
            icon="fa-solid fa-chair"
            count={cut === null ? holders.length : undefined}
            footer={cut !== null ? (
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <CutLine cut={cut} testId="unit-seats-cut" />
                    {holders.length > OVERVIEW_SEATS && allHolders}
                </div>
            ) : holders.length > OVERVIEW_SEATS ? allHolders : undefined}
        >
            <ul className="flex flex-col divide-y divide-line-2" data-testid="unit-seats">
                {holders.slice(0, OVERVIEW_SEATS).map((r) => (
                    <li key={r.member.id} className="flex min-w-0 items-center gap-2 py-1.5">
                        <MemberChip userId={r.member.id} person={r.member} density="inline" mark={r.member.id === leadId ? 'Lead' : undefined} className="min-w-0" />
                        <span className="ml-auto truncate text-[12.5px] text-mute">{r.member.position?.name}</span>
                    </li>
                ))}
            </ul>
        </RecordSection>
    );
}

/** Overview: the latest posts (two), and the way to the feed. Reads nothing: the page's read brought them. */
function FeedCard({ page, onActivity }: { page: UnitPageData; onActivity: () => void }) {
    const fmt = useFormatDate();
    const feed = page.feed;
    const latest = feed?.state === 'ok' ? feed.data.slice(0, OVERVIEW_POSTS) : [];
    return (
        <RecordSection
            id={`unit-${page.unit.id}-latest`}
            title="Unit feed"
            owner="personnel"
            icon="fa-solid fa-comments"
            state={feed?.state === 'ok' ? 'ok' : 'unavailable'}
            footer={<ActionButton variant="link" size="sm" onClick={onActivity} data-testid="unit-to-activity">{page.may?.post ? 'Post to the unit' : 'All posts'}</ActionButton>}
        >
            {latest.length === 0
                ? <EmptyLine>No posts yet.</EmptyLine>
                : (
                    <ul className="flex flex-col gap-3" data-testid="unit-latest-posts">
                        {latest.map((p) => (
                            <li key={p.id} className="border-l-2 border-line-strong pl-3">
                                <p className="line-clamp-2 break-words text-[13px] leading-relaxed text-ink">{p.content}</p>
                                <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2">
                                    <MemberChip userId={p.authorId} person={p.author ? toChipData(p.author) : null} density="inline" />
                                    <MonoLabel size="xs" tone="faint" className="tabular-nums">{fmt(p.createdAt)}</MonoLabel>
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
        </RecordSection>
    );
}

// ── Hulls its members fly, what it has done, what it owes ──────────────────────────────────────────────

/**
 * One hull inside its model's group: its name (or the model and its owner's short name), opening its record in Fleet, its
 * condition when it is not flyable, and its owner, or the org.
 */
function HullRow({ hull, onOpen }: { hull: FleetHull; onOpen: (id: number) => void }) {
    const off = hull.condition !== 'flyable';
    return (
        <li className="flex min-w-0 items-center gap-3 py-1.5" data-unit-hull={hull.id}>
            <ActionButton variant="link" size="sm" className="min-w-0 flex-1 justify-start truncate text-left" onClick={() => onOpen(hull.id)}>{hullTitle(hull)}</ActionButton>
            {off && <MonoLabel size="xs" tone="warn" className="shrink-0" data-hull-condition={hull.condition}>{conditionWord(hull.condition)}</MonoLabel>}
            {hull.owner
                ? <MemberChip userId={hull.owner.id} person={{ id: hull.owner.id, name: hull.owner.name, avatarUrl: hull.owner.avatarUrl }} density="inline" className="shrink-0" />
                : <MonoLabel size="xs" tone="dim" className="shrink-0">Org</MonoLabel>}
        </li>
    );
}

/**
 * Models a page of the Fleet tab holds, and hulls a page of a model's sheet: ten, then the reader's choice (each list
 * kept on the device).
 */
const HULL_MODEL_SIZES = [10, 25, 50] as const;
/** From here the model's hulls sit beside the models as the board draws them (a side sheet); narrower, the kit dialog's sheet. */
const SHEET_BESIDE_PX = 1280;

/**
 * A ship kept private is never a row here, and never counted per unit (a unit of one would name its owner): the tab says so in
 * words, with no figure, so a list missing them never reads as all there is.
 */
const UNIT_PRIVATE_WORDS = "Other members' private ships are not listed.";

/** "18 hulls · 16 flyable". */
const modelCountWords = (group: HullGroup): string => {
    const n = group.hulls.length;
    return `${n.toLocaleString('en-GB')} ${n === 1 ? 'hull' : 'hulls'} · ${flyableOf(group.hulls).toLocaleString('en-GB')} flyable`;
};

/** One model's hulls, ten a page past ten, every hull reachable (the side sheet's body and the dialog's). */
function ModelHulls({ group, listRef, onHull }: { group: HullGroup; listRef: React.RefObject<HTMLUListElement | null>; onHull: (id: number) => void }) {
    const [size, setSize] = usePageSize('unit-hull-group', HULL_MODEL_SIZES);
    const paged = usePagedRows(group.hulls, size, group.key);
    const n = group.hulls.length;
    return (
        <div className="flex flex-col gap-2" data-testid="unit-model-sheet">
            <ul ref={listRef} tabIndex={-1} className="flex flex-col divide-y divide-line-2 outline-hidden" data-unit-hull-list="">
                {paged.rows.map((h) => <HullRow key={h.id} hull={h} onOpen={onHull} />)}
            </ul>
            {n > HULL_MODEL_SIZES[0] && (
                <Pager
                    label={`Hull pages for ${group.model}`}
                    page={paged.page}
                    pages={paged.pages}
                    total={paged.total}
                    noun="hulls"
                    nounOne="hull"
                    onPage={paged.setPage}
                    size={size}
                    onSize={setSize}
                    sizes={HULL_MODEL_SIZES}
                    focusRef={listRef}
                />
            )}
        </div>
    );
}

/** Narrower than the side sheet's room: the model's hulls in the kit dialog (a bottom sheet on a phone). */
function ModelSheet({ group, onClose, onHull }: { group: HullGroup | null; onClose: () => void; onHull: (id: number) => void }) {
    const listRef = useRef<HTMLUListElement>(null);
    return (
        <Modal open={group !== null} onClose={onClose} title={group?.model ?? ''} consequence={group ? modelCountWords(group) : undefined} size="standard">
            {group && <ModelHulls group={group} listRef={listRef} onHull={onHull} />}
        </Modal>
    );
}

/** Wide: the model's hulls in a side sheet beside the models (the board's), closed by its X or Escape inside it; focus moves in. */
function ModelPanel({ unitId, group, onClose, onHull }: { unitId: number; group: HullGroup; onClose: () => void; onHull: (id: number) => void }) {
    const listRef = useRef<HTMLUListElement>(null);
    useEffect(() => { listRef.current?.focus(); }, [group.key]);
    return (
        <div onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }} data-testid="unit-model-panel">
            <RecordSection
                id={`unit-${unitId}-model-${group.key}`}
                title={group.model}
                owner="fleet"
                icon="fa-solid fa-shuttle-space"
                actions={(
                    <ActionButton variant="ghost" size="sm" aria-label="Close" onClick={onClose} icon={<i aria-hidden="true" className="fa-solid fa-xmark text-[12px]" />} />
                )}
            >
                <div className="flex flex-col gap-2">
                    <MonoLabel size="xs" tone="mute" className="tabular-nums">{modelCountWords(group)}</MonoLabel>
                    <ModelHulls group={group} listRef={listRef} onHull={onHull} />
                </div>
            </RecordSection>
        </div>
    );
}

/** One model the unit flies: its name and line, how many, how many flyable, and its hulls in the sheet (never inline). */
function ModelRow({ group, onOpen, open }: { group: HullGroup; onOpen: (key: string) => void; open: boolean | null }) {
    const ship = group.hulls[0]?.ship ?? null;
    const n = group.hulls.length;
    const flyable = flyableOf(group.hulls);
    return (
        <li className="flex min-w-0 items-center gap-3 py-2" data-hull-group={group.key}>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-[13px] font-semibold text-ink" data-hull-model="">{group.model}</span>
                {ship && <span className="truncate font-mono text-[10.5px] text-mute">{modelLine(ship)}</span>}
            </span>
            <span className="shrink-0 font-mono text-[13px] font-semibold tabular-nums text-ink-2" data-hull-count="">
                {n.toLocaleString('en-GB')}
                <span className="sr-only">{n === 1 ? ' hull' : ' hulls'}</span>
            </span>
            <MonoLabel size="xs" tone="mute" className="hidden w-20 shrink-0 text-right tabular-nums sm:inline">{`${flyable.toLocaleString('en-GB')} flyable`}</MonoLabel>
            <ActionButton variant="ghost" size="sm" aria-haspopup={open === null ? "dialog" : undefined} aria-expanded={open ?? undefined} aria-label={`Hulls: ${group.model}`} onClick={() => onOpen(group.key)}>Hulls</ActionButton>
        </li>
    );
}

/** The Fleet tab's glance: how many hulls, of how many models, and their condition, from the page's own read. */
function FleetGlance({ unitId, hulls, models, cut, role, onRole }: {
    unitId: number; hulls: readonly FleetHull[]; models: number; cut: number | null; role: CapabilityGroup | null; onRole: (role: CapabilityGroup | null) => void;
}) {
    const roles = hullsByRole(hulls);
    const sizes = hullsBySize(hulls);
    const by = (c: FleetHull['condition']) => hulls.reduce((n, h) => (h.condition === c ? n + 1 : n), 0);
    const lines: Array<[string, number, string]> = [
        ['flyable', by('flyable'), 'Flyable'],
        ['needs_work', by('needs_work'), 'Need work'],
        ['in_repair', by('in_repair'), 'In repair'],
    ];
    return (
        <RecordSection
            id={`unit-${unitId}-glance`}
            title="At a glance"
            owner="fleet"
            icon="fa-solid fa-chart-simple"
            footer={cut !== null ? <p className="text-[12px] text-mute" data-testid="unit-hulls-cut">{`Only the hulls of the first ${cut.toLocaleString('en-GB')} members.`}</p> : undefined}
        >
            <div className="flex flex-col gap-3" data-testid="unit-fleet-glance">
                <p className="text-[13px] text-ink-2">
                    <span className="font-mono font-semibold tabular-nums text-ink">{hulls.length.toLocaleString('en-GB')}</span>
                    {` ${hulls.length === 1 ? 'hull' : 'hulls'} of `}
                    <span className="font-mono font-semibold tabular-nums text-ink">{models.toLocaleString('en-GB')}</span>
                    {` ${models === 1 ? 'model' : 'models'}`}
                </p>
                {/* Faint on purpose: sub-heads inside the card, under the card's accent header (the card-header rule). */}
                <div className="flex flex-col gap-1.5">
                    <MonoLabel as="h4" size="xs" tone="faint" weight="bold">By role</MonoLabel>
                    <CountedFilter
                        label="Show a role"
                        options={[{ key: 'all', label: 'All', count: hulls.length }, ...roles.map((r) => ({ key: r.key, label: CAPABILITY_WORDS[r.key], count: r.count }))]}
                        value={role ?? 'all'}
                        onChange={(k) => onRole(isCapabilityGroup(k) && k !== role ? k : null)}
                    />
                </div>
                {sizes.length > 0 && (
                    <div className="flex flex-col gap-1.5">
                        <MonoLabel as="h4" size="xs" tone="faint" weight="bold">By size</MonoLabel>
                        <ul className="flex flex-col gap-1.5" data-testid="unit-fleet-sizes">
                            {sizes.map((z) => (
                                <li key={z.key} className="flex items-center justify-between gap-3 text-[13px] text-ink-2" data-size={z.key}>
                                    <span>{SIZE_WORDS[z.key]}</span>
                                    <span className="font-mono tabular-nums text-ink">{z.count.toLocaleString('en-GB')}</span>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
                <MonoLabel as="h4" size="xs" tone="faint" weight="bold">Condition</MonoLabel>
                <ul className="-mt-1.5 flex flex-col gap-1.5">
                    {lines.filter(([, n]) => n > 0).map(([key, n, word]) => (
                        <li key={key} className="flex items-center justify-between gap-3 text-[13px] text-ink-2" data-condition={key}>
                            <span>{word}</span>
                            <span className="font-mono tabular-nums text-ink">{n.toLocaleString('en-GB')}</span>
                        </li>
                    ))}
                </ul>
            </div>
        </RecordSection>
    );
}

/**
 * The models the unit's members fly, the most flown first, ten a page (the kit Pager); a model's hulls open in a side
 * sheet beside them when there is room (the board's), else in the kit dialog's sheet, never inline, so the tab is the same
 * height for 14 hulls or 1,400. A hull opens its record in Fleet.
 */
function UnitFleetTab({ unitId, read, groups, cut, onRetry, onHull }: {
    unitId: number; read: RecordRead<FleetHull[]>; groups: readonly HullGroup[]; cut: number | null; onRetry: () => void; onHull: (id: number) => void;
}) {
    const [size, setSize] = usePageSize('unit-hull-models', HULL_MODEL_SIZES);
    // A role pressed in At a glance narrows the models to it (pressed again, or All, gives them all back).
    const [role, setRole] = useState<CapabilityGroup | null>(null);
    const shownGroups = useMemo(() => groupsInRole(groups, role), [groups, role]);
    const paged = usePagedRows(shownGroups, size, role);
    const listRef = useRef<HTMLUListElement>(null);
    const [openKey, setOpenKey] = useState<string | null>(null);
    const open = openKey !== null ? groups.find((g) => g.key === openKey) ?? null : null;
    const beside = useMinWidth(SHEET_BESIDE_PX);
    // The side sheet hands focus back to the model's Hulls button it was opened from (the dialog does so itself).
    const openerRef = useRef<HTMLElement | null>(null);
    const openModel = (key: string) => {
        openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setOpenKey(key);
    };
    const closeModel = () => {
        setOpenKey(null);
        if (beside) openerRef.current?.focus();
    };
    const glance = read.state === 'ok' && read.data.length > 0;
    const panel = beside && open !== null;
    return (
        <div
            className={cx(
                'grid grid-cols-1 items-start gap-4',
                panel ? 'lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] xl:grid-cols-[18.75rem_minmax(0,1fr)_20rem]' : 'lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]',
            )}
        >
            {glance && <FleetGlance unitId={unitId} hulls={read.data} models={groups.length} cut={cut} role={role} onRole={setRole} />}
            <RecordSection
                id={`unit-${unitId}-hulls`}
                title="Hulls its members fly"
                owner="fleet"
                icon="fa-solid fa-shuttle-space"
                state={read.state}
                onRetry={onRetry}
                count={read.state === 'ok' ? shownGroups.length : undefined}
                actions={read.state === 'ok' && groups.length > 0 ? <MonoLabel size="xs" tone="mute">{role ? `${CAPABILITY_WORDS[role]} · most flown first` : 'Most flown first'}</MonoLabel> : undefined}
                className={glance ? undefined : 'lg:col-span-2'}
                footer={read.state === 'ok' ? (
                    <div className="flex flex-col gap-1">
                        {!glance && cut !== null && <p className="text-[12px] text-mute" data-testid="unit-hulls-cut">{`Only the hulls of the first ${cut.toLocaleString('en-GB')} members.`}</p>}
                        <p className="text-[12px] text-mute" data-testid="unit-hulls-private">{UNIT_PRIVATE_WORDS}</p>
                    </div>
                ) : undefined}
            >
                {read.state === 'ok' && (read.data.length === 0
                    ? <EmptyLine>{cut !== null ? `None among the first ${cut.toLocaleString('en-GB')} members.` : 'None of its members has a hull on the register.'}</EmptyLine>
                    : (
                        <div className="flex flex-col gap-2">
                            <ul ref={listRef} tabIndex={-1} className="flex flex-col divide-y divide-line-2 outline-hidden" data-testid="unit-hulls">
                                {paged.rows.map((g) => <ModelRow key={g.key} group={g} onOpen={openModel} open={beside ? openKey === g.key : null} />)}
                            </ul>
                            {shownGroups.length > HULL_MODEL_SIZES[0] && (
                                <Pager
                                    label="Model pages"
                                    page={paged.page}
                                    pages={paged.pages}
                                    total={paged.total}
                                    noun="models"
                                    nounOne="model"
                                    order="most flown first"
                                    onPage={paged.setPage}
                                    size={size}
                                    onSize={setSize}
                                    sizes={HULL_MODEL_SIZES}
                                    focusRef={listRef}
                                />
                            )}
                        </div>
                    ))}
            </RecordSection>
            {panel && <ModelPanel unitId={unitId} group={open} onClose={closeModel} onHull={onHull} />}
            {!beside && <ModelSheet group={open} onClose={closeModel} onHull={onHull} />}
        </div>
    );
}

/**
 * Overview: what its members fly in four lines (the most flown models) and the way to the Fleet tab. A member list cut at
 * the read (`cut`) holds only the listed members' hulls: no count in the header, and the foot says so.
 */
function HullsCard({ unitId, read, groups, cut, onFleet }: {
    unitId: number; read: RecordRead<FleetHull[]>; groups: readonly HullGroup[]; cut: number | null; onFleet: () => void;
}) {
    const top = groups[0];
    return (
        <RecordSection
            id={`unit-${unitId}-hulls-glance`}
            title="Hulls its members fly"
            owner="fleet"
            icon="fa-solid fa-shuttle-space"
            state={read.state}
            count={read.state === 'ok' && cut === null ? read.data.length : undefined}
            footer={read.state === 'ok' && read.data.length > 0 ? (
                <div className="flex flex-col gap-1">
                    {cut !== null && <p className="text-[12px] text-mute" data-testid="unit-hulls-glance-cut">{`Only the hulls of the first ${cut.toLocaleString('en-GB')} members.`}</p>}
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                        {top && <MonoLabel size="xs" tone="mute">{`Most flown: ${top.model}, ${top.hulls.length.toLocaleString('en-GB')}`}</MonoLabel>}
                        <ActionButton variant="link" size="sm" onClick={onFleet} data-testid="unit-to-fleet">Fleet</ActionButton>
                    </div>
                </div>
            ) : undefined}
        >
            {read.state === 'ok' && (read.data.length === 0
                ? <EmptyLine>None of its members has a hull on the register.</EmptyLine>
                : (
                    <ul className="flex flex-col gap-1.5" data-testid="unit-hulls-top">
                        {groups.slice(0, OVERVIEW_MODELS).map((g) => (
                            <li key={g.key} className="flex items-center justify-between gap-3 text-[13px]">
                                <span className="min-w-0 truncate text-ink-2">{g.model}</span>
                                <span className="shrink-0 font-mono tabular-nums text-ink">{g.hulls.length.toLocaleString('en-GB')}</span>
                            </li>
                        ))}
                    </ul>
                ))}
        </RecordSection>
    );
}

/** Overview's share of the card: so many coming up and done, and the way to Activity for the rest. */
interface OpsLimit { upcoming: number; done: number; onMore: () => void }

function UnitOperations({ unitId, read, onRetry, enterIndex, limit }: {
    unitId: number; read: NonNullable<UnitPageData['operations']>; onRetry: () => void; enterIndex?: number; limit?: OpsLimit;
}) {
    const { operations } = useOperations();
    const fmt = useFormatDate();
    // What is coming up, from the operations this viewer already holds (MyUnitView's list, kept).
    const upcoming = useMemo(() => operations
        .filter((op) => (op.unitId === unitId || op.unit?.id === unitId) && op.status !== OperationStatus.Concluded)
        .sort((a, b) => new Date(a.activeStartTime || a.createdAt).getTime() - new Date(b.activeStartTime || b.createdAt).getTime()),
    [operations, unitId]);
    // Coming up is on hand whatever the history read did: with something coming up, the card draws it and the history's
    // own state below it (its failed line with Try again); with nothing coming up, the card is the history's.
    const history = upcoming.length > 0 ? 'ok' : read.state;
    const doneRows = read.state === 'ok' ? read.data.rows : [];
    const upcomingShown = limit ? upcoming.slice(0, limit.upcoming) : upcoming;
    const doneShown = limit ? doneRows.slice(0, limit.done) : doneRows;
    const moreInActivity = !!limit && (upcoming.length > upcomingShown.length || doneRows.length > doneShown.length);
    return (
        <RecordSection
            id={`unit-${unitId}-operations`}
            title="What it has done"
            owner="operations"
            icon="fa-solid fa-crosshairs"
            state={history}
            onRetry={onRetry}
            footer={moreInActivity && limit
                ? <ActionButton variant="link" size="sm" onClick={limit.onMore} data-testid="unit-ops-more">Activity</ActionButton>
                : read.state === 'ok' && read.data.more ? <p className="text-[12px] text-mute">Older operations are not listed here.</p> : undefined}
            enterIndex={enterIndex}
        >
            {history === 'ok' && (
                <div className="flex flex-col gap-3">
                    {upcoming.length > 0 && (
                        <div className="flex flex-col gap-1.5" data-testid="unit-upcoming">
                            {/* Faint on purpose: a sub-head inside the card, under the card's accent header (the card-header rule). */}
                            <MonoLabel as="h4" size="xs" tone="faint" weight="bold">Coming up</MonoLabel>
                            <ul className="flex flex-col divide-y divide-line-2">
                                {upcomingShown.map((op) => (
                                    <li key={op.id} className="flex items-center justify-between gap-3 py-2">
                                        <span className="min-w-0 truncate text-[13px] font-semibold text-ink" {...(isClassifiedOperation(op) ? CLASSIFIED_MARK : {})}>{op.name}</span>
                                        <MonoLabel size="xs" tone="mute" className="shrink-0 tabular-nums">{op.activeStartTime ? fmt(op.activeStartTime) : 'No time set'}</MonoLabel>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                    {read.state === 'unavailable' && (
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1" role="status" data-testid="unit-operations-unavailable">
                            <span className="text-[13px] text-mute">{UNAVAILABLE_LINE}</span>
                            <ActionButton variant="link" size="sm" onClick={onRetry}>{TRY_AGAIN}</ActionButton>
                        </div>
                    )}
                    {read.state === 'ok' && (doneShown.length === 0
                        ? <EmptyLine>No concluded operations yet.</EmptyLine>
                        : (
                            <ul className="flex flex-col divide-y divide-line-2" data-testid="unit-operations">
                                {doneShown.map((op) => (
                                    <li key={op.id} className="flex items-center justify-between gap-3 py-2">
                                        <span className="min-w-0 truncate text-[13px] text-ink" {...(op.classified ? CLASSIFIED_MARK : {})}>{op.name}</span>
                                        <MonoLabel size="xs" tone="mute" className="shrink-0 tabular-nums">{dayMonthYear(op.at, fmt.prefs.timezone)}</MonoLabel>
                                    </li>
                                ))}
                            </ul>
                        ))}
                </div>
            )}
        </RecordSection>
    );
}

function UnitOwes({ unitId, read, onRetry, enterIndex }: { unitId: number; read: RecordRead<UnitOwedRow[]>; onRetry: () => void; enterIndex?: number }) {
    return (
        <RecordSection
            id={`unit-${unitId}-owes`}
            title="What it owes"
            owner="personnel"
            icon="fa-solid fa-list-check"
            audience="Lead and unit managers"
            state={read.state}
            onRetry={onRetry}
            enterIndex={enterIndex}
        >
            {read.state === 'ok' && (read.data.length === 0
                ? <EmptyLine>Everyone meets the bar of the seats they hold.</EmptyLine>
                : (
                    <ul className="flex flex-col divide-y divide-line-2" data-testid="unit-owes">
                        {read.data.map((o) => (
                            <li key={`${o.member.id}-${o.position.id}`} className="flex flex-col gap-1 py-2">
                                <span className="flex min-w-0 flex-wrap items-center gap-2">
                                    <MemberChip userId={o.member.id} person={o.member} density="inline" />
                                    <span className="text-[12.5px] text-ink-2">{o.position.name}</span>
                                    <MonoLabel size="xs" tone="warn" className="tabular-nums">{`${o.met} of ${o.of}`}</MonoLabel>
                                </span>
                                {o.gaps.length > 0 && <span className="text-[12px] text-mute">{`Short of: ${o.gaps.map(gapWords).join(', ')}`}</span>}
                            </li>
                        ))}
                    </ul>
                ))}
        </RecordSection>
    );
}

// ── The head ───────────────────────────────────────────────────────────────────────────────────

/**
 * The unit in four figures, every one from what the page already holds: its strength (the read's exact member count), who is
 * on duty now (only where the board is a reading: available and tasked in words), the hulls its members fly (absent where the
 * page has no hulls section) and the units directly under it (the org's units list). A figure the page could not tell says
 * "Not counted". A member list cut at the read (`cut`) counts only the listed members' duty and hulls: those two figures say
 * whose they are.
 */
function UnitFigures({ page, onDuty, models, cut, under }: {
    page: UnitPageData; onDuty: { count: number; available: number; tasked: number } | null; models: number; cut: number | null; under: number | null;
}) {
    const hulls = page.hulls;
    const hullCount = hulls?.state === 'ok' ? hulls.data.length : null;
    const hullSub = hullCount === null
        ? undefined
        : cut !== null ? `First ${cut.toLocaleString('en-GB')} members only` : `${models.toLocaleString('en-GB')} ${models === 1 ? 'model' : 'models'}`;
    return (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="unit-figures">
            <FigureCard label="Strength" count={page.memberCount.state === 'ok' ? page.memberCount.data : null} data-testid="unit-figure-members" />
            {onDuty !== null && (
                <FigureCard
                    label="On duty now"
                    count={onDuty.count}
                    tone="ok"
                    sub={cut !== null
                        ? `First ${cut.toLocaleString('en-GB')} members only`
                        : `${onDuty.available.toLocaleString('en-GB')} available · ${onDuty.tasked.toLocaleString('en-GB')} tasked`}
                    data-testid="unit-available"
                />
            )}
            {hulls && <FigureCard label="Hulls flown" count={hullCount} sub={hullSub} data-testid="unit-figure-hulls" />}
            <FigureCard label="Units under it" count={under} data-testid="unit-figure-units" />
        </div>
    );
}

/** The shield's glyph at each place the crest is drawn (a glyph, not type). */
const CREST_GLYPH = {
    ground: 'fa-solid fa-shield-halved text-accent text-[240px]',
    head: 'fa-solid fa-shield-halved text-accent text-[21px]',
    bar: 'fa-solid fa-shield-halved text-accent text-[12px]',
} as const;

/** The unit's crest: its logo, or the shield. */
function Crest({ logoUrl, className, glyph }: { logoUrl: string | null | undefined; className: string; glyph: keyof typeof CREST_GLYPH }) {
    return logoUrl
        ? <img src={logoUrl} className={cx('object-cover', className)} alt="" referrerPolicy="no-referrer" />
        : <i aria-hidden="true" className={CREST_GLYPH[glyph]} />;
}

/**
 * The crest drawn large into its ground, the name, motto and where it sits, who leads it, the four figures, and the
 * tabs on its foot.
 */
function UnitHead({ page, parentName, childNames, edit, figures, tabs }: {
    page: UnitPageData; parentName: string | null; childNames: readonly string[]; edit: React.ReactNode; figures: React.ReactNode; tabs: React.ReactNode;
}) {
    const { unit, lead } = page;
    const motto = unit.motto?.trim() ?? '';
    const description = unit.description?.trim() ?? '';
    const above = childNames.length === 0 ? null
        : childNames.length === 1 ? childNames[0]
            : `${childNames.slice(0, -1).join(', ')} and ${childNames[childNames.length - 1]}`;
    const where = [parentName ? `Under ${parentName}` : null, above ? `above ${above}` : null].filter(Boolean).join(' · ');
    return (
        <header className={cx('relative isolate overflow-hidden rounded-[13px] border border-line bg-panel', ENTER_CLASS)} data-testid="unit-head">
            {/* The ground: the crest drawn large behind the head, decoration only. */}
            <div aria-hidden="true" className="pointer-events-none absolute -right-10 -top-12 -z-10 flex size-72 items-center justify-center opacity-[0.07]" data-testid="unit-crest-ground">
                <Crest logoUrl={unit.logoUrl} className="size-full rounded-full" glyph="ground" />
            </div>
            <div className="flex flex-col gap-4 p-4 sm:p-5">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                    <div className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-[12px] border border-accent-line bg-accent-soft">
                        <Crest logoUrl={unit.logoUrl} className="size-full" glyph="head" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1.5">
                        {/* The record's own title (the PageBar's crumb is the screen's h1). */}
                        <h2 className="flex flex-wrap items-center gap-2 text-record-title tracking-[-0.01em] text-ink" data-testid="unit-title">
                            {unit.name}
                            {unit.isRestricted && <StatusChip word="Restricted" size="sm" />}
                        </h2>
                        {motto !== '' && <p className="font-serif text-[15px] italic text-accent">{`"${motto}"`}</p>}
                        {description !== '' && <p className="line-clamp-2 max-w-3xl text-[13px] leading-relaxed text-ink-2">{description}</p>}
                        {where !== '' && <p className="text-[12.5px] text-mute" data-testid="unit-where">{where}</p>}
                    </div>
                    <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
                        {lead.state === 'ok' && lead.data && (
                            <span className="flex min-w-0 items-center gap-2" data-testid="unit-lead">
                                <MonoLabel size="xs" tone="mute">Led by</MonoLabel>
                                <MemberChip userId={lead.data.id} person={lead.data} density="inline" />
                            </span>
                        )}
                        {lead.state === 'unavailable' && <span role="status" className="text-[12px] text-mute">Couldn&apos;t read the lead.</span>}
                        {edit}
                    </div>
                </div>
                {figures}
            </div>
            <div className="px-4 sm:px-5">{tabs}</div>
        </header>
    );
}

/**
 * On scroll the head gives way to a 56px bar that keeps the unit's name and its tabs in reach, from md (a phone keeps the
 * head's grid of tabs, as its board draws it, and nothing on it scrolls sideways).
 */
function CompactBar({ page, tabs, onLeaveFocused }: { page: UnitPageData; tabs: React.ReactNode; onLeaveFocused: () => void }) {
    const barRef = useRef<HTMLDivElement>(null);
    const leaveRef = useRef(onLeaveFocused);
    useLayoutEffect(() => { leaveRef.current = onLeaveFocused; });
    // The head back in view takes the bar away: a focus held in it moves to the head's own tab before the bar goes (a
    // layout cleanup runs while the bar is still in the document), never to the page's body.
    useLayoutEffect(() => {
        const bar = barRef.current;
        return () => { if (bar && bar.contains(document.activeElement)) leaveRef.current(); };
    }, []);
    return (
        <div ref={barRef} className="sticky top-0 z-sticky hidden h-14 min-w-0 items-center gap-3 rounded-[13px] border border-line bg-panel/95 px-4 backdrop-blur md:flex" data-testid="unit-compact-bar">
            <span className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-[8px] border border-accent-line bg-accent-soft">
                <Crest logoUrl={page.unit.logoUrl} className="size-full" glyph="bar" />
            </span>
            <span className="min-w-0 max-w-[14rem] truncate text-[15px] font-semibold text-ink">{page.unit.name}</span>
            <span aria-hidden="true" className="h-5 w-px shrink-0 bg-line" />
            <div className="min-w-0 flex-1">{tabs}</div>
        </div>
    );
}

/**
 * Ruling 7, drawn as pass [#1i]'s lock card: what an outsider of a restricted unit reads, and all of it. The lock, the
 * unit's name and motto, how many are in it, who to ask, and the way back. No head card, no description, no names.
 */
function RestrictedPanel({ page, onBack }: { page: UnitPageData; onBack?: () => void }) {
    const count = page.memberCount.state === 'ok' ? page.memberCount.data : null;
    const lead = page.lead.state === 'ok' ? page.lead.data : null;
    const motto = page.unit.motto?.trim() ?? '';
    return (
        <section aria-label="Restricted unit" className={cx('mx-auto flex w-full max-w-md flex-col items-center gap-2.5 rounded-[13px] border border-warn/30 bg-warn/5 p-6 text-center', ENTER_CLASS)} data-testid="unit-lock">
            <span className="flex size-11 items-center justify-center rounded-[10px] border border-warn/40 bg-warn/10">
                <i aria-hidden="true" className="fa-solid fa-lock text-warn" />
            </span>
            <h2 className="mt-1 text-[15px] font-bold leading-tight text-ink">{page.unit.name}</h2>
            {motto !== '' && <p className="font-serif text-[15px] italic text-accent">{`"${motto}"`}</p>}
            {count !== null
                ? <MonoLabel size="xs" tone="mute" className="tabular-nums" data-testid="unit-lock-count">{membersWord(count)}</MonoLabel>
                : <p role="status" className="text-[12.5px] text-mute">Couldn&apos;t count its members.</p>}
            <p className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 text-[13px] leading-relaxed text-ink-2">
                <span>Restricted to its members.</span>
                {lead ? (
                    <>
                        <span>Ask</span>
                        <MemberChip userId={lead.id} person={lead} density="inline" />
                        <span>or an org admin if you need access.</span>
                    </>
                ) : <span>Ask an org admin if you need access.</span>}
            </p>
            {onBack && <ActionButton variant="ghost" size="sm" className="mt-1" onClick={onBack}>Back to org chart</ActionButton>}
        </section>
    );
}

/// ── The page ───────────────────────────────────────────────────────────────────────────────────

/** Overview holds one screen at most, however large the unit: six on duty, five seats, four models, two posts. */
const OVERVIEW_TILES = 6;
const OVERVIEW_SEATS = 5;
const OVERVIEW_MODELS = 4;
const OVERVIEW_POSTS = 2;

const TAB_WORD: Readonly<Record<UnitTab, string>> = { overview: 'Overview', members: 'Members', fleet: 'Fleet', activity: 'Activity' };
/** The kit's md: from here the tabs carry See all in Fleet beside them; narrower, it heads the Fleet panel. */
const TABS_ROW_PX = 768;
const composerIdOf = (unitId: number) => `unit-${unitId}-composer`;

/** Whether the head is in view: past it, the page draws the compact bar (no observer, as in a test: never). */
function useHeadInView(target: React.RefObject<HTMLElement | null>, root: React.RefObject<HTMLElement | null>, armed: boolean): boolean {
    const [inView, setInView] = useState(true);
    useEffect(() => {
        const el = target.current;
        if (!armed || !el || typeof IntersectionObserver === 'undefined') return undefined;
        const io = new IntersectionObserver(([entry]) => setInView(entry ? entry.isIntersecting : true), { root: root.current, threshold: 0 });
        io.observe(el);
        return () => io.disconnect();
    }, [target, root, armed]);
    return armed ? inView : true;
}

export default function UnitPage({ unitId, onBack, embedded = false, tab, onTab, onKeyTab }: UnitPageProps) {
    const { status, page, retry } = useUnitPageRead(unitId);
    const { hasPermission } = useAuth();
    const { units, ranks } = useMembers();
    // The access this page was drawn with, whether it drew what the unit owes and whether the unit was restricted when it was
    // read, held while it is on screen for a picture's filing (lib/support/drawnRelation.ts, only ever narrowing): a member
    // moved out keeps the page as it was read, and a unit opened since keeps the restriction the page was drawn inside.
    const drawnAccess = page?.access ?? null;
    const drawnOwes = page?.may?.edit === true;
    const drawnRestricted = page?.unit.isRestricted === true;
    useEffect(() => (drawnAccess ? holdDrawnRelation('unit', unitId, { tie: drawnAccess, owes: drawnOwes, restricted: drawnRestricted }) : undefined), [unitId, drawnAccess, drawnOwes, drawnRestricted]);
    const { openUnitModal } = useModalActions();
    const { openFleet } = useNavigation();
    const now = useNow(LEASE_TICK_MS).getTime();
    // The four fields stand in place of the head for the unit they were opened on; another unit opens with its head.
    const [editingId, setEditingId] = useState<number | null>(null);
    const editing = editingId === unitId;
    const setEditing = (on: boolean) => setEditingId(on ? unitId : null);
    // The open tab. It rides the address (a press is a history step; Back and a reload keep it): the unit's own on the org
    // chart's page, People Ops' `utab=` on HR's My unit. With no `onTab` the page keeps its own.
    const [ownTab, setOwnTab] = useState<UnitTab>('overview');
    const named = onTab ? tab ?? 'overview' : ownTab;
    const goTab = useCallback((t: UnitTab) => { if (onTab) onTab(t); else setOwnTab(t); }, [onTab]);
    const keyTab = useCallback((t: UnitTab) => { if (onTab && onKeyTab) onKeyTab(t); else goTab(t); }, [onTab, onKeyTab, goTab]);
    // Focus never falls to the body: a link inside a panel that opens another tab (its panel goes with it) lands on the new
    // tab, or the composer for "Post to the unit"; a focus held in the compact bar when the head comes back (the bar goes)
    // lands on the head's selected tab. `tab` null: whichever tab is selected.
    const focusAfterRef = useRef<{ tab: UnitTab | null; on: 'tab' | 'composer' } | null>(null);
    const toTab = useCallback((t: UnitTab, on: 'tab' | 'composer' = 'tab') => { focusAfterRef.current = { tab: t, on }; goTab(t); }, [goTab]);
    useLayoutEffect(() => {
        const want = focusAfterRef.current;
        if (!want || (want.tab !== null && want.tab !== named)) return;
        focusAfterRef.current = null;
        const composer = want.on === 'composer' ? document.getElementById(composerIdOf(unitId)) : null;
        (composer ?? document.querySelector<HTMLElement>(`[id^="unit-${unitId}-tab-"][aria-selected="true"]`))?.focus();
    });
    const tabsWide = useMinWidth(TABS_ROW_PX);
    const scrollRef = useRef<HTMLDivElement>(null);
    const headEndRef = useRef<HTMLDivElement>(null);

    const orgUnit: OrganizationalUnit | null = units.find((u) => u.id === unitId) ?? null;
    // The admin's unit form saves through the org's units list, never through this page: when the org's copy of THIS
    // unit changes (that save, or anyone's), the page reads again. The first sight of it is not a change.
    const orgFingerprint = orgUnit
        ? [orgUnit.name, orgUnit.motto, orgUnit.description, orgUnit.logoUrl, orgUnit.parentUnitId, orgUnit.leaderId, orgUnit.isRestricted].join('|')
        : null;
    // Its members carry their rank's name and image, which a change to the rank reaches through the org's ranks list alone.
    const rankFingerprint = ranks?.length ? JSON.stringify(ranks.map((r) => [r.id, r.name, r.iconUrl])) : null;
    const seenFingerprintRef = useRef<{ unitId: number; print: string | null; ranks: string | null } | null>(null);
    useEffect(() => {
        const seen = seenFingerprintRef.current;
        seenFingerprintRef.current = { unitId, print: orgFingerprint, ranks: rankFingerprint };
        const moved = (was: string | null, is: string | null) => was !== null && is !== null && was !== is;
        if (seen && seen.unitId === unitId && (moved(seen.print, orgFingerprint) || moved(seen.ranks, rankFingerprint))) retry();
    }, [unitId, orgFingerprint, rankFingerprint, retry]);
    const parentId = page?.unit.parentUnitId ?? null;
    const parentName = parentId !== null ? units.find((u) => u.id === parentId)?.name ?? null : null;
    const childNames = useMemo(() => units.filter((u) => u.parentUnitId === unitId).map((u) => u.name), [units, unitId]);
    const hullRead = page?.hulls;
    const groups = useMemo(() => (hullRead?.state === 'ok' ? hullGroups(hullRead.data) : []), [hullRead]);
    const insider = status === 'ready' && !!page && page.access !== 'outsider';
    const headInView = useHeadInView(headEndRef, scrollRef, insider && !embedded && !editing);
    // The address names a tab only where this viewer has it: one it does not (Fleet without the hulls, any tab on a restricted
    // unit's lock) is corrected to the bare page on arrival, in place.
    const tabsHere = status === 'ready' && page ? (page.access === 'outsider' ? [] : unitTabsShown(page)) : null;
    const correction = tabsHere !== null && onTab && tab && tab !== 'overview' && !tabsHere.includes(tab) ? 'overview' : null;
    useEffect(() => { if (correction) (onKeyTab ?? onTab)?.(correction); }, [correction, onKeyTab, onTab]);

    const bar = !embedded && (
        <PageBar pageGutter
            icon="fa-sitemap"
            crumbs={[
                { label: 'Org Chart', ...(onBack ? { onClick: onBack } : {}) },
                { label: page?.unit.name ?? 'Unit' },
            ]}
            meta={page && page.memberCount.state === 'ok' ? membersWord(page.memberCount.data) : undefined}
        />
    );

    let body: React.ReactNode;
    if (status === 'loading') {
        body = (
            <div role="status" aria-busy="true" className="flex flex-col gap-3 rounded-[13px] border border-line bg-panel p-5">
                <span className="sr-only">Loading the unit…</span>
                <SkeletonLine className="w-1/3" />
                <SkeletonLine className="w-1/2" />
                <SkeletonLine className="w-2/5" />
            </div>
        );
    } else if (status === 'notFound' || !page) {
        body = status === 'error'
            ? (
                <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[13px] border border-line bg-panel p-5">
                    <span className="text-[13px] text-mute">Couldn&apos;t read this unit.</span>
                    <ActionButton variant="link" size="sm" onClick={retry}>{TRY_AGAIN}</ActionButton>
                </div>
            )
            : <p className="rounded-[13px] border border-line bg-panel p-5 text-[13px] text-mute">This unit isn&apos;t on the org chart.</p>;
    } else if (page.access === 'outsider') {
        body = <RestrictedPanel page={page} onBack={onBack} />;
    } else {
        const may = page.may;
        const configure = hasPermission('admin:config:units');
        const edit = may?.edit ? (
            <ActionButton
                variant="ghost"
                size="sm"
                icon={<i aria-hidden="true" className="fa-solid fa-pen-to-square text-[11px]" />}
                onClick={() => (configure && orgUnit ? openUnitModal(orgUnit) : setEditing(true))}
                {...(configure && orgUnit && dialogIntent('unit'))}
            >
                Edit unit
            </ActionButton>
        ) : null;
        const cut = page.membersMeta?.saturated ? page.membersMeta.returned : null;
        const av = page.availability;
        const readable = boardReadable(page);
        const shifts = readable && av ? av.shifts : [];
        const available = availableNow(shifts, now);
        const tasked = shifts.reduce((n, s) => (wireShiftState(s, now) === 'tasked' ? n + 1 : n), 0);
        const shown = unitTabsShown(page);
        const current = unitTabOpening(named, shown);
        const memberCount = page.memberCount.state === 'ok' ? page.memberCount.data : null;
        const hullCount = page.hulls?.state === 'ok' ? page.hulls.data.length : null;
        const items: TabItem[] = shown.map((key) => ({
            key,
            label: TAB_WORD[key],
            badge: key === 'members' && memberCount !== null ? memberCount : key === 'fleet' && hullCount !== null ? hullCount : undefined,
            badgeWord: key === 'members' ? 'members' : key === 'fleet' ? 'hulls' : undefined,
            // A member list cut at the read holds only the listed members' hulls: the count is a floor.
            badgeFloor: key === 'fleet' && cut !== null,
            testId: `unit-tab-${key}`,
        }));
        // On Fleet, the unit's hulls in the Fleet register, its Hulls list narrowed to the unit.
        const seeAll = current === 'fleet' && page.hulls ? (
            <ActionButton
                variant="link"
                size="sm"
                className="shrink-0"
                trailing={<i aria-hidden="true" className="fa-solid fa-arrow-up-right text-[10px]" />}
                onClick={() => openFleet('hulls', null, { unit: unitId })}
                data-testid="unit-see-fleet"
            >
                See all in Fleet
            </ActionButton>
        ) : null;
        const strip = (prefix: string | undefined) => (
            <div className="flex min-w-0 items-center gap-3">
                <div className="min-w-0 flex-1">
                    <TabStrip
                        items={items}
                        value={current}
                        onChange={(k) => { if (isUnitTab(k)) goTab(k); }}
                        onKeySelect={(k) => { if (isUnitTab(k)) keyTab(k); }}
                        aria-label={page.unit.name}
                        idPrefix={prefix}
                        ruled={prefix !== undefined}
                        phoneGrid={prefix !== undefined}
                        phoneCountsWait={prefix !== undefined}
                    />
                </div>
                {tabsWide && seeAll}
            </div>
        );
        const toMembers = () => toTab('members');
        let panel: React.ReactNode;
        if (current === 'members') {
            panel = <UnitMembersTab page={page} now={now} onRetry={retry} />;
        } else if (current === 'fleet' && page.hulls) {
            const fleetTab = <UnitFleetTab unitId={unitId} read={page.hulls} groups={groups} cut={cut} onRetry={retry} onHull={(id) => openFleet(null, id)} />;
            // A phone's tab grid has no room beside it: See all in Fleet heads the panel there.
            panel = tabsWide || !seeAll ? fleetTab : <div className="flex flex-col gap-3"><div className="flex justify-end">{seeAll}</div>{fleetTab}</div>;
        } else if (current === 'activity') {
            panel = (
                <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                    <UnitFeed key={unitId} unitId={unitId} composerId={composerIdOf(unitId)} initial={page.feed} mayPost={may?.post === true} mayModerate={may?.moderate === true} enterIndex={1} />
                    {page.operations && <UnitOperations unitId={unitId} read={page.operations} onRetry={retry} enterIndex={2} />}
                </div>
            );
        } else {
            panel = (
                <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
                    <OnDutyCard page={page} now={now} onRetry={retry} onMembers={toMembers} />
                    <SeatsCard page={page} now={now} onMembers={toMembers} />
                    {page.operations && <UnitOperations unitId={unitId} read={page.operations} onRetry={retry} limit={{ upcoming: 3, done: 5, onMore: () => toTab('activity') }} />}
                    {page.hulls && <HullsCard unitId={unitId} read={page.hulls} groups={groups} cut={cut} onFleet={() => toTab('fleet')} />}
                    <FeedCard page={page} onActivity={() => toTab('activity', page.may?.post ? 'composer' : 'tab')} />
                </div>
            );
        }
        body = (
            <>
                {editing && may?.edit && !configure
                    ? <UnitDetailsEditor key={unitId} unit={page.unit} onSaved={() => { if (!orgUnit) retry(); }} onDone={() => setEditing(false)} />
                    : (
                        <UnitHead
                            page={page}
                            parentName={parentName}
                            childNames={childNames}
                            edit={edit}
                            figures={(
                                <UnitFigures
                                    page={page}
                                    onDuty={readable ? { count: available + tasked, available, tasked } : null}
                                    models={groups.length}
                                    cut={cut}
                                    under={unitsUnder(units, unitId)}
                                />
                            )}
                            tabs={strip(`unit-${unitId}`)}
                        />
                    )}
                <div ref={headEndRef} aria-hidden="true" className="-mt-4 h-0" />
                {!headInView && <CompactBar page={page} tabs={strip(undefined)} onLeaveFocused={() => { focusAfterRef.current = { tab: null, on: 'tab' }; }} />}
                <div role="tabpanel" id={`unit-${unitId}-panel`} aria-labelledby={`unit-${unitId}-tab-${current}`} data-testid={`unit-panel-${current}`} className="min-w-0">
                    {panel}
                </div>
            </>
        );
    }

    if (embedded) return <div className="flex flex-col gap-4 pb-10" data-unit-page={unitId}>{body}</div>;
    return (
        <div ref={scrollRef} className="flex h-full flex-col overflow-y-auto overflow-x-hidden" data-unit-page={unitId}>
            {bar}
            <PageBody className="flex flex-col gap-4 py-5">{body}</PageBody>
        </div>
    );
}

/** HR's My unit: the member's own unit's page, inside the hub. */
export function OwnUnitPage() {
    const { currentUser } = useAuth();
    // The tab rides People Ops' address (`utab=`): a press is a history step, an arrow key swaps the entry, Back keeps it.
    const { unitTab, switchUnitTab, replaceUnitTab, openMeRequest } = useNavigation();
    const { units } = useMembers();
    const unitId = currentUser?.unit?.id;
    if (typeof unitId !== 'number') {
        return (
            <div className="flex flex-col items-center gap-3 py-16 text-center" data-testid="own-unit-none">
                <p className="text-[13px] text-mute">You&apos;re not in a unit yet.</p>
                {/* Only where there is one to ask for: Me › Requests opens on the transfer sheet, the one request flow. */}
                {(units ?? []).length > 0 && (
                    <ActionButton size="sm" className="max-md:min-h-11" onClick={() => openMeRequest('transfer')} data-testid="own-unit-ask">Request to join a unit</ActionButton>
                )}
            </div>
        );
    }
    return <UnitPage unitId={unitId} embedded tab={unitTab} onTab={switchUnitTab} onKeyTab={replaceUnitTab} />;
}
