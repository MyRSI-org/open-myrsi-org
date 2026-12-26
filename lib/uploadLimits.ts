// How large a picture may be, and how much room all of them share. The storage is the owner's own, so both are theirs to set.

/** Read once, at the start. A setting that is not a whole number of bytes above zero is the default. */
export function bytesFrom(value: string | undefined, usual: number): number {
    const v = value?.trim() ?? '';
    const n = /^\d+$/.test(v) ? Number(v) : 0;
    return Number.isSafeInteger(n) && n > 0 ? n : usual;
}

const MB = 1024 * 1024;
export const UPLOAD_BYTES = bytesFrom(process.env.MEDIA_MAX_UPLOAD_BYTES, 5 * MB);
export const STORAGE_BYTES = bytesFrom(process.env.MEDIA_MAX_STORAGE_BYTES, 250 * MB);

/** "5 MB", "750 KB": rounded down, so a picture of the size named is always taken. */
export function sizeWords(bytes: number): string {
    if (bytes >= MB) return `${Math.floor((bytes / MB) * 10) / 10} MB`;
    return bytes >= 1024 ? `${Math.floor(bytes / 1024)} KB` : `${bytes} bytes`;
}
