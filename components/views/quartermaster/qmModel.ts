// Quartermaster's pure rules: the pages and their view keys, the armoury's shelf, the request queue's facts and the
// Q-Record's lines. No React, no I/O: tests/quartermasterS3.test.tsx pins them.

import type {
    LogisticsEraSummary, OrganizationalUnit, QmCatalogCategory, QmCondition, QmInventoryItem, QmIssuance, QmMine, QmQueueRow, QmRecordCounts, QmShelf,
    QmUnitAskLine, QmUnitAskQueueLine, QmUnitAskRow, QmUnitAskStatus,
} from '../../../types';
import type { CombCondition } from '../../shared/ui/surface/logisticsMeasure';
import { UNIT_ASK_QUANTITY_MAX, UNIT_ASK_REASON_MAX, isWithdrawnAsk } from '../../../lib/logistics/rules';
import { KIT_CONDITION_WORD, daysSince, grouped, issuanceItem, quantityItem, recordBack } from '../logistics/logisticsModel';

// ── Pages ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type QmPage = 'armoury' | 'requests' | 'catalogue' | 'record';
/** Each page is a view key of its own (lib/navManifest.ts LOGISTICS_PAGES gates them). */
export const QM_PAGE_VIEW: Record<QmPage, string> = {
    armoury: 'quartermaster',
    requests: 'quartermaster-requests',
    catalogue: 'quartermaster-catalogue',
    record: 'quartermaster-record',
};

// ── The armoury (1f) ─────────────────────────────────────────────────────────────────────────────────────────────

/** The shelf's condition words: stored pristine / used / damaged / broken (the ledger says them too). */
export const CONDITION_WORD: Readonly<Record<QmCondition, CombCondition>> = KIT_CONDITION_WORD;
const CONDITION_RANK: Record<QmCondition, number> = { pristine: 0, used: 1, damaged: 2, broken: 3 };

export const CATEGORY_ORDER: readonly QmCatalogCategory[] = ['armor', 'weapon', 'component', 'consumable', 'misc'];
export const CATEGORY_LABEL: Record<QmCatalogCategory, string> = {
    armor: 'Armour', weapon: 'Weapons', component: 'Components', consumable: 'Consumables', misc: 'Other',
};
export const CATEGORY_ICON: Record<QmCatalogCategory, string> = {
    armor: 'fa-vest', weapon: 'fa-crosshairs', component: 'fa-microchip', consumable: 'fa-kit-medical', misc: 'fa-box',
};

/**
 * The armoury row's date line. `lastCountedAt` (036's view) is the line's newest movement of ANY reason but an era's (an issue, a
 * return, a Move part, a sale), never a count, so it says the movement: "Last movement 3 Dec", or "No movements".
 */
export const lastMovementWords = (lastCountedAt: string | null, date: (iso: string) => string): string =>
    (lastCountedAt ? `Last movement ${date(lastCountedAt)}` : 'No movements');

/** The key a level is kept against at a place (019: catalogue item, else the line's own name). */
export const itemKey = (catalogId: number | null, customName: string | null): string =>
    catalogId !== null ? `c:${catalogId}` : `n:${customName ?? ''}`;

/** The levels at one place, by item: what the org keeps and what is held of it there (every condition). */
export interface PlaceLevels {
    level: Map<string, number>;
    held: Map<string, number>;
    /** The shelf read was cut at its cap: a held sum over it is not known. */
    cut: boolean;
}

export function levelsOf(shelf: QmShelf): PlaceLevels {
    const level = new Map<string, number>();
    const held = new Map<string, number>();
    for (const l of shelf.lines) {
        const k = itemKey(l.catalogId, l.catalogId === null ? l.name : null);
        if (l.level !== null) level.set(k, l.level);
        if (l.heldAtPlace !== null) held.set(k, l.heldAtPlace);
    }
    return { level, held, cut: shelf.meta.saturated };
}

export type LevelState = 'below' | 'met' | 'none' | 'unknown';

