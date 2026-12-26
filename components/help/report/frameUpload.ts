import apiService from '../../../services/apiService';
import { FRAME_WORDS } from '../../../lib/support/frames';

/**
 * The picture's way to the server. POST /api/org/upload?for=support: the org's private bucket, re-encoded there (EXIF gone), at
 * most 400 KiB, five an hour per member and the org's own picture cap (lib/storage.ts). It resolves to the key the filing names as
 * `frameKey`.
 *
 * A refusal that sending again cannot mend (the org's space for pictures is full, the hourly limit, too large) is a
 * FrameRefused carrying its words: the report goes without the picture and says why (a full space never refuses a report). Any
 * other failure throws as it is, and the sheet offers to send without it or try again.
 */
export class FrameRefused extends Error {
    constructor(words: string) {
        super(words);
        this.name = 'FrameRefused';
    }
}

const REFUSED_WORDS: Readonly<Record<number, string>> = { 413: FRAME_WORDS.tooLarge, 429: FRAME_WORDS.uploadLimit, 507: FRAME_WORDS.capFull };

/** Sends the drawn picture; resolves to the key the filing carries as `frameKey`. */
export async function uploadFrame(blob: Blob): Promise<string> {
    let key: unknown;
    try {
        key = (await apiService.uploadOrgMedia(blob, 'support')).key;
    } catch (e) {
        const status = (e as { status?: unknown } | null)?.status;
        const words = typeof status === 'number' ? REFUSED_WORDS[status] : undefined;
        if (words) throw new FrameRefused(words);
        throw e;
    }
    if (typeof key !== 'string' || key === '') throw new Error('The picture was not acknowledged.');
    return key;
}
