/**
 * Joins class fragments, dropping the falsy ones. Kept deliberately tiny — the kit
 * never needs Tailwind-conflict resolution because every primitive owns its own
 * utilities and the caller's `className` is appended last.
 */
export const cx = (...parts: Array<string | false | null | undefined>): string =>
    parts.filter(Boolean).join(' ');
