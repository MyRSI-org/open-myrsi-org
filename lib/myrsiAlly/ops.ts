// Joint operations with an org on myrsi.org. The plan, who is asked and who may see it are the partner link's own (lib/link/host.ts for
// ours, guest.ts for theirs); here is only how the two sides tell each other: a list with versions, a plan for each version, an answer,
// and the people of one side as one list.
import { createHmac, hkdfSync } from 'node:crypto';
import { moduleSwitchOf } from '../db/common.js';
import { ALLY_LIMITS } from '../allyLink.js';
import { NotTheirs, acceptedBy, callerOf, declinedBy, listForAlly, peopleOfAlly, planForAlly } from '../link/host.js';
import { FULL_WORDS, acceptedPlan, dropAllys, keepAllys, storeInvite } from '../link/guest.js';
import { Malformed } from '../link/projection.js';
import { operationsChanged } from '../link/store.js';
import { setAlert } from '../link/state.js';
import { LINK_ANSWERS, type LinkAnswer } from '../link/types.js';
import { bytesOf, AROUND, NotNow, type KindModules } from './kind.js';
import { allyChannels } from './channels.js';
import { noteList, noteNamed } from './handed.js';
import { readersOf } from './people.js';
import { ORG, PAGE, allRows, handleSupabaseError, log, markAlly, supabase, type AllyRow } from './store.js';

const together = (a: AllyRow): boolean => a.status === 'Active' && allyChannels(a.channels).operations;
/** The module itself. One that cannot be read counts as off. */
export const operationsOn = async (): Promise<boolean> => await moduleSwitchOf(ORG, 'operations') === true;
/** Plans, answers and names go out only while joint operations are on both here and there. What waits goes once they are on again. */
const passes = async (a: AllyRow): Promise<boolean> => together(a) && a.their_share?.operations === true && await operationsOn();

// ── Theirs ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Copy { id: string; version: number; accepted: boolean; revoked_at: string | null; wanted_version: number }
const COPY_COLS = 'id, version, accepted, revoked_at, wanted_version';
async function copiesOf(partnerId: string): Promise<Copy[]> {
    const { data, error } = await supabase.from('mirrored_operations').select(COPY_COLS).eq('organization_id', ORG).eq('host_peer_id', partnerId).order('id', { ascending: true }).limit(1000);
    handleSupabaseError({ error, message: 'Our copies could not be read' });
    return (data ?? []) as Copy[];
}
async function want(partnerId: string, opId: string, version: number, more: Record<string, unknown> = {}): Promise<void> {
    const { error } = await supabase.from('mirrored_operations').update({ wanted_version: version, ...more }).eq('organization_id', ORG).eq('id', opId).eq('host_peer_id', partnerId);
    handleSupabaseError({ error, message: 'Our copy was not saved' });
}
/** Those we said no to and they have not heard yet: a list of theirs may still name them. */
async function noes(partnerId: string): Promise<Set<string>> {
    const { data, error } = await supabase.from('myrsi_ally_marks').select('ref, payload').eq('organization_id', ORG).eq('peer_id', partnerId).eq('kind', 'op_answer').limit(1000);
    handleSupabaseError({ error, message: 'What waits for an ally could not be read' });
    return new Set((data ?? []).filter((m) => (m.payload as { yes?: unknown } | null)?.yes === false).map((m) => String(m.ref)));
}

async function fileList(ally: AllyRow, ops: ReadonlyArray<{ op: string; version: number }>): Promise<void> {
    const [mine, no] = [new Map((await copiesOf(ally.id)).map((c) => [c.id, c])), await noes(ally.id)];
    const listed = new Set(ops.map((o) => o.op));
    for (const { op, version } of ops) {
        if (no.has(op)) continue;
        const had = mine.get(op);
        // Nobody sees it before its plan is here, which says who may
        if (!had) { if (await storeInvite(ally.id, op, 0, null)) await want(ally.id, op, version, { revoked_at: new Date().toISOString() }); continue; }
        const lacks = had.revoked_at !== null || had.version !== version;
        if (lacks ? had.wanted_version !== version : had.wanted_version !== 0) await want(ally.id, op, lacks ? version : 0);
    }
    // The list is the whole of it
    const gone = [...mine.values()].filter((c) => !listed.has(c.id) && (c.revoked_at === null || c.wanted_version !== 0)).map((c) => c.id);
    if (gone.length > 0) { await dropAllys(ally.id, gone); operationsChanged(); }
}

