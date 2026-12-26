import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { OrgBan, User } from '../../../../../types';
import apiService from '../../../../../services/apiService';
import { useFormatDate } from '../../../../../contexts/AuthContext';
import { useData } from '../../../../../contexts/DataContext';
import { useMembers } from '../../../../../contexts/MembersContext';
import { useNotification } from '../../../../../contexts/NotificationContext';
import { toChipData } from '../../../../../lib/memberChip';
import { ENTRY_MESSAGE_MAX, landEntries, type CaseEntryView } from '../../../peopleOps/caseFile/caseFileModel';
import MemberChip from '../../../../shared/ui/surface/MemberChip';
import { ActionButton, Chip, FilterBar, MemberAvatar, MonoLabel, Pager, StatusChip, TextArea, usePagedRows, usePageSize } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import ConsolePage from '../shell/ConsolePage';
import ConsoleRecord from '../shell/ConsoleRecord';
import { useListKept } from '../shell/useListKept';
import ConsoleSkeleton from '../shell/ConsoleSkeleton';
import { SKELETON_DELAY_MS } from '../../../../shared/ui/surface/useShownAfter';
import ConsoleUnavailable from '../shell/ConsoleUnavailable';
import { useConsoleAddress } from '../shell/useConsoleAddress';
import { subsetQuery, useConsoleRead } from '../shell/useConsoleRead';
import { useNow } from '../shell/useNow';
import { grouped } from '../shell/consoleNav';
import type { ConsolePageRenderProps } from '../registry/types';
import BanPanel, { type BanTarget } from './BanPanel';
import AppealCaseRecord from './AppealCaseRecord';
import OwedRemovals from './OwedRemovals';
import { landOwed } from './owedRemovalsModel';
import { useViewGateContext } from '../../../../../hooks/useJumpTo';
import { useNavActions } from '../../../../../contexts/useNavActions';
import { peopleOpsOpen } from '../../../../../lib/moduleNav';
import { BAN_ITEM_PREFIX, banTargetOfItem } from './personItem';
import { agoWords, banInForce, banLengthWords, banRemainingWords, spanWords } from './peopleModel';
import { refusalWords } from './refusal';

/**
 * People › Bans & appeals. One page with APPEALS FIRST — an unanswered appeal is somebody locked out, waiting — then
 * the bans in force, then the history, and the issue panel beside them (1440) or above them (narrower).
 *
 * The friction goes on the way in, never the way out: placing a ban is 1i's panel (BanPanel); lifting is one click, because reversing a mistake should never
 * be harder than making it. Accepting an appeal lifts the ban in the same act; rejecting it keeps the ban, spends the one appeal and needs the reason they
 * read on the wall, so that one asks first. There is no "Shorten" (an open appeal never softens a ban). An appeal is a case, decided here through
 * `ban:decide_appeal` with People Ops on or off; its list is the core `ban_appeals` read and its statement the `ban_appeal?id=` record, both through
 * caseAccess (the member who placed the ban is recused and never sees it). Officers leave each other notes on it (`ban:add_appeal_note`), internal lines of
 * its case read from the same record; the banned member's own read never carries one. The bans are read through `ban:list` (no realtime: a broadcast would
 * tell every subscriber that a named member was banned) and everything is re-read after every act.
 *
 * On the one filter bar and pager: the search first (a name, a handle or the reason), Appeals / Active / History as
 * the counted quick row (it opens on Appeals while one waits); each choice shows its one list, and its kit Pager (25 a
 * page by default), so the lit choice is what the page holds.
 */
type Tab = 'appeals' | 'active' | 'history';
/** An appeal as the core `ban_appeals` read draws it to a reader. A withheld row names no ban, so the page leaves it out. */
interface AppealRow { id: number; banId: number; caseId: string | null; status: string; outcome: string | null; createdAt: string }
type Read =
    | { status: 'loading' }
    | { status: 'ok'; bans: OrgBan[]; waiting: AppealRow[]; appeals: AppealRow[]; cut: { bans: boolean; appeals: boolean } }
    | { status: 'error' };

/** The newest this many of each list; one that comes back this full may be cut, and says so. */
const LIST_LIMIT = 200;
/** One page of the core appeal read (its ceiling). */
const APPEAL_LIMIT = 100;
/** The decline reason's bound: the wall shows it. */
const DECLINE_REASON_MAX = 280;

const isOpenOutcome = (o: string | null) => o === null || o === 'referred_command';

/** The core read's readable rows and whether it has more; null when the answer is not that shape. */
function appealsOf(raw: unknown): { rows: AppealRow[]; more: boolean } | null {
    const body = raw as { banAppeals?: unknown; banAppealsNext?: unknown; banAppealsUnsure?: unknown } | null;
    if (!body || !Array.isArray(body.banAppeals)) return null;
    const rows: AppealRow[] = [];
    for (const r of body.banAppeals as Array<Record<string, unknown>>) {
        if (!r || r.withheld !== false || typeof r.id !== 'number' || typeof r.banId !== 'number' || typeof r.createdAt !== 'string') continue;
        rows.push({ id: r.id, banId: r.banId, caseId: typeof r.caseId === 'string' ? r.caseId : null, status: String(r.status), outcome: typeof r.outcome === 'string' ? r.outcome : null, createdAt: r.createdAt });
    }
    // A page whose scan could not tell if more follow is cut, never a confident end.
    return { rows, more: typeof body.banAppealsNext === 'string' || body.banAppealsUnsure === true };
}

