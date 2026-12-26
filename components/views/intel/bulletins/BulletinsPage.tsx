import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useNow } from '../../../shared/ui/surface/useNow';
import { useNotification } from '../../../../contexts/NotificationContext';
import { MOTION_CHANGE_EVENT, prefersReducedMotion } from '../../../../lib/motion';
import { formatUserDateTime } from '../../../../lib/time';
import type { IntelBulletinRow } from '../../../../lib/intelReads';
import { ActionButton, MonoLabel, TabStrip } from '../../../shared/ui';
import ChoiceCard from '../../../shared/ui/surface/ChoiceCard';
import MemberChip from '../../../shared/ui/surface/MemberChip';
import Pager from '../../../shared/ui/surface/Pager';
import Panel from '../../../shared/ui/surface/Panel';
import StandingMark from '../../../shared/ui/surface/StandingMark';
import SubjectChip from '../../../shared/ui/surface/SubjectChip';
import WindowRail from '../../../shared/ui/surface/WindowRail';
import { useCursorPages } from '../../../shared/ui/surface/useCursorPages';
import { railWhen, timeLeftWords } from '../../../shared/ui/surface/intelMeasure';
import { BlockSkeleton, Unavailable } from '../../government/shell/states';
import { BULLETIN_WINDOWS, bulletinActs, bulletinIndefinite, bulletinRail, classificationOfRefs, windowLabel, type LevelDef } from '../flowsModel';
import { intelAct, readIntel, useIntelReader, useIntelRefresh, wordsOf } from '../intelClient';
import AdvisoriesPage from '../advisories/AdvisoriesPage';
import ClassificationBand from './ClassificationBand';
import { HORIZON_TICKS, inForce, liveWords, type InForceRow } from './bulletinsModel';

interface BulletinsRead { intelBulletins?: IntelBulletinRow[]; intelBulletinsNext?: string | null }

const LIVE_READ = 100;
const TICK_MS = 30_000;

type Live = { status: 'loading' } | { status: 'error' } | { status: 'ready'; rows: IntelBulletinRow[]; cut: boolean };
type Tab = 'bulletins' | 'advisories';

/** The device's or the member's Reduce motion, read again when the member changes it. */
function useStill(): boolean {
    const [still, setStill] = useState(prefersReducedMotion);
    useEffect(() => {
        const read = () => setStill(prefersReducedMotion());
        window.addEventListener(MOTION_CHANGE_EVENT, read);
        return () => window.removeEventListener(MOTION_CHANGE_EVENT, read);
    }, []);
    return still;
}

/**
 * Bulletins (Intelligence 1h; x6, the owner's 1 Dec reading of the Bulletins board): two tabs, never stacked. Bulletins: what is
 * in force on one time scale ahead of now (each bar running to when it goes dark, the soonest first), the live cards under their
 * classification banner with the time left as their figure and their window running down, then what has gone dark on a Pager
 * (filed, never deleted: 026). Advisories (intel:view, the read's own gate; hidden from anyone without it): the open advisories
 * with their review clocks. Every act is on its rule (flowsModel bulletinActs and advisoryActs), hidden where it would be
 * refused. Under Reduce motion nothing eases or scans; the minutes still change. In Intelligence the tab is the address's
 * (`tab=advisories`, IntelView's `tab` and `onTab`), so Back and a shared link keep it; a click is a history step, a tab reached
 * by the arrow keys replaces the entry. Without `onTab` it keeps its own.
 */
