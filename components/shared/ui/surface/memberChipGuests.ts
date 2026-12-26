import { createContext, use } from 'react';
import type { GuestLabel } from '../../../../lib/guestLabel';

/**
 * The guests a screen holds, for the member chip. A member of another org on a joint operation reaches the screens as a
 * guest: an id that is the operation's guest key (never their user id) and a label (lib/guestLabel.ts). The screen that
 * holds them (the operation's shell) provides this map (`<MemberChipGuestsContext value={guests}>`), so every chip under
 * it draws a guest as the label, marked Guest, with no record to link to and no peek, whichever list it sits in. A chip
 * outside a provider sees no guests.
 */
export type ChipGuests = ReadonlyMap<number, GuestLabel>;

const NONE: ChipGuests = new Map();
export const MemberChipGuestsContext = createContext<ChipGuests>(NONE);

/** The guest an id names on this screen, or null. */
export function useMemberChipGuest(id: number | undefined): GuestLabel | null {
    const guests = use(MemberChipGuestsContext);
    return typeof id === 'number' ? guests.get(id) ?? null : null;
}
