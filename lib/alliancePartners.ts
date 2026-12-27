export type PartnersFor = 'joint_ops' | 'bulletins'
    | 'priority';
export const PARTNERS_FOR: readonly PartnersFor[] = ['joint_ops', 'bulletins'];

/** Who may read each list: any one of these. */
export const PARTNERS_READ_PERMS: Readonly<Record<PartnersFor, readonly string[]>> = Object.freeze({
    joint_ops: ['operations:create', 'operations:manage'],
    bulletins: ['intel:create'],
    priority: ['request:dispatch'],
});

export function isPartnersFor(v: unknown): v is PartnersFor {
    return typeof v === 'string' && (PARTNERS_FOR as readonly string[]).includes(v);
}

/** One partner as the list carries it: the org's id, its name and its short code (a label, never a key). */
export interface AlliancePartner {
    readonly orgId: string;
    readonly name: string;
    readonly code: string;
    /** bulletins only: the highest classification level a copy to this partner may carry. */
    readonly ceiling?: number;
}

export interface AlliancePartnersAnswer {
    readonly for: PartnersFor;
    readonly partners: AlliancePartner[];
    /** priority with `client=` only: that client's mark. */
    readonly fliesWith?: PartnerMark | WithheldMark | null;
}

/** A client's "Flies with" mark: the partner's id, and whether our partner priority to it is in force now (the queue's
 *  order follows it; a mark under a dropped term orders nothing). */
export interface PartnerMark {
    readonly orgId: string;
    readonly inForce: boolean;
}

/** A mark naming a partner withheld from the reader (its Intelligence subject holds something above them): that there is
 *  a mark, and nothing of whom. */
export interface WithheldMark {
    readonly withheld: true;
}

/** The subset's answer as the client lands it; null when it is not this read (a failure, never an empty list). */
export function landAlliancePartners(raw: unknown, forWhat: PartnersFor): AlliancePartnersAnswer | null {
    const body = (raw as { alliancePartners?: unknown } | null)?.alliancePartners as { for?: unknown; partners?: unknown } | undefined;
    if (!body || body.for !== forWhat || !Array.isArray(body.partners)) return null;
    const partners: AlliancePartner[] = [];
    for (const p of body.partners as Array<Record<string, unknown>>) {
        if (!p || typeof p.orgId !== 'string' || typeof p.name !== 'string' || typeof p.code !== 'string') return null;
        if (forWhat === 'bulletins' && !(typeof p.ceiling === 'number' && Number.isSafeInteger(p.ceiling) && p.ceiling >= 0)) return null;
        partners.push(forWhat === 'bulletins'
            ? { orgId: p.orgId, name: p.name, code: p.code, ceiling: p.ceiling as number }
            : { orgId: p.orgId, name: p.name, code: p.code });
    }
    if (forWhat === 'priority' && 'fliesWith' in body) {
        const mark = (body as { fliesWith?: unknown }).fliesWith as { orgId?: unknown; inForce?: unknown; withheld?: unknown } | null;
        if (mark === null) return { for: forWhat, partners, fliesWith: null };
        if (mark && mark.withheld === true) return { for: forWhat, partners, fliesWith: { withheld: true } };
        if (!mark || typeof mark.orgId !== 'string' || typeof mark.inForce !== 'boolean') return null;
        return { for: forWhat, partners, fliesWith: { orgId: mark.orgId, inForce: mark.inForce } };
    }
    return { for: forWhat, partners };
}

/** How many partners a bulletin at `level` is copied to: their ceiling clears it. A caveated one goes to none. */
export function partnersTakingBulletin(partners: readonly AlliancePartner[], level: number, caveated: boolean): number {
    if (caveated) return 0;
    return partners.filter((p) => typeof p.ceiling === 'number' && level <= p.ceiling).length;
}
