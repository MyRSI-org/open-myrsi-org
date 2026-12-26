import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { makeGovDb, type Row } from './fixtures/govClockDb';

// =============================================================================
// How long Government's texts may be, held on the server
// =============================================================================
// Every writer of a Government text through its real function over the row store: at its bound it is saved; one character past,
// a value that is no text, or a NUL is a 400 in words with NOTHING written. A rich document is held by its size as stored. The
// bounds are the forms' own, so what a screen lets a person type is always saved.

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/govClockDb').GovDb }));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Row) => h.db.client.rpc(fn, a) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    broadcastToOrg: async () => undefined,
}));
vi.mock('../lib/db/notifications', () => ({ notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })), resolveNotifications: async () => 0 }));

const legislation = await import('../lib/db/government/legislation');
const elections = await import('../lib/db/government/elections');
const orders = await import('../lib/db/government/orders');
const structure = await import('../lib/db/government/structure');
const { GOV_TEXT_MAX, GOV_DOC_BYTES_MAX } = await import('../lib/db/government/textLimits');
const { RenderableDenial, isOpaqueServerError } = await import('../lib/errors');

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const ME = 101;
const ALL = ['gov:view', 'gov:participate', 'gov:manage', 'gov:admin', 'gov:electoral_officer', 'admin:access'];
const actor = { id: ME, roleId: 2, permissions: ALL } as never;

beforeEach(() => {
    h.db = makeGovDb({
        users: [{ id: ME, organization_id: ORG, name: 'Senator' }],
        government_configs: [{ id: 'c1', organization_id: ORG, government_type: 'custom', name: 'Government' }],
        government_branches: [{ id: 3, organization_id: ORG, name: 'Senate', archived_at: null, sort_order: 10 }],
        government_positions: [{
            id: 1, organization_id: ORG, name: 'Senator', branch_id: 3, archived_at: null, fill_method: 'Elected', max_holders: 5, term_length_days: null,
            permissions_granted: [], can_propose_legislation: true, can_vote_legislation: true, can_call_elections: true, can_issue_orders: true, sort_order: 10,
        }],
        government_position_holders: [{ id: 1, organization_id: ORG, position_id: 1, user_id: ME, started_at: '2026-01-01T00:00:00Z', ended_at: null, term_ends_at: null }],
        government_legislation: [
            { id: 7, organization_id: ORG, title: 'Draft', body: '', status: 'Draft', author_id: ME },
            { id: 8, organization_id: ORG, title: 'Open', body: '', status: 'Debate', author_id: ME },
        ],
        government_legislation_comments: [],
        government_motions: [],
        government_elections: [
            { id: 20, organization_id: ORG, position_id: 1, title: 'Standing', status: 'Candidacy', candidacy_end: null, nominations_closed_at: null, parent_election_id: null },
            { id: 21, organization_id: ORG, position_id: 1, title: 'Drafted', status: 'Draft', flag_reason: null },
        ],
        government_election_candidates: [],
        government_orders: [{ id: 'o1', organization_id: ORG, issuer_user_id: ME, issuer_position_id: 1, status: 'draft', title: 'T', body: 'B', applies_to_all: true }],
        government_order_scopes: [],
    });
});

const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const order = { issuerPositionId: 1, title: 'Curfew', body: 'Lights out.', appliesToAll: true };
const any = (v: unknown) => v as never;

