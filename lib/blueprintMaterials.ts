// A line is one catalogue item (a quartermaster_catalog row, the org's or the platform's) or one platform commodity,
// never free text, and a bill lists each once (036's blueprint_materials: blueprint_materials_one_line, _quantity_check
// and the two unique keys). Whether a build is Blocked is read from what is on the shelves each time it is asked, never
// stored: there is no column for it, so it can never go stale. Safe for the browser program.
import { MATERIAL_QUANTITY_MAX, MATERIAL_QUANTITY_MIN, contractRef } from './marketplace.js';

/** The most lines one bill holds (blueprint:set_materials). */
export const BILL_LINES_MAX = 30;

export interface MaterialLineInput { qmCatalogId?: number | null; platformCommodityId?: number | null; quantity: number }
export interface MaterialLine { qmCatalogId: number | null; platformCommodityId: number | null; quantity: number; sortOrder: number }

/** Why a bill is refused, in the words its editor reads. */
export const BILL_WORDS = {
    ONE_MATERIAL: 'Each line is one catalogue item or one commodity.',
    QUANTITY: 'Each material needs 1 to 1,000,000 of it.',
    TWICE: 'A bill lists each material once.',
    TOO_MANY: `A bill has at most ${BILL_LINES_MAX} lines.`,
} as const;

export type BillCheck = { ok: true; lines: MaterialLine[] } | { ok: false; words: typeof BILL_WORDS[keyof typeof BILL_WORDS] };

/**
 * 045 (decision 6): what a save or an ask reads when the bill met it under the blueprint's lock. FROZEN: a craft under way
 * has materials asked for, so the bill stays as they were asked. CHANGED: a line the viewer was shown has gone. OVER: an ask
 * past bill × quantity, re-derived under the craft's lock. STOCK: a row picked from the shelf no longer holds the material.
 */
export const BILL_RACE_WORDS = {
    FROZEN: 'This bill is frozen while a craft has materials asked for. It can change once that craft is finished.',
    CHANGED: 'The bill changed. Look again.',
    OVER: 'That is more than the bill needs. Look again.',
    STOCK: 'The org\'s stock changed, so nothing was asked for. Try again.',
} as const;

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** One key per material, the same for a line and for the shelf figure it is checked against. */
export function materialKey(line: { qmCatalogId?: number | null; platformCommodityId?: number | null }): string {
    return line.qmCatalogId != null ? `item:${line.qmCatalogId}` : `commodity:${line.platformCommodityId}`;
}

/** The bill as it is saved: every line checked as the database checks it, in the order given. */
export function normaliseBill(input: readonly MaterialLineInput[]): BillCheck {
    if (input.length > BILL_LINES_MAX) return { ok: false, words: BILL_WORDS.TOO_MANY };
    const seen = new Set<string>();
    const lines: MaterialLine[] = [];
    for (const [i, l] of input.entries()) {
        const item = l.qmCatalogId ?? null;
        const commodity = l.platformCommodityId ?? null;
        if ((item == null) === (commodity == null) || (item != null && !isId(item)) || (commodity != null && !isId(commodity))) {
            return { ok: false, words: BILL_WORDS.ONE_MATERIAL };
        }
        if (!Number.isSafeInteger(l.quantity) || l.quantity < MATERIAL_QUANTITY_MIN || l.quantity > MATERIAL_QUANTITY_MAX) {
            return { ok: false, words: BILL_WORDS.QUANTITY };
        }
        const key = materialKey({ qmCatalogId: item, platformCommodityId: commodity });
        if (seen.has(key)) return { ok: false, words: BILL_WORDS.TWICE };
        seen.add(key);
        lines.push({ qmCatalogId: item, platformCommodityId: commodity, quantity: l.quantity, sortOrder: i });
    }
    return { ok: true, lines };
}

/**
 * What the shelves hold of one material: its name, its unit (SCU for a commodity, none for an item) and how many are
 * free to use, after what is held, reserved and kept as a level; null when a store could not be read.
 */
export interface ShelfFigure { name: string; unit: 'SCU' | null; free: number | null }
export interface LineReadiness { key: string; need: number; free: number | null; short: number; state: 'enough' | 'short' | 'unknown' }
export interface BillReadiness { state: 'ready' | 'blocked' | 'unknown'; lines: LineReadiness[]; blockedLine: string | null }

