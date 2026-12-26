// What's working right now. Five rows in capabilities, each a state and what that means for tonight, the words from
// lib/capabilityStatus.ts in the reader's own zone. Any member's; never a Client's (the nav gate here, SUBSET_DENIED_TO_CLIENTS by
// the role id on the server). Re-read every minute while the page is on screen, stopped while the tab is hidden, and again when it
// comes back or the connection returns. A failed read says so and keeps the last answer with the time it was checked; nothing is
// drawn green that the server did not say. The board (`StatusBoard`) is the Admin console's too, which adds a remedy under each
// row's words.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import ModuleHeader from '../../shared/ui/surface/ModuleHeader';
import { ActionButton, Banner, MonoLabel, SkeletonRows } from '../../shared/ui';
import { SKELETON_DELAY_MS } from '../../shared/ui/surface/useShownAfter';
import { cx } from '../../shared/ui/surface/cx';
import apiService from '../../../services/apiService';
import { useFormatDate } from '../../../contexts/AuthContext';
import {
    CAPABILITY_LABELS, CAPABILITY_STATE_SPEC, CAPABILITY_STATUS_POLL_MS, capabilityRowWords, checkedWords, landCapabilityStatus,
    type CapabilityRow, type CapabilityStatus, type CapabilityTone,
} from '../../../lib/capabilityStatus';
import IncidentsSection from './IncidentsSection';
import PageBody from '../../shared/ui/surface/PageBody';

const readFromServer = async (): Promise<CapabilityStatus> => {
    const landed = landCapabilityStatus(await apiService.getStateSubset('capability_status'));
    if (!landed) throw new Error('capability_status: out of shape');
    return landed;
};

/** The "Checked …" words move on their own between reads. */
const TICK_MS = 10_000;

const HUE: Record<CapabilityTone, string> = { ok: 'text-ok', warn: 'text-warn', risk: 'text-risk', mute: 'text-mute' };
const WASH: Record<CapabilityTone, string> = { ok: '', warn: 'bg-warn/5', risk: 'bg-risk/6', mute: '' };
const GRID = 'md:grid md:grid-cols-[minmax(0,1fr)_150px_minmax(0,1.5fr)] md:items-center';

export interface StatusViewProps {
    /** The read (tests stand in for it). */
    read?: () => Promise<CapabilityStatus>;
    /** Pins the clock (tests). */
    now?: number;
}

export interface StatusBoardProps extends StatusViewProps {
    /** What to do about a row, drawn under its words (the Admin console's page); null draws nothing for that row. */
    remedy?: (row: CapabilityRow) => React.ReactNode;
}

type Read = { answer: CapabilityStatus | null; failed: boolean };

function StateMark({ row }: { row: CapabilityRow }) {
    const spec = CAPABILITY_STATE_SPEC[row.state];
    return (
        <span data-state={row.state} className={cx('inline-flex items-center gap-1.5 font-mono text-[10.5px] font-semibold leading-none whitespace-nowrap', HUE[spec.tone])}>
            <i className={cx('fa-solid text-[9px]', spec.icon)} aria-hidden="true" />
            {spec.word}
        </span>
    );
}

/** Canvas 28h: the time a row speaks of and the composer's promise read in ink, the rest in ink-2. */
const EMPHASIS = /(\b\d{1,2}:\d{2}\b|The composer will say so\.)/;
function RowWords({ words }: { words: string }) {
    const pieces = words.split(EMPHASIS);
    // Each emphasised piece is keyed by where it starts in the sentence (odd pieces are the regex's captures).
    return <>{pieces.map((text, i) => (i % 2 === 1 ? <b key={pieces.slice(0, i).join('').length} className="font-semibold text-ink">{text}</b> : text))}</>;
}

function StatusRow({ row, timezone, nowMs, remedy }: { row: CapabilityRow; timezone: string | null | undefined; nowMs: number; remedy?: StatusBoardProps['remedy'] }) {
    const spec = CAPABILITY_STATE_SPEC[row.state];
    const todo = remedy ? remedy(row) : null;
    return (
        <li data-capability={row.key} className={cx('border-b border-line-2 last:border-b-0 px-4 py-3 md:px-0 md:py-0', GRID, WASH[spec.tone])}>
            <div className="flex items-center justify-between gap-3 md:block md:py-3 md:pl-4 md:pr-3">
                <div className="min-w-0">
                    <div className="text-[13.5px] font-medium leading-snug text-ink">{CAPABILITY_LABELS[row.key]}</div>
                    {row.parts && row.parts.length > 0 && (
                        <MonoLabel size="xs" tone="dim" as="div" className="mt-1" data-parts="">{row.parts.join(' · ')}</MonoLabel>
                    )}
                </div>
                <div className="md:hidden flex-none"><StateMark row={row} /></div>
            </div>
            <div className="hidden md:block md:py-3"><StateMark row={row} /></div>
            <div className="mt-1.5 md:mt-0 md:py-3 md:pr-4 min-w-0">
                <p className="text-[12.5px] leading-[1.5] text-ink-2 break-words"><RowWords words={capabilityRowWords(row, timezone, nowMs)} /></p>
                {todo}
            </div>
        </li>
    );
}

