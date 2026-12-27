// The pictures of a file. Each is checked and made anew like any upload as its part comes in, and waits in a folder of its own, as the
// rows wait in the database. The import copies them to where they belong before the first record is touched, under names only this server
// can work out: so a try that failed, or a server that was stopped, finds and removes exactly its own. Nothing here fetches an address.
import { createHmac } from 'node:crypto';
import { PICTURE_MAX_BYTES, PICTURE_NAME_RE } from '../exportSeal.js';
import { THE_ORG_ID } from '../installation.js';
import { log as baseLog } from '../log.js';
import { detectImageType, getOrgStorageBytes, isOrgMediaFeature, MAX_ORG_STORAGE_BYTES, ORG_MEDIA_FEATURES, ORG_PRIVATE_BUCKET, PLATFORM_MEDIA_PIXELS_WORDS, reencodeInTurn } from '../storage.js';
import { supabase } from '../supabaseServer.js';
import type { FilePicture } from './seal.js';

const log = baseLog.child({ module: 'orgImport.pictures' });
const SPACE = `org/${THE_ORG_ID}`;
/** One level below the org's space, like every upload: counted with the rest, and taken by the weekly clean-up if ever left behind. */
const WAITING = `${SPACE}/import`;
/** As many as an export carries (hosted's PICTURES_MAX). */
export const PICTURES_MAX = 2_000;
const AT_ONCE = 6;

export class PicturesFull extends Error {}
export class PicturesFailed extends Error {}
const codeOf = (e: unknown): unknown => (e as { statusCode?: unknown; status?: unknown } | null)?.statusCode ?? (e as { status?: unknown } | null)?.status ?? null;
const failed = (what: string, e: unknown): PicturesFailed => { log.warn(what, { code: codeOf(e) }); return new PicturesFailed(what); };

const waitingKey = (exportId: string, name: string): string => `${WAITING}/${exportId}.${name.replace('/', '.')}`;

/** Every waiting picture: its key, the export it came with, and the name the records know it by. */
async function waiting(): Promise<{ key: string; exportId: string; name: string }[]> {
    const out: { key: string; exportId: string; name: string }[] = [];
    for (let offset = 0; ; offset += 1_000) {
        const { data, error } = await supabase.storage.from(ORG_PRIVATE_BUCKET).list(WAITING, { limit: 1_000, offset });
        if (error) throw failed('the waiting pictures could not be listed', error);
        for (const f of data ?? []) {
            const [exportId, folder, ...rest] = f.name.split('.');
            const name = `${folder}/${rest.join('.')}`;
            out.push({ key: `${WAITING}/${f.name}`, exportId, name });
        }
        if ((data ?? []).length < 1_000) return out;
    }
}

/** How many pictures of a file are waiting here: what was damaged, or none at all, is not among them. */
export const waitingCount = async (exportId: string): Promise<number> => (await waiting()).filter((p) => p.exportId === exportId).length;

/** The room taken, as far as this process knows: asked of storage once for a file, then added to. */
let room: { exportId: string; used: number; count: number } | null = null;
async function roomFor(exportId: string, bytes: number): Promise<void> {
    const look = async () => ({ exportId, used: await getOrgStorageBytes(THE_ORG_ID), count: (await waiting()).length });
    const over = () => room === null || room.used + bytes > MAX_ORG_STORAGE_BYTES || room.count + 1 > PICTURES_MAX;
    try {
        if (room?.exportId !== exportId) room = await look();
        // A part that was sent twice is counted twice: looked at once more before saying no
        if (over()) room = await look();
    } catch (e) {
        room = null;
        throw e instanceof PicturesFailed ? e : failed('the room for pictures could not be read', e);
    }
    if (over()) { room = null; throw new PicturesFull(); }
}

/** The bytes as any upload is stored: a real picture, within the bounds, made anew. Null for one that is none. */
async function madeAnew(data: string): Promise<Buffer | null> {
    if (data.length > Math.ceil(PICTURE_MAX_BYTES / 3) * 4 + 4) return null;
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length === 0 || bytes.length > PICTURE_MAX_BYTES || detectImageType(bytes)?.contentType !== 'image/webp') return null;
    try {
        return await reencodeInTurn(THE_ORG_ID, bytes);
    } catch (e) {
        const words = e instanceof Error ? e.message : '';
        if (words === 'Unsupported or invalid image' || words === PLATFORM_MEDIA_PIXELS_WORDS) return null;
        throw failed('a picture could not be made anew', null);
    }
}