type Case = [name: string, max: number, table: string, column: string, save: (value: unknown) => Promise<unknown>];
const TEXTS: Case[] = [
    ['a comment', GOV_TEXT_MAX.comment, 'government_legislation_comments', 'content', (v) => legislation.addLegislationComment(8, ME, any(v), ORG)],
    ["a candidate's statement", GOV_TEXT_MAX.statement, 'government_election_candidates', 'platform_statement', (v) => elections.declareCandidacy(20, ME, any(v), ORG)],
    ["a new bill's title", GOV_TEXT_MAX.title, 'government_legislation', 'title', (v) => legislation.createLegislation({ userId: ME, title: any(v), body: any('') }, ORG)],
    ["a new bill's summary", GOV_TEXT_MAX.billSummary, 'government_legislation', 'summary', (v) => legislation.createLegislation({ userId: ME, title: 'A bill', summary: any(v) }, ORG)],
    ["a bill's title, edited", GOV_TEXT_MAX.title, 'government_legislation', 'title', (v) => legislation.updateLegislation(7, { title: any(v) }, ORG, ME)],
    ["a bill's summary, edited", GOV_TEXT_MAX.billSummary, 'government_legislation', 'summary', (v) => legislation.updateLegislation(7, { summary: any(v) }, ORG, ME)],
    ["a motion's title", GOV_TEXT_MAX.title, 'government_motions', 'title', (v) => legislation.createMotion(any({ title: v }), ORG, actor)],
    ["an election's title", GOV_TEXT_MAX.title, 'government_elections', 'title', (v) => elections.createElection(any({ positionId: 1, title: v }), ORG, actor)],
    ["an election's description", GOV_TEXT_MAX.description, 'government_elections', 'description', (v) => elections.createElection(any({ positionId: 1, title: 'E', description: v }), ORG, actor)],
    ["an election's kind", GOV_TEXT_MAX.kind, 'government_elections', 'election_type', (v) => elections.createElection(any({ positionId: 1, title: 'E', electionType: v }), ORG, actor)],
    ["an election's title, edited", GOV_TEXT_MAX.title, 'government_elections', 'title', (v) => elections.updateElection(21, { title: any(v) }, ORG, ME, actor)],
    ["an election's description, edited", GOV_TEXT_MAX.description, 'government_elections', 'description', (v) => elections.updateElection(21, { description: any(v) }, ORG, ME, actor)],
    ["an order's number", GOV_TEXT_MAX.orderNumber, 'government_orders', 'number', (v) => orders.createGovernmentOrder({ ...order, number: any(v) }, ME, ORG)],
    ["an order's title", GOV_TEXT_MAX.orderTitle, 'government_orders', 'title', (v) => orders.createGovernmentOrder({ ...order, title: any(v) }, ME, ORG)],
    ["an order's preamble", GOV_TEXT_MAX.orderPreamble, 'government_orders', 'preamble', (v) => orders.createGovernmentOrder({ ...order, preamble: any(v) }, ME, ORG)],
    ["an order's body", GOV_TEXT_MAX.orderBody, 'government_orders', 'body', (v) => orders.createGovernmentOrder({ ...order, body: any(v) }, ME, ORG)],
    ["an order's rationale", GOV_TEXT_MAX.orderRationale, 'government_orders', 'rationale', (v) => orders.createGovernmentOrder({ ...order, rationale: any(v) }, ME, ORG)],
    ["a drafted order's number, edited", GOV_TEXT_MAX.orderNumber, 'government_orders', 'number', (v) => orders.updateGovernmentOrder('o1', { number: any(v) }, ME, ORG)],
    ["a drafted order's body, edited", GOV_TEXT_MAX.orderBody, 'government_orders', 'body', (v) => orders.updateGovernmentOrder('o1', { body: any(v) }, ME, ORG)],
    ["a branch's name", GOV_TEXT_MAX.structureName, 'government_branches', 'name', (v) => structure.createGovernmentBranch({ name: any(v) }, ORG)],
    ["a branch's description", GOV_TEXT_MAX.description, 'government_branches', 'description', (v) => structure.createGovernmentBranch({ name: 'House', description: any(v) }, ORG)],
    ["a branch's type", GOV_TEXT_MAX.kind, 'government_branches', 'branch_type', (v) => structure.createGovernmentBranch({ name: 'House', branchType: any(v) }, ORG)],
    ["a branch's name, edited", GOV_TEXT_MAX.structureName, 'government_branches', 'name', (v) => structure.updateGovernmentBranch(3, { name: any(v) }, ORG)],
    ["a branch's type, edited", GOV_TEXT_MAX.kind, 'government_branches', 'branch_type', (v) => structure.updateGovernmentBranch(3, { branchType: any(v) }, ORG)],
    ["a branch's icon, edited", GOV_TEXT_MAX.kind, 'government_branches', 'icon', (v) => structure.updateGovernmentBranch(3, { icon: any(v) }, ORG)],
    ["an office's name", GOV_TEXT_MAX.structureName, 'government_positions', 'name', (v) => structure.createGovernmentPosition({ name: any(v) }, ORG, actor)],
    ["an office's description", GOV_TEXT_MAX.description, 'government_positions', 'description', (v) => structure.createGovernmentPosition({ name: 'Clerk', description: any(v) }, ORG, actor)],
    ["how an office is filled", GOV_TEXT_MAX.kind, 'government_positions', 'fill_method', (v) => structure.createGovernmentPosition({ name: 'Clerk', fillMethod: any(v) }, ORG, actor)],
    ["how an office is filled, edited", GOV_TEXT_MAX.kind, 'government_positions', 'fill_method', (v) => structure.updateGovernmentPosition(1, { fillMethod: any(v) }, ORG, actor)],
    ["an office's description, edited", GOV_TEXT_MAX.description, 'government_positions', 'description', (v) => structure.updateGovernmentPosition(1, { description: any(v) }, ORG, actor)],
];