/** One item on the shelf: its condition lines summed, against the level kept of it at the place. */
export interface ShelfItem {
    /** Place and item: one row per item per place. */
    id: string;
    key: string;
    placeId: number | null;
    placeName: string | null;
    name: string;
    category: QmCatalogCategory;
    /** "Light armour · Size 2 · Clark Defense Systems". */
    sub: string;
    consumable: boolean;
    /** Its condition lines, the best condition first (the one Issue and Ask draw from). */
    lines: QmInventoryItem[];
    held: Partial<Record<CombCondition, number>>;
    here: number;
    out: number;
    /** The level kept of it here: null with `levelState` none (no level) or unknown (not read, or Every place). */
    level: number | null;
    levelState: LevelState;
    lastCountedAt: string | null;
    catalogId: number | null;
    customName: string | null;
    haystack: string;
}

const attrWords = (cat: QmInventoryItem['catalog']): string[] => {
    const out: string[] = [];
    for (const v of Object.values(cat?.attributes ?? {})) if (typeof v === 'string' && v.trim()) out.push(v.trim());
    return out;
};

/** The row's second line: type, size, maker (the old card's chips, in words). */
export function itemSub(cat: QmInventoryItem['catalog']): string {
    const grade = typeof cat?.attributes?.Grade === 'string' && cat.attributes.Grade.trim() ? `Grade ${cat.attributes.Grade.trim()}` : null;
    return [cat?.subcategory ?? null, cat?.sizeLabel ?? null, grade, cat?.companyName ?? null].filter(Boolean).join(' · ');
}

/**
 * The shelf as rows: the place's lines grouped by item (each condition line summed into the comb), against the level
 * kept of that item at the place. `levels` null means the levels are not known (their read failed, or the view spans
 * every place, where a level means nothing): the row then says nothing about a level rather than "No level".
 */
export function shelfItems(rows: readonly QmInventoryItem[], levels: PlaceLevels | null): ShelfItem[] {
    const by = new Map<string, ShelfItem>();
    for (const r of rows) {
        if (r.isArchived) continue;
        const key = itemKey(r.catalogId, r.catalogId === null ? r.customName : null);
        const id = `${r.locationId ?? 'none'}|${key}`;
        let it = by.get(id);
        if (!it) {
            const category = (r.catalog?.category as QmCatalogCategory | undefined) ?? 'misc';
            const name = r.catalog?.name ?? r.customName ?? 'An item';
            it = {
                id, key, placeId: r.locationId, placeName: r.location?.name ?? null, name, category,
                sub: itemSub(r.catalog), consumable: category === 'consumable', lines: [], held: {}, here: 0, out: 0,
                level: null, levelState: 'unknown', lastCountedAt: null, catalogId: r.catalogId, customName: r.catalogId === null ? r.customName : null,
                haystack: [name, r.catalog?.subcategory, r.catalog?.sizeLabel, r.catalog?.companyName, ...attrWords(r.catalog),
                    r.catalog ? (r.catalog.isVehicleItem ? 'ship component' : 'personal') : null, r.location?.name]
                    .filter(Boolean).join(' ').toLowerCase(),
            };
            by.set(id, it);
        }
        it.lines.push(r);
        const c = CONDITION_WORD[r.condition] ?? 'good';
        it.held[c] = (it.held[c] ?? 0) + Math.max(0, r.quantityOnHand);
        it.here += Math.max(0, r.quantityOnHand);
        it.out += Math.max(0, r.quantityOnIssue);
        if (r.lastCountedAt && (!it.lastCountedAt || r.lastCountedAt > it.lastCountedAt)) it.lastCountedAt = r.lastCountedAt;
    }
    const items = [...by.values()];
    for (const it of items) {
        it.lines.sort((a, b) => CONDITION_RANK[a.condition] - CONDITION_RANK[b.condition] || b.quantityOnHand - a.quantityOnHand);
        if (!levels) continue;
        const lvl = levels.level.get(it.key) ?? null;
        it.level = lvl;
        if (lvl === null) it.levelState = 'none';
        else {
            // The level is kept against what is held of the item here, every condition (019 logistics_short's rule).
            const held = levels.held.get(it.key) ?? (levels.cut ? null : it.here);
            it.levelState = held === null ? 'unknown' : held < lvl ? 'below' : 'met';
        }
    }
    return items;
}

