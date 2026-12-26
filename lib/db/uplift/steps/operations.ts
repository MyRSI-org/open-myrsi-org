// What v16 did to operations, in the reader's words, and the one back-fill it offers.
//
// All three steps owe nothing (`owedSources: []`). Tag `operations` (the module's own: dropped while
// the Operations switch is off — lib/releaseNotices.ts reach `module`).
//
//   operations.seats_claimed      reads nothing; one notice to `operations:view`: claiming a seat
//                                 replaced the RSVP. Answers given before stayed on the roster.
//                                 operations.seat_applications counts the seat APPLICATIONS left
//                                 in the org's operations (the v15 apply-and-approve flow is
//                                 retired; its rows are kept as they were — no approval invented)
//                                 and, when there are any, tells `operations:manage` how many.
//                                 Counts only; no operation or member is named.
//                                 operations.ship_names the operator's report: participant rows
//                                 that typed a ship name (`ship_utilized`) but point at no hull.
//                                 `--apply` sets `user_ship_id` where the name, folded
//                                 (lib/catalogueMatch.ts foldCatalogueName), names EXACTLY ONE of
//                                 that member's own hulls (its name or its model's) and the row
//                                 still points at none. The typed text is kept. No notice.
//
// Reads go through the guarded handle (../context.ts: no presence, reads only in plan()); every list
// is read exactly or the step fails (../reads.ts). Operation ids are the org's own (the participants
// and the applications carry no organization_id of their own, so they are read through them).

import { foldCatalogueName } from '../../../catalogueMatch.js';
import { chunksOf, countExactly, readExactly } from '../reads.js';
import type { StepOutcome, UpliftDb, UpliftReadCtx, UpliftStep, UpliftWriteCtx } from '../types.js';
import { UpliftStepError } from '../types.js';

/** The tag (the module key, lib/modules.ts). */
export const OPERATIONS_MODULE = 'operations';
export const OPERATIONS_LINK = 'operations';
export const OPERATIONS_LINK_LABEL = 'Open operations';

export const SEATS_NOTICE_KEY = 'seats_claimed';
/**
 * Member news (the 10–39 band — owner work 0–9, desks 35–59, the leaderboard 60): every member who can
 * see operations reads it, so it sits after the emergency message (25) and before records (30). A member
 * now has six day-one rows; the card draws five and the leaderboard, last, is the one counted past them.
 */
export const SEATS_NOTICE_PRIORITY = 28;
export const SEATS_AUDIENCE = 'operations:view';
export const SEATS_TITLE = 'Claiming a seat replaced the RSVP';
export const SEATS_BODY =
    'In v16, picking a seat on an operation became your RSVP and your check-in. '
    + 'Answers you gave before stayed on the roster.';
export const SEATS_RULE = 'D-60';

export const APPLICATIONS_NOTICE_KEY = 'seat_applications';
export const APPLICATIONS_NOTICE_PRIORITY = 52;
export const APPLICATIONS_AUDIENCE = 'operations:manage';
export const APPLICATIONS_RULE = 'D-61';
export const applicationsTitle = (n: number): string =>
    n === 1 ? '1 seat application was left as it was' : `${n} seat applications were left as they were`;
export const applicationsBody = (n: number): string =>
    `Members claim seats themselves since v16, so the ${n} waiting at the upgrade ${n === 1 ? 'was' : 'were'} `
    + 'neither approved nor refused. Seat anyone you still want in.';

export const SHIP_NAMES_RULE = 'D-64';

/** Above these the step fails (../reads.ts); below them the rows are paged past the server's limit. */
export const OPERATION_READ_CAP = 50_000;
export const PARTICIPANT_READ_CAP = 200_000;
export const HULL_READ_CAP = 100_000;

const none: StepOutcome['unmatched'] = { count: 0, ids: [] };

async function planSeatsClaimed(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('operations.seats_claimed plan: organizationId is required');
    return {
        notices: [{
            module: OPERATIONS_MODULE,
            key: SEATS_NOTICE_KEY,
            priority: SEATS_NOTICE_PRIORITY,
            audiencePermission: SEATS_AUDIENCE,
            title: SEATS_TITLE,
            body: SEATS_BODY,
            link: OPERATIONS_LINK,
            linkLabel: OPERATIONS_LINK_LABEL,
        }],
        carried: 0,
        defaulted: [],
        unmatched: none,
    };
}

