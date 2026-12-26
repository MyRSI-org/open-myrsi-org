// =============================================================================
// The guest label: how a member of ANOTHER org is shown
// =============================================================================
// A member of another org is their callsign, else their RSI handle, plus their org's short code. Never a name, an avatar
// or a user id: those stay in their own org. Pure and import-free, so it compiles in both programs (the screens render
// it, the server builds it).

export interface GuestLabel {
    /** The callsign, else the RSI handle, else GUEST_HANDLE_FALLBACK. */
    readonly handle: string;
    /** The org's short code; empty when the org could not be named (gone). */
    readonly orgCode: string;
}

/** A member with neither a callsign nor an RSI handle on record. */
export const GUEST_HANDLE_FALLBACK = 'Guest';

/**
 * A partner org withheld from the reader: every reader that names it draws these words in its place, never its name, code
 * or id (Fleet's loans, the Operations reads, the kit queue).
 */
export const PARTNER_WITHHELD_LABEL = 'Another org';

/** A member of a partner withheld from the reader: the org's words alone, no callsign, handle or code of theirs. */
export const WITHHELD_GUEST_LABEL: GuestLabel = Object.freeze({ handle: PARTNER_WITHHELD_LABEL, orgCode: '' });

/** The label of one member of another org, from what their own org holds of them. */
export function guestLabelOf(person: { readonly callsign?: string | null; readonly rsiHandle?: string | null }, orgCode: string): GuestLabel {
    const callsign = (person.callsign ?? '').trim();
    const rsi = (person.rsiHandle ?? '').trim();
    return { handle: callsign || rsi || GUEST_HANDLE_FALLBACK, orgCode: orgCode.trim() };
}

/** The label as one line of text: "Raven · LYRAR" (the handle alone when the org has no code). */
export function guestLabelText(label: GuestLabel): string {
    return label.orgCode ? `${label.handle} · ${label.orgCode}` : label.handle;
}
