// The logistics spine's rules, as code.
//
// Pure and dependency-free: imported by BOTH programs (the Node16 server and the Vite client), so it never pulls React,
// Supabase or a node built-in. A limit changed in one place and not the other is the database and the screen
// disagreeing about what can be saved.

// ── Issuances and the two movement ledgers ───────────────────────────────────────────────────────────

export const QM_ISSUANCE_STATUSES = ['requested', 'active', 'returned', 'written_off', 'declined', 'wiped'] as const;
/** 019 quartermaster_inventory_movements_reason_v16. */
export const QM_MOVEMENT_REASONS = ['initial', 'issue', 'return', 'adjust', 'loss', 'destruction', 'era_wipe', 'era_restore'] as const;
/** 019 warehouse_movements_reason_v16. */
export const WH_MOVEMENT_REASONS = [
    'initial', 'adjust', 'restock', 'withdraw_sale', 'withdraw_craft', 'withdraw_transport',
    'withdraw_other', 'transfer_in', 'transfer_out', 'loss', 'destruction', 'era_wipe', 'era_restore',
] as const;
/** 044: a member's supply, on both ledgers: a superset of the lists above by name, as 036's sale reasons are (lib/marketplace.ts QM_SALE_REASONS). */
export const SUPPLY_MOVEMENT_REASONS = ['supply'] as const;
/** Part of an armoury line moved. */
export const KIT_TRANSFER_REASONS = ['transfer'] as const;
/** The two reasons that name an era (019 *_era_shape) — and are never a count. */
export const ERA_MOVEMENT_REASONS = ['era_wipe', 'era_restore'] as const;

/** 019 quartermaster_issuances_decline_reason_length: 1-300 characters with something in them. */
export const DECLINE_REASON_MAX = 300;
/** The fixed words a member's own withdrawn kit ask closes with (status declined, the member its closer. */
export const QM_WITHDRAWN_REASON = 'Withdrawn.';

/** A declined kit ask its own member took back (qm:withdraw_issuance): the fixed words, closed by the member it was for or who asked. */
export function isWithdrawnAsk(i: { status: string; declineReason: string | null; closedByUserId: number | null; issuedToUserId: number; requestedByUserId: number | null }): boolean {
    return i.status === 'declined' && i.declineReason === QM_WITHDRAWN_REASON && i.closedByUserId !== null
        && (i.closedByUserId === i.issuedToUserId || i.closedByUserId === i.requestedByUserId);
}
/** A withdrawal's denial, or a part approval's reason for the rest — the server's rule (old rows carry none). */
export const WITHDRAWAL_REASON_MAX = 300;
/** Reading 9: a chase is by hand, at most once a day per item. */
export const CHASE_INTERVAL_HOURS = 24;
/** Reading 8: ASK WHY declines with this filled in, which the quartermaster can edit. */
export const ASK_WHY_REASON = "Tell us what it's for and ask again";

/** NUL — Postgres text cannot hold it (22P05). */
const NUL = String.fromCharCode(0);
/** The same ranges 019's era-name CHECK refuses (no-control-regex. */
const hasControl = (s: string): boolean => [...s].some((ch) => {
    const c = ch.codePointAt(0) ?? 0;
    return (c >= 0x01 && c <= 0x1f) || (c >= 0x7f && c <= 0x9f);
});

/** Why a reason a member will read is refused, or null. Trimmed by the caller first. */
export function reasonProblem(text: unknown, max: number): string | null {
    if (typeof text !== 'string') return 'Say why.';
    const t = text.trim();
    if (t.length === 0) return 'Say why.';
    if ([...t].length > max) return `The reason can be ${max} characters at most.`;
    if (t.includes(NUL)) return 'The reason holds a character that cannot be saved.';
    return null;
}

// ── A member's own asks and the notes on an issuance ───────────────────────────────────────

