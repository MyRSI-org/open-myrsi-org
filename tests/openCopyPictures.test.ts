// The picture copy for a backup put into a new project, run as a person runs it, between two small stand-ins for Supabase Storage
// that keep files as the real one does: buckets by name, a list a page at a time with folders as entries without an id.
import { execFile } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { timeBudget } from './helpers/timeBudget';

interface Kept { body: Buffer; type: string; cache: string }
interface Project { url: string; key: string; buckets: Map<string, { public: boolean; files: Map<string, Kept> }>; writes: string[]; refuse: Set<string>; close: () => void }

async function project(key: string): Promise<Project> {
    const p: Project = { url: '', key, buckets: new Map(), writes: [], refuse: new Set(), close: () => undefined };
    const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
            const body = Buffer.concat(chunks);
            const say = (status: number, answer: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(answer)); };
            const at = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname).replace('/storage/v1/', '');
            if (req.headers.apikey !== key) return say(400, { statusCode: '403', error: 'Unauthorized', message: 'wrong key' });
            const missing = () => say(400, { statusCode: '404', error: 'not_found', message: 'Object not found' });
            if (at.startsWith('bucket')) {
                if (req.method === 'POST') {
                    const b = JSON.parse(body.toString()) as { id: string; public: boolean };
                    p.writes.push(`bucket ${b.id}`);
                    p.buckets.set(b.id, { public: b.public, files: new Map() });
                    return say(200, { name: b.id });
                }
                const b = p.buckets.get(at.slice('bucket/'.length));
                return b ? say(200, { id: at.slice('bucket/'.length), public: b.public }) : missing();
            }
            if (at.startsWith('object/list/')) {
                const files = p.buckets.get(at.slice('object/list/'.length))?.files;
                if (!files) return missing();
                const q = JSON.parse(body.toString()) as { prefix: string; limit: number; offset: number };
                const under = q.prefix ? `${q.prefix}/` : '';
                const names = [...new Set([...files.keys()].filter((k) => k.startsWith(under)).map((k) => k.slice(under.length).split('/')[0]))].sort();
                return say(200, names.slice(q.offset, q.offset + q.limit).map((name) => {
                    const f = files.get(under + name);
                    return f ? { name, id: `id-${name}`, metadata: { mimetype: f.type, cacheControl: `max-age=${f.cache}` } } : { name, id: null, metadata: null };
                }));
            }
            const [bucket, ...rest] = at.slice('object/'.length).split('/');
            const files = p.buckets.get(bucket)?.files;
            const file = rest.join('/');
            if (!files || p.refuse.has(file)) return missing();
            if (req.method === 'GET') {
                const f = files.get(file);
                if (!f) return missing();
                res.writeHead(200, { 'content-type': f.type });
                return res.end(f.body);
            }
            if (files.has(file) && req.headers['x-upsert'] !== 'true') return say(400, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' });
            p.writes.push(`${bucket}/${file}`);
            files.set(file, { body, type: String(req.headers['content-type']), cache: String(req.headers['cache-control']).replace('max-age=', '') });
            return say(200, { Key: `${bucket}/${file}`, Id: 'x' });
        });
    });
    await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
    p.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    p.close = () => { server.close(); server.closeAllConnections(); };
    return p;
}

let old: Project;
let now: Project;
beforeEach(async () => { old = await project('old-secret-key'); now = await project('new-secret-key'); });
afterEach(() => { old.close(); now.close(); });

const run = (over: Record<string, string> = {}): Promise<{ code: number; said: string }> => new Promise((done) => {
    execFile(process.execPath, [path.join(process.cwd(), 'scripts/copyPictures.mjs')], {
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, OLD_SUPABASE_URL: `${old.url}/`, OLD_SUPABASE_SERVICE_ROLE_KEY: old.key, SUPABASE_URL: now.url, SUPABASE_SERVICE_ROLE_KEY: now.key, ...over } as NodeJS.ProcessEnv,
    }, (error, out, err) => done({ code: error ? Number(error.code) : 0, said: out + err }));
});
const keep = (p: Project, bucket: string, isPublic: boolean, names: string[]) => p.buckets.set(bucket, { public: isPublic, files: new Map(names.map((n) => [n, { body: Buffer.from(`bytes of ${n}`), type: 'image/webp', cache: isPublic ? '31536000' : '900' }])) });

describe('npm run pictures:copy', () => {
    it('brings every file of both buckets over as it was, past a page of the list, into a project that has no buckets', async () => {
        const many = Array.from({ length: 1_003 }, (_, i) => `media/wiki/${String(i).padStart(4, '0')}.webp`);
        keep(old, 'org-public-media', true, ['media/branding/logo.webp']);
        keep(old, 'org-media', false, [...many, 'org/a/government/seal.webp']);
        const { code, said } = await run();
        expect(said).toContain('1005 pictures copied.');
        expect(code).toBe(0);
        expect(now.buckets.get('org-public-media')?.public).toBe(true);
        expect(now.buckets.get('org-media')?.public).toBe(false);
        for (const b of ['org-public-media', 'org-media']) expect(now.buckets.get(b)?.files).toEqual(old.buckets.get(b)?.files);
        expect(old.writes).toEqual([]);
        expect(said).not.toMatch(/secret-key/);
    }, timeBudget(60_000));

    it('can be run again, and says which file it could not bring', async () => {
        keep(old, 'org-public-media', true, []);
        keep(old, 'org-media', false, ['media/wiki/a.webp', 'media/wiki/b.webp']);
        keep(now, 'org-media', false, ['media/wiki/a.webp']);
        old.refuse.add('media/wiki/b.webp');
        const first = await run();
        expect(first.code).toBe(1);
        expect(first.said).toContain('Not copied: org-media/media/wiki/b.webp');
        old.refuse.clear();
        expect(await run()).toMatchObject({ code: 0, said: expect.stringContaining('2 pictures copied.') as string });
    }, timeBudget(60_000));

    it('refuses to start with a setting missing or with one project named twice', async () => {
        expect(await run({ OLD_SUPABASE_SERVICE_ROLE_KEY: '' })).toEqual({ code: 1, said: 'OLD_SUPABASE_SERVICE_ROLE_KEY is not set.\n' });
        expect(await run({ OLD_SUPABASE_URL: now.url.toUpperCase() })).toMatchObject({ code: 1, said: expect.stringContaining('the same project') as string });
        expect(now.writes).toEqual([]);
    }, timeBudget(30_000));
});