/** `item=appeal-70`: an appeal's case record, mounted on this page. */
const appealOfItem = (item: string | null): number | null => {
    const m = /^appeal-([1-9][0-9]{0,9})$/.exec(item ?? '');
    return m ? Number(m[1]) : null;
};

/** `item=ban-new`: Issue a ban, asking who first (a history step like every record the page opens). */
const ISSUE_ITEM = `${BAN_ITEM_PREFIX}new`;

/**
 * `item=removal-<sanctionId>`: a recommended removal carried out by a ban, a history step like the others. The id is only
 * looked up in the owed-removals read: a removal that read does not hold opens nothing.
 */
const REMOVAL_ITEM_PREFIX = 'removal-';
const removalOfItem = (item: string | null): string | null =>
    (item !== null && item.startsWith(REMOVAL_ITEM_PREFIX) && item.length > REMOVAL_ITEM_PREFIX.length ? item.slice(REMOVAL_ITEM_PREFIX.length) : null);

/**
 * The page and its records: Issue a ban (`item=ban-new`), a ban on one person (`item=ban-42`), a recommended removal
 * carried out by a ban (`item=removal-<sanctionId>`) and an appeal's case (`item=appeal-70`) each open as a record view in
 * the console, the lists kept mounted under them so Back or the crumb finds the search, the choice, the page and the
 * scroll as they were.
 */
export default function BansPage({ page, item }: ConsolePageRenderProps) {
    return <BansList page={page} item={item} />;
}