/** A member's notes on a withdrawal ask (`reason_notes`): optional, at most this many characters. */
export const WITHDRAWAL_NOTES_MAX = WITHDRAWAL_REASON_MAX;
/** The note a warehouse stock line carries (`warehouse_stock.notes`): optional, at most this many. */
export const STOCK_NOTES_MAX = 400;
/** The notes on a kit ask, an issue, a return or a write-off (`quartermaster_issuances.notes`): optional, at most this many (Ask for kit's note field). */
export const QM_ISSUANCE_NOTES_MAX = 500;
/**
 * Open withdrawal asks one member may hold at a time (pending or approved): each ask owes every manager a notice, so the
 * fan-out is bounded at the source, as blueprints' crafting requests are.
 */
export const MEMBER_OPEN_ASKS_MAX = 10;
/**
 * Open kit asks one member may hold at a time (requested). Ask for kit sends one ask per line, up to UNIT_ASK_LINES_MAX lines,
 * so two full asks fit; past that the fan-out is bounded as withdrawals' is.
 */
export const QM_OPEN_ASKS_MAX = 40;

/**
 * Why optional notes are refused, or null. Absent, null or blank is none; anything else is a string of at most `max`
 * characters (trimmed) with no NUL. Never cut: refused in words.
 */
export function notesProblem(text: unknown, max: number): string | null {
    if (text === undefined || text === null) return null;
    if (typeof text !== 'string') return 'Notes are text.';
    const t = text.trim();
    if ([...t].length > max) return `The notes can be ${max} characters at most.`;
    if (t.includes(NUL)) return 'The notes hold a character that cannot be saved.';
    return null;
}

/** The notes as checked, so as stored: trimmed, or null when there are none. Call after notesProblem answered null. */
export function notesOf(text: unknown): string | null {
    return typeof text === 'string' && text.trim().length > 0 ? text.trim() : null;
}

/** The earliest and latest a due-back date may name (a date past them is a typo or a probe, never a loan). */
const DUE_BACK_MIN_MS = Date.UTC(2000, 0, 1);
const DUE_BACK_MAX_MS = Date.UTC(2200, 0, 1);

/**
 * A due-back date as a client sent it: absent, null or blank is none; otherwise an ISO date or instant (at most 40
 * characters) between 2000 and 2200, answered as the instant it names. Anything else is `{ problem }`.
 */
