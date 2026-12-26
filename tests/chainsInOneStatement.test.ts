import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The boot's chains collapsed (the performance pass, the boot's reads that wait in a row), over a PostgREST evaluator answered a
// wave at a time, so a wave is one round trip:
//   - a source kind's link rows are one statement when its first page says it holds them all, pages to an empty page when it
//     does not (a short page may be the server's own cut), and the kinds an answer names are read together;
//   - the hr bundle: a member's own lists beside its config; a case-file holder's case list, the columns that judge it and its
//     subjects' org in ONE read, with the reader's standing beside it, then their rows on the cases, then everything the cases
//     reached need together. A database that cannot embed it, or a read that failed, is the pieces and their rules: the same
//     answer (tests/interviewV15Recusal.test.ts runs caseAccess's own rules over both).
// =============================================================================

type Row = Record<string, unknown>;
interface Fake { tables: Record<string, Row[]>; calls: Array<{ table: string; filters: Array<[string, ...unknown[]]> }>; supabase: { from(t: string): unknown }; failOn(t: string, n: number, code?: string): void; maxRows: number; logic: boolean; project: boolean }
const h = vi.hoisted(() => ({ fake: null as unknown as Fake, noCounts: false }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { heldFrom } = await import('./helpers/statementWaves');
    const from = (t: string) => {
        const b = h.fake.supabase.from(t) as { select: (c: string, o?: { head?: boolean }) => unknown; or: (tree: string) => unknown };
        // The evaluator reads a logic tree's values bare; the keyset quotes its own.
        const or = b.or;
        b.or = (tree) => or(tree.replaceAll('"', ''));
        if (!h.noCounts) return b;
        const select = b.select;
        b.select = (c, o) => select(c, o?.head ? o : undefined);
        return b;
    };
    return {
        supabase: { from: heldFrom(from), rpc: async () => ({ data: null, error: null }) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

import { makeFakePostgrest } from './helpers/fakePostgrest';
import { countOf, inWaves, waveOf } from './helpers/statementWaves';
import { cache } from '../lib/cache';
import { readLinkRows } from '../lib/db/wikiLinks';
import { projectTextsForReader } from '../lib/db/wikiTextLinks';
import { getHRState } from '../lib/db/hr';

const ORG = 'a0000000-0000-4000-8000-00000000000a';
const ROLES = ['Client', 'Member', 'Dispatcher', 'Admin'].map((name, i) => ({ id: i + 1, organization_id: ORG, name, is_system: true }));
const uuid = (n: number): string => `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

beforeEach(() => {
    cache.clear();
    h.noCounts = false;
    h.fake = Object.assign(makeFakePostgrest(), { logic: true }) as unknown as Fake;
    h.fake.tables.roles = ROLES.map((r) => ({ ...r }));
    h.fake.tables.organizations = [{ id: ORG, features: {} }];
});

describe('the link rows', () => {
    const link = (n: number, fromId: string, over: Row = {}): Row => ({ id: n, organization_id: ORG, from_kind: 'op_order', from_id: fromId, nid: `nid${String(n).padStart(6, '0')}`, to_kind: 'page', to_id: uuid(n), label: null, removed: false, ...over });
    const sources = [uuid(901), uuid(902), uuid(903)];
    const seed = (n: number) => { h.fake.tables.wiki_page_links = [...Array.from({ length: n }, (_, i) => link(i + 1, sources[i % 3])), link(500, sources[0], { organization_id: 'elsewhere' }), link(501, sources[0], { from_kind: 'debrief' })]; };
    const read = async () => [...await readLinkRows(ORG, 'op_order', sources)].map(([id, rows]) => [id, [...rows.keys()].sort()] as const).sort();
    const reads = () => h.fake.calls.filter((c) => c.table === 'wiki_page_links').length;

    it('a kind whose first page holds them all is one statement', async () => {
        seed(7);
        const rows = await read();
        expect(rows.map(([, nids]) => nids.length)).toEqual([3, 2, 2]);
        expect(reads()).toBe(1);
    });

    it('no rows is one statement', async () => {
        seed(0);
        expect(await read()).toEqual([]);
        expect(reads()).toBe(1);
    });

    it('a page the server cut short is never the end: every row is read, to the empty page', async () => {
        seed(7);
        const whole = await read();
        h.fake.calls = [];
        h.fake.maxRows = 3;
        expect(await read()).toEqual(whole);
        expect(reads()).toBe(4);
    });

    it('a count that did not come back believes nothing: the pages are read to the empty one', async () => {
        seed(7);
        const whole = await read();
        h.fake.calls = [];
        h.noCounts = true;
        expect(await read()).toEqual(whole);
        expect(reads()).toBe(2);
    });

    it('a failed read throws', async () => {
        seed(7);
        h.fake.failOn('wiki_page_links', 1);
        await expect(read()).rejects.toThrow('could not read the link rows');
    });

    it('an order and a debrief: both kinds together, then what they name', async () => {
        h.fake.tables.wiki_page_links = [link(1, sources[0]), link(2, sources[1], { from_kind: 'debrief' })];
        h.fake.tables.wiki_pages = [1, 2].map((n) => ({ id: uuid(n), organization_id: ORG, title: `Page ${n}`, template: 'plain', classification_level: 0, unheld: null }));
        const token = (n: number) => `See [[page:${uuid(n)}#nid${String(n).padStart(6, '0')}]].`;
        const { answer, waves } = await inWaves(() => projectTextsForReader(ORG, { id: 5, roleId: 2, permissions: ['wiki:view'], clearanceLevel: { level: 0 }, limitingMarkers: [] } as never, [
            { text: token(1), source: { fromKind: 'op_order', fromId: sources[0] } }, { text: token(2), source: { fromKind: 'debrief', fromId: sources[1] } },
        ]));
        expect(waves[0]).toEqual(['wiki_page_links', 'wiki_page_links']);
        expect(countOf(waves, 'wiki_page_links')).toBe(2);
        expect(JSON.stringify(answer)).toContain('Page 1');
        expect(JSON.stringify(answer)).toContain('Page 2');
    });
});

describe('the hr bundle', () => {
    const ME = 5;
    const user = (id: number, over: Row = {}): Row => ({ id, organization_id: ORG, role_id: 2, unit_id: 70, departed_at: null, deleted_at: null, ...over });
    const person = (id: number | null, org = ORG) => (id === null ? null : { id, organization_id: org });
    /** A Routine case; `judged` carries what the one read embeds. */
    const kase = (n: number, over: Row, judged: boolean): Row => {
        const row: Row = {
            id: uuid(n), organization_id: ORG, kind: 'application', sensitivity: 'routine', subject_user_id: null, linked_user_id: null, assigned_recruiter_id: null, status: 'New',
            complainant_user_id: null, complainant_withheld: false, outcome: null, ladder_stage: null, court_from_stage: null, ban_id: null, stage_due_at: null,
            applicant_name: `A${n}`, applicant_discord_id: null, rsi_handle: `h${n}`, referral_source: 'SELF', notes: 'the notes', vetting_data: null,
            created_at: `2026-11-${String(n).padStart(2, '0')}T00:00:00Z`, updated_at: '2026-11-01T00:00:00Z', ...over,
        };
        if (!judged) return row;
        const linked = h.fake.tables.users.find((u) => u.id === row.linked_user_id);
        const subject = h.fake.tables.users.find((u) => u.id === row.subject_user_id && u.organization_id === ORG);
        return { ...row, case_subject: person((subject?.id as number) ?? null), case_linked: linked ? person(linked.id as number, linked.organization_id as string) : null };
    };
    function seed(judged: boolean) {
        const t = h.fake.tables;
        t.users = [user(ME), user(6), user(7, { unit_id: 71 }), user(8), user(99, { organization_id: 'elsewhere' })];
        t.units = [{ id: 70, organization_id: ORG, parent_unit_id: null, leader_id: null }, { id: 71, organization_id: ORG, parent_unit_id: null, leader_id: ME }];
        t.hr_applications = [
            kase(1, { linked_user_id: 6 }, judged), kase(2, { subject_user_id: 8, kind: 'conduct' }, judged), kase(3, {}, judged),
            // Not theirs to list: their own, one whose subject's unit they lead, one whose linked user is another org's.
            kase(4, { linked_user_id: ME }, judged), kase(5, { subject_user_id: 7, kind: 'conduct' }, judged), kase(6, { linked_user_id: 99 }, judged),
            // Not the list's at all, though they hold a writing row on the first: a tier, a kind, another org.
            kase(7, { sensitivity: 'sealed' }, judged), kase(8, { kind: 'ban_appeal' }, judged), kase(9, { organization_id: 'elsewhere' }, judged),
        ];
        t.hr_transfer_requests = [];
        t.hr_application_logs = [];
        t.hr_interviews = [];
        for (const k of ['hr_case_access', 'hr_case_glass', 'hr_case_overrides', 'organization_bans', 'hr_interview_templates', 'hr_job_postings', 'personnel_positions']) t[k] = [];
        t.hr_case_access = [7, 8].map((n) => ({ organization_id: ORG, case_id: uuid(n), user_id: ME, can_write: true, removed_at: null }));
    }
    const HOLDER = { id: ME, permissions: ['hr:recruiter'] } as never;
    const MEMBER = { id: ME, permissions: ['hr:view'] } as never;
    const ids = (r: Awaited<ReturnType<typeof getHRState>>) => r.hr.applicants?.map((a) => a.id).sort();

    it('a member\'s own lists are out beside the config, the interviews after the applications they hang off', async () => {
        seed(false);
        const { answer, waves } = await inWaves(() => getHRState(ORG, MEMBER));
        expect(waves[0]).toEqual(expect.arrayContaining(['hr_applications', 'hr_transfer_requests', 'hr_interview_templates', 'hr_job_postings', 'personnel_positions']));
        expect(waveOf(waves, 'hr_interviews')).toBe(1);
        expect(ids(answer)).toEqual([uuid(4)]);
    });

    it('a member whose config could not be read is refused the slice as before, and nothing beside it is left unhandled', async () => {
        const unhandled: unknown[] = [];
        const heard = (e: unknown) => { unhandled.push(e); };
        process.on('unhandledRejection', heard);
        try {
            seed(false);
            h.fake.failOn('personnel_positions', 1);
            h.fake.failOn('hr_transfer_requests', 1);
            await expect(getHRState(ORG, MEMBER)).rejects.toThrow();
            for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
        } finally {
            process.off('unhandledRejection', heard);
        }
        expect(unhandled).toEqual([]);
    });

    it('a caller with no id reads the config alone', async () => {
        seed(false);
        const { answer, waves } = await inWaves(() => getHRState(ORG, { permissions: ['hr:view'] } as never));
        expect(answer.hr.applicants).toEqual([]);
        expect([countOf(waves, 'hr_applications'), countOf(waves, 'hr_transfer_requests')]).toEqual([0, 0]);
    });

    it('a holder\'s: the list, what judges it and their standing first; their rows on the cases; then the logs, the units and who is where together', async () => {
        seed(true);
        const { answer, waves } = await inWaves(() => getHRState(ORG, HOLDER));
        // The judged list, their own applications, the transfers, the standing (and the config).
        expect(waves[0].filter((t) => t === 'hr_applications')).toHaveLength(2);
        expect(waves[0]).toEqual(expect.arrayContaining(['hr_transfer_requests', 'users']));
        expect(waves[1]).toEqual(expect.arrayContaining(['hr_case_access', 'hr_case_glass', 'hr_case_overrides']));
        // The org's recusal scope is read with the units, in the same wave: never a wave of its own.
        expect(waves[2]).toEqual(['hr_application_logs', 'hr_application_logs', 'settings', 'units', 'users']);
        expect(countOf(waves, 'hr_applications')).toBe(2);
        expect(ids(answer)).toEqual([uuid(1), uuid(2), uuid(3), uuid(4)]);
        const text = JSON.stringify(answer);
        expect(text).not.toContain('case_subject');
        expect(text).not.toContain('complainant');
    });

    it('under Direct lead only, the standing of the leads the walks weigh is ONE wave, straight after the units; the whole chain reads none', async () => {
        // The leads' ids come from the units (no relation joins units.leader_id to users), so their standing is the next
        // wave, strict like the rest; the wave is their rows and their bans for good, read together.
        seed(true);
        const chain = await inWaves(() => getHRState(ORG, HOLDER));
        seed(true);
        h.fake.tables.settings = [{ organization_id: ORG, key: 'peopleOpsRecusal', value: { scope: 'direct' } }];
        const direct = await inWaves(() => getHRState(ORG, HOLDER));
        expect(direct.waves[2]).toEqual(chain.waves[2]);
        expect(direct.waves[3]).toEqual(['organization_bans', 'users']);
        expect(countOf(direct.waves, 'users')).toBe(countOf(chain.waves, 'users') + 1);
        expect(countOf(direct.waves, 'organization_bans')).toBe(countOf(chain.waves, 'organization_bans') + 1);
        expect(ids(direct.answer)).toEqual(ids(chain.answer));
    });

    it('is the pieces\' answer, to the byte, with fewer statements', async () => {
        seed(true);
        const one = await inWaves(() => getHRState(ORG, HOLDER));
        seed(false);
        const pieces = await inWaves(() => getHRState(ORG, HOLDER));
        expect(JSON.stringify(one.answer)).toBe(JSON.stringify(pieces.answer));
        expect(one.waves.flat().length).toBeLessThan(pieces.waves.flat().length);
        expect(one.waves.length).toBeLessThan(pieces.waves.length);
    });

    it('the one read failing is the pieces, and their failing is what it was: no list, and no claim of one', async () => {
        seed(true);
        const whole = ids(await getHRState(ORG, HOLDER));
        h.fake.calls = [];
        // Reads of the table: the judged list, then their own applications.
        seed(false);
        h.fake.failOn('hr_applications', 3, '57014');
        expect(ids(await getHRState(ORG, HOLDER))).toEqual(whole);
        // Every read of it failing: the list falls back to empty (safeFetch, as it did), and their own list to no key at all.
        for (let n = 1; n <= 20; n++) h.fake.failOn('hr_applications', n, '57014');
        expect((await getHRState(ORG, HOLDER)).hr.applicants).toBeUndefined();
    });

    it('a departed holder, and one on the Client role, read none of it, and their rows on no case are asked for', async () => {
        for (const over of [{ departed_at: '2026-11-01T00:00:00Z' }, { role_id: 1 }]) {
            seed(true);
            Object.assign(h.fake.tables.users[0], over);
            const { answer, waves } = await inWaves(() => getHRState(ORG, HOLDER));
            expect(ids(answer)).toEqual([uuid(4)]);
            expect(countOf(waves, 'hr_case_access')).toBe(0);
        }
    });

    it('what the cases reached need failing takes the list off the answer, whichever it is', async () => {
        for (const [table, n] of [['hr_application_logs', 1], ['hr_application_logs', 2], ['units', 1], ['users', 2], ['hr_case_glass', 1]] as const) {
            h.fake = Object.assign(makeFakePostgrest(), { logic: true }) as unknown as Fake;
            h.fake.tables.roles = ROLES.map((r) => ({ ...r }));
            seed(true);
            h.fake.failOn(table, n);
            const { hr } = await getHRState(ORG, HOLDER);
            expect(hr.applicants, `${table} ${n}`).toBeUndefined();
        }
    });
});
