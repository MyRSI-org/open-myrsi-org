import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// `[[` in an operation's order and its debrief, the server half. Pinned over the Wiki's fake world
// (tests/fixtures/wikiWorld.ts), the operation's own detail select answered by a canned row (its many embeds are not
// the Wiki's to model).
//   - the token layer (lib/wiki/textTokens.ts): a forged or malformed token is words, character for character; each of
//     the three forms (stored, sent, given) parses back to its attributes;
//   - The save (operation:update's updateOperationDetails, save_debrief's saveDebrief, as the writer); a link the writer may not make (another org's, a page or operation
//     they may not read) saves as words; the rows are org-scoped and the source's own; a withheld link comes back by its nid; the order's texts are ONE source, so a save of
//     one keeps another's rows; a text and its rows are ONE write; Save as template carries each ROE link as its kind word.
//   - the reads (getOperationById, getOperations, getFullOperationDetails) return the reader's projection: a link they
//     may not read is the uniform withheld `{ kind, nid }` (no id, title or words), never the stored token; a reader of
//     another org reads every link withheld; a failed read withholds every link and says so, as does an operation whose
//     rows the list batch's ceiling cut; a token with no row that names an id or a nid is withheld, never its characters;
//   - the deletes (deleteOperation, discardNewDraft) clear the order's and the debrief's rows.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
const NEW_OP = vi.hoisted(() => '0b000000-0000-4000-8000-0000000000aa');

/** The operation's detail select (OPS_SELECT, the detail's own): its row with empty embeds. Anything else is the world's. */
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
vi.mock('../lib/supabaseServer.js', () => {
    const client = () => clientOf(h.world) as unknown as Record<string | symbol, unknown>;
    const from = (table: string) => {
        const real = (client().from as (t: string) => Record<string, unknown>)(table);
        if (table !== 'operations') return real;
        return new Proxy(real, {
            get: (t, k) => (k === 'select'
                ? (cols: string, opts?: unknown) => (typeof cols === 'string' && cols.includes('participants:') ? cannedOps(h.world) : (t.select as (c: string, o?: unknown) => unknown)(cols, opts))
                // The database's gen_random_uuid() on a create.
                : k === 'insert' ? (row: Record<string, unknown>) => (t.insert as (r: unknown) => unknown)({ id: NEW_OP, ...row })
                    : t[k as string]),
        });
    };
    return {
        supabase: new Proxy({}, { get: (_t, k) => (k === 'from' ? from : client()[k]) }),
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
// The update's attribution line reads the member's profile (not the Wiki's to model).
vi.mock('../lib/db/users.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), getUserById: async () => null }));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, OP, OTHER, PLANTED, ALL_VIEW } from './fixtures/wikiWorldSeed';
import { parseTextTokens, textTokenOf, editableTextOf, textForOutsiders } from '../lib/wiki/textTokens';
import { createOperation, updateOperationDetails, getOperationById, getOperations, getFullOperationDetails, deleteOperation, discardNewDraft } from '../lib/db/ops';
import { saveDebrief } from '../lib/db/opDebrief';
import { extractTemplatePayloadFromOperation } from '../lib/db/operation-templates';
import { TEMPLATE_ROE_MAX } from '../lib/operation-template-validate';
import { projectOperationTexts, ROE_NOT_TEXT_WORDS } from '../lib/db/opTextLinks';
import { WIKI_TEXT_LINKS_UNAVAILABLE_WORDS, WIKI_TEXT_MOVED_WORDS } from '../lib/db/wikiLinks';
import { wikiWriteTextSourceModel } from './fixtures/wikiWriteTextSource';
import { buildAnnouncementEmbedInput } from '../api/actions/operations';
import type { HydratedOperation, User } from '../types';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org, {}));
    for (const op of h.world.tables.operations) Object.assign(op, { type: 'Mixed', description: null, situation: null, roe: null, aar_summary: null, is_joint: false, created_at: '2026-01-01T00:00:00Z' });
});

const LOW = () => viewer(org, { id: U.reader, clearanceLevel: { level: 1 } });
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 } });
const asUser = (v: ReturnType<typeof viewer>) => v as unknown as User;
const op = (id: string) => h.world.tables.operations.find((o) => o.id === id) as Row;
const rowsOf = (fromKind: string, fromId: string) => (h.world.tables.wiki_page_links as Row[]).filter((l) => l.from_kind === fromKind && l.from_id === fromId);
const nidOf = (text: unknown, i = 0): string => {
    const tokens = parseTextTokens(text).filter((p) => 'token' in p) as Array<{ token: { nid?: string } }>;
    return tokens[i]?.token.nid ?? '';
};
const save = (opId: string, updates: Record<string, unknown>, writer: ReturnType<typeof viewer>) =>
    updateOperationDetails(opId, updates as never, writer.id, org, writer);

describe('the token layer', () => {
    it('a forged or malformed token is words, character for character; one that opens a link kind (a half token) leaves a Discord channel as its kind word', () => {
        for (const text of ['[[Some words]]', '[[pages:x]]', '[[page]]', '[[page|]]', '[[page|a]b]]']) {
            expect(parseTextTokens(text)).toEqual([{ text }]);
            expect(textForOutsiders(text)).toBe(text);
        }
        for (const [text, outside] of [
            ['[[page:not-a-uuid|x]]', 'a wiki page'], ['[[page#short]]', 'a wiki page'], [`[[page:${P.open}|a\nb]]`, 'a wiki page\nb]]'],
            [`Hold [[operation:${OP.l3}#g3CUhxpgfJd3|Op Deep`, 'Hold an operation'],
        ]) {
            expect(parseTextTokens(text)).toEqual([{ text }]);
            expect(textForOutsiders(text)).toBe(outside);
        }
    });

    it('the stored, sent and given forms parse back to their attributes; a link leaves a Discord channel as its kind word', () => {
        for (const attrs of [{ kind: 'page', id: P.open, nid: 'nidAAAA0001' }, { kind: 'page', nid: 'nidAAAA0002', label: 'Red words' }, { kind: 'operation', id: OP.open, label: 'Op Open' }, { kind: 'subject', nid: 'nidAAAA0003' }]) {
            expect(parseTextTokens(`a ${textTokenOf(attrs)} b`)).toEqual([{ text: 'a ' }, { token: attrs, raw: textTokenOf(attrs) }, { text: ' b' }]);
        }
        expect(textForOutsiders(`Read [[page:${P.l3}#nidAAAA0001]] and [[page#nidAAAA0002|Red words]]`)).toBe('Read a wiki page and a wiki page');
    });
});