export function dueBackOf(raw: unknown): { at: string | null } | { problem: string } {
    if (raw === undefined || raw === null || raw === '') return { at: null };
    const words = 'Enter a valid due-back date.';
    if (typeof raw !== 'string' || raw.length > 40 || !/^\d{4}-\d{2}-\d{2}([T ][0-9:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(raw.trim())) return { problem: words };
    const ms = Date.parse(raw.trim());
    if (!Number.isFinite(ms) || ms < DUE_BACK_MIN_MS || ms >= DUE_BACK_MAX_MS) return { problem: words };
    return { at: new Date(ms).toISOString() };
}

// ── A unit's kit and members' supply (044) ──────────────────────────────────────────────────────────

/** 044 qm_unit_asks_status_check. */
export const UNIT_ASK_STATUSES = ['requested', 'issued', 'declined', 'withdrawn', 'wiped'] as const;
/** 044 qm_unit_asks_reason_check: 1-140 characters with something in them. */
export const UNIT_ASK_REASON_MAX = 140;
/** 044 qm_unit_ask_lines_quantity_check: each member's share of a line. */
export const UNIT_ASK_QUANTITY_MAX = 1000;
/** The writer's bound on one ask. */
export const UNIT_ASK_LINES_MAX = 20;
/** The most members one press issues to in its one transaction; a larger unit is refused in words, never cut. */
export const UNIT_ASK_MEMBERS_MAX = 200;
/** 044 logistics_supply_asks_status_check and logistics_supply_offers_status_check. */
export const SUPPLY_ASK_STATUSES = ['open', 'closed'] as const;
export const SUPPLY_OFFER_STATUSES = ['offered', 'received', 'declined', 'withdrawn'] as const;
/** 044 logistics_supply_asks_quantity_check and logistics_supply_offers_quantity_check. */
export const SUPPLY_QUANTITY_MAX = 100_000_000;
/** 075 private.stock_line_ceiling: the most units one warehouse or armoury line holds. A bigger add is refused, never cut. */
export const STOCK_LINE_MAX = 1_000_000_000;
export const STOCK_LINE_FULL_WORDS = `One line holds at most ${STOCK_LINE_MAX.toLocaleString('en-GB')} units. Nothing was added.`;
/** 076: what the armoury's functions say, word for word, when an issue or a loss is more than is on hand (P0001, the line in DETAIL). */
export const NOT_ENOUGH_ON_HAND = 'There is not enough of this on hand.';
/** The open asks one `logistics_supply` read holds, its live offers, and how many of the viewer's own offers ride it. */
export const SUPPLY_ASK_CAP = 100;
export const SUPPLY_OFFER_CAP = 500;
export const SUPPLY_OWN_OFFERS = 10;
/** The withdrawals one `warehouse:get_haul` reads (the screen's page). */
export const HAUL_REQUESTS_MAX = 25;

/** Why a supply quantity is refused, or null: a whole number the two CHECKs take. */
export function supplyQuantityProblem(value: unknown): string | null {
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) return 'A quantity is a whole number.';
    if (value < 1 || value > SUPPLY_QUANTITY_MAX) return `A quantity is 1 to ${SUPPLY_QUANTITY_MAX.toLocaleString('en-GB')}.`;
    return null;
}

/** Why a change to a line (units added or taken off) is refused before it is sent, or null: no change is larger than a line. */
export function stockChangeProblem(delta: number): string | null {
    return Math.abs(delta) > STOCK_LINE_MAX ? `One change moves at most ${STOCK_LINE_MAX.toLocaleString('en-GB')} units.` : null;
}

/** The lines of a unit's ask as sent, or why they are refused. Rebuilt literally: a stray key never reaches the writer. */
export function unitAskLinesOf(raw: unknown): { lines: { inventoryId: number; quantityEach: number }[] } | { problem: string } {
    if (!Array.isArray(raw) || raw.length === 0) return { problem: 'Add at least one item.' };
    if (raw.length > UNIT_ASK_LINES_MAX) return { problem: `A request can hold ${UNIT_ASK_LINES_MAX} items at most.` };
    const seen = new Set<number>();
    const lines: { inventoryId: number; quantityEach: number }[] = [];
    for (const l of raw) {
        const r = (l ?? {}) as { inventoryId?: unknown; quantityEach?: unknown };
        if (typeof r.inventoryId !== 'number' || !Number.isSafeInteger(r.inventoryId) || r.inventoryId <= 0) return { problem: 'Select an item from the armoury.' };
        if (typeof r.quantityEach !== 'number' || !Number.isSafeInteger(r.quantityEach) || r.quantityEach < 1 || r.quantityEach > UNIT_ASK_QUANTITY_MAX) {
            return { problem: `Each member gets 1 to ${UNIT_ASK_QUANTITY_MAX.toLocaleString('en-GB')} of an item.` };
        }
        if (seen.has(r.inventoryId)) return { problem: 'Each item can be added once.' };
        seen.add(r.inventoryId);
        lines.push({ inventoryId: r.inventoryId, quantityEach: r.quantityEach });
    }
    return { lines };
}

// ── Levels and prices ───────────────────────────────────────────────────────────────────────────────

/** 019 quartermaster_levels_min_level_range. No level is no row. */
export const KIT_LEVEL_MIN = 1;
export const KIT_LEVEL_MAX = 1_000_000;
/** 019 warehouse_stock_min_level_range, in the line's unit. */
export const STOCK_LEVEL_MIN = 1;
export const STOCK_LEVEL_MAX = 100_000_000;
/** 019 quartermaster_levels_custom_name_shape. */
export const LEVEL_CUSTOM_NAME_MAX = 200;
/** 019 warehouse_catalog_price_range: aUEC per unit of the line. */
export const PRICE_PER_UNIT_MAX = 1_000_000_000_000;

/** A level as sent: a whole number in range, or null (unset). Anything else is refused in words. */
export function levelProblem(value: unknown, kind: 'kit' | 'commodity'): string | null {
    if (value === null) return null;
    const [min, max] = kind === 'kit' ? [KIT_LEVEL_MIN, KIT_LEVEL_MAX] : [STOCK_LEVEL_MIN, STOCK_LEVEL_MAX];
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) return 'A level is a whole number.';
    if (value < min || value > max) return `A level is ${min} to ${max.toLocaleString('en-GB')}.`;
    return null;
}