async function filePlan(ally: AllyRow, op: string, version: number, snapshot: Record<string, unknown>): Promise<void> {
    if ((await noes(ally.id)).has(op)) return;
    const had = (await copiesOf(ally.id)).find((c) => c.id === op);
    try {
        if (!had && !await storeInvite(ally.id, op, 0, null)) return;
        if (!await keepAllys(ally.id, op, { version, snapshot })) { await want(ally.id, op, 0); await setAlert(ally.id, FULL_WORDS); return; }
        // It came. Taken back and shared again as it was, it is asked for at once
        asked.delete(`${op}:${version}`);
    } catch (err) {
        if (!(err instanceof Malformed)) throw err;
        log.warn('an operation of an ally could not be read', { partnerId: ally.id, operationId: op });
        await want(ally.id, op, 0);
        return;
    }
    // It was away for a while: they may have forgotten what we said
    if (had?.accepted && had.revoked_at !== null) await markAlly(ally.id, 'op_answer', op, { yes: true });
    // And who may read it may be others than before. One that is over takes no names
    if (had?.accepted && snapshot.status !== 'Concluded') await markAlly(ally.id, 'op_people', op);
    operationsChanged();
}

const asked = new Map<string, { at: number; times: number }>();
const ASK_AGAIN_MS = 10 * 60_000;
const ASKS = 3;
export function forgetAllyOps(): void { asked.clear(); }
/** The plans to ask an ally for in this call. One they do not send after a few times is not asked for until their list names it anew. */
export async function wantedOps(allies: readonly AllyRow[], now = Date.now()): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    const live = allies.filter((a) => together(a) && a.held_why === null);
    if (live.length === 0 || !await operationsOn()) return out;
    if (asked.size > 5_000) asked.clear();
    const { data, error } = await supabase.from('mirrored_operations').select('id, host_peer_id, wanted_version').eq('organization_id', ORG).in('host_peer_id', live.map((a) => a.id)).gt('wanted_version', 0).order('id', { ascending: true }).limit(1000);
    handleSupabaseError({ error, message: 'The operations of allies could not be read' });
    for (const r of (data ?? []) as Array<{ id: string; host_peer_id: string; wanted_version: number }>) {
        const key = `${r.id}:${r.wanted_version}`;
        const was = asked.get(key);
        if (was && now - was.at < ASK_AGAIN_MS) continue;
        if (was && was.times >= ASKS) { asked.delete(key); await want(r.host_peer_id, r.id, 0); continue; }
        const list = out.get(r.host_peer_id) ?? [];
        if (list.length >= ALLY_LIMITS.ops) continue;
        asked.set(key, { at: now, times: (was?.times ?? 0) + 1 });
        out.set(r.host_peer_id, [...list, r.id]);
    }
    return out;
}

// ── Ours ───────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** They ask for plans. Only one that is theirs to see is marked. */
export async function askedOps(ally: AllyRow, ops: readonly string[]): Promise<void> {
    if (!together(ally)) return;
    const theirs = new Set((await listForAlly(ally)).map((o) => o.op));
    for (const op of ops) if (theirs.has(op)) await markAlly(ally.id, 'op', op);
}

/** One of our people on one operation of theirs, by a word that says nothing of who it is and is another on every other operation. */
export function personRef(partnerId: string, opId: string, userId: number): string {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error('JWT_SECRET is not set');
    return createHmac('sha256', Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), 'myrsi ally op person v1', 32))).update(`${partnerId}:${opId}:${userId}`).digest('hex');
}
interface OurAnswer { user_id: number; rsvp_status: LinkAnswer; ship_text: string | null; is_ready: boolean; updated_at: string }
/** Every answer of ours on it, the first given first. */
async function ourPeople(opId: string): Promise<OurAnswer[]> {
    const all = await allRows<OurAnswer>('Our answers could not be read', (last) => supabase.from('mirrored_operation_participation').select('user_id, rsvp_status, ship_text, is_ready, updated_at')
        .eq('organization_id', ORG).eq('mirror_op_id', opId).gt('user_id', last?.user_id ?? 0).order('user_id', { ascending: true }).limit(PAGE));
    return all.filter((p) => LINK_ANSWERS.includes(p.rsvp_status)).sort((a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at) || a.user_id - b.user_id);
}