export default function BulletinsPage({ onRaise, tab: addressed, onTab }: {
    onRaise?: () => void;
    tab?: 'advisories' | null;
    onTab?: (tab: 'advisories' | null, how: 'click' | 'key') => void;
}) {
    const { can } = useIntelReader();
    const seesAdvisories = can('intel:view');
    const [own, setOwn] = useState<Tab>('bulletins');
    const tab: Tab = onTab ? (addressed === 'advisories' ? 'advisories' : 'bulletins') : own;
    const shown: Tab = seesAdvisories ? tab : 'bulletins';
    const choose = (key: string, how: 'click' | 'key') => {
        const next: Tab = key === 'advisories' ? 'advisories' : 'bulletins';
        if (next === shown) return;
        if (onTab) onTab(next === 'advisories' ? 'advisories' : null, how);
        else setOwn(next);
    };
    const baseId = useId();
    return (
        <div className="flex flex-col gap-5" data-testid="intel-bulletins">
            {seesAdvisories && (
                <TabStrip
                    items={[
                        { key: 'bulletins', label: 'Bulletins', testId: 'intel-bulletins-tab-bulletins' },
                        { key: 'advisories', label: 'Advisories', testId: 'intel-bulletins-tab-advisories' },
                    ]}
                    value={shown}
                    onChange={(k) => choose(k, 'click')}
                    onKeySelect={(k) => choose(k, 'key')}
                    idPrefix={baseId}
                />
            )}
            <div
                role={seesAdvisories ? 'tabpanel' : undefined}
                id={seesAdvisories ? `${baseId}-panel` : undefined}
                aria-labelledby={seesAdvisories ? `${baseId}-tab-${shown}` : undefined}
            >
                {shown === 'advisories' ? <AdvisoriesPage /> : <BulletinsTab onRaise={onRaise} />}
            </div>
        </div>
    );
}

function BulletinsTab({ onRaise }: { onRaise?: () => void }) {
    const { ladder, can } = useIntelReader();
    const [live, setLive] = useState<Live>({ status: 'loading' });
    const [nonce, setNonce] = useState(0);
    const now = useNow(TICK_MS);
    const still = useStill();
    const [size, setSize] = useState(25);
    const headRef = useRef<HTMLHeadingElement>(null);
    const baseId = useId();

    useEffect(() => {
        let on = true;
        readIntel<BulletinsRead>(`intel_bulletins&state=live&limit=${LIVE_READ}`).then((d) => {
            if (!on) return;
            if (!Array.isArray(d.intelBulletins)) { setLive({ status: 'error' }); return; }
            setLive({ status: 'ready', rows: d.intelBulletins, cut: typeof d.intelBulletinsNext === 'string' });
        }, () => { if (on) setLive({ status: 'error' }); });
        return () => { on = false; };
    }, [nonce]);

    const loadFiled = useCallback(async (cursor: string | null) => {
        const d = await readIntel<BulletinsRead>(`intel_bulletins&state=filed&limit=${size}${cursor ? `&before=${encodeURIComponent(cursor)}` : ''}`);
        if (!Array.isArray(d.intelBulletins)) throw new Error('intel_bulletins unreadable');
        return { rows: d.intelBulletins, next: d.intelBulletinsNext ?? null };
    }, [size]);
    const filed = useCursorPages<IntelBulletinRow, string>(loadFiled, size);
    const { refresh } = filed;

    const reread = useCallback(() => { setNonce((n) => n + 1); refresh(); }, [refresh]);
    useIntelRefresh(reread, 'bulletin');

    const force = live.status === 'ready' ? inForce(live.rows, now) : null;
    const ordered = force ? [...force.timed.map((t) => t.b), ...force.open] : [];

    return (
        <div className="flex flex-col gap-6">
            {live.status === 'loading' && <Panel padding="sm"><BlockSkeleton rows={4} label="Loading the live bulletins" /></Panel>}
            {live.status === 'error' && (
                <Panel padding="sm" data-testid="intel-bulletins-unavailable">
                    <Unavailable words="Couldn't check for live bulletins." onRetry={() => setNonce((n) => n + 1)} />
                </Panel>
            )}
            {live.status === 'ready' && ordered.length === 0 && (
                <Panel padding="sm" className="animate-rise" data-testid="intel-bulletins-empty">
                    <div className="flex flex-wrap items-center gap-3">
                        <i className="fa-solid fa-tower-broadcast text-[15px] text-faint" aria-hidden="true" />
                        <span className="flex-1 text-[13.5px] text-mute">No bulletin you can read is live.</span>
                        {onRaise && can('intel:create') && <ActionButton size="sm" variant="ghost" onClick={onRaise}>Raise a bulletin</ActionButton>}
                    </div>
                </Panel>
            )}
            {force && ordered.length > 0 && <InForce timed={force.timed} open={force.open} now={now} still={still} cut={live.status === 'ready' && live.cut} />}

            {live.status === 'ready' && ordered.length > 0 && (
                <section aria-labelledby={`${baseId}-live`} className="flex flex-col gap-3">
                    <div className="flex items-baseline gap-3">
                        <h2 id={`${baseId}-live`} className="text-[17px] font-semibold text-ink">Live bulletins</h2>
                        <span className="font-mono text-[12px] text-mute tabular-nums">{liveWords(ordered.length, live.cut)}</span>
                    </div>
                    <ul className="sf-stagger flex flex-col gap-4" aria-label="Live bulletins" data-testid="intel-bulletins-live">
                        {ordered.map((b) => <li key={b.id}><BulletinItem b={b} now={now} still={still} ladder={ladder} can={can} onChanged={reread} /></li>)}
                    </ul>
                    {live.cut && <p className="text-[12px] text-mute">{`Showing the ${LIVE_READ} newest live bulletins.`}</p>}
                </section>
            )}

            <section aria-labelledby={`${baseId}-filed`} className="flex flex-col gap-3">
                <h2 id={`${baseId}-filed`} ref={headRef} tabIndex={-1} className="text-[15px] font-semibold text-ink">Gone dark</h2>
                {filed.status === 'loading' && filed.rows.length === 0 && <Panel padding="sm"><BlockSkeleton rows={4} label="Loading the bulletin history" /></Panel>}
                {filed.status === 'error' && filed.rows.length === 0 && (
                    <Panel padding="sm"><Unavailable what="the bulletin history" onRetry={filed.retry} /></Panel>
                )}
                {filed.status === 'ready' && filed.rows.length === 0 && filed.page === 1 && (
                    <Panel padding="sm" data-testid="intel-bulletins-history-empty"><p className="text-[13.5px] text-mute">No bulletin has ended yet.</p></Panel>
                )}
                {(filed.rows.length > 0 || filed.page > 1) && (
                    <div className="flex min-w-0 flex-col">
                        <Panel padding="none">
                            <ul key={filed.page} className="animate-rise divide-y divide-line-2" aria-label="Bulletin history" data-testid="intel-bulletins-history">
                                {filed.rows.map((b) => (
                                    <EndedBulletin key={b.id} b={b} ladder={ladder} />
                                ))}
                            </ul>
                            {filed.status === 'error' && filed.rows.length > 0 && (
                                <div className="border-t border-line-2 px-4 py-2"><Unavailable what="the next page" onRetry={filed.retry} /></div>
                            )}
                        </Panel>
                        <Pager className="mt-3"
                            page={filed.page}
                            pages={null}
                            hasNext={filed.hasOlder}
                            busy={filed.status === 'loading'}
                            noun="bulletins"
                            nounOne="bulletin"
                            order="newest first"
                            words="time"
                            onPage={(p) => (p > filed.page ? filed.older() : filed.newer())}
                            size={size}
                            onSize={setSize}
                            focusRef={headRef}
                            label="Bulletin history pages"
                        />
                    </div>
                )}
            </section>
        </div>
    );
}

