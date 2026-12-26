// =============================================================================
// What a series keeps of a text holding links, end to end through the Wiki's real walk (tests/fixtures/wikiWorld.ts)
// =============================================================================
// A reader's editor carries each live link's title. A series edit keeps that text for the fill, which walks it as the CREATOR, and a link
// its writer may not make saves as its words. So the payload holds a token that names a target without any words: otherwise a page's real
// title reaches every reader of the next instance made.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
const NEW_OP = vi.hoisted(() => '0b000000-0000-4000-8000-0000000000aa');

/** The joined read of an operation: the row store under the Wiki world does not model its embeds. */
function cannedOps(world: import('./fixtures/wikiWorld').World) {
    const preds: Array<(r: Record<string, unknown>) => boolean> = [];
    const rows = () => (world.tables.operations ?? []).filter((r) => preds.every((p) => p(r)))
        .map((r) => ({ owner: null, participants: [], limiting_markers: [], unit: null, location: null, allied_orgs: [], log: [], ...r }));
    const b: Record<string, unknown> = {
        // A filter on an embed's column filters that embed, never the row: none is seeded.
        eq: (c: string, v: unknown) => { if (!c.includes('.')) preds.push((r) => r[c] === v); return b; },
        neq: (c: string, v: unknown) => { preds.push((r) => r[c] !== v); return b; },
        in: (c: string, v: unknown[]) => { preds.push((r) => v.includes(r[c])); return b; },
        order: () => b, limit: () => b, range: () => b,
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        single: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: rows(), error: null }),
    };
    return b;
}
vi.mock('../lib/supabaseServer.js', async () => {
    const { clientOf } = await import('./fixtures/wikiWorld');
    const client = () => clientOf(h.world) as unknown as Record<string | symbol, unknown>;
    const from = (table: string) => {
        const real = (client().from as (t: string) => Record<string, unknown>)(table);
        if (table !== 'operations') return real;
        return new Proxy(real, {
            get: (t, k) => (k === 'select'
                ? (cols: string, opts?: unknown) => (typeof cols === 'string' && cols.includes('participants:') ? cannedOps(h.world) : (t.select as (c: string, o?: unknown) => unknown)(cols, opts))
                : k === 'insert' ? (row: Record<string, unknown>) => (t.insert as (r: unknown) => unknown)({ id: NEW_OP, ...row })
                    : t[k as string]),
        });
    };
    return {
        supabase: new Proxy({}, { get: (_t, k) => (k === 'from' ? from : client()[k]) }),
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/users.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getUserById: async () => null }));

import { makeWorld, type Row } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, OP } from './fixtures/wikiWorldSeed';
import { createOperation, getOperationById, updateOperationDetails } from '../lib/db/ops';
import { updateSeries } from '../lib/db/opSeries';
import { textWithoutTargetWords } from '../lib/wiki/textTokens';
import type { HydratedOperation, User } from '../types';

const SERIES = 'ee000000-0000-4000-8000-000000000001';
const NID = 'abcdef123456';
let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org, {}));
    for (const op of h.world.tables.operations) Object.assign(op, { type: 'Mixed', description: null, situation: null, roe: null, aar_summary: null, is_joint: false, created_at: '2026-01-01T00:00:00Z' });
});

const LOW = () => viewer(org, { id: U.reader, clearanceLevel: { level: 1 } });
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 } });
const opRow = (id: string) => h.world.tables.operations.find((o) => o.id === id) as Row;
const seriesTable = () => (h.world.tables as Record<string, Row[]>);

/** An officer cleared for the page writes the link on the instance, and a later one, cleared too, saves on The series what their editor holds. */
async function editOnTheSeries(createdBy: number): Promise<{ title: string; kept: string }> {
    const title = String((h.world.tables.wiki_pages as Row[]).find((p) => p.id === P.l3)?.title);
    await updateOperationDetails(OP.open, { situation: `Read [[page:${P.l3}|${title}]].` } as never, U.high, org, HIGH());
    const given = await getOperationById(OP.open, HIGH() as unknown as User) as HydratedOperation;
    expect(given.situation).toContain(title);

    Object.assign(opRow(OP.open), { series_id: SERIES, series_seq: 1, status: 'Scheduled', scheduled_start: new Date(Date.now() + 864e5).toISOString() });
    seriesTable().operation_series = [{
        id: SERIES, organization_id: org, every_weeks: 1, weekday: 2, local_time: '20:00:00', time_zone: 'UTC', duration_minutes: 120, occurrences: 8, made: 1,
        payload: { phases: [], brief: { name: 'x', type: 'Mixed', situation: null }, firstDate: '2030-01-01', carried: { payoutMode: null, maxParticipants: null, isTraining: false } },
        rev: 1, next_make_at: null, stopped_at: null, created_by: createdBy,
    }];
    // The row store under the Wiki world answers the instance read with an error; by then the series row is written, which is what this reads.
    await updateSeries(
        { hostOrgId: org, operationId: OP.open, op: { seriesId: SERIES, seriesDetachedAt: null } as never },
        { rev: 1, updates: { situation: given.situation } }, U.high, HIGH(),
    ).catch(() => undefined);
    const payload = seriesTable().operation_series[0].payload as { brief: { situation: string } };
    return { title, kept: payload.brief.situation };
}

describe('the text a series keeps', () => {
    it('never a live link\'s title: the next instance made by a creator who cannot read the page tells its readers nothing of it', async () => {
        const { title, kept } = await editOnTheSeries(U.reader);
        expect(kept).toContain(`[[page:${P.l3}`);
        expect(kept).not.toContain(title);

        await createOperation({ name: 'x', type: 'Mixed', organizationId: org, userId: U.reader, user: LOW(), situation: kept } as never, { series: { id: SERIES, seq: 2 }, quiet: true });
        expect(String(opRow(NEW_OP).situation)).not.toContain(title);
        const asLow = await getOperationById(NEW_OP, LOW() as unknown as User) as HydratedOperation;
        expect(JSON.stringify([asLow.situation, asLow.textLinks?.situation])).not.toContain(title);
    });

    it('a creator who can read the page still gets the live link on what is made', async () => {
        const { title, kept } = await editOnTheSeries(U.high);
        await createOperation({ name: 'x', type: 'Mixed', organizationId: org, userId: U.high, user: HIGH(), situation: kept } as never, { series: { id: SERIES, seq: 2 }, quiet: true });
        expect(String(opRow(NEW_OP).situation)).toContain(`[[page:${P.l3}`);
        const asHigh = await getOperationById(NEW_OP, HIGH() as unknown as User) as HydratedOperation;
        expect(asHigh.situation).toContain(title);
    });
});

describe('textWithoutTargetWords', () => {
    it('takes the words off a token that names a target, whatever form it came in', () => {
        expect(textWithoutTargetWords(`See [[page:${P.l3}#${NID}|The title]] now.`)).toBe(`See [[page:${P.l3}#${NID}]] now.`);
        expect(textWithoutTargetWords(`A new [[page:${P.l3}|The title]].`)).toBe(`A new [[page:${P.l3}]].`);
    });
    it('leaves a red link\'s words, a withheld token, a stored token and plain words as they are', () => {
        for (const t of [`[[page#${NID}|Not written yet]]`, `[[page#${NID}]]`, `[[page:${P.l3}#${NID}]]`, 'Just words, [[not a link]] and [ one ].', '']) {
            expect(textWithoutTargetWords(t)).toBe(t);
        }
    });
});
