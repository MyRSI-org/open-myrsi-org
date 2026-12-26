// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
//   - a draft not saved for 90 days goes; one saved inside the 90 days stays, whenever it was first made;
//   - an editor's claim a day old goes; a fresher one stays (a claim past 90 seconds is already never read);
//   - a backlog past the server row cap clears in one run; every delete names the age itself;
//   - what went is ONE count line per org per kind, never a draft, page or member id;
//   - never throws: a failed read deletes nothing.
// =============================================================================

import type { FakeDb, Row } from './fixtures/sweepFakeDb';

const h = vi.hoisted(() => {
    const logger: Record<string, unknown> = {};
    for (const k of ['debug', 'info', 'warn', 'error']) logger[k] = vi.fn();
    logger.child = () => logger;
    return { db: null as unknown as FakeDb, logger };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/log.js', () => ({ log: h.logger }));
vi.mock('../lib/db/duty.js', () => ({ expireShifts: vi.fn() }));

import { makeFakeDb } from './fixtures/sweepFakeDb';
import { pruneWikiDraftsAndClaims, runDailyRetention } from '../lib/db/sweeps/retention';
import { WIKI_DRAFT_RETENTION_DAYS, WIKI_EDIT_CLAIM_RETENTION_DAYS } from '../lib/wiki/vocab';

const NOW = Date.parse('2026-10-21T03:10:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();
const ORG_A = '00000000-0000-4000-8000-00000000000a';
const ORG_B = '00000000-0000-4000-8000-00000000000b';
const draftId = (n: number) => `d4a0d4a0-0000-4000-8000-${String(n).padStart(12, '0')}`;
const pageId = (n: number) => `5a5a5a5a-0000-4000-8000-${String(n).padStart(12, '0')}`;
const draft = (n: number, org: string, savedMs: number): Row => ({
    id: draftId(n), organization_id: org, user_id: 100 + n, page_id: n % 2 ? pageId(n) : null, parent_page_id: null,
    title: `Draft ${n}`, template: 'plain', content: { type: 'doc', content: [] }, base_updated_at: null, saved_at: iso(savedMs),
});
const claim = (n: number, org: string, beatMs: number, user = 200 + n): Row => ({ organization_id: org, page_id: pageId(n), user_id: user, heartbeat_at: iso(beatMs) });
const drafts = () => (h.db.tables.wiki_page_drafts ?? []).map((r) => r.id).sort();
const claims = () => (h.db.tables.wiki_page_edit_claims ?? []).map((r) => `${String(r.page_id).slice(-3)}:${String(r.user_id)}`).sort();
const lines = () => (h.db.tables.sweep_actions ?? []) as Array<Record<string, unknown>>;

beforeEach(() => {
    h.db = makeFakeDb({ wiki_page_drafts: [], wiki_page_edit_claims: [], duty_watches: [], duty_shifts: [], sweep_actions: [], notifications: [] },
        { defaults: { sweep_actions: () => ({ created_at: new Date().toISOString() }) } });
});

describe('the drafts: 90 days after their last save', () => {
    it('a draft past 90 days goes; one saved inside them stays; another org\'s past them goes too', async () => {
        expect(WIKI_DRAFT_RETENTION_DAYS).toBe(90);
        h.db.tables.wiki_page_drafts.push(
            draft(1, ORG_A, NOW - 91 * DAY),            // goes
            draft(2, ORG_A, NOW - 90 * DAY - MIN),      // just past → goes
            draft(3, ORG_A, NOW - 90 * DAY + MIN),      // just inside → stays
            draft(4, ORG_B, NOW - HOUR),                // saved today → stays
            draft(5, ORG_B, NOW - 200 * DAY),           // another org → goes
        );
        const out = await pruneWikiDraftsAndClaims(90, 1, NOW);
        expect(out.drafts).toEqual({ total: 3, byOrg: { [ORG_A]: 2, [ORG_B]: 1 } });
        expect(drafts()).toEqual([draftId(3), draftId(4)]);
        for (const d of h.db.writes('wiki_page_drafts')) {
            expect(d.verb).toBe('delete');
            expect(d.preds).toEqual(expect.arrayContaining([expect.objectContaining({ op: 'lt', col: 'saved_at' })]));
        }
    });

    it('clears a backlog past the server row cap in one run, ending on an empty page', async () => {
        h.db.maxRows = 200;
        for (let n = 1; n <= 700; n++) h.db.tables.wiki_page_drafts.push(draft(n, n % 2 ? ORG_A : ORG_B, NOW - 100 * DAY));
        h.db.tables.wiki_page_drafts.push(draft(5000, ORG_A, NOW - DAY));
        const out = await pruneWikiDraftsAndClaims(90, 1, NOW);
        expect(out.drafts.total).toBe(700);
        expect(drafts()).toEqual([draftId(5000)]);
    });

    it('never throws: a failed read deletes nothing', async () => {
        h.db.tables.wiki_page_drafts.push(draft(1, ORG_A, NOW - 100 * DAY));
        h.db.fail = (c) => (c.table === 'wiki_page_drafts' ? { code: 'PGRST000', message: 'down' } : null);
        await expect(pruneWikiDraftsAndClaims(90, 1, NOW)).resolves.toMatchObject({ drafts: { total: 0, byOrg: {} } });
        expect(drafts()).toEqual([draftId(1)]);
    });
});

describe('the editors\' claims: a day after their last heartbeat', () => {
    it('a claim a day old goes; a fresher one stays, on the same page and another', async () => {
        expect(WIKI_EDIT_CLAIM_RETENTION_DAYS).toBe(1);
        h.db.tables.wiki_page_edit_claims.push(
            claim(1, ORG_A, NOW - DAY - MIN, 11),     // goes
            claim(1, ORG_A, NOW - 2 * MIN, 12),       // same page, fresh → stays
            claim(2, ORG_A, NOW - DAY + MIN, 13),     // just inside → stays
            claim(3, ORG_B, NOW - 30 * DAY, 14),      // another org → goes
        );
        const out = await pruneWikiDraftsAndClaims(90, 1, NOW);
        expect(out.claims).toEqual({ total: 2, byOrg: { [ORG_A]: 1, [ORG_B]: 1 } });
        expect(claims()).toEqual(['001:12', '002:13']);
        for (const d of h.db.writes('wiki_page_edit_claims')) {
            expect(d.verb).toBe('delete');
            expect(d.preds).toEqual(expect.arrayContaining([expect.objectContaining({ op: 'lt', col: 'heartbeat_at' })]));
        }
    });

    it('clears a backlog past the server row cap in one run', async () => {
        h.db.maxRows = 150;
        for (let n = 1; n <= 400; n++) h.db.tables.wiki_page_edit_claims.push(claim(n, ORG_A, NOW - 3 * DAY));
        h.db.tables.wiki_page_edit_claims.push(claim(9999, ORG_A, NOW - MIN));
        const out = await pruneWikiDraftsAndClaims(90, 1, NOW);
        expect(out.claims.total).toBe(400);
        expect(h.db.tables.wiki_page_edit_claims).toHaveLength(1);
    });

    it('never throws: a failed read deletes nothing', async () => {
        h.db.tables.wiki_page_edit_claims.push(claim(1, ORG_A, NOW - 3 * DAY));
        h.db.fail = (c) => (c.table === 'wiki_page_edit_claims' ? { code: 'PGRST000', message: 'down' } : null);
        await expect(pruneWikiDraftsAndClaims(90, 1, NOW)).resolves.toMatchObject({ claims: { total: 0, byOrg: {} } });
        expect(h.db.tables.wiki_page_edit_claims).toHaveLength(1);
    });
});

describe('runDailyRetention — the Wiki passes and their count lines', () => {
    it('one count line per org per kind, never a draft, page or member id', async () => {
        h.db.tables.wiki_page_drafts.push(draft(1, ORG_A, NOW - 100 * DAY), draft(2, ORG_A, NOW - 95 * DAY), draft(3, ORG_B, NOW - 120 * DAY), draft(4, ORG_B, NOW - DAY));
        h.db.tables.wiki_page_edit_claims.push(claim(1, ORG_B, NOW - 2 * DAY), claim(2, ORG_B, NOW - MIN));
        const out = await runDailyRetention(NOW);
        expect(out).toMatchObject({ wikiDrafts: 3, wikiEditClaims: 1 });
        const written = lines().filter((l) => String(l.subject).startsWith('wiki_'))
            .map((l) => ({ org: l.organization_id, subject: l.subject, record: l.record_id, outcome: l.outcome, count: l.count }));
        expect(written).toEqual(expect.arrayContaining([
            { org: ORG_A, subject: 'wiki_page_drafts', record: null, outcome: 'pruned', count: 2 },
            { org: ORG_B, subject: 'wiki_page_drafts', record: null, outcome: 'pruned', count: 1 },
            { org: ORG_B, subject: 'wiki_page_edit_claims', record: null, outcome: 'pruned', count: 1 },
        ]));
        expect(written).toHaveLength(3);
        expect(JSON.stringify(lines())).not.toMatch(/d4a0d4a0-|5a5a5a5a-|"user_id"/);
        expect(drafts()).toEqual([draftId(4)]);
        expect(claims()).toEqual(['002:202']);
    });
});
