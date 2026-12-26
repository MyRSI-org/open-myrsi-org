import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActionButton, Dial, MemberChip, MonoLabel, Pager, SignedLine, SkeletonRows, useCursorPages, usePageSize } from '../../../shared/ui';
import { SKELETON_DELAY_MS } from '../../../shared/ui/surface/useShownAfter';
import { useAuth, useFormatDate } from '../../../../contexts/AuthContext';
import { useData } from '../../../../contexts/DataContext';
import { useMembers } from '../../../../contexts/MembersContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { usePersonnelRecord } from '../../../../hooks/usePersonnelRecord';
import { isClientTier } from '../../../../lib/clientTier';
import { RECORD_DEPARTURE_PERMISSION } from '../../../../lib/peopleOps';
import { formatUserDate } from '../../../../lib/time';
import { ReadFailed } from '../ReadFailed';
import { peopleOpsAct, wordsOf } from '../peopleOpsClient';
import type { Fact } from '../shell/peopleOpsShellModel';
import { SponsorDialog, VerdictDialog } from './OnboardingDialogs';
import OnboardingChecklist from './OnboardingChecklist';
import { SponsorWordEditor, SponsorWordRead } from './SponsorWord';
import {
    MANAGE_ONBOARDING, REVIEW_WORDS, VERDICT_WORDS, dayOf, extendOffered, focalOf, lengthOf, onboardingFacts, pressing, reviewOf, rowLine, ticksOf, toneOf,
    type ChecklistItem, type OnboardingRead, type TrackView, type Verdict,
} from './onboardingModel';

/**
 * Onboarding: probation is the end of joining, not a tracker of its own. The focal card is the most pressing started track
 * (or the one chosen): the Dial of days elapsed, sweeping once; what they have done read back from their record
 * (operations, requests, certifications, conduct; never a rating); the org's checklist and its ticks; the sponsor as a
 * SignedLine, with their word signed where the server sent it, which the sponsor writes here or on the member's record;
 * and the three verdicts, each with a reason. Every other started track is a row ("Day 8 · no sponsor assigned · checklist
 * 0 of 4", Assign sponsor); an accepted member who has not started is a row with Start onboarding. Every act is
 * `hr:manager`'s and hidden without it (the sponsor may tick their own member's checklist); nobody acts on their own
 * track.
 */
export interface OnboardingPageProps {
    load: (limit: number, after: string | null) => Promise<OnboardingRead>;
    now: number;
    /** A People Ops change arrived: page 1 is read again in place. */
    refreshSignal?: number;
    onFacts?: (facts: Fact[]) => void;
}

const ROW = 'flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[12px] border bg-panel px-4 py-3 min-w-0';

