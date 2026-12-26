import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import { useNavigation } from '../../../contexts/NavigationContext';
import { useMembers } from '../../../contexts/MembersContext';
import { useFormatDate } from '../../../contexts/SessionContext';
import { useViewGateContext } from '../../../hooks/useJumpTo';
import { useOpenNotificationLink } from '../../../hooks/useOpenNotificationLink';
import ModuleHeader from '../../shared/ui/surface/ModuleHeader';
import Segmented, { type SegmentedOptions } from '../../shared/ui/surface/Segmented';
import Pager from '../../shared/ui/surface/Pager';
import FacetMenu from '../../shared/ui/surface/FacetMenu';
import Banner from '../../shared/ui/surface/Banner';
import ActionButton from '../../shared/ui/surface/ActionButton';
import { useMemberChipRoster } from '../../shared/ui/surface/memberChipRoster';
import { weekWhere } from '../personnel/duty/coverModel';
import { useWeek } from '../../../hooks/useWeek';
import { formatUserTime } from '../../../lib/time';
import {
    WEEK_KINDS, WEEK_OFFSET_MAX, WEEK_OFFSET_MIN, WEEK_WORDS, isWeekKind, isWeekScope, type WeekKind, type WeekScope,
} from '../../../lib/week/kinds';
import {
    cellsOf, chosenDayIndexOf, dayCountOf, dayCountWords, drawnStandingsOf, freeTrackOf, owedVerbsOf, rowKeyOf, rowSpanOf,
    rowTagOf, rowsOfDay, rowsOfGroups, tightKeysOf, todayIndexOf, weekDaysOf, weekReadStandingOf, weekRowOpens, weekScopesOffered,
} from './weekModel';
import {
    DAY_EMPTY, DAY_NOT_KNOWN, dayHeadingOf, failedWords, kindLabelOf, partialPlacesOf, partialWords, unitLeftOutWords,
    weekEmptyWords, weekdayShortOf, zoneWords,
} from './weekWords';
import CommitmentsStrip from './CommitmentsStrip';
import WeekDayCard, { type DrawnRow } from './WeekDayCard';
import PageBody from '../../shared/ui/surface/PageBody';

// =============================================================================
// Mine every time it is walked into; My unit offered only with a unit and the roster; the weeks four back to eight ahead in
// the Cover's words; the answer from hooks/useWeek.ts. Read-only: its only controls are the scope, the weeks, the days, the
// facet, Try again and the row links. Honest: a day is said empty only when every kind it answers to came whole; a count is a
// floor while a kind is partial and absent while one failed or is still out.
// =============================================================================

const SCOPE_LABEL: Readonly<Record<WeekScope, string>> = Object.freeze({ mine: 'Mine', unit: 'My unit', org: 'The org' });
const PAGES = WEEK_OFFSET_MAX - WEEK_OFFSET_MIN + 1;
const opt = (s: WeekScope) => ({ value: s, label: SCOPE_LABEL[s] });
const SKELETON = 'h-3 rounded-sm bg-well animate-pulse';