function BansList({ page, item }: ConsolePageRenderProps) {
    const { rpcAction } = useData();
    const { allUsers, rosterState } = useMembers();
    const { addToast, confirm } = useNotification();
    const { setItem } = useConsoleAddress();
    const fmt = useFormatDate();
    const now = useNow(30_000);
    const [read, setRead] = useState<Read>({ status: 'loading' });
    const [tick, setTick] = useState(0);
    const [tab, setTab] = useState<Tab | null>(null);
    const [busy, setBusy] = useState<number | null>(null);
    const [openAppeal, setOpenAppeal] = useState<number | null>(null);
    const [openPast, setOpenPast] = useState<number | null>(null);
    const [declineWhy, setDeclineWhy] = useState<{ appealId: number; text: string; missing: boolean } | null>(null);
    // The owed "Removal recommended" rows, read once here: the list draws them and a removal's address resolves in them.
    const owed = useConsoleRead('owed_removals', landOwed, tick);
    const gate = useViewGateContext();
    const { openPeopleOps } = useNavActions();
    // An appeal links to its case: in People Ops for a reader it opens for, else its record mounted here.
    const openCase = (a: AppealRow) => {
        if (!a.caseId) return;
        if (peopleOpsOpen(gate)) openPeopleOps(null, { caseId: a.caseId });
        else setItem(`appeal-${a.id}`);
    };
    const [search, setSearch] = useState('');
    const [pageSize, setPageSize] = usePageSize('console.bans');
    const appealsHeadRef = useRef<HTMLHeadingElement>(null);
    const activeHeadRef = useRef<HTMLHeadingElement>(null);
    const historyHeadRef = useRef<HTMLHeadingElement>(null);

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            await Promise.resolve();
            if (cancelled) return;
            try {
                // The bans in force are read on their own: a long history must never push one off the page, where it
                // would lock somebody out with no Lift in reach. The waiting appeals likewise: decided ones never push one
                // off (History reads each ban's own appeal, which rides on the ban).
                const [active, all, waitingRaw, everyRaw] = await Promise.all([
                    rpcAction('ban:list', { includeLifted: false, limit: LIST_LIMIT }),
                    rpcAction('ban:list', { includeLifted: true, limit: LIST_LIMIT }),
                    apiService.getStateSubset(subsetQuery('ban_appeals', { state: 'pending', limit: String(APPEAL_LIMIT) })),
                    apiService.getStateSubset(subsetQuery('ban_appeals', { limit: String(APPEAL_LIMIT) })),
                ]);
                if (cancelled) return;
                const waiting = appealsOf(waitingRaw);
                const every = appealsOf(everyRaw);
                if (!Array.isArray(active) || !Array.isArray(all) || !waiting || !every) {
                    setRead({ status: 'error' });
                    return;
                }
                const merged = new Map<number, OrgBan>();
                for (const b of [...(all as OrgBan[]), ...(active as OrgBan[])]) merged.set(b.id, b);
                setRead({
                    status: 'ok',
                    bans: [...merged.values()],
                    // A case closed by the sweep (its ban ended) keeps v15's pending status: it is not waiting on anyone.
                    waiting: waiting.rows.filter((a) => isOpenOutcome(a.outcome)),
                    appeals: every.rows,
                    cut: { bans: all.length >= LIST_LIMIT, appeals: waiting.more || every.more },
                });
            } catch {
                if (!cancelled) setRead({ status: 'error' });
            }
        })();
        return () => { cancelled = true; };
    }, [rpcAction, tick]);

    const reload = useCallback(() => setTick((t) => t + 1), []);
    const userById = useMemo(() => new Map(allUsers.map((u) => [u.id, u] as const)), [allUsers]);
    const nameOf = useCallback((id: number | null | undefined, gone: string) => (id == null ? gone : userById.get(id)?.name ?? gone), [userById]);

    // `item=removal-<sanctionId>` opens the panel on the row's member, permanent, carrying the row, once both are read.
    const removalId = removalOfItem(item);
    const owedRows = owed.read.status === 'ok' ? owed.read.data.rows : null;
    const removalRow = removalId !== null && owedRows !== null ? owedRows.find((r) => r.sanctionId === removalId) ?? null : null;
    const removalUser = removalRow !== null ? userById.get(removalRow.targetUserId) ?? null : null;
    const removal: { sanctionId: string; target: BanTarget } | null = removalRow !== null && removalUser !== null
        ? { sanctionId: removalRow.sanctionId, target: { id: removalUser.id, name: removalUser.name, rsiHandle: removalUser.rsiHandle ?? '' } }
        : null;
    // A removal the read does not hold (answered, withdrawn), or whose member the read roster lacks, says so on its own bar.
    const removalGone = removalId !== null && owedRows !== null && (removalRow === null || (removalUser === null && rosterState === 'loaded'));

    // An address naming one person (`item=ban-42`) opens the panel on them, once the roster has them; `item=ban-new` asks who.
    const linked = banTargetOfItem(item);
    const linkedUser = linked !== null ? userById.get(linked) ?? null : null;
    const picking = item === ISSUE_ITEM;
    const panelTarget: BanTarget | 'pick' | null = removal?.target ?? (picking ? 'pick' : linkedUser ? { id: linkedUser.id, name: linkedUser.name, rsiHandle: linkedUser.rsiHandle ?? '' } : null);
    // A read roster that has nobody by that id says so on the record's own bar, never the list as if nothing were asked.
    const linkedGone = linked !== null && linkedUser === null && rosterState === 'loaded';
    const appealId = appealOfItem(item);

    const data = read.status === 'ok' ? read : null;
    const active = useMemo(() => (data ? data.bans.filter((b) => banInForce(b, now)).sort((a, b) => expiryOrder(a) - expiryOrder(b)) : []), [data, now]);
    const past = useMemo(() => (data ? data.bans.filter((b) => !banInForce(b, now)).sort((a, b) => Date.parse(b.bannedAt) - Date.parse(a.bannedAt)) : []), [data, now]);
    const pending = useMemo(() => (data ? [...data.waiting].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)) : []), [data]);
    const banById = useMemo(() => new Map((data?.bans ?? []).map((b) => [b.id, b] as const)), [data]);
    const appealByBan = useMemo(() => new Map((data?.appeals ?? []).map((a) => [a.banId, a] as const)), [data]);
    const bannedIds = useMemo(() => new Set(active.map((b) => b.userId).filter((v): v is number => v != null)), [active]);
    const opening: Tab = pending.length > 0 ? 'appeals' : 'active';
    const shownTab: Tab = tab ?? opening;

    // The search narrows each list by the person's name or handle and the ban's reason (an appeal's words are its case's).
    const term = search.trim().toLowerCase();
    const hit = useCallback((userId: number | null | undefined, ...words: Array<string | null | undefined>) => {
        if (!term) return true;
        const u = userId == null ? undefined : userById.get(userId);
        return [u?.name, u?.rsiHandle, ...words].some((v) => typeof v === 'string' && v.toLowerCase().includes(term));
    }, [term, userById]);
    const pendingShown = useMemo(() => pending.filter((a) => { const b = banById.get(a.banId); return hit(b?.userId, b?.reason); }), [pending, banById, hit]);
    const activeShown = useMemo(() => active.filter((b) => hit(b.userId, b.reason)), [active, hit]);
    const pastShown = useMemo(() => past.filter((b) => hit(b.userId, b.reason, b.liftReason)), [past, hit]);
    const appealsPaged = usePagedRows(pendingShown, pageSize, term);
    const activePaged = usePagedRows(activeShown, pageSize, term);
    const pastPaged = usePagedRows(pastShown, pageSize, term);
    const shownCount = shownTab === 'appeals' ? pendingShown.length : shownTab === 'active' ? activeShown.length : pastShown.length;
    const totalCount = shownTab === 'appeals' ? pending.length : shownTab === 'active' ? active.length : past.length;

    const lift = async (ban: OrgBan) => {
        setBusy(ban.id);
        try {
            await rpcAction('ban:lift', { banId: ban.id });
            addToast('Ban lifted', null, '', { variant: 'success', description: `${nameOf(ban.userId, 'They')} can sign in again.` });
            reload();
        } catch (e) {
            addToast('Not lifted', null, '', { variant: 'error', description: refusalWords(e, 'Try again.') });
            // Another officer may have lifted it first: show the page as it is now, not a Lift on a ban that is gone.
            reload();
        } finally {
            setBusy(null);
        }
    };

    const review = async (appeal: AppealRow, verdict: 'upheld' | 'declined') => {
        const ban = banById.get(appeal.banId);
        const who = nameOf(ban?.userId, 'them');
        // A ban already lifted or run out: the appeal is decided on the record only — there is nothing to lift, and
        // "the ban stands" would be untrue.
        const over = ban !== undefined && !banInForce(ban, now);
        // A decline needs the reason they read on the wall.
        const reason = declineWhy?.appealId === appeal.id ? declineWhy.text.trim() : '';
        if (verdict === 'declined' && reason.length === 0) {
            setDeclineWhy({ appealId: appeal.id, text: '', missing: true });
            return;
        }
        if (verdict === 'declined') {
            const ok = await confirm(over ? {
                title: `Decline the appeal from ${who}?`,
                message: 'The ban is already over, so nothing changes for them. The appeal is recorded as declined.',
                confirmText: 'Decline',
                variant: 'danger',
            } : {
                title: `Reject the appeal from ${who}?`,
                message: 'The ban stands, and they can’t appeal it again.',
                confirmText: 'Reject',
                variant: 'danger',
            });
            if (!ok) return;
        }
        setBusy(appeal.banId);
        try {
            // Upheld lifts the ban in the same act, server-side; a ban already over has nothing to lift.
            await rpcAction('ban:decide_appeal', verdict === 'declined'
                ? { appealId: appeal.id, decision: verdict, reason }
                : { appealId: appeal.id, decision: verdict });
            addToast(
                over ? (verdict === 'upheld' ? 'Appeal accepted' : 'Appeal declined')
                    : verdict === 'upheld' ? 'Appeal accepted. Ban lifted' : 'Appeal rejected. The ban stands',
                null, '', { variant: 'success' },
            );
            setDeclineWhy(null);
            reload();
        } catch (e) {
            addToast('Not recorded', null, '', { variant: 'error', description: refusalWords(e, 'Try again.') });
            // Another officer may have decided it first: show the queue as it is now.
            reload();
        } finally {
            setBusy(null);
        }
    };

    // Every record here is an address, so closing one is the step back to the list.
    const closePanel = () => setItem(null);

    const panel = panelTarget !== null && (
        <BanPanel
            key={panelTarget === 'pick' ? 'pick' : `${panelTarget.id}:${removal?.sanctionId ?? ''}`}
            target={panelTarget === 'pick' ? null : panelTarget}
            sanctionId={removal?.sanctionId}
            bannedIds={bannedIds}
            onCancel={closePanel}
            onDone={(_ban, placedOn) => {
                closePanel();
                addToast('Ban placed', null, '', { variant: 'success', description: `${placedOn.name} is locked out.` });
                setTab('active');
                reload();
            }}
        />
    );

    const person = (id: number | null | undefined): User | null => (id == null ? null : userById.get(id) ?? null);

    const body = data === null
        ? (read.status === 'error' ? <ConsoleUnavailable onRetry={reload} /> : <ConsoleSkeleton rows={6} />)
        : (
            <div className="flex flex-col gap-4">
                <OwedRemovals
                    read={owed.read}
                    retry={owed.retry}
                    now={now}
                    person={(id) => person(id)}
                    onBan={(row) => setItem(`${REMOVAL_ITEM_PREFIX}${row.sanctionId}`)}
                    onAnswered={reload}
                />
                <FilterBar
                    label="Filter bans and appeals"
                    search={{ value: search, onChange: setSearch, placeholder: 'Name, handle or reason', label: 'Search bans and appeals' }}
                    quick={{
                        label: 'Bans and appeals',
                        options: [
                            { key: 'appeals', label: 'Appeals', count: pendingShown.length },
                            { key: 'active', label: 'Active', count: activeShown.length },
                            { key: 'history', label: 'History', count: pastShown.length },
                        ],
                        value: shownTab,
                        onChange: (k) => setTab(k as Tab),
                        defaultValue: opening,
                    }}
                    count={{ shown: shownCount, total: totalCount, noun: shownTab === 'appeals' ? 'appeals' : 'bans', nounOne: shownTab === 'appeals' ? 'appeal' : 'ban', order: shownTab === 'appeals' ? 'oldest first' : shownTab === 'active' ? 'soonest to end first' : 'newest first', narrowedOnly: true }}
                    onClearAll={() => { setSearch(''); setTab(null); }}
                />
                {data.cut.bans && (
                    <p role="status" className="text-[12.5px] text-warn">{`The newest ${grouped(LIST_LIMIT)} bans are shown; older ones are not.`}</p>
                )}
                {data.cut.appeals && (
                    <p role="status" className="text-[12.5px] text-warn">{`The newest ${grouped(APPEAL_LIMIT)} appeals are shown; older ones are not.`}</p>
                )}

                {shownTab === 'appeals' && (
                    pending.length === 0 ? (
                        <p className="text-[13px] text-mute" data-testid="appeals-empty">No appeals waiting.</p>
                    ) : pendingShown.length === 0 ? (
                        <p className="text-[13px] text-mute">No appeal matches that.</p>
                    ) : (
                        <section aria-label="Appeals">
                        <h2 ref={appealsHeadRef} tabIndex={-1} className="sr-only">{`Appeals ${grouped(appealsPaged.from)} to ${grouped(appealsPaged.to)} of ${grouped(appealsPaged.total)}`}</h2>
                        <ul key={appealsPaged.page} className="flex flex-col gap-3 animate-rise" data-testid="appeals">
                            {appealsPaged.rows.map((a, i) => {
                                const ban = banById.get(a.banId);
                                const who = person(ban?.userId);
                                const name = nameOf(ban?.userId, ban?.userId == null ? 'Unlinked account' : 'Former member');
                                const expanded = openAppeal === null ? i === 0 && appealsPaged.page === 1 : openAppeal === a.id;
                                const over = ban !== undefined && !banInForce(ban, now);
                                return (
                                    <li key={a.id}>
                                        <article
                                            aria-label={`Appeal from ${name}`}
                                            className={cx('rounded-[13px] border bg-panel overflow-hidden', expanded ? 'border-warn/40' : 'border-line')}
                                        >
                                            <div className="flex items-start gap-3 px-4 py-3.5">
                                                {who ? <MemberAvatar person={toChipData(who)} size={36} /> : <span aria-hidden="true" className="size-9 shrink-0 rounded-full bg-well" />}
                                                <div className="min-w-0 flex-1">
                                                    <p className="flex flex-wrap items-center gap-2">
                                                        <span className="text-[14px] font-semibold text-ink">{name}</span>
                                                        <Chip size="sm" tone="warn">{`Appeal · ${spanWords(now - Date.parse(a.createdAt))}`}</Chip>
                                                        {ban && (
                                                            <span className="font-mono text-[11px] text-faint">
                                                                {`banned ${banLengthWords(ban) === 'permanent' ? 'permanently' : `for ${banLengthWords(ban)}`} by ${nameOf(ban.bannedById, 'a former member')}, ${agoWords(ban.bannedAt, now) ?? fmt.date(ban.bannedAt)}`}
                                                            </span>
                                                        )}
                                                    </p>
                                                    {expanded ? (
                                                        <>
                                                            {ban && <p className="mt-1.5 text-[13px] leading-[1.5] text-ink-2"><span className="font-semibold text-ink">Reason: </span>{`“${ban.reason}”`}</p>}
                                                            {over && ban && (
                                                                <p className="mt-1.5 text-[12.5px] leading-[1.5] text-warn" data-testid="appeal-ban-over">
                                                                    {ban.liftedAt
                                                                        ? `This ban is already over. Lifted ${fmt(ban.liftedAt)} by ${ban.liftedById != null ? nameOf(ban.liftedById, 'a former member') : 'a former member'}.`
                                                                        : `This ban is already over. It ran out ${fmt(ban.expiresAt)}.`}
                                                                </p>
                                                            )}
                                                            <AppealStatement appealId={a.id} tone="warn" name={name} canNote />
                                                            <DeclineReason
                                                                name={name}
                                                                value={declineWhy?.appealId === a.id ? declineWhy.text : ''}
                                                                missing={declineWhy?.appealId === a.id && declineWhy.missing}
                                                                onChange={(text) => setDeclineWhy({ appealId: a.id, text, missing: false })}
                                                            />
                                                        </>
                                                    ) : (
                                                        <p className="mt-1 text-[12.5px] text-mute truncate">{ban ? `“${ban.reason}”` : ''}</p>
                                                    )}
                                                </div>
                                                {!expanded && (
                                                    <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center">
                                                        {a.caseId && (
                                                            <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => openCase(a)} data-testid="appeal-open-case">Open the case</ActionButton>
                                                        )}
                                                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setOpenAppeal(a.id)}>Read appeal</ActionButton>
                                                    </div>
                                                )}
                                            </div>
                                            {expanded && (
                                                <div className="flex flex-wrap items-center gap-2 border-t border-line-2 px-4 py-3">
                                                    <ActionButton variant="ok" size="sm" className="max-md:min-h-11" loading={busy === a.banId} onClick={() => { void review(a, 'upheld'); }}>{over ? 'Accept' : 'Accept and lift the ban'}</ActionButton>
                                                    <ActionButton variant="danger" size="sm" className="max-md:min-h-11" disabled={busy === a.banId} onClick={() => { void review(a, 'declined'); }}>{over ? 'Decline' : 'Reject'}</ActionButton>
                                                    <span className="text-[12px] text-mute">{`Submitted ${fmt(a.createdAt)}`}</span>
                                                    {a.caseId && (
                                                        <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => openCase(a)} data-testid="appeal-open-case">Open the case</ActionButton>
                                                    )}
                                                </div>
                                            )}
                                        </article>
                                    </li>
                                );
                            })}
                        </ul>
                        <Pager page={appealsPaged.page} pages={appealsPaged.pages} total={appealsPaged.total} noun="appeals" nounOne="appeal" onPage={appealsPaged.setPage} size={pageSize} onSize={setPageSize} focusRef={appealsHeadRef} label="Appeal pages" className="mt-3" />
                        </section>
                    )
                )}

                {/* Each choice of the quick row is its one list: Active is one counted tap from the appeals. */}
                {shownTab === 'active' && (
                    <section aria-label="Bans in force">
                        <h2 ref={activeHeadRef} tabIndex={-1} className="sr-only">{`Bans in force ${grouped(activePaged.from)} to ${grouped(activePaged.to)} of ${grouped(activePaged.total)}`}</h2>
                        {active.length === 0 ? (
                        <p className="text-[13px] text-mute">Nobody is banned right now.</p>
                    ) : activeShown.length === 0 ? (
                        <p className="text-[13px] text-mute">No ban in force matches that.</p>
                    ) : (
                        <>
                        <ul key={activePaged.page} className="flex flex-col divide-y divide-line-2 rounded-[13px] border border-line bg-panel animate-rise" data-testid="active-bans">
                            {activePaged.rows.map((b) => {
                                const left = banRemainingWords(b, now);
                                const name = nameOf(b.userId, b.userId == null ? 'Unlinked account' : 'Former member');
                                return (
                                    <li key={b.id} className="flex items-center gap-3 px-4 py-3">
                                        <span aria-hidden="true" className={cx('size-2 shrink-0 rounded-full', left?.soon ? 'bg-warn' : 'bg-risk')} />
                                        <div className="min-w-0 flex-1">
                                            <p className="text-[13.5px] font-semibold text-ink truncate">{name}</p>
                                            <p className="font-mono text-[11px] text-faint" title={b.reason}>
                                                {[banLengthWords(b), left ? (left.soon ? `${left.words} · lifts itself` : left.words) : null, nameOf(b.bannedById, 'a former member')].filter(Boolean).join(' · ')}
                                            </p>
                                        </div>
                                        <ActionButton variant="ghost" size="sm" className="shrink-0 max-md:min-h-11" loading={busy === b.id} onClick={() => { void lift(b); }} aria-label={`Lift the ban on ${name}`}>
                                            {left?.soon ? 'Lift now' : 'Lift'}
                                        </ActionButton>
                                    </li>
                                );
                            })}
                        </ul>
                        <Pager page={activePaged.page} pages={activePaged.pages} total={activePaged.total} noun="bans" nounOne="ban" onPage={activePaged.setPage} size={pageSize} onSize={setPageSize} focusRef={activeHeadRef} label="Ban pages" className="mt-3" />
                        </>
                    )}
                    </section>
                )}

                {shownTab === 'history' && (
                    past.length === 0 ? (
                        <p className="text-[13px] text-mute">No lifted or run-out bans yet.</p>
                    ) : pastShown.length === 0 ? (
                        <p className="text-[13px] text-mute">No past ban matches that.</p>
                    ) : (
                        <section aria-label="History">
                        <h2 ref={historyHeadRef} tabIndex={-1} className="sr-only">{`History ${grouped(pastPaged.from)} to ${grouped(pastPaged.to)} of ${grouped(pastPaged.total)}`}</h2>
                        <ul key={pastPaged.page} className="flex flex-col gap-2.5 animate-rise" data-testid="ban-history">
                            {pastPaged.rows.map((b) => {
                                const appeal = appealByBan.get(b.id) ?? null;
                                return (
                                    <li key={b.id} className="rounded-[13px] border border-line bg-panel px-4 py-3.5">
                                        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                            <span className="text-[13.5px] font-semibold text-ink">{nameOf(b.userId, b.userId == null ? 'Unlinked account' : 'Former member')}</span>
                                            <span className="font-mono text-[11px] text-faint">{`${banLengthWords(b)} · placed ${fmt(b.bannedAt)} by ${nameOf(b.bannedById, 'a former member')}`}</span>
                                        </p>
                                        <p className="mt-1 text-[12.5px] text-mute">{`“${b.reason}”`}</p>
                                        <p className="mt-1.5 text-[12px] text-ink-2">
                                            {b.liftedAt
                                                ? `Lifted ${fmt(b.liftedAt)} by ${b.liftedById != null ? nameOf(b.liftedById, 'a former member') : 'a former member'}${b.liftReason ? `: ${b.liftReason}` : ''}`
                                                : `Ran out ${fmt(b.expiresAt)}`}
                                        </p>
                                        {appeal && (
                                            <div className="mt-2.5 border-t border-line-2 pt-2.5">
                                                <p className="flex flex-wrap items-center gap-2">
                                                    <StatusChip size="sm" word={appeal.status === 'accepted' ? 'Accepted' : appeal.status === 'rejected' ? 'Declined' : isOpenOutcome(appeal.outcome) ? 'Under review' : 'Closed'} />
                                                    <span className="font-mono text-[11px] text-faint">{`appealed ${fmt(appeal.createdAt)}`}</span>
                                                    {openPast !== appeal.id && (
                                                        <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => setOpenPast(appeal.id)}>Read appeal</ActionButton>
                                                    )}
                                                    {appeal.caseId && (
                                                        <ActionButton variant="link" size="sm" className="max-md:min-h-11" onClick={() => openCase(appeal)} data-testid="past-appeal-open-case">Open the case</ActionButton>
                                                    )}
                                                </p>
                                                {openPast === appeal.id && <AppealStatement appealId={appeal.id} tone="line" name={nameOf(b.userId, b.userId == null ? 'Unlinked account' : 'Former member')} />}
                                            </div>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                        <Pager page={pastPaged.page} pages={pastPaged.pages} total={pastPaged.total} noun="bans" nounOne="ban" onPage={pastPaged.setPage} size={pageSize} onSize={setPageSize} focusRef={historyHeadRef} label="History pages" className="mt-3" />
                        </section>
                    )
                )}
            </div>
        );

    // One record at a time: the appeal's case, else the ban being placed (or a person the address names who is not there).
    const record = appealId !== null ? 'appeal' : panelTarget !== null ? 'ban' : linkedGone ? 'gone' : removalGone ? 'removal-gone' : null;
    const keep = useListKept<HTMLDivElement>(record !== null);
    return (
        <div ref={keep} className="min-h-full flex flex-col">
            {record === 'appeal' && appealId !== null && <AppealCaseRecord appealId={appealId} onBack={() => setItem(null)} />}
            {record === 'ban' && panelTarget !== null && (
                <ConsoleRecord page={page} name={panelTarget === 'pick' ? 'Issue a ban' : `Ban ${panelTarget.name}`} onBack={closePanel} heading>
                    {/* 1i's proportion: the panel is a form, kept to a reading column at any width. */}
                    <div className="max-w-[640px]">{panel}</div>
                </ConsoleRecord>
            )}
            {record === 'gone' && (
                <ConsoleRecord page={page} name="Issue a ban" onBack={closePanel} heading>
                    <p role="status" className="text-[13px] text-mute" data-testid="ban-target-gone">That person isn&apos;t on the roster.</p>
                </ConsoleRecord>
            )}
            {record === 'removal-gone' && (
                <ConsoleRecord page={page} name="Removal recommended" onBack={closePanel} heading>
                    <p role="status" className="text-[13px] text-mute" data-testid="removal-gone">
                        {removalRow === null ? 'That removal isn’t on the list.' : 'That person isn’t on the roster.'}
                    </p>
                </ConsoleRecord>
            )}
            <div hidden={record !== null} className={record !== null ? undefined : 'min-h-full flex flex-col'} data-testid="bans-list">
                <ConsolePage
                    page={page}
                    explainer="A ban locks the person out at once and shows them your reason. Their record stays as it is."
                    actions={(
                        <ActionButton variant="danger" size="sm" className="max-md:min-h-11" icon={<i className="fa-solid fa-user-slash text-[11px]" />} onClick={() => setItem(ISSUE_ITEM)}>Issue a ban</ActionButton>
                    )}
                >
                    {body}
                </ConsolePage>
            </div>
        </div>
    );
}

interface AppealFile {
    /** The statement (the case's text); null when the record reads withheld. */
    text: string | null;
    /** Whether the reader may write on the case: the server's word (`canWrite`), so a reader it refuses gets no note box. */
    canWrite: boolean;
    /** The officers' notes, newest first; null when the record came without its log. */
    notes: CaseEntryView[] | null;
    /** The record's log is cut: older notes may be in the case. */
    more: boolean;
}

/** The `ban_appeal?id=` record as this page draws it; null: not that shape. */
function landAppealFile(raw: unknown): AppealFile | null {
    const record = (raw as { banAppeal?: { record?: { view?: unknown; canWrite?: unknown; caseFile?: { allegation?: unknown }; entries?: unknown; entriesNext?: unknown } } } | null)?.banAppeal?.record;
    if (!record || typeof record.view !== 'string') return null;
    if (record.view !== 'full') return { text: null, canWrite: false, notes: null, more: false };
    if (typeof record.caseFile?.allegation !== 'string') return null;
    return {
        text: record.caseFile.allegation,
        canWrite: record.canWrite === true,
        notes: Array.isArray(record.entries) ? landEntries(record.entries).filter((e) => e.kind === 'note' && e.internal) : null,
        more: typeof record.entriesNext === 'string',
    };
}

/**
 * One appeal's statement and the officers' notes on it, read from its case record when the card opens. `canNote`: a
 * waiting appeal, whose readers who may write on it get the note box.
 */
function AppealStatement({ appealId, tone, name, canNote = false }: { appealId: number; tone: 'warn' | 'line'; name: string; canNote?: boolean }) {
    const { read, retry } = useConsoleRead(subsetQuery('ban_appeal', { id: String(appealId) }), landAppealFile);
    if (read.status === 'loading') return <ConsoleSkeleton rows={2} label="Reading the appeal" delay={SKELETON_DELAY_MS} className="mt-2.5" />;
    if (read.status === 'error') {
        return (
            <p className="mt-2.5 flex flex-wrap items-center gap-2 text-[12.5px] text-mute">
                Couldn&apos;t read the appeal.
                <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => { void retry(); }}>Try again</ActionButton>
            </p>
        );
    }
    if (read.data.text === null) return <p className="mt-2.5 text-[12.5px] text-mute">You can&apos;t read this appeal.</p>;
    const { text, notes, more, canWrite } = read.data;
    const box = canNote && canWrite;
    return (
        <>
            <blockquote className={cx('mt-2.5 border-l-2 pl-3.5 text-[13px] leading-[1.6] text-ink whitespace-pre-wrap break-words', tone === 'warn' ? 'border-warn/50' : 'border-line-strong')}>
                {`“${text}”`}
            </blockquote>
            {(box || notes === null || notes.length > 0 || more) && <StaffNotes appealId={appealId} name={name} notes={notes} more={more} box={box} onAdded={retry} />}
        </>
    );
}

/** The officers' notes on an appeal, staff only (`ban:add_appeal_note`), and the box to add one. */
function StaffNotes({ appealId, name, notes, more, box, onAdded }: { appealId: number; name: string; notes: CaseEntryView[] | null; more: boolean; box: boolean; onAdded: () => Promise<void> }) {
    const { rpcAction } = useData();
    const { addToast } = useNotification();
    const fmt = useFormatDate();
    const id = useId();
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const [refused, setRefused] = useState<string | null>(null);

    const add = async () => {
        const message = text.trim();
        if (!message) {
            setRefused('Write the note first.');
            return;
        }
        setBusy(true);
        setRefused(null);
        try {
            await rpcAction('ban:add_appeal_note', { appealId, message });
        } catch (e) {
            // The words stay in the box.
            setRefused(refusalWords(e, 'The note was not added. Try again.'));
            setBusy(false);
            return;
        }
        setText('');
        addToast('Note added', null, '', { variant: 'success' });
        await onAdded();
        setBusy(false);
    };

    return (
        <section aria-labelledby={`${id}-title`} className="mt-3 flex flex-col gap-2.5 rounded-lg border border-dashed border-line-strong bg-well p-3" data-testid="appeal-staff-notes" data-capture="classified">
            <h3 id={`${id}-title`} className="flex flex-wrap items-center gap-x-2 text-[12.5px] font-semibold text-ink">
                <i className="fa-solid fa-lock text-[11px] text-mute" aria-hidden="true" />
                Staff notes
                <span className="font-normal text-mute">{`Never shown to ${name}`}</span>
            </h3>
            {notes === null && <p className="text-[12.5px] text-mute">Couldn&apos;t read the notes.</p>}
            {notes !== null && notes.length > 0 && (
                <ul className="flex flex-col gap-2.5" aria-label="Staff notes">
                    {notes.map((n) => (
                        <li key={n.id} className="flex flex-col gap-1">
                            <p className="whitespace-pre-wrap break-words text-[13px] leading-[1.55] text-ink">{n.message}</p>
                            <p className="flex flex-wrap items-center gap-x-2 text-[12px] text-mute">
                                {n.authorId !== null ? <MemberChip userId={n.authorId} density="inline" shift={null} /> : 'A former member'}
                                <span>{fmt(n.createdAt)}</span>
                            </p>
                        </li>
                    ))}
                </ul>
            )}
            {more && <p className="text-[12px] text-warn">Only the case’s newest entries are read here. Older notes may be in the case.</p>}
            {box && (
                <div className="flex flex-col gap-1.5">
                    <label htmlFor={`${id}-note`}><MonoLabel size="xs" tone="faint">Add a note for other officers</MonoLabel></label>
                    <TextArea
                        id={`${id}-note`}
                        rows={2}
                        maxLength={ENTRY_MESSAGE_MAX}
                        value={text}
                        onChange={(e) => { setText(e.target.value); setRefused(null); }}
                        aria-invalid={refused !== null || undefined}
                        aria-describedby={`${id}-title${refused !== null ? ` ${id}-refused` : ''}`}
                    />
                    {refused !== null && <p id={`${id}-refused`} role="alert" className="text-[12px] leading-[1.5] text-risk">{refused}</p>}
                    <ActionButton variant="ghost" size="sm" className="self-start max-md:min-h-11" loading={busy} onClick={() => { void add(); }}>Add note</ActionButton>
                </div>
            )}
        </section>
    );
}

/** The reason a rejection needs: the wall shows it to them. */
function DeclineReason({ name, value, missing, onChange }: { name: string; value: string; missing: boolean; onChange: (text: string) => void }) {
    const id = useId();
    return (
        <div className="mt-3 flex flex-col gap-1.5">
            <label htmlFor={`${id}-why`}><MonoLabel size="xs" tone="faint">{`Reason if you reject · shown to ${name}`}</MonoLabel></label>
            <TextArea
                id={`${id}-why`}
                rows={2}
                maxLength={DECLINE_REASON_MAX}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                aria-invalid={missing || undefined}
                aria-describedby={`${id}-why-hint`}
            />
            <p id={`${id}-why-hint`} role={missing ? 'alert' : undefined} className={cx('text-[12px] leading-[1.5]', missing ? 'text-risk' : 'text-mute')}>
                {missing ? 'Give the reason they will read.' : 'They read it when they try to sign in.'}
            </p>
        </div>
    );
}

/** In force: the soonest to run out first, the permanent ones last. */
function expiryOrder(b: OrgBan): number {
    if (!b.expiresAt) return Number.MAX_SAFE_INTEGER;
    const t = Date.parse(b.expiresAt);
    return Number.isFinite(t) ? t : Number.MAX_SAFE_INTEGER;
}
