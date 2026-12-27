// What the orgs on myrsi.org hold of our members is made right: at once when a member's role, clearance or permissions change, or they are
// gone (the cut door, lib/db/commsCutSignal.ts), and by a pass every hour, which finds what no write told. Gone is whoever left, was
// deleted, is banned for good or became a Client. Nothing here throws into its caller, and one piece of work runs at a time.
import { moduleSwitchOf } from '../db/common.js';
import { chunksOf } from '../db/exactReads.js';
import { bump, listForAlly, pushToPartners } from '../link/host.js';
import { shownPeople } from '../link/people.js';
import { operationsChanged } from '../link/store.js';
import { linkIsOn } from '../myrsiLink/wire.js';
import { listMoved, namedOn, setNamed } from './handed.js';
import { lostOn } from './people.js';
import { callSoon } from './soon.js';
import { ORG, PAGE, allRows, handleSupabaseError, hasAllyTables, liveAllies, log, markAlly, supabase, type AllyRow } from './store.js';

/** One step of it. A failed one is logged, and the others run. */
async function step(what: string, run: () => Promise<unknown>): Promise<boolean> {
    try { await run(); return true; } catch (err) {
        log.warn('what allies on myrsi.org hold of our members was not made right; the hourly pass does it', { what, kind: err instanceof Error ? err.name : typeof err });
        return false;
    }
}
const activeAllies = async (): Promise<AllyRow[]> => (linkIsOn() && await hasAllyTables() ? (await liveAllies()).filter((a) => a.status === 'Active') : []);

// ── Answers to operations of theirs ────────────────────────────────────────────────────────────────────────────────────

interface Copy { id: string; host_peer_id: string }
/** The copies we said yes to, of these allies. One that is over takes no names any more. */
async function acceptedCopies(allies: readonly AllyRow[], only?: readonly string[]): Promise<Copy[]> {
    const out: Copy[] = [];
    for (const some of only ? chunksOf([...new Set(only)]) : [null]) {
        const rows = await allRows<Copy & { status: unknown }>('Our copies could not be read', (last) => {
            let q = supabase.from('mirrored_operations').select('id, host_peer_id, status:snapshot->>status').eq('organization_id', ORG).eq('accepted', true).is('revoked_at', null).in('host_peer_id', allies.map((a) => a.id));
            if (some) q = q.in('id', some);
            if (last) q = q.gt('id', last.id);
            return q.order('id', { ascending: true }).limit(PAGE);
        });
        out.push(...rows.filter((c) => c.status !== 'Concluded'));
    }
    return out;
}
/** Our people on these are said again, each time as the whole list; who may be named is judged as it goes. */
async function sayAgain(copies: readonly Copy[]): Promise<void> {
    for (const c of copies) await markAlly(c.host_peer_id, 'op_people', c.id);
    if (copies.length > 0) callSoon();
}
async function answeredBy(userIds: readonly number[]): Promise<string[]> {
    const out = new Set<string>();
    for (const ids of chunksOf([...userIds])) {
        const rows = await allRows<{ mirror_op_id: string }>('Our answers could not be read', (_, had) => supabase.from('mirrored_operation_participation').select('mirror_op_id').eq('organization_id', ORG).in('user_id', ids)
            .order('mirror_op_id', { ascending: true }).order('user_id', { ascending: true }).range(had, had + PAGE - 1));
        for (const r of rows) out.add(r.mirror_op_id);
    }
    return [...out];
}
async function dropAnswers(copies: readonly Copy[], userIds: readonly number[]): Promise<void> {
    for (const ops of chunksOf(copies.map((c) => c.id))) for (const ids of chunksOf([...userIds])) {
        const { error } = await supabase.from('mirrored_operation_participation').delete().eq('organization_id', ORG).in('mirror_op_id', ops).in('user_id', ids);
        handleSupabaseError({ error, message: 'The answers of members who are gone were not removed' });
    }
}

// ── Plans of ours ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Our operations that any of these allies is on. */
async function sharedOps(allies: readonly AllyRow[]): Promise<string[]> {
    const rows = await allRows<{ id: number; operation_id: string }>('The operations of allies could not be read', (last) => {
        const q = supabase.from('operation_federated_orgs').select('id, operation_id').eq('organization_id', ORG).in('peer_id', allies.map((a) => a.id));
        return (last ? q.gt('id', last.id) : q).order('id', { ascending: true }).limit(PAGE);
    });
    return [...new Set(rows.map((r) => r.operation_id))];
}
const A_FEW = 100;
/** Who leads each of these and who is on its roster; `userIds`: only these members. */
async function rosters(opIds: readonly string[], userIds?: readonly number[]): Promise<Map<string, Set<number>>> {
    const out = new Map<string, Set<number>>();
    const only = userIds ? new Set(userIds) : null;
    const put = (op: string, id: number | null): void => { if (id !== null && (!only || only.has(id))) out.set(op, (out.get(op) ?? new Set()).add(id)); };
    // More than a few are looked for in the whole of it
    const few = userIds && userIds.length <= A_FEW ? [...userIds] : null;
    for (const ops of chunksOf([...opIds])) {
        const led = supabase.from('operations').select('id, owner_id').eq('organization_id', ORG).in('id', ops);
        const { data, error } = await (few ? led.in('owner_id', few) : led).limit(ops.length);
        handleSupabaseError({ error, message: 'The operations could not be read' });
        for (const o of (data ?? []) as Array<{ id: string; owner_id: number | null }>) put(o.id, o.owner_id);
        const on = await allRows<{ operation_id: string; user_id: number }>('The rosters could not be read', (_, had) => {
            const q = supabase.from('operation_participants').select('operation_id, user_id').in('operation_id', ops);
            return (few ? q.in('user_id', few) : q).order('operation_id', { ascending: true }).order('user_id', { ascending: true }).range(had, had + PAGE - 1);
        });
        for (const p of on) put(p.operation_id, p.user_id);
    }
    return out;
}
/** The plan as it stands now goes to every partner that is on it. */
async function sendAgain(opId: string): Promise<void> {
    await bump(opId);
    await pushToPartners(opId, 'full');
}

