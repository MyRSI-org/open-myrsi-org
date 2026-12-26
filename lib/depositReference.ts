/**
 * The reference a member pastes into the in-game transfer note, so the officer at the desk can find their transfer
 * among everyone else's.
 *
 *     XXXX-NNNNN     the first four letters or digits of the org's slug (padded with X), a dash, and five Crockford
 *                    base32 characters of an FNV-1a hash of (slug, member, account, amount, sequence).
 *
 * DETERMINISTIC on purpose: the same member sending the same amount to the same account AT THE SAME SEQUENCE gets the
 * same reference, so the pending-memo unique index refuses a second submit of one transfer from two tabs. The
 * SEQUENCE is how many of the member's deposits on that account have been booked (the server counts it; finance_my
 * hands it to the dialog as DepositTarget.referenceSeq). It moves only when one is confirmed, so next month's dues
 * never carry last month's reference and the desk cannot match a new claim to an old transfer. A rejected claim does
 * not move it: re-recording the same transfer keeps the reference already in its in-game note. The server also
 * refuses a generated reference already on a booked row of that account and amount (submitDeposit).
 *
 * RESERVED: a reference the member types themselves (3–40 characters) may not look like a minted one for this org
 * (`looksMinted`), so nobody can type another member's reference and take the credit for their transfer.
 *
 * Pure: no imports, so the server (lib/db/finances.ts, which mints it) and the deposit dialog (which shows it before
 * the member pays) compute it from the same inputs and agree letter for letter. It is a lookup aid, never a secret
 * and never a proof: the officer's confirmation is the evidence.
 */

/** The shape every minted reference has. Crockford base32: no I, L, O or U. */
export const DEPOSIT_REFERENCE_RE = /^[A-Z0-9]{4}-[0-9A-HJKMNP-TV-Z]{5}$/;
/** A reference the member types themselves: 3–40 characters after trimming, no control character. */
export const OWN_REFERENCE_MIN = 3;
export const OWN_REFERENCE_MAX = 40;

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
// eslint-disable-next-line no-control-regex -- control characters are exactly what this refuses
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;

/** FNV-1a, 32 bits, over the UTF-8 bytes of `text`. */
export function fnv1a32(text: string): number {
    let h = 0x811c9dc5;
    for (const byte of new TextEncoder().encode(text)) {
        h ^= byte;
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
}

/** The org's four-character stem: its slug's first four letters or digits, upper-cased, padded with X. */
export function depositReferenceStem(slug: string): string {
    return String(slug ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4).padEnd(4, 'X');
}

const isPositiveInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/**
 * The reference for this member sending `amount` aUEC to this account when `seq` of their deposits there have been
 * booked. Throws on an input that is not one.
 */
export function depositReference(slug: string, userId: number, accountId: number, amount: number, seq: number): string {
    if (typeof slug !== 'string' || slug.trim() === '') throw new Error('depositReference: the org slug is required');
    if (!isPositiveInt(userId) || !isPositiveInt(accountId) || !isPositiveInt(amount)) {
        throw new Error('depositReference: member, account and amount must be positive whole numbers');
    }
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) throw new Error('depositReference: the sequence must be a whole number, 0 or more');
    // 25 bits: five base32 characters exactly.
    let n = fnv1a32(`${slug.trim().toLowerCase()}|${userId}|${accountId}|${amount}|${seq}`) & 0x1ffffff;
    let tail = '';
    for (let i = 0; i < 5; i++) {
        tail = CROCKFORD[n & 31] + tail;
        n >>>= 5;
    }
    return `${depositReferenceStem(slug.trim())}-${tail}`;
}

/**
 * Whether a typed reference reads as one minted for this org: its letters and digits, upper-cased, are the org's stem
 * and five more (separators, spaces and case ignored, as an officer reading a transfer note ignores them).
 */
export function looksMinted(raw: string, slug: string): boolean {
    const collapsed = String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return collapsed.length === 9 && collapsed.startsWith(depositReferenceStem(String(slug ?? '').trim()));
}

/** The words for a typed reference shaped like a minted one. They say nothing about anyone's deposit. */
export const RESERVED_REFERENCE_WORDS = 'References in that form are made for you. Choose the generated reference, or type a different one.';

/** Why a reference the member typed is refused, or null. Trimmed first; the trimmed text is what is stored. */
export function ownReferenceProblem(raw: unknown): string | null {
    if (typeof raw !== 'string') return `Type a reference of ${OWN_REFERENCE_MIN} to ${OWN_REFERENCE_MAX} characters.`;
    const t = raw.trim();
    if (t.length < OWN_REFERENCE_MIN || t.length > OWN_REFERENCE_MAX) return `Type a reference of ${OWN_REFERENCE_MIN} to ${OWN_REFERENCE_MAX} characters.`;
    if (CONTROL_RE.test(t)) return 'A reference is one line of text.';
    return null;
}