/** The read, its failure and the five rows: the member's page and the Admin console's What's working draw the same board. */
export function StatusBoard({ read = readFromServer, now: pinnedNow, remedy }: StatusBoardProps) {
    const { prefs } = useFormatDate();
    const [state, setState] = useState<Read>({ answer: null, failed: false });
    const [clock, setClock] = useState(() => Date.now());
    const nowMs = pinnedNow ?? clock;
    const inFlightRef = useRef(false);
    const mountedRef = useRef(true);

    const load = useCallback(async () => {
        if (inFlightRef.current) return;
        inFlightRef.current = true;
        try {
            const answer = await read();
            if (mountedRef.current) setState({ answer, failed: false });
        } catch {
            // The last answer stays, with the time it was checked; the page says this read failed.
            if (mountedRef.current) setState((s) => ({ ...s, failed: true }));
        } finally {
            inFlightRef.current = false;
            if (mountedRef.current) setClock(Date.now());
        }
    }, [read]);

    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    // Read now, then every minute while the tab is visible; stopped while hidden, read again on coming back or reconnecting.
    useEffect(() => {
        let timer: number | null = null;
        const stop = () => { if (timer !== null) { window.clearInterval(timer); timer = null; } };
        const start = () => {
            stop();
            timer = window.setInterval(() => { void load(); }, CAPABILITY_STATUS_POLL_MS);
        };
        const onVisibility = () => {
            if (document.visibilityState === 'hidden') { stop(); return; }
            void load();
            start();
        };
        const onOnline = () => { void load(); };
        // The first read leaves the effect's body (a microtask), as every later one comes from a timer or an event.
        let live = true;
        void Promise.resolve().then(() => { if (live) void load(); });
        if (document.visibilityState !== 'hidden') start();
        document.addEventListener('visibilitychange', onVisibility);
        window.addEventListener('online', onOnline);
        return () => {
            live = false;
            stop();
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('online', onOnline);
        };
    }, [load]);

    useEffect(() => {
        if (pinnedNow !== undefined) return undefined;
        const t = window.setInterval(() => setClock(Date.now()), TICK_MS);
        return () => window.clearInterval(t);
    }, [pinnedNow]);

    const answer = state.answer;
    const checked = answer ? checkedWords(answer.checkedAt, nowMs) : '';
    const allNormal = answer !== null && answer.rows.every((r) => r.state === 'normal');

    return (
        <>
            {state.failed && (
                <Banner tone="warn" variant="boxed"
                    title={answer ? `Couldn't check again just now. This is what we saw before. ${checked}.` : "Couldn't check what's working."}
                    action={<ActionButton variant="link" size="sm" onClick={() => { void load(); }}>Try again</ActionButton>} />
            )}
            {!answer && !state.failed && <SkeletonRows rows={5} bar="h-11 rounded-[8px]" label="Checking what's working" delay={SKELETON_DELAY_MS} />}
            {answer && (
                <section aria-labelledby="status-heading" className="border border-line rounded-[13px] overflow-hidden bg-panel">
                    <div className="flex items-center gap-3 px-4 min-h-11 border-b border-line-2 bg-chrome">
                        <span aria-hidden="true" className={cx('size-2 rounded-full flex-none', allNormal ? 'bg-ok' : 'bg-warn motion-safe:animate-pulse-live')} />
                        <MonoLabel id="status-heading" as="h2" size="sm" tone="accent" weight="bold">What's working right now</MonoLabel>
                        <span className="flex-1" />
                        {checked && <MonoLabel size="xs" tone="dim" data-checked="">{checked}</MonoLabel>}
                    </div>
                    <div aria-hidden="true" className={cx('hidden border-b border-line-2', GRID)}>
                        <MonoLabel size="xs" tone="faint" className="py-2.5 pl-4">Part</MonoLabel>
                        <MonoLabel size="xs" tone="faint" className="py-2.5">State</MonoLabel>
                        <MonoLabel size="xs" tone="faint" className="py-2.5 pr-4">{remedy ? 'What it means, and what to do' : 'What that means for tonight'}</MonoLabel>
                    </div>
                    <ul className="list-none m-0 p-0">
                        {answer.rows.map((row) => <StatusRow key={row.key} row={row} timezone={prefs.timezone} nowMs={nowMs} remedy={remedy} />)}
                    </ul>
                </section>
            )}
        </>
    );
}

const StatusView: React.FC<StatusViewProps> = ({ read, now }) => (
    <div className="h-full flex flex-col overflow-hidden">
        <ModuleHeader icon="fa-signal" title="What's working" sections={[]} sectionsLabel="What's working" />
        <div className="min-h-0 flex-1 overflow-y-auto" data-page-scroll="">
            <PageBody className="space-y-4 py-4 sm:py-6 lg:py-8">
                <StatusBoard read={read} now={now} />
                {/* What went wrong lately and is working again. */}
                <IncidentsSection />
            </PageBody>
        </div>
    </div>
);

export default StatusView;
