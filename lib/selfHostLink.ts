// The self-hosted link's one shared file: what a self-hosted server and myrsi.org both hold to be true of a message. The signed
// text, the header names, the limits, the address, the cleaning of a card, and the shapes of a body and an answer. Both editions
// carry this file unchanged, so a message built by one passes the other. IMPORTS NOTHING, on purpose: hashing and signing stay
// with each caller, and tests/selfHostLink.test.ts pins fixed values both must meet.

/** The first line of every signed text, and the mark every answer of ours carries. A part 2 message would name another. */
export const LINK_PROTOCOL = 'myrsi-link-list-v1';
/** The message version this file reads and writes. */
export const LINK_VERSION = 1;

/** Where a server sends to, on the platform's apex and nowhere else. All three are POST. */
export const LINK_PATHS = { state: '/api/link', connect: '/api/link/connect', leave: '/api/link/leave' } as const;
export type LinkAct = keyof typeof LINK_PATHS;
/** What a server answers at its own address while its connect is in flight: its id, as text, and nothing else. */
export const LINK_PROOF_PATH = '/api/myrsi-link';

/** Request headers, in lower case. */
export const LINK_HEADERS = {
    id: 'x-myrsi-link-id',
    time: 'x-myrsi-link-time',
    body: 'x-myrsi-link-body',
    signature: 'x-myrsi-link-signature',
} as const;

export const LINK_LIMITS = {
    /** How often a server sends its state. */
    everyMs: 8 * 60 * 60_000,
    /** The most its clock may differ from the platform's. */
    clockMs: 5 * 60_000,
    /** The least time between two states. A leave never waits. */
    gapMs: 60_000,
    stateBytes: 32 * 1024,
    connectBytes: 1024,
    answerBytes: 4 * 1024,
    /** The proof call: all of it, and its answer. */
    proofMs: 5_000,
    proofBytes: 1024,
    nameChars: 80,
    descriptionChars: 300,
    focusAreas: 3,
    focusChars: 40,
    /** The picture inside the message: one still WebP of this side at most, and this many bytes. */
    pictureSide: 128,
    pictureBytes: 16 * 1024,
    /** The most members one server counts for. */
    members: 2_000,
} as const;

/** SHA-256 of nothing: a leave carries no body, and says so with this. */
export const LINK_EMPTY_BODY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
/** The fixed DER header an ed25519 public key wears before node:crypto reads its 32 bytes (RFC 8410). */
export const LINK_SPKI_PREFIX_HEX = '302a300506032b6570032100';

const HEX_32 = /^[0-9a-f]{64}$/;
const HEX_64 = /^[0-9a-f]{128}$/;
const MILLIS = /^[1-9][0-9]{12}$/;

/** A public key, a server id or a SHA-256: 64 lower-case hex characters. */
export const isLinkHex = (v: unknown): v is string => typeof v === 'string' && HEX_32.test(v);
export const isLinkSignature = (v: unknown): v is string => typeof v === 'string' && HEX_64.test(v);
/** A message's time as it travels: milliseconds since 1970, 13 digits. Null for anything else. */
export const linkTimeOf = (v: unknown): number | null => (typeof v === 'string' && MILLIS.test(v) ? Number(v) : null);

export interface LinkSignedParts {
    act: LinkAct;
    /** The platform's configured base domain, never a Host header. */
    baseDomain: string;
    id: string;
    time: number;
    bodySha256: string;
}

/** Exactly what is signed, as UTF-8 text with no newline at the end. */
export function linkSignedText({ act, baseDomain, id, time, bodySha256 }: LinkSignedParts): string {
    return [LINK_PROTOCOL, 'POST', LINK_PATHS[act], baseDomain, id, String(time), bodySha256].join('\n');
}

// ── The address ──────────────────────────────────────────────────────────────────────────────────────────────────────

const HOST_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
/** At least two labels, and the last starts with a letter: no single name and no IP address, however it is spelt. */
const ORIGIN = new RegExp(`^https://((?:${HOST_LABEL}\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?)/?$`);

/**
 * A server's address as both editions write it: `https://` and the host in lower case. One slash at the end is dropped. Null
 * with a port, a path, a user, an IP address, a dot at the end or a letter outside ASCII, and for the platform's own domain.
 */
export function linkOrigin(raw: unknown, baseDomain: string): string | null {
    if (typeof raw !== 'string' || raw.length > 300) return null;
    const host = ORIGIN.exec(raw.replace(/[A-Z]/g, (c) => c.toLowerCase()))?.[1];
    if (!host || host.length > 253) return null;
    const own = baseDomain.toLowerCase();
    return own !== '' && (host === own || host.endsWith(`.${own}`)) ? null : `https://${host}`;
}

// ── The words ────────────────────────────────────────────────────────────────────────────────────────────────────────