export default function OnboardingPage({ load, now, refreshSignal = 0, onFacts }: OnboardingPageProps) {
    const { currentUser, hasPermission } = useAuth();
    const { orgMeta } = useData();
    const { allUsers } = useMembers();
    const { addToast } = useNotification();
    const fmt = useFormatDate();
    const [size, setSize] = usePageSize('people-onboarding');
    const headRef = useRef<HTMLHeadingElement>(null);
    const [checklist, setChecklist] = useState<ChecklistItem[]>([]);
    const factsRef = useRef(onFacts);
    useEffect(() => { factsRef.current = onFacts; });

    const read = useCallback(async (cursor: string | null) => {
        const page = await load(size, cursor);
        setChecklist(page.checklist);
        if (cursor === null) factsRef.current?.(onboardingFacts(page.tracks, page.next !== null, now));
        return { rows: page.tracks, next: page.next };
    }, [load, size, now]);
    const pages = useCursorPages<TrackView, string>(read, size);
    const { refresh } = pages;
    const seenRef = useRef(refreshSignal);
    useEffect(() => {
        if (seenRef.current === refreshSignal) return;
        seenRef.current = refreshSignal;
        refresh();
    }, [refreshSignal, refresh]);

    const selfId = currentUser?.id ?? null;
    const manager = hasPermission(MANAGE_ONBOARDING);
    const mayRecordDeparture = hasPermission(RECORD_DEPARTURE_PERMISSION);
    const nameOf = useCallback((id: number | null) => (id === null ? null : allUsers.find((u) => u.id === id)?.name ?? null), [allUsers]);
    const candidates = useMemo(
        () => allUsers.filter((u) => !isClientTier(u, orgMeta) && !u.departedAt),
        [allUsers, orgMeta],
    );

    const [chosen, setChosen] = useState<string | null>(null);
    const [verdict, setVerdict] = useState<{ track: TrackView; verdict: Verdict } | null>(null);
    const [sponsoring, setSponsoring] = useState<TrackView | null>(null);
    const [busy, setBusy] = useState<string | null>(null);

    const rows = pages.rows;
    const focal = focalOf(rows, chosen);
    const others = pressing(rows).filter((t) => t.id !== focal?.id);
    const waiting = rows.filter((t) => t.startedAt === null);
    const mayAct = (t: TrackView) => manager && t.userId !== selfId;

    const act = async (key: string, action: string, payload: Record<string, unknown>, done: string, failed: string) => {
        setBusy(key);
        try {
            await peopleOpsAct(action, payload);
            addToast(done, null, '', { variant: 'success' });
            refresh();
        } catch (err) {
            addToast(wordsOf(err, failed), null, '', { variant: 'error' });
        } finally {
            setBusy(null);
        }
    };

    if (pages.status === 'error' && rows.length === 0) return <ReadFailed what="onboarding" onRetry={pages.retry} />;
    if (pages.status === 'loading' && rows.length === 0) return <SkeletonRows rows={3} bar="h-16 rounded-xl" label="Reading onboarding" delay={SKELETON_DELAY_MS} className="py-8" />;

    return (
        <section className="flex flex-col gap-3 min-w-0" data-testid="onboarding-page" aria-labelledby="onboarding-head">
            <h2 id="onboarding-head" ref={headRef} tabIndex={-1} className="sr-only">Onboarding</h2>
            {rows.length === 0 && pages.page === 1 && (
                <p className="py-8 text-[13px] text-mute" data-testid="onboarding-empty">Nobody is in onboarding.</p>
            )}
            {focal && (
                <FocalCard
                    track={focal}
                    now={now}
                    checklist={checklist}
                    sponsorName={nameOf(focal.sponsorUserId)}
                    memberName={nameOf(focal.userId) ?? 'This member'}
                    mayAct={mayAct(focal)}
                    mayTick={focal.userId !== selfId && (manager || (selfId !== null && focal.sponsorUserId === selfId))}
                    selfIsSponsor={selfId !== null && focal.sponsorUserId === selfId && focal.userId !== selfId}
                    onReload={refresh}
                    busy={busy}
                    prefs={fmt.prefs}
                    onTick={(item, ticked) => { void act(`tick:${item}`, 'hr:tick_checklist', { trackId: focal.id, itemId: item, ticked }, ticked ? 'Ticked.' : 'Unticked.', 'That item was not changed. Try again.'); }}
                    onVerdict={(v) => setVerdict({ track: focal, verdict: v })}
                    onSponsor={() => setSponsoring(focal)}
                />
            )}
            {others.map((t) => {
                const tone = toneOf(t, now);
                const length = lengthOf(t) ?? 1;
                const day = dayOf(t, now) ?? 0;
                const noSponsor = t.sponsorUserId === null;
                return (
                    <div key={t.id} className={`${ROW} ${noSponsor ? 'border-risk/35' : 'border-line'}`} data-onboarding-row={t.id}>
                        <Dial value={Math.min(day, length)} max={length} size={28} tone={tone} fill="none" label={`Day ${day} of ${length}`}>{day}</Dial>
                        <button type="button" onClick={() => setChosen(t.id)} className="min-w-0 flex-1 text-left rounded-md outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line" aria-label={`Open ${nameOf(t.userId) ?? 'this member'}'s onboarding`}>
                            <MemberChip userId={t.userId} density="inline" link="none" shift={null} />
                            <p className={`mt-0.5 text-[12px] ${noSponsor ? 'text-risk' : 'text-mute'}`}>{rowLine(t, now, nameOf(t.sponsorUserId), checklist).join(' · ')}</p>
                        </button>
                        {noSponsor && mayAct(t) ? (
                            <ActionButton variant="danger" size="sm" className="max-md:min-h-11" onClick={() => setSponsoring(t)}>Assign sponsor</ActionButton>
                        ) : (
                            <span className="text-[12px] text-mute">{reviewOf(t, now) === 'running' ? 'On track' : REVIEW_WORDS[reviewOf(t, now) as 'due' | 'overdue']}</span>
                        )}
                    </div>
                );
            })}
            {waiting.length > 0 && (
                <div className="flex flex-col gap-2 mt-2" data-testid="onboarding-waiting">
                    <MonoLabel as="h3" size="xs" tone="dim">Accepted, not started</MonoLabel>
                    {waiting.map((t) => (
                        <div key={t.id} className={`${ROW} border-line border-dashed`} data-onboarding-waiting={t.id}>
                            <div className="min-w-0 flex-1">
                                <MemberChip userId={t.userId} density="inline" shift={null} />
                                <p className="mt-0.5 text-[12px] text-mute">{`Accepted ${formatUserDate(t.acceptedAt, fmt.prefs)} · not started`}</p>
                            </div>
                            {mayAct(t) && (
                                <ActionButton
                                    variant="primary"
                                    size="sm"
                                    className="max-md:min-h-11"
                                    loading={busy === `start:${t.id}`}
                                    onClick={() => { void act(`start:${t.id}`, 'hr:start_onboarding', { trackId: t.id }, 'Onboarding started.', 'Onboarding was not started. Try again.'); }}
                                >
                                    Start onboarding
                                </ActionButton>
                            )}
                        </div>
                    ))}
                </div>
            )}
            {pages.status === 'error' && rows.length > 0 && <ReadFailed what="the next page" onRetry={pages.retry} />}
            {(pages.hasOlder || pages.page > 1) && (
                <Pager
                    page={pages.page}
                    pages={null}
                    hasNext={pages.hasOlder}
                    busy={pages.status === 'loading'}
                    noun="members"
                    nounOne="member"
                    onPage={(p) => (p > pages.page ? pages.older() : pages.newer())}
                    size={size}
                    onSize={setSize}
                    focusRef={headRef}
                    label="Onboarding pages"
                />
            )}
            {verdict && (
                <VerdictDialog
                    verdict={verdict.verdict}
                    trackId={verdict.track.id}
                    memberName={nameOf(verdict.track.userId) ?? 'this member'}
                    mayRecordDeparture={mayRecordDeparture}
                    onClose={() => setVerdict(null)}
                    onDone={(r) => {
                        setVerdict(null);
                        const said = r.verdict === 'confirm' ? 'Confirmed as a full member.'
                            : r.verdict === 'extend' ? 'Probation extended.'
                                : r.departure === 'owed' ? 'Verdict recorded. Their departure is owed to someone who may record it.' : 'They have left the org. Their record stays.';
                        addToast(said, null, '', { variant: 'success' });
                        refresh();
                    }}
                />
            )}
            {sponsoring && (
                <SponsorDialog
                    trackId={sponsoring.id}
                    memberName={nameOf(sponsoring.userId) ?? 'this member'}
                    current={sponsoring.sponsorUserId}
                    candidates={candidates.filter((c) => c.id !== sponsoring.userId)}
                    onClose={() => setSponsoring(null)}
                    onDone={() => { setSponsoring(null); addToast('Sponsor assigned.', null, '', { variant: 'success' }); refresh(); }}
                />
            )}
        </section>
    );
}

