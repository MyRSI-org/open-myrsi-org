/**
 * The seat board's model, pure.
 *
 * An ELEMENT is a top-level slot: a ship with named seats, or a seat of its own (a capacity slot, "Solo fighters × 10"). A
 * SEAT is a chair one person holds. Joining needs no seat since the rework (the roster is "I'm in"); a seat still puts its
 * holder on the roster. An "Ask first" seat (021) is asked for, and command answers: an ask is an `applied` assignment, which
 * holds no place. The database holds capacity and one seat each; this only reads what the detail read returned. A seat may
 * name a certificate, drawn only while the Academy is on; the fill panel ranks holders first, and it refuses nobody.
 */
import { OperationStatus, type HydratedOperation, type OperationShipSlot } from '../../../../types';
import type { SeatHoldings } from './useSeatHoldings';

export interface SeatHolder {
    userId: number;
    name: string;
    avatarUrl?: string;
    /** Their org, when the roster carries it (an ally's officer acts for their own org's members only). */
    organizationId?: string | null;
}

/** An open request for an Ask-first seat, as the viewer may see it (the server sends only those they may). */
export interface SeatAsk extends SeatHolder {
    askId: number;
    slotId: number;
    /** "Nightjar · Seat 2 · Scanner", or the element's name for a seat of its own. */
    where: string;
    /** The seat has no place left: approving would be refused until one opens. */
    seatFull: boolean;
    /** The viewer's own request. */
    mine: boolean;
}

export interface SeatCell {
    slot: OperationShipSlot;
    /** "Seat 2 · Scanner": the seat's own name and its role. */
    label: string;
    holders: SeatHolder[];
    capacity: number;
    open: number;
    /** The viewer holds this seat. */
    mine: boolean;
    /** Members ask for it; command answers (021). */
    askFirst: boolean;
    /** Open requests for it. */
    asks: SeatAsk[];
    /** The viewer's own open request for it. */
    myAsk: SeatAsk | null;
    /** "Nightjar · Seat 2 · Scanner". */
    where: string;
    /** What the seat asks for. Null when it names none, and always null while the Academy is off. */
    certificate: { id: number; name: string } | null;
}

export interface ElementCard {
    element: OperationShipSlot;
    /** True when the element is itself the seat (no named seats under it). */
    isGroup: boolean;
    seats: SeatCell[];
    total: number;
    claimed: number;
    /** Open seats on this element. */
    short: number;
}

export interface SeatBoardModel {
    elements: ElementCard[];
    total: number;
    claimed: number;
    /** The viewer's seat, when they hold one. */
    mine: SeatCell | null;
    /** The element short of the most seats, or null when all are full. */
    hole: ElementCard | null;
    /** On the roster with no seat yet. */
    inNoSeat: SeatHolder[];
    /** Every open request the viewer may see, oldest first. */
    asks: SeatAsk[];
    /** The viewer's own open request (one at a time). */
    myAsk: SeatAsk | null;
    /** Every seat with a place left, in board order (the "Seat" menus). */
    openSeats: SeatCell[];
}

const bySort = (a: OperationShipSlot, b: OperationShipSlot) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id;

const seatLabel = (slot: OperationShipSlot): string => (slot.seatRole ? `${slot.label} · ${slot.seatRole}` : slot.label);