/** What an issue may take from a line now: on hand less what a buyer holds, never under zero. */
export const freeToIssue = (l: Pick<QmInventoryItem, 'quantityOnHand' | 'quantityHeld'>): number => Math.max(0, l.quantityOnHand - (l.quantityHeld ?? 0));

/** The line Issue draws from: the best condition with something free to issue. */
export const issueLine = (it: Pick<ShelfItem, 'lines'>): QmInventoryItem | null => it.lines.find((l) => freeToIssue(l) > 0) ?? null;

/** The line Ask draws from: the best condition with something on it. */
export const drawLine = (it: Pick<ShelfItem, 'lines'>): QmInventoryItem | null => it.lines.find((l) => l.quantityOnHand > 0) ?? null;

export interface ShelfFilter { q: string; condition: 'all' | CombCondition; category: 'all' | QmCatalogCategory }

export function filterItems(items: readonly ShelfItem[], f: ShelfFilter): ShelfItem[] {
    const q = f.q.trim().toLowerCase();
    return items.filter((it) => {
        if (f.category !== 'all' && it.category !== f.category) return false;
        if (f.condition !== 'all' && !(it.held[f.condition] ?? 0)) return false;
        if (q && !it.haystack.includes(q)) return false;
        return true;
    });
}

export interface ShelfGroup {
    category: QmCatalogCategory;
    label: string;
    items: ShelfItem[];
    here: number;
    out: number;
    below: number;
}

/** Below level first (furthest under it first), then by name. */
function shelfOrder(a: ShelfItem, b: ShelfItem): number {
    const ab = a.levelState === 'below' ? 0 : 1;
    const bb = b.levelState === 'below' ? 0 : 1;
    if (ab !== bb) return ab - bb;
    if (ab === 0) return (a.here / (a.level || 1)) - (b.here / (b.level || 1));
    return a.name.localeCompare(b.name) || (a.placeName ?? '').localeCompare(b.placeName ?? '');
}

/** The shelf by category, in one fixed order (a quartermaster reaches for the same group in the same place). */
export function groupShelf(items: readonly ShelfItem[]): ShelfGroup[] {
    return CATEGORY_ORDER.map((category) => {
        const mine = items.filter((i) => i.category === category).sort(shelfOrder);
        return {
            category, label: CATEGORY_LABEL[category], items: mine,
            here: mine.reduce((n, i) => n + i.here, 0),
            out: mine.reduce((n, i) => n + (i.consumable ? 0 : i.out), 0),
            below: mine.filter((i) => i.levelState === 'below').length,
        };
    }).filter((g) => g.items.length > 0);
}

/** The words beside the comb: "7 here · 6 out"; a consumable never shows an out count ("3 of 25", "40 here"). */
export function combWords(it: Pick<ShelfItem, 'here' | 'out' | 'consumable' | 'level' | 'levelState'>): string {
    if (it.consumable) return it.level !== null && it.levelState !== 'unknown' ? `${grouped(it.here)} of ${grouped(it.level)}` : `${grouped(it.here)} in stock`;
    return it.out > 0 ? `${grouped(it.here)} in stock · ${grouped(it.out)} out` : `${grouped(it.here)} in stock`;
}

// ── The request queue (1g) ───────────────────────────────────────────────────────────────────────────────────────

export const waitedDays = (i: Pick<QmIssuance, 'requestedAt' | 'createdAt'>, now: number): number | null => daysSince(i.requestedAt ?? i.createdAt, now);

/** "Pending 2 days" · "Requested today". */
export function waitWords(days: number | null): string {
    if (days === null) return 'Pending';
    if (days <= 0) return 'Requested today';
    return `Pending ${grouped(days)} ${days === 1 ? 'day' : 'days'}`;
}

export interface Availability {
    words: string;
    sub: string | null;
    tone: 'ink' | 'warn' | 'risk' | 'mute';
    subTone: 'warn' | 'risk' | 'dim';
    /** Issue is offered only when the line can give the ask (the server checks again); unknown is offered. */
    canIssue: boolean;
}

