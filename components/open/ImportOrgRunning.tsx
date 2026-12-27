import React, { useEffect, useRef, useState } from 'react';
import { leaveByForce } from '../../lib/forcedExit';
import { holdTab } from '../../lib/heldTab';
import type { ImportState, ImportStep } from '../../lib/orgImport/state';
import { fetchPlatformStatus } from '../../services/platformStatus';
import { ActionButton, Banner, StepRail } from '../shared/ui';
import type { Call } from './importOrgSend';

const LOOK_MS = 2_000;
/** The database may answer nobody else while the records go in. */
const ANSWER_MS = 15_000;
/** A server that has not come back by now needs somebody to start it. */
const LATE_MS = 120_000;
/** A session that ended this long after the last answer may have ended by itself. */
const SURE_MS = 300_000;

const pause = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });
const within = <T,>(p: Promise<T>): Promise<T> => Promise.race([p, pause(ANSWER_MS).then(() => { throw new Error('no answer'); })]);
/** Whether the server itself is up: it answers this without its database, and before it is open. */
async function isUp(): Promise<boolean> {
    try { return (await fetch('/healthz', { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(ANSWER_MS) })).ok; } catch { return false; }
}

const STEPS = [{ key: 'pictures', label: 'Pictures' }, { key: 'records', label: 'Records' }, { key: 'restarting', label: 'Restart' }];
const NOW: Readonly<Record<Exclude<ImportStep, 'checking'>, string>> = {
    pictures: 'Copying pictures', records: 'Importing records', settling: 'Waiting for the database', restarting: 'Restarting the server',
};

/**
 * From the press until the server has started again. Everybody's session ends on the way, this one's too: a 401 is the sign that the org
 * is in. The tab is held here meanwhile (lib/heldTab.ts), and `onOver` hears of an import that did not go through.
 */
export default function ImportOrgRunning({ step, call, onOver }: { step: Exclude<ImportStep, 'checking'>; call: Call; onOver: (s: ImportState) => void }) {
    const [at, setAt] = useState(step);
    const [late, setLate] = useState(false);
    const [back, setBack] = useState<'done' | 'unsure' | null>(null);
    const overRef = useRef(onOver);
    useEffect(() => { overRef.current = onOver; }, [onOver]);
    const firstRef = useRef(step);

    useEffect(() => {
        let live = true;
        const letGo = holdTab();
        void (async () => {
            let restarting = firstRef.current === 'restarting', answered = Date.now(), out: number | null = null, sure = false, down: number | null = null, wasDown = false;
            while (live) {
                await pause(LOOK_MS);
                if (!live) return;
                if (out === null) {
                    try {
                        const s = await within(call('admin:import_state', {})) as ImportState;
                        if (!live) return;
                        answered = Date.now();
                        down = null;
                        setLate(false);
                        if (s.busy === null || s.busy === 'checking') { overRef.current(s); return; }
                        restarting = s.busy === 'restarting';
                        setAt(s.busy);
                        continue;
                    } catch (e) {
                        if (!live) return;
                        if ((e as { status?: number }).status === 401) {
                            out = Date.now();
                            sure = restarting || out - answered < SURE_MS;
                            setAt('restarting');
                        }
                    }
                }
                if (!await isUp()) {
                    if (!live) return;
                    wasDown = true;
                    down ??= Date.now();
                    if (Date.now() - down >= LATE_MS) setLate(true);
                    continue;
                }
                if (!live) return;
                down = null;
                setLate(false);
                if (out === null) continue;
                // The new server opens the site when it has finished. A site that was closed before the import stays closed.
                const status = await fetchPlatformStatus();
                if (!live) return;
                if (status !== null && (status.state === 'up' || status.state === 'paused' || Date.now() - out > (wasDown ? 10_000 : 45_000))) { setBack(sure ? 'done' : 'unsure'); return; }
            }
        })();
        return () => { live = false; letGo(); };
    }, [call]);

    if (back !== null) {
        return (
            <>
                <Banner tone={back === 'done' ? 'ok' : 'info'} variant="boxed" title={back === 'done' ? 'Import complete' : 'Signed out'}>{back === 'done' ? 'Delete the export file.' : 'Sign in to see the result.'}</Banner>
                <div><ActionButton size="sm" className="max-md:min-h-11" onClick={() => { leaveByForce(); window.location.assign('/'); }}>Sign in</ActionButton></div>
            </>
        );
    }
    return (
        <>
            <StepRail label="Import progress" size="sm" steps={STEPS} current={at === 'settling' ? 'records' : at} />
            {late
                ? <Banner tone="warn" variant="boxed" title="Server offline">Start it on your host.</Banner>
                : <p role="status" className="text-[13px] leading-[1.5] text-ink-2">{NOW[at]}. The site is closed.</p>}
        </>
    );
}
