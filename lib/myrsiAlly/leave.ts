// This server leaves myrsi.org, or came back to it with another key: what that means for its alliances there.
import { operationsChanged } from '../link/store.js';
import { tellEnded } from './notices.js';
import { callSoon } from './soon.js';
import { hasAllyTables, leaveAllies, liveAllies, newKeyForAllies, partnersChanged, patchState, readAllyState, waitingMarks } from './store.js';

/** Before the connection is forgotten: without it nobody could ever end them. */
export async function endAllies(): Promise<void> {
    if (!await hasAllyTables()) return;
    const ids = (await liveAllies()).map((a) => a.id);
    await leaveAllies();
    if (ids.length === 0) return;
    await tellEnded(ids);
    partnersChanged();
    operationsChanged();
}
/** With another key every alliance is held until somebody resumes it; with the same one they go on. */
export async function connectedAgain(otherKey: boolean): Promise<void> {
    if (!await hasAllyTables()) return;
    if (otherKey) await newKeyForAllies(); else await patchState({ paused: null, next_at: null, failures: 0 });
    partnersChanged();
    // One that never took part has nothing to say, and a connection alone says only what the page shows
    if ((await readAllyState()).switched_on || (await liveAllies()).length > 0 || (await waitingMarks()).length > 0) callSoon();
}
