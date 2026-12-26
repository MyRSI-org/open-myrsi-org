/**
 * The operation shell's rules, pure (the header, the tabs, the command control and the tests read them).
 *
 * The Operations rework: one record, opened in tabs S · M · E · A · C, then Live and Debrief. The status decides
 * which tabs exist and which one opens (never the clock or the seats); an address that names a tab is honoured while
 * the tab exists. A tab that does not apply is absent, never dimmed.
 */
import { OperationStatus, type HydratedOperation, type OperationShipSlot } from '../../../../types';
import { DEPUTY_TRANSITIONS, SERIES_BRIEF_FIELDS, debriefLock, type OperationTransition } from '../../../../lib/operations/phase';
import type { UpdateSeriesAnswer } from '../../../../lib/opSeries';
import {
    checklistGaps, operationChecklist, type OperationChecklistItem, type OperationChecklistKey, type OperationChecklistPurpose,
} from '../../../../lib/operations/checklist';
import { clock24, dayClock, dayMonth, startMsOf } from '../../../../lib/operations/lanes';
import type { OpTab } from '../../../../lib/addressable';

const isPrelive = (status: string | null | undefined): boolean =>
    status === OperationStatus.Planning || status === OperationStatus.Scheduled;

/** Before go-live: the order may still be edited. */
export const orderEditable = (op: Pick<HydratedOperation, 'status'>): boolean => isPrelive(op.status);

/**
 * What the viewer may do on this operation, from the SERVER's verdicts only (`viewer`, lib/operations/
 * projection.ts): staff = host-org operations:manage or the owner; deputy = a live RUN grant. A missing
 * `viewer` draws no staff or deputy control at all (hide, never grey — and never guessed from a role).
 */
export interface OpAbilities {
    meId: number | null;
    staff: boolean;
    deputy: boolean;
    /** The staff or a deputy: the wall, the RUN writes (RUN_SCOPE). */
    runStaff: boolean;
    onRoster: boolean;
    /**
     * An accepted ally's officer (operations:manage in their own org): adds, seats and answers for their OWN
     * org's members only. The server decides (viewer.allyOfficer) and holds the target's org on every write.
     */
    allyOfficer: boolean;
    /** The viewer's org hosts the operation (an ally's member never touches the host's order). */
    host: boolean;
    prelive: boolean;
    live: boolean;
    concluded: boolean;
    /** The order (ORDER_FIELDS and the order's children): the staff, before go-live. */
    editOrder: boolean;
    /** The settings (SETTINGS_FIELDS): the staff, until the operation concludes. */
    editSettings: boolean;
}

export function abilitiesOf(
    op: Pick<HydratedOperation, 'status' | 'viewer' | 'organizationId'>,
    me: { id: number; organizationId?: string | null } | null | undefined,
): OpAbilities {
    const staff = op.viewer?.staff === true;
    const deputy = op.viewer?.deputy === true;
    const prelive = isPrelive(op.status);
    const live = op.status === OperationStatus.Active;
    const concluded = op.status === OperationStatus.Concluded;
    return {
        meId: me?.id ?? null,
        staff,
        deputy,
        runStaff: staff || deputy,
        onRoster: op.viewer?.onRoster === true,
        allyOfficer: op.viewer?.allyOfficer === true && !concluded,
        host: !!me?.organizationId && op.organizationId === me.organizationId,
        prelive,
        live,
        concluded,
        editOrder: staff && prelive,
        editSettings: staff && !concluded,
    };
}

// ── A repeating operation ─────────────────────────────────────────────────────────────────────

type SeriesSource = Pick<HydratedOperation, 'status' | 'scheduledStart' | 'series' | 'seriesSeq' | 'seriesDetachedAt' | 'isSpecial' | 'isJoint' | 'alliedOrgs'>;

/** Staff with the permission itself, on the host: the server's three series acts refuse an owner who lost it (`managePhased`). */
const seriesHands = (a: OpAbilities, holdsManage: boolean): boolean => holdsManage && a.editOrder && a.host;
const notYetStarted = (op: Pick<HydratedOperation, 'status' | 'scheduledStart'>, nowMs: number): boolean => {
    const start = op.scheduledStart ? Date.parse(op.scheduledStart) : NaN;
    return op.status === OperationStatus.Scheduled && Number.isFinite(start) && start > nowMs;
};

