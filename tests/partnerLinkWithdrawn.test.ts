// Intelligence between partners: what one no longer shares is closed at the other, and a long list always moves on.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row, RowStore } from './fixtures/upliftRowStore';

const h = vi.hoisted(() => ({ store: null as unknown as RowStore, judged: [] as string[], hold: undefined as Promise<void> | undefined }));
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeRowStore } = await import('./fixtures/upliftRowStore');
    h.store = makeRowStore();
    return {
        supabase: { from: (t: string) => (h.store.client as unknown as { from: (t: string) => unknown }).from(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/feedScope.js', async (original) => {
    const real = await original<typeof import('../lib/db/feedScope')>();
    return { ...real, subjectsNow: async (...a: Parameters<typeof real.subjectsNow>) => { await h.hold; return real.subjectsNow(...a); } };
});
vi.mock('../lib/db/intelStandingStore.js', async (original) => ({
    ...await original<typeof import('../lib/db/intelStandingStore')>(),
    recomputeSubject: async (_org: string, id: string) => { h.judged.push(id); }, markSubjectsStale: async (_org: string, ids: string[]) => { h.judged.push(...ids); },
}));
vi.mock('../lib/db/intelCommon.js', async (original) => ({ ...await original<typeof import('../lib/db/intelCommon')>(), dropAiReadsAfterWrite: async () => undefined }));

import { makeRowStore } from './fixtures/upliftRowStore';
import { SHARE_PAGE, currentFor, forgetListings, intelFor, withSent } from '../lib/link/share';
import { bulletinIdFor } from '../lib/bulletinIds';
import { CURRENT_MAX, currentIds } from '../lib/link/numbers';
import { WITHDRAWN_WORDS, closeWithdrawn } from '../lib/link/withdrawn';
import { forgetPace } from '../lib/link/state';
import { THE_ORG_ID } from '../lib/installation';
import type { CallingPartner } from '../lib/link/partners';

const id = (n: number, head = 'a'): string => `${head}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const HOST = id(1, 'b'), OTHER = id(2, 'b');
const at = '2949-01-01T00:00:00.000Z';
const partner = (channels: Record<string, boolean>): CallingPartner => ({ id: HOST, outboundMaxClearance: 1, channels } as unknown as CallingPartner);
const report = (n: number, more: Row = {}): Row => ({ id: id(n), organization_id: THE_ORG_ID, created_at: at, accepted_at: at, target_id: `T${n}`, subject_id: null, subject_type: 'Organization', threat_level: 'High', tags: [], summary: 's', affiliated_org: null, classification_level: 0, source_feed_id: null, created_by_id: null, record_kind: 'report', review_state: 'accepted', request_id: null, external_id: null, origin: 'local', ...more });
const tables = (more: Record<string, Row[]>): void => {
    h.store = makeRowStore({
        settings: [{ organization_id: THE_ORG_ID, key: 'intelSharingConfig', value: { maxShareableClearance: 5 } }],
        security_limiting_markers: [], intel_report_limiting_markers: [], intel_bulletin_limiting_markers: [], warrant_limiting_markers: [], intel_subjects: [], users: [], roles: [], intel_bulletins: [], warrants: [], intel_reports: [], ...more,
    });
};
beforeEach(() => { forgetPace(); forgetListings(); h.judged = []; });

describe('what a partner is sent', () => {
    it('records above its level do not fill the page and hold up what it may have', async () => {
        tables({ intel_reports: [...Array.from({ length: SHARE_PAGE }, (_, i) => report(i, { classification_level: 4 })), report(9000, { created_at: '2949-01-02T00:00:00.000Z' })] });
        expect((await intelFor(partner({ reports: true }))).reports.map((r) => r.id)).toEqual([id(9000)]);
    });
    it('a page that is all one moment goes on to its end', async () => {
        tables({ intel_reports: Array.from({ length: SHARE_PAGE + 40 }, (_, i) => report(i)) });
        const out = await intelFor(partner({ reports: true }));
        expect(new Set(out.reports.map((r) => r.id)).size).toBe(SHARE_PAGE + 40);
        expect(out._meta).toMatchObject({ fetchedAt: at, more: true });
    });
    it('more of one moment than an answer takes is passed by, and never stops the partner for good', async () => {
        tables({ intel_reports: Array.from({ length: 1200 }, (_, i) => report(i)) });
        const out = await intelFor(partner({ reports: true }));
        expect(out.reports).toHaveLength(1000);
        expect(out._meta.fetchedAt).toBe(at);
    });
});

/** Asked for while the work takes longer than anybody waits. It is done when this returns. */
async function slowly(p: CallingPartner): Promise<unknown> {
    let go = (): void => undefined;
    h.hold = new Promise((r) => { go = r; });
    const got = await currentFor(p, 5);
    go();
    h.hold = undefined;
    await new Promise((r) => { setTimeout(r, 20); });
    return got;
}

describe('what still stands', () => {
    it('says how it is kept now: a level, a marker, a bulletin\'s end', async () => {
        tables({
            intel_reports: [report(1), report(2, { classification_level: 1 }), report(3), report(4)],
            security_limiting_markers: [{ organization_id: THE_ORG_ID, id: 1, code: 'CH', sync_restricted: false }, { organization_id: THE_ORG_ID, id: 2, code: 'HOME', sync_restricted: true }],
            intel_report_limiting_markers: [{ report_id: id(3), marker_id: 1 }, { report_id: id(4), marker_id: 1 }, { report_id: id(4), marker_id: 2 }],
        });
        const list = await currentFor(partner({ reports: true }));
        expect([list?.reports, list?.marks?.reports]).toEqual([[id(1), id(2), id(3)], [[id(2), 1, [], null], [id(3), 0, ['CH'], null]]]);
    });
    it('lists what may go by the same rules, and an empty list for a switch that is off', async () => {
        tables({ intel_reports: [report(1), report(2, { classification_level: 3 }), report(3, { review_state: 'withdrawn' }), report(4), report(5, { source_feed_id: OTHER })],
            security_limiting_markers: [{ id: 9, organization_id: THE_ORG_ID, sync_restricted: true }], intel_report_limiting_markers: [{ report_id: id(4), marker_id: 9 }] });
        expect(await currentFor(partner({ reports: true }))).toEqual({ reports: [id(1)], warrants: [], bulletins: [], marks: { reports: [], bulletins: [] } });
    });
    it('a kind that is too long or cannot be read is left out, never cut short', async () => {
        tables({ intel_reports: Array.from({ length: CURRENT_MAX + 1 }, (_, i) => report(i)) });
        expect((await currentFor(partner({ reports: true })))?.reports).toBeUndefined();
        forgetListings();
        tables({ intel_reports: [report(1)] });
        h.store.fail = (call) => (call.table === 'intel_reports' ? { code: 'XX000', message: 'made to fail' } : null);
        expect(await currentFor(partner({ reports: true }))).toEqual({ warrants: [], bulletins: [], marks: { bulletins: [] } });
    });
    it('is worked out once in a while, however often it is asked for', async () => {
        tables({});
        expect(await currentFor(partner({}))).toBeDefined();
        expect(await currentFor(partner({}))).toBeUndefined();
        // Other switches are another question
        expect(await currentFor(partner({ reports: true }))).toBeDefined();
    });
    it('one that takes too long is left out, and comes with the next answer and what was written since', async () => {
        tables({ intel_reports: [report(1)] });
        expect(await slowly(partner({ reports: true }))).toBeUndefined();
        const now = new Date().toISOString();
        h.store.tables.intel_reports.push(report(2, { created_at: now, accepted_at: now }));
        expect((await currentFor(partner({ reports: true })))?.reports).toEqual([id(1), id(2)]);
    });
    it('but not one made while more was switched on', async () => {
        tables({ intel_reports: [report(1)] });
        expect(await slowly(partner({ reports: true, warrants: true }))).toBeUndefined();
        expect(await currentFor(partner({ warrants: true }))).toEqual({ reports: [], warrants: [], bulletins: [], marks: { reports: [], bulletins: [] } });
    });
    it('whatever goes out with it is in it, and a kind that says nothing goes on saying nothing', () => {
        expect(withSent({ reports: [id(1)], warrants: [] }, { reports: [{ id: id(1) }, { id: id(2) }], warrants: [], bulletins: [{ id: id(3) }] })).toEqual({ reports: [id(1), id(2)], warrants: [], bulletins: undefined });
        expect(withSent(undefined, { reports: [], warrants: [], bulletins: [] })).toBeUndefined();
    });
});

describe('what a partner withdrew', () => {
    const all = { reports: true, warrants: true, bulletins: true };
    const advisory = (n: number, more: Row = {}): Row => ({ id: id(n, 'c'), organization_id: THE_ORG_ID, source_feed_id: HOST, external_id: id(n), status: 'Active', closed_at: null, closed_by: null, closed_reason: null, subject_id: id(n, 'd'), ...more });
    const theirs = (n: number, more: Row = {}): Row => ({ id: id(n, 'c'), organization_id: THE_ORG_ID, source_feed_id: HOST, external_id: id(n), origin: 'ext', created_by_id: null, review_state: 'accepted', accepted_at: at, withdrawn_at: null, subject_id: id(n, 'd'), ...more });
    const bulletin = (n: number, more: Row = {}): Row => ({ id: bulletinIdFor(HOST, id(n))!, organization_id: THE_ORG_ID, source_feed_id: HOST, filed_at: null, expires_at: '2949-01-01T00:00:00.000Z', indefinite_flagged_at: null, ...more });
    const rows = (t: string): Row[] => h.store.tables[t];
    beforeEach(() => tables({
        warrants: [advisory(1), advisory(2), advisory(3, { source_feed_id: OTHER })],
        intel_reports: [theirs(1), theirs(2), theirs(3, { review_state: 'unverified', accepted_at: null })],
        intel_bulletins: [bulletin(1), bulletin(2), bulletin(3, { id: id(3, 'e') })],
    }));
    it('is closed in the way of each kind, and nobody else\'s is touched', async () => {
        await closeWithdrawn(HOST, all, { warrants: [id(1)], reports: [id(1).toUpperCase()], bulletins: [id(1)] });
        expect(rows('warrants').map((r) => [r.status, r.closed_reason])).toEqual([['Active', null], ['Cancelled', WITHDRAWN_WORDS], ['Active', null]]);
        expect(rows('intel_reports').map((r) => r.review_state)).toEqual(['accepted', 'withdrawn', 'withdrawn']);
        // The third was stored before a bulletin kept its number: it runs out by itself
        expect(rows('intel_bulletins').map((r) => r.filed_at !== null)).toEqual([false, true, false]);
        expect(new Set(h.judged)).toEqual(new Set([id(2, 'd'), id(3, 'd')]));
    });
    it('comes back when it is shared again; what one of us closed does not', async () => {
        await closeWithdrawn(HOST, all, { warrants: [], reports: [] });
        rows('warrants')[1].closed_by = 7;
        await closeWithdrawn(HOST, all, { warrants: [id(1), id(2)], reports: [id(1), id(2), id(3)] });
        expect(rows('warrants').map((r) => r.status)).toEqual(['Active', 'Cancelled', 'Active']);
        expect(rows('intel_reports').map((r) => r.review_state)).toEqual(['accepted', 'accepted', 'unverified']);
    });
    it('and as it was: a standing advisory standing, a bulletin to the end it had, and not one that has ended or that one of us ended', async () => {
        rows('warrants')[0].status = 'Standing';
        rows('intel_bulletins')[1].filed_at = rows('intel_bulletins')[1].expires_at = '2020-01-01T00:00:00.000Z';
        await closeWithdrawn(HOST, all, { warrants: [], bulletins: [] });
        expect(rows('warrants')[0]).toMatchObject({ status: 'Cancelled', closed_reason: `${WITHDRAWN_WORDS} It was a standing advisory.` });
        expect(rows('intel_bulletins')[0]).toMatchObject({ expires_at: at });
        expect(rows('intel_bulletins')[0].filed_at).not.toBeNull();
        await closeWithdrawn(HOST, all, { warrants: [id(1), id(2)], bulletins: [id(1), id(2)] });
        expect(rows('warrants').slice(0, 2)).toMatchObject([{ status: 'Standing', closed_at: null, closed_reason: null }, { status: 'Active' }]);
        expect(rows('intel_bulletins').slice(0, 2)).toMatchObject([{ filed_at: null, expires_at: at }, { filed_at: '2020-01-01T00:00:00.000Z' }]);
    });
    it.each([['none, as 15.x sends', undefined], ['a list', []], ['no kinds', {}], ['words for numbers', { warrants: ['x'], reports: [7], bulletins: 'none' }], ['one bad number among good ones', { warrants: [id(1), null] }],
        ['one too long', { warrants: Array.from({ length: CURRENT_MAX + 1 }, (_, i) => id(i)).slice(5) .concat(Array.from({ length: 5 }, () => id(9))) }]])('%s closes nothing', async (_what, raw) => {
        await closeWithdrawn(HOST, all, raw);
        expect(rows('warrants').every((r) => r.closed_at === null)).toBe(true);
        expect(rows('intel_reports').every((r) => r.withdrawn_at === null)).toBe(true);
        expect(rows('intel_bulletins').every((r) => r.filed_at === null)).toBe(true);
    });
    it('nor does a list of a kind we do not take', async () => {
        await closeWithdrawn(HOST, { ...all, warrants: false }, { warrants: [] });
        expect(rows('warrants').every((r) => r.closed_at === null)).toBe(true);
    });
    it('a bulletin has one number here for one of theirs, and another for another partner\'s', () => {
        expect(bulletinIdFor(HOST, id(1))).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(bulletinIdFor(HOST, id(1))).toBe(bulletinIdFor(HOST, id(1).toUpperCase()));
        expect(bulletinIdFor(OTHER, id(1))).not.toBe(bulletinIdFor(HOST, id(1)));
        expect(bulletinIdFor(HOST, 'x')).toBeUndefined();
        expect(currentIds([id(1)])).toEqual(new Set([id(1)]));
    });
});
