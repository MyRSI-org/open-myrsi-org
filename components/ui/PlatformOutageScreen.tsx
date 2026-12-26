import React, { useEffect, useRef, useState } from 'react';
import { VoiceMark } from '../shared/ui';
import { notTheOrgWords, utcClock, type PlatformStatusAnswer } from '../../lib/maintenanceWindow';
import { fetchPlatformStatus, STATUS_POLL_MS } from '../../services/platformStatus';
import { CHECKS_ITSELF, DISCORD_LINE } from './PlatformDownScreen';

// =============================================================================
// PlatformOutageScreen: MyRSI down with no time to give. The rose page, because this one is not on a calendar: no
// countdown, an incident reference, when it started, when this server last looked, and what we know (the server's last
// live incident addressed to everyone, else its own fixed words: api/status.ts). No form: email was dropped from v16.0,
// so the page asks nothing of the reader and reloads itself once MyRSI answers.
//
// Two readings. UNREACHABLE: /api/status itself cannot be reached ("We can't reach MyRSI right now."), with no incident
// block, because nothing was said. Nothing here comes from anywhere but /api/status's public answer.
// =============================================================================

export interface PlatformOutageScreenProps {
    /** The org this address belongs to, when the last boot named it; otherwise the page says "not your org". */
    orgName?: string | null;
    /** What the boot saw (SessionContext.platformOutage): `unreachable` (no answer at all) reads so until /api/status says down. */
    reading?: 'down' | 'unreachable';
    /** Pins the clock (tests). */
    now?: number;
}

export const OUTAGE_HEADLINE = 'MyRSI is down and we don’t have a time yet';
export const UNREACHABLE_HEADLINE = 'We can’t reach MyRSI right now.';

const LABEL = 'font-mono text-[9.5px] sm:text-[10px] font-semibold uppercase tracking-[0.16em] text-mute';
const pad = (n: number): string => String(n).padStart(2, '0');
const utcNow = (ms: number): string => {
    const d = new Date(ms);
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
};
const agoWords = (ms: number): string => {
    const min = Math.max(0, Math.floor(ms / 60_000));
    if (min < 1) return 'just now';
    if (min < 60) return `${min} min ago`;
    const h = Math.floor(min / 60);
    return `${h} h ${pad(min % 60)} min ago`;
};

type Seen = { at: 'asking' } | { at: 'unreachable' } | { at: 'down'; outage: NonNullable<PlatformStatusAnswer['outage']> | null };

