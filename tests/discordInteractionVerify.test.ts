// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { INTERACTION_WINDOW_MS, verifyInteractionSignature } from '../lib/commsBot/verify';
import { botTestKey, signatureOver, signedBody } from './helpers/discordInteraction';

// =============================================================================
// An interaction's signature, with a real ed25519 keypair: the check Discord asks of us and probes on purpose. Everything else on the route
// stands on this one answer.
//
// Mutation-proved: the check answering true, the window removed, the timestamp left out of the signed bytes, the body read as text and re-encoded.
// =============================================================================

const NOW = 1_800_000_000_000;
const key = botTestKey();
const stranger = botTestKey();
const BODY = '{"type":1,"id":"1"}';

const check = (over: Partial<Parameters<typeof verifyInteractionSignature>[0]> = {}) => {
    const s = signedBody(key, BODY, NOW);
    return verifyInteractionSignature({
        publicKey: key.publicKey,
        signature: s.headers['x-signature-ed25519'],
        timestamp: s.headers['x-signature-timestamp'],
        rawBody: s.raw,
        nowMs: NOW,
        ...over,
    });
};

describe('verifyInteractionSignature', () => {
    it('a good signature over these bytes passes', () => {
        expect(check()).toBe(true);
    });

    it('another signature fails', () => {
        const other = signedBody(key, '{"type":2}', NOW).headers['x-signature-ed25519'];
        expect(check({ signature: other })).toBe(false);
    });

    it('one altered byte of the body fails', () => {
        expect(check({ rawBody: Buffer.from(BODY.replace('"1"', '"2"')) })).toBe(false);
    });

    it('the same JSON with other bytes fails: the signature covers the bytes, never what they parse to', () => {
        const spaced = Buffer.from(JSON.stringify(JSON.parse(BODY), null, 1));
        expect(check({ rawBody: spaced })).toBe(false);
    });

    it("another org's key fails", () => {
        expect(check({ publicKey: stranger.publicKey })).toBe(false);
    });

    it("a stranger's signature under our key fails", () => {
        const s = signedBody(stranger, BODY, NOW);
        expect(check({ signature: s.headers['x-signature-ed25519'] })).toBe(false);
    });

    it('a timestamp moved after signing fails: it is part of what is signed', () => {
        const later = String(Math.floor(NOW / 1000) + 1);
        expect(check({ timestamp: later })).toBe(false);
    });

    it('a stale signature, correctly signed, fails past 5 minutes, and passes on the edge', () => {
        const just = NOW - INTERACTION_WINDOW_MS;
        const past = NOW - INTERACTION_WINDOW_MS - 1000;
        const at = (ms: number) => {
            const s = signedBody(key, BODY, ms);
            return check({ signature: s.headers['x-signature-ed25519'], timestamp: s.headers['x-signature-timestamp'] });
        };
        expect(at(just)).toBe(true);
        expect(at(past)).toBe(false);
    });

    it('a time ahead of ours past 5 minutes fails too', () => {
        const ahead = NOW + INTERACTION_WINDOW_MS + 1000;
        const s = signedBody(key, BODY, ahead);
        expect(check({ signature: s.headers['x-signature-ed25519'], timestamp: s.headers['x-signature-timestamp'] })).toBe(false);
    });

    it('every malformed input is a failed check and never a throw', () => {
        const good = signatureOver(key, String(Math.floor(NOW / 1000)), Buffer.from(BODY));
        const bad: Array<Partial<Parameters<typeof verifyInteractionSignature>[0]>> = [
            { signature: undefined }, { signature: '' }, { signature: 'zz'.repeat(64) }, { signature: good.slice(2) }, { signature: [good] },
            { timestamp: undefined }, { timestamp: '' }, { timestamp: 'now' }, { timestamp: '1'.repeat(13) }, { timestamp: ['1'] },
            { publicKey: '' }, { publicKey: 'not-hex' }, { publicKey: 'A'.repeat(64) }, { publicKey: 'a'.repeat(63) },
            { rawBody: undefined }, { rawBody: BODY }, { rawBody: {} },
        ];
        for (const over of bad) expect(check(over), JSON.stringify(over)).toBe(false);
    });

    it('a key that is well formed but no point on the curve fails, not throws', () => {
        expect(check({ publicKey: 'f'.repeat(64) })).toBe(false);
    });
});
