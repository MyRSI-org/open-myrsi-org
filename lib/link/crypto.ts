// The pairing handshake. Every byte here is what 15.x sends and expects, so a partner on an older version pairs with us.
import { createHash, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, timingSafeEqual, type KeyObject } from 'node:crypto';

/** Both sides must feed the two codes in the same order, whoever typed which. */
export const inOrder = (a: string, b: string): [string, string] => (a <= b ? [a, b] : [b, a]);

const bytes = (s: string): Buffer => Buffer.from(s, 'utf8');
const hkdf = (key: Buffer, salt: Buffer, info: string, length: number): Buffer => Buffer.from(hkdfSync('sha256', key, salt, bytes(info), length));

/** What the two one-time codes give both sides. */
export function sharedSecret(ourCode: string, theirCode: string): Buffer {
    const [first, second] = inOrder(ourCode.trim(), theirCode.trim());
    return hkdf(bytes(`${first}\0${second}`), bytes('alliance-pair-salt-v1'), 'alliance-pair-v1', 32);
}

export function freshPair(): { pub: string; privateKey: KeyObject } {
    const { publicKey, privateKey } = generateKeyPairSync('x25519');
    return { pub: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), privateKey };
}

export function agree(privateKey: KeyObject, theirPub: string): Buffer {
    return diffieHellman({ privateKey, publicKey: createPublicKey({ key: Buffer.from(theirPub, 'base64'), format: 'der', type: 'spki' }) });
}

export const masterOf = (agreed: Buffer, secret: Buffer): Buffer => hkdf(agreed, secret, 'alliance-master-v1', 32);

/** One key for each direction, named by who started the handshake. */
export function directionKeys(master: Buffer): { fromStarter: string; toStarter: string } {
    const key = (info: string): string => `ak_${hkdf(master, Buffer.alloc(0), info, 24).toString('base64url')}`;
    return { fromStarter: key('alliance-dir:init->resp'), toStarter: key('alliance-dir:resp->init') };
}

const mac = (secret: Buffer, ...parts: string[]): Buffer => createHmac('sha256', secret).update(parts.join('\0')).digest();

/** The starter knows both codes. */
export const starterProof = (secret: Buffer, pub: string, nonce: string): Buffer => mac(secret, 'alliance-init-v1', pub, nonce);

/** The answering side knows them too, and nobody changed either half on the way. */
export const answerProof = (secret: Buffer, pub: string, nonce: string, answerPub: string, answerNonce: string): Buffer =>
    mac(secret, 'alliance-resp-v1', pub, nonce, answerPub, answerNonce);

/** A code this edition made. One of 15.x never looks like it, and since people hand codes over themselves, no server on the way can hide which it is. */
export const freshCode = (): string => `v16_${randomBytes(20).toString('base64url')}`;
export const isOurKind = (code: string): boolean => /^v16_[\w-]{27}$/.test(code);

/**
 * The nonce of a call of ours says who starts it (by the code of theirs) and which address it is meant for, to whoever holds both
 * codes. The starter's proof covers it, so neither can be taken off, and a 15.x server takes any nonce.
 */
const NONCE_PART = 16;
type NonceMark = 'starter' | 'called';
const nonceMark = (secret: Buffer, salt: Buffer, mark: NonceMark, value: string): Buffer => mac(secret, `alliance-${mark}-v16`, salt.toString('base64'), value).subarray(0, NONCE_PART);
export function callNonce(secret: Buffer, starterCode: string, called: string): string {
    const salt = randomBytes(NONCE_PART);
    return Buffer.concat([salt, nonceMark(secret, salt, 'starter', starterCode), nonceMark(secret, salt, 'called', called)]).toString('base64');
}
export function nonceSays(secret: Buffer, nonce: string, mark: NonceMark, value: string): boolean {
    const raw = Buffer.from(nonce, 'base64');
    const from = mark === 'starter' ? NONCE_PART : 2 * NONCE_PART;
    return raw.length === 3 * NONCE_PART && sameBytes(raw.subarray(from, from + NONCE_PART), nonceMark(secret, raw.subarray(0, NONCE_PART), mark, value));
}

export const sameBytes = (a: Buffer, b: Buffer): boolean => a.length === b.length && timingSafeEqual(a, b);

/** How a partner's key to us is kept: never the key. */
export const keyMark = (key: string): string => createHash('sha256').update(key).digest('hex');
