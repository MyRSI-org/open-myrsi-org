// What the rest of the server uses of the partner link.
import { onOpChanged } from './opChanged.js';
import { clearPartner, operationChanged, operationsSwitchedOff, operationsWith, ourCeilingChanged, takeBackAboveCeiling, tellParted } from './host.js';
import { closeCopies } from './guest.js';
import { addPartner, forgetPartner, pairedAt, partnerIdOf, revokePartner, updatePartner, type PartnerPatch } from './partners.js';
import { lineTo, log, refuse, type Line } from './store.js';
import { endOrg, shareWithOrg } from '../myrsiAlly/pairs.js';
import { startAllies } from '../myrsiAlly/round.js';
import { callSoon, onMyrsi } from '../myrsiAlly/soon.js';
import { allyRow, hasAllyTables, listsSooner, waitingMarks } from '../myrsiAlly/store.js';

/** Operations tell the link what changed from here on. */
export function startLink(): void { onOpChanged(operationChanged); startAllies(); }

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

/** Ends a partnership: the keys first, then the rest. `takeBack`: an org on myrsi.org is asked to close what we shared as well. */
export async function partWith(partnerId: unknown, byUserId: number, takeBack = false): Promise<void> {
    const partner = partnerIdOf(partnerId);
    if (await onMyrsi(partner)) return endOrg(partner, takeBack, byUserId);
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

/** An org on myrsi.org: what we share is one signature, sent to it. Our own name for it and what we let in are nobody else's to know. */
async function changeAlly(id: string, { channels, outboundMaxClearance, ...own }: PartnerPatch): Promise<void> {
    const ally = await allyRow(id);
    if (Object.values(own).some((v) => v !== undefined)) await updatePartner(id, own);
    if (ally && (channels !== undefined || outboundMaxClearance !== undefined)) {
        await shareWithOrg(ally, channels, outboundMaxClearance);
        if (typeof outboundMaxClearance === 'number' && outboundMaxClearance < ally.outbound_max_clearance) await takeBackAboveCeiling(id);
    }
    callSoon();
}

export const NOT_TOLD_WORDS = 'myrsi.org has not been told yet. Try again in a minute.';
/** Removes the record of a partner we have parted from. What is still to be said about its end goes first. */
export async function forget(partnerId: unknown): Promise<void> {
    const id = partnerIdOf(partnerId);
    if (await onMyrsi(id)) {
        if ((await allyRow(id))?.status === 'Pending') throw refuse('Answer the request, or take it back, first.', 'link.refused', { partnerId: id }, 409);
        if ((await waitingMarks()).some((m) => m.peer_id === id)) throw refuse(NOT_TOLD_WORDS, 'link.refused', { partnerId: id }, 409);
    }
    await forgetPartner(id);
}

export async function changePartner(partnerId: unknown, patch: PartnerPatch): Promise<void> {
    if (await onMyrsi(partnerIdOf(partnerId))) return changeAlly(partnerIdOf(partnerId), patch);
    const { id, lowered, operationsOff } = await updatePartner(partnerId, patch);
    if (operationsOff) await operationsSwitchedOff(id);
    if (lowered) await takeBackAboveCeiling(id);
}

/** After the org's Intelligence sharing settings were saved. They are saved whatever comes of this. */
export async function sharingSaved(): Promise<void> {
    await ourCeilingChanged().catch((err: unknown) => log.warn('partners\' operations were not looked at again', { kind: err instanceof Error ? err.name : typeof err }));
    await hasAllyTables().then(async (there) => { if (there) { await listsSooner(); callSoon(); } }).catch((err: unknown) => log.warn('the lists for myrsi.org were not looked at again', { kind: err instanceof Error ? err.name : typeof err }));
}