const amount = (n: number, f: ShelfFigure | undefined): string =>
    `${n.toLocaleString('en-GB')}${f?.unit ? ` ${f.unit}` : ''} ${f?.name ?? 'of a material'}`;

const listed = (parts: string[]): string =>
    parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;

/**
 * A bill checked against the shelves for `builds` builds. Blocked when any line is short, naming what is short; ready
 * only when every line was read and is enough; otherwise unknown (a store that could not be read, or a material with
 * no figure, is never drawn as enough).
 */
export function billReadiness(lines: readonly MaterialLine[], shelves: ReadonlyMap<string, ShelfFigure>, builds = 1): BillReadiness {
    if (!Number.isSafeInteger(builds) || builds < 1) throw new Error('billReadiness: at least one build');
    const out: LineReadiness[] = lines.map((l) => {
        const key = materialKey(l);
        const need = l.quantity * builds;
        const free = shelves.get(key)?.free ?? null;
        if (free == null) return { key, need, free: null, short: 0, state: 'unknown' };
        const short = Math.max(0, need - Math.max(0, free));
        return { key, need, free, short, state: short > 0 ? 'short' : 'enough' };
    });
    const short = out.filter((l) => l.state === 'short');
    if (short.length > 0) {
        const blockedLine = `Blocked: needs ${listed(short.map((l) => amount(l.short, shelves.get(l.key))))} the org hasn't got`;
        return { state: 'blocked', lines: out, blockedLine };
    }
    return { state: out.some((l) => l.state === 'unknown') ? 'unknown' : 'ready', lines: out, blockedLine: null };
}

// ── A craft's bill, and what the wire answers (lib/db/blueprintMaterials.ts) ──────────────────────────────────

/** How one store was read for a bill: read, switched off, a read that failed, or not needed by any line. */
export type StoreRead = 'read' | 'off' | 'unavailable' | 'unused';

export interface CraftLineReadiness extends Omit<LineReadiness, 'state'> { asked: number; remaining: number; state: LineReadiness['state'] | 'asked' }
export interface CraftReadiness { state: BillReadiness['state']; lines: CraftLineReadiness[]; blockedLine: string | null }

/**
 * A craft's bill for `builds` builds, net of what this craft has already asked the stores for (`asked`, by material
 * key: an ask the stores still hold or have handed over). A line fully asked for is `asked`, never short: the stock it
 * reserved is the craft's own. The rest is billReadiness over what remains.
 */
export function craftReadiness(
    lines: readonly MaterialLine[], shelves: ReadonlyMap<string, ShelfFigure>, builds: number, asked: ReadonlyMap<string, number>,
): CraftReadiness {
    if (!Number.isSafeInteger(builds) || builds < 1) throw new Error('craftReadiness: at least one build');
    const remaining = lines.map((l) => {
        const key = materialKey(l);
        const got = Math.max(0, asked.get(key) ?? 0);
        return { line: l, key, need: l.quantity * builds, asked: got, remaining: Math.max(0, l.quantity * builds - got) };
    });
    const open = remaining.filter((r) => r.remaining > 0);
    const checked = billReadiness(open.map((r) => ({ ...r.line, quantity: r.remaining })), shelves, 1);
    const byKey = new Map(checked.lines.map((l) => [l.key, l]));
    const out: CraftLineReadiness[] = remaining.map((r) => {
        const c = byKey.get(r.key);
        if (!c) return { key: r.key, need: r.need, asked: r.asked, remaining: 0, free: shelves.get(r.key)?.free ?? null, short: 0, state: 'asked' };
        return { ...c, need: r.need, asked: r.asked, remaining: r.remaining };
    });
    return { state: open.length === 0 ? 'ready' : checked.state, lines: out, blockedLine: checked.blockedLine };
}

/** One line of a bill as the wire carries it (the editor, the craft card). */
export interface BillLineView {
    lineId: number; qmCatalogId: number | null; platformCommodityId: number | null;
    name: string; unit: 'SCU' | null; quantity: number; sortOrder: number;
}

/**
 * The craft card's materials (blueprint:craft_materials), read from the shelves at each read and never stored. `free`
 * is the store's figure only for a viewer who may see that store (warehouse:view, qm:view), else null; `state` and
 * `short` are worked from the real figure either way.
 */