const SEVERITY_FILL: Readonly<Record<IntelBulletinRow['severity'], string>> = { hostile: 'bg-risk', caution: 'bg-caution', watch: 'bg-warn' };
const SEVERITY_WORD: Readonly<Record<IntelBulletinRow['severity'], string>> = { hostile: 'Hostile', caution: 'Caution', watch: 'Watch' };

/**
 * In force: the live bulletins on one scale ahead of now (logarithmic, now to seven days, the longest window), each bar
 * running to when it goes dark and its time left beside its end; the soonest first. The next to go dark is said in words; a
 * bulletin with no window has no bar and says so. Each row says itself in text, so the bars are decoration. On a cut read
 * (the newest 100 by when raised) the count is a floor and no next to go dark is named: the older ones left out are the
 * likeliest to go dark first.
 */
function InForce({ timed, open, now, still, cut }: { timed: InForceRow[]; open: IntelBulletinRow[]; now: number; still: boolean; cut: boolean }) {
    const id = useId();
    const next = cut ? null : timed.find((t) => t.left !== null) ?? null;
    return (
        <Panel as="section" padding="sm" aria-labelledby={`${id}-h`} data-testid="intel-bulletins-in-force" data-motion={still ? 'still' : undefined}>
            <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-3">
                <h2 id={`${id}-h`} className="text-[17px] font-semibold text-ink">In force</h2>
                <span className="font-mono text-[12px] text-mute tabular-nums" data-testid="intel-bulletins-in-force-count">{liveWords(timed.length + open.length, cut)}</span>
                {next && (
                    <span className="min-w-0 text-[12.5px] text-mute sm:ml-auto sm:truncate" data-testid="intel-bulletins-next">
                        {'Next to go dark: '}
                        <span className="font-semibold text-ink">{next.b.title}</span>
                        <span className="font-mono tabular-nums">{` · ${railWhen(next.endsAt, now)} · ${next.left} from now`}</span>
                    </span>
                )}
            </div>
            {timed.length > 0 && (
                <div className="mt-4">
                    <ol className="flex flex-col gap-2.5" aria-label={cut ? `Of the ${LIVE_READ} newest live bulletins, the soonest to go dark first` : 'Live bulletins, the soonest to go dark first'} data-testid="intel-bulletins-scale">
                        {timed.map((t) => (
                            <li key={t.b.id} className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)] sm:items-center" data-testid="intel-bulletins-scale-row" data-bulletin={t.b.id}>
                                <span className="flex min-w-0 items-baseline gap-2">
                                    <MonoLabel size="xs" tone="mute" className="flex-none">{SEVERITY_WORD[t.b.severity]}</MonoLabel>
                                    <span className="truncate text-[13px] text-ink">{t.b.title}</span>
                                </span>
                                <span className="relative flex h-4 items-center pr-16">
                                    <span aria-hidden="true" className="absolute inset-x-0 h-px bg-line-2" />
                                    <span
                                        aria-hidden="true"
                                        className={`relative h-1.5 flex-none rounded-r-full ${SEVERITY_FILL[t.b.severity]} ${still ? '' : 'transition-[width] duration-300 ease-out'}`}
                                        style={{ width: `${(t.at * 100).toFixed(2)}%` }}
                                        data-scale-fill=""
                                    />
                                    <span className="relative ml-2 flex-none font-mono text-[12px] font-semibold text-ink tabular-nums" data-testid="intel-bulletins-scale-left">
                                        {t.left ?? 'going dark'}
                                    </span>
                                </span>
                            </li>
                        ))}
                    </ol>
                    <div aria-hidden="true" className="mt-1.5 grid grid-cols-1 gap-x-4 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
                        <span className="hidden sm:block" />
                        <span className="relative block h-5 border-t border-line-2 font-mono text-[10.5px] text-faint">
                            <span className="absolute inset-y-0 left-0 right-16">
                                {HORIZON_TICKS.map((k, i) => (
                                    <span
                                        key={k.label}
                                        className={`absolute top-1 ${i === 0 ? 'left-0 text-ink-2' : '-translate-x-1/2'}`}
                                        style={i === 0 ? undefined : { left: `${(k.at * 100).toFixed(2)}%` }}
                                    >
                                        {k.label}
                                    </span>
                                ))}
                            </span>
                        </span>
                    </div>
                </div>
            )}
            {open.length > 0 && (
                <ul className={`${timed.length > 0 ? 'mt-4 border-t border-line-2 pt-3' : 'mt-3'} flex flex-col gap-1`} data-testid="intel-bulletins-open">
                    {open.map((b) => (
                        <li key={b.id} className="flex flex-wrap items-baseline gap-x-3 text-[13px]">
                            <MonoLabel size="xs" tone="mute">{SEVERITY_WORD[b.severity]}</MonoLabel>
                            <span className="text-ink">{b.title}</span>
                            <span className="font-mono text-[12px] text-warn">No window set</span>
                        </li>
                    ))}
                </ul>
            )}
        </Panel>
    );
}

