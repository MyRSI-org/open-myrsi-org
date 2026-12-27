// The self-hosted link's hashing and signature check, beside its import-free shared file (lib/selfHostLink.ts). An ed25519 key is
// wrapped as lib/commsBot/verify.ts wraps Discord's. Never throws: what does not pass is false.

import { createHash, createPublicKey, verify } from 'node:crypto';
import { LINK_SPKI_PREFIX_HEX, isLinkHex, isLinkSignature, linkSignedText, type LinkSignedParts } from './selfHostLink.js';

export const linkSha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

/** A server's id: the SHA-256 of its 32-byte public key. */
export const linkServerId = (publicKeyHex: string): string => linkSha256(Buffer.from(publicKeyHex, 'hex'));

export function linkSignatureHolds(publicKeyHex: string, signatureHex: string, parts: LinkSignedParts): boolean {
    if (!isLinkHex(publicKeyHex) || !isLinkSignature(signatureHex)) return false;
    try {
        const key = createPublicKey({ key: Buffer.concat([Buffer.from(LINK_SPKI_PREFIX_HEX, 'hex'), Buffer.from(publicKeyHex, 'hex')]), format: 'der', type: 'spki' });
        return verify(null, Buffer.from(linkSignedText(parts), 'utf8'), key, Buffer.from(signatureHex, 'hex'));
    } catch {
        return false;
    }
}