/** "3 of 8": which instance this is. Null off a series, or for a reader the projection told none of it. */
export function seriesMarkOf(op: Pick<HydratedOperation, 'series' | 'seriesSeq'>): string | null {
    return op.series && typeof op.seriesSeq === 'number' ? `${op.seriesSeq} of ${op.series.occurrences}` : null;
}

/** The header's Make this repeat: once Scheduled, not started, on neither a code nor an ally, not already a series (each refused by the server in words). */
export function mayMakeRepeat(op: SeriesSource, a: OpAbilities, holdsManage: boolean, nowMs: number): boolean {
    return seriesHands(a, holdsManage) && notYetStarted(op, nowMs) && !op.series && !op.isSpecial && !op.isJoint && (op.alliedOrgs?.length ?? 0) === 0;
}

/** "This one | The series": an instance a series edit would reach, for whoever may make one; `rev` is what the edit compares. */
export function seriesScopeShows(op: SeriesSource, a: OpAbilities, holdsManage: boolean, nowMs: number): boolean {
    return seriesHands(a, holdsManage) && notYetStarted(op, nowMs) && !!op.series && !op.series.stopped && !op.seriesDetachedAt && typeof op.series.rev === 'number';
}

/** The header's Stop the series: any instance still in the plan class, a held draft too. */
export function mayStopSeries(op: SeriesSource, a: OpAbilities, holdsManage: boolean): boolean {
    return seriesHands(a, holdsManage) && !!op.series && !op.series.stopped;
}

export const SERIES_SCOPE_WORDS = Object.freeze({
    one: 'Only this one changes, and it stops following the series.',
    series: 'Every one still to come follows, except any changed by hand.',
    /** The order's details dialog: a moved time never detaches. */
    oneDetails: 'A new time keeps it in the series. Any other change takes it out.',
});

/** Under the switch once a series edit has landed: how far it reached, and each instance it could not, named. */
export interface SeriesSaveLine { said: string; failed: string[] }

export function seriesSaveLine(answer: Pick<UpdateSeriesAnswer, 'reached' | 'failed' | 'takenOver'>, occurrences: number): SeriesSaveLine {
    const n = answer.reached.length;
    const said = n === 0 ? 'Saved. No operation still to come needed it.' : n === 1 ? 'Saved. 1 operation follows.' : `Saved. ${n} operations follow.`;
    return {
        said: answer.takenOver ? `${said} This series is yours now.` : said,
        failed: answer.failed.map((f) => `${f.seq === null ? 'One operation' : `${f.seq} of ${occurrences}`}: ${f.words}`),
    };
}

/** A save on The series: what the series takes, and what stays this operation's own (the notes, a code, the start notice). */
export function splitBriefUpdates(updates: Record<string, unknown>): { brief: Record<string, unknown>; rest: Record<string, unknown> } {
    const brief: Record<string, unknown> = {};
    const rest: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(updates)) (SERIES_BRIEF_FIELDS.includes(key) ? brief : rest)[key] = value;
    return { brief, rest };
}

// ── The publish checklist, as the client can read it ───────────────────────────────────────────────

/** Seats a member can claim, counted as the server's checklist counts them: every slot that is not a ship with seats. */
export function claimableSeatCount(slots: readonly Pick<OperationShipSlot, 'id' | 'parentSlotId'>[] | null | undefined): number {
    const list = slots ?? [];
    const parents = new Set(list.map((s) => s.parentSlotId).filter((v): v is number => typeof v === 'number'));
    return list.filter((s) => !parents.has(s.id)).length;
}

export interface PlanChecklistItem extends OperationChecklistItem {
    /** The seats could not be read: this line is neither done nor missing. */
    unknown?: boolean;
}

export interface PlanChecklist {
    items: PlanChecklistItem[];
    /** The blocking lines not done, in order — never one the client could not read. */
    gaps: OperationChecklistKey[];
}

/**
 * The publish checklist over the DETAIL read (the server refuses on the same lines). A seat count
 * nobody could read is neither a gap nor done: it is shown as unknown, and the server still decides
 * on the press.
 */