export default function PlatformOutageScreen({ orgName, reading = 'down', now: pinnedNow }: PlatformOutageScreenProps) {
    // A boot that got no answer is unreachable from the first frame, never "down" before anything said so.
    const [seen, setSeen] = useState<Seen>(() => (reading === 'unreachable' ? { at: 'unreachable' } : { at: 'asking' }));
    const [clock, setClock] = useState(() => Date.now());
    const nowMs = pinnedNow ?? clock;
    // Reload only once the platform answers after this page has seen it fail, or after a whole poll: a boot that keeps
    // failing while the status says up costs a reload every 30 s at most, never a loop.
    const sawFailureRef = useRef(false);
    const [mountedAt] = useState(() => Date.now());

    useEffect(() => {
        if (pinnedNow !== undefined) return undefined;
        const id = window.setInterval(() => setClock(Date.now()), 1000);
        return () => window.clearInterval(id);
    }, [pinnedNow]);

    useEffect(() => {
        let gone = false;
        const ask = () => {
            void fetchPlatformStatus().then((status) => {
                if (gone) return;
                if (status === null) {
                    sawFailureRef.current = true;
                    setSeen({ at: 'unreachable' });
                    return;
                }
                if (status.state === 'down') {
                    sawFailureRef.current = true;
                    setSeen({ at: 'down', outage: status.outage });
                    return;
                }
                // Up, paused or closed: MyRSI answers, and the boot will draw whichever it is.
                if (sawFailureRef.current || Date.now() - mountedAt >= STATUS_POLL_MS) {
                    window.location.reload();
                    return;
                }
                setSeen(reading === 'unreachable' ? { at: 'unreachable' } : { at: 'down', outage: null });
            });
        };
        ask();
        const id = window.setInterval(ask, STATUS_POLL_MS);
        return () => { gone = true; window.clearInterval(id); };
    }, [mountedAt, reading]);

    const org = typeof orgName === 'string' && orgName.trim() !== '' ? orgName.trim() : null;
    const unreachable = seen.at === 'unreachable';
    const outage = seen.at === 'down' ? seen.outage : null;

    return (
        <main
            data-testid="platform-outage"
            data-reading={unreachable ? 'unreachable' : 'down'}
            className="fixed inset-0 z-outage h-dvh w-screen overflow-y-auto overflow-x-hidden bg-ground flex flex-col pt-[var(--shell-inset-top)]"
        >
            <div aria-hidden="true" className="sf-tape sf-tape-risk h-1 md:h-2 shrink-0" />
            <header className="w-full max-w-[640px] mx-auto px-4 sm:px-8 pt-5 flex flex-wrap items-center gap-x-3 gap-y-2">
                <VoiceMark voice="platform" size="sm" />
                <span data-chip="" className="inline-flex items-center gap-2 rounded-full border border-risk/40 bg-risk/10 px-2.5 py-1 font-mono text-[9.5px] sm:text-[10px] font-bold uppercase tracking-[0.14em] text-risk">
                    <span aria-hidden="true" className="size-1.5 rounded-full bg-risk" />
                    Unplanned outage
                </span>
            </header>
            <div className="my-auto w-full max-w-[640px] mx-auto px-4 sm:px-8 py-8 sm:py-12 flex flex-col">
                <h1 className="text-[20px] sm:text-[26px] font-bold leading-[1.25] tracking-tight text-ink break-words text-pretty">
                    {unreachable ? UNREACHABLE_HEADLINE : OUTAGE_HEADLINE}
                </h1>
                <p data-not-the-org="" className="mt-3 text-[13px] sm:text-[15px] leading-[1.55] text-ink-2">{notTheOrgWords(org)}</p>
                {outage && (
                    <div data-incident="" className="mt-6 rounded-[10px] border border-risk/30 bg-risk/5">
                        <dl className="grid grid-cols-1 sm:grid-cols-3 gap-x-6 gap-y-3 px-4 sm:px-5 py-4">
                            <div className="min-w-0">
                                <dt className={LABEL}>Incident</dt>
                                <dd data-ref="" className="mt-1 font-mono text-[13px] font-semibold text-ink break-all">{outage.ref}</dd>
                            </div>
                            <div className="min-w-0">
                                <dt className={LABEL}>Started</dt>
                                <dd data-started="" className="mt-1 font-mono text-[13px] font-semibold text-ink">{`${utcClock(outage.since, nowMs)} · ${agoWords(nowMs - Date.parse(outage.since))}`}</dd>
                            </div>
                            {outage.checkedAt && (
                                <div className="min-w-0">
                                    <dt className={LABEL}>Last update</dt>
                                    <dd data-last-update="" className="mt-1 font-mono text-[13px] font-semibold text-ink">{utcClock(outage.checkedAt, nowMs)}</dd>
                                </div>
                            )}
                        </dl>
                        <div className="border-t border-risk/20 px-4 sm:px-5 py-4">
                            <div className={LABEL}>What we know</div>
                            <p data-words="" className="mt-1.5 text-[13px] sm:text-[14px] leading-[1.55] text-ink break-words">{outage.words}</p>
                        </div>
                    </div>
                )}
                <p className="mt-6 text-[12px] sm:text-[12.5px] leading-[1.55] text-mute">{`${CHECKS_ITSELF} ${DISCORD_LINE}`}</p>
            </div>
            <footer className="w-full max-w-[640px] mx-auto px-4 sm:px-8 pb-5 flex flex-wrap items-center gap-x-2.5 font-mono text-[9.5px] font-semibold uppercase tracking-[0.14em] text-mute">
                <span>MyRSI</span>
                <span data-utc-clock="" className="ml-auto tabular-nums">{`UTC ${utcNow(nowMs)}`}</span>
            </footer>
        </main>
    );
}