/** Puts the pictures of one part where they wait. One that is no picture is left out, and its place is empty after the import. */
export async function keepPictures(exportId: string, pictures: readonly FilePicture[]): Promise<{ kept: number; damaged: number }> {
    let kept = 0;
    for (const p of pictures) {
        const folder = p.name.slice(0, p.name.indexOf('/'));
        const bytes = PICTURE_NAME_RE.test(p.name) && isOrgMediaFeature(folder) && folder !== 'support' ? await madeAnew(p.data) : null;
        if (bytes === null) continue;
        await roomFor(exportId, bytes.length);
        const { error } = await supabase.storage.from(ORG_PRIVATE_BUCKET).upload(waitingKey(exportId, p.name), bytes, { contentType: 'image/webp', cacheControl: '31536000', upsert: true });
        if (error) throw failed('a picture could not be stored', error);
        if (room) { room.used += bytes.length; room.count += 1; }
        kept += 1;
    }
    return { kept, damaged: pictures.length - kept };
}

/** Where a picture will live: the same for the same file, and nobody without this server's key can tell. */
function homeOf(exportId: string, name: string): { bucket: string; key: string } | null {
    const at = name.indexOf('/'), folder = name.slice(0, at);
    if (!PICTURE_NAME_RE.test(name) || !isOrgMediaFeature(folder) || folder === 'support') return null;
    const h = createHmac('sha256', process.env.JWT_SECRET ?? '').update(`org import picture v1\n${exportId}\n${name}`).digest('hex');
    const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
    // A document keeps a picture by the member its name says, and members keep their numbers.
    const owner = /^(\d+-)[0-9a-f]{8}-/.exec(name.slice(at + 1))?.[1] ?? '';
    return { bucket: ORG_MEDIA_FEATURES[folder].bucket, key: `${SPACE}/${folder}/${owner}${id}.webp` };
}

async function each<T>(list: readonly T[], work: (x: T) => Promise<void>): Promise<void> {
    const todo = [...list];
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, todo.length) }, async () => { for (let x = todo.shift(); x !== undefined; x = todo.shift()) await work(x); }));
}

/** Copies the waiting pictures of a file to where they belong: each name, and what a record is to hold for it. All of them, or it throws. */
export async function placePictures(exportId: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    await each((await waiting()).filter((p) => p.exportId === exportId), async ({ key, name }) => {
        const home = homeOf(exportId, name);
        if (!home) return;
        const { error } = await supabase.storage.from(ORG_PRIVATE_BUCKET).copy(key, home.key, { destinationBucket: home.bucket });
        // There from a try that was cut off: the same picture under the same name
        if (error && !['409', 'Duplicate'].includes(String(codeOf(error)))) throw failed('a picture could not be copied', error);
        out[name] = home.bucket === ORG_PRIVATE_BUCKET ? home.key : supabase.storage.from(home.bucket).getPublicUrl(home.key).data.publicUrl;
    });
    return out;
}

async function remove(bucket: string, keys: readonly string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 500) {
        const { error } = await supabase.storage.from(bucket).remove(keys.slice(i, i + 500));
        if (error) throw failed('pictures could not be removed', error);
    }
}

/** Takes back what placePictures put anywhere, for a file whose records did not go in. */
export async function takeBackPictures(exportId: string): Promise<void> {
    const homes = (await waiting()).filter((p) => p.exportId === exportId).flatMap((p) => homeOf(exportId, p.name) ?? []);
    for (const bucket of new Set(homes.map((h) => h.bucket))) await remove(bucket, homes.filter((h) => h.bucket === bucket).map((h) => h.key));
}

/** Forgets the waiting pictures, but for those of the file that is still waiting. */
export async function forgetPictures(but: string | null = null): Promise<void> {
    if (room?.exportId !== but) room = null;
    await remove(ORG_PRIVATE_BUCKET, (await waiting()).filter((p) => p.exportId !== but).map((p) => p.key));
}