const refusal = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as Error);

describe.each(TEXTS)('%s', (_name, max, table, column, save) => {
    it(`is saved at ${max} characters`, async () => {
        const text = 'é'.repeat(max);
        await save(text);
        expect(h.db.tables[table].map((r) => r[column])).toContain(text);
    });
    it.each<[string, unknown]>([
        ['one character more', 'x'.repeat(max + 1)], ['four megabytes', 'x'.repeat(4 * 1024 * 1024)],
        ['spaces that would be stored', `x${' '.repeat(max * 2)}`], ['a list', ['x']], ['an object', { x: 1 }], ['a number', 7], ['a NUL', 'a\0b'],
    ])('%s is refused in words, and nothing is written', async (_what, value) => {
        const e = await refusal(save(value));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ httpStatus: 400, clientCode: 'GOV_TEXT' });
        expect(isOpaqueServerError(e)).toBe(false);
        expect(e?.message.length).toBeLessThan(120);
        expect(h.db.writes()).toEqual([]);
    });
});

describe('a rich document is held by its size as stored', () => {
    const DOCS: Array<[string, (d: unknown) => Promise<unknown>]> = [
        ['a new bill', (d) => legislation.createLegislation({ userId: ME, title: 'A bill', body: any(d) }, ORG)],
        ['a bill, edited', (d) => legislation.updateLegislation(7, { body: any(d) }, ORG, ME)],
        ["a motion's explanation", (d) => legislation.createMotion(any({ title: 'M', description: d }), ORG, actor)],
        ['the constitution', (d) => structure.updateConstitution(d, ORG)],
        ['the constitution, with the settings', (d) => structure.upsertGovernmentConfig({ constitutionContent: any(d) }, ORG)],
    ];
    it.each(DOCS)('%s: a long one is saved, one past the size is refused, as blocks or as plain text', async (_name, save) => {
        for (const past of [doc('é'.repeat(GOV_DOC_BYTES_MAX / 2)), doc('x'.repeat(4 * 1024 * 1024))]) {
            const e = await refusal(save(past));
            expect(e).toMatchObject({ httpStatus: 400, clientCode: 'GOV_TEXT' });
            expect(e?.message).toMatch(/is too large to save\. Shorten it and try again\.$/);
        }
        expect(h.db.writes()).toEqual([]);
        await save(doc('x'.repeat(GOV_DOC_BYTES_MAX - 1000)));
        expect(h.db.writes().length).toBeGreaterThan(0);
    });
    it('a bill and a motion sent as plain text are held too', async () => {
        const text = 'x'.repeat(GOV_DOC_BYTES_MAX + 1);
        expect(await refusal(legislation.createLegislation({ userId: ME, title: 'A bill', body: any(text) }, ORG))).toMatchObject({ clientCode: 'GOV_TEXT' });
        expect(await refusal(legislation.updateLegislation(7, { body: any(text) }, ORG, ME))).toMatchObject({ clientCode: 'GOV_TEXT' });
        expect(await refusal(legislation.createMotion(any({ title: 'M', description: text }), ORG, actor))).toMatchObject({ clientCode: 'GOV_TEXT' });
        expect(h.db.writes()).toEqual([]);
    });
});