describe('the save, as the writer', () => {
    it("a link the writer may not make saves as words; the rows are this org's and the order's own", async () => {
        await save(OP.open, { situation: `Read [[page:${P.open}|Open]], [[page:${P.l3}|Doctrine]], [[page:${P.foreign}|Theirs]] and [[operation:${OP.l3}|Deepwater]].` }, LOW());
        const stored = String(op(OP.open).situation);
        expect(stored).toMatch(new RegExp(`^Read \\[\\[page:${P.open}#[A-Za-z0-9_-]{12}\\]\\], \\[\\[page#[A-Za-z0-9_-]{12}\\|Doctrine\\]\\], \\[\\[page#[A-Za-z0-9_-]{12}\\|Theirs\\]\\] and Deepwater\\.$`));
        expect(stored).not.toContain(P.l3);
        expect(stored).not.toContain(OP.l3);
        const rows = rowsOf('op_order', OP.open);
        expect(rows.map((r) => [r.to_id, r.label])).toEqual([[P.open, null], [null, 'Doctrine'], [null, 'Theirs']]);
        expect(rows.every((r) => r.organization_id === org && r.from_page_id === null && r.required === false)).toBe(true);
    });

    it('the create walks the order as its writer, writes the rows for the new operation and answers the writer\'s projection', async () => {
        const created = await createOperation({
            name: 'New op', type: 'Mixed', organizationId: org, userId: U.reader, user: LOW(),
            situation: `See [[page:${P.l3}|Doctrine]] and [[page:${P.open}|Open]].`,
        } as never) as HydratedOperation;
        const stored = String(op(NEW_OP).situation);
        expect(stored).toMatch(new RegExp(`^See \\[\\[page#[A-Za-z0-9_-]{12}\\|Doctrine\\]\\] and \\[\\[page:${P.open}#[A-Za-z0-9_-]{12}\\]\\]\\.$`));
        expect(rowsOf('op_order', NEW_OP).map((r) => [r.to_id, r.label])).toEqual([[null, 'Doctrine'], [P.open, null]]);
        expect(created.situation).toBe(`See [[page#${nidOf(stored, 0)}|Doctrine]] and [[page:${P.open}#${nidOf(stored, 1)}|Open page]].`);
        expect(created.textLinks?.situation?.length).toBe(5);
    });

    it("a text the walk grows past its field's bound (each token's nid) is refused in the field's words, nothing written", async () => {
        const token = `[[page:${P.open}]]`;
        await expect(save(OP.open, { situation: `${'x'.repeat(4000 - token.length)}${token}` }, HIGH())).rejects.toThrow('The situation is 4,000 characters at most.');
        expect(op(OP.open).situation).toBeNull();
        expect(rowsOf('op_order', OP.open)).toEqual([]);
    });

    it("a writer of another org makes no link here: every new link saves as words", async () => {
        await save(OP.open, { situation: `Read [[page:${P.open}|Open]].` }, { ...HIGH(), organizationId: OTHER });
        expect(op(OP.open).situation).toMatch(/^Read \[\[page#[A-Za-z0-9_-]{12}\|Open\]\]\.$/);
        expect(rowsOf('op_order', OP.open).map((r) => [r.to_id, r.label])).toEqual([[null, 'Open']]);
    });

    it('a withheld link comes back by its nid: a reader who cannot see it saves the order without losing it', async () => {
        await save(OP.open, { situation: `See [[page:${P.l3}|Doctrine]].` }, HIGH());
        const nid = nidOf(op(OP.open).situation);
        const read = await getOperationById(OP.open, asUser(LOW()));
        const given = String((read as HydratedOperation).situation);
        expect(given).toBe(`See [[page#${nid}]].`);
        await save(OP.open, { situation: `${given} Then more.` }, LOW());
        expect(op(OP.open).situation).toBe(`See [[page:${P.l3}#${nid}]]. Then more.`);
        expect(rowsOf('op_order', OP.open).map((r) => [r.nid, r.to_id])).toEqual([[nid, P.l3]]);
    });

    it("the order's texts are one source: saving one keeps every other text's rows", async () => {
        await save(OP.open, { description: `Hold [[page:${P.open}|Open]].` }, HIGH());
        await save(OP.open, { roe: `Per [[page:${P.l3}|Doctrine]].` }, HIGH());
        expect(rowsOf('op_order', OP.open).map((r) => r.to_id).sort()).toEqual([P.open, P.l3].sort());
        await save(OP.open, { roe: 'No links now.' }, HIGH());
        expect(rowsOf('op_order', OP.open).map((r) => r.to_id)).toEqual([P.open]);
    });

    it('One naming an id or a nid reads withheld, never its characters; words alone read as words; a save makes no row of it', async () => {
        const planted = `[[page:${P.l3}#plantedNid01]]`;
        op(OP.open).situation = `Old ${planted}, [[page:${P.l3}|Doctrine]] and [[page|Red words]]`;
        for (const reader of [HIGH(), LOW()]) {
            const read = await getOperationById(OP.open, asUser(reader)) as HydratedOperation;
            expect(read.textLinks?.situation).toEqual([
                { text: 'Old ' }, { link: { kind: 'page', nid: 'plantedNid01' } }, { text: ', ' }, { link: { kind: 'page' } }, { text: ' and [[page|Red words]]' },
            ]);
            expect(read.situation).toBe('Old [[page#plantedNid01]], [[page]] and [[page|Red words]]');
            expect(JSON.stringify(read)).not.toContain(P.l3);
            expect(JSON.stringify(read)).not.toContain('Doctrine');
        }
        await save(OP.open, { description: `Hold [[page:${P.open}|Open]].` }, HIGH());
        expect(rowsOf('op_order', OP.open).map((r) => [r.to_id, r.nid === 'plantedNid01'])).toEqual([[P.open, false]]);
        expect(op(OP.open).situation).toBe(`Old ${planted}, [[page:${P.l3}|Doctrine]] and [[page|Red words]]`);
    });

    it("the debrief is its own source, walked as the writer", async () => {
        await saveDebrief(org, OP.open, `It went to plan: [[page:${P.open}|Open]], [[page:${P.l3}|Doctrine]].`, LOW());
        expect(op(OP.open).aar_summary).toMatch(new RegExp(`^It went to plan: \\[\\[page:${P.open}#[A-Za-z0-9_-]{12}\\]\\], \\[\\[page#[A-Za-z0-9_-]{12}\\|Doctrine\\]\\]\\.$`));
        expect(rowsOf('debrief', OP.open).map((r) => [r.to_id, r.label])).toEqual([[P.open, null], [null, 'Doctrine']]);
        expect(rowsOf('op_order', OP.open)).toEqual([]);
    });
});

describe("the reads return the reader's projection, built on the server", () => {
    beforeEach(async () => {
        await save(OP.open, { situation: `See [[page:${P.l3}|Doctrine]] and [[page:${P.open}|Open]].` }, HIGH());
        await saveDebrief(org, OP.open, `Debrief: [[page:${P.l3}|Doctrine]].`, HIGH());
    });
    const expectWithheldForLow = (read: HydratedOperation | undefined) => {
        const nids = [nidOf(op(OP.open).situation, 0), nidOf(op(OP.open).situation, 1)];
        expect(read?.situation).toBe(`See [[page#${nids[0]}]] and [[page:${P.open}#${nids[1]}|Open page]].`);
        expect(read?.textLinks?.situation).toEqual([
            { text: 'See ' }, { link: { kind: 'page', nid: nids[0] } }, { text: ' and ' },
            { link: { kind: 'page', nid: nids[1], id: P.open, title: 'Open page', meta: 'doctrine' } }, { text: '.' },
        ]);
        expect(read?.textLinks?.aarSummary).toEqual([{ text: 'Debrief: ' }, { link: { kind: 'page', nid: nidOf(op(OP.open).aar_summary) } }, { text: '.' }]);
        const words = JSON.stringify(read);
        expect(words).not.toContain(P.l3);
        expect(words).not.toContain(PLANTED.l3Title);
    };

    it('getOperationById', async () => {
        expectWithheldForLow(await getOperationById(OP.open, asUser(LOW())) as HydratedOperation);
        const high = await getOperationById(OP.open, asUser(HIGH())) as HydratedOperation;
        expect(high.textLinks?.situation?.[1]).toEqual({ link: { kind: 'page', nid: nidOf(op(OP.open).situation), id: P.l3, title: PLANTED.l3Title, meta: 'plain' } });
    });

    it('getOperations (the board list)', async () => {
        const list = await getOperations(asUser(LOW()));
        expectWithheldForLow(list.find((o) => o.id === OP.open) as HydratedOperation);
    });

    it('getFullOperationDetails (the detail)', async () => {
        expectWithheldForLow(await getFullOperationDetails(OP.open, org, asUser(LOW())) as HydratedOperation);
    });

    it("a reader of another org (an accepted ally) reads every link withheld", async () => {
        const ally = { ...HIGH(), organizationId: OTHER };
        const shown = { id: OP.open, organizationId: org, situation: String(op(OP.open).situation) } as HydratedOperation;
        await projectOperationTexts(ally, [shown]);
        expect(shown.textLinks?.situation?.filter((s) => 'link' in s)).toEqual([
            { link: { kind: 'page', nid: nidOf(op(OP.open).situation, 0) } }, { link: { kind: 'page', nid: nidOf(op(OP.open).situation, 1) } },
        ]);
        expect(JSON.stringify(shown)).not.toContain(P.open);
    });

    it("the Discord announcement reads each link as its kind word alone (no id, nid, title or words leave)", async () => {
        await save(OP.open, { description: `Hold [[page:${P.l3}|Doctrine]] and [[page|Red words]].` }, HIGH());
        const input = await buildAnnouncementEmbedInput(OP.open, org);
        expect(input?.description).toBe('Hold a wiki page and a wiki page.');
    });

    it('a failed link read withholds every link and says so, never the stored tokens', async () => {
        const fail = h.world.failOn;
        h.world.failOn = (table, verb) => (table === 'wiki_page_links' && verb === 'select' ? { code: 'XX000', message: 'down' } : fail(table, verb));
        const read = await getOperationById(OP.open, asUser(HIGH())) as HydratedOperation;
        expect(read.textLinksUnavailable).toBe(true);
        expect(read.textLinks?.situation?.filter((s) => 'link' in s).every((s) => 'link' in s && Object.keys(s.link).sort().join() === 'kind,nid')).toBe(true);
        expect(JSON.stringify(read)).not.toContain(P.l3);
        expect(editableTextOf(read.textLinks?.situation ?? [])).toBe(read.situation);
    });

    /** `count` listed operations at writeLinksFrom's own cap (1,000 red-link rows each), OP.open's rows sorted after them. */
    const fillTheList = (count: number, prefix = '0b') => {
        rowsOf('op_order', OP.open).forEach((r, i) => { r.id = 999990 + i; });
        for (let k = 0; k < count; k++) {
            const id = `${prefix}000000-0000-4000-8000-0000000001${String(k).padStart(2, '0')}`;
            (h.world.tables.operations as Row[]).push({ id, organization_id: org, name: `Filler ${k}`, status: 'Active', owner_id: U.high, clearance_level: 0, type: 'Mixed',
                description: null, situation: `[[page#f${k}x00000000|x]]`, roe: null, aar_summary: null, is_joint: false, created_at: '2026-01-01T00:00:00Z' });
            for (let i = 0; i < 1000; i++) {
                (h.world.tables.wiki_page_links as Row[]).push({ id: 100000 + k * 1000 + i, organization_id: org, from_kind: 'op_order', from_page_id: null, from_id: id,
                    nid: `f${k}x${String(i).padStart(8, '0')}`, to_kind: 'page', to_id: null, label: 'x', removed: false, required: false });
            }
        }
    };

    it("past the list batch's 5,000 link rows, an operation whose rows were cut reads every link withheld and says so, never the stored tokens", async () => {
        // The rows come source by source, so the fillers (sorted before it) are read first and the ceiling cuts it.
        fillTheList(5, '0a');
        const nids = [nidOf(op(OP.open).situation, 0), nidOf(op(OP.open).situation, 1)];
        for (const reader of [HIGH(), LOW()]) {
            const shown = (await getOperations(asUser(reader))).find((o) => o.id === OP.open) as HydratedOperation;
            expect(shown.textLinksUnavailable).toBe(true);
            expect(shown.textLinks?.situation).toEqual([
                { text: 'See ' }, { link: { kind: 'page', nid: nids[0] } }, { text: ' and ' }, { link: { kind: 'page', nid: nids[1] } }, { text: '.' },
            ]);
            expect(shown.situation).toBe(`See [[page#${nids[0]}]] and [[page#${nids[1]}]].`);
            // The debrief is its own source, read in full (the high reader reads its link).
            expect(JSON.stringify([shown.situation, shown.textLinks?.situation])).not.toMatch(new RegExp(`${P.l3}|${P.open}`));
        }
    });

    it("Past the ceiling only the operation being read when it met it (and any not yet read) is cut; one read whole before it reads every link", async () => {
        // The fillers sort after OP.open: OP.open's rows are read whole first, then four fillers whole; the fifth meets the ceiling.
        fillTheList(5);
        const list = await getOperations(asUser(HIGH())) as HydratedOperation[];
        const shown = list.find((o) => o.id === OP.open) as HydratedOperation;
        expect(shown.textLinksUnavailable).toBeUndefined();
        expect(shown.textLinks?.situation?.[1]).toEqual({ link: { kind: 'page', nid: nidOf(op(OP.open).situation), id: P.l3, title: PLANTED.l3Title, meta: 'plain' } });
        const cut = list.filter((o) => o.textLinksUnavailable).map((o) => o.name).sort();
        expect(cut).toEqual(['Filler 4']);
        // A filler read whole reads its red link as one (its row was read), never withheld.
        const filler0 = list.find((o) => o.name === 'Filler 0') as HydratedOperation;
        expect(filler0.textLinks?.situation).toEqual([{ link: { kind: 'page', nid: 'f0x00000000', label: 'x' } }]);
    });

    it('under the ceiling the same list reads every link, and no operation says Links unavailable', async () => {
        fillTheList(4);
        const list = await getOperations(asUser(HIGH())) as HydratedOperation[];
        const shown = list.find((o) => o.id === OP.open) as HydratedOperation;
        expect(list.some((o) => o.textLinksUnavailable)).toBe(false);
        expect(shown.textLinks?.situation?.[1]).toEqual({ link: { kind: 'page', nid: nidOf(op(OP.open).situation), id: P.l3, title: PLANTED.l3Title, meta: 'plain' } });
    });
});

describe('a text and its rows are one save: a failure leaves the old text AND the old rows', () => {
    const failRowsWrite = () => {
        const fail = h.world.failOn;
        h.world.failOn = (table, verb) => (table === 'wiki_page_links' && verb === 'upsert' ? { code: 'XX000', message: 'down' } : fail(table, verb));
        return () => { h.world.failOn = fail; };
    };
    const without052 = () => {
        const fail = h.world.failOn;
        h.world.failOn = (table, verb) => (table === 'rpc:wiki_write_text_source' ? { code: 'PGRST202', message: 'Could not find the function' } : fail(table, verb));
        return () => { h.world.failOn = fail; };
    };
    const copy = (rows: Row[]) => rows.map((r) => ({ ...r }));
    /** The reader reads the stored link live: never a token whose row is gone. */
    const expectLive = async (field: 'situation' | 'aarSummary', words: string) => {
        const read = await getOperationById(OP.open, asUser(HIGH())) as HydratedOperation;
        const stored = field === 'situation' ? op(OP.open).situation : op(OP.open).aar_summary;
        expect(read.textLinks?.[field]?.[0]).toEqual({ text: words });
        expect(read.textLinks?.[field]?.[1]).toMatchObject({ link: { kind: 'page', nid: nidOf(stored), id: P.open } });
    };

    it("operation:update: the order's text and its rows stay as they were; the save is refused", async () => {
        await save(OP.open, { situation: `Hold at [[page:${P.open}|Open]].` }, HIGH());
        const text = op(OP.open).situation, rows = copy(rowsOf('op_order', OP.open));
        expect(rows.map((r) => r.to_id)).toEqual([P.open]);
        const restore = failRowsWrite();
        await expect(save(OP.open, { situation: `See [[page:${P.l3}|Doctrine]].` }, HIGH())).rejects.toThrow();
        restore();
        expect(op(OP.open).situation).toBe(text);
        expect(rowsOf('op_order', OP.open)).toEqual(rows);
        await expectLive('situation', 'Hold at ');
    });

    it('operation:save_debrief: the debrief and its rows stay as they were; the save is refused', async () => {
        await saveDebrief(org, OP.open, `Debrief: [[page:${P.open}|Open]].`, HIGH());
        const text = op(OP.open).aar_summary, rows = copy(rowsOf('debrief', OP.open));
        expect(rows.map((r) => r.to_id)).toEqual([P.open]);
        const restore = failRowsWrite();
        await expect(saveDebrief(org, OP.open, `Debrief: [[page:${P.l3}|Doctrine]].`, HIGH())).rejects.toThrow();
        restore();
        expect(op(OP.open).aar_summary).toBe(text);
        expect(rowsOf('debrief', OP.open)).toEqual(rows);
        await expectLive('aarSummary', 'Debrief: ');
    });

    it('one write carries the text and its rows: no write of the text alone, none of the rows alone', async () => {
        await save(OP.open, { situation: `See [[page:${P.open}|Open]].` }, HIGH());
        await saveDebrief(org, OP.open, `Debrief: [[page:${P.open}|Open]].`, HIGH());
        const writes = h.world.requests.filter((r) => r.calls.some(([verb]) => verb === 'update' || verb === 'upsert' || verb === 'delete' || verb === 'insert'));
        expect(writes.filter((r) => r.table === 'wiki_page_links')).toEqual([]);
        const textPatch = (patch: unknown) => typeof patch === 'object' && patch !== null && ('situation' in patch || 'aar_summary' in patch);
        expect(writes.filter((r) => r.table === 'operations' && r.calls.some(([verb, patch]) => verb === 'update' && textPatch(patch)))).toEqual([]);
        const calls = h.world.rpcs.filter((c) => c.fn === 'wiki_write_text_source');
        expect(calls.map((c) => [c.args.p_org, c.args.p_from_kind, c.args.p_from_id, Object.keys(c.args.p_texts as object), (c.args.p_links as unknown[]).length]))
            .toEqual([[org, 'op_order', OP.open, ['situation'], 1], [org, 'debrief', OP.open, ['aar_summary'], 1]]);
    });

    it("the update's other columns still save; only the texts wait for their rows", async () => {
        const restore = failRowsWrite();
        await expect(save(OP.open, { name: 'Op Renamed', situation: `See [[page:${P.open}|Open]].` }, HIGH())).rejects.toThrow();
        restore();
        expect(op(OP.open).name).toBe('Op Renamed');
        expect(op(OP.open).situation).toBeNull();
        expect(rowsOf('op_order', OP.open)).toEqual([]);
    });

    it('while v16-upgrade.sql has not run a save carrying links is refused in words with nothing written; one without links saves', async () => {
        await save(OP.open, { situation: `Hold at [[page:${P.open}|Open]].` }, HIGH());
        await saveDebrief(org, OP.open, `Debrief: [[page:${P.open}|Open]].`, HIGH());
        const order = op(OP.open).situation, debrief = op(OP.open).aar_summary;
        const rows = copy(h.world.tables.wiki_page_links as Row[]);
        const restore = without052();
        await expect(save(OP.open, { situation: 'Plain words now.' }, HIGH())).rejects.toThrow(WIKI_TEXT_LINKS_UNAVAILABLE_WORDS);
        await expect(saveDebrief(org, OP.open, `More [[page:${P.open}|Open]].`, HIGH())).rejects.toThrow(WIKI_TEXT_LINKS_UNAVAILABLE_WORDS);
        expect([op(OP.open).situation, op(OP.open).aar_summary]).toEqual([order, debrief]);
        expect(h.world.tables.wiki_page_links).toEqual(rows);
        await save(OP.l3, { roe: 'No links here.' }, HIGH());
        await saveDebrief(org, OP.l3, 'No links here either.', HIGH());
        restore();
        expect([op(OP.l3).roe, op(OP.l3).aar_summary]).toEqual(['No links here.', 'No links here either.']);
    });
});

describe("Two saves of different texts of one order, racing (the Plan tab saves one text at a time)", () => {
    /** A's save of the mission line, planned and sent, its one write held back to land at the race point. */
    const heldMissionSave = async () => {
        const fail = h.world.failOn;
        h.world.failOn = (t, v) => (t === 'rpc:wiki_write_text_source' ? { code: 'XX000', message: 'held for the replay' } : fail(t, v));
        await expect(save(OP.open, { description: `Mission [[page:${P.open}|Open]].` }, HIGH())).rejects.toThrow();
        h.world.failOn = fail;
        expect(op(OP.open).description).toBeNull();
        return h.world.rpcs.filter((c) => c.fn === 'wiki_write_text_source').at(-1)!.args;
    };

    it("a link added to the mission line keeps its row when a situation save planned before it lands after it", async () => {
        const aArgs = await heldMissionSave();
        // B read the order and planned BEFORE A landed; A's transaction commits just before B's takes the row lock.
        let replayed = false;
        h.world.beforeRpc = (fn) => {
            if (fn !== 'wiki_write_text_source' || replayed) return;
            replayed = true;
            const r = wikiWriteTextSourceModel(h.world, aArgs);
            if (r.error) throw new Error(`A did not land: ${JSON.stringify(r.error)}`);
        };
        const before = h.world.rpcs.length;
        await save(OP.open, { situation: `Hold at [[page:${P.l3}|Doctrine]].` }, HIGH());
        h.world.beforeRpc = null;
        const description = String(op(OP.open).description), situation = String(op(OP.open).situation);
        const nidA = nidOf(description), nidB = nidOf(situation);
        expect(description).toBe(`Mission [[page:${P.open}#${nidA}]].`);
        expect(situation).toBe(`Hold at [[page:${P.l3}#${nidB}]].`);
        expect(rowsOf('op_order', OP.open).map((r) => [r.nid, r.to_id]).sort()).toEqual([[nidA, P.open], [nidB, P.l3]].sort());
        // B's first write named the mission line as it read it (none) and was refused; read again, it named A's.
        const bCalls = h.world.rpcs.slice(before).filter((c) => c.fn === 'wiki_write_text_source').map((c) => c.args.p_expected);
        expect(bCalls).toEqual([{ description: null, roe: null }, { description, roe: null }]);
        const read = await getOperationById(OP.open, asUser(HIGH())) as HydratedOperation;
        expect(read.textLinks?.description?.[1]).toMatchObject({ link: { kind: 'page', nid: nidA, id: P.open } });
        expect(read.textLinks?.situation?.[1]).toMatchObject({ link: { kind: 'page', nid: nidB, id: P.l3 } });
    });

    it('moved again on its second write, the save is refused in words with nothing of it written', async () => {
        let n = 0;
        h.world.beforeRpc = (fn) => { if (fn === 'wiki_write_text_source') op(OP.open).description = `Changed by another, ${++n}.`; };
        await expect(save(OP.open, { situation: `Hold at [[page:${P.l3}|Doctrine]].` }, HIGH())).rejects.toThrow(WIKI_TEXT_MOVED_WORDS);
        h.world.beforeRpc = null;
        expect(n).toBe(2);
        expect(op(OP.open).situation).toBeNull();
        expect(rowsOf('op_order', OP.open)).toEqual([]);
    });

    it("052 refuses an order write that leaves a text unnamed, and one naming a text it also writes", async () => {
        expect(wikiWriteTextSourceModel(h.world, { p_org: org, p_from_kind: 'op_order', p_from_id: OP.open, p_texts: { situation: 'x' }, p_links: [], p_expected: { roe: null } }).error)
            .toEqual({ code: '22023', message: 'wiki_write_text_source: every text of the source is written or expected' });
        expect(wikiWriteTextSourceModel(h.world, { p_org: org, p_from_kind: 'op_order', p_from_id: OP.open, p_texts: { situation: 'x' }, p_links: [], p_expected: { situation: null, description: null, roe: null } }).error)
            .toEqual({ code: '22023', message: 'wiki_write_text_source: situation is not a text this save leaves' });
        expect(op(OP.open).situation).toBeNull();
    });
});

type OpTextField = 'description' | 'situation' | 'roe' | 'aarSummary';
const COLUMN: Record<OpTextField, string> = { description: 'description', situation: 'situation', roe: 'roe', aarSummary: 'aar_summary' };
const saveText = (field: OpTextField, text: string, writer = HIGH()) =>
    (field === 'aarSummary' ? saveDebrief(org, OP.open, text, writer) : save(OP.open, { [field]: text }, writer));
const storedText = (field: OpTextField) => op(OP.open)[COLUMN[field]] as string | null;
const rowsOfField = (field: OpTextField) => rowsOf(field === 'aarSummary' ? 'debrief' : 'op_order', OP.open);
/** A stored page token: `[[page:` + its id + `#` + a 12-character nid + `]]`. */
const STORED_TOKEN = 7 + 36 + 1 + 12 + 2;

describe("the field's cleaning keeps every token whole, and each text is bounded on the text it stores", () => {
    it.each([['description', 4000], ['situation', 4000], ['roe', 4000], ['aarSummary', 8000]] as const)(
        "%s at its bound with a link: the editor's text (its title, past the bound) saves back whole; no reader and no Discord channel reads the id",
        async (field, max) => {
            await saveText(field, `${'x'.repeat(max - STORED_TOKEN)}[[page:${P.l3}|Doctrine]]`);
            const first = String(storedText(field));
            expect(first.length).toBe(max);
            const mine = await getOperationById(OP.open, asUser(HIGH())) as HydratedOperation;
            expect(String(mine[field]).length).toBeGreaterThan(max);
            await saveText(field, String(mine[field]));
            expect(storedText(field)).toBe(first);
            expect(rowsOfField(field).map((r) => r.to_id)).toEqual([P.l3]);
            const low = await getOperationById(OP.open, asUser(LOW())) as HydratedOperation;
            expect(String(low[field]).endsWith(`[[page#${nidOf(first)}]]`)).toBe(true);
            expect(JSON.stringify(low)).not.toContain(P.l3);
            expect(JSON.stringify(await buildAnnouncementEmbedInput(OP.open, org))).not.toContain(P.l3);
        },
    );

    it.each([
        ['description', 4000, 'The mission line is 4,000 characters at most.'],
        ['situation', 4000, 'The situation is 4,000 characters at most.'],
        ['roe', 4000, 'The rules of engagement are 4,000 characters at most.'],
        ['aarSummary', 8000, 'The debrief is 8000 characters at most.'],
    ] as const)('%s one past its bound, on the text it would store, is refused in its words and never cut; nothing written', async (field, max, words) => {
        await expect(saveText(field, `${'x'.repeat(max - STORED_TOKEN + 1)}[[page:${P.l3}|Doctrine]]`)).rejects.toThrow(words);
        await expect(saveText(field, 'x'.repeat(max + 1))).rejects.toThrow(words);
        expect(storedText(field)).toBeNull();
        expect(rowsOfField(field)).toEqual([]);
    });

    it("the create: a mission line its picked link takes past 4,000 is refused before the insert; a situation whose sent title runs past it, but whose stored text fits, saves", async () => {
        const make = (over: Record<string, unknown>) => createOperation({ name: 'New op', type: 'Mixed', organizationId: org, userId: U.high, user: HIGH(), ...over } as never);
        await expect(make({ description: `${'x'.repeat(3950)}[[page:${P.l3}|${PLANTED.l3Title}]]` })).rejects.toThrow('The mission line is 4,000 characters at most.');
        expect(h.world.tables.operations.some((o) => o.id === NEW_OP)).toBe(false);
        expect(rowsOf('op_order', NEW_OP)).toEqual([]);
        const sent = `${'x'.repeat(4000 - STORED_TOKEN)}[[page:${P.l3}|${PLANTED.l3Title}]]`;
        expect(sent.length).toBeGreaterThan(4000);
        await make({ situation: sent });
        expect(String(op(NEW_OP).situation)).toBe(`${'x'.repeat(4000 - STORED_TOKEN)}[[page:${P.l3}#${nidOf(op(NEW_OP).situation)}]]`);
        expect(rowsOf('op_order', NEW_OP).map((r) => r.to_id)).toEqual([P.l3]);
    });

    it('The rules of engagement are text or nothing (anything else refused in words, nothing written), cleaned as the order\'s other texts, at create and at update', async () => {
        for (const bad of [42, ['a'], { text: 'x' }]) {
            await expect(save(OP.open, { roe: bad }, HIGH())).rejects.toThrow(ROE_NOT_TEXT_WORDS);
            expect(op(OP.open).roe).toBeNull();
        }
        await save(OP.open, { roe: '<b>Weapons</b> tight.' }, HIGH());
        expect(op(OP.open).roe).toBe('Weapons tight.');
        await save(OP.open, { roe: '   ' }, HIGH());
        expect(op(OP.open).roe).toBeNull();
        const make = (over: Record<string, unknown>) => createOperation({ name: 'New op', type: 'Mixed', organizationId: org, userId: U.high, user: HIGH(), ...over } as never);
        await expect(make({ roe: 7 })).rejects.toThrow(ROE_NOT_TEXT_WORDS);
        await expect(make({ roe: 'x'.repeat(4001) })).rejects.toThrow('The rules of engagement are 4,000 characters at most.');
        expect(h.world.tables.operations.some((o) => o.id === NEW_OP)).toBe(false);
        await make({ roe: '<i>Hold</i> fire.' });
        expect(op(NEW_OP).roe).toBe('Hold fire.');
    });

    it.each(['description', 'situation', 'roe', 'aarSummary'] as const)("%s: a '<' and a later '>' around a token take out no token, no row and no words", async (field) => {
        await saveText(field, `If hostiles < 5 see [[page:${P.l3}|Doctrine]] and hold > 2 km.`);
        expect(storedText(field)).toBe(`If hostiles < 5 see [[page:${P.l3}#${nidOf(storedText(field))}]] and hold > 2 km.`);
        expect(rowsOfField(field).map((r) => r.to_id)).toEqual([P.l3]);
    });

    it("a title holding '<' with a later '>' in the text: the editor's text saves back whole, and the low reader reads no id and no title", async () => {
        ((h.world.tables.wiki_pages as Row[]).find((p) => p.id === P.l3) as Row).title = 'Nightglass <v2 doctrine';
        await saveText('situation', `See [[page:${P.l3}|x]] then -> rally.`);
        const first = String(storedText('situation'));
        const mine = await getOperationById(OP.open, asUser(HIGH())) as HydratedOperation;
        expect(mine.situation).toBe(`See [[page:${P.l3}#${nidOf(first)}|Nightglass <v2 doctrine]] then -> rally.`);
        await saveText('situation', String(mine.situation));
        expect(storedText('situation')).toBe(first);
        const low = await getOperationById(OP.open, asUser(LOW())) as HydratedOperation;
        expect(low.situation).toBe(`See [[page#${nidOf(first)}]] then -> rally.`);
        expect(JSON.stringify(low)).not.toMatch(new RegExp(`${P.l3}|Nightglass`));
    });

    it.each(['description', 'situation', 'aarSummary'] as const)('%s: the words between tokens are still stripped of HTML and control characters', async (field) => {
        await saveText(field, `<b>Hold</b> [[page:${P.open}|Open]] <i>now</i>\u0007.`);
        expect(storedText(field)).toBe(`Hold [[page:${P.open}#${nidOf(storedText(field))}]] now.`);
    });
});

describe('a half token (words that open a link kind\'s token and are not one whole) is never sent as its characters', () => {
    beforeEach(() => {
        Object.assign(op(OP.open), {
            description: `Hold the line[[page:${P.l3}#g3CUhxpgfJd3|O`,
            situation: `See [[page:${P.l3}|Operat`,
            aar_summary: `Done [[page:${P.open}#nidAAAA00001]] and [[page:${P.l3}#half`,
        });
    });
    const expectWithheld = (read: HydratedOperation) => {
        expect(read.textLinks?.description).toEqual([{ text: 'Hold the line' }, { link: { kind: 'page' } }]);
        expect(read.textLinks?.situation).toEqual([{ text: 'See ' }, { link: { kind: 'page' } }]);
        expect(read.textLinks?.aarSummary).toEqual([{ text: 'Done ' }, { link: { kind: 'page', nid: 'nidAAAA00001' } }, { text: ' and ' }, { link: { kind: 'page' } }]);
        expect(read.description).toBe('Hold the line[[page]]');
        expect(JSON.stringify(read)).not.toMatch(new RegExp(`${P.l3}|${P.open}|g3CUhxpgfJd3|Operat|#half`));
    };

    it('every reader reads it withheld (the editor holds its kind alone), Discord reads its kind word, and a save keeps nothing of it', async () => {
        for (const reader of [HIGH(), LOW()]) expectWithheld(await getOperationById(OP.open, asUser(reader)) as HydratedOperation);
        expect((await buildAnnouncementEmbedInput(OP.open, org))?.description).toBe('Hold the linea wiki page');
        const mine = await getOperationById(OP.open, asUser(HIGH())) as HydratedOperation;
        await save(OP.open, { description: String(mine.description) }, HIGH());
        // The editor's kind alone saves as its words (a withheld node with no nid has nothing to come back by).
        expect(storedText('description')).toBe('Hold the line[[page]]');
    });

    it('a failed link read withholds it too', async () => {
        const fail = h.world.failOn;
        h.world.failOn = (table, verb) => (table === 'wiki_page_links' && verb === 'select' ? { code: 'XX000', message: 'down' } : fail(table, verb));
        const read = await getOperationById(OP.open, asUser(HIGH())) as HydratedOperation;
        expect(read.textLinksUnavailable).toBe(true);
        expectWithheld(read);
    });
});

describe('the list batch resolves every target, past 1,000 distinct ones', () => {
    it('at 1,001 distinct targets the link the reader may read reads live, and the low reader reads it withheld; nothing says Links unavailable', async () => {
        await save(OP.open, { situation: `See [[page:${P.l3}|Doctrine]].` }, HIGH());
        const nid = nidOf(op(OP.open).situation);
        // A listed operation ahead of OP.open whose order links 1,000 distinct pages (rows as a save writes them).
        const filler = '0b000000-0000-4000-8000-000000000f01';
        const tokens: string[] = [];
        for (let i = 0; i < 1000; i++) {
            const fnid = `r${String(i).padStart(11, '0')}`;
            const to = `5c000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
            tokens.push(`[[page:${to}#${fnid}]]`);
            (h.world.tables.wiki_page_links as Row[]).push({ id: 200000 + i, organization_id: org, from_kind: 'op_order', from_page_id: null, from_id: filler,
                nid: fnid, to_kind: 'page', to_id: to, label: null, removed: false, required: false });
        }
        (h.world.tables.operations as Row[]).unshift({ id: filler, organization_id: org, name: 'Filler', status: 'Active', owner_id: U.high, clearance_level: 0, type: 'Mixed',
            description: null, situation: tokens.join(' '), roe: null, aar_summary: null, is_joint: false, created_at: '2026-01-01T00:00:00Z' });
        const high = await getOperations(asUser(HIGH())) as HydratedOperation[];
        expect(high.map((o) => o.id).indexOf(filler)).toBeLessThan(high.map((o) => o.id).indexOf(OP.open));
        const shown = high.find((o) => o.id === OP.open) as HydratedOperation;
        expect(high.some((o) => o.textLinksUnavailable)).toBe(false);
        expect(shown.textLinks?.situation?.[1]).toEqual({ link: { kind: 'page', nid, id: P.l3, title: PLANTED.l3Title, meta: 'plain' } });
        const low = (await getOperations(asUser(LOW())) as HydratedOperation[]).find((o) => o.id === OP.open) as HydratedOperation;
        expect(low.textLinks?.situation?.[1]).toEqual({ link: { kind: 'page', nid } });
    });
});

describe("an order's red or removed link reads so only to a reader of its kind (a deleted page's, a Wiki reader)", () => {
    const noWiki = () => viewer(org, { id: U.reader, permissions: ALL_VIEW.filter((p) => !p.startsWith('wiki:')) });

    it('a deleted open page and a deleted classified one: a reader without wiki:view reads both withheld, as before; a Wiki reader reads them as the Wiki does; a save keeps both', async () => {
        await save(OP.open, { situation: `See [[page:${P.open}|Open]] and [[page:${P.l3}|Doctrine]].` }, HIGH());
        const nids = [nidOf(op(OP.open).situation, 0), nidOf(op(OP.open).situation, 1)];
        const before = await getOperationById(OP.open, asUser(noWiki())) as HydratedOperation;
        // What wiki_pages_before_delete does to each inbound row: an open page red under its title, any other removed.
        const rowOf = (nid: string) => rowsOf('op_order', OP.open).find((r) => r.nid === nid) as Row;
        Object.assign(rowOf(nids[0]), { to_id: null, label: 'Open page' });
        Object.assign(rowOf(nids[1]), { to_id: null, removed: true });
        const after = await getOperationById(OP.open, asUser(noWiki())) as HydratedOperation;
        expect(after.textLinks?.situation).toEqual(before.textLinks?.situation);
        expect(after.textLinks?.situation).toEqual([{ text: 'See ' }, { link: { kind: 'page', nid: nids[0] } }, { text: ' and ' }, { link: { kind: 'page', nid: nids[1] } }, { text: '.' }]);
        expect(after.situation).toBe(`See [[page#${nids[0]}]] and [[page#${nids[1]}]].`);
        expect(JSON.stringify(after)).not.toContain('Open page');
        const wiki = await getOperationById(OP.open, asUser(LOW())) as HydratedOperation;
        expect(wiki.textLinks?.situation?.filter((s) => 'link' in s)).toEqual([
            { link: { kind: 'page', nid: nids[0], label: 'Open page' } }, { link: { kind: 'page', nid: nids[1], state: 'removed' } },
        ]);
        await save(OP.open, { situation: String(after.situation) }, noWiki());
        expect(rowsOf('op_order', OP.open).map((r) => [r.nid, r.to_id, r.label, r.removed])).toEqual([[nids[0], null, 'Open page', false], [nids[1], null, null, true]]);
    });

    it('with the Wiki switched off, a wiki:view holder reads a red link withheld', async () => {
        op(OP.open).situation = 'See [[page#nidRED000001]].';
        (h.world.tables.wiki_page_links as Row[]).push({ id: 700001, organization_id: org, from_kind: 'op_order', from_page_id: null, from_id: OP.open,
            nid: 'nidRED000001', to_kind: 'page', to_id: null, label: 'Open page', removed: false, required: false });
        const orgRow = (h.world.tables.organizations as Row[]).find((o) => o.id === org) as Row;
        orgRow.features = { ...(orgRow.features as Record<string, unknown>), wiki: { enabled: false } };
        const read = await getOperationById(OP.open, asUser(LOW())) as HydratedOperation;
        expect(read.textLinks?.situation).toEqual([{ text: 'See ' }, { link: { kind: 'page', nid: 'nidRED000001' } }, { text: '.' }]);
        expect(JSON.stringify(read)).not.toContain('Open page');
    });
});

describe('Save as template (operation:template:from_operation)', () => {
    it("carries the ROE with each link its kind word: no id, nid, title or words of a link, and no half token at the cut", async () => {
        await save(OP.open, { roe: `Per [[page:${P.l3}|Doctrine]] and [[page|Red words]].` }, HIGH());
        expect((await extractTemplatePayloadFromOperation(org, OP.open)).roe).toBe('Per a wiki page and a wiki page.');
        // The ROE is bounded on the text it stores (4,000, the template's own bound), and a link's kind word is shorter than
        // its stored token, so an ROE at its bound goes into the template whole: no cut, so no half token.
        const lead = 'x'.repeat(TEMPLATE_ROE_MAX - STORED_TOKEN);
        await save(OP.open, { roe: `${lead}[[page:${P.l3}|Doctrine]]` }, HIGH());
        expect(String(op(OP.open).roe).length).toBe(TEMPLATE_ROE_MAX);
        expect((await extractTemplatePayloadFromOperation(org, OP.open)).roe).toBe(`${lead}a wiki page`);
    });
});

describe('the deletes clear the rows', () => {
    it("an operation's delete clears its order's and its debrief's rows, and no other operation's", async () => {
        await save(OP.open, { situation: `[[page:${P.open}|Open]]` }, HIGH());
        await saveDebrief(org, OP.open, `[[page:${P.open}|Open]]`, HIGH());
        await save(OP.mine, { situation: `[[page:${P.open}|Open]]` }, viewer(org, { id: U.reader }));
        Object.assign(op(OP.open), { status: 'Planning' });
        await deleteOperation(OP.open, U.high, org);
        expect(rowsOf('op_order', OP.open)).toEqual([]);
        expect(rowsOf('debrief', OP.open)).toEqual([]);
        expect(rowsOf('op_order', OP.mine)).toHaveLength(1);
    });

    it("an operation's delete takes its Discord channel's comms log lines first, and refuses when they cannot go (bot D)", async () => {
        const logLine = (id: string, opId: string | null, carrier: string, netKey: string) => ({
            id, organization_id: org, at: '2026-11-20T21:00:00.000Z', kind: 'joined', net_key: netKey, net_name: 'Op', carrier, listen: null,
            actor_id: null, subject_id: U.high, reached: null, words: null, request_id: null, operation_id: opId, session_id: null,
        });
        h.world.tables.comms_log = [
            logLine('a0000000-0000-4000-8000-000000000001', OP.open, 'discord_voice', 'discord-voice-123456789012345678'),
            logLine('a0000000-0000-4000-8000-000000000002', OP.open, 'livekit', `op-radio-${OP.open}`),
            logLine('a0000000-0000-4000-8000-000000000003', OP.mine, 'discord_voice', 'discord-voice-123456789012345679'),
        ];
        Object.assign(op(OP.open), { status: 'Planning' });
        h.world.failOn = (table, verb) => (table === 'comms_log' && verb === 'delete' ? { code: 'XX000', message: 'down' } : null);
        await expect(deleteOperation(OP.open, U.high, org)).rejects.toThrow();
        expect(op(OP.open)).toBeDefined();
        expect(h.world.tables.comms_log).toHaveLength(3);
        h.world.failOn = () => null;
        await deleteOperation(OP.open, U.high, org);
        expect(h.world.tables.operations.some((o) => o.id === OP.open)).toBe(false);
        expect((h.world.tables.comms_log as Row[]).map((r) => r.id)).toEqual(['a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000003']);
    });

    it("a half-made draft's discard clears the rows its create wrote", async () => {
        await save(OP.draft, { situation: `[[page:${P.open}|Open]]` }, HIGH());
        expect(rowsOf('op_order', OP.draft)).toHaveLength(1);
        expect(await discardNewDraft(org, OP.draft)).toBe(true);
        expect(rowsOf('op_order', OP.draft)).toEqual([]);
    });

    it("a half-made draft's discard takes its Discord channel's comms log lines first; one that moved on, or whose lines cannot go, stays with them (bot D verify)", async () => {
        const logLine = (id: string, carrier: string, netKey: string) => ({
            id, organization_id: org, at: '2026-11-20T21:00:00.000Z', kind: 'joined', net_key: netKey, net_name: 'Op', carrier, listen: null,
            actor_id: null, subject_id: U.high, reached: null, words: null, request_id: null, operation_id: OP.draft, session_id: null,
        });
        h.world.tables.comms_log = [
            logLine('a0000000-0000-4000-8000-000000000011', 'discord_voice', 'discord-voice-123456789012345678'),
            logLine('a0000000-0000-4000-8000-000000000012', 'livekit', `op-radio-${OP.draft}`),
        ];
        const ids = () => (h.world.tables.comms_log as Row[]).map((r) => r.id);
        h.world.failOn = (table, verb) => (table === 'comms_log' && verb === 'delete' ? { code: 'XX000', message: 'down' } : null);
        expect(await discardNewDraft(org, OP.draft)).toBe(false);
        expect(op(OP.draft)).toBeDefined();
        expect(ids()).toHaveLength(2);
        h.world.failOn = () => null;
        op(OP.draft).status = 'Scheduled';
        expect(await discardNewDraft(org, OP.draft)).toBe(false);
        expect(ids()).toHaveLength(2);
        op(OP.draft).status = 'Planning';
        expect(await discardNewDraft(org, OP.draft)).toBe(true);
        expect(h.world.tables.operations.some((o) => o.id === OP.draft)).toBe(false);
        expect(ids()).toEqual(['a0000000-0000-4000-8000-000000000012']);
    });
});