export interface CraftMaterialLine extends BillLineView {
    need: number; asked: number; free: number | null; short: number; state: CraftLineReadiness['state'];
}
export interface CraftMaterials {
    requestId: number; blueprintId: number | null; builds: number;
    state: BillReadiness['state'] | 'no_bill'; blockedLine: string | null;
    lines: CraftMaterialLine[]; stores: { warehouse: StoreRead; armoury: StoreRead };
    /** A build the org sells through the Marketplace: the one craft whose materials the org pays back. */
    orgBuild: boolean;
    /**
     * Claim the materials would be taken now, by the claim's own checks: an org build, the viewer its claiming crafter,
     * a claimable status, no claim for the craft on the ledger in any state, and Finances on.
     */
    claimable: boolean;
}

/** blueprint:request_materials' answer: each ask written (a withdrawal or a kit request carrying the craft). */
export interface MaterialsAsk { store: 'warehouse' | 'armoury'; id: string | number; lineId: number; quantity: number }
export interface MaterialsAskResult { requestId: number; asks: MaterialsAsk[] }

// ── The crafter's claim for materials they bought ───────────────────────────────────────────
// The org pays a crafter back only on a build it sells through the Marketplace: the claim is a pending payout to the
// crafter on the treasury desk, from the listing's account, and the desk decides (never confirmed here). On a member's
// own craft request nothing is written: the requester and the crafter settle between themselves and the offer price
// stays a note. The ledger line carries fixed words and the craft's reference, never the member's note.

/** The ledger source a craft's materials claim is written under (lib/ledger.ts LEDGER_SOURCES). */
export const CLAIM_SOURCE = 'blueprint' as const;
/** The most one claim asks for, in whole aUEC. */
export const MATERIALS_CLAIM_MAX_UEC = 100_000_000;
/** The crafter's note on a claim, bounded like a ledger note; it never reaches the ledger line. */
export const MATERIALS_CLAIM_NOTE_MAX = 500;

/** Why a claim is refused, in the words the craft card reads. */
export const CLAIM_WORDS = {
    NOT_ORG_BUILD: 'The org pays back materials only on a build it sells through the Marketplace. Settle these with the requester.',
    NOT_NOW: 'Materials are claimed once the craft is claimed, and never on a cancelled craft.',
    AMOUNT: 'Claim between 1 and 100,000,000 aUEC, in whole aUEC.',
    NOTE: `Keep the note to ${MATERIALS_CLAIM_NOTE_MAX} characters.`,
    ALREADY: 'The materials for this craft are already claimed.',
    FINANCES_OFF: 'Finances is switched off, so nothing was sent to the treasury.',
    NO_ACCOUNT: 'This build\'s listing names no treasury account, so the claim cannot be paid.',
    ACCOUNT_ARCHIVED: 'This build\'s treasury account is archived, so the claim cannot be paid.',
    CONTRACT_CANCELLED: 'The contract for this build was cancelled, so its materials cannot be claimed.',
} as const;

/**
 * The ledger pair's id for a crafter's materials claim on a craft: one per craft and crafter, so a craft released and claimed
 * again has a pair for its second crafter while the first's stays on the desk.
 */
export function craftMaterialsSourceId(craftId: number, crafterId: number): string {
    if (!Number.isSafeInteger(craftId) || craftId < 1) throw new Error('craftMaterialsSourceId: a craft id');
    if (!Number.isSafeInteger(crafterId) || crafterId < 1) throw new Error('craftMaterialsSourceId: a crafter id');
    return `craft:${craftId}:materials:${crafterId}`;
}

/** Lines under it stay, never rewritten, and are read for the crafter they name. */
export function craftMaterialsOldSourceId(craftId: number): string {
    if (!Number.isSafeInteger(craftId) || craftId < 1) throw new Error('craftMaterialsOldSourceId: a craft id');
    return `craft:${craftId}:materials`;
}

/** The ledger line's notes: fixed words, the craft and the contract's reference; never member free text. */
export function craftMaterialsNotes(craftId: number, contractId: string): string {
    if (!Number.isSafeInteger(craftId) || craftId < 1) throw new Error('craftMaterialsNotes: a craft id');
    return `Craft materials · craft ${craftId} · ${contractRef(contractId)}`;
}

/** blueprint:claim_materials' answer: the pending payout written for the treasury desk. */
export interface MaterialsClaimResult { requestId: number; entryId: string; amountUec: number; accountId: number; status: 'pending' }
