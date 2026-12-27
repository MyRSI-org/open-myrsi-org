import { newIdOf } from '../../../../../contexts/landing';
import { leavingByForce } from '../../../../../lib/forcedExit';
import { readOrder } from '../../../../../lib/readRetry';
import { codeOf, refusalWords } from './structureModel';

/**
 * The Structure area's saves, one after another behind the page.
 *
 * An act is drawn at once and its write waits its turn, so an admin never waits for one save to make the next. What is on
 * screen is the server's last read with every act it cannot know yet drawn over it: an act stays drawn until a read BEGUN
 * after its answer lands. A payload (an order, a place) is worked out when it is SENT, with every earlier act answered, so
 * our own adds and deletes never make our own order stale. A refusal takes its act off the screen (the server's rows show
 * again) and stays, in words, until it is dismissed or the act is tried again.
 *
 * No React and no address in here. The queue lives as long as the tab: leaving the page lets the saves go on, and closing
 * the tab with one still out asks first (not where the app itself takes the page away, lib/forcedExit.ts).
 */

/** A row added here before the server has given it an id wears a negative one; this answers the server's id once it is known. */
export type RealId = (id: number) => number;

/** The fields an edit sets, by name, as they were typed. */
export type Edits = Record<string, unknown>;
export type SaveAct = 'delete' | 'edit' | 'place' | 'members';

export interface Save<C> {
    /** What a refusal calls it: "The new order of the ranks", "The new rank “Cadet”". */
    what: string;
    /** The row it is about ("rank:4"): a refusal shows where that row is open. */
    on?: string;
    /** What it does to that row: a later act of the same kind on it takes the place of a refused one. */
    act?: SaveAct;
    /** An `edit`: what it sets. Refused, these are what goes back in the form, less what a later edit of the row sets itself. */
    edits?: Edits;
    /** The edits compared with what the server holds: a 409 STALE_LIST drops them, since going back as typed they would only be refused again. */
    compared?: readonly string[];
    /** An order's set: a later order of the same set takes the place of one still waiting, with nothing queued between them. */
    set?: string;
    /** The negative id the row this adds is drawn with. */
    adds?: number;
    /** Ids it cannot go without: one whose own add was refused refuses this too. */
    needs?: readonly number[];
    /** The chart with this act on it. Drawn again over every read, so it must hold when the read already has it. */
    draw?: (chart: C, real: RealId) => C;
    /** Send it, given the chart as it stands once every earlier act has answered. Null: nothing is left to send. */
    write: (chart: C, real: RealId, from: readonly number[]) => Promise<unknown> | null;
    /** The order an order was made from, as it was drawn; the first one's, when it took the place of one still waiting. */
    from?: readonly number[];
    /** The words for a list that moved under it (409 STALE_LIST). */
    stale?: string;
    /** Read again before anything else is sent: what it changed is not drawn here. */
    rereads?: boolean;
    /** What a form held, so a refused one opens again as it was. */
    draft?: unknown;
    /** Who asked says a refusal itself while this answers true (it is still there): it joins no list then. */
    own?: () => boolean;
    /** Says a refusal when no page of the area is open to show it. */
    tell?: (title: string, words: string) => void;
}

export interface Refusal {
    id: number;
    what: string;
    words: string;
    on?: string;
    act?: SaveAct;
    edits?: Edits;
    set?: string;
    stale: boolean;
    /** No clear answer came: nobody here knows whether it was saved. */
    unsure: boolean;
    draft?: unknown;
}

/** `sent` false: nothing went out (a newer order took its place, or it was already so). */
export type Outcome = { ok: true; answer: unknown; sent: boolean } | { ok: false; error: unknown; refusal: Refusal };

interface Entry<C> {
    /** Refused, and not said yet: off the screen, and still out until the list has been read again. */
    dropped?: boolean;
    save: Save<C>;
    /** Null until it has answered; then a mark (lib/readRetry.ts `readOrder`): a read begun after it holds the act. */
    answered: number | null;
    done: (o: Outcome) => void;
}

export interface QueueState<C> {
    entries: readonly Entry<C>[];
    refusals: readonly Refusal[];
    /** Saves that have not answered. */
    pending: number;
    /** A run of saves is going, or its re-read is owed: the page's own re-reads wait for it. */
    held: boolean;
    /** Moves when the page must read again. */
    epoch: number;
    /** The last run was saved whole. */
    saved: boolean;
    ids: ReadonlyMap<number, number>;
}

/** How long after the last answer of a run the re-read goes, so a run sends one; and the longest one stays owed. */
export const FOLLOW_MS = 400;
export const FOLLOW_MAX_MS = 4_000;
/** A stale list waits this long for the fresh read before the saves after it go on without one. */
export const REREAD_WAIT_MS = 8_000;