/** What the shelf can give a waiting ask (1g AVAILABLE): on the line now, and whether giving it drops the item below its level. */
export function availability(row: Pick<QmQueueRow, 'onShelf' | 'heldForBuyer' | 'heldAtPlace' | 'level'> & { issuance: Pick<QmIssuance, 'quantity'> }): Availability {
    const want = row.issuance.quantity;
    if (row.onShelf === null) return { words: 'Stock unavailable', sub: null, tone: 'mute', subTone: 'dim', canIssue: true };
    if (row.onShelf <= 0) return { words: 'Out of stock', sub: null, tone: 'risk', subTone: 'dim', canIssue: false };
    if (row.onShelf < want) return { words: `${grouped(row.onShelf)} in stock`, sub: `${grouped(want)} requested`, tone: 'risk', subTone: 'risk', canIssue: false };
    const words = row.onShelf === 1 ? '1 in stock, the last one' : `${grouped(row.onShelf)} in stock`;
    const sold = row.heldForBuyer ?? 0;
    if (row.onShelf - sold < want) return { words, sub: `${grouped(sold)} held for a buyer`, tone: 'risk', subTone: 'risk', canIssue: false };
    if (row.heldAtPlace !== null && row.level !== null) {
        if (row.heldAtPlace < row.level) return { words, sub: 'Below level', tone: 'ink', subTone: 'warn', canIssue: true };
        if (row.heldAtPlace - want < row.level) return { words, sub: 'Below level after issue', tone: 'ink', subTone: 'warn', canIssue: true };
    }
    return { words, sub: null, tone: 'ink', subTone: 'dim', canIssue: true };
}

export type RecordTone = 'ok' | 'warn' | 'risk' | 'neutral';

/** The hue a member's record is drawn in beside an ask: risk when kit is overdue or written off, warn when late or damaged. */
export function recordTone(c: QmRecordCounts): RecordTone {
    // The ring is returned on time of back (1g): it reads ok unless kit was written off; what is overdue now is the line beside it.
    if (recordBack(c) === 0) return 'neutral';
    return c.writtenOff > 0 ? 'risk' : 'ok';
}

/** THEIR RECORD (1g): "29/31 on time" over the fact that matters most now ("1 overdue now", "1 written off"). */
export function recordBrief(c: QmRecordCounts): { lead: string; note: string | null; noteTone: 'risk' | 'warn' | 'dim' } {
    const back = recordBack(c);
    const lead = back === 0 ? (c.holding > 0 ? 'No returns' : 'First issue') : `${grouped(c.onTime)}/${grouped(back)} on time`;
    if (c.overdue > 0) return { lead, note: `${grouped(c.overdue)} overdue now`, noteTone: 'risk' };
    if (c.writtenOff > 0) return { lead, note: `${grouped(c.writtenOff)} written off`, noteTone: 'risk' };
    if (c.late > 0) return { lead, note: `${grouped(c.late)} late`, noteTone: 'warn' };
    if (c.damaged > 0) return { lead, note: `${grouped(c.damaged)} damaged`, noteTone: 'warn' };
    if (c.holding > 0) return { lead, note: `Holds ${grouped(c.holding)} now`, noteTone: 'dim' };
    return { lead, note: null, noteTone: 'dim' };
}

/** ASK WHY: a decline that asks the member to say what the kit is for and ask again. Editable. */
export const ASK_WHY_REASON = 'State the purpose and request again.';

/** A decline's reason: 1 to 300 characters (the server checks again). */
export const DECLINE_REASON_MAX = 300;
export function declineProblem(reason: string): string | null {
    const r = reason.trim();
    if (!r) return 'Enter a reason.';
    if (r.length > DECLINE_REASON_MAX) return `${DECLINE_REASON_MAX} characters max.`;
    return null;
}

// ── On issue, overdue, chasing ───────────────────────────────────────────────────────────────────────────────────

export function isOverdue(i: Pick<QmIssuance, 'isOverdue' | 'dueBackAt' | 'status'>, now: number): boolean {
    if (i.status !== 'active') return false;
    if (i.isOverdue) return true;
    const due = i.dueBackAt ? Date.parse(i.dueBackAt) : NaN;
    return !Number.isNaN(due) && due < now;
}

/** Days past the return date (0 when not past it, or no date). */
export const daysOver = (i: Pick<QmIssuance, 'dueBackAt'>, now: number): number => (i.dueBackAt ? daysSince(i.dueBackAt, now) ?? 0 : 0);