interface FocalCardProps {
    track: TrackView;
    now: number;
    checklist: readonly ChecklistItem[];
    sponsorName: string | null;
    memberName: string;
    mayAct: boolean;
    mayTick: boolean;
    /** The viewer is this track's sponsor: their word is an editor, not a quote. */
    selfIsSponsor: boolean;
    onReload: () => void;
    busy: string | null;
    prefs: Parameters<typeof formatUserDate>[1];
    onTick: (itemId: string, ticked: boolean) => void;
    onVerdict: (v: Verdict) => void;
    onSponsor: () => void;
}

function FocalCard({ track, now, checklist, sponsorName, memberName, mayAct, mayTick, selfIsSponsor, onReload, busy, prefs, onTick, onVerdict, onSponsor }: FocalCardProps) {
    const day = dayOf(track, now) ?? 0;
    const length = lengthOf(track) ?? 1;
    const tone = toneOf(track, now);
    const review = reviewOf(track, now);
    const ticked = new Set(track.tickedItemIds);
    const done = ticksOf(track, checklist);
    return (
        <article className={`rounded-[13px] border bg-panel min-w-0 ${tone === 'ok' ? 'border-line' : tone === 'warn' ? 'border-warn/45' : 'border-risk/40'}`} data-testid="onboarding-focal" data-track={track.id}>
            <header className="flex flex-wrap items-center gap-4 px-4 py-4 md:px-5">
                <Dial value={Math.min(day, length)} max={length} size={64} tone={tone} label={`Day ${day} of ${length}`}>
                    <span className="flex flex-col items-center gap-0.5">{day}<span className="font-mono text-[8px] tracking-[0.14em] text-faint">{`OF ${length}`}</span></span>
                </Dial>
                <div className="min-w-0 flex-1 flex flex-col gap-2">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
                        <MemberChip userId={track.userId} density="row" shift={null} />
                        {track.startedAt && <MonoLabel size="xs" tone="dim">{`Started ${formatUserDate(track.startedAt, prefs)}`}</MonoLabel>}
                        {track.endsAt && <MonoLabel size="xs" tone="dim">{`Ends ${formatUserDate(track.endsAt, prefs)}`}</MonoLabel>}
                        {review !== 'running' && <MonoLabel size="xs" tone={review === 'overdue' ? 'risk' : 'warn'} weight="bold" data-testid="onboarding-review">{REVIEW_WORDS[review]}</MonoLabel>}
                        {track.extendedAt && <MonoLabel size="xs" tone="warn">{`Extended ${formatUserDate(track.extendedAt, prefs)}`}</MonoLabel>}
                    </div>
                    <ActsReadBack userId={track.userId} />
                </div>
            </header>
            <div className="grid gap-4 border-t border-line-2 px-4 py-4 md:px-5 md:grid-cols-2">
                <div className="min-w-0">
                    <MonoLabel as="h4" size="xs" tone="dim" className="mb-2">{checklist.length > 0 ? `Checklist, set by the org · ${done} of ${checklist.length}` : 'Checklist, set by the org'}</MonoLabel>
                    {checklist.length === 0 ? (
                        <p className="text-[12.5px] text-mute">The org has no checklist.</p>
                    ) : (
                        <OnboardingChecklist
                            items={checklist}
                            ticked={ticked}
                            mayTick={mayTick}
                            busyItemId={busy !== null && busy.startsWith('tick:') ? busy.slice(5) : null}
                            onTick={onTick}
                        />
                    )}
                </div>
                <div className="min-w-0 flex flex-col gap-2">
                    <MonoLabel as="h4" size="xs" tone="dim">Sponsor</MonoLabel>
                    {track.sponsorUserId !== null ? (
                        <SignedLine variant="framed" verb="Sponsored by" name={sponsorName ?? 'a member'} />
                    ) : (
                        <p className="text-[13px] text-risk" data-testid="onboarding-no-sponsor">No sponsor assigned.</p>
                    )}
                    {mayAct && (
                        <ActionButton variant={track.sponsorUserId === null ? 'danger' : 'ghost'} size="sm" className="self-start max-md:min-h-11" onClick={onSponsor}>
                            {track.sponsorUserId === null ? 'Assign sponsor' : 'Change sponsor'}
                        </ActionButton>
                    )}
                    {track.sponsorUserId !== null && track.sponsorWord !== undefined && (
                        selfIsSponsor
                            ? <SponsorWordEditor trackId={track.id} word={track.sponsorWord} onReload={onReload} />
                            : <SponsorWordRead word={track.sponsorWord} sponsorUserId={track.sponsorUserId} prefs={prefs} />
                    )}
                </div>
            </div>
            {mayAct && (
                <footer className="flex flex-wrap items-center gap-2 border-t border-line-2 px-4 py-3 md:px-5" data-testid="onboarding-verdicts">
                    <span className="text-[12.5px] text-mute mr-1">Verdict</span>
                    <ActionButton variant="ok" size="sm" className="max-md:min-h-11" onClick={() => onVerdict('confirm')}>{VERDICT_WORDS.confirm.label}</ActionButton>
                    {extendOffered(track) && <ActionButton variant="ghost" size="sm" className="max-md:min-h-11" onClick={() => onVerdict('extend')}>{VERDICT_WORDS.extend.label}</ActionButton>}
                    <ActionButton variant="danger" size="sm" className="max-md:min-h-11" onClick={() => onVerdict('part_ways')}>{VERDICT_WORDS.part_ways.label}</ActionButton>
                    <span className="basis-full md:basis-auto md:ml-auto text-[12px] text-faint">{`Each verdict takes a reason. ${memberName} and their sponsor are told.`}</span>
                </footer>
            )}
        </article>
    );
}

