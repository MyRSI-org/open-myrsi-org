// The exchange's hashing and signature check, beside its import-free shared file (lib/allyLink.ts). The keys, ids and signatures are the
// link's own (lib/selfHostLinkCheck.ts). Never throws: what does not pass is false.

import { createPublicKey, verify } from 'node:crypto';
import { allyShareText, allySignedText, type AllyShare, type AllySignedParts } from './allyLink.js';
import { LINK_SPKI_PREFIX_HEX, isLinkHex, isLinkSignature } from './selfHostLink.js';
import { linkSha256 } from './selfHostLinkCheck.js';

export function allySignatureHolds(publicKeyHex: string, signatureHex: string, parts: AllySignedParts): boolean {
    if (!isLinkHex(publicKeyHex) || !isLinkSignature(signatureHex)) return false;
    try {
        const key = createPublicKey({ key: Buffer.concat([Buffer.from(LINK_SPKI_PREFIX_HEX, 'hex'), Buffer.from(publicKeyHex, 'hex')]), format: 'der', type: 'spki' });
        return verify(null, Buffer.from(allySignedText(parts), 'utf8'), key, Buffer.from(signatureHex, 'hex'));
    } catch {
        return false;
    }
}

export const shareHash = (share: AllyShare): string => linkSha256(allyShareText(share));