/** A call that is not this ally's to make is over; anything else is tried again. */
async function ifTheirs(work: Promise<unknown>): Promise<boolean> {
    try { await work; return true; } catch (err) {
        if (err instanceof NotTheirs || err instanceof Malformed) return false;
        throw err;
    }
}

/** Whether what they say of their operations is taken. Switched off with them, it is passed over: they say all of it again once it is on. */
async function taken(ally: AllyRow | null): Promise<AllyRow | null> {
    if (ally?.status !== 'Active') return null;
    if (!await operationsOn()) throw new NotNow();
    return together(ally) ? ally : null;
}
/** Their answer and their people on ours are said once: switched off, they keep them. */
async function said(ally: AllyRow | null): Promise<AllyRow | null> {
    if (ally?.status !== 'Active') return null;
    if (!together(ally) || !await operationsOn()) throw new NotNow();
    return ally;
}

export const OP_KINDS: KindModules<'ops' | 'op' | 'op_answer' | 'op_people'> = {
    ops: {
        async file(ally, item) { const host = await taken(ally); if (host) await fileList(host, item.ops); },
        async collect(ally) {
            // They pass it over while their switch is off
            if (ally.their_share?.operations !== true) return 'off';
            const on = await moduleSwitchOf(ORG, 'operations');
            if (on === null) return 'off';
            // With the module off the list is empty: what they hold of ours goes
            const ops = on ? await listForAlly(ally) : [];
            noteList(ally.id, ops);
            return { ops };
        },
    },
    op: {
        async file(ally, item) { const host = await taken(ally); if (host) await filePlan(host, item.op, item.version, item.snapshot); },
        async collect(ally, mark) {
            if (!await passes(ally)) return 'off';
            const plan = await planForAlly(mark.ref, ally);
            if (!plan) return 'drop';
            noteNamed(mark.ref, plan.names);
            const fits = (snapshot: Record<string, unknown>): boolean => bytesOf(snapshot) + AROUND <= ALLY_LIMITS.itemBytes;
            // The board is what grows; the rest of the plan goes without it
            const snapshot = fits(plan.snapshot) ? plan.snapshot : { ...plan.snapshot, boardElements: [] };
            if (fits(snapshot)) return { op: mark.ref, version: plan.version, snapshot };
            log.warn('an operation is larger than a call holds and stays here', { partnerId: ally.id, operationId: mark.ref });
            return 'drop';
        },
    },
    op_answer: {
        async file(ally, item) {
            const guest = await said(ally);
            if (guest) await ifTheirs(item.yes ? acceptedBy(item.op, callerOf(guest)) : declinedBy(item.op, callerOf(guest)));
        },
        collect: async (ally, mark) => (await passes(ally) ? { op: mark.ref, yes: mark.payload?.yes === true } : 'off'),
    },
    op_people: {
        async file(ally, item) { const guest = await said(ally); if (guest) await ifTheirs(peopleOfAlly(item.op, callerOf(guest), item.people)); },
        async collect(ally, mark) {
            if (!await passes(ally)) return 'off';
            const plan = await acceptedPlan(ally.id, mark.ref);
            // Marked again when it comes back (filePlan)
            if (!plan) return 'drop';
            const rows = await ourPeople(mark.ref);
            const names = await readersOf(plan, rows.map((r) => r.user_id));
            return {
                op: mark.ref,
                people: rows.flatMap((r) => {
                    const who = names.get(r.user_id);
                    return who ? [{ ref: personRef(ally.id, mark.ref, r.user_id), name: who.label.slice(0, ALLY_LIMITS.nameChars), ship: r.ship_text?.slice(0, 80) || null, answer: r.rsvp_status, ready: r.is_ready }] : [];
                }).slice(0, ALLY_LIMITS.people),
            };
        },
    },
};
