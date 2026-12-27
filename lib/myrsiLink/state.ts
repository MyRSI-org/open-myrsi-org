// What this server says of itself to myrsi.org. The one builder: the card in the Admin console shows what it gives, and the very same
// bytes are sent. A read that fails throws, and then nothing is sent: half an answer would be taken for the whole.
import sharp from 'sharp';
import { aboutPlainOf, cleanTags, discordLinkOf, identityOf, rsiLinkOf } from '../brandIdentity.js';
import { rsiOrgIdOf } from '../alliances.js';
import { calculateMemberCount } from '../db/organizations.js';
import { ownsMediaKey, THE_ORG_ID } from '../installation.js';
import { LINK_LIMITS, LINK_VERSION, readLinkState, type LinkState } from '../selfHostLink.js';
import { ORG_MEDIA_MAX_PIXELS, ORG_PUBLIC_BUCKET, orgMediaKeyFromUrl } from '../storage.js';
import { supabase } from '../supabaseServer.js';
import type { Switches } from './store.js';

/** The code at the end of a Discord invite. A link to anything else on Discord is none. */
export function inviteCodeOf(raw: unknown): string | null {
    const link = discordLinkOf(raw);
    if (!link) return null;
    const { hostname, pathname } = new URL(link);
    const parts = pathname.split('/').filter(Boolean);
    if (/(?:^|\.)discord\.gg$/i.test(hostname)) return parts[0] ?? null;
    return parts[0] === 'invite' ? parts[1] ?? null : null;
}

// ── The picture ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The last picture made, by its file's name: a file is never written over, so the same name is the same picture. */
let made: { key: string; picture: string } | null = null;

async function small(file: Buffer): Promise<string | null> {
    for (const quality of [82, 60, 40, 20]) {
        // The first frame only, turned as the camera held it, with nothing of what else the file carried
        const out = await sharp(file, { failOn: 'error', limitInputPixels: ORG_MEDIA_MAX_PIXELS }).timeout({ seconds: 20 }).rotate()
            .resize(LINK_LIMITS.pictureSide, LINK_LIMITS.pictureSide, { fit: 'inside', withoutEnlargement: true }).webp({ quality }).toBuffer();
        if (out.length <= LINK_LIMITS.pictureBytes) return out.toString('base64');
    }
    return null;
}

/**
 * The logo, from this server's own stored file and nowhere else: an address on another server is never fetched. Null when there is none
 * of ours, it is gone, or it is no picture. A store that did not answer throws.
 */
async function pictureOf(iconUrl: string): Promise<string | null> {
    const ref = orgMediaKeyFromUrl(iconUrl);
    if (!ref || ref.bucket !== ORG_PUBLIC_BUCKET || !ownsMediaKey(THE_ORG_ID, ref.key)) return null;
    if (made?.key === ref.key) return made.picture;
    const { data, error } = await supabase.storage.from(ref.bucket).download(ref.key, {}, { signal: AbortSignal.timeout(15_000) });
    if (error) {
        const { status, statusCode } = error as { status?: unknown; statusCode?: unknown };
        if (status === 404 || String(statusCode) === '404') return null;
        throw new Error('the logo could not be read');
    }
    const picture = await small(Buffer.from(await data.arrayBuffer())).catch(() => null);
    if (picture !== null) made = { key: ref.key, picture };
    return picture;
}

// ── The whole message ──────────────────────────────────────────────────────────────────────────────────────────────────

async function listing(): Promise<Record<string, unknown>> {
    const { data, error } = await supabase.from('settings').select('key, value')
        .eq('organization_id', THE_ORG_ID).in('key', ['brandingConfig', 'publicPageConfig']).limit(2);
    if (error || !data) throw Object.assign(new Error('the branding could not be read'), { code: error?.code });
    const saved = new Map(data.map((r) => [r.key, r.value as unknown]));
    const org = identityOf(saved.get('brandingConfig'), saved.get('publicPageConfig'));
    return {
        name: org.name,
        description: aboutPlainOf(org.about),
        focusAreas: cleanTags(org.tags).tags,
        recruitment: org.recruiting,
        rsiOrgId: rsiOrgIdOf(rsiLinkOf(org.rsiUrl) ?? ''),
        discordInvite: inviteCodeOf(org.discordUrl),
        picture: await pictureOf(org.iconUrl),
    };
}

/** Exactly what goes out with these switches, read back the way myrsi.org reads it, and as the bytes that are sent. */
export async function buildState({ members, orgs, directory }: Switches): Promise<{ state: LinkState; body: string }> {
    const state = readLinkState({
        v: LINK_VERSION,
        // Counted now, without clients; the count beside the organisation may be old
        members: members ? await calculateMemberCount(THE_ORG_ID, true) : null,
        orgs, directory,
        listing: orgs || directory ? await listing() : null,
    });
    if (typeof state === 'string') throw new Error('the message for myrsi.org does not pass');
    const body = JSON.stringify(state);
    if (Buffer.byteLength(body) > LINK_LIMITS.stateBytes) throw new Error('the message for myrsi.org is too large');
    return { state, body };
}