export function seatBoardModel(op: Pick<HydratedOperation, 'shipSlots' | 'participants'>, viewerId: number | null | undefined, opts: { academyOn?: boolean } = {}): SeatBoardModel {
    const academyOn = opts.academyOn !== false;
    const slots = op.shipSlots ?? [];
    const people = new Map<number, SeatHolder>();
    for (const p of op.participants ?? []) {
        if (p.user) people.set(p.userId, { userId: p.userId, name: p.user.name, avatarUrl: p.user.avatarUrl, organizationId: p.user.organizationId ?? null });
    }
    const holderOf = (userId: number, slot: OperationShipSlot): SeatHolder => {
        const a = slot.assignments.find((x) => x.userId === userId);
        return people.get(userId) ?? { userId, name: a?.applicant?.name ?? 'A member', avatarUrl: a?.applicant?.avatarUrl };
    };
    const allAsks: SeatAsk[] = [];
    const askedAt = new Map<number, string>();
    const cell = (slot: OperationShipSlot, element: OperationShipSlot, isGroup: boolean): SeatCell => {
        const held = slot.assignments.filter((a) => a.status === 'assigned');
        const capacity = Math.max(1, Number(slot.capacity) || 1);
        const open = Math.max(0, capacity - held.length);
        const label = seatLabel(slot);
        const where = isGroup ? element.label : `${element.label} · ${label}`;
        const asks = slot.assignments
            .filter((a) => a.status === 'applied')
            .map((a) => {
                const ask: SeatAsk = { ...holderOf(a.userId, slot), askId: a.id, slotId: slot.id, where, seatFull: open === 0, mine: viewerId != null && a.userId === viewerId };
                askedAt.set(a.id, a.createdAt ?? '');
                allAsks.push(ask);
                return ask;
            });
        return {
            slot,
            label,
            holders: held.map((a) => holderOf(a.userId, slot)),
            capacity,
            open,
            mine: viewerId != null && held.some((a) => a.userId === viewerId),
            askFirst: slot.askFirst === true,
            asks,
            myAsk: asks.find((a) => a.mine) ?? null,
            where,
            certificate: academyOn ? slot.requiredCertification ?? null : null,
        };
    };

    const elements: ElementCard[] = slots
        .filter((s) => !s.parentSlotId)
        .sort(bySort)
        .map((element) => {
            const children = slots.filter((s) => s.parentSlotId === element.id).sort(bySort);
            const isGroup = children.length === 0;
            const seats = isGroup ? [cell(element, element, true)] : children.map((c) => cell(c, element, false));
            const total = seats.reduce((n, s) => n + s.capacity, 0);
            const claimed = seats.reduce((n, s) => n + s.holders.length, 0);
            return { element, isGroup, seats, total, claimed, short: Math.max(0, total - claimed) };
        });

    const all = elements.flatMap((e) => e.seats);
    const seated = new Set(all.flatMap((s) => s.holders.map((h) => h.userId)));
    const hole = elements.reduce<ElementCard | null>((best, e) => (e.short > 0 && (!best || e.short > best.short) ? e : best), null);
    const inNoSeat = (op.participants ?? [])
        .filter((p) => !p.timeLeft && !seated.has(p.userId))
        .map((p) => people.get(p.userId) ?? { userId: p.userId, name: 'A member' });
    const asks = allAsks.sort((a, b) => (askedAt.get(a.askId) ?? '').localeCompare(askedAt.get(b.askId) ?? '') || a.askId - b.askId);
    return {
        elements,
        total: all.reduce((n, s) => n + s.capacity, 0),
        claimed: all.reduce((n, s) => n + s.holders.length, 0),
        mine: all.find((s) => s.mine) ?? null,
        hole,
        inNoSeat,
        asks,
        myAsk: asks.find((a) => a.mine) ?? null,
        openSeats: all.filter((s) => s.open > 0),
    };
}

/** The certificates the open seats ask for, once each: what the fill panel ranks by. */
export function openCertificatesOf(model: Pick<SeatBoardModel, 'openSeats'>): Array<{ id: number; name: string }> {
    const byId = new Map<number, { id: number; name: string }>();
    for (const s of model.openSeats) if (s.certificate) byId.set(s.certificate.id, s.certificate);
    return [...byId.values()];
}

/** A row of the fill panel: who, and of what the open seats ask for, what they hold and what of it needs review. */
export interface FillRow extends SeatHolder {
    holds: string[];
    review: string[];
}

/**
 * The fill panel's list: whoever holds what an open seat asks for comes first, the most of it first; a held one past its refresh
 * interval next; then everyone else, each group in roster order. Unread holdings or no certificate asked for leave the roster's
 * order, and name nothing.
 */
export function rankFill(people: readonly SeatHolder[], wanted: ReadonlyArray<{ id: number; name: string }>, holdings: SeatHoldings | null): FillRow[] {
    const rows: FillRow[] = people.map((p) => {
        const mine = holdings?.get(p.userId);
        return {
            ...p,
            holds: wanted.filter((c) => mine?.get(c.id)?.stale === false).map((c) => c.name),
            review: wanted.filter((c) => mine?.get(c.id)?.stale === true).map((c) => c.name),
        };
    });
    const rank = (r: FillRow) => (r.holds.length > 0 ? 0 : r.review.length > 0 ? 1 : 2);
    return rows
        .map((r, i) => ({ r, i }))
        .sort((a, b) => rank(a.r) - rank(b.r) || b.r.holds.length - a.r.holds.length || a.i - b.i)
        .map((x) => x.r);
}

/** "Nightjar is 3 short" — the hole that matters, in words. */
export function holeWords(hole: ElementCard | null): string | null {
    if (!hole) return null;
    return `${hole.element.label} is ${hole.short} short`;
}

