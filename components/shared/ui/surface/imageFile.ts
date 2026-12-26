/**
 * The client-side half of the server's upload checks (lib/storage.ts), said before the bytes leave: the kit's ImageField and
 * any host that draws its own upload button over a picture (Branding › Identity's banner and logo) say the same thing.
 */

const ACCEPT_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'] as const;
/** The file picker's `accept`. */
export const IMAGE_ACCEPT = ACCEPT_TYPES.join(',');

const WRONG_TYPE = 'Use a PNG, JPEG, WEBP, GIF or AVIF.';

/** The refusal of a kind of file the server does not take, or null. Its size is the server's to judge: the limit is a setting there. */
export function imageFileRefusal(file: File): string | null {
    if (file.type && !(ACCEPT_TYPES as readonly string[]).includes(file.type)) return WRONG_TYPE;
    return null;
}
