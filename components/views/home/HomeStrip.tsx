import React, { useEffect, useMemo, useRef } from 'react';
import { useAuth, useFormatDate } from '../../../contexts/AuthContext';
import { useConfig } from '../../../contexts/ConfigContext';
import { useMembers } from '../../../contexts/MembersContext';
import { useNavActions } from '../../../contexts/useNavActions';
import { useOperations } from '../../../contexts/OperationsContext';
import { useOperationsRead } from '../../../hooks/useOperationsRead';
import { isWireLive } from '../../../lib/duty';
import { cx } from '../../shared/ui/surface/cx';
import { localHour, nextOperation, partOfDay, tonightRibbon, untilWords, watchHeldEnded, watchPillWords } from './bridgeModel';
import TonightRibbon from './TonightRibbon';
import type { TonightVoteSource } from './tonightVote';

/**
 * The band at the top of the member home. It reads nothing Home did not already read: the org's banner
 * (`publicPageConfig.heroImageUrl`, Console › Public face) behind the greeting when the org set one, else the org's accent
 * on plain ground; the org's mark (`brandingConfig.iconUrl`, else its initials) with its name and motto; the greeting by
 * the viewer's local time; ONE live line from the duty board and the operations read Home already asks (the next scheduled
 * operation within a day); and the viewer's own duty state, whose dot is the page's one live pulse.
 *
 * The strip's four stats are gone (each repeated a section or a widget): NEEDS YOU is Needs you's count and door, ASSIGNED is
 * MY ASSIGNED WORK, ON DUTY is this line and On duty now, OPEN QUEUE is OPEN QUEUE. Honest states: an org that runs no shifts
 * gets no duty words at all; a board that could not be read says so, never "nobody"; operations not yet read, or not the
 * viewer's to read, add nothing to the line. Edit layout lives over the widgets (MemberHome).
 */

interface HomeStripProps {
    /** The page's one clock. */
    now: number;
    /**
     * The greeting, as a place the page can hand focus to (it is focusable by script only): the release briefing under the
     * band sends focus here when it is dismissed.
     */
    headingRef?: React.Ref<HTMLHeadingElement>;
    /** The Government strip's soonest owed vote, for Tonight's ribbon (tonightVote.ts); absent while the strip is not on the home. */
    vote?: TonightVoteSource | null;
}

const firstName = (name: string | undefined): string => {
    const first = (name ?? '').trim().split(/\s+/)[0];
    return first || 'there';
};

/** The org's initials for its mark when it has no icon: the first letters of its first two words. */
const initialsOf = (name: string): string => {
    const words = name.trim().split(/\s+/).filter(Boolean);
    return (words.slice(0, 2).map((w) => w[0]).join('') || '?').toUpperCase();
};

const DOT = <span aria-hidden="true" className="text-dim">·</span>;

/**
 * The ground over the org's banner, left to right: whole behind the greeting, then the banner-veil at the open end (20% on
 * dark, as drawn; 90% on light, where a dark banner would take the dark ink's words under 4.5:1), the stop between held at
 * 85% or the veil, whichever is more (styles/surfaces.css banner-veil, tests/lightHome.test.ts).
 */
export const BANNER_VEIL = 'bg-linear-to-r from-ground via-ground/[max(85%,var(--sf-banner-veil))] to-ground/(--sf-banner-veil)';