const UNSENT = 'Not sent: the previous save failed.';
const UNSURE = 'No response, so it may not have been saved. Check after the page reloads.';

const UNREAD = 'The order was changed by someone else and couldn’t be reloaded. Try again shortly.';
const UNREAD_ROW = 'Changed by someone else and couldn’t be reloaded. Check it and save again shortly.';

/** A 409 STALE_LIST whose list could not be read again: its message says so. */
export class NotReread extends Error {}

/** Not sent, for a reason of the page's own: definite, and about this act alone. */
export class NotSent extends Error {}

const statusOf = (error: unknown): number | null => {
    const status = (error as { status?: unknown } | null)?.status;
    return typeof status === 'number' ? status : null;
};
/** Our server spoke: its refusals carry a code or a request id (an ordinary one is a 500 with its words); an edge's page has neither. */
const ourAnswer = (error: unknown): boolean => codeOf(error) !== undefined || typeof (error as { requestId?: unknown } | null)?.requestId === 'string';
/** Nobody here can say whether it was saved: no answer, or one that is not our server's. */
const isUnsure = (error: unknown): boolean => {
    if (error instanceof NotSent) return false;
    const status = statusOf(error);
    return !ourAnswer(error) && (status === null || status === 408 || status >= 500);
};
/** The rest of the run would meet the same: no clear answer, a session that ended, too many requests, the platform paused or closed. */
const stopsTheRun = (error: unknown): boolean => {
    const status = statusOf(error);
    return isUnsure(error) || status === 401 || status === 429 || status === 503;
};
/**
 * A 500 without a reason of its own (the dispatcher's generic words). Two in a row stop the run: one may be about the act, two
 * are about the server. A refusal in its own words is about its act alone, however many there are.
 */
const FAULT_WORDS = 'An internal server error occurred.';
const isFault = (error: unknown): boolean => (statusOf(error) ?? 0) >= 500 && refusalWords(error, FAULT_WORDS) === FAULT_WORDS;

export class SaveQueue<C> {
    private state: QueueState<C> = { entries: [], refusals: [], pending: 0, held: false, epoch: 0, saved: false, ids: new Map() };
    private listeners = new Set<() => void>();
    private base: C | null = null;
    private begun = 0;
    private running = false;
    private owedSince: number | null = null;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private waiting: Array<{ after: number; go: (landed: boolean) => void }> = [];
    private reading: Promise<boolean> | null = null;
    /** What each refused add was called, for the acts that needed it. */
    private lost = new Map<number, string>();
    private seq = 0;
    private lastTemp = 0;
    private faults = 0;
    private clean = true;