export function planChecklistOf(
    op: Pick<HydratedOperation, 'scheduledStart' | 'description' | 'commsPlan' | 'payoutMode' | 'shipSlots' | 'seatsUnavailable'>,
    purpose: OperationChecklistPurpose = 'publish',
): PlanChecklist {
    const seatsKnown = !op.seatsUnavailable;
    const items: PlanChecklistItem[] = operationChecklist({
        scheduledStart: op.scheduledStart ?? null,
        description: op.description ?? null,
        seatCount: claimableSeatCount(op.shipSlots),
        commsPlanCount: Array.isArray(op.commsPlan) ? op.commsPlan.length : 0,
        payoutMode: op.payoutMode ?? null,
    }, purpose).map((item) => (item.key === 'seat' && !seatsKnown ? { ...item, done: false, unknown: true } : item));
    return { items, gaps: checklistGaps(items.filter((i) => !i.unknown)) };
}

// ── Words ────────────────────────────────────────────────────────────────────────────────────────

const two = (n: number): string => String(n).padStart(2, '0');

/** "2h 10m", "45m", "3d 4h": a span of time, rounded down to the minute. */
export function spanWords(ms: number): string {
    const mins = Math.max(0, Math.floor(ms / 60_000));
    const days = Math.floor(mins / 1440);
    const hours = Math.floor((mins % 1440) / 60);
    const rest = mins % 60;
    if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
    if (hours > 0) return `${hours}h ${two(rest)}m`;
    return `${rest}m`;
}

/** "0:42", "1:58": hours and minutes since go-live. */
export function liveForWords(fromMs: number, nowMs: number): string {
    const mins = Math.max(0, Math.floor((nowMs - fromMs) / 60_000));
    return `${Math.floor(mins / 60)}:${two(mins % 60)}`;
}

/** "Tue 20:00" from the centre's "TUE 20:00": the status line reads as words, in the viewer's zone. */
const dayTime = (ms: number, timeZone?: string | null): string => {
    const [day, time] = dayClock(ms, timeZone).split(' ');
    return `${day.charAt(0)}${day.slice(1).toLowerCase()} ${time}`;
};

export type StatusWord = 'Draft' | 'Scheduled' | 'Live' | 'Concluded';

export interface StatusLine {
    word: StatusWord;
    /** The rest of the line, after the word ("starts Tue 20:00 · in 2h 10m"); '' when there is none. */
    rest: string;
}

/**
 * The header's status line: "Draft" / "Scheduled · starts Tue 20:00 · in 2h 10m" / "Live · 0:42 in" /
 * "Concluded · debrief locks 17 Oct" / "Concluded · debrief locked 17 Oct". A start that passed with
 * nobody going live stays Scheduled: "was due Tue 20:00".
 */
export function statusLineOf(
    op: Pick<HydratedOperation, 'status' | 'scheduledStart' | 'activeStartTime' | 'activeEndTime' | 'debriefLocksAt'>,
    nowMs: number,
    timeZone: string | null | undefined,
    formatDay: (iso: string) => string,
): StatusLine {
    switch (op.status) {
        case OperationStatus.Scheduled: {
            const start = op.scheduledStart ? Date.parse(op.scheduledStart) : NaN;
            if (!Number.isFinite(start)) return { word: 'Scheduled', rest: '' };
            return start > nowMs
                ? { word: 'Scheduled', rest: `starts ${dayTime(start, timeZone)} · in ${spanWords(start - nowMs)}` }
                : { word: 'Scheduled', rest: `was due ${dayTime(start, timeZone)}` };
        }
        case OperationStatus.Active: {
            const from = op.activeStartTime ? Date.parse(op.activeStartTime) : NaN;
            return { word: 'Live', rest: Number.isFinite(from) ? `${liveForWords(from, nowMs)} in` : '' };
        }
        case OperationStatus.Concluded: {
            const lock = debriefLock(op, nowMs);
            const day = lock.locksAt ? formatDay(lock.locksAt) : null;
            if (lock.locked) return { word: 'Concluded', rest: day ? `debrief locked ${day}` : 'debrief locked' };
            return { word: 'Concluded', rest: day ? `debrief locks ${day}` : '' };
        }
        default:
            return { word: 'Draft', rest: '' };
    }
}

/**
 * The mono line under the name: the name's tail after its dash, where, when, the kind and the
 * clearance — "Night SAR sweep · Yela belt · 15 SEP 20:00 GMT · Non-Combat · CLR 1".
 */