/** A bulletin gone dark: its line, and what it said when it is opened (its marking, words, place and author, as when it ran). */
function EndedBulletin({ b, ladder }: { b: IntelBulletinRow; ladder: readonly LevelDef[] }) {
    const id = useId();
    const [open, setOpen] = useState(false);
    return (
        <li data-ended-bulletin={b.id}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 md:px-5">
                <StandingMark standing={b.severity} size="sm" />
                <button type="button" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)} className="flex min-w-0 flex-1 basis-48 items-center gap-2 text-left text-[13.5px] font-semibold text-ink hover:underline focus-visible:underline max-md:min-h-11">
                    <span className="min-w-0">{b.title}</span>
                    <i className={`fa-solid ${open ? 'fa-chevron-up' : 'fa-chevron-down'} text-[10px] text-faint`} aria-hidden="true" />
                </button>
                {b.subject && <SubjectChip subject={{ id: b.subject.id, handle: b.subject.handle, kind: b.subject.kind }} density="inline" />}
                <span className="font-mono text-[12px] text-faint tabular-nums">{`${windowLabel(b.durationMinutes)} · dark ${formatUserDateTime(b.filedAt ?? b.expiresAt)}`}</span>
            </div>
            {open && (
                <div id={id} className="animate-rise border-t border-line-2" data-testid="intel-bulletin-ended-body">
                    <ClassificationBand marking={classificationOfRefs(b.level, b.markers, ladder)} />
                    <div className="flex flex-col gap-2.5 px-4 py-3 md:px-5">
                        <p className="whitespace-pre-wrap text-[13.5px] leading-[1.6] text-ink-2">{b.body}</p>
                        <div className="flex flex-wrap items-center gap-3">
                            {b.author ? <MemberChip person={{ id: b.author.id, name: b.author.name, avatarUrl: b.author.avatarUrl }} density="inline" /> : <span className="text-[12px] text-faint">{b.fromAlly ? "An ally's copy" : 'A partner feed'}</span>}
                            {b.location && <span className="font-mono text-[12px] text-mute"><i className="fa-solid fa-location-dot mr-1.5" aria-hidden="true" />{b.location}</span>}
                        </div>
                    </div>
                </div>
            )}
        </li>
    );
}

