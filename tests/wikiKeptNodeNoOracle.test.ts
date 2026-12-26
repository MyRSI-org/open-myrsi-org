import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The save path kept a node only when its SENT id equalled the stored one, so a writer shown a link withheld ({ kind, nid
// }) could send a guessed id under that nid: the true id kept the node, any other turned it into words. With a body
// padded to the length cap the two answered differently (a conflict against a too-long refusal), nothing written either
// way, so integer ids could be walked. Now a node the stored body holds (same nid and kind) is kept as stored whatever id
// or words it is sent with: a hit and a miss save the same body and give the same answer.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, OP, REC, PLANTED } from './fixtures/wikiWorldSeed';
import { getWikiPageDetail, updateWikiPage } from '../lib/db/wiki';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org));
});
const LOW = () => viewer(org);
const sourceRow = () => h.world.tables.wiki_pages.find((p) => p.id === P.source)!;

const bodyWith = (kind: string, id: string, nid: string, pad: number) => ({
    type: 'doc',
    content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'x'.repeat(pad) }] },
        // The verify's probe shape: with the heading between, a node turned into its words tips the page past the length cap.
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'H' }] },
        { type: 'paragraph', content: [{ type: 'wikilink', attrs: { kind, id, nid, label: 'twenty characters!!!' } }] },
    ],
});

async function answerOf(kind: string, id: string, nid: string): Promise<string> {
    try {
        const r = await updateWikiPage(P.source, { content: bodyWith(kind, id, nid, 99_990), expectedUpdatedAt: '2020-01-01T00:00:00.000Z' }, U.reader, org, LOW());
        return 'conflict' in r ? 'CONFLICT' : 'WRITTEN';
    } catch (e) {
        return `THROW: ${(e as Error).message}`;
    }
}

describe('a withheld node\'s stored id is never confirmed by guessing it', () => {
    it('the true id and a wrong one answer the same, for an operation, a record and a member', async () => {
        const given = JSON.stringify((await getWikiPageDetail(org, LOW(), P.source))!.content);
        expect(given).not.toContain(OP.l3);
        expect(given).not.toContain(PLANTED.l3OpName);
        const before = JSON.stringify(sourceRow());
        expect(await answerOf('operation', OP.l3, 'nidOpL3_001')).toBe(await answerOf('operation', '0b000000-0000-4000-8000-0000000000aa', 'nidOpL3_001'));
        expect(await answerOf('operation', OP.l3, 'nidOpL3_001')).toBe(await answerOf('operation', OP.draft, 'nidOpL3_001'));
        expect(await answerOf('record', REC.l3, 'nidRecL3_01')).toBe(await answerOf('record', '9e000000-0000-4000-8000-0000000000aa', 'nidRecL3_01'));
        const members = new Set<string>();
        for (const id of [1, 2, 3, 11, 13, 15, 16, 500, U.client, 999999]) members.add(await answerOf('member', String(id), 'nidClient01'));
        expect(members.size).toBe(1);
        expect(JSON.stringify(sourceRow())).toBe(before);
    });

    it('a hit and a miss save the same body: the node as stored, the words sent ignored', async () => {
        const save = async (id: string) => {
            h.world = makeWorld(seedWiki(org));
            await updateWikiPage(P.source, { overwrite: true, content: bodyWith('operation', id, 'nidOpL3_001', 10) }, U.reader, org, LOW());
            return JSON.stringify(sourceRow().content);
        };
        const hit = await save(OP.l3);
        const miss = await save('0b000000-0000-4000-8000-0000000000aa');
        expect(hit).toBe(miss);
        expect(hit).toContain(OP.l3);
        expect(hit).not.toContain('twenty characters');
    });
});
