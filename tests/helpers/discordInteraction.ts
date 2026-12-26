import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

// A real ed25519 keypair and Discord's signature, so the bot's suites run the real check over real bytes.

export interface BotTestKey {
    /** Lowercase hex, as Discord's verify_key is and comms_discord_links holds it. */
    publicKey: string;
    privateKey: KeyObject;
}

export function botTestKey(): BotTestKey {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    return { publicKey: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex'), privateKey };
}

export function signatureOver(key: BotTestKey, timestamp: string, raw: Buffer): string {
    return sign(null, Buffer.concat([Buffer.from(timestamp, 'utf8'), raw]), key.privateKey).toString('hex');
}

/** The body as bytes and the two headers Discord sends with it. */
export function signedBody(key: BotTestKey, body: string | Buffer, atMs: number = Date.now()) {
    const raw = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
    const timestamp = String(Math.floor(atMs / 1000));
    return {
        raw,
        headers: {
            'content-type': 'application/json',
            'x-signature-ed25519': signatureOver(key, timestamp, raw),
            'x-signature-timestamp': timestamp,
        },
    };
}

export const BOT_ORG = '11111111-1111-4111-8111-111111111111';
export const BOT_APP = '100000000000000001';
export const BOT_GUILD = '200000000000000002';
export const BOT_MEMBER_DISCORD = '300000000000000003';
export const BOT_TOKEN = 'interaction-token-that-must-never-be-logged';

/** A slash command from a member of the linked guild, each fresh id its own interaction. */
export function commandBody(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        id: String(400000000000000000n + BigInt(nextInteraction())),
        type: 2,
        application_id: BOT_APP,
        guild_id: BOT_GUILD,
        token: BOT_TOKEN,
        member: { user: { id: BOT_MEMBER_DISCORD } },
        data: { name: 'test' },
        ...over,
    };
}

let interactionCounter = 0;
const nextInteraction = (): number => ++interactionCounter;