    /** `keep`: a read with a part that failed, over the last whole one: what to hold, and whether it was whole. */
    constructor(private keep: (held: C | null, read: C) => { chart: C; whole: boolean } = (_held, chart) => ({ chart, whole: true })) {}

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    };

    get = (): QueueState<C> => this.state;

    /** An id for a row the server has not made yet. */
    tempId = (): number => (this.lastTemp -= 1);

    /** `chart`, from a read begun at `begun`, with every act it cannot know drawn over it. */
    over(state: QueueState<C>, chart: C, begun: number): C {
        return SaveQueue.drawn(state.entries.filter((e) => !(e.answered !== null && e.answered < begun)), chart, realOf(state));
    }

    private static drawn<C>(entries: readonly Entry<C>[], chart: C, real: RealId): C {
        return entries.reduce((c, e) => (e.save.draw && !e.dropped ? e.save.draw(c, real) : c), chart);
    }

    /** A read has landed. `begun` is the mark taken as it began; 0 when it is not known, which settles nothing. */
    land(chart: C, begun: number): void {
        if (begun !== 0 && begun < this.begun) return;
        const kept = this.keep(this.base, chart);
        this.base = kept.chart;
        // A part that could not be read holds none of the acts answered before it: they stay drawn.
        if (kept.whole) this.cover(begun);
        else this.release(begun, false);
    }

    /** What the page draws now comes from a read begun at `begun`: the acts answered before it are in it. */
    cover(begun: number): void {
        if (begun <= this.begun) return;
        this.begun = begun;
        const entries = this.state.entries.filter((e) => !(e.answered !== null && e.answered < begun));
        if (entries.length !== this.state.entries.length) this.put({ entries });
        this.release(begun);
    }

    /** The saves that waited for a read begun after `after` go on. */
    private release(begun: number, whole = true): void {
        const ready = this.waiting.filter((w) => w.after < begun);
        this.waiting = this.waiting.filter((w) => w.after >= begun);
        ready.forEach((w) => w.go(whole));
    }

    /** The read a page made failed: whoever waited for it goes on without it, and is told so. */
    missed = (): void => {
        const waiters = this.waiting;
        this.waiting = [];
        waiters.forEach((w) => w.go(false));
    };

    add(save: Save<C>): Promise<Outcome> {
        return new Promise((done) => {
            // An order still waiting is replaced whole, and what it was made from handed on. Not over an act made between the two:
            // that one may have moved a row since, so both orders are sent, each from the order it was made on.
            const last = this.state.entries.at(-1);
            const replaced = last && save.set !== undefined && last.save.set === save.set && this.isWaiting(last) ? last : null;
            const row = rowOf(save.on, realOf(this.state));
            if (this.state.pending === 0) this.clean = true;
            if (replaced?.save.from) save = { ...save, from: replaced.save.from };
            const refusals = this.answeredFor(save).filter((r) => !(row !== null && r.act === save.act && r.edits === undefined && rowOf(r.on, realOf(this.state)) === row));
            this.put({ entries: [...this.state.entries.filter((e) => e !== replaced), { save, answered: null, done }], refusals });
            replaced?.done({ ok: true, answer: null, sent: false });
            void this.run();
        });
    }

    /** The refusals once `save` has taken their place: an order's set, and the fields an edit sets again. What it leaves alone stays. */
    private answeredFor(save: Save<C>): Refusal[] {
        const row = rowOf(save.on, realOf(this.state));
        return this.state.refusals.flatMap((r) => {
            if (save.set !== undefined && r.set === save.set) return [];
            if (save.edits === undefined || r.edits === undefined || row === null || rowOf(r.on, realOf(this.state)) !== row) return [r];
            const edits = less(r.edits, Object.keys(save.edits));
            return Object.keys(edits).length > 0 ? [{ ...r, edits }] : [];
        });
    }

    /** One write that is not drawn, in its turn: its answer, or its refusal thrown for the caller to say. */
    async write(what: string, send: () => Promise<unknown>, own: () => boolean, tell?: Save<C>['tell']): Promise<unknown> {
        const out = await this.add({ what, write: send, rereads: true, own, tell });
        if (out.ok) return out.answer;
        throw out.error;
    }

    dismiss = (id: number): void => { this.put({ refusals: this.state.refusals.filter((r) => r.id !== id) }); };

    /** Read again now; true once that read (or a newer one) has landed whole, false when it or a part of it failed, took too long or nobody is there to make it. */
    reread = (): Promise<boolean> => {
        const after = readOrder();
        this.clearTimer();
        if (this.listeners.size === 0) {
            this.put({ epoch: this.state.epoch + 1 });
            return Promise.resolve(false);
        }
        // Waiting before the page is asked: its read may land at once.
        const reading = new Promise<boolean>((resolve) => {
            const late = setTimeout(() => resolve(false), REREAD_WAIT_MS);
            this.waiting.push({ after, go: (landed) => { clearTimeout(late); resolve(landed); } });
        });
        this.reading = reading;
        void reading.then(() => { if (this.reading === reading) this.reading = null; });
        this.put({ epoch: this.state.epoch + 1 });
        return reading;
    };

    /** Resolves once the re-read a refusal asked for has landed (at once when none is awaited). */
    landed = async (): Promise<void> => { await this.reading; };

    /** Tests: a clean tab. */
    reset(): void {
        this.clearTimer();
        this.waiting = [];
        this.base = null;
        this.begun = 0;
        this.running = false;
        this.lost.clear();
        this.current = null;
        this.faults = 0;
        this.clean = true;
        this.state = { ...this.state, entries: [], refusals: [], pending: 0, held: false, saved: false, ids: new Map() };
        this.guard(false);
        this.generation += 1;
        this.listeners.forEach((l) => l());
    }

    // ── The run ───────────────────────────────────────────────────────────────────────────────────────

    /** The one being sent. */
    private current: Entry<C> | null = null;
    private generation = 0;
    private isWaiting(e: Entry<C>): boolean { return e.answered === null && !e.dropped && e !== this.current; }

    private async run(): Promise<void> {
        if (this.running) return;
        this.running = true;
        const generation = this.generation;
        for (;;) {
            const next = this.state.entries.find((e) => e.answered === null);
            if (!next) break;
            await this.sendOne(next, () => generation === this.generation);
            if (generation !== this.generation) return;
        }
        this.running = false;
    }

    private async sendOne(entry: Entry<C>, live: () => boolean): Promise<void> {
        const { save } = entry;
        const real = realOf(this.state);
        const lost = save.needs?.map(real).find((id) => id < 0);
        if (lost !== undefined) {
            this.refuse(entry, new NotSent(`Requires ${lowerFirst(this.lost.get(lost) ?? 'something')}, which was not saved.`));
            return;
        }
        this.current = entry;
        let answer: unknown;
        try {
            if (this.base === null) throw new NotSent('Page still loading. Try again.');
            const before = this.state.entries.slice(0, this.state.entries.indexOf(entry));
            const sent = save.write(SaveQueue.drawn(before, this.base, real), real, save.from ?? []);
            if (sent === null) {
                this.current = null;
                this.put({ entries: this.state.entries.filter((e) => e !== entry), refusals: this.answeredFor(save) });
                entry.done({ ok: true, answer: null, sent: false });
                return;
            }
            answer = await sent;
        } catch (error) {
            this.current = null;
            if (!live()) return;
            await this.failed(entry, error, live);
            return;
        }
        this.current = null;
        if (!live()) return;
        let ids = this.state.ids;
        const id = newIdOf(answer);
        if (save.adds !== undefined && id !== null) ids = new Map(ids).set(save.adds, id);
        if (save.adds !== undefined && id === null) this.lost.set(save.adds, save.what);
        const answered = readOrder();
        this.faults = 0;
        // A deleted row takes what was refused about it along.
        const row = save.act === 'delete' ? rowOf(save.on, realOf(this.state)) : null;
        const refusals = row === null ? this.answeredFor(save) : this.state.refusals.filter((r) => rowOf(r.on, realOf(this.state)) !== row);
        this.put({ entries: this.state.entries.map((e) => (e === entry ? { ...e, answered } : e)), ids, refusals, saved: this.clean });
        entry.done({ ok: true, answer, sent: true });
        if (save.rereads || (save.adds !== undefined && id === null)) await this.reread();
        else this.owe();
    }

    private async failed(entry: Entry<C>, error: unknown, live: () => boolean): Promise<void> {
        if (codeOf(error) === 'STALE_LIST') {
            // The orders behind it were made from the same list: they go with it, and its words cover them. The words say the list
            // was read again, so they wait for that read (one that could not be made says so); the order leaves the screen now.
            const behind = (): Entry<C>[] => (entry.save.set === undefined ? [] : this.state.entries.filter((e) => e !== entry && this.isWaiting(e) && e.save.set === entry.save.set));
            const gone = behind();
            const dropped: Entry<C> = { ...entry, dropped: true };
            this.clean = false;
            this.put({ entries: this.state.entries.filter((e) => !gone.includes(e)).map((e) => (e === entry ? dropped : e)), saved: false });
            const landed = await this.reread();
            if (!live()) return;
            // One made while that read was out was made from the old list too.
            gone.push(...behind());
            this.put({ entries: this.state.entries.filter((e) => !gone.includes(e)) });
            const refusal = this.refuse(dropped, landed ? error : Object.assign(new NotReread(entry.save.set === undefined ? UNREAD_ROW : UNREAD), { code: 'STALE_LIST', cause: error }), landed ? 'reread' : 'unread');
            gone.forEach((e) => e.done({ ok: false, error, refusal }));
            return;
        }
        this.faults = isFault(error) ? this.faults + 1 : 0;
        const stops = stopsTheRun(error) || this.faults >= 2;
        this.refuse(entry, isUnsure(error) ? Object.assign(new Error(UNSURE), { cause: error, unsure: true }) : error);
        if (stops) {
            this.faults = 0;
            for (const e of this.state.entries.filter((x) => x.answered === null)) this.refuse(e, new NotSent(UNSENT));
        }
    }

    /** What a refused edit typed, less what an edit of the same row behind it sets: that one is the newer word. */
    private stillWanted(entry: Entry<C>): Edits | undefined {
        const { save } = entry;
        if (save.edits === undefined) return undefined;
        const real = realOf(this.state);
        const later = this.state.entries.slice(this.state.entries.indexOf(entry) + 1).filter((e) => e.save.edits !== undefined && rowOf(e.save.on, real) === rowOf(save.on, real));
        return less(save.edits, later.flatMap((e) => Object.keys(e.save.edits as Edits)));
    }

    private refuse(entry: Entry<C>, error: unknown, list: 'reread' | 'unread' | null = null): Refusal {
        const { save } = entry;
        const stale = list !== null;
        const typed = this.stillWanted(entry);
        const edits = typed && stale ? less(typed, save.compared ?? []) : typed;
        const words = list === 'reread' && save.stale ? save.stale : refusalWords(error, 'Try again.');
        const refusal: Refusal = { id: (this.seq += 1), what: save.what, words, on: save.on, act: save.act, edits, set: save.set, stale, draft: save.draft,
            unsure: (error as { unsure?: unknown } | null)?.unsure === true };
        // Nobody is on the page: it says so where they are, and the page still has it when they come back.
        const alone = this.listeners.size === 0;
        this.clean = false;
        if (save.adds !== undefined) this.lost.set(save.adds, save.what);
        // The next order behind a refused one was made over it: now it is made from what that one was.
        const next = save.from === undefined ? undefined : this.state.entries.find((e) => e !== entry && e.save.set === save.set && this.isWaiting(e));
        this.put({
            entries: this.state.entries.filter((e) => e !== entry).map((e) => (e === next
                ? { ...e, save: { ...e.save, from: save.from } } : e)),
            saved: false,
            refusals: save.own?.() ? this.state.refusals : [...this.state.refusals, refusal],
        });
        if (alone) save.tell?.(refusalTitle(refusal), words);
        entry.done({ ok: false, error, refusal });
        if (!stale) this.owe();
        return refusal;
    }

    // ── The re-read a run owes ────────────────────────────────────────────────────────────────────────

    private clearTimer(): void {
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        this.owedSince = null;
    }

    private owe(): void {
        this.owedSince ??= Date.now();
        if (this.timer !== null) clearTimeout(this.timer);
        const left = this.owedSince + FOLLOW_MAX_MS - Date.now();
        this.timer = setTimeout(() => {
            this.timer = null;
            // A run still going holds it, until it has been owed long enough.
            if (this.state.pending > 0 && Date.now() - (this.owedSince ?? 0) < FOLLOW_MAX_MS) { this.owe(); return; }
            this.owedSince = null;
            this.put({ epoch: this.state.epoch + 1 });
        }, Math.max(0, Math.min(FOLLOW_MS, left)));
        this.put({});
    }

    // ── What the page and the browser are told ────────────────────────────────────────────────────────

    private put(over: Partial<QueueState<C>>): void {
        const next = { ...this.state, ...over };
        next.pending = next.entries.filter((e) => e.answered === null).length;
        next.held = next.pending > 0 || this.timer !== null;
        this.state = next;
        this.guard(next.pending > 0);
        this.listeners.forEach((l) => l());
    }

    private guarding = false;
    private guard(on: boolean): void {
        if (on === this.guarding || typeof window === 'undefined') return;
        this.guarding = on;
        if (on) window.addEventListener('beforeunload', askBeforeLeaving);
        else window.removeEventListener('beforeunload', askBeforeLeaving);
    }
}

