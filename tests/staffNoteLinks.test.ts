import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// `[[` in the member record's two staff notes, the server half. Pinned over the Wiki's fake world
// (tests/fixtures/wikiWorld.ts).
//   - the save (updateUser, admin:update_user's writer, as the actor): each note is its own source (`staff_note`,
//     `admin:<id>` / `personnel:<id>`); a link the writer may not make saves as words, a writer of another org makes
//     none; a withheld link comes back by its nid; a forged token keeps no target; a cleared note clears its rows; a
//     personnel note from an actor who may not read it writes nothing; a note neither text nor null is refused before
//     anything is written;
//   - the reads (the strip, then projectStaffNotesForReader): a note's links resolve only where the note itself is
//     readable, each link through its kind's own gate; a token with no row, a broken one or a cut one is never its
//     characters; a deleted page's red link is withheld from a reader without the page kind's gate; a failed read and
//     the batch's 5,000-row ceiling mark the links unavailable; the self record and the degraded boot.
//   - the delete (deleteUser) keeps both notes' rows: a member removed and returning reads and saves every link whole.
//   - A walked note and its rows are ONE write (writeStaffNotes over wiki_write_text_source, modelled by
//     tests/fixtures/wikiWriteTextSource.ts).
// =============================================================================

const h = vi.hoisted(() => ({ world: null as unknown as import('./fixtures/wikiWorld').World }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeWorld, clientOf, type Row } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, OP, OTHER, PLANTED, ALL_VIEW, ROLE } from './fixtures/wikiWorldSeed';
import { parseTextTokens, editableTextOf } from '../lib/wiki/textTokens';
import { updateUser, deleteUser, reactivateUser } from '../lib/db/users';
import { stripSensitiveUserFields } from '../lib/db/userFilters';
import { projectStaffNotesForReader, projectSelfForReader, projectSelfWithheld, planStaffNoteSave, readStaffNoteBacklinks, STAFF_NOTE_NOT_TEXT_WORDS } from '../lib/db/staffNoteLinks';
import { writeTextAndLinks, WIKI_TEXT_LINKS_UNAVAILABLE_WORDS } from '../lib/db/wikiLinks';
import { SecurityDenial } from '../lib/errors';
import type { User } from '../types';

let org: string;
beforeEach(() => {
    org = newOrg();
    h.world = makeWorld(seedWiki(org, {}));
    for (const u of h.world.tables.users as Row[]) Object.assign(u, { admin_notes: null, personnel_notes: null });
});

const NOTE_PERMS = ['admin:user:update', 'user:manage:personnel_notes'];
/** An officer who reads and writes both notes, at level 3 (U.high owns OP.l3). */
const OFFICER = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 }, permissions: [...ALL_VIEW, ...NOTE_PERMS] });
/** The same, at level 1. */
const OFFICER_LOW = () => viewer(org, { id: U.reader, clearanceLevel: { level: 1 }, permissions: [...ALL_VIEW, ...NOTE_PERMS] });
/** Reads the admin notes only. */
const ADMIN_LOW = () => viewer(org, { id: U.reader, clearanceLevel: { level: 1 }, permissions: [...ALL_VIEW, 'admin:user:update'] });
/** Reads neither note. */
const PLAIN = () => viewer(org, { id: U.reader, clearanceLevel: { level: 3 } });