/** What they have done, read back from their record (no rating, ever): a figure that could not be read is said, never 0. */
function ActsReadBack({ userId }: { userId: number }) {
    const { status, record } = usePersonnelRecord(userId);
    if (status === 'loading') return <div aria-hidden="true" className="h-8 w-64 max-w-full rounded-md bg-well animate-pulse" />;
    if (!record) return <p className="text-[12px] text-mute" data-testid="onboarding-acts-failed">Couldn&apos;t read what they have done.</p>;
    const ops = record.counts.operations;
    const figures: { key: string; value: number | null; label: string }[] = [
        ...(ops ? [{ key: 'ops', value: ops.state === 'ok' ? ops.data : null, label: 'Ops flown' }] : []),
        { key: 'requests', value: record.counts.requests.state === 'ok' ? record.counts.requests.data : null, label: 'Responses' },
        ...(record.conduct ? [{ key: 'conduct', value: record.conduct.length, label: 'Conduct notes' }] : []),
        { key: 'certs', value: record.counts.certifications, label: 'Certs earned' },
    ];
    return (
        <dl className="flex flex-wrap gap-x-6 gap-y-2" data-testid="onboarding-acts">
            {figures.map((f) => (
                <div key={f.key} className="flex flex-col-reverse gap-0.5">
                    <dt className="font-mono text-[9.5px] tracking-[0.14em] uppercase text-faint">{f.label}</dt>
                    <dd className="text-[15px] font-semibold text-ink tabular-nums">{f.value === null ? 'Not read' : f.value.toLocaleString('en-GB')}</dd>
                </div>
            ))}
        </dl>
    );
}
