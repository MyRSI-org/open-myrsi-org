import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Linked from's other sources: an operation's order and its debrief (lib/db/opTextLinks.ts readOperationBacklinks, carried
// by `wiki_page` as `linkedFromOperations`). Each operation holding a live link to the page is sent only where the reader
// reads it IN FULL (the operation kind's gate: operations:view, viewerCanSeeOperation with the owner and the host's manage
// bypass, a draft and a PIN operation to their staff, deputies and roster); any other is dropped UNCOUNTED (no `more`, no
// withheld count). A removed row and another org's row add nothing; the page's own withheld count is unchanged by them. A
// failed read is Unavailable, never an empty list.
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, OP, OTHER, PLANTED, ALL_VIEW, ROLE } from './fixtures/wikiWorldSeed';
import { readOperationBacklinks } from '../lib/db/opTextLinks';
import { readStaffNoteBacklinks, STAFF_NOTE_MEMBER_UNNAMED } from '../lib/db/staffNoteLinks';
import { getWikiPageDetail } from '../lib/db/wiki';
import { readWikiDeletePreview, WIKI_BACKLINK_ROWS_MAX } from '../lib/db/wikiLinks';

let org: string;
let nextId = 9000;
const row = (fromKind: string, fromId: string, toId: string, extra: Row = {}): Row => ({
    id: nextId++, organization_id: org, from_kind: fromKind, from_page_id: null, from_id: fromId, nid: `nidOps${nextId}`,
    to_kind: 'page', to_id: toId, label: null, removed: false, required: false, created_at: '2026-01-01T00:00:00Z', ...extra,
});

beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org, {}));
    (h.world.tables.wiki_page_links as Row[]).push(
        row('op_order', OP.open, P.open),
        row('debrief', OP.open, P.open),
        row('op_order', OP.l3, P.open),
        row('op_order', OP.pin, P.open),
        row('op_order', OP.draft, P.open),
        row('debrief', OP.mine, P.open, { removed: true, to_id: null }),
        { ...row('op_order', OP.mine, P.open), organization_id: OTHER },
    );
});

const LOW = () => viewer(org, { id: U.reader, clearanceLevel: { level: 1 } });
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 } });

describe("Linked from's Operations: each operation through the Operations module's verdict", () => {
    it('a reader is sent only the operations they read in full; every other is dropped uncounted', async () => {
        const out = await readOperationBacklinks(org, LOW(), P.open);
        expect(out).toEqual({ state: 'ok', items: [{ operationId: OP.open, name: 'Op Open', status: 'Active', order: true, debrief: true }], more: 0, cut: false });
        const words = JSON.stringify(out);
        for (const planted of [PLANTED.l3OpName, PLANTED.pinOpName, PLANTED.draftOpName, OP.l3, OP.pin, OP.draft]) expect(words).not.toContain(planted);
    });

    it('the owner reads their drafts, their PIN operation and their level 3 one; a removed row and another org\'s add nothing', async () => {
        const out = await readOperationBacklinks(org, HIGH(), P.open);
        expect(out.state).toBe('ok');
        if (out.state !== 'ok') return;
        expect(out.items.map((i) => [i.name, i.order, i.debrief])).toEqual([
            ['Op Open', true, true], [PLANTED.l3OpName, true, false], [PLANTED.pinOpName, true, false], [PLANTED.draftOpName, true, false],
        ].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'en-GB')));
        expect(out.items.map((i) => i.operationId)).not.toContain(OP.mine);
        expect(out.more).toBe(0);
    });

    /** `n` more live rows from one source to P.open, after every seeded row (ids past them). */
    const moreRows = (fromKind: string, fromId: string, n: number) => {
        for (let i = 0; i < n; i++) (h.world.tables.wiki_page_links as Row[]).push(row(fromKind, fromId, P.open, { id: 100000 + nextId }));
    };
    const liveOpRows = () => (h.world.tables.wiki_page_links as Row[]).filter((r) => r.organization_id === org && ['op_order', 'debrief'].includes(String(r.from_kind)) && r.to_id === P.open && !r.removed).length;

    it('The rows are read to a ceiling; exactly at it the list is whole, one row past it says cut (never a confident list)', async () => {
        moreRows('op_order', OP.open, WIKI_BACKLINK_ROWS_MAX - liveOpRows());
        const at = await readOperationBacklinks(org, HIGH(), P.open);
        expect(at).toEqual(expect.objectContaining({ state: 'ok', cut: false }));
        // One row past it, from an operation the reader reads in full that the rows read did not reach.
        (h.world.tables.wiki_page_links as Row[]).push(row('op_order', OP.mine, P.open, { id: 900000 }));
        const owner = viewer(org, { id: U.reader, clearanceLevel: { level: 5 } });
        const past = await readOperationBacklinks(org, owner, P.open);
        expect(past).toEqual(expect.objectContaining({ state: 'ok', cut: true }));
        if (past.state === 'ok') expect(past.items.map((i) => i.operationId)).not.toContain(OP.mine);
    });

    it('Past 1,000 operations every one is resolved, so `more` counts every operation the reader reads in full', async () => {
        const base = await readOperationBacklinks(org, HIGH(), P.open);
        if (base.state !== 'ok') throw new Error('base unread');
        const ops = h.world.tables.operations as Row[];
        const open = ops.find((o) => o.id === OP.open) as Row;
        for (let k = 0; k < 1001; k++) {
            const id = `0c000000-0000-4000-8000-${String(k).padStart(12, '0')}`;
            ops.push({ ...open, id, name: `Filler ${String(k).padStart(4, '0')}` });
            (h.world.tables.wiki_page_links as Row[]).push(row('op_order', id, P.open));
        }
        const out = await readOperationBacklinks(org, HIGH(), P.open);
        if (out.state !== 'ok') throw new Error('unread');
        expect(out.items.length + out.more).toBe(base.items.length + base.more + 1001);
        expect(out.cut).toBe(false);
    });

    it('without operations:view nothing resolves and nothing is counted', async () => {
        const out = await readOperationBacklinks(org, viewer(org, { permissions: ALL_VIEW.filter((p) => p !== 'operations:view') }), P.open);
        expect(out).toEqual({ state: 'ok', items: [], more: 0, cut: false });
    });

    it('a failed read is Unavailable, never an empty list', async () => {
        const fail = h.world.failOn;
        h.world.failOn = (table, verb) => (table === 'wiki_page_links' ? { code: 'XX000', message: 'down' } : fail(table, verb));
        expect(await readOperationBacklinks(org, LOW(), P.open)).toEqual({ state: 'unavailable' });
    });

    it("the page's read carries them beside its own Linked from, whose withheld count is the pages' alone", async () => {
        const detail = await getWikiPageDetail(org, LOW(), P.open);
        expect(detail?.linkedFromOperations).toEqual({ state: 'ok', items: [expect.objectContaining({ operationId: OP.open })], more: 0, cut: false });
        expect(detail?.linkedFrom?.withheld).toBe(0);
    });
});

