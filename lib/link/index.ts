// What the rest of the server uses of the partner link.
import { onOpChanged } from './opChanged.js';
import { clearPartner, operationChanged, operationsSwitchedOff, operationsWith, ourCeilingChanged, takeBackAboveCeiling, tellParted } from './host.js';
import { closeCopies } from './guest.js';
import { addPartner, pairedAt, partnerIdOf, revokePartner, updatePartner, type PartnerPatch } from './partners.js';
import { lineTo, log, refuse, type Line } from './store.js';

/** Operations tell the link what changed from here on. */
export function startLink(): void { onOpChanged(operationChanged); }

/** The line to a partner and what it is on, read before the end and never in its way. */
const before = (partner: string): Promise<[Line | null, Array<{ operation_id: string }>] | null> => Promise.all([lineTo(partner), operationsWith(partner)]).catch((err: unknown) => {
    log.warn('what a partner was on could not be read', { partnerId: partner, kind: err instanceof Error ? err.name : typeof err });
    return null;
});
/** Everything each side had of the other. The partner hears it last, over the line as it was. */
async function clearBoth(id: string, was: Awaited<ReturnType<typeof before>>): Promise<void> {
    await clearPartner(id);
    await closeCopies(id);
    if (was) await tellParted(id, was[1].map((o) => o.operation_id), was[0]);
}

/** Ends a partnership: the keys first, then the rest. */
export async function partWith(partnerId: unknown, byUserId: number | null): Promise<void> {
    const partner = partnerIdOf(partnerId);
    const was = await before(partner);
    await clearBoth(await revokePartner(partner, byUserId), was);
}

/** What adding a partner that is paired already does to it. Asked once more before it is done. */
export const PAIRED_WORDS = (name: string): string => `${name} is paired at this address already. Adding it again ends that line, with every joint operation on it, until you both connect again.`;

/** Notes a partner to pair with. One we are paired with already starts over, once `again` says that this is meant, and what was shared goes as if we had parted. */
export async function pairWith(raw: Parameters<typeof addPartner>[0] & { again?: unknown }): Promise<{ partnerId: string }> {
    const paired = await pairedAt(raw.baseUrl);
    if (paired && raw.again !== true && (!raw.partnerId || raw.partnerId === paired.id)) throw refuse(PAIRED_WORDS(paired.name), 'link.refused', { partnerId: paired.id }, 409, 'PARTNER_PAIRED');
    const was = paired ? await before(paired.id) : null;
    const made = await addPartner(raw);
    if (paired?.id === made.partnerId) await clearBoth(paired.id, was);
    return made;
}

export async function changePartner(partnerId: unknown, patch: PartnerPatch): Promise<void> {
    const { id, lowered, operationsOff } = await updatePartner(partnerId, patch);
    if (operationsOff) await operationsSwitchedOff(id);
    if (lowered) await takeBackAboveCeiling(id);
}

/** After the org's Intelligence sharing settings were saved. They are saved whatever comes of this. */
export async function sharingSaved(): Promise<void> {
    await ourCeilingChanged().catch((err: unknown) => log.warn('partners\' operations were not looked at again', { kind: err instanceof Error ? err.name : typeof err }));
}