function BulletinItem({ b, now, still, ladder, can, onChanged }: { b: IntelBulletinRow; now: number; still: boolean; ladder: readonly LevelDef[]; can: (p: string) => boolean; onChanged: () => void }) {
    const { addToast, confirm } = useNotification();
    const baseId = useId();
    const acts = bulletinActs(b, can);
    const [renewing, setRenewing] = useState(false);
    const [minutes, setMinutes] = useState(b.durationMinutes > 0 ? b.durationMinutes : 720);
    const [busy, setBusy] = useState(false);
    const rail = bulletinRail(b);
    const marking = classificationOfRefs(b.level, b.markers, ladder);
    const indefinite = bulletinIndefinite(b);
    const end = Date.parse(b.expiresAt);
    const left = timeLeftWords(b.expiresAt, now);
    const dark = railWhen(end, now);

    const run = async (action: string, payload: Record<string, unknown>, done: string) => {
        setBusy(true);
        try {
            await intelAct(action, { bulletinId: b.id, ...payload });
            addToast(done, null, '', { variant: 'success' });
            setRenewing(false);
            onChanged();
        } catch (err) {
            addToast(wordsOf(err, "That didn't go through. Try again."), null, '', { variant: 'error' });
        } finally {
            setBusy(false);
        }
    };

    const remove = async () => {
        const ok = await confirm({
            title: 'Delete this bulletin?',
            message: 'It is removed for good and leaves no line under Gone dark. To stop it and keep it, end it instead.',
            variant: 'danger',
            confirmText: 'Delete',
        });
        if (ok) await run('intel:delete_bulletin', {}, 'Bulletin deleted');
    };

    return (
        <Panel as="article" padding="none" aria-labelledby={`${baseId}-t`} data-testid="intel-bulletin" data-bulletin={b.id}>
            <ClassificationBand marking={marking} testId="intel-bulletin-marking" />
            <div className="p-4 md:p-5">
                <div className="flex items-start gap-4">
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <StandingMark standing={b.severity} size="sm" />
                            {b.fromAlly && <span className="text-[12px] text-mute">{b.fromAlly.orgName ? `From ${b.fromAlly.orgName}` : 'From an ally'}</span>}
                            {!b.fromAlly && b.sharedWithAllies && <span className="text-[12px] text-mute" data-testid="intel-bulletin-shared">Shared with allies</span>}
                        </div>
                        <h3 id={`${baseId}-t`} className="text-[17px] font-semibold leading-snug text-ink">{b.title}</h3>
                    </div>
                    {!indefinite && Number.isFinite(end) && (
                        <div className="flex flex-none flex-col items-end gap-1 text-right" data-testid="intel-bulletin-time">
                            <span className="font-mono text-[24px] font-semibold leading-none text-ink tabular-nums" data-testid="intel-bulletin-left">{left ?? 'Dark'}</span>
                            <MonoLabel size="xs" tone="mute">{left ? `left · dark ${dark}` : `at ${dark}`}</MonoLabel>
                        </div>
                    )}
                </div>
                <p className="mt-2 whitespace-pre-wrap text-[13.5px] leading-[1.6] text-ink-2">{b.body}</p>
                {(b.subject || b.location) && (
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                        {b.subject && <SubjectChip subject={{ id: b.subject.id, handle: b.subject.handle, kind: b.subject.kind }} density="inline" />}
                        {b.location && <span className="font-mono text-[12px] text-mute"><i className="fa-solid fa-location-dot mr-1.5" aria-hidden="true" />{b.location}</span>}
                    </div>
                )}
                <div className="mt-4">
                    {indefinite ? (
                        <p className="text-[12.5px] text-warn" data-testid="intel-bulletin-no-end">No window was set: renew it with one, or end it.</p>
                    ) : (
                        <WindowRail
                            startsAt={rail.startsAt}
                            segments={rail.segments}
                            now={now}
                            live={!still}
                            caption="Bulletin window"
                            remaining={left ? `${left} left` : undefined}
                            label={left ? `Goes dark in ${left}, at ${dark}` : `Went dark at ${dark}`}
                        />
                    )}
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-2">
                    {b.author ? <MemberChip person={{ id: b.author.id, name: b.author.name, avatarUrl: b.author.avatarUrl }} density="inline" /> : <span className="text-[12px] text-faint">{b.fromAlly ? "An ally's copy" : 'A partner feed'}</span>}
                    <span className="font-mono text-[12px] text-faint tabular-nums" data-testid="intel-bulletin-window">
                        {[indefinite ? 'no window' : `${windowLabel(b.durationMinutes)} window`, b.renewals > 0 ? `renewed ${b.renewals} ${b.renewals === 1 ? 'time' : 'times'}` : 'not renewed'].join(' · ')}
                    </span>
                    <span className="ml-auto flex flex-wrap gap-2" data-testid="intel-bulletin-acts">
                        {acts.seen && <ActionButton size="sm" variant="ghost" disabled={busy} onClick={() => { void run('intel:bulletin_seen', {}, 'Sighting noted'); }} icon={<i className="fa-solid fa-eye text-[10px]" aria-hidden="true" />}>Seen it</ActionButton>}
                        {acts.renew && <ActionButton size="sm" variant="ghost" disabled={busy} aria-expanded={renewing} onClick={() => setRenewing(!renewing)}>Renew</ActionButton>}
                        {acts.end && <ActionButton size="sm" variant="ghost" disabled={busy} onClick={() => { void run('intel:end_bulletin', {}, 'Bulletin ended'); }}>End now</ActionButton>}
                        {acts.remove && <ActionButton size="sm" variant="danger" disabled={busy} onClick={() => { void remove(); }}>Delete</ActionButton>}
                    </span>
                </div>
                {renewing && (
                    <div className="mt-3 flex flex-col gap-2 rounded-lg border border-line bg-well p-3" data-testid="intel-bulletin-renew">
                        <ChoiceCard
                            name={`${baseId}-renew`}
                            legend="Renew for"
                            legendStyle="label"
                            variant="chip"
                            options={BULLETIN_WINDOWS.map((w) => ({ value: String(w.minutes), title: w.label }))}
                            value={String(minutes)}
                            onChange={(v) => setMinutes(Number(v))}
                        />
                        <div className="flex gap-2">
                            <ActionButton size="sm" variant="primary" loading={busy} onClick={() => { void run('intel:renew_bulletin', { durationMinutes: minutes }, `Renewed for ${windowLabel(minutes)}`); }}>{`Renew for ${windowLabel(minutes)}`}</ActionButton>
                            <ActionButton size="sm" variant="ghost" onClick={() => setRenewing(false)}>Cancel</ActionButton>
                        </div>
                    </div>
                )}
            </div>
        </Panel>
    );
}