const SUBJECT = U.owner;
const subject = () => (h.world.tables.users as Row[]).find((u) => u.id === SUBJECT) as Row;
const rowsOf = (fromId: string) => (h.world.tables.wiki_page_links as Row[]).filter((l) => l.from_kind === 'staff_note' && l.from_id === fromId);
const ADMIN_SRC = `admin:${SUBJECT}`;
const PERSONNEL_SRC = `personnel:${SUBJECT}`;
const nidOf = (text: unknown, i = 0): string => {
    const tokens = parseTextTokens(text).filter((p) => 'token' in p) as Array<{ token: { nid?: string } }>;
    return tokens[i]?.token.nid ?? '';
};
const userOf = (row: Row): User => ({
    id: row.id, organizationId: row.organization_id, name: row.name, role: 'Member', roleId: row.role_id,
    adminNotes: row.admin_notes ?? undefined, personnelNotes: row.personnel_notes ?? undefined,
} as unknown as User);
/** The read path: the strip as the reader, then the reader's projection. */
const readAs = async (reader: ReturnType<typeof viewer>, row: Row = subject()): Promise<User> => {
    const out = stripSensitiveUserFields(userOf(row), { id: reader.id, role: 'Member', permissions: reader.permissions });
    await projectStaffNotesForReader(org, reader, [out]);
    return out;
};
const save = (updates: Record<string, unknown>, actor: ReturnType<typeof viewer>, target: number = SUBJECT) =>
    updateUser(target, updates as never, org, actor as unknown as Partial<User>);