/** Who is acting on the seats and the roster: the server's flags, and the viewer's own org. */
export interface SeatActor {
    staff: boolean;
    deputy: boolean;
    allyOfficer: boolean;
    orgId: string | null | undefined;
}

/**
 * An ally's officer acts for their OWN org's members only (the server holds every such write to it); the
 * host's staff and its deputies act for anyone. A member whose org the roster does not carry is not offered.
 */
export function mayActFor(who: SeatActor, target: { organizationId?: string | null }): boolean {
    if (who.staff || who.deputy) return true;
    return who.allyOfficer && !!who.orgId && target.organizationId === who.orgId;
}

/** The viewer as the seat and roster writes see them: the server's flags and their own org. */
export function seatActorOf(op: Pick<HydratedOperation, 'viewer' | 'status'>, orgId: string | null | undefined): SeatActor {
    const open = op.status !== OperationStatus.Concluded;
    return {
        staff: op.viewer?.staff === true,
        deputy: op.viewer?.deputy === true && open,
        allyOfficer: op.viewer?.allyOfficer === true && open,
        orgId,
    };
}

// ── Paint ────────────────────────────────────────────────────────────

/**
 * A seat act as the board paints it before the server answers: who sits where, who asked, what a seat says. The detail read
 * is the truth; a paint lies over it until the first new read after the write (`usePendingAct`).
 */
export type SeatPaint =
    /** A claim, a seat given, or a request approved: the person sits here and nowhere else; their ask on this seat is answered. */
    | { kind: 'seat'; userId: number; slotId: number; person?: { name: string; avatarUrl?: string } }
    /** An ask for an Ask-first seat: the person's request, one at a time. */
    | { kind: 'ask'; userId: number; slotId: number; person?: { name: string; avatarUrl?: string } }
    /** Leaving or being unseated: the person keeps their place on the roster with no seat. */
    | { kind: 'unseat'; userId: number }
    /** A request withdrawn (the asker's) or declined (command's). */
    | { kind: 'withdraw'; userId: number }
    /** A seat's own settings: Ask first, the certificate it names, its places. */
    | { kind: 'slot'; slotId: number; askFirst?: boolean; certificate?: { id: number; name: string } | null; capacity?: number };

/**
 * The operation with the painted seat acts laid over its seats, in the order they were made. Nothing outside `shipSlots`
 * changes: the roster is the read's (a seat given to someone off it shows them by the name the act carried).
 */
export function paintSeats<O extends Pick<HydratedOperation, 'shipSlots'>>(op: O, paints: Iterable<SeatPaint>): O {
    const list = [...paints];
    if (list.length === 0 || !op.shipSlots) return op;
    let painted = -1;
    let slots: OperationShipSlot[] = op.shipSlots.map((s) => ({ ...s, assignments: [...s.assignments] }));
    const row = (slot: OperationShipSlot, userId: number, status: 'assigned' | 'applied', person?: { name: string; avatarUrl?: string }) => ({
        id: painted--, operationId: slot.operationId, slotId: slot.id, userId, status, createdAt: new Date().toISOString(),
        ...(person ? { applicant: { id: userId, name: person.name, avatarUrl: person.avatarUrl } as unknown as NonNullable<OperationShipSlot['assignments'][number]['applicant']> } : {}),
    });
    for (const p of list) {
        if (p.kind === 'slot') {
            slots = slots.map((s) => (s.id !== p.slotId ? s : {
                ...s,
                ...(p.askFirst !== undefined ? { askFirst: p.askFirst } : {}),
                ...(p.capacity !== undefined ? { capacity: p.capacity } : {}),
                ...(p.certificate !== undefined ? { requiredCertification: p.certificate ?? undefined } : {}),
            }));
            continue;
        }
        const drop = p.kind === 'seat' || p.kind === 'unseat' ? 'assigned' : 'applied';
        slots = slots.map((s) => ({
            ...s,
            assignments: s.assignments.filter((a) => a.userId !== p.userId || (a.status !== drop && !(p.kind === 'seat' && a.slotId === p.slotId))),
        }));
        if (p.kind === 'seat' || p.kind === 'ask') {
            slots = slots.map((s) => (s.id !== p.slotId ? s : { ...s, assignments: [...s.assignments, row(s, p.userId, p.kind === 'seat' ? 'assigned' : 'applied', p.person)] }));
        }
    }
    return { ...op, shipSlots: slots };
}
