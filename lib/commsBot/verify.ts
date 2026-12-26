import { createPublicKey, verify, type KeyObject } from 'node:crypto';

/**
 * An interaction's signature (Discord, "Receiving and responding"): ed25519 over the timestamp header's bytes followed by the RAW body,
 * checked before anything in the body is parsed or trusted, with that org's own `verify_key`. Node's crypto, no package.
 *
 * Never throws: every malformed input is a failed check, because Discord probes this route with bad signatures on purpose and removes the
 * URL if one is not answered with a 401.
 */

/** A signature older or newer than this is a failed check, so a captured request cannot be sent again later. */
export const INTERACTION_WINDOW_MS = 5 * 60_000;

/**
 * The route's limiter (lib/commsBot/doorLimit.ts), counting refusals only, per address and door: what an outsider can produce. High enough that a few of
 * Discord's own addresses, in flight together on a busy night, never meet it (express-rate-limit counts a request while it is in flight). A verify costs
 * well under a millisecond.
 */
export const DISCORD_INTERACTION_WINDOW_MS = 60_000;
export const DISCORD_INTERACTION_MAX = 120;

const HEX_KEY = /^[0-9a-f]{64}$/;
const HEX_SIGNATURE = /^[0-9a-f]{128}$/;
const SECONDS = /^[0-9]{1,12}$/;
/** The fixed DER header of an ed25519 public key: node:crypto reads a raw 32-byte key only inside this wrapper (RFC 8410). */
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function keyOf(publicKeyHex: string): KeyObject {
    return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(publicKeyHex, 'hex')]), format: 'der', type: 'spki' });
}

export interface InteractionSignature {
    /** The org's key: lowercase hex, 64 characters, as comms_discord_links holds it. */
    publicKey: string;
    /** The X-Signature-Ed25519 header. */
    signature: unknown;
    /** The X-Signature-Timestamp header: seconds since the epoch. */
    timestamp: unknown;
    /** The body exactly as it arrived. */
    rawBody: unknown;
    nowMs: number;
}

export function verifyInteractionSignature({ publicKey, signature, timestamp, rawBody, nowMs }: InteractionSignature): boolean {
    if (!Buffer.isBuffer(rawBody)) return false;
    if (typeof signature !== 'string' || !HEX_SIGNATURE.test(signature)) return false;
    if (typeof timestamp !== 'string' || !SECONDS.test(timestamp)) return false;
    if (!HEX_KEY.test(publicKey)) return false;
    if (Math.abs(nowMs - Number(timestamp) * 1000) > INTERACTION_WINDOW_MS) return false;
    try {
        return verify(null, Buffer.concat([Buffer.from(timestamp, 'utf8'), rawBody]), keyOf(publicKey), Buffer.from(signature, 'hex'));
    } catch {
        return false;
    }
}
