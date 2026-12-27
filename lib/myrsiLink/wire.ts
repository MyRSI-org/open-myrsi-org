// The one way out to myrsi.org: whether it is switched on, where it goes, this server's own address and pair of keys, and one signed
// message with its answer. Nothing here reads the database.
import { createPrivateKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import {
    LINK_CODES, LINK_EMPTY_BODY, LINK_HEADERS, LINK_LIMITS, LINK_PATHS, linkOrigin, linkSignedText, readLinkAnswer, type LinkAct, type LinkAnswer,
} from '../selfHostLink.js';
import { linkServerId, linkSha256 } from '../selfHostLinkCheck.js';
import { safeShardFetch } from '../ssrfGuard.js';

/** Nothing is sent, nothing runs and nothing is answered unless the server's own settings say so. */
export const linkIsOn = (): boolean => (process.env.MYRSI_LINK ?? '').trim().toLowerCase() === 'on';

const MYRSI = { origin: 'https://myrsi.org', domain: 'myrsi.org' } as const;
interface Target { origin: string; domain: string }

/** myrsi.org, always. A developer's own server may stand in for it, never in production. */
function target(): Target {
    const other = process.env.NODE_ENV === 'production' ? undefined : process.env.MYRSI_LINK_TO?.trim();
    if (!other) return MYRSI;
    const at = new URL(other);
    return { origin: at.origin, domain: /^(?:localhost|127\.0\.0\.1)$/.test(at.hostname) ? MYRSI.domain : at.hostname };
}

/** This server's address as myrsi.org knows it: APP_URL alone, never one saved in the database. Null when it cannot be connected. */
export const ownAddress = (): string | null => linkOrigin((process.env.APP_URL ?? '').trim(), target().domain);

// ── The keys ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface Pair { key: KeyObject; publicKey: string; id: string }

function pairOf(key: KeyObject): Pair {
    const { x } = key.export({ format: 'jwk' });
    if (key.asymmetricKeyType !== 'ed25519' || typeof x !== 'string') throw new Error('not a key of ours');
    const publicKey = Buffer.from(x, 'base64url').toString('hex');
    return { key, publicKey, id: linkServerId(publicKey) };
}
/** A pair from its private half as it is saved. Throws on anything else. */
export const openPair = (saved: string): Pair => pairOf(createPrivateKey({ key: Buffer.from(saved, 'base64'), format: 'der', type: 'pkcs8' }));
export function newPair(): { pair: Pair; save: string } {
    const { privateKey } = generateKeyPairSync('ed25519');
    return { pair: pairOf(privateKey), save: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64') };
}

// ── One message ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Quiet on the line, and in all: a connect waits while myrsi.org looks at this server. */
const IDLE_MS = 15_000;
const TOTAL_MS = 25_000;

async function post(url: string, headers: Record<string, string>, body: string, maxBytes: number): Promise<{ status: number; body: string }> {
    if (url.startsWith('https:')) {
        return safeShardFetch(url, { method: 'POST', headers, body: body || undefined, timeoutMs: IDLE_MS, deadlineMs: TOTAL_MS, maxBytes });
    }
    // A developer's own machine only: target() gives no such address in production. fetch sets the length itself.
    const { 'content-length': _length, ...rest } = headers;
    const res = await fetch(url, { method: 'POST', headers: rest, body: body || undefined, redirect: 'error', signal: AbortSignal.timeout(TOTAL_MS) });
    const text = await res.text();
    if (text.length > maxBytes) throw new Error('The answer is too large.');
    return { status: res.status, body: text };
}

/** One signed POST to myrsi.org: the status and the JSON that came back, or null for no line and for anything that is not JSON. */
export async function signedPost({ path, pair, time, body, maxBytes, signed }: { path: string; pair: Pair; time: number; body: string; maxBytes: number; signed: (baseDomain: string, bodySha256: string) => string }): Promise<{ status: number; json: unknown } | null> {
    const to = target();
    const bodySha256 = body === '' ? LINK_EMPTY_BODY : linkSha256(body);
    const headers: Record<string, string> = {
        accept: 'application/json',
        'content-length': String(Buffer.byteLength(body)),
        ...(body === '' ? {} : { 'content-type': 'application/json' }),
        [LINK_HEADERS.id]: pair.id,
        [LINK_HEADERS.time]: String(time),
        [LINK_HEADERS.body]: bodySha256,
        [LINK_HEADERS.signature]: sign(null, Buffer.from(signed(to.domain, bodySha256), 'utf8'), pair.key).toString('hex'),
    };
    try {
        const got = await post(`${to.origin}${path}`, headers, body, maxBytes);
        return { status: got.status, json: JSON.parse(got.body) as unknown };
    } catch {
        return null;
    }
}

/** Their answer, or null for everything that is not one: no line, a page, a proxy's words, a status that does not go with it. */
export async function say(act: LinkAct, pair: Pair, time: number, body = ''): Promise<LinkAnswer | null> {
    const got = await signedPost({ path: LINK_PATHS[act], pair, time, body, maxBytes: LINK_LIMITS.answerBytes, signed: (baseDomain, bodySha256) => linkSignedText({ act, baseDomain, id: pair.id, time, bodySha256 }) });
    const answer = got && readLinkAnswer(got.json);
    return answer && got.status === (answer.ok ? 200 : LINK_CODES[answer.code]) ? answer : null;
}