/** A chase is a manual reminder, at most once a day per item (the server holds the same 24 hours). */
export const CHASE_INTERVAL_MS = 24 * 3_600_000;
export function canChase(i: Pick<QmIssuance, 'lastChasedAt'>, now: number): boolean {
    if (!i.lastChasedAt) return true;
    const at = Date.parse(i.lastChasedAt);
    return Number.isNaN(at) || now - at >= CHASE_INTERVAL_MS;
}

/** "1 reminder sent" · "Chased 3 times" · null when never. */
export function chasedWords(count: number): string | null {
    if (!count || count <= 0) return null;
    return count === 1 ? '1 reminder sent' : `${grouped(count)} reminders sent`;
}

/** On issue: overdue first (longest over first), then the soonest due, open-ended last. */
export function onIssueOrder(a: QmIssuance, b: QmIssuance, now: number): number {
    const ao = isOverdue(a, now) ? 0 : 1;
    const bo = isOverdue(b, now) ? 0 : 1;
    if (ao !== bo) return ao - bo;
    const ad = a.dueBackAt ? Date.parse(a.dueBackAt) : Number.POSITIVE_INFINITY;
    const bd = b.dueBackAt ? Date.parse(b.dueBackAt) : Number.POSITIVE_INFINITY;
    return ad - bd || a.id - b.id;
}

export const CLOSED: ReadonlyArray<QmIssuance['status']> = ['returned', 'written_off', 'declined', 'wiped'];

/** The instant a line closed: returned or written off, declined, or wiped (its last change). */
export const closedAt = (i: Pick<QmIssuance, 'returnedAt' | 'declinedAt' | 'updatedAt'>): string => i.returnedAt ?? i.declinedAt ?? i.updatedAt;

// ── The Q-Record (1e) ────────────────────────────────────────────────────────────────────────────────────────────

export type OutcomeWord = 'Returned' | 'Late' | 'Damaged' | 'Written off' | 'Declined' | 'Withdrawn' | 'Wiped';

/** A declined ask its own member took back reads Withdrawn, never Declined (lib/logistics/rules isWithdrawnAsk). */
export const withdrawnAsk = (i: Pick<QmIssuance, 'status'> & Partial<Pick<QmIssuance, 'declineReason' | 'closedByUserId' | 'issuedToUserId' | 'requestedByUserId'>>): boolean =>
    i.issuedToUserId !== undefined && isWithdrawnAsk({
        status: i.status, declineReason: i.declineReason ?? null, closedByUserId: i.closedByUserId ?? null, issuedToUserId: i.issuedToUserId, requestedByUserId: i.requestedByUserId ?? null,
    });

/** A closed line's outcome in the record's words. */
export function outcomeWord(i: Pick<QmIssuance, 'status' | 'outcome'> & Partial<Pick<QmIssuance, 'declineReason' | 'closedByUserId' | 'issuedToUserId' | 'requestedByUserId'>>): OutcomeWord | null {
    if (i.status === 'declined') return withdrawnAsk(i) ? 'Withdrawn' : 'Declined';
    if (i.status === 'wiped') return 'Wiped';
    if (i.status === 'written_off') return 'Written off';
    if (i.status !== 'returned') return null;
    if (i.outcome === 'returned_late') return 'Late';
    if (i.outcome === 'returned_damaged') return 'Damaged';
    if (i.outcome === 'lost' || i.outcome === 'destroyed_in_action') return 'Written off';
    return 'Returned';
}

const OUTCOME_DETAIL: Partial<Record<NonNullable<QmIssuance['outcome']>, string>> = {
    lost: 'Lost', destroyed_in_action: 'Destroyed in action',
};

/** One history line: "Drew 1× medium armour", what came of it, and the note (a decline's reason, a return note). */
export function historyLine(i: QmIssuance): { what: string; word: OutcomeWord | null; detail: string | null; note: string | null } {
    const what = i.status === 'declined' ? `Requested ${quantityItem(i.quantity, issuanceItem(i))}` : `Issued ${quantityItem(i.quantity, issuanceItem(i))}`;
    const word = outcomeWord(i);
    const detail = i.outcome ? OUTCOME_DETAIL[i.outcome] ?? null : null;
    const note = i.status === 'declined' ? (word === 'Withdrawn' ? null : i.declineReason) : i.notes;
    return { what, word, detail, note: note && note.trim() ? note.trim() : null };
}