/** The org's operation ids, every one (exact). */
export async function orgOperationIds(db: UpliftDb, organizationId: string): Promise<string[]> {
    if (!organizationId) throw new Error('orgOperationIds: organizationId is required');
    const rows = await readExactly<{ id: string }>("the org's operations", OPERATION_READ_CAP,
        () => db.from('operations').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId),
        (from, to) => db.from('operations').select('id').eq('organization_id', organizationId)
            .order('id', { ascending: true }).range(from, to));
    return rows.map((r) => r.id);
}

/** How many seat applications wait in the org's operations (an exact head count per chunk). */
export async function countSeatApplications(db: UpliftDb, organizationId: string): Promise<number> {
    const ops = await orgOperationIds(db, organizationId);
    let n = 0;
    for (const chunk of chunksOf(ops)) {
        n += await countExactly('the seat applications', () => db.from('operation_slot_assignments')
            .select('id', { count: 'exact', head: true })
            .in('operation_id', chunk)
            .eq('status', 'applied'));
    }
    return n;
}

async function planSeatApplications(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('operations.seat_applications plan: organizationId is required');
    const n = await countSeatApplications(ctx.db, ctx.org.id);
    return {
        notices: n > 0 ? [{
            module: OPERATIONS_MODULE,
            key: APPLICATIONS_NOTICE_KEY,
            priority: APPLICATIONS_NOTICE_PRIORITY,
            audiencePermission: APPLICATIONS_AUDIENCE,
            title: applicationsTitle(n),
            body: applicationsBody(n),
            link: OPERATIONS_LINK,
            linkLabel: OPERATIONS_LINK_LABEL,
        }] : [],
        carried: 0,
        defaulted: n > 0 ? [{ what: `${n === 1 ? '1 seat application' : `${n} seat applications`} left as ${n === 1 ? 'it was' : 'they were'}`, rule: APPLICATIONS_RULE }] : [],
        unmatched: none,
    };
}

/** A participant row that typed a ship and points at no hull. */
interface TypedShipRow { operation_id: string; user_id: number; ship_utilized: string | null }

export interface ShipNameMatches {
    /** member id → hull id → the operation ids whose rows name that one hull. */
    matched: Map<number, Map<number, string[]>>;
    /** Rows whose name fits more than one of the member's hulls. */
    many: number;
    /** Rows whose name fits none of them. */
    noneFound: number;
}

/**
 * The back-fill, from a fresh read: each typed name against the member's OWN hulls in this org (the
 * hull's name or its model's), folded. Exactly one is a match; none or several leave the row as typed.
 */
export async function deriveShipNameMatches(db: UpliftDb, organizationId: string): Promise<ShipNameMatches> {
    const out: ShipNameMatches = { matched: new Map(), many: 0, noneFound: 0 };
    const ops = await orgOperationIds(db, organizationId);
    const rows: TypedShipRow[] = [];
    for (const chunk of chunksOf(ops)) {
        rows.push(...await readExactly<TypedShipRow>('the participants', PARTICIPANT_READ_CAP,
            () => db.from('operation_participants').select('user_id', { count: 'exact', head: true })
                .in('operation_id', chunk).is('user_ship_id', null),
            (from, to) => db.from('operation_participants').select('operation_id, user_id, ship_utilized')
                .in('operation_id', chunk).is('user_ship_id', null)
                .order('operation_id', { ascending: true }).order('user_id', { ascending: true }).range(from, to)));
    }
    const typed = rows.filter((r) => typeof r.ship_utilized === 'string' && foldCatalogueName(r.ship_utilized) !== '');
    if (typed.length === 0) return out;

    const members = [...new Set(typed.map((r) => r.user_id))];
    const hulls: Array<{ id: number; user_id: number; custom_name: string | null; ship_id: number | null }> = [];
    for (const chunk of chunksOf(members)) {
        hulls.push(...await readExactly<{ id: number; user_id: number; custom_name: string | null; ship_id: number | null }>("the members' hulls", HULL_READ_CAP,
            () => db.from('user_ships').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('user_id', chunk),
            (from, to) => db.from('user_ships').select('id, user_id, custom_name, ship_id')
                .eq('organization_id', organizationId).in('user_id', chunk)
                .order('id', { ascending: true }).range(from, to)));
    }
    const modelIds = [...new Set(hulls.map((h) => h.ship_id).filter((v): v is number => typeof v === 'number'))];
    const models = new Map<number, string>();
    for (const chunk of chunksOf(modelIds)) {
        const named = await readExactly<{ id: number; name: string | null }>('the hull models', HULL_READ_CAP,
            () => db.from('platform_ships').select('id', { count: 'exact', head: true }).in('id', chunk),
            (from, to) => db.from('platform_ships').select('id, name').in('id', chunk).order('id', { ascending: true }).range(from, to));
        for (const m of named) if (m.name) models.set(m.id, m.name);
    }
    const byMember = new Map<number, typeof hulls>();
    for (const h of hulls) byMember.set(h.user_id, [...(byMember.get(h.user_id) ?? []), h]);

    for (const r of typed) {
        const name = foldCatalogueName(r.ship_utilized);
        const fits = (byMember.get(r.user_id) ?? []).filter((h) =>
            (h.custom_name && foldCatalogueName(h.custom_name) === name)
            || (h.ship_id !== null && models.has(h.ship_id) && foldCatalogueName(models.get(h.ship_id)) === name));
        const distinct = [...new Set(fits.map((h) => h.id))];
        if (distinct.length === 1) {
            const perHull = out.matched.get(r.user_id) ?? new Map<number, string[]>();
            perHull.set(distinct[0], [...(perHull.get(distinct[0]) ?? []), r.operation_id]);
            out.matched.set(r.user_id, perHull);
        } else if (distinct.length > 1) {
            out.many++;
        } else {
            out.noneFound++;
        }
    }
    return out;
}