export default function HomeStrip({ now, headingRef, vote = null }: HomeStripProps) {
    const { currentUser } = useAuth();
    const fmt = useFormatDate();
    const { brandingConfig, publicPageConfig } = useConfig();
    const { myShift, onDutyCount, dutyMode, dutyUnknown, myWatch, myWatchUnknown, refreshDuty } = useMembers();
    const { operations } = useOperations();
    const opsRead = useOperationsRead({ ask: true }).state;
    const { viewOperationDetails, openGovernment } = useNavActions();

    const orgName = brandingConfig?.name?.trim() || 'Your org';
    const iconUrl = brandingConfig?.iconUrl?.trim() || '';
    const banner = publicPageConfig?.heroImageUrl?.trim() || '';
    const motto = publicPageConfig?.motto?.trim() || '';

    const modeOff = dutyMode === 'off';
    const live = !modeOff && !dutyUnknown && isWireLive(myShift, now);
    const greeting = `${partOfDay(localHour(now, fmt.prefs?.timezone))}, ${firstName(currentUser?.name)}.`;
    const orgId = currentUser?.organizationId ?? null;
    const next = useMemo(() => (opsRead === 'ok' ? nextOperation(operations, now, orgId) : null), [opsRead, operations, now, orgId]);
    // Signature touch 01: tonight's ribbon, from the same operations read (only once it landed) and the board's own watch.
    const tz = fmt.prefs?.timezone;
    const tonight = useMemo(
        () => tonightRibbon({ now, timezone: tz, operations: opsRead === 'ok' ? operations : null, orgId, watch: modeOff ? null : myWatch, vote }),
        [now, tz, opsRead, operations, orgId, modeOff, myWatch, vote],
    );
    const watchPill = live ? null : watchPillWords(myWatch, now);
    // Watches mode, and the board could not read the viewer's watch: said, never "No shift set" (could not tell is not none).
    const watchUnread = dutyMode === 'watches' && myWatchUnknown === true;
    // The held watch has ended and the board has not been read since: what follows it is unknown, so the pill claims nothing
    // (never "No shift set") and the band reads the board once, at the watch's end, with the existing duty read.
    const watchEnded = !modeOff && watchHeldEnded(myWatch, now);
    const endedKey = watchEnded && myWatch ? `${myWatch.id}|${myWatch.endsAt}` : null;
    const rereadForRef = useRef<string | null>(null);
    useEffect(() => {
        if (endedKey === null || rereadForRef.current === endedKey) return;
        rereadForRef.current = endedKey;
        void Promise.resolve(refreshDuty?.()).catch(() => undefined);
    }, [endedKey, refreshDuty]);

    const dutyPart = modeOff ? null : dutyUnknown ? (
        <span data-band-duty="unknown">{"Couldn't read duty"}</span>
    ) : (
        <span data-band-duty="count" className="inline-flex items-center gap-2">
            {onDutyCount > 0 && <span aria-hidden="true" className="size-2 rounded-full bg-ok" />}
            <span className="font-semibold text-ink">{onDutyCount > 0 ? `${onDutyCount} on duty` : 'Nobody on duty'}</span>
        </span>
    );
    const opPart = next && (
        <span data-band-next="">
            <button
                type="button"
                onClick={() => viewOperationDetails(next)}
                className="rounded-sm font-semibold text-accent hover:underline outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
            >
                {next.name}
            </button>
            {' launches in '}
            <span className="font-mono font-semibold text-ink tabular-nums">{untilWords(Date.parse(next.scheduledStart as string) - now)}</span>
        </span>
    );

    return (
        <section
            aria-label={orgName}
            data-testid="home-band"
            data-banner={banner ? 'image' : 'none'}
            data-live={live ? 'true' : 'false'}
            className="relative isolate overflow-hidden rounded-2xl border border-line bg-ground"
        >
            {banner ? (
                <>
                    <img src={banner} alt="" aria-hidden="true" data-testid="band-banner" className="absolute inset-0 -z-10 size-full object-cover" />
                    <span aria-hidden="true" data-testid="band-veil" className={cx('absolute inset-0 -z-10', BANNER_VEIL)} />
                    <span aria-hidden="true" className="absolute inset-x-0 bottom-0 -z-10 h-24 bg-linear-to-b from-transparent to-ground" />
                </>
            ) : (
                <span aria-hidden="true" data-testid="band-plain" className="absolute inset-0 -z-10 bg-linear-to-br from-accent/15 via-ground to-ground" />
            )}
            <div className="flex flex-col gap-6 px-4 py-7 md:px-8 md:py-10">
                <div className="flex items-center gap-4">
                    <span
                        aria-hidden="true"
                        data-testid="band-mark"
                        className="inline-flex size-14 flex-none items-center justify-center overflow-hidden rounded-xl border border-line-strong bg-panel text-[19px] font-bold tracking-[-0.01em] text-accent"
                    >
                        {iconUrl ? <img src={iconUrl} alt="" className="size-full object-cover" /> : initialsOf(orgName)}
                    </span>
                    <span className="flex min-w-0 flex-col">
                        <span className="truncate text-[15px] font-semibold leading-[1.45] text-ink">{orgName}</span>
                        {motto && <span className="truncate font-serif text-[17px] leading-[1.4] text-ink-2">{motto}</span>}
                    </span>
                </div>
                <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
                    <div className="min-w-0">
                        <h1
                            ref={headingRef}
                            tabIndex={-1}
                            className="rounded-[4px] text-[26px] font-bold leading-[1.15] tracking-[-0.02em] text-ink md:text-[34px] outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line"
                        >
                            {greeting}
                        </h1>
                        {(dutyPart || opPart) && (
                            <p data-testid="band-live" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-[15px] leading-[1.45] text-ink-2">
                                {dutyPart}
                                {dutyPart && opPart && DOT}
                                {opPart}
                            </p>
                        )}
                    </div>
                    {!modeOff && !dutyUnknown && (live || !watchEnded) && (
                        <div
                            data-testid="band-duty-state"
                            className={cx(
                                'inline-flex items-center gap-2.5 rounded-full border px-3.5 py-2 text-[13px] leading-none',
                                live ? 'border-ok/40 bg-ok/10 text-ink' : 'border-line bg-panel/80 text-ink-2',
                            )}
                        >
                            {live
                                ? <span aria-hidden="true" data-testid="duty-pulse" className="size-[9px] flex-none rounded-full bg-ok animate-pulse-live" />
                                : <span aria-hidden="true" className="size-[9px] flex-none rounded-full border border-mute" />}
                            {live && myShift
                                ? <span><span className="font-semibold">On duty</span>{` until ${fmt.time(myShift.endsAt)}`}</span>
                                : watchPill
                                    ? <span data-band-watch={watchPill.lead}>{`Your watch ${watchPill.lead} `}<span className="font-mono font-semibold">{fmt.time(watchPill.at)}</span></span>
                                    : watchUnread
                                        ? <span data-band-watch="unknown">{"Couldn't read your watch"}</span>
                                        : <span>No shift set</span>}
                        </div>
                    )}
                </div>
                {tonight && <TonightRibbon tonight={tonight} now={now} timezone={tz} onVote={vote ? () => openGovernment(vote.target.page, vote.target.record) : undefined} />}
            </div>
        </section>
    );
}