const SPACE = /[\s\p{Z}]/u;
/** Controls, formats, lone surrogates, private use, the program's own code points and everything drawn as nothing. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Noncharacter_Code_Point}\p{Default_Ignorable_Code_Point}\u2800\uFFFC\u{1D159}]/u;
const MARK = /\p{M}/u;
const PICTURE = /\p{Extended_Pictographic}/u;
const PICTURE_END = /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\uFE0F/u;
/** Scripts whose letters change shape by what they join: a joiner between two of them is spelling. */
const JOINING = new RegExp(`[${[
    'Arabic', 'Syriac', 'Mongolian', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil', 'Telugu', 'Kannada', 'Malayalam',
    'Sinhala', 'Khmer', 'Myanmar', 'Tibetan',
].map((s) => `\\p{Script_Extensions=${s}}`).join('')}]`, 'u');
/** The most marks one letter may carry: any language needs fewer, and a tall stack draws over the lines around it. */
const MARKS_MAX = 4;

/**
 * One line of words for a public card: what is stored is what a reader sees. Controls, direction overrides and characters that
 * draw nothing go, but a joiner a script or an emoji needs; white space is one space; the cut never splits a character.
 */
export function cleanLinkText(raw: unknown, max: number): string {
    if (typeof raw !== 'string') return '';
    const chars = Array.from(raw.slice(0, max * 8).normalize('NFC'));
    let kept = '';
    let last = '';
    let marks = 0;
    chars.forEach((ch, i) => {
        const next = chars[i + 1] ?? '';
        if (ch !== '\uFEFF' && SPACE.test(ch)) {
            if (last !== ' ' && kept !== '') { kept += ' '; last = ' '; }
            marks = 0;
            return;
        }
        if (ch === '\uFE0F') {
            if (!PICTURE.test(last)) return;
        } else if (ch === '\u200D' || ch === '\u200C') {
            const picture = ch === '\u200D' && PICTURE_END.test(last) && PICTURE.test(next);
            if (!picture && !(JOINING.test(last) && JOINING.test(next))) return;
        } else if (UNSEEN.test(ch)) {
            return;
        } else if (MARK.test(ch)) {
            marks += 1;
            if (marks > MARKS_MAX) return;
        } else {
            marks = 0;
        }
        kept += ch;
        last = ch;
    });
    let out = '';
    for (const ch of kept.normalize('NFC')) {
        if (out.length + ch.length > max) break;
        out += ch;
    }
    out = out.replace(/(?:\u200C|\u200D| )+$/u, '');
    return /[\p{L}\p{N}\p{P}\p{S}]/u.test(out) ? out : '';
}

// ── The card ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const LINK_RECRUITMENT = ['Open', 'Selective', 'Closed'] as const;
export type LinkRecruitment = (typeof LINK_RECRUITMENT)[number];

/** What a server says of itself. Links travel as an id and a code, never as an address. */
export interface LinkListing {
    name: string;
    description: string | null;
    focusAreas: string[];
    recruitment: LinkRecruitment | null;
    /** An RSI organisation id: up to 10 capitals and digits. */
    rsiOrgId: string | null;
    /** The code of a Discord invite. */
    discordInvite: string | null;
    /** A still WebP, base64. */
    picture: string | null;
}