/** A price as sent: a whole number of aUEC in range, or null (not priced). */
export function priceProblem(value: unknown): string | null {
    if (value === null) return null;
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) return 'A price is a whole number of aUEC.';
    if (value < 0 || value > PRICE_PER_UNIT_MAX) return 'A price is 0 to 1,000,000,000,000 aUEC.';
    return null;
}

/**
 * A part approval, clamped on the server: the amount approved is a whole number from 1 to what was asked (anything
 * above is cut to the ask, anything below 1 refused); absent means all of it. Returns the amount or null when it
 * is not a number at all.
 */
export function clampApproval(requested: number, sent: unknown): number | null {
    if (sent === undefined || sent === null) return requested;
    if (typeof sent !== 'number' || !Number.isFinite(sent)) return null;
    const whole = Math.trunc(sent);
    if (whole < 1) return null;
    return Math.min(whole, requested);
}

// ── Eras ────────────────────────────────────────────────────────────────────────────────────────────

/** Era 1 is the time before any org_eras row (019 org_eras_number_range): a started era is 2 or later. */
export const FIRST_STARTED_ERA = 2;
/** 019 org_eras_name_shape. */
export const ERA_NAME_MAX = 60;
/** An era start can be undone for 7 days, checked when the undo is asked for. */
export const ERA_UNDO_DAYS = 7;

/** Why an era's name is refused, or null (019 org_eras_name_shape, said in words first). */
export function eraNameProblem(name: unknown): string | null {
    if (typeof name !== 'string' || name.trim().length === 0) return 'Enter a name for the era.';
    if (name !== name.trim()) return 'Remove the trailing space from the name.';
    if ([...name].length > ERA_NAME_MAX) return `The name can be ${ERA_NAME_MAX} characters at most.`;
    if (hasControl(name) || name.includes(NUL)) return 'The name holds a character that cannot be saved.';
    return null;
}

/** The phrase that confirms a start: the number the era will take. */
export const eraStartPhrase = (n: number): string => `START ERA ${n}`;
/** The phrase that confirms an undo: the number of the era undone. */
export const eraUndoPhrase = (n: number): string => `UNDO ERA ${n}`;
/** Does the typed phrase confirm exactly this one? Exact after trimming the ends (case and number included). */
export const phraseConfirms = (typed: unknown, phrase: string): boolean => typeof typed === 'string' && typed.trim() === phrase;

/** 019 logistics_start_era: the reason an open withdrawal is denied with, naming the era. */
export const eraDenialReason = (n: number): string => `Era ${n} began and the stock was reset.`;

export const ERA_FIGURE_KEYS = ['era', 'kit_lines', 'kit_units', 'stock_lines', 'stock_units', 'scu', 'issuances', 'withdrawals', 'listings'] as const;
export type EraFigureKey = typeof ERA_FIGURE_KEYS[number];

/**
 * The figures a client sends back with a start: EXACTLY the nine keys, each a safe integer, `era` a started era's
 * number. Rebuilt literally (a stray key never reaches the function), or null — the server then refuses the start
 * before it locks anything.
 */
export function landEraFigures(raw: unknown): Record<EraFigureKey, number> | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    if (Object.keys(r).length !== ERA_FIGURE_KEYS.length) return null;
    const out = {} as Record<EraFigureKey, number>;
    for (const k of ERA_FIGURE_KEYS) {
        const v = r[k];
        if (typeof v !== 'number' || !Number.isSafeInteger(v)) return null;
        out[k] = v;
    }
    if (out.era < FIRST_STARTED_ERA) return null;
    return out;
}
