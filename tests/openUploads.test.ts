import { beforeEach, describe, expect, it, vi } from 'vitest';

// Pictures 15.x saved have keys under media/ with no organisation in them. They are this organisation's and nobody else's.
const h = vi.hoisted(() => ({ signed: [] as string[] }));
vi.mock('../lib/supabaseServer', () => ({
    supabase: { storage: { from: () => ({
        createSignedUrl: async (key: string) => { h.signed.push(key); return { data: { signedUrl: `signed:${key}` }, error: null }; },
        createSignedUrls: async (keys: string[]) => { h.signed.push(...keys); return { data: keys.map((path) => ({ path, signedUrl: `signed:${path}` })), error: null }; },
    }) } },
    handleSupabaseError: () => undefined,
}));

import { THE_ORG_ID } from '../lib/installation';
import { classifyDocMediaRef } from '../lib/orgMediaDocs';
import { classifyOrgMediaRef, signOrgMediaUrl, signOrgMediaUrls } from '../lib/storage';

const OLD = 'media/wiki/2f1c.webp';
const NEW = `org/${THE_ORG_ID}/wiki/2f1c.webp`;
const OTHER = '11111111-1111-4111-8111-111111111111';
beforeEach(() => { h.signed = []; });

describe('pictures from before v16', () => {
    it('an old key and a new one are both signed for this organisation', async () => {
        expect(await signOrgMediaUrl(THE_ORG_ID, OLD)).toBe(`signed:${OLD}`);
        expect([...(await signOrgMediaUrls(THE_ORG_ID, [OLD, NEW])).keys()]).toEqual([OLD, NEW]);
    });
    it('neither is signed for another organisation, and a path out of the folder never is', async () => {
        for (const key of [OLD, NEW]) expect(await signOrgMediaUrl(OTHER, key)).toBeNull();
        for (const key of ['media/../secret.webp', 'secret/media/a.webp', `org/${OTHER}/wiki/a.webp`]) expect(await signOrgMediaUrl(THE_ORG_ID, key), key).toBeNull();
        expect((await signOrgMediaUrls(OTHER, [OLD, NEW])).size).toBe(0);
        expect(h.signed).toEqual([]);
    });
    it('a page that shows an old picture keeps it when it is saved', () => {
        expect(classifyOrgMediaRef(THE_ORG_ID, OLD)).toEqual({ kind: 'own-private', key: OLD });
        expect(classifyDocMediaRef(THE_ORG_ID, OLD)).toEqual({ kind: 'own-private', key: OLD });
        expect(classifyOrgMediaRef(OTHER, OLD)).toEqual({ kind: 'foreign-private' });
        expect(classifyOrgMediaRef(THE_ORG_ID, 'https://cdn.example.org/a.png')).toEqual({ kind: 'external' });
    });
});