/** This plan goes again without these. */
async function sendWithout(opId: string, lost: readonly number[]): Promise<void> {
    await sendAgain(opId);
    const had = namedOn(opId);
    if (had) setNamed(opId, [...had].filter((id) => !lost.includes(id)));
}

/** Plans that may still name somebody who is gone or may not read them any more are sent again. */
async function mendPlans(allies: readonly AllyRow[]): Promise<void> {
    const ops = await sharedOps(allies);
    const unknown = ops.filter((op) => namedOn(op) === undefined);
    const onRoster = unknown.length > 0 ? await rosters(unknown) : new Map<string, Set<number>>();
    // Noted before anybody is judged: a plan that leaves meanwhile adds whom it names
    for (const op of unknown) setNamed(op, onRoster.get(op) ?? []);
    const lost = await lostOn(new Map(ops.map((op): [string, ReadonlySet<number>] => [op, namedOn(op) ?? onRoster.get(op) ?? new Set()])));
    for (const [op, ids] of lost) await step('plan', () => sendWithout(op, ids));
}

// ── At once ────────────────────────────────────────────────────────────────────────────────────────────────────────────

async function rightsChanged(everyone: boolean, userIds: readonly number[]): Promise<void> {
    const allies = await activeAllies();
    if (allies.length === 0) return;
    if (everyone) {
        await step('everyone', async () => sayAgain(await acceptedCopies(allies)));
        await step('plans', () => mendPlans(allies));
    }
    if (userIds.length === 0) return;
    const shown = await shownPeople(userIds);
    const gone = userIds.filter((id) => !shown.has(id));
    await step('answers', async () => {
        const copies = await acceptedCopies(allies, await answeredBy(userIds));
        if (gone.length > 0) await dropAnswers(copies, gone);
        await sayAgain(copies);
        if (gone.length > 0 && copies.length > 0) operationsChanged();
    });
    await step('plans', async () => {
        for (const [op, lost] of await lostOn(await rosters(await sharedOps(allies), userIds))) await step('plan', () => sendWithout(op, lost));
    });
}

// ── One at a time ──────────────────────────────────────────────────────────────────────────────────────────────────────

let queue: Promise<unknown> = Promise.resolve();
const inTurn = (what: string, run: () => Promise<unknown>): Promise<void> => {
    // Begun only after this call returned: whatever it reads is read after the change it is told of
    const mine = queue.then(() => step(what, run)).then(() => undefined);
    queue = mine;
    return mine;
};
let waiting: { everyone: boolean; ids: Set<number>; done: Promise<void> } | null = null;

/** The role, clearance or permissions of these members changed, or they are gone; null: those of any member. What comes while a pass runs is the next one, together. Never throws. */
export function myrsiRightsChanged(userIds: readonly number[] | null): Promise<void> {
    if (!waiting) {
        const mine = { everyone: false, ids: new Set<number>(), done: Promise.resolve() };
        waiting = mine;
        mine.done = inTurn('rights', () => { waiting = null; return rightsChanged(mine.everyone, [...mine.ids]); });
    }
    if (userIds === null) waiting.everyone = true; else for (const id of userIds) waiting.ids.add(id);
    return waiting.done;
}

// ── Every hour ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const HOUR = 60 * 60_000;
let passedAt = -Infinity;
let moduleWas: boolean | null = null;
export function forgetPasses(): void { passedAt = -Infinity; moduleWas = null; waiting = null; queue = Promise.resolve(); }

async function pass(on: boolean): Promise<void> {
    const allies = await activeAllies();
    if (on && allies.length > 0) {
        await step('everyone', async () => sayAgain(await acceptedCopies(allies)));
        // The versions first, so that the lists have them
        await step('plans', () => mendPlans(allies));
    }
    for (const ally of allies) await step('list', async () => {
        // With the module off the list is empty
        if (!listMoved(ally.id, on ? await listForAlly(ally) : [])) return;
        await markAlly(ally.id, 'ops');
        callSoon();
    });
}

/** Called every minute: the pass is made once an hour, and when Operations was switched on or off. Never throws. */
export function mendMinute(now = Date.now()): Promise<void> {
    if (!linkIsOn()) return Promise.resolve();
    return inTurn('pass', async () => {
        const on = await moduleSwitchOf(ORG, 'operations');
        if (on === null || (on === moduleWas && now - passedAt < HOUR)) return;
        [moduleWas, passedAt] = [on, now];
        await pass(on);
    });
}