export function headerFactsOf(
    op: Pick<HydratedOperation, 'name' | 'locationText' | 'location' | 'scheduledStart' | 'activeStartTime' | 'type' | 'clearanceLevel'>,
    timeZone: string | null | undefined,
    zone: string,
): string[] {
    const tail = op.name.split(/\s+[—–]\s+/).slice(1).join(' · ').trim();
    const where = (op.locationText || op.location?.name || '').trim();
    const start = startMsOf(op);
    return [
        tail || null,
        where ? (where.split('>').pop() ?? where).trim() : null,
        start !== null ? `${dayMonth(start, timeZone)} ${clock24(start, timeZone)} ${zone}` : null,
        op.type ? String(op.type) : null,
        op.clearanceLevel > 0 ? `CLR ${op.clearanceLevel}` : null,
    ].filter((p): p is string => !!p);
}

/** "OP LANTERN — Night SAR sweep" → "OP LANTERN": the title the header draws large. */
export function titleOf(name: string): string {
    return (name.split(/\s+[—–]\s+/)[0] ?? name).trim() || name;
}

// ── The tabs ─────────────────────────────────────────────────────────────────────────────────────

/** In SMEAC order, then Live and Debrief (letters and words, never S-numbers). */
export const TAB_ORDER: readonly OpTab[] = Object.freeze(['situation', 'mission', 'execution', 'admin', 'command', 'live', 'debrief']);

export const TAB_WORDS: Readonly<Record<OpTab, string>> = Object.freeze({
    situation: 'Situation',
    mission: 'Mission',
    execution: 'Execution',
    admin: 'Admin & Logistics',
    command: 'Command & Signal',
    live: 'Live',
    debrief: 'Debrief',
});

/** Each tab's glyph: the order's five carry their letter, Live a bolt, Debrief a flag. */
export const TAB_GLYPHS: Readonly<Record<OpTab, { letter: string } | { icon: string }>> = Object.freeze({
    situation: { letter: 'S' },
    mission: { letter: 'M' },
    execution: { letter: 'E' },
    admin: { letter: 'A' },
    command: { letter: 'C' },
    live: { icon: 'fa-bolt' },
    debrief: { icon: 'fa-flag-checkered' },
});

/** The order's five tabs (ORDER_SECTIONS): they freeze at go-live and carry the logged orders. */
export const ORDER_TABS: readonly OpTab[] = Object.freeze(['situation', 'mission', 'execution', 'admin', 'command']);

/** The tabs a status opens (absent, never dimmed): Live from Active, Debrief at Concluded. */
export function tabsFor(status: string | null | undefined): OpTab[] {
    if (status === OperationStatus.Active) return [...ORDER_TABS, 'live'];
    if (status === OperationStatus.Concluded) return [...ORDER_TABS, 'live', 'debrief'];
    return [...ORDER_TABS];
}

/** The tab a status opens on its own: Situation before go-live, Live while it runs, Debrief once closed. */
export function defaultTab(status: string | null | undefined): OpTab {
    if (status === OperationStatus.Active) return 'live';
    if (status === OperationStatus.Concluded) return 'debrief';
    return 'situation';
}

/** The tab on screen: the one the address names while it exists for this status, else the status's own. */
export function shownTab(explicit: OpTab | null | undefined, status: string | null | undefined): OpTab {
    return explicit && tabsFor(status).includes(explicit) ? explicit : defaultTab(status);
}

/** Where a checklist line is fixed: the pencil for the start, else the tab that holds it. */
export const CHECKLIST_HOME: Readonly<Record<OperationChecklistKey, OpTab | 'details'>> = Object.freeze({
    start: 'details', mission: 'mission', seat: 'admin', comms: 'command', payout: 'admin',
});

export interface OpTabItem {
    key: OpTab;
    word: string;
    glyph: { letter: string } | { icon: string };
    /** A blocking line of the checklist lives here (staff and deputies before go-live only). */
    gap: boolean;
    /** Live while the operation runs: a live dot beside the word. */
    live: boolean;
}

/**
 * The strip's items for this status. `gaps` are the blocking lines a viewer who moves the status still has to
 * fix (empty for anyone else): each marks the tab it lives on.
 */
export function opTabsOf(status: string | null | undefined, gaps: readonly OperationChecklistKey[] = []): OpTabItem[] {
    const marked = new Set(gaps.map((g) => CHECKLIST_HOME[g]));
    return tabsFor(status).map((key) => ({
        key,
        word: TAB_WORDS[key],
        glyph: TAB_GLYPHS[key],
        gap: marked.has(key),
        live: key === 'live' && status === OperationStatus.Active,
    }));
}