const matchCount = (m: ShipNameMatches['matched']): number =>
    [...m.values()].reduce((n, perHull) => n + [...perHull.values()].reduce((k, ops) => k + ops.length, 0), 0);

export function shipNamesOutcome(carried: number, d: Omit<ShipNameMatches, 'matched'>): StepOutcome {
    const defaulted: StepOutcome['defaulted'] = [];
    const line = (n: number, what: string) => { if (n > 0) defaulted.push({ what, rule: SHIP_NAMES_RULE }); };
    line(carried, `${carried === 1 ? '1 typed ship name' : `${carried} typed ship names`} pointed at the member's one matching hull (the text kept)`);
    line(d.many, `${d.many === 1 ? '1 typed ship name fits' : `${d.many} typed ship names fit`} more than one of the member's hulls, kept as typed`);
    line(d.noneFound, `${d.noneFound === 1 ? '1 typed ship name fits' : `${d.noneFound} typed ship names fit`} none of the member's hulls, kept as typed`);
    return { notices: [], carried, defaulted, unmatched: { count: d.many + d.noneFound, ids: [] } };
}

/** Point the matched rows at their hull, only where they still point at none. Returns how many moved. */
export async function writeShipNameMatches(write: UpliftDb, organizationId: string, matched: ShipNameMatches['matched']): Promise<number> {
    if (!organizationId) throw new Error('writeShipNameMatches: organizationId is required');
    let n = 0;
    for (const [userId, perHull] of matched) {
        for (const [hullId, opIds] of perHull) {
            for (const chunk of chunksOf(opIds)) {
                const { data, error } = await write.from('operation_participants')
                    .update({ user_ship_id: hullId })
                    .eq('user_id', userId)
                    .in('operation_id', chunk)
                    .is('user_ship_id', null)
                    .select('user_id');
                if (error) throw new UpliftStepError("could not point the typed ship names at the members' hulls", { cause: error });
                n += Array.isArray(data) ? data.length : 0;
            }
        }
    }
    return n;
}

async function planShipNames(ctx: UpliftReadCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('operations.ship_names plan: organizationId is required');
    const d = await deriveShipNameMatches(ctx.db, ctx.org.id);
    return shipNamesOutcome(matchCount(d.matched), d);
}

async function applyShipNames(ctx: UpliftWriteCtx): Promise<StepOutcome> {
    if (!ctx.org.id) throw new Error('operations.ship_names apply: organizationId is required');
    const d = await deriveShipNameMatches(ctx.db, ctx.org.id);
    // The operation ids came from this org's own operations, so the participant rows written are its.
    return shipNamesOutcome(await writeShipNameMatches(ctx.write, ctx.org.id, d.matched), d);
}

export const seatsClaimedStep: UpliftStep = Object.freeze({
    id: 'operations.seats_claimed',
    release: '16.0',
    module: OPERATIONS_MODULE,
    rule: SEATS_RULE,
    owedSources: Object.freeze([]),
    plan: planSeatsClaimed,
});

export const seatApplicationsStep: UpliftStep = Object.freeze({
    id: 'operations.seat_applications',
    release: '16.0',
    module: OPERATIONS_MODULE,
    rule: APPLICATIONS_RULE,
    owedSources: Object.freeze([]),
    plan: planSeatApplications,
});

export const shipNamesStep: UpliftStep = Object.freeze({
    id: 'operations.ship_names',
    release: '16.0',
    module: OPERATIONS_MODULE,
    rule: SHIP_NAMES_RULE,
    owedSources: Object.freeze([]),
    plan: planShipNames,
    apply: applyShipNames,
});