const LISTING_KEYS = ['name', 'description', 'focusAreas', 'recruitment', 'rsiOrgId', 'discordInvite', 'picture'] as const;
const FOCUS_REFUSED = /[,{}"\\]/;
const RSI_ORG_ID = /^[A-Z0-9]{1,10}$/;
const DISCORD_INVITE = /^[A-Za-z0-9-]{2,32}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})+(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
/** Base64 of LINK_LIMITS.pictureBytes. */
export const LINK_PICTURE_CHARS = Math.ceil(LINK_LIMITS.pictureBytes / 3) * 4;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function cleanFocusAreas(raw: unknown): string[] {
    const out: string[] = [];
    for (const one of Array.isArray(raw) ? raw.slice(0, 20) : []) {
        const area = cleanLinkText(one, LINK_LIMITS.focusChars);
        if (area && !FOCUS_REFUSED.test(area) && !out.includes(area)) out.push(area);
    }
    return out.slice(0, LINK_LIMITS.focusAreas);
}

/**
 * A card as both editions hold it. A field that does not pass is left out; with no name there is no card (null). The server
 * cleans before it sends and the platform cleans again, so what a preview shows is what would be read.
 */
export function cleanLinkListing(raw: unknown): LinkListing | null {
    if (!isRecord(raw)) return null;
    const name = cleanLinkText(raw.name, LINK_LIMITS.nameChars);
    if (!name) return null;
    const { recruitment, rsiOrgId, discordInvite, picture } = raw;
    return {
        name,
        description: cleanLinkText(raw.description, LINK_LIMITS.descriptionChars) || null,
        focusAreas: cleanFocusAreas(raw.focusAreas),
        recruitment: LINK_RECRUITMENT.find((r) => r === recruitment) ?? null,
        rsiOrgId: typeof rsiOrgId === 'string' && RSI_ORG_ID.test(rsiOrgId) ? rsiOrgId : null,
        discordInvite: typeof discordInvite === 'string' && DISCORD_INVITE.test(discordInvite) ? discordInvite : null,
        picture: typeof picture === 'string' && picture.length <= LINK_PICTURE_CHARS && BASE64.test(picture) ? picture : null,
    };
}

// ── The bodies ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The whole of what a server says, every time. What is not in it is deleted on the platform. */
export interface LinkState {
    v: typeof LINK_VERSION;
    /** Its members, or null while that switch is off. */
    members: number | null;
    /** Shown on the platform's public list of orgs. */
    orgs: boolean;
    /** Shown to orgs on the platform that look for allies. */
    directory: boolean;
    listing: LinkListing | null;
}

export interface LinkConnect { v: typeof LINK_VERSION; code: string; publicKey: string; address: string }

const STATE_KEYS = ['v', 'members', 'orgs', 'directory', 'listing'] as const;
const CONNECT_KEYS = ['v', 'code', 'publicKey', 'address'] as const;
const hasOnly = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
/** 32 random bytes, in base64url. */
const CODE = /^[A-Za-z0-9_-]{43}$/;
export const isLinkCode = (v: unknown): v is string => typeof v === 'string' && CODE.test(v);

/** A body this file cannot take: its version is another one, or it is not the shape. */
export type LinkBodyRefusal = 'update' | 'shape';

function versionOf(body: unknown): LinkBodyRefusal | null {
    if (!isRecord(body) || typeof body.v !== 'number') return 'shape';
    return body.v === LINK_VERSION ? null : 'update';
}

/** A state from a parsed body: exactly these keys. A field of the card that does not pass is dropped, never the message. */
export function readLinkState(body: unknown): LinkState | LinkBodyRefusal {
    const refused = versionOf(body);
    if (refused || !isRecord(body)) return refused ?? 'shape';
    const { members, orgs, directory, listing } = body;
    if (!hasOnly(body, STATE_KEYS) || typeof orgs !== 'boolean' || typeof directory !== 'boolean') return 'shape';
    if (members !== null && !(typeof members === 'number' && Number.isSafeInteger(members) && members >= 0)) return 'shape';
    if (listing !== null && !(isRecord(listing) && hasOnly(listing, LISTING_KEYS))) return 'shape';
    return {
        v: LINK_VERSION,
        members: members === null ? null : Math.min(members, LINK_LIMITS.members),
        orgs,
        directory,
        // Shown nowhere: nothing of the card is kept.
        listing: orgs || directory ? cleanLinkListing(listing) : null,
    };
}

export function readLinkConnect(body: unknown): LinkConnect | LinkBodyRefusal {
    const refused = versionOf(body);
    if (refused || !isRecord(body)) return refused ?? 'shape';
    const { code, publicKey, address } = body;
    if (!hasOnly(body, CONNECT_KEYS) || typeof code !== 'string' || !isLinkHex(publicKey) || typeof address !== 'string') return 'shape';
    return { v: LINK_VERSION, code, publicKey, address };
}

// ── The answers ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Where a server's card stands: nothing sent, waiting to be read, shown, or refused for one of LINK_REFUSED_FOR. */
export const LINK_CARD_STATES = ['none', 'waiting', 'shown', 'refused'] as const;
export type LinkCardState = (typeof LINK_CARD_STATES)[number];
export const LINK_REFUSED_FOR = ['name', 'text', 'link', 'picture'] as const;
export type LinkRefusedFor = (typeof LINK_REFUSED_FOR)[number];

/** Every refusal, with the status it is sent under. `unknown` alone is a 403: an unknown server and a bad signature read alike. */
export const LINK_CODES = {
    unknown: 403, clock: 400, slow_down: 429, closed: 503, update: 400, shape: 400, too_large: 413, try_again: 503,
    code: 422, address: 422, not_reached: 422, other_server: 422, full: 422, busy: 409,
} as const;
export type LinkCode = keyof typeof LINK_CODES;

export type LinkAnswer =
    | { link: typeof LINK_PROTOCOL; ok: true; card?: LinkCardState; reason?: LinkRefusedFor; account?: string | null }
    | { link: typeof LINK_PROTOCOL; ok: false; code: LinkCode };

/** The unique Discord name an account is known by: null for anything this set does not hold. */
export function linkAccountName(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const name = raw.replace(/#0+$/, '').toLowerCase();
    return /^[a-z0-9._]{2,32}$/.test(name) ? name : null;
}

/** An answer of ours, from parsed JSON; null for anything else (a page, a proxy's words, another service). Unknown keys are ignored. */
export function readLinkAnswer(raw: unknown): LinkAnswer | null {
    if (!isRecord(raw) || raw.link !== LINK_PROTOCOL) return null;
    if (raw.ok === false) {
        const code = raw.code;
        return typeof code === 'string' && Object.prototype.hasOwnProperty.call(LINK_CODES, code)
            ? { link: LINK_PROTOCOL, ok: false, code: code as LinkCode } : null;
    }
    if (raw.ok !== true) return null;
    const card = LINK_CARD_STATES.find((s) => s === raw.card);
    const reason = LINK_REFUSED_FOR.find((r) => r === raw.reason);
    return {
        link: LINK_PROTOCOL, ok: true,
        ...(card ? { card } : {}),
        ...(card === 'refused' && reason ? { reason } : {}),
        ...(raw.account !== undefined ? { account: linkAccountName(raw.account) } : {}),
    };
}