function askBeforeLeaving(e: BeforeUnloadEvent): void {
    if (leavingByForce()) return;
    e.preventDefault();
    e.returnValue = '';
}

const less = (edits: Edits, keys: readonly string[]): Edits => Object.fromEntries(Object.entries(edits).filter(([k]) => !keys.includes(k)));
const lowerFirst = (s: string): string => `${s.charAt(0).toLowerCase()}${s.slice(1)}`;

/** What a refusal is headed: never "was not saved" when nobody can say. */
export const refusalTitle = (r: Refusal): string => (r.unsure ? `${r.what}: save not confirmed` : `${r.what} not saved`);

export const realOf = (state: Pick<QueueState<unknown>, 'ids'>): RealId => (id) => state.ids.get(id) ?? id;

/** "rank:-2" is "rank:41" once the add has answered. */
const rowOf = (on: string | undefined, real: RealId): string | null => on?.replace(/-?\d+$/, (id) => String(real(Number(id)))) ?? null;

/** The refusals about one row ("rank:41"), said where it is open. */
export const aboutRow = (state: Pick<QueueState<unknown>, 'ids' | 'refusals'>, row: string | null): Refusal[] =>
    (row === null ? [] : state.refusals.filter((r) => rowOf(r.on, realOf(state)) === row));

/** What the refused edits among these typed, the later over the earlier, under the newest one's id; null when there is nothing to put back. */
export function refusedEdits(refusals: readonly Refusal[]): { id: number; edits: Edits } | null {
    const of = refusals.filter((r) => r.edits !== undefined && Object.keys(r.edits).length > 0);
    return of.length === 0 ? null : { id: Math.max(...of.map((r) => r.id)), edits: Object.assign({}, ...of.map((r) => r.edits)) as Edits };
}

/** A key that stays with a row through its add: the negative id it was first drawn with, once the server's is known. */
export function keyOf(state: Pick<QueueState<unknown>, 'ids'>, id: number): string {
    for (const [temp, real] of state.ids) if (real === id) return String(temp);
    return String(id);
}
