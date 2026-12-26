/**
 * A seat can name a certificate. It warns and ranks, and it refuses nobody in effect: a member without it reads these words,
 * confirms, and the seat is theirs with a CHANGE line saying who decided. Pure, and read by the server and the browser alike.
 *
 * The id off the wire is a client-supplied key into a structure table: `seatCertificateIdsOf` walks an element tree (the
 * wizard's and a template's) so the writer can assert every one in the host org before anything is written.
 */

export const SEAT_CERT_WORDS = Object.freeze({
    pick: 'Pick a certificate from the list.',
    notInOrg: "That certificate isn't one of this org's.",
    /** The member's confirm, in words (409 SEAT_NEEDS_CERT). */
    needs: (name: string) => `This seat needs ${name}, and you don't hold it. You can still take it. The operation's log will say you decided.`,
    /** Held, past its refresh interval: a gap that reads "needs review". */
    stale: (name: string) => `This seat needs ${name}, and yours needs review. You can still take it. The operation's log will say you decided.`,
    /** A CHANGE line: who decided, in the words of what they decided. */
    logClaim: (actor: string, where: string, name: string, stale: boolean) => `${actor} decided to take ${where} ${stale ? `with ${name} needing review` : `without ${name}`}.`,
    logSeat: (actor: string, member: string, where: string, name: string, stale: boolean) => `${actor} decided to seat ${member} in ${where} ${stale ? `with ${name} needing review` : `without ${name}`}.`,
});

/** The code a seat's warning carries (the client's confirm answers it). */
export const SEAT_NEEDS_CERT = 'SEAT_NEEDS_CERT';

/** Off the wire: undefined (not sent), null (none, or cleared), or a positive id. Anything else is refused, never repaired. */
export function seatCertificateIdOf(raw: unknown): number | null | undefined {
    if (raw === undefined) return undefined;
    if (raw === null) return null;
    if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) return raw;
    throw new Error(SEAT_CERT_WORDS.pick);
}

const recordOf = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

/** Every certificate an element tree names, once each. Refuses a malformed one in words. A tree that is not one names none. */
export function seatCertificateIdsOf(elements: unknown): number[] {
    if (!Array.isArray(elements)) return [];
    const out = new Set<number>();
    const add = (raw: unknown) => { const id = seatCertificateIdOf(raw); if (id) out.add(id); };
    for (const el of elements) {
        const e = recordOf(el);
        if (!e) continue;
        add(e.requiredCertificationId);
        if (Array.isArray(e.seats)) for (const s of e.seats) add(recordOf(s)?.requiredCertificationId);
    }
    return [...out];
}

/**
 * A template file off the wire with every certificate taken out. Its ids are the org's it was exported from, which mean
 * nothing here, or worse, name another certificate here: the importer picks them again.
 */
export function withoutSeatCertificates<T>(payload: T): T {
    const p = recordOf(payload);
    if (!p || !Array.isArray(p.elements)) return payload;
    const elements = p.elements.map((el) => {
        const e = recordOf(el);
        if (!e) return el;
        const { requiredCertificationId: _own, ...rest } = e;
        return Array.isArray(e.seats)
            ? { ...rest, seats: e.seats.map((s) => { const seat = recordOf(s); if (!seat) return s; const { requiredCertificationId: _seat, ...kept } = seat; return kept; }) }
            : rest;
    });
    return { ...p, elements } as T;
}