/** The era a line was issued in (1 before any era); reversed eras do not count. */
export function eraOf(iso: string | null | undefined, eras: readonly LogisticsEraSummary[]): number {
    const at = iso ? Date.parse(iso) : NaN;
    if (Number.isNaN(at)) return 1;
    let n = 1;
    for (const e of eras) {
        if (e.reversedAt) continue;
        const s = Date.parse(e.startedAt);
        if (!Number.isNaN(s) && s <= at && e.number > n) n = e.number;
    }
    return n;
}

/** HOLDING NOW: overdue first (longest over first), then the soonest due, then open-ended; consumables last. */
export function holdingOrder(a: QmIssuance, b: QmIssuance, now: number): number {
    const ac = a.inventory?.catalog?.category === 'consumable' ? 1 : 0;
    const bc = b.inventory?.catalog?.category === 'consumable' ? 1 : 0;
    return ac - bc || onIssueOrder(a, b, now);
}

/** The band's line under the sentence: "Member since 3 Feb 2954 · holds 4 items now, 1 of them 9 days overdue". */
export function holdingWords(holding: readonly QmIssuance[], now: number): { base: string; over: string | null } {
    const units = holding.reduce((n, i) => n + i.quantity, 0);
    if (units === 0) return { base: 'No kit held', over: null };
    const over = holding.filter((i) => isOverdue(i, now));
    const base = `Holds ${grouped(units)} ${units === 1 ? 'item' : 'items'} now`;
    if (over.length === 0) return { base, over: null };
    const worst = Math.max(...over.map((i) => daysOver(i, now)));
    return {
        base,
        over: over.length === 1 ? `1 of them ${worst <= 0 ? 'due today' : `${grouped(worst)} ${worst === 1 ? 'day' : 'days'} overdue`}` : `${grouped(over.length)} of them overdue`,
    };
}

/** A kit level: a whole number, 1 to 1,000,000 (019 quartermaster_levels; the server checks again). Empty is no level. */
export const KIT_LEVEL_MAX = 1_000_000;
export function kitLevelInput(text: string): { ok: true; value: number | null } | { ok: false } {
    const t = text.replace(/[,\s]/g, '');
    if (t === '') return { ok: true, value: null };
    if (!/^\d{1,7}$/.test(t)) return { ok: false };
    const n = Number(t);
    return n >= 1 && n <= KIT_LEVEL_MAX ? { ok: true, value: n } : { ok: false };
}

/** Whole days a line has been out (from its issue to now); null when it has no issue instant. */
export const daysOut = (i: Pick<QmIssuance, 'issuedAt'>, now: number): number | null => daysSince(i.issuedAt, now);

// ── Review ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Who reads a Q-Record: one string on the page's band, the record section and the hub. */
export function whoSees(name: string | null): string {
    return `${name ?? 'You'} and quartermasters can see this`;
}

/**
 * The armoury's place: the address, else the viewer's stored pick, else the place holding the most kit, but only a
 * place the org still has (an unknown, foreign or archived id falls through). `live` null: the places are not read
 * yet, so nothing is decided. 'all' is Every place.
 */
export function landingPlace(
    address: number | null, stored: number | 'all' | null, live: readonly { id: number }[] | null,
    busiest: number | null,
): { pick: number | 'all' | null; addressBad: boolean; storedBad: boolean } {
    if (live === null) return { pick: null, addressBad: false, storedBad: false };
    const known = (id: number) => live.some((p) => p.id === id);
    const addressBad = address !== null && !known(address);
    const storedBad = typeof stored === 'number' && !known(stored);
    const pick = address !== null && !addressBad ? address
        : stored === 'all' ? 'all'
            : stored !== null && !storedBad ? stored
                : busiest !== null && known(busiest) ? busiest
                    : live[0]?.id ?? 'all';
    return { pick, addressBad, storedBad };
}

