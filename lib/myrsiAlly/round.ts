// When this server calls myrsi.org about its alliances: as soon as something of ours waits, and otherwise when myrsi.org asked it to. One
// call at a time, under a lease of its own. A copy at another address, a server that is leaving and one without the update call nothing.
import { moduleSwitchOf } from '../db/common.js';
import { getPlatformSettings } from '../db/platform.js';
import { maintenancePhase } from '../maintenanceWindow.js';
import { alone } from '../myrsiLink/run.js';
import { readConnection, readPair } from '../myrsiLink/store.js';
import { linkIsOn, ownAddress, type Pair } from '../myrsiLink/wire.js';
import { callMyrsi } from './exchange.js';
import { mendMinute } from './memberGone.js';
import { onSoon } from './soon.js';
import { ORG, hasAllyTables, liveAllies, log, readAllyState, waitingMarks } from './store.js';

const LEASE = 'myrsi-link:ally';
const SECOND = 1_000;
/** Several acts in a row are one call. */
const TOGETHER_MS = 400;
/** However often myrsi.org says that there is more, this many calls come right after one another. */
const QUICK_MOST = 10;
const QUICK_MS = 5 * SECOND;
const STEADY_MS = 15 * SECOND;

let timer: ReturnType<typeof setTimeout> | null = null;
let timerAt = Infinity;
let quick = 0;
export function forgetRound(): void { if (timer) clearTimeout(timer); timer = null; timerAt = Infinity; quick = 0; }

function wakeIn(ms: number, pressed: boolean): void {
    const at = Date.now() + ms;
    if (timer && timerAt <= at) return;
    if (timer) clearTimeout(timer);
    timerAt = at;
    timer = setTimeout(() => { timer = null; timerAt = Infinity; void quietly(pressed); }, ms);
    timer.unref();
}
/** An act calls at once, whatever was agreed for the next call. */
export const callAfterAct = (ms: number): void => { if (linkIsOn()) wakeIn(Math.max(ms, TOGETHER_MS), true); };

interface Due { pair: Pair; onlyEnds: boolean }
/** Whether to call now, and with what. The cheap questions first. */
export async function dueNow(pressed: boolean, now = Date.now()): Promise<Due | null> {
    if (!linkIsOn()) return null;
    const c = await readConnection();
    if (!c || c.stopped || c.owed === 'leave' || c.address !== ownAddress() || !await hasAllyTables()) return null;
    const state = await readAllyState();
    if (!pressed && state.next_at !== null && Date.parse(state.next_at) > now) return null;
    const [on, settings] = [await moduleSwitchOf(ORG, 'alliances'), await getPlatformSettings()];
    // Nobody can tell whether the module is on
    if (on === null) return null;
    const onlyEnds = !on || maintenancePhase(settings, now) === 'closed';
    if (onlyEnds ? !(await waitingMarks()).some((m) => m.kind === 'end') : !state.switched_on && !pressed && (await liveAllies()).length === 0 && (await waitingMarks()).length === 0) return null;
    const pair = await readPair(c);
    return typeof pair === 'string' ? null : { pair, onlyEnds };
}

/** One call, if one is due. */
export async function allyRound(pressed: boolean): Promise<void> {
    if (!linkIsOn()) return;
    const came = await alone(async () => {
        const due = await dueNow(pressed);
        return due ? await callMyrsi(due.pair, due.onlyEnds) : 'none' as const;
    }, LEASE);
    // Another call is on its way and may have left without this
    if (came === null) { if (pressed) wakeIn(STEADY_MS, true); return; }
    if (came === 'none') return;
    quick = came.next <= QUICK_MS ? quick + 1 : 0;
    const next = quick > QUICK_MOST ? Math.max(came.next, STEADY_MS) : came.next;
    // Longer than this is the minute's to find
    if (next < 60 * SECOND) wakeIn(next + 50, false);
}
const quietly = (pressed: boolean): Promise<void> => allyRound(pressed).catch((e: unknown) => {
    log.error('the call to myrsi.org about alliances failed', { kind: e instanceof Error ? e.name : typeof e, code: (e as { code?: unknown } | null)?.code ?? null });
});

/** Called every minute, also while the site is closed: what somebody took back still goes. */
export const allyMinute = async (): Promise<void> => { await Promise.all([mendMinute(), quietly(false)]); };
export function startAllies(): void { onSoon(callAfterAct); }