describe('the bounds are never tighter than the forms', () => {
    const at = (file: string) => readFileSync(new URL(`../components/views/${file}`, import.meta.url), 'utf8');
    const maxOn = (file: string, needle: string): number => {
        const line = at(file).split('\n').find((l) => l.includes(needle) && l.includes('maxLength='));
        const said = /maxLength=\{(\w+)\}/.exec(line ?? '')?.[1] ?? '';
        return /^\d+$/.test(said) ? Number(said) : Number(new RegExp(`const ${said} = ([\\d_]+)`).exec(at(file))?.[1].replaceAll('_', ''));
    };
    it.each<[string, string, number]>([
        ['government/LegislationDetailView.tsx', 'value={comment}', GOV_TEXT_MAX.comment],
        ['government/elections/ElectionRecordPage.tsx', 'value={statement}', GOV_TEXT_MAX.statement],
        ['government/legislation/BillEditor.tsx', 'value={title}', GOV_TEXT_MAX.title],
        ['government/legislation/BillEditor.tsx', 'value={summary}', GOV_TEXT_MAX.billSummary],
        ['government/motions/MotionEditor.tsx', 'value={title}', GOV_TEXT_MAX.title],
        ['government/orders/OrderEditor.tsx', 'value={number}', GOV_TEXT_MAX.orderNumber],
        ['government/orders/OrderEditor.tsx', 'value={title}', GOV_TEXT_MAX.orderTitle],
        ['government/orders/OrderEditor.tsx', 'value={preamble}', GOV_TEXT_MAX.orderPreamble],
        ['government/orders/OrderEditor.tsx', 'value={body}', GOV_TEXT_MAX.orderBody],
        ['government/orders/OrderEditor.tsx', 'value={rationale}', GOV_TEXT_MAX.orderRationale],
        ['admin/console/structure/government/BranchForm.tsx', 'value={d.name}', GOV_TEXT_MAX.structureName],
        ['admin/console/structure/government/BranchForm.tsx', 'value={d.description}', GOV_TEXT_MAX.description],
        ['admin/console/structure/government/OfficeForm.tsx', 'value={d.name}', GOV_TEXT_MAX.structureName],
        ['admin/console/structure/government/OfficeForm.tsx', 'value={d.description}', GOV_TEXT_MAX.description],
    ])('%s, %s', (file, needle, max) => {
        const form = maxOn(file, needle);
        expect(form).toBeGreaterThan(0);
        expect(form).toBeLessThanOrEqual(max);
    });
});

// A new writer of one of these tables is judged here: its texts are bounded where it takes them, or it takes none.
it('every file that inserts into a table holding these texts is one whose texts are bounded', () => {
    const dir = new URL('../lib/db/government/', import.meta.url);
    const inserts = /from\('(government_(?:legislation|legislation_comments|motions|orders|elections|election_candidates|branches|positions|configs))'\)\s*\.insert\(/g;
    const seen = readdirSync(dir).filter((f) => f.endsWith('.ts')).flatMap((f) =>
        [...readFileSync(new URL(f, dir), 'utf8').matchAll(inserts)].map((m) => `${f}: ${m[1]}`));
    expect([...new Set(seen)].sort()).toEqual([
        // The runoff the count calls: its title and field come from the election it follows.
        'electionClock.ts: government_election_candidates', 'electionClock.ts: government_elections',
        'elections.ts: government_election_candidates', 'elections.ts: government_elections',
        'legislation.ts: government_legislation', 'legislation.ts: government_legislation_comments', 'legislation.ts: government_motions',
        'orders.ts: government_orders',
        'structure.ts: government_branches', 'structure.ts: government_configs', 'structure.ts: government_positions',
    ]);
});