/** The most kit per place (an item's condition lines count once), highest first; ties by id. */
export function busiestPlace(items: readonly Pick<ShelfItem, 'placeId'>[]): number | null {
    const m = new Map<number, number>();
    for (const it of items) if (it.placeId !== null) m.set(it.placeId, (m.get(it.placeId) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? null;
}

/** What is free to ask for at a place: items on the shelf there, most on hand first, at most `n`. */
export function freeAt(items: readonly ShelfItem[], placeId: number | null, n = 5): ShelfItem[] {
    return items.filter((i) => i.here > 0 && (placeId === null || i.placeId === placeId))
        .sort((a, b) => b.here - a.here || a.name.localeCompare(b.name)).slice(0, n);
}

// ── Ask for kit from the Overview ──────────────────────────────────────────────────────────────────────────────

/** One thing a member can ask for: an item at a place, asked against one line that has some on the shelf. */
export interface KitChoice {
    key: string;
    name: string;
    placeName: string | null;
    /** On the shelf on the line asked against: the figure the form shows, the most the ask can be met from. */
    onShelf: number;
    /** The line an ask goes against (the armoury's own rule, `drawLine`: the best condition with some on the shelf). */
    line: QmInventoryItem;
}

const CONDITION_TITLE: Record<QmCondition, string> = { pristine: 'Good', used: 'Worn', damaged: 'Damaged', broken: 'Broken' };
export const conditionTitle = (c: QmCondition): string => CONDITION_TITLE[c];

/** Of two lines of one item at one place, the one an ask goes against: the better condition, then the more on the shelf. */
const askBefore = (a: QmInventoryItem, b: QmInventoryItem): boolean =>
    CONDITION_RANK[a.condition] < CONDITION_RANK[b.condition]
    || (CONDITION_RANK[a.condition] === CONDITION_RANK[b.condition] && a.quantityOnHand > b.quantityOnHand);

/**
 * The armoury's lines (`qm:list_inventory`, the armoury's own read) as things to ask for: grouped by item and place as
 * the armoury's rows are, only what has some on the shelf and is not archived, A to Z. A choice's count and condition
 * are the line the ask goes against, so the list and the form say the same number.
 */
export function kitChoices(rows: readonly QmInventoryItem[]): KitChoice[] {
    const by = new Map<string, { name: string; placeName: string | null; line: QmInventoryItem }>();
    for (const r of rows) {
        if (r.isArchived || r.quantityOnHand <= 0) continue;
        const name = r.catalog?.name ?? r.customName ?? 'An item';
        const key = `${r.catalogId ?? `c:${name.toLowerCase()}`}@${r.locationId ?? 'none'}`;
        const g = by.get(key);
        if (!g || askBefore(r, g.line)) by.set(key, { name, placeName: r.location?.name ?? null, line: r });
    }
    return [...by.entries()].map(([key, g]) => ({ key, name: g.name, placeName: g.placeName, onShelf: g.line.quantityOnHand, line: g.line }))
        .sort((a, b) => a.name.localeCompare(b.name) || (a.placeName ?? '').localeCompare(b.placeName ?? ''));
}

// ── A unit's ask ──────────────────────────────────────────────────────────────────────────────────────

/** The units this member leads, A to Z: the "Ask for" choice on the ask dialog. The server checks the leader again. */
export function unitsLedBy(units: readonly OrganizationalUnit[], memberId: number | null | undefined): OrganizationalUnit[] {
    if (memberId === null || memberId === undefined) return [];
    return units.filter((u) => u.leaderId === memberId).sort((a, b) => a.name.localeCompare(b.name));
}

/** "4 members", "1 member", "no members"; a count the read could not give says so, never a number. */
export function unitAskMembers(members: number | null): string {
    if (members === null) return 'member count unavailable';
    if (members === 0) return 'no members';
    return members === 1 ? '1 member' : `${grouped(members)} members`;
}

/**
 * One line on the block: the whole of what the press takes (21g's "4× medkit" for a unit of four at one each), with the
 * each it comes from when that is more than one, and the each alone when the members could not be counted or nobody would get it.
 */
function unitAskLineWords(l: QmUnitAskQueueLine): string {
    if (l.needed === null || l.needed === 0) return `${quantityItem(l.quantityEach, l.name)} each`;
    return l.quantityEach > 1 ? `${quantityItem(l.needed, l.name)} (${grouped(l.quantityEach)} each)` : quantityItem(l.needed, l.name);
}

/** "4× medkit, 4× comms unit". */
export function unitAskWhat(lines: readonly QmUnitAskQueueLine[]): string {
    return lines.map(unitAskLineWords).join(', ');
}

/** The asker's own lines: `qm_mine` carries no figures, so what each member is to get ("1× medkit each"). */
export function ownUnitAskWhat(lines: readonly QmUnitAskLine[]): string {
    return lines.map((l) => `${quantityItem(l.quantityEach, l.name)} each`).join(', ');
}

export interface UnitAskAvailability {
    /** null: the shelf or the unit could not be read, drawn as Unavailable, never "enough" on a guess. */
    words: string | null;
    tone: 'ink' | 'risk' | 'mute';
    /** ISSUE ALL is drawn: never over a line known short or a unit with nobody to issue to. The server checks all of it again. */
    canIssue: boolean;
}

/**
 * AVAILABLE on a unit's row: "Enough for all 4", the short line, or Unavailable, each over who the press would issue to: with some
 * suspended it never says "all", and the press stays for "Issue to the rest". A line known short says so whatever else failed.
 */
export function unitAskAvailability(ask: Pick<QmUnitAskRow, 'members' | 'issuable' | 'lines' | 'enough'>): UnitAskAvailability {
    const short = ask.lines.filter((l) => l.enough === false);
    if (short.length > 0) {
        // A line below nothing has none free, never a minus.
        return { words: `Short: ${short.map((l) => `${grouped(Math.max(0, l.free ?? 0))} of ${grouped(l.needed ?? 0)} ${l.name}`).join(', ')}`, tone: 'risk', canIssue: false };
    }
    if (ask.members === 0) return { words: 'No members in the unit', tone: 'mute', canIssue: false };
    if (ask.issuable === 0) return { words: 'All members under kit suspension', tone: 'mute', canIssue: false };
    if (ask.lines.length === 0) return { words: null, tone: 'mute', canIssue: false };
    if (ask.enough === true && ask.members !== null && ask.issuable !== null) {
        if (ask.issuable < ask.members) return { words: `Enough for the ${grouped(ask.issuable)} not suspended`, tone: 'ink', canIssue: true };
        return { words: ask.members === 1 ? 'Enough for 1 member' : `Enough for all ${grouped(ask.members)}`, tone: 'ink', canIssue: true };
    }
    return { words: null, tone: 'mute', canIssue: true };
}

/** The word on the asker's own row: every one is in lib/statusVocabulary.ts. */
export const UNIT_ASK_WORD: Record<QmUnitAskStatus, string> = {
    requested: 'Pending', issued: 'Issued', declined: 'Declined', withdrawn: 'Withdrawn', wiped: 'Wiped',
};

/** A unit's asks still with the quartermasters, from a member's own read; null when that part could not be read. */
export function openUnitAsks(mine: Pick<QmMine, 'unitAsks'>): number | null {
    if (mine.unitAsks.state !== 'ok') return null;
    return mine.unitAsks.data.filter((a) => a.status === 'requested').length;
}

/** One armoury line on the ask: `problem` for the quantity box; a unit's each stops where the server's does. */
export function askQuantityProblem(raw: string, forUnit: boolean): string | null {
    const t = raw.trim();
    const n = /^\d{1,6}$/.test(t) ? Number(t) : NaN;
    if (!Number.isFinite(n) || n < 1) return 'Enter a whole number, 1 or more.';
    if (forUnit && n > UNIT_ASK_QUANTITY_MAX) return `${grouped(UNIT_ASK_QUANTITY_MAX)} each max.`;
    return null;
}

/** What a unit's ask is for: the reason is required and the quartermaster reads it on the block. */
export function unitReasonProblem(reason: string): string | null {
    const r = reason.trim();
    if (!r) return 'Enter a purpose.';
    if (r.length > UNIT_ASK_REASON_MAX) return `${UNIT_ASK_REASON_MAX} characters max.`;
    return null;
}
