// Copies the uploaded pictures from one Supabase project to another, for a database that was put back into a new project: a backup
// holds what is written about a picture and never the picture. Nothing is taken from the old project, and it is safe to run again.
// `npm run pictures:copy`, with SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY of the new project and OLD_SUPABASE_URL and
// OLD_SUPABASE_SERVICE_ROLE_KEY of the old one.
import { createClient } from '@supabase/supabase-js';

const stop = (words) => { console.error(words); process.exit(1); };
const need = (name) => process.env[name]?.trim() || stop(`${name} is not set.`);
const from = [need('OLD_SUPABASE_URL').replace(/\/+$/, ''), need('OLD_SUPABASE_SERVICE_ROLE_KEY')];
const to = [need('SUPABASE_URL').replace(/\/+$/, ''), need('SUPABASE_SERVICE_ROLE_KEY')];
if (from[0].toLowerCase() === to[0].toLowerCase()) stop('OLD_SUPABASE_URL and SUPABASE_URL are the same project.');
const open = ([url, key]) => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }).storage;
const old = open(from);
const now = open(to);

const BUCKETS = [['org-public-media', true], ['org-media', false]];
const PAGE = 1000;

/** Every file under a folder. A folder comes back without an id. */
async function* files(bucket, folder) {
    for (let offset = 0; ; offset += PAGE) {
        const { data, error } = await old.from(bucket).list(folder, { limit: PAGE, offset, sortBy: { column: 'name', order: 'asc' } });
        if (error) stop(`The old project's list of "${bucket}" could not be read: ${error.message}`);
        for (const entry of data) {
            const path = folder ? `${folder}/${entry.name}` : entry.name;
            if (entry.id === null) yield* files(bucket, path);
            else yield { path, about: entry.metadata };
        }
        if (data.length < PAGE) return;
    }
}

let copied = 0;
let failed = 0;
for (const [bucket, isPublic] of BUCKETS) {
    if ((await now.getBucket(bucket)).error) {
        const { error } = await now.createBucket(bucket, { public: isPublic, fileSizeLimit: 10_485_760, allowedMimeTypes: ['image/webp'] });
        if (error) stop(`The bucket "${bucket}" could not be made in the new project: ${error.message}`);
    }
    for await (const { path, about } of files(bucket, '')) {
        const got = await old.from(bucket).download(path);
        const put = got.error ?? (await now.from(bucket).upload(path, await got.data.arrayBuffer(), {
            upsert: true, contentType: about?.mimetype ?? 'image/webp', cacheControl: /\d+/.exec(about?.cacheControl ?? '')?.[0] ?? '3600',
        })).error;
        if (put) { failed += 1; console.error(`Not copied: ${bucket}/${path}: ${put.message}`); } else copied += 1;
    }
}
console.log(`${copied} pictures copied.`);
if (failed > 0) stop(`${failed} could not be copied. Run it again: it starts over and does no harm.`);