describe('the save, as the writer', () => {
    it("a link the writer may not make saves as words; the rows are this org's and the note's own", async () => {
        await save({ adminNotes: `See [[page:${P.open}|Open]], [[page:${P.l3}|Doctrine]] and [[page:${P.foreign}|Theirs]].` }, ADMIN_LOW());
        const stored = String(subject().admin_notes);
        expect(stored).toMatch(new RegExp(`^See \\[\\[page:${P.open}#[A-Za-z0-9_-]{12}\\]\\], \\[\\[page#[A-Za-z0-9_-]{12}\\|Doctrine\\]\\] and \\[\\[page#[A-Za-z0-9_-]{12}\\|Theirs\\]\\]\\.$`));
        expect(stored).not.toContain(P.l3);
        expect(stored).not.toContain(P.foreign);
        const rows = rowsOf(ADMIN_SRC);
        expect(rows.map((r) => [r.to_id, r.label])).toEqual([[P.open, null], [null, 'Doctrine'], [null, 'Theirs']]);
        expect(rows.every((r) => r.organization_id === org && r.from_page_id === null && r.required === false)).toBe(true);
        expect(rowsOf(PERSONNEL_SRC)).toEqual([]);
    });

    it('a writer of another org makes no link here: every new link saves as words', async () => {
        await save({ adminNotes: `Read [[page:${P.open}|Open]].` }, { ...OFFICER(), organizationId: OTHER });
        expect(subject().admin_notes).toMatch(/^Read \[\[page#[A-Za-z0-9_-]{12}\|Open\]\]\.$/);
        expect(rowsOf(ADMIN_SRC).map((r) => [r.to_id, r.label])).toEqual([[null, 'Open']]);
    });

    it('the personnel notes are their own source; an actor who may not read them writes neither the note nor a row', async () => {
        await save({ personnelNotes: `See [[page:${P.open}|Open]].` }, ADMIN_LOW());
        expect(subject().personnel_notes).toBeNull();
        expect(rowsOf(PERSONNEL_SRC)).toEqual([]);
        await save({ adminNotes: `Admin [[page:${P.open}|Open]].` }, OFFICER());
        await save({ personnelNotes: `See [[page:${P.l3}|Doctrine]].` }, OFFICER());
        expect(rowsOf(PERSONNEL_SRC).map((r) => r.to_id)).toEqual([P.l3]);
        // Saving one note keeps the other's rows.
        expect(rowsOf(ADMIN_SRC).map((r) => r.to_id)).toEqual([P.open]);
    });

    it('a withheld link comes back by its nid: a reader who cannot see it saves the note without losing it', async () => {
        await save({ adminNotes: `See [[page:${P.l3}|Doctrine]].` }, OFFICER());
        const nid = nidOf(subject().admin_notes);
        const given = String((await readAs(OFFICER_LOW())).adminNotes);
        expect(given).toBe(`See [[page#${nid}]].`);
        await save({ adminNotes: `${given} Then more.` }, OFFICER_LOW());
        expect(subject().admin_notes).toBe(`See [[page:${P.l3}#${nid}]]. Then more.`);
        expect(rowsOf(ADMIN_SRC).map((r) => [r.nid, r.to_id])).toEqual([[nid, P.l3]]);
    });

    it("a forged token keeps no target: an id and a nid the note holds no row for, or another note's nid, never link", async () => {
        await save({ personnelNotes: `P [[page:${P.l3}|Doctrine]].` }, OFFICER());
        const theirs = nidOf(subject().personnel_notes);
        await save({ adminNotes: `Forged [[page:${P.l3}#forgedNid001]] and [[page#${theirs}]] end.` }, OFFICER_LOW());
        expect(String(subject().admin_notes)).not.toContain(P.l3);
        expect(String(subject().admin_notes)).not.toContain(theirs);
        expect(rowsOf(ADMIN_SRC)).toEqual([]);
        expect(rowsOf(PERSONNEL_SRC).map((r) => [r.nid, r.to_id])).toEqual([[theirs, P.l3]]);
    });

    it('a note cleared (or saved without its links) clears its rows', async () => {
        await save({ adminNotes: `See [[page:${P.open}|Open]].` }, OFFICER());
        expect(rowsOf(ADMIN_SRC)).toHaveLength(1);
        await save({ adminNotes: 'No links now.' }, OFFICER());
        expect(rowsOf(ADMIN_SRC)).toEqual([]);
        await save({ adminNotes: `See [[page:${P.open}|Open]].` }, OFFICER());
        await save({ adminNotes: '' }, OFFICER());
        expect(subject().admin_notes).toBe('');
        expect(rowsOf(ADMIN_SRC)).toEqual([]);
    });

    it('a note that is neither text nor null is refused before anything is written: an array and a number, for each note', async () => {
        await save({ adminNotes: `A [[page:${P.open}|Open]].`, personnelNotes: `P [[page:${P.open}|Open]].` }, OFFICER());
        const before = { admin: subject().admin_notes, personnel: subject().personnel_notes, job: subject().job_title,
            rows: JSON.stringify(h.world.tables.wiki_page_links) };
        const forged = `[[page:${P.foreign}|Theirs]] [[page:${P.l3}|Doctrine]]`;
        for (const field of ['adminNotes', 'personnelNotes'] as const) {
            for (const bad of [[forged], 42]) {
                await expect(save({ jobTitle: 'Changed', [field]: bad }, OFFICER_LOW())).rejects.toThrow(STAFF_NOTE_NOT_TEXT_WORDS);
            }
        }
        // An actor whose personnel note would be ignored is refused as well: the refusal comes before the note's rule.
        await expect(save({ jobTitle: 'Changed', personnelNotes: [forged] }, ADMIN_LOW())).rejects.toThrow(STAFF_NOTE_NOT_TEXT_WORDS);
        expect(subject().admin_notes).toBe(before.admin);
        expect(subject().personnel_notes).toBe(before.personnel);
        expect(subject().job_title).toBe(before.job);
        expect(JSON.stringify(h.world.tables.wiki_page_links)).toBe(before.rows);
        // The save plan refuses it too (a direct caller), and null still clears.
        await expect(planStaffNoteSave(org, OFFICER(), SUBJECT, { adminNotes: [forged] as never }, {})).rejects.toThrow(STAFF_NOTE_NOT_TEXT_WORDS);
        await save({ adminNotes: null }, OFFICER());
        expect(subject().admin_notes).toBeNull();
        expect(rowsOf(ADMIN_SRC)).toEqual([]);
    });

    it("a member of another org is never written, and no row is made for them", async () => {
        const stranger = (h.world.tables.users as Row[]).find((u) => u.id === U.stranger) as Row;
        await expect(save({ adminNotes: `See [[page:${P.open}|Open]].` }, OFFICER(), U.stranger)).rejects.toThrow();
        expect(stranger.admin_notes).toBeNull();
        expect(rowsOf(`admin:${U.stranger}`)).toEqual([]);
    });
});

describe('a note and its rows are one save: a failure leaves the old note AND the old rows', () => {
    const failing = (pred: (table: string, verb?: string) => boolean, error = { code: 'XX000', message: 'down' }) => {
        const fail = h.world.failOn;
        h.world.failOn = (table, verb) => (pred(table, verb) ? error : fail(table, verb));
        return () => { h.world.failOn = fail; };
    };
    const failRowsWrite = () => failing((table, verb) => table === 'wiki_page_links' && verb === 'upsert');
    const without052 = () => failing((table) => table === 'rpc:wiki_write_text_source', { code: 'PGRST202', message: 'Could not find the function' });
    const linksNow = () => JSON.stringify(h.world.tables.wiki_page_links);

    it('a failure mid-save: each note keeps its words and its rows, and the save is refused', async () => {
        await save({ adminNotes: `A [[page:${P.open}|Open]].`, personnelNotes: `P [[page:${P.open}|Open]].` }, OFFICER());
        const before = { admin: subject().admin_notes, personnel: subject().personnel_notes, rows: linksNow() };
        expect(rowsOf(ADMIN_SRC)).toHaveLength(1);
        const restore = failRowsWrite();
        await expect(save({ adminNotes: `B [[page:${P.l3}|Doctrine]].`, personnelNotes: 'No links now.' }, OFFICER())).rejects.toThrow();
        restore();
        expect([subject().admin_notes, subject().personnel_notes]).toEqual([before.admin, before.personnel]);
        expect(linksNow()).toBe(before.rows);
        const read = await readAs(OFFICER());
        expect(read.staffNoteLinks?.adminNotes?.[1]).toMatchObject({ link: { kind: 'page', id: P.open, nid: nidOf(before.admin) } });
    });

    it("one write a note carries its words and its rows: no write of the note alone, none of the rows alone", async () => {
        await save({ adminNotes: `A [[page:${P.open}|Open]].`, personnelNotes: `P [[page:${P.open}|Open]].`, jobTitle: 'Quartermaster' }, OFFICER());
        const writes = h.world.requests.filter((r) => r.calls.some(([verb]) => verb === 'update' || verb === 'upsert' || verb === 'delete' || verb === 'insert'));
        expect(writes.filter((r) => r.table === 'wiki_page_links')).toEqual([]);
        const notePatch = (patch: unknown) => typeof patch === 'object' && patch !== null && ('admin_notes' in patch || 'personnel_notes' in patch);
        expect(writes.filter((r) => r.table === 'users' && r.calls.some(([verb, patch]) => verb === 'update' && notePatch(patch)))).toEqual([]);
        expect(subject().job_title).toBe('Quartermaster');
        expect(h.world.rpcs.filter((c) => c.fn === 'wiki_write_text_source').map((c) => [c.args.p_org, c.args.p_from_kind, c.args.p_from_id, c.args.p_texts]))
            .toEqual([[org, 'staff_note', ADMIN_SRC, { admin_notes: subject().admin_notes }], [org, 'staff_note', PERSONNEL_SRC, { personnel_notes: subject().personnel_notes }]]);
    });

    it("the save's other fields still save; only a walked note waits for its rows", async () => {
        const restore = failRowsWrite();
        await expect(save({ jobTitle: 'Armourer', adminNotes: `See [[page:${P.open}|Open]].` }, OFFICER())).rejects.toThrow();
        restore();
        expect(subject().job_title).toBe('Armourer');
        expect(subject().admin_notes).toBeNull();
        expect(rowsOf(ADMIN_SRC)).toEqual([]);
    });

    it('while v16-upgrade.sql has not run a note carrying links is refused in words with nothing of it written; a note without links saves', async () => {
        await save({ adminNotes: `A [[page:${P.open}|Open]].` }, OFFICER());
        const before = { admin: subject().admin_notes, rows: linksNow() };
        const restore = without052();
        await expect(save({ adminNotes: 'Plain words now.' }, OFFICER())).rejects.toThrow(WIKI_TEXT_LINKS_UNAVAILABLE_WORDS);
        await expect(save({ personnelNotes: `P [[page:${P.open}|Open]].` }, OFFICER())).rejects.toThrow(WIKI_TEXT_LINKS_UNAVAILABLE_WORDS);
        expect([subject().admin_notes, subject().personnel_notes, linksNow()]).toEqual([before.admin, null, before.rows]);
        await save({ personnelNotes: 'No links at all.' }, OFFICER());
        restore();
        expect(subject().personnel_notes).toBe('No links at all.');
    });

    it("org-scoped inside: a member or a page target that is not this org's is a SecurityDenial with nothing written", async () => {
        const before = linksNow();
        await expect(writeTextAndLinks(org, 'staff_note', 'admin:999999', { admin_notes: 'x' }, [])).rejects.toBeInstanceOf(SecurityDenial);
        await expect(writeTextAndLinks(org, 'staff_note', ADMIN_SRC, { admin_notes: 'x' },
            [{ nid: 'nidForeign01', to_kind: 'page', to_id: P.foreign, label: null, removed: false }])).rejects.toBeInstanceOf(SecurityDenial);
        await expect(writeTextAndLinks(OTHER, 'staff_note', ADMIN_SRC, { admin_notes: 'x' }, [])).rejects.toBeInstanceOf(SecurityDenial);
        expect(subject().admin_notes).toBeNull();
        expect(linksNow()).toBe(before);
    });
});

describe("the reads: the reader's projection, only where the note itself is readable", () => {
    beforeEach(async () => {
        await save({ adminNotes: `Admin: [[page:${P.l3}|Doctrine]], [[page:${P.open}|Open]] and [[operation:${OP.l3}|Deep]].` }, OFFICER());
        await save({ personnelNotes: `Personnel: [[page:${P.l3}|Doctrine]].` }, OFFICER());
    });

    it('a reader who may not read a note gets neither the note nor its links', async () => {
        const plain = await readAs(PLAIN());
        expect(plain.adminNotes).toBeUndefined();
        expect(plain.personnelNotes).toBeUndefined();
        expect(plain.staffNoteLinks).toBeUndefined();
        expect(plain.staffNoteLinksUnavailable).toBeUndefined();
        const admin = await readAs(ADMIN_LOW());
        expect(admin.personnelNotes).toBeUndefined();
        expect(admin.staffNoteLinks?.personnelNotes).toBeUndefined();
        expect(Object.keys(admin.staffNoteLinks ?? {})).toEqual(['adminNotes']);
        const nids = [0, 1, 2].map((i) => nidOf(subject().admin_notes, i));
        expect(admin.adminNotes).toBe(`Admin: [[page#${nids[0]}]], [[page:${P.open}#${nids[1]}|Open page]] and [[operation#${nids[2]}]].`);
        expect(editableTextOf(admin.staffNoteLinks?.adminNotes ?? [])).toBe(admin.adminNotes);
        const words = JSON.stringify(admin);
        for (const planted of [P.l3, OP.l3, PLANTED.l3Title, PLANTED.l3OpName, nidOf(subject().personnel_notes)]) expect(words).not.toContain(planted);
    });

    it("each link through its own kind's gate: the cleared reader reads them live, a reader without wiki:view reads no page", async () => {
        const high = await readAs(OFFICER());
        expect(high.staffNoteLinks?.adminNotes?.filter((s) => 'link' in s)).toEqual([
            { link: { kind: 'page', nid: nidOf(subject().admin_notes, 0), id: P.l3, title: PLANTED.l3Title, meta: 'plain' } },
            { link: { kind: 'page', nid: nidOf(subject().admin_notes, 1), id: P.open, title: 'Open page', meta: 'doctrine' } },
            { link: expect.objectContaining({ kind: 'operation', nid: nidOf(subject().admin_notes, 2), id: OP.l3, title: PLANTED.l3OpName }) },
        ]);
        const noWiki = await readAs({ ...OFFICER(), permissions: OFFICER().permissions.filter((p) => p !== 'wiki:view') });
        const links = (noWiki.staffNoteLinks?.adminNotes ?? []).filter((s) => 'link' in s);
        expect(links.slice(0, 2)).toEqual([{ link: { kind: 'page', nid: nidOf(subject().admin_notes, 0) } }, { link: { kind: 'page', nid: nidOf(subject().admin_notes, 1) } }]);
        expect(JSON.stringify(links.slice(0, 2))).not.toMatch(new RegExp(`${P.l3}|${P.open}`));
    });

    it('the member reads their own personnel notes, as their projection, and never the admin notes', async () => {
        const self = await readAs(viewer(org, { id: SUBJECT, clearanceLevel: { level: 1 } }));
        expect(self.adminNotes).toBeUndefined();
        expect(self.personnelNotes).toBe(`Personnel: [[page#${nidOf(subject().personnel_notes)}]].`);
        expect(Object.keys(self.staffNoteLinks ?? {})).toEqual(['personnelNotes']);
        expect(JSON.stringify(self)).not.toContain(P.l3);
    });

    it("the projection asks the note's rule itself: a holder handed over unstripped loses the notes the reader may not read", async () => {
        const raw = userOf(subject());
        await projectStaffNotesForReader(org, PLAIN(), [raw]);
        expect(raw.adminNotes).toBeUndefined();
        expect(raw.personnelNotes).toBeUndefined();
        expect(raw.staffNoteLinks).toBeUndefined();
    });

    it('a reader of another org reads every link withheld', async () => {
        const out = userOf(subject());
        await projectStaffNotesForReader(org, { ...OFFICER(), organizationId: OTHER }, [out]);
        expect((out.staffNoteLinks?.adminNotes ?? []).filter((s) => 'link' in s).every((s) => 'link' in s && s.link.id === undefined)).toBe(true);
        expect(JSON.stringify(out)).not.toMatch(new RegExp(`${P.l3}|${P.open}|${OP.l3}`));
    });

    it('a failed read withholds every link and says so, never the stored tokens', async () => {
        const fail = h.world.failOn;
        h.world.failOn = (table, verb) => (table === 'wiki_page_links' ? { code: 'XX000', message: 'down' } : fail(table, verb));
        const out = await readAs(OFFICER());
        expect(out.staffNoteLinksUnavailable).toBe(true);
        expect(out.adminNotes).toBe(`Admin: [[page#${nidOf(subject().admin_notes, 0)}]], [[page#${nidOf(subject().admin_notes, 1)}]] and [[operation#${nidOf(subject().admin_notes, 2)}]].`);
        expect(JSON.stringify(out)).not.toMatch(new RegExp(`${P.l3}|${P.open}|${OP.l3}`));
    });

    it('a stored token with no row, a broken one and a cut one are never their characters', async () => {
        subject().admin_notes = `Old [[page:${P.l3}#plantedNid01]], [[page:${P.l3}|Doctrine]] and cut [[page:${P.l3}#abcdefabcdef|Operat`;
        for (const reader of [OFFICER(), ADMIN_LOW()]) {
            const out = await readAs(reader);
            expect(out.staffNoteLinks?.adminNotes).toEqual([
                { text: 'Old ' }, { link: { kind: 'page', nid: 'plantedNid01' } }, { text: ', ' }, { link: { kind: 'page' } }, { text: ' and cut ' }, { link: { kind: 'page' } },
            ]);
            const admin = JSON.stringify([out.adminNotes, out.staffNoteLinks?.adminNotes]);
            expect(admin).not.toContain(P.l3);
            expect(admin).not.toContain('Operat');
        }
    });

    it("a deleted page's red link (034's trigger) is withheld from a reader without the page kind's gate", async () => {
        const row = rowsOf(ADMIN_SRC).find((r) => r.to_id === P.open) as Row;
        Object.assign(row, { to_id: null, label: 'Open page' });
        const nid = String(row.nid);
        const reader = await readAs(OFFICER());
        expect(reader.staffNoteLinks?.adminNotes).toContainEqual({ link: { kind: 'page', nid, label: 'Open page' } });
        const noWiki = await readAs({ ...OFFICER(), permissions: OFFICER().permissions.filter((p) => p !== 'wiki:view') });
        expect(noWiki.staffNoteLinks?.adminNotes).toContainEqual({ link: { kind: 'page', nid } });
        expect(JSON.stringify(noWiki)).not.toContain('Open page');
    });

    /** `count` members whose admin notes sit at writeLinksFrom's cap (1,000 red rows each), the subject's rows after them. */
    const fillTheRoster = (count: number, base = 500): Row[] => {
        (h.world.tables.wiki_page_links as Row[]).filter((r) => r.from_kind === 'staff_note').forEach((r, i) => { r.id = 999990 + i; });
        const fillers: Row[] = [];
        for (let k = 0; k < count; k++) {
            const id = base + k;
            const filler: Row = { id, organization_id: org, name: `Filler ${k}`, display_name: null, role_id: ROLE.member, deleted_at: null, admin_notes: `[[page#f${k}x00000000|x]]`, personnel_notes: null };
            (h.world.tables.users as Row[]).push(filler);
            fillers.push(filler);
            for (let i = 0; i < 1000; i++) {
                (h.world.tables.wiki_page_links as Row[]).push({ id: 100000 + k * 1000 + i, organization_id: org, from_kind: 'staff_note', from_page_id: null, from_id: `admin:${id}`,
                    nid: `f${k}x${String(i).padStart(8, '0')}`, to_kind: 'page', to_id: null, label: 'x', removed: false, required: false });
            }
        }
        return fillers;
    };
    const readRoster = async (reader: ReturnType<typeof viewer>, rows: Row[]) => {
        const out = rows.map((r) => stripSensitiveUserFields(userOf(r), { id: reader.id, role: 'Member', permissions: reader.permissions }));
        await projectStaffNotesForReader(org, reader, out);
        return out;
    };

    it("past the roster batch's 5,000 link rows, a note whose rows were cut reads every link withheld and says so", async () => {
        // The rows come source by source; the fillers' sources (admin:100 to admin:104) sort before the subject's, so the
        // ceiling cuts the subject's.
        const roster = await readRoster(OFFICER(), [...fillTheRoster(5, 100), subject()]);
        const shown = roster[roster.length - 1];
        expect(shown.staffNoteLinksUnavailable).toBe(true);
        expect((shown.staffNoteLinks?.adminNotes ?? []).filter((s) => 'link' in s).every((s) => 'link' in s && s.link.id === undefined && s.link.title === undefined)).toBe(true);
        expect(JSON.stringify(shown)).not.toMatch(new RegExp(`${P.l3}|${P.open}|${OP.l3}`));
    });

    it('Past the ceiling a note read whole before it reads its links; only the note being read when it met it (and any not yet read) is cut', async () => {
        // admin:16 sorts before the fillers (admin:500 on): it is read whole, then four fillers; the fifth meets the ceiling.
        const roster = await readRoster(OFFICER(), [...fillTheRoster(5), subject()]);
        const shown = roster[roster.length - 1];
        expect((shown.staffNoteLinks?.adminNotes ?? []).some((s) => 'link' in s && s.link.id !== undefined)).toBe(true);
        expect(roster.slice(0, 4).map((r) => r.staffNoteLinksUnavailable === true)).toEqual([false, false, false, false]);
        expect(roster[4].staffNoteLinksUnavailable).toBe(true);
    });

    it('under the ceiling the same roster reads every link, and no member says Links unavailable', async () => {
        const roster = await readRoster(OFFICER(), [...fillTheRoster(4), subject()]);
        expect(roster.some((u) => u.staffNoteLinksUnavailable)).toBe(false);
        expect(roster[roster.length - 1].staffNoteLinks?.adminNotes?.[1]).toEqual({ link: expect.objectContaining({ kind: 'page', id: P.l3 }) });
    });

    it("the member's own record at boot and sign-in is their projection; the degraded boot withholds every link", async () => {
        const self = { ...userOf(subject()), permissions: [...ALL_VIEW], clearanceLevel: { level: 1 }, limitingMarkers: [] } as unknown as User;
        const shown = await projectSelfForReader(self);
        expect(shown.adminNotes).toBeUndefined();
        expect(shown.personnelNotes).toBe(`Personnel: [[page#${nidOf(subject().personnel_notes)}]].`);
        const degraded = projectSelfWithheld({ ...self, permissions: [...ALL_VIEW, 'admin:user:update'], clearanceLevel: { level: 3 } } as unknown as User);
        expect(degraded.staffNoteLinksUnavailable).toBe(true);
        expect(JSON.stringify(degraded)).not.toMatch(new RegExp(`${P.l3}|${P.open}|${OP.l3}`));
    });
});

describe('the note about yourself (lib/ownRecord.ts)', () => {
    it('one holding a link, sent back as it was read, is unchanged; an edit, another link or a cleared note is refused', async () => {
        await save({ adminNotes: `B [[page:${P.open}|Open]].` }, OFFICER_LOW(), U.high);
        const note = () => (h.world.tables.users as Row[]).find((u) => u.id === U.high)!.admin_notes as string;
        const stored = note();
        const given = `B [[page:${P.open}#${nidOf(stored)}|Open page]].`;
        await save({ adminNotes: given }, OFFICER(), U.high);
        expect(note()).toBe(stored);
        for (const adminNotes of [`${given} Edited.`, `B [[page:${P.open}|Open]].`, '']) {
            await expect(save({ adminNotes }, OFFICER(), U.high)).rejects.toMatchObject({ clientCode: 'OWN_NOTES' });
        }
        expect(note()).toBe(stored);
    });
});

describe("the delete keeps both notes' rows: a member removed and returning reads and saves every link whole", () => {
    it('removed: the rows stay and Linked from names them no more; back: every link reads live and the next save keeps it', async () => {
        await save({ adminNotes: `See [[page:${P.open}|Open]] then more.`, personnelNotes: `P [[page:${P.open}|Open]].` }, OFFICER());
        await save({ adminNotes: `B [[page:${P.open}|Open]].` }, OFFICER_LOW(), U.high);
        const adminNid = nidOf(subject().admin_notes);
        const personnelNid = nidOf(subject().personnel_notes);
        await deleteUser(SUBJECT, org).catch(() => undefined);
        expect(subject().deleted_at).toBeTruthy();
        expect(rowsOf(ADMIN_SRC).map((r) => [r.nid, r.to_id, r.removed])).toEqual([[adminNid, P.open, false]]);
        expect(rowsOf(PERSONNEL_SRC).map((r) => [r.nid, r.to_id, r.removed])).toEqual([[personnelNid, P.open, false]]);
        expect(rowsOf(`admin:${U.high}`)).toHaveLength(1);
        const linked = () => readStaffNoteBacklinks(org, OFFICER(), P.open);
        expect((await linked() as { items?: Array<{ memberId: number }> }).items?.map((i) => i.memberId)).toEqual([U.high]);
        // Back: sign-in reactivates the same row, its notes kept (the fake world cannot answer the result's profile embed,
        // so the call's own read fails after the row is restored).
        await reactivateUser(SUBJECT, { name: 'Owner Sixteen' }, org).catch(() => undefined);
        expect(subject().deleted_at).toBeNull();
        expect(await linked()).toMatchObject({ state: 'ok', items: expect.arrayContaining([expect.objectContaining({ memberId: SUBJECT, admin: true, personnel: true })]) });
        const given = await readAs(OFFICER());
        expect(given.adminNotes).toBe(`See [[page:${P.open}#${adminNid}|Open page]] then more.`);
        expect(given.staffNoteLinksUnavailable).toBeUndefined();
        // An edit elsewhere in the box, saved as given: the link and its target stay.
        await save({ adminNotes: `${given.adminNotes} Edited.`, personnelNotes: given.personnelNotes }, OFFICER());
        expect(subject().admin_notes).toBe(`See [[page:${P.open}#${adminNid}]] then more. Edited.`);
        expect(subject().personnel_notes).toBe(`P [[page:${P.open}#${personnelNid}]].`);
        expect(rowsOf(ADMIN_SRC).map((r) => [r.nid, r.to_id, r.removed])).toEqual([[adminNid, P.open, false]]);
        expect(rowsOf(PERSONNEL_SRC).map((r) => [r.nid, r.to_id, r.removed])).toEqual([[personnelNid, P.open, false]]);
    });
});
