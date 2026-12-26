import type { HydratedOperation } from '../../../types';
import type { GuestLabel } from '../../../lib/guestLabel';

/**
 * Every guest on an operation as the server projected them (lib/operations/guestProjection.ts). A participant of another org
 * carries `guest` (their handle and org code); anyone else of another org the operation names (an ask for a seat, a Maybe or
 * Can't answer) is a guest key, always negative (`guestKeyOf`), whose name the server already made the label. The shell hands
 * this map to every member chip under it (`MemberChipGuests`), so the seat board, the roster, the debrief and Live draw a
 * guest as their label, marked Guest, with no record link, and nothing here builds a second label. Pure.
 */
/** guestLabelText's join (lib/guestLabel.ts): "Raven · LYRAR". */
const LABEL_JOIN = ' · ';

export function opGuestsOf(op: Pick<HydratedOperation, 'participants' | 'shipSlots' | 'intents'>): ReadonlyMap<number, GuestLabel> {
    const out = new Map<number, GuestLabel>();
    for (const p of op.participants ?? []) {
        if (p.guest && typeof p.userId === 'number') out.set(p.userId, { handle: p.guest.handle, orgCode: p.guest.orgCode });
    }
    // The server made the asker's name the label's text ("Bell · CV"): it is split back into the handle and the code, so the
    // chip's initials are the handle's ("BE"), never the label's ("B·").
    const keyed = (id: unknown, name: string | null | undefined) => {
        if (typeof id !== 'number' || id >= 0 || out.has(id)) return;
        const text = typeof name === 'string' ? name.trim() : '';
        const at = text.lastIndexOf(LABEL_JOIN);
        out.set(id, at > 0 ? { handle: text.slice(0, at), orgCode: text.slice(at + LABEL_JOIN.length) } : { handle: text || 'Guest', orgCode: '' });
    };
    for (const s of op.shipSlots ?? []) for (const a of s.assignments ?? []) keyed(a.userId, a.applicant?.name);
    for (const i of op.intents?.people ?? []) keyed(i.userId, i.name);
    return out;
}

/** The certificates a guest carries on this operation, as words for their row; null for none. */
export function guestCertWords(guest: { certifications: Array<{ name: string }> | null } | null | undefined): string | null {
    const names = (guest?.certifications ?? []).map((c) => c.name.trim()).filter((n) => n !== '');
    return names.length > 0 ? `Cert: ${names.join(', ')}` : null;
}