/** The first load: a skeleton strip and three skeleton rows (still under Reduce motion: the global rule stops the pulse). */
function FirstLoad() {
    return (
        <div role="status" aria-label="Loading your week" className="flex flex-col gap-4" data-week-first-load="">
            <div aria-hidden="true" className="grid grid-cols-7 gap-1.5 md:ml-[125px] md:gap-[7px]">
                {['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((k) => <span key={k} className="block h-11 rounded-[4px] bg-well animate-pulse md:h-[38px]" />)}
            </div>
            <div aria-hidden="true" className="overflow-hidden rounded-[11px] border border-line-strong bg-panel">
                <div className="h-10 border-b border-line-2 bg-chrome" />
                {['w-1/2', 'w-1/3', 'w-2/5'].map((w) => (
                    <div key={w} className="flex min-h-14 items-center gap-3 border-b border-line-2 px-4 last:border-b-0 md:min-h-12">
                        <span className={`${SKELETON} w-12`} />
                        <span className={`${SKELETON} w-20`} />
                        <span className={`${SKELETON} ${w}`} />
                    </div>
                ))}
            </div>
        </div>
    );
}

const WeekView: React.FC = () => {
    const { currentUser, hasPermission } = useAuth();
    const { weekScope, weekOffset, weekDay, openWeek, replaceWeek, openMe } = useNavigation();
    const gate = useViewGateContext();
    const { memberById } = useMembers();
    const roster = useMemberChipRoster();
    const openLink = useOpenNotificationLink();
    const fmt = useFormatDate();
    const dateFormat = fmt.prefs.dateFormat;
    // Today, as the clock moves past midnight while the page is open (a minute's tick; nothing is read again).
    const [nowMs, setNowMs] = useState(() => Date.now());
    useEffect(() => {
        const t = setInterval(() => setNowMs(Date.now()), 60_000);
        return () => clearInterval(t);
    }, []);
    const [facet, setFacet] = useState<WeekKind | null>(null);

    const scopes = useMemo(() => weekScopesOffered(currentUser?.unit?.id ?? null, hasPermission('user:view:roster')), [currentUser?.unit?.id, hasPermission]);
    const offered = scopes.includes(weekScope);
    const scopeOptions: SegmentedOptions = scopes.length === 3
        ? [opt('mine'), opt('unit'), opt('org')]
        : [opt('mine'), opt('org')];
    // A scope the viewer is not offered (an address naming My unit to a member without a unit) lands on Mine, replaced.
    useEffect(() => {
        if (!offered) replaceWeek('mine', weekOffset, weekDay);
    }, [offered, replaceWeek, weekOffset, weekDay]);
    const week = useWeek({ scope: weekScope, offset: weekOffset, enabled: offered, nowMs });
    const zone = week.zone;

    const days = useMemo(() => (week.from !== null && zone !== null ? weekDaysOf(week.from, zone) : null), [week.from, zone]);
    // The facet offers only the kinds this viewer reads in this scope (answered, or named as failed); one it no longer offers
    // is no filter.
    const facetKinds = useMemo(() => WEEK_KINDS.filter((k) => week.groups.some((g) => g.kind === k) || week.failedKinds.includes(k)), [week.groups, week.failedKinds]);
    const facetKind = facet !== null && facetKinds.includes(facet) ? facet : null;
    const allRows = useMemo(() => rowsOfGroups(week.groups, null), [week.groups]);
    const rows = useMemo(() => (facetKind === null ? allRows : rowsOfGroups(week.groups, new Set([facetKind]))), [allRows, week.groups, facetKind]);
    const standings = useMemo(() => drawnStandingsOf(week.standings, week.unnamedFailure, facetKind), [week.standings, week.unnamedFailure, facetKind]);
    const standing = weekReadStandingOf(standings);
    const loading = standings.includes('pending');
    const cells = useMemo(() => (days ? cellsOf(days, rows, standings) : []), [days, rows, standings]);
    const chosen = days ? chosenDayIndexOf(days, weekDay, nowMs) : 0;
    const today = days ? todayIndexOf(days, nowMs) : -1;
    const day = days?.[chosen] ?? null;

    const verbs = useMemo(() => owedVerbsOf(weekScope === 'mine' ? week.owed : null), [weekScope, week.owed]);
    const tight = useMemo(() => tightKeysOf(allRows, weekScope), [allRows, weekScope]);
    const selfId = currentUser?.id ?? null;
    const people = useMemo(() => ({ selfId, onDirectory: (id: number) => memberById.has(id) }), [selfId, memberById]);

    const drawn: DrawnRow[] = useMemo(() => {
        if (!day || zone === null) return [];
        const timeOf = (iso: string) => formatUserTime(iso, { timezone: zone, dateFormat });
        return rowsOfDay(rows, day).map(({ row, continued }) => {
            const end = rowSpanOf(row)?.endMs ?? null;
            const time = continued && row.endsAt !== null && end !== null
                ? `until ${weekdayShortOf(end, zone)} ${timeOf(row.endsAt)}`
                : timeOf(row.at);
            return {
                key: rowKeyOf(row),
                row,
                time,
                tag: rowTagOf(row, verbs, tight),
                opens: weekRowOpens(row, gate, people),
                people: (row.people ?? []).filter((id) => roster.byId.has(id)),
            };
        });
    }, [day, zone, dateFormat, rows, verbs, tight, gate, people, roster.byId]);

    const count = dayCountOf(drawn.length, standings);
    // A day with no rows says so in words below; its heading carries no "0 things".
    const countWords = count === null || count.n === 0 ? null : dayCountWords(count, weekScope, week.unit?.name ?? null);
    let none: string | null = null;
    if (drawn.length === 0 && !loading) {
        if (standing !== 'whole') none = DAY_NOT_KNOWN;
        else none = facetKind === null && allRows.length === 0 ? weekEmptyWords(weekScope, week.unit?.name ?? null) : DAY_EMPTY;
    }
    const partialKinds = WEEK_KINDS.filter((k) => (facetKind === null || k === facetKind) && week.standings.get(k) === 'partial');
    const footWords = partialWords(partialKinds);
    const foot = footWords === null
        ? null
        : { words: footWords, places: partialPlacesOf(partialKinds).filter((p) => weekRowOpens({ link: p.to }, gate, people)) };
    const unitLine = weekScope === 'unit' ? unitLeftOutWords(gate) : null;
    const failed = failedWords(week.failedKinds, week.unnamedFailure);
    const free = weekScope === 'mine' ? freeTrackOf(week.freeDays) : null;

    const zw = zone !== null && week.zoneSource !== null ? zoneWords(zone, week.zoneSource, day?.startsMs ?? nowMs) : null;
    const meta = zw ? (
        <span data-week-zone="">
            {zw.words}
            {zw.setYours && (
                <>
                    {' · '}
                    <button type="button" className="text-accent underline-offset-2 hover:underline" onClick={() => openMe('settings')}>Set yours in your profile</button>
                </>
            )}
        </span>
    ) : undefined;

    const choose = useCallback((i: number) => {
        const d = days?.[i];
        if (d) replaceWeek(weekScope, weekOffset, d.day);
    }, [days, replaceWeek, weekScope, weekOffset]);

    return (
        <div className="flex h-full flex-col overflow-hidden" data-testid="week-view">
            <ModuleHeader icon="fa-calendar-week" title="The week" meta={meta} sections={[]} sectionsLabel="The week" />
            <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden" data-testid="week-scroll">
                <PageBody className="flex flex-col gap-4 py-4 md:py-6">
                    <div className="flex flex-wrap items-center gap-3">
                        <Segmented
                            label="Whose week"
                            options={scopeOptions}
                            value={weekScope}
                            onChange={(v) => { if (isWeekScope(v)) openWeek(v, weekOffset, null); }}
                        />
                        <Pager
                            page={weekOffset - WEEK_OFFSET_MIN + 1}
                            pages={PAGES}
                            total={null}
                            noun="weeks"
                            nounOne="week"
                            words="weeks"
                            where={weekWhere(weekOffset)}
                            onPage={(p) => openWeek(weekScope, p + WEEK_OFFSET_MIN - 1, null)}
                        />
                        {facetKinds.length > 1 && (
                            <FacetMenu<WeekKind>
                                name="Kinds"
                                icon="fa-filter"
                                value={facetKind}
                                options={facetKinds.map((k) => ({ value: k, label: kindLabelOf(k) }))}
                                onChange={(v) => setFacet(v !== null && isWeekKind(v) ? v : null)}
                                anyLabel="All"
                            />
                        )}
                    </div>

                    {week.phase === 'loading' && <FirstLoad />}

                    {(week.phase === 'failed' || (week.phase === 'answered' && days === null)) && (
                        <div role="alert" className="flex flex-col items-start gap-3 rounded-[12px] border border-line-strong bg-panel px-5 py-6" data-week-unreadable="">
                            <p className="m-0 text-[14px] font-semibold text-ink">{week.problem ?? WEEK_WORDS.unreadable}</p>
                            <ActionButton variant="ghost" size="sm" loading={week.retrying} onClick={week.retry}>Try again</ActionButton>
                        </div>
                    )}

                    {week.phase === 'answered' && days !== null && zone !== null && day !== null && (
                        <>
                            {failed !== null && (
                                <Banner
                                    tone="warn"
                                    variant="boxed"
                                    title={failed}
                                    data-week-failed=""
                                    action={<ActionButton variant="link" size="sm" loading={week.retrying} onClick={week.retry}>Try again</ActionButton>}
                                >
                                    {week.rateLimited && week.problem ? week.problem : null}
                                </Banner>
                            )}
                            <CommitmentsStrip days={days} cells={cells} zone={zone} chosen={chosen} today={today} onChoose={choose} free={free} />
                            <WeekDayCard
                                heading={dayHeadingOf(day.startsMs, zone)}
                                count={countWords}
                                rows={drawn}
                                onOpen={openLink}
                                none={none}
                                loading={loading}
                                foot={foot}
                                unitLine={unitLine}
                            />
                        </>
                    )}
                </PageBody>
            </div>
        </div>
    );
};

export default WeekView;