// Linked from's Staff notes (lib/db/staffNoteLinks.ts readStaffNoteBacklinks, `linkedFromStaffNotes`): a member whose admin
// notes or personnel notes hold a live link to the page, each NOTE counted only where the reader could read it (the roster
// strip's rule: admin notes to admin:user:update, personnel notes to the member and user:manage:personnel_notes); a removed
// member, a removed row and another org's row add nothing; a reader on the Client role reads none; any other is dropped
// UNCOUNTED.
describe("Linked from's Staff notes: each note only where the reader could read it", () => {
    beforeEach(() => {
        (h.world.tables.wiki_page_links as Row[]).push(
            row('staff_note', `admin:${U.owner}`, P.open),
            row('staff_note', `personnel:${U.owner}`, P.open),
            row('staff_note', `admin:${U.client}`, P.open),
            row('staff_note', `admin:${U.departed}`, P.open),
            row('staff_note', `personnel:${U.reader}`, P.open),
            row('staff_note', `personnel:${U.high}`, P.l3),
            row('staff_note', `admin:${U.high}`, P.open, { removed: true, to_id: null }),
            { ...row('staff_note', `personnel:${U.high}`, P.open), organization_id: OTHER },
        );
    });
    const NOTES = ['admin:user:update', 'user:manage:personnel_notes'];

    it('an officer reading both notes is sent every live note, by name; a removed member and another page add nothing', async () => {
        const out = await readStaffNoteBacklinks(org, viewer(org, { id: U.high, permissions: [...ALL_VIEW, ...NOTES] }), P.open);
        expect(out).toEqual({ state: 'ok', more: 0, cut: false, items: [
            { memberId: U.client, name: PLANTED.clientName, admin: true, personnel: false },
            { memberId: U.owner, name: 'Owner Sixteen', admin: true, personnel: true },
            { memberId: U.reader, name: 'Reader Eleven', admin: false, personnel: true },
        ] });
        expect(JSON.stringify(out)).not.toContain('Former member');
    });

    it("a reader of the admin notes alone counts no other member's personnel notes; their own still count", async () => {
        const out = await readStaffNoteBacklinks(org, viewer(org, { id: U.reader, permissions: [...ALL_VIEW, 'admin:user:update'] }), P.open);
        expect(out).toEqual({ state: 'ok', more: 0, cut: false, items: [
            { memberId: U.client, name: PLANTED.clientName, admin: true, personnel: false },
            { memberId: U.owner, name: 'Owner Sixteen', admin: true, personnel: false },
            { memberId: U.reader, name: 'Reader Eleven', admin: false, personnel: true },
        ] });
    });

    it('a reader of neither note is sent only their own personnel notes', async () => {
        expect(await readStaffNoteBacklinks(org, LOW(), P.open)).toEqual({ state: 'ok', more: 0, cut: false, items: [{ memberId: U.reader, name: 'Reader Eleven', admin: false, personnel: true }] });
        expect(await readStaffNoteBacklinks(org, viewer(org, { id: U.owner }), P.open)).toEqual({ state: 'ok', more: 0, cut: false, items: [{ memberId: U.owner, name: 'Owner Sixteen', admin: false, personnel: true }] });
    });

    it('A member whose record names them nowhere is counted as "A member", never dropped', async () => {
        const reader = (h.world.tables.users as Row[]).find((u) => u.id === U.reader) as Row;
        Object.assign(reader, { name: '', display_name: null });
        expect(await readStaffNoteBacklinks(org, LOW(), P.open)).toEqual({ state: 'ok', more: 0, cut: false, items: [{ memberId: U.reader, name: STAFF_NOTE_MEMBER_UNNAMED, admin: false, personnel: true }] });
    });

    it('The rows are read to a ceiling; one row past it says cut', async () => {
        const officer = viewer(org, { id: U.high, permissions: [...ALL_VIEW, ...NOTES] });
        const live = () => (h.world.tables.wiki_page_links as Row[]).filter((r) => r.organization_id === org && r.from_kind === 'staff_note' && r.to_id === P.open && !r.removed).length;
        const n = WIKI_BACKLINK_ROWS_MAX - live();
        for (let i = 0; i < n; i++) (h.world.tables.wiki_page_links as Row[]).push(row('staff_note', `admin:${U.owner}`, P.open, { id: 100000 + nextId }));
        expect(await readStaffNoteBacklinks(org, officer, P.open)).toEqual(expect.objectContaining({ state: 'ok', cut: false, more: 0 }));
        (h.world.tables.wiki_page_links as Row[]).push(row('staff_note', `personnel:${U.high}`, P.open, { id: 900000 }));
        const past = await readStaffNoteBacklinks(org, officer, P.open);
        expect(past).toEqual(expect.objectContaining({ state: 'ok', cut: true }));
        if (past.state === 'ok') expect(past.items.map((m) => m.memberId)).not.toContain(U.high);
    });

    it('The delete preview names the staff notes linking here exactly as Linked from does for this reader', async () => {
        const officer = viewer(org, { id: U.high, permissions: [...ALL_VIEW, ...NOTES] });
        const preview = await readWikiDeletePreview(org, officer, P.open);
        expect(preview?.staffNotes).toEqual(await readStaffNoteBacklinks(org, officer, P.open));
        expect(preview?.staffNotes).toEqual(expect.objectContaining({ state: 'ok', items: expect.arrayContaining([expect.objectContaining({ memberId: U.owner, admin: true, personnel: true })]) }));
        // A reader of neither note: only their own personnel notes, never another member's.
        const low = await readWikiDeletePreview(org, LOW(), P.open);
        expect(low?.staffNotes).toEqual({ state: 'ok', more: 0, cut: false, items: [{ memberId: U.reader, name: 'Reader Eleven', admin: false, personnel: true }] });
    });

    it('a reader on the Client role reads none, whatever they hold', async () => {
        const out = await readStaffNoteBacklinks(org, viewer(org, { id: U.client, roleId: ROLE.client, permissions: [...ALL_VIEW, ...NOTES] }), P.open);
        expect(out).toEqual({ state: 'ok', items: [], more: 0, cut: false });
    });

    it('a failed read is Unavailable, never an empty list', async () => {
        const fail = h.world.failOn;
        h.world.failOn = (table, verb) => (table === 'users' ? { code: 'XX000', message: 'down' } : fail(table, verb));
        expect(await readStaffNoteBacklinks(org, viewer(org, { id: U.high, permissions: [...ALL_VIEW, ...NOTES] }), P.open)).toEqual({ state: 'unavailable' });
    });

    it("the page's read carries them, and its own withheld count stays the pages' alone", async () => {
        const detail = await getWikiPageDetail(org, LOW(), P.open);
        expect(detail?.linkedFromStaffNotes).toEqual({ state: 'ok', items: [expect.objectContaining({ memberId: U.reader, personnel: true })], more: 0, cut: false });
        expect(detail?.linkedFrom?.withheld).toBe(0);
    });
});