/** The tab strip's ids: each tab names the one panel it controls. */
export const opTabId = (key: OpTab): string => `op-tab-${key}`;
/** The kit TabStrip's `${idPrefix}-panel` for the prefix `op` (the operation's tabs are the kit's). */
export const OP_TAB_PREFIX = 'op';
export const OP_TABPANEL_ID = `${OP_TAB_PREFIX}-panel`;

/** Who gets the intent bar: anyone who reads the operation in full while it can still be joined (never a PIN stub). */
export function intentBarShows(op: Pick<HydratedOperation, 'status' | 'viewer'>, canView: boolean): boolean {
    if (!canView || !op.viewer) return false;
    return op.status === OperationStatus.Planning || op.status === OperationStatus.Scheduled || op.status === OperationStatus.Active;
}

// ── The command control: one status move in the header ─────────────────────────────────────────────

export interface CommandMove {
    move: OperationTransition;
    label: string;
    icon: string;
    /** The checklist this move is held to (publish, go live), or none. */
    purpose: OperationChecklistPurpose | null;
}

const MOVES: Readonly<Record<OperationTransition, CommandMove>> = Object.freeze({
    publish: { move: 'publish', label: 'Publish', icon: 'fa-paper-plane', purpose: 'publish' },
    unpublish: { move: 'unpublish', label: 'Back to draft', icon: 'fa-rotate-left', purpose: null },
    goLive: { move: 'goLive', label: 'Go live', icon: 'fa-bolt', purpose: 'goLive' },
    close: { move: 'close', label: 'Close', icon: 'fa-flag-checkered', purpose: null },
    reopen: { move: 'reopen', label: 'Reopen', icon: 'fa-rotate-right', purpose: null },
});

export const MOVE_TO: Readonly<Record<OperationTransition, OperationStatus>> = Object.freeze({
    publish: OperationStatus.Scheduled,
    unpublish: OperationStatus.Planning,
    goLive: OperationStatus.Active,
    close: OperationStatus.Concluded,
    reopen: OperationStatus.Active,
});

/**
 * The moves this viewer may make now, the first the primary one. Staff: Publish (Go live now beside it) from a
 * draft, Go live (Back to draft beside it) once published, Close while live, Reopen once closed while the record
 * is unsettled and the debrief open. A deputy goes live and closes only (DEPUTY_TRANSITIONS). Nobody else moves it.
 */
export function commandMovesOf(
    op: Pick<HydratedOperation, 'status' | 'settledAt' | 'debriefLocksAt' | 'activeEndTime'>,
    abilities: Pick<OpAbilities, 'staff' | 'deputy'>,
    nowMs: number,
): CommandMove[] {
    let moves: OperationTransition[];
    switch (op.status) {
        case OperationStatus.Planning: moves = ['publish', 'goLive']; break;
        case OperationStatus.Scheduled: moves = ['goLive', 'unpublish']; break;
        case OperationStatus.Active: moves = ['close']; break;
        case OperationStatus.Concluded:
            moves = !op.settledAt && !debriefLock(op, nowMs).locked ? ['reopen'] : [];
            break;
        default: moves = [];
    }
    if (abilities.staff) return moves.map((m) => MOVES[m]);
    if (abilities.deputy) return moves.filter((m) => DEPUTY_TRANSITIONS.includes(m)).map((m) => MOVES[m]);
    return [];
}

/** "Go live now" from a draft: the same move, said for what it skips. */
export function moveLabel(move: CommandMove, status: string | null | undefined): string {
    return move.move === 'goLive' && status === OperationStatus.Planning ? 'Go live now' : move.label;
}

/** What a move asks before it is sent (go live, close and reopen tell people or freeze things): the header and the calendar ask alike. */
export const MOVE_CONFIRM: Readonly<Partial<Record<OperationTransition, { title: string; message: string; confirmText: string }>>> = Object.freeze({
    goLive: { title: 'Go live now?', message: 'The order freezes. After this, changes are logged orders. Everyone on the roster is told.', confirmText: 'Go live' },
    close: { title: 'Close the operation?', message: 'Seats are released and the debrief opens.', confirmText: 'Close it' },
    reopen: { title: 'Reopen the operation?', message: 'It goes live again and the debrief closes until it ends.', confirmText: 'Reopen' },
});
